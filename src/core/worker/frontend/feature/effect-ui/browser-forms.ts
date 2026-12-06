import { Effect, Predicate, Result, Schema, String } from 'effect'
import { HttpServerRequest } from 'effect/http'

import { WorkflowId } from '@/core/feature/workflow/domain/identity'
import type { CreateRun } from '@/core/feature/workflow/domain/model'
import { isRequestBodyTooLarge } from '@/core/feature/workflow/http-ingress'
import { HttpStatus } from '@/share/feature/http/status'

const formMediaType = 'application/x-www-form-urlencoded'
const CommandFailure = Schema.TaggedStruct('CommandFailure', {
  message: Schema.String,
  status: Schema.Literals([
    HttpStatus.badRequest,
    HttpStatus.forbidden,
    HttpStatus.contentTooLarge,
    HttpStatus.unsupportedMediaType,
  ]),
})

const ForbiddenOrigin = CommandFailure.make({
  message: 'Submit this form from Flowdeck.',
  status: HttpStatus.forbidden,
})
const InvalidForm = CommandFailure.make({
  message: 'Check the workflow and the submitted fields.',
  status: HttpStatus.badRequest,
})
const UnsupportedForm = CommandFailure.make({
  message: 'Submit this form as URL-encoded data.',
  status: HttpStatus.unsupportedMediaType,
})
const TooLarge = CommandFailure.make({
  message: 'The submitted workflow inputs are too large.',
  status: HttpStatus.contentTooLarge,
})

/** Compare against the canonical native Worker URL, not the forwarded Host header. */
export const requireSameOrigin = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const canonical = HttpServerRequest.toWebResult(request)
  const { origin } = request.headers
  if (
    Result.isFailure(canonical) ||
    Predicate.isNullish(origin) ||
    origin !== new URL(canonical.success.url).origin ||
    request.headers['sec-fetch-site'] === 'cross-site'
  ) {
    yield* Effect.fail(ForbiddenOrigin)
  }
})

const InputName = Schema.String.check(Schema.makeFilter((key) => key !== 'workflowId' && key !== 'version'))
const StartRunForm = Schema.StructWithRest(
  Schema.Struct({ version: Schema.SemVerFromString, workflowId: WorkflowId }),
  [Schema.Record(InputName, Schema.String)],
)
const decodeStartRunForm = HttpServerRequest.schemaBodyUrlParams(StartRunForm).pipe(
  Effect.catchTags({
    HttpServerError: (error) => Effect.fail(isRequestBodyTooLarge(error) ? TooLarge : InvalidForm),
    SchemaError: () => Effect.fail(InvalidForm),
  }),
)

export const readStartRunForm: Effect.Effect<
  CreateRun,
  typeof CommandFailure.Type,
  HttpServerRequest.HttpServerRequest
> = Effect.gen(function* () {
  const { headers } = yield* HttpServerRequest.HttpServerRequest
  const [mediaType] = String.split(headers['content-type'] ?? '', ';')
  if (String.toLowerCase(String.trim(mediaType)) !== formMediaType) {
    return yield* Effect.fail(UnsupportedForm)
  }
  return yield* decodeStartRunForm
})
