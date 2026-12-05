import { effrontAlchemy } from '@effront/alchemy/cloudflare/vite'
import { effrontTailwind } from '@effront/tailwind'
import { effront } from '@effront/vite'
import { generateIgnorePatterns } from '@totto2727/gitignore-patterns'
import reylo from '@totto2727/reylo/vite'
import { defineConfig } from 'vite-plus'

const ignorePatterns = await generateIgnorePatterns(new URL('.', import.meta.url))

// Keep the retained Rust implementation byte-for-byte unchanged until its separate removal PR.
const retainedRustFormatting = [
  '.agents/skills/develop-flowdeck-workflows/**',
  'DESIGN.md',
  'crates/graph-flow-jcode/docs/**',
  'docs/architecture.ja.md',
  'docs/history-sse-delta-plan.md',
  'docs/plans/application-config.md',
  'docs/plans/jcode-runtime-separation.md',
  'src/app.css',
]

export default defineConfig({
  resolve: { tsconfigPaths: true },
  plugins: [
    reylo(),
    effront({ application: './src/core/worker/frontend/feature/entry.effront.tsx' }),
    effrontAlchemy({ worker: './src/core/worker/frontend/worker.ts' }),
    ...effrontTailwind({ stylesheet: './src/core/worker/frontend/feature/styles/app.css' }),
  ],
  fmt: {
    arrowParens: 'always',
    experimentalSortImports: { ignoreCase: true, newlinesBetween: true, order: 'asc' },
    experimentalSortPackageJson: true,
    jsxSingleQuote: true,
    printWidth: 120,
    proseWrap: 'preserve',
    semi: false,
    singleQuote: true,
    ignorePatterns: [...ignorePatterns, ...retainedRustFormatting],
  },
  lint: {
    ignorePatterns,
    // Temporary: Vite+ 1.4.0's checker cannot load SQL Content Mappers (TS2307).
    // Remove this opt-out and check:tsc when vp check supports them.
    options: { typeAware: true, typeCheck: false },
  },
  test: {
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    testTimeout: 30_000,
  },
  run: {
    tasks: {
      'build:nix': {
        command: 'docker build --target nix -t ghcr.io/totto2727-org/flowdeck/nix:latest -f sandbox/Dockerfile sandbox',
        cache: false,
      },
      'build:sandbox': {
        command:
          'docker build --target sandbox -t ghcr.io/totto2727-org/flowdeck/sandbox-base:latest -f sandbox/Dockerfile sandbox',
        cache: false,
      },
      'db:prepare': { command: 'node scripts/prepare-analysis-db.ts', cache: false },
      dev: {
        command:
          'node --import @totto2727/reylo/register node_modules/alchemy/bin/cli.js dev --config alchemy.run.ts --no-input',
        cache: false,
        dependsOn: ['db:prepare'],
      },
      // Temporary: remove this task when vp check supports SQL Content Mappers.
      'check:tsc': {
        command: 'tsc --noEmit --runExternalCode',
        cache: { input: [{ auto: true }, 'migrations/**'] },
        dependsOn: ['db:prepare'],
      },
      'check:vp': {
        command: 'vp check',
        cache: { input: [{ auto: true }, 'migrations/**'] },
        dependsOn: ['db:prepare'],
      },
      check: { command: '', dependsOn: ['check:vp', 'check:tsc'] },
      'fix:vp': { command: 'vp check --fix', dependsOn: ['db:prepare'] },
      fix: { command: '', dependsOn: ['fix:vp'] },
      test: {
        command: 'vp test run',
        cache: { input: [{ auto: true }, 'migrations/**'] },
        dependsOn: ['db:prepare'],
      },
      e2e: {
        command: 'playwright test --config tests/e2e/playwright.config.ts',
      },
      ci: { command: '', dependsOn: ['check', 'test'] },
    },
  },
})
