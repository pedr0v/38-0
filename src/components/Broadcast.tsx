import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type Key,
  type ReactNode,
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
          {event.minute != null && <time className="event-minute">{event.minute}′</time>}<span className="event-copy">{event.content}</span>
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

export function BroadcastShootout({ ours, theirs, call, banner }: BroadcastShootoutProps) {
  return (
    <div className="shootout">
      <div className="shootout-title">🥅 {L('DISPUTA DE PÊNALTIS', 'PENALTY SHOOTOUT', 'TANDA DE PENALES')}</div>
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
      {call && <div className={`so-call ${call.className}`}>{call.content}</div>}
      {banner && (
        <div className={`pens-banner ${banner.className}`}>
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
  onMinute?: (minute: number) => void
  onShootoutKick?: (kick: BroadcastShootoutKick, index: number) => void
  onFinish?: () => void
  onProgress?: (progress: MatchBroadcastProgress) => void
  children: (progress: MatchBroadcastProgress) => ReactNode
}

interface InternalMatchBroadcastProgress {
  clock: number
  hold: number
  kicksShown: number
  ended: boolean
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
  }))
  const processedClockRef = useRef(initialClock)
  const processedKicksRef = useRef(initialKicksShown)
  const finishedRef = useRef(false)
  const tickMs = speed === 'normal' ? 240 : 60

  useEffect(() => {
    setProgress({ clock: initialClock, hold: 0, kicksShown: initialKicksShown, ended: false })
    processedClockRef.current = initialClock
    processedKicksRef.current = initialKicksShown
    finishedRef.current = false
  }, [resetKey]) // eslint-disable-line react-hooks/exhaustive-deps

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
        const holdMs = holdMsAtMinute(clock)
        return {
          ...current,
          clock,
          hold: holdMs > 0 ? Math.max(1, Math.round(holdMs / tickMs)) : 0,
        }
      })
    }, tickMs)
    return () => window.clearInterval(timer)
  }, [paused, progress.ended, matchEnd, shootout, tickMs, holdMsAtMinute])

  useEffect(() => {
    if (progress.clock <= processedClockRef.current) return
    for (let minute = processedClockRef.current + 1; minute <= progress.clock; minute += 1) onMinute?.(minute)
    processedClockRef.current = progress.clock
  }, [progress.clock, onMinute])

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

  useEffect(() => {
    onProgress?.(publicProgress)
  }, [progress.clock, progress.kicksShown, publicProgress.complete, onProgress]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!progress.ended || shootout?.length || !finishWithoutShootout || finishedRef.current) return
    finishedRef.current = true
    onFinish?.()
  }, [progress.ended, shootout, finishWithoutShootout, onFinish])

  return children(publicProgress)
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
