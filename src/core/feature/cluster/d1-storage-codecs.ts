import type { Machine } from '@typeonce/effect-machine'
import type { ClusterMachine } from '@typeonce/effect-machine/cluster'
import { Schema } from 'effect'
import { Snowflake } from 'effect/cluster'

const snapshotVersion = 2
const ActiveState = Schema.Struct({ path: Schema.String, value: Schema.optionalKey(Schema.Json) })
const CompletedState = Schema.Struct({ output: Schema.optionalKey(Schema.Json), path: Schema.String })
const HistoryState = Schema.Struct({
  active: Schema.Array(Schema.String),
  mode: Schema.Literals(['shallow', 'deep']),
  values: Schema.Record(Schema.String, Schema.Json),
})
const History = Schema.Record(Schema.String, HistoryState)

// Validate the public persistence envelope before restoring machine state.
const Snapshot = Schema.TaggedStruct('MachineSnapshot', {
  active: Schema.Array(ActiveState),
  completed: Schema.optionalKey(Schema.Array(CompletedState)),
  history: Schema.optionalKey(History),
  version: Schema.Literal(snapshotVersion),
}) satisfies Schema.Codec<Machine.Machine.EncodedSnapshot>

const SnapshotJson = Schema.fromJsonString(Snapshot)
export const encodeSnapshot = Schema.encodeEffect(SnapshotJson)
export const decodeSnapshot = Schema.decodeEffect(SnapshotJson)

const Origin = Schema.Union([
  Schema.TaggedStruct('Request', { requestId: Snowflake.SnowflakeFromString }),
  Schema.TaggedStruct('Invocation', { id: Schema.String, path: Schema.String }),
  // oxlint-disable-next-line rules/no-empty-object -- The ClusterMachine Timers wire tag carries no fields; TaggedStruct requires a fields descriptor.
  Schema.TaggedStruct('Timers', {}),
]) satisfies Schema.Codec<ClusterMachine.Checkpoint.Origin, unknown>
const Progress = Schema.Union([
  // oxlint-disable-next-line rules/no-empty-object -- The ClusterMachine Settled wire tag carries no fields; TaggedStruct requires a fields descriptor.
  Schema.TaggedStruct('Settled', {}),
  Schema.TaggedStruct('Waiting', { dueAt: Schema.Int }),
  Schema.TaggedStruct('Child', { entityId: Schema.String }),
])
const Invocations = Schema.Record(Schema.String, Schema.Record(Schema.String, Progress))
const Status = Schema.Union([
  Schema.TaggedStruct('Active', { invocations: Invocations }),
  Schema.TaggedStruct('Failed', { failure: Schema.String }),
  // oxlint-disable-next-line rules/no-empty-object -- The ClusterMachine Stopped wire tag carries no fields; TaggedStruct requires a fields descriptor.
  Schema.TaggedStruct('Stopped', {}),
]) satisfies Schema.Codec<ClusterMachine.Checkpoint.Status>

const OriginJson = Schema.fromJsonString(Origin)
export const encodeOrigin = Schema.encodeEffect(OriginJson)
export const decodeOrigin = Schema.decodeEffect(OriginJson)
const StatusJson = Schema.fromJsonString(Status)
export const encodeStatus = Schema.encodeEffect(StatusJson)
export const decodeStatus = Schema.decodeEffect(StatusJson)

export const encodeRequestId = Schema.encodeEffect(Snowflake.SnowflakeFromString)
