import type { StandardQueryV1 } from '@totto2727/reylo'
import { ClusterMachine } from '@typeonce/effect-machine/cluster'
import { Data, Effect, Layer, Option, Predicate } from 'effect'
import { ClusterError } from 'effect/cluster'
import type { EntityAddress, Snowflake } from 'effect/cluster'

import { AlchemyQueryExecutorLive, makeD1Queries } from '@/core/feature/d1/reylo'

import {
  decodeOrigin,
  decodeSnapshot,
  decodeStatus,
  encodeOrigin,
  encodeRequestId,
  encodeSnapshot,
  encodeStatus,
} from './d1-storage-codecs.ts'
import findRequestQuery from './queries/find-request.sql'
import insertRequestQuery from './queries/insert-request.sql'
import loadQuery from './queries/load.sql'
import upsertCheckpointQuery from './queries/upsert-checkpoint.sql'

type AddressParams = Omit<StandardQueryV1.InferArgs<typeof loadQuery>[number], 'requestId'>
type Queries = Effect.Success<typeof makeD1Queries>
type Storage = ClusterMachine.Storage['Service']

class InvalidCommitResult extends Data.TaggedError('InvalidCommitResult')<{
  message: string
}> {}

const oneRow = 1
const noRows = 0

const persist = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ClusterError.PersistenceError, R> =>
  effect.pipe(
    Effect.mapError((cause) => new ClusterError.PersistenceError({ cause })),
    Effect.catchDefect((cause) => Effect.fail(new ClusterError.PersistenceError({ cause }))),
  )

const addressParams = (address: EntityAddress.EntityAddress): AddressParams => ({
  entityId: address.entityId,
  entityType: address.entityType,
  shardGroup: address.shardId.group,
  shardId: address.shardId.id,
})

const makeLoad =
  (run: Queries['run']) => (address: EntityAddress.EntityAddress, requestId: Option.Option<Snowflake.Snowflake>) =>
    persist(
      Effect.gen(function* () {
        const encodedId = yield* Effect.transposeOption(Option.map(requestId, encodeRequestId))
        const row = yield* run(loadQuery, {
          ...addressParams(address),
          requestId: Option.getOrNull(encodedId),
        })
        if (!row) {
          return { checkpoint: Option.none(), processed: false }
        }
        return {
          checkpoint: Option.some({
            definitionId: row.definitionId,
            origin: yield* decodeOrigin(row.originJson),
            revision: row.revision,
            snapshot: yield* decodeSnapshot(row.snapshotJson),
            status: yield* decodeStatus(row.statusJson),
            version: row.version,
          }),
          processed: row.processed,
        }
      }),
    )

const makeCommit =
  ({ batch, prepare }: Pick<Queries, 'batch' | 'prepare'>): Storage['commit'] =>
  (address, checkpoint) =>
    persist(
      Effect.gen(function* () {
        const identity = addressParams(address)
        const requestId = Predicate.isTagged(checkpoint.origin, 'Request')
          ? Option.some(yield* encodeRequestId(checkpoint.origin.requestId))
          : Option.none()
        const writeCheckpoint = yield* prepare(upsertCheckpointQuery, {
          ...identity,
          definitionId: checkpoint.definitionId,
          originJson: yield* encodeOrigin(checkpoint.origin),
          requestId: Option.getOrNull(requestId),
          revision: checkpoint.revision,
          snapshotJson: yield* encodeSnapshot(checkpoint.snapshot),
          statusJson: yield* encodeStatus(checkpoint.status),
          version: checkpoint.version,
        })
        const results = yield* Option.match(requestId, {
          onNone: () => batch([writeCheckpoint]),
          onSome: (id) =>
            Effect.gen(function* () {
              const request = { ...identity, requestId: id }
              const writeRequest = yield* prepare(insertRequestQuery, request)
              const findRequest = yield* prepare(findRequestQuery, request)
              // The receipt's changes() tests the preceding write within this same batch.
              return yield* batch([writeCheckpoint, writeRequest, findRequest])
            }),
        })
        const [written, receipt, existing] = results
        if (written?.meta.changes === oneRow && (Option.isNone(requestId) || receipt?.meta.changes === oneRow)) {
          return ClusterMachine.CommitResult.Committed()
        }
        if (written?.meta.changes === noRows) {
          return existing?.results.length === oneRow
            ? ClusterMachine.CommitResult.Duplicate()
            : ClusterMachine.CommitResult.RevisionConflict()
        }
        return yield* new InvalidCommitResult({
          message: 'D1 returned inconsistent checkpoint and receipt change counts',
        })
      }),
    )

/**
 * Persists checkpoints and request deduplication only. Its independent D1 batch
 * does not join MessageStorage transactions or atomically persist emissions.
 * Use with non-emitting machines and without an enqueue handler.
 */
export const D1ClusterMachineStorage = Layer.effect(
  ClusterMachine.Storage,
  Effect.gen(function* () {
    const { batch, prepare, run } = yield* makeD1Queries
    const load = makeLoad(run)
    return ClusterMachine.Storage.of({
      commit: makeCommit({ batch, prepare }),
      load: (address) => Effect.map(load(address, Option.none()), ({ checkpoint }) => checkpoint),
      loadForRequest: (address, requestId) => load(address, Option.some(requestId)),
    })
  }),
).pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- The D1 storage layer selects the Alchemy executor, leaving the host to supply its D1 client.
  Layer.provide(AlchemyQueryExecutorLive),
)
