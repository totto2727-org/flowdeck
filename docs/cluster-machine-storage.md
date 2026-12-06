# D1 storage for ClusterMachine

## Scope

`D1ClusterMachineStorage` implements the official `ClusterMachine.Storage` service from `@typeonce/effect-machine/cluster`.
It persists machine checkpoints and processed request IDs through the existing captured Alchemy D1 client and Reylo query runner.
It is an opt-in integration capability, independent from the ordinary Machine workflow runtime.
Workflow Workers use native start/resume and invokes through the shared persistence host, not this Cluster adapter.

Use this adapter with non-emitting machines and without an `enqueue` handler.
It does not provide a durable Cluster mailbox, Sharding runtime, or atomic checkpoint-and-emission transaction.

## Layer composition

The adapter requires only `D1Client` and provides the official `ClusterMachine.Storage` service.
Compose the selected database Layer once at the runtime composition boundary:

```ts
import { Layer } from 'effect'

import { D1ClusterMachineStorage } from '@/core/feature/cluster/d1-storage'

const ClusterStorageLive = D1ClusterMachineStorage.pipe(Layer.provide(DatabaseClientLive))
```

Here `DatabaseClientLive` is the application's already selected `Layer` providing `D1Client`, not a new database resource.
The existing Workers obtain that client from Alchemy's `QueryDatabaseBinding`.
Local integration tests instead compose `NativeD1Client` with a real Miniflare `D1Binding`.
Do not use `D1Client.fromBinding` for a deferred database-ID client or `QueryDatabaseLocal`.
See [database workflow](database.md) for that captured-client boundary.

`ClusterMachine.make(entityType, machine, { version }).toLayer()` still requires official `MessageStorage`, `Sharding`, and the machine's own dependencies in addition to this storage Layer.
Supply those services at the same composition boundary.
Do not substitute a process-local mailbox for durable production messaging and describe it as durable Cluster execution.

## Data and execution

Two tables keep the current checkpoint separate from request history:

- `cluster_machine_checkpoints` stores the machine definition ID, version, revision, origin, status, and encoded snapshot.
- `cluster_machine_requests` stores every committed request ID for that entity address.

Both tables use the complete address: shard group, shard ID, entity type, and entity ID.
Snowflake request IDs are stored as text in the origin and receipts through the official `SnowflakeFromString` codec.
The status includes invocation progress, such as timer due times.
The snapshot codec validates the public version-2 encoded envelope.
The official machine adapter remains responsible for decoding machine-specific state and validating machine identity and version.

`load` reads the latest checkpoint. `loadForRequest` reads the checkpoint and receipt status from one SQL query.
For request origins, `commit` prepares and submits three statements in one native D1 batch:

1. Insert or update the checkpoint only if the request ID has no receipt and the incoming revision directly follows the stored revision. A missing checkpoint has revision zero.
2. Insert the receipt only if the preceding statement changed the checkpoint.
3. Look up the receipt in the same batch to distinguish `Duplicate` from `RevisionConflict` when the checkpoint did not change.

Report `Committed` only after the batch succeeds. A receipt failure rolls the checkpoint write back.
A duplicate takes precedence over a revision conflict, including when a retry carries a different payload or revision.
Only the checkpoint statement runs for non-request origins. Those commits never create a receipt or return `Duplicate`.
Keep historical receipts when a checkpoint advances. Removing a receipt would allow the corresponding request to run again.

The forward migration preserves the previous checkpoint bytes and receipt rows. It does not interpret the old origin format or invent invocation progress. A checkpoint from before the protocol change fails decoding.

`src/core/feature/cluster/` owns these SQL statements, codecs, and `PersistenceError` translation.
It depends only on `src/core/feature/d1/` within application source, not workflow policy or Worker resource declarations.
Database failures retain their original cause, while Effect interruption remains interruption.

## Transaction limit

The official adapter wraps request processing in `MessageStorage.withTransaction` and can enqueue emissions after checkpoint persistence.
A separate D1 batch does not automatically join that transaction.
This implementation guarantees checkpoint-and-receipt atomicity only, not atomicity with emitted messages or external side effects.
A future durable D1 mailbox integration must give checkpoint writes and message insertion one actual transaction boundary before enabling emission guarantees.
The application workflows instead use ordinary Machine invokes, explicit D1 checkpoints, and receipt reconciliation as described in [Workflow graphs](workflow-graphs.md).

## Verification

The maintained [storage integration tests](../tests/integration/cluster-storage.test.ts) initialize real Miniflare D1 from the project migrations and use the official Alchemy native client.
They exercise the storage service and the official Cluster Entity client rather than a copied transition interpreter.
Delegated native-client observations check that commits and reads use one batch and one query respectively.
Round-trip checks preserve active state values, completion outputs, and history as well as the checkpoint's identity and version.
[Revision tests](../tests/integration/cluster-storage-revision.test.ts) check that competing writes cannot both commit, a replay takes precedence over a revision conflict, and non-request checkpoints keep invocation progress without adding receipts.
The official `TestRunner.layer` supplies the actual `Sharding.layer` with in-memory message and runner storage; the tests call `Entity.client`, not `Entity.makeTestClient` or copied handlers.
A real D1 receipt failure must become a public `Rejected` result with reason `PersistenceFailure`, leave no checkpoint or receipt, and permit a reconstructed host to accept the next request after the fault is removed.
The [schema tests](../tests/database.test.ts) check snapshot JSON and receipt foreign-key constraints.
The [feature-boundary tests](../tests/feature-boundaries.test.ts) enforce the cluster capability's dependency cut.

These are local integration checks, not a deployed Cloudflare Cluster acceptance test.
No existing workflow is switched to this adapter, and no production Cloudflare resource is deployed by this change.

## Official references

- [ClusterMachine API](https://effect-machine.typeonce.dev/unstable/cluster/ClusterMachine/)
- [ClusterMachine source](https://github.com/typeonce-dev/effect-machine/blob/main/src/unstable/cluster/ClusterMachine.ts)
- [Cluster request processing](https://github.com/typeonce-dev/effect-machine/blob/main/src/internal/machine/clusterInstance.ts)
- [D1 atomic batches](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)
