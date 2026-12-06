import { describe, expect, live, test, vi } from '@effect/vitest'
import { Effect, Layer, Predicate } from 'effect'

import { ControlApi, ControlError } from '@/core/worker/frontend/feature/control-api'
import { HttpStatus } from '@/share/feature/http/status'

import type { WebHandler } from './development-control-http.fixture.ts'
import { developmentInput } from './development-snapshot.fixture.ts'
import { openFrontendHandler, openNativeFrontend } from './frontend-native-control.fixture.ts'

const origin = 'https://flowdeck.example'
const startPath = '/runs/start'
const seeOther = 303
const ok = 200
const form = new URLSearchParams({
  ...developmentInput,
  repository: developmentInput.repository.href,
  version: '1.0.0',
  workflowId: 'jcode-development',
})
const submit = (path: string, body?: URLSearchParams): Request =>
  new Request(`${origin}${path}`, { ...(!Predicate.isNullish(body) && { body }), headers: { origin }, method: 'POST' })

const resumePath = (location: string): string =>
  `/runs/${new URL(`${origin}${location}`).searchParams.get('runId')}/resume`

// oxlint-disable-next-line rules/no-empty-object -- Layer.mock turns every omitted method into a defect, so any invalid request that contacts Control fails the test.
const unexpectedControl = Layer.mock(ControlApi, {})
const openRejectingFrontend = (): WebHandler => openFrontendHandler(unexpectedControl)

describe('native run lifecycle', () => {
  live('starts and resumes a real run through the private Control Fetcher and reads it through the dashboard URL', () =>
    Effect.gen(function* () {
      const frontend = yield* openNativeFrontend
      const created = yield* Effect.promise(async () => frontend.handle(submit(startPath, form)))
      const location = created.headers.get('location') ?? ''
      expect({ redirectsToRun: location.startsWith('/?runId=run_'), status: created.status }).toStrictEqual({
        redirectsToRun: true,
        status: seeOther,
      })

      const selected = yield* Effect.promise(async () => frontend.handle(new Request(`${origin}${location}`)))
      const view: unknown = yield* Effect.promise(async () => selected.json())
      expect({ status: selected.status, view }).toMatchObject({
        status: ok,
        view: { selection: { detail: { run: { status: 'waiting', workflowId: 'jcode-development' } } } },
      })

      const resumed = yield* Effect.promise(async () => frontend.handle(submit(resumePath(location))))
      expect({ location: resumed.headers.get('location'), status: resumed.status }).toStrictEqual({
        location,
        status: seeOther,
      })
      expect(frontend.submissions().submissions).toHaveLength(1)
    }).pipe(Effect.scoped),
  )
})

describe('invalid native browser commands', () => {
  test.each([
    { body: form, expected: HttpStatus.forbidden, headers: { origin: 'https://untrusted.example' } },
    { body: form, expected: HttpStatus.forbidden, headers: { origin, 'sec-fetch-site': 'cross-site' } },
    { body: form, expected: HttpStatus.forbidden },
    { body: new URLSearchParams(`${form}&version=2.0.0`), expected: HttpStatus.badRequest, headers: { origin } },
    { body: 'text payload', expected: HttpStatus.unsupportedMediaType, headers: { origin } },
    {
      body: form,
      expected: HttpStatus.contentTooLarge,
      headers: { 'content-length': '262145', origin },
    },
    {
      body: form,
      expected: HttpStatus.forbidden,
      headers: { 'content-length': '262145', origin: 'https://untrusted.example' },
    },
  ])('does not contact Control for a command that returns $expected', async ({ body, expected, headers }) => {
    const { dispose, handler } = openRejectingFrontend()
    try {
      const response = await handler(
        new Request(`${origin}${startPath}`, {
          body,
          headers: new Headers(headers),
          method: 'POST',
        }),
      )
      expect(response.status).toBe(expected)
    } finally {
      await dispose()
    }
  })

  test('enforces a real payload byte limit without relying on Content-Length', async () => {
    const { dispose, handler } = openRejectingFrontend()
    const unicodeCharacters = 25_000
    const payload = new URLSearchParams({ ...Object.fromEntries(form), task: '🐈'.repeat(unicodeCharacters) })
    try {
      const response = await handler(submit(startPath, payload))
      expect(response.status).toBe(HttpStatus.contentTooLarge)
    } finally {
      await dispose()
    }
  })
})

describe('ambiguous native command failures', () => {
  test('does not retry or leak a Control error after sending a command', async () => {
    const start = vi.fn<ControlApi['Service']['start']>(() =>
      Effect.fail(new ControlError({ message: 'Internal failure' })),
    )
    const service = Layer.mock(ControlApi, { start })
    const { dispose, handler } = openFrontendHandler(service)
    try {
      const response = await handler(submit(startPath, form))
      expect(response.status).toBe(HttpStatus.badGateway)
      await expect(response.text()).resolves.toContain('Check the dashboard before submitting it again')
      expect(start).toHaveBeenCalledOnce()
    } finally {
      await dispose()
    }
  })
})
