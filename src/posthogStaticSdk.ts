// The PostHog SDK side of the static pages (issue #3), loaded lazily by src/posthogStatic.ts.
//
// Unlike the SPA (explicit events only), the static pages turn on the automatic $pageview and the
// click autocapture, so the landings measure arrivals and CTA clicks without a new event. Same
// project key, same /ingest proxy, same localStorage persistence and same privacy filter
// (sanitizeCapture) as the SPA: the landing and the game share the distinct_id, and no URL
// parameter outside the allowlist reaches $current_url.

import posthog, { type CaptureResult, type PostHogConfig } from 'posthog-js/dist/module.slim.no-external'
import { AnalyticsExtensions } from 'posthog-js/dist/extension-bundles'
import {
  ANALYTICS_OPT_OUT_EVENT,
  ANALYTICS_OPT_OUT_KEY,
  SAMPLE_BUCKET_KEY,
  analyticsEnv,
  basePosthogConfig,
  initPosthogClient,
  posthogLocaleFor,
  posthogSampleRate,
  sampleBucket,
  storedAnalyticsOptOut,
  webSiteHost,
} from './posthogCommon'
import { sanitizeCapture, type PosthogProperties } from './posthogEvents'

let started = false
let stopped = false

// Interactions the SDK reacts to (and may persist state on). Listened in the capture phase on
// window, registered before init, so the opt-out check runs before any SDK handler.
const OPT_OUT_CHECK_EVENTS = ['pointerdown', 'click', 'keydown', 'touchstart', 'scroll', 'visibilitychange'] as const

function clearKeys(storage: Storage | undefined, matches: (key: string) => boolean): void {
  try {
    if (!storage) return
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key && matches(key)) keys.push(key)
    }
    for (const key of keys) storage.removeItem(key)
  } catch {
    // Storage can be disabled.
  }
}

function isAnalyticsKey(key: string): boolean {
  return /^(__)?ph_/.test(key) || key === SAMPLE_BUCKET_KEY
}

// The visitor opted out while the SDK runs on this page: turn its persistence off (the SDK removes
// its own storage and stops writing) and wipe what is left, so no ph_* / __ph_* survives. Nothing
// is captured again on this page view, even if statistics are turned back on before a reload.
export function stopStaticPosthog(): void {
  stopped = true
  try {
    if (started) posthog.set_config({ disable_persistence: true, autocapture: false, capture_pageview: false })
  } catch {
    // The wipe below still runs.
  }
  clearKeys(typeof localStorage === 'undefined' ? undefined : localStorage, isAnalyticsKey)
  clearKeys(typeof sessionStorage === 'undefined' ? undefined : sessionStorage, isAnalyticsKey)
}

function stopIfOptedOut(): boolean {
  if (stopped) return true
  if (!storedAnalyticsOptOut()) return false
  stopStaticPosthog()
  return true
}

function watchOptOut(): void {
  const check = () => {
    stopIfOptedOut()
  }
  window.addEventListener(ANALYTICS_OPT_OUT_EVENT, check)
  // An opt-out in another tab of the site.
  window.addEventListener('storage', (event) => {
    if (event.key === ANALYTICS_OPT_OUT_KEY || event.key === null) check()
  })
  for (const event of OPT_OUT_CHECK_EVENTS) {
    const target = event === 'visibilitychange' ? document : window
    target.addEventListener(event, check, { capture: true, passive: true })
  }
}

// `locale` comes from <html lang>: the static pages do not run the SPA's language detection.
export function staticSuperProperties(): PosthogProperties {
  let lang = ''
  try {
    lang = document.documentElement.lang || ''
  } catch {
    // Keeps the default locale.
  }
  const rate = posthogSampleRate()
  const properties: PosthogProperties = {
    app: '38zero',
    platform: 'web',
    locale: posthogLocaleFor(lang),
    env: analyticsEnv(),
    site_host: webSiteHost(),
  }
  if (rate < 1) properties.sample_rate = rate
  return properties
}

// Added in before_send (not with register) so even the first $pageview, sent from inside init,
// carries them.
export function staticBeforeSend(capture: CaptureResult | null): CaptureResult | null {
  try {
    // The SDK writes its persistence before calling before_send, so an opt-out found here also
    // wipes what this very event stored.
    if (!capture || stopIfOptedOut()) return null
    const rate = posthogSampleRate()
    if (rate < 1 && sampleBucket() >= rate) return null
    return sanitizeCapture({ ...capture, properties: { ...capture.properties, ...staticSuperProperties() } })
  } catch {
    return null
  }
}

export function staticPosthogConfig(): Partial<PostHogConfig> {
  return {
    ...basePosthogConfig(staticBeforeSend),
    capture_pageview: true,
    // Clicks on links and buttons only. Inputs are never autocaptured, and their values are never
    // read: the SDK masks input values, and form fields are left out of the allowlist.
    autocapture: {
      dom_event_allowlist: ['click'],
      element_allowlist: ['a', 'button'],
      capture_copied_text: false,
    },
    __extensionClasses: { autocapture: AnalyticsExtensions.autocapture },
  }
}

export function startStaticPosthog(): void {
  try {
    if (started || stopped) return
    // Checked again here: the opt-out may have landed while this chunk was loading (the pointerdown
    // of the opt-out click itself starts the import).
    if (storedAnalyticsOptOut()) {
      stopStaticPosthog()
      return
    }
    started = true
    watchOptOut()
    initPosthogClient(posthog, staticPosthogConfig())
  } catch {
    // Fail-open.
  }
}
