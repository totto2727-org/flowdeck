import { ClusterMachine } from '@typeonce/effect-machine/cluster'
import { Data, Effect, Layer } from 'effect'
import { EntityAddress, EntityId, EntityType, ShardId, Snowflake } from 'effect/cluster'

import { D1ClusterMachineStorage } from '@/core/feature/cluster/d1-storage'
import { D1Client } from '@/core/feature/d1/client'

import { clientForDatabase, nativeClientLayer, openD1WorkflowTestDatabase } from './d1-workflow-database.fixture.ts'

type Address = Readonly<{ group?: string; id?: string; shard?: number; type?: string }>
const defaultShard = 1
export const address = (options?: Address): EntityAddress.EntityAddress =>
  EntityAddress.make({
    entityId: EntityId.make(options?.id ?? 'run'),
    entityType: EntityType.make(options?.type ?? 'machine'),
    shardId: ShardId.make(options?.group ?? 'group', options?.shard ?? defaultShard),
  })

export const request = Snowflake.Snowflake('9007199254740993')
export const laterRequest = Snowflake.Snowflake('9007199254740995')
export const definitionId = 'cluster-storage-test'

type Snapshot = ClusterMachine.Checkpoint['snapshot']
const snapshots = Data.taggedEnum<Snapshot>()
export const makeMachineSnapshot = snapshots.MachineSnapshot
export const origins = Data.taggedEnum<ClusterMachine.Checkpoint.Origin>()
export const statuses = Data.taggedEnum<ClusterMachine.Checkpoint.Status>()
export const progress = Data.taggedEnum<ClusterMachine.Checkpoint.Progress>()

type CheckpointOptions = Readonly<{ path?: string; requestId?: Snowflake.Snowflake; revision?: number }>
const initialRevision = 1
export const checkpoint = (options?: CheckpointOptions): ClusterMachine.Checkpoint => ({
  definitionId,
  origin: origins.Request({ requestId: options?.requestId ?? request }),
  revision: options?.revision ?? initialRevision,
  snapshot: makeMachineSnapshot({ active: [{ path: options?.path ?? 'ready' }], version: 2 }),
  // oxlint-disable-next-line rules/no-empty-object -- A ClusterMachine Active checkpoint requires an invocation map; this test machine has no in-flight invokes.
  status: statuses.Active({ invocations: {} }),
  version: '1',
})

type ClusterStorage = Readonly<{
  freshStorage: Effect.Effect<typeof ClusterMachine.Storage.Service>
  storageLayer: Layer.Layer<ClusterMachine.Storage>
}>

const storageForBinding = (binding: Layer.Layer<D1Client>): ClusterStorage => {
  // oxlint-disable-next-line rules/no-effect-provide -- A cluster storage test owns the database or substitute client used for checkpoint writes.
  const storageLayer = D1ClusterMachineStorage.pipe(Layer.provide(binding))
  // oxlint-disable-next-line rules/no-effect-provide -- Each probe reacquires the storage service to model replacing the ClusterMachine host.
  const freshStorage = Effect.provide(ClusterMachine.Storage, storageLayer)
  return { freshStorage, storageLayer }
}

export const storageWithClient = (
  client: typeof D1Client.Service,
): Effect.Effect<typeof ClusterMachine.Storage.Service> =>
  storageForBinding(Layer.succeed(D1Client, client)).freshStorage

export const openClusterStorage = Effect.gen(function* () {
  const { database } = yield* openD1WorkflowTestDatabase
  const storage = storageForBinding(nativeClientLayer(database))
  return { ...storage, database, nativeClient: clientForDatabase(database) }
})
