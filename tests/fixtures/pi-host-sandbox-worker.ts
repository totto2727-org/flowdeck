import { ROOT_SESSION } from 'agents/harness/pi'
import type { PiHarness } from 'agents/harness/pi'
import { Data, DateTime, Effect, Option, Result, Schema } from 'effect'

import { CommandId } from '@/core/feature/pi/model'
import { ExternalError } from '@/core/feature/workflow/domain/errors'
import { RunId } from '@/core/feature/workflow/domain/identity'
import type { Run } from '@/core/feature/workflow/domain/model'
import { Store } from '@/core/feature/workflow/services/store'
import { makeHarnessSandbox } from '@/core/worker/pi/feature/harness-sandbox'

const fixedModelId = 'custom-opencode-go/deepseek-v4.1-flash'
const fixedRunId = Result.getOrThrow(Schema.decodeResult(RunId)('run_00000000-0000-4000-8000-000000000012'))
const fixedCommandId = Result.getOrThrow(Schema.decodeResult(CommandId)('command_00000000-0000-4000-8000-000000000012'))
const fixedVersion = Result.getOrThrow(Schema.decodeResult(Schema.SemVerFromString)('1.0.0'))
const invalidCommandId = 'not-a-valid-command-id'
const epochMs = 0
const epochIso = DateTime.makeUnsafe(epochMs)
const runRevision = 1

export type ProbeOp = 'ensureSession' | 'submitTurn' | 'getTurn' | 'complete'
export type ProbeRunStatus = 'RunActive' | 'RunCompleted'
export type ProbeTurn = 'TurnAbsent' | 'TurnPending' | 'TurnDone' | 'TurnFailed' | 'TurnInvalidId'

export interface ProbeRequest {
  initFault: boolean
  op: ProbeOp
  runStatus: ProbeRunStatus
  turn: ProbeTurn
}

export interface ProbeReply {
  outcome:
    | 'OutSessionActive'
    | 'OutSessionCompleted'
    | 'OutTurnRunning'
    | 'OutTurnCompleted'
    | 'OutTurnFailed'
    | 'OutTurnAbsent'
    | 'OutExternalError'
  turn: ProbeTurn
  usedRootSession: boolean
  waitCalled: boolean
}

class SyntheticInitFailure extends Data.TaggedError('SyntheticInitFailure')<{ message: string }> {}

const RequestSchema = Schema.Struct({
  initFault: Schema.Boolean,
  op: Schema.Literals(['ensureSession', 'submitTurn', 'getTurn', 'complete']),
  runStatus: Schema.Literals(['RunActive', 'RunCompleted']),
  turn: Schema.Literals(['TurnAbsent', 'TurnPending', 'TurnDone', 'TurnFailed', 'TurnInvalidId']),
})
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Request JSON arrives over the native Worker fetch boundary.
const decodeRequest = Schema.decodeUnknownEffect(RequestSchema)

const makeRun = (status: ProbeRunStatus): Run => ({
  createdAt: epochIso,
  graphId: 'development-graph',
  revision: runRevision,
  runId: fixedRunId,
  snapshot: {},
  status: status === 'RunCompleted' ? 'completed' : 'running',
  updatedAt: epochIso,
  workflowId: 'jcode-development',
  workflowVersion: fixedVersion,
})

const makeStore = (status: ProbeRunStatus): typeof Store.Service =>
  Store.of({
    commit: () => Effect.die('Unexpected Store.commit'),
    create: () => Effect.die('Unexpected Store.create'),
    getEvents: () => Effect.die('Unexpected Store.getEvents'),
    getGraph: () => Effect.die('Unexpected Store.getGraph'),
    getRun: () => Effect.succeed(makeRun(status)),
    listRuns: Effect.die('Unexpected Store.listRuns'),
  })

const waitReply = (turn: ProbeTurn): unknown => {
  if (turn === 'TurnAbsent') {
    return { reason: 'not_found' }
  }
  if (turn === 'TurnDone') {
    return { operationId: fixedCommandId, status: 'done', text: 'turn output' }
  }
  if (turn === 'TurnFailed') {
    return { operationId: fixedCommandId, status: 'error' }
  }
  return { operationId: invalidCommandId, status: 'done', text: 'bad id' }
}

interface MutableProbe {
  turn: ProbeTurn
  usedRootSession: boolean
  waitCalled: boolean
}

const makeHarness = (probe: MutableProbe): PiHarness => {
  const verifySession = (options?: { session?: string }): void => {
    if (options?.session !== ROOT_SESSION) {
      probe.usedRootSession = false
    }
  }
  const fake = {
    pending: async (options?: { session?: string }) => {
      await Promise.resolve()
      verifySession(options)
      return probe.turn === 'TurnPending' ? [{ operationId: fixedCommandId }] : []
    },
    pi: async () => {
      await Promise.resolve()
    },
    submit: async (_prompt: string, options?: { operationId?: string; session?: string }) => {
      await Promise.resolve()
      verifySession(options)
      if (probe.turn === 'TurnInvalidId') {
        return { operationId: invalidCommandId }
      }
      probe.turn = 'TurnPending'
      return { operationId: options?.operationId ?? fixedCommandId }
    },
    wait: async (_id: string, options?: { session?: string }) => {
      await Promise.resolve()
      verifySession(options)
      probe.waitCalled = true
      return waitReply(probe.turn)
    },
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Synthetic PiHarness implements the subset invoked by makeHarnessSandbox.
  return fake as unknown as PiHarness
}

const classifySession = (
  result: Result.Result<{ model: string; sessionId: string; status: string }, ExternalError>,
): ProbeReply['outcome'] => {
  if (Result.isFailure(result)) {
    return result.failure instanceof ExternalError ? 'OutExternalError' : 'OutTurnAbsent'
  }
  if (result.success.model !== fixedModelId || result.success.sessionId !== ROOT_SESSION) {
    return 'OutExternalError'
  }
  return result.success.status === 'completed' ? 'OutSessionCompleted' : 'OutSessionActive'
}

const classifyTurn = (
  result: Result.Result<Option.Option<{ status: string }>, ExternalError>,
): ProbeReply['outcome'] => {
  if (Result.isFailure(result)) {
    return result.failure instanceof ExternalError ? 'OutExternalError' : 'OutTurnAbsent'
  }
  if (Option.isNone(result.success)) {
    return 'OutTurnAbsent'
  }
  if (result.success.value.status === 'running') {
    return 'OutTurnRunning'
  }
  return result.success.value.status === 'completed' ? 'OutTurnCompleted' : 'OutTurnFailed'
}

type Sandbox = Effect.Success<ReturnType<typeof makeHarnessSandbox>>

const runSandboxOp = (sandbox: Sandbox, op: ProbeOp): Effect.Effect<ProbeReply['outcome']> => {
  if (op === 'ensureSession') {
    return sandbox.ensureSession(fixedRunId).pipe(Effect.result, Effect.map(classifySession))
  }
  if (op === 'submitTurn') {
    return sandbox.submitTurn(fixedRunId, { commandId: fixedCommandId, prompt: 'Run' }).pipe(
      Effect.result,
      Effect.map((res) => (Result.isFailure(res) ? 'OutExternalError' : 'OutTurnRunning')),
    )
  }
  if (op === 'getTurn') {
    return sandbox.getTurn(fixedRunId, fixedCommandId).pipe(Effect.result, Effect.map(classifyTurn))
  }
  return sandbox.complete(fixedRunId).pipe(Effect.result, Effect.map(classifySession))
}

const executeProbe = Effect.fn('flowdeck.test.executePiHostProbe')(function* (request: ProbeRequest) {
  const probe: MutableProbe = { turn: request.turn, usedRootSession: true, waitCalled: false }
  const sandbox = yield* makeHarnessSandbox({
    harness: makeHarness(probe),
    initialize: () =>
      request.initFault ? Effect.fail(new SyntheticInitFailure({ message: 'synthetic init fault' })) : Effect.void,
    modelId: fixedModelId,
  }).pipe(Effect.provideService(Store, makeStore(request.runStatus)))
  const outcome = yield* runSandboxOp(sandbox, request.op)
  return { ...probe, outcome } satisfies ProbeReply
})

const worker = {
  async fetch(request: Request): Promise<Response> {
    const body: unknown = await request.json()
    // oxlint-disable-next-line rules/no-effect-runtime-run -- This Workerd fixture fetch handler is the top-level Worker entrypoint.
    const reply = await Effect.runPromise(decodeRequest(body).pipe(Effect.flatMap(executeProbe)))
    return Response.json(reply)
  },
}

// oxlint-disable-next-line import/no-default-export -- Workerd dispatches requests to the default fixture Worker.
export default worker
