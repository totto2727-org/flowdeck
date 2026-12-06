# Verify durable workflow commits

Use this check when you change the workflow `Store.commit` protocol. The [FSL model](durable-workflow-commit.fsl) covers one existing run and two callers. A fresh commit advances the revision once and publishes the snapshot, event batch, and receipt together. The same encoded command returns the original acknowledgement (ACK), even if another commit advances the revision before the read. A rejected batch leaves the durable rows unchanged.

For the whole-project boundary, including the separate local cockpit, see the [reimplementation contract](system-boundary.md) and [coverage inventory](system-coverage.md). For the executable browser and private Control contract, see [public admission and run lifecycle](public-control.md). For strict identity/version codecs and sequence-ordered graph projection, see [codecs and graph projection](codecs-and-projection.md). For error propagation and diagnostic ownership across two actual Workflow service bindings, see [Workflow RPC results](workflow-rpc-boundary.md) and [RPC boundary extensions](rpc-boundary-extensions.md). For managed executor commit/ACK ordering, post-ACK hook isolation, and resource teardown, see [Managed runtime teardown](managed-runtime-teardown.md). For the run-scoped PiHarness sandbox callback adapter, see [Pi host sandbox callbacks](pi-host-sandbox.md). For the Cloudflare inactivity timeout and rescheduling contract, see [Workspace lease](workspace-lease.md). For the distinct optional checkpoint and request-receipt protocol, see [ClusterMachine storage](cluster-storage.md) and [populated migration](cluster-migration.md). For the optional typed Workers AI text adapter, see [Workers AI text port](workers-ai-text.md). For the optional DO-only Worker-shell workspace and shell boundary, see [Worker-shell runtime](worker-shell-runtime.md). For offline Worker topology and CI deployment gating, see [deployment topology](deployment-topology.md). For the composed end-to-end Cloudflare trace, see [Cloudflare cross-boundary trace](cloudflare-cross-boundary.md). For the retained Rust service, see [local scheduler admission and overlap](local-scheduler.md), [run event and history observations](local-run-observation.md), [local HTTP event streams](local-sse.md), [local navigation and launcher forms](local-navigation.md), [local demo and review workflows](local-builtins.md), [local translation file and session boundaries](local-translation.md), [typed resource lifetimes](local-resources.md), and [jcode SDK process, session and turn ownership](local-jcode-sdk.md). None of these models specifies the whole project.

## Run the model and replay its witnesses

Run from the repository root with the locked Vite+ dependencies installed. Use `fslc 5.3.0` from the approved bundle at source commit `b08e371622f114665a1d928170cdfe926cc39952`. Verify the bundle checksums before running the compiler. Set `FSLC` to its absolute executable path if the bundle is not in the default cache location.

```sh
FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$FSLC")/.." && shasum -a 256 -c SHA256SUMS)
"$FSLC" --version

spec=docs/formal/durable-workflow-commit.fsl
mkdir -p tmp/formal-persistence
"$FSLC" fmt --check "$spec"
"$FSLC" check "$spec" --strict-tags
"$FSLC" lint "$spec"
"$FSLC" verify "$spec" --engine bmc --depth 8 --deadlock error
"$FSLC" verify "$spec" --engine explicit --depth 20 --deadlock error \
  > tmp/formal-persistence/witnesses.json
```

Require no lint findings and no verifier warnings. The bounded check must return `verified`. The explicit check must return `proved` and `closure: true`. A result of `verified` with `closure: false` is only a bounded check.

Replay the compiler's shortest path to each named reachable state. The opt-in harness uses the checked-in Vite configuration. Copy it to a temporary test file for this run only.

```sh
(
  set -eu
  replay=tests/integration/durable-workflow-commit.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/integration/durable-workflow-commit.conformance.ts "$replay"
  FLOWDECK_FSL_WITNESSES=tmp/formal-persistence/witnesses.json vp test run "$replay"
)
```

The [harness](../../tests/integration/durable-workflow-commit.conformance.ts) creates a fresh workerd D1 database for each trace and applies the maintained migrations. It runs the real Alchemy-backed Store. It compares the visible revision, snapshot, events, conflicts, and returned receipt fields with the model. To separate a durable batch from its ACK, the harness lets D1 finish the batch and pauses the caller before its receipt read. The lost-reply step interrupts that caller. A separately constructed Store reads the same D1 database.

The baseline closed at depth 12 with 41,059 distinct model states. The opt-in test replayed eight shortest paths, with 25 transitions in total. These are selected traces, not an exhaustive implementation test.

## Match changes to the source

Last checked against the persistence implementation at `f6ad29c567426a64e9940684aacd35104b741984`. When a source below changes, review the corresponding model transition and rerun model verification and witness replay. Update this source revision only after the model describes the new behavior.

| Model behavior                                                                                                            | Implementation witness                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh commit on a matching revision. Checkpoint, receipt, and complete event batch advance together.                      | [`prepareCommit` and `makeCommit`](../../src/core/feature/workflow/services/d1-store-commit.ts); the `runs`, `run_states`, `commit_receipts`, and `run_events` tables in [the D1 schema](../../schema/schema.hcl).                                                                           |
| Exact replay takes precedence over revision and terminal checks. A different encoded command with the same key conflicts. | `commit_idempotency_guard` and `commit_revision_guard` in [the trigger definitions](../../schema/triggers.hcl); [receipt insert](../../src/core/feature/workflow/services/queries/insert-receipt.sql) and [event insert](../../src/core/feature/workflow/services/queries/insert-event.sql). |
| Read the original ACK after the batch. Reply loss does not undo a committed batch.                                        | [ACK read](../../src/core/feature/workflow/services/queries/get-ack.sql); [managed persistence](../../src/core/feature/workflow/managed-persistence.ts); [workflow restoration tests](../../tests/integration/d1-workflow-restoration.test.ts).                                              |
| A stale writer or an event ID collision rolls back the batch. A rejected commit ID remains available.                     | [D1 store tests](../../tests/integration/d1-workflows.test.ts); the event primary key and receipt revision index in [the D1 schema](../../schema/schema.hcl).                                                                                                                                |

To check that an invariant detects a broken model, copy the spec into `tmp/formal-persistence/` and change one guard or effect. Run `"$FSLC" verify PATH --engine explicit --depth 5` with the copy's path. Check for `violated`, then examine the emitted trace. The initial check found counterexamples for an early ACK, a stale writer, a changed replay, an ACK read from the latest receipt rather than the original, a fresh write after termination, a dropped event, and an event left visible after a rejected batch.

## Scope limits

The model projects seven representative command bodies onto five receipt keys and four event IDs. The largest command contains two events. It assumes a D1 batch is indivisible and enumerates the orders of the modeled steps. It does not model SQL execution within a batch. The replay exercises the actual D1 batch and migration in workerd, but does not restart a full Workflow Worker. The separate restoration tests exercise reopening the workflow runtime over its committed state.

This check starts inside the Store with a valid run and command. Public [frontend routes](../../src/core/worker/frontend/feature/effect-ui/routes.ts), [Control routes](../../src/core/worker/control/feature/router.ts), and their access checks are outside the model. The model does not cover identity decoding, missing runs, the opt-in ClusterMachine store, D1 service failures, or external side effects.
