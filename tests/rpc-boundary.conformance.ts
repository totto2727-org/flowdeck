import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Array, Config, Effect, FileSystem, Option, Predicate, Result, Schema } from 'effect'

import type { Scenario } from './fixtures/rpc-boundary-worker.ts'
import { collectRpcBoundary, presentMarkers, requiredPrivateMarkers } from './rpc-boundary-wire.fixture.ts'
import { compileRpcBoundary, openRpcBoundary } from './rpc-boundary.fixture.ts'

const Call = Schema.Literals(['Success', 'Storage', 'NotFound', 'Defect'])
const Id = Schema.Literals(['NoId', 'ChildId', 'ParentId'])
const Terminal = Schema.Struct({
  call: Call,
  childLog: Id,
  jsonText: Schema.Boolean,
  originExternal: Schema.Boolean,
  originPrivate: Schema.Boolean,
  outcome: Schema.Literals(['Value', 'StorageError', 'Missing', 'Internal']),
  parentLog: Id,
  parentPrivate: Schema.Boolean,
  parentRemote: Schema.Boolean,
  prior: Id,
  stage: Schema.Literal('Returned'),
  wireId: Id,
  wirePrivate: Schema.Boolean,
})
const Step = Schema.Struct({ state: Schema.Unknown })
const Trace = Schema.Struct({ witness: Schema.Array(Step) })
const WitnessReport = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Trace),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('WorkflowRpcBoundary'),
})
const decodeReport = Schema.decodeEffect(Schema.fromJsonString(WitnessReport))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Intermediate states vary; only terminal states have this schema.
const decodeTerminal = Schema.decodeUnknownEffect(Terminal)
const scenario = {
  Defect: 'defect',
  NotFound: 'not-found',
  Storage: 'failure',
  Success: 'success',
} satisfies Record<typeof Call.Type, Scenario>
const outcome = {
  internal: 'Internal',
  'not-found': 'Missing',
  storage: 'StorageError',
} as const
const witnessNames = ['DefectWire', 'MissingWire', 'StorageWire', 'SuccessWire']
const single = 1

type Logs = Effect.Success<ReturnType<typeof collectRpcBoundary>>
type Observation = Omit<typeof Terminal.Type, 'call' | 'childLog' | 'parentLog' | 'prior' | 'wireId' | 'outcome'> &
  Readonly<{ childLog: string; parentLog: string; prior: string; wireId: string; outcome: string }>

const headLog = (entries: Logs['childLogs']): Logs['childLogs'][number] | undefined => {
  expect(Array.length(entries)).toBeLessThanOrEqual(single)
  return Option.getOrUndefined(Array.head(entries))
}
const occurrence =
  (child: string | undefined, parent: string | undefined) =>
  (value: string | undefined): string => {
    if (Predicate.isNullish(value)) {
      return 'NoId'
    }
    if (value === child) {
      return 'ChildId'
    }
    return value === parent ? 'ParentId' : 'UnrelatedId'
  }
const category = (title: string | undefined): string => {
  if (Predicate.isNullish(title)) {
    return 'Value'
  }
  return title === 'internal' || title === 'not-found' || title === 'storage' ? outcome[title] : 'OtherProblem'
}
const hasMarker = (markers: typeof requiredPrivateMarkers, text: string): boolean =>
  Array.isArrayNonEmpty(presentMarkers(markers, text))

const observe = ({ childLogs, parentLogs, reply, response }: Logs): Observation => {
  const child = headLog(childLogs)
  const parent = headLog(parentLogs)
  const problem = Result.isFailure(reply) ? reply.failure : undefined
  const identifier = occurrence(child?.errorId, parent?.errorId)
  const wireForbidden = Predicate.isNullish(child) ? requiredPrivateMarkers : [...requiredPrivateMarkers, child.errorId]
  const privateInOrigin = presentMarkers(requiredPrivateMarkers, JSON.stringify(childLogs))
  return {
    childLog: identifier(child?.errorId),
    jsonText: Predicate.isString(response),
    originExternal: child?.externalError ?? false,
    originPrivate: Array.length(privateInOrigin) === Array.length(requiredPrivateMarkers),
    outcome: category(problem?.title),
    parentLog: identifier(parent?.errorId),
    parentPrivate: hasMarker(requiredPrivateMarkers, JSON.stringify(parentLogs)),
    parentRemote: parent?.remoteError ?? false,
    prior: identifier(parent?.priorProblem?.instance),
    stage: 'Returned',
    wireId: identifier(problem?.instance),
    wirePrivate: hasMarker(wireForbidden, response),
  }
}

const compare = (bundle: string, { witness }: typeof Trace.Type): Effect.Effect<void, Schema.SchemaError> =>
  Effect.gen(function* () {
    const terminal = Option.getOrThrow(Array.last(witness))
    const expected = yield* decodeTerminal(terminal.state)
    const native = yield* openRpcBoundary(bundle)
    const reply = yield* collectRpcBoundary(native, scenario[expected.call])
    expect({ ...observe(reply), call: expected.call }).toStrictEqual(expected)
  }).pipe(Effect.scoped)

layer(NodeFileSystem.layer)('two-hop workflow rpc contract', (it) => {
  it.effect('matches the four model-selected public results and private diagnostic relationships', () =>
    Effect.gen(function* () {
      const file = yield* Config.String('FLOWDECK_FSL_RPC_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const reportText = yield* fs.readFileString(file)
      const report = yield* decodeReport(reportText)
      expect(Object.keys(report.reachables).toSorted()).toStrictEqual(witnessNames)
      const bundle = yield* Effect.promise(compileRpcBoundary)
      yield* Effect.forEach(Object.values(report.reachables), (trace) => compare(bundle, trace), { discard: true })
    }),
  )
})
