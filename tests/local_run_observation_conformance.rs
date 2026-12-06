//! Portable public observations for the finite local run history and notification model.

use std::{collections::BTreeMap, error::Error, fs::File, num::NonZeroUsize, time::Duration};

use flowdeck::{
    ApplicationConfig, RunId, RunRetention, RunSnapshot, RunStatus, RunTrigger, StateBackendConfig,
    StepTraceStatus, WorkflowEvent, WorkflowService,
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::broadcast::{
    Receiver,
    error::{RecvError, TryRecvError},
};

type Check<T> = Result<T, Box<dyn Error + Send + Sync>>;
const REVIEW: &str = "review-pipeline";
const LIMIT_MESSAGE: &str = "active workflow run limit reached: 1";
const NODES: [&str; 4] = ["receive", "inspect", "approve", "archive"];
const EDGES: [Option<&str>; 4] = [
    Some("receive-to-inspect"),
    Some("inspect-to-approve"),
    Some("approve-to-archive"),
    None,
];

#[derive(Deserialize)]
struct Proof {
    spec: String,
    result: String,
    closure: bool,
    warnings: Vec<Value>,
    reachables: BTreeMap<String, Witness>,
}
#[derive(Deserialize)]
struct Witness {
    witness: Vec<Step>,
}
#[derive(Deserialize)]
struct Step {
    action: Option<Action>,
    state: State,
}
#[derive(Deserialize)]
struct Action {
    name: String,
}
#[derive(Deserialize)]
struct State {
    mode: String,
    written: usize,
    sent: usize,
    cursor: usize,
    lost: u64,
    obs: String,
    older: usize,
    newer: usize,
    attempts: usize,
}

fn alias(id: &RunId, ids: &[RunId]) -> Check<usize> {
    ids.iter()
        .zip(1..)
        .find_map(|(known, n)| (known == id).then_some(n))
        .ok_or_else(|| "unallocated run identity".into())
}

fn notice(event: &WorkflowEvent, ids: &[RunId]) -> Check<Value> {
    let (id, workflow, fields) = match event {
        WorkflowEvent::RunStarted {
            run_id,
            workflow_id,
        } => (run_id, workflow_id, json!(["start"])),
        WorkflowEvent::NodeStarted {
            run_id,
            workflow_id,
            node_id,
            step_id,
        } => (
            run_id,
            workflow_id,
            json!(["enter", step_id.value(), node_id]),
        ),
        WorkflowEvent::NodeCompleted {
            run_id,
            workflow_id,
            node_id,
            step_id,
            edge_id,
        } => (
            run_id,
            workflow_id,
            json!(["leave", step_id.value(), node_id, edge_id]),
        ),
        WorkflowEvent::RunCompleted {
            run_id,
            workflow_id,
        } => (run_id, workflow_id, json!(["complete"])),
        WorkflowEvent::RunFailed {
            run_id,
            workflow_id,
            message,
        } => (run_id, workflow_id, json!(["fail", message])),
        WorkflowEvent::RunSkipped {
            run_id,
            workflow_id,
            reason,
        } => (run_id, workflow_id, json!(["skip", reason])),
    };
    Ok(json!([alias(id, ids)?, workflow, fields]))
}

fn review_notices() -> Vec<Value> {
    let mut events = vec![json!([1, REVIEW, ["start"]])];
    for ((node, edge), step) in NODES.into_iter().zip(EDGES).zip(1..) {
        events.push(json!([1, REVIEW, ["enter", step, node]]));
        events.push(json!([1, REVIEW, ["leave", step, node, edge]]));
    }
    events.push(json!([1, REVIEW, ["complete"]]));
    events
}

fn oracle(path: &Witness) -> Check<Vec<Value>> {
    let expected = review_notices();
    let at = |n: usize| expected.get(n.checked_sub(1)?);
    let mut log = Vec::new();
    for step in path.witness.iter().skip(2) {
        let s = &step.state;
        match step.action.as_ref().ok_or("no action")?.name.as_str() {
            "publish" => log.push(json!([
                "publication",
                at(s.sent).ok_or("bad publication")?,
                s.written
            ])),
            "receive" if s.obs == "Lagged" => log.push(json!(["missed", s.lost])),
            "receive" => log.push(json!(["delivery", at(s.cursor).ok_or("bad delivery")?])),
            "inspect" => log.push(json!(["read", [s.cursor, s.written]])),
            "pollLate" => log.push(json!(["poll", s.obs])),
            "lookupB" => {
                log.push(json!([
                    "delivery",
                    [2, "demo-workflow", ["fail", LIMIT_MESSAGE]]
                ]));
                log.push(json!(["lookup", [2, s.obs == "FoundB"]]));
            }
            "mutate" | "lateSubscribe" | "startA" | "terminalAttempt" | "finishA" => (),
            other => return Err(format!("unknown action {other}").into()),
        }
        if s.mode == "History" {
            let visible: Vec<_> = (1..=s.attempts.saturating_add(1))
                .filter(|&id| (id == 1 && s.written == 1) || id == s.older || id == s.newer)
                .collect();
            log.push(json!(["history", visible]));
        }
    }
    Ok(log)
}

fn check_observations(name: &str, observed: &[Value], expected: &[Value]) -> Check<()> {
    assert_eq!(observed.len(), expected.len(), "{name}: observation count");
    let mut previous = 0;
    for (actual, wanted) in observed.iter().zip(expected) {
        if wanted.get(0).and_then(Value::as_str) == Some("publication") {
            let fields = actual.as_array().ok_or("bad publication")?;
            assert_eq!(fields.len(), 3, "{name}");
            assert_eq!(actual.get(0), wanted.get(0), "{name}");
            assert_eq!(actual.get(1), wanted.get(1), "{name}");
            let position = actual
                .get(2)
                .and_then(Value::as_u64)
                .ok_or("missing snapshot position")?;
            let floor = wanted
                .get(2)
                .and_then(Value::as_u64)
                .ok_or("missing floor")?;
            assert!(
                (floor..=10).contains(&position) && position != 9,
                "{name}: position {position} below floor {floor} or invalid"
            );
            assert!(position >= previous, "{name}: snapshot regressed");
            previous = position;
        } else {
            assert_eq!(actual, wanted, "{name}");
        }
    }
    Ok(())
}

// Positions are the public projection, not an implementation revision column.
fn snapshot_position(snapshot: &RunSnapshot) -> Check<usize> {
    assert_eq!(snapshot.workflow_id, REVIEW);
    let mut position = 1_usize;
    let mut traversed = Vec::new();
    let mut edges = Vec::new();
    for (index, step) in snapshot.steps.iter().enumerate() {
        let node = NODES.get(index).ok_or("unexpected review step")?;
        let edge = EDGES.get(index).ok_or("unexpected review edge")?;
        assert_eq!(step.step_id.value(), index.saturating_add(1));
        assert_eq!(step.sequence, index);
        assert_eq!(step.node_id, *node);
        assert_eq!(step.node_execution, 1);
        position = position.saturating_add(1);
        match &step.status {
            StepTraceStatus::Running => {
                assert_eq!(snapshot.steps.last().map(|s| s.step_id), Some(step.step_id));
                assert!(step.selected_edge.is_none());
            }
            StepTraceStatus::Completed => {
                position = position.saturating_add(1);
                assert_eq!(step.selected_edge.as_deref(), *edge);
                traversed.push(*node);
                edges.extend(edge.iter().copied());
            }
            StepTraceStatus::Failed { .. } => return Err("unexpected review step failure".into()),
        }
    }
    assert_eq!(snapshot.traversed_nodes, traversed);
    assert_eq!(snapshot.traversed_edges, edges);
    if position == 9 {
        assert_eq!(snapshot.status, RunStatus::Completed);
        Ok(10)
    } else {
        assert_eq!(snapshot.status, RunStatus::Running);
        Ok(position)
    }
}

async fn next(receiver: &mut Receiver<WorkflowEvent>) -> Check<Result<WorkflowEvent, RecvError>> {
    Ok(tokio::time::timeout(Duration::from_secs(5), receiver.recv()).await?)
}

struct Fixture {
    service: WorkflowService,
    probe: Receiver<WorkflowEvent>,
    subscriber: Receiver<WorkflowEvent>,
    ids: Vec<RunId>,
}

impl Fixture {
    fn new(mode: &str) -> Check<Self> {
        let mut config = ApplicationConfig::local_default();
        config.workflows.max_concurrent_runs = NonZeroUsize::MIN;
        config.events.workflow_capacity =
            NonZeroUsize::new(if mode == "Slow" { 2 } else { 16 }).ok_or("zero buffer")?;
        let StateBackendConfig::InMemory(backend) = &mut config.state.backend;
        backend.history.run_retention =
            RunRetention::KeepLatest(NonZeroUsize::new(2).ok_or("zero ring")?);
        let service = WorkflowService::with_config(config)?;
        Ok(Self {
            probe: service.subscribe(),
            subscriber: service.subscribe(),
            ids: Vec::new(),
            service,
        })
    }

    async fn start(&mut self) -> Check<()> {
        assert!(self.ids.is_empty());
        let snap = self
            .service
            .start(
                REVIEW,
                json!({"subject":"release", "reviewer":"operator"}),
                RunTrigger::Manual,
            )
            .await?;
        assert_eq!(snapshot_position(&snap)?, 1);
        self.ids.push(snap.run_id);
        Ok(())
    }

    async fn position(&self) -> Check<usize> {
        let snapshot = self
            .service
            .get_run(self.ids.first().ok_or("missing A")?)
            .await
            .ok_or("A should be retained")?;
        snapshot_position(&snapshot)
    }

    async fn history(&self, state: &State, log: &mut Vec<Value>) -> Check<()> {
        let actual = self
            .service
            .history_view()
            .await
            .runs
            .iter()
            .map(|r| alias(&r.run_id, &self.ids))
            .collect::<Check<Vec<_>>>()?;
        log.push(json!(["history", actual]));
        for (id, n) in self.ids.iter().zip(1..) {
            let snap = self.service.get_run(id).await;
            assert_eq!(snap.is_some(), actual.contains(&n));
            if let Some(snap) = snap {
                if n == 1 {
                    assert_eq!(
                        snap.status,
                        if state.written == 10 {
                            RunStatus::Completed
                        } else {
                            RunStatus::Running
                        }
                    );
                } else {
                    assert_eq!(
                        snap.status,
                        RunStatus::Failed {
                            message: LIMIT_MESSAGE.to_owned()
                        }
                    );
                    assert!(snap.steps.is_empty());
                }
            }
        }
        Ok(())
    }
}

async fn replay(path: Witness) -> Check<Vec<Value>> {
    let mut steps = path.witness.into_iter();
    assert!(steps.next().ok_or("no initial state")?.action.is_none());
    let selected = steps.next().ok_or("no selection")?;
    assert_eq!(selected.action.ok_or("no selection action")?.name, "select");
    let mut f = Fixture::new(&selected.state.mode)?;
    let mut log = Vec::new();
    let mut cursor = 0_usize;
    for step in steps {
        let op = step.action.ok_or("missing action")?.name;
        let state = &step.state;
        match op.as_str() {
            "mutate" if state.written == 1 => f.start().await?,
            "mutate" => (), // The real driver owns later mutations. Its notifications are barriers below.
            "publish" => {
                let event = next(&mut f.probe).await??;
                log.push(json!([
                    "publication",
                    notice(&event, &f.ids)?,
                    f.position().await?
                ]));
            }
            "receive" => match next(&mut f.subscriber).await? {
                Ok(event) => {
                    cursor = cursor.saturating_add(1);
                    log.push(json!(["delivery", notice(&event, &f.ids)?]));
                }
                Err(RecvError::Lagged(n)) => {
                    cursor = cursor.saturating_add(usize::try_from(n)?);
                    log.push(json!(["missed", n]));
                }
                Err(RecvError::Closed) => return Err("unexpected channel closure".into()),
            },
            "inspect" => {
                let position = f.position().await?;
                log.push(json!(["read", [cursor, position]]));
            }
            "lateSubscribe" => f.subscriber = f.service.subscribe(),
            "pollLate" => {
                assert_eq!(f.subscriber.try_recv(), Err(TryRecvError::Empty));
                log.push(json!(["poll", "Empty"]));
            }
            "startA" => f.start().await?,
            "terminalAttempt" => {
                let failed = f
                    .service
                    .trigger_schedule("demo-every-15-seconds-overlap")
                    .await?;
                assert_eq!(
                    failed.status,
                    RunStatus::Failed {
                        message: LIMIT_MESSAGE.to_owned()
                    }
                );
                assert!(!f.ids.contains(&failed.run_id));
                f.ids.push(failed.run_id);
            }
            "finishA" => loop {
                if matches!(next(&mut f.probe).await??, WorkflowEvent::RunCompleted { run_id, .. } if Some(&run_id) == f.ids.first())
                {
                    break;
                }
            },
            "lookupB" => {
                let b = f.ids.get(1).ok_or("missing B")?;
                loop {
                    let event = next(&mut f.subscriber).await??;
                    if matches!(&event, WorkflowEvent::RunFailed { run_id, .. } if run_id == b) {
                        log.push(json!(["delivery", notice(&event, &f.ids)?]));
                        break;
                    }
                }
                let present = f.service.get_run(b).await.is_some();
                log.push(json!(["lookup", [alias(b, &f.ids)?, present]]));
            }
            _ => return Err(format!("unknown model action: {op}").into()),
        }
        if state.mode == "History" {
            f.history(state, &mut log).await?;
        }
    }
    Ok(log)
}

#[tokio::test]
#[ignore = "set FLOWDECK_OBSERVATION_PROOF to the explicit closure report"]
async fn replay_local_run_observations() -> Check<()> {
    let proof: Proof =
        serde_json::from_reader(File::open(std::env::var("FLOWDECK_OBSERVATION_PROOF")?)?)?;
    assert_eq!(proof.spec, "LocalRunObservation");
    assert_eq!(proof.result, "proved");
    assert!(proof.closure && proof.warnings.is_empty());
    let goals = [
        "ActiveSurvivesWrap",
        "EventStillRetained",
        "FinalNodeBeforeRunNotice",
        "FullDelivery",
        "LateEmpty",
        "OldStartNewSnapshot",
        "ReversedFinishOrder",
        "SuffixAfterLag",
    ];
    assert!(proof.reachables.keys().map(String::as_str).eq(goals));
    let mut imported = std::env::var_os("FLOWDECK_OBSERVATION_INPUT")
        .map(|p| -> Check<BTreeMap<String, Vec<Value>>> {
            Ok(serde_json::from_reader(File::open(p)?)?)
        })
        .transpose()?;
    let mut observed = BTreeMap::new();
    for (name, path) in proof.reachables {
        let expected = oracle(&path)?;
        let actual = match &mut imported {
            Some(log) => log.remove(&name).ok_or("missing input witness")?,
            None => replay(path).await.map_err(|e| format!("{name}: {e}"))?,
        };
        check_observations(&name, &actual, &expected)?;
        observed.insert(name, actual);
    }
    assert!(imported.is_none_or(|log| log.is_empty()));
    if let Some(path) = std::env::var_os("FLOWDECK_OBSERVATION_OUTPUT") {
        serde_json::to_writer_pretty(File::create_new(path)?, &observed)?;
    }
    Ok(())
}
