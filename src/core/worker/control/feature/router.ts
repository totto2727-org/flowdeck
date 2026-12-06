import { Effect, Layer, Schema } from 'effect'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'

import { RunId } from '@/core/feature/workflow/domain/identity'
import { CreateRun, RunDetail, RunsResponse, WorkflowsResponse } from '@/core/feature/workflow/domain/model'
import { RunCreationBodyBudget } from '@/core/feature/workflow/http-ingress'
import { Workflows } from '@/core/feature/workflow/services/workflows'
import { HttpStatus } from '@/share/feature/http/status'

import { apiMiddleware } from './http-middleware.ts'

const respondWorkflows = HttpServerResponse.schemaJson(Schema.toCodecJson(WorkflowsResponse))
const respondRuns = HttpServerResponse.schemaJson(Schema.toCodecJson(RunsResponse))
const respondRunDetail = HttpServerResponse.schemaJson(Schema.toCodecJson(RunDetail))
const createRunBody = HttpServerRequest.schemaBodyJson(CreateRun, {
  onExcessProperty: 'error',
})
const readRunPath = HttpRouter.schemaPathParams(Schema.Struct({ runId: RunId }))

const listWorkflows = Workflows.pipe(
  Effect.flatMap((workflows) => workflows.listWorkflows()),
  Effect.flatMap(respondWorkflows),
)

const listRuns = Workflows.pipe(
  Effect.flatMap((workflows) => workflows.listRuns()),
  Effect.flatMap(respondRuns),
)

const createRun = Effect.gen(function* () {
  const input = yield* createRunBody
  const workflows = yield* Workflows
  const detail = yield* workflows.createRun(input)
  return yield* respondRunDetail(detail, { status: HttpStatus.created })
})

const getRun = Effect.gen(function* () {
  const workflows = yield* Workflows
  const { runId } = yield* readRunPath
  const detail = yield* workflows.getRunDetail(runId)
  return yield* respondRunDetail(detail)
})

const resumeRun = Effect.gen(function* () {
  const workflows = yield* Workflows
  const { runId } = yield* readRunPath
  const detail = yield* workflows.resumeRun(runId)
  return yield* respondRunDetail(detail)
})

export const ApiRoutes = HttpRouter.addAll([
  HttpRouter.route('GET', '/api/workflows', listWorkflows),
  HttpRouter.route('GET', '/api/runs', listRuns),
  HttpRouter.route('POST', '/api/runs', createRun),
  HttpRouter.route('GET', '/api/runs/:runId', getRun),
  HttpRouter.route('POST', '/api/runs/:runId/resume', resumeRun),
]).pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- The Control router registers failure interception around its routes.
  Layer.provide(apiMiddleware),
  // oxlint-disable-next-line rules/no-effect-provide -- HTTP body readers get the shared ingress budget from the Control router's request context.
  HttpRouter.provideRequest(RunCreationBodyBudget),
)
