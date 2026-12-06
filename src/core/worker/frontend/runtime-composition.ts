import { Frontend } from './definition.ts'
import { makeFrontend } from './feature/effect-ui/application.ts'

/** The native bridge supplies existing bindings. Capture the handler without importing deployment resources. */
export const FrontendRuntimeLayer = Frontend.make({}, makeFrontend)
