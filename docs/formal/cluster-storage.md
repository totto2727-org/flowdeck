# ClusterMachine checkpoint and request receipts

This contract covers the optional [C14](system-coverage.md#cloudflare-application) D1 storage adapter. The reference is Flowdeck PR #34 at `12e683a5ba9df1563b310ca089cf88de070b2065`. The ordinary workflow store uses a [different commit protocol](durable-workflow-commit.fsl); its exact-command replay rule does not apply here.

## Portable rules

| Operation                                         | Rule                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `load(address)`                                   | Return the latest checkpoint for the complete address, or absence. The key is `(shard group, shard ID, entity type, entity ID)`; all four components participate independently.                                                                                                                                                    |
| `loadForRequest(address, requestId)`              | Return that same current checkpoint and the historical `processed` flag for the addressed request in one storage observation. No checkpoint means absence and `processed: false`. Request IDs use exact decimal text, not a floating-point JSON number.                                                                            |
| `commit(address, checkpoint)`, request origin     | If the address already has a receipt for the request, return `Duplicate` with no state change, even when the new payload differs or the supplied revision skips a step. Otherwise the revision must be exactly one greater than the current revision (zero when absent). On success persist the checkpoint and receipt atomically. |
| `commit(address, checkpoint)`, non-request origin | Enforce the same revision rule, but do not look up or add a request receipt. On success retain all historical receipts.                                                                                                                                                                                                            |
| Storage failure                                   | Report `PersistenceError` with the originating cause. Failure inserting a receipt must roll back the new checkpoint, including the first checkpoint at an address. Subsequent reads must not find a phantom receipt.                                                                                                               |

## Evidence and limits

The [FSL model](cluster-storage.fsl) closes over 225 states and checks three transition properties. Six witness histories are replayed for each of four address pairs that differ in exactly one key component. The driver uses the official storage service on disposable Workerd D1 initialized with the actual migrations. It checks each command result, the full decoded checkpoint, and both historical receipt flags at each address, through a fresh service instance after every action. The D1 trigger aborts receipt inserts, not checkpoint writes. A duplicate still succeeds with that trigger armed, because it does not attempt to insert a receipt. A negative model checking revisions before duplicates violates the precedence property; the same wrong expected result is rejected by the D1 replay.

To replay against another storage adapter, start each witness with no checkpoint at either address. `Primary` is `(group, 1, machine, run)`. For `Neighbor`, change one text component to `other`, or change only the shard ID to `2`. Decode each action as a commit and each non-initial state as the reply plus the two addresses' expected snapshots and receipt flags. `fault: true` arms a receipt insert failure for that action only. Use these concrete checkpoint inputs:

| Command   | Revision | Origin                     | Active snapshot path |
| --------- | -------: | -------------------------- | -------------------- |
| `Initial` |        1 | Request `9007199254740993` | `ready`              |
| `Fresh`   |        2 | Request `9007199254740995` | `advanced`           |
| `Changed` |        4 | Request `9007199254740993` | `changed payload`    |
| `Timer`   |        2 | Timers                     | `timer update`       |

Each command uses definition ID `cluster-storage-test`, definition version `1` as text, an active status with an empty invocation map, and a version-2 machine snapshot with exactly the listed active path. `Empty` denotes an absent checkpoint. The `initial` and `fresh` flags correspond to the first and second request ID respectively.

The finite model uses two request IDs, two addresses, bounded representative revisions, and a timer-origin checkpoint. Existing native integration tests separately exercise competing writers, invocation progress, fresh host construction and public error mapping. The [populated checkpoint migration](cluster-migration.md) separately checks the legacy format boundary and cold reopen. This is not a model of unbounded revisions or receipts, interruption at every stage, deployed D1 outages, sharding, durable mailbox delivery, or the atomicity of checkpoint writes with emitted messages.

## Reproduce

Use a locked dependency install and [the pinned compiler](README.md#run-the-model-and-replay-its-witnesses):

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/cluster-storage.fsl
  mkdir -p tmp/formal-cluster
  output=$(mktemp -d tmp/formal-cluster/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 6
  "$FSLC" verify "$spec" --engine induction --k 4
  "$FSLC" verify "$spec" --engine explicit --depth 6 > "$output/witnesses.json"
  replay=tests/integration/cluster-storage.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/integration/cluster-storage.conformance.ts "$replay"
  FLOWDECK_FSL_CLUSTER_WITNESSES="$output/witnesses.json" vp test run "$replay" \
    tests/integration/cluster-storage.test.ts tests/integration/cluster-storage-revision.test.ts \
    tests/integration/cluster-storage-host.test.ts
)
```
