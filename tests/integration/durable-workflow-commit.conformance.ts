import { NodeServices } from '@effect/platform-node'
import { live } from '@effect/vitest'
import {
  Array,
  Config,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  MutableHashMap,
  Option,
  Record,
  Schema,
} from 'effect'
import { expect } from 'vite-plus/test'

import { D1Client } from '@/core/feature/d1/client'
import { StorageConflict } from '@/core/feature/workflow/domain/errors'
import { EventRange } from '@/core/feature/workflow/services/store'
import type { CommitAck, CommitCommand, StoreFailure, StoreService } from '@/core/feature/workflow/services/store'

import { defaultRunId, now } from './d1-workflow-data.fixture.ts'
import { clientForDatabase, storeWithClient } from './d1-workflow-database.fixture.ts'
import { command, d1Fixture } from './d1-workflows.fixture.ts'

const Caller = Schema.Literals(['Left', 'Right'])
const Command = Schema.Literals(['First', 'ChangedFirst', 'Rival', 'Collides', 'Reuses', 'Finish', 'Late'])
const Snapshot = Schema.Union([Command, Schema.Literal('NoCommand')])
const EventKey = Schema.Literals(['FirstEvent', 'RivalEvent', 'RetryEvent', 'LateEvent'])
const Receipt = Schema.Struct({
  command: Snapshot,
  eventCount: Schema.Int,
  firstSequence: Schema.Int,
  revision: Schema.Int,
})
const State = Schema.Struct({
  acks: Schema.Struct({ Left: Receipt, Right: Receipt }),
  eventSequences: Schema.Record(EventKey, Schema.Int),
  runRevision: Schema.Int,
  snapshot: Snapshot,
  terminalRun: Schema.Boolean,
})
const Batch = Schema.Struct({
  name: Schema.Literals(['commitBatch', 'replayBatch', 'rejectBatch']),
  params: Schema.Struct({ c: Command, w: Caller }),
})
const Reply = Schema.Struct({
  name: Schema.Literals(['acknowledge', 'loseReply']),
  params: Schema.Struct({ w: Caller }),
})
const Action = Schema.Union([Batch, Reply])
const Step = Schema.Struct({ action: Action, state: State })
const Prefix = Schema.Tuple([Schema.Struct({ state: State }), Step])
const Witness = Schema.TupleWithRest(Prefix, [Step])
const Reachable = Schema.Struct({ witness: Witness })
const Verification = Schema.Struct({
  reachables: Schema.Record(Schema.String, Reachable),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('DurableWorkflowCommit'),
})
const decodeWitnesses = Schema.decodeEffect(Schema.fromJsonString(Verification))

const eventIds = {
  FirstEvent: 'event_00000000-0000-4000-8000-000000000001',
  LateEvent: 'event_00000000-0000-4000-8000-000000000004',
  RetryEvent: 'event_00000000-0000-4000-8000-000000000003',
  RivalEvent: 'event_00000000-0000-4000-8000-000000000002',
} satisfies Record<typeof EventKey.Type, string>
const event = (key: typeof EventKey.Type): CommitCommand['events'][number] => ({
  createdAt: now,
  eventId: eventIds[key],
  payload: {},
  type: 'run.started',
})

const first = command({ events: [event('FirstEvent')], snapshot: { checkpoint: 'First' } })
const collides = command({
  commitId: 'commit_00000000-0000-4000-8000-000000000003',
  events: [event('RetryEvent'), event('FirstEvent')],
  expectedRevision: 1,
  snapshot: { checkpoint: 'Collides' },
})
const commands = {
  ChangedFirst: { ...first, snapshot: { checkpoint: 'ChangedFirst' } },
  Collides: collides,
  Finish: command({
    commitId: 'commit_00000000-0000-4000-8000-000000000004',
    events: [],
    expectedRevision: 1,
    snapshot: { checkpoint: 'Finish' },
    status: 'completed',
  }),
  First: first,
  Late: command({
    commitId: 'commit_00000000-0000-4000-8000-000000000005',
    events: [event('LateEvent')],
    expectedRevision: 2,
    snapshot: { checkpoint: 'Late' },
  }),
  Reuses: { ...collides, events: [event('RetryEvent')], snapshot: { checkpoint: 'Reuses' } },
  Rival: command({
    commitId: 'commit_00000000-0000-4000-8000-000000000002',
    events: [event('RivalEvent')],
    snapshot: { checkpoint: 'Rival' },
  }),
} satisfies Record<typeof Command.Type, CommitCommand>

interface PendingAck {
  fiber: Fiber.Fiber<CommitAck, StoreFailure>
  release: Deferred.Deferred<boolean>
}

const absentEventSequence = 0
const noAck = { ack: Option.none<CommitAck>(), conflict: false }

const commitWithPausedAck = Effect.fn(function* (client: typeof D1Client.Service, input: CommitCommand) {
  const durable = yield* Deferred.make<boolean, StoreFailure>()
  const release = yield* Deferred.make<boolean>()
  const layer = Layer.succeed(D1Client, {
    ...client,
    // Pause before the Store reads the ACK, not before workerd commits the batch.
    batch: <A>(...args: Parameters<typeof client.batch>) =>
      client.batch<A>(...args).pipe(
        Effect.tap(() => Deferred.succeed(durable, true)),
        Effect.tap(() => Deferred.await(release)),
      ),
  })
  const store = yield* storeWithClient(layer)
  const write = store.commit(input).pipe(Effect.tapError((failure) => Deferred.fail(durable, failure)))
  const fiber = yield* Effect.forkScoped(write)
  yield* Deferred.await(durable)
  return { fiber, release } satisfies PendingAck
})

const readAck = Effect.fn(function* ({ fiber, release }: PendingAck) {
  yield* Deferred.succeed(release, true)
  return Option.some(yield* Fiber.join(fiber))
})

const observe = Effect.fn(function* (store: StoreService) {
  const run = yield* store.getRun(defaultRunId)
  const events = yield* store.getEvents(defaultRunId, EventRange.All())
  const pairs = Array.map(events, ({ eventId, sequence }) => [eventId, sequence] as const)
  return {
    events: Record.fromEntries(pairs),
    revision: run.revision,
    snapshot: run.status === 'pending' ? Option.none() : Option.some(run.snapshot),
    status: run.status,
  }
})

type Observation = Effect.Success<ReturnType<typeof observe>>
interface StepObservation {
  ack: Option.Option<CommitAck>
  action: (typeof Action.Type)['name']
  conflict: boolean
  state: Observation
}

const expectedState = (state: typeof State.Type): Observation => {
  const present = Array.filter(Record.toEntries(state.eventSequences), ([, sequence]) => sequence > absentEventSequence)
  const pairs = Array.map(present, ([key, sequence]) => [eventIds[key], sequence] as const)
  const pending = state.snapshot === 'NoCommand'
  const committedStatus = state.terminalRun ? 'completed' : 'running'
  return {
    events: Record.fromEntries(pairs),
    revision: state.runRevision,
    snapshot: pending ? Option.none() : Option.some({ checkpoint: state.snapshot }),
    status: pending ? 'pending' : committedStatus,
  }
}

const expectedAck = (receipt: typeof Receipt.Type): Option.Option<CommitAck> => {
  const { command: input, ...fields } = receipt
  if (input === 'NoCommand') {
    return Option.none()
  }
  return Option.some({ ...fields, commitId: commands[input].commitId, runId: defaultRunId })
}

const expectedStep = ({ action, state }: typeof Step.Type): StepObservation => ({
  ack: action.name === 'acknowledge' ? expectedAck(state.acks[action.params.w]) : Option.none(),
  action: action.name,
  conflict: action.name === 'rejectBatch',
  state: expectedState(state),
})

const replay = Effect.fn('flowdeck.formal.replay')(function* ([, ...steps]: typeof Witness.Type) {
  const fixture = yield* d1Fixture
  yield* fixture.seedEffect()
  const client = yield* clientForDatabase(fixture.database)
  const pending = MutableHashMap.empty<typeof Caller.Type, PendingAck>()

  const submit = Effect.fn(function* ({ c, w }: (typeof Batch.Type)['params'], store: StoreService, reject: boolean) {
    const input = commands[c]
    if (reject) {
      const failure = yield* Effect.flip(store.commit(input))
      return { ...noAck, conflict: failure instanceof StorageConflict }
    }
    const paused = yield* commitWithPausedAck(client, input)
    MutableHashMap.set(pending, w, paused)
    return noAck
  })

  const deliver = Effect.fn(function* (action: typeof Action.Type) {
    const { w } = action.params
    const paused = yield* Effect.fromOption(MutableHashMap.get(pending, w))
    MutableHashMap.remove(pending, w)
    if (action.name === 'loseReply') {
      yield* Fiber.interrupt(paused.fiber)
      return noAck
    }
    return { ack: yield* readAck(paused), conflict: false }
  })

  const step = Effect.fn(function* ({ action }: typeof Step.Type) {
    const store = yield* fixture.freshStore
    const response = yield* 'c' in action.params
      ? submit(action.params, store, action.name === 'rejectBatch')
      : deliver(action)
    return { ...response, action: action.name, state: yield* observe(store) }
  })
  const initial = yield* observe(fixture.store)
  return { initial, steps: yield* Effect.forEach(steps, step) }
}, Effect.scoped)

live('replays the FSL reachability witnesses through the real D1 Store', () =>
  Effect.gen(function* () {
    const filename = yield* Config.NonEmptyString('FLOWDECK_FSL_WITNESSES')
    const fs = yield* FileSystem.FileSystem
    const { reachables } = yield* fs.readFileString(filename).pipe(Effect.flatMap(decodeWitnesses))
    const cases = Record.toEntries(reachables)
    expect(Array.isArrayNonEmpty(cases)).toBe(true)
    const actual = yield* Effect.forEach(cases, ([name, { witness }]) =>
      replay(witness).pipe(Effect.map((result) => ({ name, ...result }))),
    )
    const expected = Array.map(
      cases,
      ([
        name,
        {
          witness: [initial, ...steps],
        },
      ]) => ({
        initial: expectedState(initial.state),
        name,
        steps: Array.map(steps, expectedStep),
      }),
    )
    expect(actual).toStrictEqual(expected)
  }).pipe(Effect.provide(NodeServices.layer)),
)
