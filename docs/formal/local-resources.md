# Local live resources: lookup, borrowing and task scope

A resource has two distinct lifetimes. Removing its scope makes the value unavailable through the **store**, but does not invalidate an `Arc` already returned to a caller. The same key can immediately hold a replacement after quiescent removal. The old and new borrowers can then use different live values at the same time.

This L09 slice covers the [public `workflow-resources` crate](../../crates/workflow-resources/src/lib.rs) only. It does not cover `graph-flow-jcode`, a provider session API, Cloudflare storage or automatic run cleanup. The [finite model](local-resources.fsl) and [Rust integration test](../../crates/workflow-resources/tests/local_resources_conformance.rs) are independent: no store implementation, hidden entries, lock counters or model transition functions are imported into the oracle.

## Observable contract

| Operation                   | What a caller can observe                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Look up a value             | `get::<T>(&key)` returns `None` before publication. Within one store, identity includes the scope variant and its ID if applicable, the name and Rust type `T`. Independently constructed equal keys alias. Same name and scope with a different type produces independent values, not a type mismatch error. `Run("shared-id")` and `Session("shared-id")` remain distinct. `Application` has no ID.                                 |
| Publish or retry            | The initializer's `Err` is returned to that caller, and no value is visible through `get`. The next attempt can succeed. Once published, `get_or_try_init` returns the same allocation without invoking the supplied closure, even one that would return an error. The test counts actual invocations and uses `Arc::ptr_eq`, not equality of displayed values.                                                                       |
| Remove an exact scope       | With initialization quiescent for that scope, removal clears all its tested names and types without disturbing another run, session or application scope. Removing the same scope twice before repopulation has no further effect. Removing an unused scope does nothing to the observed keys.                                                                                                                                        |
| Keep and release a borrower | Lookup after removal returns `None` even while the original borrower still works. Reinitialization creates a different allocation. With no other owner of the old allocation, its `Weak` no longer upgrades after dropping the old borrower; if the original value is still published, it does upgrade. No stable pointer address, reference count or destructor timing in another application is specified.                          |
| Resolve the current store   | `current_resources()` returns `OutsideExecutionScope` when unbound. An awaited nested `with_resources` uses the inner store, not an overlay on the outer one. The outer binding resumes when the inner future returns. An ordinary `tokio::spawn` does not inherit its parent's binding; a child explicitly wrapped with `with_resources` sees that store. Application scope means _within this store_, not a process-wide singleton. |

The task trace samples `outside → outer → inner → bare child (outside) → explicitly bound child (outer) → inner → outer → outside`. The observer checks store identity and data: the same application key has different values in outer and inner, and an outer-only key is absent in the inner store. A separate native probe suspends a nested scoped future, checks the outer binding between polls, drops the suspended future, and checks the binding again. This is not a general cancellation or panic guarantee.

## Verification and limits

The model selects one primary run key and one peer: an equal key, a different type, a different name, another run ID, a session with the same ID, or an application key. It bounds the workload to one initial generation with an optional failed attempt, publication of a peer, a cache hit, one owned or unrelated scope removal (optionally repeated), and an optional replacement. The alternative task trace uses two distinct stores. Only meaningful observations are compared: lookups and borrowers for the store traces, current binding for the task trace. The model does not predict hash layout, allocation of empty entries, scheduling or time.

Explicit search closed at depth 8 with **117 states, six named invariants and 17 reachable witnesses**. Depth-10 BMC passed. The Rust test replays **88 witness actions** against the public API, checking both typed lookups and the borrower's value after each store operation. It separately checks the typed failure, initializer bypass and public pointer identities.

Two additional **native-only** contention trials hold a first initializer behind a channel gate. A second caller announces its attempt on the same typed key. A third caller initializes a different Rust type under the same domain key and must complete before the gate opens. If the first initializer succeeds, the second caller gets its `Arc` without initializing; if it fails, the second caller's initializer runs and publishes its value. Messages order the experiment; the watchdog detects stalls, not latency. The tests do not claim that the waiter parked inside a particular lock, that every interleaving was explored or that admission is fair.

Three negative controls distinguish the observations. Treating a run and session with the same ID as one removal scope violates `ScopedRemoval`. Substituting an inherited parent binding for the bare-child witness fails real Tokio replay. Replacing the type discriminator with one constant in a **disposable crate copy** fails native replay when both Rust types use one domain key. Give a modified copy its own `CARGO_TARGET_DIR`: sharing the normal target can leave a mutant library in the positive replay cache.

**Not established:** behavior when removal races initialization (the API requires the owner to quiesce first), recursive initialization of one key, poisoned locks, deadlock freedom, wait fairness, process restart or serialization, arbitrary future cancellation, or whether application callers release scopes at an appropriate time. These are not consequences of the finite closure or of the separate contention trials.

## Replay offline

Use the cached pinned compiler and locked Rust dependencies from the repository root. Cargo runs the eight existing crate tests, two new native probes and the normally ignored witness replay. No credentials, provider, network, or live service are needed.

```sh
set -eu
F="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$F")/.." && shasum -a 256 -c SHA256SUMS)
p=docs/formal/local-resources.fsl
d=tmp/local-resources
mkdir -p "$d"
"$F" fmt --check "$p"
"$F" check "$p" --strict-tags
"$F" lint "$p"
"$F" verify "$p" --engine bmc --depth 10 --deadlock error
"$F" verify "$p" --engine explicit --depth 15 --deadlock error > "$d/proof.json"
FLOWDECK_RESOURCE_PROOF="$PWD/$d/proof.json" cargo test --offline --locked -p workflow-resources -- --include-ignored
cargo clippy --offline --locked -p workflow-resources --test local_resources_conformance -- -D warnings
```
