import { WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import { makeWorkerRuntimeContext } from '@alchemy.run/cloudflare/Workers/WorkerRuntimeContext'
import { defineQuery } from '@totto2727/reylo'
import type { QueryExecutor } from '@totto2727/reylo/effect'
import { RuntimeContext } from 'alchemy/RuntimeContext'
import { Context, Effect, Layer } from 'effect'
import { Miniflare } from 'miniflare'

import { D1Client } from './client.ts'
import { D1Binding, NativeD1Client } from './native.ts'
import { AlchemyQueryExecutorLive, makeD1Queries } from './reylo.ts'

export const insertValue = defineQuery<{ value: number }, never, 'none', 'sqlite'>({
  cardinality: 'none',
  columns: [],
  dialect: 'sqlite',
  inputs: { value: { nullable: false, type: { kind: 'scalar', name: 'INTEGER' } } },
  params: ['value'],
  sql: 'INSERT INTO entries (value) VALUES (:value)',
})

export const readValue = defineQuery<Record<string, never>, { value: number }, 'one', 'sqlite'>({
  cardinality: 'one',
  columns: [['value', 'int']],
  dialect: 'sqlite',
  params: [],
  sql: 'SELECT value FROM entries',
})

export const makeD1TestDatabases = Effect.gen(function* () {
  const runtime = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new Miniflare({
          compatibilityDate: '2026-07-30',
          d1Databases: { DB: 'd1-capability', OTHER: 'other-d1-capability' },
          modules: true,
          script: 'export default {}',
        }),
    ),
    (instance) => Effect.promise(async () => instance.dispose()),
  )
  const database = yield* Effect.promise(async () => runtime.getD1Database('DB'))
  const otherDatabase = yield* Effect.promise(async () => runtime.getD1Database('OTHER'))
  yield* Effect.forEach(
    [database, otherDatabase],
    (binding) => Effect.promise(async () => binding.exec('CREATE TABLE entries (value INTEGER)')),
    { concurrency: 'unbounded', discard: true },
  )
  return { database, otherDatabase }
})

const acquireD1Service = <A, E>(
  service: Effect.Effect<A, E, D1Client | QueryExecutor>,
  client: Layer.Layer<D1Client>,
): Effect.Effect<A, E> => {
  // oxlint-disable-next-line rules/no-effect-provide -- Native and instrumented test clients must be shared by query preparation and Reylo execution.
  const runtime = Layer.provideMerge(AlchemyQueryExecutorLive, client)
  // oxlint-disable-next-line rules/no-effect-provide -- The fixture captures services from this isolated D1 runtime before a test supplies a conflicting caller context.
  return Effect.provide(service, runtime)
}

export const clientFor = (binding: D1Binding['Service']): Effect.Effect<D1Client['Service']> => {
  const native = Layer.succeed(D1Binding, binding)
  // oxlint-disable-next-line rules/no-effect-provide -- Bind the native client to the test-selected Workerd D1 database, independently of the ambient Worker.
  const client = Layer.provide(NativeD1Client, native)
  return acquireD1Service(D1Client, client)
}

export const queriesFor = (client: D1Client['Service']): Effect.Effect<Effect.Success<typeof makeD1Queries>> =>
  acquireD1Service(makeD1Queries, Layer.succeed(D1Client, client))

export const makeQueriesWithAlternate = Effect.gen(function* () {
  const { database, otherDatabase } = yield* makeD1TestDatabases
  const original = yield* clientFor(database)
  const alternate = yield* clientFor(otherDatabase)
  const queries = yield* queriesFor({ ...original, raw: Effect.die('Exposed raw access is forbidden') })
  const statement = yield* queries.prepare(insertValue, { value: 7 })
  const supplied = Context.make(D1Client, alternate).pipe(Context.add(WorkerEnvironment, { DB: otherDatabase }))
  const batchRuntime = makeWorkerRuntimeContext('conflicting-batch-runtime')
  const readRuntime = makeWorkerRuntimeContext('conflicting-read-runtime')
  return {
    batch: queries.batch([statement]),
    batchContext: Context.add(supplied, RuntimeContext, batchRuntime),
    otherDatabase,
    read: queries.run(readValue),
    readContext: Context.add(supplied, RuntimeContext, readRuntime),
  }
})
