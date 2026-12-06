import { Database as D1Database } from '@alchemy.run/cloudflare/D1'

/** Shared canonical storage, owned by the stack rather than a run object. */
export const Database = D1Database('Database', {
  migrations: './migrations',
})
