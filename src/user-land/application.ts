import { Layer } from 'effect'

import WorkflowLive from '@/bridge/workflow/bridge/worker'
import ControlLive from '@/core/worker/control/control'
import { LocalSecurity, ProductionSecurity } from '@/core/worker/frontend/access'
import FrontendLive from '@/core/worker/frontend/frontend'
import DemoWorkflowLive from '@/user-land/workflow/demo/worker'
import DevelopmentWorkflowLive from '@/user-land/workflow/development/worker'

/** Assemble the complete application graph once, in static binding dependency order. */
const UserWorkflows = Layer.mergeAll(DemoWorkflowLive, DevelopmentWorkflowLive)
// oxlint-disable-next-line rules/no-effect-provide -- The deployment root supplies the installed Worker bindings to their integration Worker.
const WorkflowDependencies = WorkflowLive.pipe(Layer.provideMerge(UserWorkflows))
// oxlint-disable-next-line rules/no-effect-provide -- Control sees the integration Worker as its only internal service binding.
const ControlDependencies = ControlLive.pipe(Layer.provideMerge(WorkflowDependencies))
// oxlint-disable-next-line rules/no-effect-provide -- The frontend deployment binds Control while retaining the complete resource graph.
const ApplicationLive = FrontendLive.pipe(Layer.provideMerge(ControlDependencies))

// oxlint-disable-next-line rules/no-effect-provide -- The complete local deployment uses the fixed Access simulation.
export const DevelopmentLayer = ApplicationLive.pipe(Layer.provide(LocalSecurity))
// oxlint-disable-next-line rules/no-effect-provide -- The complete production deployment requires the configured Access security policy.
export const ProductionLayer = ApplicationLive.pipe(Layer.provide(ProductionSecurity))
