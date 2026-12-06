import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Array, Config, Data, Effect, FileSystem, Option, Predicate, Schema } from 'effect'
import type { Scope } from 'effect'
import { Miniflare } from 'miniflare'
import { build } from 'vite-plus'

import type { LeaseObserver } from './fixtures/workspace-lease-worker.ts'

const interfaceDate = '2026-07-30'
const testName = 'workspace-lease'
const keepAliveMs = 21_600_000
const nextDeliveryMs = 18_000_000
const witnesses = [
  'CompletedRemainsUp',
  'FailedRenews',
  'InvalidState',
  'NoActiveRun',
  'StoppedRemainsDown',
  'WaitingRenewsLate',
]
const terminal = Schema.Struct({
  container: Schema.Literals(['Up', 'Down']),
  delivery: Schema.Literals(['OnTime', 'Delayed', 'Repeated']),
  durable: Schema.Literals(['Absent', 'Malformed', 'Pending', 'Running', 'Waiting', 'Failed', 'Completed']),
  nextJob: Schema.Literals(['Unscheduled', 'AfterCurrentTick']),
  outcome: Schema.Literals(['Invalid', 'NoReschedule', 'Renewed']),
  renewal: Schema.Boolean,
  started: Schema.Literal(false),
})
const step = Schema.Struct({ state: Schema.Unknown })
const traceSchema = Schema.Struct({ witness: Schema.Array(step) })
const report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, traceSchema),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('WorkspaceLease'),
})
const observation = Schema.Struct({
  after: Schema.Number,
  before: Schema.Number,
  renewals: Schema.Array(Schema.Number),
  rescheduleAt: Schema.optional(Schema.Number),
})
const invalidObservation = Schema.Struct({ invalid: Schema.Literal(true), renewals: Schema.Array(Schema.Number) })
const decodeReport = Schema.decodeEffect(Schema.fromJsonString(report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- A compiler witness contains multiple state variants; the last step is verified here.
const decodeTerminal = Schema.decodeUnknownEffect(terminal)
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The observation crossed the real RPC wire as an unknown value.
const decodeObservation = Schema.decodeUnknownEffect(observation)

// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The observation crossed the real RPC wire as an unknown value.
const decodeInvalid = Schema.decodeUnknownEffect(invalidObservation)

type LeaseBinding = Pick<LeaseObserver, 'observe'>
type LeaseNamespace = Readonly<{ getByName: (name: string) => LeaseBinding }>
const MissingBundle = Data.TaggedError('MissingBundle')<{ message: string }>

type WorkerModule = Readonly<{ contents: string; path: string; type: 'ESModule' }>

const compile = async (): Promise<WorkerModule[]> => {
  const bundled = await build({
    build: {
      lib: { entry: `${import.meta.dirname}/fixtures/workspace-lease-worker.ts`, formats: ['es'] },
      rolldownOptions: { external: (id) => id.startsWith('cloudflare:') || id.startsWith('node:') },
      target: 'esnext',
      write: false,
    },
    configFile: false,
    logLevel: 'silent',
    resolve: { tsconfigPaths: true },
  })
  const output = Array.isArray(bundled) ? Option.getOrUndefined(Array.head(bundled)) : bundled
  if (Predicate.isNullish(output) || !('output' in output)) {
    throw new MissingBundle({ message: 'Vite did not produce a workerd bundle' })
  }
  const chunks = Array.filter(output.output, (entry) => entry.type === 'chunk')
  const root = Option.getOrThrow(Array.findFirst(chunks, (entry) => entry.isEntry))
  const order = Array.prepend(
    Array.filter(chunks, (entry) => entry !== root),
    root,
  )
  return Array.map(order, (entry) => ({ contents: entry.code, path: entry.fileName, type: 'ESModule' as const }))
}

const open = (modules: WorkerModule[]): Effect.Effect<Miniflare, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(
      () =>
        new Miniflare({
          compatibilityDate: interfaceDate,
          compatibilityFlags: ['nodejs_compat'],
          durableObjects: { LEASE: { className: 'LeaseObserver', useSQLite: true } },
          modules,
        }),
    ),
    (worker) => Effect.promise(async () => worker.dispose()),
  )

const assertTime = (value: typeof observation.Type, expected: typeof terminal.Type): void => {
  expect(value.renewals).toStrictEqual(expected.renewal ? [keepAliveMs] : [])
  if (expected.nextJob === 'AfterCurrentTick') {
    expect(value.rescheduleAt).toBeGreaterThanOrEqual(value.before + nextDeliveryMs)
    expect(value.rescheduleAt).toBeLessThanOrEqual(value.after + nextDeliveryMs)
  } else {
    expect(value.rescheduleAt).toBeUndefined()
  }
}

const read = Effect.fn('flowdeck.test.compareRenewal')(function* (stub: LeaseBinding, expected: typeof terminal.Type) {
  const request = { active: expected.durable, running: expected.container === 'Up' }
  const actual = yield* Effect.promise(async () => stub.observe(request))
  if (expected.outcome === 'Invalid') {
    const value = yield* decodeInvalid(actual)
    expect(value.renewals).toStrictEqual([])
    return
  }
  const value = yield* decodeObservation(actual)
  assertTime(value, expected)
})

const compare = Effect.fn('flowdeck.test.replayLeaseWitness')(function* (
  current: LeaseNamespace,
  name: string,
  sample: typeof traceSchema.Type,
) {
  const final = Option.getOrThrow(Array.last(sample.witness))
  const expected = yield* decodeTerminal(final.state)
  const stub = current.getByName(name)
  yield* read(stub, expected)
  if (expected.delivery === 'Repeated') {
    yield* read(stub, expected)
  }
})

layer(NodeFileSystem.layer)(testName, (it) => {
  it.effect('compares all named outcomes with real lease code and no external services', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_LEASE_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const text = yield* fs.readFileString(path)
      const value = yield* decodeReport(text)
      expect(Object.keys(value.reachables).toSorted()).toStrictEqual(witnesses)
      const modules = yield* Effect.promise(compile)
      const host = yield* open(modules)
      const binding = yield* Effect.promise(async () => host.getDurableObjectNamespace('LEASE'))
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Miniflare's namespace does not reflect Worker class declarations; the fixture owns this class binding.
      const current = binding as unknown as LeaseNamespace
      yield* Effect.forEach(Object.entries(value.reachables), ([name, sample]) => compare(current, name, sample), {
        discard: true,
      })
    }),
  )
})
