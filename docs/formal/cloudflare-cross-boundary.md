# Cloudflare cross-boundary trace

This contract composes the verified Cloudflare slices into one executable end-to-end trace across [C01, C06, C07, C08, C09, and C10](system-coverage.md#cloudflare-application) at Flowdeck PR #34 (`12e683a5ba9df1563b310ca089cf88de070b2065`).

## Composed sequence

1. **Access denial (C01)**: `authorizeAccess` rejects an absent token with HTTP `401` (`AccessDenied`) and **zero** downstream Control or D1 calls.
2. **Create with lost dispatch (C06/C08)**: `createRun` persists the versioned `demo` (`1.0.0`) run at revision `0` (`pending`) in Workerd D1 before dispatching, then the disconnected workflow binding fails with `ExternalError`; the pending run remains durably visible.
3. **Recovery to waiting (C07/C09/C10)**: `startRun` restores the persisted `pending` run by its stored version and graph, executes `prepare`, persists `waiting` at `approval`, and projects edge `prepare -> approval` as traversed.
4. **Explicit approval resume (C07/C09/C10)**: `resumeRun` advances `approval -> publish` to `completed`, projecting both edges as traversed.
5. **Terminal rejection (C08/C09)**: a subsequent `resumeRun` on the completed run fails with `InvalidOperation` without mutating persisted state or projected edges.

## Evidence and limits

The [FSL model](cloudflare-cross-boundary.fsl) closes at depth 6 over 18 finite states (`result: proved`, `closure: true`), checks two domain invariants (`DeniedMakesZeroDownstreamCalls`, `TraversalMatchesStage`) and one transition property (`CompletedIsTerminal`), and verifies the composed trace witness.

The [conformance driver](../../tests/integration/cloudflare-cross-boundary.conformance.ts) replays the witness against real Workerd D1 with maintained migrations, [`authorizeAccess`](../../src/core/worker/frontend/access-auth.ts), [`createRun`](../../src/bridge/workflow/core/feature/workflow.ts), [`startRun`/`resumeRun`](../../src/user-land/workflow/demo/feature/demo.ts), and [`graphToShapes`](../../src/core/feature/workflow/domain/projection.ts). Three negative FSL mutations (`denied_calls_downstream`, `waiting_skips_prepare`, `terminal_reopens`) return `violated`, and a mutated replay witness expecting `publishTraversed: false` at completion is rejected.

This is local Workerd/D1 cross-boundary evidence, not a live Cloudflare deployment, live Access policy check, live Container workspace, or independent second-language implementation.

## Reproduce

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/cloudflare-cross-boundary.fsl
  mkdir -p tmp/formal-xcf
  output=$(mktemp -d tmp/formal-xcf/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 8 --deadlock error
  "$FSLC" verify "$spec" --engine explicit --depth 8 --deadlock error > "$output/witnesses.json"
  replay=tests/integration/cloudflare-cross-boundary.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/integration/cloudflare-cross-boundary.conformance.ts "$replay"
  FLOWDECK_FSL_XCF_WITNESSES="$output/witnesses.json" vp test run "$replay"
)
```
