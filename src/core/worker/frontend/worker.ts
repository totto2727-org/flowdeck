import { Effect } from 'effect'

import { Frontend } from './definition.ts'
import { FrontendRuntimeLayer } from './runtime-composition.ts'

/** The native runtime evaluates only its own Worker implementation. */
// oxlint-disable-next-line import/no-default-export -- The Alchemy Worker bridge consumes the default Effect entry export.
export default Frontend.pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- This native Worker entry initializes only the frontend runtime graph, not sibling deployments.
  Effect.provide(FrontendRuntimeLayer),
)
