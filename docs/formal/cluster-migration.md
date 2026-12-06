# Migrating a populated ClusterMachine checkpoint

This is the populated-data companion to the [C14 storage contract](cluster-storage.md). It describes the forward migration at Flowdeck PR #34 `12e683a5ba9df1563b310ca089cf88de070b2065`, not a repair procedure or authorization to migrate a live database.

## Physical and decoded state differ

The [original schema](../../migrations/20261103000206_initial.sql) stores the old `machine_id`, `version`, decimal-text `request_id`, and valid JSON `snapshot_json`, separately from the historical receipt table. The [protocol migration](../../migrations/20261205052600_cluster_checkpoint_protocol.sql) renames `machine_id` to `definition_id` and `request_id` to `origin_json`. It preserves the old text and snapshot bytes, initializes `revision` to `1` and `status_json` to the exact text `{}`, and does not remove any receipt. It neither converts the decimal-text request ID to a tagged origin nor reconstructs invocation progress.

Consequently, a current reader returns `PersistenceError` with a schema-decoding cause for this row. `loadForRequest` cannot return a successful `processed` flag despite the receipt being present: it also decodes the checkpoint. Reopening the same database does not repair or delete the row.

The low-level `commit` operation has a separate boundary. Reusing the old request ID returns `Duplicate` without decoding the checkpoint, even with a different payload and skipped revision. A new request with a skipped revision returns `RevisionConflict`, leaving bytes and receipts unchanged. A correctly encoded fresh request at revision `2` can **replace** the row at this storage boundary; both receipts are then available with the newly decoded checkpoint after reopening the same storage. This does not show that the ClusterMachine runtime can resume the old machine, or that it automatically constructs the replacement.

## Portable fixture and replay

For each FSL witness, start a fresh disposable database using the original schema. Seed address `(group, 1, machine, run)` with definition `cluster-storage-test`, version `1` as text, request `9007199254740993` as exact decimal text, and the following checkpoint JSON string (including spaces). Add the same request receipt at that address:

```json
{ "_tag": "MachineSnapshot", "version": 2, "active": [{ "path": "legacy" }] }
```

- `upgrade`: run the actual forward migration. Inspect raw columns and the receipt list.
- `restart`: shut down the storage host, then open a fresh host over the same database directory. Do not reapply migrations or reseed.
- `read`: use `load` or `loadForRequest` with the historical ID, as selected. On modern success, also read the fresh request and check both receipt flags.
- `retryOld`: offer revision `3`, the historical request ID and active snapshot path `changed old request`. `skipRevision` offers revision `3` with fresh ID `9007199254740995` and path `out of order`. `replace` offers revision `2` with that fresh ID and path `replacement`. Each write input otherwise uses the current tagged Request origin, the same definition and version, version-2 snapshot and Active status with no invocations.

The [FSL model](cluster-migration.fsl) closes over 29 states for a single previously populated address. The [driver](../../tests/integration/cluster-migration.conformance.ts) replays five witnesses (13 operations, including two cold reopens), comparing native results and using raw SQL independently of the decoder to inspect preserved text and receipt flags. This covers local Workerd over disposable disk, not production backup/restore or bulk data, simultaneous migration and writes, interrupted DDL, backwards compatibility with an old binary after the upgrade, or machine-level migration.

With locked dependencies and [the pinned compiler](README.md#run-the-model-and-replay-its-witnesses):

```sh
(
  set -eu
  FSLC="${FSLC:-$HOME/.cache/fsl/releases/v5.3-b08e3716/bin/fslc}"
  spec=docs/formal/cluster-migration.fsl
  mkdir -p tmp/formal-cluster-migration
  output=$(mktemp -d tmp/formal-cluster-migration/replay.XXXXXX)
  "$FSLC" fmt --check "$spec"
  "$FSLC" check "$spec" --strict-tags
  "$FSLC" lint "$spec"
  "$FSLC" verify "$spec" --engine bmc --depth 8
  "$FSLC" verify "$spec" --engine induction --k 4
  "$FSLC" verify "$spec" --engine explicit --depth 8 > "$output/witnesses.json"
  replay=tests/integration/cluster-migration.formal.tmp.test.ts
  test ! -e "$replay"
  trap 'rm -f -- "$replay"' EXIT
  cp tests/integration/cluster-migration.conformance.ts "$replay"
  FLOWDECK_FSL_CLUSTER_MIGRATION_WITNESSES="$output/witnesses.json" vp test run "$replay"
)
```
