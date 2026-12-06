import { Effect, Layer } from 'effect'

import { AlchemyQueryExecutorLive } from '@/core/feature/d1/reylo'

import { makeCommit } from './d1-store-commit.ts'
import { makeCreate } from './d1-store-create.ts'
import { makeGetEvents, makeGetGraph, makeGetRun, makeListRuns } from './d1-store-read.ts'
import { DatabaseQueriesLive } from './database-queries.ts'
import { Store } from './store.ts'
import type { StoreService } from './store.ts'

export const D1StoreLive = Layer.effect(
  Store,
  Effect.gen(function* () {
    const create = yield* makeCreate
    const getRun = yield* makeGetRun
    const listRuns = yield* makeListRuns
    const getGraph = yield* makeGetGraph
    const getEvents = yield* makeGetEvents
    const commit = yield* makeCommit
    return { commit, create, getEvents, getGraph, getRun, listRuns } satisfies StoreService
  }),
)

/** Shared persistence graph. Each Worker or DO supplies its own D1 client at its runtime root. */
export const AlchemyD1StoreLive = D1StoreLive.pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- The workflow persistence graph installs the checked queries used by the store.
  Layer.provide(DatabaseQueriesLive),
  // oxlint-disable-next-line rules/no-effect-provide -- The workflow persistence graph uses the Alchemy Reylo executor with its host's D1 client.
  Layer.provide(AlchemyQueryExecutorLive),
)
