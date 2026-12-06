import { CloudflareEnvironment, Providers } from '@alchemy.run/cloudflare'
import { expect, live } from '@effect/vitest'
import { Stack } from 'alchemy'
import type { ResourceBinding } from 'alchemy/Resource'
import { Array, ConfigProvider, Effect, Function, Iterable, Option } from 'effect'

import { WorkerResources } from '@/user-land/resources'

const accessPolicyId = '9dd80867-ec6e-4417-aa54-003d6b9e1681'
const fixtureConfig = ConfigProvider.fromUnknown({
  ALCHEMY_DEV: 'false',
  CLOUDFLARE_ACCOUNT_ID: 'fixture-account',
  CLOUDFLARE_AI_GATEWAY_API_KEY: 'fixture-not-a-secret',
  CLOUDFLARE_AI_GATEWAY_ID: 'fixture-gateway',
  FLOWDECK_ACCESS_POLICY_ID: accessPolicyId,
})

live(
  'registers the production D1, private workflow Workers and Control service binding without contacting Cloudflare',
  () =>
    Effect.gen(function* () {
      const stack: Stack['Service'] = { actions: {}, bindings: {}, name: 'flowdeck', resources: {}, stage: 'test' }
      const graph = yield* WorkerResources.pipe(
        Effect.provideService(Stack, stack),
        Effect.provideService(Providers, { get: Function.constUndefined, kind: 'ProviderCollection', providers: {} }),
        Effect.provideService(
          CloudflareEnvironment,
          Effect.die('Registration must not resolve Cloudflare credentials'),
        ),
        Effect.provideService(ConfigProvider.ConfigProvider, fixtureConfig),
      )
      const databaseBinding = (id: string): Option.Option<ResourceBinding<unknown>> =>
        Array.findFirst(stack.bindings[id] ?? [], (binding) => binding.sid === 'Database')
      Iterable.forEach(['DemoWorkflow', 'DevelopmentWorkflow', 'Workflow'], (id) => {
        expect(Option.getOrUndefined(databaseBinding(id))).toMatchObject({
          data: { bindings: [{ name: 'Database', type: 'd1' }] },
        })
      })
      Iterable.forEach(['Control', 'Frontend'], (id) => {
        expect(Option.isNone(databaseBinding(id))).toBe(true)
      })
      expect(stack.resources['Database']).toMatchObject({
        LogicalId: 'Database',
        Props: { migrations: './migrations' },
      })
      expect(graph.control.Props).toMatchObject({
        env: { WORKFLOW: { LogicalId: 'Workflow' } },
        workersDev: { enabled: false, previewsEnabled: false },
      })
      expect(graph.workflows.Props).toMatchObject({
        env: { DEMO: { LogicalId: 'DemoWorkflow' }, DEVELOPMENT: { LogicalId: 'DevelopmentWorkflow' } },
        workersDev: { enabled: false, previewsEnabled: false },
      })
      expect(graph.frontend.Props.env).toMatchObject({ CONTROL: { LogicalId: 'Control' } })
      expect(stack.resources['FrontendAccess']).toMatchObject({
        Props: {
          domain: 'flowdeck.totto2727.dev',
          policies: [{ id: accessPolicyId, precedence: 1 }],
        },
      })
    }),
)
