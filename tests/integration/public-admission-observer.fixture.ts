import { WorkerEnvironment, WorkerExecutionContext } from '@alchemy.run/cloudflare/Workers'
import type { WorkerExecutionContextAccess } from '@alchemy.run/cloudflare/Workers'
import { RuntimeContext } from 'alchemy/RuntimeContext'
import { Array, Data, Effect, Layer, MutableRef } from 'effect'
import { HttpEffect } from 'effect/http'

import { makeFrontend } from '@/core/worker/frontend/feature/effect-ui/application'

import { defaultRunId } from './d1-workflow-data.fixture.ts'
import { d1Fixture } from './d1-workflows.fixture.ts'

class UnexpectedPlatformRead extends Data.TaggedError('UnexpectedPlatformRead')<{ capability: string }> {}

const workerContext = (admission?: WorkerExecutionContextAccess): WorkerExecutionContext['Service'] => ({
  access: Effect.succeed(admission),
  get cache(): WorkerExecutionContext['Service']['cache'] {
    throw new UnexpectedPlatformRead({ capability: 'native cache' })
  },
  env: Effect.succeed({}),
  exports: {},
  passThroughOnException: () => Effect.void,
  props: Effect.succeed({}),
  get raw(): WorkerExecutionContext['Service']['raw'] {
    throw new UnexpectedPlatformRead({ capability: 'native execution context' })
  },
  waitUntil: () => Effect.void,
})

const origin = 'https://flowdeck.example'
const audience = 'formal-frontend'
const start = '/runs/start'
const form = 'workflowId=demo&version=1.0.0'
const contentType = { 'content-type': 'application/x-www-form-urlencoded' }
const maxFormBytes = 262_144
const get = (path: string): Request => new Request(`${origin}${path}`)
const post = (path: string, body: string, headers: HeadersInit): Request =>
  new Request(`${origin}${path}`, { body, headers, method: 'POST' })
const trusted = { ...contentType, origin }
const requests = {
  Asset: () => get('/app.css'),
  BadMedia: () => post(start, form, { 'content-type': 'text/plain', origin }),
  BadResumeId: () => post('/runs/bad/resume', '', trusted),
  CrossSite: () => post(start, form, { ...trusted, 'sec-fetch-site': 'cross-site' }),
  DuplicateVersion: () => post(start, `${form}&version=2.0.0`, trusted),
  IndexHtml: () => get('/index.html'),
  InvalidSelection: () => get('/?nodeOnly=wrong'),
  OriginMissing: () => post(start, 'invalid', contentType),
  OriginWrong: () => post(start, 'invalid', { 'content-type': 'text/plain', origin: 'https://elsewhere.example' }),
  Overview: () => get('/'),
  Selected: () => get(`/?runId=${defaultRunId}`),
  TooManyBytes: () => post(start, `${form}&task=${'x'.repeat(maxFormBytes)}`, trusted),
  ValidResume: () => post(`/runs/${defaultRunId}/resume`, '', trusted),
  ValidStart: () => post(start, form, trusted),
}

const template = new Blob(['<html><head></head><body><!--app-html--></body></html>'], { type: 'text/html' })
const stylesheet = new Blob(['body{}'], { type: 'text/css' })
type Handler = (request: Request) => Promise<Response>
const bindings = (who: string, handle: Handler, record: (label: string) => void): Record<string, unknown> => ({
  ASSETS: {
    fetch: async (req: Request) => {
      const { pathname } = new URL(req.url)
      record(`asset ${pathname}`)
      const file = pathname === '/index.html' ? template : stylesheet
      return new Response(await file.arrayBuffer(), { headers: { 'content-type': file.type } })
    },
  },
  CONTROL: {
    fetch: async (req: Request) => {
      const { pathname } = new URL(req.url)
      record(`${req.method} ${pathname}`)
      // Forward the native Request through the private fixture HTTP boundary, preserving the method and wire bytes.
      return handle(req)
    },
  },
  ...(who !== 'Unconfigured' && { FLOWDECK_ACCESS_AUD: audience }),
})
// Only platform-owned admission and asset files are substituted.
export const publicAdmissionObserver = Effect.gen(function* () {
  const fixture = yield* d1Fixture
  yield* fixture.seedEffect()
  const api = yield* Effect.acquireRelease(
    Effect.sync(() => fixture.api()),
    (server) => Effect.promise(async () => server.dispose()),
  )
  return ({ who, input }: Readonly<{ who: string; input: keyof typeof requests }>) =>
    Effect.gen(function* () {
      const calls = MutableRef.make<Readonly<string[]>>([])
      const record = (label: string): void => {
        MutableRef.update(calls, Array.append(label))
      }
      const environment = bindings(who, api.handler, record)
      const auth =
        who === 'Anonymous'
          ? undefined
          : {
              aud: who === 'WrongAudience' ? 'wrong' : audience,
              getIdentity: () => Effect.die('unexpected identity lookup'),
            }
      const runtime = Layer.mergeAll(
        Layer.succeed(WorkerEnvironment, environment),
        Layer.succeed(WorkerExecutionContext, workerContext(auth)),
        Layer.mock(RuntimeContext, { Type: 'test', env: {}, id: 'public-conformance' }),
      )
      const handler = HttpEffect.toWebHandler(
        makeFrontend.pipe(
          Effect.flatMap((app) => app.fetch),
          Effect.provide(runtime),
        ),
      )
      const response = yield* Effect.promise(async () => handler(requests[input]()))
      return {
        calls: MutableRef.get(calls),
        input,
        location: response.headers.get('location'),
        status: response.status,
        who,
      }
    })
})
