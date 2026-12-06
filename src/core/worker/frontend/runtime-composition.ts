import { Frontend } from './definition.ts'
import { makeFrontend } from './feature/effect-ui/application.ts'

/** The native bridge supplies existing bindings. Capture the handler without importing deployment resources. */
// oxlint-disable-next-line rules/no-empty-object -- Alchemy Worker.make requires deployment props, but native runtime capture must not redeclare deployment configuration.
export const FrontendRuntimeLayer = Frontend.make({}, makeFrontend)
