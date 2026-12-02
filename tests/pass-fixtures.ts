// Answers of public.multiplayer_pass_status() (migration 0225) as the server sends them, for the
// tests of the screens that read the Passport miles.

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
