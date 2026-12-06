import { NodeServices } from '@effect/platform-node'
import { live } from '@effect/vitest'
import { Config, Effect, FileSystem, Record, Schema } from 'effect'

import { publicAdmissionObserver } from './public-admission-observer.fixture.ts'
import { publicRunObserver } from './public-run-observer.fixture.ts'

// Decode stimuli only. The native driver never reads the oracle's expected states or responses.
const EdgeInput = Schema.Literals([
  'Asset',
  'BadMedia',
  'BadResumeId',
  'CrossSite',
  'DuplicateVersion',
  'IndexHtml',
  'InvalidSelection',
  'OriginMissing',
  'OriginWrong',
  'Overview',
  'Selected',
  'TooManyBytes',
  'ValidResume',
  'ValidStart',
])
const CaseInput = Schema.Literals([
  'BrowserOriginPost',
  'Catalog',
  'DemoV1',
  'DemoV2',
  'Detail',
  'Development',
  'FailCreate',
  'FinishImplementation',
  'FinishVerification',
  'ForgetReceipt',
  'InvalidCreateInput',
  'ListRuns',
  'LoseStart',
  'MalformedRunId',
  'Poll',
  'Resume',
  'UnregisteredWorkflow',
])
const admission = Schema.Struct({
  input: EdgeInput,
  who: Schema.Literals(['Admitted', 'Anonymous', 'WrongAudience', 'Unconfigured']),
})
const stepSchema = Schema.Array(Schema.Struct({ op: CaseInput }))
const casesFile = Schema.Struct({
  admissions: Schema.Array(admission),
  scenarios: Schema.Record(Schema.String, stepSchema),
})
const readCases = Schema.decodeEffect(Schema.fromJsonString(casesFile))

live('records responses and committed checkpoints for the portable public contract cases', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const input = yield* Config.NonEmptyString('FLOWDECK_PUBLIC_CASES')
    const output = yield* Config.NonEmptyString('FLOWDECK_PUBLIC_OBSERVATIONS')
    const cases = yield* fs.readFileString(input).pipe(Effect.flatMap(readCases))
    const admissions = yield* Effect.scoped(
      Effect.gen(function* () {
        const observe = yield* publicAdmissionObserver
        return yield* Effect.forEach(cases.admissions, observe)
      }),
    )
    const scenarios = yield* Effect.forEach(Record.toEntries(cases.scenarios), ([name, steps]) =>
      Effect.scoped(
        Effect.gen(function* () {
          const observe = yield* publicRunObserver
          return { name, steps: yield* Effect.forEach(steps, ({ op }) => observe(op)) }
        }),
      ),
    )
    yield* fs.writeFileString(output, JSON.stringify({ admissions, scenarios }))
  }).pipe(Effect.provide(NodeServices.layer)),
)
