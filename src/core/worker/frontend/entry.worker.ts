import { makeWorkerBridge } from '@alchemy.run/cloudflare/Bridge'
import { env, WorkerEntrypoint } from 'cloudflare:workers'
import { Result, Schema } from 'effect'

import entrypoint from './worker.ts'

const StackEnvironment = Schema.Struct({
  ALCHEMY_STACK_NAME: Schema.NonEmptyString,
  ALCHEMY_STAGE: Schema.NonEmptyString,
})
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Alchemy supplies these standard native bindings at runtime.
const stack = Result.getOrThrow(Schema.decodeUnknownResult(StackEnvironment)(env))

// oxlint-disable-next-line import/no-default-export -- Cloudflare invokes the bridge's default Worker entrypoint.
export default makeWorkerBridge(WorkerEntrypoint, {
  entrypoint,
  stack: { name: stack.ALCHEMY_STACK_NAME, stage: stack.ALCHEMY_STAGE },
})
