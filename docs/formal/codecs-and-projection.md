# Value codecs and graph projection

This contract covers strict identity/version codecs in [C04](system-coverage.md#cloudflare-application) and sequence-ordered graph projection in [C07](system-coverage.md#cloudflare-application). The reference is Flowdeck PR #34 at `12e683a5ba9df1563b310ca089cf88de070b2065`.

## Portable rules

| Concern                | Rule                                                                                                                                                                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owned & user IDs       | `RunId`, `ExecutionId`, `EventId`, and `CommitId` require distinct prefixes (`run_`, `execution_`, `event_`, `commit_`) plus a UUIDv4 suffix; reject bare UUIDs and cross-kind prefixes. `WorkflowId` / `GraphId` / `NodeId` / `EdgeId` accept only 1–128 ASCII `[A-Za-z0-9_-]`. |
| Versions               | `WorkflowVersion` uses strict `MAJOR.MINOR.PATCH` SemVer (`Schema.SemVerFromString`), rejecting prefixed strings like `v1`.                                                                                                                                                      |
| Sequence projection    | `projectEvents` orders strictly by numeric `sequence`, ignoring arrival order and wall-clock `createdAt` timestamps. Run-level events without `nodeId` never change node visual state.                                                                                           |
| Edge traversal         | An edge `source -> target` is `traversed: true` if and only if `source` has ever emitted `node.succeeded` and `target` has ever emitted `node.started`. Later retry attempts on `source` never clear traversal.                                                                  |
| Deterministic geometry | `graphToShapes` places node `i` at `(48 + 280 * i, 72)` with size `224 x 100` without mutating the graph definition.                                                                                                                                                             |

## Evidence and limits

The [FSL model](codecs-and-projection.fsl) closes at depth 5 over 960 finite states (`result: proved`, `closure: true`), checks two domain invariants (`EdgeTraversalSoundness`, `StrictCodecAdmission`) and one transition property (`TraversedEdgeMonotonic`), and verifies seven named witnesses.

The [conformance driver](../../tests/codecs-and-projection.conformance.ts) replays all seven witnesses against the shipped [`identity.ts`](../../src/core/feature/workflow/domain/identity.ts) codecs and [`graphToShapes`](../../src/core/feature/workflow/domain/projection.ts), deliberately reversing event delivery order and inverting wall-clock timestamps. Three negative FSL mutations (`accept_cross_kind`, `clear_traversed_on_retry`, `drop_traversed_on_target`) return `violated`, and a mutated replay witness expecting `edgeTraversed: false` on `RetryRetainsTraversedEdge` is rejected.

This does not exhaust every schema field across all HTTP endpoints or D1 list-runs pagination/tie-breaking (tested separately in `src/share/feature/identity/id.test.ts` and `src/core/feature/workflow/domain/model.test.ts`).

## Reproduce

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/codecs-and-projection.fsl
  mkdir -p tmp/formal-codecs-projection
  output=$(mktemp -d tmp/formal-codecs-projection/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 6 --deadlock error
  "$FSLC" verify "$spec" --engine explicit --depth 8 --deadlock error > "$output/witnesses.json"
  replay=tests/codecs-and-projection.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/codecs-and-projection.conformance.ts "$replay"
  FLOWDECK_FSL_PROJ_WITNESSES="$output/witnesses.json" vp test run "$replay" \
    tests/integration/demo-projection.test.ts src/share/feature/identity/id.test.ts
)
```
