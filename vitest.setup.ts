import { vi } from 'vitest'

// Capacitor plugins are proxies that synthesize a method for every property access, including
// `then`. If a jsdom test takes a native-only path, loading the real updater makes that proxy look
// like a thenable and promise assimilation can call its web-only `then()` shim. Keep the test
// double deliberately method-only so the updater can never become a thenable in any worker.
vi.mock('@capgo/capacitor-updater', () => ({
  CapacitorUpdater: {
    notifyAppReady: vi.fn(async () => ({})),
    set: vi.fn(async () => {}),
    reset: vi.fn(async () => {}),
    addListener: vi.fn(async () => ({ remove: async () => {} })),
  },
}))

if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/dom')

  configure({ asyncUtilTimeout: 5_000 })
}
