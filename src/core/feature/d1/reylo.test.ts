import type { PreparedStatement } from '@alchemy.run/cloudflare/D1'
import { describe, expect, expectTypeOf, live, vi } from '@effect/vitest'
import { QueryExecutor } from '@totto2727/reylo/effect'
import type { RuntimeContext } from 'alchemy/RuntimeContext'
import { Context, Effect } from 'effect'

import { makeD1Batch } from './batch.ts'
import { D1Client } from './client.ts'
import { clientFor, makeD1TestDatabases, makeQueriesWithAlternate } from './test-fixture.ts'

describe('captured native D1 query requirements', () => {
  live('narrows only captured all and batch requirements, leaving SDK exec and raw unchanged', () =>
    Effect.gen(function* () {
      const { database } = yield* makeD1TestDatabases
      const client = yield* clientFor(database)
      const statement = client.prepare('SELECT 1 AS value').bind()
      const all = statement.all()
      const batch = client.batch([statement])
      const exec = client.exec('SELECT 1')
      expectTypeOf<Effect.Services<typeof all>>().toEqualTypeOf<never>()
      expectTypeOf<Effect.Services<typeof batch>>().toEqualTypeOf<never>()
      expectTypeOf<Effect.Services<typeof client.raw>>().toEqualTypeOf<RuntimeContext>()
      expectTypeOf<Effect.Services<typeof exec>>().toEqualTypeOf<RuntimeContext>()
    }),
  )

  live('prepares, batches and reads without using a caller-selected database', () =>
    Effect.gen(function* () {
      const { batch, batchContext, otherDatabase, read, readContext } = yield* makeQueriesWithAlternate
      expectTypeOf<Effect.Services<typeof batch>>().toEqualTypeOf<never>()
      expectTypeOf<Effect.Services<typeof read>>().toEqualTypeOf<never>()
      // oxlint-disable-next-line rules/no-effect-provide -- The adapter must not switch the batch to a different caller runtime or database.
      yield* Effect.provideContext(batch, batchContext)
      const unexpected = vi.fn<QueryExecutor['Service']['execute']>(() =>
        Effect.die('Caller QueryExecutor must not run'),
      )
      const observed = [
        yield* read,
        // oxlint-disable-next-line rules/no-effect-provide -- A conflicting caller executor must not supersede the query service's captured client.
        yield* Effect.provideContext(
          read,
          Context.add(readContext, QueryExecutor, { dialect: 'sqlite', execute: unexpected }),
        ),
      ]
      expect(observed).toStrictEqual([{ value: 7 }, { value: 7 }])
      expect(unexpected).not.toHaveBeenCalled()
      const count = yield* Effect.promise(async () =>
        otherDatabase.prepare('SELECT count(*) AS count FROM entries').first(),
      )
      expect(count).toStrictEqual({ count: 0 })
    }),
  )
})

describe('native D1 prepared batches', () => {
  live('executes an existing batch without calling the public client prepare again', () =>
    Effect.gen(function* () {
      expectTypeOf<Parameters<Effect.Success<typeof makeD1Batch>>[number]>().toEqualTypeOf<PreparedStatement[]>()
      const { database } = yield* makeD1TestDatabases
      const client = yield* clientFor(database)
      const statement = client.prepare('INSERT INTO entries (value) VALUES (?)').bind(11)
      const prepare = vi.fn<D1Client['Service']['prepare']>()
      // oxlint-disable-next-line rules/no-effect-provide -- A native test client records prepare calls so an already prepared batch cannot silently prepare again.
      const batch = yield* Effect.provideService(makeD1Batch, D1Client, { ...client, prepare })
      yield* batch([statement])
      expect(prepare).not.toHaveBeenCalled()
      const row = yield* Effect.promise(async () => database.prepare('SELECT value FROM entries').first())
      expect(row).toStrictEqual({ value: 11 })
    }),
  )
})
