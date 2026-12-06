//! Observe the public service against the synthetic bridge in a disposable build workspace only.

use flowdeck::{
    RunStatus, RunTrigger, StepTraceStatus, WorkflowError, WorkflowEvent, WorkflowService,
};
use serde_json::{Value, json};
use std::{env, error::Error, io, path::Path, time::Duration};
use tokio::sync::broadcast::error::TryRecvError;

type Check<T> = Result<T, Box<dyn Error + Send + Sync>>;

async fn observe(svc: &WorkflowService, input: Value) -> Check<Value> {
    let mut rx = svc.subscribe();
    let start = match svc
        .start("jcode-translation", input, RunTrigger::Manual)
        .await
    {
        Ok(s) => s,
        Err(WorkflowError::InvalidInput { message }) => {
            return Ok(
                json!({"invalid":message,"rows":svc.list_runs().await.len(),"quiet":matches!(rx.try_recv(),Err(TryRecvError::Empty))}),
            );
        }
        Err(e) => return Err(e.into()),
    };
    let mut notices = Vec::new();
    loop {
        let event = rx.recv().await?;
        let (id, note, terminal) = match event {
            WorkflowEvent::RunStarted { run_id, .. } => (run_id, json!(["start"]), false),
            WorkflowEvent::NodeStarted {
                run_id,
                node_id,
                step_id,
                ..
            } => (run_id, json!(["enter", node_id, step_id.value()]), false),
            WorkflowEvent::NodeCompleted {
                run_id,
                node_id,
                step_id,
                edge_id,
                ..
            } => (
                run_id,
                json!(["leave", node_id, step_id.value(), edge_id]),
                false,
            ),
            WorkflowEvent::RunCompleted { run_id, .. } => (run_id, json!(["complete"]), true),
            WorkflowEvent::RunFailed {
                run_id, message, ..
            } => (run_id, json!(["failed", message]), true),
            WorkflowEvent::RunSkipped { reason, .. } => return Err(reason.into()),
        };
        if id != start.run_id {
            return Err("event belongs to another run".into());
        }
        notices.push(note);
        if terminal {
            break;
        }
    }
    let end = svc
        .get_run(&start.run_id)
        .await
        .ok_or("missing terminal row")?;
    let steps: Vec<_> = end.steps.iter().map(|s| {
        let status = match &s.status {
            StepTraceStatus::Running => json!(["running"]),
            StepTraceStatus::Completed => json!(["completed"]),
            StepTraceStatus::Failed { message } => json!(["failed",message]),
        };
        json!({"node":s.node_id,"status":status,"payload":s.state.payload,"output":s.output,"edge":s.selected_edge})
    }).collect();
    let failure = match &end.status {
        RunStatus::Failed { message } => Some(message),
        RunStatus::Completed => None,
        _ => return Err("nonterminal row".into()),
    };
    Ok(
        json!({"id":end.run_id.as_str(),"accepted":start.status==RunStatus::Running,"workflow":end.workflow_id,"manual":end.trigger==RunTrigger::Manual,"input":end.input.state(),"summary":end.input.summary(),"steps":steps,"failure":failure,"nodes":end.traversed_nodes,"edges":end.traversed_edges,"events":notices,"rows":svc.list_runs().await.len()}),
    )
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Check<()> {
    let workspace = Path::new(env!("CARGO_MANIFEST_DIR"));
    if env::var_os("JCODE_BIN").as_deref()
        != Some(workspace.join("fake-translation-cli").as_os_str())
        || !workspace.join(".translation-fixture").is_file()
    {
        return Err("run via tests/local_translation_replay.py in a disposable workspace".into());
    }
    let svc = WorkflowService::new()?;
    let mut out = Vec::new();
    for input in serde_json::from_reader::<_, Vec<Value>>(io::stdin().lock())? {
        out.push(tokio::time::timeout(Duration::from_secs(15), observe(&svc, input)).await??);
    }
    serde_json::to_writer(io::stdout().lock(), &out)?;
    Ok(())
}
