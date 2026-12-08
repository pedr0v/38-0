import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { trackPosthogEvent } from '../analytics'
import { L } from '../i18n'
import './MatchPitchMode.css'

const VIEW_STORAGE_KEY = '38-0:match-broadcast-view'

type ViewerProps = ComponentProps<typeof import('./MatchPitchViewer').MatchPitchViewer>
type FallbackReason = Parameters<ViewerProps['onUnavailable']>[0] | 'viewer-load' | 'presentation-timeout'
interface ModeProps {
  children: (onUnavailable: (reason: FallbackReason) => void) => ReactNode
  mode: 'career' | 'manager' | 'campaign' | 'practice' | 'daily' | 'multiplayer'
}

function UnavailableViewer({ onUnavailable }: { onUnavailable: (reason: 'viewer-load') => void }) {
  useEffect(() => onUnavailable('viewer-load'), [onUnavailable])
  return null
}

const Viewer = lazy<(props: Omit<ViewerProps, 'onUnavailable'> & {
  onUnavailable: (reason: FallbackReason) => void
}) => ReactNode>(() => import('./MatchPitchViewer').then(
  ({ MatchPitchViewer }) => ({ default: MatchPitchViewer }),
  (error: unknown) => {
    console.warn('[match-3d] Could not load the pitch viewer. Continuing on radio.', error)
    return { default: UnavailableViewer }
  },
))

export function MatchPitchMode({ mode, children }: ModeProps) {
  const [showPitch, setShowPitch] = useState(() => {
    try { return localStorage.getItem(VIEW_STORAGE_KEY) === '3d' } catch { return false }
  })
  function chooseView(show: boolean) {
    setShowPitch(show)
    try { localStorage.setItem(VIEW_STORAGE_KEY, show ? '3d' : 'radio') } catch { /* Storage is optional. */ }
  }
  const [failure, setFailure] = useState<FallbackReason | null>(null)
  const reported = useRef(false)
  const onUnavailable = useCallback((reason: FallbackReason) => {
    setFailure(previous => previous ?? reason)
  }, [])
  useEffect(() => {
    if (!failure || reported.current) return
    reported.current = true
    trackPosthogEvent('match_3d_fallback', { mode, reason: failure })
  }, [failure, mode])

  if (failure) return <p role="status">{L('3D indisponível. Transmissão em Rádio.', '3D unavailable. Continuing on radio.', '3D no disponible. Continuamos en radio.')}</p>

  return (
    <div className="match-pitch-viewer">
      <div className="match-pitch-mode-group" role="group" aria-label={L('Transmissão da partida', 'Match broadcast', 'Transmisión del partido')}>
        <button type="button" className={`btn mini ${showPitch ? 'ghost' : 'green'}`}
          aria-pressed={!showPitch} onClick={() => chooseView(false)}>
          {L('Rádio', 'Radio', 'Radio')}
        </button>
        <button type="button" className={`btn mini ${showPitch ? 'green' : 'ghost'}`}
          aria-pressed={showPitch} onClick={() => chooseView(true)}>3D</button>
      </div>
      {showPitch && children(onUnavailable)}
    </div>
  )
}

export function LazyMatchPitchViewer(props: Omit<ViewerProps, 'onUnavailable'> & {
  onUnavailable: (reason: FallbackReason) => void
}) {
  return <Suspense fallback={null}><Viewer {...props} /></Suspense>
}
