import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Array, Config, Effect, FileSystem, Option, Schema } from 'effect'

import type { RunId } from '@/core/feature/workflow/domain/identity'
import { HttpStatus } from '@/share/feature/http/status'

import {
  createLostDispatchRun,
  d1Fixture,
  denyUnauthorizedAccess,
  ExternalError,
  InvalidOperation,
  observeRunAndShapes,
  resumeDemoRun,
  startDemoRun,
} from './cloudflare-cross-boundary.fixture.ts'
import type { CrossBoundaryFixture } from './cloudflare-cross-boundary.fixture.ts'

const initialRows = 1
const zeroCount = 0
const firstEdge = 0
const secondEdge = 1

const RunStage = Schema.Literals(['NoRun', 'StagePending', 'StageWaiting', 'StageCompleted'])
const StepOutcome = Schema.Literals([
  'StepIdle',
  'StepDenied401',
  'StepLostDispatch502',
  'StepObservedPending',
  'StepWaitingReached',
  'StepCompletedReached',
  'StepRejectedTerminal',
])
const ActionName = Schema.Literals([
  'denyUnauthorized',
  'createWithLostDispatch',
  'observePending',
  'recoverToWaiting',
  'resumeToCompleted',
  'rejectTerminalResume',
])
const State = Schema.Struct({
  downstreamCalls: Schema.Number,
  outcome: StepOutcome,
  persistedRun: Schema.Boolean,
  prepareTraversed: Schema.Boolean,
  publishTraversed: Schema.Boolean,
  stage: RunStage,
  unauthorizedCount: Schema.Number,
})
const Step = Schema.Struct({
  action: Schema.Struct({ name: ActionName }),
  state: State,
})
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('CloudflareCrossBoundary'),
})

const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)

const witnessNames = ['FullCloudflareCrossBoundaryTrace']

interface Session {
  downstreamCalls: number
  runId: Option.Option<RunId>
  unauthorizedCount: number
}

const mapStage = (status: string | undefined): typeof RunStage.Type => {
  if (status === 'pending') {
    return 'StagePending'
  }
  if (status === 'waiting') {
    return 'StageWaiting'
  }
  return status === 'completed' ? 'StageCompleted' : 'NoRun'
}

const observe = Effect.fn('flowdeck.test.observeCrossBoundary')(function* (
  fixture: CrossBoundaryFixture,
  session: Session,
  outcome: typeof StepOutcome.Type,
) {
  const { activeRun, shapes } = yield* observeRunAndShapes(fixture, session.runId)
  return {
    downstreamCalls: session.downstreamCalls,
    outcome,
    persistedRun: Option.isSome(activeRun),
    prepareTraversed: shapes.edges[firstEdge]?.traversed ?? false,
    publishTraversed: shapes.edges[secondEdge]?.traversed ?? false,
    stage: mapStage(Option.getOrUndefined(activeRun)?.status),
    unauthorizedCount: session.unauthorizedCount,
  } satisfies typeof State.Type
})

const runDeny = Effect.fn('flowdeck.test.xcfDeny')(function* (session: Session) {
  const denied = yield* denyUnauthorizedAccess.pipe(Effect.flip)
  expect(denied.status).toBe(HttpStatus.unauthorized)
  session.unauthorizedCount += 1
  return 'StepDenied401' as const
})

const runCreateLost = Effect.fn('flowdeck.test.xcfCreateLost')(function* (
  fixture: CrossBoundaryFixture,
  session: Session,
) {
  const failure = yield* createLostDispatchRun(fixture).pipe(Effect.flip)
  expect(failure).toBeInstanceOf(ExternalError)
  const created = Array.head(yield* fixture.store.listRuns)
  expect(Option.isSome(created)).toBe(true)
  session.runId = Option.map(created, (run) => run.runId)
  session.downstreamCalls += 1
  return 'StepLostDispatch502' as const
})

const runRecover = Effect.fn('flowdeck.test.xcfRecover')(function* (fixture: CrossBoundaryFixture, session: Session) {
  const id = Option.getOrThrow(session.runId)
  yield* startDemoRun(fixture, id)
  session.downstreamCalls += 1
  return 'StepWaitingReached' as const
})

const runResume = Effect.fn('flowdeck.test.xcfResume')(function* (fixture: CrossBoundaryFixture, session: Session) {
  const id = Option.getOrThrow(session.runId)
  yield* resumeDemoRun(fixture, id)
  session.downstreamCalls += 1
  return 'StepCompletedReached' as const
})

const runRejectTerminal = Effect.fn('flowdeck.test.xcfRejectTerminal')(function* (
  fixture: CrossBoundaryFixture,
  session: Session,
) {
  const id = Option.getOrThrow(session.runId)
  const failure = yield* resumeDemoRun(fixture, id).pipe(Effect.flip)
  expect(failure).toBeInstanceOf(InvalidOperation)
  return 'StepRejectedTerminal' as const
})

const dispatch = (
  fixture: CrossBoundaryFixture,
  session: Session,
  name: typeof ActionName.Type,
): Effect.Effect<typeof StepOutcome.Type, unknown> => {
  if (name === 'denyUnauthorized') {
    return runDeny(session)
  }
  if (name === 'createWithLostDispatch') {
    return runCreateLost(fixture, session)
  }
  if (name === 'observePending') {
    session.downstreamCalls += 1
    return Effect.succeed('StepObservedPending')
  }
  if (name === 'recoverToWaiting') {
    return runRecover(fixture, session)
  }
  return name === 'resumeToCompleted' ? runResume(fixture, session) : runRejectTerminal(fixture, session)
}

const replayWitness = Effect.fn('flowdeck.test.replayCrossBoundary')(function* (sample: typeof Witness.Type) {
  const fixture = yield* d1Fixture
  const session: Session = { downstreamCalls: zeroCount, runId: Option.none(), unauthorizedCount: zeroCount }
  yield* Effect.forEach(
    Array.drop(sample.witness, initialRows),
    (row) =>
      Effect.gen(function* () {
        const { action, state } = yield* decodeStep(row)
        const outcome = yield* dispatch(fixture, session, action.name)
        expect(yield* observe(fixture, session, outcome)).toStrictEqual(state)
      }),
    { discard: true },
  )
})

layer(NodeFileSystem.layer)('cloudflare cross-boundary whole-profile conformance', (it) => {
  it.effect('replays Access -> D1 create/lost-dispatch -> restore -> resume -> projection -> terminal reject', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_XCF_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const { reachables } = yield* decodeReport(yield* fs.readFileString(path))
      expect(Object.keys(reachables).toSorted()).toStrictEqual(witnessNames)
      yield* Effect.forEach(Object.values(reachables), (sample) => Effect.scoped(replayWitness(sample)), {
        discard: true,
      })
    }),
  )
})
