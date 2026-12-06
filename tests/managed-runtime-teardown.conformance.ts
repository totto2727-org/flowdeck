import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Array, Cause, Config, Data, Effect, Exit, FileSystem, Schema } from 'effect'

import { ExternalError, InvalidOperation } from '@/core/feature/workflow/domain/errors'
import type { RunStatus } from '@/core/feature/workflow/domain/model'
import { runId, unavailable } from '@/core/feature/workflow/managed-runtime-observers.fixture'
import { makeHarness } from '@/core/feature/workflow/managed-runtime.fixture'

const initialRows = 1

const RunStateSchema = Schema.Literals(['RunPending', 'RunRunning', 'RunWaiting', 'RunCompleted'])
const FaultMode = Schema.Literals(['NoFault', 'FailIntentCommit', 'FailBoundaryCommit', 'FailHook'])
const CmdOutcome = Schema.Literals(['CmdNone', 'CmdOk', 'CmdExternalError', 'CmdInvalidOp'])
const State = Schema.Struct({
  activeResources: Schema.Number,
  commits: Schema.Number,
  durable: RunStateSchema,
  externalA: Schema.Number,
  externalB: Schema.Number,
  hookFailed: Schema.Boolean,
  noopStartOnWaiting: Schema.Boolean,
  outcome: CmdOutcome,
  releasedCount: Schema.Number,
})
const Action = Schema.Struct({
  name: Schema.Literals(['startRun', 'resumeRun']),
  params: Schema.Struct({ fault: FaultMode }),
})
const Step = Schema.Struct({ action: Action, state: State })
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('ManagedRuntimeTeardown'),
})

const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)

const witnessNames = [
  'BoundaryFailureThenRestore',
  'CompleteThenRejectTerminal',
  'HookFailureStillCommits',
  'IntentFailureNoSideEffects',
  'StartOnWaitingIsNoop',
]

class SyntheticHookFailure extends Data.TaggedError('SyntheticHookFailure')<{ message: string }> {}

type Harness = Effect.Success<ReturnType<typeof makeHarness>>

interface Tracker {
  hookFailed: boolean
  noopStartOnWaiting: boolean
}

const mapDurable = (status: RunStatus): typeof RunStateSchema.Type => {
  if (status === 'pending') {
    return 'RunPending'
  }
  if (status === 'running') {
    return 'RunRunning'
  }
  return status === 'waiting' ? 'RunWaiting' : 'RunCompleted'
}

const classifyOutcome = (exit: Exit.Exit<undefined, unknown>): typeof CmdOutcome.Type => {
  if (Exit.isSuccess(exit)) {
    return 'CmdOk'
  }
  const cause = Cause.squash(exit.cause)
  if (cause instanceof InvalidOperation) {
    return 'CmdInvalidOp'
  }
  return cause instanceof ExternalError ? 'CmdExternalError' : 'CmdNone'
}

const countExternal = (harness: Harness, label: string): number =>
  Array.length(Array.filter(harness.external.mock.calls, ([arg]) => arg === label))

const observe = (harness: Harness, tracker: Tracker, outcome: typeof CmdOutcome.Type): typeof State.Type => {
  const created = Array.length(harness.resourceInitialized.mock.calls)
  const released = Array.length(harness.resourceReleased.mock.calls)
  return {
    activeResources: created - released,
    commits: Array.length(harness.commits()),
    durable: mapDurable(harness.current().status),
    externalA: countExternal(harness, 'A'),
    externalB: countExternal(harness, 'B'),
    hookFailed: tracker.hookFailed,
    noopStartOnWaiting: tracker.noopStartOnWaiting,
    outcome,
    releasedCount: released,
  }
}

const configureFault = (harness: Harness, fault: typeof FaultMode.Type): void => {
  if (fault === 'FailIntentCommit') {
    harness.beforeCommit(() => Effect.fail(unavailable))
    return
  }
  if (fault === 'FailBoundaryCommit') {
    harness.beforeCommit((command) => (command.status === 'waiting' ? Effect.fail(unavailable) : Effect.void))
    return
  }
  harness.beforeCommit(() => Effect.void)
}

const runStep = Effect.fn('flowdeck.test.runManagedRuntimeStep')(function* (
  harness: Harness,
  tracker: Tracker,
  row: unknown,
) {
  const { action, state: expected } = yield* decodeStep(row)
  const beforeStatus = harness.current().status
  configureFault(harness, action.params.fault)
  const hook =
    action.params.fault === 'FailHook'
      ? {
          afterCommit: () => {
            tracker.hookFailed = true
            return Effect.die(new SyntheticHookFailure({ message: 'synthetic post-ACK hook failure' }))
          },
        }
      : undefined
  const exec = yield* harness.executor(hook)
  const exit = yield* (action.name === 'startRun' ? exec.start(runId) : exec.resume(runId)).pipe(Effect.exit)
  if (action.name === 'startRun' && beforeStatus === 'waiting') {
    tracker.noopStartOnWaiting = true
  }
  expect(observe(harness, tracker, classifyOutcome(exit))).toStrictEqual(expected)
})

const replayWitness = Effect.fn('flowdeck.test.replayManagedRuntimeWitness')(function* (sample: typeof Witness.Type) {
  const harness = yield* makeHarness()
  const tracker: Tracker = { hookFailed: false, noopStartOnWaiting: false }
  yield* Effect.forEach(Array.drop(sample.witness, initialRows), (row) => runStep(harness, tracker, row), {
    discard: true,
  })
})

layer(NodeFileSystem.layer)('managed runtime teardown conformance', (it) => {
  it.effect('replays all named witnesses against real makeManagedExecutor, LifecycleHook, and ResourceStore', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_MRUN_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const { reachables } = yield* decodeReport(yield* fs.readFileString(path))
      expect(Object.keys(reachables).toSorted()).toStrictEqual(witnessNames)
      yield* Effect.forEach(Object.values(reachables), (sample) => replayWitness(sample), { discard: true })
    }),
  )
})
