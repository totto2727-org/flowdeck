//! Opt-in loopback conformance driver. Run with `cargo run --locked --example local_sse_conformance`.

// Compile the binary's real route registrations into this executable. They are not a public library.
#[path = "../src"]
mod mounted {
    pub(crate) mod app;
    pub(crate) mod features;
}
use mounted::{app, features};

use flowdeck::{
    ApplicationConfig, RunId, RunRetention, RunStatus, RunTrigger, SchedulerMode,
    StateBackendConfig, WorkflowEvent, WorkflowService,
};
use serde_json::json;
use std::{
    error::Error,
    net::{Ipv4Addr, SocketAddr},
    num::NonZeroUsize,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    net::TcpListener,
    process::{Child, ChildStdout, Command},
    runtime::Builder,
    sync::broadcast::Receiver,
};
use topcoat::router::{Router, RouterBuilderDiscoverExt};

type Check<T> = Result<T, Box<dyn Error + Send + Sync>>;
const HISTORY: &str = "/events/history?history_workflow=demo-workflow&history_trigger=manual&history_status=completed";
const EMPTY: &str = "No runs match the current history filters.";
const COMMENT: &str = ": \n\n";
const PATCH: &str = "event: datastar-patch-elements\n";
const HISTORY_TARGET: &str = "data: selector #run-history-body\ndata: mode inner\n";
const FRAME_DEADLINE: Duration = Duration::from_secs(25);

struct Stream {
    _curl: Child,
    reader: BufReader<ChildStdout>,
}
impl Stream {
    async fn open(address: SocketAddr, path: &str, reconnect: bool) -> Check<Self> {
        let mut command = Command::new("curl");
        command.kill_on_drop(true).args([
            "-q",
            "--noproxy",
            "*",
            "--http1.1",
            "--silent",
            "--show-error",
            "--include",
            "--no-buffer",
            "--max-time",
            "90",
            "-H",
            "Accept: text/event-stream",
        ]);
        if reconnect {
            command.args(["-H", "Last-Event-ID: not-a-replay-cursor"]);
        }
        let mut child = command
            .arg(format!("http://{address}{path}"))
            .stdout(Stdio::piped())
            .spawn()?;
        let mut reader = BufReader::new(child.stdout.take().ok_or("no curl stdout")?);
        let mut head = String::new();
        tokio::time::timeout(FRAME_DEADLINE, async {
            while !head.ends_with("\r\n\r\n") {
                if reader.read_line(&mut head).await? == 0 || head.len() > 16_384 {
                    return Err("missing HTTP response head".into());
                }
            }
            Ok::<_, Box<dyn Error + Send + Sync>>(())
        })
        .await??;
        assert!(head.starts_with("HTTP/1.1 200 "), "{path}: {head}");
        let headers = head.to_ascii_lowercase();
        assert!(
            headers
                .lines()
                .any(|line| line == "content-type: text/event-stream")
        );
        assert!(
            headers
                .lines()
                .any(|line| line == "cache-control: no-cache")
        );
        Ok(Self {
            _curl: child,
            reader,
        })
    }
    async fn frame(&mut self) -> Check<String> {
        tokio::time::timeout(FRAME_DEADLINE, async {
            let mut raw = String::new();
            while !raw.ends_with("\n\n") {
                if self.reader.read_line(&mut raw).await? == 0 || raw.len() > 2 * 1024 * 1024 {
                    return Err("unterminated SSE frame".into());
                }
            }
            Ok(raw)
        })
        .await?
    }
    async fn patch(&mut self, history: bool) -> Check<String> {
        let frame = self.frame().await?;
        let mut body = frame.strip_prefix(PATCH).ok_or_else(|| {
            format!(
                "not a Datastar patch: {:?}",
                frame.chars().take(100).collect::<String>()
            )
        })?;
        if history {
            body = body
                .strip_prefix(HISTORY_TARGET)
                .ok_or("not an inner history-body patch")?;
        }
        let html = body
            .strip_suffix("\n\n")
            .ok_or("no SSE terminator")?
            .split('\n')
            .map(|line| {
                line.strip_prefix("data: elements ")
                    .ok_or("unexpected field or patch directive")
            })
            .collect::<Result<Vec<_>, _>>()?
            .join("\n");
        assert!(!html.is_empty());
        Ok(html)
    }
    async fn heartbeat(&mut self) -> Check<()> {
        let raw = self.frame().await?;
        assert!(
            raw == COMMENT,
            "expected exact idle comment, got {:?}",
            raw.chars().take(100).collect::<String>()
        );
        Ok(())
    }
}

fn inspector(html: &str, id: &RunId) {
    assert!(html.contains(&format!("<section id=\"run-{id}-inspector\"")));
    assert!(html.contains("Execution history"));
}
fn empty_history(html: &str) {
    assert!(html.contains("id=\"run-history-empty\"") && html.contains(EMPTY));
    assert_eq!(html.matches("<tr ").count(), 1);
}
fn final_history(html: &str, selected: &RunId, excluded: &RunId) {
    assert!(
        html.contains(&format!("id=\"run-history-{selected}\""))
            && !html.contains(excluded.as_str())
    );
    assert!(html.contains("sse-gated") && html.contains(">Completed<"));
    assert_eq!(html.matches("<tr ").count(), 1);
}
fn final_detail(html: &str, id: &RunId) {
    inspector(html, id);
    assert!(
        html.contains("data-status=\"Completed\"")
            && html.contains("complete · execution 1")
            && html.contains("#5 · execution 1 · Completed")
    );
}

async fn until_event(
    receiver: &mut Receiver<WorkflowEvent>,
    id: &RunId,
    first_step: bool,
) -> Check<()> {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match receiver.recv().await? {
                WorkflowEvent::NodeStarted {
                    run_id, step_id, ..
                } if first_step && run_id == *id && step_id.value() == 1 => break,
                WorkflowEvent::RunCompleted { run_id, .. } if !first_step && run_id == *id => break,
                WorkflowEvent::RunFailed {
                    run_id, message, ..
                } if run_id == *id => return Err(message.into()),
                _ => (),
            }
        }
        Ok(())
    })
    .await?
}

fn main() -> Check<()> {
    // A current-thread runtime stops polling the real graph driver between block_on calls.
    // HTTP must remain live while the graph is parked, so it uses its own loopback runtime.
    let graph = Builder::new_current_thread().enable_all().build()?;
    let http = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    let mut config = ApplicationConfig::local_default();
    config.scheduler.mode = SchedulerMode::Disabled;
    let StateBackendConfig::InMemory(state) = &mut config.state.backend;
    state.history.run_retention = RunRetention::KeepLatest(NonZeroUsize::MIN);
    let service = WorkflowService::with_config(config)?;
    let (address, server) = http.block_on(async {
        let router = Router::builder()
            .discover()
            .app_context(service.clone())
            .build();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        Ok::<_, std::io::Error>((
            listener.local_addr()?,
            tokio::spawn(topcoat::serve(listener, router)),
        ))
    })?;
    let mut events = service.subscribe();
    let prior = graph
        .block_on(service.start(
            "review-pipeline",
            json!({"subject":"retained", "reviewer":"operator"}),
            RunTrigger::Manual,
        ))?
        .run_id;
    graph.block_on(until_event(&mut events, &prior, false))?;
    let mut history = http.block_on(Stream::open(address, HISTORY, false))?;
    empty_history(&http.block_on(history.patch(true))?);
    let prior_path = format!("/events/runs/{prior}");
    let mut prior_detail = http.block_on(Stream::open(address, &prior_path, false))?;
    let html = http.block_on(prior_detail.patch(false))?;
    inspector(&html, &prior);
    assert!(html.contains("archive · execution 1"));

    let started = graph.block_on(service.start(
        "demo-workflow",
        json!({"label":"sse-gated", "step_delay_ms":100}),
        RunTrigger::Manual,
    ))?;
    assert_eq!(started.status, RunStatus::Running);
    let id = started.run_id;
    empty_history(&http.block_on(history.patch(true))?); // RunStarted, still excluded by status.
    let path = format!("/events/runs/{id}");
    let mut detail = http.block_on(Stream::open(address, &path, false))?;
    let initial = http.block_on(detail.patch(false))?;
    inspector(&initial, &id);
    assert!(
        initial.contains("No node execution has started.") && !initial.contains(prior.as_str())
    );
    graph.block_on(until_event(&mut events, &id, true))?;
    let entered = http.block_on(detail.patch(false))?;
    inspector(&entered, &id);
    assert!(
        entered.contains("prepare · execution 1") && entered.contains("#1 · execution 1 · Running")
    );
    assert!(!entered.contains("choose_route · execution 1"));

    graph.block_on(until_event(&mut events, &id, false))?;
    final_history(&http.block_on(history.patch(true))?, &id, &prior);
    // Five starts, five completions and RunCompleted follow subscription. The first start was consumed above.
    for _ in 0..9 {
        inspector(&http.block_on(detail.patch(false))?, &id);
    }
    final_detail(&http.block_on(detail.patch(false))?, &id);
    http.block_on(async {
        tokio::try_join!(
            history.heartbeat(),
            detail.heartbeat(),
            prior_detail.heartbeat()
        )
    })?;
    drop((history, detail, prior_detail));
    let mut reconnected = http.block_on(Stream::open(address, &path, true))?;
    final_detail(&http.block_on(reconnected.patch(false))?, &id);
    let mut history_again = http.block_on(Stream::open(address, HISTORY, true))?;
    final_history(&http.block_on(history_again.patch(true))?, &id, &prior);
    let mut cron_only = http.block_on(Stream::open(
        address,
        &HISTORY.replace("manual", "cron"),
        false,
    ))?;
    empty_history(&http.block_on(cron_only.patch(true))?);
    drop(cron_only);
    // The old detail connection ignored every event for the new run. A fresh connection
    // for that same ID has no initial element because the single terminal slot now holds the new run.
    let mut evicted = http.block_on(Stream::open(address, &prior_path, true))?;
    http.block_on(async {
        tokio::try_join!(
            reconnected.heartbeat(),
            history_again.heartbeat(),
            evicted.heartbeat()
        )
    })?;
    server.abort();
    Ok(())
}
