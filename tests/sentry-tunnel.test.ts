import { describe, expect, it, vi } from 'vitest'
import { MAX_ENVELOPE_BYTES, envelopeUrl, parseDsn, sentryTunnel } from '../functions/api/sentry-tunnel'

// Made-up DSNs on a reserved domain: never a real project.
const DSN = 'https://0123456789abcdef0123456789abcdef@o1.ingest.example.invalid/42'
const OTHER_KEY = 'https://fedcba9876543210fedcba9876543210@o1.ingest.example.invalid/42'
const OTHER_PROJECT = 'https://0123456789abcdef0123456789abcdef@o1.ingest.example.invalid/43'
const OTHER_HOST = 'https://0123456789abcdef0123456789abcdef@attacker.example.invalid/42'
const URL = 'https://38zero.com.br/api/sentry-tunnel'

function envelope(header: Record<string, unknown>, items = '{"type":"event"}\n{"message":"x"}\n'): string {
  return `${JSON.stringify(header)}\n${items}`
}

function post(body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request(URL, { method: 'POST', body, headers: { 'content-type': 'text/plain;charset=UTF-8', ...headers } })
}

async function run(request: Request, env: { SENTRY_DSN?: string } = { SENTRY_DSN: DSN }) {
  const pending: Promise<unknown>[] = []
  const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 200 }))
  const response = await sentryTunnel(request, env, { waitUntil: (promise) => pending.push(promise) }, fetcher)
  await Promise.all(pending)
  return { response, fetcher }
}

describe('sentry tunnel', () => {
  it('does not exist without SENTRY_DSN (404)', async () => {
    for (const env of [{}, { SENTRY_DSN: '' }, { SENTRY_DSN: 'not a dsn' }]) {
      const { response, fetcher } = await run(post(envelope({ dsn: DSN })), env)
      expect(response.status).toBe(404)
      expect(fetcher).not.toHaveBeenCalled()
    }
  })

  it('forwards an envelope of the configured DSN to its ingest host and answers 204', async () => {
    const body = envelope({ event_id: 'abc', dsn: DSN })
    const { response, fetcher } = await run(post(body, { cookie: 'sb=1', 'cf-connecting-ip': '203.0.113.9' }))
    expect(response.status).toBe(204)
    expect(fetcher).toHaveBeenCalledOnce()
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe('https://o1.ingest.example.invalid/api/42/envelope/')
    expect(new Headers(init?.headers).get('content-type')).toBe('application/x-sentry-envelope')
    expect(new Headers(init?.headers).has('cookie')).toBe(false)
    expect(new Headers(init?.headers).has('x-forwarded-for')).toBe(false)
    expect(new TextDecoder().decode(init?.body as ArrayBuffer)).toBe(body)
  })

  it.each([
    ['another key', OTHER_KEY],
    ['another project', OTHER_PROJECT],
    ['another host', OTHER_HOST],
    ['no DSN', undefined],
    ['a malformed DSN', 'https://example.invalid'],
  ])('refuses an envelope with %s (403)', async (_name, dsn) => {
    const { response, fetcher } = await run(post(envelope(dsn === undefined ? { event_id: 'abc' } : { dsn })))
    expect(response.status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    ['not JSON', 'nope\n{}'],
    ['a JSON array header', '[1]\n{}'],
    ['an empty body', ''],
  ])('refuses a body with %s (403)', async (_name, body) => {
    const { response, fetcher } = await run(post(body))
    expect(response.status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('forwards the header it checked: a duplicate dsn key cannot reach Sentry', async () => {
    const body = `{"dsn":"${OTHER_HOST}","dsn":"${DSN}"}\n{"type":"event"}\n{}`
    const { response, fetcher } = await run(post(body))
    expect(response.status).toBe(204)
    const sent = new TextDecoder().decode(fetcher.mock.calls[0][1]?.body as ArrayBuffer)
    expect(sent.split('\n')[0]).toBe(JSON.stringify({ dsn: DSN }))
    expect(sent).not.toContain(OTHER_HOST)
  })

  it('refuses an oversized declaration before reading a small valid envelope', async () => {
    expect(MAX_ENVELOPE_BYTES).toBe(204_800)
    const request = post(envelope({ dsn: DSN }), { 'content-length': String(MAX_ENVELOPE_BYTES + 1) })
    const { response, fetcher } = await run(request)
    expect(response.status).toBe(413)
    expect(request.bodyUsed).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    { size: MAX_ENVELOPE_BYTES, declared: MAX_ENVELOPE_BYTES, status: 204 },
    { size: MAX_ENVELOPE_BYTES, declared: undefined, status: 204 },
    { size: MAX_ENVELOPE_BYTES + 1, declared: undefined, status: 413 },
    { size: MAX_ENVELOPE_BYTES + 1, declared: MAX_ENVELOPE_BYTES, status: 413 },
  ])('returns $status for $size bytes in chunks with declared length $declared', async ({ size, declared, status }) => {
    const makeBody = (message: string) => envelope({ dsn: DSN }, `{"type":"event"}\n{"message":"${message}"}\n`)
    const body = makeBody('x'.repeat(size - makeBody('').length))
    const bytes = new TextEncoder().encode(body)
    expect(bytes.byteLength).toBe(size)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, MAX_ENVELOPE_BYTES - 1))
        controller.enqueue(bytes.subarray(MAX_ENVELOPE_BYTES - 1))
        controller.close()
      },
    })
    const headers = new Headers()
    if (declared !== undefined) headers.set('content-length', String(declared))
    const request = new Request(URL, { method: 'POST', headers, body: stream, duplex: 'half' } as RequestInit)
    const { response, fetcher } = await run(request)
    expect(response.status).toBe(status)
    if (status === 413) {
      expect(fetcher).not.toHaveBeenCalled()
    } else {
      expect(fetcher).toHaveBeenCalledOnce()
      expect(new TextDecoder().decode(fetcher.mock.calls[0][1]?.body as ArrayBuffer)).toBe(body)
    }
  })

  it('refuses a compressed body it cannot check (415)', async () => {
    const { response } = await run(post(envelope({ dsn: DSN }), { 'content-encoding': 'gzip' }))
    expect(response.status).toBe(415)
  })

  it('accepts only POST', async () => {
    const { response } = await run(new Request(URL, { method: 'GET' }))
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('POST, OPTIONS')
  })

  it('opens CORS only to the app WebViews', async () => {
    for (const origin of ['capacitor://localhost', 'https://localhost']) {
      const preflight = await run(new Request(URL, { method: 'OPTIONS', headers: { origin } }))
      expect(preflight.response.status).toBe(204)
      expect(preflight.response.headers.get('Access-Control-Allow-Origin')).toBe(origin)
      expect(preflight.response.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS')
      const sent = await run(post(envelope({ dsn: DSN }), { origin }))
      expect(sent.response.headers.get('Access-Control-Allow-Origin')).toBe(origin)
    }
    const foreign = await run(post(envelope({ dsn: DSN }), { origin: 'https://attacker.example.invalid' }))
    expect(foreign.response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(foreign.response.headers.get('Vary')).toContain('Origin')
  })

  it('derives the ingest URL from the DSN, keeping a path prefix', () => {
    const dsn = parseDsn('https://0123456789abcdef0123456789abcdef@sentry.example.invalid/prefix/9')
    expect(dsn && envelopeUrl(dsn)).toBe('https://sentry.example.invalid/prefix/api/9/envelope/')
    expect(parseDsn('https://sentry.example.invalid/9')).toBeNull()
    expect(parseDsn('ftp://k@sentry.example.invalid/9')).toBeNull()
    expect(parseDsn('https://k@sentry.example.invalid/not-a-number')).toBeNull()
  })
})
