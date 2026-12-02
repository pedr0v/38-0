// The European league rooms: Bundesliga, Serie A and Ligue 1, full round-robin leagues.
//
// - Only a Patrono creates one (multiplayer-room createRoom throws 'patron-required'); anyone joins.
//   The Copa Sudamericana rooms follow this rule too (PATRON_CUP_MULTIPLAYER_COMPETITIONS).
// - Each has a Passport page of its own, outside the x1.10 Passport bonus
//   (./multiplayerPassportBonus.ts), as the Copa Sudamericana. No competition counts on the page of
//   another: multiplayerPassportFamily below and its SQL mirror multiplayer_passport_family
//   (supabase/migrations/0210_league_room_passport_pages.sql) return the competition itself.
// - They are not part of the multiplayer daily rotation.
//
// The league rooms of the Americas (Liga MX, Argentina, MLS: ./multiplayerAmericasLeagues.ts) follow
// the same rules, and multiplayerCompetitionRequiresPatronToCreate below applies the first to both lists.
//
// Imports only the dependency-free list of the Americas: the client (src/multiplayer.ts,
// src/multiplayerPassport.ts) and the Edge Functions read this module.

import {
  isAmericasLeagueMultiplayerCompetition,
  type AmericasLeagueMultiplayerCompetition,
} from './multiplayerAmericasLeagues.ts'

export const EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS = ['bundesliga', 'seriea', 'ligue1'] as const

export type EuropeanLeagueMultiplayerCompetition = typeof EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS[number]

/** A league room that only a Patrono creates. */
export type LeagueRoomMultiplayerCompetition = EuropeanLeagueMultiplayerCompetition | AmericasLeagueMultiplayerCompetition

export function isEuropeanLeagueMultiplayerCompetition(value: unknown): value is EuropeanLeagueMultiplayerCompetition {
  return typeof value === 'string'
    && (EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS as readonly string[]).includes(value)
}

/** The cups only a Patrono hosts. */
export const PATRON_CUP_MULTIPLAYER_COMPETITIONS = ['sudamericana'] as const

/**
 * Only an active Patrono creates a room of this competition (the European and the Americas league
 * rooms and the Copa Sudamericana). A friend's invite still lets anyone in.
 */
export function multiplayerCompetitionRequiresPatronToCreate(competition: unknown): boolean {
  return isEuropeanLeagueMultiplayerCompetition(competition)
    || isAmericasLeagueMultiplayerCompetition(competition)
    || (typeof competition === 'string' && (PATRON_CUP_MULTIPLAYER_COMPETITIONS as readonly string[]).includes(competition))
}

/**
 * The Passport family (page) a result of this competition counts under: the competition itself.
 * Every room competition has a page of its own. mpScoring.seasonStanding reads it; the SQL mirror
 * is multiplayer_passport_family.
 */
export function multiplayerPassportFamily<T extends string>(competition: T): T {
  return competition
}
