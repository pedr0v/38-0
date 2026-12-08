import { lazy, Suspense, useCallback, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { L } from '../i18n'
import { isWebGLAvailable } from '../match3d/support'
import './MatchPitch3D.css'

function UnavailablePitch({ onUnavailable }: { onUnavailable: () => void }) {
  useEffect(() => onUnavailable(), [onUnavailable])
  return null
}

type PitchSceneProps = ComponentProps<typeof import('./MatchPitch3D').MatchPitch3D>

const LazyMatchPitch3D = lazy<(props: PitchSceneProps) => ReactNode>(() => import('./MatchPitch3D').then(
  ({ MatchPitch3D }) => ({ default: MatchPitch3D }),
  (error: unknown) => {
    console.warn('[match-3d] Could not load the pitch scene. Continuing on radio.', error)
    return { default: UnavailablePitch }
  },
))

export interface MatchPitchStatus {
  matchKey: string
  replaying: boolean
}

interface Props extends Omit<ComponentProps<typeof LazyMatchPitch3D>, 'onReady' | 'onUnavailable' | 'onReplayAvailable' | 'onReplayEnd' | 'isReplay'> {
  matchKey: string
  canReplay: boolean
  onStatusChange?: (status: MatchPitchStatus | null) => void
}

export function MatchPitchViewer({ matchKey, canReplay, onStatusChange, ...props }: Props) {
  const [webglOk, setWebglOk] = useState(() => isWebGLAvailable())
  const [visible, setVisible] = useState(true)
  const [pageVisible, setPageVisible] = useState(() => !document.hidden)
  const [ready, setReady] = useState(false)
  const [replayMinute, setReplayMinute] = useState<number | null>(null)
  const [replaying, setReplaying] = useState(false)
  const active = webglOk && visible && pageVisible

  useEffect(() => {
    const updateVisibility = () => {
      setPageVisible(!document.hidden)
      if (document.hidden) {
        setReady(false)
        setReplaying(false)
        setReplayMinute(null)
      }
    }
    document.addEventListener('visibilitychange', updateVisibility)
    return () => document.removeEventListener('visibilitychange', updateVisibility)
  }, [])

  useEffect(() => {
    if (!active || !ready || !onStatusChange) return
    onStatusChange({ matchKey, replaying })
    return () => onStatusChange(null)
  }, [active, ready, matchKey, replaying, onStatusChange])

  const handleReady = useCallback(() => setReady(true), [])
  const handleUnavailable = useCallback(() => setWebglOk(false), [])
  const handleReplayEnd = useCallback(() => setReplaying(false), [])

  if (!webglOk) return null

  return (
    <div className="match-pitch-viewer">
      <div className="match-pitch-3d-toggle">
        <div className="match-pitch-mode-group" role="group" aria-label={L('Transmissão 3D', '3D broadcast', 'Transmisión 3D')}>
          <button
            type="button"
            className={`btn mini ${visible ? 'green' : 'ghost'}`}
            onClick={() => {
              setVisible(!visible)
              setReady(false)
              setReplaying(false)
              setReplayMinute(null)
            }}
          >
            {visible ? L('Ocultar 3D', 'Hide 3D', 'Ocultar 3D') : L('Mostrar 3D', 'Show 3D', 'Mostrar 3D')}
          </button>
        </div>
        {active && replayMinute !== null && (
          <button
            type="button"
            className="btn ghost mini"
            disabled={!canReplay || replaying}
            onClick={() => setReplaying(true)}
          >
            {replaying ? 'Replay…' : `Replay ${replayMinute}′`}
          </button>
        )}
      </div>

      {active && (
        <Suspense fallback={null}>
          <LazyMatchPitch3D
            {...props}
            isReplay={replaying}
            onReady={handleReady}
            onUnavailable={handleUnavailable}
            onReplayAvailable={setReplayMinute}
            onReplayEnd={handleReplayEnd}
          />
        </Suspense>
      )}
    </div>
  )
}
