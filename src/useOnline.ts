// Whether the device has a connection, for the app shell (mobile rework, phase 5): the "sem conexão"
// bar and the error card of the kit read it. It is `navigator.onLine` (src/network.ts), followed
// through the online/offline events of the window. recheckOnline() reads it again on demand ("Tentar"
// on the bar): a WebView does not always send the event when the connection comes back.

import { useSyncExternalStore } from 'react'
import { onlineNow } from './network'

const listeners = new Set<() => void>()

/** Calls `listener` when the connection may have changed: an event of the window, or recheckOnline(). */
export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener)
  if (typeof window !== 'undefined') {
    window.addEventListener('online', listener)
    window.addEventListener('offline', listener)
  }
  return () => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', listener)
      window.removeEventListener('offline', listener)
    }
  }
}

/** True while the device has a connection. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeConnection, onlineNow, () => true)
}

/** Reads the connection again and tells every reader of useOnline(). Returns whether it is online. */
export function recheckOnline(): boolean {
  for (const listener of [...listeners]) listener()
  return onlineNow()
}
