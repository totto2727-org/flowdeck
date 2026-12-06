import { QueryDatabaseBinding } from '@alchemy.run/cloudflare/D1'
import { Effect, Layer } from 'effect'

import { PiRun } from '@/core/worker/pi/run'

import { exposeDevelopmentCommands } from './run-commands.ts'
import { makeDevelopmentRunRuntime } from './run-runtime.ts'

export const DevelopmentRunLive = PiRun.make(
  Effect.gen(function* () {
    const runtime = yield* makeDevelopmentRunRuntime
    return Effect.gen(function* () {
      // The graph lives in the Durable Object activation Scope, not an individual request.
      const services = yield* Layer.build(runtime)
      // oxlint-disable-next-line rules/no-effect-provide -- Construct the DO callbacks from the activation graph without capturing the request context.
      return yield* exposeDevelopmentCommands.pipe(Effect.provideContext(services))
    })
  }).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- The Pi Durable Object's Alchemy constructor registers its D1 binding.
    Effect.provide(QueryDatabaseBinding),
  ),
)
