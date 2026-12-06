import { Effect, Layer, Predicate } from 'effect'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The browser HTML host is exported only from this subpath.
import { BrowserHost } from 'effect/ui/html'

import { themeMountId, ThemeToggle } from '@/core/worker/frontend/ui/dashboard/theme'

const theme = globalThis.document.querySelector(`#${themeMountId}`)
if (!Predicate.isNullish(theme)) {
  // oxlint-disable-next-line rules/no-effect-runtime-run -- This browser entry owns the theme island’s lifecycle.
  Effect.runFork(Layer.launch(BrowserHost.mount(ThemeToggle, undefined, theme)))
}
