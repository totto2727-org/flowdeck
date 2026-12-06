import { WorkerEnvironment, WorkerExecutionContext } from '@alchemy.run/cloudflare/Workers'
import type { WorkerExecutionContextAccess } from '@alchemy.run/cloudflare/Workers'
import { describe, expect, live, test, vi } from '@effect/vitest'
import { RuntimeContext } from 'alchemy/RuntimeContext'
import { Data, Effect, Layer, Schema } from 'effect'
import { HttpEffect } from 'effect/http'

import { ControlApi, ControlError } from '@/core/worker/frontend/feature/control-api'
import { HttpStatus } from '@/share/feature/http/status'

import { FrontendRequestLayer } from './assembly.ts'
import type { NativeFetcher } from './assembly.ts'
import { makeFrontend } from './feature/effect-ui/application.ts'

type NativeBinding = typeof NativeFetcher.Type

class UnexpectedPlatformRead extends Data.TaggedError('UnexpectedPlatformRead')<{ capability: string }> {}

const workerContext = (admission?: WorkerExecutionContextAccess): WorkerExecutionContext['Service'] => ({
  access: Effect.succeed(admission),
  get cache(): WorkerExecutionContext['Service']['cache'] {
    throw new UnexpectedPlatformRead({ capability: 'native cache' })
  },
  env: Effect.die(new UnexpectedPlatformRead({ capability: 'native environment' })),
  get exports(): WorkerExecutionContext['Service']['exports'] {
    throw new UnexpectedPlatformRead({ capability: 'native module exports' })
  },
  passThroughOnException: () => Effect.void,
  props: Effect.die(new UnexpectedPlatformRead({ capability: 'native request props' })),
  get raw(): WorkerExecutionContext['Service']['raw'] {
    throw new UnexpectedPlatformRead({ capability: 'native execution context' })
  },
  waitUntil: () => Effect.void,
})

const audience = 'flowdeck-audience'
const env = { FLOWDECK_ACCESS_AUD: audience }

const admitted = (aud = audience): WorkerExecutionContextAccess => ({
  aud,
  getIdentity: () => Effect.die('Trusted admission must not trigger an identity lookup'),
})

// Substitute only the platform admission. The real request layer runs the HTTP adapter.
const host = (
  environment: Record<string, unknown>,
  admission?: WorkerExecutionContextAccess,
): Layer.Layer<RuntimeContext | WorkerEnvironment> =>
  Layer.mergeAll(
    Layer.succeed(WorkerEnvironment, environment),
    Layer.succeed(WorkerExecutionContext, workerContext(admission)),
    Layer.mock(RuntimeContext, { Type: 'test', env: environment, id: 'frontend-request' }),
  )

const completeLayer = (
  environment: Record<string, unknown>,
  admission?: WorkerExecutionContextAccess,
): Layer.Layer<Layer.Success<typeof FrontendRequestLayer> | RuntimeContext | WorkerEnvironment> =>
  // oxlint-disable-next-line rules/no-effect-provide -- Each request constructs a client from a different synthetic native environment and trusted admission.
  FrontendRequestLayer.pipe(Layer.provideMerge(host(environment, admission)))

const deniedCases = [
  {
    admission: admitted(),
    message: 'Access is not configured.',
    status: HttpStatus.serviceUnavailable,
  },
  {
    admission: admitted(),
    environment: { FLOWDECK_ACCESS_AUD: '' },
    message: 'Access is not configured.',
    status: HttpStatus.serviceUnavailable,
  },
  {
    admission: undefined,
    environment: env,
    message: 'Cloudflare Access authentication is required.',
    status: HttpStatus.unauthorized,
  },
  {
    admission: admitted('another-application'),
    environment: env,
    message: 'This Access application is not authorized.',
    status: HttpStatus.forbidden,
  },
]

const requestHandler = (
  environment: Record<string, unknown>,
  admission?: WorkerExecutionContextAccess,
): ((request: Request) => Promise<Response>) => {
  const layer = host(environment, admission)
  const fetch = makeFrontend.pipe(Effect.flatMap((frontend) => frontend.fetch))
  // oxlint-disable-next-line rules/no-effect-provide -- The native request harness injects this scenario’s Access state and bindings before handling HTTP.
  return HttpEffect.toWebHandler(Effect.provide(fetch, layer))
}

describe('frontend access admission', () => {
  test.each(deniedCases)(
    'returns $status before resolving an invalid Control binding',
    async ({ admission, environment, message, status }) => {
      const control = vi.fn<() => never>(() => {
        throw new UnexpectedPlatformRead({ capability: 'Control binding' })
      })
      const bindings = {
        ...environment,
        get CONTROL() {
          return control()
        },
      }
      const handler = requestHandler(bindings, admission)
      const response = await handler(new Request('https://flowdeck.example/'))
      expect(response.status).toBe(status)
      await expect(response.text()).resolves.toBe(message)
      expect(control).not.toHaveBeenCalled()
    },
  )
})

describe('frontend native assets', () => {
  test('enforces Access even for an unmatched POST route', async () => {
    const handler = requestHandler(env, admitted('other'))
    const response = await handler(new Request('https://flowdeck.example/unknown-command', { method: 'POST' }))
    expect(response.status).toBe(HttpStatus.forbidden)
  })

  test('rejects an untrusted audience before resolving the asset binding', async () => {
    const getAsset = vi.fn<() => never>(() => {
      throw new UnexpectedPlatformRead({ capability: 'asset binding' })
    })
    const denied = requestHandler(
      {
        ...env,
        get ASSETS() {
          return getAsset()
        },
      },
      admitted('other'),
    )
    const response = await denied(new Request('https://flowdeck.example/assets/site.css'))
    expect(response.status).toBe(HttpStatus.forbidden)
    expect(getAsset).not.toHaveBeenCalled()
  })

  test('forwards native HEAD to the binding but does not serve the raw HTML template', async () => {
    const response = new Response(undefined, { headers: { 'content-type': 'text/css' } })
    const fetch = vi.fn<NativeBinding['fetch']>().mockResolvedValueOnce(response)
    const handler = requestHandler({ ...env, ASSETS: { fetch } }, admitted())
    const stylesheet = await handler(new Request('https://flowdeck.example/assets/site.css', { method: 'HEAD' }))
    const template = await handler(new Request('https://flowdeck.example/index.html'))
    expect(stylesheet.ok).toBe(true)
    expect(stylesheet.headers.get('content-type')).toBe('text/css')
    expect(template.status).toBe(HttpStatus.notFound)
    expect(fetch.mock.calls.map(([request]) => request.method)).toStrictEqual(['HEAD'])
  })

  test('passes Vite module requests through the authorized binding but does not serve HTML aliases', async () => {
    const assetHeaders = { 'content-type': 'application/javascript' }
    const module = new Response('export {}', { headers: assetHeaders })
    const html = new Response('<!doctype html><p>Template</p>', { headers: { 'content-type': 'text/html' } })
    const fetch = vi.fn<NativeBinding['fetch']>().mockResolvedValueOnce(module).mockResolvedValueOnce(html)
    const handler = requestHandler({ ...env, ASSETS: { fetch } }, admitted())
    const vite = await handler(new Request('https://flowdeck.example/@vite/client'))
    const template = await handler(new Request('https://flowdeck.example/encoded-template-name'))
    await expect(vite.text()).resolves.toBe('export {}')
    expect(template.status).toBe(HttpStatus.notFound)
  })
})

const requestApi = Effect.fn('flowdeck.test.constructRequestControlClient')(function* (binding: NativeBinding) {
  const layer = completeLayer({ ...env, CONTROL: binding }, admitted())
  // oxlint-disable-next-line rules/no-effect-provide -- Build the Control client against a unique Fetcher to check that request bindings cannot leak.
  return yield* Effect.provide(ControlApi, layer)
})

const workflowResponse = (name: string): Response =>
  Response.json({ workflows: [{ inputs: [], name, versions: ['1.0.0'], workflowId: 'demo' }] })

const respondWithCatalog =
  (name: string): NativeBinding['fetch'] =>
  // oxlint-disable-next-line typescript/promise-function-async -- The native binding resolves a fresh response for each call.
  () =>
    Promise.resolve(workflowResponse(name))

const parseVersion = Schema.decodeEffect(Schema.SemVerFromString)
interface RecordedRequest {
  body: unknown
  method: string
  url: string
}

describe('frontend native Control adapter', () => {
  live('keeps each independently constructed client bound to its request environment', () =>
    Effect.gen(function* () {
      const firstFetch = vi.fn<NativeBinding['fetch']>().mockImplementation(respondWithCatalog('First request'))
      const secondFetch = vi.fn<NativeBinding['fetch']>().mockImplementation(respondWithCatalog('Second request'))
      const firstApi = yield* requestApi({ fetch: firstFetch })
      const secondApi = yield* requestApi({ fetch: secondFetch })
      // Calls have no ambient HttpClient or WorkerEnvironment. Construction captured each binding.
      const [first, second, firstAgain] = yield* Effect.all(
        [firstApi.workflows, secondApi.workflows, firstApi.workflows],
        { concurrency: 'unbounded' },
      )
      expect(first.workflows).toMatchObject([{ name: 'First request' }])
      expect(second.workflows).toMatchObject([{ name: 'Second request' }])
      expect(firstAgain).toStrictEqual(first)
      expect(firstFetch).toHaveBeenCalledTimes(2)
      expect(secondFetch).toHaveBeenCalledOnce()
    }),
  )

  live('uses the native binding at the HTTP adapter and preserves the mutation method and JSON body', () =>
    Effect.gen(function* () {
      const seen: RecordedRequest[] = []
      const fetch = vi.fn<NativeBinding['fetch']>(async (request) => {
        const body: unknown = await request.json()
        seen.push({ body, method: request.method, url: request.url })
        return Response.json({ error: 'unavailable' }, { status: HttpStatus.serviceUnavailable })
      })
      const api = yield* requestApi({ fetch })
      const version = yield* parseVersion('1.0.0')
      const failure = yield* api.start({ version, workflowId: 'demo' }).pipe(Effect.flip)
      expect(failure).toBeInstanceOf(ControlError)
      expect(seen).toStrictEqual([
        { body: { version: '1.0.0', workflowId: 'demo' }, method: 'POST', url: 'https://control.internal/api/runs' },
      ])
    }),
  )
})
