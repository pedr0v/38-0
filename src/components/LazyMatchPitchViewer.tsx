import { Suspense, useCallback, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { trackPosthogEvent } from '../analytics'
import { L } from '../i18n'
import { rememberMissingWebGL, webglKnownMissing } from '../match3d/missingWebGL'
import type { PresentationStall } from '../match3d/presentationStall'
import { viewerLoadCause } from '../match3d/viewerLoadCause'
import { isNativeApp } from '../native'
import { retryableLazy, retryFailedImports } from './retryableLazy'
import './MatchPitchMode.css'

// Only Multiplayer remembers the broadcast view. Solo matches always open on radio.
export const MULTIPLAYER_VIEW_STORAGE_KEY = '38-0:multiplayer-broadcast-view'

function readSavedPitch(): boolean {
  try { return localStorage.getItem(MULTIPLAYER_VIEW_STORAGE_KEY) === '3d' } catch { return false }
}

function savePitch(show: boolean) {
  try { localStorage.setItem(MULTIPLAYER_VIEW_STORAGE_KEY, show ? '3d' : 'radio') } catch { /* Storage is optional. */ }
}

type ViewerProps = ComponentProps<typeof import('./MatchPitchViewer').MatchPitchViewer>
// Why a broadcast gave up on a scene that loaded, for the rest of the match.
export type PresentationFallbackReason =
  // A moment the scene never acted out within 30 s.
  | 'presentation-stall'
  // Goal or penalty frames the renderer did not confirm, several in a row.
  | 'scene-frame-unconfirmed'
  // Shootout kicks whose overlay never painted in view, several in a row.
  | 'shootout-overlay-unconfirmed'
  // A solo second half the scene did not kick off within 10 s.
  | 'second-half-kickoff-timeout'
type FallbackReason = Parameters<ViewerProps['onUnavailable']>[0] | 'viewer-load' | PresentationFallbackReason
// A 3D file that never arrived: the viewer's own import (`viewer-load`) or the scene's, which the
// viewer imports in turn (`scene-load`, only from MatchPitchViewer's stand-in). A viewer cached
// before a deploy still asks for the old scene file, which the new deploy no longer serves.
const CHUNK_LOAD_FAILURES: ReadonlySet<FallbackReason> = new Set<FallbackReason>(['viewer-load', 'scene-load'])
interface ModeProps {
  children: (onUnavailable: (reason: FallbackReason, stall?: PresentationStall) => void) => ReactNode
  mode: 'career' | 'manager' | 'campaign' | 'practice' | 'daily' | 'multiplayer'
}

function UnavailableViewer({ onUnavailable }: { onUnavailable: (reason: 'viewer-load') => void }) {
  useEffect(() => onUnavailable('viewer-load'), [onUnavailable])
  return null
}

// A failed viewer import stays with its match: the next match, or picking 3D again, imports it again.
const pitchViewer = retryableLazy<(props: Omit<ViewerProps, 'onUnavailable'> & {
  onUnavailable: (reason: FallbackReason) => void
}) => ReactNode>(
  () => import('./MatchPitchViewer').then(({ MatchPitchViewer }) => MatchPitchViewer),
  UnavailableViewer,
  '[match-3d] Could not load the pitch viewer. Continuing on radio.',
)

export function MatchPitchMode({ mode, children }: ModeProps) {
  const remember = mode === 'multiplayer'
  // A new match tries again whatever failed to load in the last one.
  useState(retryFailedImports)
  const [savedPitch, setSavedPitch] = useState(() => remember && readSavedPitch())
  // Known before the match starts, so a saved 3D choice opens on radio without a new attempt.
  const [noWebGL] = useState(webglKnownMissing)
  const [showPitch, setShowPitch] = useState(() => savedPitch && !noWebGL)
  const noWebGLNote = useId()
  function chooseView(show: boolean) {
    if (show) retryFailedImports()
    setShowPitch(show)
    if (!remember) return
    setSavedPitch(show)
    savePitch(show)
  }
  const [failed, setFailed] = useState<{ reason: FallbackReason; stall?: PresentationStall } | null>(null)
  const failure = failed?.reason ?? null
  const reported = useRef(false)
  const onUnavailable = useCallback((reason: FallbackReason, stall?: PresentationStall) => {
    if (reason === 'webgl-unavailable') rememberMissingWebGL()
    setFailed(previous => previous ?? { reason, stall })
  }, [])
  // On the web, a tab from before a deploy fails on every match until the page reloads. After a
  // dropped connection the next match may load it, and a reload helps too. In the app the file is
  // local and a reload changes nothing.
  const reloadHelps = failure !== null && CHUNK_LOAD_FAILURES.has(failure) && !isNativeApp()
  useEffect(() => {
    if (!failed || reported.current) return
    reported.current = true
    if (!reloadHelps) {
      trackPosthogEvent('match_3d_fallback', { mode, reason: failed.reason, ...failed.stall })
      return
    }
    // The match is already on radio; the check only delays the event.
    void viewerLoadCause().then((loadCause) => {
      trackPosthogEvent('match_3d_fallback', { mode, reason: failed.reason, load_cause: loadCause })
    })
  }, [failed, mode, reloadHelps])

  // Never reloads by itself: the player is in the middle of a match (see retryableLazy).
  const fallbackText = <p role="status">{reloadHelps
    ? L(
      'Não deu para carregar o 3D. Recarregue a página depois da partida para tentar de novo.',
      "Couldn't load the 3D. Reload the page after the match to try again.",
      'No se pudo cargar el 3D. Recarga la página después del partido para intentarlo de nuevo.',
    )
    : L('3D indisponível. Transmissão em Rádio.', '3D unavailable. Continuing on radio.', '3D no disponible. Continuamos en radio.')}</p>
  if (failure && !remember) return fallbackText
  if (failure) return (
    <div className="match-pitch-fallback">
      {fallbackText}
      {/* A saved 3D choice retries on the next match; keep a way to save radio instead. */}
      <div className="match-pitch-mode-group">
        <button type="button" className={`btn mini ${savedPitch ? 'ghost' : 'green'}`}
          aria-pressed={!savedPitch} onClick={() => chooseView(false)}>
          {L('Manter Rádio nas próximas partidas', 'Keep radio for the next matches', 'Mantener radio en los próximos partidos')}
        </button>
      </div>
    </div>
  )

  return (
    <div className="match-pitch-viewer">
      <div className="match-pitch-mode-group" role="group" aria-label={L('Transmissão da partida', 'Match broadcast', 'Transmisión del partido')}>
        <button type="button" className={`btn mini ${showPitch ? 'ghost' : 'green'}`}
          aria-pressed={!showPitch} onClick={() => chooseView(false)}>
          {L('Rádio', 'Radio', 'Radio')}
        </button>
        <button type="button" className={`btn mini ${showPitch ? 'green' : 'ghost'}`}
          aria-pressed={showPitch} disabled={noWebGL} aria-describedby={noWebGL ? noWebGLNote : undefined}
          onClick={() => chooseView(true)}>3D</button>
      </div>
      {noWebGL && <p id={noWebGLNote} className="match-pitch-note">{L(
        '3D indisponível: este navegador não tem WebGL. Recarregue a página para tentar de novo.',
        '3D unavailable: this browser has no WebGL. Reload the page to try again.',
        '3D no disponible: este navegador no tiene WebGL. Recarga la página para intentarlo de nuevo.',
      )}</p>}
      {showPitch && children(onUnavailable)}
    </div>
  )
}

export function LazyMatchPitchViewer(props: Omit<ViewerProps, 'onUnavailable'> & {
  onUnavailable: (reason: FallbackReason) => void
}) {
  // Picked once per mount, so a viewer that loads late never swaps under a mounted match.
  const [Viewer] = useState(pitchViewer)
  return <Suspense fallback={null}><Viewer {...props} /></Suspense>
}
