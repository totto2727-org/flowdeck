import { Array, Option } from 'effect'

import type { RunId, WorkflowId } from '@/core/feature/workflow/domain/identity'

export const startRunPath = '/runs/start'

export const resumeRunPath = (runId: RunId): string => `/runs/${encodeURIComponent(runId)}/resume`

export const dashboardPath = (
  workflowId: Option.Option<WorkflowId>,
  runId: Option.Option<RunId> = Option.none(),
): string => {
  const filters = Array.getSomes([
    Option.map(workflowId, (id) => `workflowId=${encodeURIComponent(id)}`),
    Option.map(runId, (id) => `runId=${encodeURIComponent(id)}`),
  ])
  return Array.isReadonlyArrayNonEmpty(filters) ? `/?${Array.join(filters, '&')}` : '/'
}
