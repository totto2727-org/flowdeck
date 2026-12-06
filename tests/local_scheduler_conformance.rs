//! Replay public admission witnesses from docs/formal/local-scheduler.fsl.

use std::{collections::BTreeMap, error::Error, fs::File, num::NonZeroUsize, time::Duration};

use flowdeck::{
    ApplicationConfig, PositiveDuration, RunSnapshot, RunStatus, RunTrigger, ScheduleOverlapPolicy,
    SchedulerMode, WorkflowError, WorkflowEvent, WorkflowService, workflow_id,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::broadcast::error::TryRecvError;

const INHERITED: &str = "demo-every-10-seconds";
const EXPLICIT: &str = "demo-every-15-seconds-overlap";
const SKIP_REASON: &str = "the previous run for this schedule is still running";
const MODEL_ONLY: [&str; 3] = [
    "ContendedBeforeStart",
    "FreeIdButFullGroup",
    "SetupRejected",
];

#[derive(Deserialize)]
struct Proof {
    spec: String,
    result: String,
    closure: bool,
    warnings: Vec<Value>,
    reachables: BTreeMap<String, Path>,
}

#[derive(Deserialize)]
struct Path {
    witness: Vec<Step>,
}

#[derive(Deserialize)]
struct Step {
    action: Option<Action>,
    state: State,
}

#[derive(Deserialize)]
#[serde(tag = "name", content = "params", rename_all = "camelCase")]
enum Action {
    Configure { p: Policy, n: NonZeroUsize },
    Claim {},
    AdmitClaim {},
    Request { s: Source },
    Finish { s: Source },
    ReleaseBeforeExit {},
    ExitDriver {},
    SetupFailure {},
}

#[derive(Deserialize)]
enum Policy {
    Skip,
    Allow,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
enum Source {
    Inherited,
    ExplicitAllow,
    Manual,
    UnknownSchedule,
    InvalidManual,
}

#[derive(Deserialize)]
struct State {
    limit: NonZeroUsize,
    inherited: usize,
    explicit: usize,
    manual: usize,
    source: Source,
    last: String,
}

async fn request(service: &WorkflowService, source: Source) -> Result<RunSnapshot, WorkflowError> {
    match source {
        Source::Inherited => service.trigger_schedule(INHERITED).await,
        Source::ExplicitAllow => service.trigger_schedule(EXPLICIT).await,
        Source::UnknownSchedule => service.trigger_schedule("unregistered").await,
        Source::Manual | Source::InvalidManual => {
            let input = if source == Source::Manual {
                json!({"label": "manual", "step_delay_ms": 250})
            } else {
                json!({})
            };
            service
                .start(workflow_id(), input, RunTrigger::Manual)
                .await
        }
    }
}

fn admission_event(snapshot: &RunSnapshot, state: &State) -> Result<WorkflowEvent, Box<dyn Error>> {
    let run_id = snapshot.run_id.clone();
    let workflow_id = snapshot.workflow_id.clone();
    assert_eq!(workflow_id, flowdeck::workflow_id());
    let (id, label) = match state.source {
        Source::Inherited => (Some(INHERITED), "scheduled heartbeat"),
        Source::ExplicitAllow => (Some(EXPLICIT), "overlapping heartbeat"),
        Source::Manual => (None, "manual"),
        _ => return Err("unexpected retained source".into()),
    };
    assert_eq!(
        snapshot.trigger,
        id.map_or(RunTrigger::Manual, |s| RunTrigger::Cron {
            schedule_id: s.to_owned()
        })
    );
    assert_eq!(
        snapshot.input.state(),
        &json!({"label": label, "step_delay_ms": 250})
    );
    assert!(
        snapshot.steps.is_empty()
            && snapshot.traversed_nodes.is_empty()
            && snapshot.traversed_edges.is_empty()
    );
    assert!(snapshot.current_edge.is_none());
    if state.last == "Running" {
        assert_eq!(snapshot.status, RunStatus::Running);
        assert!(
            snapshot.current_node.is_some()
                && snapshot.finished_at.is_none()
                && snapshot.duration.is_none()
        );
        return Ok(WorkflowEvent::RunStarted {
            run_id,
            workflow_id,
        });
    }
    assert!(snapshot.current_node.is_none());
    assert_eq!(snapshot.finished_at, Some(snapshot.started_at));
    assert_eq!(snapshot.duration, Some(Duration::ZERO));
    match state.last.as_str() {
        "Skipped" => {
            let reason = SKIP_REASON.to_owned();
            assert_eq!(
                snapshot.status,
                RunStatus::Skipped {
                    reason: reason.clone()
                }
            );
            Ok(WorkflowEvent::RunSkipped {
                run_id,
                workflow_id,
                reason,
            })
        }
        "CronLimit" => {
            let message = format!("active workflow run limit reached: {}", state.limit);
            assert_eq!(
                snapshot.status,
                RunStatus::Failed {
                    message: message.clone()
                }
            );
            Ok(WorkflowEvent::RunFailed {
                run_id,
                workflow_id,
                message,
            })
        }
        _ => Err(format!("unexpected retained outcome: {}", state.last).into()),
    }
}

async fn compare_request(
    service: &WorkflowService,
    source: Source,
    expected: &State,
) -> Result<(), Box<dyn Error>> {
    assert_eq!(source, expected.source);
    let before = service.list_runs().await;
    let mut events = service.subscribe();
    let reply = request(service, source).await;
    match reply {
        Ok(snapshot) => {
            let event = admission_event(&snapshot, expected)?;
            assert_eq!(events.try_recv()?, event);
            assert!(before.iter().all(|r| r.run_id != snapshot.run_id));
            assert_eq!(
                service.list_runs().await.len(),
                before.len().checked_add(1).ok_or("history overflow")?
            );
            assert_eq!(
                service
                    .get_run(&snapshot.run_id)
                    .await
                    .ok_or("missing retained attempt")?
                    .status,
                snapshot.status
            );
        }
        Err(error) => {
            match expected.last.as_str() {
                "ManualLimit" => assert_eq!(
                    error,
                    WorkflowError::ActiveRunLimit {
                        limit: expected.limit.get()
                    }
                ),
                "Invalid" => assert!(matches!(error, WorkflowError::InvalidInput { .. })),
                "Unknown" => assert_eq!(
                    error,
                    WorkflowError::UnknownSchedule {
                        schedule_id: "unregistered".to_owned()
                    }
                ),
                _ => return Err(error.into()),
            }
            let after = service.list_runs().await;
            assert!(
                before
                    .iter()
                    .map(|r| &r.run_id)
                    .eq(after.iter().map(|r| &r.run_id))
            );
        }
    }
    assert_eq!(events.try_recv(), Err(TryRecvError::Empty));
    Ok(())
}

async fn wait_for_exit(service: &WorkflowService, failed: bool) -> Result<(), Box<dyn Error>> {
    let running = service
        .list_runs()
        .await
        .into_iter()
        .find(|r| r.status == RunStatus::Running)
        .ok_or("no running driver")?;
    let mut events = service.subscribe();
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            match events.recv().await? {
                WorkflowEvent::RunCompleted { run_id, .. } if run_id == running.run_id => {
                    assert!(!failed);
                    break;
                }
                WorkflowEvent::RunFailed { run_id, .. } if run_id == running.run_id => {
                    assert!(failed);
                    break;
                }
                _ => (),
            }
        }
        Ok::<(), Box<dyn Error>>(())
    })
    .await??;
    Ok(())
}

async fn restart_after_cleanup(service: &WorkflowService) -> Result<(), Box<dyn Error>> {
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            match service.trigger_schedule(INHERITED).await?.status {
                RunStatus::Running => return Ok::<(), Box<dyn Error>>(()),
                RunStatus::Skipped { reason } if reason == SKIP_REASON => {}
                RunStatus::Failed { message }
                    if message == "active workflow run limit reached: 1" => {}
                other => return Err(format!("unexpected retry status: {other:?}").into()),
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?
}

async fn replay(name: &str, path: Path) -> Result<(), Box<dyn Error>> {
    let mut steps = path.witness.into_iter();
    assert!(
        steps
            .next()
            .ok_or("missing initial state")?
            .action
            .is_none()
    );
    let configure = steps.next().ok_or("missing configuration")?;
    let Some(Action::Configure { p, n }) = configure.action else {
        return Err("missing configure action".into());
    };
    let mut config = ApplicationConfig::local_default();
    config.workflows.max_concurrent_runs = n;
    config.scheduler.default_overlap_policy = match p {
        Policy::Skip => ScheduleOverlapPolicy::SkipWhileRunning,
        Policy::Allow => ScheduleOverlapPolicy::AllowOverlap,
    };
    let service = WorkflowService::with_config(config)?;
    let mut claiming = false;
    for step in steps {
        let action = step.action.ok_or("missing action")?;
        match action {
            Action::Claim {} => {
                assert!(!claiming);
                claiming = true;
            }
            Action::AdmitClaim {} => {
                assert!(claiming);
                claiming = false;
                compare_request(&service, Source::Inherited, &step.state).await?;
            }
            Action::Request { s } => {
                assert!(!claiming || s != Source::Inherited, "private interleaving");
                compare_request(&service, s, &step.state).await?;
            }
            Action::Finish {
                s: Source::Inherited,
            } => wait_for_exit(&service, false).await?,
            _ => return Err("unexpected or private step in public replay".into()),
        }
        let mut active = Vec::new();
        for r in service
            .list_runs()
            .await
            .into_iter()
            .filter(|r| r.status == RunStatus::Running)
        {
            active.push(match &r.trigger {
                RunTrigger::Cron { schedule_id } if schedule_id == INHERITED => Source::Inherited,
                RunTrigger::Cron { schedule_id } if schedule_id == EXPLICIT => {
                    Source::ExplicitAllow
                }
                RunTrigger::Manual => Source::Manual,
                RunTrigger::Cron { .. } => return Err("unknown schedule".into()),
            });
        }
        assert_eq!(
            [Source::Inherited, Source::ExplicitAllow, Source::Manual]
                .map(|s| active.iter().filter(|a| **a == s).count()),
            [step.state.inherited, step.state.explicit, step.state.manual]
        );
        if name == "CronFull" && step.state.last == "CronLimit" {
            // A second capacity failure, rather than Skipped, exposes a released claim.
            compare_request(&service, Source::Inherited, &step.state).await?;
        }
    }
    assert!(!claiming);
    if name == "ClaimReleased" {
        restart_after_cleanup(&service).await?;
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires an explicit fslc closure report, see docs/formal/local-scheduler.md"]
async fn scheduler_witnesses() -> Result<(), Box<dyn Error>> {
    let proof: Proof =
        serde_json::from_reader(File::open(std::env::var("FLOWDECK_SCHEDULER_PROOF")?)?)?;
    assert_eq!(
        (proof.spec.as_str(), proof.result.as_str()),
        ("LocalScheduler", "proved")
    );
    assert!(proof.closure && proof.warnings.is_empty());
    assert_eq!(proof.reachables.len(), 14);
    for name in MODEL_ONLY {
        assert!(proof.reachables.contains_key(name));
    }
    for (name, path) in proof.reachables {
        assert!(!path.witness.is_empty());
        if !MODEL_ONLY.contains(&name.as_str()) {
            replay(&name, path)
                .await
                .map_err(|e| format!("{name}: {e}"))?;
        }
    }
    Ok(())
}

#[tokio::test]
async fn disabled_dispatcher_still_releases_a_failed_driver_claim() -> Result<(), Box<dyn Error>> {
    let mut config = ApplicationConfig::local_default();
    config.scheduler.mode = SchedulerMode::Disabled;
    config.workflows.max_concurrent_runs = NonZeroUsize::MIN;
    config.workflows.execution.node.timeout = PositiveDuration::new(Duration::from_millis(1))?;
    let service = WorkflowService::with_config(config)?;
    assert_eq!(
        service.trigger_schedule(INHERITED).await?.status,
        RunStatus::Running
    );
    wait_for_exit(&service, true).await?;
    restart_after_cleanup(&service).await
}
