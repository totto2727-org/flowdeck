import { AIBinding, WorkerEnvironment, WorkersAIError } from '@alchemy.run/cloudflare/Workers'
import { makeWorkerRuntimeContext } from '@alchemy.run/cloudflare/Workers/WorkerRuntimeContext'
import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { RuntimeContext } from 'alchemy/RuntimeContext'
import {
  Array,
  Cause,
  Config,
  Data,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Predicate,
  Schema,
  String,
} from 'effect'
import { vi } from 'vite-plus/test'

import { makeWorkersAiText, workersAiTextModel } from '@/core/feature/llm/workers-ai-text'
import type { WorkersAiText, WorkersAiTextModel } from '@/core/feature/llm/workers-ai-text'

const largeModel: WorkersAiTextModel = workersAiTextModel
const smallModel: WorkersAiTextModel = '@cf/meta/llama-3.1-8b-instruct-fp8'
const maxTokens = 32
const nonTextResponse = 42
const initialRows = 1
const noCalls = 0
const oneCall = 1

const Stage = Schema.Literals(['Ready', 'Pending', 'Finished'])
const Requested = Schema.Literals(['Default', 'ExplicitLarge', 'ExplicitSmall'])
const Model = Schema.Literals(['Unselected', 'Large', 'Small'])
const Output = Schema.Literals(['Plain', 'Wrapped', 'Empty', 'Receipt', 'Tools', 'NonText', 'Failure', 'Held'])
const Result = Schema.Literals([
  'Idle',
  'Awaiting',
  'Text',
  'EmptyText',
  'SchemaFailure',
  'NativeFailure',
  'Interrupted',
])
const Runtime = Schema.Literals(['Unbound', 'Captured', 'Ambient'])

const State = Schema.Struct({
  foreignCaller: Schema.Boolean,
  late: Schema.Boolean,
  model: Model,
  output: Output,
  provider: Runtime,
  requested: Requested,
  result: Result,
  stage: Stage,
  stream: Schema.Boolean,
})
const StartParams = Schema.Struct({ foreign: Schema.Boolean, o: Output, r: Requested })
const Action = Schema.Union([
  Schema.Struct({ name: Schema.Literal('start'), params: StartParams }),
  Schema.Struct({ name: Schema.Literals(['settle', 'interrupt', 'lateCompletion', 'observe']) }),
])
const Step = Schema.Struct({ action: Action, state: State })
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('WorkersAiTextPort'),
})
const hasStreamField = Schema.is(Schema.Struct({ stream: Schema.Boolean }))
const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)

const witnessNames = [
  'BindingRejected',
  'CapturedSmall',
  'DefaultPlain',
  'EmptyTextIsText',
  'LateAfterInterrupt',
  'RejectNonText',
  'RejectReceipt',
  'RejectTools',
]

type Inference = (model: string, inputs: unknown, options?: unknown) => Promise<unknown>
type MockInference = ReturnType<typeof vi.fn<Inference>>
type ObservedState = typeof State.Type
type FiberExit = Exit.Exit<string, unknown>

class SyntheticProviderFailure extends Data.TaggedError('SyntheticProviderFailure')<{ message: string }> {}

interface Session {
  ambientRun: MockInference
  capturedRun: MockInference
  cause: SyntheticProviderFailure
  exit: FiberExit | undefined
  fiber: Fiber.Fiber<string, unknown> | undefined
  foreignCaller: boolean
  heldPromise: Promise<unknown>
  heldStarted: Deferred.Deferred<true>
  late: boolean
  output: typeof Output.Type
  requested: typeof Requested.Type
  resolveHeld: (value: unknown) => void
  stage: typeof Stage.Type
}

const makeText = (run: Inference): Effect.Effect<WorkersAiText['Service']> =>
  makeWorkersAiText.pipe(
    Effect.provide(AIBinding),
    Effect.provideService(WorkerEnvironment, { AI: { run } }),
    Effect.provideService(RuntimeContext, makeWorkerRuntimeContext('captured-ai')),
  )

const classifyModel = (model: string): typeof Model.Type => {
  if (model === largeModel) {
    return 'Large'
  }
  return model === smallModel ? 'Small' : 'Unselected'
}

const classifyFailure = (error: unknown, expectedCause: SyntheticProviderFailure): typeof Result.Type => {
  if (Schema.isSchemaError(error)) {
    return 'SchemaFailure'
  }
  return error instanceof WorkersAIError && error.cause === expectedCause ? 'NativeFailure' : 'Awaiting'
}

const classifyExit = (exit: FiberExit, expectedCause: SyntheticProviderFailure): typeof Result.Type => {
  if (Exit.isSuccess(exit)) {
    return String.isEmpty(exit.value) ? 'EmptyText' : 'Text'
  }
  return Exit.hasInterrupts(exit) ? 'Interrupted' : classifyFailure(Cause.squash(exit.cause), expectedCause)
}

const makeProvider = (session: Session, output: typeof Output.Type): MockInference => {
  const builders: Record<typeof Output.Type, () => MockInference> = {
    Empty: () => vi.fn<Inference>().mockResolvedValue({ response: '' }),
    Failure: () => vi.fn<Inference>().mockRejectedValue(session.cause),
    Held: () =>
      vi.fn<Inference>().mockImplementation(async () => {
        Deferred.doneUnsafe(session.heldStarted, Effect.succeed(true))
        return session.heldPromise
      }),
    NonText: () => vi.fn<Inference>().mockResolvedValue({ response: nonTextResponse }),
    Plain: () => vi.fn<Inference>().mockResolvedValue('plain text output'),
    Receipt: () => vi.fn<Inference>().mockResolvedValue({ request_id: 'pending-receipt' }),
    Tools: () => vi.fn<Inference>().mockResolvedValue({ tool_calls: [{ name: 'noop' }] }),
    Wrapped: () => vi.fn<Inference>().mockResolvedValue({ response: 'wrapped text output' }),
  }
  return builders[output]()
}

const invokeGenerate = (
  text: WorkersAiText['Service'],
  params: typeof StartParams.Type,
  ambientRun: MockInference,
): Effect.Effect<string, unknown> => {
  const input = { max_tokens: maxTokens, prompt: 'Summarize' }
  const call =
    params.r === 'Default'
      ? text.generate(input)
      : text.generate(input, params.r === 'ExplicitSmall' ? smallModel : largeModel)
  if (!params.foreign) {
    return call
  }
  return call.pipe(
    Effect.provideService(WorkerEnvironment, { AI: { run: ambientRun } }),
    Effect.provideService(RuntimeContext, makeWorkerRuntimeContext('ambient-caller')),
  )
}

const observeSession = (session: Session): ObservedState => {
  expect(session.ambientRun.mock.calls).toHaveLength(noCalls)
  expect(session.capturedRun.mock.calls).toHaveLength(oneCall)
  const [calledModel, calledInput, calledOptions] = session.capturedRun.mock.calls[noCalls] ?? []
  expect(calledOptions).toBeUndefined()
  return {
    foreignCaller: session.foreignCaller,
    late: session.late,
    model: Predicate.isString(calledModel) ? classifyModel(calledModel) : 'Unselected',
    output: session.output,
    provider: 'Captured',
    requested: session.requested,
    result: Predicate.isNullish(session.exit) ? 'Awaiting' : classifyExit(session.exit, session.cause),
    stage: session.stage,
    stream: hasStreamField(calledInput) ? calledInput.stream : true,
  }
}

const runStart = Effect.fn('flowdeck.test.startWorkersAiText')(function* (
  session: Session,
  params: typeof StartParams.Type,
) {
  session.requested = params.r
  session.output = params.o
  session.foreignCaller = params.foreign
  session.capturedRun = makeProvider(session, params.o)
  const text = yield* makeText(session.capturedRun)
  session.fiber = yield* Effect.forkChild(invokeGenerate(text, params, session.ambientRun))
  yield* params.o === 'Held' ? Deferred.await(session.heldStarted) : Effect.yieldNow
  session.stage = 'Pending'
})

const runSettle = Effect.fn('flowdeck.test.settleWorkersAiText')(function* (session: Session) {
  expect(session.fiber).toBeDefined()
  if (Predicate.isNotNullish(session.fiber)) {
    session.exit = yield* Fiber.await(session.fiber)
  }
  session.stage = 'Finished'
})

const runInterrupt = Effect.fn('flowdeck.test.interruptWorkersAiText')(function* (session: Session) {
  expect(session.fiber).toBeDefined()
  if (Predicate.isNotNullish(session.fiber)) {
    yield* Fiber.interrupt(session.fiber)
    session.exit = yield* Fiber.await(session.fiber)
  }
  session.stage = 'Finished'
})

const runLateCompletion = Effect.fn('flowdeck.test.lateWorkersAiText')(function* (session: Session) {
  session.resolveHeld({ response: 'late provider reply' })
  yield* Effect.yieldNow
  if (Predicate.isNotNullish(session.fiber)) {
    session.exit = yield* Fiber.await(session.fiber)
  }
  session.late = true
})

const runAction = (session: Session, action: typeof Action.Type): Effect.Effect<void> => {
  if (action.name === 'start') {
    return runStart(session, action.params)
  }
  if (action.name === 'settle') {
    return runSettle(session)
  }
  if (action.name === 'interrupt') {
    return runInterrupt(session)
  }
  return action.name === 'lateCompletion' ? runLateCompletion(session) : Effect.void
}

const makeSession = Effect.fn('flowdeck.test.makeWorkersAiTextSession')(function* () {
  const heldStarted = yield* Deferred.make<true>()
  const { promise: heldPromise, resolve: resolveHeld } = Promise.withResolvers<unknown>()
  return {
    ambientRun: vi.fn<Inference>().mockResolvedValue({ response: 'ambient replacement' }),
    capturedRun: vi.fn<Inference>(),
    cause: new SyntheticProviderFailure({ message: 'synthetic provider rejection' }),
    exit: undefined,
    fiber: undefined,
    foreignCaller: false,
    heldPromise,
    heldStarted,
    late: false,
    output: 'Held',
    requested: 'Default',
    resolveHeld,
    stage: 'Ready',
  } satisfies Session
})

const replayStep = Effect.fn('flowdeck.test.replayWorkersAiTextStep')(function* (session: Session, row: unknown) {
  const { action, state } = yield* decodeStep(row)
  yield* runAction(session, action)
  expect(observeSession(session)).toStrictEqual(state)
})

const replay = Effect.fn('flowdeck.test.replayWorkersAiTextWitness')(function* (sample: typeof Witness.Type) {
  const session = yield* makeSession()
  yield* Effect.forEach(Array.drop(sample.witness, initialRows), (row) => replayStep(session, row), { discard: true })
})

layer(NodeFileSystem.layer)('workers AI text port conformance', (it) => {
  it.effect('replays all named witnesses through official Alchemy AIBinding', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_AITEXT_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const text = yield* fs.readFileString(path)
      const { reachables } = yield* decodeReport(text)
      expect(Object.keys(reachables).toSorted()).toStrictEqual(witnessNames)
      yield* Effect.forEach(Object.values(reachables), (sample) => replay(sample), { discard: true })
    }),
  )
})
