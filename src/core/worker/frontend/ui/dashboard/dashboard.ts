import { Array, Data, Function, Option, Schema } from 'effect'
import type { View } from 'effect/ui'

import type { RunId, WorkflowId } from '@/core/feature/workflow/domain/identity'
import type { Run, RunDetail, WorkflowSummary } from '@/core/worker/frontend/feature/view-model'

import { WorkflowLaunch } from './launch.ts'
import { dashboardPath } from './paths.ts'
import { RunHistory } from './run-history.ts'
import { RunRecovery } from './run-recovery.ts'
import { themeMountId } from './theme.ts'
import { eyebrowStyle } from './view.ts'
import type { HtmlView } from './view.ts'

const mainId = 'main-content'
const linkStyle =
  'inline-flex min-h-9 items-center rounded-md border border-border bg-card px-3 text-xs font-medium hover:bg-secondary'

// oxlint-disable-next-line eslint/no-redeclare -- Expose the notice schema and its inferred type under the same name.
export const DashboardNotice = Schema.TaggedUnion({
  Error: { message: Schema.String },
  // oxlint-disable-next-line rules/no-empty-object -- The Effect Schema tagged-union builder requires fields for the payload-less None case.
  None: {},
  Status: { message: Schema.String },
})
export type DashboardNotice = typeof DashboardNotice.Type
export const noDashboardNotice = Data.taggedEnum<DashboardNotice>().None()

export type DashboardProps<Message> = Readonly<{
  notice: DashboardNotice
  runs: Readonly<Run[]>
  selected: Option.Option<RunDetail>
  trace: View.Content<Message> | undefined
  workflowId: Option.Option<WorkflowId>
  workflows: Readonly<WorkflowSummary[]>
}>

const navigation = <Message>(
  html: HtmlView<Message>,
  workflows: Readonly<WorkflowSummary[]>,
  selected: Option.Option<WorkflowId>,
): View.Content<Message> => {
  const mark = html.span
    .attr('aria-hidden', 'true')
    .class('grid size-8 place-items-center rounded-lg bg-[#1e4437] text-[#c8f2d5]')
    .children('F')
  const home = html.a
    .attrs({ 'aria-label': 'Flowdeck home', href: '/' })
    .class('flex items-center gap-2 text-xl font-bold')
    .children(mark, 'flowdeck')
  const workspace = html.p.class('mt-4 text-xs font-semibold max-[800px]:hidden').children('Control plane')
  const overview = html.a
    .attr('href', `#${mainId}`)
    .class('rounded-md bg-card px-3 py-2.5 text-xs font-medium max-[800px]:hidden')
    .children('Overview')
  const caption = html.p
    .class('mt-4 max-[800px]:hidden', eyebrowStyle)
    .children(`Workflows · ${Array.length(workflows)}`)
  const links = Array.map(workflows, ({ name, workflowId }) => {
    const current = Option.exists(selected, (id) => id === workflowId)
    const href = dashboardPath(Option.some(workflowId))
    return html.a
      .key(workflowId)
      .attrs({ 'aria-current': current ? 'page' : undefined, href })
      .class(
        'rounded-md px-3 py-2.5 text-xs font-medium wrap-anywhere text-muted-foreground hover:bg-card aria-[current=page]:bg-card aria-[current=page]:text-primary',
      )
      .children(name)
  })
  const catalog = html.nav
    .attr('aria-label', 'Registered workflows')
    .class('flex flex-col gap-1 max-[800px]:flex-row max-[800px]:flex-wrap')
    .children(links)
  const binding = html.p.class('text-[10px] text-muted-foreground').children('Static service binding')
  const control = html.div
    .class('mt-auto pt-5 text-xs max-[800px]:hidden')
    .children(html.strong('Workflow control'), binding)

  return html.aside
    .attr('aria-label', 'Workflow navigation')
    .class(
      'flex flex-col gap-3 border-r border-border bg-secondary px-4 py-5 max-[800px]:flex-row max-[800px]:flex-wrap max-[800px]:items-center max-[800px]:justify-between max-[800px]:border-r-0 max-[800px]:border-b max-[800px]:py-3',
    )
    .children(home, workspace, overview, caption, catalog, control)
}

const header = <Message>(html: HtmlView<Message>): View.Content<Message> => {
  const location = html.strong.class('text-foreground').children('Overview')
  const breadcrumb = html.p.class('text-xs text-muted-foreground').children('Workspace / ', location)
  const badge = html.span
    .class('rounded-full border border-border px-2.5 py-1 text-[10px] text-muted-foreground')
    .children('Control API')
  const toggle = html.div.attr('id', themeMountId)
  const controls = html.div.class('flex items-center gap-2.5').children(toggle, badge)
  return html.header
    .class(
      'flex min-h-14 items-center justify-between gap-4 border-b border-border bg-card px-9 max-md:px-5 max-sm:px-4',
    )
    .children(breadcrumb, controls)
}

const noticeArea = <Message>(
  html: HtmlView<Message>,
  notice: DashboardNotice,
  refresh: string,
): View.Content<Message> | undefined =>
  DashboardNotice.match(notice, {
    Error: ({ message }) => {
      const detail = html.p.class('my-2 text-sm text-muted-foreground').children(message)
      const retry = html.a.attr('href', refresh).class(linkStyle).children('Refresh persisted state')
      return html.div
        .attr('role', 'alert')
        .class('mb-5 rounded-lg border border-destructive/40 bg-card px-4 py-3')
        .children(html.strong('Request could not be completed'), detail, retry)
    },
    None: Function.constUndefined,
    Status: ({ message }) =>
      html.p
        .attr('role', 'status')
        .class('mb-5 rounded-lg border border-border bg-card px-4 py-3 text-sm')
        .children(message),
  })

const metrics = <Message>(
  html: HtmlView<Message>,
  workflows: Readonly<WorkflowSummary[]>,
  runs: Readonly<Run[]>,
): View.Content<Message> => {
  const entries = [
    { caption: 'Code-defined, versioned', label: 'Registered workflows', value: Array.length(workflows) },
    { caption: 'Persisted executions', label: 'Total runs', value: Array.length(runs) },
    {
      caption: 'Explicit resume required',
      label: 'Waiting',
      value: Array.countBy(runs, (run) => run.status === 'waiting'),
    },
    {
      caption: 'Terminal executions',
      label: 'Completed',
      value: Array.countBy(runs, (run) => run.status === 'completed'),
    },
  ]
  const cards = Array.map(entries, ({ caption, label, value }) => {
    const title = html.dt.class('text-xs text-muted-foreground').children(label)
    const total = html.strong.class('my-1 block text-2xl font-semibold').children(`${value}`)
    const detail = html.span.class('text-[10px] text-muted-foreground').children(caption)
    return html.div
      .key(label)
      .class('rounded-xl border border-border bg-card p-4')
      .children(title, html.dd(total, detail))
  })
  return html.dl.class('mb-6 grid grid-cols-4 gap-3 max-sm:grid-cols-2').children(cards)
}

const overviewHeading = <Message>(html: HtmlView<Message>, refresh: string): View.Content<Message> => {
  const subtitle = html.p.class(eyebrowStyle).children('Workflow orchestration')
  const title = html.h1.class('mb-1 text-3xl font-semibold tracking-tight').children('Overview')
  const description = html.p
    .class('text-sm text-muted-foreground')
    .children('Start a workflow. Follow every transition.')
  const reload = html.a.attr('href', refresh).class(linkStyle).children('Refresh')
  return html.div
    .class('mb-6 flex items-center justify-between gap-3')
    .children(html.div(subtitle, title, description), reload)
}

const emptyExplorer = <Message>(html: HtmlView<Message>): View.Content<Message> => {
  const subtitle = html.p.class(eyebrowStyle).children('Execution explorer')
  const title = html.h2.class('my-2 text-xl font-semibold').children('Your workflow, in focus.')
  const description = html.p
    .class('max-w-sm text-sm text-muted-foreground')
    .children('Select a run to explore its graph, inspect node executions, and view committed state and events.')
  const data = html.p
    .class('mt-5 border-t border-border pt-4 text-[10px] tracking-wider text-muted-foreground uppercase')
    .children('No generated or preview data')
  return html.section
    .class(
      'flex min-h-[330px] min-w-0 flex-col items-center justify-center rounded-xl border border-border bg-card p-8 text-center',
    )
    .children(subtitle, title, description, data)
}

const selectedWorkflow = <Message>(props: DashboardProps<Message>): Option.Option<WorkflowSummary> => {
  const chosen = Option.orElse(
    Option.map(props.selected, (detail) => detail.run.workflowId),
    () => props.workflowId,
  )
  const known = Option.flatMap(chosen, (id) => Array.findFirst(props.workflows, (item) => item.workflowId === id))
  return Option.orElse(known, () => Array.head(props.workflows))
}

const executionPanels = <Message>(
  html: HtmlView<Message>,
  props: DashboardProps<Message>,
  { selected, workflowId }: Readonly<{ selected: Option.Option<RunId>; workflowId: Option.Option<WorkflowId> }>,
): View.Content<Message> => {
  const runs = Array.filter(props.runs, (run) => Option.exists(workflowId, (id) => id === run.workflowId))
  const history = RunHistory(html, runs, selected)
  const explorer = props.trace ?? emptyExplorer(html)
  const recovery = Option.match(props.selected, {
    onNone: Function.constUndefined,
    onSome: ({ run }) => RunRecovery(html, run),
  })
  const inspector = html.div.class('min-w-0').children(recovery, explorer)
  return html.div
    .class(
      'grid grid-cols-[260px_minmax(0,1fr)] items-start gap-5 max-lg:grid-cols-[215px_minmax(0,1fr)] max-sm:grid-cols-1',
    )
    .children(history, inspector)
}

const dashboardMain = <Message>(
  html: HtmlView<Message>,
  props: DashboardProps<Message>,
  workflow: Option.Option<WorkflowSummary>,
): View.Content<Message> => {
  const workflowId = Option.map(workflow, (item) => item.workflowId)
  const selected = Option.map(props.selected, (detail) => detail.run.runId)
  const refresh = dashboardPath(workflowId, selected)
  const overview = overviewHeading(html, refresh)
  const notice = noticeArea(html, props.notice, refresh)
  const cards = metrics(html, props.workflows, props.runs)
  const launch = WorkflowLaunch(html, workflow)
  const panels = executionPanels(html, props, { selected, workflowId })
  const footer = html.footer
    .class('mt-8 flex flex-wrap justify-between gap-2 border-t border-border pt-4 text-[10px] text-muted-foreground')
    .children(html.span('Flowdeck · Effect-native orchestration'), html.span('Graph / State / Events'))
  return html.main
    .attrs({ 'aria-busy': 'false', id: mainId, tabindex: '-1' })
    .class('mx-auto max-w-[1660px] px-9 py-8 max-md:px-5 max-sm:px-4 max-sm:py-6')
    .children(overview, notice, cards, launch, panels, footer)
}

export const Dashboard = <Message>(html: HtmlView<Message>, props: DashboardProps<Message>): View.Content<Message> => {
  const workflow = selectedWorkflow(props)
  const workflowId = Option.map(workflow, (item) => item.workflowId)
  const skip = html.a
    .attr('href', `#${mainId}`)
    .class('sr-only z-20 rounded-md bg-card p-3 focus:not-sr-only focus:fixed focus:top-2 focus:left-2')
    .children('Skip to dashboard')
  const sidebar = navigation(html, props.workflows, workflowId)
  const topbar = header(html)
  const main = dashboardMain(html, props, workflow)
  const workspace = html.div.class('min-w-0').children(topbar, main)

  return html.div
    .class(
      'grid min-h-dvh grid-cols-[222px_minmax(0,1fr)] max-[1100px]:grid-cols-[185px_minmax(0,1fr)] max-[800px]:grid-cols-1',
    )
    .children(skip, sidebar, workspace)
}
