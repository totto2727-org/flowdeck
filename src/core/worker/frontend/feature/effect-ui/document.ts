import { Effect, Match, Option, Predicate, Schema } from 'effect'
import { Head } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official host and SSR renderer live in the HTML subpath.
import { Html, HtmlServer } from 'effect/ui/html'

import { Dashboard } from '@/core/worker/frontend/ui/dashboard/dashboard'
import { dashboardPath } from '@/core/worker/frontend/ui/dashboard/paths'
import { themeBootstrap } from '@/core/worker/frontend/ui/dashboard/theme'
import { TraceDetail } from '@/core/worker/frontend/ui/trace/trace'

import { DashboardViewProps } from './dashboard-data.ts'

const noNotice = Schema.TaggedStruct('None', {}).make({})
const localOrigin = 'https://flowdeck.invalid'
const tracePath = (props: DashboardViewProps, runId: string): string => {
  const path = dashboardPath(Option.fromNullishOr(props.workflowId), Option.some(runId))
  const url = new URL(path, localOrigin)
  if (props.nodeOnly) {
    url.searchParams.set('nodeOnly', '1')
  }
  return `${url.pathname}${url.search}`
}

const DashboardPage = Html.component({
  message: Schema.Never,
  model: Schema.Struct({}),
  name: 'FlowdeckDashboard',
  props: DashboardViewProps,
}).make({
  head: () => [Head.title('Flowdeck')],
  init: () => ({}),
  update: (page) => page.model,
  view: (html) => {
    const { nodeId, runs, selection, workflowId, workflows } = html.props
    const selected = Match.valueTags(selection, {
      Overview: () => Option.none(),
      Run: ({ detail }) => Option.some(detail),
    })
    const trace = Option.map(selected, (detail) =>
      TraceDetail(html, {
        props: {
          basePath: tracePath(html.props, detail.run.runId),
          detail,
          ...(!Predicate.isNullish(nodeId) && { selectedNode: nodeId }),
        },
      }),
    )
    return Dashboard(html, {
      notice: noNotice,
      runs,
      selected,
      trace: Option.getOrUndefined(trace),
      workflowId: Option.fromNullishOr(workflowId),
      workflows,
    })
  },
})

const withThemeHead = (page: HtmlServer.Rendered<unknown>): HtmlServer.Rendered<unknown> => ({
  ...page,
  head: `<script>${themeBootstrap}</script>${page.head}`,
})

/**
 * Render the dashboard without serializing run data into client props.
 * @param {DashboardViewProps} props The canonical request-scoped dashboard data.
 * @returns {Effect.Effect<HtmlServer.Rendered<unknown>>} The static page and browser theme bootstrapping head.
 */
export const renderDashboard = (props: DashboardViewProps): Effect.Effect<HtmlServer.Rendered<unknown>> =>
  HtmlServer.renderToHtml(DashboardPage, props).pipe(Effect.map(withThemeHead))
