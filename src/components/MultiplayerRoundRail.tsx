import { useEffect, useRef, useState } from 'react'
import { L } from '../i18n'
import type { MultiplayerLiveState } from '../multiplayer'
import { isRecord } from '../shareMeta'

interface Props {
  roomId: string
  current: number
  total: number
  complete: boolean
  nextLabel?: string
  formatLabel?: (label: string) => string
  nextOpponent?: string
  playerId?: string
  liveState?: MultiplayerLiveState | null
}

type RoundResult = { opponent?: string; score?: string; label?: string }
function isRoundResult(result: unknown): result is RoundResult {
  return isRecord(result) && ((typeof result.opponent === 'string' && typeof result.score === 'string') || typeof result.label === 'string')
}
/** Rounds are stored under their number as written by JSON: "1" to "100", nothing else. */
function isRoundKey(key: string): boolean {
  return /^(?:[1-9]\d?|100)$/.test(key)
}

function readResults(key: string): Record<number, RoundResult> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const entries: [string, unknown][] = Object.entries(value)
    return Object.fromEntries(entries.filter((entry): entry is [string, RoundResult] => isRoundKey(entry[0]) && isRoundResult(entry[1])))
  } catch { return {} }
}

/** Keep the current round and its successor inside the moving window. */
export function MultiplayerRoundRail({ roomId, current, total, complete, nextOpponent, playerId, liveState, nextLabel, formatLabel = (label) => label }: Props) {
  const historyKey = `38-0:round-results:${roomId}:${playerId ?? 'spectator'}`
  const [history, setHistory] = useState(() => ({ key: historyKey, results: readResults(historyKey) }))
  const results = history.key === historyKey ? history.results : readResults(historyKey)
  const mine = playerId ? liveState?.fixtures.find((fixture) => fixture.homePlayerId === playerId || fixture.awayPlayerId === playerId) : null
  const home = mine?.homePlayerId === playerId
  const score = mine ? `${home ? mine.homeGoals : mine.awayGoals} × ${home ? mine.awayGoals : mine.homeGoals}${mine.penaltyHomeGoals != null && mine.penaltyAwayGoals != null ? ` (${home ? mine.penaltyHomeGoals : mine.penaltyAwayGoals}–${home ? mine.penaltyAwayGoals : mine.penaltyHomeGoals} ${L('pên.', 'pens', 'pen.')})` : ''}` : null
  const opponent = mine ? home ? mine.awayName : mine.homeName : null
  const liveRound = liveState?.roundNumber
  const liveLabel = liveState?.label
  useEffect(() => {
    if (liveRound === undefined) return
    const stored = readResults(historyKey)
    const next = { ...stored, [liveRound]: { ...(score && opponent ? { score, opponent } : {}), label: liveLabel } }
    setHistory({ key: historyKey, results: next })
    try { sessionStorage.setItem(historyKey, JSON.stringify(next)) } catch { /* Storage can be unavailable. */ }
  }, [historyKey, liveRound, liveLabel, score, opponent])
  const rail = useRef<HTMLOListElement>(null)
  const initialized = useRef(false)
  useEffect(() => { initialized.current = false }, [roomId])
  useEffect(() => {
    const element = rail.current
    if (!element) return
    const follow = () => {
      const target = element.children[Math.min(current, total - 1)] as HTMLElement | undefined
      if (!target) return
      const left = Math.max(0, target.offsetLeft + target.offsetWidth - element.clientWidth)
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      element.scrollTo?.({ left, behavior: initialized.current && !reduced ? 'smooth' : 'auto' })
      initialized.current = true
    }
    follow()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(follow)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [roomId, current, total])
  const move = (direction: number) => {
    const element = rail.current
    if (!element) return
    element.scrollBy({ left: direction * element.clientWidth, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }
  return <nav className="room-round-navigation" aria-label={L('Rodadas do campeonato', 'Tournament rounds', 'Jornadas del campeonato')}>
    <button type="button" onClick={() => move(-1)} aria-label={L('Rodadas anteriores', 'Previous rounds', 'Jornadas anteriores')}>←</button>
    <ol className="room-round-rail" ref={rail} tabIndex={0}>
      {Array.from({ length: Math.max(1, total) }, (_, index) => {
        const round = index + 1
        const active = round === current
        const record = results[round]
        const result = (round < current || (active && complete)) && record?.score ? record : null
        const label = active ? liveState?.label : round === current + 1 ? nextLabel : record?.label
        return <li key={round} aria-current={active ? 'step' : undefined} className={active ? 'is-current' : round < current ? 'is-past' : round === current + 1 ? 'is-next' : ''}>
          <span>{label ? formatLabel(label) : `${L('Rodada', 'Round', 'Jornada')} ${round}`}</span>
          <strong title={result ? `${result.score} · ${result.opponent}` : undefined}>{result ? result.score : round < current || (active && complete)
            ? L('Encerrada', 'Full time', 'Finalizada')
            : active ? L('Agora', 'Now', 'Ahora')
            : round === current + 1 ? nextOpponent || L('A seguir', 'Up next', 'A continuación') : '—'}</strong>
          {result && <small className="room-round-opponent" title={result.opponent}>{result.opponent}</small>}
        </li>
      })}
    </ol>
    <button type="button" onClick={() => move(1)} aria-label={L('Próximas rodadas', 'Later rounds', 'Próximas jornadas')}>→</button>
  </nav>
}
