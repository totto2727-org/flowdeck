import { QueryDatabase } from '@alchemy.run/cloudflare/D1'
import { Effect, Layer } from 'effect'

import { D1Client } from '@/core/feature/d1/client'
import { AlchemyD1StoreLive } from '@/core/feature/workflow/services/d1-store'
import { Database } from '@/core/worker/database'

const WorkflowDatabaseLive = Layer.effect(
  D1Client,
  Effect.gen(function* () {
    return D1Client.fromBinding(yield* QueryDatabase(yield* Database))
  }),
)

export const WorkflowStoreLive = AlchemyD1StoreLive.pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- The integration Worker binds the shared persistence graph to its D1 resource.
  Layer.provide(WorkflowDatabaseLive),
)
