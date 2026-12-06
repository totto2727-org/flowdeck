import { DurableObjectState, WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import { Lifecycle } from 'agents/lifecycle'
import { RuntimeContext } from 'alchemy/RuntimeContext'
import { Effect, Predicate } from 'effect'

import { makeContainerHarness } from './feature/container-harness.ts'
import { decodeEnvironment } from './feature/container-host.ts'
import { containerInactivityTimeout, makeContainerLease, scheduleLease } from './feature/container-lease.ts'
import { ContainerSdkHost } from './feature/container-sdk-host.ts'
import { makeHarnessSandbox } from './feature/harness-sandbox.ts'
import { sdkWebSocketEvents } from './feature/sdk-websocket.ts'

const switchingProtocols = 101

// Construct once inside the Effect DO activation after its complete services exist.
export const makePiSdk = Effect.gen(function* () {
  const state = yield* DurableObjectState
  const env = yield* WorkerEnvironment.pipe(Effect.flatMap(decodeEnvironment), Effect.orDie)
  const runtime = yield* RuntimeContext
  const lease = yield* makeContainerLease
  const host = new ContainerSdkHost(state.raw, env, {
    renew: lease.renew,
    start: async (currentHost) => {
      const next = await lease.renew(currentHost)
      if (Predicate.isNotNullish(next)) {
        // oxlint-disable-next-line eslint/no-use-before-define -- Lifecycle invokes this callback only after construction when it starts or resumes.
        await scheduleLease(lifecycle.jobs, next.rescheduleAt)
      }
    },
  })
  const { harness, modelId } = makeContainerHarness(host, env)
  const lifecycle = new Lifecycle(host).use(harness)
  const sandbox = yield* makeHarnessSandbox({
    harness,
    initialize: (runId) =>
      // oxlint-disable-next-line rules/no-effect-provide -- Close the native lease storage over this DO runtime, not the invoking Machine or request context.
      lease.initialize(lifecycle, runId).pipe(Effect.provideService(RuntimeContext, runtime)),
    modelId,
  })
  return {
    fetch: (request: Request) =>
      Effect.promise(async () => {
        const response = await host.backend.handleFetch(request)
        if (response.status === switchingProtocols) {
          await host.getWorkspaceContainer().setInactivityTimeout(containerInactivityTimeout)
        }
        return response
      }),
    lifecycle,
    sandbox,
    ...sdkWebSocketEvents(lifecycle),
  }
})
