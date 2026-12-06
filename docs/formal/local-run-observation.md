# Local run notifications and bounded history

A notification describes a change that already happened. It does not freeze the detail returned by a later read. A slow subscriber can receive `RunStarted` and read a completed run, or receive `RunFailed` after the corresponding attempt has left history. This contract covers part of [L05](system-coverage.md) in the local Rust service at `1d65fcd`. It does not describe the Cloudflare event store.

## State before notification

[Start](../../src/workflow.rs) inserts the active snapshot before broadcasting `RunStarted`. A single [driver](../../src/workflow/driver/records.rs) performs the following updates in order. Different runs may interleave.

- Before `NodeStarted`, append a running step to the [snapshot](../../src/workflow_trace.rs). Step ID is one-based within its run, sequence is zero-based, and node execution counts occurrences of that node. A later read may already show the step as completed or failed.
- Before `NodeCompleted`, finish that step and record its traversed node, selected edge if any, and the next current node. A terminal update also sets `Completed` and moves the snapshot to terminal history under the same [write lock](../../src/workflow/state.rs). Send the final `NodeCompleted` before `RunCompleted`. There is no intermediate snapshot with a completed final step on a running run.
- On execution failure, move the run to terminal history and mark the identified active step failed if one exists. Then send `RunFailed`. An unstarted scheduled rejection has no steps and sends only `RunFailed` or `RunSkipped`; see [scheduler admission](local-scheduler.md).

A subscriber receives future broadcasts, not a replay. A lagging receiver can lose a prefix and receive a lag count before the retained suffix. An event is not a durable receipt. One detail read or history view is coherent; a read after receipt is a separate operation. Neither event delivery nor the preceding read holds a lock for the next read.

## Two different orders in history

[History](../../src/workflow/history.rs) gives a run or unstarted attempt an insertion sequence when first retained. Active runs sit outside the bounded terminal ring. Finishing moves an active run into the ring with its original sequence. Appending to a full ring evicts its **oldest terminal insertion**. `history_view` and `list_runs` order surviving entries by **first insertion**, not completion time, wall clock, or UUID. `get_run` returns no snapshot after eviction. The default terminal capacity is 100 and the default event channel capacity is 128; these settings are independent.

With terminal capacity two, start review run A. While A occupies the single execution permit, dispatch three explicit-allow cron attempts B, C, D. Each retains a terminal capacity failure. The views are `[A]`, `[A,B]`, `[A,B,C]`, `[A,C,D]`. An already queued failure for B can still arrive. Complete A: the ring holds D then A, but the public view is **`[A,D]`**. Reading by B or C's ID now returns no snapshot.

## Portable observations

The [model](local-run-observation.fsl) assigns one-based aliases A=1, B=2, C=3, D=4 in creation order. It uses the four-node manual `review-pipeline` for successful execution. The event positions below are part of the test protocol, not revision fields or timing promises.

| Position | Event                                             | Minimum detail position after receipt |
| -------- | ------------------------------------------------- | ------------------------------------- |
| 1        | `RunStarted`                                      | 1                                     |
| 2, 3     | enter, leave `receive`; edge `receive-to-inspect` | 2, 3                                  |
| 4, 5     | enter, leave `inspect`; edge `inspect-to-approve` | 4, 5                                  |
| 6, 7     | enter, leave `approve`; edge `approve-to-archive` | 6, 7                                  |
| 8, 9     | enter, leave `archive`; no outgoing edge          | 8, **10**                             |
| 10       | `RunCompleted`                                    | 10                                    |

The portable JSON object maps each compiler witness name to an ordered array of observations. A notice is `[runAlias,workflowId,fields]`. `fields` is `["start"]`, `["enter",stepId,node]`, `["leave",stepId,node,edgeOrNull]`, `["complete"]`, or `["fail",message]` for these fixtures. Do not copy Rust enum encodings, UUIDs, task tokens, or timestamps.

| Observation                                              | Meaning                                                                                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `["publication",notice,position]`                        | An independent subscriber received the notice, then read detail at `position`. This probes visible ordering, not the private moment of send. A later valid position is allowed. Successive reads must not regress. |
| `["delivery",notice]`, `["missed",n]`                    | The subscriber under test received the notice, or the channel reported `n` missed messages. With capacity two and ten unread events the suffix is positions 9 and 10 after `missed=8`.                             |
| `["read",[eventPosition,detailPosition]]`                | Detail read at an explicit observation point. An old start can read as `[1,10]`; the final node can read as `[9,10]` before consuming `RunCompleted`.                                                              |
| `["poll","Empty"]`                                       | A new subscriber attached after completion has no prior notifications.                                                                                                                                             |
| `["history",[aliases...]]`, `["lookup",[alias,present]]` | Ordered retained entries, or presence by ID after receiving the specified failure notice.                                                                                                                          |

## Verify or compare a port

Use the [pinned compiler](README.md) and the locked Rust toolchain. The [harness](../../tests/local_run_observation_conformance.rs) uses two independent subscribers, the real graph, and public history and detail APIs. Its oracle builds expectations from the compiler witness and the table above, without consulting the service. The `mutate` and `publish` model actions do not pause the native writer. The native adapter waits for the next notification and checks its observable lower bound.

```sh
set -eu
F="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$F")/.." && shasum -a 256 -c SHA256SUMS)
p=docs/formal/local-run-observation.fsl
mkdir -p tmp/local-observation
"$F" fmt --check "$p"
"$F" check "$p" --strict-tags
"$F" lint "$p"
"$F" verify "$p" --engine bmc --depth 8 --property SnapshotFirst --deadlock error
"$F" verify "$p" --engine bmc --depth 8 --property TerminalSuffix --deadlock error
"$F" verify "$p" --engine explicit --depth 48 --deadlock error > tmp/local-observation/proof.json
export FLOWDECK_OBSERVATION_PROOF=tmp/local-observation/proof.json
cargo test --locked --test local_run_observation_conformance -- --ignored
```

To export a native run, set `FLOWDECK_OBSERVATION_OUTPUT` to a **new file** before the test. To verify another implementation's JSON, set `FLOWDECK_OBSERVATION_INPUT` to its transcript instead. Input mode checks all witness names and observations without starting `WorkflowService`. As a negative control, replace the last view of `ReversedFinishOrder` with `["history",[4,1]]`, or change the `archive` leave publication's detail position to 8. Either transcript must fail.

The targeted bounded safety checks for `SnapshotFirst` and `TerminalSuffix` both pass through depth 8. Reachability is checked separately by explicit exploration; the all-goal BMC run did not finish within its deeper time budget. At this revision explicit exploration closed at depth 31 with 331 states, no verifier warnings, and eight witnessed goals. The Rust adapter replayed all eight. The history fixture limits terminal attempts to three and the ring to two slots. The stream fixture bounds notifications at ten; it tests one loss window, not arbitrary receiver schedules. Idle steps allow quiescence and do not prove liveness. This does not cover simultaneous successful drivers, active-step failure causes, repeated-node traces, channel closure, sequence saturation, restart, clock corrections, SSE framing, or a full L05 reimplementation.
