import { readD1Migrations } from '@cloudflare/vitest-plugin'
import type { D1Database } from '@cloudflare/workers-types'
import { ClusterMachine } from '@typeonce/effect-machine/cluster'
import { Array, Effect, Layer, Option } from 'effect'
import { Miniflare } from 'miniflare'

import { D1ClusterMachineStorage } from '@/core/feature/cluster/d1-storage'

import { checkpoint, definitionId, laterRequest } from './cluster-storage.fixture.ts'
import { nativeClientLayer } from './d1-workflow-database.fixture.ts'

export const revisionTwo = 2
export const legacyRequestText = '9007199254740993'
export const freshRequestText = '9007199254740995'
export const legacySnapshot = '{ "_tag": "MachineSnapshot", "version": 2, "active": [{ "path": "legacy" }] }'
export const replacement = checkpoint({ path: 'replacement', requestId: laterRequest, revision: revisionTwo })
const initialMigration = '20261103000206_initial.sql'
const protocolMigration = '20261205052600_cluster_checkpoint_protocol.sql'

const worker = Effect.fn('flowdeck.test.clusterMigrationWorker')(function* (directory: string) {
  return yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new Miniflare({
          compatibilityDate: '2026-07-30',
          d1Databases: { DB: 'cluster-migration-proof' },
          d1Persist: directory,
          modules: true,
          script: 'export default {}',
        }),
    ),
    (mf) => Effect.promise(async () => mf.dispose()),
  )
})

export const openMigrationDatabase = Effect.fn('flowdeck.test.openClusterMigrationDatabase')(function* (path: string) {
  const mf = yield* worker(path)
  return yield* Effect.promise(async () => mf.getD1Database('DB'))
})

const applyMigration = Effect.fn('flowdeck.test.applyClusterMigration')(function* (database: D1Database, name: string) {
  const migrations = yield* Effect.promise(async () => readD1Migrations('migrations'))
  const migration = Option.getOrThrow(Array.findFirst(migrations, (entry) => entry.name === name))
  const statements = Array.map(migration.queries, (sql) => database.prepare(sql))
  yield* Effect.promise(async () => database.batch(statements))
})

export const upgrade = (database: D1Database): ReturnType<typeof applyMigration> =>
  applyMigration(database, protocolMigration)

export const seed = Effect.fn('flowdeck.test.seedLegacyClusterDatabase')(function* (database: D1Database) {
  yield* applyMigration(database, initialMigration)
  const row = database.prepare(
    "INSERT INTO cluster_machine_checkpoints VALUES ('group', 1, 'machine', 'run', ?, '1', ?, ?)",
  )
  const receipt = database.prepare("INSERT INTO cluster_machine_requests VALUES ('group', 1, 'machine', 'run', ?)")
  const commands = [row.bind(definitionId, legacyRequestText, legacySnapshot), receipt.bind(legacyRequestText)]
  yield* Effect.promise(async () => database.batch(commands))
})

export const freshStorage = (database: D1Database): Effect.Effect<ClusterMachine.Storage['Service']> => {
  const dependencies = nativeClientLayer(database)
  // oxlint-disable-next-line rules/no-effect-provide -- Each observer selects the exact disposable D1 binding opened in the current Workerd lifecycle.
  const storage = D1ClusterMachineStorage.pipe(Layer.provide(dependencies))
  // oxlint-disable-next-line rules/no-effect-provide -- Build a fresh adapter from the current test binding, not a previously opened service.
  return ClusterMachine.Storage.pipe(Effect.provide(storage))
}

export const observeRaw = Effect.fn('flowdeck.test.observeClusterMigrationBytes')(function* (database: D1Database) {
  const row = database.prepare(
    'SELECT definition_id, origin_json, revision, snapshot_json, status_json, version FROM cluster_machine_checkpoints',
  )
  const receipts = database.prepare('SELECT request_id FROM cluster_machine_requests ORDER BY request_id')
  return {
    checkpoint: yield* Effect.promise(async () => row.first()),
    receipts: (yield* Effect.promise(async () => receipts.all<{ request_id: string }>())).results,
  }
})
