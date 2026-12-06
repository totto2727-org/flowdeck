# Local demo and review workflows

The local Rust `demo-workflow` chooses its branch from a fresh task UUID. The local `review-pipeline` runs four tasks without waiting for approval. Neither is a Cloudflare workflow. The [finite model](local-builtins.fsl) and [public service replay](../../tests/local_builtins_replay.py) cover selected [L06 and L07](system-coverage.md) behaviors at `5e8df9e`.

## Admission and input

| Entry                                               | Accepted input and summary                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manual `demo-workflow`                              | Object with only `label` and unsigned integer `step_delay_ms`. The label must not trim to empty. Its maximum is 80 Unicode scalars **before** trimming. Delay is 100–2000 ms inclusive. Retain the trimmed label and original delay. Summary: `{label} · {delay} ms`. The form default is `{"label":"manual branch run","step_delay_ms":350}`. |
| Manual `review-pipeline`                            | Object with only `subject` and `reviewer`. Each field independently has the same nonblank and 80-scalar rules. Retain both trimmed strings. Summary: `{subject} · reviewer {reviewer}`. The form default is `{"subject":"release candidate","reviewer":"local operator"}`.                                                                     |
| `trigger_schedule("demo-every-10-seconds")`         | `{"label":"scheduled heartbeat","step_delay_ms":250}`. The trigger records this schedule ID. The six-field expression is `*/10 * * * * *` and overlap inherits application policy.                                                                                                                                                             |
| `trigger_schedule("demo-every-15-seconds-overlap")` | `{"label":"overlapping heartbeat","step_delay_ms":250}`. The trigger records this different schedule ID. The expression is `*/15 * * * * *` and overlap is explicitly allowed.                                                                                                                                                                 |

A form default is not an instruction to synthesize missing required input. The replay supplies the documented defaults explicitly. Fixtures include a 100 ms label surrounded by Unicode whitespace, a 2000 ms label of 40 decomposed `e` + combining-acute pairs (80 scalars), and maximum-length review fields. Rejections cover whitespace-only strings, 81 scalars that would fit **after** trimming, delays `99`, `2001` and `100.5`, unknown members, and one workflow's fields sent to the other. A rejected manual request returns `InvalidInput` without retaining a row or broadcasting a start. Review has no registered schedule; using `review-pipeline` as a schedule ID returns `UnknownSchedule` and retains nothing. For overlapping or capacity-limited firings, see the separate [scheduler contract](local-scheduler.md).

## Paths, edges and records

| Workflow                | Executed nodes, in order                                           | Selected edges, in the same order                                                               |
| ----------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Demo, even chooser UUID | `prepare`, `choose_route`, `yes_path`, `converge`, `complete`      | `prepare-to-choose`, `choose-to-yes`, `yes-to-converge`, `converge-to-complete`, none           |
| Demo, odd chooser UUID  | `prepare`, `choose_route`, `fallback_path`, `converge`, `complete` | `prepare-to-choose`, `choose-to-fallback`, `fallback-to-converge`, `converge-to-complete`, none |
| Review                  | `receive`, `inspect`, `approve`, `archive`                         | `receive-to-inspect`, `inspect-to-approve`, `approve-to-archive`, none                          |

An accepted receipt has status `Running`, the start node as its route summary, no current edge, and no steps. For each of the paths above the event order is `RunStarted`, one `NodeStarted` / `NodeCompleted` pair per row of execution, then `RunCompleted`. All events carry the same run ID and workflow ID. A node completion identifies its selected edge or none. In the retained terminal snapshot the `current_node` is the terminal node, but `current_edge` is the **last nonempty edge**. The route summary joins executed node IDs with `->`.

A running step has `{ "input": <normalized input> }` as its entire payload. Its output, edge, duration, and finish time are absent. A completed step retains its one-based step ID, zero-based sequence, node ID, and node execution count (one in these graphs). Its output is exactly `{node} complete for {summary}: {task_token}`. Its payload has exactly these fields:

| Field             | Value after node completion                                                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `input`           | The normalized input used for this run.                                                                                                                                                                                    |
| `task_token`      | This node's fresh UUIDv4 as a lowercase hyphenated string. The output ends with the same token.                                                                                                                            |
| `branch_selected` | `null` before demo chooses, and throughout review. From `choose_route` onward it is `true` for an even chooser UUID, `false` for odd. Parity means the low bit of the chooser token, not the run ID or a later task token. |
| `branch_token`    | `null` in the same pre-choice and review states. From `choose_route` onward it retains the chooser's exact UUID, even when `task_token` has changed.                                                                       |

With local default limits, demo's six registered nodes give a 30-step and 9,000-second run budget; review's four give 20 steps and 6,000 seconds. Both permit five executions per node ID and 300 seconds per node. The replay reads the effective limits and verifies catalog nodes/edges against the union of the model's completed paths. It does not exhaust those budgets. Demo requests its input delay for each node; review requests 250 ms per node. The driver checks that recorded durations agree with their paired timestamps and are not shorter than the requested delay by more than one millisecond (timer resolution). This is a local observation, not an upper latency bound or a promise about wall-clock adjustments.

Sources: [demo](../../src/workflows/demo/definition.rs), [review](../../src/workflows/review/definition.rs), [shared tasks and payload projection](../../src/workflows/task.rs), [step records](../../src/workflow_trace.rs), and [history updates](../../src/workflow/state.rs).

## Verify or replay a port

Use the [pinned FSL compiler](README.md), the locked Rust toolchain, and Python 3.9+. The [Rust observer](../../examples/local_builtins_observer.rs) reads a JSON command, subscribes before calling `start` or `trigger_schedule`, and returns public receipts, notices, step reads and terminal state. It never injects a token, starts a cron timer, or imports the graphs to predict their results.

```sh
set -eu
F="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$F")/.." && shasum -a 256 -c SHA256SUMS)
p=docs/formal/local-builtins.fsl
d=tmp/local-builtins
mkdir -p "$d"
"$F" fmt --check "$p"
"$F" check "$p" --strict-tags
"$F" lint "$p"
"$F" verify "$p" --engine bmc --depth 8 --deadlock error
"$F" verify "$p" --engine explicit --depth 15 --deadlock error > "$d/proof.json"
cargo clippy --locked --example local_builtins_observer -- -D warnings
python3 tests/local_builtins_replay.py "$d/proof.json" --write "$d/observations.json"
python3 tests/local_builtins_replay.py "$d/proof.json" --read "$d/observations.json"
```

`launch` and `fire` bind fixed raw input cases to abstract profiles. Each `finish` state supplies the expected node, edge and branch state. The checker obtains both demo paths and the review path from compiler witnesses, not from the Rust catalog or the chosen edge in a reply. It uses those path templates to check **every accepted run**, including the scheduled ones. Separate fixed tables describe raw requests and expected normalized inputs and summaries. A port can produce the same `catalog` and per-case observations and use `--read`. Concrete UUIDs and timestamps need not match the baseline; their relationships within an observation must match.

Explicit search closed at depth 6 with 80 states and 23 named witnesses. BMC verified depth 8. The first native run observed 24 outcomes and 47 running-step reads. The same trimmed manual request produced chooser UUIDs ending in `…19d8` (yes) and `…8f5f` (fallback). The harness tries that request at most 32 times and fails as inconclusive if either parity is missing. It does not infer coverage from probability. Reversing the modeled branch violated `Branch`. Changing a real projected decision or relabeling a scheduled receipt as manual also failed transcript comparison.

This slice models one successful graph execution or admission rejection at a time. It does not prove UUID distribution or collision freedom, exact timer scheduling, snapshot isolation between notification and subsequent read, simultaneous runs, actual wall-clock cron firings, failure/timeout recovery, or UI behavior. A delayed reader can legitimately see a completed step on receipt of `NodeStarted`; see [run observations](local-run-observation.md).
