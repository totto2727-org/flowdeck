import { Effect, Layer } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { DevelopmentWorkflowBinding, WorkflowBinding } from '@/bridge/workflow/user-land/feature/workflow-binding'
import { ExternalError } from '@/core/feature/workflow/domain/errors'
import { Store } from '@/core/feature/workflow/services/store'
import type { StoreService } from '@/core/feature/workflow/services/store'
import { deterministicSecureRandom } from '@/share/feature/identity/test-random.fixture'
import { resumeRun, startRun } from '@/user-land/workflow/demo/feature/demo'

const unavailable = (): Effect.Effect<never, ExternalError> =>
  Effect.fail(
    new ExternalError({
      cause: 'Development workflow not selected by this fixture',
      kind: 'service',
      operation: 'test binding',
    }),
  )

export const unavailableDevelopmentBinding = Layer.succeed(DevelopmentWorkflowBinding, {
  resume: unavailable,
  start: unavailable,
})

export const testBinding = (freshStore: Effect.Effect<StoreService>): Layer.Layer<WorkflowBinding> => {
  const worker = Layer.merge(Layer.effect(Store, freshStore), SecureRandom.layerWebCrypto)
  const execute = <A, E>(operation: Effect.Effect<A, E, Store | SecureRandom.SecureRandom>): Effect.Effect<A, E> =>
    // oxlint-disable-next-line rules/no-effect-provide -- Each simulated independent workflow Worker call must reload its Store from real D1.
    Effect.provide(operation, worker)
  return Layer.succeed(WorkflowBinding, {
    resume: (runId) => execute(resumeRun(runId)),
    start: (runId) => execute(startRun(runId)),
  })
}

export const testCrypto = deterministicSecureRandom('flowdeck-api')
