import { QueryDatabaseBinding } from '@alchemy.run/cloudflare/D1'
import { DurableObject } from '@alchemy.run/cloudflare/Workers'
import { Effect } from 'effect'

import type { RunId } from '@/core/feature/workflow/domain/identity'
import { makeRpcResponse } from '@/core/feature/workflow/rpc/boundary'
import type { WireWorkflowExecutor } from '@/core/feature/workflow/rpc/contract'
import { commandAcknowledgement, decodeRunId } from '@/user-land/workflow/run-wire'

import { DemoExecutor } from './feature/demo.ts'
import { makeDemoRunRuntime } from './run-runtime.ts'

const commands = Effect.gen(function* () {
  const executor = yield* DemoExecutor
  const respond = yield* makeRpcResponse
  return {
    resume: (runId: RunId) =>
      decodeRunId(runId).pipe(
        Effect.flatMap(executor.resume),
        Effect.as(commandAcknowledgement),
        respond('FlowdeckRun.resume'),
      ),
    start: (runId: RunId) =>
      decodeRunId(runId).pipe(
        Effect.flatMap(executor.start),
        Effect.as(commandAcknowledgement),
        respond('FlowdeckRun.start'),
      ),
  } satisfies WireWorkflowExecutor
})

// Alchemy discovers the static D1 binding while constructing the resource.
// The complete layer starts once per durable object activation.
const activate = Effect.gen(function* () {
  const runtime = yield* makeDemoRunRuntime
  // oxlint-disable-next-line rules/no-effect-provide -- Register the Demo RPC callbacks with services acquired for this Durable Object activation.
  return commands.pipe(Effect.provide(runtime))
}).pipe(
  // oxlint-disable-next-line rules/no-effect-provide -- The Demo Durable Object's Alchemy constructor registers its D1 binding.
  Effect.provide(QueryDatabaseBinding),
)

// Each logical run name resolves to one object. Checkpoints live in D1.
export class FlowdeckRun extends DurableObject<FlowdeckRun>()('FlowdeckRun', activate) {}
