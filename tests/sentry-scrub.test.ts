import { describe, expect, it } from 'vitest'
import type { Breadcrumb, ErrorEvent, Log } from '@sentry/browser'
import {
  REDACTED,
  createEventGate,
  createLogGate,
  scrubBreadcrumb,
  scrubEvent,
  scrubLog,
  scrubSpan,
  scrubText,
  scrubUrl,
  type StreamedSpanJSON,
} from '../src/sentryScrub'
import { SAME_ORIGIN_ONLY, sentryOptions } from '../src/sentryClient'
import type { SentrySettings } from '../src/sentry'
import { maskPath } from '../src/telemetryPath'

// Fake values only: shaped like the real thing, never real.
const EMAIL = 'jogador.teste@example.com'
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXRlc3Q'
const UUID = '3f2b8c1e-9d4a-4c7b-8e2f-1a2b3c4d5e6f'
const ACCOUNT_ID = '9876543210'

describe('sentry text scrubbing', () => {
  it.each([
    ['an e-mail', `save failed for ${EMAIL}`, EMAIL],
    ['a JWT', `token ${JWT} expired`, JWT],
    ['a Bearer token', 'Authorization failed: Bearer abc.def-123', 'abc.def-123'],
    ['a UUID', `room ${UUID} not found`, UUID],
    ['an account id', `account ${ACCOUNT_ID} missing`, ACCOUNT_ID],
    ['a CPF', 'cpf 123.456.789-09 rejected', '123.456.789-09'],
    ['a phone number', 'call +55 11 91234-5678 now', '+55 11 91234-5678'],
    ['a secret pair', 'refresh_token=abc123def456 invalid', 'abc123def456'],
    ['a provider key', 'key sk_test_1234567890abcdef leaked', 'sk_test_1234567890abcdef'],
    ['a long opaque id', 'session 4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a', '4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a'],
  ])('redacts %s', (_name, text, secret) => {
    const out = scrubText(text)
    expect(out).not.toContain(secret)
    expect(out).toContain(REDACTED)
  })

  it('keeps ordinary error text readable', () => {
    for (const text of ['Failed to fetch', 'Cannot read properties of undefined (reading \'id\')', 'Loading chunk 12 failed', 'version 2026-12-21']) {
      expect(scrubText(text)).toBe(text)
    }
  })

  it('strips the query string and the fragment of URLs', () => {
    expect(scrubUrl(`https://38zero.com.br/multi/ABC?email=${EMAIL}#access_token=${JWT}`)).toBe('https://38zero.com.br/multi/:code')
    expect(scrubText(`GET https://api.example.invalid/x?code=abc&state=def failed`)).toBe('GET https://api.example.invalid/x failed')
  })

  it.each([
    ['a repeated slash', '/multi//BCDFGH', '/multi/:code'],
    ['a repeated slash after a host', 'https://38zero.com.br//multi///BCDFGH', 'https://38zero.com.br/multi/:code'],
    ['encoded slashes', '%2Fmulti%2FBCDFGH', '/multi/:code'],
    ['encoded slashes in lower case', 'next=%2fmulti%2fBCDFGH', 'next=/multi/:code'],
    ['slashes encoded twice', '%252Fmulti%252FBCDFGH', '/multi/:code'],
    ['JSON-escaped slashes', String.raw`{"url":"https:\/\/38zero.com.br\/multi\/BCDFGH"}`, '{"url":"https://38zero.com.br/multi/:code"}'],
    ['JSON-escaped slashes inside another JSON string', String.raw`https:\\/\\/38zero.com.br\\/multi\\/BCDFGH`, 'https://38zero.com.br/multi/:code'],
    ['slashes escaped by four JSON strings', '/multi/BCDFGH'.replaceAll('/', `${'\\'.repeat(8)}/`), '/multi/:code'],
    ['another route word and a repeated slash', '/s//multi/BCDFGH', '/s/:code/:code'],
    ['another route word and an encoded slash', '/liga%2Fv1/rooms/BCDFGH', '/liga/:key/rooms/:code'],
    ['a segment after the public room list', '/v1/rooms/public/BCDFGH', '/v1/rooms/public/:code'],
    ['a segment after the own room list', '/v1/rooms/mine/BCDFGH/ws', '/v1/rooms/mine/:code/ws'],
    ['three extra segments', 'https://38zero.com.br/a/b/c/multi/BCDFGH', 'https://38zero.com.br/a/b/c/multi/:code'],
    ['many extra segments', '/one/two/three/four/five/six/v1/rooms/BCDFGH/ticket', '/one/two/three/four/five/six/v1/rooms/:code/ticket'],
  ])('masks a room code behind %s', (_name, url, masked) => {
    expect(scrubText(`GET ${url} failed`)).toBe(`GET ${masked} failed`)
    const crumb = scrubBreadcrumb({ category: 'fetch', data: { method: 'GET', url, status_code: 500 } })
    expect(JSON.stringify(crumb)).not.toContain('BCDFGH')
  })

  it('masks a room code behind a room list in any letter case', () => {
    expect(maskPath('/V1/Rooms/PUBLIC/BCDFGH')).toBe('/v1/rooms/PUBLIC/:code')
  })

  it('reads JSON-escaped slashes before it takes the path of a breadcrumb', () => {
    const url = String.raw`\\/multi\\/BCDFGH`
    expect(scrubBreadcrumb({ category: 'navigation', data: { from: url, to: '/' } })?.data).toEqual({ from: '/multi/:code', to: '/' })
  })

  it.each([
    ['an e-mail with an encoded slash', 'user%2Ftag@example.com', REDACTED],
    ['an e-mail with a slash encoded twice', 'user%252Ftag@example.com', REDACTED],
    ['two e-mails in a row', 'one@example.com_two@example.com', `${REDACTED}${REDACTED}`],
    ['letters after an encoded slash', `%2F${'abcdefgh'.repeat(4)}`, `/${REDACTED}`],
    ['letters after an encoded slash in lower case', `%2f${'abcdefgh'.repeat(4)}`, `/${REDACTED}`],
    ['letters after a slash encoded twice', `%252F${'abcdefg'.repeat(4)}`, `/${REDACTED}`],
  ])('redacts the whole of %s', (_name, text, redacted) => {
    expect(scrubText(`GET ${text} failed`)).toBe(`GET ${redacted} failed`)
    const crumb = scrubBreadcrumb({ category: 'fetch', data: { method: 'GET', url: `/x/${text}`, status_code: 500 } })
    expect(crumb?.data?.url).toBe(`/x/${redacted}`.replace('//', '/'))
  })

  it('keeps a file name just under the opaque length after an encoded slash', () => {
    expect(scrubText('GET /assets%2FCampaignSeasonOverviewBracket.js failed')).toBe('GET /assets/CampaignSeasonOverviewBracket.js failed')
  })

  it('leaves the user name and password of a URL out of a breadcrumb', () => {
    const crumb = scrubBreadcrumb({ category: 'fetch', data: { method: 'GET', url: 'https://user:pw@h.example.com/multi/BCDFGH', status_code: 500 } })
    expect(crumb?.data?.url).toBe('/multi/:code')
  })

  it('keeps the room lists readable', () => {
    for (const path of ['/v1/rooms/public', '/v1/rooms/mine', '/v1/rooms/public/', 'https://mp-api.example.invalid/v1/rooms/public']) {
      expect(scrubText(`GET ${path} failed`)).toBe(`GET ${path} failed`)
    }
  })

  // These texts take milliseconds. Quadratic work takes 15 seconds or more, which the 60-second
  // timeout of the suite may let through.
  const LINEAR_WORK_MS = 5_000

  it('masks a room code at the end of a very long path', () => {
    const prefix = '/a'.repeat(50_000)
    expect(scrubText(`${prefix}/multi/BCDFGH`) === `${prefix}/multi/:code`).toBe(true)
  }, LINEAR_WORK_MS)

  it('reads a very long run of encoded slashes once', () => {
    expect(scrubText('%2F'.repeat(60_000)) === '/'.repeat(60_000)).toBe(true)
  }, LINEAR_WORK_MS)

  it.each([
    ['encoded spaces', 'a%20', 60_000],
    ['words with a dash and no digit', 'a-', 100_000],
    ['digits with a dash and no letter', '1-', 100_000],
    ['token headers with no payload', 'eyJabcde-', 50_000],
  ])('reads a very long run of %s once and masks what follows it', (_name, unit, times) => {
    const run = unit.repeat(times)
    const text = scrubText(`${run} ${EMAIL} ${JWT} /multi/BCDFGH`)
    expect(text === `${run} ${REDACTED} ${REDACTED} /multi/:code`).toBe(true)
  }, LINEAR_WORK_MS)
})

function errorEvent(extra: Partial<ErrorEvent> = {}): ErrorEvent {
  return { type: undefined, event_id: 'e1', ...extra } as ErrorEvent
}

describe('sentry event scrubbing', () => {
  it('redacts PII in the message, the exception, the breadcrumbs and the extras', () => {
    const event = scrubEvent(errorEvent({
      message: `failed for ${EMAIL}`,
      exception: { values: [{ type: 'Error', value: `user ${UUID} token ${JWT}`, stacktrace: { frames: [
        { filename: 'https://38zero.com.br/assets/index.js?v=1', function: 'f', lineno: 1, colno: 2, vars: { email: EMAIL }, context_line: EMAIL },
      ] } }] },
      breadcrumbs: [
        { category: 'navigation', data: { from: '/s/abc?ref=x', to: `/multi/${UUID}?email=${EMAIL}` } },
        { category: 'console', message: EMAIL },
        { category: 'ui.input', message: 'input[name=email]' },
        { category: 'ui.click', message: 'button' },
        { category: 'fetch', data: { method: 'post', url: `/api/x?token=${JWT}`, status_code: 500 } },
        { category: 'fetch', data: { method: 'get', url: '/api/ok', status_code: 200 } },
      ],
      extra: { account: ACCOUNT_ID, nested: { note: `mail ${EMAIL}` } },
      tags: { room: UUID },
    }))
    const json = JSON.stringify(event)
    for (const secret of [EMAIL, UUID, JWT, ACCOUNT_ID, '?v=1', 'ref=x']) expect(json).not.toContain(secret)
    expect(event.message).toBe(`failed for ${REDACTED}`)
    expect(event.exception?.values?.[0].value).toBe(`user ${REDACTED} token ${REDACTED}`)
    const frame = event.exception?.values?.[0].stacktrace?.frames?.[0]
    expect(frame?.filename).toBe('https://38zero.com.br/assets/index.js')
    expect(frame?.vars).toBeUndefined()
    expect(frame?.context_line).toBeUndefined()
    expect(event.breadcrumbs).toEqual([
      { category: 'navigation', timestamp: undefined, data: { from: '/s/:code', to: '/multi/:code' } },
      { category: 'fetch', timestamp: undefined, level: 'error', type: 'http', data: { method: 'POST', url: '/api/x', status_code: 500 } },
    ])
    expect(event.extra).toEqual({ account: REDACTED, nested: { note: `mail ${REDACTED}` } })
    expect(event.tags).toEqual({ room: REDACTED })
  })

  it('drops the user, cookies, headers and the query of the request', () => {
    const event = scrubEvent(errorEvent({
      user: { id: ACCOUNT_ID, email: EMAIL, ip_address: '203.0.113.9' },
      server_name: 'host',
      request: {
        url: `https://38zero.com.br/?email=${EMAIL}`,
        headers: { Cookie: 'sb=1', Referer: `https://38zero.com.br/?email=${EMAIL}` },
        cookies: { sb: '1' },
        query_string: `email=${EMAIL}`,
      },
      contexts: { user: { id: ACCOUNT_ID }, trace: { trace_id: 'abc', span_id: 'def' }, app: { note: EMAIL } },
    }))
    expect(event.user).toBeUndefined()
    expect(event.server_name).toBeUndefined()
    expect(event.request).toEqual({ url: 'https://38zero.com.br/' })
    expect(event.contexts?.user).toBeUndefined()
    expect(event.contexts?.trace).toEqual({ trace_id: 'abc', span_id: 'def' })
    expect(JSON.stringify(event)).not.toContain(EMAIL)
  })
})

describe('sentry breadcrumbs', () => {
  it('keeps only navigations and failed requests', () => {
    const crumbs: Breadcrumb[] = [
      { category: 'console', level: 'warning', message: 'x' },
      { category: 'ui.click', message: 'div' },
      { category: 'ui.input', message: 'input' },
      { category: 'sentry.event', message: 'x' },
      { category: 'xhr', data: { method: 'GET', url: '/a', status_code: 204 } },
    ]
    for (const crumb of crumbs) expect(scrubBreadcrumb(crumb)).toBeNull()
    expect(scrubBreadcrumb({ category: 'xhr', data: { method: 'GET', url: 'https://h.example.invalid/a?b=1' } }))
      .toMatchObject({ type: 'http', data: { method: 'GET', url: '/a', status_code: undefined } })
    for (const url of ['38zero.com.br/multi/BCDFGH', 'https://mp-api.example.invalid/v1/rooms/BCDFGH/ticket']) {
      expect(JSON.stringify(scrubBreadcrumb({ category: 'fetch', data: { method: 'GET', url, status_code: 500 } }))).not.toContain('BCDFGH')
    }
  })
})

describe('sentry logs and spans', () => {
  it('sends only warn and error logs, scrubbed', () => {
    const log = (level: Log['level']): Log => ({ level, message: `x ${EMAIL}`, attributes: { 'sentry.message.parameter.0': EMAIL, 'user.id': ACCOUNT_ID, where: UUID } })
    for (const level of ['trace', 'debug', 'info', 'fatal'] as const) expect(scrubLog(log(level))).toBeNull()
    for (const level of ['warn', 'error'] as const) {
      expect(scrubLog(log(level))).toEqual({ level, message: `x ${REDACTED}`, attributes: { where: REDACTED } })
    }
  })

  it('drops the query, fragment, user and client address of spans', () => {
    const span = {
      name: `GET /multi/${UUID}`,
      attributes: { 'url.query': `?email=${EMAIL}`, 'url.fragment': 'x', 'user.id': ACCOUNT_ID, 'client.address': '203.0.113.9', 'url.full': `https://38zero.com.br/s/x?email=${EMAIL}` },
    } as unknown as StreamedSpanJSON
    expect(scrubSpan(span)).toEqual({ name: 'GET /multi/:code', attributes: { 'url.full': 'https://38zero.com.br/s/:code' } })
  })
})

describe('sentry span attributes', () => {
  it('sends only the listed ones, on the span and on its links', () => {
    const attributes = {
      'browser.web_vital.inp.value': 120,
      'browser.web_vital.inp.target': 'button[aria-label="Copiar BCDFGH"]',
      'browser.web_vital.lcp.element': 'img[alt="Zyxplayer"]',
      'browser.web_vital.lcp.id': 'avatar-Zyxplayer',
      'browser.web_vital.lcp.url': 'https://img.example.invalid/Zyxplayer.png',
      'browser.web_vital.cls.source.1': 'div[title="Zyxplayer"]',
      'attribute.of.a.future.sdk': 'Zyxplayer',
    }
    const span = { name: 'Click', attributes, links: [{ attributes }] } as unknown as StreamedSpanJSON
    const kept = { 'browser.web_vital.inp.value': 120 }
    expect(scrubSpan(span)).toEqual({ name: 'Click', attributes: kept, links: [{ attributes: kept }] })
  })
})

describe('sentry volume cap', () => {
  const error = (value: string) => errorEvent({ exception: { values: [{ type: 'Error', value }] } })

  it('sends each distinct error once and at most 20 per page load', () => {
    const passes = createEventGate(20)
    expect(passes(error('same'))).toBe(true)
    expect(passes(error('same'))).toBe(false)
    let sent = 1
    for (let i = 0; i < 50; i++) if (passes(error(`e${i}`))) sent++
    expect(sent).toBe(20)
  })

  it('caps logs per page load', () => {
    const passes = createLogGate(3)
    expect([passes(), passes(), passes(), passes()]).toEqual([true, true, true, false])
  })
})

describe('sentry options', () => {
  const settings: SentrySettings = {
    dsn: 'https://0123456789abcdef0123456789abcdef@o1.ingest.example.invalid/42',
    release: '38-0@abc1234',
    environment: 'production',
    surface: 'ios',
    tracesSampleRate: 0.02,
    tunnel: '/api/sentry-tunnel',
  }

  it('turns off every data collection and leaves out replay, feedback and sessions', () => {
    const options = sentryOptions(settings)
    expect(options.defaultIntegrations).toBe(false)
    const names = (options.integrations as { name: string }[]).map((integration) => integration.name)
    for (const name of ['Replay', 'Feedback', 'BrowserSession', 'Console', 'ReplayCanvas']) expect(names).not.toContain(name)
    expect(Object.values(options.dataCollection ?? {}).every((value) =>
      value === false || value === 0 || (Array.isArray(value) && value.length === 0)
      || (typeof value === 'object' && value !== null && Object.values(value).every((inner) => inner === false)))).toBe(true)
    expect(options).toMatchObject({ release: '38-0@abc1234', environment: 'production', tunnel: '/api/sentry-tunnel', initialScope: { tags: { surface: 'ios' } } })
  })

  it('propagates traces only to the same origin', () => {
    const [target] = SAME_ORIGIN_ONLY
    expect(target.test('/api/sentry-tunnel')).toBe(true)
    expect(target.test('//evil.example.invalid/x')).toBe(false)
    expect(target.test('https://project.supabase.co/rest/v1')).toBe(false)
  })

  const ids = { trace_id: '0123456789abcdef0123456789abcdef', span_id: '0123456789abcdef' }

  it('keeps only trace IDs and removes identity data from the serialized event', async () => {
    const { beforeSend } = sentryOptions(settings)
    const event = await beforeSend?.(errorEvent({
      contexts: { trace: { ...ids, data: { email: EMAIL }, description: 'private-detail' } },
      exception: { values: [{ stacktrace: { frames: [{
        filename: `https://assets.example.invalid/${EMAIL}/app.js?v=2`, abs_path: `/${EMAIL}/app.js#source`, lineno: 7,
      }] } }] },
      extra: { accountId: Number(ACCOUNT_ID), nested: { user_id: 4321, attempts: 3 } },
    }), {})
    const json = JSON.stringify(event)
    expect(json).not.toMatch(/private-detail|4321|[?]v=2|#source/)
    for (const value of [EMAIL, ACCOUNT_ID]) expect(json).not.toContain(value)
    expect(event?.contexts?.trace).toEqual(ids)
    expect(event?.extra?.nested).toEqual({ user_id: REDACTED, attempts: 3 })
    expect(event?.exception?.values?.[0].stacktrace?.frames).toEqual([{
      filename: `https://assets.example.invalid/${REDACTED}/app.js`, abs_path: `/${REDACTED}/app.js`, lineno: 7,
    }])
  })

  it.each([
    ['/multi/BCDFGH?via=invite#private', '/multi/:code'],
    ['multi/BCDFGH', 'multi/:code'],
    ['https://app.example.invalid/multi/user/shortname', 'https://app.example.invalid/multi/user/:slug'],
    ['/s/BCDFGH', '/s/:code'],
    ['/d/BCDFGH', '/d/:id'],
    ['/liga/BCDFGH', '/liga/:key'],
    ['/u/BCDFGH', '/u/:key'],
    ['/v1/rooms/BCDFGH', '/v1/rooms/:code'],
    ['/v1/rooms/BCDFGH/ticket', '/v1/rooms/:code/ticket'],
    ['https://mp-api.example.invalid/v1/rooms/BCDFGH/ticket', 'https://mp-api.example.invalid/v1/rooms/:code/ticket'],
    ['wss://mp-api.example.invalid/v1/rooms/BCDFGH/ws?ticket=private', 'wss://mp-api.example.invalid/v1/rooms/:code/ws'],
    ['/v1/rooms/public', '/v1/rooms/public'],
    ['/v1/rooms/mine', '/v1/rooms/mine'],
    ['38zero.com.br/multi/BCDFGH', '38zero.com.br/multi/:code'],
    ['38zero.com.br/multi/BCDFGH?via=invite#private', '38zero.com.br/multi/:code'],
    ['//38zero.com.br/multi/BCDFGH', '//38zero.com.br/multi/:code'],
    ['localhost:5173/multi/BCDFGH', 'localhost:5173/multi/:code'],
    ['mp-api.example.invalid/v1/rooms/BCDFGH/ws', 'mp-api.example.invalid/v1/rooms/:code/ws'],
    ['/match?invite=demo-only#private', '/match'],
    ['/match#private', '/match'],
    ['/match?invite=demo-only', '/match'],
    ['/match?filter[]=demo-only', '/match'],
    ['match?invite=demo-only', 'match'],
    ['../match#private', '../match'],
    ['?invite=demo-only', ''],
    ['#private', ''],
  ])(
    'removes relative URL details from configured callbacks for %s', async (url, path) => {
      const { beforeSend, beforeSendLog, beforeSendSpan } = sentryOptions(settings)
      const message = `GET ${url} failed`
      const attributes = {
        'url.full': url,
        'http.url': 'match#private',
        'url.query': 'invite=demo-only',
        'url.fragment': 'private',
        'account.id': 4321,
        'http.response.status_code': 409,
      }
      const event = await beforeSend?.(errorEvent({
        message, request: { url }, extra: { attributes },
        exception: { values: [{ value: message, stacktrace: { frames: [{ filename: url, abs_path: url }] } }] },
      }), {})
      const log = beforeSendLog?.({ level: 'error', message, attributes })
      const span = beforeSendSpan?.({
        ...ids, name: `GET ${url}`, attributes, start_timestamp: 1, status: 'error', is_segment: true,
        links: [{ ...ids, attributes }],
      })
      for (const result of [event, log, span]) {
        expect(JSON.stringify(result)).not.toMatch(/BCDFGH|shortname|invite|demo-only|private|4321/)
      }
      expect(event?.message).toBe(`GET ${path} failed`)
      expect(event?.exception?.values?.[0].value).toBe(`GET ${path} failed`)
      expect(log?.message).toBe(`GET ${path} failed`)
      expect(span?.name).toBe(`GET ${path}`)
      expect(log?.attributes).toEqual({
        'url.full': path, 'http.url': 'match', 'account.id': REDACTED, 'http.response.status_code': 409,
      })
      for (const result of [span, span?.links?.[0]]) {
        expect(result?.attributes).toEqual({ 'url.full': path, 'http.response.status_code': 409 })
      }
    },
  )

  it('caps error events at 20 per page through beforeSend', () => {
    const { beforeSend } = sentryOptions(settings)
    let sent = 0
    for (let i = 0; i < 30; i++) {
      if (beforeSend?.(errorEvent({ exception: { values: [{ type: 'Error', value: `e${i}` }] } }), {})) sent++
    }
    expect(sent).toBe(20)
  })
})
