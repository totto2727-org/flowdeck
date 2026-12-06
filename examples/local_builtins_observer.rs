//! Read one observation request as JSON from stdin. No graph, parser or expected outputs in this adapter.

use flowdeck::{
    ApplicationConfig, RunSnapshot, RunStatus, RunTrigger, StepTrace, StepTraceStatus,
    WorkflowError, WorkflowEvent, WorkflowService, workflow_default_input, workflow_definitions,
    workflow_schedules,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{error::Error, io, time::Duration};
use tokio::sync::broadcast::error::TryRecvError;

type Check<T> = Result<T, Box<dyn Error + Send + Sync>>;

#[derive(Deserialize)]
#[serde(tag = "kind")]
enum Request {
    Catalog,
    Manual { workflow: String, input: Value },
    Schedule { id: String },
}

fn catalog() -> Check<Value> {
    let defaults = ApplicationConfig::local_default().workflows.execution;
    let mut definitions = Vec::new();
    for d in workflow_definitions()
        .iter()
        .filter(|d| matches!(d.workflow_id, "demo-workflow" | "review-pipeline"))
    {
        let limits = d.execution_limits(&defaults)?;
        definitions.push(json!({"id":d.workflow_id,"name":d.name,"start":d.start_node,"nodes":d.nodes,"edges":d.edges,
            "limits":[limits.max_steps,limits.timeout.as_secs(),limits.node.max_executions,limits.node.timeout.as_secs()],
            "default":workflow_default_input(d.workflow_id)}));
    }
    let schedules: Vec<_> = workflow_schedules()
        .iter()
        .filter(|s| matches!(s.workflow_id, "demo-workflow" | "review-pipeline"))
        .collect();
    Ok(json!({"definitions":definitions,"schedules":schedules}))
}

fn step(s: &StepTrace) -> Value {
    let status = match &s.status {
        StepTraceStatus::Running => "running",
        StepTraceStatus::Completed => "completed",
        StepTraceStatus::Failed { .. } => "failed",
    };
    json!({"step":s.step_id.value(),"index":s.sequence,"execution":s.node_execution,"node":s.node_id,"edge":s.selected_edge,
        "status":status,"payload":s.state.payload,"output":s.output,"seconds":s.duration.map(|d| d.as_secs_f64()),"finished":s.finished_at.is_some(),
        "consistentDuration":s.finished_at.and_then(|end| end.duration_since(s.started_at).ok()) == s.duration})
}

fn snapshot(s: &RunSnapshot) -> Value {
    let trigger = match &s.trigger {
        RunTrigger::Manual => json!(["manual"]),
        RunTrigger::Cron { schedule_id } => json!(["cron", schedule_id]),
    };
    let status = match &s.status {
        RunStatus::Running => "running",
        RunStatus::Completed => "completed",
        RunStatus::Failed { .. } => "failed",
        RunStatus::Skipped { .. } => "skipped",
    };
    json!({"id":s.run_id.as_str(),"workflow":s.workflow_id,"trigger":trigger,"status":status,"input":s.input.state(),"summary":s.input.summary(),
        "node":s.current_node,"edge":s.current_edge,"nodes":s.traversed_nodes,"edges":s.traversed_edges,"route":s.route_summary,
        "steps":s.steps.iter().map(step).collect::<Vec<_>>(),"finished":s.finished_at.is_some(),"seconds":s.duration.map(|d|d.as_secs_f64()),
        "consistentDuration":s.finished_at.and_then(|end|end.duration_since(s.started_at).ok()) == s.duration})
}

fn notice(event: &WorkflowEvent) -> Value {
    let (id, wf, fields) = match event {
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
            json!(["enter", node_id, step_id.value()]),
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
            json!(["leave", node_id, step_id.value(), edge_id]),
        ),
        WorkflowEvent::RunCompleted {
            run_id,
            workflow_id,
        } => (run_id, workflow_id, json!(["complete"])),
        WorkflowEvent::RunFailed {
            run_id,
            workflow_id,
            message,
        } => (run_id, workflow_id, json!(["failed", message])),
        WorkflowEvent::RunSkipped {
            run_id,
            workflow_id,
            reason,
        } => (run_id, workflow_id, json!(["skipped", reason])),
    };
    json!([id.as_str(), wf, fields])
}

async fn observe(request: Request) -> Check<Value> {
    let service = WorkflowService::new()?;
    let mut events = service.subscribe();
    let result = match request {
        Request::Catalog => return catalog(),
        Request::Manual { workflow, input } => {
            service.start(&workflow, input, RunTrigger::Manual).await
        }
        Request::Schedule { id } => service.trigger_schedule(&id).await,
    };
    let start = match result {
        Ok(s) => s,
        Err(e) => {
            let class = match &e {
                WorkflowError::InvalidInput { .. } => "BadInput",
                WorkflowError::UnknownSchedule { .. } => "UnknownSchedule",
                _ => "Other",
            };
            return Ok(
                json!({"error":class,"message":e.to_string(),"rows":service.list_runs().await.len(),"quiet":matches!(events.try_recv(),Err(TryRecvError::Empty))}),
            );
        }
    };
    let mut notices = Vec::new();
    let mut at_entry = Vec::new();
    loop {
        let event = events.recv().await?;
        notices.push(notice(&event));
        if let WorkflowEvent::NodeStarted { step_id, .. } = &event {
            let s = service
                .get_run(&start.run_id)
                .await
                .ok_or("lost run at entry")?;
            at_entry.push(s.steps.iter().find(|s| s.step_id == *step_id).map(step));
        }
        if matches!(
            event,
            WorkflowEvent::RunCompleted { .. }
                | WorkflowEvent::RunFailed { .. }
                | WorkflowEvent::RunSkipped { .. }
        ) {
            break;
        }
    }
    let terminal = service
        .get_run(&start.run_id)
        .await
        .ok_or("lost terminal run")?;
    Ok(
        json!({"start":snapshot(&start),"terminal":snapshot(&terminal),"events":notices,"atEntry":at_entry,
        "rows":service.list_runs().await.len(),"quiet":matches!(events.try_recv(),Err(TryRecvError::Empty))}),
    )
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Check<()> {
    let request = serde_json::from_reader(io::stdin().lock())?;
    let out = tokio::time::timeout(Duration::from_secs(30), observe(request)).await??;
    serde_json::to_writer(io::stdout().lock(), &out)?;
    Ok(())
}
