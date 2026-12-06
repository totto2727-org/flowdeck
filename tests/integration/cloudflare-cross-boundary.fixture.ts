import { Array, Effect, Function, Option } from 'effect'

import { createRun } from '@/bridge/workflow/core/feature/workflow'
import type { RunId } from '@/core/feature/workflow/domain/identity'
import { graphToShapes } from '@/core/feature/workflow/domain/projection'
import { EventRange } from '@/core/feature/workflow/services/store'
import { authorizeAccess } from '@/core/worker/frontend/access-auth'
import { demoGraph, resumeRun, startRun } from '@/user-land/workflow/demo/feature/demo'
import { demoVersion1 } from '@/user-land/workflow/demo/feature/input'

import { disconnectedRegistry, withRegistry } from './d1-rpc-recovery.fixture.ts'
import type { d1Fixture } from './d1-workflows.fixture.ts'

export { d1Fixture } from './d1-workflows.fixture.ts'
export { ExternalError, InvalidOperation } from '@/core/feature/workflow/domain/errors'

const expectedAudience = { aud: 'flowdeck-cross-boundary-aud' }
const graph = demoGraph(demoVersion1)

export type CrossBoundaryFixture = Effect.Success<typeof d1Fixture>

export const denyUnauthorizedAccess = authorizeAccess(expectedAudience, Effect.sync(Function.constUndefined))

export const createLostDispatchRun = Effect.fn('flowdeck.test.createLostDispatchRun')(function* (
  fixture: CrossBoundaryFixture,
) {
  const registry = yield* disconnectedRegistry('start')
  return yield* withRegistry(createRun({ version: demoVersion1, workflowId: 'demo' }), fixture.store, registry)
})

export const startDemoRun = Effect.fn('flowdeck.test.startDemoRun')(function* (
  fixture: CrossBoundaryFixture,
  id: RunId,
) {
  return yield* fixture.provideTestServices(startRun(id))
})

export const resumeDemoRun = Effect.fn('flowdeck.test.resumeDemoRun')(function* (
  fixture: CrossBoundaryFixture,
  id: RunId,
) {
  return yield* fixture.provideTestServices(resumeRun(id))
})

export const observeRunAndShapes = Effect.fn('flowdeck.test.observeRunAndShapes')(function* (
  fixture: CrossBoundaryFixture,
  runId: Option.Option<RunId>,
) {
  const runs = yield* fixture.store.listRuns
  const activeRun = Option.flatMap(runId, (id) => Array.findFirst(runs, (run) => run.runId === id))
  const events = Option.isSome(activeRun) ? yield* fixture.store.getEvents(activeRun.value.runId, EventRange.All()) : []
  return { activeRun, shapes: graphToShapes(graph, events) }
})
