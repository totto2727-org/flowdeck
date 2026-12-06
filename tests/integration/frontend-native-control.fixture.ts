import { WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import { Effect, Layer } from 'effect'
import { FetchHttpClient, HttpRouter, HttpServerResponse } from 'effect/http'

import { ApiRoutes } from '@/core/worker/control/feature/router'
import { makeControlFetch } from '@/core/worker/frontend/assembly'
import { ControlApi, makeControlApi } from '@/core/worker/frontend/feature/control-api'
import { dashboardRoutes } from '@/core/worker/frontend/feature/effect-ui/routes'

import { workflowControlLayer } from './development-control-layer.fixture.ts'
import { openDevelopmentFixture } from './development-d1.fixture.ts'

export const nativeFixtureRoutes = dashboardRoutes((props) =>
  Effect.succeed(HttpServerResponse.text(JSON.stringify(props))),
)

export const openNativeFrontend = Effect.gen(function* () {
  const development = yield* openDevelopmentFixture
  const controlRoutes = ApiRoutes.pipe(HttpRouter.provideRequest(workflowControlLayer(development)))
  const control = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(controlRoutes)),
    (server) => Effect.promise(async () => server.dispose()),
  )
  const transport = Layer.effect(FetchHttpClient.Fetch, makeControlFetch).pipe(
    Layer.provide(Layer.succeed(WorkerEnvironment, { CONTROL: { fetch: control.handler } })),
  )
  const client = FetchHttpClient.layer.pipe(Layer.provide(transport))
  const binding = Layer.effect(ControlApi, makeControlApi).pipe(Layer.provide(client))
  const frontend = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(nativeFixtureRoutes.pipe(HttpRouter.provideRequest(binding)))),
    (server) => Effect.promise(async () => server.dispose()),
  )
  return { handle: frontend.handler, submissions: development.pi.read }
})
