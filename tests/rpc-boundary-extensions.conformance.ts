import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Array, Cause, Config, Effect, Exit, FileSystem, Result, Schema } from 'effect'

import { Conflict, ExternalError, InvalidOperation, InvalidSnapshot } from '@/core/feature/workflow/domain/errors'
import { rpcResponse, rpcResult } from '@/core/feature/workflow/rpc/boundary'
import { capture } from '@/core/feature/workflow/rpc/boundary.fixture'
import { RemoteWorkerError } from '@/core/feature/workflow/rpc/problem'

const initialRows = 1
const zeroLogs = 0
const oneLog = 1
const secretSentinel = 'peer-secret-sentinel-987654'

const WireInput = Schema.Literals([
  'WireNone',
  'WireValidSuccess',
  'WireNonText',
  'WireBadJson',
  'WireBadEnvelope',
  'WireBadProblem',
  'WirePureInterrupt',
  'WireConflict',
  'WireInvalidOp',
  'WireInvalidSnapshot',
  'WireSchemaError',
])
const Outcome = Schema.Literals([
  'OutIdle',
  'OutValue',
  'OutInterrupted',
  'OutExternalInvalid',
  'OutProblemConflict',
  'OutProblemInvalidOp',
  'OutProblemInvalidSnapshot',
  'OutProblemInvalidRequest',
])
const State = Schema.Struct({
  input: WireInput,
  leakedSecret: Schema.Boolean,
  loggedError: Schema.Boolean,
  outcome: Outcome,
})
const Action = Schema.Union([
  Schema.Struct({ name: Schema.Literal('handleInterrupt') }),
  Schema.Struct({
    name: Schema.Literals(['decodePeerWire', 'respondDomainFailure']),
    params: Schema.Struct({ w: WireInput }),
  }),
])
const Step = Schema.Struct({ action: Action, state: State })
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('RpcBoundaryExtensions'),
})

const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)
const decodeSemVer = Schema.decodeEffect(Schema.SemVerFromString)

const witnessNames = [
  'ClassifyConflict',
  'ClassifyInvalidOp',
  'ClassifyInvalidSnapshot',
  'ClassifySchemaError',
  'InterruptPreserved',
  'RejectBadEnvelopeWire',
  'RejectBadJsonWire',
  'RejectBadProblemWire',
  'RejectNonTextWire',
]

const badWirePayloads: Record<string, unknown> = {
  WireBadEnvelope: JSON.stringify({ extra: secretSentinel, ok: true }),
  WireBadJson: `{not-json ${secretSentinel}`,
  WireBadProblem: `{"_tag":"Failure","failure":{"detail":"${secretSentinel}"}}`,
  WireNonText: { secret: secretSentinel, success: true },
  WireValidSuccess: '{"_tag":"Success","success":{"ok":true}}',
}

const titleToOutcome: Record<string, typeof Outcome.Type> = {
  conflict: 'OutProblemConflict',
  'invalid-operation': 'OutProblemInvalidOp',
  'invalid-request': 'OutProblemInvalidRequest',
  'invalid-snapshot': 'OutProblemInvalidSnapshot',
}

const runInterrupt = Effect.gen(function* () {
  const { entries, exit } = yield* capture(Effect.interrupt.pipe(rpcResponse('interrupt-op')))
  return {
    input: 'WirePureInterrupt' as const,
    leakedSecret: JSON.stringify(entries).includes(secretSentinel),
    loggedError: Array.length(entries) > zeroLogs,
    outcome: Exit.hasInterrupts(exit) ? ('OutInterrupted' as const) : ('OutIdle' as const),
  }
})

const runDecodePeer = Effect.fn('flowdeck.test.decodePeerWire')(function* (wire: typeof WireInput.Type) {
  const res = yield* rpcResult('peer-op')(badWirePayloads[wire]).pipe(Effect.result)
  if (Result.isSuccess(res)) {
    return { input: wire, leakedSecret: false, loggedError: false, outcome: 'OutValue' as const }
  }
  const serialized = `${String(res.failure)} ${String(res.failure.cause)}`
  return {
    input: wire,
    leakedSecret: serialized.includes(secretSentinel),
    loggedError: false,
    outcome: res.failure instanceof ExternalError ? ('OutExternalInvalid' as const) : ('OutIdle' as const),
  }
})

const domainEffect = (wire: typeof WireInput.Type): Effect.Effect<string, unknown> => {
  if (wire === 'WireConflict') {
    return Effect.fail(new Conflict({ message: secretSentinel }))
  }
  if (wire === 'WireInvalidOp') {
    return Effect.fail(new InvalidOperation({ message: secretSentinel }))
  }
  if (wire === 'WireInvalidSnapshot') {
    return Effect.fail(new InvalidSnapshot({ message: secretSentinel }))
  }
  return decodeSemVer(secretSentinel).pipe(Effect.as('ok'))
}

const runDomainFailure = Effect.fn('flowdeck.test.respondDomainFailure')(function* (wire: typeof WireInput.Type) {
  const { entries, exit } = yield* capture(domainEffect(wire).pipe(rpcResponse('domain-op')))
  const wireText = yield* exit
  const decoded = yield* rpcResult('caller-op')(wireText).pipe(Effect.exit)
  const err = Exit.isFailure(decoded) ? Cause.squash(decoded.cause) : undefined
  const title = err instanceof RemoteWorkerError ? err.cause.title : ''
  return {
    input: wire,
    leakedSecret: wireText.includes(secretSentinel),
    loggedError: Array.length(entries) === oneLog,
    outcome: titleToOutcome[title] ?? ('OutIdle' as const),
  }
})

const executeAction = (action: typeof Action.Type): Effect.Effect<typeof State.Type, unknown> => {
  if (action.name === 'handleInterrupt') {
    return runInterrupt
  }
  if (action.name === 'decodePeerWire') {
    return runDecodePeer(action.params.w)
  }
  return runDomainFailure(action.params.w)
}

const replayWitness = Effect.fn('flowdeck.test.replayRpcExtWitness')(function* (sample: typeof Witness.Type) {
  yield* Effect.forEach(
    Array.drop(sample.witness, initialRows),
    (row) =>
      Effect.gen(function* () {
        const { action, state } = yield* decodeStep(row)
        const observed = yield* executeAction(action)
        expect(observed).toStrictEqual(state)
      }),
    { discard: true },
  )
})

layer(NodeFileSystem.layer)('rpc boundary extensions conformance', (it) => {
  it.effect('replays all interrupt, malformed-wire, and domain-classification witnesses', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_RPCEXT_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const { reachables } = yield* decodeReport(yield* fs.readFileString(path))
      expect(Object.keys(reachables).toSorted()).toStrictEqual(witnessNames)
      yield* Effect.forEach(Object.values(reachables), (sample) => replayWitness(sample), { discard: true })
    }),
  )
})
