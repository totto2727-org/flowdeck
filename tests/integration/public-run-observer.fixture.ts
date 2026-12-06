import { Array, Effect, MutableRef } from 'effect'

import { ExternalError } from '@/core/feature/workflow/domain/errors'
import type { StoreService } from '@/core/feature/workflow/services/store'

import { openApi } from './d1-workflow-http.fixture.ts'
import { d1Fixture } from './d1-workflows.fixture.ts'
import { makePiHarness } from './development-pi.fixture.ts'
import { observedRegistry } from './public-run-bindings.fixture.ts'

const missing = 'run_00000000-0000-4000-8000-000000000099'
const path = '/api/runs'
const resume = { method: 'POST' }
const demoOne = { version: '1.0.0', workflowId: 'demo' }
const development = {
  repository: 'https://github.com/example/project',
  task: 'Check this repository.',
  version: '1.0.0',
  workflowId: 'jcode-development',
}
type Wire = Readonly<{ body: string; status: number }>
const capture = (response: Response): Effect.Effect<Wire> =>
  Effect.promise(async () => ({ body: await response.text(), status: response.status }))

// Observe the public read API after the real D1 operation, before returning its ACK to the caller.
// Each command opens a fresh Store over the same database. Pi receipts, initial-save rejection and lost dispatch are controlled outcomes.
const ports = Effect.gen(function* () {
  const fixture = yield* d1Fixture
  const reads = yield* openApi(fixture)
  const { runId, lost, writes, failCreate, trace } = {
    failCreate: MutableRef.make(false),
    lost: MutableRef.make(false),
    runId: MutableRef.make<string>(missing),
    trace: MutableRef.make<Readonly<string[]>>([]),
    writes: MutableRef.make<Readonly<Wire[]>>([]),
  }
  const record = (label: string): void => {
    MutableRef.update(trace, Array.append(label))
  }
  const observe = (id: string): Effect.Effect<Wire> =>
    reads.request(`${path}/${id}`).pipe(
      Effect.flatMap(capture),
      Effect.tap((wire) =>
        Effect.sync(() => {
          record(`saved ${id}`)
          MutableRef.set(runId, id)
          MutableRef.update(writes, Array.append(wire))
        }),
      ),
    )
  const instrument = (store: StoreService): StoreService => ({
    ...store,
    commit: (input) => store.commit(input).pipe(Effect.tap(() => observe(input.runId))),
    create: (run, graph, name) =>
      MutableRef.getAndSet(failCreate, false)
        ? Effect.fail(new ExternalError({ cause: 'rejected create batch', kind: 'storage', operation: 'create' }))
        : store.create(run, graph, name).pipe(Effect.tap(() => observe(run.runId))),
  })
  const pi = makePiHarness(fixture.store)
  fixture.store = instrument(fixture.store)
  const api = yield* observedRegistry(Effect.map(fixture.freshStore, instrument), pi.sandbox(), { lost, record }).pipe(
    Effect.flatMap((registry) => openApi(fixture, registry)),
  )
  return { api, failCreate, lost, pi, reads, runId, trace, writes }
})
export const publicRunObserver = Effect.gen(function* () {
  const { api, failCreate, reads, runId, trace, writes, pi, lost } = yield* ports
  const detail = (): string => `${path}/${MutableRef.get(runId)}`
  const resumeRequest = (): Effect.Effect<Response> => api.request(`${detail()}/resume`, resume)
  const requests = {
    BrowserOriginPost: () =>
      api.request(path, { ...resume, body: 'malformed', headers: { origin: 'https://flowdeck.example' } }),
    Catalog: () => api.request('/api/workflows'),
    DemoV1: () => api.post(path, demoOne),
    DemoV2: () => api.post(path, { ...demoOne, version: '2.0.0' }),
    Detail: () => api.request(detail()),
    Development: () => api.post(path, development),
    FailCreate: () => Effect.sync(() => MutableRef.set(failCreate, true)).pipe(Effect.andThen(api.post(path, demoOne))),
    FinishImplementation: () =>
      Effect.sync(() => {
        pi.finishTurn('implement')
      }).pipe(Effect.andThen(resumeRequest)),
    FinishVerification: () =>
      Effect.sync(() => {
        pi.finishTurn('verify')
      }).pipe(Effect.andThen(resumeRequest)),
    ForgetReceipt: () => Effect.sync(pi.clearReceipts).pipe(Effect.andThen(resumeRequest)),
    InvalidCreateInput: () => api.post(path, { ...demoOne, extra: true }),
    ListRuns: () => api.request(path),
    LoseStart: () => Effect.sync(() => MutableRef.set(lost, true)).pipe(Effect.andThen(api.post(path, demoOne))),
    MalformedRunId: () => api.request(`${path}/not-a-run`),
    Poll: resumeRequest,
    Resume: resumeRequest,
    UnregisteredWorkflow: () => api.post(path, { ...demoOne, workflowId: 'unregistered' }),
  }
  return (op: keyof typeof requests) =>
    Effect.gen(function* () {
      MutableRef.set(writes, [])
      MutableRef.set(trace, [])
      const response = yield* requests[op]().pipe(Effect.flatMap(capture))
      const list = yield* reads.request(path).pipe(Effect.flatMap(capture))
      const readback = yield* reads.request(detail()).pipe(Effect.flatMap(capture))
      return {
        list,
        op,
        readback,
        response,
        submissions: pi.read().submissions.length,
        trace: MutableRef.get(trace),
        writes: MutableRef.get(writes),
      }
    })
})
