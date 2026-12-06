import { Effect } from 'effect'

import { Frontend } from './definition.ts'
import { FrontendRuntimeLayer } from './runtime-composition.ts'

/** The native runtime evaluates only its own Worker implementation. */
// oxlint-disable-next-line import/no-default-export -- The Alchemy Worker bridge consumes the default Effect entry export.
export default Frontend.pipe(Effect.provide(FrontendRuntimeLayer))
