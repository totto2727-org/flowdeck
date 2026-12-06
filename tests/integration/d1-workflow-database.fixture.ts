import { readD1Migrations } from '@cloudflare/vitest-plugin'
import type { D1Database } from '@cloudflare/workers-types'
import { Array, Context, Data, Effect, Layer } from 'effect'
import { Miniflare } from 'miniflare'

import { D1Client } from '@/core/feature/d1/client'
import { D1Binding, NativeD1Client } from '@/core/feature/d1/native'
import { AlchemyQueryExecutorLive } from '@/core/feature/d1/reylo'
import { D1StoreLive } from '@/core/feature/workflow/services/d1-store'
import { DatabaseQueries, DatabaseQueriesLive } from '@/core/feature/workflow/services/database-queries'
import { Store } from '@/core/feature/workflow/services/store'
import type { StoreService } from '@/core/feature/workflow/services/store'

class D1FixtureFailure extends Data.TaggedError('D1FixtureFailure')<{ cause: unknown; message: string }> {}

const native = <A>(operation: string, evaluate: () => Promise<A>): Effect.Effect<A, D1FixtureFailure> =>
  Effect.tryPromise({
    catch: (cause) => new D1FixtureFailure({ cause, message: operation }),
    try: evaluate,
  })

const openDatabase = Effect.acquireRelease(
  Effect.sync(
    () =>
      new Miniflare({
        compatibilityDate: '2026-07-30',
        d1Databases: { DB: 'flowdeck-test', OTHER: 'flowdeck-other-test' },
        modules: true,
        script: 'export default {}',
      }),
  ),
  (miniflare) => Effect.promise(async () => miniflare.dispose()),
)

const migrate = Effect.fn('flowdeck.test.migrateD1')(function* (database: D1Database) {
  const migrations = yield* native('Read D1 test migrations', async () => readD1Migrations('migrations'))
  const queries = Array.flatMap(migrations, (migration) => migration.queries)
  const statements = Array.map(queries, (query) => database.prepare(query))
  yield* native('Apply D1 test migrations', async () => database.batch(statements))
})

export const nativeClientLayer = (database: D1Database): Layer.Layer<D1Client> => {
  const binding = Layer.succeed(D1Binding, database)
  // oxlint-disable-next-line rules/no-effect-provide -- This adapter binds the native driver to the current test's isolated Miniflare D1 database.
  return NativeD1Client.pipe(Layer.provide(binding))
}

export const clientForDatabase = (database: D1Database): Effect.Effect<typeof D1Client.Service> =>
  // oxlint-disable-next-line rules/no-effect-provide -- The native binding tests need the client itself to compare execution on different databases.
  Effect.provide(D1Client, nativeClientLayer(database))

const databaseQueriesLayer = (client: Layer.Layer<D1Client>): Layer.Layer<DatabaseQueries> => {
  // oxlint-disable-next-line rules/no-effect-provide -- The test query executor must capture the scenario's real or fault-injected D1 client.
  const executor = AlchemyQueryExecutorLive.pipe(Layer.provideMerge(client))
  // oxlint-disable-next-line rules/no-effect-provide -- Input analysis and native execution must use the same fixture-owned client.
  return DatabaseQueriesLive.pipe(Layer.provide(executor))
}

export const queriesWithClient = (client: typeof D1Client.Service): Effect.Effect<typeof DatabaseQueries.Service> => {
  const layer = Layer.succeed(D1Client, client)
  const queries = databaseQueriesLayer(layer)
  // oxlint-disable-next-line rules/no-effect-provide -- Query adapter tests substitute a client with instrumented native statements.
  return Effect.provide(DatabaseQueries, queries)
}

type D1Services = Readonly<{
  freshQueries: Effect.Effect<typeof DatabaseQueries.Service>
  freshStore: Effect.Effect<StoreService>
}>

const fixtureServices = (client: Layer.Layer<D1Client>): D1Services => {
  const queries = databaseQueriesLayer(client)
  // oxlint-disable-next-line rules/no-effect-provide -- Both public test services must resolve queries against a single isolated D1 client.
  const services = D1StoreLive.pipe(Layer.provideMerge(queries))
  // oxlint-disable-next-line rules/no-effect-provide -- Each re-execution reconstructs the fixture graph rather than reusing a Store after simulated restart.
  const fresh = Effect.provide(Effect.context<Store | DatabaseQueries>(), services)
  return {
    freshQueries: Effect.map(fresh, Context.get(DatabaseQueries)),
    freshStore: Effect.map(fresh, Context.get(Store)),
  }
}

export const storeWithClient = (client: Layer.Layer<D1Client>): Effect.Effect<StoreService> => {
  const services = fixtureServices(client)
  return services.freshStore
}

export const openFixtureBinding = Effect.fn('flowdeck.test.openD1Binding')(function* (
  miniflare: Miniflare,
  binding: 'DB' | 'OTHER',
) {
  const database = yield* native('Open test D1 binding', async () => miniflare.getD1Database(binding))
  yield* migrate(database)
  return database
})

export const openD1WorkflowTestDatabase = Effect.gen(function* () {
  const miniflare = yield* openDatabase
  const database = yield* openFixtureBinding(miniflare, 'DB')
  return { database, miniflare, services: fixtureServices(nativeClientLayer(database)) }
})
