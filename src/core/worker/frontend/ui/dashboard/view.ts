import type { View } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Public HTML vocabularies are exported only from effect/ui/html.
import type { Html } from 'effect/ui/html'

export type HtmlView<Message> = View.WithTags<Message, unknown, Html.Elements>

export const eyebrowStyle = 'mb-1 text-[10px] font-semibold tracking-widest text-muted-foreground uppercase'
