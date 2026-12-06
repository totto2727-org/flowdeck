import { describe, expect, live } from '@effect/vitest'
import { Array, Effect, Function, Option, Schema, String } from 'effect'
// oxlint-disable-next-line rules/no-effect-subpath-import -- SSR and the HTML vocabulary are exported only from effect/ui/html.
import { Html, HtmlServer } from 'effect/ui/html'

import type { Run, RunDetail, WorkflowSummary } from '@/core/worker/frontend/feature/view-model'

import { Dashboard, DashboardNotice } from './dashboard.ts'
import type { DashboardProps } from './dashboard.ts'

const publishing: WorkflowSummary = {
  inputs: [
    { kind: 'text', label: 'Article title', maxLength: 80, name: 'title', required: true },
    { kind: 'textarea', label: 'Article body', maxLength: 4000, name: 'body', placeholder: 'Draft', required: false },
  ],
  name: 'Publishing',
  versions: ['3.2.1', '2.0.0'],
  workflowId: 'publishing',
}

const archiving: WorkflowSummary = {
  inputs: [],
  name: 'Archiving',
  versions: ['1.0.0'],
  workflowId: 'archiving',
}

const publishingRun: Run = {
  createdAt: '2026-10-31T00:00:00.000Z',
  graphId: 'publishing-2_0_0-graph',
  revision: 1,
  runId: 'run_00000000-0000-4000-8000-000000000001',
  snapshot: { active: 'approval' },
  status: 'waiting',
  updatedAt: '2026-10-31T00:00:00.000Z',
  workflowId: publishing.workflowId,
  workflowVersion: '2.0.0',
}

const archivingRun: Run = {
  ...publishingRun,
  graphId: 'archiving-1_0_0-graph',
  runId: 'run_00000000-0000-4000-8000-000000000002',
  status: 'completed',
  workflowId: archiving.workflowId,
  workflowVersion: '1.0.0',
}

const runDetail: RunDetail = {
  events: [],
  graph: { edges: [], graphId: publishingRun.graphId, nodes: [], schemaVersion: 1 },
  run: publishingRun,
  shapes: { edges: [], nodes: [] },
  state: { revision: publishingRun.revision, runId: publishingRun.runId, snapshot: publishingRun.snapshot },
}

const render = (props?: Partial<Omit<DashboardProps<never>, 'trace'>>): Effect.Effect<string> => {
  const Fixture = Html.component({ message: Schema.Never, model: Schema.Void, name: 'FlowdeckDashboardFixture' }).make({
    init: Function.constVoid,
    update: Function.constVoid,
    view: (html) =>
      Dashboard(html, {
        // oxlint-disable-next-line rules/no-empty-object -- The payload-free Notice schema requires constructor input even for its None case.
        notice: DashboardNotice.cases.None.make({}),
        runs: [],
        selected: Option.none(),
        trace: Option.isSome(props?.selected ?? Option.none()) ? html.p('Trace fixture') : undefined,
        workflowId: Option.none(),
        workflows: [],
        ...props,
      }),
  })
  // oxlint-disable-next-line rules/no-empty-object -- The argument is required by the SSR renderer and this harness has no root props.
  return HtmlServer.renderToHtml(Fixture, {}).pipe(Effect.map(({ html }) => html))
}

const missing = (html: string, fragments: Readonly<string[]>): string[] =>
  Array.filter(fragments, (fragment) => !String.includes(fragment)(html))

const launchFragments = [
  'aria-current="page" href="/?workflowId=publishing"',
  'href="/?workflowId=archiving"',
  '<form action="/runs/start" aria-labelledby="launch-heading" method="post"',
  '<input name="workflowId" type="hidden" value="publishing"',
  '<option selected value="3.2.1"',
  '<option value="2.0.0"',
  '<label for="launch-input-title">Article title',
  'id="launch-input-title" maxlength="80" name="title" required type="text"',
  '<textarea id="launch-input-body" maxlength="4000" name="body" placeholder="Draft"',
  'type="submit">Start run</button>',
]

describe('native dashboard SSR', () => {
  live('renders a usable start form with catalog-owned fields and ordered version choices', () =>
    Effect.gen(function* () {
      const html = yield* render({ workflows: [publishing, archiving] })

      expect(missing(html, launchFragments)).toStrictEqual([])
    }),
  )

  live('restores a selected run’s workflow and only lists its committed history', () =>
    Effect.gen(function* () {
      const html = yield* render({
        runs: [archivingRun, publishingRun],
        selected: Option.some(runDetail),
        workflowId: Option.some(archiving.workflowId),
        workflows: [archiving, publishing],
      })

      expect(html).toContain(`aria-current="page" href="/?workflowId=publishing&amp;runId=${publishingRun.runId}"`)
      expect(html).toContain('data-state="waiting"')
      expect(html).toContain('datetime="2026-10-31T00:00:00.000Z"')
      expect(html).toContain('Trace fixture')
      expect(html).not.toContain(archivingRun.runId)
    }),
  )

  live('does not invent a launch when the catalog is empty and reports request failures accessibly', () =>
    Effect.gen(function* () {
      const notice = DashboardNotice.cases.Error.make({ message: 'Control plane unavailable' })
      const html = yield* render({ notice })

      expect(html).toContain('No workflow registered')
      expect(html).toContain('Your workflow, in focus.')
      expect(html).toContain('role="alert"')
      expect(html).toContain('Control plane unavailable')
      expect(html).not.toContain('<form')
    }),
  )
})

const recoverableRuns = [
  { description: 'Resume continues this run with 2.0.0.', label: 'Resume run', status: 'waiting' },
  { description: 'recover this run with 2.0.0.', label: 'Recover run', status: 'pending' },
  { description: 'recover this run with 2.0.0.', label: 'Recover run', status: 'running' },
] satisfies Readonly<{ description: string; label: string; status: Run['status'] }[]>

const terminalRunStatuses = ['completed', 'failed'] satisfies Readonly<Run['status'][]>

const renderSelectedStatus = (status: Run['status']): Effect.Effect<string> =>
  render({ selected: Option.some({ ...runDetail, run: { ...publishingRun, status } }), workflows: [publishing] })

describe('explicit recovery forms', () => {
  live.each(recoverableRuns)(
    'offers $label from the pinned version of a $status run',
    ({ description, label, status }) =>
      Effect.gen(function* () {
        const html = yield* renderSelectedStatus(status)

        expect(
          missing(html, [
            `<form action="/runs/${publishingRun.runId}/resume" aria-labelledby="run-recovery-heading" method="post"`,
            description,
            'aria-describedby="run-recovery-description"',
            `type="submit">${label}</button>`,
          ]),
        ).toStrictEqual([])
      }),
  )

  live.each(terminalRunStatuses)('does not offer an action for a %s run', (status) =>
    Effect.gen(function* () {
      const html = yield* renderSelectedStatus(status)

      expect(html).not.toContain(`/runs/${publishingRun.runId}/resume`)
    }),
  )
})

live('renders an empty theme mount without a dashboard hydration boundary', () =>
  Effect.gen(function* () {
    const html = yield* render()

    expect(html).toContain('<div id="flowdeck-theme"></div>')
    expect(html).not.toContain('FlowdeckThemeToggle')
  }),
)
