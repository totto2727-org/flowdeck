//! Replay the local resource contract through the public crate only.

use serde_json::{Value, json};
use std::{
    cell::Cell,
    error::Error,
    fs,
    sync::{Arc, Weak, mpsc},
    thread,
    time::Duration,
};
use workflow_resources::{
    ResourceError, ResourceKey, ResourceScope, ResourceStore, current_resources, with_resources,
};

type Check<T> = Result<T, Box<dyn Error + Send + Sync>>;

struct Cells {
    store: ResourceStore,
    primary: ResourceKey,
    peer: ResourceKey,
    other_type: bool,
    held: Option<Arc<String>>,
    first: Weak<String>,
    removed: Option<ResourceScope>,
}

impl Cells {
    fn new(shape: &str) -> Check<Self> {
        let primary = ResourceKey::run("shared-id", "service");
        let peer = match shape {
            "EqualKey" | "OtherType" => {
                ResourceKey::new(ResourceScope::Run("shared-id".into()), "service")
            }
            "OtherName" => ResourceKey::run("shared-id", "other"),
            "OtherRun" => ResourceKey::run("other-id", "service"),
            "SessionSameId" => ResourceKey::session("shared-id", "service"),
            "Application" => ResourceKey::application("service"),
            _ => return Err(format!("unknown pair: {shape}").into()),
        };
        Ok(Self {
            store: ResourceStore::new(),
            primary,
            peer,
            other_type: shape == "OtherType",
            held: None,
            first: Weak::new(),
            removed: None,
        })
    }

    fn apply(&mut self, op: &str, params: &Value) -> Check<()> {
        match op {
            "initialize" | "retry" => {
                let accept =
                    op == "retry" || params["ok"].as_bool().ok_or("missing initializer result")?;
                let invoked = Cell::new(false);
                let out = self.store.get_or_try_init(self.primary.clone(), || {
                    invoked.set(true);
                    if accept {
                        Ok(String::from("First"))
                    } else {
                        Err("initializer refused")
                    }
                });
                assert!(invoked.get());
                if accept {
                    let value = out?;
                    assert!(
                        self.store
                            .get::<String>(&self.primary)
                            .is_some_and(|v| Arc::ptr_eq(&v, &value))
                    );
                    self.first = Arc::downgrade(&value);
                    self.held = Some(value);
                } else {
                    assert_eq!(out, Err("initializer refused"));
                }
            }
            "usePeer" => {
                let called = Cell::new(false);
                if self.other_type {
                    let v = self.store.get_or_try_init(self.peer.clone(), || {
                        called.set(true);
                        Ok::<_, &str>("Second")
                    })?;
                    assert!(
                        called.get()
                            && self
                                .store
                                .get::<&str>(&self.peer)
                                .is_some_and(|r| Arc::ptr_eq(&r, &v))
                    );
                } else {
                    let v = self.store.get_or_try_init(self.peer.clone(), || {
                        called.set(true);
                        Ok::<_, &str>(String::from("Second"))
                    })?;
                    let shares_pointer = self.held.as_ref().is_some_and(|r| Arc::ptr_eq(r, &v));
                    assert_ne!(called.get(), shares_pointer);
                    assert!(
                        self.store
                            .get::<String>(&self.peer)
                            .is_some_and(|r| Arc::ptr_eq(&r, &v))
                    );
                }
            }
            "useReady" => {
                let called = Cell::new(false);
                let out = self
                    .store
                    .get_or_try_init::<String, _>(self.primary.clone(), || {
                        called.set(true);
                        Err("must be bypassed")
                    })?;
                assert!(!called.get() && self.held.as_ref().is_some_and(|r| Arc::ptr_eq(r, &out)));
            }
            "remove" => {
                let owner = match params["o"].as_str() {
                    Some("PrimaryScope") => self.primary.scope.clone(),
                    Some("PeerScope") => self.peer.scope.clone(),
                    Some("UnusedScope") => ResourceScope::Session("unused".into()),
                    _ => return Err("unknown scope selector".into()),
                };
                self.store.remove_scope(&owner);
                self.removed = Some(owner);
            }
            "removeAgain" => self
                .store
                .remove_scope(self.removed.as_ref().ok_or("no previous removal")?),
            "reopen" => {
                let v = self.store.get_or_try_init(self.primary.clone(), || {
                    Ok::<_, &str>(String::from("Replacement"))
                })?;
                assert!(self.held.as_ref().is_some_and(|r| !Arc::ptr_eq(r, &v)));
            }
            "release" => {
                self.held.take();
            }
            _ => return Err(format!("unknown store action: {op}").into()),
        }
        Ok(())
    }

    fn verify(&self, s: &Value, name: &str) {
        let p = self.store.get::<String>(&self.primary);
        let q = if self.other_type {
            self.store.get::<&str>(&self.peer).map(|r| (*r).to_owned())
        } else {
            self.store
                .get::<String>(&self.peer)
                .map(|r| r.as_str().to_owned())
        };
        assert_eq!(
            s["primary"],
            p.as_deref().map_or("Empty", String::as_str),
            "primary in {name}: {s}"
        );
        assert_eq!(
            s["peer"],
            q.as_deref().unwrap_or("Empty"),
            "peer in {name}: {s}"
        );
        assert_eq!(
            s["held"],
            self.held.as_deref().map_or("Empty", String::as_str),
            "borrow in {name}: {s}"
        );
        assert_eq!(
            self.first.upgrade().is_some(),
            s["held"] == "First" || s["primary"] == "First",
            "liveness in {name}: {s}"
        );
    }
}

// Identical application keys in distinct stores resolve independently. The inner scope has no fallback.
fn seeded_stores() -> Check<(Arc<ResourceStore>, Arc<ResourceStore>)> {
    let outer = Arc::new(ResourceStore::new());
    let inner = Arc::new(ResourceStore::new());
    outer.get_or_try_init(ResourceKey::application("local"), || Ok::<_, &str>("Outer"))?;
    inner.get_or_try_init(ResourceKey::application("local"), || Ok::<_, &str>("Inner"))?;
    outer.get_or_try_init(ResourceKey::application("outer-only"), || {
        Ok::<_, &str>(true)
    })?;
    Ok((outer, inner))
}

fn binding(outer: &Arc<ResourceStore>, inner: &Arc<ResourceStore>) -> Check<&'static str> {
    match current_resources() {
        Ok(s) => {
            let label = *s
                .get::<&str>(&ResourceKey::application("local"))
                .ok_or("store marker missing")?;
            let outer_only = s.get::<bool>(&ResourceKey::application("outer-only"));
            match label {
                "Outer" if Arc::ptr_eq(&s, outer) && outer_only.as_deref() == Some(&true) => {
                    Ok("Outer")
                }
                "Inner" if Arc::ptr_eq(&s, inner) && outer_only.is_none() => Ok("Inner"),
                _ => Err("wrong lookup or store identity".into()),
            }
        }
        Err(ResourceError::OutsideExecutionScope) => Ok("Outside"),
    }
}

async fn task_points() -> Check<Vec<(&'static str, &'static str)>> {
    let (outer, inner) = seeded_stores()?;
    let mut points = vec![("Begin", binding(&outer, &inner)?)];
    with_resources(Arc::clone(&outer), async {
        tokio::task::yield_now().await;
        points.push(("InOuter", binding(&outer, &inner)?));
        with_resources(Arc::clone(&inner), async {
            tokio::task::yield_now().await;
            points.push(("InInner", binding(&outer, &inner)?));
            let (a, b) = (Arc::clone(&outer), Arc::clone(&inner));
            points.push((
                "BareChild",
                tokio::spawn(async move { binding(&a, &b) }).await??,
            ));
            let (a, b) = (Arc::clone(&outer), Arc::clone(&inner));
            points.push((
                "BoundChild",
                tokio::spawn(with_resources(
                    Arc::clone(&a),
                    async move { binding(&a, &b) },
                ))
                .await??,
            ));
            points.push(("BackInInner", binding(&outer, &inner)?));
            Ok::<_, Box<dyn Error + Send + Sync>>(())
        })
        .await?;
        points.push(("BackInOuter", binding(&outer, &inner)?));
        Ok::<_, Box<dyn Error + Send + Sync>>(())
    })
    .await?;
    points.push(("Finished", binding(&outer, &inner)?));
    Ok(points)
}

#[tokio::test]
#[ignore = "requires FLOWDECK_RESOURCE_PROOF from the pinned FSL compiler"]
async fn replay_resource_witnesses() -> Check<()> {
    let proof: Value =
        serde_json::from_slice(&fs::read(std::env::var("FLOWDECK_RESOURCE_PROOF")?)?)?;
    assert_eq!(proof["spec"], "LocalResources");
    assert_eq!(proof["result"], "proved");
    assert_eq!(proof["closure"], true);
    assert_eq!(proof["warnings"], json!([]));
    let paths = proof["reachables"]
        .as_object()
        .ok_or("missing reachables")?;
    let mut names = vec![
        "RetryAfterFailure",
        "EqualTypedKey",
        "BypassFailure",
        "KeepGeneration",
        "LastBorrowGone",
        "StillPublished",
        "RedundantRemoval",
        "ContextRestored",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect::<Vec<_>>();
    names.extend(
        [
            "EqualKey",
            "OtherType",
            "OtherName",
            "OtherRun",
            "SessionSameId",
            "Application",
        ]
        .map(|shape| format!("RemovePrimary{shape}")),
    );
    names.extend(
        ["OtherRun", "SessionSameId", "Application"].map(|shape| format!("RemovePeer{shape}")),
    );
    assert_eq!(paths.len(), names.len());
    for name in names {
        let trace = paths
            .get(&name)
            .and_then(|p| p["witness"].as_array())
            .ok_or_else(|| format!("missing witness: {name}"))?;
        let mut steps = trace.iter().skip(1);
        let begin = steps.next().ok_or("empty witness")?;
        if begin["action"]["name"] == "task" {
            let expected = trace
                .iter()
                .skip(1)
                .map(|v| (&v["state"]["point"], &v["state"]["answer"]));
            let actual = task_points().await?;
            assert_eq!(actual.len(), trace.len() - 1);
            for ((point, answer), (p, a)) in expected.zip(actual) {
                assert_eq!((point, answer), (&json!(p), &json!(a)), "task probe {name}");
            }
        } else {
            assert_eq!(begin["action"]["name"], "pair");
            let mut store = Cells::new(
                begin["action"]["params"]["k"]
                    .as_str()
                    .ok_or("missing pair shape")?,
            )?;
            store.verify(&begin["state"], &name);
            for frame in steps {
                store.apply(
                    frame["action"]["name"].as_str().ok_or("missing action")?,
                    &frame["action"]["params"],
                )?;
                store.verify(&frame["state"], &name);
            }
        }
    }
    Ok(())
}

// A watchdog bounds a broken test. Progress is coordinated by messages, never by sleeping.
const WATCHDOG: Duration = Duration::from_secs(5);

fn contend(first_succeeds: bool) -> Check<()> {
    let store = ResourceStore::new();
    let key = ResourceKey::application("overlap");
    thread::scope(|scope| -> Check<()> {
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let (starting_tx, starting_rx) = mpsc::channel();
        let (independent_tx, independent_rx) = mpsc::channel();
        let (leader_store, leader_key) = (&store, key.clone());
        let leader = scope.spawn(move || {
            leader_store.get_or_try_init(leader_key, || {
                entered_tx.send(()).map_err(|_| "lost test observer")?;
                release_rx
                    .recv_timeout(WATCHDOG)
                    .map_err(|_| "leader watchdog expired")?;
                if first_succeeds {
                    Ok(String::from("leader"))
                } else {
                    Err("leader declined")
                }
            })
        });
        entered_rx.recv_timeout(WATCHDOG)?;
        let (follower_store, follower_key) = (&store, key.clone());
        let follower = scope.spawn(move || -> Check<_> {
            starting_tx.send(())?;
            let called = Cell::new(false);
            let value = follower_store.get_or_try_init(follower_key, || {
                called.set(true);
                Ok::<_, &str>(String::from("follower"))
            })?;
            Ok((called.get(), value))
        });
        starting_rx.recv_timeout(WATCHDOG)?;
        // Same domain key, different Rust type. Must publish independently of the blocked String initializer.
        let (other_store, other_key) = (&store, key.clone());
        let independent = scope.spawn(move || -> Check<()> {
            let value = other_store.get_or_try_init(other_key, || Ok::<_, &str>(7_u32))?;
            independent_tx.send(*value)?;
            Ok(())
        });
        let separate = independent_rx.recv_timeout(WATCHDOG);
        release_tx.send(())?;
        independent
            .join()
            .map_err(|_| "independent thread panicked")??;
        let first = leader.join().map_err(|_| "leader thread panicked")?;
        let (called, second) = follower.join().map_err(|_| "follower thread panicked")??;
        assert_eq!(separate?, 7);
        assert_eq!(called, !first_succeeds);
        if first_succeeds {
            assert!(Arc::ptr_eq(&first?, &second));
            assert_eq!(second.as_str(), "leader");
        } else {
            assert_eq!(first, Err("leader declined"));
            assert_eq!(second.as_str(), "follower");
        }
        assert!(
            store
                .get::<String>(&key)
                .is_some_and(|v| Arc::ptr_eq(&v, &second))
        );
        Ok(())
    })
}

#[test]
fn independent_typed_key_progresses_during_first_use_and_waiter_observes_publication_or_retry()
-> Check<()> {
    contend(true)?;
    contend(false)
}

#[tokio::test]
async fn pending_scoped_future_does_not_replace_callers_binding_between_polls() -> Check<()> {
    let (outer, inner) = seeded_stores()?;
    with_resources(Arc::clone(&outer), async {
        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
        let mut nested = Box::pin(with_resources(Arc::clone(&inner), async {
            ready_tx.send(binding(&outer, &inner)?).map_err(|_| "missing observer")?;
            std::future::pending::<Check<()>>().await
        }));
        let seen = tokio::select! {
            result = &mut nested => return result.and(Err("nested future unexpectedly resolved".into())),
            result = ready_rx => result?,
        };
        assert_eq!(seen, "Inner");
        assert_eq!(binding(&outer, &inner)?, "Outer");
        drop(nested);
        assert_eq!(binding(&outer, &inner)?, "Outer");
        Ok::<_, Box<dyn Error + Send + Sync>>(())
    }).await?;
    assert_eq!(binding(&outer, &inner)?, "Outside");
    Ok(())
}
