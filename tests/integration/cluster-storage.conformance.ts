import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import type { ClusterMachine } from '@typeonce/effect-machine/cluster'
import { Array, Config, Effect, FileSystem, Option, Predicate, Result, Schema } from 'effect'
import { ClusterError } from 'effect/cluster'
import type { EntityAddress } from 'effect/cluster'

import { address, checkpoint, laterRequest, openClusterStorage, origins, request } from './cluster-storage.fixture.ts'

const Address = Schema.Literals(['Primary', 'Neighbor'])
const Command = Schema.Literals(['Initial', 'Fresh', 'Changed', 'Timer'])
const Checkpoint = Schema.Union([Command, Schema.Literal('Empty')])
const Slot = Schema.Struct({ checkpoint: Checkpoint, fresh: Schema.Boolean, initial: Schema.Boolean })
const Reply = Schema.Literals(['Committed', 'Duplicate', 'Conflict', 'PersistenceFailure'])
const Params = Schema.Struct({ a: Address, c: Command, fault: Schema.Boolean })
const Action = Schema.Struct({ name: Schema.Literal('commit'), params: Params })
const State = Schema.Struct({ reply: Reply, slots: Schema.Struct({ Neighbor: Slot, Primary: Slot }) })
const Step = Schema.Struct({ action: Action, state: State })
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('ClusterStorage'),
})
const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))

const initialRows = 1
const revisionTwo = 2
const skippedRevision = 4
const first = checkpoint()
const commands = {
  Changed: checkpoint({ path: 'changed payload', revision: skippedRevision }),
  Fresh: checkpoint({ path: 'advanced', requestId: laterRequest, revision: revisionTwo }),
  Initial: first,
  Timer: { ...checkpoint({ path: 'timer update', revision: revisionTwo }), origin: origins.Timers() },
} satisfies Record<typeof Command.Type, ClusterMachine.Checkpoint>

const expected = (
  slot: typeof Slot.Type,
): { checkpoint: Option.Option<ClusterMachine.Checkpoint>; fresh: boolean; initial: boolean } => ({
  ...slot,
  checkpoint: slot.checkpoint === 'Empty' ? Option.none() : Option.some(commands[slot.checkpoint]),
})
const names = [
  'AddressDifference',
  'ChangedReplayAfterTimer',
  'FirstReceiptAbort',
  'FreshRetainsHistory',
  'InitialGap',
  'LaterReceiptAbort',
]
const addressCases = [
  ['shard group', address({ group: 'other' })],
  ['shard id', address({ shard: revisionTwo })],
  ['entity type', address({ type: 'other' })],
  ['entity id', address({ id: 'other' })],
] as const

const installAbort =
  "CREATE TRIGGER reject_formal_receipt BEFORE INSERT ON cluster_machine_requests BEGIN SELECT RAISE(ABORT, 'formal receipt rejected'); END"
const removeAbort = 'DROP TRIGGER reject_formal_receipt'
type Fixture = Effect.Success<typeof openClusterStorage>
type Storage = ClusterMachine.Storage['Service']

const readBoth = Effect.fn('flowdeck.test.observeClusterAddress')(function* (
  storage: Storage,
  target: EntityAddress.EntityAddress,
) {
  return {
    checkpoint: yield* storage.load(target),
    first: yield* storage.loadForRequest(target, request),
    fresh: yield* storage.loadForRequest(target, laterRequest),
  }
})

const assertSlot = (actual: Effect.Success<ReturnType<typeof readBoth>>, slot: typeof Slot.Type): void => {
  const value = expected(slot)
  expect(actual).toStrictEqual({
    checkpoint: value.checkpoint,
    first: { checkpoint: value.checkpoint, processed: value.initial },
    fresh: { checkpoint: value.checkpoint, processed: value.fresh },
  })
}

const write = Effect.fn('flowdeck.test.commitClusterWitnessStep')(function* (
  fixture: Fixture,
  target: EntityAddress.EntityAddress,
  { c, fault }: typeof Params.Type,
) {
  const { database, freshStorage } = fixture
  if (fault) {
    yield* Effect.promise(async () => database.exec(installAbort))
  }
  const storage = yield* freshStorage
  const actual = yield* storage.commit(target, commands[c]).pipe(Effect.result)
  if (fault) {
    yield* Effect.promise(async () => database.exec(removeAbort))
  }
  return actual
})

const classify = (actual: Effect.Success<ReturnType<typeof write>>): typeof Reply.Type => {
  if (Result.isFailure(actual)) {
    expect(actual.failure).toBeInstanceOf(ClusterError.PersistenceError)
    expect(actual.failure.cause).toBeDefined()
    return 'PersistenceFailure'
  }
  if (Predicate.isTagged(actual.success, 'Committed')) {
    return 'Committed'
  }
  return Predicate.isTagged(actual.success, 'Duplicate') ? 'Duplicate' : 'Conflict'
}

const replay = Effect.fn('flowdeck.test.replayClusterWitness')(function* (
  sample: typeof Witness.Type,
  neighbor: EntityAddress.EntityAddress,
) {
  const fixture = yield* openClusterStorage
  const addresses = { Neighbor: neighbor, Primary: address() }
  yield* Effect.forEach(
    Array.drop(sample.witness, initialRows),
    (row) =>
      Effect.gen(function* () {
        const { action, state } = yield* decodeStep(row)
        const result = yield* write(fixture, addresses[action.params.a], action.params)
        expect(classify(result)).toBe(state.reply)
        const reader = yield* fixture.freshStorage
        assertSlot(yield* readBoth(reader, addresses.Primary), state.slots.Primary)
        assertSlot(yield* readBoth(reader, addresses.Neighbor), state.slots.Neighbor)
      }),
    { discard: true },
  )
})

layer(NodeFileSystem.layer)('cluster storage conformance', (it) => {
  it.effect.each(addressCases)('replays on addresses differing only in %s', ([, neighbor]) =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_CLUSTER_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const text = yield* fs.readFileString(path)
      const { reachables } = yield* decodeReport(text)
      expect(Object.keys(reachables).toSorted()).toStrictEqual(names)
      yield* Effect.forEach(Object.values(reachables), (sample) => Effect.scoped(replay(sample, neighbor)), {
        discard: true,
      })
    }),
  )
})
