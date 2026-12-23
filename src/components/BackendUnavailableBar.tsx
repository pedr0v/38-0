import { useEffect, useRef, useState } from 'react'
import { recheckBackend, useBackendAvailable } from '../backendStatus'
import { L } from '../i18n'
import { nativeNotify, NotificationType } from '../nativeFeedback'
import { connectionBarRef } from '../publishHeight'
import { useOnline } from '../useOnline'
import './BackendUnavailableBar.css'

// How long the button says "Ainda indisponível" after a try that found the backend still down.
const STILL_DOWN_MS = 2000

const backendUnavailableText = () => L(
  'Servidor indisponível no momento. Os modos offline continuam funcionando.',
  'The server is unavailable right now. Offline modes still work.',
  'El servidor no está disponible en este momento. Los modos sin conexión siguen funcionando.',
)

/**
 * "Servidor indisponível": the device has a connection, but the backend does not answer
 * (src/backendStatus.ts). Distinct from "sem conexão", which wins while the device is offline.
 * "Tentar de novo" asks the backend again; when it answers the bar leaves and the screen on view
 * loads its data again, once (backendStatus does that, whatever brought it back).
 *
 * `shell`: the strip under the header of the app shell of a phone, in the place and look of the "sem
 * conexão" bar (AppOfflineBar renders it). `banner`: the strip on top of the page everywhere else
 * (the site, the rail of a desktop, the store app with the shell off). Both stick over the page while
 * the backend is down, so focus clearance counts them as a cover of the page (`data-focus-cover`,
 * src/focusClearance.ts).
 */
export function BackendUnavailableBar({ variant }: { variant: 'shell' | 'banner' }) {
  const online = useOnline()
  const available = useBackendAvailable()
  const [checking, setChecking] = useState(false)
  const [stillDown, setStillDown] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (timer.current) clearTimeout(timer.current)
    }
  }, [])

  if (!online || available) return null

  const retry = async () => {
    if (checking) return
    setChecking(true)
    const ok = await recheckBackend()
    if (!mounted.current) return
    setChecking(false)
    if (ok) return
    setStillDown(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      timer.current = null
      setStillDown(false)
    }, STILL_DOWN_MS)
    void nativeNotify(NotificationType.Error)
  }

  const label = checking
    ? L('Verificando…', 'Checking…', 'Verificando…')
    : stillDown
      ? L('Ainda indisponível', 'Still unavailable', 'Aún no disponible')
      : L('Tentar de novo', 'Try again', 'Reintentar')

  if (variant === 'shell') {
    return (
      <div ref={connectionBarRef} className="app-offline-bar is-backend" data-focus-cover="">
        <p className="app-offline-text" role="status" aria-live="polite">{backendUnavailableText()}</p>
        <button
          type="button"
          className={`app-offline-retry${stillDown || checking ? ' is-still' : ''}`}
          onClick={() => { void retry() }}
          aria-busy={checking || undefined}
        >
          {label}
        </button>
      </div>
    )
  }

  return (
    <div ref={connectionBarRef} className="backend-unavailable-banner" data-focus-cover="">
      <p className="backend-unavailable-text" role="status" aria-live="polite">{backendUnavailableText()}</p>
      <button
        type="button"
        className={`backend-unavailable-retry${stillDown || checking ? ' is-still' : ''}`}
        onClick={() => { void retry() }}
        aria-busy={checking || undefined}
      >
        {label}
      </button>
    </div>
  )
}
