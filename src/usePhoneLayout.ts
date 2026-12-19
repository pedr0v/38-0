import { useSyncExternalStore } from 'react'

// The two widths of the site that CSS cannot decide alone: which control a screen renders at all,
// not how it looks. The phone one is the same 640px the stylesheets use; the desktop one is where
// the app shell trades the site header for the side rail (src/appShell.ts).
export const PHONE_QUERY = '(max-width: 640px)'
export const DESKTOP_QUERY = '(min-width: 1024px)'

function media(query: string): MediaQueryList | null {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null
  } catch {
    return null
  }
}

function widthStore(query: string) {
  return {
    subscribe: (listener: () => void): (() => void) => {
      const list = media(query)
      if (!list || typeof list.addEventListener !== 'function') return () => {}
      list.addEventListener('change', listener)
      return () => list.removeEventListener('change', listener)
    },
    read: () => media(query)?.matches === true,
  }
}

const phone = widthStore(PHONE_QUERY)
const desktop = widthStore(DESKTOP_QUERY)
const readOnServer = () => false

/** True on a screen up to 640px wide. It follows a resize and a rotation. */
export function usePhoneLayout(): boolean {
  return useSyncExternalStore(phone.subscribe, phone.read, readOnServer)
}

/** True on a window 1024px wide or more. It follows a resize. */
export function useDesktopLayout(): boolean {
  return useSyncExternalStore(desktop.subscribe, desktop.read, readOnServer)
}
