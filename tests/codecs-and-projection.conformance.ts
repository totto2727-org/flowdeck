import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Array, Config, DateTime, Effect, FileSystem, Result, Schema } from 'effect'

import { CommitId, EventId, ExecutionId, RunId, WorkflowId } from '@/core/feature/workflow/domain/identity'
import type { GraphDefinition, NodeVisualState, RunEvent } from '@/core/feature/workflow/domain/model'
import { graphToShapes } from '@/core/feature/workflow/domain/projection'

const initialRows = 1
const layoutOriginX = 48
const layoutStepX = 280
const layoutOriginY = 72
const nodeWidth = 224
const nodeHeight = 100
const baseEpochMs = 1_760_000_000_000
const timestampStepMs = 1000
const firstAttempt = 1

const NodeVisual = Schema.Literals(['VisIdle', 'VisRunning', 'VisSucceeded', 'VisFailed', 'VisWaiting'])
const CodecCase = Schema.Literals([
  'CaseNone',
  'CaseValidIds',
  'CaseCrossKindPrefix',
  'CaseBareUuid',
  'CaseBadUserId',
  'CaseBadSemVer',
])
const CodecOutcome = Schema.Literals(['CodecIdle', 'CodecAccepted', 'CodecRejected'])
const State = Schema.Struct({
  codecCase: CodecCase,
  codecOutcome: CodecOutcome,
  edgeTraversed: Schema.Boolean,
  maxSeq: Schema.Number,
  sourceEverSucceeded: Schema.Boolean,
  sourceVis: NodeVisual,
  targetEverStarted: Schema.Boolean,
  targetVis: NodeVisual,
})
const Action = Schema.Union([
  Schema.Struct({ name: Schema.Literal('checkCodec'), params: Schema.Struct({ c: CodecCase }) }),
  Schema.Struct({ name: Schema.Literal('projectSource'), params: Schema.Struct({ vis: NodeVisual }) }),
  Schema.Struct({ name: Schema.Literal('projectTarget'), params: Schema.Struct({ vis: NodeVisual }) }),
  Schema.Struct({ name: Schema.Literal('projectRunEvent') }),
])
const Step = Schema.Struct({ action: Action, state: State })
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('CodecsAndProjection'),
})

const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)

const witnessNames = [
  'FailedSourceNotTraversed',
  'RejectBadSemVer',
  'RejectBadUserId',
  'RejectBareUuid',
  'RejectCrossKindPrefix',
  'RetryRetainsTraversedEdge',
  'ValidCodecsPass',
]

const graph: GraphDefinition = {
  edges: [{ edgeId: 'e1', label: 'next', source: 'prepare', target: 'approval' }],
  graphId: 'codec-projection-graph',
  nodes: [
    { kind: 'task', label: 'Prepare', nodeId: 'prepare' },
    { kind: 'checkpoint', label: 'Approval', nodeId: 'approval' },
  ],
  schemaVersion: 1,
}

const visualToEventType = {
  VisFailed: 'node.failed',
  VisIdle: 'node.started',
  VisRunning: 'node.started',
  VisSucceeded: 'node.succeeded',
  VisWaiting: 'run.waiting',
} as const

const visualFromShape: Record<NodeVisualState, typeof NodeVisual.Type> = {
  failed: 'VisFailed',
  idle: 'VisIdle',
  running: 'VisRunning',
  succeeded: 'VisSucceeded',
  waiting: 'VisWaiting',
}

const decodeRunId = Schema.decodeResult(RunId)
const decodeExecutionId = Schema.decodeResult(ExecutionId)
const decodeEventId = Schema.decodeResult(EventId)
const decodeCommitId = Schema.decodeResult(CommitId)
const decodeWorkflowId = Schema.decodeResult(WorkflowId)
const decodeSemVer = Schema.decodeResult(Schema.SemVerFromString)

const evaluateCodecCase = (codecCase: typeof CodecCase.Type): typeof CodecOutcome.Type => {
  if (codecCase === 'CaseValidIds') {
    const ok =
      Result.isSuccess(decodeRunId('run_00000000-0000-4000-8000-000000000001')) &&
      Result.isSuccess(decodeExecutionId('execution_00000000-0000-4000-8000-000000000001')) &&
      Result.isSuccess(decodeEventId('event_00000000-0000-4000-8000-000000000001')) &&
      Result.isSuccess(decodeCommitId('commit_00000000-0000-4000-8000-000000000001')) &&
      Result.isSuccess(decodeWorkflowId('demo_v1-ok')) &&
      Result.isSuccess(decodeSemVer('2.1.0'))
    return ok ? 'CodecAccepted' : 'CodecRejected'
  }
  if (codecCase === 'CaseCrossKindPrefix') {
    return Result.isSuccess(decodeRunId('event_00000000-0000-4000-8000-000000000001'))
      ? 'CodecAccepted'
      : 'CodecRejected'
  }
  if (codecCase === 'CaseBareUuid') {
    return Result.isSuccess(decodeRunId('00000000-0000-4000-8000-000000000001')) ? 'CodecAccepted' : 'CodecRejected'
  }
  if (codecCase === 'CaseBadUserId') {
    return Result.isSuccess(decodeWorkflowId('../demo')) ? 'CodecAccepted' : 'CodecRejected'
  }
  return Result.isSuccess(decodeSemVer('v1')) ? 'CodecAccepted' : 'CodecRejected'
}

interface Tracker {
  codecCase: typeof CodecCase.Type
  codecOutcome: typeof CodecOutcome.Type
  events: RunEvent[]
  sourceEverSucceeded: boolean
  targetEverStarted: boolean
}

const makeNodeEvent = (seq: number, nodeId: 'prepare' | 'approval', vis: typeof NodeVisual.Type): RunEvent => ({
  attempt: firstAttempt,
  // Intentionally invert wall-clock timestamps relative to sequence to verify sequence-only ordering.
  createdAt: DateTime.makeUnsafe(baseEpochMs - seq * timestampStepMs),
  eventId: `event_00000000-0000-4000-8000-00000000000${seq}`,
  executionId: `execution_00000000-0000-4000-8000-00000000000${seq}`,
  nodeId,
  payload: {},
  runId: 'run_00000000-0000-4000-8000-000000000001',
  sequence: seq,
  type: visualToEventType[vis],
})

const observe = (tracker: Tracker): typeof State.Type => {
  // Feed events in reverse order to prove delivery order does not affect projection.
  const shapes = graphToShapes(graph, Array.reverse(tracker.events))
  const [sourceNode, targetNode] = shapes.nodes
  const [edge] = shapes.edges
  expect(sourceNode?.position).toStrictEqual({ x: layoutOriginX, y: layoutOriginY })
  expect(targetNode?.position).toStrictEqual({ x: layoutOriginX + layoutStepX, y: layoutOriginY })
  expect(sourceNode?.size).toStrictEqual({ height: nodeHeight, width: nodeWidth })
  return {
    codecCase: tracker.codecCase,
    codecOutcome: tracker.codecOutcome,
    edgeTraversed: edge?.traversed ?? false,
    maxSeq: Array.length(tracker.events),
    sourceEverSucceeded: tracker.sourceEverSucceeded,
    sourceVis: sourceNode ? visualFromShape[sourceNode.state] : 'VisIdle',
    targetEverStarted: tracker.targetEverStarted,
    targetVis: targetNode ? visualFromShape[targetNode.state] : 'VisIdle',
  }
}

const pushProjectionEvent = (tracker: Tracker, action: Exclude<typeof Action.Type, { name: 'checkCodec' }>): void => {
  const seq = Array.length(tracker.events) + firstAttempt
  if (action.name === 'projectSource') {
    tracker.sourceEverSucceeded ||= action.params.vis === 'VisSucceeded'
    tracker.events.push(makeNodeEvent(seq, 'prepare', action.params.vis))
    return
  }
  if (action.name === 'projectTarget') {
    tracker.targetEverStarted ||= action.params.vis === 'VisRunning'
    tracker.events.push(makeNodeEvent(seq, 'approval', action.params.vis))
    return
  }
  tracker.events.push({
    createdAt: DateTime.makeUnsafe(baseEpochMs - seq * timestampStepMs),
    eventId: `event_00000000-0000-4000-8000-00000000000${seq}`,
    payload: {},
    runId: 'run_00000000-0000-4000-8000-000000000001',
    sequence: seq,
    type: 'run.started',
  })
}

const applyAction = (tracker: Tracker, action: typeof Action.Type): void => {
  if (action.name === 'checkCodec') {
    tracker.codecCase = action.params.c
    tracker.codecOutcome = evaluateCodecCase(action.params.c)
    return
  }
  pushProjectionEvent(tracker, action)
}

const replayWitness = Effect.fn('flowdeck.test.replayCodecsProjection')(function* (sample: typeof Witness.Type) {
  const tracker: Tracker = {
    codecCase: 'CaseNone',
    codecOutcome: 'CodecIdle',
    events: [],
    sourceEverSucceeded: false,
    targetEverStarted: false,
  }
  yield* Effect.forEach(
    Array.drop(sample.witness, initialRows),
    (row) =>
      Effect.gen(function* () {
        const { action, state } = yield* decodeStep(row)
        applyAction(tracker, action)
        expect(observe(tracker)).toStrictEqual(state)
      }),
    { discard: true },
  )
})

layer(NodeFileSystem.layer)('codecs and graph projection conformance', (it) => {
  it.effect('replays all named codec and sequence-ordered graph projection witnesses', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_PROJ_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const { reachables } = yield* decodeReport(yield* fs.readFileString(path))
      expect(Object.keys(reachables).toSorted()).toStrictEqual(witnessNames)
      yield* Effect.forEach(Object.values(reachables), (sample) => replayWitness(sample), { discard: true })
    }),
  )
})
