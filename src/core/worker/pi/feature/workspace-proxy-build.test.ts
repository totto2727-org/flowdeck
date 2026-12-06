import { describe, expect, test } from '@effect/vitest'
import { Array, Data, Option, Predicate } from 'effect'
import { build } from 'vite-plus'
import type { Plugin } from 'vite-plus'

import { workspaceProxyBuild } from './workspace-proxy-build.ts'

const fixtureId = 'workspace-proxy-scope-fixture'
const outDir = `${import.meta.dirname}/../../../../../tmp/workspace-proxy-scope-build`

const sourceFor = (id: string): Plugin => ({
  load: (source) => (source === id ? 'export const value = 1' : undefined),
  name: fixtureId,
  resolveId: (source) => (source === fixtureId ? id : undefined),
})

class MissingFixtureBundle extends Data.TaggedError('MissingFixtureBundle')<{ message: string }> {}

type BundleEntry = Readonly<{ code: string; exports: string[] }>
const compileUnrelatedModule = async (id: string): Promise<BundleEntry> => {
  const output = await build({
    build: {
      outDir,
      rolldownOptions: {
        input: fixtureId,
        output: { format: 'es' },
        preserveEntrySignatures: 'strict',
      },
      target: 'esnext',
      write: false,
    },
    configFile: false,
    logLevel: 'silent',
    plugins: [workspaceProxyBuild(), sourceFor(id)],
  })
  const artifact = Array.isArray(output) ? Option.getOrUndefined(Array.head(output)) : output
  if (Predicate.isNullish(artifact) || !('output' in artifact)) {
    throw new MissingFixtureBundle({ message: 'Expected fixture output' })
  }
  const chunks = Array.filter(artifact.output, (chunk) => chunk.type === 'chunk')
  const entry = Array.findFirst(chunks, (chunk) => chunk.isEntry)
  return Option.getOrThrowWith(entry, () => new MissingFixtureBundle({ message: 'Expected fixture entry' }))
}

describe('workspaceProxyBuild scope', () => {
  test.each(['/source/worker.ts', '\0virtual:another-entry:test', '/source/virtual:alchemy-entry:test'])(
    'leaves unrelated module %s without the SDK export',
    async (id) => {
      const entry = await compileUnrelatedModule(id)
      expect(entry.exports).toStrictEqual(['value'])
      expect(entry.code).not.toContain('WorkspaceProxy')
    },
  )
})
