// The lock of the lobby on the creation of a room: which tier creates a room of a competition now.
// The table and the rule live in supabase/functions/_shared/multiplayerCreateLock.ts, shared with
// the server, which decides (multiplayer-room createRoom). The clock is the server clock
// (serverClock.ts), so a device with a wrong clock shows the lock everybody else sees.
//
// A screen that must change at the moment a lock starts or ends calls useMultiplayerCreateLocks.

import { useSyncExternalStore } from 'react'
import {
  multiplayerCreateLockAt,
  multiplayerCreateLockedCompetitions,
  nextMultiplayerCreateLockChange,
  type MultiplayerCreateTier,
} from '../supabase/functions/_shared/multiplayerCreateLock'
import { multiplayerCompetitionRequiresMemberToCreate, type MultiplayerCompetition } from './multiplayer'
import { serverNow } from './serverClock'

let nowForTests: number | null = null

// The moment the lock reads: the server clock.
const lockNow = (): number => nowForTests ?? serverNow()

/**
 * Tests fix the moment the lock reads, so that a screen test does not change its answer when a
 * season starts (tests/season7.ts setCreateLockClock). Null gives the server clock back.
 */
export function setMultiplayerCreateLockNowForTests(now: number | null): void {
  nowForTests = now
}

/** The tier that alone creates a room of this competition now; null when no lock is on. */
export function multiplayerCreateLockTier(competition: MultiplayerCompetition, now: number = lockNow()): MultiplayerCreateTier | null {
  return multiplayerCreateLockAt(competition, now)?.minTier ?? null
}

/** Who asks to create the room: an active membership, and an active Patrono (always a member too). */
export interface MultiplayerCreateViewer {
  paid: boolean
  patron: boolean
}

/**
 * The tier this account lacks to create a room of the competition now; null when it creates the
 * room. The launch lock comes first: while only a Patrono creates the room, a membership does not
 * create it. Otherwise the member list holds (multiplayerCompetitionRequiresMemberToCreate). The
 * lobby locks its create button by this answer, and the server decides (multiplayer-room createRoom).
 */
export function multiplayerCreateMissingTier(
  competition: MultiplayerCompetition,
  viewer: MultiplayerCreateViewer,
  now: number = lockNow(),
): MultiplayerCreateTier | null {
  const lockTier = multiplayerCreateLockTier(competition, now)
  if (lockTier === 'patron' && !viewer.patron) return 'patron'
  if ((lockTier === 'member' || multiplayerCompetitionRequiresMemberToCreate(competition)) && !viewer.paid) return 'member'
  return null
}

/**
 * The mark of a competition on a chip of the Home, which sends a locked choice to an offer. It is
 * the tier a free player lacks. A member has no mark there, even while only a Patrono creates the
 * room: the member goes to the lobby, which shows that lock on its create button. A page of the
 * Passport marks what the account itself lacks (passportPagePerk, by multiplayerCreateMissingTier).
 */
export function multiplayerCreatePerkTier(
  competition: MultiplayerCompetition,
  paid: boolean,
  now: number = lockNow(),
): MultiplayerCreateTier | null {
  return paid ? null : multiplayerCreateMissingTier(competition, { paid: false, patron: false }, now)
}

/** The competitions whose rooms only a Patrono creates now, in the order of the table. */
export function patronLockedMultiplayerCompetitions(now: number = lockNow()): MultiplayerCompetition[] {
  return multiplayerCreateLockedCompetitions(now, 'patron') as MultiplayerCompetition[]
}

// setTimeout takes at most 2^31 - 1 ms (about 24.8 days).
const MAX_TIMER_MS = 2_147_483_647

function subscribe(listener: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  // Wake up at the next start or end of a lock, then look for the one after it.
  const arm = () => {
    const now = lockNow()
    const next = nextMultiplayerCreateLockChange(now)
    if (next === null) return
    timer = setTimeout(() => {
      timer = null
      listener()
      arm()
    }, Math.min(next - now + 250, MAX_TIMER_MS))
  }
  arm()
  return () => {
    if (timer) clearTimeout(timer)
  }
}

// The next change identifies the state: it moves exactly when a lock starts or ends.
const snapshot = (): number => nextMultiplayerCreateLockChange(lockNow()) ?? 0

/**
 * Re-renders the component at the moment a lock starts or ends. The value only identifies the
 * state; ask multiplayerCreateLockTier for a competition.
 */
export function useMultiplayerCreateLocks(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
