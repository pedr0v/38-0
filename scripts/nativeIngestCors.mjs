// Release gate for PostHog in the iOS app (#4). The app posts events from capacitor://localhost to
// the absolute https://38zero.com.br/ingest, so the WebView sends a CORS preflight first. If the
// production proxy (functions/ingest) does not answer it, every event of that build is lost. A
// binary or OTA bundle built with VITE_POSTHOG_NATIVE_ENABLED must therefore not be produced until
// the proxy with CORS is live: assert-production-env.mjs (every `npm run build` with
// VITE_NATIVE_APP=1: app:build, app:sync, ota:build) and app-production-ready.mjs (ota:publish,
// TestFlight checklist) call assertNativeIngestCors() and stop the release when the probe fails.

// Keep in sync with src/posthog.ts (NATIVE_INGEST_HOST, envFlag) and the iOS WebView origin.
export const NATIVE_INGEST_HOST = 'https://38zero.com.br/ingest'
export const IOS_WEBVIEW_ORIGIN = 'capacitor://localhost'
const PROBE_TIMEOUT_MS = 10_000

function flag(value) {
  return /^(1|true|on)$/i.test(String(value ?? '').trim())
}

// Same rule as posthogNativeEnabled() at build time: a native bundle with the flag on. The store
// screenshot build (VITE_NATIVE_SCREENSHOT_PLATFORM) never sends, so it is not gated.
export function nativeAnalyticsBuild(env) {
  return String(env.VITE_NATIVE_APP ?? '').trim() === '1'
    && !['ios', 'android'].includes(String(env.VITE_NATIVE_SCREENSHOT_PLATFORM ?? ''))
    && flag(env.VITE_POSTHOG_NATIVE_ENABLED)
}

export function nativeAnalyticsFlagOn(env) {
  return flag(env.VITE_POSTHOG_NATIVE_ENABLED)
}

// The capture endpoint the app will call: VITE_POSTHOG_HOST wins, as in posthogConfig().
export function nativeIngestProbeUrl(env) {
  const host = String(env.VITE_POSTHOG_HOST ?? '').trim() || NATIVE_INGEST_HOST
  return `${host.replace(/\/+$/, '')}/e/`
}

// Sends the preflight the WebView sends before a capture POST and lists what is wrong with the
// answer (empty list = the app can post).
export async function probeNativeIngestCors(url, { fetchImpl = fetch, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  let response
  try {
    response = await fetchImpl(url, {
      method: 'OPTIONS',
      headers: {
        Origin: IOS_WEBVIEW_ORIGIN,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    return [`the preflight did not get an answer (${error instanceof Error ? error.message : String(error)})`]
  }

  const problems = []
  if (response.status < 200 || response.status > 299) problems.push(`status ${response.status} (a preflight needs 2xx)`)
  const allowOrigin = response.headers.get('access-control-allow-origin')
  if (allowOrigin !== IOS_WEBVIEW_ORIGIN) {
    problems.push(`Access-Control-Allow-Origin is ${allowOrigin === null ? 'missing' : JSON.stringify(allowOrigin)}, expected "${IOS_WEBVIEW_ORIGIN}"`)
  }
  const methods = (response.headers.get('access-control-allow-methods') ?? '').toUpperCase().split(/\s*,\s*/)
  if (!methods.includes('POST')) problems.push('Access-Control-Allow-Methods does not list POST')
  const headers = (response.headers.get('access-control-allow-headers') ?? '').toLowerCase().split(/\s*,\s*/)
  if (!headers.includes('content-type') && !headers.includes('*')) problems.push('Access-Control-Allow-Headers does not list Content-Type')
  return problems
}

// Throws when the env asks for native analytics and the production proxy would refuse the app.
export async function assertNativeIngestCors(env, options = {}) {
  const url = nativeIngestProbeUrl(env)
  const problems = await probeNativeIngestCors(url, options)
  if (problems.length) {
    throw new Error(
      [
        `Native build blocked: VITE_POSTHOG_NATIVE_ENABLED is on, but ${url} does not answer the CORS preflight from ${IOS_WEBVIEW_ORIGIN}:`,
        ...problems.map((problem) => `  - ${problem}`),
        'Deploy the /ingest proxy with CORS (functions/ingest) to production first, or build without the flag.',
        'Rollout order: ANALYTICS.md, "iOS app".',
      ].join('\n'),
    )
  }
  return url
}
