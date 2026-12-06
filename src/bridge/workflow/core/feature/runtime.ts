import { QueryDatabaseBinding } from '@alchemy.run/cloudflare/D1'
import { Layer } from 'effect'
import { SecureRandom } from 'effect/crypto'

import type { WorkflowRegistry } from '@/core/feature/workflow/services/workflow-definition'
import { Workflows } from '@/core/feature/workflow/services/workflows'

import { WorkflowStoreLive } from './database.ts'
import { makeWorkflows } from './workflow.ts'

type D1Adapter = typeof QueryDatabaseBinding
type WorkflowStore = typeof WorkflowStoreLive

type WorkflowRuntime<E, R> = Layer.Layer<
  Workflows | Layer.Success<typeof SecureRandom.layerWebCrypto>,
  E,
  Exclude<R | Layer.Services<WorkflowStore>, Layer.Success<D1Adapter>> | Layer.Services<D1Adapter>
>

// The composition root supplies the installed workflows.
export const makeWorkflowRuntime = <E, R>(registry: Layer.Layer<WorkflowRegistry, E, R>): WorkflowRuntime<E, R> => {
  const dependencies = Layer.mergeAll(WorkflowStoreLive, registry, SecureRandom.layerWebCrypto)
  // oxlint-disable-next-line rules/no-effect-provide -- The integration Worker assembles the workflow service with persistence and the installed registry.
  const live = Layer.effect(Workflows, makeWorkflows).pipe(Layer.provide(dependencies))
  // oxlint-disable-next-line rules/no-effect-provide -- The integration Worker supplies the native database binding at its runtime root.
  return Layer.mergeAll(live, SecureRandom.layerWebCrypto).pipe(Layer.provide(QueryDatabaseBinding))
}
