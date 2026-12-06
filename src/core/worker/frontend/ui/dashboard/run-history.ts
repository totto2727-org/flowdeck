import { Array, Option } from 'effect'
import type { View } from 'effect/ui'

import type { RunId } from '@/core/feature/workflow/domain/identity'
import { shortId } from '@/core/worker/frontend/feature/presentation'
import type { Run } from '@/core/worker/frontend/feature/view-model'

import { dashboardPath } from './paths.ts'
import { eyebrowStyle } from './view.ts'
import type { HtmlView } from './view.ts'

const historyHeading = 'runs-heading'

const runRow = <Message>(html: HtmlView<Message>, run: Run, selected: Option.Option<RunId>): View.Content<Message> => {
  const current = Option.exists(selected, (id) => id === run.runId)
  const href = dashboardPath(Option.some(run.workflowId), Option.some(run.runId))
  const identity = html.code.class('text-xs font-semibold').children(`#${shortId(run.runId)}`)
  const version = html.span.class('rounded-full bg-secondary px-2 py-0.5 text-[10px]').children(run.workflowVersion)
  const title = html.span.class('flex items-center justify-between gap-2').children(identity, version)
  const dot = html.span.class('size-1.5 rounded-full bg-current').attr('aria-hidden', 'true')
  const status = html.span
    .attr('data-state', run.status)
    .class(
      'my-2 inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-[10px] text-muted-foreground capitalize data-[state=completed]:text-primary data-[state=failed]:text-destructive data-[state=waiting]:text-amber-800 dark:data-[state=waiting]:text-amber-300',
    )
    .children(dot, run.status)
  const created = html.time
    .attr('datetime', run.createdAt)
    .class('block text-[10px] wrap-anywhere text-muted-foreground')
    .children(run.createdAt)
  const link = html.a
    .attrs({ 'aria-current': current ? 'page' : undefined, href })
    .class(
      'block border-l-[3px] border-l-transparent px-4 py-3.5 text-left transition-colors hover:bg-secondary aria-[current=page]:border-l-primary aria-[current=page]:bg-secondary motion-reduce:transition-none',
    )
    .children(title, status, created)
  return html.li.key(run.runId).children(link)
}

const historyHeader = <Message>(html: HtmlView<Message>, count: number): View.Content<Message> => {
  const badge = html.span
    .class('ml-1.5 rounded-sm bg-secondary px-1.5 py-0.5 align-middle text-[10px]')
    .children(`${count}`)
  const title = html.h2.id(historyHeading).class('text-lg font-semibold').children('Runs', badge)
  const subtitle = html.p.class(eyebrowStyle).children('Execution history')
  const order = html.span.class('pb-1 text-right text-[11px] text-muted-foreground').children('Newest first')
  return html.div
    .class('flex items-end justify-between gap-3 border-b border-border px-4 py-4')
    .children(html.div.children(subtitle, title), order)
}

const emptyHistory = <Message>(html: HtmlView<Message>): View.Content<Message> => {
  const title = html.h3.class('mb-2 text-sm font-semibold').children('No runs yet')
  const description = html.p
    .class('text-xs text-muted-foreground')
    .children('Choose a version and start the first run for this workflow.')
  return html.div.class('px-4 py-11 text-center').children(title, description)
}

export const RunHistory = <Message>(
  html: HtmlView<Message>,
  runs: Readonly<Run[]>,
  selected: Option.Option<RunId>,
): View.Content<Message> => {
  const items = Array.map(runs, (run) => runRow(html, run, selected))
  const history = Array.isReadonlyArrayNonEmpty(items)
    ? html.ul
        .attrs({ 'aria-label': 'Persisted runs', role: 'list' })
        .class('max-h-[650px] list-none divide-y divide-border overflow-y-auto max-sm:max-h-[270px]')
        .children(items)
    : emptyHistory(html)
  const heading = historyHeader(html, Array.length(runs))
  return html.section
    .attr('aria-labelledby', historyHeading)
    .class('min-w-0 rounded-xl border border-border bg-card')
    .children(heading, history)
}
