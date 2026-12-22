// Sentry for the web and the store apps (one bundle). This module stays in the main chunk and holds
// no SDK: @sentry/browser is a lazy chunk (src/sentryClient.ts) imported after the first paint, and
// only when the build has VITE_SENTRY_DSN. Without it nothing is scheduled or imported. Errors that
// happen before the SDK is ready are kept (up to MAX_EARLY_ERRORS) and sent once it is.
import { isNativeApp, isNativeStorePreview, nativePlatform } from './native'
import { sentryRelease } from './sentryRelease'

export const DEFAULT_TRACES_SAMPLE_RATE = 0.02
export const MAX_TRACES_SAMPLE_RATE = 0.1
export const MAX_EARLY_ERRORS = 20
export const SENTRY_TUNNEL_PATH = '/api/sentry-tunnel'
// The app's WebView (capacitor://localhost) has no Pages Functions of its own.
export const NATIVE_SENTRY_TUNNEL = `https://38zero.com.br${SENTRY_TUNNEL_PATH}`
// After the load event, so the SDK never competes with the first paint.
const LOAD_DELAY_MS = 1500

type SentrySurface = 'web' | 'ios' | 'android'

export type SentrySettings = {
  dsn: string
  release: string
  environment: string
  surface: SentrySurface
  tracesSampleRate: number
  tunnel: string
}

export type SentryEnv = {
  VITE_SENTRY_DSN?: string
  VITE_SENTRY_ENVIRONMENT?: string
  VITE_SENTRY_TRACES_SAMPLE_RATE?: string
  PROD?: boolean
}

export type SentryClient = { captureException: (error: unknown) => void }
type SentryImporter = () => Promise<{ startSentry: (settings: SentrySettings) => SentryClient }>

export function tracesSampleRate(raw: string | undefined): number {
  const text = raw?.trim()
  const rate = text ? Number(text) : Number.NaN
  if (!Number.isFinite(rate) || rate < 0) return DEFAULT_TRACES_SAMPLE_RATE
  return Math.min(rate, MAX_TRACES_SAMPLE_RATE)
}

export function sentrySettings(env: SentryEnv = import.meta.env): SentrySettings | null {
  const dsn = env.VITE_SENTRY_DSN?.trim()
  // The store screenshot build renders fake screens: nothing of it is an error of a player.
  if (!dsn || isNativeStorePreview()) return null
  const platform = nativePlatform()
  const native = isNativeApp() && platform !== 'web'
  return {
    dsn,
    release: sentryRelease(typeof __BUILD_SHA__ === 'string' ? __BUILD_SHA__ : ''),
    environment: env.VITE_SENTRY_ENVIRONMENT?.trim() || (env.PROD ? 'production' : 'development'),
    surface: native ? platform : 'web',
    tracesSampleRate: tracesSampleRate(env.VITE_SENTRY_TRACES_SAMPLE_RATE),
    tunnel: native ? NATIVE_SENTRY_TUNNEL : SENTRY_TUNNEL_PATH,
  }
}

let state: 'idle' | 'scheduled' | 'loading' | 'ready' | 'disabled' = 'idle'
let client: SentryClient | null = null
let early: unknown[] = []
let removeEarlyListeners: (() => void) | null = null

function keepEarly(error: unknown): void {
  if (early.length < MAX_EARLY_ERRORS) early.push(error)
}

// Called by the root error boundary: React catches those errors, so no global handler sees them.
export function captureSentryException(error: unknown): void {
  try {
    if (client) client.captureException(error)
    else if (state === 'scheduled' || state === 'loading') keepEarly(error)
  } catch {
    // Telemetry never breaks the app.
  }
}

function listenEarly(): void {
  const onError = (event: ErrorEvent) => keepEarly(event.error ?? event.message)
  const onRejection = (event: PromiseRejectionEvent) => keepEarly(event.reason)
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  removeEarlyListeners = () => {
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
    removeEarlyListeners = null
  }
}

export async function loadSentry(
  settings: SentrySettings | null = sentrySettings(),
  importer: SentryImporter = () => import('./sentryClient'),
): Promise<void> {
  if (state === 'loading' || state === 'ready' || state === 'disabled') return
  if (!settings) {
    state = 'disabled'
    return
  }
  state = 'loading'
  try {
    const { startSentry } = await importer()
    client = startSentry(settings)
    state = 'ready'
  } catch {
    state = 'disabled'
    client = null
  }
  // The SDK's own global handlers take over from here.
  removeEarlyListeners?.()
  const pending = early
  early = []
  if (client) for (const error of pending) client.captureException(error)
}

export function installSentry(settings: SentrySettings | null = sentrySettings(), importer?: SentryImporter): void {
  try {
    if (state !== 'idle') return
    if (typeof window === 'undefined' || !settings) {
      state = 'disabled'
      return
    }
    state = 'scheduled'
    listenEarly()
    const start = () => window.setTimeout(() => void loadSentry(settings, importer), LOAD_DELAY_MS)
    if (document.readyState === 'complete') start()
    else window.addEventListener('load', start, { once: true })
  } catch {
    state = 'disabled'
  }
}

// Test helper.
export function resetSentryForTests(): void {
  removeEarlyListeners?.()
  state = 'idle'
  client = null
  early = []
}
