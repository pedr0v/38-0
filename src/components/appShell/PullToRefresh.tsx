import { L } from '../../i18n'
import { pullArrowTurn, usePullToRefresh, PULL_ARM_PX, PULL_REST_PX } from './pullGesture'
import { useAppShellPhone } from '../../appShell'
import './PullToRefresh.css'

// The chip of the pull to refresh (mobile rework, phase 5): it comes down from under the app header
// with the finger, its arrow turning, and spins there while the data loads. The gesture is
// pullGesture.ts. Nothing is drawn outside the app shell of a phone.

interface Props {
  /** Loads the data again; every screen registered with useAppRefresh by default. */
  onRefresh?: () => unknown
}

export function PullToRefresh({ onRefresh }: Props) {
  const phone = useAppShellPhone()
  const pull = usePullToRefresh(onRefresh)
  if (!phone) return null
  const { phase, distance, reduced } = pull
  const refreshing = phase === 'refreshing'
  const offset = refreshing ? PULL_REST_PX : distance
  const opacity = refreshing ? 1 : Math.min(1, distance / (PULL_ARM_PX * 0.75))
  return (
    <div className={`app-ptr is-${phase}`}>
      <span
        className="app-ptr-chip"
        aria-hidden="true"
        style={{ transform: `translate3d(0, ${offset}px, 0)`, opacity }}
      >
        {refreshing ? (
          <span className="app-ptr-spinner" />
        ) : (
          <svg className="app-ptr-arrow" viewBox="0 0 24 24" width="20" height="20" style={{ transform: `rotate(${pullArrowTurn(pull, reduced)}deg)` }}>
            <path d="M12 4v15M5.5 12.5 12 19l6.5-6.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
      {/* The live region stays, so the words are read when they come; the status is there only
          while the data loads (a screen may have a status of its own). */}
      <span className="app-sr" aria-live="polite" aria-atomic="true">
        {refreshing && <span role="status">{L('Atualizando…', 'Updating…', 'Actualizando…')}</span>}
      </span>
    </div>
  )
}
