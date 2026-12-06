import { CloudflareEnvironment, Providers } from '@alchemy.run/cloudflare'
import { NodeFileSystem } from '@effect/platform-node'
import { expect, layer } from '@effect/vitest'
import { Stack } from 'alchemy'
import { collection } from 'alchemy/Provider'
import { Array, Config, ConfigProvider, Effect, FileSystem, Layer, Option, Predicate, Schema } from 'effect'

import { developmentAccess, FrontendSecurity, LocalSecurity } from '@/core/worker/frontend/access'
import { applicationMode } from '@/user-land/composition'
import { WorkerResources } from '@/user-land/resources'

const initialRows = 1
const accessPolicyId = '9dd80867-ec6e-4417-aa54-003d6b9e1681'
const prodDomain = 'flowdeck.totto2727.dev'
const localDevPort = 4380

const Mode = Schema.Literals(['ModeNone', 'ModeDev', 'ModeProd'])
const GateDecision = Schema.Literals(['GateIdle', 'GateAllow', 'GateDeny'])
const State = Schema.Struct({
  accessEnforced: Schema.Boolean,
  branchIsMain: Schema.Boolean,
  ciSuccess: Schema.Boolean,
  contactedCloudflare: Schema.Boolean,
  controlHasD1: Schema.Boolean,
  controlPrivate: Schema.Boolean,
  eventIsPush: Schema.Boolean,
  frontendHasD1: Schema.Boolean,
  frontendPublic: Schema.Boolean,
  gateDecision: GateDecision,
  mode: Mode,
  sameRepo: Schema.Boolean,
  workersHaveD1: Schema.Boolean,
  workflowPrivate: Schema.Boolean,
})
const GateParams = Schema.Struct({
  mainBranch: Schema.Boolean,
  ok: Schema.Boolean,
  push: Schema.Boolean,
  same: Schema.Boolean,
})
const Action = Schema.Union([
  Schema.Struct({ name: Schema.Literal('inspectTopology'), params: Schema.Struct({ m: Mode }) }),
  Schema.Struct({ name: Schema.Literal('evaluateDeployGate'), params: GateParams }),
])
const Step = Schema.Struct({ action: Action, state: State })
const Witness = Schema.Struct({ witness: Schema.Array(Schema.Unknown) })
const Report = Schema.Struct({
  closure: Schema.Literal(true),
  reachables: Schema.Record(Schema.String, Witness),
  result: Schema.Literal('proved'),
  spec: Schema.Literal('DeploymentTopology'),
})
const isDisabledWorkersDev = Schema.is(
  Schema.Struct({ enabled: Schema.Literal(false), previewsEnabled: Schema.Literal(false) }),
)

const decodeReport = Schema.decodeEffect(Schema.fromJsonString(Report))
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- The compiler trace includes a distinct actionless initial row.
const decodeStep = Schema.decodeUnknownEffect(Step)

const witnessNames = [
  'DeployGateAllowsMainPush',
  'DeployGateDeniesFailedCi',
  'DeployGateDeniesFork',
  'DevTopologyVerified',
  'ProdTopologyVerified',
]

const fixtureConfig = ConfigProvider.fromUnknown({
  ALCHEMY_DEV: 'false',
  CLOUDFLARE_ACCOUNT_ID: 'fixture-account',
  CLOUDFLARE_AI_GATEWAY_API_KEY: 'fixture-not-a-secret',
  CLOUDFLARE_AI_GATEWAY_ID: 'fixture-gateway',
  FLOWDECK_ACCESS_POLICY_ID: accessPolicyId,
})

const registerProdStack = Effect.gen(function* () {
  const stack: Stack['Service'] = {
    // oxlint-disable-next-line rules/no-empty-object -- Alchemy populates these registries during offline stack definition.
    actions: {},
    // oxlint-disable-next-line rules/no-empty-object -- Alchemy populates these registries during offline stack definition.
    bindings: {},
    name: 'flowdeck',
    // oxlint-disable-next-line rules/no-empty-object -- Alchemy populates these registries during offline stack definition.
    resources: {},
    stage: 'test',
  }
  const registration = Layer.mergeAll(
    Layer.succeed(Stack, stack),
    Layer.effect(Providers, collection([])),
    Layer.succeed(CloudflareEnvironment, Effect.die('Offline topology check must not contact Cloudflare')),
    Layer.succeed(ConfigProvider.ConfigProvider, fixtureConfig),
  )
  // oxlint-disable-next-line rules/no-effect-provide -- Build an isolated offline Alchemy resource graph.
  const graph = yield* Effect.provide(WorkerResources, registration)
  return { graph, stack }
})

const hasD1 = (stack: Stack['Service'], id: string): boolean =>
  Option.isSome(Array.findFirst(stack.bindings[id] ?? [], (binding) => binding.sid === 'Database'))

const inspectProd = Effect.gen(function* () {
  const { graph, stack } = yield* registerProdStack
  const controlPrivate = isDisabledWorkersDev(graph.control.Props.workersDev)
  const workflowPrivate = isDisabledWorkersDev(graph.workflows.Props.workersDev)
  const accessResource = stack.resources['FrontendAccess']
  const frontendPublic =
    Predicate.isNotNullish(accessResource) && JSON.stringify(accessResource.Props).includes(prodDomain)
  return {
    accessEnforced: frontendPublic,
    contactedCloudflare: false,
    controlHasD1: hasD1(stack, 'Control'),
    controlPrivate,
    frontendHasD1: hasD1(stack, 'Frontend'),
    frontendPublic,
    mode: 'ModeProd' as const,
    workersHaveD1: hasD1(stack, 'Workflow') && hasD1(stack, 'DemoWorkflow') && hasD1(stack, 'DevelopmentWorkflow'),
    workflowPrivate,
  }
})

const inspectDev = Effect.gen(function* () {
  // oxlint-disable-next-line rules/no-effect-provide -- Evaluate dev composition against an isolated ConfigProvider.
  const selected = yield* Effect.provideService(
    applicationMode,
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromUnknown({ ALCHEMY_DEV: 'true' }),
  )
  expect(selected).toBe('development')
  // oxlint-disable-next-line rules/no-effect-provide -- Construct local security without inheriting machine env.
  const security = yield* Effect.provide(FrontendSecurity, LocalSecurity)
  expect(security.dev).toStrictEqual({
    access: developmentAccess,
    host: '127.0.0.1',
    port: localDevPort,
    strictPort: true,
  })
  return {
    accessEnforced: true,
    contactedCloudflare: false,
    controlHasD1: false,
    controlPrivate: true,
    frontendHasD1: false,
    frontendPublic: false,
    mode: 'ModeDev' as const,
    workersHaveD1: false,
    workflowPrivate: true,
  }
})

const evaluateYamlGate = (yaml: string, params: typeof GateParams.Type): typeof GateDecision.Type => {
  const checksSuccess = yaml.includes("github.event.workflow_run.conclusion == 'success'")
  const checksPush = yaml.includes("github.event.workflow_run.event == 'push'")
  const checksMain = yaml.includes("github.event.workflow_run.head_branch == 'main'")
  const checksRepo = yaml.includes('github.event.workflow_run.head_repository.full_name == github.repository')
  const pinsSha = yaml.includes('github.event.workflow_run.head_sha') && yaml.includes('persist-credentials: false')
  expect(checksSuccess && checksPush && checksMain && checksRepo && pinsSha).toBe(true)
  return params.ok && params.push && params.mainBranch && params.same ? 'GateAllow' : 'GateDeny'
}

const initialObserved = (): typeof State.Type => ({
  accessEnforced: true,
  branchIsMain: false,
  ciSuccess: false,
  contactedCloudflare: false,
  controlHasD1: false,
  controlPrivate: true,
  eventIsPush: false,
  frontendHasD1: false,
  frontendPublic: false,
  gateDecision: 'GateIdle',
  mode: 'ModeNone',
  sameRepo: false,
  workersHaveD1: false,
  workflowPrivate: true,
})

const replayStep = Effect.fn('flowdeck.test.replayDeployStep')(function* (
  deployYaml: string,
  observed: typeof State.Type,
  row: unknown,
) {
  const { action, state } = yield* decodeStep(row)
  if (action.name === 'inspectTopology') {
    const next = action.params.m === 'ModeProd' ? yield* inspectProd : yield* inspectDev
    const merged = { ...observed, ...next }
    expect(merged).toStrictEqual(state)
    return merged
  }
  const decision = evaluateYamlGate(deployYaml, action.params)
  const merged: typeof State.Type = {
    ...observed,
    branchIsMain: action.params.mainBranch,
    ciSuccess: action.params.ok,
    eventIsPush: action.params.push,
    gateDecision: decision,
    sameRepo: action.params.same,
  }
  expect(merged).toStrictEqual(state)
  return merged
})

const replayWitness = Effect.fn('flowdeck.test.replayDeployWitness')(function* (
  deployYaml: string,
  sample: typeof Witness.Type,
) {
  yield* Effect.reduce(Array.drop(sample.witness, initialRows), initialObserved, (observed, row) =>
    replayStep(deployYaml, observed, row),
  )
})

layer(NodeFileSystem.layer)('deployment topology and gate conformance', (it) => {
  it.effect('replays all named topology and deploy.yml policy witnesses offline', () =>
    Effect.gen(function* () {
      const path = yield* Config.String('FLOWDECK_FSL_DEPLOY_WITNESSES')
      const fs = yield* FileSystem.FileSystem
      const deployYaml = yield* fs.readFileString('.github/workflows/deploy.yml')
      const { reachables } = yield* decodeReport(yield* fs.readFileString(path))
      expect(Object.keys(reachables).toSorted()).toStrictEqual(witnessNames)
      yield* Effect.forEach(Object.values(reachables), (sample) => replayWitness(deployYaml, sample), { discard: true })
    }),
  )
})
