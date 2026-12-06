import { Worker } from '@alchemy.run/cloudflare/Workers'

import type { WireWorkflowService } from '@/core/feature/workflow/rpc/contract'

export class Workflow extends Worker<Workflow, WireWorkflowService>()('Workflow') {}
