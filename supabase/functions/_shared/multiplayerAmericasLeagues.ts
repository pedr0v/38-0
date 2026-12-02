// The league rooms of the Americas: Liga MX, the Argentine league and MLS. Each plays the league phase
// and knockout of its league row (src/engine/leagues.ts `regularPhase`), the 'knockout2002' mode.
//
// - Only a Patrono creates one, as the European league rooms; anyone joins by invite.
// - Each has a Passport page of its own, outside the x1.10 Passport bonus
//   (./multiplayerPassportBonus.ts), as the European league rooms and the Copa Sudamericana.
// - They are not part of the multiplayer daily rotation nor of the Weekend League.
//
// The rule that reads this list (multiplayerCompetitionRequiresPatronToCreate) lives in
// ./multiplayerEuropeanLeagues.ts, next to the European list.
//
// No imports: the client and the Edge Functions read this module.

export const AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS = ['ligamx', 'argentina', 'mls'] as const

export type AmericasLeagueMultiplayerCompetition = typeof AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS[number]

export function isAmericasLeagueMultiplayerCompetition(value: unknown): value is AmericasLeagueMultiplayerCompetition {
  return typeof value === 'string'
    && (AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS as readonly string[]).includes(value)
}
