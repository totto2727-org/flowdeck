# RPC boundary extensions: interruption, malformed wire, and domain classification

This companion to [Workflow RPC results](workflow-rpc-boundary.md) covers the remaining locally verifiable [C05](system-coverage.md#cloudflare-application) boundary rules at Flowdeck PR #34 (`12e683a5ba9df1563b310ca089cf88de070b2065`): pure interruption preservation, malformed peer wire rejection without secret reflection, and full domain-error RFC 9457 classification.

## Portable rules

| Concern                | Rule                                                                                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure interruption      | `rpcResponse` preserves `Cause.hasInterruptsOnly` as pure interruption (`Effect.interrupt`) with zero error log entries and no RFC 9457 Problem Details envelope.                                                    |
| Malformed peer replies | `rpcResult` rejects non-text values, invalid JSON, malformed `Result` envelopes, and non-RFC-9457 problem bodies with `ExternalError(kind: 'service')` without retaining peer secret bytes.                          |
| Domain classification  | `Conflict` -> `conflict`, `InvalidOperation` -> `invalid-operation`, `InvalidSnapshot` -> `invalid-snapshot`, `SchemaError` -> `invalid-request`, logged once at the responder with zero secret leakage on the wire. |

## Evidence and limits

The [FSL model](rpc-boundary-extensions.fsl) closes at depth 1 over 11 finite states (`result: proved`, `closure: true`), checks three domain invariants (`NeverLeakSecret`, `PureInterruptPreserved`, `MalformedWireRejected`), proves unbounded safety with `induction --k 4`, and verifies nine named witnesses.

The [conformance driver](../../tests/rpc-boundary-extensions.conformance.ts) replays all nine witnesses against [`rpcResponse`](../../src/core/feature/workflow/rpc/boundary.ts) and [`rpcResult`](../../src/core/feature/workflow/rpc/boundary.ts) with an embedded secret sentinel. Three negative FSL mutations (`interrupt_logs_error`, `bad_json_leaks_secret`, `bad_problem_succeeds`) return `violated`, and a mutated replay witness expecting `OutValue` on `RejectBadJsonWire` is rejected.

## Reproduce

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/rpc-boundary-extensions.fsl
  mkdir -p tmp/formal-rpc-ext
  output=$(mktemp -d tmp/formal-rpc-ext/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 4 --deadlock error
  "$FSLC" verify "$spec" --engine induction --k 4
  "$FSLC" verify "$spec" --engine explicit --depth 4 --deadlock error > "$output/witnesses.json"
  replay=tests/rpc-boundary-extensions.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/rpc-boundary-extensions.conformance.ts "$replay"
  FLOWDECK_FSL_RPCEXT_WITNESSES="$output/witnesses.json" vp test run "$replay" \
    src/core/feature/workflow/rpc/boundary.test.ts
)
```
