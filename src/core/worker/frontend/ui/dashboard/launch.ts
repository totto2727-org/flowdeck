import { Array, Function, Option } from 'effect'
import type { View } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- Kit widgets are exported only from effect/ui/kit.
import { Button } from 'effect/ui/kit'

import type { WorkflowSummary } from '@/core/worker/frontend/feature/view-model'

import { startRunPath } from './paths.ts'
import { eyebrowStyle } from './view.ts'
import type { HtmlView } from './view.ts'

const launchHeading = 'launch-heading'
const versionField = 'workflow-version'
const firstAdvertisedVersion = 0
const fieldStyle = 'w-full min-w-0 rounded-md border border-border bg-card px-2.5 py-2 text-xs'

const inputField = <Message>(
  html: HtmlView<Message>,
  input: WorkflowSummary['inputs'][number],
): View.Content<Message> => {
  const id = `launch-input-${input.name}`
  const attrs = {
    id,
    maxlength: `${input.maxLength}`,
    name: input.name,
    placeholder: input.placeholder,
    required: input.required ? '' : undefined,
  }
  const control =
    input.kind === 'textarea'
      ? html.textarea.attrs(attrs).class(fieldStyle, 'min-h-28 resize-y')
      : html.input.attrs({ ...attrs, type: 'text' }).class(fieldStyle)
  const required = html.span.attr('aria-hidden', 'true').class('ml-1 text-destructive').children('*')
  const label = html.label.attr('for', id).children(input.label, input.required && required)
  return html.div.key(input.name).class('grid gap-1').children(label, control)
}

const launchForm = <Message>(html: HtmlView<Message>, workflow: WorkflowSummary): View.Content<Message> => {
  const hasInputs = Array.isReadonlyArrayNonEmpty(workflow.inputs)
  const options = Array.map(workflow.versions, (version, index) =>
    html.option
      .key(version)
      .attrs({ selected: index === firstAdvertisedVersion ? '' : undefined, value: version })
      .children(version),
  )
  const select = html.select
    .attrs({ id: versionField, name: 'version', required: '' })
    .class(fieldStyle)
    .children(options)
  const label = html.label.attr('for', versionField).children('Version')
  const version = html.div.class('grid gap-1').children(label, select)
  const workflowId = html.input.attrs({ name: 'workflowId', type: 'hidden', value: workflow.workflowId })
  const inputs = Array.map(workflow.inputs, (input) => inputField(html, input))
  const submit = Button(html, { props: { type: 'submit' } })
    .class(
      'min-h-9 justify-self-start rounded-md bg-primary px-3.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90',
    )
    .children('Start run')

  return html.form
    .attrs({ action: startRunPath, 'aria-labelledby': launchHeading, method: 'post' })
    .class(
      'gap-3 text-xs max-sm:w-full',
      hasInputs ? 'grid min-w-0 max-w-lg flex-[1_1_20rem]' : 'flex flex-wrap items-end',
    )
    .children(workflowId, version, inputs, submit)
}

export const WorkflowLaunch = <Message>(
  html: HtmlView<Message>,
  workflow: Option.Option<WorkflowSummary>,
): View.Content<Message> => {
  const hasInputs = Option.exists(workflow, ({ inputs }) => Array.isReadonlyArrayNonEmpty(inputs))
  const subtitle = html.p.class(eyebrowStyle).children('Registered workflow')
  const name = Option.map(workflow, (entry) => entry.name)
  const title = html.h2
    .id(launchHeading)
    .class('text-lg font-semibold')
    .children(Option.getOrElse(name, () => 'No workflow registered'))
  const description = html.p
    .class('mt-1 text-xs text-muted-foreground')
    .children('Each run keeps its starting version and immutable graph.')
  const heading = html.div.children(subtitle, title, description)
  const form = Option.match(workflow, {
    onNone: Function.constUndefined,
    onSome: (entry) =>
      Array.isReadonlyArrayNonEmpty(entry.versions)
        ? launchForm(html, entry)
        : html.p.class('text-xs text-muted-foreground').children('No versions available.'),
  })
  return html.section
    .attrs({ 'aria-labelledby': launchHeading, 'data-has-inputs': `${hasInputs}` })
    .class(
      'mb-7 flex flex-wrap justify-between gap-5 rounded-xl border border-border bg-card p-6 max-sm:p-5',
      hasInputs ? 'items-start' : 'items-center',
    )
    .children(heading, form)
}
