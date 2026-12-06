//! Public graph-flow-jcode traces, using the existing in-memory harness protocol peer.
/// Reuse the SDK crate's in-process protocol peer.
#[path = "../crates/graph-flow-jcode/tests/support/mod.rs"]
pub mod support;

use graph_flow::{Context, GraphError, MessageRole, NextAction, Task};
use graph_flow_jcode::{
    AfterRun, BeforeRun, JCODE_OUTPUT_KEY, JcodeHooks, JcodeNode, JcodeNodeError, JcodeOutput,
    JcodeProcessScope, ProviderCredential, SessionKey, SessionMode, SessionOptions,
    jcode_sdk::{RunOptions, api::ApiRequest},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    error::Error,
    fs,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use workflow_resources::{ResourceKey, ResourceStore, with_resources};
type Check<T> = Result<T, Box<dyn Error + Send + Sync>>;

#[derive(Copy, Clone, Deserialize, PartialEq, Eq)]
enum Request {
    Named,
    Padded,
    NewSession,
    NoDirectory,
    OtherDirectory,
    BlankKey,
    BeforeReject,
    AfterReject,
    FactoryRefuses,
    ClientRefuses,
    Unscoped,
}

#[derive(Clone, Default)]
struct Trail {
    wire: Arc<Mutex<Vec<ApiRequest>>>,
    hooks: Arc<Mutex<Vec<(usize, Value)>>>,
    refuse_client: Arc<AtomicBool>,
}

fn normalized(req: ApiRequest) -> Check<Value> {
    Ok(match req {
        ApiRequest::SetApiKey { provider, api_key } => {
            json!(["credential", provider, api_key == "synthetic"])
        }
        ApiRequest::CreateSession { working_dir } => json!(["create", working_dir]),
        ApiRequest::SetModel { session_id, model } => json!(["model", session_id, model]),
        ApiRequest::SetReasoningEffort { session_id, effort } => {
            json!(["effort", session_id, effort])
        }
        ApiRequest::SendMessage {
            session_id,
            content,
            images,
            no_reply,
        } => json!(["send", session_id, content, images, no_reply]),
        _ => return Err("unexpected protocol operation".into()),
    })
}

impl Trail {
    fn mark(&self, event: Value) {
        let offset = self
            .wire
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len();
        self.hooks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push((offset, event));
    }
    fn take(&self) -> Check<Vec<Value>> {
        let reqs = std::mem::take(
            &mut *self
                .wire
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        let hooks = std::mem::take(
            &mut *self
                .hooks
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        let mut result = Vec::new();
        let mut reqs = reqs.into_iter().enumerate().peekable();
        for (i, e) in hooks {
            while reqs.peek().is_some_and(|(j, _)| *j < i) {
                let (_, req) = reqs.next().ok_or("missing protocol frame")?;
                result.push(normalized(req)?);
            }
            result.push(e);
        }
        for (_, req) in reqs {
            result.push(normalized(req)?);
        }
        Ok(result)
    }
}

struct Hooks {
    trail: Trail,
    request: Request,
    turn: u64,
}
impl JcodeHooks for Hooks {
    fn before_run(&self, stage: BeforeRun<'_>) -> Result<(), JcodeNodeError> {
        self.trail.mark(json!([
            "before",
            stage.session.session_id,
            stage.prompt,
            stage.context.chat_history_len()
        ]));
        if self.request == Request::BeforeReject {
            return Err(JcodeNodeError::hook("before_run", "fixture refuses before"));
        }
        stage.prompt.push_str("/edited");
        stage
            .options
            .images
            .push(("image/png".into(), "Zg==".into()));
        Ok(())
    }
    fn after_run(&self, stage: AfterRun<'_>) -> Result<(), JcodeNodeError> {
        self.trail.mark(json!([
            "after",
            stage.session.session_id,
            stage.result.text,
            stage.context.chat_history_len()
        ]));
        if self.request == Request::AfterReject {
            return Err(JcodeNodeError::hook("after_run", "fixture refuses after"));
        }
        stage.result.text = format!("final-{}", self.turn);
        Ok(())
    }
}

fn node(trail: &Trail, request: Request, turn: u64, key: ResourceKey) -> JcodeNode {
    trail
        .refuse_client
        .store(request == Request::ClientRefuses, Ordering::SeqCst);
    let make = trail.clone();
    let prompt = trail.clone();
    let config = trail.clone();
    let run_options = trail.clone();
    let node = JcodeNode::new(
        "fixture",
        key,
        move || {
            make.mark(json!(["scopeFactory"]));
            if request == Request::FactoryRefuses {
                return Err(JcodeNodeError::configuration(
                    "fixture scope factory rejected",
                ));
            }
            let lazy = make.clone();
            Ok(JcodeProcessScope::deferred(move || {
                lazy.mark(json!(["clientFactory"]));
                if lazy.refuse_client.load(Ordering::SeqCst) {
                    return Err(JcodeNodeError::configuration(
                        "fixture client factory rejected",
                    ));
                }
                support::fake_client(Arc::clone(&lazy.wire))
                    .map_err(|e| JcodeNodeError::configuration(e.to_string()))
            }))
        },
        move |_| {
            prompt.mark(json!(["prompt"]));
            Ok(format!("turn-{turn}"))
        },
    )
    .with_session_options(move |_| {
        config.mark(json!(["options"]));
        let o = SessionOptions::default()
            .with_credential(ProviderCredential::new("demo", "synthetic"))
            .with_model("stub-model")
            .with_reasoning_effort("high");
        Ok(match request {
            Request::NoDirectory => o,
            Request::OtherDirectory => o.with_working_dir("/fixture/b"),
            _ => o.with_working_dir("/fixture/a"),
        })
    })
    .with_run_options(move |_| {
        run_options.mark(json!(["runOptions"]));
        Ok(RunOptions::default())
    })
    .with_hooks(Hooks {
        trail: trail.clone(),
        request,
        turn,
    });
    if request == Request::NewSession {
        return node;
    }
    let mode = trail.clone();
    node.with_session_mode(move |_| {
        mode.mark(json!(["mode"]));
        SessionMode::reuse(match request {
            Request::BlankKey => " \t",
            Request::Padded => " alpha ",
            _ => "alpha",
        })
    })
    .with_next_action(NextAction::End)
}

fn error_class(e: GraphError) -> Check<&'static str> {
    let GraphError::TaskExecutionFailed(message) = e else {
        return Err(e.into());
    };
    [
        ("outside an execution scope", "Outside"),
        ("fixture scope factory rejected", "FactoryError"),
        ("fixture client factory rejected", "ClientError"),
        ("session key must not be blank", "KeyError"),
        (
            "already uses a different working directory",
            "DirectoryError",
        ),
        (
            "hook `before_run` failed: fixture refuses before",
            "BeforeError",
        ),
        (
            "hook `after_run` failed: fixture refuses after",
            "AfterError",
        ),
    ]
    .into_iter()
    .find_map(|(s, c)| message.contains(s).then_some(c))
    .ok_or_else(|| message.into())
}

async fn observe(trace: &[Value]) -> Check<Vec<Value>> {
    let store = Arc::new(ResourceStore::new());
    let ctx = Context::new();
    let trail = Trail::default();
    let key = ResourceKey::application("sdk");
    let mut observations = Vec::new();
    for (i, step) in trace.iter().skip(1).enumerate() {
        let request = serde_json::from_value::<Request>(
            step.pointer("/action/params/r")
                .ok_or("missing request")?
                .clone(),
        )?;
        let task = node(
            &trail,
            request,
            u64::try_from(i)?.saturating_add(1),
            key.clone(),
        );
        let f = task.run(ctx.clone());
        let result = if request == Request::Unscoped {
            f.await
        } else {
            with_resources(Arc::clone(&store), f).await
        };
        let (class, reply) = match result {
            Err(e) => (error_class(e)?, Value::Null),
            Ok(r) => (
                "Completed",
                json!([
                    r.response,
                    match r.next_action {
                        NextAction::End => "End",
                        NextAction::Continue => "Continue",
                        _ => "Other",
                    }
                ]),
            ),
        };
        let history = ctx
            .get_all_messages()
            .into_iter()
            .map(|m| {
                json!([
                    match m.role {
                        MessageRole::User => "user",
                        MessageRole::Assistant => "assistant",
                        MessageRole::System => "system",
                    },
                    m.content
                ])
            })
            .collect::<Vec<_>>();
        let out = ctx
            .get::<JcodeOutput>(JCODE_OUTPUT_KEY)
            .map(|o| json!([o.session_id, o.text]));
        observations.push(json!({"events":trail.take()?,"result":class,"reply":reply,"storedScope":store.get::<JcodeProcessScope>(&key).is_some(),"history":history,"output":out}));
    }
    Ok(observations)
}

// Compare observable prefixes only. The model's private registry numbers are not implementation fields.
fn expected(prior: &Value, step: &Value, history: &mut Vec<Value>) -> Check<Value> {
    let s = &step["state"];
    let r = step
        .pointer("/action/params/r")
        .ok_or("missing request")?
        .as_str()
        .ok_or("missing request")?;
    let class = s["result"].as_str().ok_or("missing result")?;
    let mut events = vec![];
    let turn = s["calls"].as_u64().ok_or("missing turn")?;
    let prompt = format!("turn-{turn}");
    let edited = format!("{prompt}/edited");
    let id = format!("session-{}", s["selected"]);
    let answer = format!("final-{turn}");
    if class != "Outside" {
        if prior["process"] == "Absent" {
            events.push(json!(["scopeFactory"]));
        }
        if class != "FactoryError" {
            events.push(json!(["options"]));
            if prior["process"] != "Connected" {
                events.push(json!(["clientFactory"]));
            }
            if class != "ClientError" {
                events.push(json!(["credential", "demo", true]));
                if r != "NewSession" {
                    events.push(json!(["mode"]));
                }
            }
        }
    }
    if s["selected"] != 0 {
        if prior["created"] != s["created"] {
            let dir = match r {
                "NoDirectory" => Value::Null,
                "OtherDirectory" => json!("/fixture/b"),
                _ => json!("/fixture/a"),
            };
            events.push(json!(["create", dir]));
        }
        events.extend([
            json!(["model", id, "stub-model"]),
            json!(["effort", id, "high"]),
            json!(["prompt"]),
            json!(["runOptions"]),
            json!(["before", id, prompt, history.len()]),
        ]);
        if class != "BeforeError" {
            history.push(json!(["user", edited]));
            events.push(json!(["send", id, edited, [["image/png", "Zg=="]], false]));
            events.push(json!(["after", id, "translated output", history.len()]));
            if class == "Completed" {
                history.push(json!(["assistant", answer]));
            }
        }
    }
    assert_eq!(s["messages"], history.len());
    let output = if s["outputSession"] == 0 {
        Value::Null
    } else {
        json!([
            format!("session-{}", s["outputSession"]),
            format!("final-{}", s["outputCall"])
        ])
    };
    let reply = if class == "Completed" {
        json!([answer, if r == "NewSession" { "Continue" } else { "End" }])
    } else {
        Value::Null
    };
    Ok(
        json!({"events":events,"result":class,"reply":reply,"storedScope":s["process"]!="Absent","history":history,"output":output}),
    )
}

#[tokio::test]
#[ignore = "requires FLOWDECK_JCODE_SDK_PROOF from pinned FSL"]
async fn replay_jcode_node_boundary() -> Check<()> {
    let proof: Value =
        serde_json::from_slice(&fs::read(std::env::var("FLOWDECK_JCODE_SDK_PROOF")?)?)?;
    assert_eq!(
        (
            proof.get("result").ok_or("missing proof field")?.as_str(),
            proof.get("spec").ok_or("missing proof field")?.as_str(),
            proof.get("closure").ok_or("missing proof field")?.as_bool()
        ),
        (Some("proved"), Some("LocalJcodeSdk"), Some(true))
    );
    assert_eq!(
        proof.get("warnings").ok_or("missing proof field")?,
        &json!([])
    );
    let paths = proof
        .get("reachables")
        .ok_or("missing proof field")?
        .as_object()
        .ok_or("missing reachables")?;
    let names = [
        "NamedTwice",
        "IndependentNew",
        "NewThenNamed",
        "DifferentLiteral",
        "PaddedTwice",
        "UnspecifiedReuses",
        "UnspecifiedThenSpecified",
        "DifferentDirectoryRejected",
        "RejectedKeyThenValid",
        "FailedScopeRetry",
        "FailedClientRetry",
        "WarmFactoriesBypassed",
        "CachedScopeBypassed",
        "OutsideThenInside",
        "BeforeThenRetry",
        "AfterThenRetry",
        "KeepOutputAfterFailure",
        "KeepOutputBeforeFailure",
    ];
    assert_eq!(paths.len(), names.len());
    let read = std::env::var_os("FLOWDECK_JCODE_SDK_READ")
        .map(fs::read)
        .transpose()?
        .map(|bytes| serde_json::from_slice::<Value>(&bytes))
        .transpose()?;
    if let Some(v) = &read {
        assert_eq!(v.as_object().ok_or("expected case map")?.len(), names.len());
    }
    let mut report = serde_json::Map::new();
    for name in names {
        let trace = paths
            .get(name)
            .and_then(|v| v["witness"].as_array())
            .ok_or_else(|| format!("missing {name}"))?;
        let actual = if let Some(v) = &read {
            v[name].as_array().ok_or("missing observation")?.clone()
        } else {
            observe(trace).await?
        };
        assert_eq!(actual.len(), 2);
        assert_eq!(trace.len(), 3);
        let mut history = Vec::new();
        for (observed, pair) in actual.iter().zip(trace.windows(2)) {
            let [old, next] = pair else {
                return Err("expected two states".into());
            };
            assert_eq!(
                observed,
                &expected(&old["state"], next, &mut history)?,
                "{name}: {:?}",
                next.pointer("/action/params")
            );
        }
        report.insert(name.to_owned(), json!(actual));
    }
    if let Some(path) = std::env::var_os("FLOWDECK_JCODE_SDK_WRITE") {
        fs::write(path, serde_json::to_vec_pretty(&report)?)?;
    }
    Ok(())
}

#[test]
fn key_validation_preserves_nonblank_input_and_rejects_blank_input() -> Check<()> {
    let spaced = SessionKey::new(" alpha ")?;
    assert_eq!(spaced.as_str(), " alpha ");
    assert_ne!(spaced, SessionKey::new("alpha")?);
    assert!(matches!(
        SessionMode::reuse(" \t\u{3000}"),
        Err(JcodeNodeError::Configuration { .. })
    ));
    assert_eq!(SessionMode::default(), SessionMode::New);
    Ok(())
}

#[tokio::test]
async fn replacing_the_process_resource_starts_a_new_named_registry() -> Check<()> {
    let store = Arc::new(ResourceStore::new());
    let key = ResourceKey::application("reset-probe");
    let mut previous = None;
    for turn in 1..=2 {
        let trail = Trail::default();
        let ctx = Context::new();
        let task = node(&trail, Request::Named, turn, key.clone());
        with_resources(Arc::clone(&store), task.run(ctx.clone())).await?;
        let events = trail.take()?;
        for expected in [
            json!(["scopeFactory"]),
            json!(["clientFactory"]),
            json!(["create", "/fixture/a"]),
        ] {
            assert_eq!(events.iter().filter(|e| **e == expected).count(), 1);
        }
        let current = store
            .get::<JcodeProcessScope>(&key)
            .ok_or("scope not published")?;
        if let Some(older) = previous {
            assert!(!Arc::ptr_eq(&older, &current));
        }
        // Handle numbering restarts in each synthetic peer. Raw provider handles are not global identities.
        let out = ctx
            .get::<JcodeOutput>(JCODE_OUTPUT_KEY)
            .ok_or("output missing")?;
        assert_eq!(out.session_id, "session-1");
        previous = Some(current);
        store.remove_scope(&key.scope);
    }
    Ok(())
}
