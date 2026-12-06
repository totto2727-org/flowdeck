import { Effect, Layer, Random } from 'effect'
import { SecureRandom } from 'effect/crypto'

const byteValueCount = 256

// Reproducible test IDs are not suitable for production or secrets.
export const deterministicSecureRandom = (seed: string): Layer.Layer<SecureRandom.SecureRandom> =>
  Layer.effect(
    SecureRandom.SecureRandom,
    Effect.map(Random.Random, (random) =>
      SecureRandom.make((size) =>
        Uint8Array.from({ length: size }, () => Math.floor(random.nextDoubleUnsafe() * byteValueCount)),
      ),
    ).pipe(Random.withSeed(seed)),
  )
