// @vitest-environment jsdom
//
// Remote flags of the mobile rework (src/remoteFlags.ts): app_shell, onboarding_v1,
// mobile_web_shell and desktop_shell. The rule of phase 0: a flag is off until PostHog answers that
// it is on for this device, and nothing here can change what a player sees while it is off. Since
// 24/11 the two shells of the site are the exception: on until PostHog answers `false` or `control`.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ANALYTICS_OPT_OUT_KEY } from '../src/posthogCommon'
import { bootShell, widthMedia } from './shell-boot'

const KEY = 'phc_testKey1234567890'
const ANON_ID = '0190b7a2-aaaa-7bbb-8ccc-0123456789ab'
const CACHE_KEY = '38-0:flags:v3'
const ID_KEY = '38-0:flags:id:v1'
const OVERRIDE_KEY = '38-0:flags:override:v1'
const EXPOSURE_KEY = '38-0:flags:exposure:v1'
const EPOCH_KEY = '38-0:flags:epoch:v1'

const device = vi.hoisted(() => ({ platform: 'web', native: false }))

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

type FlagAnswer = Record<string, { enabled: boolean; variant?: string | null }>
type FlagsBody = { token: string; distinct_id: string; person_properties: Record<string, string> }

function fakePosthog(distinctId = ANON_ID) {
  let id = distinctId
  let userState: string | undefined
  return {
    init: vi.fn(),
    capture: vi.fn(),
    identify: vi.fn((next: string) => { id = next; userState = 'identified' }),
    reset: vi.fn(() => { id = 'new-anonymous-id'; userState = 'anonymous' }),
    get_distinct_id: vi.fn(() => id),
    get_property: vi.fn((key: string) => (key === '$user_state' ? userState : undefined)),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
    has_opted_out_capturing: vi.fn(() => false),
  }
}

function answerWith(flags: FlagAnswer, extra: Record<string, unknown> = {}): Response {
  const body = { errorsWhileComputingFlags: false, flags: Object.fromEntries(Object.entries(flags).map(([key, flag]) => [key, { key, ...flag }])), ...extra }
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

// The flag epoch of mp-api (GET /v1/client-flags): no route (404) unless a test sets a reply.
function edgeWith(epoch: number, off: string[] = []): Response {
  return new Response(JSON.stringify({ epoch, off }), { status: 200, headers: { 'content-type': 'application/json' } })
}

let edgeReply: () => Response | Promise<Response> = () => new Response(null, { status: 404 })
let edgeFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

// `fetcher` sees only the requests to PostHog; the reads of the epoch go to `edgeFetch`.
function stubFetch(reply: () => Response | Promise<Response> = () => answerWith({})) {
  const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => reply())
  edgeFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => edgeReply())
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (
    String(url).includes('/v1/client-flags') ? edgeFetch(url, init) : fetcher(url, init)
  )))
  return fetcher
}

function bodyOf(fetcher: ReturnType<typeof stubFetch>, call = 0): FlagsBody {
  return JSON.parse(String(fetcher.mock.calls[call][1]?.body)) as FlagsBody
}

async function modules(ph = fakePosthog()) {
  const posthog = await import('../src/posthog')
  const flags = await import('../src/remoteFlags')
  const load = () => posthog.loadPosthog(async () => ({ default: ph as never }))
  return { posthog, flags, ph, load }
}

// The kept answer of a device: `at` is when PostHog answered, `asked` when the device last asked.
function cache(flags: Record<string, boolean | string>, at = Date.now(), asked = at) {
  localStorage.setItem(CACHE_KEY, JSON.stringify({ v: 1, at, asked, flags, careerAt: at }))
}

function kept(): { v: number; at: number; careerAt: number; asked: number; flags: Record<string, boolean | string>; forced?: string[]; epoch?: number } {
  return JSON.parse(localStorage.getItem(CACHE_KEY)!)
}

// A device that has been here before: the id of its events is kept. A new device makes one at boot
// (see "a new device makes the id of its events at boot").
function knownDevice(id = ANON_ID) {
  localStorage.setItem(ID_KEY, id)
}

// The next page load of the same device: new module instances over the same storage.
async function nextPageLoad() {
  vi.resetModules()
  const next = await modules()
  next.flags.installRemoteFlags()
  await settle()
  return next
}

const HOUR = 60 * 60_000

// The answer is applied in the promise chain of the request: a few microtask turns.
async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function captured(ph: ReturnType<typeof fakePosthog>, event: string): Record<string, unknown>[] {
  return ph.capture.mock.calls.filter((call) => call[0] === event).map((call) => call[1] as Record<string, unknown>)
}

// The flags on for a device of the site that has no answer about them (defaultOn in src/flags/registry.ts).
const SITE_DEFAULT_ON = new Set<string>(['mobile_web_shell', 'desktop_shell'])

// What a device of the site reads with no answer: the two shells on, the rest off, no variant.
function expectNoAnswer(flags: typeof import('../src/remoteFlags')) {
  for (const key of flags.REMOTE_FLAG_KEYS) {
    expect(flags.remoteFlag(key), key).toBe(SITE_DEFAULT_ON.has(key))
    expect(flags.remoteFlagVariant(key), key).toBeNull()
  }
}

// Each test loads the modules again, and installRemoteFlags() listens on the one document of the
// file: the listeners of a test are removed with it, or an earlier module instance would answer a
// later test's visibilitychange.
const documentListeners: [string, EventListenerOrEventListenerObject][] = []

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  sessionStorage.clear()
  localStorage.clear()
  device.platform = 'web'
  device.native = false
  edgeReply = () => new Response(null, { status: 404 })
  const add = document.addEventListener.bind(document)
  vi.spyOn(document, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    documentListeners.push([type, listener])
    add(type, listener, options)
  })
})

afterEach(() => {
  for (const [type, listener] of documentListeners.splice(0)) document.removeEventListener(type, listener)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('remote flags: off by default', () => {
  it('keeps every flag at its default (off, the shells of the site on) and asks nothing without a PostHog key', async () => {
    const fetcher = stubFetch(() => answerWith({ app_shell: { enabled: true } }))
    const { flags, posthog } = await modules()
    knownDevice()
    flags.installRemoteFlags()
    await flags.refreshRemoteFlags()
    expectNoAnswer(flags)
    expect(fetcher).not.toHaveBeenCalled()
    expect(Object.keys(posthog.posthogSuperProperties()).filter((name) => name.startsWith('$feature'))).toEqual([])
    await expect(flags.remoteFlagsReady(5000)).resolves.toBeUndefined()
  })

  it('keeps every flag off while the project has none of them: a missing shell of the site is answered off', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const fetcher = stubFetch(() => answerWith({ some_other_flag: { enabled: true } }))
    const { flags, ph, load, posthog } = await modules()
    flags.installRemoteFlags()
    await load()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    for (const key of flags.REMOTE_FLAG_KEYS) expect(flags.remoteFlag(key), key).toBe(false)
    posthog.capturePosthog('draft_started', { mode: 'x' })
    // The two shells were answered (disabled or deleted in the project: `false`, the kill switch);
    // the other two were not, and add nothing.
    expect(captured(ph, '$feature_flag_called').map((p) => [p.$feature_flag, p.$feature_flag_response])).toEqual([
      ['mobile_web_shell', false],
      ['desktop_shell', false],
    ])
    expect(Object.keys(captured(ph, 'draft_started')[0]).filter((name) => name.startsWith('$feature')).sort()).toEqual([
      '$feature/desktop_shell',
      '$feature/mobile_web_shell',
    ])
    // Only the known keys are ever stored.
    expect(JSON.parse(localStorage.getItem(CACHE_KEY)!).flags).toEqual({ mobile_web_shell: false, desktop_shell: false })
  })

  it.each([
    ['a network error', () => { throw new TypeError('offline') }],
    ['a 404 from a proxy without the flags path', () => new Response(null, { status: 404 })],
    ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
    ['a JSON body without flags', () => new Response('{"status":1}', { status: 200 })],
  ])('stays at the default and never throws on %s', async (_name, reply) => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const fetcher = stubFetch(reply as () => Response)
    const { flags } = await modules()
    flags.installRemoteFlags()
    await flags.remoteFlagsReady(5000)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expectNoAnswer(flags)
    // Only the time of the request is kept: no answer, no flag.
    expect(kept()).toMatchObject({ at: 0, flags: {} })
    expect(kept().asked).toBeGreaterThan(0)
    // A failed request is not repeated by this page load.
    await flags.refreshRemoteFlags()
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('ignores a cached value that is not a boolean or a variant slug', async () => {
    cache({ app_shell: 'x y', onboarding_v1: 1 as never, mobile_web_shell: { on: true } as never, desktop_shell: 'no way' })
    const { flags } = await modules()
    expectNoAnswer(flags)
  })
})

describe('remote flags: the request', () => {
  it('asks the same-origin proxy with one small text/plain POST, with the id of the events', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const fetcher = stubFetch()
    const { flags } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe('/ingest/flags/?v=2')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'text/plain' } })
    expect(bodyOf(fetcher)).toEqual({
      token: KEY,
      distinct_id: ANON_ID,
      // (jsdom's browser language is English.)
      person_properties: { platform: 'web', layout: 'desktop', locale: 'en', env: 'dev', site_host: 'other' },
    })
  })

  it('a new device makes the id of its events at boot and asks once with it; the SDK starts with that id', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const fetcher = stubFetch()
    const { flags, ph, load } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    const id = bodyOf(fetcher).distinct_id
    // The format of the SDK's own ids (UUID v7).
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(bodyOf(fetcher).person_properties).toMatchObject({ platform: 'web' })
    expect(bodyOf(fetcher).person_properties).not.toHaveProperty('platform_no_id')
    expect(localStorage.getItem(ID_KEY)).toBe(id)
    await expect(flags.remoteFlagsReady(5000)).resolves.toBeUndefined()

    // The SDK has kept nothing yet: it starts with the same id, so flags and events are one person.
    await load()
    await settle()
    expect(ph.init).toHaveBeenCalledTimes(1)
    expect(ph.init.mock.calls[0][1]).toMatchObject({ bootstrap: { distinctID: id } })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('a device whose SDK kept an id (a landing page, an older build) asks with it, and the SDK keeps it', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    localStorage.setItem(`ph_${KEY}_posthog`, JSON.stringify({ distinct_id: ANON_ID, $device_id: ANON_ID }))
    const fetcher = stubFetch()
    const { flags, ph, load } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(bodyOf(fetcher)).toMatchObject({ distinct_id: ANON_ID })
    await load()
    await settle()
    // No bootstrap: it would overwrite the id the SDK kept.
    expect(ph.init.mock.calls[0][1]).not.toHaveProperty('bootstrap')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('a device that cannot make an id asks nothing until the SDK has its id, then asks once, with it', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    vi.stubGlobal('crypto', undefined)
    const fetcher = stubFetch()
    const { flags, ph, load } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(fetcher).not.toHaveBeenCalled()
    await expect(flags.remoteFlagsReady(5000)).resolves.toBeUndefined()

    await load()
    await settle()
    expect(ph.init.mock.calls[0][1]).not.toHaveProperty('bootstrap')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(bodyOf(fetcher)).toMatchObject({ distinct_id: ANON_ID, person_properties: { platform: 'web' } })
    expect(localStorage.getItem(ID_KEY)).toBe(ANON_ID)
  })

  it('uses the id kept from the last visit at boot, before the SDK loads', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const fetcher = stubFetch()
    const { flags, load } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(bodyOf(fetcher)).toMatchObject({ distinct_id: ANON_ID, person_properties: { platform: 'web' } })
    // The SDK then reports the same id: no second request.
    await load()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('a sign-in does not ask again: the new id goes with the next request, 12 hours later', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const account = 'a'.repeat(64)
    const replies: ((response: Response) => void)[] = []
    const fetcher = stubFetch(() => new Promise<Response>((resolve) => { replies.push(resolve) }))
    const { flags, posthog, load } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    // The account arrives while the request is out, and again after its answer.
    await load()
    posthog.setPosthogIdentity(account, { account_type: 'registered' })
    await settle()
    replies[0](answerWith({}))
    await settle()
    posthog.setPosthogIdentity(null)
    posthog.setPosthogIdentity(account, { account_type: 'registered' })
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(bodyOf(fetcher).distinct_id).toBe(ANON_ID)
    expect(localStorage.getItem(ID_KEY)).toBe(account)

    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + flags.REMOTE_FLAGS_REFRESH_AFTER_MS - 60_000)
    await nextPageLoad()
    expect(fetcher).toHaveBeenCalledTimes(1)
    vi.spyOn(Date, 'now').mockReturnValue(now + flags.REMOTE_FLAGS_REFRESH_AFTER_MS + 60_000)
    await nextPageLoad()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(bodyOf(fetcher, 1)).toMatchObject({ distinct_id: account, person_properties: { platform: 'web' } })
  })

  it('a visitor who opted out of usage statistics asks nothing and has every flag at its default', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    // An answer kept from before the opt-out (made on the privacy page) does not survive it: not
    // the shell turned off, not the onboarding turned on. The shells of the site are the layout of
    // the site now, so that visitor has them on, like a new device.
    cache({ mobile_web_shell: false, desktop_shell: false, onboarding_v1: 'test' }, 1)
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    const fetcher = stubFetch(() => answerWith({ mobile_web_shell: { enabled: true } }))
    const { flags, load } = await modules()
    flags.installRemoteFlags()
    await load()
    await settle()
    await flags.refreshRemoteFlags()
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).not.toHaveBeenCalled()
    expectNoAnswer(flags)
    expect(localStorage.getItem(ID_KEY)).toBeNull()
    expect(localStorage.getItem(CACHE_KEY)).toBeNull()
    await expect(flags.remoteFlagsReady(5000)).resolves.toBeUndefined()
  })

  it('an opt-out in this page asks nothing more and forgets the id and the answer', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const fetcher = stubFetch(() => answerWith({ mobile_web_shell: { enabled: false }, onboarding_v1: { enabled: true } }))
    const { flags, posthog, load } = await modules()
    flags.installRemoteFlags()
    await load()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(ID_KEY)).toBe(ANON_ID)
    expect(kept().flags).toEqual({ mobile_web_shell: false, onboarding_v1: true, desktop_shell: false })
    posthog.setAnalyticsOptOut(true)
    await settle()
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(ID_KEY)).toBeNull()
    expect(localStorage.getItem(CACHE_KEY)).toBeNull()

    // The next page load: nothing asked, every flag at its default.
    const next = await nextPageLoad()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expectNoAnswer(next.flags)
  })

  it('an answer that arrives after the opt-out is not kept', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const replies: ((response: Response) => void)[] = []
    const fetcher = stubFetch(() => new Promise<Response>((resolve) => { replies.push(resolve) }))
    const { flags, posthog } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    posthog.setAnalyticsOptOut(true)
    replies[0](answerWith({ mobile_web_shell: { enabled: false }, onboarding_v1: { enabled: true } }))
    await settle()
    expect(localStorage.getItem(CACHE_KEY)).toBeNull()
    expectNoAnswer(flags)
  })

  it('the Android app sends no events, so it asks without an id; the iOS app asks the absolute proxy', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '1')
    device.native = true
    device.platform = 'android'
    knownDevice()
    const fetcher = stubFetch()
    const android = await modules()
    android.flags.installRemoteFlags()
    await settle()
    expect(fetcher.mock.calls[0][0]).toBe('https://38zero.com.br/ingest/flags/?v=2')
    expect(bodyOf(fetcher)).toEqual({
      token: KEY,
      distinct_id: 'no-id',
      // `platform_no_id`, not `platform`: a condition on `platform` never matches a device without an id.
      person_properties: { platform_no_id: 'android', layout: 'desktop', locale: 'en', env: 'dev', site_host: 'app' },
    })
    expect(localStorage.getItem(ID_KEY)).toBeNull()
    // The same budget as every device: the next launch asks nothing.
    await nextPageLoad()
    expect(fetcher).toHaveBeenCalledTimes(1)

    vi.resetModules()
    device.platform = 'ios'
    localStorage.clear()
    knownDevice()
    const ios = await modules()
    ios.flags.installRemoteFlags()
    await settle()
    expect(fetcher.mock.calls[1][0]).toBe('https://38zero.com.br/ingest/flags/?v=2')
    expect(bodyOf(fetcher, 1)).toMatchObject({ distinct_id: ANON_ID, person_properties: { platform: 'ios', site_host: 'app' } })
  })

  it('tells a phone-width site apart (layout)', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({ matches: query === '(max-width: 640px)', media: query }) as MediaQueryList)
    const fetcher = stubFetch()
    const { flags } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(bodyOf(fetcher).person_properties.layout).toBe('phone')
  })
})

// PostHog bills each request to /flags: a device asks at most once in 12 hours.
describe('remote flags: one request per device in 12 hours', () => {
  it('replaces the v2 answer with one fresh request and preserves the QA override and owed exposure', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const now = Date.now()
    localStorage.setItem('38-0:flags:v2', JSON.stringify({ v: 1, at: now - 60_000, asked: now - 60_000, flags: { career_mode: false } }))
    const override = JSON.stringify({ match_3d: true })
    localStorage.setItem(OVERRIDE_KEY, override)
    localStorage.setItem(EXPOSURE_KEY, JSON.stringify({ v: 1, flags: { onboarding_v1: 'test' } }))
    const fetcher = stubFetch(() => answerWith({ career_mode: { enabled: true }, match_3d: { enabled: false } }))
    const { flags, ph, load } = await modules()
    flags.installRemoteFlags()
    await flags.remoteFlagsReady(5000)
    expect(localStorage.getItem('38-0:flags:v2')).toBeNull()
    expect(kept().flags).toMatchObject({ career_mode: true, match_3d: false })
    expect(localStorage.getItem(OVERRIDE_KEY)).toBe(override)
    expect(flags.remoteFlag('match_3d')).toBe(true)
    await load()
    expect(captured(ph, '$feature_flag_called')).toEqual([
      expect.objectContaining({ $feature_flag: 'onboarding_v1', $feature_flag_response: 'test' }),
    ])
    expect(localStorage.getItem(EXPOSURE_KEY)).toBeNull()

    const next = await nextPageLoad()
    await next.load()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(captured(next.ph, '$feature_flag_called')).toEqual([])
  })

  it('keeps the answer for 12 hours: no request at boot or when the page comes back before that', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const now = Date.now()
    cache({}, now - 60_000)
    const fetcher = stubFetch()
    const { flags } = await modules()
    expect(flags.REMOTE_FLAGS_REFRESH_AFTER_MS).toBeGreaterThanOrEqual(12 * HOUR)
    flags.installRemoteFlags()
    await settle()
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).not.toHaveBeenCalled()
    await expect(flags.remoteFlagsReady(5000)).resolves.toBeUndefined()

    vi.spyOn(Date, 'now').mockReturnValue(now + 12 * HOUR - 2 * 60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).not.toHaveBeenCalled()

    vi.spyOn(Date, 'now').mockReturnValue(now + 12 * HOUR)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('asks once however many times the page is loaded, comes back to the front or changes its id', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const fetcher = stubFetch(() => answerWith({ mobile_web_shell: { enabled: true } }))
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    // The first visit of a new device, with a sign-in.
    const first = await modules()
    first.flags.installRemoteFlags()
    await first.load()
    await settle()
    first.posthog.setPosthogIdentity('b'.repeat(64), { account_type: 'registered' })
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    // Reloads, returns to the tab and a sign-out over the next 12 hours.
    for (const minutes of [1, 31, 61, 180, 719]) {
      clock.mockReturnValue(now + minutes * 60_000)
      const next = await nextPageLoad()
      document.dispatchEvent(new Event('visibilitychange'))
      await next.load()
      next.posthog.setPosthogIdentity(null)
      await settle()
      expect(next.flags.remoteFlag('mobile_web_shell')).toBe(true)
    }
    expect(fetcher).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(now + 12 * HOUR)
    await nextPageLoad()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('counts the request of another tab of the same device, and takes its answer', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    cache({}, now - 11 * HOUR)
    const fetcher = stubFetch()
    const { flags } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(fetcher).not.toHaveBeenCalled()
    // Two hours later another tab asked and got an answer. This one comes back to the front.
    clock.mockReturnValue(now + 2 * HOUR)
    cache({ onboarding_v1: true }, now + 2 * HOUR - 60_000)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).not.toHaveBeenCalled()
    expect(flags.remoteFlag('onboarding_v1')).toBe(true)
    // The answer of the other tab is not overwritten by what this one had.
    expect(kept().flags).toEqual({ onboarding_v1: true })
  })

  it('a request with no answer is not repeated by its page load, and by a later one only after an hour', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    cache({ mobile_web_shell: true }, now - 13 * HOUR)
    const fetcher = stubFetch(() => new Response(null, { status: 503 }))
    const { flags } = await modules()
    expect(flags.REMOTE_FLAGS_RETRY_AFTER_MS).toBeGreaterThanOrEqual(HOUR)
    flags.installRemoteFlags()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    // The last answer stays.
    expect(kept()).toMatchObject({ at: now - 13 * HOUR, asked: now, flags: { mobile_web_shell: true } })

    clock.mockReturnValue(now + 3 * HOUR)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)

    clock.mockReturnValue(now + HOUR - 60_000)
    const soon = await nextPageLoad()
    expect(soon.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)

    clock.mockReturnValue(now + HOUR)
    await nextPageLoad()
    expect(fetcher).toHaveBeenCalledTimes(2)
    // That one failed too: an hour from it, not from the first.
    clock.mockReturnValue(now + 2 * HOUR - 60_000)
    await nextPageLoad()
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('asks again when the kept time is in the future (a clock that was wrong)', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    cache({}, Date.now() + 30 * 24 * HOUR)
    const fetcher = stubFetch()
    const { flags } = await modules()
    flags.installRemoteFlags()
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

describe('remote flags: values', () => {
  beforeEach(() => knownDevice())

  it('turns a flag on from the answer, keeps it for the next page load and reads it before any request', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    stubFetch(() => answerWith({ mobile_web_shell: { enabled: true }, onboarding_v1: { enabled: false } }))
    const first = await modules()
    first.flags.installRemoteFlags()
    await first.flags.remoteFlagsReady(5000)
    expect(first.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(false)

    // The next page load: the kept answer is there synchronously, with the network down.
    vi.resetModules()
    stubFetch(() => { throw new TypeError('offline') })
    const second = await modules()
    expect(second.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(second.flags.remoteFlag('onboarding_v1')).toBe(false)
  })

  it('never turns a flag on outside its surface, whatever the project answers', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const everything = () => answerWith({ app_shell: { enabled: true }, onboarding_v1: { enabled: true }, mobile_web_shell: { enabled: true } })
    stubFetch(everything)
    const web = await modules()
    web.flags.installRemoteFlags()
    await web.flags.remoteFlagsReady(5000)
    expect(web.flags.remoteFlag('app_shell')).toBe(false)
    expect(web.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(web.flags.remoteFlag('onboarding_v1')).toBe(true)
    // desktop_shell is left out of the answer: a complete answer stores it as off.
    expect(JSON.parse(localStorage.getItem(CACHE_KEY)!).flags).toEqual({ onboarding_v1: true, mobile_web_shell: true, desktop_shell: false })

    vi.resetModules()
    localStorage.clear()
    // The Android app sends no events and has no id: it asks at once.
    device.native = true
    device.platform = 'android'
    stubFetch(everything)
    const app = await modules()
    app.flags.installRemoteFlags()
    await app.flags.remoteFlagsReady(5000)
    expect(app.flags.remoteFlag('app_shell')).toBe(true)
    expect(app.flags.remoteFlag('mobile_web_shell')).toBe(false)
    expect(app.flags.remoteFlag('desktop_shell')).toBe(false)
    expect(app.flags.remoteFlag('onboarding_v1')).toBe(true)
  })

  it.each(['ios', 'android'])('keeps the web-only match_3d flag off on %s even with a QA override', async (platform) => {
    device.native = true
    device.platform = platform
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ match_3d: true }))
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(false)
  })

  it.each(['ios', 'android'])('rejects a positive match_3d answer on %s', async (platform) => {
    device.native = true
    device.platform = platform
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const fetcher = stubFetch(() => answerWith({ match_3d: { enabled: true } }))
    const { flags } = await modules()
    await flags.refreshRemoteFlags()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(flags.remoteFlag('match_3d')).toBe(false)
    expect(kept().flags).not.toHaveProperty('match_3d')
  })

  it.each(['ios', 'android'])('rejects a cached match_3d value on %s', async (platform) => {
    device.native = true
    device.platform = platform
    cache({ match_3d: true })
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(false)
  })

  it('does not change a flag under the player: the first read pins it until the next page load', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    cache({ mobile_web_shell: true }, Date.now() - 24 * 60 * 60_000)
    // The project turned the shell off and the onboarding on since the last visit.
    stubFetch(() => answerWith({ mobile_web_shell: { enabled: false }, onboarding_v1: { enabled: true } }))
    const { flags } = await modules()
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    flags.installRemoteFlags()
    await flags.remoteFlagsReady(5000)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    // Nobody had read this one yet, so it takes the new answer.
    expect(flags.remoteFlag('onboarding_v1')).toBe(true)

    vi.resetModules()
    const next = await modules()
    expect(next.flags.remoteFlag('mobile_web_shell')).toBe(false)
  })

  it('reads the variant of an A/B test, with control counted as off', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    stubFetch(() => answerWith({ onboarding_v1: { enabled: true, variant: 'control' }, mobile_web_shell: { enabled: true, variant: 'test' } }))
    const { flags } = await modules()
    flags.installRemoteFlags()
    await flags.remoteFlagsReady(5000)
    expect(flags.remoteFlagVariant('onboarding_v1')).toBe('control')
    expect(flags.remoteFlag('onboarding_v1')).toBe(false)
    expect(flags.remoteFlagVariant('mobile_web_shell')).toBe('test')
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
  })

  // The A/B test of the member offer at the end of a lost Daily (src/memberOffer.ts).
  it('daily_retry_offer_v2: no variant without an answer or at 0%, control or v2 from the answer, on the site and in the apps', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    // No answer about it: the flag is not created yet.
    stubFetch(() => answerWith({ mobile_web_shell: { enabled: true } }))
    const missing = await modules()
    missing.flags.installRemoteFlags()
    await missing.flags.remoteFlagsReady(5000)
    expect(missing.flags.remoteFlagVariant('daily_retry_offer_v2')).toBeNull()
    expect(missing.flags.remoteFlag('daily_retry_offer_v2')).toBe(false)
    expect(kept().flags).not.toHaveProperty('daily_retry_offer_v2')

    // Created at 0%: answered off, still no variant.
    vi.resetModules()
    localStorage.removeItem(CACHE_KEY)
    stubFetch(() => answerWith({ daily_retry_offer_v2: { enabled: false } }))
    const off = await modules()
    off.flags.installRemoteFlags()
    await off.flags.remoteFlagsReady(5000)
    expect(off.flags.remoteFlagVariant('daily_retry_offer_v2')).toBeNull()
    // Let the SDK take the off exposure before simulating a reload. Otherwise the next
    // page correctly retries it alongside its own variant exposure.
    await off.load()
    expect(captured(off.ph, '$feature_flag_called')).toEqual([
      expect.objectContaining({ $feature_flag: 'daily_retry_offer_v2', $feature_flag_response: false }),
    ])

    for (const variant of ['control', 'v2']) {
      vi.resetModules()
      localStorage.removeItem(CACHE_KEY)
      stubFetch(() => answerWith({ daily_retry_offer_v2: { enabled: true, variant } }))
      const web = await modules()
      web.flags.installRemoteFlags()
      await web.flags.remoteFlagsReady(5000)
      expect(web.flags.remoteFlagVariant('daily_retry_offer_v2'), variant).toBe(variant)
      // The exposure of the test, sent once, at the read.
      expect(captured(web.ph, '$feature_flag_called'), variant).toEqual([])
      await web.load()
      expect(captured(web.ph, '$feature_flag_called').map((event) => [event.$feature_flag, event.$feature_flag_response]), variant).toEqual([['daily_retry_offer_v2', variant]])
    }

    // The store app follows the same flag.
    vi.resetModules()
    localStorage.clear()
    device.native = true
    device.platform = 'android'
    stubFetch(() => answerWith({ daily_retry_offer_v2: { enabled: true, variant: 'v2' } }))
    const app = await modules()
    app.flags.installRemoteFlags()
    await app.flags.remoteFlagsReady(5000)
    expect(app.flags.remoteFlagVariant('daily_retry_offer_v2')).toBe('v2')
  })

  it('keeps the last value of a flag a partial answer misses', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    cache({ mobile_web_shell: true, onboarding_v1: true }, 1)
    stubFetch(() => answerWith({ onboarding_v1: { enabled: false } }, { errorsWhileComputingFlags: true }))
    const { flags } = await modules()
    flags.installRemoteFlags()
    await flags.remoteFlagsReady(5000)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(flags.remoteFlag('onboarding_v1')).toBe(false)
  })

  it('keeps the last values when a flag failed to evaluate or the project is over its flags quota', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    cache({ mobile_web_shell: true, onboarding_v1: true }, 1)
    stubFetch(() => answerWith({ mobile_web_shell: { enabled: false, failed: true } as never }))
    const failed = await modules()
    failed.flags.installRemoteFlags()
    await failed.flags.remoteFlagsReady(5000)
    expect(failed.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(failed.flags.remoteFlag('onboarding_v1')).toBe(true)

    // Over the quota PostHog answers with no flags at all: that is not "everything off".
    vi.resetModules()
    cache({ mobile_web_shell: true }, 1)
    const fetcher = stubFetch(() => answerWith({}, { quotaLimited: ['feature_flags'] }))
    const limited = await modules()
    limited.flags.installRemoteFlags()
    await limited.flags.remoteFlagsReady(5000)
    expect(limited.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(kept().flags).toEqual({ mobile_web_shell: true })
    // It is an answer all the same: the device does not ask again before the 12 hours.
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(kept().at).toBeGreaterThan(1)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 2 * HOUR)
    await nextPageLoad()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('a device override turns a flag on for QA, inside its surface and without an exposure event', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ app_shell: true, mobile_web_shell: true, unknown_flag: true }))
    stubFetch(() => answerWith({ mobile_web_shell: { enabled: false } }))
    const { flags, posthog, ph, load } = await modules()
    flags.installRemoteFlags()
    await load()
    await flags.remoteFlagsReady(5000)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(flags.remoteFlag('app_shell')).toBe(false)
    expect(captured(ph, '$feature_flag_called')).toEqual([])
    posthog.capturePosthog('draft_started', { mode: 'x' })
    // Only desktop_shell, which the answer left out (off) and no override forces.
    expect(Object.keys(captured(ph, 'draft_started')[0]).filter((name) => name.startsWith('$feature'))).toEqual(['$feature/desktop_shell'])
  })

  it('remoteFlagsReady stops waiting after its timeout when the answer does not come', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    vi.useFakeTimers()
    stubFetch(() => new Promise<Response>(() => {}))
    const { flags } = await modules()
    flags.installRemoteFlags()
    let ready = false
    void flags.remoteFlagsReady(1500).then(() => { ready = true })
    await vi.advanceTimersByTimeAsync(1499)
    expect(ready).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(ready).toBe(true)
    expect(flags.remoteFlag('onboarding_v1')).toBe(false)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
  })

  it('remoteFlagsReady holds the first screen of a new device for its first answer, so a flag reaches it', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    localStorage.removeItem(ID_KEY)
    vi.useFakeTimers()
    let reply: ((response: Response) => void) | null = null
    const fetcher = stubFetch(() => new Promise<Response>((resolve) => { reply = resolve }))
    const { flags } = await modules()
    flags.installRemoteFlags()
    let ready = false
    void flags.remoteFlagsReady(3000).then(() => { ready = true })
    await vi.advanceTimersByTimeAsync(400)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(ready).toBe(false)
    reply!(answerWith({ mobile_web_shell: { enabled: false }, desktop_shell: { enabled: true }, onboarding_v1: { enabled: true } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(ready).toBe(true)
    // The first screen of the new device follows the answer, not a default: the onboarding on, and
    // a shell the project turned off is off.
    expect(flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(false)
    expect(flags.remoteFlag('desktop_shell')).toBe(true)
  })
})

// The shell flags are kill switches within their own surfaces: the layout is on without an answer.
describe('remote flags: the shells are on by default in their own surface', () => {
  it('the site has both of its shells on at its first page load, without an exposure event', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    // Its request (sent at boot, with the id it made) gets no answer in this test.
    stubFetch(() => new Promise<Response>(() => {}))
    const { flags, posthog, ph, load } = await modules()
    flags.installRemoteFlags()
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(flags.remoteFlag('desktop_shell')).toBe(true)
    expect(flags.remoteFlag('app_shell')).toBe(false)
    expect(flags.remoteFlag('onboarding_v1')).toBe(false)
    // A default is not an answer: PostHog hears nothing about it.
    await load()
    await settle()
    posthog.capturePosthog('draft_started', { mode: 'x' })
    expect(captured(ph, '$feature_flag_called')).toEqual([])
    expect(Object.keys(captured(ph, 'draft_started')[0]).filter((name) => name.startsWith('$feature'))).toEqual([])

  })

  describe('the iOS app', () => {
    beforeEach(() => {
      device.native = true
      device.platform = 'ios'
      vi.stubEnv('VITE_POSTHOG_KEY', KEY)
      vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '1')
    })

    it('opens with the shell after the boot wait, with no exposure; a late kill switch applies next launch', async () => {
      vi.useFakeTimers()
      let reply!: (response: Response) => void
      const fetcher = stubFetch(() => new Promise<Response>((resolve) => { reply = resolve }))
      const first = await modules()
      first.flags.installRemoteFlags()
      const ready = first.flags.remoteFlagsReady()
      await vi.advanceTimersByTimeAsync(1500)
      await ready
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(first.flags.remoteFlagUnexposed('app_shell')).toBe(true)
      expect(first.flags.remoteFlag('app_shell')).toBe(true)
      expect(first.flags.remoteFlag('mobile_web_shell')).toBe(false)
      expect(first.flags.remoteFlag('desktop_shell')).toBe(false)
      expect(first.flags.remoteFlag('onboarding_v1')).toBe(false)
      await first.load()
      first.posthog.capturePosthog('draft_started', { mode: 'x' })
      expect(captured(first.ph, 'draft_started')[0]).not.toHaveProperty('$feature/app_shell')
      expect(captured(first.ph, '$feature_flag_called')).toEqual([])
      expect(localStorage.getItem(EXPOSURE_KEY)).toBeNull()

      reply(answerWith({ app_shell: { enabled: false } }))
      await first.flags.refreshRemoteFlags()
      expect(first.flags.remoteFlag('app_shell')).toBe(true)
      expect(captured(first.ph, '$feature_flag_called')).toEqual([])
      const next = await nextPageLoad()
      expect(next.flags.remoteFlag('app_shell')).toBe(false)
      expect(fetcher).toHaveBeenCalledTimes(1)
    })

    it('opens with the shell after a blocked request, without exposing a default', async () => {
      const fetcher = stubFetch(() => { throw new TypeError('Failed to fetch') })
      const { flags, ph, load } = await modules()
      flags.installRemoteFlags()
      await flags.remoteFlagsReady()
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(kept()).toMatchObject({ at: 0, flags: {} })
      expect(flags.remoteFlag('app_shell')).toBe(true)
      await load()
      expect(captured(ph, '$feature_flag_called')).toEqual([])
    })

    it('opens with the shell after opt-out, ignoring a stored kill switch and without making a request', async () => {
      cache({ app_shell: false })
      localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
      const fetcher = stubFetch()
      const { flags, ph, load } = await modules()
      flags.installRemoteFlags()
      await flags.remoteFlagsReady()
      expect(flags.remoteFlag('app_shell')).toBe(true)
      expect(fetcher).not.toHaveBeenCalled()
      expect(localStorage.getItem(CACHE_KEY)).toBeNull()
      expect(localStorage.getItem(EXPOSURE_KEY)).toBeNull()
      await load()
      expect(captured(ph, '$feature_flag_called')).toEqual([])
    })

    it.each<{ name: string; answer: FlagAnswer; value: boolean | string }>([
      { name: 'false', answer: { app_shell: { enabled: false } }, value: false },
      { name: 'control', answer: { app_shell: { enabled: true, variant: 'control' } }, value: 'control' },
      { name: 'omitted in a complete answer', answer: {}, value: false },
    ])('turns the shell off at boot and exposes the answer once: $name', async ({ answer, value }) => {
      stubFetch(() => answerWith(answer))
      const { flags, ph, load } = await modules()
      flags.installRemoteFlags()
      await flags.remoteFlagsReady()
      expect(kept().flags).toEqual({ app_shell: value })
      expect(flags.remoteFlag('app_shell')).toBe(false)
      expect(flags.remoteFlag('app_shell')).toBe(false)
      await load()
      expect(captured(ph, '$feature_flag_called')).toEqual([
        expect.objectContaining({ $feature_flag: 'app_shell', $feature_flag_response: value }),
      ])
    })
  })

  it.each([
    ['false (the flag at 0%)', { mobile_web_shell: { enabled: false }, desktop_shell: { enabled: false } }],
    ['the control variant of an experiment', { mobile_web_shell: { enabled: true, variant: 'control' }, desktop_shell: { enabled: true, variant: 'control' } }],
    ['nothing about them in a complete answer (the flag disabled)', { onboarding_v1: { enabled: false } }],
  ])('the kill switch: an answer of %s turns both off from the next page load', async (_name, answer) => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    const fetcher = stubFetch(() => answerWith(answer as FlagAnswer))
    const { flags } = await modules()
    // The first screen read them before the answer: they stay on in this page load.
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    flags.installRemoteFlags()
    await flags.remoteFlagsReady(5000)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    // Nobody had read this one yet.
    expect(flags.remoteFlag('desktop_shell')).toBe(false)

    const next = await nextPageLoad()
    expect(next.flags.remoteFlag('mobile_web_shell')).toBe(false)
    expect(next.flags.remoteFlag('desktop_shell')).toBe(false)
  })

  it('a partial answer or one over the quota does not turn them off', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    stubFetch(() => answerWith({ onboarding_v1: { enabled: true } }, { errorsWhileComputingFlags: true }))
    const partial = await modules()
    partial.flags.installRemoteFlags()
    await partial.flags.remoteFlagsReady(5000)
    expect(kept().flags).toEqual({ onboarding_v1: true })
    expect(partial.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(partial.flags.remoteFlag('desktop_shell')).toBe(true)

    vi.resetModules()
    localStorage.clear()
    knownDevice()
    stubFetch(() => answerWith({}, { quotaLimited: ['feature_flags'] }))
    const limited = await modules()
    limited.flags.installRemoteFlags()
    await limited.flags.remoteFlagsReady(5000)
    expect(kept().flags).toEqual({})
    expect(limited.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(limited.flags.remoteFlag('desktop_shell')).toBe(true)
  })

  it('a device override of false turns a shell off for QA', async () => {
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ desktop_shell: false }))
    const { flags } = await modules()
    expect(flags.remoteFlag('desktop_shell')).toBe(false)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
  })

  // A screen outside an experiment reads its flag with remoteFlagUnexposed: the default is the same.
  it('a shell with no answer is on for an unexposed read too, and neither read tells PostHog about a default', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    // The request of the new device gets no answer in this test.
    stubFetch(() => new Promise<Response>(() => {}))
    const { flags, posthog, ph, load } = await modules()
    flags.installRemoteFlags()
    // The unexposed read comes first: it is the one that pins the value of this page load.
    expect(flags.remoteFlagUnexposed('mobile_web_shell')).toBe(true)
    expect(flags.remoteFlagUnexposed('desktop_shell')).toBe(true)
    expect(flags.remoteFlagUnexposed('app_shell')).toBe(false)
    expect(flags.remoteFlagUnexposed('onboarding_v1')).toBe(false)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(flags.remoteFlag('desktop_shell')).toBe(true)
    expect(flags.remoteFlag('onboarding_v1')).toBe(false)
    await load()
    await settle()
    posthog.capturePosthog('draft_started', { mode: 'x' })
    expect(captured(ph, '$feature_flag_called')).toEqual([])
    expect(Object.keys(captured(ph, 'draft_started')[0]).filter((name) => name.startsWith('$feature'))).toEqual([])

    // The store app is outside the surface of both: no default there, by either read.
    vi.resetModules()
    localStorage.clear()
    device.native = true
    device.platform = 'ios'
    const app = await modules()
    expect(app.flags.remoteFlagUnexposed('mobile_web_shell')).toBe(false)
    expect(app.flags.remoteFlagUnexposed('desktop_shell')).toBe(false)
    expect(app.flags.remoteFlag('mobile_web_shell')).toBe(false)
  })

  it('the kill switch reaches an unexposed read, and only remoteFlag sends the exposure of a shell', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    cache({ mobile_web_shell: false, desktop_shell: 'control' })
    const fetcher = stubFetch()
    const { flags, ph, load } = await modules()
    flags.installRemoteFlags()
    await load()
    await settle()
    expect(fetcher).not.toHaveBeenCalled()

    expect(flags.remoteFlagUnexposed('mobile_web_shell')).toBe(false)
    expect(flags.remoteFlagUnexposed('desktop_shell')).toBe(false)
    expect(captured(ph, '$feature_flag_called')).toEqual([])

    expect(flags.remoteFlag('mobile_web_shell')).toBe(false)
    expect(flags.remoteFlagUnexposed('mobile_web_shell')).toBe(false)
    expect(captured(ph, '$feature_flag_called').map((p) => [p.$feature_flag, p.$feature_flag_response])).toEqual([
      ['mobile_web_shell', false],
    ])
  })
})

describe('remote flags: what PostHog hears', () => {
  it('sends the exposure once per page load and marks every event with the value, false included', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    stubFetch(() => answerWith({ mobile_web_shell: { enabled: true }, onboarding_v1: { enabled: false } }))
    const { flags, posthog, ph, load } = await modules()
    flags.installRemoteFlags()
    await load()
    await flags.remoteFlagsReady(5000)
    await settle()
    expect(captured(ph, '$feature_flag_called')).toEqual([])

    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(flags.remoteFlagVariant('mobile_web_shell')).toBeNull()
    expect(flags.remoteFlag('onboarding_v1')).toBe(false)
    expect(flags.remoteFlag('app_shell')).toBe(false)
    expect(captured(ph, '$feature_flag_called').map((p) => [p.$feature_flag, p.$feature_flag_response])).toEqual([
      ['mobile_web_shell', true],
      ['onboarding_v1', false],
    ])

    posthog.capturePosthog('draft_started', { mode: 'x' })
    const event = captured(ph, 'draft_started')[0]
    expect(event).toMatchObject({ '$feature/mobile_web_shell': true, '$feature/onboarding_v1': false, platform: 'web' })
    expect(event).not.toHaveProperty('$feature/app_shell')
  })

  it('a read for a device outside the experiment pins the value and sends no exposure; a counted read still sends one', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    stubFetch(() => answerWith({ onboarding_v1: { enabled: true, variant: 'test' }, mobile_web_shell: { enabled: true } }))
    const { flags, ph, load } = await modules()
    flags.installRemoteFlags()
    await load()
    await flags.remoteFlagsReady(5000)
    await settle()

    expect(flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    expect(flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    expect(flags.remoteFlagUnexposed('app_shell')).toBe(false)
    expect(captured(ph, '$feature_flag_called')).toEqual([])
    // Pinned like any read: a newer answer is for the next page load.
    cache({ onboarding_v1: 'control' })
    await flags.refreshRemoteFlags()
    expect(flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)

    // The same page load, a device the experiment counts: one exposure, with the pinned value.
    expect(flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(flags.remoteFlagVariant('onboarding_v1')).toBe('test')
    expect(flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    expect(captured(ph, '$feature_flag_called').map((p) => [p.$feature_flag, p.$feature_flag_response])).toEqual([
      ['onboarding_v1', 'test'],
    ])
  })

  it('before_send lets the flag properties through untouched', async () => {
    const { sanitizeCapture } = await import('../src/posthogEvents')
    const clean = sanitizeCapture({
      event: '$feature_flag_called',
      properties: { $feature_flag: 'onboarding_v1', $feature_flag_response: 'control', '$feature/onboarding_v1': 'control', '$feature/app_shell': true },
    })
    expect(clean.properties).toEqual({ $feature_flag: 'onboarding_v1', $feature_flag_response: 'control', '$feature/onboarding_v1': 'control', '$feature/app_shell': true })
  })
})

// The SDK loads late (the first interaction, or seconds after the load) and the exposure waits for
// it in memory. A page that reloads or closes before that used to lose it, and a visitor counted
// when the first-open flow started is not a candidate on the next page load: the A/B test would
// never count them. The exposure is owed on the device until the SDK has it.
describe('remote flags: an exposure outlives a page that goes away before the SDK loads', () => {
  const pairs = (ph: ReturnType<typeof fakePosthog>) => captured(ph, '$feature_flag_called').map((p) => [p.$feature_flag, p.$feature_flag_response])
  const owed = () => {
    const raw = localStorage.getItem(EXPOSURE_KEY)
    return raw ? (JSON.parse(raw) as { v: number; flags: Record<string, boolean | string> }).flags : null
  }

  // A page load of a device PostHog answered about. It reads nothing and loads no SDK by itself.
  async function pageLoad() {
    vi.resetModules()
    const next = await modules()
    next.flags.installRemoteFlags()
    await settle()
    return next
  }

  beforeEach(() => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
    stubFetch()
  })

  it('a candidate read whose page reloads before the SDK is counted once, by the next page load, candidate or not', async () => {
    cache({ onboarding_v1: 'test' })
    const first = await pageLoad()
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(owed()).toEqual({ onboarding_v1: 'test' })
    // The page reloads here: its SDK never loaded, and its queue is gone.
    expect(first.ph.capture).not.toHaveBeenCalled()

    // The flow started, so the device is not a candidate any more: its screens read unexposed.
    const second = await pageLoad()
    expect(second.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    await second.load()
    expect(pairs(second.ph)).toEqual([['onboarding_v1', 'test']])
    expect(owed()).toBeNull()

    const third = await pageLoad()
    expect(third.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    await third.load()
    expect(pairs(third.ph)).toEqual([])
  })

  it('a device that is still a candidate on the next page load sends one exposure there, not two', async () => {
    cache({ onboarding_v1: 'control', mobile_web_shell: true })
    const first = await pageLoad()
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(false)
    expect(first.flags.remoteFlag('mobile_web_shell')).toBe(true)
    expect(owed()).toEqual({ onboarding_v1: 'control', mobile_web_shell: true })

    const second = await pageLoad()
    expect(second.flags.remoteFlag('onboarding_v1')).toBe(false)
    expect(second.flags.remoteFlagVariant('onboarding_v1')).toBe('control')
    expect(second.flags.remoteFlag('mobile_web_shell')).toBe(true)
    await second.load()
    expect(pairs(second.ph)).toEqual([['onboarding_v1', 'control'], ['mobile_web_shell', true]])
    expect(owed()).toBeNull()
    // The same events as any other of the page load.
    expect(captured(second.ph, '$feature_flag_called')[0]).toMatchObject({ platform: 'web', '$feature/onboarding_v1': 'control' })
  })

  it('goes on being owed while no page load gets its SDK, and is paid once by the first that does', async () => {
    cache({ onboarding_v1: 'test' })
    const first = await pageLoad()
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(true)
    const second = await pageLoad()
    expect(second.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    expect(second.posthog.posthogQueueForTests().filter((call) => call.kind === 'capture' && call.event === '$feature_flag_called')).toHaveLength(1)
    expect(owed()).toEqual({ onboarding_v1: 'test' })

    const third = await pageLoad()
    await third.load()
    expect(pairs(third.ph)).toEqual([['onboarding_v1', 'test']])
    expect(owed()).toBeNull()
  })

  it('a device outside the experiment owes nothing: 0 exposures on this page load and on the next', async () => {
    cache({ onboarding_v1: 'test' })
    const first = await pageLoad()
    expect(first.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    expect(owed()).toBeNull()

    const second = await pageLoad()
    expect(second.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    await second.load()
    expect(pairs(second.ph)).toEqual([])
    expect(owed()).toBeNull()
  })

  it('an exposure the SDK got is not owed: the next page load of a device that left the experiment sends none', async () => {
    cache({ onboarding_v1: 'test' })
    const first = await pageLoad()
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(true)
    await first.load()
    expect(pairs(first.ph)).toEqual([['onboarding_v1', 'test']])
    expect(owed()).toBeNull()

    const second = await pageLoad()
    expect(second.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    await second.load()
    expect(pairs(second.ph)).toEqual([])
  })

  it('a value that changed between the two page loads is two exposures, the owed one first', async () => {
    cache({ onboarding_v1: false })
    const first = await pageLoad()
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(false)

    cache({ onboarding_v1: 'test' })
    const second = await pageLoad()
    expect(second.flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(owed()).toEqual({ onboarding_v1: 'test' })
    await second.load()
    expect(pairs(second.ph)).toEqual([['onboarding_v1', false], ['onboarding_v1', 'test']])
    expect(owed()).toBeNull()
  })

  it('owes nothing for a QA override, a build that sends no events or a visitor who opted out, who also drops what was owed', async () => {
    cache({ onboarding_v1: 'test', app_shell: true })
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ onboarding_v1: true }))
    const forced = await pageLoad()
    expect(forced.flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(owed()).toBeNull()
    localStorage.removeItem(OVERRIDE_KEY)

    // The Android app: PostHog is off there, so nothing is ever sent and nothing is kept.
    device.native = true
    device.platform = 'android'
    const android = await pageLoad()
    expect(android.flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(owed()).toBeNull()
    // What an earlier build of the app left there goes too.
    localStorage.setItem(EXPOSURE_KEY, JSON.stringify({ v: 1, flags: { onboarding_v1: 'test' } }))
    const androidAgain = await pageLoad()
    expect(androidAgain.flags.remoteFlagUnexposed('onboarding_v1')).toBe(true)
    expect(owed()).toBeNull()
    device.native = false
    device.platform = 'web'

    knownDevice()
    cache({ onboarding_v1: 'test' })
    const first = await pageLoad()
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(owed()).toEqual({ onboarding_v1: 'test' })
    // Usage statistics turned off on this page: what was owed goes at once.
    first.posthog.setAnalyticsOptOut(true)
    expect(owed()).toBeNull()
    expect(localStorage.getItem(ANALYTICS_OPT_OUT_KEY)).toBe('1')
    // And a later page load of an opted-out visitor sends nothing that was left there.
    localStorage.setItem(EXPOSURE_KEY, JSON.stringify({ v: 1, flags: { onboarding_v1: 'test' } }))
    const optedOut = await pageLoad()
    expect(optedOut.flags.remoteFlag('onboarding_v1')).toBe(false)
    expect(owed()).toBeNull()
    await optedOut.load()
    expect(optedOut.ph.capture).not.toHaveBeenCalled()
  })

  it('reads the flags all the same when what is kept as owed is not what this module wrote', async () => {
    cache({ onboarding_v1: 'test' })
    for (const junk of ['{', '[]', '{"v":2,"flags":{"onboarding_v1":"test"}}', '{"v":1,"flags":{"other":true,"onboarding_v1":{"x":1}}}']) {
      localStorage.setItem(EXPOSURE_KEY, junk)
      const page = await pageLoad()
      expect(page.flags.remoteFlagUnexposed('onboarding_v1'), junk).toBe(true)
      await page.load()
      expect(pairs(page.ph), junk).toEqual([])
    }
  })
})

describe('Career entry selection', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
  })

  it.each([
    [390, 'mobile_web_shell', 'app-shell', false],
    [390, 'mobile_web_shell', 'app-shell', undefined],
    [390, 'mobile_web_shell', 'app-shell', true],
    [1440, 'desktop_shell', 'app-shell-rail', false],
    [1440, 'desktop_shell', 'app-shell-rail', undefined],
    [1440, 'desktop_shell', 'app-shell-rail', true],
  ] as const)('selects Career and agrees on the shell at %ipx (%s, %s, %s)', async (width, flag, shellClass, enabled) => {
    localStorage.removeItem(ID_KEY)
    let finish!: (response: Response) => void
    const fetcher = stubFetch(() => new Promise(resolve => { finish = resolve }))
    const root = document.documentElement
    const manifest = document.createElement('script')
    manifest.id = 'career-entry-graphs'
    manifest.type = 'application/json'
    manifest.textContent = JSON.stringify({
      baseline: { entry: '/assets/play-test.js', preloads: [], styles: [] },
      career: { entry: '/assets/career-test.js', preloads: [], styles: [] },
    })
    document.body.append(manifest)
    vi.stubGlobal('matchMedia', widthMedia(() => width))
    const boot = bootShell({ composed: true })
    expect(boot.classList.contains(shellClass)).toBe(true)
    root.classList.add(...boot.classList)
    root.setAttribute('data-career-boot-flag', boot.getAttribute('data-career-boot-flag')!)
    expect(boot.hasAttribute('data-career-shell-pending')).toBe(true)
    root.setAttribute('data-career-shell-pending', '')
    const oldPath = window.location.pathname
    history.replaceState(null, '', '/carreira')
    const chosen = () => document.querySelector<HTMLScriptElement>('script[src$="-test.js"]')?.getAttribute('src')
    const reveals: { shell: boolean; graphRequested: boolean; hidden: boolean }[] = []
    document.addEventListener('career-boot-resolved', () => {
      reveals.push({
        shell: root.classList.contains(shellClass),
        graphRequested: chosen() !== undefined,
        hidden: root.hasAttribute('data-career-shell-pending'),
      })
    }, { once: true })
    try {
      await import('../src/careerBootstrap')
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(chosen()).toBeUndefined()
      const shellAnswer: FlagAnswer = enabled === undefined ? {} : { [flag]: { enabled } }
      finish(answerWith({ career_mode: { enabled: true }, ...shellAnswer }))
      await vi.waitFor(() => expect(chosen()).toBe('/assets/career-test.js'))
      expect(reveals).toEqual([{ shell: enabled === true, graphRequested: false, hidden: false }])
      expect(window.location.pathname).toBe('/carreira')
      expect(root.classList.contains('career-first-paint')).toBe(true)
      const { flags } = await modules()
      expect(flags.selectCareerAtBoot()).toBe(true)
      expect(flags.remoteFlag(flag)).toBe(enabled === true)
      await flags.refreshRemoteFlags()
      expect(fetcher).toHaveBeenCalledTimes(1)
    } finally {
      document.querySelector('script[src$="-test.js"]')?.remove()
      manifest.remove()
      root.classList.remove('career-first-paint', ...boot.classList)
      root.removeAttribute('data-career-boot-flag')
      root.removeAttribute('data-career-shell-pending')
      history.replaceState(null, '', oldPath)
    }
  })

  it('keeps static navigation neutral at timeout and lets a late answer reach the next navigation', async () => {
    vi.stubGlobal('matchMedia', widthMedia(() => 390))
    const { flags } = await modules()
    const answer = Promise.withResolvers<Response>()
    const fetcher = stubFetch(() => answer.promise)
    vi.useFakeTimers()
    const root = document.documentElement
    const markup = document.createElement('div')
    markup.innerHTML = `
      <script id="career-entry-graphs" type="application/json">{
        "baseline": {"entry":"/assets/play-test.js","preloads":[],"styles":[]},
        "career": {"entry":"/assets/career-test.js","preloads":[],"styles":[]}
      }</script>`
    document.body.append(markup)
    const oldPath = window.location.pathname
    history.replaceState(null, '', '/carreira')
    root.classList.add('app-shell')
    root.setAttribute('data-career-boot-flag', 'pending')
    root.setAttribute('data-career-shell-pending', '')
    try {
      await import('../src/careerBootstrap')
      await vi.advanceTimersByTimeAsync(3000)
      expect(root.getAttribute('data-career-boot-flag')).toBe('null')
      expect(root.hasAttribute('data-career-shell-pending')).toBe(true)
      expect(document.querySelector('script[src$="-test.js"]')?.getAttribute('src')).toBe('/assets/play-test.js')
      expect(window.location.pathname).toBe('/')

      vi.resetModules()
      vi.stubGlobal('__CAREER_PLAY_REFERENCE__', true)
      const play = await modules()
      await play.flags.refreshRemoteFlags()
      answer.resolve(answerWith({ career_mode: { enabled: true } }))
      await flags.refreshRemoteFlags()
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(play.flags.selectCareerAtBoot()).toBe(false)
      const next = bootShell({ composed: true })
      expect(next.getAttribute('data-career-boot-flag')).toBe('true')
      expect(next.hasAttribute('data-career-shell-pending')).toBe(false)
    } finally {
      document.querySelector('script[src$="-test.js"]')?.remove()
      markup.remove()
      root.classList.remove('app-shell')
      root.removeAttribute('data-career-boot-flag')
      root.removeAttribute('data-career-shell-pending')
      history.replaceState(null, '', oldPath)
    }
  })

  it('leaves the request to Play when the bootstrap cannot store its timestamp', async () => {
    const fetcher = stubFetch(() => answerWith({ career_mode: { enabled: true } }))
    const { flags } = await modules()
    const store = localStorage
    vi.stubGlobal('localStorage', {
      getItem: store.getItem.bind(store),
      removeItem: store.removeItem.bind(store),
      setItem(key: string, value: string) {
        if (key === CACHE_KEY) throw new Error('quota')
        store.setItem(key, value)
      },
    })
    await expect(flags.resolvePendingCareerBoot()).resolves.toMatchObject({ career: undefined })
    expect(fetcher).not.toHaveBeenCalled()

    vi.resetModules()
    vi.stubGlobal('__CAREER_PLAY_REFERENCE__', true)
    const play = await modules()
    await play.flags.refreshRemoteFlags()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('only holds the composed web shell while a decision is missing', () => {
    const attribute = 'data-career-boot-flag'
    expect(bootShell().getAttribute(attribute)).toBe('null')
    expect(bootShell({ composed: true, native: true }).getAttribute(attribute)).toBe('null')
    expect(bootShell({ composed: true }).getAttribute(attribute)).toBe('pending')
    cache({})
    expect(bootShell({ composed: true }).getAttribute(attribute)).toBe('null')
    localStorage.removeItem(CACHE_KEY)
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ career_mode: 'control' }))
    expect(bootShell({ composed: true }).getAttribute(attribute)).toBe('"control"')
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    expect(bootShell({ composed: true }).getAttribute(attribute)).toBe('null')
  })

  it.each([false, true])('pins the cold graph before a slow answer, native=%s', async (native) => {
    device.native = native
    if (native) device.platform = 'ios'
    localStorage.removeItem(ID_KEY)
    let finish!: (response: Response) => void
    const fetcher = stubFetch(() => new Promise(resolve => { finish = resolve }))
    const { flags } = await modules()
    expect(flags.selectCareerAtBoot()).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    const pending = flags.refreshRemoteFlags()
    finish(answerWith({ career_mode: { enabled: true } }))
    await pending
    expect(flags.remoteFlag('career_mode')).toBe(false)
    expect(kept().flags.career_mode).toBe(true)
    const next = await nextPageLoad()
    expect(next.flags.selectCareerAtBoot()).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('uses the inline decision even if the answer changes before mount, enabled=%s', async enabled => {
    cache({ career_mode: enabled })
    const root = bootShell()
    const attribute = 'data-career-boot-flag'
    expect(root.classList.contains('career-first-paint')).toBe(enabled)
    document.documentElement.setAttribute(attribute, root.getAttribute(attribute)!)
    try {
      cache({ career_mode: !enabled })
      const { flags } = await modules()
      expect(flags.selectCareerAtBoot()).toBe(enabled)
      expect(flags.remoteFlag('career_mode')).toBe(enabled)
    } finally {
      document.documentElement.removeAttribute(attribute)
    }
  })

  it('expires a cached positive on a new page even if the refresh fails', async () => {
    const { flags } = await modules()
    const expires = flags.REMOTE_FLAGS_REFRESH_AFTER_MS
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)
    cache({ career_mode: true }, now - expires + 1)
    expect(bootShell().classList.contains('career-first-paint')).toBe(true)
    expect(flags.selectCareerAtBoot()).toBe(true)
    vi.mocked(Date.now).mockReturnValue(now + 1)
    const fetcher = stubFetch(() => new Response(null, { status: 503 }))
    expect(bootShell().classList.contains('career-first-paint')).toBe(false)
    const next = await nextPageLoad()
    await next.flags.refreshRemoteFlags()
    expect(next.flags.selectCareerAtBoot()).toBe(false)
    expect(flags.remoteFlag('career_mode')).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a partial answer', { errorsWhileComputingFlags: true }],
    ['a quota limit', { quotaLimited: ['feature_flags'] }],
  ])('does not extend the Career cache after %s', async (_name, extra) => {
    const { flags } = await modules()
    const now = Date.now()
    const expired = now - flags.REMOTE_FLAGS_REFRESH_AFTER_MS
    cache({ career_mode: true }, expired)
    const fetcher = stubFetch(() => answerWith({}, extra))
    await flags.refreshRemoteFlags()
    expect(kept().at).toBeGreaterThanOrEqual(now)
    expect(kept()).toMatchObject({ careerAt: expired, flags: { career_mode: true } })

    const reload = await nextPageLoad()
    expect(bootShell().classList.contains('career-first-paint')).toBe(false)
    expect(reload.flags.selectCareerAtBoot()).toBe(false)
    expect(reload.flags.remoteFlag('career_mode')).toBe(false)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('uses a fresh Career decision (%s) on reload', async (enabled) => {
    const fetcher = stubFetch(() => answerWith({ career_mode: { enabled } }))
    const { flags } = await modules()
    cache({ career_mode: true }, Date.now() - flags.REMOTE_FLAGS_REFRESH_AFTER_MS)
    await flags.refreshRemoteFlags()
    expect(kept().flags.career_mode).toBe(enabled)

    const reload = await nextPageLoad()
    expect(bootShell().classList.contains('career-first-paint')).toBe(enabled)
    expect(reload.flags.selectCareerAtBoot()).toBe(enabled)
    expect(reload.flags.remoteFlag('career_mode')).toBe(enabled)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('leaves Play selected when a positive has no Career decision timestamp', async () => {
    const now = Date.now()
    localStorage.setItem(CACHE_KEY, JSON.stringify({ v: 1, at: now, asked: now, flags: { career_mode: true } }))
    const { flags } = await modules()
    expect(bootShell().classList.contains('career-first-paint')).toBe(false)
    expect(flags.selectCareerAtBoot()).toBe(false)
  })

  it('starts a Career decision timestamp only after a fresh answer', async () => {
    const { flags } = await modules()
    const now = Date.now()
    const interval = flags.REMOTE_FLAGS_REFRESH_AFTER_MS
    const at = now - interval
    vi.spyOn(Date, 'now').mockReturnValue(now)
    localStorage.setItem(CACHE_KEY, JSON.stringify({ v: 1, at, asked: at, flags: { career_mode: true } }))
    stubFetch(() => answerWith({}, { errorsWhileComputingFlags: true }))
    await flags.refreshRemoteFlags()
    expect(kept()).toMatchObject({ at: now, careerAt: 0 })
    vi.mocked(Date.now).mockReturnValue(now + interval)
    stubFetch(() => answerWith({ career_mode: { enabled: true } }))
    await flags.refreshRemoteFlags()
    expect(kept()).toMatchObject({ at: now + interval, careerAt: now + interval })
  })

  it('keeps a cold page on Play after the flag request times out', async () => {
    const { flags } = await modules()
    vi.useFakeTimers()
    const fetcher = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    }))
    vi.stubGlobal('fetch', fetcher)
    try {
      expect(flags.selectCareerAtBoot()).toBe(false)
      const request = flags.refreshRemoteFlags()
      await vi.advanceTimersByTimeAsync(5_000)
      await request
      expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true)
      expect(flags.remoteFlag('career_mode')).toBe(false)
      expect(kept().flags.career_mode).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([false, true])('lets only the separate Play module request flags (v2 present: %s)', async (hasV2) => {
    localStorage.removeItem(ID_KEY)
    if (hasV2) {
      const now = Date.now()
      localStorage.setItem('38-0:flags:v2', JSON.stringify({
        v: 1, at: now, asked: now, flags: { career_mode: true, match_3d: false },
      }))
    }
    const response = Promise.withResolvers<Response>()
    const fetcher = stubFetch(() => response.promise)
    const boot = await modules()
    expect(boot.flags.REMOTE_FLAGS_CACHE_KEY).toBe(CACHE_KEY)
    expect(boot.flags.selectCareerAtBoot()).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    expect(localStorage.getItem('38-0:flags:v2')).toBeNull()

    vi.resetModules()
    vi.stubGlobal('__CAREER_PLAY_REFERENCE__', true)
    const play = await modules()
    play.flags.installRemoteFlags()
    const pending = play.flags.refreshRemoteFlags()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(kept().asked).toBeGreaterThan(0)

    response.resolve(answerWith({ career_mode: { enabled: false }, match_3d: { enabled: true } }))
    await pending
    await play.flags.refreshRemoteFlags()
    expect(play.flags.remoteFlag('career_mode')).toBe(false)
    expect(play.flags.remoteFlag('match_3d')).toBe(true)
    expect(kept().careerAt).toBeGreaterThan(0)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('leaves the existing client’s opted-out cache and id cleared without requesting flags', async () => {
    const fetcher = stubFetch()
    cache({ career_mode: true })
    localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ career_mode: true }))
    const { flags } = await modules()
    expect(bootShell().classList.contains('career-first-paint')).toBe(false)
    expect(flags.selectCareerAtBoot()).toBe(false)
    expect(fetcher).not.toHaveBeenCalled()
    expect(localStorage.getItem(CACHE_KEY)).toBeNull()
    expect(localStorage.getItem(ID_KEY)).toBeNull()
  })
})

describe('flag epoch', () => {
  const now = Date.UTC(2026, 11, 18, 12)

  // The kept answer of a device that asked at `at`, when the epoch was `epoch`.
  function cacheAtEpoch(flags: Record<string, boolean | string>, epoch: number | null, at = now - HOUR) {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      v: 1, at, asked: at, flags, careerAt: at, ...(epoch === null ? {} : { epoch }),
    }))
  }

  // Lets the requests of a check (the epoch, then PostHog) finish: a real macrotask turn.
  async function drain() {
    for (let i = 0; i < 3; i++) await new Promise(resolve => setTimeout(resolve, 0))
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(now)
    vi.stubEnv('DEV', false)
    vi.stubGlobal('location', { hostname: '38zero.com.br' })
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    knownDevice()
  })

  it('asks PostHog at once when the epoch moved, and the next page load has the new value', async () => {
    cacheAtEpoch({ match_3d: false }, 4)
    edgeReply = () => edgeWith(5)
    const fetcher = stubFetch(() => answerWith({ match_3d: { enabled: true } }))
    const { flags } = await modules()
    flags.installRemoteFlags()
    await drain()
    expect(fetcher).toHaveBeenCalledTimes(1)
    await settle()
    expect(edgeFetch).toHaveBeenCalledTimes(1)
    expect(String(edgeFetch.mock.calls[0][0])).toBe('https://mp.38zero.com.br/v1/client-flags')
    expect(edgeFetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit' })
    expect(kept()).toMatchObject({ asked: now, at: now, epoch: 5, flags: { match_3d: true } })
    expect(JSON.parse(localStorage.getItem(EPOCH_KEY)!)).toEqual({ v: 1, epoch: 5, off: [], at: now })
    const next = await nextPageLoad()
    expect(next.flags.remoteFlag('match_3d')).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('asks PostHog nothing when the epoch did not move', async () => {
    cacheAtEpoch({ match_3d: true }, 5)
    edgeReply = () => edgeWith(5)
    const fetcher = stubFetch()
    const { flags } = await modules()
    flags.installRemoteFlags()
    await drain()
    expect(edgeFetch).toHaveBeenCalledTimes(1)
    await settle()
    await flags.checkFlagEpoch()
    expect(fetcher).not.toHaveBeenCalled()
    expect(flags.remoteFlag('match_3d')).toBe(true)
    // Read again within a minute, by this tab or another: the kept epoch, no request to mp-api.
    await (await nextPageLoad()).flags.checkFlagEpoch()
    expect(edgeFetch).toHaveBeenCalledTimes(1)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('asks once more in the same page load when the epoch moves while it is open', async () => {
    cacheAtEpoch({}, 5)
    edgeReply = () => edgeWith(5)
    const fetcher = stubFetch(() => answerWith({ onboarding_v1: { enabled: true } }))
    const { flags } = await modules()
    await flags.checkFlagEpoch()
    expect(fetcher).not.toHaveBeenCalled()
    vi.setSystemTime(now + 3 * 60_000)
    edgeReply = () => edgeWith(6)
    await flags.checkFlagEpoch()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(kept()).toMatchObject({ epoch: 6, flags: { onboarding_v1: true } })
    vi.setSystemTime(now + 6 * 60_000)
    await flags.checkFlagEpoch()
    expect(edgeFetch).toHaveBeenCalledTimes(3)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('reads the epoch again when the page comes back to the front', async () => {
    cacheAtEpoch({}, 5)
    edgeReply = () => edgeWith(5)
    const fetcher = stubFetch()
    const { flags } = await modules()
    flags.installRemoteFlags()
    await drain()
    expect(edgeFetch).toHaveBeenCalledTimes(1)
    await settle()
    vi.setSystemTime(now + 2 * 60_000)
    edgeReply = () => edgeWith(6)
    document.dispatchEvent(new Event('visibilitychange'))
    await drain()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(edgeFetch).toHaveBeenCalledTimes(2)
  })

  it('reads the epoch every few minutes while the page is in front', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(now)
    cacheAtEpoch({}, 5)
    edgeReply = () => edgeWith(5)
    const fetcher = stubFetch()
    const { flags } = await modules()
    flags.installRemoteFlags()
    await drain()
    expect(edgeFetch).toHaveBeenCalledTimes(1)
    edgeReply = () => edgeWith(6)
    vi.advanceTimersByTime(flags.REMOTE_FLAGS_EPOCH_POLL_MS)
    await drain()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(edgeFetch).toHaveBeenCalledTimes(2)
    flags.resetRemoteFlagsForTests()
  })

  it('keeps the last answer when the epoch cannot be read, and tries again a minute later', async () => {
    cacheAtEpoch({ match_3d: true }, 5)
    edgeReply = () => Promise.reject(new TypeError('offline'))
    const fetcher = stubFetch()
    const { flags } = await modules()
    await flags.checkFlagEpoch()
    await flags.checkFlagEpoch()
    expect(edgeFetch).toHaveBeenCalledTimes(1)
    expect(fetcher).not.toHaveBeenCalled()
    expect(flags.remoteFlag('match_3d')).toBe(true)
    vi.setSystemTime(now + 60_000)
    edgeReply = () => new Response('not json', { status: 200 })
    await flags.checkFlagEpoch()
    expect(edgeFetch).toHaveBeenCalledTimes(2)
    expect(fetcher).not.toHaveBeenCalled()
    expect(localStorage.getItem(EPOCH_KEY)).toBeNull()
  })

  it('takes the first epoch a device reads as the epoch of an answer kept before it knew one', async () => {
    cacheAtEpoch({ match_3d: true }, null)
    edgeReply = () => edgeWith(9)
    const fetcher = stubFetch()
    const { flags } = await modules()
    await flags.checkFlagEpoch()
    expect(fetcher).not.toHaveBeenCalled()
    expect(kept()).toMatchObject({ epoch: 9, flags: { match_3d: true } })
    vi.setSystemTime(now + 60_000)
    edgeReply = () => edgeWith(10)
    await flags.checkFlagEpoch()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each(['no key', 'opt-out'] as const)('reads no epoch with %s', async (scenario) => {
    cacheAtEpoch({}, 5)
    if (scenario === 'no key') vi.stubEnv('VITE_POSTHOG_KEY', '')
    if (scenario === 'opt-out') localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
    edgeReply = () => edgeWith(6)
    const fetcher = stubFetch()
    const { flags } = await modules()
    await flags.checkFlagEpoch()
    expect(edgeFetch).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('turns a flag off with the kill list, without asking PostHog, and keeps it off for the next boot', async () => {
    cacheAtEpoch({ match_3d: true, onboarding_v1: 'test' }, 5)
    edgeReply = () => edgeWith(5, ['match_3d', 'not_a_flag'])
    const fetcher = stubFetch()
    const { flags } = await modules()
    await flags.checkFlagEpoch()
    expect(fetcher).not.toHaveBeenCalled()
    expect(kept().flags).toEqual({ match_3d: false, onboarding_v1: 'test' })
    expect(JSON.parse(localStorage.getItem(EPOCH_KEY)!).off).toEqual(['match_3d'])
    const next = await nextPageLoad()
    expect(next.flags.remoteFlag('match_3d')).toBe(false)
    expect(next.flags.remoteFlag('onboarding_v1')).toBe(true)
    await next.load()
    next.posthog.capturePosthog('screen_view', {})
    const exposures = captured(next.ph, '$feature_flag_called').map(event => event.$feature_flag)
    expect(exposures).toEqual(['onboarding_v1'])
    const [props] = captured(next.ph, 'screen_view')
    expect(props).toMatchObject({ '$feature/onboarding_v1': 'test' })
    expect(props).not.toHaveProperty('$feature/match_3d')
  })

  it('keeps a killed flag off when a new answer says it is on, unless the QA override turns it on', async () => {
    cacheAtEpoch({}, 5)
    edgeReply = () => edgeWith(6, ['match_3d'])
    const fetcher = stubFetch(() => answerWith({ match_3d: { enabled: true } }))
    const { flags } = await modules()
    await flags.checkFlagEpoch()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(kept().flags.match_3d).toBe(false)
    expect(flags.remoteFlag('match_3d')).toBe(false)
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ match_3d: true }))
    expect((await nextPageLoad()).flags.remoteFlag('match_3d')).toBe(true)
  })

  it('sends no exposure and no false property for a flag let out of the kill list until PostHog answers under the new epoch', async () => {
    cacheAtEpoch({ match_3d: true, onboarding_v1: 'test' }, 5)
    edgeReply = () => edgeWith(5, ['match_3d'])
    stubFetch()
    const first = await modules()
    await first.flags.checkFlagEpoch()
    expect(kept().flags.match_3d).toBe(false)
    // The bump takes it out of the list; PostHog has not answered yet.
    vi.setSystemTime(now + 2 * 60_000)
    edgeReply = () => edgeWith(6)
    let answer: (response: Response) => void = () => {}
    const fetcher = stubFetch(() => new Promise<Response>((resolve) => { answer = resolve }))
    vi.resetModules()
    const next = await modules()
    void next.flags.checkFlagEpoch()
    await drain()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(kept().flags).not.toHaveProperty('match_3d')
    expect(next.flags.remoteFlag('match_3d')).toBe(false)
    expect(next.flags.remoteFlag('onboarding_v1')).toBe(true)
    await next.load()
    next.posthog.capturePosthog('screen_view', {})
    expect(captured(next.ph, '$feature_flag_called').map(event => event.$feature_flag)).toEqual(['onboarding_v1'])
    expect(captured(next.ph, 'screen_view')[0]).not.toHaveProperty('$feature/match_3d')
    // A later page load, with the request still out, reads the same.
    const again = await nextPageLoad()
    await again.load()
    again.posthog.capturePosthog('screen_view', {})
    expect(captured(again.ph, 'screen_view')[0]).not.toHaveProperty('$feature/match_3d')
    expect(captured(again.ph, '$feature_flag_called').map(event => event.$feature_flag)).not.toContain('match_3d')
    // The answer asked under epoch 6 says what the flag is.
    answer(answerWith({ match_3d: { enabled: true }, onboarding_v1: { enabled: true, variant: 'test' } }))
    await drain()
    expect(kept().flags.match_3d).toBe(true)
    expect(kept().forced).toBeUndefined()
    expect((await nextPageLoad()).flags.remoteFlag('match_3d')).toBe(true)
  })

  it('keeps a flag pinned under the kill list out of $feature/* for the rest of the page load, before and after the release answer', async () => {
    cacheAtEpoch({ match_3d: true, onboarding_v1: 'test' }, 5)
    edgeReply = () => edgeWith(5, ['match_3d'])
    stubFetch()
    const page = await modules()
    page.flags.installRemoteFlags()
    await page.flags.checkFlagEpoch()
    expect(page.flags.remoteFlag('match_3d')).toBe(false)
    expect(page.flags.remoteFlag('onboarding_v1')).toBe(true)
    await page.load()
    // The bump releases the flag while the page stays open (no safe point).
    vi.setSystemTime(now + 6 * 60_000)
    edgeReply = () => edgeWith(6)
    let answer: (response: Response) => void = () => {}
    stubFetch(() => new Promise<Response>((resolve) => { answer = resolve }))
    void page.flags.checkFlagEpoch()
    await drain()
    page.posthog.capturePosthog('screen_view', {})
    answer(answerWith({ match_3d: { enabled: true }, onboarding_v1: { enabled: true, variant: 'test' } }))
    await drain()
    page.posthog.capturePosthog('screen_view', {})
    const events = captured(page.ph, 'screen_view')
    expect(events).toHaveLength(2)
    for (const props of events) expect(props).not.toHaveProperty('$feature/match_3d')
    expect(events[1]).toMatchObject({ '$feature/onboarding_v1': 'test' })
    expect(captured(page.ph, '$feature_flag_called').map(event => event.$feature_flag)).not.toContain('match_3d')
    // The next page load reads the real answer.
    expect((await nextPageLoad()).flags.remoteFlag('match_3d')).toBe(true)
  })

  it('sends no exposure for a flag first read unexposed under the kill list and read exposed after its release', async () => {
    cacheAtEpoch({ match_3d: true, onboarding_v1: 'test' }, 5)
    edgeReply = () => edgeWith(5, ['match_3d'])
    stubFetch()
    const page = await modules()
    page.flags.installRemoteFlags()
    await page.flags.checkFlagEpoch()
    expect(page.flags.remoteFlagUnexposed('match_3d')).toBe(false)
    await page.load()
    // The bump releases the flag while the page stays open, and PostHog answers under the new epoch.
    vi.setSystemTime(now + 6 * 60_000)
    edgeReply = () => edgeWith(6)
    stubFetch(() => answerWith({ match_3d: { enabled: true }, onboarding_v1: { enabled: true, variant: 'test' } }))
    await page.flags.checkFlagEpoch()
    await drain()
    expect(kept().flags.match_3d).toBe(true)
    // The pin still holds the kill list's false: no arm of the flag, so no exposure of it.
    expect(page.flags.remoteFlag('match_3d')).toBe(false)
    expect(page.flags.remoteFlag('onboarding_v1')).toBe(true)
    await drain()
    expect(captured(page.ph, '$feature_flag_called').map(event => event.$feature_flag)).toEqual(['onboarding_v1'])
    // The next page load reads the real answer and exposes it.
    const next = await nextPageLoad()
    expect(next.flags.remoteFlag('match_3d')).toBe(true)
    await next.load()
    expect(captured(next.ph, '$feature_flag_called')).toContainEqual(expect.objectContaining({ $feature_flag: 'match_3d', $feature_flag_response: true }))
  })

  it('a new device holds $feature/* and the exposures of a PostHog answer until its first epoch, and leaves out what the kill list turned off', async () => {
    let epoch: (response: Response) => void = () => {}
    edgeReply = () => new Promise<Response>((resolve) => { epoch = resolve })
    stubFetch(() => answerWith({ match_3d: { enabled: true }, onboarding_v1: { enabled: true, variant: 'test' } }))
    const page = await modules()
    page.flags.installRemoteFlags()
    await page.load()
    await page.flags.remoteFlagsReady(5000)
    await drain()
    expect(edgeFetch).toHaveBeenCalledTimes(1)
    // PostHog answered before the epoch: the screens follow the answer at once.
    expect(page.flags.remoteFlag('match_3d')).toBe(true)
    expect(page.flags.remoteFlag('onboarding_v1')).toBe(true)
    page.posthog.capturePosthog('screen_view', {})
    expect(captured(page.ph, 'screen_view')[0]).not.toHaveProperty('$feature/match_3d')
    expect(captured(page.ph, 'screen_view')[0]).not.toHaveProperty('$feature/onboarding_v1')
    expect(captured(page.ph, '$feature_flag_called')).toEqual([])
    // The first epoch kills match_3d: it stays out for the rest of the page load; the live flag is exposed.
    epoch(edgeWith(1, ['match_3d']))
    await drain()
    expect(page.flags.remoteFlag('match_3d')).toBe(true)
    page.posthog.capturePosthog('screen_view', {})
    expect(captured(page.ph, 'screen_view')[1]).not.toHaveProperty('$feature/match_3d')
    expect(captured(page.ph, 'screen_view')[1]).toMatchObject({ '$feature/onboarding_v1': 'test' })
    expect(captured(page.ph, '$feature_flag_called').map(event => [event.$feature_flag, event.$feature_flag_response])).toEqual([
      ['onboarding_v1', 'test'],
    ])
    // A bump lets it out of the list while the page stays open: its pin is no arm of the flag (heldOut).
    vi.setSystemTime(now + 6 * 60_000)
    edgeReply = () => edgeWith(2)
    stubFetch(() => answerWith({ match_3d: { enabled: true }, onboarding_v1: { enabled: true, variant: 'test' } }))
    await page.flags.checkFlagEpoch()
    await drain()
    expect(kept().flags.match_3d).toBe(true)
    page.posthog.capturePosthog('screen_view', {})
    expect(captured(page.ph, 'screen_view')[2]).not.toHaveProperty('$feature/match_3d')
    expect(captured(page.ph, '$feature_flag_called').map(event => event.$feature_flag)).toEqual(['onboarding_v1'])
  })

  it('an exposure held for the first epoch stays owed by a page that goes away, and the next page load drops it when the epoch killed the flag', async () => {
    edgeReply = () => new Promise<Response>(() => {})
    stubFetch(() => answerWith({ match_3d: { enabled: true }, onboarding_v1: { enabled: true, variant: 'test' } }))
    const first = await modules()
    first.flags.installRemoteFlags()
    await first.flags.remoteFlagsReady(5000)
    await drain()
    expect(first.flags.remoteFlag('match_3d')).toBe(true)
    expect(first.flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(JSON.parse(localStorage.getItem(EXPOSURE_KEY)!)).toEqual({ v: 1, flags: { match_3d: true, onboarding_v1: 'test' } })
    // The page goes away before the epoch; the next one reads it with match_3d in the kill list.
    edgeReply = () => edgeWith(1, ['match_3d'])
    stubFetch()
    const next = await nextPageLoad()
    await next.load()
    await drain()
    expect(captured(next.ph, '$feature_flag_called').map(event => [event.$feature_flag, event.$feature_flag_response])).toEqual([
      ['onboarding_v1', 'test'],
    ])
    expect(localStorage.getItem(EXPOSURE_KEY)).toBeNull()
  })

  it('a new device whose first epoch read fails releases what it held at once', async () => {
    let epoch: (response: Response) => void = () => {}
    edgeReply = () => new Promise<Response>((resolve) => { epoch = resolve })
    stubFetch(() => answerWith({ match_3d: { enabled: true } }))
    const page = await modules()
    page.flags.installRemoteFlags()
    await page.load()
    await page.flags.remoteFlagsReady(5000)
    await drain()
    expect(page.flags.remoteFlag('match_3d')).toBe(true)
    expect(captured(page.ph, '$feature_flag_called')).toEqual([])
    epoch(new Response(null, { status: 503 }))
    await drain()
    page.posthog.capturePosthog('screen_view', {})
    expect(captured(page.ph, 'screen_view')[0]).toMatchObject({ '$feature/match_3d': true })
    expect(captured(page.ph, '$feature_flag_called').map(event => event.$feature_flag)).toEqual(['match_3d'])
  })

  it('a new device whose first epoch does not come stops holding after FIRST_EPOCH_HOLD_MS (fail open)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(now)
    edgeReply = () => new Promise<Response>(() => {})
    stubFetch(() => answerWith({ match_3d: { enabled: true } }))
    const page = await modules()
    page.flags.installRemoteFlags()
    await page.load()
    await settle()
    expect(page.flags.remoteFlag('match_3d')).toBe(true)
    expect(captured(page.ph, '$feature_flag_called')).toEqual([])
    vi.advanceTimersByTime(page.flags.FIRST_EPOCH_HOLD_MS - 1)
    expect(captured(page.ph, '$feature_flag_called')).toEqual([])
    vi.advanceTimersByTime(1)
    page.posthog.capturePosthog('screen_view', {})
    expect(captured(page.ph, 'screen_view')[0]).toMatchObject({ '$feature/match_3d': true })
    expect(captured(page.ph, '$feature_flag_called').map(event => event.$feature_flag)).toEqual(['match_3d'])
  })

  it('on the site, a new device gives its first epoch read the whole hold, from the load event', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(now)
    Object.defineProperty(document, 'readyState', { value: 'loading', configurable: true })
    try {
      edgeReply = () => new Promise<Response>(() => {})
      cache({ match_3d: true }, now - HOUR)
      stubFetch()
      const page = await modules()
      page.flags.installRemoteFlags()
      await page.load()
      expect(page.flags.remoteFlag('match_3d')).toBe(true)
      vi.advanceTimersByTime(page.flags.FIRST_EPOCH_HOLD_MS - 1000)
      window.dispatchEvent(new Event('load'))
      await settle()
      expect(edgeFetch).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(page.flags.FIRST_EPOCH_HOLD_MS - 1)
      expect(captured(page.ph, '$feature_flag_called')).toEqual([])
      vi.advanceTimersByTime(1)
      expect(captured(page.ph, '$feature_flag_called').map(event => event.$feature_flag)).toEqual(['match_3d'])
    } finally {
      Reflect.deleteProperty(document, 'readyState')
    }
  })

  it('on the site, a load event later than FIRST_EPOCH_HOLD_MS still holds an event captured before it, and the first epoch kills the flag', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(now)
    Object.defineProperty(document, 'readyState', { value: 'loading', configurable: true })
    try {
      edgeReply = () => edgeWith(1, ['match_3d'])
      cache({ match_3d: true }, now - HOUR)
      stubFetch()
      const page = await modules()
      page.flags.installRemoteFlags()
      await page.load()
      expect(page.flags.remoteFlag('match_3d')).toBe(true)
      vi.advanceTimersByTime(page.flags.FIRST_EPOCH_HOLD_MS + 500)
      page.posthog.capturePosthog('screen_view', {})
      expect(captured(page.ph, 'screen_view')[0]).not.toHaveProperty('$feature/match_3d')
      expect(captured(page.ph, '$feature_flag_called')).toEqual([])
      window.dispatchEvent(new Event('load'))
      await settle()
      expect(edgeFetch).toHaveBeenCalledTimes(1)
      page.posthog.capturePosthog('screen_view', {})
      expect(captured(page.ph, 'screen_view')[1]).not.toHaveProperty('$feature/match_3d')
      expect(captured(page.ph, '$feature_flag_called')).toEqual([])
    } finally {
      Reflect.deleteProperty(document, 'readyState')
    }
  })

  it('on the site, a new device whose load event never comes stops holding after FIRST_EPOCH_LOAD_WAIT_MS (fail open)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(now)
    Object.defineProperty(document, 'readyState', { value: 'loading', configurable: true })
    try {
      cache({ match_3d: true }, now - HOUR)
      stubFetch()
      const page = await modules()
      page.flags.installRemoteFlags()
      await page.load()
      expect(page.flags.remoteFlag('match_3d')).toBe(true)
      vi.advanceTimersByTime(page.flags.FIRST_EPOCH_LOAD_WAIT_MS - 1)
      expect(captured(page.ph, '$feature_flag_called')).toEqual([])
      vi.advanceTimersByTime(1)
      expect(edgeFetch).not.toHaveBeenCalled()
      page.posthog.capturePosthog('screen_view', {})
      expect(captured(page.ph, 'screen_view')[0]).toMatchObject({ '$feature/match_3d': true })
      expect(captured(page.ph, '$feature_flag_called').map(event => event.$feature_flag)).toEqual(['match_3d'])
    } finally {
      Reflect.deleteProperty(document, 'readyState')
    }
  })

  it('a device that already read an epoch does not hold: the first read is exposed at once', async () => {
    localStorage.setItem(EPOCH_KEY, JSON.stringify({ v: 1, epoch: 3, off: [], at: now - HOUR }))
    cacheAtEpoch({ match_3d: true }, 3)
    edgeReply = () => new Promise<Response>(() => {})
    stubFetch()
    const page = await modules()
    page.flags.installRemoteFlags()
    await page.load()
    await settle()
    expect(page.flags.remoteFlag('match_3d')).toBe(true)
    page.posthog.capturePosthog('screen_view', {})
    expect(captured(page.ph, 'screen_view')[0]).toMatchObject({ '$feature/match_3d': true })
    expect(captured(page.ph, '$feature_flag_called').map(event => event.$feature_flag)).toEqual(['match_3d'])
  })

  it('does not take an answer asked before the release epoch as the answer of a released flag', async () => {
    cacheAtEpoch({ match_3d: true }, 5)
    edgeReply = () => edgeWith(5, ['match_3d'])
    stubFetch()
    const first = await modules()
    await first.flags.checkFlagEpoch()
    vi.setSystemTime(now + 2 * 60_000)
    // The request leaves under epoch 6 ... and the epoch moves to 7 (the release) while it is out.
    edgeReply = () => edgeWith(6, ['match_3d'])
    let answer: (response: Response) => void = () => {}
    const fetcher = stubFetch(() => new Promise<Response>((resolve) => { answer = resolve }))
    vi.resetModules()
    const next = await modules()
    void next.flags.checkFlagEpoch()
    await drain()
    expect(fetcher).toHaveBeenCalledTimes(1)
    // Another tab reads epoch 7, the release, while the request is out.
    vi.setSystemTime(now + 6 * 60_000)
    localStorage.setItem(EPOCH_KEY, JSON.stringify({ v: 1, epoch: 7, off: [], at: Date.now() }))
    next.flags.releaseRemoteFlagPins()
    answer(answerWith({ match_3d: { enabled: true } }))
    await drain()
    expect(kept().flags).not.toHaveProperty('match_3d')
    expect(next.flags.remoteFlagUnexposed('match_3d')).toBe(false)
    // That request left before the release: it does not count as asked under epoch 7.
    expect(kept().epoch).toBe(6)
  })

  it('lets a flag that turned off leave its pin at the next safe point, when its registry entry allows it', async () => {
    cacheAtEpoch({ match_3d: true, onboarding_v1: 'test', career_mode: true, mobile_web_shell: true }, 5)
    edgeReply = () => edgeWith(5, ['match_3d', 'onboarding_v1', 'career_mode', 'mobile_web_shell'])
    stubFetch()
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(true)
    expect(flags.remoteFlag('onboarding_v1')).toBe(true)
    expect(flags.remoteFlagUnexposed('mobile_web_shell')).toBe(true)
    await flags.checkFlagEpoch()
    // Pinned until the safe point: the screen does not change under the player.
    expect(flags.remoteFlag('match_3d')).toBe(true)
    expect(flags.releaseRemoteFlagPins().sort()).toEqual(['match_3d', 'onboarding_v1'])
    expect(flags.remoteFlag('match_3d')).toBe(false)
    expect(flags.remoteFlag('onboarding_v1')).toBe(false)
    // The shells choose the layout of the whole page: they wait for the next page load.
    expect(flags.remoteFlagUnexposed('mobile_web_shell')).toBe(true)
    expect(flags.releaseRemoteFlagPins()).toEqual([])
  })

  it('keeps a pin that is still on, or that turned on, until the next page load', async () => {
    cacheAtEpoch({ match_3d: false, onboarding_v1: 'test' }, 5)
    edgeReply = () => edgeWith(6)
    stubFetch(() => answerWith({ match_3d: { enabled: true }, onboarding_v1: { enabled: true, variant: 'test' } }))
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(false)
    expect(flags.remoteFlag('onboarding_v1')).toBe(true)
    await flags.checkFlagEpoch()
    expect(flags.releaseRemoteFlagPins()).toEqual([])
    expect(flags.remoteFlag('match_3d')).toBe(false)
  })

  it('releases a pin when a new answer turns the flag off', async () => {
    cacheAtEpoch({ match_3d: true }, 5)
    edgeReply = () => edgeWith(6)
    stubFetch(() => answerWith({ match_3d: { enabled: false } }))
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(true)
    await flags.checkFlagEpoch()
    expect(flags.releaseRemoteFlagPins()).toEqual(['match_3d'])
    expect(flags.remoteFlag('match_3d')).toBe(false)
  })

  it('releases a pin at once when the kill list arrives while the app already sits at a safe point', async () => {
    cacheAtEpoch({ match_3d: true }, 5)
    edgeReply = () => edgeWith(5, ['match_3d'])
    const fetcher = stubFetch()
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(true)
    // The player went back to the Home after the match: no navigation comes before the next one.
    flags.setRemoteFlagSafePoint(() => true)
    await flags.checkFlagEpoch()
    expect(fetcher).not.toHaveBeenCalled()
    expect(flags.remoteFlag('match_3d')).toBe(false)
  })

  it('releases a pin at once when a new answer turns the flag off at a safe point', async () => {
    cacheAtEpoch({ match_3d: true }, 5)
    edgeReply = () => edgeWith(6)
    stubFetch(() => answerWith({ match_3d: { enabled: false } }))
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(true)
    flags.setRemoteFlagSafePoint(() => true)
    await flags.checkFlagEpoch()
    expect(flags.remoteFlag('match_3d')).toBe(false)
  })

  it('keeps the pin through a match or room until the next safe point', async () => {
    cacheAtEpoch({ match_3d: true, mp_room_do: true }, 5)
    edgeReply = () => edgeWith(5, ['match_3d', 'mp_room_do'])
    stubFetch()
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(true)
    expect(flags.remoteFlagUnexposed('mp_room_do')).toBe(true)
    let safe = false
    flags.setRemoteFlagSafePoint(() => safe)
    await flags.checkFlagEpoch()
    expect(flags.remoteFlag('match_3d')).toBe(true)
    expect(flags.remoteFlagUnexposed('mp_room_do')).toBe(true)
    safe = true
    expect(flags.releaseRemoteFlagPins().sort()).toEqual(['match_3d', 'mp_room_do'])
    expect(flags.remoteFlag('match_3d')).toBe(false)
    expect(flags.remoteFlagUnexposed('mp_room_do')).toBe(false)
  })

  it('revalidates a fresh answer on a new epoch and preserves the campaign', async () => {
    const before = now - 60_000
    cacheAtEpoch({ career_mode: true }, 3, before)
    localStorage.setItem('38-0:save', 'saved campaign')
    edgeReply = () => edgeWith(4)
    const fetcher = stubFetch(() => answerWith({ match_3d: { enabled: true } }, { errorsWhileComputingFlags: true }))
    const { flags } = await modules()
    expect(flags.remoteFlag('match_3d')).toBe(false)
    await flags.checkFlagEpoch()
    expect(kept()).toMatchObject({ asked: now, careerAt: before, epoch: 4, flags: { career_mode: true, match_3d: true } })
    expect(flags.remoteFlag('match_3d')).toBe(false)
    const next = await nextPageLoad()
    await next.flags.checkFlagEpoch()
    expect(next.flags.remoteFlag('match_3d')).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('38-0:save')).toBe('saved campaign')
  })

  it('shares the request across tabs on a new epoch and keeps the normal failure retry', async () => {
    const before = now - 60_000
    cacheAtEpoch({ match_3d: false }, 3, before)
    edgeReply = () => edgeWith(4)
    let reply!: (response: Response) => void
    const fetcher = stubFetch(() => new Promise(resolve => { reply = resolve }))
    const { flags } = await modules()
    const first = flags.checkFlagEpoch()
    await drain()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(kept()).toMatchObject({ asked: now, epoch: 4 })
    const second = await nextPageLoad()
    await second.flags.checkFlagEpoch()
    await second.flags.refreshRemoteFlags()
    expect(fetcher).toHaveBeenCalledTimes(1)
    reply(new Response(null, { status: 503 }))
    await first
    expect(kept().at).toBe(before)
    // The epoch did not move again: the failed request is tried again after the usual hour.
    vi.setSystemTime(now + 30 * 60_000)
    await (await nextPageLoad()).flags.checkFlagEpoch()
    expect(fetcher).toHaveBeenCalledTimes(1)
    vi.setSystemTime(now + HOUR)
    fetcher.mockResolvedValueOnce(answerWith({ match_3d: { enabled: true } }))
    await (await nextPageLoad()).flags.refreshRemoteFlags()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(kept().flags.match_3d).toBe(true)
  })
})
