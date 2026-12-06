import { Data, Schema } from 'effect'

import { NodeId, RunId, WorkflowId } from '@/core/feature/workflow/domain/identity'
import { RunDetailView, RunView, WorkflowView } from '@/core/worker/frontend/feature/view-model'

// oxlint-disable-next-line eslint/no-redeclare -- The exported schema value and its type share this public name.
export const DashboardSearch = Schema.Struct({
  node: Schema.optionalKey(NodeId),
  nodeOnly: Schema.optionalKey(Schema.Literal('1')),
  runId: Schema.optionalKey(RunId),
  workflowId: Schema.optionalKey(WorkflowId),
})
export type DashboardSearch = typeof DashboardSearch.Type

// oxlint-disable-next-line rules/no-empty-object -- Effect Schema requires fields for the payload-less Overview case of the dashboard selection.
export const Overview = Schema.TaggedStruct('Overview', {})
export const overview = Data.taggedEnum<typeof Overview.Type>().Overview()
export const SelectedRun = Schema.TaggedStruct('Run', { detail: RunDetailView })
const DashboardSelection = Schema.Union([Overview, SelectedRun])

// oxlint-disable-next-line eslint/no-redeclare -- The exported schema value and its type share this public name.
export const DashboardViewProps = Schema.Struct({
  nodeId: Schema.optionalKey(Schema.toEncoded(NodeId)),
  nodeOnly: Schema.Boolean,
  runs: Schema.Array(RunView),
  selection: DashboardSelection,
  workflowId: Schema.optionalKey(Schema.toEncoded(WorkflowId)),
  workflows: Schema.Array(WorkflowView),
})
export type DashboardViewProps = typeof DashboardViewProps.Type
