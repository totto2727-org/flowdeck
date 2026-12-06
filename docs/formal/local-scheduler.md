# Local scheduler admission and overlap

A scheduled firing can **start**, **skip**, or **fail without starting**. All three produce a run ID and a history entry. A rejected manual start produces neither. This contract covers the local Rust service at `0e66e7d`, not the Cloudflare application. It specifies part of [L01, L04, and L05](system-coverage.md). The [finite model](local-scheduler.fsl) starts at dispatch, not at the wall clock.

## Clock and dispatch

Both [registered schedules](../../src/workflows/demo/definition.rs) target `demo-workflow` and supply `step_delay_ms: 250`. Callers of `trigger_schedule(id)` do not supply input.

| ID                              | UTC cron, seconds first | `label`                 | Overlap policy                                              |
| ------------------------------- | ----------------------- | ----------------------- | ----------------------------------------------------------- |
| `demo-every-10-seconds`         | `*/10 * * * * *`        | `scheduled heartbeat`   | Inherit the application policy, default `SkipWhileRunning`. |
| `demo-every-15-seconds-overlap` | `*/15 * * * * *`        | `overlapping heartbeat` | Always `AllowOverlap`.                                      |

With the dispatcher enabled, [bootstrap](../../src/workflow/bootstrap.rs) validates the schedule list: nonempty, unique IDs, registered workflow, available and valid fixed input, and parseable cron with a required seconds field. The [dispatcher](../../src/workflow_scheduler.rs) prepares the schedules again and starts one worker per schedule. Each worker computes the first occurrence **strictly after** the current UTC time, sleeps for that delay, and calls `trigger_schedule`. It computes the next occurrence from a fresh clock read after the call returns, not from the previous due time. Missed intervals are not queued. Returning a retained `Skipped` or `Failed` snapshot does not stop the worker. A worker error ends the dispatcher; dropping its worker set aborts the other schedule workers, not drivers already started by the service.

Disabled mode skips schedule validation at service construction. `run_scheduler` remains pending without starting workers. Direct `trigger_schedule` and manual `start` still perform normal admission. Neither service construction nor direct dispatch requires running the clock loop.

## Admission in order

1. Resolve the schedule ID. An unknown ID returns `UnknownSchedule` without a record or event. Obtain the workflow-owned input and resolve the schedule's explicit or inherited policy.
2. For `SkipWhileRunning`, atomically claim the **schedule ID**, not the workflow ID. If it is already claimed, retain a new `Skipped` attempt immediately. Do not check global capacity or release the other caller's claim. An allow-policy firing does not claim an ID.
3. Use the shared [start boundary](../../src/workflow.rs). Resolve the workflow and parse its input before trying to acquire a [global permit](../../src/workflow/run_group.rs). Manual calls with an unknown workflow or invalid input fail before checking capacity. The service has a positive capacity limit (default 100). All workflows and triggers on that service compete for the same permits. Admission does not wait for a free permit.
4. If no permit is available, manual start returns `ActiveRunLimit { limit }` without a record or event. A scheduled start releases any claim it acquired and retains a new `Failed` attempt instead. For other **returned** start errors, release the acquired claim and propagate the error. Do not convert an unrelated error to a failed cron attempt.
5. On success, save the session and insert the `Running` snapshot. Publish `RunStarted`, spawn the driver with the permit, and return the initial snapshot. Do not wait for the graph to finish.

The [unstarted-attempt path](../../src/workflow/schedule_attempt.rs) retains the fixed input and `Cron { schedule_id }` in both rejection snapshots. Each has a fresh opaque ID, no current node or edge, empty traversals and steps, equal start and finish times, and zero duration. A skip retains reason `the previous run for this schedule is still running` and publishes `RunSkipped`. A capacity failure retains `active workflow run limit reached: N` and publishes `RunFailed`. The route summary is `Skipped: REASON` or `Failed: MESSAGE`. Insert the terminal attempt **before** the corresponding best-effort notification. It is subject to terminal history retention. A retry is a new firing, not an idempotent lookup.

### Where concurrent callers can disagree

| Situation seen by the caller                                                         | Result                                                                                                                              |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Same skip-policy ID is claimed and the group is full                                 | `Skipped`, not a capacity failure.                                                                                                  |
| Same skip-policy ID is claimed, but the claimant has not yet acquired a permit       | `Skipped` is possible even if that claimant later fails to start.                                                                   |
| Distinct schedule IDs target the same workflow                                       | No cross-ID skip. The second still needs a global permit.                                                                           |
| Allow-policy ID fires twice                                                          | Both can start with two free permits. With only one free permit the second can get a retained capacity failure.                     |
| A protected firing is denied for capacity, then retries while capacity is still full | A new `Failed` record, not a `Skipped` record, if nobody else claimed the ID in between.                                            |
| The old driver's terminal snapshot or event is visible                               | Not proof of free capacity or a free claim. A new firing can still skip, or can acquire the released ID and then fail for capacity. |

The [driver](../../src/workflow/driver/records.rs) updates history and sends its terminal event before releasing the schedule ID. The permit drops when the driver exits. After normal completion or a recorded execution failure **and cleanup**, both gates can admit another firing. This is not a guarantee about cancellation while an admission future is suspended, an aborted driver, or a process restart. Claims, permits, and history are in memory.

## Model check and Rust replay

Use the `fslc 5.3.0` bundle pinned in the [formal verification guide](README.md) and the repository's locked Rust toolchain. Run from the repository root:

```sh
set -eu
F="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
(cd "$(dirname "$F")/.." && shasum -a 256 -c SHA256SUMS)
p=docs/formal/local-scheduler.fsl
mkdir -p tmp/local-scheduler
"$F" fmt --check "$p"
"$F" check "$p" --strict-tags
"$F" lint "$p"
"$F" verify "$p" --engine bmc --depth 8 --deadlock error
"$F" verify "$p" --engine explicit --depth 16 --deadlock error > tmp/local-scheduler/proof.json
FLOWDECK_SCHEDULER_PROOF=tmp/local-scheduler/proof.json \
  cargo test --locked --test local_scheduler_conformance --test workflow_history -- --include-ignored
```

The model bounds global capacity to one or two, enough to distinguish a same-ID collision, a full shared group, and concurrent starts. `claim` separates taking an ID from admitting a run. `finish` combines terminal cleanup when no intervening caller observes it. `releaseBeforeExit` and `exitDriver` expose the interval between ID release and permit release. `inherited`, `explicit`, and `manual` count admitted drivers before modeled cleanup. `retiring` counts drivers that released a claim but still hold a permit. These are not history counts. Other storage delays, driver internals, and the order of replies from racing callers are not modeled.

At this revision BMC verified depth 8. Explicit exploration closed at depth 9 with 312 distinct model states, no warnings or deadlocks, and all 14 named reachability witnesses. The [Rust harness](../../tests/local_scheduler_conformance.rs) reads this closure report and replays 11 witnesses against fresh `WorkflowService` instances. It combines `claim` plus `admitClaim` into the one public call and compares replies, per-trigger running counts, history IDs, retained input, terminal fields, and admission events. It also retries after capacity rejection, normal completion, and a real node-timeout failure. For the latter it disables automatic dispatch and fires the schedule directly. These are selected real executions, not exhaustive implementation verification.

Three witnesses remain model-only: `ContendedBeforeStart` requires a pause between claim and permit acquisition, `FreeIdButFullGroup` between claim release and permit drop, and `SetupRejected` a returned setup error after a successful claim. The public in-memory service offers no deterministic pause or fault injection at these points. No mock substitutes for these executions. The model does not prove fairness, civil-time accuracy under clock changes, persistence, safe cancellation, or arbitrary-capacity conformance. Calling `start` directly with a caller-constructed `Cron` trigger is outside this contract: it bypasses claim acquisition, but terminal cleanup still uses the supplied schedule ID.
