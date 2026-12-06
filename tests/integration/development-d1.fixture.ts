import { Effect, Layer } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { PiSandbox } from '@/core/feature/pi/sandbox'
import { Store, EventRange } from '@/core/feature/workflow/services/store'
import type { StoreService } from '@/core/feature/workflow/services/store'
import { deterministicSecureRandom } from '@/share/feature/identity/test-random.fixture'
import {
  developmentGraph,
  resumeDevelopmentRun,
  startDevelopmentRun,
} from '@/user-land/workflow/development/feature/development'

import { openD1WorkflowTestDatabase } from './d1-workflow-database.fixture.ts'
import { makePiHarness } from './development-pi.fixture.ts'
import { makeInitialRun } from './development-snapshot.fixture.ts'

type DevelopmentContext = Store | PiSandbox | SecureRandom.SecureRandom
type Execute = <A, E>(
  operation: Effect.Effect<A, E, DevelopmentContext>,
  provided?: StoreService,
) => Effect.Effect<A, E>

const makeExecute =
  (freshStore: Effect.Effect<StoreService>, getSandbox: () => typeof PiSandbox.Service): Execute =>
  (operation, provided) =>
    Effect.gen(function* () {
      const store = provided ?? (yield* freshStore)
      const runtime = Layer.mergeAll(
        Layer.succeed(Store, store),
        Layer.succeed(PiSandbox, getSandbox()),
        SecureRandom.layerWebCrypto,
      )
      // oxlint-disable-next-line rules/no-effect-provide -- The scenario starts or resumes using its own live D1 or failure-injected Store and mock Pi harness.
      return yield* Effect.provide(operation, runtime)
    })

export const openDevelopmentFixture = Effect.gen(function* () {
  const {
    services: { freshStore },
  } = yield* openD1WorkflowTestDatabase
  const store = yield* freshStore
  const initial = yield* makeInitialRun
  yield* store.create(initial, developmentGraph, 'Pi development')
  const pi = makePiHarness(store)
  const execute = makeExecute(freshStore, pi.sandbox)
  const { runId } = initial
  return {
    current: Effect.flatMap(freshStore, (fresh) => fresh.getRun(runId)),
    events: store.getEvents(runId, EventRange.All()),
    execute,
    freshStore,
    initial,
    pi,
    resume: execute(resumeDevelopmentRun(runId)),
    start: execute(startDevelopmentRun(runId)),
    store,
  }
})

export const developmentApiCrypto = deterministicSecureRandom('development-api')
