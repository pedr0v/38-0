// The Passport pages that have stamps and points but stay out of the x1.10 Passport bonus: the
// Weekend League and every competition added from season 7 on (the Copa Sudamericana and the six
// league rooms). The bonus still asks for the twelve older pages, so a new page never takes it away
// from a player who has them all.
//
// An explicit list, on purpose: it is not the list of the rooms only a Patrono creates. That rule
// can be lifted while these pages stay out of the bonus.
//
// One list for the three readers: mpScoring.seasonStanding (the server), src/multiplayerPassport.ts
// (the client) and, in the same order, the `family not in (...)` of
// multiplayer_season_portfolio_rows_for_users (supabase/migrations/0210_league_room_passport_pages.sql;
// tests/ranking-explainer-passport.test.tsx compares them).
//
// No imports: the client and the Edge Functions read this module.

export const PASSPORT_BONUS_EXCLUDED_FAMILIES = [
  'weekend',
  'sudamericana',
  'bundesliga',
  'seriea',
  'ligue1',
  'ligamx',
  'argentina',
  'mls',
] as const

export type PassportBonusExcludedFamily = typeof PASSPORT_BONUS_EXCLUDED_FAMILIES[number]

/** The page has stamps but does not count toward the x1.10 Passport bonus. */
export function isPassportBonusExcludedFamily(family: unknown): family is PassportBonusExcludedFamily {
  return typeof family === 'string' && (PASSPORT_BONUS_EXCLUDED_FAMILIES as readonly string[]).includes(family)
}
