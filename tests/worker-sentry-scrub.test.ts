// What the Workers and the Pages Functions send to Sentry: the scrub, the per-isolate ceiling,
// nothing without the corresponding DSN, and the Pages middleware answering as before.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ERRORS_PER_MINUTE,
  LOGS_PER_MINUTE,
  MAX_TRACES_SAMPLE_RATE,
  REDACTED,
  SendBudget,
  eventFingerprint,
  scrubBreadcrumb,
  scrubEvent,
  scrubLog,
  scrubText,
  tracesSampleRate,
} from '../workers/shared/src/sentryScrub.ts'
import { localTraceRequest, sentryEnabled, workerSentryOptions } from '../workers/shared/src/sentry.ts'
import { envelopeTarget } from '../functions/_sentry'
import { CONTENT_SECURITY_POLICY, onRequest as onMiddleware } from '../functions/_middleware'

const JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhYmMifQ.c2lnbmF0dXJlLXZhbHVl'
const TICKET = 'v1.eyJ1c2VySWQiOiJhYmMiLCJjb2RlIjoiV1NBMjM0NSJ9.Zm9vYmFyYmF6cXV4MTIz'
const UUID = '0b6f1c8e-3f0a-4b1e-9c2d-7a5e8f9d1c2b'
const EMAIL = 'someone@example.com'
const SECRETS = [JWT, TICKET, UUID, EMAIL, 'WSA2345', 'ABCDEFG', 'super-secret', 'BCDFGH', 'pw-synthetic', 'cookie-synthetic', 'ticket-synthetic', 'fragment-synthetic', 'socket-synthetic']

function expectClean(value: unknown): void {
  const text = JSON.stringify(value)
  for (const secret of SECRETS) expect(text, secret).not.toContain(secret)
}

describe('scrubText', () => {
  it('takes out tokens, tickets, emails, account ids, room codes and query strings', () => {
    const text = `Bearer ${JWT} ticket ${TICKET} from ${EMAIL} account ${UUID} room WSA2345 and ABCDEFG at https://mp.example/v1/rooms/WSA2345/ws?ticket=abc&x=1`
    const out = scrubText(text)
    expectClean(out)
    expect(out).toBe(REDACTED)
    expect(out).not.toContain('?')
  })

  it('keeps diagnostic names and rejects arbitrary free text', () => {
    expect(scrubText('db-unavailable after 3 tries (HTTP 503)')).toBe(REDACTED)
    expect(scrubText('TypeError: bad input')).toBe(REDACTED)
    expect(scrubText('{"evt":"mp-room-account-deletions","note":"pw-synthetic"}')).toBe('mp-room-account-deletions')
  })
})

describe('scrubEvent', () => {
  it('drops the user, the headers, the body and the query, and scrubs message, exception, breadcrumbs and extras', () => {
    const event = scrubEvent({
      user: { id: UUID, email: EMAIL, ip_address: '198.51.100.7' },
      server_name: 'host',
      request: { method: 'GET', url: `https://mp.example/v1/whoami?email=${EMAIL}`, headers: { authorization: `Bearer ${JWT}`, cookie: 'sb=super-secret' }, cookies: { sb: 'super-secret' }, data: { ticket: TICKET }, query_string: `email=${EMAIL}` },
      message: `failed for ${EMAIL}`,
      exception: { values: [{ type: 'Error', value: `room WSA2345 refused ${TICKET}`, stacktrace: { frames: [{ filename: 'index.js', vars: { token: JWT } }] } }] },
      breadcrumbs: [{ category: 'console', message: `seat ${UUID}`, data: { arguments: [`user ${EMAIL}`], extra: 'super-secret' } }],
      extra: { ticket: TICKET, note: `code ABCDEFG`, nested: { authorization: JWT } },
      contexts: { trace: { data: { 'http.url': `https://mp.example/v1/rooms/WSA2345/ws?ticket=${TICKET}` } } },
    }, { surface: 'worker', worker: 'mp-api' })
    expectClean(event)
    const e = event as Record<string, unknown>
    expect(e.user).toBeUndefined()
    expect(e.server_name).toBeUndefined()
    expect(e.request).toEqual({ method: 'GET', url: '/v1/whoami' })
    expect(e.tags).toMatchObject({ surface: 'worker', worker: 'mp-api' })
  })

  it('the volume alert keeps its name and its counts, and nothing else of its context', () => {
    const counts = {
      rooms: 3, rooms_inserted: 3, rooms_unreported: 1, reported_seats: 0, results: 0, moderations: 0,
      changes: 4, changes_irregular: 2, additions: 5, name_resets: 1,
      limit_rooms: 0, limit_unreported: 0, limit_results: 0, limit_moderations: 0,
      limit_changes: 6000, limit_changes_irregular: 0, limit_additions: 800, limit_name_resets: 20, window_minutes: 60,
    }
    const event = scrubEvent({
      message: 'mp-room-writer-volume-exceeded',
      level: 'error',
      contexts: { writer_volume: { ...counts, room: 'WSA2345', account: UUID, [EMAIL]: 1 }, other: { rooms: 3 } },
    }, { surface: 'worker', worker: 'mp-api' }) as Record<string, unknown>
    expectClean(event)
    expect(event.message).toBe('mp-room-writer-volume-exceeded')
    expect(event.level).toBe('error')
    expect(event.contexts).toEqual({ writer_volume: counts })

    // A count is a whole number from 0 on: a text, a fraction or a negative number is not one.
    const odd = scrubEvent({
      message: 'mp-room-writer-volume-exceeded',
      contexts: { writer_volume: { rooms: 'WSA2345', results: 1.5, moderations: -1, limit_rooms: Number.NaN, rooms_inserted: { code: 'WSA2345' }, window_minutes: 60 } },
    }) as Record<string, unknown>
    expectClean(odd)
    expect(odd.contexts).toEqual({ writer_volume: { window_minutes: 60 } })
    // No other event may carry the context.
    expect((scrubEvent({ message: 'mp-api-error', contexts: { writer_volume: counts } }) as Record<string, unknown>).contexts).toBeUndefined()
    expect(scrubText('mp-room-writer-volume-unmeasured')).toBe('mp-room-writer-volume-unmeasured')
  })

  it('scrubs nested request fields, stack URLs and free-form addresses', () => {
    const clean = scrubEvent({
      extra: { headers: { custom: 'super-secret' }, user: { name: 'super-secret' }, websocketMessage: 'super-secret' },
      message: 'client 198.51.100.7 room 1234567',
      exception: { values: [{ type: EMAIL, stacktrace: { frames: [{ filename: 'index.js?x=super-secret' }] } }] },
    })
    expectClean(clean)
    expect(clean.message).not.toContain('198.51.100.7')
    expect(clean.message).not.toContain('1234567')
  })

  it('discards keys, envelope metadata, arbitrary spans and console arguments', () => {
    const secret = 'cookie=cookie-synthetic ticket=ticket-synthetic password=pw-synthetic BCDFGH'
    const fields = { [secret]: secret, frame: 'socket-synthetic' }
    expectClean(scrubEvent({
      message: secret, logentry: { message: secret, params: [fields] }, tags: fields,
      sdkProcessingMetadata: { dynamicSamplingContext: fields }, fingerprint: [secret],
      transaction: '/multi/BCDFGH', contexts: { trace: { data: fields }, ws: fields },
      spans: [{ op: secret, description: secret, data: fields }],
      breadcrumbs: [{ category: 'console', message: secret, data: { arguments: [fields] } }],
    }))
    expectClean(scrubLog({ level: 'warn', message: secret, attributes: fields }))
  })

  it('never sends a WebSocket breadcrumb', () => {
    expect(scrubBreadcrumb({ category: 'websocket', message: '{"type":"hello"}' })).toBeNull()
    expect(scrubBreadcrumb({ category: 'fetch', data: { url: `https://x.example/a?t=${JWT}`, method: 'GET', status_code: 200, body: 'x' } })).toEqual({ category: 'fetch', data: { url: '/:unknown', method: 'GET', status_code: 200 } })
  })
})

describe('scrubLog', () => {
  it('sends warn and error only, scrubbed, keeping only trusted configuration', () => {
    expect(scrubLog({ level: 'info', message: 'hi' })).toBeNull()
    expect(scrubLog({ level: 'fatal', message: 'hi' })).toBeNull()
    expectClean(scrubLog({ level: 'error', message: 'failed', attributes: { 'sentry.message.parameter.0': EMAIL } }))
    expect(scrubLog({ level: 'debug', message: 'hi' })).toBeNull()
    const log = scrubLog({ level: 'warn', message: `retry for ${UUID}`, attributes: { 'sentry.release': 'abcdef0123456789abcdef', userId: UUID, note: `room WSA2345` } }, { surface: 'worker', 'sentry.release': 'abcdef0123456789abcdef' })
    expectClean(log)
    expect(log?.attributes).not.toHaveProperty('userId')
    expect(log).toMatchObject({ level: 'warn', attributes: { 'sentry.release': 'abcdef0123456789abcdef', surface: 'worker' } })
  })
})

describe('traces', () => {
  it('takes no incoming decision, random value or trace metadata into the SDK', async () => {
    const request = localTraceRequest(new Request('https://example.invalid/v1/rooms', {
      method: 'POST', body: 'sample', headers: { 'sentry-trace': 'parent', baggage: 'sentry-sample_rand=0', authorization: 'test' },
    }))
    expect(request.headers.get('sentry-trace')).toBeNull()
    expect(request.headers.get('baggage')).toBeNull()
    expect(request.headers.get('authorization')).toBe('test')
    expect(await request.text()).toBe('sample')
  })

  it.each([
    [undefined, 0.019, true], [undefined, 0.02, false], ['0', 0, false], ['1', 0.099, true], ['1', 0.1, false],
  ] as const)('decides locally at %s with draw %s', (rate, draw, expected) => {
    const options = workerSentryOptions({ SENTRY_TRACES_SAMPLE_RATE: rate }, 'mp-api', undefined, () => draw)
    for (const parentSampled of [true, false]) {
      expect(options.tracesSampler?.({ parentSampled, parentSampleRate: Number(parentSampled), name: 'test', attributes: {}, inheritOrSampleWith: () => Number(parentSampled) })).toBe(expected)
    }
  })

  it('samples 2% by default and never more than 10%', () => {
    expect(tracesSampleRate(undefined)).toBe(0.02)
    expect(tracesSampleRate('')).toBe(0.02)
    expect(tracesSampleRate('nope')).toBe(0.02)
    expect(tracesSampleRate('0.05')).toBe(0.05)
    expect(tracesSampleRate('1')).toBe(MAX_TRACES_SAMPLE_RATE)
    expect(tracesSampleRate('-1')).toBe(0)
  })
})

describe('SendBudget', () => {
  it('lets through 30 errors a minute, then none until the next minute', () => {
    let now = 120_000
    const budget = new SendBudget(ERRORS_PER_MINUTE, () => now)
    const admitted = Array.from({ length: 40 }, (_, index) => budget.admit(`error-${index}`)).filter(Boolean)
    expect(admitted).toHaveLength(30)
    now += 60_000
    expect(budget.admit('error-new')).toBe(true)
  })

  it('sends one event per fingerprint per minute', () => {
    let now = 0
    const budget = new SendBudget(ERRORS_PER_MINUTE, () => now)
    const event = { exception: { values: [{ type: 'Error', value: `boom for ${UUID}`, stacktrace: { frames: [{ filename: 'a.js', function: 'f', lineno: 3 }] } }] } }
    const other = { exception: { values: [{ type: 'Error', value: `boom for ${UUID.replace('0b', '1c')}`, stacktrace: { frames: [{ filename: 'a.js', function: 'f', lineno: 3 }] } }] } }
    // The same error for another account is the same error.
    expect(eventFingerprint(event)).toBe(eventFingerprint(other))
    expect(budget.admit(eventFingerprint(event))).toBe(true)
    expect(budget.admit(eventFingerprint(other))).toBe(false)
    now += 60_000
    expect(budget.admit(eventFingerprint(event))).toBe(true)
  })
})

describe('workerSentryOptions', () => {
  it('without SENTRY_DSN the SDK is off and the Worker bypasses it', () => {
    expect(sentryEnabled({})).toBe(false)
    expect(sentryEnabled({ SENTRY_DSN: '  ' })).toBe(false)
    const options = workerSentryOptions({}, 'mp-api')
    expect(options.enabled).toBe(false)
    expect(options.dsn).toBeUndefined()
  })

  it('with SENTRY_DSN: no personal data, the ceiling and the tags of the Worker', () => {
    const errors = new SendBudget(1, () => 0)
    const logs = new SendBudget(1, () => 0)
    const options = workerSentryOptions({ SENTRY_DSN: 'https://key@ingest.invalid/1', SENTRY_TRACES_SAMPLE_RATE: '0.5' }, 'mp-rooms', { errors, logs })
    expect(options.enabled).toBe(true)
    expect(options.tracesSampleRate).toBe(MAX_TRACES_SAMPLE_RATE)
    expect(options.dataCollection).toMatchObject({ userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false })
    const hint = {}
    const first = options.beforeSend?.({ type: undefined, message: `seat ${UUID}`, user: { id: UUID } }, hint) as unknown as Record<string, unknown>
    expectClean(first)
    expect(first.tags).toEqual({ surface: 'worker', worker: 'mp-rooms' })
    expect(options.beforeSend?.({ type: undefined, message: 'another' }, hint)).toBeNull()
    expect(options.beforeSendLog?.({ level: 'info', message: 'x', attributes: {} } as never)).toBeNull()
  })
})

describe('Pages Functions', () => {
  const pages = { SENTRY_PAGES_DSN: 'https://pages@pages.invalid/42', SENTRY_TRACES_SAMPLE_RATE: '0' }
  const tunnel = { SENTRY_DSN: 'https://web@web.invalid/13' }
  const request = new Request(`https://site.invalid/multi/BCDFGH?ticket=${TICKET}#fragment-synthetic`, {
    method: 'POST', headers: { authorization: `Bearer ${JWT}`, cookie: 'sb=super-secret' }, body: 'super-secret',
  })

  function collector() {
    const send = vi.fn<typeof fetch>(async () => new Response('{}'))
    vi.stubGlobal('fetch', send)
    const waits: Promise<unknown>[] = []
    const run = (env: object, status = 200, waitUntil = (task: Promise<unknown>) => { waits.push(task) }) =>
      onMiddleware({ request, env, next: async () => new Response('ok', { status }), waitUntil } as never)
    return { send, waits, run }
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('reads the envelope endpoint from the DSN, and refuses what is not one', () => {
    expect(envelopeTarget('https://key@ingest.invalid/42')?.url).toBe('https://ingest.invalid/api/42/envelope/')
    expect(envelopeTarget('https://key@ingest.invalid/prefix/42')?.url).toBe('https://ingest.invalid/prefix/api/42/envelope/')
    expect(envelopeTarget('https://ingest.invalid/42')).toBeNull()
    expect(envelopeTarget('not a url')).toBeNull()
  })

  it('never falls back to the tunnel for errors, logs or traces', async () => {
    const { send, run, waits } = collector()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const failure = new Error('upstream')
    for (const env of [{}, tunnel, { ...tunnel, SENTRY_PAGES_DSN: ' ' }, { ...tunnel, SENTRY_PAGES_DSN: 'invalid' }]) {
      await run(env, 503)
      await expect(onMiddleware({ request, env, next: () => { throw failure } } as never)).rejects.toBe(failure)
    }
    expect(send).not.toHaveBeenCalled()
    expect(waits).toHaveLength(0)
  })

  it('sends scrubbed error, trace and log envelopes only to Pages with one trace ID', async () => {
    const { send, waits } = collector()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const env = { ...tunnel, ...pages, SENTRY_TRACES_SAMPLE_RATE: '1', SENTRY_ENVIRONMENT: 'test', SENTRY_RELEASE: 'test-release' }
    const failure = new Error(`password=pw-synthetic cookie=cookie-synthetic ticket=ticket-synthetic socket-synthetic no room WSA2345 for ${EMAIL} ${UUID} ${TICKET} Bearer ${JWT}`)
    const ctx = { request, env, next: () => { throw failure }, waitUntil: (task: Promise<unknown>) => waits.push(task) }
    await expect(onMiddleware(ctx as never)).rejects.toBe(failure)
    expect(waits.length).toBeGreaterThan(0)
    await Promise.all(waits)
    const items = new Map<string, unknown>()
    for (const [url, init] of send.mock.calls) {
      expect(url).toBe('https://pages.invalid/api/42/envelope/')
      expect(new Headers(init?.headers).get('x-sentry-auth')).toContain('sentry_key=pages,')
      const body = String(init?.body)
      expectClean(body)
      expect(body).not.toMatch(/web.invalid|ticket=|authorization|cookie/)
      const [, header, payload] = body.trim().split('\n')
      const item = JSON.parse(header) as { type: string }
      if (item.type === 'log') expect(item).toMatchObject({ item_count: 1, content_type: 'application/vnd.sentry.items.log+json' })
      items.set(item.type, JSON.parse(payload) as unknown)
    }
    expect([...items.keys()].sort()).toEqual(['event', 'log', 'transaction'])
    expect(items.get('event')).toMatchObject({ request: { method: 'POST', url: '/multi/:id' } })
    const traceId = (items.get('transaction') as { contexts: { trace: { trace_id: string } } }).contexts.trace.trace_id
    expect(traceId).toMatch(/^[0-9a-f]{32}$/)
    const common = { tags: { surface: 'pages-function' }, environment: 'test', release: 'test-release', contexts: { trace: { trace_id: traceId } } }
    expect(items.get('event')).toMatchObject({ ...common, exception: { values: [{ value: expect.stringContaining(REDACTED) }] } })
    expect(items.get('transaction')).toMatchObject({ ...common, type: 'transaction', contexts: { trace: { status: 'internal_error' } } })
    expect(items.get('log')).toMatchObject({ version: 2, items: [{ level: 'error', trace_id: traceId, attributes: { surface: { value: 'pages-function' } } }] })
  })

  it('samples successful requests at 2% by default, caps at 10% and preserves CSP', async () => {
    const { send, run, waits } = collector()
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.019)
    const env = { SENTRY_PAGES_DSN: pages.SENTRY_PAGES_DSN }
    const plain = await run({})
    const traced = await run(env)
    expect([...traced.headers]).toEqual([...plain.headers])
    expect(traced.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY)
    expect(await traced.text()).toBe('ok')
    random.mockReturnValue(0.02)
    await run(env)
    random.mockReturnValue(0.1)
    await run({ ...env, SENTRY_TRACES_SAMPLE_RATE: '1' })
    random.mockReturnValue(0)
    await run(pages)
    await Promise.all(waits)
    expect(send).toHaveBeenCalledTimes(1)
    expect(String(send.mock.calls[0][1]?.body)).toContain('"type":"transaction"')
    expectClean(send.mock.calls[0][1]?.body)
  })

  it('deduplicates thrown errors and their logs independently of trace sampling', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(60_000)
    const { send, waits } = collector()
    const failure = new Error('duplicate')
    const ctx = { request, env: pages, next: () => { throw failure }, waitUntil: (task: Promise<unknown>) => waits.push(task) }
    for (let i = 0; i < 2; i++) await expect(onMiddleware(ctx as never)).rejects.toBe(failure)
    await Promise.all(waits)
    expect(send).toHaveBeenCalledTimes(2)
    expect(String(send.mock.calls[0][1]?.body)).toContain('"type":"event"')
    expect(String(send.mock.calls[1][1]?.body)).toContain('"type":"log"')
  })

  it('limits warn and error logs per isolate without reading response bodies', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(120_000)
    const { send, run, waits } = collector()
    await run(pages, 200)
    await run(pages, 429)
    for (let i = 0; i < LOGS_PER_MINUTE; i++) await run(pages, 503)
    await Promise.all(waits)
    expect(send).toHaveBeenCalledTimes(LOGS_PER_MINUTE)
    expect(String(send.mock.calls[0][1]?.body)).toContain('"level":"warn"')
    expect(String(send.mock.calls[1][1]?.body)).toContain('"level":"error"')
    for (const [, init] of send.mock.calls) expectClean(init?.body)
  })

  it.each(['fetch', 'rejection', 'refusal', 'waitUntil', 'stack'])('preserves the original failure if %s fails', async (source) => {
    const { send, waits, run } = collector()
    const failure = new Error(`original ${source}`)
    const fail = () => { throw new Error('report failed') }
    if (source === 'fetch') send.mockImplementation(fail)
    if (source === 'rejection') send.mockRejectedValue(new Error('network'))
    if (source === 'refusal') send.mockResolvedValue(new Response(null, { status: 403 }))
    if (source === 'stack') Object.defineProperty(failure, 'stack', { get: fail })
    const waitUntil = source === 'waitUntil' ? fail : (task: Promise<unknown>) => { waits.push(task) }
    await expect(onMiddleware({ request, env: pages, next: () => { throw failure }, waitUntil } as never)).rejects.toBe(failure)
    expect((await run(pages, 503, waitUntil)).status).toBe(503)
    await Promise.all(waits)
    expect(send).toHaveBeenCalled()
  })
})
