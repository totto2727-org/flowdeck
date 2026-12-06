import { Effect } from 'effect'

import { Control } from '@/core/worker/control/definition'

import { FrontendSecurity } from './access.ts'
import { Frontend } from './definition.ts'
import { makeFrontend } from './feature/effect-ui/application.ts'

/** A native binding is decoded and resolved only while a request is executing. */
// oxlint-disable-next-line import/no-default-export -- Alchemy discovers the Worker layer through this default entry export.
export default Frontend.make(
  Effect.gen(function* () {
    const security = yield* FrontendSecurity
    return {
      assets: { directory: './dist/client', htmlHandling: 'none', notFoundHandling: 'none', runWorkerFirst: true },
      compatibility: { date: '2026-09-01', flags: ['nodejs_compat'] },
      dev: { host: '127.0.0.1', port: 4380, strictPort: true },
      ...security,
      env: { ...security.env, CONTROL: yield* Control },
      main: import.meta.url,
      vite: {
        main: './src/core/worker/frontend/entry.worker.ts',
        rootDir: '.',
        viteEnvironments: { entry: 'worker' },
      },
      workersDev: { enabled: false, previewsEnabled: false },
    }
  }),
  makeFrontend,
)
