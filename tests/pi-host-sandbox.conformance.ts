import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Array, Config, Data, Effect, FileSystem, Option, Predicate, Schema } from 'effect'
import type { Scope } from 'effect'
import { Miniflare } from 'miniflare'
import { build } from 'vite-plus'

import type { ProbeOp, ProbeRequest, ProbeRunStatus, ProbeTurn } from './fixtures/pi-host-sandbox-worker.ts'

const interfaceDate = '2026-07-30'
const initialRows = 1
const httpOk = 200

const RunStatusSchema = Schema.Literals(['RunActive', 'RunCompleted'])
const HarnessTurn = Schema.Literals(['TurnAbsent', 'TurnPending', 'TurnDone', 'TurnFailed', 'TurnInvalidId'])
const Op = Schema.Literals(['OpIdle', 'OpEnsure', 'OpSubmit', 'OpGetTurn', 'OpComplete'])
const Outcome = Schema.Literals([
  'OutNone',
  'OutSessionActive',
  'OutSessionCompleted',
  'OutTurnRunning',
  'OutTurnCompleted',
  'OutTurnFailed',
  'OutTurnAbsent',
  'OutExternalError',
])
const State = Schema.Struct({
  initFault: Schema.Boolean,
  op: Op,
  outcome: Outcome,
  runStatus: RunStatusSchema,
  turn: HarnessTurn,
  usedRootSession: Schema.Boolean,
  waitCalled: Schema.Boolean,
})
const ArrangeParams = Schema.Struct({ fault: Schema.Boolean, r: RunStatusSchema, t: HarnessTurn })
const Action = Schema.Union([
  Schema.Struct({ name: Schema.Literal('arrange'), params: ArrangeParams }),
  Schema.Struct({ name: Schema.Literals(['ensureSession', 'submitTurn', 'getTurn', 'complete']) }),
])
const Step = Schema.Struct({ action: Action, state: State })
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('PiHostSandbox'),
})
const ReplySchema = Schema.Struct({
  outcome: Outcome,
  turn: HarnessTurn,
  usedRootSession: Schema.Boolean,
  waitCalled: Schema.Boolean,
})

const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The Workerd probe returns JSON over the fetch boundary.
const decodeReply = Schema.decodeUnknownEffect(ReplySchema)

const witnessNames = [
  'CompleteBlockedByPending',
  'CompleteWhenIdle',
  'EnsureActive',
  'EnsureCompleted',
  'EnsureFault',
  'PollDone',
  'PollFailed',
  'PollInvalidCommandId',
  'PollNotFound',
  'SubmitInvalidCommandId',
  'SubmitRunning',
  'SubmitThenPendingPoll',
]

const MissingBundle = Data.TaggedError('MissingBundle')<{ message: string }>
type WorkerModule = Readonly<{ contents: string; path: string; type: 'ESModule' }>

const compile = async (): Promise<WorkerModule[]> => {
  const bundled = await build({
    build: {
      lib: { entry: `${import.meta.dirname}/fixtures/pi-host-sandbox-worker.ts`, formats: ['es'] },
      rolldownOptions: { external: (id) => id.startsWith('cloudflare:') || id.startsWith('node:') },
      target: 'esnext',
      write: false,
    },
    configFile: false,
    logLevel: 'silent',
    resolve: { tsconfigPaths: true },
  })
  const output = Array.isArray(bundled) ? Option.getOrUndefined(Array.head(bundled)) : bundled
  if (Predicate.isNullish(output) || !('output' in output)) {
    throw new MissingBundle({ message: 'Vite did not produce a workerd bundle' })
  }
  const chunks = Array.filter(output.output, (entry) => entry.type === 'chunk')
  const root = Option.getOrThrow(Array.findFirst(chunks, (entry) => entry.isEntry))
  const order = Array.prepend(
    Array.filter(chunks, (entry) => entry !== root),
    root,
  )
  return Array.map(order, (entry) => ({ contents: entry.code, path: entry.fileName, type: 'ESModule' as const }))
}

const openHost = (modules: WorkerModule[]): Effect.Effect<Miniflare, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(
      () =>
        new Miniflare({
          compatibilityDate: interfaceDate,
          compatibilityFlags: ['nodejs_compat'],
          modules,
        }),
    ),
    (worker) => Effect.promise(async () => worker.dispose()),
  )

interface Tracker {
  initFault: boolean
  runStatus: ProbeRunStatus
  turn: ProbeTurn
}

const opLabel: Record<ProbeOp, typeof Op.Type> = {
  complete: 'OpComplete',
  ensureSession: 'OpEnsure',
  getTurn: 'OpGetTurn',
  submitTurn: 'OpSubmit',
}

const callProbe = Effect.fn('flowdeck.test.callPiHostProbe')(function* (host: Miniflare, request: ProbeRequest) {
  const response = yield* Effect.promise(async () =>
    host.dispatchFetch('https://pi-host/probe', {
      body: JSON.stringify(request),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    }),
  )
  expect(response.status).toBe(httpOk)
  const json: unknown = yield* Effect.promise(async () => response.json())
  return yield* decodeReply(json)
})

const replayStep = Effect.fn('flowdeck.test.replayPiHostStep')(function* (
  host: Miniflare,
  tracker: Tracker,
  row: unknown,
) {
  const { action, state: expected } = yield* decodeStep(row)
  if (action.name === 'arrange') {
    tracker.runStatus = action.params.r
    tracker.turn = action.params.t
    tracker.initFault = action.params.fault
    expect({
      initFault: tracker.initFault,
      op: 'OpIdle',
      outcome: 'OutNone',
      runStatus: tracker.runStatus,
      turn: tracker.turn,
      usedRootSession: true,
      waitCalled: false,
    }).toStrictEqual(expected)
    return
  }
  const reply = yield* callProbe(host, { ...tracker, op: action.name })
  tracker.turn = reply.turn
  expect({
    initFault: tracker.initFault,
    op: opLabel[action.name],
    outcome: reply.outcome,
    runStatus: tracker.runStatus,
    turn: reply.turn,
    usedRootSession: reply.usedRootSession,
    waitCalled: reply.waitCalled,
  }).toStrictEqual(expected)
})

const replayWitness = Effect.fn('flowdeck.test.replayPiHostWitness')(function* (
  host: Miniflare,
  sample: typeof Witness.Type,
) {
  const tracker: Tracker = { initFault: false, runStatus: 'RunActive', turn: 'TurnAbsent' }
  yield* Effect.forEach(Array.drop(sample.witness, initialRows), (row) => replayStep(host, tracker, row), {
    discard: true,
  })
})

layer(NodeFileSystem.layer)('pi host sandbox conformance', (it) => {
  it.effect('replays all named witnesses against real makeHarnessSandbox in Workerd', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_PIHOST_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const { reachables } = yield* decodeReport(yield* fs.readFileString(path))
      expect(Object.keys(reachables).toSorted()).toStrictEqual(witnessNames)
      const modules = yield* Effect.promise(compile)
      const host = yield* openHost(modules)
      yield* Effect.forEach(Object.values(reachables), (sample) => replayWitness(host, sample), { discard: true })
    }).pipe(Effect.scoped),
  )
})
