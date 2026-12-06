import type { Effect } from 'effect'
import { Layer, Predicate } from 'effect'
import { HttpRouter } from 'effect/http'

import { makeWorkflows } from '@/bridge/workflow/core/feature/workflow'
import { makeWorkflowRegistry } from '@/bridge/workflow/user-land/feature/registration'
import { Store } from '@/core/feature/workflow/services/store'
import type { StoreService } from '@/core/feature/workflow/services/store'
import { WorkflowRegistry } from '@/core/feature/workflow/services/workflow-definition'
import type { RegisteredWorkflow } from '@/core/feature/workflow/services/workflow-definition'
import { Workflows } from '@/core/feature/workflow/services/workflows'
import { ApiRoutes } from '@/core/worker/control/feature/router'

import { testBinding, testCrypto, unavailableDevelopmentBinding } from './d1-workflow-binding.fixture.ts'

type WebHandler = Readonly<{
  dispose: () => Promise<void>
  handler: (request: Request) => Promise<Response>
}>

export const workflowsLayer = (
  store: StoreService,
  freshStore: Effect.Effect<StoreService>,
  registry?: Readonly<RegisteredWorkflow[]>,
): Layer.Layer<Workflows> => {
  const bindings = Layer.mergeAll(testBinding(freshStore), unavailableDevelopmentBinding)
  const workflows = Predicate.isNullish(registry)
    ? // oxlint-disable-next-line rules/no-effect-provide -- Without a test-supplied registry, resolve the real native workflow bindings for this database.
      Layer.effect(WorkflowRegistry, makeWorkflowRegistry).pipe(Layer.provide(bindings))
    : Layer.succeed(WorkflowRegistry, registry)
  const services = Layer.mergeAll(workflows, Layer.succeed(Store, store), testCrypto)
  // oxlint-disable-next-line rules/no-effect-provide -- Construct the Workflows capability against the selected registry and its scenario-owned D1 store.
  return Layer.effect(Workflows, makeWorkflows).pipe(Layer.provide(services))
}

export const makeApi = (
  store: StoreService,
  freshStore: Effect.Effect<StoreService>,
  registry?: Readonly<RegisteredWorkflow[]>,
): WebHandler => {
  const work = workflowsLayer(store, freshStore, registry)
  // oxlint-disable-next-line rules/no-effect-provide -- Each paired API handler dispatches only through its scenario’s workflow registry and database.
  const routes = ApiRoutes.pipe(HttpRouter.provideRequest(work))
  return HttpRouter.toWebHandler(routes)
}
