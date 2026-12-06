//! Exercise actual launch hooks against the existing synthetic Unix bridge, never a real CLI.
use graph_flow_jcode::{
    AfterLaunch, BeforeLaunch, JcodeNodeError, JcodeProcessHooks, JcodeProcessScope,
    jcode_sdk::LaunchOptions,
};
use serde_json::Value;
use std::{
    error::Error,
    fs,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::Path,
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

type Check<T> = Result<T, Box<dyn Error + Send + Sync>>;
const CHILD: &str = "FLOWDECK_JCODE_SDK_LAUNCH_FIXTURE";
const PEER: &str = include_str!("fixtures/local_translation_cli.py");

#[derive(Clone, Default)]
struct Probes {
    before: Arc<AtomicUsize>,
    events: Arc<Mutex<Vec<String>>>,
}
impl Probes {
    fn record(&self, s: String) {
        self.events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(s);
    }
}
impl JcodeProcessHooks for Probes {
    fn before_launch(&self, stage: BeforeLaunch<'_>) -> Result<(), JcodeNodeError> {
        let n = self.before.fetch_add(1, Ordering::SeqCst).saturating_add(1);
        self.record(format!("before-{n}"));
        stage.options.client_name = format!("fixture-{n}");
        if n == 1 {
            return Err(JcodeNodeError::hook("before_launch", "not ready"));
        }
        Ok(())
    }
    fn after_launch(&self, stage: AfterLaunch<'_>) -> Result<(), JcodeNodeError> {
        let n = self.before.load(Ordering::SeqCst);
        self.record(format!("after-{n}"));
        assert_eq!(stage.client.server, "fixture/1");
        let opened = stage.client.create_session(Some("after-launch".into()))?;
        assert_eq!(opened.session_id, "fixture-1");
        if n == 2 {
            return Err(JcodeNodeError::hook("after_launch", "not ready"));
        }
        Ok(())
    }
}

fn options(root: &Path) -> LaunchOptions {
    LaunchOptions {
        inherit_logins: false,
        binary: Some(root.join("fake")),
        working_dir: Some(root.to_owned()),
        startup_timeout: Duration::from_secs(5),
        request_timeout: Some(Duration::from_secs(5)),
        ..LaunchOptions::default()
    }
}

fn child(root: &Path) -> Check<()> {
    // The process-owning path is allowed only in the synthetic child. Refuse a substituted executable.
    assert_eq!(
        fs::read_to_string(root.join("fake"))?,
        format!("#!/usr/bin/env python3\n{PEER}")
    );
    assert_eq!(
        std::env::var_os("HOME").as_deref(),
        Some(root.join("home").as_os_str())
    );
    let probe = Probes::default();
    let captured = probe.clone();
    let base = root.to_owned();
    let scope = JcodeProcessScope::deferred_launch_with_hooks(
        move || {
            captured.record("options".into());
            options(&base)
        },
        probe.clone(),
    );
    assert_eq!(probe.before.load(Ordering::SeqCst), 0);
    assert!(matches!(
        scope.client(),
        Err(JcodeNodeError::Hook {
            phase: "before_launch",
            ..
        })
    ));
    assert!(!root.join("fixtures/launch/wire.jsonl").exists());
    assert!(matches!(
        scope.client(),
        Err(JcodeNodeError::Hook {
            phase: "after_launch",
            ..
        })
    ));
    assert!(std::ptr::eq(scope.client()?, scope.client()?));
    drop(scope);
    let eager = JcodeProcessScope::launch_with_hooks(options(root), &probe)?;
    assert_eq!(probe.before.load(Ordering::SeqCst), 4);
    assert!(std::ptr::eq(eager.client()?, eager.client()?));
    drop(eager);
    assert_eq!(
        *probe
            .events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner),
        [
            "options", "before-1", "options", "before-2", "after-2", "options", "before-3",
            "after-3", "before-4", "after-4"
        ]
    );
    let raw = fs::read_to_string(root.join("fixtures/launch/wire.jsonl"))?;
    let records = raw
        .lines()
        .map(serde_json::from_str::<Value>)
        .collect::<Result<Vec<_>, _>>()?;
    assert_eq!(records.len(), 9);
    for (n, frames) in (2..=4).zip(records.chunks_exact(3)) {
        let [started, hello, create] = frames else {
            return Err("incomplete peer transcript".into());
        };
        assert_eq!(started.get("op").and_then(Value::as_str), Some("launch"));
        assert_eq!(hello.get("op").and_then(Value::as_str), Some("hello"));
        assert_eq!(
            hello.pointer("/fields/client").and_then(Value::as_str),
            Some(format!("fixture-{n}").as_str())
        );
        assert_eq!(
            create.get("op").and_then(Value::as_str),
            Some("create_session")
        );
        assert_eq!(
            create
                .pointer("/fields/working_dir")
                .and_then(Value::as_str),
            Some("after-launch")
        );
    }
    Ok(())
}

#[test]
fn launch_hooks_on_fake_bridge() -> Check<()> {
    if let Some(root) = std::env::var_os(CHILD) {
        return child(Path::new(&root));
    }
    // Short, private path because the nested SDK instance's Unix socket has a platform length bound.
    let root = Path::new("/tmp").join(format!("fd-{}", uuid::Uuid::new_v4().simple()));
    fs::DirBuilder::new().mode(0o700).create(&root)?;
    let root = root.canonicalize()?;
    let result = (|| -> Check<()> {
        fs::create_dir(root.join("home"))?;
        fs::create_dir(root.join("t"))?;
        fs::create_dir_all(root.join("fixtures/launch"))?;
        fs::write(root.join(".translation-fixture"), b"")?;
        let bin = root.join("fake");
        fs::write(&bin, format!("#!/usr/bin/env python3\n{PEER}"))?;
        fs::set_permissions(&bin, fs::Permissions::from_mode(0o700))?;
        let out = Command::new(std::env::current_exe()?)
            .args(["--exact", "launch_hooks_on_fake_bridge"])
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", root.join("home"))
            .env("XDG_CONFIG_HOME", root.join("home/config"))
            .env("TMPDIR", root.join("t"))
            .env(CHILD, &root)
            .env("FLOWDECK_FIXTURE", root.join("fixtures/launch"))
            .output()?;
        if !out.status.success() {
            return Err(format!(
                "synthetic child failed: {}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            )
            .into());
        }
        Ok(())
    })();
    fs::remove_dir_all(root)?;
    result
}
