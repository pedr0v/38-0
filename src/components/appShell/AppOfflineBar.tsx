import { useEffect, useRef, useState } from 'react'
import { refreshScreens } from '../../appRefresh'
import { L } from '../../i18n'
import { nativeNotify, NotificationType } from '../../nativeFeedback'
import { connectionBarRef } from '../../publishHeight'
import { recheckOnline, useOnline } from '../../useOnline'
import { BackendUnavailableBar } from '../BackendUnavailableBar'
import './AppOfflineBar.css'

// How long "Tentar" says "Ainda sem conexão" after a try that found no connection.
const STILL_OFFLINE_MS = 2000

/**
 * The "sem conexão" bar of the app shell of a phone (mobile rework, phase 5): a strip under the
 * header while the device is offline, in place of the error states of the screens (the error card
 * of the kit stays quiet meanwhile). "Tentar" reads the connection again. When it is back, by
 * "Tentar" or by the browser's own event, the bar leaves and the screen on view loads its data
 * again, once. App renders it only while the shell with the tab bar is on; with the shell off the
 * store app keeps NativeOfflineBanner.
 */
export function AppOfflineBar() {
  const online = useOnline()
  const [stillOffline, setStillOffline] = useState(false)
  const wasOffline = useRef(!online)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!online) {
      wasOffline.current = true
      return
    }
    if (!wasOffline.current) return
    wasOffline.current = false
    void refreshScreens()
  }, [online])

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  // Online, but the backend does not answer: the "servidor indisponível" strip in the same place.
  if (online) return <BackendUnavailableBar variant="shell" />

  const retry = () => {
    // Online: the readers of useOnline() hear it, the bar leaves and the effect above refreshes.
    if (recheckOnline()) return
    setStillOffline(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = null
      setStillOffline(false)
    }, STILL_OFFLINE_MS)
    void nativeNotify(NotificationType.Error)
  }

  return (
    // It sticks under the header for as long as the device is offline, so focus clearance counts it
    // as a cover of the page, like the header (src/focusClearance.ts).
    <div ref={connectionBarRef} className="app-offline-bar" data-focus-cover="">
      <p className="app-offline-text" role="status" aria-live="polite">
        {L(
          'Sem conexão. Mostrando o que já estava salvo.',
          'No connection. Showing what was already saved.',
          'Sin conexión. Mostrando lo que ya estaba guardado.',
        )}
      </p>
      <button type="button" className={`app-offline-retry${stillOffline ? ' is-still' : ''}`} onClick={retry}>
        {stillOffline
          ? L('Ainda sem conexão', 'Still offline', 'Aún sin conexión')
          : L('Tentar', 'Retry', 'Reintentar')}
      </button>
    </div>
  )
}
