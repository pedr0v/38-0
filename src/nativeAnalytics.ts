// PostHog in the iOS app (issue #4): app_opened and the app_version of the native build.
//
// Inert unless posthogNativeEnabled() (VITE_POSTHOG_NATIVE_ENABLED=1 in a real iOS app). With the
// flag off this installs no listener and sends nothing; the flag stays off until the App Privacy
// answers are published in App Store Connect (APP_STORE_REVIEW.md).

import { App as CapacitorApp } from '@capacitor/app'
import { trackPosthogEvent } from './analytics'
import { otaCurrentBundleId } from './ota'
import { posthogNativeEnabled, setNativeAppVersionSource } from './posthog'

// Back to the foreground after this long in the background counts as a new open.
export const APP_REOPEN_AFTER_MS = 30 * 60_000

type AppStateListener = (state: { isActive: boolean }) => void
type NativeAppPlugin = {
  getInfo(): Promise<{ version?: string }>
  addListener(event: 'appStateChange', listener: AppStateListener): Promise<unknown>
}

let installed = false

// MARKETING_VERSION (CFBundleShortVersionString) + the running OTA bundle id, for example
// "1.0.2+builtin" or "1.0.2+<capgo bundle id>". Null when the version is not available.
export async function nativeAppVersion(
  app: NativeAppPlugin,
  bundleId: () => Promise<string | null>,
): Promise<string | null> {
  try {
    const [info, bundle] = await Promise.all([
      app.getInfo().catch(() => null),
      bundleId().catch(() => null),
    ])
    const version = typeof info?.version === 'string' ? info.version.trim() : ''
    if (!version) return null
    return `${version}+${bundle || 'builtin'}`
  } catch {
    return null
  }
}

// The defaults are resolved inside the try (and only with the flag on), so nothing here can throw
// into main.tsx.
export function installNativeAnalytics(
  appPlugin?: NativeAppPlugin,
  clock?: () => number,
  bundleIdSource?: () => Promise<string | null>,
): void {
  try {
    if (installed || !posthogNativeEnabled()) return
    installed = true
    const app = appPlugin ?? CapacitorApp
    const now = clock ?? Date.now
    setNativeAppVersionSource(nativeAppVersion(app, bundleIdSource ?? otaCurrentBundleId))
    trackPosthogEvent('app_opened', { open_type: 'cold_start' })
    let backgroundSince: number | null = null
    void app.addListener('appStateChange', ({ isActive }) => {
      try {
        if (!isActive) {
          backgroundSince ??= now()
          return
        }
        const away = backgroundSince === null ? 0 : now() - backgroundSince
        backgroundSince = null
        if (away >= APP_REOPEN_AFTER_MS) trackPosthogEvent('app_opened', { open_type: 'resume' })
      } catch {
        // Fail-open.
      }
    }).catch(() => {})
  } catch {
    // Analytics must never break the app.
  }
}

// Test helper.
export function resetNativeAnalyticsForTests(): void {
  installed = false
}
