import { makeEffectVirtualEntry } from '@alchemy.run/cloudflare/Workers/Sources/Rolldown'
import { NodeServices } from '@effect/platform-node'
import { virtualEntryPlugin } from 'alchemy/Bundle'
import { Array, Context, Data, Effect, Option, Predicate } from 'effect'
import { build } from 'vite-plus'
import type { PluginOption } from 'vite-plus'

import { workspaceProxyBuild } from '@/core/worker/pi/feature/workspace-proxy-build'

class MissingSdkBundle extends Data.TaggedError('MissingSdkBundle')<{ message: string }> {}

const workerId = 'sdk-boundary'
const entryFile = `${import.meta.dirname}/development-sdk-worker.ts`
const outDir = `${import.meta.dirname}/../../tmp/development-sdk-build`
const virtual = makeEffectVirtualEntry(
  {
    SdkBoundary: {
      constructor: Effect.succeed(Effect.die('Build metadata must not construct a Durable Object')),
      kind: 'durableObject',
      services: Context.empty(),
    },
  },
  { name: workerId, stage: 'test' },
)

const compile = async (plugins: PluginOption[]): ReturnType<typeof build> =>
  build({
    build: {
      lib: { entry: entryFile, formats: ['es'] },
      minify: false,
      outDir,
      rolldownOptions: { external: (id) => id.startsWith('cloudflare:') || id.startsWith('node:') },
      target: 'esnext',
      write: false,
    },
    configFile: false,
    logLevel: 'silent',
    plugins,
    resolve: { tsconfigPaths: true },
  })

const modulesFrom = Effect.fn('flowdeck.test.readSdkBundle')(function* (result: Awaited<ReturnType<typeof compile>>) {
  const output = Array.isArray(result) ? Option.getOrUndefined(Array.head(result)) : result
  if (Predicate.isNullish(output) || !('output' in output)) {
    return yield* new MissingSdkBundle({ message: 'Expected bundled SDK fixture' })
  }
  const chunks = Array.filter(output.output, (entry) => entry.type === 'chunk')
  const entryChunk = Array.findFirst(chunks, (entry) => entry.isEntry)
  if (Option.isNone(entryChunk)) {
    return yield* new MissingSdkBundle({ message: 'Expected SDK fixture entry chunk' })
  }
  const root = entryChunk.value
  const order = Array.prepend(
    Array.filter(chunks, (entry) => entry !== root),
    root,
  )
  return {
    exports: root.exports,
    modules: Array.map(order, (entry) => ({ contents: entry.code, path: entry.fileName, type: 'ESModule' as const })),
  }
})

const bundle = Effect.gen(function* () {
  const virtualEntry = yield* virtualEntryPlugin
  const plugins = [workspaceProxyBuild(), workspaceProxyBuild(), virtualEntry(virtual)]
  const result = yield* Effect.promise(async () => compile(plugins))
  return yield* modulesFrom(result)
})

// oxlint-disable-next-line rules/no-effect-provide -- The fixture’s real Vite bundler and file cleanup require Node services at this test boundary.
export const bundleDevelopmentSdk = Effect.provide(bundle, NodeServices.layer)
