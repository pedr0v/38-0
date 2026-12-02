// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://38zero.com.br/multi/ROOMNAV88?invite=nav123"}
//
// Session replay with the real SDK (posthog-js slim + posthog-recorder) in jsdom, checked on what
// before_send lets out. The PostHog project can turn on network capture in the remote config
// (sessionRecording.networkPayloadCapture: recordHeaders / recordBody), and the SDK ORs that with
// the client, so the rrweb/network@1 plugin starts even with recordHeaders/recordBody false on our
// side. Its PerformanceObserver records the `name` of every navigation and resource entry: the
// full URL, query included (invite links, the OAuth ?code= callback, Supabase filters). None of it
// may leave the browser. jsdom has no PerformanceObserver and no navigation entry, so both are
// simulated here.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CaptureResult, PostHog } from 'posthog-js/dist/module.slim.no-external'

const KEY = 'phc_testKey1234567890'
const LEAKED = /ROOMNAV88|ROOMNET77|ROOMSPA55|LIGAKEY42|nav123|spa999|invite|code=|oauth123/

type RrwebEvent = {
  type?: number
  data?: { href?: string; tag?: string; plugin?: string; payload?: { href?: string; requests?: Array<{ name?: string }> } }
}

const fetchMock = vi.fn<typeof fetch>(async (input) => {
  const url = String(input)
  if (url.includes('/config')) {
    return new Response(JSON.stringify({
      sessionRecording: {
        endpoint: '/s/',
        networkPayloadCapture: { recordHeaders: true, recordBody: true },
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response('{"status":1}', { status: 200 })
})

// Minimal PerformanceObserver: keeps the callbacks so the test can deliver entries later.
const observers: Array<(list: { getEntries: () => unknown[] }) => void> = []
class FakePerformanceObserver {
  static supportedEntryTypes = ['navigation', 'resource']
  constructor(private readonly callback: (list: { getEntries: () => unknown[] }) => void) {}
  observe() { observers.push(this.callback) }
  disconnect() {}
  takeRecords() { return [] }
}

function entry(fields: Record<string, unknown>) {
  const value = { startTime: 1, duration: 5, responseEnd: 6, ...fields }
  return { ...value, toJSON: () => value }
}

const navigationEntry = entry({
  name: 'https://38zero.com.br/multi/ROOMNAV88?invite=nav123',
  entryType: 'navigation',
  initiatorType: 'navigation',
  loadEventEnd: 50,
})

function rrwebEvents(snapshotData: unknown): RrwebEvent[] {
  return Array.isArray(snapshotData) ? (snapshotData as RrwebEvent[]) : []
}

// Every request recorded by a rrweb/network@* plugin event.
function networkRequests(snapshotData: unknown): Array<{ name?: string }> {
  return rrwebEvents(snapshotData)
    .filter((event) => event?.type === 6 && /^rrweb\/network@/.test(event.data?.plugin ?? ''))
    .flatMap((event) => event.data?.payload?.requests ?? [{ name: 'missing requests' }])
}

// Full snapshots and mutations (types 2, 3) are gzipped latin1 strings: a text match there means
// nothing. Everything else is plain JSON.
function notFullSnapshots(snapshotData: unknown): RrwebEvent[] {
  return rrwebEvents(snapshotData).filter((event) => event?.type !== 2 && event?.type !== 3)
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  vi.stubEnv('VITE_POSTHOG_KEY', KEY)
  vi.stubEnv('VITE_POSTHOG_SESSION_REPLAY', '1')
  vi.stubEnv('VITE_POSTHOG_REPLAY_SAMPLE_RATE', '1')
  fetchMock.mockClear()
  observers.length = 0
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('PerformanceObserver', FakePerformanceObserver)
  Object.defineProperty(window, 'PerformanceObserver', { value: FakePerformanceObserver, configurable: true, writable: true })
  vi.spyOn(performance, 'getEntriesByType').mockImplementation((type: string) => (type === 'navigation' ? [navigationEntry] : []) as never)
  vi.spyOn(performance, 'getEntries').mockImplementation(() => [navigationEntry] as never)
  localStorage.clear()
  sessionStorage.clear()
})

// Each test loads a fresh SDK module; the previous one would keep recording otherwise.
let current: PostHog | undefined
afterEach(() => {
  current?.stopSessionRecording()
  current = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('SPA PostHog, real SDK, session replay network capture', () => {
  it('lets no network URL out when the project turns on network headers/body capture', async () => {
    expect(document.readyState).toBe('complete')
    const spa = await import('../src/posthog')
    spa.resetPosthogForTests()
    const ph = (await import('posthog-js/dist/module.slim.no-external')).default as PostHog
    current = ph
    await spa.loadPosthog()

    // Record what reaches before_send and what it lets out.
    const seen: CaptureResult[] = []
    const sent: CaptureResult[] = []
    ph.set_config({
      before_send: (capture: CaptureResult | null) => {
        if (capture) seen.push(JSON.parse(JSON.stringify(capture)) as CaptureResult)
        const result = spa.beforeSend(capture)
        if (result) sent.push(result)
        return result
      },
    })

    // Wait for the remote config and the recorder to start.
    await vi.waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/config'))).toBe(true)
      expect(observers.length).toBeGreaterThan(0)
    }, { timeout: 5000 })

    // Requests made while recording: a Supabase query with the room code and an OAuth callback.
    for (const callback of observers) {
      callback({ getEntries: () => [
        entry({ name: 'https://abc.supabase.co/rest/v1/multiplayer_rooms?code=eq.ROOMNET77&select=*', entryType: 'resource', initiatorType: 'fetch' }),
        entry({ name: 'https://38zero.com.br/auth/callback?code=oauth123', entryType: 'resource', initiatorType: 'script' }),
      ] })
    }

    // pagehide flushes the recorder buffer through before_send.
    window.dispatchEvent(new Event('pagehide'))
    await vi.waitFor(() => {
      expect(seen.some((capture) => capture.event === '$snapshot')).toBe(true)
    }, { timeout: 8000 })

    // The project's switch really started the network plugin (the path under test ran): the
    // initial navigation entry reached the recorder, as the SDK's URL-less fallback.
    const seenSnapshots = seen.filter((capture) => capture.event === '$snapshot')
    const seenNetwork = seenSnapshots.flatMap((capture) => networkRequests(capture.properties.$snapshot_data))
    expect(seenNetwork.length).toBeGreaterThan(0)
    // First barrier, maskCapturedNetworkRequestFn: no URL even before before_send.
    for (const request of seenNetwork) expect(request.name ?? '').toBe('')
    for (const capture of seenSnapshots) expect(JSON.stringify(notFullSnapshots(capture.properties.$snapshot_data))).not.toMatch(LEAKED)

    // What leaves: no network plugin event at all (second barrier), and none of the URLs.
    const sentSnapshots = sent.filter((capture) => capture.event === '$snapshot')
    expect(sentSnapshots.length).toBeGreaterThan(0)
    for (const capture of sentSnapshots) {
      expect(networkRequests(capture.properties.$snapshot_data)).toEqual([])
      expect(JSON.stringify(notFullSnapshots(capture.properties.$snapshot_data))).not.toMatch(LEAKED)
    }
  }, 20_000)

  it('keeps the meta event and $url_changed, with the page URL sanitized', async () => {
    const spa = await import('../src/posthog')
    spa.resetPosthogForTests()
    const ph = (await import('posthog-js/dist/module.slim.no-external')).default as PostHog
    current = ph
    await spa.loadPosthog()

    // Snapshots as the recorder hands them to before_send, before our sanitizer runs.
    const seen: CaptureResult[] = []
    const sent: CaptureResult[] = []
    ph.set_config({
      before_send: (capture: CaptureResult | null) => {
        if (capture) seen.push(JSON.parse(JSON.stringify(capture)) as CaptureResult)
        const result = spa.beforeSend(capture)
        if (result) sent.push(result)
        return result
      },
    })
    await vi.waitFor(() => {
      expect(observers.length).toBeGreaterThan(0)
    }, { timeout: 5000 })

    // Two SPA navigations, each followed by a DOM change so rrweb emits an event and the recorder
    // compares the (masked) URL with the last one: the league page, then another room. The meta
    // event already holds /multi/:code, so a room-to-room move alone would not log a change.
    const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 20))
    for (const path of ['/liga/LIGAKEY42?invite=spa999', '/multi/ROOMSPA55?invite=spa999']) {
      window.history.pushState({}, '', path)
      document.body.appendChild(document.createElement('div'))
      await flushMicrotasks()
    }

    window.dispatchEvent(new Event('pagehide'))
    await vi.waitFor(() => {
      expect(seen.some((capture) => capture.event === '$snapshot')).toBe(true)
    }, { timeout: 8000 })

    for (const captures of [seen, sent]) {
      const events = captures
        .filter((capture) => capture.event === '$snapshot')
        .flatMap((capture) => rrwebEvents(capture.properties.$snapshot_data))
      // The meta event (type 4) carries the page the recording started on, masked.
      const meta = events.filter((event) => event.type === 4)
      expect(meta.length).toBeGreaterThan(0)
      for (const event of meta) expect(event.data?.href).toBe('https://38zero.com.br/multi/:code')
      // One $url_changed per navigation, masked.
      const urlChanged = events
        .filter((event) => event.type === 5 && event.data?.tag === '$url_changed')
        .map((event) => event.data?.payload?.href)
      expect(urlChanged).toEqual(['https://38zero.com.br/liga/:key', 'https://38zero.com.br/multi/:code'])
      expect(JSON.stringify(events.filter((event) => event.type !== 2 && event.type !== 3))).not.toMatch(LEAKED)
    }
  }, 20_000)
})
