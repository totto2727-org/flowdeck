# Local HTTP streams for run history and detail

A browser connection receives **current HTML, not a replay of workflow events**. This slice of [L03](system-coverage.md) covers the local Rust HTTP response at `39b555c`. It ends at the event-stream bytes. It does not establish what a browser does with them.

## What a connection receives

Both [history](../../src/features/run_history/sse.rs) and [detail](../../src/features/run_detail/sse.rs) subscribe **before** reading the initial projection. An intervening notification may cause a second patch with identical HTML. The notification tells the route to read again. It does not carry the snapshot to render. See [local run observations](local-run-observation.md) for snapshot ordering and retention.

| Input                                      | `GET /events/history`                                                                               | `GET /events/runs/{id}`                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| New connection                             | All current rows matching this connection's workflow, trigger, and status filters, or the empty row | Current inspector for exactly this ID, or no patch if absent         |
| Run started, completed, failed, or skipped | Refresh, even if the changed run is excluded                                                        | Refresh only for the selected ID and only if retained                |
| Node started or completed                  | No patch                                                                                            | Same selection and retention rules as for a run event                |
| Broadcast receiver reports lag             | Read filtered history again                                                                         | Read the selected run again. A missing run produces no removal patch |
| Idle timeout / closed receiver             | SSE comment / end of stream                                                                         | SSE comment / end of stream                                          |

A reconnect creates a new receiver and repeats the initial read. There is no event-ID cursor. The observed HTTP/1.1 response is `200`, `Content-Type: text/event-stream`, `Cache-Control: no-cache`. Each application frame starts with `event: datastar-patch-elements`. History then sends `data: selector #run-history-body` and `data: mode inner`. Detail omits both directives: the inspector element has ID `run-{id}-inspector`. Each subsequent HTML line begins with `data: elements `. A blank LF line ends the frame. The idle comment is exactly `: \n\n` (colon, space, two LF bytes), not an application event.

## Verification

Run the [finite model](local-sse.fsl) with the [pinned compiler](README.md). Run the [native driver](../../examples/local_sse_conformance.rs) from the repository root with `curl` on `PATH`. The driver needs loopback TCP and real idle time, not browser assets or an external service.

```sh
set -eu
F="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$F")/.." && shasum -a 256 -c SHA256SUMS)
p=docs/formal/local-sse.fsl
"$F" fmt --check "$p"
"$F" check "$p" --strict-tags
"$F" lint "$p"
"$F" verify "$p" --engine explicit --depth 24 --deadlock error
"$F" verify "$p" --engine bmc --depth 10 --deadlock error
cargo clippy --locked --example local_sse_conformance -- -D warnings
cargo run --locked --example local_sse_conformance
```

Explicit search closed at depth 8 with 1,422 states and all ten named witnesses. BMC also verified depth 10. The four invariants check target isolation, unrelated signals, current views, and stream boundaries. The model represents **one connection**, one pending signal, and a categorical projection supplied by the store. It does not model filter parsing, HTML serialization, real queue capacity, or elapsed time. The native workload tests selected behaviors independently rather than interpreting compiler traces.

| Model witnesses                                                     | Native evidence or limit                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OtherRunRefreshesHistory`, `HistoryIgnoresNode`                    | A filtered stream starts empty. Starting a run excluded by its running status still sends an empty patch. Its ten node events produce no extra history frames. Completion yields exactly one matching row. The test ends this observation at the next real keep-alive.                                                           |
| `SelectedNodePatch`, `DetailIgnoresOther`                           | The selected run initially has no steps. Its first node patch shows only `prepare` running. After completion the inspector includes completed step 5. A second inspector, for a different retained run at subscription time, receives no application frame for this workload.                                                    |
| `FreshOnReconnect`, `IdleMissing`                                   | After dropping the original clients, two fresh requests with a nonempty `Last-Event-ID` see terminal history and detail immediately, with no prior patches before the heartbeat. A cron-only filter excludes the manual run. Reconnecting to the evicted ID returns 200 and an idle comment, not a stale inspector or a removal. |
| `QueuedAtInitial`, `LagReprojects`, `MissingOnLag`, `ReceiverEnded` | Model witnesses and route code only. The loopback test does not force the subscribe/read race, an actual lagged route receiver, or closure of its broadcast channel.                                                                                                                                                             |

The driver mounts the shipped route registrations and provides a real `WorkflowService`. A single-thread graph runtime is parked between calls while a separate HTTP runtime stays responsive. This keeps the initial and first-node reads stable without suspending the server. Later detail patches may reflect later state. Assertions use the wire fields, known fixture nodes, and run IDs returned at start, never expected HTML from a renderer. Seven HTTP connections exercise these cases. Six exact keep-alive frames delimit strictly checked prefixes; a short sleep is not evidence of suppression.

Two negative controls distinguished the checks: making history refresh on `NodeHere` violated `IgnoreUnrelated`; changing the mode line of the first real history frame from `inner` to `outer` at the client boundary made the native driver reject it. No production source changed. Other status paths, browser reconnect policy and DOM application, exact timer duration, HTTP chunk boundaries, static assets, and remote deployments remain outside this run.
