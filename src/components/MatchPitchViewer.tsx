import { Suspense, useCallback, useEffect, useState, type ComponentProps, type ReactNode } from 'react'
import { isWebGLAvailable } from '../match3d/support'
import { retryableLazy } from './retryableLazy'
import './MatchPitch3D.css'

// The only source of `scene-load`: the scene's import failed. MatchPitch3D itself reports
// `renderer` and `context-lost`, never `scene-load`, so the web fallback can tell the player that
// a reload brings the file back (LazyMatchPitchViewer).
function UnavailablePitch({ onUnavailable }: { onUnavailable: (reason: 'scene-load') => void }) {
  useEffect(() => onUnavailable('scene-load'), [onUnavailable])
  return null
}

type PitchSceneProps = ComponentProps<typeof import('./MatchPitch3D').MatchPitch3D>

// A failed scene import is not kept: the next viewer, in the next match, imports it again.
const pitchScene = retryableLazy<(props: PitchSceneProps) => ReactNode>(
  () => import('./MatchPitch3D').then(({ MatchPitch3D }) => MatchPitch3D),
  UnavailablePitch,
  '[match-3d] Could not load the pitch scene. Continuing on radio.',
)

export interface MatchPitchStatus {
  matchKey: string
  replaying: boolean
}

interface Props extends Omit<PitchSceneProps, 'onReady' | 'onUnavailable' | 'onReplayAvailable' | 'onReplayEnd' | 'isReplay'> {
  matchKey: string
  canReplay: boolean
  onUnavailable: (reason: 'webgl-unavailable' | 'scene-load' | 'renderer' | 'context-lost') => void
  onStatusChange?: (status: MatchPitchStatus | null) => void
}

export function MatchPitchViewer({ matchKey, canReplay, onUnavailable, onStatusChange, ...props }: Props) {
  const [webglOk] = useState(() => isWebGLAvailable())
  // Picked once per viewer, so a scene that loads late never swaps under a mounted match.
  const [LazyMatchPitch3D] = useState(pitchScene)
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
    if (active && ready) onStatusChange?.({ matchKey, replaying })
  }, [active, ready, matchKey, replaying, onStatusChange])

  // Apart from the status, because a replay changes the status without leaving the scene.
  useEffect(() => {
    if (!active || !ready) return
    return () => onStatusChange?.(null)
  }, [active, ready, matchKey, onStatusChange])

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
