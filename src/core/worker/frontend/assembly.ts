import { WorkerEnvironment, WorkerExecutionContext } from '@alchemy.run/cloudflare/Workers/WorkerRuntime'
import { Context, Effect, Layer, Predicate, Result, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'

import { frontendAuthorization } from '@/core/worker/frontend/feature/authorization'
import { ControlApi, makeControlApi } from '@/core/worker/frontend/feature/control-api'
import { HttpStatus } from '@/share/feature/http/status'

import { AccessDenied, authorizeAccess } from './access-auth.ts'

const AccessEnvironment = Schema.Struct({ FLOWDECK_ACCESS_AUD: Schema.NonEmptyString })
// oxlint-disable-next-line rules/prefer-non-unknown-decode -- Native Workers bindings may be absent or supplied with the wrong runtime type.
const decodeAccessEnvironment = Schema.decodeUnknownEffect(AccessEnvironment)

/**
 * Decodes the native Access audience before request authorization.
 * @param {unknown} environment The native Worker bindings.
 * @returns {Effect.Effect<{ aud: string }, AccessDenied>} The configured audience or a checked Access failure.
 */
export const accessAudienceFromEnvironment = (environment: unknown): Effect.Effect<{ aud: string }, AccessDenied> =>
  decodeAccessEnvironment(environment).pipe(
    Effect.map(({ FLOWDECK_ACCESS_AUD }) => ({ aud: FLOWDECK_ACCESS_AUD })),
    Effect.mapError(
      () => new AccessDenied({ message: 'Access is not configured.', status: HttpStatus.serviceUnavailable }),
    ),
  )

/** Construct inside each request. Missing configuration remains a checked middleware failure. */
export const makeFrontendAdmission = Effect.gen(function* () {
  const environment = yield* WorkerEnvironment
  const context = yield* WorkerExecutionContext
  return {
    check: accessAudienceFromEnvironment(environment).pipe(
      Effect.flatMap((expected) => authorizeAccess(expected, context.access)),
    ),
  }
})

export class FrontendAdmission extends Context.Service<
  FrontendAdmission,
  Effect.Success<typeof makeFrontendAdmission>
>()('flowdeck/FrontendAdmission') {}

type NativeFetcherShape = Readonly<{ fetch: (request: Request) => Promise<Response> }>
export const NativeFetcher = Schema.declare(
  // oxlint-disable-next-line rules/no-type-predicate -- Keep the native Fetcher receiver rather than copying the method.
  (input): input is NativeFetcherShape =>
    Predicate.isObject(input) && Predicate.hasProperty(input, 'fetch') && Predicate.isFunction(input.fetch),
)
const ControlEnvironment = Schema.Struct({ CONTROL: NativeFetcher })
const decodeControlEnvironment = Schema.decodeUnknownResult(ControlEnvironment)

/**
 * The service binding exposes native fetch, not an Effect HTTP interface.
 * Effect's official FetchHttpClient owns request execution and error translation.
 * This request-local adapter only decodes the binding and converts its native Request.
 * Decode on dispatch so Control configuration cannot bypass Access middleware ordering.
 */
export const makeControlFetch = Effect.gen(function* () {
  const environment = yield* WorkerEnvironment
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const environmentResult = decodeControlEnvironment(environment)
    const { CONTROL } = Result.getOrThrow(environmentResult)
    return CONTROL.fetch(new Request(input, init))
  }
  return fetch
})

const nativeControlFetch = Layer.effect(FetchHttpClient.Fetch, makeControlFetch)
// oxlint-disable-next-line rules/no-effect-provide -- Frontend request composition installs native binding fetch as the Effect HTTP transport.
const controlHttpClient = FetchHttpClient.layer.pipe(Layer.provide(nativeControlFetch))
// oxlint-disable-next-line rules/no-effect-provide -- The request-local Control client uses the transport built from the current Worker bindings.
const controlApi = Layer.effect(ControlApi, makeControlApi).pipe(Layer.provide(controlHttpClient))
const admission = Layer.effect(FrontendAdmission, makeFrontendAdmission)
/** Build authorization and Control adapters with the current request's native bindings. */
export const FrontendRequestLayer = Layer.mergeAll(admission, controlApi)

const checkAdmission = FrontendAdmission.pipe(Effect.flatMap((service) => service.check))
export const authorizeFrontend = frontendAuthorization(checkAdmission)
