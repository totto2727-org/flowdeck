import { fromDurableObjectState, DurableObjectState } from '@alchemy.run/cloudflare/Workers/DurableObjectState'
import { makeWorkerRuntimeContext } from '@alchemy.run/cloudflare/Workers/WorkerRuntimeContext'
import { RuntimeContext } from 'alchemy/RuntimeContext'
import { DurableObject } from 'cloudflare:workers'
import { Clock, Data, Effect, Layer, Predicate, Result, Schema } from 'effect'

import { Store } from '@/core/feature/workflow/services/store'
import type { ContainerHost } from '@/core/worker/pi/feature/container-host'
import { makeContainerLease } from '@/core/worker/pi/feature/container-lease'

// oxlint-disable-next-line import/no-relative-parent-imports -- Reuse the integration fixture for a valid run instead of inventing a second domain object.
import { defaultRunId, newRun } from '../integration/d1-workflow-data.fixture.ts'

const ScenarioSchema = Schema.Struct({
  active: Schema.Literals(['Absent', 'Malformed', 'Pending', 'Running', 'Waiting', 'Failed', 'Completed']),
  running: Schema.Boolean,
})
type Scenario = typeof ScenarioSchema.Type
const key = 'active-run-id'
const invalidStoredId = 'not-a-run-id'
const UnexpectedStart = Data.TaggedError('UnexpectedStart')<{ message: string }>
const ChangedLeaseState = Data.TaggedError('ChangedLeaseState')<{ message: string }>
const unexpectedWrite = Effect.die('Lease unexpectedly invoked a workflow mutation or unrelated Store operation')
const runtime = makeWorkerRuntimeContext('WorkspaceLeaseObserver')

const status = {
  Completed: 'completed',
  Failed: 'failed',
  Pending: 'pending',
  Running: 'running',
  Waiting: 'waiting',
} as const

const makeStore = (active: Scenario['active']): Store['Service'] =>
  Store.of({
    commit: () => unexpectedWrite,
    create: () => unexpectedWrite,
    getEvents: () => unexpectedWrite,
    getGraph: () => unexpectedWrite,
    getRun: (id) =>
      id === defaultRunId && active !== 'Absent' && active !== 'Malformed'
        ? Effect.map(newRun(id), (run) => ({ ...run, status: status[active] }))
        : Effect.die('Invalid lease state unexpectedly read the Store'),
    listRuns: unexpectedWrite,
  })

const observeContainer = (running: boolean): { host: ContainerHost; renewals: number[] } => {
  const renewals: number[] = []
  const container = {
    setInactivityTimeout: (duration: number): void => {
      renewals.push(duration)
    },
    start: (): never => {
      throw new UnexpectedStart({ message: 'Lease attempted to start the synthetic Container' })
    },
    status: (): { running: boolean } => ({ running }),
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The real lease gets only status/timeout from this synthetic Container edge; all other native methods remain absent.
  const host = { getWorkspaceContainer: () => container } as unknown as ContainerHost
  return { host, renewals }
}

const boundary = Effect.fn('flowdeck.test.observeWorkspaceLease')(function* (scenario: Scenario) {
  const { host, renewals } = observeContainer(scenario.running)
  const lease = yield* makeContainerLease
  const before = yield* Clock.currentTimeMillis
  const result = yield* Effect.tryPromise({
    catch: (cause) => cause,
    try: async () => lease.renew(host),
  }).pipe(Effect.result)
  if (Result.isFailure(result)) {
    if (!Schema.isSchemaError(result.failure)) {
      return yield* Effect.die(result.failure)
    }
    return { invalid: true, renewals }
  }
  const after = yield* Clock.currentTimeMillis
  return { after, before, renewals, ...(Predicate.isNullish(result.success) ? undefined : result.success) }
})

const confirmRetained = (retained: unknown, original: unknown): void => {
  if (retained !== original) {
    throw new ChangedLeaseState({ message: 'Lease changed the durable active run ID' })
  }
}

export class LeaseObserver extends DurableObject {
  public async observe(scenario: Scenario): Promise<unknown> {
    const { storage } = this.ctx
    const seeded = scenario.active === 'Malformed' ? invalidStoredId : defaultRunId
    const original = scenario.active === 'Absent' ? undefined : seeded
    await (Predicate.isNullish(original) ? storage.delete(key) : storage.put(key, original))
    const services = Layer.mergeAll(
      Layer.succeed(DurableObjectState, fromDurableObjectState(this.ctx)),
      Layer.succeed(Store, makeStore(scenario.active)),
      Layer.succeed(RuntimeContext, runtime),
    )
    // oxlint-disable-next-line rules/no-effect-provide -- The Workerd test entrypoint supplies actual DO storage and a controlled host boundary.
    const run = boundary(scenario).pipe(Effect.provide(services))
    // oxlint-disable-next-line rules/no-effect-runtime-run -- A native Durable Object RPC method returns a Promise.
    const result = await Effect.runPromise(run)
    const retained = await storage.get(key)
    confirmRetained(retained, original)
    return result
  }
}
