import { expect, layer, live } from '@effect/vitest'
import { Effect } from 'effect'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official HTML renderer is exported only here.
import { HtmlServer } from 'effect/ui/html'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official HTML interaction driver is exported only here.
import { HtmlPlay } from 'effect/ui/html/testing'
// oxlint-disable-next-line rules/no-effect-subpath-import -- The official test host and locators are exported only here.
import { Locator, TestHost } from 'effect/ui/testing'

import type { RunDetail } from '@/core/worker/frontend/feature/view-model'

import { TraceDetail } from './trace.ts'

const runId = 'run_00000000-0000-4000-8000-000000000001'
const timestamp = '2026-10-31T00:00:00.000Z'
const detail: RunDetail = {
  events: [
    {
      attempt: 2,
      createdAt: timestamp,
      eventId: 'event_00000000-0000-4000-8000-000000000003',
      executionId: 'execution_00000000-0000-4000-8000-000000000002',
      nodeId: 'approval',
      payload: { result: 'later' },
      runId,
      sequence: 3,
      type: 'node.succeeded',
    },
    {
      createdAt: timestamp,
      eventId: 'event_00000000-0000-4000-8000-000000000001',
      payload: { source: 'fixture' },
      runId,
      sequence: 1,
      type: 'run.started',
    },
    {
      attempt: 1,
      createdAt: timestamp,
      eventId: 'event_00000000-0000-4000-8000-000000000002',
      executionId: 'execution_00000000-0000-4000-8000-000000000001',
      nodeId: 'approval',
      payload: { source: 'fixture' },
      runId,
      sequence: 2,
      type: 'node.started',
    },
  ],
  graph: { edges: [], graphId: 'demo-graph', nodes: [], schemaVersion: 1 },
  run: {
    createdAt: timestamp,
    graphId: 'demo-graph',
    revision: 1,
    runId,
    snapshot: { active: 'approval' },
    status: 'waiting',
    updatedAt: timestamp,
    workflowId: 'demo',
    workflowVersion: '1.0.0',
  },
  shapes: {
    edges: [{ id: 'edge', label: 'approved', source: 'approval', target: 'publish', traversed: true, type: 'edge' }],
    nodes: [
      {
        id: 'approval',
        kind: 'checkpoint',
        label: 'Approval',
        nodeId: 'approval',
        position: { x: 40, y: 80 },
        size: { height: 90, width: 180 },
        state: 'waiting',
        type: 'node',
      },
      {
        id: 'publish',
        kind: 'task',
        label: 'Publish',
        nodeId: 'publish',
        position: { x: 300, y: 80 },
        size: { height: 90, width: 180 },
        state: 'idle',
        type: 'node',
      },
    ],
  },
  state: { revision: 1, runId, snapshot: { approved: true } },
}

const render = HtmlServer.renderToHtml(TraceDetail, { basePath: '/?run=example', detail, selectedNode: 'approval' })
const approval = Locator.attr('href', '/?run=example&node=approval#node-inspector')
const publish = Locator.attr('href', '/?run=example&node=publish#node-inspector')

layer(TestHost.layer(), { excludeTestServices: true })((it) => {
  it.effect('moves graph focus with arrow, Home and End keys without changing selection', () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(TraceDetail, { basePath: '/?run=example', detail, selectedNode: 'approval' })
      yield* play.focus(approval)
      yield* play.press('ArrowRight')
      yield* play.expect(publish).toBeFocused()
      yield* play.press('Home')
      yield* play.expect(approval).toBeFocused()
      yield* play.press('End')
      yield* play.expect(publish).toBeFocused()
      yield* play.expect(approval).toHaveAttribute('aria-current', 'true')
    }).pipe(Effect.scoped),
  )
})

live('renders the topology and selected node without JavaScript', () =>
  Effect.gen(function* () {
    const result = yield* render
    expect(result.failures).toStrictEqual([])
    expect(result.html).toContain('Status: waiting')
    expect(result.html).toContain('Approval → Publish (approved) · traversed')
    expect(result.html).toContain('node=publish#node-inspector')
    expect(result.html).toContain('aria-current="true"')
  }),
)

live('renders the latest node execution and ordered run events', () =>
  Effect.gen(function* () {
    const result = yield* render
    expect(result.html).toContain('execution_00000000-0000-4000-8000-000000000002')
    expect(result.html.indexOf('1 · run started')).toBeLessThan(result.html.indexOf('2 · node started'))
    expect(result.html.indexOf('2 · node started')).toBeLessThan(result.html.indexOf('3 · node succeeded'))
    expect(result.html).toContain('node=approval&amp;nodeOnly=1#events')
    expect(result.html).toContain('"approved": true')
  }),
)

live('prompts for selection when no node is selected', () =>
  Effect.gen(function* () {
    const result = yield* HtmlServer.renderToHtml(TraceDetail, { basePath: '/?run=example', detail })
    expect(result.failures).toStrictEqual([])
    expect(result.html).toContain('Select a node using Tab and Enter')
  }),
)

live('filters events by selected node using the URL', () =>
  Effect.gen(function* () {
    const result = yield* HtmlServer.renderToHtml(TraceDetail, {
      basePath: '/?run=example&node=approval&nodeOnly=1',
      detail,
      selectedNode: 'approval',
    })
    expect(result.failures).toStrictEqual([])
    expect(result.html).toContain('Persisted events (2)')
    expect(result.html).not.toContain('1 · run started')
    expect(result.html).toContain('Show all events')
  }),
)
