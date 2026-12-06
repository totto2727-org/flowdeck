//! Loopback host for `tests/local_navigation_replay.py`. Stdin is an independent read-only state probe.

#[path = "../src"]
mod mounted {
    pub(crate) mod app;
    pub(crate) mod features;
}
use mounted::{app, features};

use flowdeck::{ApplicationConfig, RunStatus, RunTrigger, SchedulerMode, WorkflowService};
use serde_json::json;
use std::{
    error::Error,
    io::{self, BufRead, Write},
    net::Ipv4Addr,
    time::Duration,
};
use tokio::{net::TcpListener, runtime::Builder};
use topcoat::{
    asset::{AssetBundle, RouterBuilderAssetExt},
    router::{Router, RouterBuilderDiscoverExt},
};

type Check<T> = Result<T, Box<dyn Error + Send + Sync>>;

async fn state(service: &WorkflowService) -> Check<Vec<serde_json::Value>> {
    let mut receiver = service.subscribe();
    loop {
        let rows = service.list_runs().await;
        if rows.iter().all(|row| row.status != RunStatus::Running) {
            return Ok(rows.iter().map(|row| json!({"id":row.run_id.as_str(), "workflow":row.workflow_id,
                "manual":row.trigger == RunTrigger::Manual, "input":row.input.state(), "completed":row.status == RunStatus::Completed})).collect());
        }
        receiver.recv().await?;
    }
}

fn main() -> Check<()> {
    let runtime = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?;
    let mut config = ApplicationConfig::local_default();
    config.scheduler.mode = SchedulerMode::Disabled;
    let service = WorkflowService::with_config(config)?;
    let asset_dir = std::env::args_os()
        .nth(1)
        .ok_or("expected path to this host's Topcoat asset bundle")?;
    let (address, server) = runtime.block_on(async {
        let router = Router::builder()
            .discover()
            .app_context(service.clone())
            .assets(AssetBundle::load_dir(asset_dir)?)
            .build();
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        Ok::<_, Box<dyn Error + Send + Sync>>((
            listener.local_addr()?,
            tokio::spawn(topcoat::serve(listener, router)),
        ))
    })?;
    let mut output = io::stdout().lock();
    writeln!(output, "{address}")?;
    output.flush()?;
    for command in io::stdin().lock().lines() {
        if command? != "settled" {
            return Err("expected settled".into());
        }
        let rows = runtime.block_on(async {
            tokio::time::timeout(Duration::from_secs(10), state(&service)).await
        })??;
        serde_json::to_writer(&mut output, &rows)?;
        writeln!(output)?;
        output.flush()?;
    }
    server.abort();
    Ok(())
}
