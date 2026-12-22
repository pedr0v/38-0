// @vitest-environment jsdom
//
// PostHog in the iOS app (issue #4). The hard rule: nothing leaves the app while
// VITE_POSTHOG_NATIVE_ENABLED is off (the App Privacy answers must be published in App Store
// Connect first). With it on, events carry platform=ios and the native app_version, go to the
// absolute /ingest, and the app keeps working when PostHog is blocked or offline.
import './dom-setup'
import { createHash, webcrypto } from 'node:crypto'
import { TextEncoder } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ANALYTICS_OPT_OUT_KEY } from '../src/posthogCommon'

const KEY = 'phc_testKey1234567890'
const RAW_USER_ID = '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b'

const device = vi.hoisted(() => ({ platform: 'ios', native: true }))

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>()
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => device.platform,
      isNativePlatform: () => device.native,
    },
  }
})

// The store plugin and Supabase, for the purchase events.
const store = vi.hoisted(() => ({
  handlers: {} as { approved?: (t: unknown) => void; verified?: (r: { finish: () => Promise<void> }) => void },
  order: null as unknown as Mock<(...args: unknown[]) => unknown>,
  invoke: null as unknown as Mock<(...args: unknown[]) => unknown>,
}))

vi.mock('capacitor-plugin-cdv-purchase', () => {
  const fake = {
    obfuscator: '',
    applicationUsername: undefined as unknown,
    validator: undefined as unknown,
    validator_privacy_policy: undefined as unknown,
    when() {
      const chain = {
        approved: (cb: (t: unknown) => void) => { store.handlers.approved = cb; return chain },
        verified: (cb: (r: { finish: () => Promise<void> }) => void) => { store.handlers.verified = cb; return chain },
      }
      return chain
    },
    register: () => {},
    initialize: async () => [],
    update: async () => {},
    restorePurchases: async () => undefined,
    get: () => ({ getOffer: () => ({ order: (...args: unknown[]) => store.order(...args) }) }),
  }
  return { store: fake, Platform: { APPLE_APPSTORE: 'ios-appstore', GOOGLE_PLAY: 'android-playstore' }, ProductType: { PAID_SUBSCRIPTION: 'paid subscription' } }
})
vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'user-1' } } } }) },
    functions: { invoke: (...args: unknown[]) => store.invoke(...args) },
  }),
}))

type FakePosthog = {
  init: ReturnType<typeof vi.fn>
  capture: ReturnType<typeof vi.fn>
  identify: ReturnType<typeof vi.fn>
  reset: ReturnType<typeof vi.fn>
  get_distinct_id: ReturnType<typeof vi.fn>
  get_property: ReturnType<typeof vi.fn>
  opt_out_capturing: ReturnType<typeof vi.fn>
  opt_in_capturing: ReturnType<typeof vi.fn>
  has_opted_out_capturing: ReturnType<typeof vi.fn>
}

function fakePosthog(): FakePosthog {
  let distinctId = '0190b7a2-aaaa-7bbb-8ccc-0123456789ab'
  let userState: string | undefined
  return {
    init: vi.fn(),
    capture: vi.fn(),
    identify: vi.fn((id: string) => { distinctId = id; userState = 'identified' }),
    reset: vi.fn(() => { distinctId = 'new-anonymous-id'; userState = 'anonymous' }),
    get_distinct_id: vi.fn(() => distinctId),
    get_property: vi.fn((key: string) => (key === '$user_state' ? userState : undefined)),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
    has_opted_out_capturing: vi.fn(() => false),
  }
}

type AppStateListener = (state: { isActive: boolean }) => void

function fakeApp(version = '1.0.3') {
  const listeners: AppStateListener[] = []
  return {
    listeners,
    getInfo: vi.fn(async () => ({ version })),
    addListener: vi.fn(async (_event: 'appStateChange', listener: AppStateListener) => {
      listeners.push(listener)
      return { remove: vi.fn() }
    }),
    setActive(isActive: boolean) {
      for (const listener of listeners) listener({ isActive })
    },
  }
}

async function loadModules(ph = fakePosthog()) {
  const posthog = await import('../src/posthog')
  const analytics = await import('../src/analytics')
  const nativeAnalytics = await import('../src/nativeAnalytics')
  posthog.resetPosthogForTests()
  nativeAnalytics.resetNativeAnalyticsForTests()
  const importer = vi.fn(async () => ({ default: ph as never }))
  const load = () => posthog.loadPosthog(importer)
  return { posthog, analytics, nativeAnalytics, ph, importer, load }
}

function captured(ph: FakePosthog, event: string): Record<string, unknown>[] {
  return ph.capture.mock.calls.filter((call) => call[0] === event).map((call) => call[1] as Record<string, unknown>)
}

const sendBeacon = vi.fn<(url: string, body?: unknown) => boolean>(() => true)

// posthog-js keeps its own reference to setTimeout, so fake timers never fire its batch flush. A
// page exit flushes the queue right away (fetch with keepalive), like the app going away.
async function flushSdk(): Promise<void> {
  window.dispatchEvent(new Event('pagehide'))
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

// Every request the SDK made, by fetch or sendBeacon (the page exit uses the beacon).
function sentRequests(): { url: string; body: unknown }[] {
  return [
    ...fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), body: init?.body })),
    ...(sendBeacon.mock.calls as unknown as [string, unknown][]).map(([url, body]) => ({ url: String(url), body })),
  ]
}
const fetchMock = vi.fn<typeof fetch>(async () => new Response('{"status":1}', { status: 200 }))

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  device.platform = 'ios'
  device.native = true
  vi.stubEnv('VITE_POSTHOG_KEY', KEY)
  vi.stubEnv('VITE_NATIVE_APP', '1')
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => new Response('{"status":1}', { status: 200 }))
  sendBeacon.mockReset()
  sendBeacon.mockImplementation(() => true)
  vi.stubGlobal('fetch', fetchMock)
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: sendBeacon })
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('iOS app without VITE_POSTHOG_NATIVE_ENABLED (the default)', () => {
  it('loads nothing, queues nothing and installs no lifecycle listener', async () => {
    const { posthog, analytics, nativeAnalytics, importer, load } = await loadModules()
    const app = fakeApp()
    expect(posthog.posthogNativeEnabled()).toBe(false)
    expect(posthog.posthogConfigured()).toBe(false)

    posthog.installPosthog()
    nativeAnalytics.installNativeAnalytics(app)
    analytics.trackScreen('home', 'pt')
    analytics.trackEvent('draft_started', { mode: 'champions' })
    analytics.trackPosthogEvent('app_opened', { open_type: 'cold_start' })
    await load()

    expect(posthog.posthogQueueForTests()).toHaveLength(0)
    expect(importer).not.toHaveBeenCalled()
    expect(app.addListener).not.toHaveBeenCalled()
    expect(app.getInfo).not.toHaveBeenCalled()
  })

  it('stays off for every value that is not an explicit yes', async () => {
    for (const value of ['', '0', 'false', 'off', 'no', 'yes please']) {
      vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', value)
      const { posthog } = await loadModules()
      expect(posthog.posthogConfigured(), value).toBe(false)
    }
  })

  it('sends no request with the real SDK, even after the load and a page exit', async () => {
    const posthog = await import('../src/posthog')
    const analytics = await import('../src/analytics')
    const nativeAnalytics = await import('../src/nativeAnalytics')
    posthog.resetPosthogForTests()
    posthog.installPosthog()
    nativeAnalytics.installNativeAnalytics(fakeApp())
    window.dispatchEvent(new Event('pointerdown'))
    analytics.trackScreen('home', 'pt')
    analytics.trackEvent('draft_started', { mode: 'champions' })
    await posthog.loadPosthog()
    await flushSdk()

    expect(sentRequests()).toEqual([])
  })
})

describe('the flag only turns on PostHog in the real iOS app', () => {
  it('keeps Android off (not in the Play Data Safety form yet)', async () => {
    vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '1')
    device.platform = 'android'
    const { posthog } = await loadModules()
    expect(posthog.posthogConfigured()).toBe(false)
  })

  it('keeps the web screenshot build of the app off', async () => {
    vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '1')
    vi.stubEnv('VITE_NATIVE_SCREENSHOT_PLATFORM', 'ios')
    device.platform = 'web'
    device.native = false
    const { posthog } = await loadModules()
    expect(posthog.posthogConfigured()).toBe(false)
  })

  it('does not change the web: the flag is ignored outside the app', async () => {
    vi.unstubAllEnvs()
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    device.platform = 'web'
    device.native = false
    const { posthog, analytics, ph, load } = await loadModules()
    expect(posthog.posthogConfigured()).toBe(true)
    analytics.trackScreen('home', 'pt')
    await load()
    expect(ph.init.mock.calls[0][1]).toMatchObject({ api_host: '/ingest' })
    expect(captured(ph, '$pageview')).toHaveLength(1)
    expect(captured(ph, '$screen')).toHaveLength(0)
  })
})

describe('iOS app with VITE_POSTHOG_NATIVE_ENABLED=1', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '1')
  })

  it('posts to the absolute /ingest with platform=ios, site_host=app and the native app_version', async () => {
    vi.stubEnv('DEV', false)
    const { analytics, nativeAnalytics, ph, load } = await loadModules()
    nativeAnalytics.installNativeAnalytics(fakeApp('1.0.3'), Date.now, async () => 'bundle-42')
    // Queued before the SDK and before the native version resolved.
    analytics.trackEvent('draft_started', { mode: 'champions' })
    await load()
    analytics.trackEvent('season_completed', { mode: 'champions', points: 30 })

    const [key, config] = ph.init.mock.calls[0]
    expect(key).toBe(KEY)
    expect(config).toMatchObject({ api_host: 'https://38zero.com.br/ingest', disable_session_recording: true })
    for (const event of ['app_opened', 'draft_started', 'season_completed']) {
      expect(captured(ph, event)[0], event).toMatchObject({
        app: '38zero',
        platform: 'ios',
        site_host: 'app',
        env: 'prod',
        app_version: '1.0.3+bundle-42',
      })
    }
  })

  // The "Não enviar estatísticas de uso" button is on the privacy page bundled in the app, which the
  // account drawer opens in an iframe of the app's own origin: it writes ANALYTICS_OPT_OUT_KEY in the
  // app's storage, the same key the website uses.
  it('sends nothing from a device that opted out on the privacy page inside the app', async () => {
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const { analytics, nativeAnalytics, ph, importer, load } = await loadModules()
    nativeAnalytics.installNativeAnalytics(fakeApp(), Date.now, async () => null)
    analytics.trackEvent('draft_started', { mode: 'champions' })
    await load()
    analytics.trackScreen('home', 'pt')
    await flushSdk()

    expect(importer).not.toHaveBeenCalled()
    expect(ph.init).not.toHaveBeenCalled()
    expect(ph.capture).not.toHaveBeenCalled()
    expect(sentRequests()).toEqual([])
  })

  it('drops every event once the privacy page inside the app opts out while the app runs', async () => {
    const { analytics, posthog, ph, load } = await loadModules()
    await load()
    analytics.trackEvent('draft_started', { mode: 'champions' })
    expect(captured(ph, 'draft_started')).toHaveLength(1)

    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    analytics.trackEvent('season_completed', { mode: 'champions', points: 30 })
    analytics.trackScreen('multiplayer', 'pt')

    expect(captured(ph, 'season_completed')).toHaveLength(0)
    expect(captured(ph, '$screen')).toHaveLength(0)
    // What the SDK already queued goes through before_send, which now drops it.
    expect(posthog.beforeSend({ uuid: 'queued', event: 'draft_started', properties: {} } as never)).toBeNull()
  })

  it('uses builtin when the app runs the bundle inside the binary', async () => {
    const { nativeAnalytics } = await loadModules()
    await expect(nativeAnalytics.nativeAppVersion(fakeApp('1.0.2'), async () => null)).resolves.toBe('1.0.2+builtin')
    await expect(nativeAnalytics.nativeAppVersion(fakeApp('1.0.2'), async () => 'builtin')).resolves.toBe('1.0.2+builtin')
  })

  it('records $screen with the same screen rule as the web, never $pageview', async () => {
    const { analytics, ph, load } = await loadModules()
    await load()
    analytics.trackScreen('home', 'pt')
    analytics.trackScreen('draft', 'pt', { league: 'brasileirao', mode: 'pontos' } as never)
    analytics.trackScreen('multiplayer', 'pt')

    expect(captured(ph, '$pageview')).toHaveLength(0)
    const screens = captured(ph, '$screen')
    expect(screens.map((screen) => screen.$screen_name)).toEqual(['home', 'multiplayer'])
    expect(screens[1]).toMatchObject({ screen_name: 'multiplayer', previous_screen: 'draft', platform: 'ios' })
  })

  it('sends app_opened on cold start and when back to the foreground after 30 min or more', async () => {
    const { nativeAnalytics, ph, load } = await loadModules()
    const app = fakeApp()
    let now = 1_000_000
    nativeAnalytics.installNativeAnalytics(app, () => now, async () => null)
    nativeAnalytics.installNativeAnalytics(app, () => now, async () => null)
    await load()
    expect(app.addListener).toHaveBeenCalledTimes(1)
    expect(captured(ph, 'app_opened')).toEqual([expect.objectContaining({ open_type: 'cold_start' })])

    app.setActive(false)
    now += nativeAnalytics.APP_REOPEN_AFTER_MS - 1
    app.setActive(true)
    expect(captured(ph, 'app_opened')).toHaveLength(1)

    app.setActive(false)
    now += 5 * 60_000
    // iOS can repeat the background state; the first one counts.
    app.setActive(false)
    now += nativeAnalytics.APP_REOPEN_AFTER_MS - 5 * 60_000
    app.setActive(true)
    expect(captured(ph, 'app_opened')).toHaveLength(2)
    expect(captured(ph, 'app_opened')[1]).toMatchObject({ open_type: 'resume', platform: 'ios' })

    // A foreground event without a background one (or a quick switch) is not a new open.
    app.setActive(true)
    expect(captured(ph, 'app_opened')).toHaveLength(2)
  })

  it('identifies the account with the same hash as the web', async () => {
    const expected = createHash('sha256').update(`38zero-analytics-v1:${RAW_USER_ID}`).digest('hex')
    const originalTextEncoder = globalThis.TextEncoder
    const originalCrypto = globalThis.crypto
    Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: TextEncoder })
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: webcrypto })
    const registered = { account_type: 'registered', membership_status: 'free', app_surface: 'web', preferred_locale: 'pt' } as const
    const ids: Record<string, unknown> = {}
    try {
      for (const platform of ['web', 'ios']) {
        vi.resetModules()
        device.platform = platform
        device.native = platform === 'ios'
        vi.stubEnv('VITE_NATIVE_APP', platform === 'ios' ? '1' : '')
        const { analytics, ph, load } = await loadModules()
        await load()
        await analytics.setAnalyticsIdentity(RAW_USER_ID, registered)
        ids[platform] = ph.identify.mock.calls[0]?.[0]
      }
    } finally {
      Object.defineProperty(globalThis, 'TextEncoder', { configurable: true, value: originalTextEncoder })
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: originalCrypto })
    }
    expect(ids).toEqual({ web: expected, ios: expected })
  })

  it('records replay only with the web switch, with the same masks', async () => {
    vi.stubEnv('VITE_POSTHOG_SESSION_REPLAY', '1')
    const { posthog } = await loadModules()
    const ph = fakePosthog()
    await posthog.loadPosthog(async () => ({ default: ph as never }), async () => ({ sessionRecording: class {} as never }))
    expect(ph.init.mock.calls[0][1]).toMatchObject({
      disable_session_recording: false,
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: '*',
        maskAllElementAttributes: false,
        maskAttributeFn: posthog.maskReplayAttribute,
        blockSelector: posthog.REPLAY_BLOCK_SELECTOR,
      },
    })
  })

  // posthog-recorder logs { tag: '$url_changed', payload: { href } } (rrweb type 5) on every
  // navigation; in the WebView the href is capacitor://localhost/... and gets the web's cleaning.
  it('cleans the capacitor:// href of replay $url_changed events like the web', async () => {
    vi.stubEnv('VITE_POSTHOG_SESSION_REPLAY', '1')
    const { posthog } = await loadModules()
    const snapshotData = [
      { type: 5, data: { tag: '$url_changed', payload: { href: 'capacitor://localhost/multi/ROOM42?invite=x' } }, timestamp: 1 },
      { type: 5, data: { tag: '$url_changed', payload: { href: 'capacitor://localhost/liga/KEY' } }, timestamp: 2 },
      { type: 5, data: { tag: '$url_changed', payload: { href: 'capacitor://evil.example/multi/ROOM43?invite=y' } }, timestamp: 3 },
    ]
    const sent = posthog.beforeSend({ uuid: 's1', event: '$snapshot', properties: { $snapshot_data: snapshotData } } as never) as { properties: Record<string, unknown> } | null
    const data = sent!.properties.$snapshot_data as Array<{ data: { payload: { href: string } } }>
    expect(data.map((event) => event.data.payload.href)).toEqual([
      'capacitor://localhost/multi/:code',
      'capacitor://localhost/liga/:key',
      '',
    ])
    const serialized = JSON.stringify(data)
    for (const secret of ['ROOM42', 'ROOM43', 'invite', '/liga/KEY', 'evil.example', '?']) expect(serialized).not.toContain(secret)
  })

  // rrweb/network@1 (on when the project turns on networkPayloadCapture) records the full URL of
  // every navigation and request; in the WebView the navigation is capacitor://localhost/...
  it('drops replay network plugin events with capacitor:// URLs', async () => {
    vi.stubEnv('VITE_POSTHOG_SESSION_REPLAY', '1')
    const { posthog } = await loadModules()
    const fullSnapshot = { type: 2, data: { node: { id: 1 } }, timestamp: 1 }
    const network = {
      type: 6,
      data: {
        plugin: 'rrweb/network@1',
        payload: {
          requests: [
            { name: 'capacitor://localhost/multi/ROOM42?invite=x', entryType: 'navigation', isInitial: true },
            { name: 'https://abc.supabase.co/rest/v1/multiplayer_rooms?code=eq.ROOM44', entryType: 'resource', initiatorType: 'fetch' },
          ],
        },
      },
      timestamp: 2,
    }
    const sent = posthog.beforeSend({
      uuid: 's2',
      event: '$snapshot',
      properties: { $snapshot_data: [fullSnapshot, network], $session_id: 'sess' },
    } as never) as { properties: Record<string, unknown> } | null
    expect(sent).not.toBeNull()
    const data = sent!.properties.$snapshot_data as unknown[]
    expect(data).toEqual([fullSnapshot])
    expect(data[0]).toBe(fullSnapshot)
    const serialized = JSON.stringify(sent)
    for (const secret of ['rrweb/network', 'ROOM42', 'ROOM44', 'invite', 'capacitor://']) expect(serialized).not.toContain(secret)
  })

  // The recorder passes the page URL to maskCapturedNetworkRequestFn as a bare { name }: in the
  // app it must come back masked and never empty (an empty href drops the replay Meta event).
  it('masks the capacitor:// page URL for the replay recorder without emptying it, and drops requests', async () => {
    const { posthog } = await loadModules()
    const mask = (request: Record<string, unknown>) => posthog.maskReplayRequest(request as never)
    expect(mask({ name: 'capacitor://localhost/multi/ROOM42?invite=x' })).toEqual({
      name: 'capacitor://localhost/multi/:code',
    })
    expect(mask({ name: 'capacitor://localhost/liga/KEY' })).toEqual({ name: 'capacitor://localhost/liga/:key' })
    expect(mask({ name: 'capacitor://localhost/' })).toEqual({ name: 'capacitor://localhost/' })
    for (const name of ['capacitor://localhost/multi/X', 'capacitor://localhost/']) {
      expect(mask({ name })!.name).not.toBe('')
    }
    expect(
      mask({ name: 'capacitor://localhost/multi/ROOM42', entryType: 'navigation', initiatorType: undefined, method: undefined }),
    ).toBeNull()
  })

  describe('fail-open', () => {
    it('keeps the web build id when the native version cannot be read', async () => {
      const { analytics, nativeAnalytics, ph, load } = await loadModules()
      const app = fakeApp()
      app.getInfo.mockRejectedValue(new Error('plugin missing'))
      nativeAnalytics.installNativeAnalytics(app, Date.now, async () => { throw new Error('updater missing') })
      analytics.trackEvent('draft_started', { mode: 'champions' })
      await load()
      expect(captured(ph, 'draft_started')[0].app_version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+/)
    })

    it('does not wait forever for a native version that never resolves', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { posthog, analytics, ph, load } = await loadModules()
      posthog.setNativeAppVersionSource(new Promise(() => {}))
      analytics.trackEvent('draft_started', { mode: 'champions' })
      const loading = load()
      await vi.advanceTimersByTimeAsync(3_000)
      await loading
      expect(captured(ph, 'draft_started')).toHaveLength(1)
    })

    it('swallows a blocked SDK chunk and a failing lifecycle plugin', async () => {
      const { posthog, analytics, nativeAnalytics } = await loadModules()
      const app = fakeApp()
      app.addListener.mockRejectedValue(new Error('not implemented'))
      expect(() => nativeAnalytics.installNativeAnalytics(app, Date.now, async () => null)).not.toThrow()
      await expect(posthog.loadPosthog(async () => { throw new TypeError('Failed to fetch dynamically imported module') })).resolves.toBeUndefined()
      expect(() => {
        analytics.trackScreen('home', 'pt')
        analytics.trackEvent('draft_started', { mode: 'champions' })
      }).not.toThrow()
      expect(posthog.posthogQueueForTests()).toHaveLength(0)
    })

    it('keeps working with the real SDK when /ingest is unreachable', async () => {
      // Offline or blocked: both transports fail.
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
      sendBeacon.mockImplementation(() => { throw new TypeError('blocked') })
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      try {
        const posthog = await import('../src/posthog')
        const analytics = await import('../src/analytics')
        posthog.resetPosthogForTests()
        analytics.trackEvent('draft_started', { mode: 'champions' })
        await posthog.loadPosthog()
        analytics.trackScreen('home', 'pt')
        await flushSdk()
        expect(sentRequests().length).toBeGreaterThan(0)
        expect(() => analytics.trackEvent('season_completed', { mode: 'champions', points: 30 })).not.toThrow()
        await flushSdk()
      } finally {
        process.off('unhandledRejection', unhandled)
      }
      expect(unhandled).not.toHaveBeenCalled()
    })
  })

  it('sends the real SDK batches to https://38zero.com.br/ingest with platform=ios', async () => {
    const posthog = await import('../src/posthog')
    const analytics = await import('../src/analytics')
    const nativeAnalytics = await import('../src/nativeAnalytics')
    posthog.resetPosthogForTests()
    nativeAnalytics.resetNativeAnalyticsForTests()
    nativeAnalytics.installNativeAnalytics(fakeApp('1.0.3'), Date.now, async () => 'bundle-42')
    analytics.trackScreen('home', 'pt')
    await posthog.loadPosthog()
    analytics.trackEvent('draft_started', { mode: 'champions' })
    await flushSdk()

    const requests = sentRequests()
    expect(requests.length).toBeGreaterThan(0)
    for (const { url } of requests) expect(url.startsWith('https://38zero.com.br/ingest/')).toBe(true)
    const events: { event: string; properties: Record<string, unknown> }[] = []
    for (const { body } of requests) {
      const bytes = typeof body === 'string'
        ? new TextEncoder().encode(body)
        : body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : new Uint8Array(body as ArrayBuffer)
      const text = bytes[0] === 0x1f && bytes[1] === 0x8b
        ? await new Response(new Response(bytes as Uint8Array<ArrayBuffer>).body!.pipeThrough(new DecompressionStream('gzip'))).text()
        : new TextDecoder().decode(bytes)
      const parsed = JSON.parse(text) as typeof events | { batch: typeof events }
      events.push(...(Array.isArray(parsed) ? parsed : 'batch' in parsed ? parsed.batch : [parsed as never]))
    }
    const names = events.map((event) => event.event)
    expect(names).toEqual(expect.arrayContaining(['app_opened', '$screen', 'draft_started']))
    expect(names).not.toContain('$pageview')
    for (const event of events.filter((e) => ['app_opened', '$screen', 'draft_started'].includes(e.event))) {
      expect(event.properties, event.event).toMatchObject({ platform: 'ios', site_host: 'app', app_version: '1.0.3+bundle-42' })
    }
  })
})

describe('store purchases (src/nativeBilling.ts)', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '1')
    store.handlers = {}
    store.order = vi.fn(async () => undefined)
    store.invoke = vi.fn(async () => ({ data: {}, error: null }))
  })

  async function flush() {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
  }

  it('sends checkout_started and, once verified, membership_purchased with provider=apple', async () => {
    const { ph, load } = await loadModules()
    const billing = await import('../src/nativeBilling')
    await load()
    await expect(billing.startNativeCheckout('annual', 'user-1')).resolves.toEqual({ ok: true })
    expect(captured(ph, 'checkout_started')).toEqual([
      expect.objectContaining({ provider: 'apple', method: 'app_store', cycle: 'annual', product: 'membership', platform: 'ios', plan: 'native-member-annual', tier: 'member' }),
    ])

    store.handlers.verified!({ finish: async () => {} })
    await flush()
    expect(captured(ph, 'membership_purchased')).toEqual([
      expect.objectContaining({ provider: 'apple', method: 'app_store', cycle: 'annual', product: 'membership' }),
    ])

    // A later receipt refresh is not another purchase.
    store.handlers.verified!({ finish: async () => {} })
    await flush()
    expect(captured(ph, 'membership_purchased')).toHaveLength(1)
  })

  // The account drawer names only a cycle and the plans page a plan key: both reach this function,
  // so the plan and the tier of the event are decided here.
  it('names the plan and the tier of each store checkout, Membro and Patrono', async () => {
    const { ph, load } = await loadModules()
    const billing = await import('../src/nativeBilling')
    await load()
    await expect(billing.startNativeCheckout('monthly', 'user-1')).resolves.toEqual({ ok: true })
    await expect(billing.startNativeCheckout('monthly', 'user-1', 'patron')).resolves.toEqual({ ok: true })
    await expect(billing.startNativeCheckout('annual', 'user-1', 'patron')).resolves.toEqual({ ok: true })
    expect(captured(ph, 'checkout_started').map(({ plan, tier, cycle, provider }) => ({ plan, tier, cycle, provider }))).toEqual([
      { plan: 'native-member-monthly', tier: 'member', cycle: 'monthly', provider: 'apple' },
      { plan: 'native-patron-monthly', tier: 'patron', cycle: 'monthly', provider: 'apple' },
      { plan: 'native-patron-annual', tier: 'patron', cycle: 'annual', provider: 'apple' },
    ])
  })

  it('does not send membership_purchased when native-store-sync answers with an error, and the purchase still completes', async () => {
    const { ph, load } = await loadModules()
    const billing = await import('../src/nativeBilling')
    await load()
    await expect(billing.startNativeCheckout('annual', 'user-1')).resolves.toEqual({ ok: true })
    expect(billing.nativeStoreBusy()).toBe(true)

    // supabase.functions.invoke resolves with { error } on an HTTP failure; it does not reject.
    store.invoke.mockResolvedValueOnce({ data: null, error: new Error('FunctionsHttpError') })
    const finish = vi.fn(async () => {})
    store.handlers.verified!({ finish })
    await flush()
    expect(finish).toHaveBeenCalledTimes(1)
    expect(store.invoke).toHaveBeenLastCalledWith('native-store-sync', { body: {}, headers: { Authorization: 'Bearer token' } })
    expect(captured(ph, 'membership_purchased')).toHaveLength(0)
    // The OTA hold is released all the same.
    expect(billing.nativeStoreBusy()).toBe(false)
    // The checkout stays pending: a later successful sync counts it, once.
    expect(localStorage.getItem('38-0:membership-purchase-pending')).not.toBeNull()
    store.handlers.verified!({ finish })
    await flush()
    expect(captured(ph, 'membership_purchased')).toEqual([
      expect.objectContaining({ provider: 'apple', method: 'app_store', cycle: 'annual' }),
    ])
  })

  it('does not count a cancelled order or a restore as a purchase', async () => {
    const { ph, load } = await loadModules()
    const billing = await import('../src/nativeBilling')
    await load()
    store.order.mockResolvedValueOnce({ code: 6777006, message: 'cancelled' })
    await expect(billing.startNativeCheckout('monthly', 'user-1')).resolves.toMatchObject({ ok: false })
    expect(captured(ph, 'checkout_started')).toHaveLength(1)
    // No orphan pending record for a later, unrelated payment to be attributed to.
    expect(localStorage.getItem('38-0:membership-purchase-pending')).toBeNull()

    await billing.restoreNativePurchases('user-1')
    store.handlers.verified!({ finish: async () => {} })
    await flush()
    expect(captured(ph, 'membership_purchased')).toHaveLength(0)
  })

  it('sends nothing without the flag, and the purchase still goes through', async () => {
    vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '')
    const { ph, load } = await loadModules()
    const billing = await import('../src/nativeBilling')
    await load()
    await expect(billing.startNativeCheckout('annual', 'user-1')).resolves.toEqual({ ok: true })
    store.handlers.verified!({ finish: async () => {} })
    await flush()
    expect(ph.capture).not.toHaveBeenCalled()
    expect(store.invoke).toHaveBeenCalledWith('native-store-sync', { body: {}, headers: { Authorization: 'Bearer token' } })
  })
})
