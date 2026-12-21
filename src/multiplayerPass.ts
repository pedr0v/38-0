import { fmtNum, L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { listText } from './listText'
import {
  PASS_MARKS,
  PASS_MAX_LEVEL,
  PASS_PROGRESS_LEGS,
  PASS_REQUIRED_FAMILIES,
  PASS_RULES,
  passBonus,
  passLevelMiles,
  passProgressLevelMiles,
  passTier,
  type PassRules,
  type PassTier,
} from '../supabase/functions/_shared/multiplayerPassMiles'
import { multiplayerSeasonStartMs } from '../supabase/functions/_shared/multiplayerCreateLock'

// The Passport miles (Programa de Milhas), from multiplayer season 7 on: every room gives miles,
// the miles give levels 1 to 30, and the bonus of the season total comes in steps (x1.02 at level
// 10, x1.05 at 20, x1.10 at 30). The server owns the rule and the count
// (public.multiplayer_pass_status, migration 0225). This module reads that answer and writes the
// labels. The Passport screen, the Ranking and the profile share it.
//
// From migration 0265 the Passport goes on past level 30 (to 60), with the same miles: those levels
// are progress only (no bonus, frame, title or tie-break). `level` stays the level of the season,
// up to 30; `progressLevel` is the level the Passport shows. A server before 0265 sends no
// `progress_*` keys: then the Passport stops at 30, as it did.
//
// A server without the migration has no such function, and a season before the miles answers
// `active: false`: in both cases the screens keep the Passport of the stamps.

export { PASS_MAX_LEVEL, PASS_REQUIRED_FAMILIES, passTier, type PassRules, type PassTier }

/** The first multiplayer season of the miles. */
export const PASS_FIRST_SEASON = 7

/** A mark of the trail: the level, the miles it starts at and the bonus of the season total. */
export interface MultiplayerPassMark {
  level: number
  miles: number
  /** The factor as the text the server multiplies by: "1.02". */
  bonus: string
  tier: PassTier | null
}

/** A mark of the Passport after level 30: the level and the miles it starts at. No bonus. */
export interface MultiplayerPassProgressMark {
  level: number
  miles: number
}

/** Where the miles of the season came from. */
export interface MultiplayerPassSources {
  rooms: number
  days: number
  competitions: number
  styles: number
  complete: number
  weeks: number
  smallRooms: number
}

export interface MultiplayerPassStatus {
  /** False in a season before the miles: the screens keep the Passport of the stamps. */
  active: boolean
  /** The start of the first season of the miles. */
  startsAt: string | null
  seasonKey: string | null
  seasonNumber: number | null
  seasonEndsAt: string | null
  rules: PassRules
  /** The last level of the season (30): the bonus, the frames and the title stop here. */
  maxLevel: number
  marks: MultiplayerPassMark[]
  /** The last level of the Passport: 60 from migration 0265, `maxLevel` with a server before it. */
  topLevel: number
  /** The marks of the Passport after `maxLevel` (40, 50, 60): progress only, no bonus. */
  progressMarks: MultiplayerPassProgressMark[]
  /** The competitions "Passaporte completo" asks for. */
  requiredCompetitions: string[]
  miles: number
  /** The level of the season, 0 to `maxLevel`: the one the bonus, the Ranking and the frames read. */
  level: number
  /** Miles at which the current level starts. */
  levelMiles: number
  /** Miles at which the next level starts; null at the last level. */
  nextLevelMiles: number | null
  /** The level the Passport shows, 0 to `topLevel`. Up to `maxLevel` it is `level`. */
  progressLevel: number
  /** Miles at which `progressLevel` starts. */
  progressLevelMiles: number
  /** Miles at which the next level of the Passport starts; null at `topLevel`. */
  progressNextLevelMiles: number | null
  /** The bonus of the season total at the current level: "1", "1.02", "1.05" or "1.10". */
  bonus: string
  /** The week of the season, from 1. */
  week: number
  weeks: number
  weekEndsAt: string | null
  /** Miles of the current week, before its bonus. */
  weekMiles: number
  weekGoalReached: boolean
  rooms: number
  smallRooms: number
  competitions: number
  /** How many of the required competitions the player has a valid room in. */
  requiredPlayed: number
  /** "Passaporte completo": every required competition played this season. */
  allCompetitions: boolean
  sources: MultiplayerPassSources
}

export type MultiplayerPassResult =
  | { ok: true; pass: MultiplayerPassStatus }
  | { ok: false; pass: null; error: string }

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function count(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** A factor of the server (1.02, "1.1") as the two-decimal text the labels read; "1" for no bonus. */
function bonusText(value: unknown): string {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(parsed) || parsed <= 1) return '1'
  return parsed.toFixed(2)
}

function shapeRules(value: unknown): PassRules {
  const row = record(value) ?? {}
  // A number the server does not send keeps the one this bundle was built with.
  const read = (key: string, fallback: number) => (key in row ? count(row[key], fallback) : fallback)
  return {
    roomMiles: read('room_miles', PASS_RULES.roomMiles),
    dayMiles: read('day_miles', PASS_RULES.dayMiles),
    competitionMiles: read('competition_miles', PASS_RULES.competitionMiles),
    styleMiles: read('style_miles', PASS_RULES.styleMiles),
    completeMiles: read('complete_miles', PASS_RULES.completeMiles),
    weekGoal: read('week_goal', PASS_RULES.weekGoal),
    weekBonus: read('week_bonus', PASS_RULES.weekBonus),
    smallRoomMiles: read('small_room_miles', PASS_RULES.smallRoomMiles),
    smallRoomCap: read('small_room_cap', PASS_RULES.smallRoomCap),
  }
}

/** The marks this bundle was built with, for an answer without them. */
export function defaultPassMarks(): MultiplayerPassMark[] {
  return PASS_MARKS.map((mark) => ({ level: mark.level, miles: passLevelMiles(mark.level), bonus: mark.bonus, tier: mark.tier }))
}

function shapeMarks(value: unknown): MultiplayerPassMark[] {
  if (!Array.isArray(value)) return defaultPassMarks()
  const marks = value.flatMap((entry): MultiplayerPassMark[] => {
    const row = record(entry)
    const level = row ? count(row.level) : 0
    if (!row || level <= 0) return []
    return [{ level, miles: count(row.miles, passLevelMiles(level)), bonus: bonusText(row.bonus), tier: passTier(level) }]
  }).sort((first, second) => first.level - second.level)
  return marks.length > 0 ? marks : defaultPassMarks()
}

/** The marks after level 30 this bundle was built with: the ones a server of 0265 sends. */
export function defaultPassProgressMarks(): MultiplayerPassProgressMark[] {
  return PASS_PROGRESS_LEGS.map((leg) => ({ level: leg.level, miles: passProgressLevelMiles(leg.level) }))
}

/** The marks after `maxLevel` the server sent, up to `topLevel`, in order. */
function shapeProgressMarks(value: unknown, maxLevel: number, topLevel: number): MultiplayerPassProgressMark[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): MultiplayerPassProgressMark[] => {
    const row = record(entry)
    const level = row ? count(row.level) : 0
    if (!row || level <= maxLevel || level > topLevel) return []
    return [{ level, miles: count(row.miles, passProgressLevelMiles(level)) }]
  }).sort((first, second) => first.level - second.level)
}

/**
 * The answer of multiplayer_pass_status() in the shape the screens read. Null when it is not an
 * object. Every field the server leaves out (an inactive season sends only the rule) reads as zero.
 * A server before migration 0265 sends no `progress_*` keys: the Passport then stops at `maxLevel`
 * (`topLevel` = `maxLevel`, `progressLevel` = `level`), exactly as before.
 */
export function shapeMultiplayerPass(data: unknown): MultiplayerPassStatus | null {
  const row = record(Array.isArray(data) ? data[0] : data)
  if (!row) return null
  const rules = record(row.rules)
  const level = count(row.level)
  const sources = record(row.sources) ?? {}
  const required = Array.isArray(row.required_competitions)
    ? row.required_competitions.filter((family): family is string => typeof family === 'string')
    : [...PASS_REQUIRED_FAMILIES]
  const maxLevel = rules && 'max_level' in rules ? count(rules.max_level, PASS_MAX_LEVEL) : PASS_MAX_LEVEL
  const topLevel = rules && 'progress_max_level' in rules ? Math.max(maxLevel, count(rules.progress_max_level, maxLevel)) : maxLevel
  const weeks = Math.max(1, count(row.weeks, 3))
  const seasonLevel = Math.min(level, maxLevel)
  const levelMiles = count(row.level_miles, passLevelMiles(level))
  const nextLevelMiles = level >= maxLevel ? null
    : row.next_level_miles == null ? passLevelMiles(level + 1) : count(row.next_level_miles, passLevelMiles(level + 1))
  const extended = 'progress_level' in row && topLevel > maxLevel
  const progressLevel = extended ? Math.min(Math.max(count(row.progress_level), seasonLevel), topLevel) : seasonLevel
  return {
    active: row.active === true,
    startsAt: text(row.starts_at),
    seasonKey: text(row.season_key),
    seasonNumber: row.season_number == null ? null : count(row.season_number) || null,
    seasonEndsAt: text(row.season_ends_at),
    rules: shapeRules(rules),
    maxLevel,
    marks: shapeMarks(rules?.marks),
    topLevel,
    progressMarks: topLevel > maxLevel ? shapeProgressMarks(rules?.progress_marks, maxLevel, topLevel) : [],
    requiredCompetitions: required,
    miles: count(row.miles),
    level: seasonLevel,
    levelMiles,
    nextLevelMiles,
    progressLevel,
    progressLevelMiles: extended ? count(row.progress_level_miles, passProgressLevelMiles(progressLevel)) : levelMiles,
    progressNextLevelMiles: !extended ? nextLevelMiles
      : progressLevel >= topLevel ? null
        : row.progress_next_level_miles == null ? passProgressLevelMiles(progressLevel + 1)
          : count(row.progress_next_level_miles, passProgressLevelMiles(progressLevel + 1)),
    bonus: 'bonus' in row ? bonusText(row.bonus) : passBonus(level),
    week: Math.min(Math.max(1, count(row.week, 1)), weeks),
    weeks,
    weekEndsAt: text(row.week_ends_at),
    weekMiles: count(row.week_miles),
    weekGoalReached: row.week_goal_reached === true,
    rooms: count(row.rooms),
    smallRooms: count(row.small_rooms),
    competitions: count(row.competitions),
    requiredPlayed: Math.min(count(row.required_played), required.length),
    allCompetitions: row.all_competitions === true,
    sources: {
      rooms: count(sources.rooms),
      days: count(sources.days),
      competitions: count(sources.competitions),
      styles: count(sources.styles),
      complete: count(sources.complete),
      weeks: count(sources.weeks),
      smallRooms: count(sources.small_rooms),
    },
  }
}

/** The caller's miles in the current season. A server without the function answers `ok: false`. */
export async function fetchMultiplayerPass(): Promise<MultiplayerPassResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, pass: null, error: 'cloud-disabled' }
  const reply: RpcAnswer = await supabase.rpc('multiplayer_pass_status')
  const { data, error } = reply
  if (error) return { ok: false, pass: null, error: error.message }
  const pass = shapeMultiplayerPass(data)
  return pass ? { ok: true, pass } : { ok: false, pass: null, error: 'invalid-pass-status' }
}

/**
 * The start of the first season of the miles (epoch ms), from the season calendar the server
 * settles by. It dates the notice of the novelty; whether a season counts miles is the server's
 * answer (`active`), never this.
 */
export function passStartsAtMs(): number | null {
  return multiplayerSeasonStartMs(PASS_FIRST_SEASON)
}

/** "Viajante", "Explorador", "Embaixador". */
export function passTierLabel(tier: PassTier): string {
  if (tier === 'viajante') return L('Viajante', 'Traveler', 'Viajero')
  if (tier === 'explorador') return L('Explorador', 'Explorer', 'Explorador')
  return L('Embaixador', 'Ambassador', 'Embajador')
}

/** "×1,02" in Portuguese and Spanish, "×1.02" in English. Empty for no bonus. */
export function passBonusLabel(bonus: string): string {
  if (bonus === '1' || bonus === '') return ''
  return L(`×${bonus.replace('.', ',')}`, `×${bonus}`, `×${bonus.replace('.', ',')}`)
}

/** "Nível 12" */
export function passLevelLabel(level: number): string {
  return L(`Nível ${fmtNum(level)}`, `Level ${fmtNum(level)}`, `Nivel ${fmtNum(level)}`)
}

/** "1.240 milhas", "1 milha". */
export function passMilesLabel(miles: number): string {
  return miles === 1
    ? L('1 milha', '1 mile', '1 milla')
    : L(`${fmtNum(miles)} milhas`, `${fmtNum(miles)} miles`, `${fmtNum(miles)} millas`)
}

/** The mark the player holds (the last one at or under the level), or null under the first. */
export function passCurrentMark(pass: Pick<MultiplayerPassStatus, 'level' | 'marks'>): MultiplayerPassMark | null {
  return [...pass.marks].reverse().find((mark) => pass.level >= mark.level) ?? null
}

/** The next mark of the trail, or null at the last one. */
export function passNextMark(pass: Pick<MultiplayerPassStatus, 'level' | 'marks'>): MultiplayerPassMark | null {
  return pass.marks.find((mark) => pass.level < mark.level) ?? null
}

/** The next mark of the Passport after level 30 (40, 50, 60), or null at the last one. */
export function passNextProgressMark(
  pass: Pick<MultiplayerPassStatus, 'progressLevel' | 'progressMarks'>,
): MultiplayerPassProgressMark | null {
  return pass.progressMarks.find((mark) => pass.progressLevel < mark.level) ?? null
}

/** The mark that sits on a level of the trail, if any. */
export function passMarkAt(pass: Pick<MultiplayerPassStatus, 'marks'>, level: number): MultiplayerPassMark | null {
  return pass.marks.find((mark) => mark.level === level) ?? null
}

/** A leg of the trail: the levels that lead to one mark, and how many of them the level covers. */
export interface PassTrailLeg<Mark extends { level: number } = MultiplayerPassMark> {
  mark: Mark
  /** The first level of the leg: the one after the mark before it. */
  from: number
  /** How many levels the leg has; at least 1. */
  steps: number
  /** How many of them the level has reached, 0 to `steps`. */
  done: number
  /** The level is at the mark or past it. */
  reached: boolean
}

/**
 * The trail as its legs, one for each mark, for a level (0 = no level yet). The first leg starts
 * after `startLevel`: 0 for the marks of the bonus, 30 for the marks of the Passport after it.
 */
export function passTrailLegs<Mark extends { level: number }>(marks: readonly Mark[], level: number, startLevel = 0): PassTrailLeg<Mark>[] {
  return marks.map((mark, index) => {
    const from = (marks[index - 1]?.level ?? startLevel) + 1
    const steps = Math.max(1, mark.level - from + 1)
    return { mark, from, steps, done: Math.min(steps, Math.max(0, level - from + 1)), reached: level >= mark.level }
  })
}

export interface PassLevelProgress {
  /** Miles earned inside the current level. */
  into: number
  /** Miles the current level costs; 0 at the last level. */
  span: number
  /** Miles left for the next level; 0 at the last level. */
  left: number
  /** 0 to 100. Only the last level, or no mile left, is full. */
  share: number
}

/** How far the player is inside the current level. */
export function passLevelProgress(
  pass: Pick<MultiplayerPassStatus, 'miles' | 'levelMiles' | 'nextLevelMiles'>,
): PassLevelProgress {
  if (pass.nextLevelMiles === null) return { into: 0, span: 0, left: 0, share: 100 }
  const span = Math.max(1, pass.nextLevelMiles - pass.levelMiles)
  const into = Math.min(span, Math.max(0, pass.miles - pass.levelMiles))
  const left = span - into
  // A level of 200 miles or more rounds 1 mile short to 100: the bar stays short of full while a
  // mile is left, as the line beside it says.
  return { into, span, left, share: left === 0 ? 100 : Math.min(99, Math.round((into / span) * 100)) }
}

/** How far the player is inside the level the Passport shows (past 30 too); last at `topLevel`. */
export function passProgressInLevel(
  pass: Pick<MultiplayerPassStatus, 'miles' | 'progressLevelMiles' | 'progressNextLevelMiles'>,
): PassLevelProgress {
  return passLevelProgress({ miles: pass.miles, levelMiles: pass.progressLevelMiles, nextLevelMiles: pass.progressNextLevelMiles })
}

/** The medal key of the Passport frame a level gives at the end of the season, or null under level 10. */
export function passFrameKey(seasonNumber: number, level: number): string | null {
  const tier = passTier(level)
  if (!tier) return null
  return `pass_s${seasonNumber}_${tier === 'embaixador' ? 'gold' : tier === 'explorador' ? 'silver' : 'bronze'}`
}

export interface PassRuleLine {
  id: 'room' | 'day' | 'competition' | 'style' | 'complete' | 'week' | 'small'
  /** "+40" */
  miles: string
  label: string
}

/** The rule, one line for each source of miles, in the order a player meets them. */
export function passRuleLines(rules: PassRules, requiredCount: number = PASS_REQUIRED_FAMILIES.length): PassRuleLine[] {
  const plus = (miles: number) => `+${fmtNum(miles)}`
  return [
    {
      id: 'room',
      miles: plus(rules.roomMiles),
      label: L('cada sala válida (4 ou mais humanos)', 'every valid room (4 or more humans)', 'cada sala válida (4 o más humanos)'),
    },
    {
      id: 'day',
      miles: plus(rules.dayMiles),
      label: L('a primeira sala válida do dia', 'the first valid room of the day', 'la primera sala válida del día'),
    },
    {
      id: 'competition',
      miles: plus(rules.competitionMiles),
      label: L(
        'competição nova: a primeira sala da temporada em cada competição',
        'new competition: your first room of the season in each competition',
        'competición nueva: la primera sala de la temporada en cada competición',
      ),
    },
    {
      id: 'style',
      miles: plus(rules.styleMiles),
      label: L(
        'estilo novo numa competição já jogada (Normal, Enciclopédia, Estrelas)',
        'new style in a competition you already played (Normal, Encyclopedia, Stars)',
        'estilo nuevo en una competición ya jugada (Normal, Enciclopedia, Estrellas)',
      ),
    },
    {
      id: 'complete',
      miles: plus(rules.completeMiles),
      label: L(
        `Passaporte completo: jogue as ${fmtNum(requiredCount)} competições da lista`,
        `Passport complete: play all ${fmtNum(requiredCount)} competitions on the list`,
        `Pasaporte completo: juega las ${fmtNum(requiredCount)} competiciones de la lista`,
      ),
    },
    {
      id: 'week',
      miles: plus(rules.weekBonus),
      label: L(
        `meta da semana: junte ${fmtNum(rules.weekGoal)} milhas de segunda a domingo`,
        `week goal: collect ${fmtNum(rules.weekGoal)} miles from Monday to Sunday`,
        `meta de la semana: junta ${fmtNum(rules.weekGoal)} millas de lunes a domingo`,
      ),
    },
    {
      id: 'small',
      miles: plus(rules.smallRoomMiles),
      label: L(
        `sala com 2 ou 3 humanos, até ${fmtNum(rules.smallRoomCap)} por temporada (sem carimbo e sem ponto)`,
        `room with 2 or 3 humans, up to ${fmtNum(rules.smallRoomCap)} per season (no stamp and no points)`,
        `sala con 2 o 3 humanos, hasta ${fmtNum(rules.smallRoomCap)} por temporada (sin sello y sin puntos)`,
      ),
    },
  ]
}

/**
 * One sentence with the three steps of the bonus, for the explanations:
 * "nível 10 ×1,02, nível 20 ×1,05 e nível 30 ×1,10".
 */
export function passBonusStepsText(marks: readonly MultiplayerPassMark[] = defaultPassMarks()): string {
  const steps = marks.map((mark) => L(
    `nível ${fmtNum(mark.level)} ${passBonusLabel(mark.bonus)}`,
    `level ${fmtNum(mark.level)} ${passBonusLabel(mark.bonus)}`,
    `nivel ${fmtNum(mark.level)} ${passBonusLabel(mark.bonus)}`,
  ))
  return listText(steps)
}
