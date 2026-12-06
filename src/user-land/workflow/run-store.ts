import { QueryDatabase } from '@alchemy.run/cloudflare/D1'
import { Effect, Layer } from 'effect'

import { D1Client } from '@/core/feature/d1/client'
import { AlchemyD1StoreLive } from '@/core/feature/workflow/services/d1-store'
import { Database } from '@/core/worker/database'

export const makeWorkflowRunStore = Effect.gen(function* () {
  const database = yield* Database
  const binding = yield* QueryDatabase(database)
  const client = Layer.succeed(D1Client, D1Client.fromBinding(binding))
  // oxlint-disable-next-line rules/no-effect-provide -- Each workflow DO builds its persistence graph with the binding registered for that run host.
  return AlchemyD1StoreLive.pipe(Layer.provide(client))
})
