import { lazy, Suspense, useCallback, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { isWebGLAvailable } from '../match3d/support'
import './MatchPitch3D.css'

function UnavailablePitch({ onUnavailable }: { onUnavailable: (reason: 'scene-load') => void }) {
  useEffect(() => onUnavailable('scene-load'), [onUnavailable])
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
  onUnavailable: (reason: 'webgl-unavailable' | 'scene-load' | 'renderer' | 'context-lost') => void
  onStatusChange?: (status: MatchPitchStatus | null) => void
}

export function MatchPitchViewer({ matchKey, canReplay, onUnavailable, onStatusChange, ...props }: Props) {
  const [webglOk] = useState(() => isWebGLAvailable())
  const [pageVisible, setPageVisible] = useState(() => !document.hidden)
  const [ready, setReady] = useState(false)
  const [replayMinute, setReplayMinute] = useState<number | null>(null)
  const [replaying, setReplaying] = useState(false)
  const active = webglOk && pageVisible

  useEffect(() => {
    if (!webglOk) onUnavailable('webgl-unavailable')
  }, [webglOk, onUnavailable])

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
  const handleReplayEnd = useCallback(() => setReplaying(false), [])

  if (!webglOk) return null

  return (
    <>
      {active && replayMinute !== null && (
        <div className="match-pitch-3d-toggle">
          <button
            type="button"
            className="btn ghost mini"
            disabled={!canReplay || replaying}
            onClick={() => setReplaying(true)}
          >
            {replaying ? 'Replay…' : `Replay ${replayMinute}′`}
          </button>
        </div>
      )}

      {active && (
        <Suspense fallback={null}>
          <LazyMatchPitch3D
            {...props}
            isReplay={replaying}
            onReady={handleReady}
            onUnavailable={onUnavailable}
            onReplayAvailable={setReplayMinute}
            onReplayEnd={handleReplayEnd}
          />
        </Suspense>
      )}
    </>
  )
}
