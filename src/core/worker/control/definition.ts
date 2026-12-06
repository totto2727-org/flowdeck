import { Worker } from '@alchemy.run/cloudflare/Workers'
import type { WorkerServices } from '@alchemy.run/cloudflare/Workers'
import type { HttpEffect } from 'alchemy/Http'
import type { RuntimeContext } from 'alchemy/RuntimeContext'

/** Lightweight identity shared by the control implementation and static bindings. */
export class Control extends Worker<Control, Readonly<{ fetch: HttpEffect<WorkerServices | RuntimeContext> }>>()(
  'Control',
) {}
