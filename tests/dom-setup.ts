// Minimal browser polyfills for the jsdom-based screen tests. jsdom ships localStorage but not
// matchMedia or IntersectionObserver, both of which our screens touch during render/effects.
import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

// Node/jsdom may expose a half-broken `localStorage` global (getItem missing). Our modules read it
// at import time (e.g. sound.ts), so install a working Map-backed store before anything else loads.
function ensureLocalStorage() {
  const ok = typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function'
  if (ok) return
  const store = new Map<string, string>()
  const ls = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() { return store.size },
  }
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true })
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', { value: ls, configurable: true, writable: true })
  }
}
ensureLocalStorage()

if (typeof window !== 'undefined') {
  // jsdom does not implement native dialog methods. Preserve open/close semantics
  // so app-level navigation tests can mount the real one-time announcement.
  if (typeof HTMLDialogElement !== 'undefined' && !HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  }
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia
  }
  if (!('IntersectionObserver' in window)) {
    class IO {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() { return [] }
    }
    ;(window as unknown as { IntersectionObserver: unknown }).IntersectionObserver = IO
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = IO
  }
}

// Unmount React trees between tests so they don't leak into each other.
afterEach(() => cleanup())
