import { QueryDatabase } from 'alchemy/Cloudflare/D1'
import { Effect, Layer } from 'effect'

import { D1Client } from '@/core/feature/d1/client'
import { AlchemyQueryExecutorLive } from '@/core/feature/d1/reylo'
import { D1StoreLive } from '@/core/feature/workflow/services/d1-store'
import { DatabaseQueriesLive } from '@/core/feature/workflow/services/database-queries'
import { Database } from '@/core/worker/database'

export const makeWorkflowRunStore = Effect.gen(function* () {
  const database = yield* Database
  const binding = yield* QueryDatabase(database)
  const client = Layer.succeed(D1Client, D1Client.fromBinding(binding))
  return D1StoreLive.pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- This runtime boundary provides service layers at the composition root.
    Layer.provide(DatabaseQueriesLive),
    // oxlint-disable-next-line rules/no-effect-provide -- This runtime boundary provides service layers at the composition root.
    Layer.provide(AlchemyQueryExecutorLive),
    // oxlint-disable-next-line rules/no-effect-provide -- This runtime boundary provides service layers at the composition root.
    Layer.provide(client),
  )
})
