import { Layer } from 'effect'

import WorkflowLive from '@/bridge/workflow/bridge/worker'
import ControlLive from '@/core/worker/control/control'
import { LocalSecurity, ProductionSecurity } from '@/core/worker/frontend/access'
import FrontendLive from '@/core/worker/frontend/frontend'
import DemoWorkflowLive from '@/user-land/workflow/demo/worker'
import DevelopmentWorkflowLive from '@/user-land/workflow/development/worker'

/** Assemble the complete application graph once, in static binding dependency order. */
const UserWorkflows = Layer.mergeAll(DemoWorkflowLive, DevelopmentWorkflowLive)
// oxlint-disable-next-line rules/no-effect-provide -- This runtime boundary provides service layers at the composition root.
const WorkflowDependencies = WorkflowLive.pipe(Layer.provideMerge(UserWorkflows))
// oxlint-disable-next-line rules/no-effect-provide -- This runtime boundary provides service layers at the composition root.
const ControlDependencies = ControlLive.pipe(Layer.provideMerge(WorkflowDependencies))
// oxlint-disable-next-line rules/no-effect-provide -- This runtime boundary provides service layers at the composition root.
const ApplicationLive = FrontendLive.pipe(Layer.provideMerge(ControlDependencies))

// oxlint-disable-next-line rules/no-effect-provide -- This runtime boundary provides service layers at the composition root.
export const DevelopmentLayer = ApplicationLive.pipe(Layer.provide(LocalSecurity))
// oxlint-disable-next-line rules/no-effect-provide -- This runtime boundary provides service layers at the composition root.
export const ProductionLayer = ApplicationLive.pipe(Layer.provide(ProductionSecurity))
