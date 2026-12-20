import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Key,
  type ReactNode,
  type Ref,
} from 'react'
import { L } from '../i18n'
import '../screens/GameEditorial.css'

export type BroadcastSpeed = 'normal' | 'fast'

export interface BroadcastScoreSide {
  name: ReactNode
  goals: number
  venue?: ReactNode
  className?: string
}

interface BroadcastScoreboardProps {
  pitchStyle?: CSSProperties
  pitchLabel?: ReactNode
  label: ReactNode
  ended?: boolean
  labelSuffix?: ReactNode
  clock: ReactNode
  afterClock?: ReactNode
  progress?: number
  left: BroadcastScoreSide
  right: BroadcastScoreSide
}

interface BroadcastFrameProps extends BroadcastScoreboardProps {
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

/**
 * The head of a broadcast: the fixture label with the clock, the two sides with the score, and the
 * progress of the match. BroadcastFrame draws it on top of its card. The match screen of the app
 * shell fixes it under the app header, inside an element that carries `broadcast-edition`.
 */
export function BroadcastScoreboard({
  pitchStyle,
  pitchLabel,
  label,
  ended = false,
  labelSuffix,
  clock,
  afterClock,
  progress = ended ? 1 : 0,
  left,
  right,
}: BroadcastScoreboardProps) {
  return (
    <>
      <div className="broadcast-pitch" style={pitchStyle}>
        <div className="round-label" style={pitchStyle ? { background: 'transparent' } : undefined}>
          {!ended && <span className="live-dot" />} {ended ? L('APITO FINAL', 'FULL TIME', 'PITAZO FINAL') : L('AO VIVO', 'LIVE', 'EN VIVO')} · {label}{labelSuffix} ·{' '}
          <span className="mono">{clock}</span>
          {afterClock}
        </div>
        <div className="scoreline" style={pitchStyle ? { background: 'transparent' } : undefined}>
          <span className={left.className}>
            {left.name}
            {left.venue && <span className="venue">{left.venue}</span>}
          </span>
          <span className="score">{left.goals} × {right.goals}</span>
          <span className={right.className}>
            {right.name}
            {right.venue && <span className="venue">{right.venue}</span>}
          </span>
        </div>
        {pitchLabel}
      </div>
      <div className="broadcast-progress" role="progressbar" aria-label={L('Andamento da partida', 'Match progress', 'Progreso del partido')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.max(0, Math.min(1, progress)) * 100)}>
        <span style={{ transform: `scaleX(${Math.max(0, Math.min(1, progress))})` }} />
      </div>
    </>
  )
}

export function BroadcastFrame({ className, style, children, ...scoreboard }: BroadcastFrameProps) {
  return (
    <div className={`match-card live broadcast-edition${className ? ` ${className}` : ''}`} style={style}>
      <BroadcastScoreboard {...scoreboard} />
      {children}
    </div>
  )
}

export interface BroadcastFeedEvent {
  key: Key
  minute?: number
  className?: string
  content: ReactNode
  frameMarker?: { id: string; ref: Ref<HTMLSpanElement> }
}

interface BroadcastCommentaryProps {
  events: readonly BroadcastFeedEvent[]
  emptyText: ReactNode
  afterEmpty?: ReactNode
  afterEvents?: ReactNode
}

export function BroadcastCommentary({ events, emptyText, afterEmpty, afterEvents }: BroadcastCommentaryProps) {
  const feedRef = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  useLayoutEffect(() => {
    const feed = feedRef.current
    if (!feed) return
    if (events.length === 0) followLatest.current = true
    // Scroll only this feed, never the document or the multiplayer chat.
    if (followLatest.current) feed.scrollTop = feed.scrollHeight
  }, [events, afterEmpty, afterEvents])
  return (
    <div className="commentary" ref={feedRef} onScroll={(event) => {
      const feed = event.currentTarget
      followLatest.current = feed.scrollHeight - feed.scrollTop - feed.clientHeight <= 48
    }}>
      <div className="commentary-heading"><h3>{L('Lance a lance', 'Play by play', 'Minuto a minuto')}</h3><span>{L('Narração ao vivo', 'Live commentary', 'Narración en vivo')}</span></div>
      {events.length === 0 && <div className="event">⏱ {emptyText}</div>}
      {afterEmpty}
      {events.map((event) => (
        <div key={event.key} className={`event${event.className ? ` ${event.className}` : ''}`}>
          {event.minute != null && <time className="event-minute">{event.minute}′</time>}
          <span className="event-copy" ref={event.frameMarker?.ref} {...{ elementtiming: event.frameMarker?.id }}>
            {event.content}
          </span>
        </div>
      ))}
      {afterEvents}
    </div>
  )
}

export interface BroadcastShootoutKick {
  scored: boolean
}

export interface BroadcastShootoutSide {
  name: ReactNode
  kicks: readonly BroadcastShootoutKick[]
  score: number
}

interface BroadcastShootoutProps {
  frameMarker?: { id: string; ref: Ref<HTMLDivElement> }
  ours: BroadcastShootoutSide
  theirs: BroadcastShootoutSide
  call?: {
    className: string
    content: ReactNode
  }
  banner?: {
    className: string
    score: ReactNode
    content: ReactNode
  }
}

export function BroadcastShootout({ ours, theirs, call, banner, frameMarker }: BroadcastShootoutProps) {
  const timing = frameMarker && { ref: frameMarker.ref, elementtiming: frameMarker.id }
  return (
    <div className="shootout">
      <div className="shootout-title" key={!call && !banner ? frameMarker?.id : undefined} {...(!call && !banner ? timing : undefined)}>🥅 {L('DISPUTA DE PÊNALTIS', 'PENALTY SHOOTOUT', 'TANDA DE PENALES')}</div>
      <div className="so-row ours">
        <span className="so-name">{ours.name}</span>
        <span className="so-marks">{ours.kicks.map((kick, index) => <span key={index} className={`so-mark ${kick.scored ? 'go' : 'miss'}`} />)}</span>
        <span className="so-tally">{ours.score}</span>
      </div>
      <div className="so-row theirs">
        <span className="so-name">{theirs.name}</span>
        <span className="so-marks">{theirs.kicks.map((kick, index) => <span key={index} className={`so-mark ${kick.scored ? 'go' : 'miss'}`} />)}</span>
        <span className="so-tally">{theirs.score}</span>
      </div>
      {call && <div className={`so-call ${call.className}`} key={!banner ? frameMarker?.id : undefined} {...(!banner ? timing : undefined)}>{call.content}</div>}
      {banner && (
        <div className={`pens-banner ${banner.className}`} key={frameMarker?.id} {...timing}>
          🥅 <strong>{banner.score}</strong> · {banner.content}
        </div>
      )}
    </div>
  )
}

export function broadcastGoalText({
  ours,
  scorer,
  ownGoal,
  assist,
}: {
  ours: boolean
  scorer: string
  ownGoal?: boolean
  assist?: string
}): string {
  const assistText = !ownGoal && assist
    ? L(` (assist. ${assist})`, ` (assist ${assist})`, ` (asist. ${assist})`)
    : ''
  const goalText = ownGoal
    ? ours
      ? L(`GOOOOOL! gol contra de ${scorer}`, `GOOOAL! own goal by ${scorer}`, `¡GOOOOOL! gol en contra de ${scorer}`)
      : L(`gol deles: gol contra de ${scorer}`, `their goal: own goal by ${scorer}`, `gol de ellos: gol en contra de ${scorer}`)
    : ours
      ? L(`GOOOOOL! ${scorer}`, `GOOOAL! ${scorer}`, `¡GOOOOOL! ${scorer}`)
      : L(`gol deles: ${scorer}`, `their goal: ${scorer}`, `gol de ellos: ${scorer}`)
  return `⚽ ${goalText}${assistText}`
}

export interface MatchBroadcastProgress {
  clock: number
  kicksShown: number
  complete: boolean
}

interface MatchBroadcastTickerProps {
  resetKey: string
  initialClock?: number
  initialKicksShown?: number
  paused: boolean
  speed: BroadcastSpeed
  matchEnd: number
  shootout?: readonly BroadcastShootoutKick[]
  finishWithoutShootout?: boolean
  holdMsAtMinute: (minute: number) => number
  presentationCountAtMinute?: (minute: number) => number
  onPresentationTimeout?: () => void
  presentationTimeoutMs?: number
  onPresentation?: (minute: number, index: number) => void
  onMinute?: (minute: number, presented: number) => void
  onShootoutKick?: (kick: BroadcastShootoutKick, index: number) => void
  onFinish?: () => void
  onProgress?: (progress: MatchBroadcastProgress) => void
  children: (progress: MatchBroadcastProgress, presentation: MatchMinutePresentation | null) => ReactNode
}

export interface MatchMinutePresentation {
  minute: number
  shown: number
  showNext: (index: number) => void
}

interface InternalMatchBroadcastProgress {
  clock: number
  hold: number
  kicksShown: number
  ended: boolean
  presentation: { minute: number; shown: number; held: boolean; waitedMs: number } | null
  presentationFailed: boolean
  presentedAtClock: number
}

export function MatchBroadcastTicker({
  resetKey,
  initialClock = 0,
  initialKicksShown = 0,
  paused,
  speed,
  matchEnd,
  shootout,
  finishWithoutShootout = false,
  holdMsAtMinute,
  presentationCountAtMinute,
  onPresentation,
  onPresentationTimeout,
  presentationTimeoutMs = 30_000,
  onMinute,
  onShootoutKick,
  onFinish,
  onProgress,
  children,
}: MatchBroadcastTickerProps) {
  const [progress, setProgress] = useState<InternalMatchBroadcastProgress>(() => ({
    clock: initialClock,
    hold: 0,
    kicksShown: initialKicksShown,
    ended: false,
    presentation: null,
    presentationFailed: false,
    presentedAtClock: 0,
  }))
  const processedClockRef = useRef(initialClock)
  const processedKicksRef = useRef(initialKicksShown)
  const finishedRef = useRef(false)
  const processedPresentationRef = useRef({ minute: initialClock, shown: 0 })
  const tickMs = speed === 'normal' ? 240 : 60

  // A new resetKey starts the ticker again from the starting point of that render; a new starting
  // point alone does not move a running broadcast.
  const restart = useEffectEvent(() => {
    setProgress({
      clock: initialClock, hold: 0, kicksShown: initialKicksShown, ended: false,
      presentation: null, presentationFailed: false, presentedAtClock: 0,
    })
    processedClockRef.current = initialClock
    processedKicksRef.current = initialKicksShown
    finishedRef.current = false
    processedPresentationRef.current = { minute: initialClock, shown: 0 }
  })
  useEffect(() => { restart() }, [resetKey])

  useEffect(() => {
    if (paused || progress.ended) return
    const timer = window.setInterval(() => {
      setProgress((current) => {
        if (current.ended) return current
        if (current.hold > 0) return { ...current, hold: current.hold - 1 }
        if (current.clock >= matchEnd) {
          if (shootout?.length && current.kicksShown < shootout.length) {
            return {
              ...current,
              kicksShown: current.kicksShown + 1,
              hold: Math.max(2, Math.round(700 / tickMs)),
            }
          }
          return { ...current, ended: true }
        }
        const clock = current.clock + 1
        const count = current.presentationFailed ? 0 : presentationCountAtMinute?.(clock) ?? 0
        const shown = current.presentation?.shown ?? 0
        if (shown < count) {
          if (!current.presentation) return { ...current, presentation: { minute: clock, shown: 0, held: false, waitedMs: 0 } }
          const waitedMs = current.presentation.waitedMs + tickMs
          if (waitedMs >= presentationTimeoutMs) return { ...current, presentationFailed: true }
          return { ...current, presentation: { ...current.presentation, waitedMs } }
        }
        const holdMs = holdMsAtMinute(clock)
        const hold = holdMs > 0 ? Math.max(1, Math.round(holdMs / tickMs)) : 0
        // Keep a goal on screen before the interval, final whistle or other minute effects.
        if (current.presentation && shown > 0 && !current.presentation.held && hold > 0) {
          return { ...current, hold: hold - 1, presentation: { ...current.presentation, held: true } }
        }
        return {
          ...current,
          clock,
          hold: current.presentation?.held ? 0 : hold,
          presentation: null,
          presentedAtClock: shown,
        }
      })
    }, tickMs)
    return () => window.clearInterval(timer)
  }, [paused, progress.ended, matchEnd, shootout, tickMs, holdMsAtMinute, presentationCountAtMinute, presentationTimeoutMs])

  useEffect(() => {
    const minute = progress.presentation?.minute ?? progress.clock
    const shown = progress.presentation?.shown ?? progress.presentedAtClock
    const processed = processedPresentationRef.current
    for (let index = processed.minute === minute ? processed.shown : 0; index < shown; index += 1) {
      onPresentation?.(minute, index)
    }
    processedPresentationRef.current = { minute, shown }
  }, [progress.clock, progress.presentation, progress.presentedAtClock, onPresentation])

  useEffect(() => {
    if (progress.clock <= processedClockRef.current) return
    for (let minute = processedClockRef.current + 1; minute <= progress.clock; minute += 1) {
      onMinute?.(minute, minute === progress.clock ? progress.presentedAtClock : 0)
    }
    processedClockRef.current = progress.clock
  }, [progress.clock, progress.presentedAtClock, onMinute])

  useEffect(() => {
    if (progress.kicksShown <= processedKicksRef.current) return
    for (let index = processedKicksRef.current; index < progress.kicksShown; index += 1) {
      const kick = shootout?.[index]
      if (kick) onShootoutKick?.(kick, index)
    }
    processedKicksRef.current = progress.kicksShown
  }, [progress.kicksShown, shootout, onShootoutKick])

  const publicProgress: MatchBroadcastProgress = {
    clock: progress.clock,
    kicksShown: progress.kicksShown,
    complete: progress.clock >= matchEnd && (!shootout?.length || progress.kicksShown >= shootout.length),
  }

  // Reported when the clock, the shootout or completion moves (or the listener changes), not on
  // every render that builds a new progress object.
  const reportProgress = useEffectEvent(() => { onProgress?.(publicProgress) })
  useEffect(() => { reportProgress() }, [progress.clock, progress.kicksShown, publicProgress.complete, onProgress])

  useEffect(() => {
    if (!progress.ended || shootout?.length || !finishWithoutShootout || finishedRef.current) return
    finishedRef.current = true
    onFinish?.()
  }, [progress.ended, shootout, finishWithoutShootout, onFinish])

  useEffect(() => {
    if (progress.presentationFailed) onPresentationTimeout?.()
  }, [progress.presentationFailed, onPresentationTimeout])

  const presentation = progress.presentation
  return children(publicProgress, presentation && {
    minute: presentation.minute,
    shown: presentation.shown,
    showNext: (index) => {
      setProgress((current) => {
        if (current.presentation?.minute !== presentation.minute || current.presentation.shown !== index) return current
        return { ...current, presentation: { ...current.presentation, shown: index + 1, waitedMs: 0 } }
      })
    },
  })
}

interface BroadcastClockProps {
  clockKey: string
  active: boolean
  intervalMs: number
  getClock: (now: number) => number
  onClock?: (clock: number) => void
  nowSource?: () => number
  children: (value: { clock: number; now: number }) => ReactNode
}

export function BroadcastClock({ clockKey, active, intervalMs, getClock, onClock, nowSource = Date.now, children }: BroadcastClockProps) {
  const [now, setNow] = useState(() => nowSource())
  const clock = getClock(now)

  useEffect(() => {
    setNow(nowSource())
  }, [clockKey, nowSource])

  useEffect(() => {
    if (!active) return
    const update = () => setNow(nowSource())
    const first = window.setTimeout(update, 0)
    const timer = window.setInterval(update, intervalMs)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [active, intervalMs, clockKey, nowSource])

  useEffect(() => {
    onClock?.(clock)
  }, [clock, onClock])

  return children({ clock, now })
}
