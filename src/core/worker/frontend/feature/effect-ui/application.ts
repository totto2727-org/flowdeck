import { WorkerEnvironment } from '@alchemy.run/cloudflare/Workers/WorkerRuntime'
import { Effect, Layer, Option, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official HTML document renderer is exported only here.
import { HtmlServer } from 'effect/ui/html'

import { authorizeFrontend, FrontendRequestLayer, NativeFetcher } from '@/core/worker/frontend/assembly'
import type { ControlApi } from '@/core/worker/frontend/feature/control-api'
import { HttpStatus } from '@/share/feature/http/status'

import type { DashboardViewProps } from './dashboard-data.ts'
import { renderDashboard } from './document.ts'
import { dashboardRoutes, privateHeaders } from './routes.ts'

const AssetEnvironment = Schema.Struct({ ASSETS: NativeFetcher })
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The native asset binding is validated as it is read.
const decodeAssetEnvironment = Schema.decodeUnknownEffect(AssetEnvironment)
const readAssets = WorkerEnvironment.pipe(Effect.flatMap(decodeAssetEnvironment))
const assetUnavailable = HttpServerResponse.text('Frontend assets are unavailable.', {
  headers: privateHeaders,
  status: HttpStatus.serviceUnavailable,
})
const assetFailure = Effect.logError('Unable to load Flowdeck frontend assets.').pipe(Effect.as(assetUnavailable))
const templateRequest = (): Request => new Request('https://flowdeck.invalid/index.html')

const readTemplate = readAssets.pipe(
  Effect.flatMap(({ ASSETS }) =>
    Effect.tryPromise(async () => {
      const response = await ASSETS.fetch(templateRequest())
      if (!response.ok) {
        return Option.none()
      }
      const template = await response.text()
      return template.includes('<!--app-html-->') ? Option.some(template) : Option.none()
    }),
  ),
)

const renderPage = (
  props: DashboardViewProps,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, WorkerEnvironment> =>
  readTemplate.pipe(
    Effect.matchEffect({
      onFailure: () => assetFailure,
      onSuccess: Option.match({
        onNone: () => assetFailure,
        onSome: (template) =>
          renderDashboard(props).pipe(
            Effect.map((rendered) =>
              HttpServerResponse.text(HtmlServer.document(template, rendered), {
                contentType: 'text/html; charset=utf-8',
                headers: privateHeaders,
              }),
            ),
          ),
      }),
    }),
  )

const assetNotFound = HttpServerResponse.empty({ headers: privateHeaders, status: HttpStatus.notFound })
const readAsset = Effect.gen(function* () {
  const { ASSETS } = yield* readAssets
  const request = yield* HttpServerRequest.HttpServerRequest.pipe(Effect.flatMap(HttpServerRequest.toWeb))
  const response = yield* Effect.tryPromise(async () => ASSETS.fetch(request))
  // The binding serves Vite's dev modules at their ordinary URLs, but owns no public HTML routes.
  if (response.headers.get('content-type')?.startsWith('text/html') ?? false) {
    yield* Effect.tryPromise(async () => response.body?.cancel()).pipe(Effect.ignore)
    return assetNotFound
  }
  return HttpServerResponse.fromWeb(response)
})

const fetchAsset = readAsset.pipe(Effect.matchEffect({ onFailure: () => assetFailure, onSuccess: Effect.succeed }))

const denyAssetHtml = Effect.succeed(assetNotFound)
const admissionMiddleware = HttpRouter.middleware<{ provides: ControlApi }>()(
  // oxlint-disable-next-line rules/no-effect-provide -- The middleware installs admission and private bindings per Worker request, never at router build time.
  (app) => authorizeFrontend(app).pipe(Effect.provide(FrontendRequestLayer)),
  { global: true },
)
const routes = Layer.merge(
  dashboardRoutes(renderPage),
  HttpRouter.addAll([
    HttpRouter.route('GET', '/index.html', denyAssetHtml),
    HttpRouter.route('HEAD', '/index.html', denyAssetHtml),
    HttpRouter.route('GET', '/*', fetchAsset),
    HttpRouter.route('HEAD', '/*', fetchAsset),
  ]),
).pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- The frontend router registers admission across dashboard and asset routes.
  Layer.provide(admissionMiddleware),
)

/** Construct the router once; every request resolves its own admission and private service bindings. */
export const makeFrontend = HttpRouter.toHttpEffect(routes).pipe(Effect.map((fetch) => ({ fetch })))
