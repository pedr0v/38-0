// The Passport miles (Programa de Milhas), from multiplayer season 7 on: the numbers of the rule,
// the levels and the bonus of each level.
//
// The rule itself (which room gives what) is computed on the server:
// public.multiplayer_pass_rows_for_users (supabase/migrations/0225_passport_miles.sql) and its
// port passStanding in ./mpScoring/index.ts. This module holds what both of them and the screens
// read: PASS_RULES mirrors public.multiplayer_pass_rules(), passLevel / passLevelMiles / passBonus
// mirror multiplayer_pass_level / multiplayer_pass_level_miles / multiplayer_pass_bonus, and
// PASS_REQUIRED_FAMILIES mirrors multiplayer_pass_required_families. db:verify generates the
// golden fixtures from the SQL and tests/mp-scoring.test.ts compares the port with them, so a
// number changed on one side only fails there.
//
// The screens take the numbers from multiplayer_pass_status() (its `rules` object) and fall back to
// these, so a rule change on the server reaches a bundle that was built before it.
//
// No imports: the client and the Edge Functions read this module.

/** public.multiplayer_pass_rules(), field by field. */
export const PASS_RULES = {
  /** A valid room (verified, 4+ humans). */
  roomMiles: 10,
  /** Added to the first valid room of a Sao Paulo day. */
  dayMiles: 10,
  /** Added to the first valid room of the season in a competition. */
  competitionMiles: 40,
  /** Added to a room that brings a new stamp to a competition already played. */
  styleMiles: 10,
  /** Added once, to the room that brings the last required competition ("Passaporte completo"). */
  completeMiles: 150,
  /** Miles in one week of the season that pay the week bonus. */
  weekGoal: 100,
  /** Added once per week of the season, when the week reaches the goal. */
  weekBonus: 50,
  /** A room with 2 or 3 humans. */
  smallRoomMiles: 3,
  /** How many such rooms count in a season. */
  smallRoomCap: 10,
} as const

export type PassRules = { readonly [K in keyof typeof PASS_RULES]: number }

export const PASS_MAX_LEVEL = 30

/** Level of a number of miles: 20 miles a level up to 10, 40 up to 20, 60 up to 30. */
export function passLevel(miles: number): number {
  const total = Number.isFinite(miles) ? Math.max(0, Math.floor(miles)) : 0
  if (total < 200) return Math.floor(total / 20)
  if (total < 600) return 10 + Math.floor((total - 200) / 40)
  return Math.min(PASS_MAX_LEVEL, 20 + Math.floor((total - 600) / 60))
}

/** Miles at which a level starts (levels 0 to 30; anything else is clamped). */
export function passLevelMiles(level: number): number {
  const clamped = Number.isFinite(level) ? Math.min(PASS_MAX_LEVEL, Math.max(0, Math.floor(level))) : 0
  if (clamped <= 10) return clamped * 20
  if (clamped <= 20) return 200 + (clamped - 10) * 40
  return 600 + (clamped - 20) * 60
}

/** The marks of the trail: the level, the name of the category and the bonus of the season total. */
export const PASS_MARKS = [
  { level: 10, tier: 'viajante', bonus: '1.02' },
  { level: 20, tier: 'explorador', bonus: '1.05' },
  { level: 30, tier: 'embaixador', bonus: '1.10' },
] as const

export type PassTier = typeof PASS_MARKS[number]['tier']
export type PassBonus = '1' | typeof PASS_MARKS[number]['bonus']

/** Bonus of the season total at a level, as the numeric text the SQL multiplies by. */
export function passBonus(level: number): PassBonus {
  let bonus: PassBonus = '1'
  for (const mark of PASS_MARKS) if (level >= mark.level) bonus = mark.bonus
  return bonus
}

/** The category of a level: null under level 10. */
export function passTier(level: number): PassTier | null {
  let tier: PassTier | null = null
  for (const mark of PASS_MARKS) if (level >= mark.level) tier = mark.tier
  return tier
}

/**
 * The competitions that "Passaporte completo" asks for, in the order of
 * public.multiplayer_pass_required_families: the twelve pages that counted for the bonus until
 * season 6. The pages of PASSPORT_BONUS_EXCLUDED_FAMILIES (./multiplayerPassportBonus.ts: the
 * Weekend League and the competitions that arrived in season 7) give the miles of a new competition
 * and are not required; tests/mp-scoring.test.ts checks that the two lists split the Passport
 * pages.
 */
export const PASS_REQUIRED_FAMILIES = [
  'worldcup', 'worldcup2026',
  'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup',
] as const

/** The page is one of the competitions "Passaporte completo" asks for. */
export function passRequiresFamily(family: unknown): boolean {
  return typeof family === 'string' && (PASS_REQUIRED_FAMILIES as readonly string[]).includes(family)
}

/**
 * Stamps of a Passport page after these rooms, without the scores: a Normal room gives the Normal
 * stamp; the rooms with a style (Stars, Encyclopedia or both) give one stamp with one such room
 * and two with two or more that cover both styles; a Weekend League room gives one stamp, up to
 * three. It is the count multiplayer_family_portfolio answers (seasons 5 on), which the tests
 * compare case by case.
 */
export function passPageStamps(family: string, rooms: ReadonlyArray<{ stars: boolean; encyclopedia: boolean }>): number {
  if (family === 'weekend') return Math.min(rooms.length, 3)
  let normal = false
  let styleRooms = 0
  let stars = false
  let encyclopedia = false
  for (const room of rooms) {
    if (!room.stars && !room.encyclopedia) {
      normal = true
      continue
    }
    styleRooms++
    if (room.stars) stars = true
    if (room.encyclopedia) encyclopedia = true
  }
  return (normal ? 1 : 0) + (styleRooms >= 2 && stars && encyclopedia ? 2 : styleRooms >= 1 ? 1 : 0)
}
