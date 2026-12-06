import { WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import { Effect, Layer } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { PiSandbox } from '@/core/feature/pi/sandbox'
import { PiContainer } from '@/core/worker/pi/container'
import { PiSdk } from '@/core/worker/pi/sdk-service'
import { makeWorkflowRunStore } from '@/user-land/workflow/run-store'

import { DevelopmentExecutor, makeDevelopmentExecutor } from './feature/development.ts'

// The native Cloudflare module loads in workerd at activation.
const loadSdk = Effect.promise(async () => import('@/core/worker/pi/sdk-runtime')).pipe(
  Effect.flatMap(({ makePiSdk }) => makePiSdk),
)

export const makeDevelopmentRunRuntime = Effect.gen(function* () {
  // Alchemy discovers the Container binding during resource construction.
  yield* PiContainer
  const store = yield* makeWorkflowRunStore
  const environment = yield* WorkerEnvironment
  const workerEnvironment = Layer.succeed(WorkerEnvironment, environment)
  const dependencies = Layer.mergeAll(store, SecureRandom.layerWebCrypto, workerEnvironment)
  // oxlint-disable-next-line rules/no-effect-provide -- The DO activation constructs the native SDK from its fixed Worker bindings and stores.
  const sdk = Layer.effect(PiSdk, loadSdk).pipe(Layer.provideMerge(dependencies))
  const sandbox = Layer.effect(
    PiSandbox,
    Effect.map(PiSdk, (service) => service.sandbox),
  ).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- The DO exposes the sandbox from the same SDK instance used by native callbacks.
    Layer.provideMerge(sdk),
  )
  // oxlint-disable-next-line rules/no-effect-provide -- The DO activation constructs the executor using the activation's sandbox, persistence and Crypto.
  return Layer.effect(DevelopmentExecutor, makeDevelopmentExecutor).pipe(Layer.provideMerge(sandbox))
})
