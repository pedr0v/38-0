// @vitest-environment jsdom
import { addBreadcrumb, captureEvent, close, flush, init, logger, startSpan } from '@sentry/browser'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { sentryTunnel } from '../functions/api/sentry-tunnel'
import { requestMpRoomTicket } from '../src/mpRoomApi'
import { sentryOptions } from '../src/sentryClient'

const DSN = 'https://0123456789abcdef0123456789abcdef@ingest.example.invalid/42'
const TUNNEL = 'https://app.example.invalid/api/sentry-tunnel'
const MP_API = 'https://mp-api.example.invalid'
// Synthetic: no real room and no real player.
const ROOM_CODE = 'BCDFGHJ'
const PLAYER_NAME = 'Zyxplayer'

type Item = { type: string; payload: { items: SentItem[] } & Record<string, unknown> }
type SentItem = { name?: string; body?: string; attributes: Record<string, { value: unknown }> }

// The SDK instruments the page once per process, so one client and one set of stubs serve the whole file.
const envelopes: string[] = []
const pending: Promise<unknown>[] = []

type ObserverCallback = (list: { getEntries: () => object[] }) => void
const observers: { type: string; callback: ObserverCallback }[] = []

// jsdom has no PerformanceObserver. With this one the test delivers the entries of a browser, so the
// spans of INP, LCP and CLS come from the SDK's own observers.
class FakePerformanceObserver {
  static supportedEntryTypes = ['paint', 'event', 'first-input', 'largest-contentful-paint', 'layout-shift']
  private readonly callback: ObserverCallback
  constructor(callback: ObserverCallback) { this.callback = callback }
  observe({ type }: { type: string }) { observers.push({ type, callback: this.callback }) }
  disconnect() {}
  takeRecords() { return [] }
}
class FakeEventTiming { get interactionId() { return 0 } }

function deliver(type: string, entry: object) {
  for (const observer of observers) {
    if (observer.type === type) observer.callback({ getEntries: () => [{ entryType: type, ...entry }] })
  }
}

// web-vitals settles LCP only on a trusted event, which a script cannot dispatch, so the test calls
// the listeners itself.
const visibilityListeners: ((event: object) => void)[] = []

function hidePage() {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  for (const listener of [...visibilityListeners]) {
    listener({ type: 'visibilitychange', isTrusted: true, timeStamp: performance.now(), target: document })
  }
}

beforeAll(() => {
  const listen = window.addEventListener.bind(window)
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: unknown, options?: unknown) => {
    if (type === 'visibilitychange') visibilityListeners.push(listener as (event: object) => void)
    listen(type, listener as EventListener, options as AddEventListenerOptions)
  })
  vi.stubGlobal('PerformanceObserver', FakePerformanceObserver)
  vi.stubGlobal('PerformanceEventTiming', FakeEventTiming)
  // Nothing leaves the process: the tunnel's upstream is a list and any other host answers 503.
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (url !== TUNNEL) return new Response('{}', { status: 503 })
    return sentryTunnel(new Request(url, options), { SENTRY_DSN: DSN }, {
      waitUntil: (promise) => pending.push(promise),
    }, async (_url, forwarded) => {
      envelopes.push(await new Response(forwarded?.body).text())
      return new Response(null, { status: 204 })
    })
  })
  init(sentryOptions({ dsn: DSN, tunnel: TUNNEL, environment: 'test', release: '38-0@test', surface: 'web', tracesSampleRate: 1 }))
})

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await close(1000)
  vi.unstubAllGlobals()
})

// Runs the real SDK with our options and returns what the tunnel forwarded.
async function sentItems(run: () => Promise<void> | void): Promise<Item[]> {
  envelopes.length = 0
  await run()
  expect(await flush(3000)).toBe(true)
  await Promise.all(pending.splice(0))
  return envelopes.map((body): Item => {
    const [, header, payload] = body.split('\n')
    return { type: JSON.parse(header).type, payload: JSON.parse(payload) }
  })
}

function sent(items: Item[], type: 'span' | 'log'): SentItem[] {
  return items.filter((item) => item.type === type).flatMap((item) => item.payload.items)
}

it('keeps invitations and URL details out of complete SDK envelopes sent through the tunnel', async () => {
  const items = await sentItems(() => {
    const invite = '/multi/BCDFGH?via=invite#secretFragment'
    addBreadcrumb({ category: 'navigation', data: { from: '/', to: invite } })
    startSpan({ name: 'GET /match?invite=demo-only#secretFragment', attributes: { 'url.full': invite } }, () => {
      captureEvent({ message: 'unrelated error' })
      logger.warn(`failed to join ${invite}`)
      logger.warn('failed to open 38zero.com.br/multi/BCDFGH')
    })
  })
  expect(items.find((item) => item.type === 'event')?.payload).toMatchObject({
    message: 'unrelated error', breadcrumbs: [{ data: { to: '/multi/:code' } }],
  })
  expect(sent(items, 'log').map((log) => log.body)).toEqual(['failed to join /multi/:code', 'failed to open 38zero.com.br/multi/:code'])
  expect(sent(items, 'span')).toContainEqual(expect.objectContaining({
    name: 'GET /match', attributes: expect.objectContaining({ 'url.full': expect.objectContaining({ value: '/multi/:code' }) }),
  }))
  for (const body of envelopes) expect(body).not.toMatch(/BCDFGH|via=invite|invite=|demo-only|secretFragment/)
})

it('keeps the room code of a failed ticket request out of the breadcrumb, the span, the log and the event', async () => {
  const route = `${MP_API}/v1/rooms/:code/ticket`
  const items = await sentItems(async () => {
    await startSpan({ name: 'open room' }, async () => {
      const result = await requestMpRoomTicket(ROOM_CODE, {
        accessToken: async () => 'synthetic-token', origin: MP_API, sleep: async () => {},
      })
      expect(result).toEqual({ kind: 'refused', error: 'http-503', retry: true })
    })
    await settle(350) // The SDK holds a request span for up to 300 ms, waiting for its resource timing.
    logger.error(`ticket refused: ${MP_API}/v1/rooms/${ROOM_CODE}/ticket`)
    captureEvent({ message: `socket closed: wss://mp-api.example.invalid/v1/rooms/${ROOM_CODE}/ws` })
  })
  const event = items.find((item) => item.type === 'event')?.payload
  expect(event?.message).toBe('socket closed: wss://mp-api.example.invalid/v1/rooms/:code/ws')
  expect(event?.breadcrumbs).toContainEqual(expect.objectContaining({
    category: 'fetch', data: { method: 'POST', url: '/v1/rooms/:code/ticket', status_code: 503 },
  }))
  expect(sent(items, 'log').map((log) => log.body)).toEqual([`ticket refused: ${route}`])
  const requests = sent(items, 'span').filter((span) => span.attributes['sentry.op']?.value === 'http.client')
  expect(requests).toHaveLength(3)
  for (const { attributes } of requests) {
    expect(attributes['url.full'].value).toBe(route)
    expect(attributes['url.path'].value).toBe('/v1/rooms/:code/ticket')
    expect(attributes['http.response.status_code'].value).toBe(503)
  }
  for (const body of envelopes) expect(body).not.toMatch(new RegExp(`${ROOM_CODE}|synthetic-token`))
})

it('sends the values of INP, LCP and CLS without the text of the elements', async () => {
  const button = document.createElement('button')
  button.setAttribute('aria-label', `Copiar ${ROOM_CODE}`)
  button.setAttribute('title', PLAYER_NAME)
  button.setAttribute('name', PLAYER_NAME)
  const image = document.createElement('img')
  image.id = `avatar-${PLAYER_NAME}`
  image.setAttribute('alt', PLAYER_NAME)
  const row = document.createElement('div')
  row.setAttribute('aria-label', `${PLAYER_NAME}, sala ${ROOM_CODE}`)
  for (const element of [button, image, row]) document.body.appendChild(element)

  const items = await sentItems(async () => {
    await settle()
    deliver('paint', { name: 'first-contentful-paint', startTime: 5, duration: 0 })
    await settle()
    deliver('largest-contentful-paint', {
      name: '', startTime: 6, renderTime: 6, loadTime: 5, size: 900, duration: 0,
      element: image, id: image.id, url: `https://img.example.invalid/${PLAYER_NAME}.png`,
    })
    deliver('layout-shift', { name: '', startTime: 7, duration: 0, value: 0.25, hadRecentInput: false, sources: [{ node: row }] })
    deliver('event', {
      name: 'click', startTime: 8, processingStart: 20, processingEnd: 60, duration: 120, interactionId: 7, target: button,
    })
    await settle()
    hidePage()
    await settle()
  })
  const vital = (name: string) => sent(items, 'span').find((span) => span.attributes['sentry.origin']?.value === `auto.ui.browser.${name}`)
  expect(vital('inp')).toMatchObject({
    name: 'Click', attributes: { 'browser.web_vital.inp.value': { value: 120 }, 'browser.web_vital.inp.interaction_type': { value: 'click' } },
  })
  expect(vital('lcp')).toMatchObject({
    name: 'Largest contentful paint', attributes: { 'browser.web_vital.lcp.value': { value: 6 }, 'browser.web_vital.lcp.size': { value: 900 } },
  })
  expect(vital('cls')).toMatchObject({ name: 'Layout shift', attributes: { 'browser.web_vital.cls.value': { value: 0.25 } } })
  for (const body of envelopes) {
    expect(body).not.toMatch(new RegExp(`${ROOM_CODE}|${PLAYER_NAME}|aria-label|Copiar`))
  }
})
