import { Effect } from 'effect'
import type { Scope } from 'effect'
import { HttpRouter } from 'effect/http'

import { ApiRoutes } from '@/core/worker/control/feature/router'

import { workflowControlLayer } from './development-control-layer.fixture.ts'
import type { openDevelopmentFixture } from './development-d1.fixture.ts'

export type WebHandler = Readonly<{
  dispose: () => Promise<void>
  handler: (request: Request) => Promise<Response>
}>

type Fixture = Effect.Success<typeof openDevelopmentFixture>

export const openDevelopmentControl = (development: Fixture): Effect.Effect<WebHandler, never, Scope.Scope> => {
  // oxlint-disable-next-line rules/no-effect-provide -- This private Control handler receives only the development scenario's workflow layer.
  const routes = ApiRoutes.pipe(HttpRouter.provideRequest(workflowControlLayer(development)))
  return Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(routes)),
    (server) => Effect.promise(async () => server.dispose()),
  )
}
