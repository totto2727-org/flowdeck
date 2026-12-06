import { Array, Effect, Option, Predicate, Schema } from 'effect'
import type { Layer } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { RunId } from '@/core/feature/workflow/domain/identity'
import { RunCreationBodyBudget } from '@/core/feature/workflow/http-ingress'
import { ControlApi } from '@/core/worker/frontend/feature/control-api'
import type { ControlError } from '@/core/worker/frontend/feature/control-api'
import { presentDetail, presentRun, presentWorkflow } from '@/core/worker/frontend/feature/view-model'
import { HttpStatus } from '@/share/feature/http/status'

import { readStartRunForm, requireSameOrigin } from './browser-forms.ts'
import { DashboardSearch, Overview, SelectedRun } from './dashboard-data.ts'
import type { DashboardViewProps } from './dashboard-data.ts'

export const privateHeaders = { 'cache-control': 'private, no-store' }
const seeOther = 303
const readSearch = HttpServerRequest.schemaSearchParams(DashboardSearch)
const readRunPath = HttpRouter.schemaPathParams(Schema.Struct({ runId: RunId }))

const problem = (message: string, status: number): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(message, { headers: privateHeaders, status })

const afterCommand = (runId: RunId): HttpServerResponse.HttpServerResponse => {
  const search = new URLSearchParams({ runId })
  return HttpServerResponse.redirect(`/?${search}`, { headers: privateHeaders, status: seeOther })
}

const loadDashboard = (search: DashboardSearch): Effect.Effect<DashboardViewProps, ControlError, ControlApi> =>
  Effect.gen(function* () {
    const api = yield* ControlApi
    const [workflows, runs, detail] = yield* Effect.all(
      [
        api.workflows,
        api.runs,
        Predicate.isNullish(search.runId) ? Effect.succeed(Option.none()) : Effect.asSome(api.detail(search.runId)),
      ],
      { concurrency: 'unbounded' },
    )
    return {
      ...(!Predicate.isNullish(search.node) && { nodeId: search.node }),
      nodeOnly: search.nodeOnly === '1',
      runs: Array.map(runs.runs, (run) => presentRun(run)),
      selection: Option.match(detail, {
        onNone: () => Overview.make({}),
        onSome: (run) => SelectedRun.make({ detail: presentDetail(run) }),
      }),
      ...(!Predicate.isNullish(search.workflowId) && { workflowId: search.workflowId }),
      workflows: Array.map(workflows.workflows, (workflow) => presentWorkflow(workflow)),
    }
  })

type DashboardResponse<R> = (
  props: DashboardViewProps,
) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>

const dashboard = <R>(
  render: DashboardResponse<R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R | ControlApi | HttpServerRequest.ParsedSearchParams> =>
  readSearch.pipe(
    Effect.flatMap(loadDashboard),
    Effect.flatMap(render),
    Effect.catchTags({
      ControlError: ({ message }) => Effect.succeed(problem(message, HttpStatus.badGateway)),
      SchemaError: () => Effect.succeed(problem('Invalid dashboard selection.', HttpStatus.badRequest)),
    }),
  )

const notConfirmed = problem(
  'Flowdeck could not confirm this change. Check the dashboard before submitting it again.',
  HttpStatus.badGateway,
)

const startRun = Effect.gen(function* () {
  yield* requireSameOrigin
  const input = yield* readStartRunForm
  const api = yield* ControlApi
  const detail = yield* api.start(input)
  return afterCommand(detail.run.runId)
}).pipe(
  Effect.catchTags({
    CommandFailure: ({ message, status }) => Effect.succeed(problem(message, status)),
    ControlError: () => Effect.succeed(notConfirmed),
  }),
)

const resumeRun = Effect.gen(function* () {
  yield* requireSameOrigin
  const { runId } = yield* readRunPath
  const api = yield* ControlApi
  const detail = yield* api.resume(runId)
  return afterCommand(detail.run.runId)
}).pipe(
  Effect.catchTags({
    CommandFailure: ({ message, status }) => Effect.succeed(problem(message, status)),
    ControlError: () => Effect.succeed(notConfirmed),
    SchemaError: () => Effect.succeed(problem('Invalid run identifier.', HttpStatus.badRequest)),
  }),
)

/**
 * Registers Flowdeck routes whose Control client belongs to the current request.
 * @param {DashboardResponse} render The dashboard document renderer.
 * @returns {Layer.Layer} The routes to register with the native router.
 */
export const dashboardRoutes = <R>(
  render: DashboardResponse<R>,
): Layer.Layer<never, never, HttpRouter.HttpRouter | HttpRouter.Request.From<'Requires', R | ControlApi>> =>
  HttpRouter.addAll([
    HttpRouter.route('GET', '/', dashboard(render)),
    HttpRouter.route('HEAD', '/', dashboard(render)),
    HttpRouter.route('POST', '/runs/start', startRun),
    HttpRouter.route('POST', '/runs/:runId/resume', resumeRun),
  ]).pipe(
    // oxlint-disable-next-line rules/no-effect-provide -- Dashboard HTTP body readers get the shared ingress budget at route registration.
    HttpRouter.provideRequest(RunCreationBodyBudget),
  )
