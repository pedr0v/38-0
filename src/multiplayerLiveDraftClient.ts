// Browser client of the Weekend League live draft. The rules and the view shape live in
// src/multiplayerLiveDraft.ts; the server applies them in the multiplayer-room edge function.
//
// The client polls live_draft_state while the tab is visible. It also polls once just after the
// end of the current phase, so the next phase shows without a long wait. live_draft_act never
// retries (canRetryAction in src/multiplayerClient.ts): a claim that the server already applied
// must not be sent again.
//
// A poll that times out (stuckMs) is asked again at once, one time. If the next one times out too,
// the polls go back to the error interval, like after any other failure. Asking again is safe:
// live_draft_state can advance the draft, but the server writes with a version check and commits
// the XIs once.
//
// Rules 2 (view.rules = 2): the human builds a ranked list. The hook keeps the list in memory while
// a change is unsent or in flight, and it sends the full list (squadIndexes). It never runs two
// sends at once. When nothing is pending, the list of the server view wins.
import { useCallback, useEffect, useRef, useState } from 'react'
import { LIVE_DRAFT_LIST_MAX, liveDraftListMax, type LiveDraftActResult, type LiveDraftView } from './multiplayerLiveDraft'
import { multiplayerRequest } from './multiplayerClient'
import { serverNow } from './serverClock'

export type LiveDraftClientView = LiveDraftView & { version: number }

export const LIVE_DRAFT_POLLING = {
  baseMs: 1_500,
  jitterMs: 400,
  // A spectator never acts, so it polls less often. Every poll is one edge call.
  spectatorMs: 4_000,
  spectatorJitterMs: 1_000,
  // Poll this long after phaseEndsAt, so the server sees the phase as over.
  phaseEndMs: 150,
  // Spreads the phase-end polls of every viewer, so they do not reach the server in the same instant.
  phaseEndJitterMs: 300,
  errorMs: 3_000,
  // One poll runs at a time in a phase of 15 to 20 s, so a stuck one must not hold the board for the
  // default limit. The polls after a timeout do get the default limit: with a server that always
  // takes longer than this, a short limit on every poll would drop every answer.
  stuckMs: 5_000,
} as const

export interface LiveDraftSeat {
  code: string
  playerId?: string | null
  playerToken?: string | null
}

export interface LiveDraftResponse {
  ok: boolean
  error?: string
  view: LiveDraftClientView | null
  roomStatus: string | null
  result: LiveDraftActResult | null
}

function seatPayload(seat: LiveDraftSeat): { playerId?: string; playerToken?: string } {
  return seat.playerId && seat.playerToken ? { playerId: seat.playerId, playerToken: seat.playerToken } : {}
}

function liveDraftResponse(res: Awaited<ReturnType<typeof multiplayerRequest>>): LiveDraftResponse {
  return {
    ok: res.ok === true && !!res.liveDraft,
    error: res.ok === true && !res.liveDraft ? 'live-draft-missing' : res.error,
    view: res.liveDraft ?? null,
    roomStatus: typeof res.roomStatus === 'string' ? res.roomStatus : null,
    result: res.result ?? null,
  }
}

export async function fetchLiveDraftState(seat: LiveDraftSeat, version?: number, timeoutMs?: number): Promise<LiveDraftResponse> {
  const res = await multiplayerRequest('live_draft_state', {
    code: seat.code,
    ...seatPayload(seat),
    ...(version != null ? { version } : {}),
  }, timeoutMs)
  return liveDraftResponse(res)
}

export async function sendLiveDraftAct(seat: LiveDraftSeat, round: number, squadIndex: number): Promise<LiveDraftResponse> {
  const res = await multiplayerRequest('live_draft_act', {
    code: seat.code,
    ...seatPayload(seat),
    round,
    squadIndex,
  })
  return liveDraftResponse(res)
}

export async function sendLiveDraftList(seat: LiveDraftSeat, round: number, squadIndexes: number[]): Promise<LiveDraftResponse> {
  const res = await multiplayerRequest('live_draft_act', {
    code: seat.code,
    ...seatPayload(seat),
    round,
    squadIndexes,
  })
  return liveDraftResponse(res)
}

// The ranked list the server holds for me. A server without rules 2 sends no list: use the choice.
export function liveDraftServerList(view: LiveDraftView | null): number[] {
  const me = view?.me
  if (!me) return []
  if (Array.isArray(me.list)) return me.list
  return me.choice == null ? [] : [me.choice]
}

// The list after a tap on a squad player: add at the end, or remove it and move the later ones up.
export function toggleLiveDraftList(
  list: readonly number[],
  squadIndex: number,
  max: number = LIVE_DRAFT_LIST_MAX,
): { list: number[]; outcome: 'added' | 'removed' | 'full' } {
  if (list.includes(squadIndex)) return { list: list.filter((entry) => entry !== squadIndex), outcome: 'removed' }
  if (list.length >= max) return { list: [...list], outcome: 'full' }
  return { list: [...list, squadIndex], outcome: 'added' }
}

// A newer stored version always wins. With the same version, the later server time wins, because
// the phase is a function of the server clock.
export function newerLiveDraftView(current: LiveDraftClientView | null, next: LiveDraftClientView): boolean {
  if (!current) return true
  if (next.version !== current.version) return next.version > current.version
  return next.serverNow >= current.serverNow
}

// The delay before the next live_draft_state poll.
export function liveDraftPollDelayMs(
  view: LiveDraftClientView | null,
  now: number,
  failed: boolean,
  random = Math.random,
  spectator = false,
): number {
  const jitter = Math.floor(random() * (spectator ? LIVE_DRAFT_POLLING.spectatorJitterMs : LIVE_DRAFT_POLLING.jitterMs))
  if (failed) return LIVE_DRAFT_POLLING.errorMs + jitter
  const base = (spectator ? LIVE_DRAFT_POLLING.spectatorMs : LIVE_DRAFT_POLLING.baseMs) + jitter
  if (view?.phaseEndsAt == null) return base
  const untilPhaseEnd = view.phaseEndsAt + LIVE_DRAFT_POLLING.phaseEndMs + Math.floor(random() * LIVE_DRAFT_POLLING.phaseEndJitterMs) - now
  return untilPhaseEnd > 0 && untilPhaseEnd < base ? untilPhaseEnd : base
}

// "m:ss", rounded up. The room screen and the live draft show their countdowns with it.
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const min = Math.floor(total / 60)
  const sec = total % 60
  return `${min}:${String(sec).padStart(2, '0')}`
}

export interface LiveDraftLastResult {
  result: LiveDraftActResult
  round: number
  squadIndex: number // rules 2: the first entry of the list sent, or -1 for an empty list
}

// Rules 2: my list while a change is unsent or in flight.
interface LocalList {
  round: number
  list: number[]
}

export interface UseLiveDraft {
  view: LiveDraftClientView | null
  roomStatus: string | null
  act: (squadIndex: number) => Promise<LiveDraftActResult | null>
  pending: number | null // squad index of the act in flight
  lastResult: LiveDraftLastResult | null
  error: string | null
  // Rules 2: my ranked list now (the local list while a change is pending, else the server list).
  list: number[]
  // Rules 2: true while a change is unsent or in flight.
  listSaving: boolean
  // Rules 2: taps a squad player in the choose phase. null when the tap does nothing.
  toggleListPlayer: (squadIndex: number) => 'added' | 'removed' | 'full' | null
}

export function useLiveDraft({ code, playerId, playerToken, enabled }: LiveDraftSeat & { enabled: boolean }): UseLiveDraft {
  const [view, setView] = useState<LiveDraftClientView | null>(null)
  const [roomStatus, setRoomStatus] = useState<string | null>(null)
  const [pending, setPending] = useState<number | null>(null)
  const [lastResult, setLastResult] = useState<LiveDraftLastResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const viewRef = useRef<LiveDraftClientView | null>(null)
  const pendingRef = useRef(false)
  const [local, setLocal] = useState<LocalList | null>(null)
  const localRef = useRef<LocalList | null>(null)
  const sendingListRef = useRef(false)
  const seatKey = `${code}:${playerId ?? ''}:${playerToken ?? ''}`

  const accept = useCallback((res: LiveDraftResponse): void => {
    if (res.roomStatus) setRoomStatus(res.roomStatus)
    if (!res.ok || !res.view) {
      setError(res.error ?? 'live-draft-failed')
      return
    }
    setError(null)
    if (!newerLiveDraftView(viewRef.current, res.view)) return
    viewRef.current = res.view
    setView(res.view)
  }, [])

  // A new seat or room starts from an empty view.
  useEffect(() => {
    viewRef.current = null
    setView(null)
    setRoomStatus(null)
    setLastResult(null)
    setError(null)
    localRef.current = null
    setLocal(null)
  }, [seatKey])

  useEffect(() => {
    if (!enabled || !code) return
    let cancelled = false
    let inFlight = false
    let timeoutsInARow = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const seat = { code, playerId, playerToken }
    const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
    const clear = () => {
      if (timer) clearTimeout(timer)
      timer = null
    }
    const schedule = (failed: boolean) => {
      clear()
      if (cancelled || hidden()) return
      const delay = timeoutsInARow === 1
        ? 0
        : liveDraftPollDelayMs(viewRef.current, serverNow(), failed, Math.random, !playerId || !playerToken)
      timer = setTimeout(() => { void poll() }, delay)
    }
    const poll = async () => {
      if (cancelled || inFlight) return
      clear()
      inFlight = true
      let failed: boolean
      let status: string | null = null
      try {
        const res = await fetchLiveDraftState(seat, viewRef.current?.version, timeoutsInARow === 0 ? LIVE_DRAFT_POLLING.stuckMs : undefined)
        if (cancelled) return
        failed = !res.ok
        timeoutsInARow = res.error === 'request-timeout' ? timeoutsInARow + 1 : 0
        status = res.roomStatus
        accept(res)
      } catch (caught) {
        if (cancelled) return
        failed = true
        timeoutsInARow = 0
        setError(caught instanceof Error ? caught.message : 'live-draft-failed')
      } finally {
        inFlight = false
      }
      // The server committed every XI and the room left the draft. The room snapshot takes over.
      if (status && status !== 'drafting') return
      schedule(failed)
    }
    const resume = () => {
      if (!hidden()) void poll()
    }
    void poll()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    return () => {
      cancelled = true
      clear()
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume)
    }
  }, [enabled, code, playerId, playerToken, accept])

  const act = useCallback(async (squadIndex: number): Promise<LiveDraftActResult | null> => {
    const current = viewRef.current
    if (!current || !playerId || !playerToken || pendingRef.current) return null
    pendingRef.current = true
    setPending(squadIndex)
    try {
      const res = await sendLiveDraftAct({ code, playerId, playerToken }, current.round, squadIndex)
      accept(res)
      if (res.result) setLastResult({ result: res.result, round: current.round, squadIndex })
      return res.result
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'live-draft-failed')
      return null
    } finally {
      pendingRef.current = false
      setPending(null)
    }
  }, [code, playerId, playerToken, accept])

  // Rules 2: one loop sends the list. A tap during a send only changes the local list. When the
  // send returns and the local list changed, the loop sends the newest list.
  const flushList = useCallback(async (): Promise<void> => {
    if (sendingListRef.current || !playerId || !playerToken) return
    sendingListRef.current = true
    try {
      for (;;) {
        const mine = localRef.current
        const current = viewRef.current
        if (!mine || !current || current.round !== mine.round || current.phase !== 'choose') break
        let ok = false
        try {
          const res = await sendLiveDraftList({ code, playerId, playerToken }, mine.round, mine.list)
          accept(res)
          if (res.result) setLastResult({ result: res.result, round: mine.round, squadIndex: mine.list[0] ?? -1 })
          // Only a saved list stays. Any other answer gives the list back to the server view.
          ok = res.ok && res.result === 'chosen'
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : 'live-draft-failed')
        }
        if (!ok || localRef.current === mine) break
      }
    } finally {
      sendingListRef.current = false
      localRef.current = null
      setLocal(null)
    }
  }, [code, playerId, playerToken, accept])

  const toggleListPlayer = useCallback((squadIndex: number): 'added' | 'removed' | 'full' | null => {
    const current = viewRef.current
    // Rules 2 and 3 rank a list in the choose phase. Rules 3 race with one claim (act).
    if (!current || (current.rules !== 2 && current.rules !== 3) || !current.me || current.me.pick || current.phase !== 'choose') return null
    if (!playerId || !playerToken) return null
    // The clock is over: the server settles with the last saved list and rejects a new one.
    if (current.phaseEndsAt !== null && serverNow() >= current.phaseEndsAt) return null
    const held = localRef.current
    const base = held && held.round === current.round ? held.list : liveDraftServerList(current)
    if (!base.includes(squadIndex) && !current.me.eligible.includes(squadIndex)) return null
    const next = toggleLiveDraftList(base, squadIndex, liveDraftListMax(current.rules))
    if (next.outcome === 'full') return 'full'
    const mine = { round: current.round, list: next.list }
    localRef.current = mine
    setLocal(mine)
    void flushList()
    return next.outcome
  }, [playerId, playerToken, flushList])

  const showLocal = !!local && !!view && local.round === view.round && view.phase === 'choose'
  const list = showLocal ? local.list : liveDraftServerList(view)

  return { view, roomStatus, act, pending, lastResult, error, list, listSaving: showLocal, toggleListPlayer }
}
