import { expect, live } from '@effect/vitest'
import { ClusterMachine } from '@typeonce/effect-machine/cluster'
import { Effect, Option, Predicate } from 'effect'
import { Snowflake } from 'effect/cluster'

import {
  address,
  checkpoint,
  laterRequest,
  openClusterStorage,
  origins,
  progress,
  request,
  statuses,
} from './cluster-storage.fixture.ts'

const thirdRequest = Snowflake.Snowflake('9007199254740997')
const advanced = checkpoint({ path: 'advanced', requestId: laterRequest, revision: 2 })
const completed = checkpoint({ path: 'completed', requestId: thirdRequest, revision: 2 })

live('rejects a skipped first revision without recording the request', () =>
  Effect.gen(function* () {
    const { freshStorage } = yield* openClusterStorage
    const storage = yield* freshStorage
    expect(yield* storage.commit(address(), advanced)).toStrictEqual(ClusterMachine.CommitResult.RevisionConflict())
    expect(yield* storage.loadForRequest(address(), laterRequest)).toStrictEqual({
      checkpoint: Option.none(),
      processed: false,
    })
  }).pipe(Effect.scoped),
)

live('lets only one competing request commit and recognizes its replay before any revision check', () =>
  Effect.gen(function* () {
    const { freshStorage } = yield* openClusterStorage
    const firstWriter = yield* freshStorage
    const secondWriter = yield* freshStorage
    expect(yield* firstWriter.commit(address(), checkpoint())).toStrictEqual(ClusterMachine.CommitResult.Committed())
    const [advanceOutcome, completeOutcome] = yield* Effect.all(
      [firstWriter.commit(address(), advanced), secondWriter.commit(address(), completed)],
      { concurrency: 'unbounded' },
    )
    const advancedWon = Predicate.isTagged(advanceOutcome, 'Committed')
    const winner = advancedWon ? advanced : completed
    const [winnerRequest, lostRequest] = advancedWon ? [laterRequest, thirdRequest] : [thirdRequest, laterRequest]
    expect({
      latest: yield* secondWriter.load(address()),
      loser: yield* secondWriter.loadForRequest(address(), lostRequest),
      outcomes: advancedWon ? [advanceOutcome, completeOutcome] : [completeOutcome, advanceOutcome],
      replay: yield* secondWriter.commit(address(), checkpoint({ requestId: winnerRequest, revision: 5 })),
    }).toStrictEqual({
      latest: Option.some(winner),
      loser: { checkpoint: Option.some(winner), processed: false },
      outcomes: [ClusterMachine.CommitResult.Committed(), ClusterMachine.CommitResult.RevisionConflict()],
      replay: ClusterMachine.CommitResult.Duplicate(),
    })
  }).pipe(Effect.scoped),
)

const waiting: ClusterMachine.Checkpoint = {
  ...checkpoint({ revision: 2 }),
  origin: origins.Timers(),
  status: statuses.Active({
    invocations: {
      ready: {
        child: progress.Child({ entityId: 'child-1' }),
        fetch: progress.Settled(),
        timer: progress.Waiting({ dueAt: 1_800_000_000_000 }),
      },
    },
  }),
}
const failed: ClusterMachine.Checkpoint = {
  ...waiting,
  origin: origins.Invocation({ id: 'timer', path: 'ready' }),
  revision: 3,
  status: statuses.Failed({ failure: 'Example failure' }),
}

live('roundtrips timer and invocation progress without adding request receipts', () =>
  Effect.gen(function* () {
    const { database, freshStorage } = yield* openClusterStorage
    const storage = yield* freshStorage
    const firstRequest = yield* storage.commit(address(), checkpoint())
    const timer = yield* storage.commit(address(), waiting)
    const staleTimer = yield* storage.commit(address(), waiting)
    const loadedTimer = yield* (yield* freshStorage).load(address())
    const invocation = yield* storage.commit(address(), failed)
    const loadedInvocation = yield* (yield* freshStorage).loadForRequest(address(), request)
    expect({ firstRequest, invocation, loadedInvocation, loadedTimer, staleTimer, timer }).toStrictEqual({
      firstRequest: ClusterMachine.CommitResult.Committed(),
      invocation: ClusterMachine.CommitResult.Committed(),
      loadedInvocation: { checkpoint: Option.some(failed), processed: true },
      loadedTimer: Option.some(waiting),
      staleTimer: ClusterMachine.CommitResult.RevisionConflict(),
      timer: ClusterMachine.CommitResult.Committed(),
    })
    expect(
      yield* Effect.promise(async () => database.prepare('SELECT request_id FROM cluster_machine_requests').all()),
    ).toMatchObject({ results: [{ request_id: '9007199254740993' }] })
  }).pipe(Effect.scoped),
)
