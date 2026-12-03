// Answers of public.multiplayer_pass_status() (migrations 0225 and 0265) as the server sends them,
// for the tests of the screens that read the Passport miles. ACTIVE_PASS_ANSWER is an answer of
// 0225 (a server before the levels after 30); levelsPassAnswer is an answer of 0265.

const RULES = {
  room_miles: 10,
  day_miles: 10,
  competition_miles: 40,
  style_miles: 10,
  complete_miles: 150,
  week_goal: 100,
  week_bonus: 50,
  small_room_miles: 3,
  small_room_cap: 10,
  max_level: 30,
  marks: [
    { level: 10, miles: 200, bonus: 1.02 },
    { level: 20, miles: 600, bonus: 1.05 },
    { level: 30, miles: 1200, bonus: 1.1 },
  ],
}

const REQUIRED_COMPETITIONS = [
  'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
  'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup',
]

/** A season before the miles: only the rule and the dates. The screens keep the stamps. */
export const INACTIVE_PASS_ANSWER = {
  active: false,
  starts_at: '2026-11-30T03:00:00+00:00',
  season_key: '2026-11-09',
  season_number: 6,
  season_ends_at: '2026-11-30T03:00:00+00:00',
  rules: RULES,
  required_competitions: REQUIRED_COMPETITIONS,
}

/** Season 7, first week: 440 miles, level 16 (Viajante, ×1.02), 5 of the 12 required competitions. */
export const ACTIVE_PASS_ANSWER = {
  active: true,
  starts_at: '2026-11-30T03:00:00+00:00',
  season_key: '2026-11-30',
  season_number: 7,
  season_ends_at: '2026-12-21T03:00:00+00:00',
  rules: RULES,
  required_competitions: REQUIRED_COMPETITIONS,
  miles: 440,
  level: 16,
  level_miles: 440,
  next_level_miles: 480,
  bonus: 1.02,
  week: 1,
  weeks: 3,
  week_ends_at: '2026-12-07T03:00:00+00:00',
  week_miles: 390,
  week_goal_reached: true,
  rooms: 9,
  small_rooms: 0,
  competitions: 6,
  required_played: 5,
  all_competitions: false,
  sources: { rooms: 90, days: 30, competitions: 240, styles: 30, complete: 0, weeks: 50, small_rooms: 0 },
}

/** The rule as the server sends it from migration 0265: the levels of the Passport after 30. */
export const LEVELS_RULES = {
  ...RULES,
  progress_max_level: 60,
  progress_marks: [
    { level: 40, miles: 2400 },
    { level: 50, miles: 4400 },
    { level: 60, miles: 7400 },
  ],
}

const passLevelOf = (miles: number) => (miles < 200 ? Math.floor(miles / 20) : miles < 600 ? 10 + Math.floor((miles - 200) / 40) : Math.min(30, 20 + Math.floor((miles - 600) / 60)))
const passLevelStart = (level: number) => (level <= 10 ? level * 20 : level <= 20 ? 200 + (level - 10) * 40 : 600 + (level - 20) * 60)
const progressLevelOf = (miles: number) => (miles < 1200 ? passLevelOf(miles) : miles < 2400 ? 30 + Math.floor((miles - 1200) / 120)
  : miles < 4400 ? 40 + Math.floor((miles - 2400) / 200) : Math.min(60, 50 + Math.floor((miles - 4400) / 300)))
const progressLevelStart = (level: number) => (level <= 30 ? passLevelStart(level) : level <= 40 ? 1200 + (level - 30) * 120
  : level <= 50 ? 2400 + (level - 40) * 200 : 4400 + (level - 50) * 300)

/**
 * The answer of the status of migration 0265 for a number of miles, written out by hand from the
 * rule of the migration (the SQL itself is pinned by supabase/tests/passport-levels-after.sql):
 * every key of ACTIVE_PASS_ANSWER, the level of the season up to 30 and the level of the Passport
 * up to 60.
 */
export function levelsPassAnswer(miles: number, extra: Record<string, unknown> = {}) {
  const level = passLevelOf(miles)
  const progress = progressLevelOf(miles)
  return {
    ...ACTIVE_PASS_ANSWER,
    rules: LEVELS_RULES,
    miles,
    level,
    level_miles: passLevelStart(level),
    next_level_miles: level < 30 ? passLevelStart(level + 1) : null,
    bonus: level >= 30 ? 1.1 : level >= 20 ? 1.05 : level >= 10 ? 1.02 : 1,
    progress_level: progress,
    progress_level_miles: progressLevelStart(progress),
    progress_next_level_miles: progress < 60 ? progressLevelStart(progress + 1) : null,
    ...extra,
  }
}
