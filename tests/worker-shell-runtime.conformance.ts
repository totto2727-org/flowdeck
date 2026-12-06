import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Array, Config, Effect, FileSystem, Layer, Schema } from 'effect'

import { WorkerShellHost } from '@/core/worker/pi/worker-shell-host.fixture'

const initialRows = 1
const fetchNotFound = 404
const zeroJobs = 0
const execOkCode = 0
const execNotFoundCode = 127
const persistedText = 'durable workspace'

const FileState = Schema.Literals(['Absent', 'Persisted'])
const Op = Schema.Literals(['Idle', 'InitSdk', 'WriteFile', 'ReadFile', 'ExecSupported', 'ExecUnsupported'])
const Outcome = Schema.Literals([
  'None',
  'SdkReady404',
  'Written',
  'ReadPersisted',
  'ReadMissing',
  'ExecOk',
  'ExecNotFound127',
])
const ActionName = Schema.Literals(['initSdk', 'writeFile', 'readFile', 'execSupported', 'execUnsupported'])
const State = Schema.Struct({
  containerProvisioned: Schema.Boolean,
  file: FileState,
  jobs: Schema.Number,
  op: Op,
  outboundCalled: Schema.Boolean,
  outcome: Outcome,
  scopeClosed: Schema.Boolean,
  sdkInitCount: Schema.Number,
  storeTouched: Schema.Boolean,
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
  spec: Schema.Literal('WorkerShellRuntime'),
})
const SdkReply = Schema.Struct({ fetchStatus: Schema.Number, jobs: Schema.Number })
const WriteReply = Schema.Struct({ written: Schema.Boolean })
const ReadReply = Schema.Struct({ text: Schema.String })
const ShellReply = Schema.Struct({ exitCode: Schema.Number, stderr: Schema.String, stdout: Schema.String })

const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Workerd returns untyped JSON over the native service boundary.
const decodeSdk = Schema.decodeUnknownEffect(SdkReply)
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Workerd returns untyped JSON over the native service boundary.
const decodeWrite = Schema.decodeUnknownEffect(WriteReply)
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Workerd returns untyped JSON over the native service boundary.
const decodeRead = Schema.decodeUnknownEffect(ReadReply)
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Workerd returns untyped JSON over the native service boundary.
const decodeShell = Schema.decodeUnknownEffect(ShellReply)

const witnessNames = ['RepeatedSdkInit', 'UnsupportedCommandAfterPersist', 'WriteThenExecSupported', 'WriteThenRead']

type Host = WorkerShellHost['Service']
type ObservedState = typeof State.Type

interface Tracker {
  file: typeof FileState.Type
  jobs: number
  sdkInitCount: number
}

const buildState = (tracker: Tracker, op: typeof Op.Type, outcome: typeof Outcome.Type): ObservedState => ({
  containerProvisioned: false,
  file: tracker.file,
  jobs: tracker.jobs,
  op,
  outboundCalled: false,
  outcome,
  scopeClosed: true,
  sdkInitCount: tracker.sdkInitCount,
  storeTouched: false,
})

const runInitSdk = Effect.fn('flowdeck.test.shellInitSdk')(function* (host: Host, tracker: Tracker) {
  const reply = yield* decodeSdk(yield* host.read('/sdk'))
  expect(reply).toStrictEqual({ fetchStatus: fetchNotFound, jobs: zeroJobs })
  tracker.sdkInitCount += 1
  tracker.jobs = reply.jobs
  return buildState(tracker, 'InitSdk', 'SdkReady404')
})

const runWriteFile = Effect.fn('flowdeck.test.shellWriteFile')(function* (host: Host, tracker: Tracker) {
  const reply = yield* decodeWrite(yield* host.read('/write'))
  expect(reply.written).toBe(true)
  tracker.file = 'Persisted'
  return buildState(tracker, 'WriteFile', 'Written')
})

const runReadFile = Effect.fn('flowdeck.test.shellReadFile')(function* (host: Host, tracker: Tracker) {
  const reply = yield* decodeRead(yield* host.read('/read'))
  expect(reply.text).toBe(persistedText)
  return buildState(tracker, 'ReadFile', 'ReadPersisted')
})

const runExecSupported = Effect.fn('flowdeck.test.shellExecSupported')(function* (host: Host, tracker: Tracker) {
  const reply = yield* decodeShell(yield* host.read('/exec'))
  expect(reply).toMatchObject({ exitCode: execOkCode, stderr: '', stdout: persistedText })
  return buildState(tracker, 'ExecSupported', 'ExecOk')
})

const runExecUnsupported = Effect.fn('flowdeck.test.shellExecUnsupported')(function* (host: Host, tracker: Tracker) {
  const reply = yield* decodeShell(yield* host.read('/unsupported'))
  expect({ exitCode: reply.exitCode, stdout: reply.stdout }).toStrictEqual({ exitCode: execNotFoundCode, stdout: '' })
  expect(reply.stderr).toContain('node')
  return buildState(tracker, 'ExecUnsupported', 'ExecNotFound127')
})

const dispatchAction = (
  host: Host,
  tracker: Tracker,
  name: typeof ActionName.Type,
): Effect.Effect<ObservedState, unknown> => {
  const runners = {
    execSupported: () => runExecSupported(host, tracker),
    execUnsupported: () => runExecUnsupported(host, tracker),
    initSdk: () => runInitSdk(host, tracker),
    readFile: () => runReadFile(host, tracker),
    writeFile: () => runWriteFile(host, tracker),
  }
  return runners[name]()
}

const replayWitness = Effect.fn('flowdeck.test.replayWorkerShellWitness')(function* (
  host: Host,
  sample: typeof Witness.Type,
) {
  const tracker: Tracker = { file: 'Absent', jobs: zeroJobs, sdkInitCount: zeroJobs }
  yield* Effect.forEach(
    Array.drop(sample.witness, initialRows),
    (row) =>
      Effect.gen(function* () {
        const { action, state } = yield* decodeStep(row)
        const observed = yield* dispatchAction(host, tracker, action.name)
        expect(observed).toStrictEqual(state)
      }),
    { discard: true },
  )
})

const ConformanceLayer = Layer.mergeAll(NodeFileSystem.layer, WorkerShellHost.layer)

layer(ConformanceLayer, { timeout: '60 seconds' })('worker-shell runtime conformance', (it) => {
  it.effect('replays all named witnesses against the real Workerd DO-only shell host', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_SHELL_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const host = yield* WorkerShellHost
      const { reachables } = yield* decodeReport(yield* fs.readFileString(path))
      expect(Object.keys(reachables).toSorted()).toStrictEqual(witnessNames)
      yield* Effect.forEach(Object.values(reachables), (sample) => replayWitness(host, sample), { discard: true })
    }),
  )
})
