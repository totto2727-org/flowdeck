# Pi host sandbox callbacks

This contract covers the run-scoped `PiSandbox` host callback adapter (`makeHarnessSandbox`) in [C12](system-coverage.md#cloudflare-application). The reference is Flowdeck PR #34 at `12e683a5ba9df1563b310ca089cf88de070b2065`. It specifies the adapter boundary over `PiHarness` and `Store`, not live Linux Container filesystems, live LLM inference, or credential isolation.

## Portable rules

| Operation                            | Rule                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ensureSession(runId)`               | Run host initialization, open `harness.pi()`, and read the run from `Store`. Return `ROOT_SESSION` (`"1"`) and the configured model ID with status `completed` or `active`. Map failures to `ExternalError`.                                                                                                                                                                         |
| `submitTurn(runId, {commandId,...})` | Dispatch to `harness.submit` on `ROOT_SESSION` with `operationId: commandId`. Validate the returned `operationId` against `CommandId`; reject invalid IDs with `ExternalError`. Return `running`.                                                                                                                                                                                    |
| `getTurn(runId, commandId)`          | Check `harness.pending({ session: ROOT_SESSION })` first; if present, return `Option.some({ commandId, status: 'running' })` without calling `harness.wait`. Otherwise call `harness.wait` and return `Option.none()` only for `reason === 'not_found'`, `completed` for `done`, `failed` (`sdk_failure`) for other errors, or `ExternalError` on an invalid returned `operationId`. |
| `complete(runId)`                    | Check `harness.pending({ session: ROOT_SESSION })`. Reject with `ExternalError` while any operation is still pending; otherwise return a `completed` session on `ROOT_SESSION`.                                                                                                                                                                                                      |

## Evidence and limits

The [FSL model](pi-host-sandbox.fsl) closes at depth 2 over 88 finite states (`result: proved`, `closure: true`), checks three domain invariants (`AlwaysRootSession`, `PendingBlocksWaitAndComplete`, `AuthoritativeAbsence`), and proves unbounded safety with `induction --k 4`. Twelve named witnesses cover active/completed/faulted `ensureSession`, valid and invalid `submitTurn`, pending-without-wait / `not_found` / `done` / `failed` / invalid-ID `getTurn`, and pending-blocked vs idle `complete`.

The [conformance driver](../../tests/pi-host-sandbox.conformance.ts) bundles [the Workerd probe](../../tests/fixtures/pi-host-sandbox-worker.ts) and replays all twelve witnesses against the shipped [`makeHarnessSandbox`](../../src/core/worker/pi/feature/harness-sandbox.ts) in Miniflare/Workerd with a synthetic `PiHarness` and `Store`. Three negative FSL mutations (`complete_ignores_pending`, `pending_calls_wait`, `failed_becomes_absent`) all return `violated`, and a mutated replay witness expecting `OutSessionCompleted` for `CompleteBlockedByPending` is rejected.

This does not test live Cloudflare Containers, `/workspace/project` Git checkouts, computerd WebSocket upgrades, AI Gateway credentials, or concurrent lock contention across Durable Object activations.

## Reproduce

Use a locked dependency install and [the pinned compiler](README.md#run-the-model-and-replay-its-witnesses):

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/pi-host-sandbox.fsl
  mkdir -p tmp/formal-pi-host
  output=$(mktemp -d tmp/formal-pi-host/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 6 --deadlock error
  "$FSLC" verify "$spec" --engine induction --k 4
  "$FSLC" verify "$spec" --engine explicit --depth 6 --deadlock error > "$output/witnesses.json"
  replay=tests/pi-host-sandbox.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/pi-host-sandbox.conformance.ts "$replay"
  FLOWDECK_FSL_PIHOST_WITNESSES="$output/witnesses.json" vp test run "$replay" \
    tests/development-sdk-boundary.test.ts
)
```
