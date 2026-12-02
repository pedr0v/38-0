// The version of the installed store binary (MARKETING_VERSION on iOS, versionName on Android), for
// the rules that depend on what the binary declared to the stores (src/competitionLaunch.ts).
//
// An OTA bundle runs on every binary still installed, so the web bundle cannot assume its own
// version: it asks the App plugin once, at boot (src/main.tsx). The answer is asynchronous; until it
// arrives the version is unknown (null) and the callers take the closed side.

import { App as CapacitorApp } from '@capacitor/app'
import { isNativeApp } from './native'

type NativeAppInfo = { getInfo(): Promise<{ version?: string }> }

let version: string | null = null
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

/** Reads the binary version once. Never throws; a website does nothing. */
export function loadNativeBinaryVersion(app: NativeAppInfo = CapacitorApp): Promise<void> {
  if (!isNativeApp()) return Promise.resolve()
  loading ??= (async () => {
    try {
      const info = await app.getInfo()
      const value = typeof info?.version === 'string' ? info.version.trim() : ''
      if (!value) return
      version = value
      for (const listener of [...listeners]) listener()
    } catch {
      // Unknown stays unknown: the callers keep the closed side.
    }
  })()
  return loading
}

/** The version of the installed binary; null on the website and until the App plugin answers. */
export function nativeBinaryVersion(): string | null {
  return version
}

export function subscribeNativeBinaryVersion(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function resetNativeBinaryVersionForTests(): void {
  version = null
  loading = null
  listeners.clear()
}
