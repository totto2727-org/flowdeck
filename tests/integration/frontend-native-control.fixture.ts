import { WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import { Effect, Layer } from 'effect'
import { FetchHttpClient, HttpRouter, HttpServerResponse } from 'effect/http'

import { makeControlFetch } from '@/core/worker/frontend/assembly'
import { ControlApi, makeControlApi } from '@/core/worker/frontend/feature/control-api'
import { dashboardRoutes } from '@/core/worker/frontend/feature/effect-ui/routes'

import { openDevelopmentControl } from './development-control-http.fixture.ts'
import type { WebHandler } from './development-control-http.fixture.ts'
import { openDevelopmentFixture } from './development-d1.fixture.ts'

const nativeFixtureRoutes = dashboardRoutes((props) => Effect.succeed(HttpServerResponse.text(JSON.stringify(props))))

export const openFrontendHandler = (control: Layer.Layer<ControlApi>): WebHandler => {
  // oxlint-disable-next-line rules/no-effect-provide -- The native frontend harness uses either the scenario's actual private binding or a rejecting test double.
  const routes = nativeFixtureRoutes.pipe(HttpRouter.provideRequest(control))
  return HttpRouter.toWebHandler(routes)
}

export const openNativeFrontend = Effect.gen(function* () {
  const development = yield* openDevelopmentFixture
  const control = yield* openDevelopmentControl(development)
  const environment = Layer.succeed(WorkerEnvironment, { CONTROL: { fetch: control.handler } })
  // oxlint-disable-next-line rules/no-effect-provide -- Resolve the Fetch transport from the simulated native Control service binding.
  const transport = Layer.effect(FetchHttpClient.Fetch, makeControlFetch).pipe(Layer.provide(environment))
  // oxlint-disable-next-line rules/no-effect-provide -- Scope the native network adapter to the in-process private Worker rather than external network.
  const client = FetchHttpClient.layer.pipe(Layer.provide(transport))
  // oxlint-disable-next-line rules/no-effect-provide -- Construct the real Control API with the fixture-specific HTTP client.
  const binding = Layer.effect(ControlApi, makeControlApi).pipe(Layer.provide(client))
  const frontend = yield* Effect.acquireRelease(
    Effect.sync(() => openFrontendHandler(binding)),
    (server) => Effect.promise(async () => server.dispose()),
  )
  return { handle: frontend.handler, submissions: development.pi.read }
})
