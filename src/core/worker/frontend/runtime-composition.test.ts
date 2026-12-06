import { NodeServices } from '@effect/platform-node'
import { describe, expect, test, vi } from '@effect/vitest'
import { getWorkerExport } from 'alchemy/Workers/Worker'
import { Effect, Function } from 'effect'

import entrypoint from './worker.ts'

describe('frontend runtime capture', () => {
  test('captures the actual frontend handler without provisioning or reading deployment settings', async () => {
    vi.stubGlobal('__ALCHEMY_RUNTIME__', true)
    const environment = { FIXTURE_BINDING: 'frontend capture' }
    try {
      const runtime = getWorkerExport<Readonly<{ fetch: unknown }>>(
        { entrypoint, exportName: 'default', stack: { name: 'flowdeck-test', stage: 'test' } },
        { env: Effect.succeed(environment), platform: NodeServices.layer },
      )
      const { export: handler, runtimeContext } = await runtime.build(Function.constUndefined)
      expect(handler.fetch).toBeTypeOf('function')
      expect(Reflect.ownKeys(runtimeContext.env)).toStrictEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
