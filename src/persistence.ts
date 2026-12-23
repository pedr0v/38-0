// Campaign save (1 slot, localStorage) + persistence of the menu choices.
import type { PickedPlayer, DraftState, RosterDraftState } from './engine/draft'
import type { RosterPlayer } from './engine/roster'
import type { SeasonState } from './engine/season'
import { modesForLeague, type XIEntry, type Mode, type League, type PlayStyle } from './engine/sim'
import type { TeamInfo } from './engine/team'
import type { GameConfig } from './screens/Home'
import {
  challengeDayFromNumber,
  extraChallengeDayIndex,
  groupForDaily,
  type DailyGroup,
} from './engine/daily'
import { FORMATIONS } from './engine/formations'
import { formationOfXI } from './xiFormation'
import { regularPhaseShape, type RegularPhaseFormat } from './engine/leagues'
import { isKnownLeague, usesGroupStage } from './gameModes'
import { RECORDS_CHANGED } from './records'
import { getLang, L } from './i18n'
import { countsForRecords } from './practiceRun'
import { activeStorageUser, scopedStorageKey, type StorageScope } from './storageScope'
import { storedEngineVersion } from './engineSchedule'
import { LEGACY_CATALOG_REVISION } from '../supabase/functions/_shared/catalogRevision'
import { isRankedDaily, sameDailyRun } from './dailyReplayRun'
import {
  dailyChallengeKey,
  pendingDailySubmissions,
  type DailyChallengeTrace,
} from './dailyLeaderboard'

export interface SaveData {
  config: GameConfig
  season: SeasonState
  roster?: RosterPlayer[]
  picks: PickedPlayer[]
  userXI: XIEntry[]
  userTeam: TeamInfo
  lineup?: (number | null)[]
  worldCupDraft?: DraftState | null
  dailyTrace?: DailyChallengeTrace | null
  rngState?: number
  savedAt: string
  savedAtMs?: number // machine-comparable write stamp (savedAt is display-only); stamped by saveGame
}

const SAVE_KEY = '38-0:save'
export const CAREER_KEY = '38-0:career'
const CAREER_SEASON_KEY = '38-0:career-season:v1'

// App can decide whether to wait for Career adoption without loading the runtime.
export function hasAnonymousCareerSave(): boolean {
  try { return localStorage.getItem(CAREER_KEY) !== null } catch { return false }
}

// A game saved before engine v8 carries no engine version: it is a v7 game (storedEngineVersion),
// and so are its draft states. Stamping on load keeps the rest of the app on one rule: every config
// and draft state in memory says which version it plays.
function withStoredEngineVersion<T extends { config: GameConfig }>(
  data: T,
  states: readonly (keyof T)[],
): T {
  const engineVersion = storedEngineVersion(data.config.engineVersion)
  const config = { ...data.config, engineVersion }
  // A missing v8 pin predates catalog revisions. Do not reinterpret an explicit, even unknown,
  // revision as legacy or reject the save here: availability is decided by the retryable reader.
  if (engineVersion === 8 && config.catalogRevision === undefined) config.catalogRevision = LEGACY_CATALOG_REVISION
  const next: T = { ...data, config }
  for (const key of states) {
    const state = next[key] as { engineVersion?: number } | null | undefined
    if (state && typeof state === 'object' && state.engineVersion === undefined) {
      next[key] = { ...state, engineVersion } as T[keyof T]
    }
  }
  return next
}
const CONFIG_KEY = '38-0:last-config'
const STREAK_KEY = '38-0:daily-streak'
const PLAYED_KEY = '38-0:daily-played'
const EXTRA_AMNESTY_2026_07_18_MARKER = '38-0:extra-amnesty-2026-07-18'
const EXTRA_AMNESTY_2026_07_18_DAY_INDEX = extraChallengeDayIndex(Date.UTC(2026, 6, 18, 15, 0, 0))

const SAVE_TIMESTAMP_OPTIONS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
}

export function formatSaveTimestamp(date = new Date()): string {
  const language = getLang()
  return date.toLocaleString(language === 'pt' ? 'pt-BR' : language, SAVE_TIMESTAMP_OPTIONS)
}

// Per pool: the day last played + how many attempts were used that day. Free players get 1 attempt,
// members get 2 (the cap is enforced by the caller — see dailyAttemptsToday). `perfect` closes the
// day early: once you hit the perfect Daily Challenge, there is nothing to retry. Legacy saves stored
// just the day index (a bare number, = 1 attempt) — handled for backward compatibility.
type PlayedEntry = number | { day: number; count: number; perfect?: boolean }
export type DailyAttemptSlot = 'main' | 'extra'
export type DailyPlayedKey = DailyGroup | `${DailyGroup}:x`
export type PlayedMap = Partial<Record<DailyPlayedKey, PlayedEntry>>

const VALID_DAILY_GROUPS = new Set<DailyGroup>(['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season', 'sbr', 'sen'])
const VALID_DAILY_PLAYED_KEYS = new Set<DailyPlayedKey>([
  ...VALID_DAILY_GROUPS,
  ...[...VALID_DAILY_GROUPS].map((group) => `${group}:x` as DailyPlayedKey),
])
const MAX_DAILY_DAY = 10_000_000
const MAX_DAILY_COUNT = 100
const VALID_FORMATION_IDS = new Set(FORMATIONS.map((formation) => formation.id))
const VALID_POSITIONS = new Set(['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA'])
const VALID_PHASES = new Set(['league', 'playoffs', 'champion', 'eliminated', 'failed'])
const VALID_STAGES = new Set([
  'phase1', 'phase2', 'phase3', 'phase4', 'phase5',
  'faround1', 'faround2', 'faround3', 'faround4', 'faround5',
  'wcround32', 'championsplayoff', 'playoff', 'round16', 'quarterfinals', 'semifinals', 'final',
])
const VALID_COMPETITION_KEYS = new Set(['league', 'domesticCup', 'continental', 'worldCup'])

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function validPlayedEntry(value: unknown): value is PlayedEntry {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0 && value <= MAX_DAILY_DAY
  if (!isObject(value)) return false
  return Number.isInteger(value.day) && (value.day as number) >= 0 && (value.day as number) <= MAX_DAILY_DAY &&
    Number.isInteger(value.count) && (value.count as number) >= 0 && (value.count as number) <= MAX_DAILY_COUNT &&
    (value.perfect === undefined || typeof value.perfect === 'boolean')
}

/** The stored games played, to write or sync them. Throws when the browser refuses the read: that is not an empty map. */
export function readDailyPlayed(scope?: StorageScope): PlayedMap {
  const stored = localStorage.getItem(scopedStorageKey(PLAYED_KEY, scope))
  try {
    const parsed: unknown = JSON.parse(stored ?? '{}')
    if (!isObject(parsed)) return {}
    const out: PlayedMap = {}
    for (const [group, entry] of Object.entries(parsed)) {
      if (VALID_DAILY_PLAYED_KEYS.has(group as DailyPlayedKey) && validPlayedEntry(entry)) out[group as DailyPlayedKey] = entry
    }
    return out
  } catch { return {} }
}

/** The games played to show: empty when the browser refuses the read. To write or sync them, use readDailyPlayed. */
export function loadDailyPlayed(scope?: StorageScope): PlayedMap {
  try {
    return readDailyPlayed(scope)
  } catch { return {} }
}

export function writeDailyPlayed(map: PlayedMap, scope?: StorageScope): boolean {
  try {
    localStorage.setItem(scopedStorageKey(PLAYED_KEY, scope), JSON.stringify(map))
    return true
  } catch {
    return false
  }
}

function dailyPlayedKey(group: DailyGroup, slot: DailyAttemptSlot): DailyPlayedKey {
  return slot === 'extra' ? `${group}:x` : group
}

function singlePlayedEntry(map: PlayedMap, key: DailyPlayedKey): { day: number; count: number; perfect: boolean } {
  const e = map[key]
  if (e == null) return { day: -1, count: 0, perfect: false }
  return typeof e === 'number' ? { day: e, count: 1, perfect: false } : { day: e.day, count: e.count, perfect: !!e.perfect }
}

function playedEntry(
  map: PlayedMap,
  group: DailyGroup,
  slot: DailyAttemptSlot = 'main',
): { day: number; count: number; perfect: boolean } {
  if (slot === 'extra') return singlePlayedEntry(map, dailyPlayedKey(group, slot))
  if (group !== 'season') return singlePlayedEntry(map, group)
  const entries = ['season', 'sbr', 'sen'].map((g) => singlePlayedEntry(map, g as DailyGroup))
  const day = Math.max(...entries.map((e) => e.day))
  if (day < 0) return { day: -1, count: 0, perfect: false }
  const sameDay = entries.filter((e) => e.day === day)
  return {
    day,
    count: Math.max(...sameDay.map((e) => e.count)),
    perfect: sameDay.some((e) => e.perfect),
  }
}

function playedValue(e: { day: number; count: number; perfect: boolean }): Exclude<PlayedEntry, number> {
  return e.perfect ? { day: e.day, count: e.count, perfect: true } : { day: e.day, count: e.count }
}

// One-off amnesty for the Extra slot outage on 18/07/2026. During the broken window only the
// local wc:x counter advanced, so clear that exact day once per device. The server reconcile below
// remains authoritative and will raise valid post-fix submissions back to their real count.
export function applyExtraDailyAmnesty20260718(
  currentExtraDayIndex: number,
  scope?: StorageScope,
): void {
  if (currentExtraDayIndex !== EXTRA_AMNESTY_2026_07_18_DAY_INDEX) return
  try {
    if (localStorage.getItem(EXTRA_AMNESTY_2026_07_18_MARKER) !== null) return
    const played = readDailyPlayed(scope)
    const key = dailyPlayedKey('wc', 'extra')
    const entry = singlePlayedEntry(played, key)
    const shouldReset = entry.day === EXTRA_AMNESTY_2026_07_18_DAY_INDEX && (entry.count > 0 || entry.perfect)
    if (shouldReset) {
      played[key] = { day: EXTRA_AMNESTY_2026_07_18_DAY_INDEX, count: 0 }
      if (!writeDailyPlayed(played, scope)) return
    }
    localStorage.setItem(EXTRA_AMNESTY_2026_07_18_MARKER, '1')
    if (shouldReset && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(RECORDS_CHANGED))
    }
  } catch { /* no persistence, retry on the next load */ }
}

// Merge the per-pool "attempts used today" across devices so the Daily Challenge lock follows the
// user when signed in. Per pool: keep the most RECENT day, and on the same day the higher count (so
// playing on one device shows up on the other). Idempotent — re-syncing never double-counts.
export function mergeDailyPlayed(a: PlayedMap, b: PlayedMap): PlayedMap {
  const out: PlayedMap = {}
  const keys = new Set<DailyPlayedKey>([...Object.keys(a), ...Object.keys(b)] as DailyPlayedKey[])
  for (const key of keys) {
    const extra = key.endsWith(':x')
    const group = (extra ? key.slice(0, -2) : key) as DailyGroup
    const slot: DailyAttemptSlot = extra ? 'extra' : 'main'
    const ea = playedEntry(a, group, slot)
    const eb = playedEntry(b, group, slot)
    out[key] = ea.day === eb.day
      ? playedValue({ day: ea.day, count: Math.max(ea.count, eb.count), perfect: ea.perfect || eb.perfect })
      : playedValue(ea.day > eb.day ? ea : eb)
  }
  return out
}

function matchingDailyRunInProgress(
  group: DailyGroup,
  dayIndex: number,
  scope: StorageScope | undefined,
  slot: DailyAttemptSlot,
): boolean {
  return rankedDailyRunInProgress(scope, (config) => challengeDayFromNumber(config.daily) === dayIndex &&
    groupForDaily(config.league, config.mode) === group &&
    (config.dailySlot === 'x' ? 'extra' : 'main') === slot)
}

/**
 * The ranked Dailies this device holds that already used their attempt and are not over: the one of
 * the draft on its way and the one of the campaign still being played. A replay
 * (src/dailyReplayRun.ts) is not one.
 */
export function rankedDailyRunsInProgress(scope?: StorageScope): { draft: GameConfig | null; season: GameConfig | null } {
  const draft = loadDraftSnapshot(scope)
  const game = loadGame(scope)
  const playing = game?.season.phase === 'league' || game?.season.phase === 'playoffs'
  return {
    draft: draft && isRankedDaily(draft.config) ? draft.config : null,
    season: game && playing && isRankedDaily(game.config) ? game.config : null,
  }
}

/** True while one of them is in progress. `matches` narrows it to one challenge. */
export function rankedDailyRunInProgress(
  scope?: StorageScope,
  matches: (config: GameConfig & { daily: number }) => boolean = () => true,
): boolean {
  const { draft, season } = rankedDailyRunsInProgress(scope)
  return [draft, season].some((config) => !!config && matches(config as GameConfig & { daily: number }))
}

function matchingDailySubmissionPending(
  group: DailyGroup,
  dayIndex: number,
  scope: StorageScope | undefined,
  slot: DailyAttemptSlot,
): boolean {
  const userId = scope === undefined ? activeStorageUser() : scope
  if (!userId) return false
  const challengeKey = dailyChallengeKey(dayIndex, group, slot)
  return pendingDailySubmissions(userId).some((submission) => submission.challengeKey === challengeKey)
}

function lowerDailyAttempts(
  played: PlayedMap,
  group: DailyGroup,
  dayIndex: number,
  serverCount: number,
  slot: DailyAttemptSlot,
): void {
  const value = playedValue({ day: dayIndex, count: Math.min(serverCount, MAX_DAILY_COUNT), perfect: false })
  if (group !== 'season' || slot === 'extra') {
    played[dailyPlayedKey(group, slot)] = value
    return
  }
  // The main Season counter still reads the brief legacy sbr/sen split as one aggregate. Lower
  // every same-day contributor so an old key cannot keep the effective local count above quota.
  for (const key of ['season', 'sbr', 'sen'] as const) {
    const entry = singlePlayedEntry(played, key)
    if (entry.day === dayIndex && (entry.count > serverCount || entry.perfect)) played[key] = value
  }
}

// Server-authoritative reconciliation: the submission quota is the source of truth for how many
// completions were actually stored. Raising is unconditional. Lowering is allowed only after the
// durable outbox and persisted draft/campaign state prove there is no completion that can still be
// accepted, so a terminally rejected run returns its local attempt without opening a double play.
export function reconcileDailyAttempts(
  group: DailyGroup,
  dayIndex: number,
  serverCount: number,
  scope?: StorageScope,
  slot: DailyAttemptSlot = 'main',
): void {
  if (!Number.isFinite(serverCount) || serverCount < 0) return
  let played: PlayedMap
  try {
    played = readDailyPlayed(scope)
  } catch { return }
  const entry = playedEntry(played, group, slot)
  const localCount = entry.day === dayIndex ? entry.count : 0
  if (localCount === serverCount) return
  if (localCount > serverCount) {
    if (matchingDailySubmissionPending(group, dayIndex, scope, slot) ||
        matchingDailyRunInProgress(group, dayIndex, scope, slot)) return
    lowerDailyAttempts(played, group, dayIndex, serverCount, slot)
  } else {
    played[dailyPlayedKey(group, slot)] = playedValue({
      day: dayIndex,
      count: Math.min(serverCount, MAX_DAILY_COUNT),
      perfect: entry.day === dayIndex && entry.perfect,
    })
  }
  if (writeDailyPlayed(played, scope) && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(RECORDS_CHANGED))
  }
}

// How many Daily Challenge attempts a pool has used today (0 once the day rolls over).
export function dailyAttemptsToday(
  group: DailyGroup,
  dayIndex: number,
  scope?: StorageScope,
  slot: DailyAttemptSlot = 'main',
): number {
  const e = playedEntry(loadDailyPlayed(scope), group, slot)
  return e.day === dayIndex ? e.count : 0
}

export function dailyPlayedToday(
  group: DailyGroup,
  dayIndex: number,
  scope?: StorageScope,
  slot: DailyAttemptSlot = 'main',
): boolean {
  return dailyAttemptsToday(group, dayIndex, scope, slot) > 0
}

export function dailyPerfectToday(
  group: DailyGroup,
  dayIndex: number,
  scope?: StorageScope,
  slot: DailyAttemptSlot = 'main',
): boolean {
  const e = playedEntry(loadDailyPlayed(scope), group, slot)
  return e.day === dayIndex && e.perfect
}

// Daily Challenge streak — how many days in a row the player has taken on the challenge.
// `last` is the challenge day index (see engine/daily) of the most recent play; -1 = never.
// `shields` (Patrono streak shield, src/streakShield.ts): the missed days a shield covered, oldest
// first, at most MAX_STREAK_SHIELDS. Absent on saves from before the shield and on accounts that
// never used one.
export interface DailyStreak { current: number; best: number; last: number; shields?: number[] }

export const MAX_STREAK_SHIELDS = 8

// The covered days of any input (a local save, the cloud copy, two of them joined): integer day
// indexes in range, deduplicated, sorted, the newest MAX_STREAK_SHIELDS. Anything else is dropped.
export function normalizeStreakShields(...lists: unknown[]): number[] {
  const days = new Set<number>()
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const day of list) {
      if (Number.isInteger(day) && (day as number) >= 0 && (day as number) <= MAX_DAILY_DAY) days.add(day as number)
    }
  }
  return [...days].sort((a, b) => a - b).slice(-MAX_STREAK_SHIELDS)
}

// The streak with its covered days attached only when there is one, so a streak without shields
// keeps the shape it had before the shield existed.
function withShields(streak: Omit<DailyStreak, 'shields'>, shields: number[]): DailyStreak {
  return shields.length ? { ...streak, shields } : streak
}

/** The stored streak, to write or sync it. Throws when the browser refuses the read: that is not an empty streak. */
export function readDailyStreak(scope?: StorageScope): DailyStreak {
  const stored = localStorage.getItem(scopedStorageKey(STREAK_KEY, scope))
  try {
    const s: unknown = JSON.parse(stored ?? 'null')
    if (!isObject(s)) return { current: 0, best: 0, last: -1 }
    return withShields({
      current: Number.isInteger(s.current) && (s.current as number) >= 0 && (s.current as number) <= MAX_DAILY_DAY ? s.current as number : 0,
      best: Number.isInteger(s.best) && (s.best as number) >= 0 && (s.best as number) <= MAX_DAILY_DAY ? s.best as number : 0,
      last: Number.isInteger(s.last) && (s.last as number) >= -1 && (s.last as number) <= MAX_DAILY_DAY ? s.last as number : -1,
    }, normalizeStreakShields(s.shields))
  } catch {
    return { current: 0, best: 0, last: -1 }
  }
}

/** The streak to show: empty when the browser refuses the read. To write or sync it, use readDailyStreak. */
export function loadDailyStreak(scope?: StorageScope): DailyStreak {
  try {
    return readDailyStreak(scope)
  } catch {
    return { current: 0, best: 0, last: -1 }
  }
}

// Pure streak transition (idempotent per day): a play on the day after `last` extends the streak,
// any longer gap restarts it at 1, and a repeat play on the same day is a no-op. The covered days
// stay: they are the history the trophy room shows.
export function advanceStreak(prev: DailyStreak, dayIndex: number): DailyStreak {
  if (prev.last === dayIndex) return prev
  const current = prev.last === dayIndex - 1 ? prev.current + 1 : 1
  return withShields({ current, best: Math.max(prev.best, current), last: dayIndex }, normalizeStreakShields(prev.shields))
}

// A streak shield covers the missed day: the day counts as kept, so `last` moves to it and the next
// play continues the run through advanceStreak. The covered day adds nothing to current or best.
export function coverStreakDay(prev: DailyStreak, missedDay: number): DailyStreak {
  return withShields(
    { current: prev.current, best: prev.best, last: Math.max(prev.last, missedDay) },
    normalizeStreakShields(prev.shields, [missedDay]),
  )
}

// Merge two daily streaks across devices: keep the best ever, and adopt current/last from whichever
// device played most recently (a same-day tie keeps the higher current). The covered days of both
// sides are kept (the cloud copy is not validated, so they are normalized here).
export function mergeStreak(a: DailyStreak, b: DailyStreak): DailyStreak {
  const best = Math.max(a.best, b.best)
  const shields = normalizeStreakShields(a.shields, b.shields)
  if (a.last === b.last) return withShields({ current: Math.max(a.current, b.current), best, last: a.last }, shields)
  const recent = a.last > b.last ? a : b
  return withShields({ current: recent.current, best, last: recent.last }, shields)
}

export function writeDailyStreak(s: DailyStreak, scope?: StorageScope): boolean {
  try {
    localStorage.setItem(scopedStorageKey(STREAK_KEY, scope), JSON.stringify(s))
    return true
  } catch {
    return false
  }
}

// Cloud streaks this page pulled and has not stored yet, by account. Without them a Daily played
// after a refused sign-in merge restarts the streak at 1, and that newer play wins the next merge.
const unsavedCloudStreaks = new Map<string, DailyStreak>()

export function holdCloudStreak(userId: string, streak: DailyStreak): void {
  unsavedCloudStreaks.set(userId, streak)
}

export function releaseCloudStreak(userId: string): void {
  unsavedCloudStreaks.delete(userId)
}

function readOrNull<T>(read: () => T): T | null {
  try {
    return read()
  } catch { return null }
}

// Lock a pool's Daily Challenge as played today (one shot a day per pool) and advance the (day-based)
// streak. The streak transition is idempotent per day, so taking a second pool's challenge the same
// day keeps the streak the same — it's the "show up today" that counts, once.
export function recordDailyPlay(
  group: DailyGroup,
  dayIndex: number,
  scope?: StorageScope,
  slot: DailyAttemptSlot = 'main',
): DailyStreak {
  // A key the browser refuses to read keeps what it holds: the Daily starts without writing it.
  const previousPlayed = readOrNull(() => readDailyPlayed(scope))
  const storedStreak = readOrNull(() => readDailyStreak(scope))
  const userId = scope === undefined ? activeStorageUser() : scope
  const cloudStreak = userId ? unsavedCloudStreaks.get(userId) : undefined
  const previousStreak = storedStreak ?? { current: 0, best: 0, last: -1 }
  const next = advanceStreak(cloudStreak ? mergeStreak(previousStreak, cloudStreak) : previousStreak, dayIndex)

  if (previousPlayed) {
    const e = playedEntry(previousPlayed, group, slot)
    const played: PlayedMap = {
      ...previousPlayed,
      [dailyPlayedKey(group, slot)]: playedValue({
        day: dayIndex,
        count: e.day === dayIndex ? e.count + 1 : 1,
        perfect: e.day === dayIndex && e.perfect,
      }),
    }
    if (!writeDailyPlayed(played, scope)) throw new Error('daily-attempt-persistence-failed')
  }
  if (storedStreak) {
    if (!writeDailyStreak(next, scope)) {
      // Keep a resumable attempt and its charge in lockstep. Roll back best-effort if the second
      // localStorage write fails; the caller discards the just-created draft snapshot either way.
      if (previousPlayed) writeDailyPlayed(previousPlayed, scope)
      throw new Error('daily-attempt-persistence-failed')
    }
    if (userId) releaseCloudStreak(userId)
  }
  // Tell the cloud layer to push (same signal the trophy room uses), so the streak syncs too.
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(RECORDS_CHANGED))
  return next
}

export function recordDailyPerfect(
  group: DailyGroup,
  dayIndex: number,
  scope?: StorageScope,
  slot: DailyAttemptSlot = 'main',
): void {
  try {
    const played = readDailyPlayed(scope)
    const e = playedEntry(played, group, slot)
    played[dailyPlayedKey(group, slot)] = {
      day: dayIndex,
      count: e.day === dayIndex ? Math.max(1, e.count) : 1,
      perfect: true,
    }
    localStorage.setItem(scopedStorageKey(PLAYED_KEY, scope), JSON.stringify(played))
  } catch { /* no persistence, no drama */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(RECORDS_CHANGED))
}

// The streak still "alive" as of today — it survives a play today or yesterday, else it's lapsed.
export function liveDailyStreak(streak: DailyStreak, todayIndex: number): number {
  return todayIndex - streak.last <= 1 ? streak.current : 0
}

export function saveGame(data: SaveData, scope?: StorageScope): boolean {
  try {
    // Stamp a machine-comparable write time so an anonymous/account conflict can be settled by
    // recency (savedAt is a display string). An explicit stamp from the caller is kept as-is.
    localStorage.setItem(scopedStorageKey(data.config.careerId ? CAREER_SEASON_KEY : SAVE_KEY, scope), JSON.stringify({ ...data, savedAtMs: data.savedAtMs ?? Date.now() }))
    return true
  } catch {
    return false
  }
}

export function loadGame(scope?: StorageScope): SaveData | null {
  promoteOrphanedProgress(scope)
  return loadSeasonSlot(SAVE_KEY, scope)
}

type ValidateCareerCompetition = (config: Record<string, unknown>) => boolean

/** The lazy Career reader provides its competition rules for the separate save slot. */
export function loadCareerSeasonCheckpoint(scope: StorageScope | undefined, validateCareerCompetition: ValidateCareerCompetition): SaveData | null {
  return loadSeasonSlot(CAREER_SEASON_KEY, scope, validateCareerCompetition)
}

export function clearCareerSeason(scope?: StorageScope): void {
  try { localStorage.removeItem(scopedStorageKey(CAREER_SEASON_KEY, scope)) } catch { /* ignore */ }
}

function loadSeasonSlot(key: string, scope?: StorageScope, validateCareerCompetition?: ValidateCareerCompetition): SaveData | null {
  try {
    const raw = localStorage.getItem(scopedStorageKey(key, scope))
    if (!raw) return null
    const parsed = withDraftedFormation(JSON.parse(raw))
    let data = isSaveData(parsed, validateCareerCompetition) ? parsed : null
    if (!data) {
      data = demotedLegacyDailySave(parsed)
      if (!data) return null
      console.warn('[38-0] Daily save predates the engine continuity checkpoints — resuming as a casual run (no ranking submission)')
    }
    if (Boolean(data.config.careerId) !== (key === CAREER_SEASON_KEY)) return null
    // sentinel id: ensures a post-restore rematch counts as a new season
    data.season.id = -1
    data.season.playerForm ??= {} // saves created before the form feature
    return withStoredEngineVersion(data, ['worldCupDraft'])
  } catch {
    return null
  }
}

export function clearSave(scope?: StorageScope): void {
  try { localStorage.removeItem(scopedStorageKey(SAVE_KEY, scope)) } catch { /* ignore */ }
}

// Draft-in-progress snapshot: a half-finished draft survives a reload, an accidental refresh, or the
// redirect to Stripe Checkout (becoming a member mid-draft must NOT lose progress). The full draft
// state is stored — it's self-contained — and cleared once the draft is finished or abandoned.
export interface DraftSnapshot {
  config: GameConfig
  draft: DraftState | null
  rosterDraft: RosterDraftState | null
  dailyTrace?: DailyChallengeTrace | null
  savedAtMs?: number // machine-comparable write stamp; stamped by saveDraftSnapshot
}

const DRAFT_KEY = '38-0:draft-progress'

export function saveDraftSnapshot(snap: DraftSnapshot, scope?: StorageScope): boolean {
  try {
    localStorage.setItem(scopedStorageKey(DRAFT_KEY, scope), JSON.stringify({ ...snap, savedAtMs: snap.savedAtMs ?? Date.now() }))
    return true
  } catch {
    return false
  }
}

export function loadDraftSnapshot(scope?: StorageScope): DraftSnapshot | null {
  try {
    promoteOrphanedProgress(scope)
    const raw = localStorage.getItem(scopedStorageKey(DRAFT_KEY, scope))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (isDraftSnapshot(parsed)) return withStoredEngineVersion(parsed, ['draft', 'rosterDraft'])
    const demoted = demotedLegacyDailyDraftSnapshot(parsed)
    if (demoted) console.warn('[38-0] Daily draft snapshot predates the engine continuity checkpoints — resuming as a casual draft (no ranking submission)')
    return demoted ? withStoredEngineVersion(demoted, ['draft', 'rosterDraft']) : null
  } catch {
    return null
  }
}

export function clearDraftSnapshot(scope?: StorageScope): void {
  try { localStorage.removeItem(scopedStorageKey(DRAFT_KEY, scope)) } catch { /* ignore */ }
}

/**
 * Clears the draft a saved season makes obsolete. A Daily that was started from this season and left
 * on its loading screen keeps its draft: the Home offers it, and a ranked one already used its attempt.
 */
export function clearDraftBehindSeason(season: GameConfig, scope?: StorageScope): void {
  const saved = loadDraftSnapshot(scope)
  if (saved && saved.config.daily !== undefined && !sameDailyRun(saved.config, season)) return
  clearDraftSnapshot(scope)
}

// Promote a completed draft without requiring the large draft deck and season snapshot to coexist
// under localStorage's quota. Both operations are synchronous; if the season write fails, restore
// the exact draft bytes best-effort so the run remains resumable.
export function promoteDraftToGame(data: SaveData, scope?: StorageScope): boolean {
  const draftKey = scopedStorageKey(DRAFT_KEY, scope)
  let draftRaw: string | null
  try {
    draftRaw = localStorage.getItem(draftKey)
    localStorage.removeItem(draftKey)
  } catch {
    return false
  }
  if (saveGame(data, scope)) return true
  if (draftRaw !== null) {
    try { localStorage.setItem(draftKey, draftRaw) } catch { /* keep the pre-existing save */ }
  }
  return false
}

export function saveSummary(scope?: StorageScope): { teamName: string; detail: string; league: League; mode: Mode } | null {
  try {
    promoteOrphanedProgress(scope)
    const raw = localStorage.getItem(scopedStorageKey(SAVE_KEY, scope))
    if (!raw) return null
    const parsed = withDraftedFormation(JSON.parse(raw))
    const data = isSaveData(parsed) ? parsed : demotedLegacyDailySave(parsed)
    if (!data) return null
    const games = data.season.history.length
    // A practice run says so where the Home offers to continue it.
    const role = !countsForRecords(data.config) ? L('Treino', 'Practice', 'Práctica')
      : data.config.manager ? L('Técnico', 'Manager', 'Entrenador') : L('Cartola', 'Armchair', 'Aficionado')
    const gameWord = L(`${games} jogo${games === 1 ? '' : 's'}`, `${games} game${games === 1 ? '' : 's'}`, `${games} partido${games === 1 ? '' : 's'}`)
    const savedAt = data.savedAtMs === undefined ? data.savedAt : formatSaveTimestamp(new Date(data.savedAtMs))
    return {
      teamName: data.config.teamName,
      detail: `${role} · ${gameWord} · ${savedAt}`,
      league: data.config.league,
      mode: data.config.mode,
    }
  } catch {
    return null
  }
}

/**
 * The competitions of the campaign and of the draft this device keeps in progress, read without
 * touching the storage. A Daily Challenge run is not a campaign of the player's own and is left out.
 */
export function campaignsInProgress(scope?: StorageScope): { league: string; mode: string }[] {
  const found: { league: string; mode: string }[] = []
  for (const base of [SAVE_KEY, DRAFT_KEY]) {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(scopedStorageKey(base, scope)) ?? 'null')
      const config = isObject(parsed) && isObject(parsed.config) ? parsed.config : null
      if (!config || config.daily !== undefined) continue
      if (typeof config.league === 'string' && typeof config.mode === 'string') found.push({ league: config.league, mode: config.mode })
    } catch { /* an unreadable slot holds no campaign */ }
  }
  return found
}

// Every menu choice persists as you make it. `modeByLeague` remembers the last format
// chosen for EACH league separately, so switching leagues restores that league's choice
// (the flagship default only applies the first time a league is touched).
export interface MenuPrefs {
  league: League
  modeByLeague: Partial<Record<League, Mode>>
  formationId: string
  style: PlayStyle
  teamName: string
  encyclopedia: boolean
  manager: boolean
  stars: boolean
}

function validLeagueMode(league: unknown, mode: unknown): league is League {
  return isKnownLeague(league) && typeof mode === 'string' && modesForLeague(league).includes(mode as Mode)
}

export function saveMenuPrefs(prefs: MenuPrefs, scope?: StorageScope): void {
  try {
    localStorage.setItem(scopedStorageKey(CONFIG_KEY, scope), JSON.stringify(prefs))
  } catch { /* no persistence, no drama */ }
}

export function loadMenuPrefs(scope?: StorageScope): Partial<MenuPrefs> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(scopedStorageKey(CONFIG_KEY, scope)) ?? '{}')
    if (!isObject(parsed)) return {}
    const prefs: Partial<MenuPrefs> = {}
    if (isKnownLeague(parsed.league)) prefs.league = parsed.league
    if (isObject(parsed.modeByLeague)) {
      const modes: Partial<Record<League, Mode>> = {}
      for (const [league, mode] of Object.entries(parsed.modeByLeague)) {
        if (validLeagueMode(league, mode)) {
          modes[league as League] = mode as Mode
        }
      }
      prefs.modeByLeague = modes
    }
    if (typeof parsed.formationId === 'string' && VALID_FORMATION_IDS.has(parsed.formationId)) prefs.formationId = parsed.formationId
    if (parsed.style === 'defensive' || parsed.style === 'balanced' || parsed.style === 'offensive') prefs.style = parsed.style
    if (typeof parsed.teamName === 'string') prefs.teamName = parsed.teamName
    if (typeof parsed.encyclopedia === 'boolean') prefs.encyclopedia = parsed.encyclopedia
    if (typeof parsed.manager === 'boolean') prefs.manager = parsed.manager
    if (typeof parsed.stars === 'boolean') prefs.stars = parsed.stars
    return prefs
  } catch {
    return {}
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNumberMap(value: unknown): value is Record<string, number> {
  return isObject(value) && Object.values(value).every(isFiniteNumber)
}

function isLocalizedText(value: unknown): boolean {
  return typeof value === 'string' || (
    isObject(value) && typeof value.pt === 'string' && typeof value.en === 'string' && typeof value.es === 'string'
  )
}

function isColors(value: unknown): boolean {
  return isObject(value) && typeof value.primary === 'string' && typeof value.secondary === 'string'
}

function isPosition(value: unknown): boolean {
  return typeof value === 'string' && VALID_POSITIONS.has(value)
}

function isXIEntry(value: unknown): value is XIEntry {
  return isObject(value) && isPosition(value.pos) && typeof value.name === 'string' && isFiniteNumber(value.overall)
}

function isTeamInfo(value: unknown): value is TeamInfo {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || typeof value.shortName !== 'string' ||
      !isColors(value.colors) || !isObject(value.ratings) || !isObject(value.mods)) return false
  const ratings = value.ratings
  const mods = value.mods
  return ['def', 'mid', 'atk', 'overall'].every((key) => isFiniteNumber(ratings[key])) &&
    isFiniteNumber(mods.own) && isFiniteNumber(mods.opp) && isFiniteNumber(value.form) && typeof value.isUser === 'boolean'
}

function isTableRow(value: unknown, teamCount: number): value is SeasonState['table'][number] {
  if (!isObject(value) || !Number.isInteger(value.team) || (value.team as number) < 0 || (value.team as number) >= teamCount) return false
  return ['pts', 'w', 'd', 'l', 'gf', 'ga'].every((key) => Number.isInteger(value[key]) && (value[key] as number) >= 0)
}

function isFixture(value: unknown, teamCount: number): boolean {
  return isObject(value) && Number.isInteger(value.home) && (value.home as number) >= 0 && (value.home as number) < teamCount &&
    Number.isInteger(value.away) && (value.away as number) >= 0 && (value.away as number) < teamCount && value.home !== value.away
}

function fixtureHasTeam(value: unknown, team: number): boolean {
  return isObject(value) && (value.home === team || value.away === team)
}

function isScore(value: unknown): boolean {
  return isObject(value) && Number.isInteger(value.homeGoals) && (value.homeGoals as number) >= 0 &&
    Number.isInteger(value.awayGoals) && (value.awayGoals as number) >= 0
}

function isUserMatch(value: unknown, teamCount: number): boolean {
  if (!isObject(value) || !Number.isInteger(value.opponent) || (value.opponent as number) < 0 || (value.opponent as number) >= teamCount ||
      typeof value.home !== 'boolean' || !isScore(value.score) || typeof value.label !== 'string' ||
      !Array.isArray(value.scorers) || !value.scorers.every((name) => typeof name === 'string') ||
      !Array.isArray(value.oppScorers) || !value.oppScorers.every((name) => typeof name === 'string') || !Array.isArray(value.events)) return false
  if (!value.events.every((event) => isObject(event) && isFiniteNumber(event.minute) &&
      (event.team === 'user' || event.team === 'opp') && typeof event.scorer === 'string')) return false
  if (value.et !== undefined && (!isObject(value.et) || !Number.isInteger(value.et.us) || !Number.isInteger(value.et.them))) return false
  if (value.pens !== undefined && (!isObject(value.pens) || typeof value.pens.won !== 'boolean' ||
      !Number.isInteger(value.pens.us) || !Number.isInteger(value.pens.them))) return false
  if (value.aggregate !== undefined && (!isObject(value.aggregate) || !Number.isInteger(value.aggregate.us) || !Number.isInteger(value.aggregate.them))) return false
  if (value.incidents !== undefined && (!Array.isArray(value.incidents) || !value.incidents.every(isMatchIncident))) return false
  if (value.shootout !== undefined && (!Array.isArray(value.shootout) || !value.shootout.every((kick) =>
    isObject(kick) && (kick.side === 'us' || kick.side === 'them') && typeof kick.taker === 'string' && typeof kick.scored === 'boolean'))) return false
  return value.tieOutcome === undefined || value.tieOutcome === 'advanced' || value.tieOutcome === 'eliminated' || value.tieOutcome === 'champion'
}

function isMatchIncident(value: unknown): boolean {
  if (!isObject(value) || !isFiniteNumber(value.minute) || typeof value.icon !== 'string' || typeof value.text !== 'string') return false
  if (value.team !== undefined && value.team !== 'user' && value.team !== 'opp') return false
  if (value.penalty !== undefined && value.penalty !== 'call' && value.penalty !== 'scored' && value.penalty !== 'missed') return false
  if (value.taker !== undefined && value.taker !== null && typeof value.taker !== 'string') return false
  return ['injuredIdx', 'sentOffIdx', 'arrestedIdx'].every((key) =>
    value[key] === undefined || (Number.isInteger(value[key]) && (value[key] as number) >= 0),
  )
}

function isPickedPlayer(value: unknown): boolean {
  return isObject(value) && typeof value.name === 'string' && isFiniteNumber(value.overall) &&
    typeof value.squadId === 'string' && typeof value.club === 'string' && Number.isInteger(value.year) &&
    isLocalizedText(value.title) && isColors(value.colors) && (value.legacy === undefined || isLocalizedText(value.legacy))
}

function isRosterPlayer(value: unknown): boolean {
  return isObject(value) && typeof value.name === 'string' && Array.isArray(value.pos) && value.pos.length > 0 && value.pos.every(isPosition) &&
    isFiniteNumber(value.overall) && typeof value.club === 'string' && Number.isInteger(value.year) && typeof value.squadId === 'string' &&
    Number.isInteger(value.yellowCards) && (value.yellowCards as number) >= 0 &&
    Number.isInteger(value.suspendedGames) && (value.suspendedGames as number) >= 0 &&
    Number.isInteger(value.injuredGames) && (value.injuredGames as number) >= 0 &&
    isFiniteNumber(value.fatigue) && (value.fatigue as number) >= 0 && (value.fatigue as number) <= 100
}

function isPlayer(value: unknown): boolean {
  return isObject(value) && typeof value.name === 'string' && Array.isArray(value.pos) && value.pos.length > 0 && value.pos.every(isPosition) &&
    isFiniteNumber(value.overall) && isObject(value.facts)
}

function isSquad(value: unknown): boolean {
  return isObject(value) && typeof value.id === 'string' && Number.isInteger(value.year) && typeof value.club === 'string' &&
    typeof value.shortName === 'string' && isLocalizedText(value.title) && isLocalizedText(value.curiosity) && isColors(value.colors) &&
    Array.isArray(value.players) && value.players.length > 0 && value.players.every(isPlayer)
}

function isSquadDeck(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.length > 0 && value.every(isSquad)
}

function isStoredFormation(value: unknown): value is { id: string; name: string; slots: { pos: string; label: string }[] } {
  if (!isObject(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || !Array.isArray(value.slots)) return false
  const canonical = FORMATIONS.find((formation) => formation.id === value.id)
  return !!canonical && value.slots.length === canonical.slots.length && value.slots.every((slot, index) =>
    isObject(slot) && slot.pos === canonical.slots[index].pos && slot.label === canonical.slots[index].label,
  )
}

function validRerollState(value: Record<string, unknown>): boolean {
  return Number.isInteger(value.rerolls) && (value.rerolls as number) >= 0 &&
    Number.isInteger(value.rerollsTotal) && (value.rerollsTotal as number) >= (value.rerolls as number) &&
    Number.isInteger(value.adGated) && (value.adGated as number) >= 0
}

function validOptionalRosterPots(value: Record<string, unknown>): boolean {
  const absent = value.pots === undefined && value.potPos === undefined && value.potSchedule === undefined
  if (absent) return true // legacy linear-deck snapshots
  if (!Array.isArray(value.pots) || value.pots.length === 0 || !value.pots.every(isSquadDeck) ||
      !Array.isArray(value.potPos) || value.potPos.length !== value.pots.length || !Array.isArray(value.potSchedule) || value.potSchedule.length === 0) return false
  const pots = value.pots
  if (!value.potPos.every((position, pot) => Number.isInteger(position) && (position as number) >= -1 && (position as number) < pots[pot].length) ||
      !value.potSchedule.every((pot) => Number.isInteger(pot) && (pot as number) >= 0 && (pot as number) < pots.length)) return false
  return Number.isInteger(value.pot) && (value.pot as number) >= 0 && (value.pot as number) < pots.length &&
    Number.isInteger(value.schedulePos) && (value.schedulePos as number) >= 0 && (value.schedulePos as number) < value.potSchedule.length &&
    typeof value.stars === 'boolean'
}

function isTeamIndex(value: unknown, teamCount: number): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < teamCount
}

function isTie(value: unknown, teamCount: number): boolean {
  if (!isObject(value) || !isTeamIndex(value.a, teamCount) || !isTeamIndex(value.b, teamCount) || value.a === value.b) return false
  if (value.g1 !== undefined && !isScore(value.g1)) return false
  if (value.g2 !== undefined && !isScore(value.g2)) return false
  if (value.winner !== undefined && (!isTeamIndex(value.winner, teamCount) || (value.winner !== value.a && value.winner !== value.b))) return false
  if (value.decidedByCampaign !== undefined && typeof value.decidedByCampaign !== 'boolean') return false
  if (value.decidedByPens !== undefined && typeof value.decidedByPens !== 'boolean') return false
  if (value.pens !== undefined && (!isObject(value.pens) || !Number.isInteger(value.pens.a) || !Number.isInteger(value.pens.b))) return false
  if (value.et !== undefined && (!isObject(value.et) || !Number.isInteger(value.et.a) || !Number.isInteger(value.et.b))) return false
  if (value.aet !== undefined && typeof value.aet !== 'boolean') return false
  return value.shootout === undefined || (Array.isArray(value.shootout) && value.shootout.every((kick) =>
    isObject(kick) && (kick.side === 'a' || kick.side === 'b') && typeof kick.taker === 'string' && typeof kick.scored === 'boolean'))
}

function isTeamIndexArray(value: unknown, teamCount: number): value is number[] {
  return Array.isArray(value) && value.every((index) => isTeamIndex(index, teamCount))
}

function isStageMap(value: unknown, teamCount: number): boolean {
  return isObject(value) && Object.entries(value).every(([stage, indices]) => VALID_STAGES.has(stage) && isTeamIndexArray(indices, teamCount))
}

function isPlayoffs(value: unknown, teamCount: number): boolean {
  if (!isObject(value) || typeof value.stage !== 'string' || !VALID_STAGES.has(value.stage) || (value.leg !== 1 && value.leg !== 2) ||
      !Array.isArray(value.ties) || !value.ties.every((tie) => isTie(tie, teamCount)) ||
      !isTeamIndexArray(value.seedOrder, teamCount) || new Set(value.seedOrder).size !== value.seedOrder.length) return false
  const currentTeams = value.ties.flatMap((tie) => isObject(tie) ? [tie.a, tie.b] : [])
  if (new Set(currentTeams).size !== currentTeams.length) return false
  if (value.entrants !== undefined && !isStageMap(value.entrants, teamCount)) return false
  if (value.bracketLock !== undefined && (typeof value.bracketLock !== 'string' || !VALID_STAGES.has(value.bracketLock))) return false
  return value.rounds === undefined || (Array.isArray(value.rounds) && value.rounds.every((round) =>
    isObject(round) && typeof round.stage === 'string' && VALID_STAGES.has(round.stage) &&
    Array.isArray(round.ties) && round.ties.every((tie) => isTie(tie, teamCount))))
}

function isGroupStage(value: unknown, teamCount: number, userIndex: number, active: boolean): boolean {
  if (!isObject(value) || !Array.isArray(value.groups) || value.groups.length === 0 ||
      !Number.isInteger(value.userGroup) || (value.userGroup as number) < 0 || (value.userGroup as number) >= value.groups.length ||
      !Array.isArray(value.fixtures) || value.fixtures.length === 0 || !Number.isInteger(value.round) ||
      (value.round as number) < 0 || (value.round as number) > value.fixtures.length ||
      (active && (value.round as number) >= value.fixtures.length)) return false
  const groupSize = isObject(value.groups[0]) && Array.isArray(value.groups[0].teams) ? value.groups[0].teams.length : 0
  if (groupSize === 0 || !value.groups.every((group) => {
    if (!isObject(group) || !isTeamIndexArray(group.teams, teamCount) || group.teams.length !== groupSize || new Set(group.teams).size !== groupSize ||
        !Array.isArray(group.table) || group.table.length !== groupSize || !group.table.every((row) => isTableRow(row, groupSize))) return false
    return new Set(group.table.map((row) => row.team)).size === groupSize
  })) return false
  const groupsWithUser = value.groups.filter((group) => isObject(group) && Array.isArray(group.teams) && group.teams.includes(userIndex))
  if (groupsWithUser.length !== 1 || value.groups[value.userGroup as number] !== groupsWithUser[0]) return false
  const userGroup: unknown = groupsWithUser[0]
  const userLocalIndex = isObject(userGroup) && Array.isArray(userGroup.teams) ? userGroup.teams.indexOf(userIndex) : -1
  return userLocalIndex >= 0 && value.fixtures.every((round) =>
    Array.isArray(round) && round.every((fixture) => isFixture(fixture, groupSize)) &&
    round.filter((fixture) => fixtureHasTeam(fixture, userLocalIndex)).length === 1)
}

function isSeasonCalendarFixture(value: unknown, teamCount: number, userIndex: number): boolean {
  if (!isFixture(value, teamCount) || !isObject(value) || !fixtureHasTeam(value, userIndex) ||
      typeof value.label !== 'string' || typeof value.table !== 'boolean') return false
  if (value.tableKey !== undefined && (typeof value.tableKey !== 'string' || !VALID_COMPETITION_KEYS.has(value.tableKey))) return false
  if (value.roundFixtures !== undefined) {
    if (!Array.isArray(value.roundFixtures) || !value.roundFixtures.every((fixture) => isFixture(fixture, teamCount)) ||
        value.roundFixtures.filter((fixture) => fixtureHasTeam(fixture, userIndex)).length !== 1) return false
    const userFixture: unknown = value.roundFixtures.find((fixture) => fixtureHasTeam(fixture, userIndex))
    if (!isObject(userFixture) || userFixture.home !== value.home || userFixture.away !== value.away) return false
  }
  if (value.tieId !== undefined && typeof value.tieId !== 'string') return false
  return value.tieLeg === undefined || value.tieLeg === 1 || value.tieLeg === 2
}

function isCompetitionTables(value: unknown, teamCount: number): boolean {
  return isObject(value) && Object.entries(value).every(([key, table]) =>
    VALID_COMPETITION_KEYS.has(key) && Array.isArray(table) && table.length === teamCount &&
    table.every((row) => isTableRow(row, teamCount)) && new Set(table.map((row) => row.team)).size === teamCount)
}

function isCompetitionTeams(value: unknown, teamCount: number): boolean {
  return isObject(value) && Object.entries(value).every(([key, teams]) =>
    VALID_COMPETITION_KEYS.has(key) && isTeamIndexArray(teams, teamCount))
}

// The format of a regular phase + knockout season and its zone draw: a playable format for this
// field, and two zones that hold every club once (the user in the first).
function validRegularPhaseState(season: Record<string, unknown>, teamCount: number, userIndex: number): boolean {
  const format = season.regularPhase
  if (format === undefined) return season.zones === undefined
  if (season.mode !== 'knockout2002' || !isObject(format) || format.teams !== teamCount) return false
  try {
    regularPhaseShape(format as unknown as RegularPhaseFormat)
  } catch {
    return false
  }
  if (format.zones === 1) return season.zones === undefined
  const zones = season.zones
  return Array.isArray(zones) && zones.length === 2 && zones.every((zone) => isTeamIndexArray(zone, teamCount) && zone.length * 2 === teamCount) &&
    new Set(zones.flat()).size === teamCount && (zones[0] as number[]).includes(userIndex)
}

function validOptionalSeasonState(season: Record<string, unknown>, teamCount: number, userIndex: number): boolean {
  if (!validRegularPhaseState(season, teamCount, userIndex)) return false
  if (season.playoffs !== undefined && !isPlayoffs(season.playoffs, teamCount)) return false
  if (season.groups !== undefined && !isGroupStage(season.groups, teamCount, userIndex, season.phase === 'league')) return false
  if (season.seasonSchedule !== undefined && (!Array.isArray(season.seasonSchedule) || !season.seasonSchedule.every((fixture) => isSeasonCalendarFixture(fixture, teamCount, userIndex)))) return false
  if (season.seasonTables !== undefined && !isCompetitionTables(season.seasonTables, teamCount)) return false
  if (season.seasonCompetitionTeams !== undefined && !isCompetitionTeams(season.seasonCompetitionTeams, teamCount)) return false
  if (season.seasonEliminated !== undefined && (!isObject(season.seasonEliminated) || !Object.entries(season.seasonEliminated).every(([key, eliminated]) =>
    VALID_COMPETITION_KEYS.has(key) && typeof eliminated === 'boolean'))) return false
  if (season.seasonTieScores !== undefined && (!isObject(season.seasonTieScores) || !Object.values(season.seasonTieScores).every((score) =>
    isObject(score) && typeof score.key === 'string' && VALID_COMPETITION_KEYS.has(score.key) &&
    Number.isInteger(score.gf) && (score.gf as number) >= 0 && Number.isInteger(score.ga) && (score.ga as number) >= 0))) return false
  if (season.worldCupTeam !== undefined && !isTeamInfo(season.worldCupTeam)) return false
  if (season.worldCupXI !== undefined && (!Array.isArray(season.worldCupXI) || season.worldCupXI.length === 0 || !season.worldCupXI.every(isXIEntry))) return false
  if ((season.worldCupTeam === undefined) !== (season.worldCupXI === undefined)) return false
  if (season.worldCupDrafted !== undefined && (!Array.isArray(season.worldCupDrafted) || !season.worldCupDrafted.every((name) => typeof name === 'string'))) return false
  if (season.clubPlayerFormBeforeWorldCup !== undefined && !isNumberMap(season.clubPlayerFormBeforeWorldCup)) return false
  if (season.worldCupPlayerForm !== undefined && !isNumberMap(season.worldCupPlayerForm)) return false
  return true
}

function isDailyTraceOp(value: unknown, slotCount: number): boolean {
  return Array.isArray(value) && (
    (value.length === 1 && value[0] === 'r') ||
    (value.length === 3 && value[0] === 'p' && Number.isInteger(value[1]) && value[1] >= 0 && value[1] <= 1_000 &&
      Number.isInteger(value[2]) && value[2] >= 0 && value[2] < slotCount) ||
    // A signed player moved between two slots of the formation ("drag to swap").
    (value.length === 3 && value[0] === 's' && Number.isInteger(value[1]) && value[1] >= 0 && value[1] < slotCount &&
      Number.isInteger(value[2]) && value[2] >= 0 && value[2] < slotCount)
  )
}

function isDailyChallengeTrace(value: unknown, formationId: string): value is DailyChallengeTrace {
  if (!isObject(value) || value.v !== 1 || value.f !== formationId || !VALID_FORMATION_IDS.has(formationId) ||
      (value.s !== 'defensive' && value.s !== 'balanced' && value.s !== 'offensive') ||
      (value.a !== undefined && (!Number.isInteger(value.a) || (value.a as number) <= 0 || (value.a as number) > MAX_DAILY_COUNT)) ||
      (value.e !== undefined && value.e !== 1) || !Array.isArray(value.d) || value.d.length > 80) return false
  const slotCount = FORMATIONS.find((formation) => formation.id === formationId)!.slots.length
  if (!value.d.every((op) => isDailyTraceOp(op, slotCount))) return false
  return value.w === undefined || value.w === 'decline' ||
    (Array.isArray(value.w) && value.w.length <= 80 && value.w.every((op) => isDailyTraceOp(op, slotCount)))
}

function isSaveData(value: unknown, validateCareerCompetition?: ValidateCareerCompetition): value is SaveData {
  if (!isObject(value) || !isGameConfig(value.config, validateCareerCompetition) || !isObject(value.season) || !isObject(value.userTeam)) return false
  const season = value.season
  // The validated config supplies the legal league and mode for this checkpoint.
  if (season.league !== value.config.league || season.mode !== value.config.mode) return false
  if (!Number.isFinite(season.id) || !Number.isInteger(season.userIndex) || !Array.isArray(season.teams) || season.teams.length === 0) return false
  const teamCount = season.teams.length
  if ((season.userIndex as number) < 0 || (season.userIndex as number) >= teamCount || !season.teams.every(isTeamInfo)) return false
  if (!Array.isArray(season.xiByTeam) || season.xiByTeam.length !== teamCount ||
      !season.xiByTeam.every((xi) => Array.isArray(xi) && xi.length > 0 && xi.every(isXIEntry))) return false
  if (!Array.isArray(season.table) || season.table.length !== teamCount || !season.table.every((row) => isTableRow(row, teamCount)) ||
      new Set(season.table.map((row) => row.team)).size !== teamCount) return false
  if (!Array.isArray(season.history) || !season.history.every((match) => isUserMatch(match, teamCount))) return false
  if (!Array.isArray(season.fixtures) || !season.fixtures.every((round) => Array.isArray(round) && round.every((fixture) => isFixture(fixture, teamCount)))) return false
  if (!Number.isInteger(season.round) || (season.round as number) < 0 || typeof season.phase !== 'string' || !VALID_PHASES.has(season.phase)) return false
  if (!isNumberMap(season.goals) || !isNumberMap(season.assists) || (season.playerForm !== undefined && !isNumberMap(season.playerForm))) return false
  const userIndex = season.userIndex as number
  if (!validOptionalSeasonState(season, teamCount, userIndex)) return false
  const scheduleLength = Array.isArray(season.seasonSchedule) ? season.seasonSchedule.length : season.fixtures.length
  const activeLeague = season.phase === 'league'
  if (activeLeague && usesGroupStage(season.mode as Mode)) {
    if (season.groups === undefined || season.round !== 0) return false
  } else if (activeLeague && (season.mode === 'season' || season.mode === 'champions')) {
    if (!Array.isArray(season.seasonSchedule) || (season.round as number) >= season.seasonSchedule.length) return false
  } else if (activeLeague) {
    if ((season.round as number) >= season.fixtures.length) return false
    const activeRound: unknown = season.fixtures[season.round as number]
    if (!Array.isArray(activeRound) || activeRound.filter((fixture) => fixtureHasTeam(fixture, userIndex)).length !== 1) return false
  } else if ((season.round as number) > scheduleLength) return false
  if (season.phase === 'playoffs') {
    if (!isObject(season.playoffs) || !Array.isArray(season.playoffs.ties)) return false
    const activeUserTies = season.playoffs.ties.filter((tie) =>
      isObject(tie) && tie.winner === undefined && (tie.a === userIndex || tie.b === userIndex))
    if (activeUserTies.length !== 1) return false
  }
  const dailyTraceOkay = value.dailyTrace === undefined || value.dailyTrace === null ||
    isDailyChallengeTrace(value.dailyTrace, value.config.formationId)
  const rngStateOkay = value.rngState === undefined || (
    Number.isInteger(value.rngState) && (value.rngState as number) >= 0 && (value.rngState as number) <= 0xffffffff
  )
  const dailyContinuityOkay = value.config.daily === undefined || (
    value.dailyTrace !== undefined && value.dailyTrace !== null && dailyTraceOkay && value.rngState !== undefined && rngStateOkay
  )
  const worldCupDraftOkay = value.worldCupDraft === undefined || value.worldCupDraft === null || isDraftSnapshot({
    config: value.config,
    draft: value.worldCupDraft,
    rosterDraft: null,
    dailyTrace: value.dailyTrace as DailyChallengeTrace | null | undefined,
  })
  return Array.isArray(value.picks) && value.picks.every(isPickedPlayer) &&
    Array.isArray(value.userXI) && value.userXI.length > 0 && value.userXI.every(isXIEntry) &&
    isTeamInfo(value.userTeam) &&
    (value.roster === undefined || (Array.isArray(value.roster) && value.roster.every(isRosterPlayer))) &&
    (value.lineup === undefined || (Array.isArray(value.lineup) && value.lineup.every((index) => index === null || (Number.isInteger(index) && (index as number) >= 0 && (index as number) < (Array.isArray(value.roster) ? value.roster.length : 0))))) &&
    worldCupDraftOkay && dailyTraceOkay && rngStateOkay && dailyContinuityOkay &&
    typeof value.savedAt === 'string' &&
    (value.savedAtMs === undefined || isFiniteNumber(value.savedAtMs))
}

// A campaign without a manager plays its whole season in the formation of its draft. The season
// autosave used to write such a campaign with `config.formationId` '4-3-3' whatever the formation
// was, and a Daily save whose trace then names another formation than its config was refused
// whole: a reload in the middle of the run lost the Daily of the day. Those saves are still on
// players' devices, so read the formation back from what the save keeps of the draft before
// validating it: the Daily trace (what the server replays), else the positions of the eleven.
// Everything else in the save, the body of the trace included, is validated as before.
function withDraftedFormation(value: unknown): unknown {
  if (!isObject(value) || !isObject(value.config) || value.config.manager !== false) return value
  const traced = isObject(value.dailyTrace) ? value.dailyTrace.f : undefined
  const drafted = typeof traced === 'string' && VALID_FORMATION_IDS.has(traced)
    ? traced
    : Array.isArray(value.userXI) && value.userXI.every(isXIEntry) ? formationOfXI(value.userXI)?.id : undefined
  if (drafted === undefined || drafted === value.config.formationId) return value
  return { ...value, config: { ...value.config, formationId: drafted } }
}

// Engine-upgrade grace: a Daily run saved by a build BEFORE the trace/RNG continuity checkpoints has
// `config.daily` but none of the replay material the leaderboard needs. Rejecting it outright would
// silently lose an in-progress run, so demote it instead: strip the Daily identity and the trace and
// resume it as a casual campaign — finishable, just never submitted to the ranking. A PRESENT-but-
// invalid trace is real corruption (not this legacy shape) and stays rejected, as does anything else
// that fails the full validation after the strip.
function demotedLegacyDailySave(value: unknown): SaveData | null {
  if (!isObject(value) || !isObject(value.config) || value.config.daily === undefined) return null
  const traceMissing = value.dailyTrace === undefined || value.dailyTrace === null
  if (!traceMissing && !isDailyChallengeTrace(value.dailyTrace, value.config.formationId as string)) return null
  const config = { ...value.config }
  delete config.daily
  delete config.dailyAttempt
  delete config.dailySlot
  delete config.dailyReplay // a replay is a replay of a Daily: without the Daily the config is refused
  const demoted: Record<string, unknown> = { ...value, config }
  delete demoted.dailyTrace
  return isSaveData(demoted) ? demoted : null
}

function demotedLegacyDailyDraftSnapshot(value: unknown): DraftSnapshot | null {
  if (!isObject(value) || !isObject(value.config) || value.config.daily === undefined) return null
  if (value.dailyTrace !== undefined && value.dailyTrace !== null) return null // only the missing-trace legacy shape demotes
  const config = { ...value.config }
  delete config.daily
  delete config.dailyAttempt
  delete config.dailySlot
  delete config.dailyReplay // a replay is a replay of a Daily: without the Daily the config is refused
  const demoted: Record<string, unknown> = { ...value, config }
  delete demoted.dailyTrace
  return isDraftSnapshot(demoted) ? demoted : null
}

function isDraftSnapshot(value: unknown): value is DraftSnapshot {
  if (!isObject(value) || !isGameConfig(value.config)) return false
  const draft = value.draft
  let draftOkay = draft === null
  if (isObject(draft) && isStoredFormation(draft.formation) && Array.isArray(draft.picks) && Array.isArray(draft.pots) &&
      Array.isArray(draft.potPos) && Array.isArray(draft.potSchedule)) {
    const pots = draft.pots
    draftOkay = draft.picks.length === draft.formation.slots.length && draft.picks.every((pick) => pick === null || isPickedPlayer(pick)) &&
      pots.length > 0 && pots.every(isSquadDeck) && draft.potPos.length === pots.length &&
      draft.potPos.every((position, pot) => Number.isInteger(position) && (position as number) >= -1 && (position as number) < pots[pot].length) &&
      draft.potSchedule.length === draft.picks.length &&
      draft.potSchedule.every((pot) => Number.isInteger(pot) && (pot as number) >= 0 && (pot as number) < pots.length) &&
      Number.isInteger(draft.pot) && (draft.pot as number) >= 0 && (draft.pot as number) < pots.length &&
      isSquad(draft.current) && typeof draft.stars === 'boolean' && validRerollState(draft) &&
      Array.isArray(draft.skipped) && draft.skipped.every((id) => typeof id === 'string')
  }
  const rosterOkay = value.rosterDraft === null || (
    isObject(value.rosterDraft) && Array.isArray(value.rosterDraft.roster) && value.rosterDraft.roster.every(isRosterPlayer) &&
    isSquadDeck(value.rosterDraft.deck) && Number.isInteger(value.rosterDraft.deckPos) &&
    (value.rosterDraft.deckPos as number) >= 0 && (value.rosterDraft.deckPos as number) < value.rosterDraft.deck.length &&
    isSquad(value.rosterDraft.current) && validRerollState(value.rosterDraft) &&
    Number.isInteger(value.rosterDraft.picksInCurrent) && (value.rosterDraft.picksInCurrent as number) >= 0 && (value.rosterDraft.picksInCurrent as number) <= 2 &&
    validOptionalRosterPots(value.rosterDraft)
  )
  const traceOkay = value.dailyTrace === undefined || value.dailyTrace === null || isDailyChallengeTrace(value.dailyTrace, value.config.formationId)
  const dailyHasTrace = value.config.daily === undefined || (value.dailyTrace !== undefined && value.dailyTrace !== null)
  return draftOkay && rosterOkay && traceOkay && dailyHasTrace && (value.draft !== null || value.rosterDraft !== null) &&
    (value.savedAtMs === undefined || isFiniteNumber(value.savedAtMs))
}

// Displaced gameplay is parked, never deleted. A conflict loser (or a bucket cleared aside for a
// terminal adoption) moves to `<key>:orphan`; once the main slot is fully vacant — no save AND no
// draft, so campaigns never mix — the orphan moves back and the run resurfaces on the next load.
const ORPHAN_SUFFIX = ':orphan'

function progressSavedAtMs(raw: string | null): number | null {
  if (raw == null) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isObject(parsed) && isFiniteNumber(parsed.savedAtMs) ? parsed.savedAtMs : null
  } catch {
    return null
  }
}

function promoteOrphanedProgress(scope?: StorageScope): void {
  try {
    const saveKey = scopedStorageKey(SAVE_KEY, scope)
    const draftKey = scopedStorageKey(DRAFT_KEY, scope)
    if (localStorage.getItem(saveKey) != null || localStorage.getItem(draftKey) != null) return
    for (const key of [saveKey, draftKey]) {
      const parked = localStorage.getItem(key + ORPHAN_SUFFIX)
      if (parked == null) continue
      localStorage.setItem(key, parked)
      localStorage.removeItem(key + ORPHAN_SUFFIX)
    }
  } catch { /* orphans stay parked for a later attempt */ }
}

// Terminal adoption support: a FINISHED anonymous campaign stays mounted after sign-in so it can
// submit its Daily result, and its season-over autosave then clears the save slot it now owns
// (see useSeasonAutosave). Park the account's own progress first; promoteOrphanedProgress restores
// it as soon as the slot is vacant again, so the account's campaign is never lost.
export function preserveAccountGameProgress(userId: string): void {
  for (const base of [SAVE_KEY, DRAFT_KEY]) {
    try {
      const key = scopedStorageKey(base, userId)
      const value = localStorage.getItem(key)
      if (value == null) continue
      localStorage.setItem(key + ORPHAN_SUFFIX, value)
      localStorage.removeItem(key)
    } catch { /* keep the main copy when the backup cannot be written */ }
  }
}

export function claimAnonymousDailyProgress(userId: string): void {
  const anonymousPlayed = readDailyPlayed(null)
  const anonymousStreak = readDailyStreak(null)
  const hasAnonymous = Object.keys(anonymousPlayed).length > 0 || anonymousStreak.current > 0 || anonymousStreak.best > 0
  if (!hasAnonymous) return
  const played = mergeDailyPlayed(readDailyPlayed(userId), anonymousPlayed)
  const streak = mergeStreak(readDailyStreak(userId), anonymousStreak)
  const playedWritten = writeDailyPlayed(played, userId)
  const streakWritten = writeDailyStreak(streak, userId)
  if (!playedWritten || !streakWritten) return
  localStorage.removeItem(scopedStorageKey(PLAYED_KEY, null))
  localStorage.removeItem(scopedStorageKey(STREAK_KEY, null))
}

export interface AnonymousGameClaimResult {
  userId: string
  progressClaimed: boolean
  progressConflict: boolean
  safeToAdoptInMemory: boolean
}

// Auth adopts a session before App's owner-switch effect runs. Keep the result available until App
// acknowledges the new owner; React StrictMode may invoke that effect twice before the state update
// commits, so a destructive one-shot `take` would be unsafe. A passive autosave from the last
// anonymous render can also flush after the synchronous claim. Remember only source keys whose
// account/orphan copies are already durable so acknowledgement can safely remove that stale rewrite.
interface PendingAnonymousGameClaim {
  result: AnonymousGameClaimResult
  consumedAnonymousKeys: string[]
}

let pendingAnonymousGameClaim: PendingAnonymousGameClaim | null = null

export function pendingAnonymousGameClaimResult(userId: string): AnonymousGameClaimResult | null {
  return pendingAnonymousGameClaim?.result.userId === userId ? pendingAnonymousGameClaim.result : null
}

export function clearAnonymousGameClaimResult(userId: string): void {
  if (pendingAnonymousGameClaim?.result.userId !== userId) return
  for (const key of pendingAnonymousGameClaim.consumedAnonymousKeys) {
    try { localStorage.removeItem(key) } catch { /* the durable account/orphan copy remains */ }
  }
  pendingAnonymousGameClaim = null
}

// Transfer a current anonymous run into the first account that signs in. Save + draft are treated as
// one progress bucket. When BOTH sides own progress, the most RECENT bucket wins (savedAtMs stamp)
// and the loser parks under ':orphan' — campaigns are never mixed and gameplay data is never
// deleted. Preferences are independent and fill only an empty account preference slot.
export function claimAnonymousGameProgress(userId: string): AnonymousGameClaimResult {
  const result: AnonymousGameClaimResult = {
    userId,
    progressClaimed: false,
    progressConflict: false,
    safeToAdoptInMemory: false,
  }
  const progressKeys = [SAVE_KEY, DRAFT_KEY]
  const consumedAnonymousKeys: string[] = []

  try {
    const anonymousProgress = progressKeys.map((base) => ({
      anonymousKey: scopedStorageKey(base, null),
      userKey: scopedStorageKey(base, userId),
      value: localStorage.getItem(scopedStorageKey(base, null)),
      userValue: localStorage.getItem(scopedStorageKey(base, userId)),
    }))
    const hasAnonymousProgress = anonymousProgress.some((entry) => entry.value != null)
    const hasAccountProgress = anonymousProgress.some((entry) => entry.userValue != null)
    // A terminal campaign has already cleared its anonymous save. It can still remain mounted and
    // submit its result after sign-in, but only when the destination has no save or draft to protect.
    result.safeToAdoptInMemory = !hasAccountProgress

    if (hasAnonymousProgress && hasAccountProgress) {
      result.progressConflict = true
      // Two different runs claim the same slot. The most recently written bucket wins; the loser is
      // parked under ':orphan' (promoted back once the slot frees up) instead of being deleted.
      // Unstamped data predates the stamp: an unstamped account bucket loses to a live anonymous
      // run, but an unstamped anonymous bucket never displaces a stamped account campaign.
      const newestStamp = (values: (string | null)[]) => values.reduce<number | null>((newest, raw) => {
        const stamp = progressSavedAtMs(raw)
        if (stamp === null) return newest
        return newest === null ? stamp : Math.max(newest, stamp)
      }, null)
      const anonymousStamp = newestStamp(anonymousProgress.map((entry) => entry.value))
      const accountStamp = newestStamp(anonymousProgress.map((entry) => entry.userValue))
      const accountWins = accountStamp !== null && (anonymousStamp === null || accountStamp > anonymousStamp)
      if (accountWins) {
        for (const entry of anonymousProgress) {
          if (entry.value == null) continue
          let parked = false
          try {
            localStorage.setItem(entry.userKey + ORPHAN_SUFFIX, entry.value)
            parked = true
          } catch { /* keep the anonymous source when the backup cannot be written */ }
          if (parked) {
            consumedAnonymousKeys.push(entry.anonymousKey)
            try { localStorage.removeItem(entry.anonymousKey) } catch { /* best effort */ }
          }
        }
      } else {
        // The live anonymous run is newer: park the whole account bucket, then move the anonymous
        // bucket in (removing account leftovers the anonymous side does not carry — never mix).
        let accountParked = true
        try {
          for (const entry of anonymousProgress) {
            if (entry.userValue != null) localStorage.setItem(entry.userKey + ORPHAN_SUFFIX, entry.userValue)
          }
        } catch {
          accountParked = false // never overwrite an account run that has no backup copy
        }
        if (accountParked) {
          try {
            for (const entry of anonymousProgress) {
              if (entry.value == null) localStorage.removeItem(entry.userKey)
              else localStorage.setItem(entry.userKey, entry.value)
            }
            result.progressClaimed = true
            result.safeToAdoptInMemory = true
          } catch {
            // Quota mid-move: restore the account bucket best-effort; the anonymous source is intact.
            for (const entry of anonymousProgress) {
              try {
                if (entry.userValue != null) localStorage.setItem(entry.userKey, entry.userValue)
                else localStorage.removeItem(entry.userKey)
              } catch { /* best effort */ }
            }
          }
          if (result.progressClaimed) {
            for (const entry of anonymousProgress) {
              if (entry.value == null) continue
              consumedAnonymousKeys.push(entry.anonymousKey)
              try { localStorage.removeItem(entry.anonymousKey) } catch { /* best effort */ }
            }
          }
        }
      }
    } else if (hasAnonymousProgress) {
      const written: string[] = []
      try {
        for (const entry of anonymousProgress) {
          if (entry.value == null) continue
          localStorage.setItem(entry.userKey, entry.value)
          written.push(entry.userKey)
        }
        result.progressClaimed = true
      } catch {
        // Roll back any new account copies and retain the anonymous source when a quota/storage write
        // fails. This favors resumability over a partially mixed account bucket.
        result.safeToAdoptInMemory = false
        for (const key of written) {
          try { localStorage.removeItem(key) } catch { /* best effort */ }
        }
      }
      if (result.progressClaimed) {
        // Source cleanup cannot be part of a localStorage transaction. Once every account write has
        // succeeded, keep the account copy even if an individual best-effort source removal fails;
        // that avoids turning a cleanup exception into data loss.
        for (const entry of anonymousProgress) {
          if (entry.value == null) continue
          consumedAnonymousKeys.push(entry.anonymousKey)
          try { localStorage.removeItem(entry.anonymousKey) } catch { /* best effort */ }
        }
      }
    }
  } catch {
    // Storage access itself can be denied. Leave both buckets untouched and let App isolate owners.
  }

  try {
    const anonymousKey = scopedStorageKey(CONFIG_KEY, null)
    const userKey = scopedStorageKey(CONFIG_KEY, userId)
    const anonymous = localStorage.getItem(anonymousKey)
    if (anonymous != null) {
      if (localStorage.getItem(userKey) == null) localStorage.setItem(userKey, anonymous)
      localStorage.removeItem(anonymousKey)
    }
  } catch {
    // Keep anonymous preferences intact if the account copy cannot be written.
  }

  pendingAnonymousGameClaim = { result, consumedAnonymousKeys }
  return result
}

function isDailyRematchRun(value: unknown): boolean {
  return isObject(value) && typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 64 &&
    typeof value.rivalName === 'string' && value.rivalName.length <= 64
}

function isGameConfig(value: unknown, validateCareerCompetition?: ValidateCareerCompetition): value is GameConfig {
  if (!isObject(value)) return false
  const leagueModeOk = value.careerCompetition === undefined
    ? validLeagueMode(value.league, value.mode)
    : isKnownLeague(value.league) && validateCareerCompetition?.(value) === true
  return leagueModeOk &&
    typeof value.formationId === 'string' && VALID_FORMATION_IDS.has(value.formationId) &&
    (value.style === 'defensive' || value.style === 'balanced' || value.style === 'offensive') &&
    typeof value.teamName === 'string' && typeof value.encyclopedia === 'boolean' &&
    typeof value.manager === 'boolean' && typeof value.stars === 'boolean' &&
    (value.paid === undefined || typeof value.paid === 'boolean') &&
    (value.seed === undefined || (Number.isInteger(value.seed) && (value.seed as number) >= 0)) &&
    (value.daily === undefined || (Number.isInteger(value.daily) && (value.daily as number) > 0 && (value.daily as number) <= MAX_DAILY_DAY)) &&
    (value.dailyAttempt === undefined || (Number.isInteger(value.dailyAttempt) && (value.dailyAttempt as number) > 0 && (value.dailyAttempt as number) <= MAX_DAILY_COUNT)) &&
    (value.dailySlot === undefined || value.dailySlot === 'x') &&
    // A replay is always a replay of a Daily. An unknown kind is another build's: not resumed. A
    // rematch run without the row it answers could never send its result: not resumed either.
    (value.dailyReplay === undefined ||
      ((value.dailyReplay === 'archive' || value.dailyReplay === 'rematch') && value.daily !== undefined)) &&
    (value.dailyReplay === 'rematch' ? isDailyRematchRun(value.dailyRematch) : value.dailyRematch === undefined) &&
    (value.challenge === undefined || typeof value.challenge === 'boolean') &&
    (value.careerId === undefined
      ? value.careerCompetition === undefined && value.careerResults === undefined
      : typeof value.careerId === 'string' && value.careerId.length > 0 && value.careerId.length <= 100 &&
        value.daily === undefined && value.challenge !== true && value.practice !== true &&
        (value.careerCompetition === undefined
          ? value.league === 'brasileirao' && value.mode === 'season' && value.careerResults === undefined
          : value.manager === true)) &&
    // A practice run is never a Daily: the two marks together are no config of the game.
    (value.practice === undefined || (value.practice === true && value.daily === undefined)) &&
    (value.engineVersion === undefined || (Number.isInteger(value.engineVersion) && (value.engineVersion as number) > 0))
}
