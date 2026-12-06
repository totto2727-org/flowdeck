import { ByteSize, Layer, Predicate } from 'effect'
import { HttpServerRequest } from 'effect/http'
import type { HttpServerError } from 'effect/http'

const maximumRunCreationKibibytes = 256

export const RunCreationBodyBudget = Layer.succeed(
  HttpServerRequest.MaxBodySize,
  ByteSize.kibibytes(maximumRunCreationKibibytes),
)

const isRequestParseError = Predicate.isTagged('RequestParseError')

export const isRequestBodyTooLarge = ({ reason }: HttpServerError.HttpServerError): boolean =>
  isRequestParseError(reason) && reason.reason === 'BodyTooLarge'
