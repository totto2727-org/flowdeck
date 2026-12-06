import { describe, expect, live } from '@effect/vitest'
import { Effect, Predicate } from 'effect'

import {
  approvalCheckpoints,
  completionCheckpoints,
  firstCheckpoints,
  implementations,
  recordedCheckpoints,
  restoredInvokes,
  restoreThroughCompletion,
  resumeCommittedInvoke,
  resumedCheckpoints,
  startUntilApproval,
} from './node-execution.fixture.ts'

const wasCompleted = Predicate.isTagged('completed')

describe('demo native invoke restoration', () => {
  live.each(restoredInvokes)('retains the committed $phase execution identity after restoration: $draft', (restore) =>
    Effect.gen(function* () {
      const { events, result } = yield* resumeCommittedInvoke(restore)
      expect(events).toContainEqual({
        attempt: 1,
        executionId: restore.executionId,
        nodeId: restore.phase,
        // oxlint-disable-next-line rules/no-empty-object -- The committed node-start event has no payload fields; assert the exact replay contract.
        payload: {},
        type: 'node.started',
      })
      expect(result).toMatchObject(restore.expected)
      expect(wasCompleted(result)).toBe(restore.next === 'completed')
    }),
  )
})

const observeNativeReplacement = Effect.fn('flowdeck.test.observeDemoRuntimeReplacement')(function* (
  implementation: (typeof implementations)[number],
) {
  const record = yield* recordedCheckpoints
  const replaceRuntime = Effect.gen(function* () {
    const waiting = yield* Effect.scoped(startUntilApproval(implementation))
    const initialEvents = yield* record.events
    const resumed = yield* Effect.scoped(restoreThroughCompletion(implementation, waiting, record))
    return { initialEvents, recorded: yield* record.events, resumed, waiting }
  })
  // oxlint-disable-next-line rules/no-effect-provide -- Native start and restore own separate execution scopes while both write to this scenario's checkpoint journal.
  return yield* Effect.provide(replaceRuntime, record.services)
})

describe('demo approval and native runtime replacement', () => {
  live.each(implementations)(
    'waits for approval and preserves execution identities after replacement: $draft',
    (implementation) =>
      Effect.gen(function* () {
        const { initialEvents, recorded, resumed, waiting } = yield* observeNativeReplacement(implementation)
        expect({
          atApproval: resumed.atApproval,
          completed: wasCompleted(resumed.result),
          draft: waiting.data.prepared,
        }).toStrictEqual({ atApproval: true, completed: true, draft: implementation.draft })
        expect({ before: initialEvents, resumed: resumed.beforeResume }).toStrictEqual({
          before: firstCheckpoints(waiting.data),
          resumed: firstCheckpoints(waiting.data),
        })
        expect(waiting.boundary).toStrictEqual(approvalCheckpoints(waiting.data))
        expect(resumed.result).toMatchObject({
          approvalExecutionId: waiting.data.approvalExecutionId,
          prepareExecutionId: waiting.data.prepareExecutionId,
          prepared: waiting.data.prepared,
          result: `published:${implementation.draft}`,
        })
        expect({ recorded, sent: resumed.final }).toStrictEqual({
          recorded: resumedCheckpoints(waiting.data, resumed.result),
          sent: completionCheckpoints(resumed.result),
        })
      }),
  )
})
