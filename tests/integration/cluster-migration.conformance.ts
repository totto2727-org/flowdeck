import type { D1Database } from '@cloudflare/workers-types'
import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { ClusterMachine } from '@typeonce/effect-machine/cluster'
import { Array, Config, Effect, FileSystem, Match, Option, Result, Schema } from 'effect'
import { ClusterError } from 'effect/cluster'

import {
  freshRequestText,
  freshStorage,
  legacyRequestText,
  legacySnapshot,
  observeRaw,
  openMigrationDatabase,
  replacement,
  revisionTwo,
  seed,
  upgrade,
} from './cluster-migration.fixture.ts'
import { address, checkpoint, definitionId, laterRequest, request } from './cluster-storage.fixture.ts'

const Read = Schema.Struct({
  name: Schema.Literal('read'),
  params: Schema.Struct({ a: Schema.Literals(['Load', 'LoadForRequest']) }),
})
const Other = Schema.Struct({ name: Schema.Literals(['upgrade', 'restart', 'retryOld', 'skipRevision', 'replace']) })
const State = Schema.Struct({
  encoding: Schema.Literals(['Legacy', 'Current']),
  newReceipt: Schema.Boolean,
  oldReceipt: Schema.Literal(true),
  reply: Schema.Literals([
    'MigrationDone',
    'Restarted',
    'PersistenceFailure',
    'Loaded',
    'Duplicate',
    'Conflict',
    'Committed',
  ]),
})
const Step = Schema.Struct({ action: Schema.Union([Read, Other]), state: State })
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('ClusterMigration'),
})
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler's initial step is actionless and ignored when decoding actionable rows.
const decodeStep = Schema.decodeUnknownEffect(Step)
const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))

const initialRows = 1
const skippedRevision = 3
const names = ['ColdLegacyLoad', 'LegacyDuplicate', 'LegacyGap', 'LegacyLoadForRequest', 'ReopenReplacement']
const target = address()
const retry = checkpoint({ path: 'changed old request', revision: skippedRevision })
const gap = checkpoint({ path: 'out of order', requestId: laterRequest, revision: skippedRevision })

const compareRaw = Effect.fn('flowdeck.test.compareMigrationRow')(function* (db: D1Database, state: typeof State.Type) {
  const actual = yield* observeRaw(db)
  const ids = [{ request_id: legacyRequestText }]
  expect(actual.receipts).toStrictEqual(state.newReceipt ? [...ids, { request_id: freshRequestText }] : ids)
  const shared = { definition_id: definitionId, version: '1' }
  if (state.encoding === 'Legacy') {
    expect(actual.checkpoint).toStrictEqual({
      ...shared,
      origin_json: legacyRequestText,
      revision: initialRows,
      snapshot_json: legacySnapshot,
      status_json: '{}',
    })
  } else {
    expect(actual.checkpoint).toMatchObject({ ...shared, revision: revisionTwo })
  }
})

const assertLegacyFailure = (result: Result.Result<unknown, ClusterError.PersistenceError>): void => {
  expect(Result.isFailure(result)).toBe(true)
  if (Result.isFailure(result)) {
    expect(result.failure).toBeInstanceOf(ClusterError.PersistenceError)
    expect(Schema.isSchemaError(result.failure.cause)).toBe(true)
  }
}

const compareRead = Effect.fn('flowdeck.test.compareMigrationRead')(function* (
  db: D1Database,
  action: typeof Read.Type,
  state: typeof State.Type,
) {
  const storage = yield* freshStorage(db)
  const reading =
    action.params.a === 'Load'
      ? Effect.result(storage.load(target))
      : Effect.result(storage.loadForRequest(target, request))
  const result = yield* reading
  if (state.reply === 'PersistenceFailure') {
    assertLegacyFailure(result)
    return
  }
  expect(result).toStrictEqual(
    Result.succeed(
      action.params.a === 'Load' ? Option.some(replacement) : { checkpoint: Option.some(replacement), processed: true },
    ),
  )
  expect(yield* storage.loadForRequest(target, laterRequest)).toStrictEqual({
    checkpoint: Option.some(replacement),
    processed: true,
  })
})

const compareCommit = Effect.fn('flowdeck.test.compareMigrationCommit')(function* (
  db: D1Database,
  input: ClusterMachine.Checkpoint,
  state: typeof State.Type,
) {
  const storage = yield* freshStorage(db)
  const result = yield* storage.commit(target, input)
  const expected = Match.value(state.reply).pipe(
    Match.when('Duplicate', () => ClusterMachine.CommitResult.Duplicate()),
    Match.when('Conflict', () => ClusterMachine.CommitResult.RevisionConflict()),
    Match.orElse(() => ClusterMachine.CommitResult.Committed()),
  )
  expect(result).toStrictEqual(expected)
})

const dispatch = (
  db: D1Database,
  { action, state }: typeof Step.Type,
): Effect.Effect<void, ClusterError.PersistenceError> =>
  Match.value(action).pipe(
    Match.when({ name: 'upgrade' }, () => upgrade(db)),
    Match.when({ name: 'restart' }, () => Effect.void),
    Match.when({ name: 'read' }, (read) => compareRead(db, read, state)),
    Match.when({ name: 'retryOld' }, () => compareCommit(db, retry, state)),
    Match.when({ name: 'skipRevision' }, () => compareCommit(db, gap, state)),
    Match.when({ name: 'replace' }, () => compareCommit(db, replacement, state)),
    Match.exhaustive,
  )

const replayRows = Effect.fn('flowdeck.test.replayClusterMigrationRows')(function* (
  path: string,
  rows: Iterable<typeof Step.Type>,
  populate: boolean,
) {
  const database = yield* openMigrationDatabase(path)
  if (populate) {
    yield* seed(database)
  }
  yield* Effect.forEach(rows, (row) => dispatch(database, row).pipe(Effect.andThen(compareRaw(database, row.state))), {
    discard: true,
  })
})

const replay = Effect.fn('flowdeck.test.replayClusterMigration')(function* (sample: typeof Witness.Type) {
  const fs = yield* FileSystem.FileSystem
  const parent = yield* fs.makeTempDirectoryScoped({ prefix: 'flowdeck-cluster-migration-' })
  const rows = yield* Effect.forEach(Array.drop(sample.witness, initialRows), (row) => decodeStep(row))
  const [first, cold] = Array.splitWhere(rows, ({ action }) => action.name === 'restart')
  yield* Effect.scoped(replayRows(parent, first, true))
  if (Array.isArrayNonEmpty(cold)) {
    yield* Effect.scoped(replayRows(parent, cold, false))
  }
})

layer(NodeFileSystem.layer)('cluster migration conformance', (it) => {
  it.effect('replays the actual migration and cold restarts of the same populated d1', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_CLUSTER_MIGRATION_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const text = yield* fs.readFileString(path)
      const { reachables } = yield* decodeReport(text)
      expect(Object.keys(reachables).toSorted()).toStrictEqual(names)
      yield* Effect.forEach(Object.values(reachables), (sample) => Effect.scoped(replay(sample)), { discard: true })
    }),
  )
})
