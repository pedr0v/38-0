import { addBreadcrumb, captureEvent, close, flush, init, logger, startSpan } from '@sentry/browser'
import { expect, it, vi } from 'vitest'
import { sentryTunnel } from '../functions/api/sentry-tunnel'
import { sentryOptions } from '../src/sentryClient'

it('keeps invitations and URL details out of complete SDK envelopes sent through the tunnel', async () => {
  const dsn = 'https://0123456789abcdef0123456789abcdef@ingest.example.invalid/42'
  const tunnel = 'https://app.example.invalid/api/sentry-tunnel'
  const envelopes: string[] = []
  const pending: Promise<unknown>[] = []
  vi.stubGlobal('fetch', (url: string, options: RequestInit) =>
    sentryTunnel(new Request(url, options), { SENTRY_DSN: dsn }, {
      waitUntil: (promise) => pending.push(promise),
    }, async (_url, init) => {
      envelopes.push(await new Response(init?.body).text())
      return new Response(null, { status: 204 })
    }))

  try {
    init(sentryOptions({ dsn, tunnel, environment: 'test', release: '38-0@test', surface: 'web', tracesSampleRate: 1 }))
    const invite = '/multi/BCDFGH?via=invite#secretFragment'
    addBreadcrumb({ category: 'navigation', data: { from: '/', to: invite } })
    startSpan({ name: 'GET /match?invite=demo-only#secretFragment', attributes: { 'url.full': invite } }, () => {
      captureEvent({ message: 'unrelated error' })
      logger.warn(`failed to join ${invite}`)
    })
    expect(await flush(3000)).toBe(true)
    await Promise.all(pending)
    const items = envelopes.map((body) => {
      const [, header, payload] = body.split('\n')
      return { type: JSON.parse(header).type, payload: JSON.parse(payload) }
    })
    expect(items.find((item) => item.type === 'event')?.payload).toMatchObject({
      message: 'unrelated error', breadcrumbs: [{ data: { to: '/multi/:code' } }],
    })
    expect(items.find((item) => item.type === 'log')?.payload.items).toMatchObject([{ body: 'failed to join /multi/:code' }])
    expect(items.find((item) => item.type === 'span')?.payload.items).toMatchObject([{
      name: 'GET /match', attributes: { 'url.full': { value: '/multi/:code' } },
    }])
    for (const body of envelopes) expect(body).not.toMatch(/BCDFGH|via=invite|invite=|demo-only|secretFragment/)
  } finally {
    await close(1000)
    vi.unstubAllGlobals()
  }
})
