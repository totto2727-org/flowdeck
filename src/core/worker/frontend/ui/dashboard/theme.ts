import { Effect, Schema } from 'effect'
import { Command, Component, Mount, UiSchema } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The public HTML vocabulary is exported only from effect/ui/html.
import { Html } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Kit widgets are exported only from effect/ui/kit.
import { Button } from 'effect/ui/kit'

export const themeMountId = 'flowdeck-theme'

const themeStorageKey = 'flowdeck.theme'
const themeData = 'theme'
const darkColor = '#101714'
const lightColor = '#f7f9f8'

const ThemeSchema = Schema.Literals(['dark', 'light'])
type Theme = typeof ThemeSchema.Type

// This static script runs in the document head before paint. It contains no request data.
export const themeBootstrap = `(() => {
  let theme = 'dark'
  try { if (localStorage.getItem('${themeStorageKey}') === 'light') theme = 'light' } catch {}
  document.documentElement.dataset.${themeData} = theme
  document.documentElement.classList.toggle('dark', theme === 'dark')
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '${darkColor}' : '${lightColor}')
})()`

// oxlint-disable-next-line rules/no-empty-object -- Mount.make requires an options argument for this no-argument browser mount.
const ReadTheme = Mount.make('ReadFlowdeckTheme', {}, (button: HTMLButtonElement) =>
  Effect.sync((): Theme => (button.ownerDocument.documentElement.dataset[themeData] === 'light' ? 'light' : 'dark')),
)

// The HTML host exposes focus and measurement but not document theme or local storage.
const SetTheme = Command.make('SetFlowdeckTheme', { args: { theme: ThemeSchema } }, ({ theme }) =>
  Effect.gen(function* () {
    const doc = globalThis.document
    doc.documentElement.dataset[themeData] = theme
    doc.documentElement.classList.toggle('dark', theme === 'dark')
    doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? darkColor : lightColor)
    yield* Effect.try(() => {
      globalThis.localStorage.setItem(themeStorageKey, theme)
    }).pipe(Effect.ignore)
    return Component.noop
  }),
)

const ThemeMessage = UiSchema.TaggedEnum({
  ThemeLoaded: { theme: ThemeSchema },
  // oxlint-disable-next-line rules/no-empty-object -- Effect UI's tagged message builder requires fields for the payload-less toggle event.
  ThemeToggled: {},
})
const ThemeModel = Schema.Literals(['awaiting-browser', 'dark', 'light'])

export const ThemeToggle = Html.component({
  message: ThemeMessage,
  model: ThemeModel,
  name: 'FlowdeckThemeToggle',
  props: Schema.Undefined,
}).make({
  init: () => 'awaiting-browser',
  update: {
    ThemeLoaded: (_step, { theme }) => theme,
    ThemeToggled: (step) => {
      const theme = step.model === 'light' ? 'dark' : 'light'
      return step.set(theme).run(SetTheme.make({ theme }))
    },
  },
  view: (html, model) => {
    const dark = model !== 'light'
    const mounted = ReadTheme().pipe(Mount.map((theme) => ThemeMessage.ThemeLoaded({ theme })))
    return Button(html, {
      element: html.button.onMount(mounted),
      onPress: ThemeMessage.ThemeToggled(),
      props: { disabled: model === 'awaiting-browser' },
    })
      .class('min-h-9 min-w-11 rounded-md border border-border bg-card px-3 text-xs font-medium hover:bg-secondary')
      .attrs({ 'aria-label': 'Dark mode', 'aria-pressed': dark ? 'true' : 'false', 'data-testid': 'theme-toggle' })
      .children(dark ? 'Dark' : 'Light')
  },
})
