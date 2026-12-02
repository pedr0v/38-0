// Daily Challenge — the viral hook. Every 24h (rolling at 03:00 UTC) the game gets ONE shared
// challenge that's identical for every player on the planet, with no backend: it's a pure function
// of the calendar day. Before the Daily Duel cutover, each pool keeps its historical challenge so
// old traces remain replayable. The seed fixes the DRAFT (which
// squads you're dealt), the setup (competition, formation, play style) AND the DRAW — the field of
// opponents and the World Cup group draw (see dailyDrawSeed) — so everyone faces the SAME teams in
// the SAME groups. New replay-traced clients derive match randomness from the seed plus the captured
// player decisions, so the server can verify the submitted score. Always Armchair (cartola) mode;
// post-gate modifiers are part of the shared day config so replays can enforce them.
import { FORMATIONS } from './formations'
import { mulberry32 } from './rng'
import { leagueProfile, starsAllowedFor } from './leagues'
import type { League, Mode, PlayStyle } from './sim'
import {
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  DAILY_DUEL_EXTRA_FIRST_DAY_INDEX,
  dailyDuelDayIndexForDate,
  dailyExtraDuelPlanForDay,
  dailyExtraDuelPoolForDay,
  curatedDuelPositionsForDay,
  dailyDuelFormationForDay,
  DAILY_DUEL_FORMATION_V2_DAY_INDEX,
  dailyDuelPlanForDay,
  dailyDuelPoolForDay,
  resolveDailyExtraDuel,
  resolveDailyDuel,
  type DailyDuel,
  type DailyDuelPlan,
  type DailyDuelSide,
} from '../data/dailyDuels'

export {
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  DAILY_DUEL_EXTRA_FIRST_DAY_INDEX,
  dailyExtraDuelPoolForDay,
  dailyDuelPoolForDay,
  resolveDailyExtraDuel,
  resolveDailyDuel,
}
export type { DailyDuel, DailyDuelPlan, DailyDuelSide }

export type DailyGroup = 'br' | 'en' | 'wc' | 'lib' | 'ch' | 'euro' | 'season' | 'sbr' | 'sen'
export const DAILY_GROUPS: DailyGroup[] = ['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season']
// Encyclopedia runs are allowed on the daily leaderboard from challenge #25 onward
// (opening 2026-07-10 at 03:00 UTC); before that the daily always ran classic.
export const DAILY_ENCYCLOPEDIA_FROM = 25
// Daily modifiers (owner, 03/08): from this day the seed also decides Classic vs Stars and
// Classic vs Encyclopedia, and the extra slot may draw a full Season. Earlier days keep the
// exact legacy config — archived replays hash against them.
export const DAILY_MODIFIER_FIRST_DAY_INDEX = dailyDuelDayIndexForDate('2026-08-04')

// The competitions the daily seed can land on, per pool (every entry is valid for modesForLeague).
const GROUP_OPTIONS: Record<DailyGroup, { league: League; mode: Mode }[]> = {
  br: [
    { league: 'brasileirao', mode: 'knockout2002' },
    { league: 'brasileirao', mode: 'roundRobin' },
    { league: 'brasileirao', mode: 'copadobrasil' },
  ],
  en: [
    { league: 'english', mode: 'roundRobin' },
    { league: 'english', mode: 'facup' },
  ],
  wc: [
    { league: 'selecoes', mode: 'worldcup' },
    { league: 'wc2026', mode: 'worldcup' },
  ],
  lib: [
    { league: 'libertadores', mode: 'libertadores' },
  ],
  ch: [
    { league: 'champions', mode: 'champions' },
  ],
  euro: [
    { league: 'euro', mode: 'euro' },
  ],
  season: [
    { league: 'brasileirao', mode: 'season' },
    { league: 'english', mode: 'season' },
  ],
  // Legacy season groups. Kept readable so saved daily attempts from the brief split-pool window
  // still sync/merge cleanly, but new menu flows use the shared "season" pool.
  sbr: [
    { league: 'brasileirao', mode: 'season' },
  ],
  sen: [
    { league: 'english', mode: 'season' },
  ],
}

// Post-cutover there is one pool per day. These are the valid Armchair modes for each concrete
// pool; the pool itself comes from the hand schedule or deterministic rotation in dailyDuels.ts.
const DAILY_DUEL_MODES: Record<League, readonly Mode[]> = {
  brasileirao: ['knockout2002', 'roundRobin', 'copadobrasil'],
  brasileirao2026: ['roundRobin'],
  english: ['roundRobin', 'facup'],
  selecoes: ['worldcup'],
  wc2026: ['worldcup'],
  euro: ['euro'],
  copaamerica: ['copaamerica'],
  clubworldcup: ['clubworldcup'],
  sudamericana: ['sudamericana'],
  libertadores: ['libertadores'],
  champions: ['champions'],
  bundesliga: ['roundRobin'],
  seriea: ['roundRobin'],
  ligue1: ['roundRobin'],
  mls: ['knockout2002'],
  ligamx: ['knockout2002'],
  argentina: ['knockout2002'],
}

// Full Seasons are the long-form Daily: 38 league rounds plus cups. They only ever land on
// the EXTRA slot (its window is 24h) and only from the modifier gate on, so the main slot
// stays a short, shareable run.
const DAILY_DUEL_EXTRA_MODES: Partial<Record<League, readonly Mode[]>> = {
  brasileirao: ['knockout2002', 'roundRobin', 'copadobrasil', 'season'],
  english: ['roundRobin', 'facup', 'season'],
}

function dailyDuelModesFor(league: League, dayIndex: number, extraSlot: boolean): readonly Mode[] {
  if (extraSlot && dayIndex >= DAILY_MODIFIER_FIRST_DAY_INDEX) {
    return DAILY_DUEL_EXTRA_MODES[league] ?? DAILY_DUEL_MODES[league]
  }
  return DAILY_DUEL_MODES[league]
}

// Every position in the squad data has a natural slot in each of these shapes. Keeping the Duel
// formation inside this set guarantees both sides (and every fallback star) are selectable.
// Every shape the Duel may use. All four have a natural slot for all nine positions — 3-4-3 was
// simply missing from the original three. The five left out (4-4-2, 3-5-2, 4-3-2-1, 5-3-2, 5-4-1)
// have no PD/PE, and this config is fixed from the day seed BEFORE the pair is resolved, so a
// winger drawn onto one of them would have nowhere to stand.
export const DAILY_DUEL_FORMATION_IDS = ['4-3-3', '4-2-3-1', '4-2-4', '3-4-3'] as const

// The frozen pre-gate draw. Archived replays hash against it.
const DAILY_DUEL_FORMATION_IDS_V1 = ['4-3-3', '4-2-3-1', '4-2-4'] as const

const formationsFor = (ids: readonly string[]) => FORMATIONS.filter((formation) => ids.includes(formation.id))
const DAILY_DUEL_FORMATIONS_V1 = formationsFor(DAILY_DUEL_FORMATION_IDS_V1)

const DAILY_LEGACY_FORMATION_IDS = ['4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4'] as const

const STYLES: PlayStyle[] = ['defensive', 'balanced', 'offensive']

export function groupForLeague(league: League): DailyGroup {
  return leagueProfile(league).dailyGroup
}

export function groupForDaily(league: League, mode: Mode): DailyGroup {
  if (mode === 'season') return 'season'
  return groupForLeague(league)
}

// The challenge rolls over at 03:00 UTC. The day index is the integer count of 24h windows since
// the Unix epoch, shifted so each window opens at 3 AM UTC — the same integer worldwide.
const ROLLOVER_MS = 3 * 3_600_000
const EXTRA_ROLLOVER_MS = 15 * 3_600_000
const DAY_MS = 24 * 3_600_000

// One-off early opening (owner, 16/07): the first Duel day goes live the moment the era ships
// instead of waiting for the normal 03:00 UTC rollover. Only this window is special — the regular
// cadence resumes with the 2026-07-18 rollover. Client and server share this exact function via
// the engine bundle, so submissions in the early window validate as the 17/07 challenge.
const DUEL_ERA_EARLY_OPEN_MS = Date.UTC(2026, 6, 16, 23, 0, 0)
const DUEL_ERA_FIRST_DAY_OPEN_MS = Date.UTC(2026, 6, 17, 3, 0, 0)

export function challengeDayIndex(nowMs: number): number {
  if (nowMs >= DUEL_ERA_EARLY_OPEN_MS && nowMs < DUEL_ERA_FIRST_DAY_OPEN_MS) {
    return Math.floor((DUEL_ERA_FIRST_DAY_OPEN_MS - ROLLOVER_MS) / DAY_MS)
  }
  return Math.floor((nowMs - ROLLOVER_MS) / DAY_MS)
}

// Milliseconds until the next rollover — drives the "next challenge in …" countdown.
export function msUntilNextChallenge(nowMs: number): number {
  return (challengeDayIndex(nowMs) + 1) * DAY_MS + ROLLOVER_MS - nowMs
}

// The extra slot has its own 15:00 UTC window. Before its first launch this points at the prior
// (non-existent) slot, which lets Home show the upcoming 18/07 duel as locked until exactly 15:00.
export function extraChallengeDayIndex(nowMs: number): number {
  return Math.floor((nowMs - EXTRA_ROLLOVER_MS) / DAY_MS)
}

export function extraChallengeUnlockMs(dayIndex: number): number {
  return dayIndex * DAY_MS + EXTRA_ROLLOVER_MS
}

export function msUntilExtraUnlock(dayIndex: number, nowMs: number): number {
  return Math.max(0, extraChallengeUnlockMs(dayIndex) - nowMs)
}

export function msUntilNextExtraChallenge(nowMs: number): number {
  return extraChallengeUnlockMs(extraChallengeDayIndex(nowMs) + 1) - nowMs
}

// Challenge #1 = the launch day (2026-06-16). A friendly, shareable number.
export const DAILY_EPOCH_DAY = challengeDayIndex(Date.UTC(2026, 5, 16, 3, 0, 0))
export function challengeNumber(dayIndex: number): number {
  return dayIndex - DAILY_EPOCH_DAY + 1
}

// The calendar day a challenge belongs to (its window opens at 03:00 UTC that day).
export function challengeDayFromNumber(n: number): number {
  return DAILY_EPOCH_DAY + n - 1
}
// "dd/mm" for the challenge with the given #N — used on the shareable headline.
export function challengeDateLabel(n: number): string {
  const d = new Date(challengeDayFromNumber(n) * DAY_MS + ROLLOVER_MS)
  return `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

// A stable 32-bit hash of (day, pool), so every device derives the identical challenge with no
// shared state — a full mulberry32 avalanche so adjacent days don't land on lookalike setups.
function hashSeed(dayIndex: number, group: DailyGroup, salt = 0): number {
  // The unified Seasons daily reuses the old Brazilian-season seed stream, so the visible Daily did
  // not reset when we merged sbr/sen into one pool. It still rolls both season options via opts.length.
  const seedGroup = group === 'season' ? 'sbr' : group
  const key = seedGroup.charCodeAt(0) * 131 + (seedGroup.charCodeAt(1) || 0)
  let h = (
    Math.imul(dayIndex >>> 0, 2654435761) +
    Math.imul(key, 40503) +
    Math.imul(salt, 0x85ebca6b)
  ) >>> 0
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12
  h = Math.imul(h, 0x297a2d39); h ^= h >>> 15
  return h >>> 0
}

export interface DailyChallenge {
  group: DailyGroup
  league: League
  mode: Mode
  formationId: string
  style: PlayStyle
  seed: number // seeds the DRAFT + setup; the DRAW (field/groups) comes from dailyDrawSeed(seed)
  dayIndex: number
  number: number // human-facing "#N"
  /** ⭐ Stars mode is forced by the seed from DAILY_MODIFIER_FIRST_DAY_INDEX on. Always false before. */
  stars: boolean
  /** Encyclopedia forced by the seed; null before the gate, where the player's own toggle still applies. */
  encyclopedia: boolean | null
  // Absent before 2026-07-17 to preserve the exact legacy config shape. The lightweight plan names
  // the day's pool/schedule; resolveDailyDuel fills fallback players once that pool has loaded.
  duel?: DailyDuelPlan
}

export function dailyEncyclopediaForChallenge(challenge: DailyChallenge, selected: boolean): boolean {
  if (challenge.encyclopedia !== null) return challenge.encyclopedia
  return challenge.number >= DAILY_ENCYCLOPEDIA_FROM ? selected : false
}

// The deterministic seed for the DRAW of a daily run — the field of opponents, the fixtures and the
// World Cup group draw. Derived from the draft seed so it stays a pure function of the day, but
// decorrelated (a separate avalanche) from the draft deal — so every player faces the SAME teams in
// the SAME groups, no matter how they drafted (rerolls etc.). Replay-traced Daily results use a
// separate seed derived from the captured draft decisions; non-daily games never touch this.
export function dailyDrawSeed(draftSeed: number): number {
  let h = (Math.imul(draftSeed >>> 0, 0x85ebca6b) ^ 0x9e3779b9) >>> 0
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16
  return h >>> 0
}

export function dailyChallengeFor(group: DailyGroup, dayIndex: number): DailyChallenge {
  if (dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX) {
    return dailyDuelChallengeFor(dayIndex, dailyDuelPlanForDay(dayIndex), 0, false)
  }
  const seed = hashSeed(dayIndex, group)
  const rng = mulberry32(seed)
  const opts = GROUP_OPTIONS[group]
  const { league, mode } = opts[Math.floor(rng() * opts.length)]
  // Pre-cutover dailies must keep resolving to the configs they had when they were played:
  // archived replays hash against them. The draw is frozen on the five formations that existed
  // then — newer formations join the game, not the historical seed stream.
  const formationId = DAILY_LEGACY_FORMATION_IDS[Math.floor(rng() * DAILY_LEGACY_FORMATION_IDS.length)]
  const style = STYLES[Math.floor(rng() * STYLES.length)]
  return {
    group,
    league,
    mode,
    formationId,
    style,
    seed,
    dayIndex,
    number: challengeNumber(dayIndex),
    stars: false,
    encyclopedia: null,
  }
}

const DAILY_EXTRA_SEED_SALT = 0x78

function dailyDuelChallengeFor(
  dayIndex: number,
  duel: DailyDuelPlan,
  seedSalt: number,
  extraSlot: boolean,
): DailyChallenge {
  const league = duel.pool
  // Seasons use the pool's historical seed stream but the shared `season` identity group. Keeping
  // those groups deliberately separate preserves every existing seed while satisfying leaderboard
  // and server competition identity rules for the new long-form extra.
  const seedGroup = groupForLeague(league)
  const seed = hashSeed(dayIndex, seedGroup, seedSalt)
  const rng = mulberry32(seed)
  const modes = dailyDuelModesFor(league, dayIndex, extraSlot)
  const drawnMode = modes[Math.floor(rng() * modes.length)]
  // Consume the mode draw even when the calendar fixes the mode.
  const mode = duel.scheduled?.mode ?? drawnMode
  // The legacy draw is still consumed even when it is discarded, so style/stars/encyclopedia keep
  // reading the same stream positions and only the formation moves.
  const legacyFormationId = DAILY_DUEL_FORMATIONS_V1[Math.floor(rng() * DAILY_DUEL_FORMATIONS_V1.length)].id
  const formationId = dayIndex >= DAILY_DUEL_FORMATION_V2_DAY_INDEX
    // Drawn in dailyDuels.ts from its own seed, because the pair selector has to read the same
    // value to know which players the shape can field.
    ? dailyDuelFormationForDay(
      dayIndex,
      league,
      extraSlot ? 'extra' : 'main',
      duel.source === 'schedule',
      curatedDuelPositionsForDay(dayIndex, extraSlot ? 'extra' : 'main'),
    )
    : legacyFormationId
  const style = STYLES[Math.floor(rng() * STYLES.length)]
  let stars = false
  let encyclopedia: boolean | null = null
  if (dayIndex >= DAILY_MODIFIER_FIRST_DAY_INDEX) {
    // Always take both post-setup rolls. Suppressing Stars for a pool without a Stars draft (the
    // 2026 pools, by the league table) must not create a league-dependent RNG sequence that a
    // future seeded field could accidentally observe.
    const starsRoll = rng()
    const encyclopediaRoll = rng()
    stars = starsAllowedFor(league) && starsRoll < 0.5
    encyclopedia = encyclopediaRoll < 0.5
  }
  return {
    group: groupForDaily(league, mode),
    league,
    mode,
    formationId,
    style,
    seed,
    dayIndex,
    number: challengeNumber(dayIndex),
    stars,
    encyclopedia,
    duel,
  }
}

export function dailyExtraChallengeFor(dayIndex: number): DailyChallenge | null {
  if (dayIndex < DAILY_DUEL_EXTRA_FIRST_DAY_INDEX) return null
  return dailyDuelChallengeFor(dayIndex, dailyExtraDuelPlanForDay(dayIndex), DAILY_EXTRA_SEED_SALT, true)
}

export function nextExtraChallengeFor(nowMs: number): DailyChallenge | null {
  return dailyExtraChallengeFor(extraChallengeDayIndex(nowMs) + 1)
}

// Convenience for the current clock. The group selects a legacy pool before the Duel cutover and
// is intentionally ignored by dailyChallengeFor after it, when every entry point gets one Daily.
export function todaysChallenge(group: DailyGroup, nowMs: number): DailyChallenge {
  return dailyChallengeFor(group, challengeDayIndex(nowMs))
}
