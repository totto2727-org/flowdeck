import { Effect } from 'effect'

import type { RunId } from '@/core/feature/workflow/domain/identity'
import { makeRpcResponse } from '@/core/feature/workflow/rpc/boundary'
import { PiSdk } from '@/core/worker/pi/sdk-service'
import { commandAcknowledgement, decodeRunId } from '@/user-land/workflow/run-wire'

import { DevelopmentExecutor } from './feature/development.ts'
import { exposeDevelopmentNative } from './run-native.ts'

export const exposeDevelopmentCommands = Effect.gen(function* () {
  const sdk = yield* PiSdk
  const executor = yield* DevelopmentExecutor
  const respond = yield* makeRpcResponse
  const command = (operation: string, execute: typeof executor.start) => (input: RunId) =>
    decodeRunId(input).pipe(Effect.flatMap(execute), Effect.as(commandAcknowledgement), respond(operation))
  const native = yield* exposeDevelopmentNative(sdk)
  return {
    ...native,
    resume: command('DevelopmentRun.resume', executor.resume),
    start: command('DevelopmentRun.start', executor.start),
  }
})
