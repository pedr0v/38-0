// The guest lobby of /multi (onboarding, phase 3): a visitor sees the lobby, and any action that
// takes a seat asks for an account first (MultiplayerSeatSheet). When the visitor asked to sit in
// a given room, its code waits here while they sign in. App remounts the Multiplayer screen with
// the new account (key = userId), and the signed-in screen joins that room once.
//
// sessionStorage keeps it in this tab only, and the code is dropped after 30 minutes: a sign-in
// much later is not the answer to that sheet.

import { normalizeRoomCode } from './multiplayer'

export const SEAT_AFTER_SIGNIN_KEY = '38-0:multi:seat-after-signin:v1'
export const SEAT_AFTER_SIGNIN_TTL_MS = 30 * 60_000

/** How the visitor reached the room: the join source of the join that follows the sign-in. */
export type SeatAfterSignInSource = 'invite_link' | 'manual_code' | 'public_list'

export interface SeatAfterSignIn {
  code: string
  source?: SeatAfterSignInSource
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

/** Keeps the room the visitor asked to sit in, for the join after the sign-in. */
export function rememberSeatAfterSignIn(code: string, source?: SeatAfterSignInSource, now = Date.now()): void {
  const clean = normalizeRoomCode(code)
  const store = storage()
  if (!clean || !store) return
  try {
    store.setItem(SEAT_AFTER_SIGNIN_KEY, JSON.stringify({ code: clean, source, at: now }))
  } catch { /* storage full or blocked: the visitor joins by hand after the sign-in */ }
}

export function forgetSeatAfterSignIn(): void {
  try {
    storage()?.removeItem(SEAT_AFTER_SIGNIN_KEY)
  } catch { /* ignore */ }
}

/** Reads the kept room once: the entry is removed, fresh or not. Null when none is younger than 30 minutes. */
export function takeSeatAfterSignIn(now = Date.now()): SeatAfterSignIn | null {
  const store = storage()
  if (!store) return null
  let raw: string | null
  try {
    raw = store.getItem(SEAT_AFTER_SIGNIN_KEY)
  } catch {
    return null
  }
  if (raw == null) return null
  forgetSeatAfterSignIn()
  try {
    const value = JSON.parse(raw) as { code?: unknown; source?: unknown; at?: unknown }
    const code = typeof value.code === 'string' ? normalizeRoomCode(value.code) : ''
    const at = typeof value.at === 'number' ? value.at : NaN
    if (!code || !Number.isFinite(at) || now - at > SEAT_AFTER_SIGNIN_TTL_MS || at - now > 60_000) return null
    const source = value.source === 'invite_link' || value.source === 'manual_code' || value.source === 'public_list' ? value.source : undefined
    return source ? { code, source } : { code }
  } catch {
    return null
  }
}
