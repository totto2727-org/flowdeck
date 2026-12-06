# Managed runtime, hook, and resource teardown

This contract covers the managed workflow executor, commit/ACK ordering, post-ACK `LifecycleHook` isolation, and command-scoped `ResourceStore` teardown in [C09](system-coverage.md#cloudflare-application). The reference is Flowdeck PR #34 at `12e683a5ba9df1563b310ca089cf88de070b2065`.

## Portable rules

| Concern                   | Rule                                                                                                                                                                                                                   |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Intent before side effect | `start` on a `pending` run commits the `running` intent before invoking external effect `A`. An intent commit failure propagates the original `ExternalError` with zero commits and zero external calls.               |
| Boundary restore          | If the `waiting` boundary commit fails after the `running` intent commit, the original `ExternalError` propagates, the scope closes, and a fresh `start` restores from `running` to `waiting` without duplicating `A`. |
| Waiting without resume    | Calling `start` on a `waiting` run does not send `ResumeEvent`, performs zero commits, and invokes zero external effects. Only explicit `resume` advances `waiting` through `B` to `completed`.                        |
| Post-ACK hook isolation   | `LifecycleHook.afterCommit` runs after the durable commit ACK and its failures are logged and swallowed (`Effect.ignoreCause`); a hook failure never rolls back committed state or fails the command.                  |
| Terminal immutability     | `completed` runs reject both `start` and `resume` with `InvalidOperation` before opening the machine, acquiring resources, or committing.                                                                              |
| Scope-local resources     | Each command owns one `ResourceStore` scope that acquires resources lazily and releases them on both success and failure (`created === released`, `activeResources === 0`).                                            |

## Evidence and limits

The [FSL model](managed-runtime-teardown.fsl) closes at depth 5 over 29 finite states (`result: proved`, `closure: true`), checks three domain invariants (`NoResourceLeak`, `EffectsBoundedAndOrdered`, `HookFailureDoesNotRollback`) and one transition property (`TerminalIsImmutable`), and verifies five named witnesses (9 transitions total).

The [conformance driver](../../tests/managed-runtime-teardown.conformance.ts) replays all five witnesses against the shipped [`makeManagedExecutor`](../../src/core/feature/workflow/managed-runtime.ts), [`captureManagedPersistence`](../../src/core/feature/workflow/managed-persistence.ts), and [`ResourceStore`](../../src/core/feature/workflow/resource-store.ts) via `makeHarness()`. Three negative FSL mutations (`external_a_before_intent`, `resource_leak_on_fail`, `hook_failure_fails_cmd`) all return `violated`, and a mutated replay witness expecting `CmdExternalError` on `HookFailureStillCommits` is rejected.

This models a single run with controlled commit and hook faults over an in-memory `Store` fixture. It does not model concurrent multi-activation D1 revision races (covered separately by C08), failed resource initializer retry contention (covered separately by `resource-store.test.ts`), or process crashes inside `afterCommit`.

## Reproduce

Use a locked dependency install and [the pinned compiler](README.md#run-the-model-and-replay-its-witnesses):

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/managed-runtime-teardown.fsl
  mkdir -p tmp/formal-managed-runtime
  output=$(mktemp -d tmp/formal-managed-runtime/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 6 --deadlock error
  "$FSLC" verify "$spec" --engine explicit --depth 6 --deadlock error > "$output/witnesses.json"
  replay=tests/managed-runtime-teardown.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/managed-runtime-teardown.conformance.ts "$replay"
  FLOWDECK_FSL_MRUN_WITNESSES="$output/witnesses.json" vp test run "$replay" \
    src/core/feature/workflow/managed-runtime-ack.test.ts \
    src/core/feature/workflow/managed-runtime.test.ts
)
```
