import { Array, Function, Option, Predicate, Schema, Tuple } from 'effect'
import { Command, UiSchema } from 'effect/ui'
import type { View } from 'effect/ui'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The HTML component nodes and commands are exported only here.
import { Html, HtmlCommand } from 'effect/ui/html'

import {
  Run as DomainRun,
  RunDetail as DomainRunDetail,
  RunEvent as DomainRunEvent,
} from '@/core/feature/workflow/domain/model'
import {
  eventLabel,
  graphSize,
  latestExecution,
  nodeEvents,
  nextNode,
  orderedEvents,
  renderJson,
} from '@/core/worker/frontend/feature/presentation'

const RunCodec = Schema.Struct({
  ...DomainRun.fields,
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
  workflowVersion: Schema.SemVerFromString,
})
const EventCodec = DomainRunEvent.mapMembers(
  Tuple.map(Schema.fieldsAssign({ createdAt: Schema.DateTimeUtcFromString })),
)
const DetailCodec = Schema.Struct({ ...DomainRunDetail.fields, events: Schema.Array(EventCodec), run: RunCodec })
const Props = Schema.Struct({
  basePath: Schema.String,
  detail: Schema.toEncoded(DetailCodec),
  selectedNode: Schema.optionalKey(Schema.String),
})

const link = (base: string, changes: Readonly<Record<string, string | undefined>>, fragment: string): string => {
  const url = new URL(base, 'https://flowdeck.invalid')
  Object.entries(changes).forEach(([key, value]) => {
    if (Predicate.isNullish(value)) {
      url.searchParams.delete(key)
    } else {
      url.searchParams.set(key, value)
    }
  })
  return `${url.pathname}${url.search}${fragment}`
}

type Detail = (typeof Props.Type)['detail']
type Node = Detail['shapes']['nodes'][number]
type Edge = Detail['shapes']['edges'][number]
type Event = Detail['events'][number]
const Message = UiSchema.TaggedEnum({ FocusNode: { nodeId: Schema.String } })
type TraceMessage = typeof Message.Type
const GraphNode = Html.ref('GraphNode', 'a')
type HtmlView = View.WithTags<TraceMessage, unknown, Html.Elements>
type Content = View.Content<TraceMessage>
const midpoint = 2
const bend = 28
const arrowWidth = 8
const arrowHeight = 4
const labelOffset = 10
const preClass = 'overflow-auto whitespace-pre-wrap break-all'

const findNode = (detail: Detail, nodeId: string | undefined): Node | undefined =>
  Option.getOrUndefined(Array.findFirst(detail.shapes.nodes, (node) => node.nodeId === nodeId))

const nodeLink = (html: HtmlView, node: Node, { basePath, detail, selectedNode }: typeof Props.Type): Content => {
  const title = html.strong.children(node.label)
  const status = html.span.children(`${node.kind} · ${node.state}`)
  // Persisted positions require runtime geometry rather than static Tailwind classes.
  const geometry = `left:${node.position.x}px;top:${node.position.y}px;width:${node.size.width}px;height:${node.size.height}px`
  return html.a
    .key(node.id)
    .ref(GraphNode.at(node.nodeId))
    .on(
      'keydown',
      ({ alt, composing, ctrl, key, meta, shift }) => {
        const target = nextNode(
          detail.shapes.nodes.map(({ nodeId }) => nodeId),
          node.nodeId,
          key,
        )
        return alt || composing || ctrl || meta || shift || Predicate.isNullish(target)
          ? undefined
          : Message.FocusNode({ nodeId: target })
      },
      { preventDefault: true },
    )
    .attr('href', link(basePath, { node: node.nodeId }, '#node-inspector'))
    .attr('aria-current', node.nodeId === selectedNode ? 'true' : undefined)
    .attr('data-state', node.state)
    .attr('style', geometry)
    .class(
      'absolute flex flex-col justify-center rounded border bg-card p-2 focus-visible:outline focus-visible:outline-2 aria-[current=true]:ring-2 data-[state=running]:border-blue-500 data-[state=failed]:border-red-500 data-[state=succeeded]:border-green-500 data-[state=waiting]:border-yellow-500',
    )
    .children(title, status)
}

const edgeView = (html: HtmlView, edge: Edge, [source, target]: [Node, Node]): Content => {
  const x1 = source.position.x + source.size.width
  const y1 = source.position.y + source.size.height / midpoint
  const x2 = target.position.x
  const y2 = target.position.y + target.size.height / midpoint
  const path = html.path
    .attr('d', `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`)
    .attr('data-traversed', String(edge.traversed))
    .class('fill-none stroke-muted-foreground stroke-2 data-[traversed=true]:stroke-green-600')
  const arrow = html.path
    .attr('d', `M ${x2 - arrowWidth} ${y2 - arrowHeight} L ${x2} ${y2} L ${x2 - arrowWidth} ${y2 + arrowHeight}`)
    .class('fill-none stroke-muted-foreground stroke-2')
  const label = edge.label
    ? html.svgText
        .attr('x', String((x1 + x2) / midpoint))
        .attr('y', String((y1 + y2) / midpoint - labelOffset))
        .attr('text-anchor', 'middle')
        .class('fill-muted-foreground text-xs')
        .children(edge.label)
    : undefined
  return html.g.key(edge.id).children(path, arrow, label)
}

const graphEdge = (html: HtmlView, detail: Detail, edge: Edge): Content[] => {
  const source = findNode(detail, edge.source)
  const target = findNode(detail, edge.target)
  return source && target ? [edgeView(html, edge, [source, target])] : []
}

const connection = (html: HtmlView, detail: Detail, edge: Edge): Content => {
  const source = findNode(detail, edge.source)
  const target = findNode(detail, edge.target)
  const description = `${source?.label ?? edge.source} → ${target?.label ?? edge.target}${edge.label ? ` (${edge.label})` : ''} · ${edge.traversed ? 'traversed' : 'not traversed'}`
  return html.li.key(edge.id).children(description)
}

const connectionsPanel = (html: HtmlView, detail: Detail): Content => {
  const items = Array.map(detail.shapes.edges, (edge) => connection(html, detail, edge))
  const label = html.summary.children('Connections')
  const list = html.ul.children(items)
  const connections = html.details.children(label, list)
  return connections
}

const topology = (html: HtmlView, props: typeof Props.Type): Content => {
  const { detail } = props
  const size = graphSize(detail.shapes)
  const nodes = Array.map(detail.shapes.nodes, (node) => nodeLink(html, node, props))
  const edges = Array.flatMap(detail.shapes.edges, (edge) => graphEdge(html, detail, edge))
  const svg = html.svg
    .attr('width', String(size.width))
    .attr('height', String(size.height))
    .attr('aria-hidden', 'true')
    .class('absolute left-0 top-0')
    .children(edges)
  // The canvas and SVG share the persisted graph dimensions.
  const canvas = html.div
    .attr('style', `width:${size.width}px;height:${size.height}px`)
    .class('relative mx-auto')
    .children(svg, nodes)
  const graph = html.div
    .attr('aria-label', 'Workflow graph')
    .attr('tabindex', '0')
    .class('max-w-full overflow-auto')
    .children(canvas)
  const connections = connectionsPanel(html, detail)
  return html.div.children(graph, connections)
}

const field = (html: HtmlView, label: string, value: string): Content[] => [
  html.dt.children(label),
  html.dd.children(value),
]

const emptyInspector = (html: HtmlView, title: Content): Content => {
  const hint = html.p.children('Select a node using Tab and Enter or a pointer to inspect its executions.')
  return html.section
    .attr('id', 'node-inspector')
    .attr('tabindex', '-1')
    .attr('aria-label', 'Selected node details')
    .class('border-t pt-4')
    .children(title, hint)
}

const inspector = (html: HtmlView, detail: Detail, selected: Node | undefined): Content => {
  if (!selected) {
    return emptyInspector(html, html.h3.children('Node inspector'))
  }
  const history = nodeEvents(detail.events, selected.nodeId)
  const execution = Option.getOrUndefined(latestExecution(history))
  const latest = Option.getOrUndefined(Array.last(history))
  const heading = html.p.children(`${selected.label} · ${selected.state}`)
  const fields = html.dl.children(
    field(html, 'Node ID', selected.nodeId),
    field(html, 'Kind', selected.kind),
    field(html, 'Execution', execution?.executionId ?? 'Not started'),
    field(html, 'Attempt', execution ? String(execution.attempt) : 'Not started'),
  )
  const count = html.p.children(
    `${history.length} persisted node events. Repeated attempts retain distinct execution IDs.`,
  )
  const payload = latest
    ? html.pre.attr('aria-label', 'Latest node event payload').class(preClass).children(renderJson(latest.payload))
    : undefined
  return html.section
    .attr('id', 'node-inspector')
    .attr('tabindex', '-1')
    .attr('aria-label', 'Selected node details')
    .class('border-t pt-4')
    .children(html.h3.children('Node inspector'), heading, fields, count, payload)
}

const eventView = (html: HtmlView, event: Event): Content => {
  const eventName = eventLabel(event.type)
  const subject = 'nodeId' in event ? event.nodeId : 'run'
  const summary = html.summary
    .class('cursor-pointer')
    .children(`${event.sequence} · ${eventName} · ${subject} · ${event.createdAt}`)
  const execution = 'executionId' in event ? event.executionId : 'Run event'
  const attempt = 'attempt' in event ? String(event.attempt) : 'Not applicable'
  const fields = html.dl.children(
    field(html, 'Event ID', event.eventId),
    field(html, 'Execution ID', execution),
    field(html, 'Attempt', attempt),
  )
  const payload = html.pre.class(preClass).children(renderJson(event.payload))
  const details = html.details.children(summary, fields, payload)
  return html.li.key(event.eventId).class('border-t py-3').children(details)
}

const eventsPanel = (html: HtmlView, { detail, basePath }: typeof Props.Type, selected: Node | undefined): Content => {
  const nodeOnly = new URL(basePath, 'https://flowdeck.invalid').searchParams.get('nodeOnly') === '1'
  const events = nodeOnly && selected ? nodeEvents(detail.events, selected.nodeId) : orderedEvents(detail.events)
  const heading = html.h2.children(`Persisted events (${events.length})`)
  const href = selected
    ? link(basePath, { node: selected.nodeId, nodeOnly: nodeOnly ? undefined : '1' }, '#events')
    : undefined
  const toggle = Predicate.isNotNullish(href)
    ? html.a.attr('href', href).children(nodeOnly ? 'Show all events' : 'Show selected node events')
    : undefined
  const items = Array.map(events, (event) => eventView(html, event))
  const list = Array.isArrayNonEmpty(items) ? html.ol.children(items) : html.p.children('No events for this selection.')
  const content = html.div.attr('id', 'events').children(list)
  return html.section
    .attr('aria-label', 'Persisted events')
    .class('rounded border p-4')
    .children(heading, toggle, content)
}

const statePanel = (html: HtmlView, detail: Detail): Content => {
  const title = html.h2.children('Committed run state')
  const caption = html.p.children(`Read only · revision ${detail.state.revision}`)
  const snapshot = html.pre.class(preClass).children(renderJson(detail.state.snapshot))
  return html.section
    .attr('aria-label', 'Committed run state')
    .class('rounded border p-4')
    .children(title, caption, snapshot)
}

const runPanel = (html: HtmlView, props: typeof Props.Type): Content => {
  const { detail, selectedNode } = props
  const { run, state } = detail
  const title = html.h2.children(`Run ${run.runId}`)
  const status = html.p.children(`Status: ${run.status} · Version: ${run.workflowVersion}`)
  const metadata = html.p.children(`Workflow: ${run.workflowId} · Graph: ${run.graphId} · Revision: ${state.revision}`)
  const legend = html.p.children('Node state, selected node, and traversed connections are independent.')
  const graph = topology(html, props)
  const selection = inspector(html, detail, findNode(detail, selectedNode))
  return html.section
    .attr('aria-label', 'Selected run')
    .class('rounded border p-4')
    .children(title, status, metadata, legend, graph, selection)
}

export const TraceDetail = Html.component({
  message: Message,
  model: Schema.Undefined,
  name: 'TraceDetail',
  props: Props,
}).make({
  init: Function.constUndefined,
  update: {
    FocusNode: (page, { nodeId }) =>
      page.run(HtmlCommand.Focus.make({ ref: GraphNode.at(nodeId) }).pipe(Command.asNoop)),
  },
  view: (html) => {
    const { detail, selectedNode } = html.props
    const run = runPanel(html, html.props)
    const events = eventsPanel(html, html.props, findNode(detail, selectedNode))
    const state = statePanel(html, detail)
    return html.div.class('grid min-w-0 grid-cols-1 gap-6 [overflow-wrap:anywhere]').children(run, events, state)
  },
})
