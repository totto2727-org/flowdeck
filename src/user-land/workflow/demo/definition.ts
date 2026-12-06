import { Worker } from '@alchemy.run/cloudflare/Workers'

import type { WireWorkflowExecutor } from '@/core/feature/workflow/rpc/contract'

/** Lightweight identity shared by infrastructure and statically bound callers. */
export class DemoWorkflow extends Worker<DemoWorkflow, WireWorkflowExecutor>()('DemoWorkflow') {}
