import { Array, Data, Effect, Option, Predicate } from 'effect'
import type { Scope } from 'effect'
import { Miniflare } from 'miniflare'
import { build } from 'vite-plus'

import type Parent from './fixtures/rpc-boundary-worker.ts'

class MissingWorkerBundle extends Data.TaggedError('MissingWorkerBundle')<{ message: string }> {}

export const compileRpcBoundary = async (): Promise<string> => {
  const compiled = await build({
    build: {
      lib: {
        entry: `${import.meta.dirname}/fixtures/rpc-boundary-worker.ts`,
        fileName: 'rpc-boundary-worker',
        formats: ['es'],
      },
      minify: false,
      outDir: `${import.meta.dirname}/../tmp/rpc-boundary-build`,
      rolldownOptions: { external: ['cloudflare:workers'] },
      target: 'esnext',
      write: false,
    },
    configFile: false,
    logLevel: 'silent',
    resolve: { tsconfigPaths: true },
  })
  const output = Array.isArray(compiled) ? Option.getOrUndefined(Array.head(compiled)) : compiled
  if (Predicate.isNullish(output) || !('output' in output)) {
    throw new MissingWorkerBundle({ message: 'Vite did not return the Workerd fixture bundle.' })
  }
  const chunk = Array.findFirst(output.output, (artifact) => artifact.type === 'chunk')
  if (Option.isNone(chunk)) {
    throw new MissingWorkerBundle({ message: 'The Workerd fixture bundle has no executable chunk.' })
  }
  return chunk.value.code
}

type RpcBinding = Pick<Service<Parent>, 'logs' | 'start'>
type ObservationBindings = Readonly<{
  CHILD_LOGS: Pick<RpcBinding, 'logs'>
  PARENT: RpcBinding
}>
const compatibilityDate = '2026-07-30'

const observationBindings = {
  CHILD_LOGS: { name: 'child' },
  PARENT: { name: 'parent' },
} satisfies Record<keyof ObservationBindings, { name: string }>

const openWorker = (script: string): Effect.Effect<Miniflare, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(
      () =>
        new Miniflare({
          workers: [
            {
              compatibilityDate,
              modules: true,
              name: 'parent',
              script,
              serviceBindings: { ...observationBindings, CHILD: { entrypoint: 'Child', name: 'child' } },
            },
            { compatibilityDate, modules: true, name: 'child', script },
          ],
        }),
    ),
    (miniflare) => Effect.promise(async () => miniflare.dispose()),
  )

export const openRpcBoundary = Effect.fn('flowdeck.test.openRpcBoundary')(function* (script: string) {
  const worker = yield* openWorker(script)
  const { CHILD_LOGS: child, PARENT: parent } = yield* Effect.promise(async () =>
    worker.getBindings<ObservationBindings>('parent'),
  )
  return { child, parent }
})
