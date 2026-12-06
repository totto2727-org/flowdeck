import { Worker } from '@alchemy.run/cloudflare/Workers/Worker'
import type { WorkerServices } from '@alchemy.run/cloudflare/Workers/Worker'
import type { HttpEffect } from 'alchemy/Http'
import type { RuntimeContext } from 'alchemy/RuntimeContext'

/** Lightweight identity shared by the frontend implementation and static bindings. */
export class Frontend extends Worker<Frontend, Readonly<{ fetch: HttpEffect<WorkerServices | RuntimeContext> }>>()(
  'Frontend',
) {}
