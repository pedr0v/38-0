// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TRACES_SAMPLE_RATE,
  MAX_EARLY_ERRORS,
  MAX_TRACES_SAMPLE_RATE,
  NATIVE_SENTRY_TUNNEL,
  SENTRY_TUNNEL_PATH,
  captureSentryException,
  installSentry,
  loadSentry,
  resetSentryForTests,
  sentrySettings,
  tracesSampleRate,
  type SentrySettings,
} from '../src/sentry'

const native = vi.hoisted(() => ({ app: false, platform: 'web' as 'web' | 'ios' | 'android', preview: false }))
vi.mock('../src/native', () => ({
  isNativeApp: () => native.app,
  nativePlatform: () => native.platform,
  isNativeStorePreview: () => native.preview,
}))

// Made-up DSN on a reserved domain: never a real project.
const DSN = 'https://0123456789abcdef0123456789abcdef@o1.ingest.example.invalid/42'

const SETTINGS: SentrySettings = {
  dsn: DSN,
  release: '38-0@abc1234',
  environment: 'production',
  surface: 'web',
  tracesSampleRate: 0.02,
  tunnel: SENTRY_TUNNEL_PATH,
}

function fakeImporter() {
  const captureException = vi.fn()
  const startSentry = vi.fn(() => ({ captureException }))
  const importer = vi.fn(async () => ({ startSentry }))
  return { importer, startSentry, captureException }
}

beforeEach(() => {
  resetSentryForTests()
  Object.assign(native, { app: false, platform: 'web', preview: false })
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  resetSentryForTests()
})

describe('sentry settings', () => {
  it('is off without VITE_SENTRY_DSN', () => {
    expect(sentrySettings({})).toBeNull()
    expect(sentrySettings({ VITE_SENTRY_DSN: '  ' })).toBeNull()
  })

  it('is off in the store screenshot build', () => {
    native.preview = true
    expect(sentrySettings({ VITE_SENTRY_DSN: DSN })).toBeNull()
  })

  it('names the release after the build and picks the environment', () => {
    expect(sentrySettings({ VITE_SENTRY_DSN: DSN, PROD: true })).toMatchObject({
      dsn: DSN,
      release: expect.stringMatching(/^38-0@/),
      environment: 'production',
      surface: 'web',
      tunnel: SENTRY_TUNNEL_PATH,
    })
    expect(sentrySettings({ VITE_SENTRY_DSN: DSN, PROD: false })?.environment).toBe('development')
    expect(sentrySettings({ VITE_SENTRY_DSN: DSN, PROD: true, VITE_SENTRY_ENVIRONMENT: 'staging' })?.environment).toBe('staging')
  })

  it.each(['ios', 'android'] as const)('tags the %s app and posts to the production tunnel', (platform) => {
    Object.assign(native, { app: true, platform })
    expect(sentrySettings({ VITE_SENTRY_DSN: DSN })).toMatchObject({ surface: platform, tunnel: NATIVE_SENTRY_TUNNEL })
  })

  it('samples 2% of traces by default and never more than 10%', () => {
    expect(tracesSampleRate(undefined)).toBe(DEFAULT_TRACES_SAMPLE_RATE)
    expect(tracesSampleRate('')).toBe(0.02)
    expect(tracesSampleRate('abc')).toBe(0.02)
    expect(tracesSampleRate('-1')).toBe(0.02)
    expect(tracesSampleRate('0')).toBe(0)
    expect(tracesSampleRate('0.05')).toBe(0.05)
    expect(tracesSampleRate('1')).toBe(MAX_TRACES_SAMPLE_RATE)
  })
})

describe('sentry loading', () => {
  it('never imports the SDK without a DSN', async () => {
    const { importer } = fakeImporter()
    installSentry(sentrySettings({}), importer)
    window.dispatchEvent(new Event('load'))
    await vi.runAllTimersAsync()
    await loadSentry(null, importer)
    expect(importer).not.toHaveBeenCalled()
  })

  it('imports the SDK only after the load event, then sends the errors kept meanwhile', async () => {
    const { importer, startSentry, captureException } = fakeImporter()
    installSentry(SETTINGS, importer)
    expect(importer).not.toHaveBeenCalled()
    const early = new Error('before the SDK')
    window.dispatchEvent(new ErrorEvent('error', { error: early, message: early.message }))
    captureSentryException('boundary error')
    window.dispatchEvent(new Event('load'))
    await vi.runAllTimersAsync()
    expect(importer).toHaveBeenCalledOnce()
    expect(startSentry).toHaveBeenCalledWith(SETTINGS)
    expect(captureException.mock.calls.map(([error]) => error)).toEqual([early, 'boundary error'])

    captureSentryException('later')
    expect(captureException).toHaveBeenLastCalledWith('later')
  })

  it(`keeps at most ${MAX_EARLY_ERRORS} early errors`, async () => {
    const { importer, captureException } = fakeImporter()
    installSentry(SETTINGS, importer)
    for (let i = 0; i < MAX_EARLY_ERRORS + 10; i++) captureSentryException(i)
    window.dispatchEvent(new Event('load'))
    await vi.runAllTimersAsync()
    expect(captureException).toHaveBeenCalledTimes(MAX_EARLY_ERRORS)
  })

  it('stays off when the chunk fails to load', async () => {
    const importer = vi.fn(async () => { throw new Error('chunk failed') })
    installSentry(SETTINGS, importer)
    window.dispatchEvent(new Event('load'))
    await vi.runAllTimersAsync()
    expect(() => captureSentryException('x')).not.toThrow()
  })

  it('keeps @sentry/browser out of the main chunk: only src/sentryClient.ts imports it', () => {
    const loader = readFileSync(resolve(process.cwd(), 'src/sentry.ts'), 'utf8')
    expect(loader).not.toMatch(/from '@sentry\//)
    expect(loader).toContain("import('./sentryClient')")
    const scrub = readFileSync(resolve(process.cwd(), 'src/sentryScrub.ts'), 'utf8')
    expect(scrub).not.toMatch(/^import (?!type )[^\n]*'@sentry\//m)
  })
})
