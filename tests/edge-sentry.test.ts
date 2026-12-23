import type { Event } from '@sentry/deno'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_TRACES_SAMPLE_RATE,
  FLUSH_TIMEOUT_MS,
  MAX_ERROR_EVENTS_PER_MINUTE,
  MAX_LOGS_PER_MINUTE,
  REDACTED,
  createBudget,
  createEdgeSentry,
  readSentryConfig,
  scrubEvent,
  scrubLog,
  scrubText,
  withFailureCategory,
  withSentry,
  type EdgeSentryDeps,
} from '../supabase/functions/_shared/sentry'

type Sdk = Awaited<ReturnType<EdgeSentryDeps['loadSdk']>>
type InitOptions = Parameters<Sdk['init']>[0] & Record<string, unknown>
type Hook<T> = (value: T, hint: unknown) => T | null
type AnyEvent = Event

const TEST_DSN = 'https://public@sentry.invalid/1'

function envOf(values: Record<string, string | undefined>) {
  return () => ({ get: (name: string) => values[name] })
}

/** A stand-in for the SDK that records what the wrapper asks of it. */
function fakeSdk() {
  const calls = {
    init: [] as InitOptions[],
    tags: [] as Array<[string, string]>,
    spans: [] as Array<{ name: string, op?: string, status?: number }>,
    exceptions: [] as unknown[],
    messages: [] as Array<{ message: string, context: Record<string, unknown> }>,
    flushes: [] as number[],
  }
  const sdk = {
    init: (options: InitOptions) => { calls.init.push(options) },
    denoServeIntegration: () => ({ name: 'DenoServe' }),
    consoleLoggingIntegration: (options: unknown) => ({ name: 'ConsoleLogs', options }),
    withIsolationScope: (callback: (scope: unknown) => unknown) =>
      callback({ setTag: (key: string, value: string) => { calls.tags.push([key, value]) } }),
    startSpan: (options: { name: string, op?: string }, callback: (span: unknown) => unknown) => {
      const span = { ...options, status: undefined as number | undefined }
      calls.spans.push(span)
      return callback(span)
    },
    setHttpStatus: (span: { status?: number }, status: number) => { span.status = status },
    captureException: (error: unknown) => { calls.exceptions.push(error) },
    captureMessage: (message: string, context: Record<string, unknown>) => { calls.messages.push({ message, context }) },
    flush: (timeout: number) => { calls.flushes.push(timeout); return Promise.resolve(true) },
  }
  return { sdk: sdk as unknown as Sdk, calls }
}

function sentryWith(env: Record<string, string | undefined>, loadSdk: () => Promise<Sdk>, now?: () => number) {
  return createEdgeSentry({ env: envOf(env), loadSdk, now })
}

const request = (url = 'https://edge.test/functions/v1/stripe-webhook?session=abc') =>
  new Request(url, { method: 'POST', body: '{"customer_email":"player@example.com"}' })

beforeEach(() => {
  vi.stubGlobal('EdgeRuntime', { waitUntil: () => {} })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('readSentryConfig', () => {
  it('is off without SENTRY_DSN, or with a blank one', () => {
    expect(readSentryConfig(undefined)).toBeNull()
    expect(readSentryConfig(envOf({})())).toBeNull()
    expect(readSentryConfig(envOf({ SENTRY_DSN: '  ' })())).toBeNull()
  })

  it('reads the release and the environment, production by default', () => {
    expect(readSentryConfig(envOf({ SENTRY_DSN: TEST_DSN })())).toEqual({
      dsn: TEST_DSN, release: undefined, environment: 'production', tracesSampleRate: DEFAULT_TRACES_SAMPLE_RATE,
    })
    expect(readSentryConfig(envOf({ SENTRY_DSN: TEST_DSN, SENTRY_RELEASE: '38-0@abc1234', SENTRY_ENVIRONMENT: 'staging' })()))
      .toMatchObject({ release: '38-0@abc1234', environment: 'staging' })
  })

  it.each([
    [undefined, 0.05], ['', 0.05], ['nope', 0.05], ['-1', 0.05], ['0', 0], ['0.1', 0.1], ['0.2', 0.2], ['0.5', 0.2], ['1', 0.2],
  ])('samples traces at SENTRY_TRACES_SAMPLE_RATE=%s → %s, never above 0.2', (raw, rate) => {
    expect(readSentryConfig(envOf({ SENTRY_DSN: TEST_DSN, SENTRY_TRACES_SAMPLE_RATE: raw })())?.tracesSampleRate).toBe(rate)
  })
})

describe('withSentry without SENTRY_DSN', () => {
  it('never loads the SDK and returns the handler response itself', async () => {
    const loadSdk = vi.fn(() => Promise.reject(new Error('must not load')))
    const response = new Response('ok', { status: 201 })
    const wrapped = sentryWith({}, loadSdk).wrap('profile-name', () => response)
    expect(await wrapped(request())).toBe(response)
    expect(await wrapped(request())).toBe(response)
    expect(loadSdk).not.toHaveBeenCalled()
  })

  it('throws the handler exception itself, so the runtime answers 500 as before', async () => {
    const error = new Error('boom')
    const wrapped = sentryWith({}, () => Promise.reject(new Error('must not load'))).wrap('friends', () => { throw error })
    await expect(wrapped(request())).rejects.toBe(error)
  })

  it('is what the runtime wrapper does when Deno has no SENTRY_DSN', async () => {
    vi.stubGlobal('Deno', { env: { get: () => undefined } })
    const response = new Response(null, { status: 204 })
    expect(await withSentry('push-send', () => response)(request())).toBe(response)
  })

  it('also works where there is no Deno global at all', async () => {
    vi.stubGlobal('Deno', undefined)
    const response = new Response('ok')
    expect(await withSentry('push-send', async () => response)(request())).toBe(response)
  })
})

describe('withSentry with SENTRY_DSN', () => {
  it('initialises once per isolate, with the defaults off and no PII', async () => {
    const { sdk, calls } = fakeSdk()
    const loadSdk = vi.fn(() => Promise.resolve(sdk))
    const sentry = sentryWith({ SENTRY_DSN: TEST_DSN, SENTRY_RELEASE: '38-0@abc1234', SENTRY_TRACES_SAMPLE_RATE: '0.9' }, loadSdk)
    const wrapped = sentry.wrap('friends', () => new Response('ok'))
    await Promise.all([wrapped(request()), wrapped(request()), sentry.wrap('friends', () => new Response('ok'))(request())])
    expect(loadSdk).toHaveBeenCalledTimes(1)
    expect(calls.init).toHaveLength(1)
    expect(calls.init[0]).toMatchObject({
      dsn: TEST_DSN,
      release: '38-0@abc1234',
      environment: 'production',
      sendDefaultPii: false,
      defaultIntegrations: false,
      tracesSampleRate: 0.2,
      enableLogs: true,
      initialScope: { tags: { surface: 'edge-function' } },
    })
    expect(calls.init[0].integrations).toEqual([
      { name: 'DenoServe' }, { name: 'ConsoleLogs', options: { levels: ['warn', 'error'] } },
    ])
  })

  it('tags each request with its function, traces it and flushes in the background', async () => {
    const kept: Promise<unknown>[] = []
    vi.stubGlobal('EdgeRuntime', { waitUntil: (task: Promise<unknown>) => { kept.push(task) } })
    const { sdk, calls } = fakeSdk()
    const response = new Response('ok')
    const wrapped = sentryWith({ SENTRY_DSN: TEST_DSN }, () => Promise.resolve(sdk)).wrap('woovi-status', () => response)
    expect(await wrapped(request('https://edge.test/functions/v1/woovi-status?id=1'))).toBe(response)
    expect(calls.tags).toEqual([['function', 'woovi-status']])
    expect(calls.spans).toEqual([{ name: 'POST /woovi-status', op: 'http.server', forceTransaction: true, status: 200 }])
    expect(calls.flushes).toEqual([FLUSH_TIMEOUT_MS])
    expect(kept).toHaveLength(1)
    expect(calls.exceptions).toEqual([])
    expect(calls.messages).toEqual([])
  })

  it.each([500, 502])('reports HTTP %i and returns the same response without reading its body', async (status) => {
    const { sdk, calls } = fakeSdk()
    const response = new Response('{"error":"internal"}', { status })
    const wrapped = sentryWith({ SENTRY_DSN: TEST_DSN }, () => Promise.resolve(sdk)).wrap('asaas-webhook', () => response)
    const answered = await wrapped(request())
    expect(answered).toBe(response)
    expect(answered.bodyUsed).toBe(false)
    expect(await answered.text()).toBe('{"error":"internal"}')
    expect(calls.messages).toEqual([{
      message: `asaas-webhook answered ${status}`,
      context: { level: 'error', tags: { status: String(status) }, fingerprint: ['edge-function-5xx', 'asaas-webhook', String(status)] },
    }])
  })

  it('reports a 5xx answer with a category once, apart from the others of that status', async () => {
    const { sdk, calls } = fakeSdk()
    const response = new Response('{"error":"refused"}', { status: 503 })
    const wrapped = sentryWith({ SENTRY_DSN: TEST_DSN }, () => Promise.resolve(sdk))
      .wrap('focus-invoice-reconcile', () => withFailureCategory(response, 'credential-refused'))
    const answered = await wrapped(request())
    expect(answered).toBe(response)
    expect(await answered.text()).toBe('{"error":"refused"}')
    expect(calls.messages).toEqual([{
      message: 'focus-invoice-reconcile answered 503: credential-refused',
      context: {
        level: 'error', tags: { status: '503', category: 'credential-refused' },
        fingerprint: ['edge-function-5xx', 'focus-invoice-reconcile', '503', 'credential-refused'],
      },
    }])
  })

  it('does not report a 4xx answer', async () => {
    const { sdk, calls } = fakeSdk()
    const wrapped = sentryWith({ SENTRY_DSN: TEST_DSN }, () => Promise.resolve(sdk))
      .wrap('stripe-webhook', () => new Response('bad signature', { status: 400 }))
    expect((await wrapped(request())).status).toBe(400)
    expect(calls.messages).toEqual([])
  })

  it('reports an unhandled exception and throws it again, untouched', async () => {
    const { sdk, calls } = fakeSdk()
    const error = new TypeError('cannot read properties of undefined')
    const wrapped = sentryWith({ SENTRY_DSN: TEST_DSN }, () => Promise.resolve(sdk)).wrap('multiplayer-room', async () => { throw error })
    await expect(wrapped(request())).rejects.toBe(error)
    expect(calls.exceptions).toEqual([error])
    expect(calls.flushes).toEqual([FLUSH_TIMEOUT_MS])
  })

  it('answers as before when the SDK cannot start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { sdk } = fakeSdk()
    const broken = { ...sdk, init: () => { throw new RangeError('bad dsn') } } as unknown as Sdk
    const response = new Response('ok')
    const wrapped = sentryWith({ SENTRY_DSN: TEST_DSN }, () => Promise.resolve(broken)).wrap('review-login', () => response)
    expect(await wrapped(request())).toBe(response)
    expect(warn).toHaveBeenCalledWith('[sentry] SDK did not start', 'RangeError')
  })

  it('answers as before when the SDK cannot load, and does not try again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const loadSdk = vi.fn(() => Promise.reject(new TypeError('module not found')))
    const response = new Response('ok')
    const wrapped = sentryWith({ SENTRY_DSN: TEST_DSN }, loadSdk).wrap('review-login', () => response)
    expect(await wrapped(request())).toBe(response)
    expect(await wrapped(request())).toBe(response)
    expect(loadSdk).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith('[sentry] SDK did not load', 'TypeError')
  })
})

describe('scrubText', () => {
  it('redacts an eight-digit order number and keeps shorter numbers', () => {
    expect(scrubText('order 12345678, batch 1234567')).toBe(`order ${REDACTED}, batch 1234567`)
  })

  it.each([
    ['an email', 'refund for jogador.teste+1@example.com failed'],
    ['a JWT', 'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl rejected'],
    ['a bearer token', 'Authorization: Bearer abc.def-ghi'],
    ['an account UUID', 'user 3f2b8c1e-9a4d-4e2f-8b7a-1c2d3e4f5a6b has no profile'],
    ['a formatted CPF', 'payer 123.456.789-09 refused'],
    ['a bare CPF', 'payer 12345678909 refused'],
    ['a formatted CNPJ', 'company 12.345.678/0001-95 refused'],
    ['a bare CNPJ', 'company 12345678000195 refused'],
    ['a card number', 'card 4242 4242 4242 4242 declined'],
    ['a dashed card number', 'card 4000-0566-5566-5556 declined'],
    ['a mobile phone', 'phone +55 11 98765-4321 invalid'],
    ['a local phone', 'phone (11) 98765-4321 invalid'],
    ['an IPv4 address', 'from 203.0.113.42 blocked'],
    ['a Stripe customer', 'customer cus_Nf0aBcD1234xyz missing'],
    ['a Stripe payment intent', 'pi_3NaBcDeFg123456 failed'],
    ['a Stripe event', 'evt_1NaBcDeFg123456 replayed'],
    ['a Stripe secret key', 'key sk_live_51AbCdEf0123456789 rejected'],
    ['a Stripe webhook secret', 'whsec_abc123def456ghi789 mismatch'],
    ['an Asaas key', 'key $aact_YTU5YTE0M2M2N2I4MTliNzk0YTI5N2U5MzdjNWZmNDQ6OjAwMDAwMDAwMDAwMDAwMDAwMDA6OiRhYWNoXzRlNTU1 rejected'],
    ['an Asaas payment', 'payment pay_080225913252 not found'],
    ['an AbacatePay billing', 'billing bill_12hY7aBcD3 expired'],
    ['an AbacatePay PIX charge', 'charge pix_char_mXTWdj6sABWnc4uL2Rh1r6tb unpaid'],
    ['an Apple transaction id', 'originalTransactionId 2000000123456789 unknown'],
    ['a Google purchase token', 'token opaque-token-up-to-150-characters.AO-J1OxBcd123efGHij456KLmn789 unknown'],
    ['a Discord id', 'member 123456789012345678 left'],
  ])('redacts %s', (_kind, text) => {
    const scrubbed = scrubText(text)
    expect(scrubbed).toContain(REDACTED)
    expect(scrubbed).not.toMatch(/\d{6,}|@example|eyJ|abc\.def|cus_N|pi_3|evt_1|sk_live|whsec|aact|pay_0|bill_1|pix_char|AO-J1/)
  })

  it.each([
    'replay-mismatch',
    'asaas-webhook answered 500',
    'TypeError: cannot read properties of undefined (reading \'id\')',
    '[stripe-webhook] signature check failed: missing-stripe-signature',
    'engine version 42 is older than 43',
    'room is full (8/8)',
    'abacatepay_webhook_queue',
    'multiplayerQuickPlayAdmission',
    'due 2026-12-21T14:39:00Z, took 1234 ms',
    'ENGINE_VERSION 43, fingerprint mismatch',
  ])('leaves the reason alone: %s', (text) => {
    expect(scrubText(text)).toBe(text)
  })
})

describe('scrubEvent', () => {
  it.each(['authorization', 'token', 'user', 'customer', 'card', 'cpf', 'email', 'ip', 'data'])(
    'redacts an opaque value under %s and keeps the same value under a safe key', (key) => {
      const event = scrubEvent({ extra: { [key]: 'sample', note: 'sample' } })
      expect(event.extra).toEqual({ [key]: REDACTED, note: 'sample' })
    },
  )

  it('redacts the log entry message and keeps its format placeholder', () => {
    const event = scrubEvent({ logentry: { message: 'retry for player@example.com: %s', params: ['timeout'] } })
    expect(event.logentry).toEqual({ message: `retry for ${REDACTED}: %s`, params: ['timeout'] })
  })

  it('drops the user, the IP, headers, cookies, query string and body of the request', () => {
    const event = scrubEvent({
      user: { id: '3f2b8c1e-9a4d-4e2f-8b7a-1c2d3e4f5a6b', email: 'player@example.com', ip_address: '203.0.113.42' },
      server_name: 'edge-host-1',
      request: {
        method: 'POST',
        url: 'https://project.supabase.co/functions/v1/stripe-webhook?email=player@example.com',
        headers: { authorization: 'Bearer eyJabc.eyJdef.sig', apikey: 'anon', cookie: 'sb=1', 'stripe-signature': 't=1,v1=abc' },
        cookies: { sb: '1' },
        query_string: 'email=player@example.com',
        data: '{"type":"invoice.paid","data":{"object":{"customer_email":"player@example.com"}}}',
        env: { REMOTE_ADDR: '203.0.113.42' },
      },
    } as AnyEvent)
    expect(event).toEqual({ request: { method: 'POST', url: 'https://project.supabase.co/functions/v1/stripe-webhook' } })
  })

  it('scrubs the message, exception values, breadcrumbs, extras, contexts and tags, keeping the trace ids', () => {
    const traceId = '0123456789abcdef0123456789abcdef'
    const event = scrubEvent({
      message: 'checkout failed for player@example.com',
      logentry: { message: 'payer %s', params: ['123.456.789-09'] },
      exception: { values: [{
        type: 'Error',
        value: 'customer cus_Nf0aBcD1234xyz has card 4242424242424242',
        stacktrace: { frames: [{ filename: 'index.ts', function: 'handler', vars: { email: 'player@example.com' } }] },
      }] },
      breadcrumbs: [{ message: 'GET https://api.asaas.com/v3/payments/pay_080225913252', data: { url: '/v3/customers/cus_000005219613' } }],
      extra: {
        payload: { id: 'evt_1NaBcDeFg123456', data: { object: { customer_email: 'player@example.com' } } },
        body: '{"pix":"00020126580014br.gov.bcb.pix"}',
        signature: 'v1=deadbeef',
        attempt: 2,
        orderNumber: 202612210001,
        note: 'retry for (11) 98765-4321',
      },
      contexts: {
        trace: { trace_id: traceId, span_id: '0123456789abcdef', data: { 'http.url': 'https://x.test/?email=player@example.com' } },
        response: { status_code: 500 },
        payer: { name: 'Jogador Teste' },
      },
      tags: { function: 'asaas-webhook', account: '3f2b8c1e-9a4d-4e2f-8b7a-1c2d3e4f5a6b', note: 'cpf 12345678909' },
    } as AnyEvent)
    const text = JSON.stringify(event)
    expect(text).not.toMatch(/example\.com|123\.456|cus_|4242|pay_0|evt_1|br\.gov|deadbeef|98765|Jogador|12345678909|202612210001/)
    expect(event.exception?.values?.[0].stacktrace?.frames?.[0]).toEqual({ filename: 'index.ts', function: 'handler' })
    expect(event.extra?.attempt).toBe(2)
    expect(event.extra?.payload).toBe(REDACTED)
    expect(event.extra?.body).toBe(REDACTED)
    expect(event.contexts?.trace?.trace_id).toBe(traceId)
    expect(event.contexts?.response).toEqual({ status_code: 500 })
    expect(event.tags).toMatchObject({ function: 'asaas-webhook', account: REDACTED })
  })

  it('scrubs the spans of a transaction', () => {
    const event = scrubEvent({
      type: 'transaction',
      transaction: 'POST /friends',
      spans: [{ span_id: 'a', trace_id: 'b', start_timestamp: 0, description: 'GET /rest/v1/profiles?id=eq.3f2b8c1e-9a4d-4e2f-8b7a-1c2d3e4f5a6b', data: { 'user.email': 'player@example.com' } }],
    } as AnyEvent)
    expect(JSON.stringify(event)).not.toMatch(/3f2b8c1e|example\.com/)
    expect(event.transaction).toBe('POST /friends')
  })
})

describe('the hooks given to the SDK', () => {
  async function hooks(now?: () => number) {
    const { sdk, calls } = fakeSdk()
    await sentryWith({ SENTRY_DSN: TEST_DSN }, () => Promise.resolve(sdk), now).wrap('friends', () => new Response('ok'))(request())
    const options = calls.init[0]
    return {
      beforeSend: options.beforeSend as unknown as Hook<AnyEvent>,
      beforeSendTransaction: options.beforeSendTransaction as unknown as Hook<AnyEvent>,
      beforeSendLog: options.beforeSendLog as unknown as Hook<Record<string, unknown>>,
      beforeBreadcrumb: options.beforeBreadcrumb as unknown as Hook<Record<string, unknown>>,
    }
  }

  it.each([
    ['encoded email', 'pilot%40example.test', ['pilot', '%40', 'example.test']],
    ['short purchase token', 'abcd.AO-J1OxBcd123efGHij456', ['abcd', 'AO-J1OxBcd123efGHij456']],
    ['long purchase token', 'abcd.AO-J1OxBcd123efGHij456KLmn789', ['abcd', 'AO-J1OxBcd123efGHij456KLmn789']],
  ] as const)('removes the complete %s from free text', async (_kind, value, markers) => {
    const { beforeSend, beforeSendLog } = await hooks()
    const message = `checkout for ${value} failed`
    const event = beforeSend({ exception: { values: [{ value: message }] } }, {})
    const log = beforeSendLog({ level: 'warn', message }, {})
    const output = JSON.stringify({ event, log })
    for (const marker of markers) expect(output).not.toContain(marker)
    const expected = `checkout for ${REDACTED} failed`
    expect(event?.exception?.values?.[0].value).toBe(expected)
    expect(log?.message).toBe(expected)
  })

  it('keeps paths and diagnostic text around URLs in all hooks', async () => {
    const { beforeSend, beforeSendLog, beforeBreadcrumb, beforeSendTransaction } = await hooks()
    const message = 'GET /pay?ref=SampleQ#SampleF via https://example.test/api?ref=RemoteQ#RemoteF failed'
    const expected = 'GET /pay via https://example.test/api failed'
    const event = beforeSend({
      message,
      exception: { values: [{ value: message }] },
      logentry: { message },
      breadcrumbs: [{ message }],
    }, {})
    const log = beforeSendLog({ level: 'warn', message }, {})
    const crumb = beforeBreadcrumb({ message, data: { url: '../retry#RetryF' } }, {})
    const transaction = beforeSendTransaction({
      type: 'transaction', transaction: message,
      spans: [{ span_id: 'a', trace_id: 'b', start_timestamp: 0, description: message, data: { url: '/retry?id=RetryQ' } }],
    }, {})
    const output = JSON.stringify({ event, log, crumb, transaction })
    for (const marker of ['SampleQ', 'SampleF', 'RemoteQ', 'RemoteF', 'RetryQ', 'RetryF']) {
      expect(output).not.toContain(marker)
    }
    expect(event?.message).toBe(expected)
    expect(event?.exception?.values?.[0].value).toBe(expected)
    expect(event?.logentry?.message).toBe(expected)
    expect(event?.breadcrumbs?.[0].message).toBe(expected)
    expect(log?.message).toBe(expected)
    expect(crumb).toMatchObject({ message: expected, data: { url: '../retry' } })
    expect(transaction?.transaction).toBe(expected)
    expect(transaction?.spans?.[0]).toMatchObject({ description: expected, data: { url: '/retry' } })
  })

  it('removes a query or fragment from a single path segment', async () => {
    const { beforeSendLog } = await hooks()
    const message = 'GET pay#BareFragment via pay?BareQuery failed'
    const log = beforeSendLog({ level: 'warn', message }, {})
    expect(JSON.stringify(log)).not.toMatch(/BareFragment|BareQuery/)
    expect(log?.message).toBe('GET pay via pay failed')
  })

  it('keeps diagnostic punctuation next to an embedded path', async () => {
    const { beforeSendLog } = await hooks()
    const message = 'Error#42 in order?.id (GET /checkout?ref=InsideQ#InsideF) failed'
    const log = beforeSendLog({ level: 'error', message }, {})
    expect(log?.message).toBe('Error#42 in order?.id (GET /checkout) failed')
  })

  it('keeps frame paths and positions without URL parameters', async () => {
    const { beforeSend } = await hooks()
    const position = { function: 'checkout', lineno: 37, colno: 12 }
    const frames = [{
      filename: '/app.ts?key=FrameQ#FrameF',
      abs_path: 'https://example.test/mod.ts?ref=AbsoluteQ#AbsoluteF',
      ...position,
    }, { filename: 'main.ts#LocalF', abs_path: 'file:///src/main.ts?v=LocalQ', ...position }]
    const event = beforeSend({ exception: { values: [{ stacktrace: { frames } }] } }, {})
    const output = JSON.stringify(event)
    for (const marker of ['FrameQ', 'FrameF', 'AbsoluteQ', 'AbsoluteF', 'LocalQ', 'LocalF']) {
      expect(output).not.toContain(marker)
    }
    expect(event?.exception?.values?.[0].stacktrace?.frames).toEqual([
      { filename: '/app.ts', abs_path: 'https://example.test/mod.ts', ...position },
      { filename: 'main.ts', abs_path: 'file:///src/main.ts', ...position },
    ])
  })

  it('beforeSendTransaction scrubs the transaction name and extra fields', async () => {
    const { beforeSendTransaction } = await hooks()
    const event = beforeSendTransaction({
      type: 'transaction', transaction: 'GET /friends/player@example.com', extra: { user: 'sample', attempt: 2 },
    }, {})
    expect(event).toEqual({
      type: 'transaction', transaction: `GET /friends/${REDACTED}`, extra: { user: REDACTED, attempt: 2 },
    })
  })

  it('beforeSend scrubs the event', async () => {
    const { beforeSend } = await hooks()
    expect(beforeSend({ message: 'no profile for player@example.com' }, {})).toEqual({ message: `no profile for ${REDACTED}` })
  })

  it(`beforeSend lets at most ${MAX_ERROR_EVENTS_PER_MINUTE} events a minute through, each problem once`, async () => {
    let time = 0
    const { beforeSend } = await hooks(() => time)
    const event = (n: number) => ({ exception: { values: [{ type: 'Error', value: `failure kind ${n}` }] } })
    expect(beforeSend(event(0), {})).not.toBeNull()
    expect(beforeSend(event(0), {})).toBeNull()
    for (let n = 1; n < MAX_ERROR_EVENTS_PER_MINUTE; n += 1) expect(beforeSend(event(n), {})).not.toBeNull()
    expect(beforeSend(event(999), {})).toBeNull()
    time = 59_999
    expect(beforeSend(event(1000), {})).toBeNull()
    time = 60_000
    expect(beforeSend(event(0), {})).not.toBeNull()
  })

  it('the same id in two messages is one problem once scrubbed', async () => {
    const { beforeSend } = await hooks()
    expect(beforeSend({ message: 'no room 3f2b8c1e-9a4d-4e2f-8b7a-1c2d3e4f5a6b' }, {})).not.toBeNull()
    expect(beforeSend({ message: 'no room 9a9a9a9a-9a4d-4e2f-8b7a-1c2d3e4f5a6b' }, {})).toBeNull()
  })

  it(`beforeSendLog keeps warn and error only, scrubbed, at most ${MAX_LOGS_PER_MINUTE} a minute`, async () => {
    const { beforeSendLog } = await hooks(() => 0)
    expect(beforeSendLog({ level: 'info', message: 'started' }, {})).toBeNull()
    expect(beforeSendLog({ level: 'debug', message: 'x' }, {})).toBeNull()
    expect(beforeSendLog({ level: 'warn', message: '[asaas-webhook] payer player@example.com', attributes: { email: 'player@example.com', 'sentry.origin': 'auto.log.console' } }, {}))
      .toEqual({ level: 'warn', message: `[asaas-webhook] payer ${REDACTED}`, attributes: { email: REDACTED, 'sentry.origin': 'auto.log.console' } })
    for (let n = 1; n < MAX_LOGS_PER_MINUTE; n += 1) expect(beforeSendLog({ level: 'error', message: `e${n}` }, {})).not.toBeNull()
    expect(beforeSendLog({ level: 'error', message: 'one too many' }, {})).toBeNull()
  })

  it('beforeBreadcrumb scrubs the crumb', async () => {
    const { beforeBreadcrumb } = await hooks()
    expect(beforeBreadcrumb({ message: 'fetch cus_Nf0aBcD1234xyz', data: { email: 'player@example.com' } }, {}))
      .toEqual({ message: `fetch ${REDACTED}`, data: { email: REDACTED } })
  })
})

describe('scrubLog and createBudget', () => {
  it('scrubLog drops logs below warn', () => {
    expect(scrubLog({ level: 'info', message: 'x' })).toBeNull()
    expect(scrubLog({ level: 'fatal', message: 'x' })).toEqual({ level: 'fatal', message: 'x', attributes: undefined })
  })

  it('a budget without fingerprints only counts', () => {
    const budget = createBudget(2, () => 0)
    expect([budget.admit(), budget.admit(), budget.admit()]).toEqual([true, true, false])
  })
})
