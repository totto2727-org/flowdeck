# Worker-shell DO-only runtime

This contract covers the optional DO-only Worker-shell backend in [C15](system-coverage.md#cloudflare-application). The reference is Flowdeck PR #34 at `12e683a5ba9df1563b310ca089cf88de070b2065`. It specifies the Durable Object local workspace and shell boundary (`makeWorkerShellWorkspace`, `makeWorkerShellPiSdk`), not a Linux Container or outbound shell environment.

## Portable rules

| Concern               | Rule                                                                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Isolated DO-only host | Construct `WorkerShellBackend` with `egress: { mode: 'none' }`, no Linux Container provisioning, no outbound network calls, and no workflow `Store` reads or writes.     |
| No computerd upgrade  | `makeWorkerShellPiSdk().fetch(request)` always returns HTTP `404` (`Not found`). `lifecycle.start()` registers zero scheduled jobs and is repeatable across Scopes.      |
| Scope vs durable data | Closing an Effect `Scope` disposes only in-memory `PiHarness` and workspace client handles. Durable SQLite files written in one Scope remain readable in a fresh Scope.  |
| Local shell execution | Supported DO-local commands (e.g. `cat /persist.txt`) execute against durable SQLite files and return `exitCode: 0`, `stderr: ""`, and the persisted file content.       |
| Unsupported host bins | Commands absent from the DO-local shell (e.g. `node --version`) fail with `exitCode: 127`, empty `stdout`, and a diagnostic naming the command without mutating storage. |

## Evidence and limits

The [FSL model](worker-shell-runtime.fsl) closes at depth 4 over 23 finite states (`result: proved`, `closure: true`), checks two domain invariants (`IsolatedDoOnlyBackend`, `OutcomeSoundness`) and one transition property (`DurableFileSurvivesScope`), and proves unbounded safety with `induction --k 4`. Four named witnesses (8 transitions) cover repeated SDK initialization across Scopes, durable write followed by fresh-Scope read, supported shell execution over persisted files, and unsupported command exit `127` after persistence.

The [conformance driver](../../tests/worker-shell-runtime.conformance.ts) replays all four witnesses against the shipped [`makeWorkerShellPiSdk`](../../src/core/worker/pi/worker-shell-runtime.ts) and [`makeWorkerShellWorkspace`](../../src/core/worker/pi/feature/worker-shell.ts) inside real Workerd SQLite Durable Object storage with an outbound-blocking `outboundService` and an unexpected-access `Store`. Three negative FSL mutations (`outbound_egress`, `file_lost_on_read`, `unsupported_succeeds`) all return `violated`, and a mutated replay witness expecting `ExecOk` for `UnsupportedCommandAfterPersist` is rejected.

This contract covers the DO-local workspace, shell execution, and SDK initialization boundary. It does not compare common-port parity against a live Linux Container, test live LLM inference through `PiHarness`, or verify cold Durable Object eviction/restart outside Miniflare's SQLite host.

## Reproduce

Use a locked dependency install and [the pinned compiler](README.md#run-the-model-and-replay-its-witnesses):

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/worker-shell-runtime.fsl
  mkdir -p tmp/formal-worker-shell
  output=$(mktemp -d tmp/formal-worker-shell/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 8 --deadlock error
  "$FSLC" verify "$spec" --engine induction --k 4
  "$FSLC" verify "$spec" --engine explicit --depth 8 --deadlock error > "$output/witnesses.json"
  replay=tests/worker-shell-runtime.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/worker-shell-runtime.conformance.ts "$replay"
  FLOWDECK_FSL_SHELL_WITNESSES="$output/witnesses.json" vp test run "$replay" \
    src/core/worker/pi/worker-shell-runtime.test.ts
)
```
