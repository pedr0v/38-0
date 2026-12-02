// Whether this client offers "Jogar agora" (the single multiplayer queue) now.
//
// The server says so. Every multiplayer-room answer of a server that has the queue carries
// `quickPlayStartsAt`, the moment the queue opens (the start of season 7, read from the database:
// supabase/functions/_shared/multiplayerQuickPlayLaunch.ts). The client offers the queue only when
// the last answer carried the field and the moment has passed, on the server clock. So:
//
// - a server without the queue (an older deploy, a rollback) says nothing and nothing is offered,
//   whatever the order the front end and the function go out in;
// - before the moment nothing is offered, and at the moment the open screen changes by itself.
//
// The last answer is kept on the device, so the Home and its first-paint shells (index.html reads
// the same key) draw the right button before the first request of a visit. An answer without the
// field clears it.
//
// No imports besides the clock: the Home chunk reads this file.

import { useSyncExternalStore } from 'react'
import { serverNow } from './serverClock'

/** localStorage: `{ "startsAt": <ms> }`. The boot script of index.html reads it too. */
export const QUICK_PLAY_LAUNCH_KEY = '38-0:quick-play:v1'

// setTimeout takes at most 2^31 - 1 ms (about 24.8 days).
const MAX_TIMER_MS = 2_147_483_647

let startsAtMs: number | null | undefined
const listeners = new Set<() => void>()

function storedStartsAtMs(): number | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(QUICK_PLAY_LAUNCH_KEY) ?? 'null')
    const startsAt = value && typeof value === 'object' ? (value as { startsAt?: unknown }).startsAt : null
    return typeof startsAt === 'number' && Number.isFinite(startsAt) ? startsAt : null
  } catch {
    return null
  }
}

function announcedStartsAtMs(): number | null {
  if (startsAtMs === undefined) startsAtMs = storedStartsAtMs()
  return startsAtMs
}

/**
 * Records what a multiplayer-room answer said about the queue: its `quickPlayStartsAt`, or nothing
 * (a server without the queue), which takes the offer away. Call it only with a real answer of the
 * function, never after a network failure.
 */
export function noteServerQuickPlay(startsAt: unknown): void {
  const ms = typeof startsAt === 'string' ? Date.parse(startsAt) : Number.NaN
  const next = Number.isFinite(ms) ? ms : null
  if (next === announcedStartsAtMs()) return
  startsAtMs = next
  try {
    if (next === null) localStorage.removeItem(QUICK_PLAY_LAUNCH_KEY)
    else localStorage.setItem(QUICK_PLAY_LAUNCH_KEY, JSON.stringify({ startsAt: next }))
  } catch {
    // Storage is a convenience for the next visit; the session keeps the answer in memory.
  }
  for (const listener of [...listeners]) listener()
}

/** The server has the queue and it is open. */
export function quickPlayIsLive(now: number = serverNow()): boolean {
  const startsAt = announcedStartsAtMs()
  return startsAt !== null && now >= startsAt
}

function subscribe(listener: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  // Wake up when the queue opens. An answer can move the moment, so each change arms it again.
  const arm = () => {
    if (timer) clearTimeout(timer)
    timer = null
    const startsAt = announcedStartsAtMs()
    const wait = startsAt === null ? 0 : startsAt - serverNow()
    if (wait <= 0) return
    timer = setTimeout(() => {
      timer = null
      listener()
      arm()
    }, Math.min(wait + 250, MAX_TIMER_MS))
  }
  const changed = () => {
    arm()
    listener()
  }
  listeners.add(changed)
  arm()
  return () => {
    listeners.delete(changed)
    if (timer) clearTimeout(timer)
  }
}

const snapshot = (): boolean => quickPlayIsLive()

/** quickPlayIsLive, re-rendering the component when an answer changes it and when the queue opens. */
export function useQuickPlayLive(): boolean {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** Forgets the answer in memory, so the next read comes from storage (or from nothing). */
export function resetQuickPlayLaunchForTests(): void {
  startsAtMs = undefined
}
