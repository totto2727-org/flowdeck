import { makeRpcStub, WorkerEnvironment } from '@alchemy.run/cloudflare/Workers'
import { Context, Effect, Layer } from 'effect'

import { rpcCall, rpcCommandResult } from '@/core/feature/workflow/rpc/contract'
import type { WireWorkflowExecutor } from '@/core/feature/workflow/rpc/contract'
import { DemoWorkflow } from '@/user-land/workflow/demo/definition'
import { DevelopmentWorkflow } from '@/user-land/workflow/development/definition'

import { DevelopmentWorkflowBinding, WorkflowBinding } from './workflow-binding.ts'

export const workflowEnvironment = Effect.gen(function* () {
  return { DEMO: yield* DemoWorkflow, DEVELOPMENT: yield* DevelopmentWorkflow }
})

export const WorkflowBindingsLive = Layer.effectContext(
  Effect.gen(function* () {
    const environment = yield* WorkerEnvironment
    const demoRpc = makeRpcStub<WireWorkflowExecutor>(environment['DEMO'])
    const developmentRpc = makeRpcStub<WireWorkflowExecutor>(environment['DEVELOPMENT'])
    const demo: WorkflowBinding['Service'] = {
      resume: (runId) =>
        demoRpc
          .resume(runId)
          .pipe(rpcCall('DemoWorkflow.resume'), Effect.flatMap(rpcCommandResult('DemoWorkflow.resume'))),
      start: (runId) =>
        demoRpc
          .start(runId)
          .pipe(rpcCall('DemoWorkflow.start'), Effect.flatMap(rpcCommandResult('DemoWorkflow.start'))),
    }
    const development: DevelopmentWorkflowBinding['Service'] = {
      resume: (runId) =>
        developmentRpc
          .resume(runId)
          .pipe(rpcCall('DevelopmentWorkflow.resume'), Effect.flatMap(rpcCommandResult('DevelopmentWorkflow.resume'))),
      start: (runId) =>
        developmentRpc
          .start(runId)
          .pipe(rpcCall('DevelopmentWorkflow.start'), Effect.flatMap(rpcCommandResult('DevelopmentWorkflow.start'))),
    }
    return Context.make(WorkflowBinding, demo).pipe(Context.add(DevelopmentWorkflowBinding, development))
  }),
)
