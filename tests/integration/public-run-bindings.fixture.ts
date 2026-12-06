import { Array, Effect, MutableRef } from 'effect'
import { SecureRandom } from 'effect/crypto'

import { makeWorkflowRegistry } from '@/bridge/workflow/user-land/feature/registration'
import { DevelopmentWorkflowBinding, WorkflowBinding } from '@/bridge/workflow/user-land/feature/workflow-binding'
import { PiSandbox } from '@/core/feature/pi/sandbox'
import { ExternalError } from '@/core/feature/workflow/domain/errors'
import { Store } from '@/core/feature/workflow/services/store'
import type { StoreService } from '@/core/feature/workflow/services/store'
import type { WorkflowRegistry } from '@/core/feature/workflow/services/workflow-definition'
import { resumeRun, startRun } from '@/user-land/workflow/demo/feature/demo'
import { resumeDevelopmentRun, startDevelopmentRun } from '@/user-land/workflow/development/feature/development'

export const observedRegistry = (
  stores: Effect.Effect<StoreService>,
  sandbox: typeof PiSandbox.Service,
  { lost, record }: Readonly<{ lost: MutableRef.MutableRef<boolean>; record: (entry: string) => void }>,
): Effect.Effect<typeof WorkflowRegistry.Service> => {
  const execute = <A, E>(
    program: Effect.Effect<A, E, Store | PiSandbox | SecureRandom.SecureRandom>,
  ): Effect.Effect<A, E> =>
    Effect.flatMap(stores, (store) =>
      program.pipe(
        Effect.provideService(Store, store),
        Effect.provideService(PiSandbox, sandbox),
        Effect.provide(SecureRandom.layerWebCrypto),
      ),
    )
  return makeWorkflowRegistry.pipe(
    Effect.provideService(WorkflowBinding, {
      resume: (id) => execute(resumeRun(id)),
      start: (id) =>
        MutableRef.get(lost)
          ? Effect.fail(new ExternalError({ cause: 'disconnected test binding', kind: 'service', operation: 'start' }))
          : execute(startRun(id)),
    }),
    Effect.provideService(DevelopmentWorkflowBinding, {
      resume: (id) => execute(resumeDevelopmentRun(id)),
      start: (id) => execute(startDevelopmentRun(id)),
    }),
    Effect.map(
      Array.map((workflow) => {
        const dispatch =
          (method: 'resume' | 'start'): typeof workflow.binding.start =>
          (id) =>
            Effect.sync(() => {
              record(`${method} ${workflow.summary.workflowId} ${id}`)
            }).pipe(Effect.andThen(workflow.binding[method](id)))
        return {
          binding: { resume: dispatch('resume'), start: dispatch('start') },
          prepare: workflow.prepare,
          summary: workflow.summary,
        } satisfies typeof workflow
      }),
    ),
  )
}
