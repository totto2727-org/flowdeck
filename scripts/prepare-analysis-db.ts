import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = join(root, '.reylo')
mkdirSync(output, { recursive: true })
const staging = mkdtempSync(join(output, 'analysis-'))
const database = join(staging, 'analysis.sqlite')

try {
  const result = spawnSync(
    process.execPath,
    ['node_modules/reylo/src/cli.js', 'migrate', 'deploy', '--url', `file:${relative(root, database)}`],
    {
      cwd: root,
      env: { ...process.env, REYLO_CONFIG: join(root, 'reylo-migrate.yaml') },
      stdio: 'inherit',
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Reylo Migrate failed: ${result.signal ?? result.status}`)
  renameSync(database, join(output, 'analysis.sqlite'))
} finally {
  rmSync(staging, { recursive: true, force: true })
}
