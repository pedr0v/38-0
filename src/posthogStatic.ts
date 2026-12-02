// PostHog loader for the static pages in public/*.html and public/es/*.html (issue #3). Built on
// its own into dist/ph.js by scripts/static-posthog.mjs; each page includes it with the one tag
// that script writes (STATIC_POSTHOG_TAG), so nothing is copied by hand.
//
// - Tiny and deferred: this file only waits. The SDK chunk (src/posthogStaticSdk.ts) is imported
//   on the first interaction or 10 s after the load event, the same strategy as the pages' gtag,
//   so it never competes with the LCP.
// - Off when VITE_POSTHOG_KEY is not set at build time and when the visitor opted out on the
//   privacy page (38-0:analytics:opt-out:v1), the same flag the SPA respects.
// - Fail-open: a blocked chunk or an SDK error never breaks the page.

import { posthogKey, storedAnalyticsOptOut } from './posthogCommon'

export const STATIC_LOAD_FALLBACK_DELAY_MS = 10_000
const INTERACTION_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const

type SdkModule = { startStaticPosthog: () => void }

let scheduled = false

// The app's legal pages are these same files; PostHog stays off in the app until #4.
function insideNativeApp(): boolean {
  try {
    const capacitor = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
    return !!capacitor?.isNativePlatform?.()
  } catch {
    return false
  }
}

export function staticPosthogEnabled(): boolean {
  return !!posthogKey() && !storedAnalyticsOptOut() && !insideNativeApp()
}

export function installStaticPosthog(
  importer: () => Promise<SdkModule> = () => import('./posthogStaticSdk'),
): void {
  try {
    if (scheduled || typeof window === 'undefined' || !staticPosthogEnabled()) return
    scheduled = true
    let timer: number | undefined
    let started = false
    const start = () => {
      if (started) return
      started = true
      window.removeEventListener('load', onLoad)
      for (const event of INTERACTION_EVENTS) window.removeEventListener(event, start)
      if (timer !== undefined) window.clearTimeout(timer)
      // Checked again: the visitor may have opted out on this very page before the SDK loaded.
      if (!staticPosthogEnabled()) return
      importer().then((sdk) => sdk.startStaticPosthog()).catch(() => {
        // Fail-open.
      })
    }
    function onLoad() {
      timer = window.setTimeout(start, STATIC_LOAD_FALLBACK_DELAY_MS)
    }
    if (document.readyState === 'complete') onLoad()
    else window.addEventListener('load', onLoad, { once: true })
    for (const event of INTERACTION_EVENTS) {
      window.addEventListener(event, start, { once: true, passive: event !== 'keydown' })
    }
  } catch {
    // Fail-open.
  }
}

// Test helper.
export function resetStaticPosthogForTests(): void {
  scheduled = false
}
