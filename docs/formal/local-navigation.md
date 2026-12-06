# Local navigation and launcher form

Flowdeck selects the workflow and run from the **path**. History filters affect the table, not the selection. The [finite model](local-navigation.fsl) and its [HTTP replay](../../tests/local_navigation_replay.py) cover part of [L02](system-coverage.md) in the local Rust cockpit at `89793bd`.

## Select a page

Let `P` be `/workflows/{workflow}/runs/`. The [page routes](../../src/app/routes.rs) and [navigation functions](../../src/app/navigation.rs) distinguish four cases:

| Request                        | Response                                                                                                                                                                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/` or `/workflows/{workflow}` | `307` to the newest retained run for that workflow by `started_at`, or to `P` if it has none. `/` selects `demo-workflow`.                                                                                                               |
| `P` without its final slash    | `307` to `P`, even when a run exists. In that case requesting `P` takes another redirect.                                                                                                                                                |
| `P`                            | If there is a retained run of this workflow, `307` to its newest ID. Otherwise render the idle graph and form after checking the query.                                                                                                  |
| `P{id}`                        | Render that retained run, not the newest. A run from another workflow, an absent ID, an extra path segment, or an unknown workflow gives a `404` document. Its refresh target after two seconds and its fallback link both point to `/`. |

With a [decodable query](../../src/features/run_history/filter.rs), redirect locations put non-default fields in this order: `history_workflow`, `history_trigger`, `history_status`. Workflow IDs must be registered. Triggers are `manual` and `cron`; statuses are `running`, `completed`, `failed`, and `skipped`. Comparison is case-sensitive. Missing, `all`, and unrecognized values mean no restriction for that field. Unrelated query parameters disappear. The document route compares the raw query string to the canonical string. Reordering fields or percent-encoding the `c` in `completed` therefore redirects even if the values mean the same thing. A missing exact run gives 404 before this canonical redirect.

**Repeated recognized keys are not invalid scalar values.** In the native run, `GET /workflows/demo-workflow/runs/?history_status=running&history_status=failed` returned `500` with `internal server error`. The replay records this specific behavior, not a recommendation to use 500 or a claim about every malformed URL.

The [rendered page](../../src/app/page.rs) initializes the selected ID and graph, one launcher for the selected workflow, and the workflow's default input, not the selected run's submitted input. On an idle page there is no run ID or inspector subscription. For a completed demo run the replay checks the inspector ID, its subscription, trace selection (`complete`, step `5`), history form action, and ordered table rows independently of one another. The completed run can remain selected even when the history filter hides every row.

## Submit a run

The [launcher action](../../src/features/workflow_launcher/action.rs) consumes a JSON body on `POST /actions/runs`. `selectedWorkflowId` and `input` are required. The optional string signals `historyWorkflowFilter`, `historyTriggerFilter`, and `historyStatusFilter` use the same value normalization as the page query.

| Case exercised                                            | HTTP response                                                                                                                                                                                                                                                                     | Effect on retained state                                                                                                  |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Valid demo input                                          | `200 text/event-stream`. A single `datastar-patch-elements` frame selects `body`, uses mode `append`, and appends `<script data-effect="el.remove()">window.location.assign("URL")</script>`. `URL` is the new run's exact path and normalized filter suffix. No HTTP `Location`. | One new manual demo run. Surrounding spaces in its label are trimmed. The opaque ID in the frame equals the new row's ID. |
| Well-formed signals, blank demo label or unknown workflow | `200 text/event-stream`. One `datastar-patch-signals` frame contains a JSON `requestMessage` describing the rejection. No navigation script.                                                                                                                                      | No new row and no change to the previously retained row.                                                                  |
| Malformed JSON, absent required `input`, or `text/plain`  | `400 text/plain` with an extraction diagnostic, not an SSE feedback event.                                                                                                                                                                                                        | No change to retained state.                                                                                              |

The HTTP client does not execute the script. Success proves that the server supplied a navigation instruction after accepting the request, not that a browser applied it.

## Verify the slice

Use the [pinned FSL compiler](README.md), the repository's Rust toolchain, the Topcoat CLI compatible with the locked 0.5.0 crates, and Python 3.9+ on a POSIX host. Topcoat may need network access on the first asset build. No running Flowdeck service or browser is needed.

```sh
set -eu
F="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$F")/.." && shasum -a 256 -c SHA256SUMS)
p=docs/formal/local-navigation.fsl
mkdir -p tmp/local-navigation
"$F" fmt --check "$p"
"$F" check "$p" --strict-tags
"$F" lint "$p"
"$F" verify "$p" --engine bmc --depth 5 --deadlock error
"$F" verify "$p" --engine explicit --depth 10 --deadlock error > tmp/local-navigation/proof.json
cargo clippy --locked --example local_navigation_host -- -D warnings
python3 tests/local_navigation_replay.py tmp/local-navigation/proof.json
```

Explicit search closed at depth 3 with **304 states**. All **26** named shortest traces were reached; BMC verified depth 5. Each trace gets a fresh [Rust host](../../examples/local_navigation_host.rs) with the real discovered routes, scheduler disabled, a real `WorkflowService`, and a loopback listener. Topcoat asset IDs depend on the compilation target. To make server-rendered pages work, the replay registers the host as a binary in a temporary copy of the Cargo manifest, then bundles **that binary** with the official CLI. It neither replaces the renderer nor invents a manifest of asset IDs.

The replay sends **49 HTTP requests**, never follows redirects automatically, and parses response headers, HTML attributes, embedded signal JSON, or exact SSE bytes. It reads back public `list_runs` state through the host's separate stdin probe. The probe waits for completion before the next request so snapshots are stable. The input and expected normalized row are distinct. IDs are bound from retained state, not guessed from the response. No application filter, renderer, URL helper, or launcher implementation is called to calculate expectations.

Two negative controls distinguish these checks. Removing the wrong-owner guard from a temporary model violated `WorkflowIsolation`. Changing the expected `BrokenSignal` result in a copy of the proof from `BadRequest` to `InputFeedback` failed replay: the real endpoint returned 400, not 200. Neither control changes the application.

The finite domain contains the demo and review pages, zero to two manual demo runs with distinct acceptance times, fixed query spellings, and selected invalid submissions. It does not cover tied timestamps, other workflows' submissions, every spelling or duplicate parameter, all input limits, active-run capacity, concurrent submissions or eviction, browser form validation, script execution, visual layout, or remote workers. The SSE subscriptions named in the HTML have a [separate wire contract](local-sse.md).
