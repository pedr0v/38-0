// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://38zero.com.br/?play=world-cup&utm_source=bing&gclid=abc123&fbclid=fb456&msclkid=ms789", "referrer": "https://www.bing.com/search?q=ana+silva+cpf+12345678900"}
//
// The SPA's PostHog with the real SDK (posthog-js slim build) in jsdom, checked on the bodies the
// SDK actually POSTs to /ingest. The page lands from a Bing search for "ana silva cpf 12345678900"
// with gclid / fbclid / msclkid in the URL: posthog-js derives ph_keyword and the click id
// properties from those before before_send, plain, as $session_entry_* and, on $identify, as
// $initial_* in $set_once. None of it may leave the browser.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PostHog } from 'posthog-js/dist/module.slim.no-external'

const KEY = 'phc_testKey1234567890'
const USER_ID = 'user-7f3a'

// The search term and the ad click ids, as keys (with or without a $session_entry_ / $initial_
// prefix) and as values.
const DERIVED_NAMES = 'ph_keyword|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|twclid|li_fat_id|igshid|ttclid|rdt_cid|epik|qclid|sccid|oppref|bfcid|irclid|_kx'
const DERIVED_KEY = new RegExp(`(^|_)(${DERIVED_NAMES})$`, 'i')
// The same names anywhere in a raw body (a key, a URL parameter, ...), not inside a longer token.
const DERIVED_IN_BODY = new RegExp(`(?<![a-z0-9])(${DERIVED_NAMES})(?![a-z0-9])`, 'i')
const LEAKED_VALUE = /ana[ +]silva|12345678900|abc123|fb456|ms789/i
const EXPECTED_EVENTS = ['$pageview', '$identify', 'draft_started', '$set', 'season_finished']

type SentEvent = {
  event: string
  properties?: Record<string, unknown>
  $set?: Record<string, unknown>
  $set_once?: Record<string, unknown>
}

function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys)
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...allKeys(inner)])
  }
  return []
}

function allStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(allStrings)
  if (value && typeof value === 'object') return Object.values(value).flatMap(allStrings)
  return []
}

const fetchMock = vi.fn<typeof fetch>(async () => new Response('{"status":1}', { status: 200 }))

async function bodyBytes(body: BodyInit | null | undefined): Promise<Uint8Array> {
  if (typeof body === 'string') return new TextEncoder().encode(body)
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer())
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
  throw new Error(`unexpected /ingest body: ${Object.prototype.toString.call(body)}`)
}

// The SDK gzips the batch (gzip-js) when it can; decode it the way /ingest does.
async function bodyText(body: BodyInit | null | undefined): Promise<string> {
  const bytes = await bodyBytes(body)
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes)
  const stream = new Response(bytes as Uint8Array<ArrayBuffer>).body!.pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).text()
}

// Every event POSTed to /ingest, decoded from the request body.
async function sentToIngest(): Promise<{ urls: string[]; bodies: string[]; events: SentEvent[] }> {
  const urls: string[] = []
  const bodies: string[] = []
  const events: SentEvent[] = []
  for (const [url, init] of fetchMock.mock.calls) {
    urls.push(String(url))
    const text = await bodyText(init?.body)
    bodies.push(text)
    const parsed = JSON.parse(text) as SentEvent | SentEvent[] | { batch: SentEvent[] }
    if (Array.isArray(parsed)) events.push(...parsed)
    else if ('batch' in parsed) events.push(...parsed.batch)
    else events.push(parsed)
  }
  return { urls, bodies, events }
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  vi.stubEnv('VITE_POSTHOG_KEY', KEY)
  fetchMock.mockClear()
  // The flag epoch of mp-api (src/remoteFlags.ts) is not PostHog: it answers apart, with no epoch.
  vi.stubGlobal('fetch', (async (url, init) => (
    String(url).includes('/v1/client-flags') ? new Response(null, { status: 404 }) : fetchMock(url, init)
  )) as typeof fetch)
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('SPA PostHog, real SDK, bodies sent to /ingest', () => {
  it('sends no search term and no ad click ids in properties, $set or $set_once, identify included', async () => {
    expect(document.referrer).toContain('q=ana+silva')
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] })
    const spa = await import('../src/posthog')
    spa.resetPosthogForTests()
    const ph = (await import('posthog-js/dist/module.slim.no-external')).default as PostHog

    spa.capturePosthog('$pageview', { screen: 'home' })
    // Signing in: $identify carries $set and the SDK's $set_once ($initial_* person info).
    spa.setPosthogIdentity(USER_ID, { plan: 'free' }, { first_mode: 'world_cup' })
    await spa.loadPosthog()
    spa.capturePosthog('draft_started', { mode: 'world_cup' })
    ph.setPersonProperties({ plan: 'member' }, { first_plan: 'free' })
    ph.capture('season_finished', { mode: 'world_cup' }, { $set: { seasons: 1 }, $set_once: { first_season: 'world_cup' } })

    // Flush the request queue (batched, sent every few seconds). The SDK then gzips each batch
    // with the native CompressionStream, which Node runs on its zlib thread pool: the fetch only
    // happens once that real work is done, outside the fake clock. So wait for it in real time,
    // with a bound (vi.waitFor polls on real timers and advances the fake clock on each poll).
    await vi.advanceTimersByTimeAsync(10_000)
    const { urls, bodies, events } = await vi.waitFor(async () => {
      const sent = await sentToIngest()
      expect(sent.events.map((event) => event.event)).toEqual(expect.arrayContaining(EXPECTED_EVENTS))
      return sent
    }, { timeout: 15_000, interval: 20 })

    // Everything goes through the same-origin relay, and every path above was sent.
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) expect(url.startsWith('/ingest/')).toBe(true)

    // The SDK really derived the person info: $identify carries $set_once with the $initial_*
    // channel fields, so the check below runs on the real path.
    const identify = events.find((event) => event.event === '$identify')!
    expect(identify.properties?.distinct_id).toBe(USER_ID)
    expect(identify.$set).toMatchObject({ plan: 'free' })
    expect(identify.$set_once).toMatchObject({ first_mode: 'world_cup', $initial_utm_source: 'bing' })
    expect(identify.$set_once?.$initial_referrer).toBe('https://www.bing.com')
    const pageview = events.find((event) => event.event === '$pageview')!.properties!
    expect(pageview.$current_url).toBe('https://38zero.com.br/?play=world-cup&utm_source=bing')
    expect(pageview.$referrer).toBe('https://www.bing.com')
    expect(pageview.$search_engine).toBe('bing')

    for (const event of events) {
      const payload = { properties: event.properties, $set: event.$set, $set_once: event.$set_once }
      expect(allKeys(payload).filter((key) => DERIVED_KEY.test(key)), event.event).toEqual([])
      expect(allStrings(payload).filter((value) => LEAKED_VALUE.test(value)), event.event).toEqual([])
    }
    // And nothing in the raw bodies either (keys or values, wherever they sit).
    for (const body of bodies) {
      expect(body).not.toMatch(DERIVED_IN_BODY)
      expect(body).not.toMatch(LEAKED_VALUE)
    }
  }, 30_000)

  // The exposure of a remote flag ($feature_flag_called) waits for the SDK like any event, and the
  // SDK loads late. A page that goes away before that owes it (src/remoteFlags.ts): the next page
  // load hands it to its SDK, and from then on the SDK's own page-exit request carries it.
  it('POSTs once the exposure of a flag read by a page that went away before its SDK loaded', async () => {
    const DEVICE_ID = '0190b7a2-aaaa-7bbb-8ccc-0123456789ab'
    const exposuresSent = async () => (await sentToIngest()).events.filter((event) => event.event === '$feature_flag_called')
    const pageLoad = async () => {
      vi.resetModules()
      const flags = await import('../src/remoteFlags')
      const spa = await import('../src/posthog')
      flags.installRemoteFlags()
      return { flags, spa }
    }
    {
      const { REMOTE_FLAGS_CACHE_KEY, REMOTE_FLAGS_ID_KEY } = await import('../src/remoteFlags')
      const now = Date.now()
      localStorage.setItem(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({ v: 1, at: now, asked: now, flags: { onboarding_v1: 'test' } }))
      localStorage.setItem(REMOTE_FLAGS_ID_KEY, DEVICE_ID)
    }

    // A candidate of the first-open flow reads the flag, and the page goes away before the SDK.
    const first = await pageLoad()
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(true)
    window.dispatchEvent(new Event('pagehide'))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(localStorage.getItem(first.flags.REMOTE_FLAGS_EXPOSURE_KEY)).toBe('{"v":1,"flags":{"onboarding_v1":"test"}}')

    // The next page load: the flow started, the device is not a candidate. Its SDK loads, and the
    // page goes away again straight after.
    const second = await pageLoad()
    expect(second.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    await second.spa.loadPosthog()
    expect(localStorage.getItem(second.flags.REMOTE_FLAGS_EXPOSURE_KEY)).toBeNull()
    window.dispatchEvent(new Event('pagehide'))
    const exposures = await vi.waitFor(async () => {
      const sent = await exposuresSent()
      expect(sent.length).toBeGreaterThan(0)
      return sent
    }, { timeout: 15_000, interval: 20 })
    expect(exposures).toHaveLength(1)
    expect(exposures[0].properties).toMatchObject({
      $feature_flag: 'onboarding_v1',
      $feature_flag_response: 'test',
      '$feature/onboarding_v1': 'test',
      distinct_id: DEVICE_ID,
    })

    // A third page load has nothing left to send about the flag.
    const third = await pageLoad()
    expect(third.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    await third.spa.loadPosthog()
    third.spa.capturePosthog('draft_started', { mode: 'world_cup' })
    window.dispatchEvent(new Event('pagehide'))
    await vi.waitFor(async () => {
      expect((await sentToIngest()).events.map((event) => event.event)).toContain('draft_started')
    }, { timeout: 15_000, interval: 20 })
    expect(await exposuresSent()).toHaveLength(1)
  }, 30_000)
})
