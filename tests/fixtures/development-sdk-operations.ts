import type { DurableObjectState } from '@alchemy.run/cloudflare/Workers/DurableObjectState'
import { Workspace } from '@cloudflare/computer'
import type { WorkspaceProxyProps } from '@cloudflare/computer'
import { Clock, Effect, Option } from 'effect'
import { HttpClientRequest, HttpServerResponse } from 'effect/http'

import type { makePiSdk } from '@/core/worker/pi/sdk-runtime'

type State = DurableObjectState['Service']
type PiSdk = Effect.Success<typeof makePiSdk>

const persistedSql = 'SELECT 1 AS value'
const oneMillisecond = 1

const scheduleJob = Effect.fn('flowdeck.test.scheduleSdkAlarm')(function* (sdk: PiSdk) {
  yield* Effect.promise(async () => sdk.lifecycle.start())
  const now = yield* Clock.currentTimeMillis
  yield* Effect.promise(async () =>
    sdk.lifecycle.jobs.push({ fn: 'unknown-test-job', id: 'test-alarm', time: now - oneMillisecond }),
  )
  return { queued: sdk.lifecycle.jobs.list().length }
})

const observeJobs = Effect.fn('flowdeck.test.readSdkLifecycle')(function* (sdk: PiSdk) {
  yield* Effect.promise(async () => sdk.lifecycle.start())
  return { jobs: sdk.lifecycle.jobs.list().length }
})

const loopbackProxy = Effect.fn('flowdeck.test.callWorkspaceProxy')(function* (state: State) {
  const entry = Option.getOrThrow(Option.fromUndefinedOr(state.exports['WorkspaceProxy']))
  const props = { binding: 'PROBE', id: state.raw.id.toString() } satisfies WorkspaceProxyProps
  const proxy = yield* entry({ props })
  const response = yield* proxy.fetch(HttpClientRequest.get('https://workspace-proxy/health'))
  return { status: response.status, text: yield* response.text }
})

export const exposeSdkMethods = Effect.fn('flowdeck.test.exposeDevelopmentSdkFixture')((sdk: PiSdk, state: State) =>
  Effect.succeed({
    alarm: () => Effect.promise(async () => sdk.lifecycle.alarm()),
    capnwebTarget: () =>
      Effect.promise(async () => {
        // Deliberately return the Capnweb target to check its native RPC incompatibility.
        const workspace = new Workspace({ storage: state.raw.storage })
        await workspace.ready()
        return workspace.stub()
      }),
    fetch: observeJobs(sdk).pipe(Effect.map(HttpServerResponse.jsonUnsafe)),
    inspect: () =>
      observeJobs(sdk).pipe(
        Effect.map(({ jobs }) => ({
          jobs,
          sqlite: state.raw.storage.sql.exec<{ value: number }>(persistedSql).one().value,
        })),
      ),
    proxyHealth: () => loopbackProxy(state),
    schedule: () => scheduleJob(sdk),
  }),
)
