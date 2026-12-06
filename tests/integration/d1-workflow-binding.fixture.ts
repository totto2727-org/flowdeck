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

export const testBinding = (freshStore: Effect.Effect<StoreService>): Layer.Layer<WorkflowBinding> =>
  Layer.succeed(WorkflowBinding, {
    resume: (runId) =>
      Effect.flatMap(freshStore, (persisted) =>
        resumeRun(runId).pipe(Effect.provideService(Store, persisted), Effect.provide(SecureRandom.layerWebCrypto)),
      ),
    start: (runId) =>
      Effect.flatMap(freshStore, (persisted) =>
        startRun(runId).pipe(Effect.provideService(Store, persisted), Effect.provide(SecureRandom.layerWebCrypto)),
      ),
  })

export const testCrypto = deterministicSecureRandom('flowdeck-api')
