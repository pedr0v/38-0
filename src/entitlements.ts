import { leagueIsLive } from './competitionLaunch'
import { activeEngineVersion } from './engineSchedule'
import type { League, Mode } from './engine/sim'
import {
  BR2026_READY,
  CHAMPIONS_PUBLIC_AT,
  LIB_PUBLIC_AT,
  LIB_READY,
  earlyAccessCanEnter,
  earlyAccessPhase,
  libCanEnter,
  libPhase,
  type LibPhase,
} from './libertadores'
import { serverClockOffsetMs } from './serverClock'

export type CompetitionAccessPhase = LibPhase

export interface CompetitionAccess {
  /** Launch state used by competition cards for SOON / MEMBER / NEW treatments. */
  phase: CompetitionAccessPhase
  /** The current user may select and start this competition. */
  canEnter: boolean
  /** Access in this phase requires an active membership, including for paid users. */
  requiresMembership: boolean
  /** A denied click should open the membership benefits screen. */
  shouldUpsell: boolean
  /** The card is unavailable rather than an interactive membership upsell. */
  disabled: boolean
  /** Public launch timestamp for timed releases; null for permanent or untimed gates. */
  publicAt: number | null
}

function accessFor(
  phase: CompetitionAccessPhase,
  paid: boolean,
  canEnter: boolean,
  publicAt: number | null,
): CompetitionAccess {
  const requiresMembership = phase === 'members'
  const shouldUpsell = requiresMembership && !paid
  return {
    phase,
    canEnter,
    requiresMembership,
    shouldUpsell,
    disabled: !canEnter && !shouldUpsell,
    publicAt,
  }
}

/**
 * The Libertadores is a member cup in solo play from this engine version on (owner's decision,
 * 19/11/2026): the version that updates its pool, live from the start of season 7
 * (2026-11-30 03:00 UTC, src/engineSchedule.ts). Until then everyone starts a campaign.
 *
 * Only the start of a new solo campaign asks: a saved campaign or a draft in progress goes on to
 * its end whoever plays it (App restores a save without asking competitionAccess), and the Daily
 * Challenge of the Libertadores stays open to everyone (dailyChallengeAccess below). The Arena and
 * the Weekend League are rooms with no creator; the server never asks for a membership there
 * (multiplayer-room createRoom).
 */
export const LIBERTADORES_MEMBER_CUP_ENGINE_VERSION = 8

/**
 * The Libertadores is a member cup in solo play at `now`, an instant on the server clock
 * (serverNow() in src/serverClock.ts).
 */
export function libertadoresIsMemberCup(now: number): boolean {
  return activeEngineVersion(now) >= LIBERTADORES_MEMBER_CUP_ENGINE_VERSION
}

/**
 * Resolve every competition entitlement in one place.
 *
 * The result deliberately separates an interactive member gate (`shouldUpsell`)
 * from an unreleased competition (`disabled`) so Home cards, Daily Challenge and
 * App's start-time re-check cannot drift into different rules.
 *
 * `now` is the instant asked about, on the clock of the device (`Date.now()`). Every timed rule
 * answers for it: the early-access windows and the launch of a competition.
 */
export function competitionAccess(
  league: League,
  mode: Mode,
  paid: boolean,
  now: number,
): CompetitionAccess {
  if ((league === 'brasileirao2026' || league === 'wc2026') && !BR2026_READY) {
    return accessFor('soon', paid, false, null)
  }

  // A competition before its date, or one this store binary does not declare
  // (src/competitionLaunch.ts): nobody enters, member or not. The Home lists no card of it
  // (src/soloCompetitions.ts); this is the start-time check of a link or a remembered choice.
  // The launch follows the server clock (src/engineSchedule.ts), so a device with a wrong clock opens
  // with everybody else: `now` moves by the same offset serverNow() applies to Date.now().
  const serverMoment = now + serverClockOffsetMs()
  if (!leagueIsLive(league, serverMoment)) {
    return accessFor('soon', paid, false, null)
  }

  // Both complete-season saves are membership benefits. Short standalone
  // competitions in the same Brazilian and English pools remain public.
  if (mode === 'season' && (league === 'brasileirao' || league === 'english')) {
    return accessFor('members', paid, paid, null)
  }

  // The Eurocopa and the Copa Sudamericana are member benefits in solo play.
  if (league === 'euro' || mode === 'euro' || league === 'sudamericana' || mode === 'sudamericana') {
    return accessFor('members', paid, paid, null)
  }

  if (league === 'libertadores' || mode === 'libertadores') {
    // A permanent member benefit, like the Eurocopa: no public date, so a link to the Libertadores
    // keeps the card selected with its lock (currentDeepLink in src/screens/Home.tsx).
    if (LIB_READY && libertadoresIsMemberCup(serverMoment)) return accessFor('members', paid, paid, null)
    const phase = LIB_READY ? libPhase(now) : 'soon'
    return accessFor(phase, paid, LIB_READY && libCanEnter(now, paid), LIB_PUBLIC_AT)
  }

  if (league === 'champions' || mode === 'champions') {
    const phase = earlyAccessPhase(CHAMPIONS_PUBLIC_AT, now)
    return accessFor(
      phase,
      paid,
      earlyAccessCanEnter(CHAMPIONS_PUBLIC_AT, now, paid),
      CHAMPIONS_PUBLIC_AT,
    )
  }

  return accessFor('public', paid, true, null)
}

/**
 * Daily Challenge is a free preview of released member competitions. Genuine
 * release gates and the full-Season membership benefit remain authoritative.
 */
export function dailyChallengeAccess(
  league: League,
  mode: Mode,
  paid: boolean,
  now: number,
): CompetitionAccess {
  const access = competitionAccess(league, mode, paid, now)
  if (!access.requiresMembership) return access
  // The Daily is a free preview of released member competitions, but a full Season is the
  // membership benefit itself — a Season daily stays gated and shows the upsell.
  if (mode === 'season') return access
  return accessFor('public', paid, true, access.publicAt)
}

/**
 * The Daily Challenge attempts one player gets for each slot and day. A member gets a second
 * attempt. The server quota stays the authority; the Home and the menu only read this number.
 */
export function dailyChallengeAttemptLimit(paid: boolean): number {
  return paid ? 2 : 1
}

/** The shared boolean guard for selection, Daily Challenge and final kickoff. */
export function canEnterCompetition(
  league: League,
  mode: Mode,
  paid: boolean,
  now: number,
): boolean {
  return competitionAccess(league, mode, paid, now).canEnter
}
