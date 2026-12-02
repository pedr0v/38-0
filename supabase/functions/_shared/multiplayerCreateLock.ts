// Room competitions that only a higher tier creates for a while: the launch rule of a season.
//
// A competition that arrives with a season has its rooms created by the Patronos alone during that
// season. From the next season on, the creation follows the normal rule again: free, or the member
// list of multiplayer-room createRoom (multiplayerCompetitionRequiresMemberToCreate on the client).
// Only the creation is locked. Anyone takes a seat with an invite or from the public list, and the
// queue rooms (the daily Arena, the Weekend League) have no creator: they stay open to everyone
// whatever competition they play.
//
// MULTIPLAYER_CREATE_LOCKS below is the whole rule, for the server (multiplayer-room createRoom,
// which answers 'patron-required' or 'member-required') and for the client (the lock of the lobby,
// src/multiplayerCreateLock.ts). To lock a competition, add a row; to move its release, change its
// `until`. An empty table locks nothing.
//
// The dates are the starts of the multiplayer seasons, read from the season calendar the
// settlement uses (seasonWindowAt in ./mpScoring/index.ts, the mirror of
// public.multiplayer_season_window_at): a row follows the calendar if the calendar moves.
//
// multiplayerCompetitionRequiresPatronToCreate (./multiplayerEuropeanLeagues.ts) is only the list
// of the competitions that arrived in season 7, with no date. Ask multiplayerCreateLockAt whether a
// room is locked now, never that function.
//
// The client and the Edge Functions read this module.

import { seasonWindowAt, toMicros } from './mpScoring/index.ts'
import { AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS } from './multiplayerAmericasLeagues.ts'
import { EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS, PATRON_CUP_MULTIPLAYER_COMPETITIONS } from './multiplayerEuropeanLeagues.ts'

/** A tier of the membership, lowest first. A Patrono is always a member too. */
export type MultiplayerCreateTier = 'member' | 'patron'

export interface MultiplayerCreateLock {
  /** The room competition (multiplayer_rooms.competition). */
  competition: string
  /** The lowest tier that creates a room of the competition while the lock lasts. */
  minTier: MultiplayerCreateTier
  /** Epoch ms. The lock starts at this moment; null: it is on from the first room of the competition. */
  from: number | null
  /** Epoch ms. From this moment on the creation follows the normal rule; null: the lock has no end. */
  until: number | null
}

/** What the lock asks of the account that creates the room. */
export interface MultiplayerCreateAccount {
  isMember: boolean
  isPatron: boolean
}

export type MultiplayerCreateLockError = 'member-required' | 'patron-required'

// A calendar has far fewer seasons than this; the walk below never runs away.
const MAX_SEASON_WALK = 400

/**
 * The start of multiplayer season `seasonNumber`, in epoch ms, from the season calendar. It walks
 * the windows from season 1, so a season whose length changes moves every later start with it.
 * Null when the calendar has no such season.
 */
export function multiplayerSeasonStartMs(seasonNumber: number): number | null {
  if (!Number.isInteger(seasonNumber) || seasonNumber < 1) return null
  let window = seasonWindowAt(null)
  for (let step = 0; step < MAX_SEASON_WALK && window.seasonNumber < seasonNumber; step++) {
    window = seasonWindowAt(window.seasonEnd)
  }
  return window.seasonNumber === seasonNumber ? Number(toMicros(window.seasonStart) / 1000n) : null
}

// Season 8 starts on 2026-12-21 03:00 UTC (0h of Monday in Brasília).
// tests/multiplayer-create-lock.test.ts pins it to the calendar.
const SEASON_8_STARTS_AT = multiplayerSeasonStartMs(8)

export const MULTIPLAYER_CREATE_LOCKS: readonly MultiplayerCreateLock[] = [
  // The competitions that arrive with season 7: the European and the Americas league rooms and the
  // Copa Sudamericana. A Patrono creates their rooms until season 8 starts. They have no room
  // before season 7 (_shared/competitionLaunch.ts), so the lock has no start of its own.
  ...[
    ...EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS,
    ...AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS,
    ...PATRON_CUP_MULTIPLAYER_COMPETITIONS,
  ].map((competition): MultiplayerCreateLock => ({ competition, minTier: 'patron', from: null, until: SEASON_8_STARTS_AT })),
  // The Libertadores has no row. Its pool was updated in season 7 (the Argentine champions join
  // it), but it did not arrive with the season: a member creates its rooms in season 7 as before
  // and after it, by the member list of createRoom. A free account still does not create one.
]

function lockIsOnAt(lock: MultiplayerCreateLock, now: number): boolean {
  if (lock.from !== null && !(now >= lock.from)) return false
  return lock.until === null || now < lock.until
}

/**
 * The lock on the creation of a room of this competition at `now` (epoch ms), or null when the
 * creation follows the normal rule. When more than one row is on, the highest tier holds.
 */
export function multiplayerCreateLockAt(
  competition: unknown,
  now: number,
  locks: readonly MultiplayerCreateLock[] = MULTIPLAYER_CREATE_LOCKS,
): MultiplayerCreateLock | null {
  if (typeof competition !== 'string') return null
  let held: MultiplayerCreateLock | null = null
  for (const lock of locks) {
    if (lock.competition !== competition || !lockIsOnAt(lock, now)) continue
    if (!held || (lock.minTier === 'patron' && held.minTier !== 'patron')) held = lock
  }
  return held
}

/** The error of an account below the tier of the lock; null when the account creates the room. */
export function multiplayerCreateLockError(
  lock: MultiplayerCreateLock | null,
  account: MultiplayerCreateAccount,
): MultiplayerCreateLockError | null {
  if (!lock) return null
  // Patrono never stands without an active membership (membershipOf in ./membership.ts).
  if (lock.minTier === 'patron') return account.isMember && account.isPatron ? null : 'patron-required'
  return account.isMember ? null : 'member-required'
}

/** The competitions whose creation is locked at `now`, in the order of the table, each one once. */
export function multiplayerCreateLockedCompetitions(
  now: number,
  minTier: MultiplayerCreateTier,
  locks: readonly MultiplayerCreateLock[] = MULTIPLAYER_CREATE_LOCKS,
): string[] {
  const competitions: string[] = []
  for (const lock of locks) {
    if (competitions.includes(lock.competition)) continue
    if (multiplayerCreateLockAt(lock.competition, now, locks)?.minTier === minTier) competitions.push(lock.competition)
  }
  return competitions
}

/** The next moment after `now` at which a lock starts or ends (epoch ms); null when none is left. */
export function nextMultiplayerCreateLockChange(
  now: number,
  locks: readonly MultiplayerCreateLock[] = MULTIPLAYER_CREATE_LOCKS,
): number | null {
  let next: number | null = null
  for (const lock of locks) {
    for (const moment of [lock.from, lock.until]) {
      if (moment !== null && moment > now && (next === null || moment < next)) next = moment
    }
  }
  return next
}
