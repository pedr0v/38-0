import { dailyDuelDayIndexForDate } from './data/dailyDuels'
import { fetchPublishedDailyAgenda, type DailyAgendaEntry } from './dailyAgenda'
import { loadDailyDuel } from './dailyDuelNames'
import {
  dailyChallengeDateIso,
  shouldReplaceDailyChallengeScore,
  type DailyChallengeScoreFields,
} from './dailyLeaderboard'
import { DAILY_REPLAY_ATTEMPT } from './dailyReplayRun'
import {
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  challengeDayIndex,
  dailyChallengeFor,
  dailyEncyclopediaForChallenge,
  type DailyChallenge,
  type DailyDuel,
} from './engine/daily'
import { PREVIOUS_ENGINE_VERSION, isSupportedEngineVersion } from './engine/engineVersion'
import { dailyEngineVersion, engineVersionStartsAtMs } from './engineSchedule'
import { dailyChallengeAccess } from './entitlements'
import { loadMenuPrefs } from './persistence'
import type { GameConfig } from './screens/Home'
import { scopedStorageKey, type StorageScope } from './storageScope'

// The archive of past Daily Challenges, a Patrono perk: any past Daily of the main slot, played
// again as practice (src/dailyReplayRun.ts). Nothing here reaches the server except one read of
// what was published for the day about to start.

/**
 * The first Daily each engine version played from its opening to its end, by date. A day replays
 * exactly only on the engine and the squads it was played with, and the build keeps those of
 * PREVIOUS_ENGINE_VERSION and ENGINE_VERSION alone. `engineVersionForDailyDay` answers "the
 * previous version" for every older day, so the first day of that version has to be written down:
 * v7 went live during 2 October 2026, and its first whole Daily opened on the 3rd. A new previous
 * version needs its line here (tests/daily-archive.test.ts asks for it); without one the archive
 * starts at the first day of ENGINE_VERSION.
 */
const ENGINE_FIRST_DAILY_DATE: Readonly<Record<number, string>> = { 7: '2026-10-03' }

/** How many days the list shows before "Ver mais". */
export const DAILY_ARCHIVE_PAGE_SIZE = 30

/**
 * How many days before today the server still takes a ranked run of the main slot
 * (`daily-challenge-submit`: `challengeMs < todayUtcMs - (2 * DAY_MS)` is refused). A day inside
 * that window is not an archive day: a ranked run of it can still be open on another device, and
 * a replay would show its pots, its Duel and its opponents before that run ends.
 * tests/daily-archive.test.ts reads the server line.
 */
export const DAILY_RANKED_DAYS_BACK = 2

/** The oldest day the archive offers: the first whole Daily of the oldest version this build plays. */
export function dailyArchiveFirstDay(): number {
  const known = ENGINE_FIRST_DAILY_DATE[PREVIOUS_ENGINE_VERSION]
  const first = known ? dailyDuelDayIndexForDate(known) : challengeDayIndex(engineVersionStartsAtMs())
  // Before the Duel there were several Dailies a day, one per pool: never an archive day.
  return Math.max(first, DAILY_DUEL_CUTOVER_DAY_INDEX)
}

/**
 * The main-slot Daily of a day when this build replays it exactly as it was, else null: a day from
 * `dailyArchiveFirstDay` up to today, on an engine version this build still plays, of a competition
 * this build can enter (a store binary may not declare it). Every replay asks this, whatever its
 * kind (src/dailyReplayRun.ts).
 */
export function dailyReplayChallenge(day: number, now: number): DailyChallenge | null {
  if (day < dailyArchiveFirstDay() || day > challengeDayIndex(now)) return null
  if (!isSupportedEngineVersion(dailyEngineVersion(day))) return null
  // From the Duel on the pool comes from the day, and the group asked for is ignored.
  const challenge = dailyChallengeFor('br', day)
  return dailyChallengeAccess(challenge.league, challenge.mode, true, now).canEnter ? challenge : null
}

/**
 * The past Dailies this build replays, newest first: the main slot of every day from the first one
 * the ranking no longer takes (`DAILY_RANKED_DAYS_BACK`) back to `dailyArchiveFirstDay`, without
 * the days `dailyReplayChallenge` leaves out. Today's Daily is never here: it is played on the
 * Home, ranked.
 */
export function dailyArchiveDays(now: number): DailyChallenge[] {
  const first = dailyArchiveFirstDay()
  const days: DailyChallenge[] = []
  for (let day = challengeDayIndex(now) - DAILY_RANKED_DAYS_BACK - 1; day >= first; day--) {
    const challenge = dailyReplayChallenge(day, now)
    if (challenge) days.push(challenge)
  }
  return days
}

/** True when the archive offers that Daily now. The start of a replay asks again (App's `handleStart`). */
export function dailyArchiveHolds(dailyNumber: number, now: number): boolean {
  return dailyArchiveDays(now).some((day) => day.number === dailyNumber)
}

/** The team name a replay starts with: the one of the menu, else the nickname of the account. */
export function dailyReplayTeamName(scope: StorageScope | undefined, displayName: string | null | undefined): string {
  return (loadMenuPrefs(scope).teamName ?? '').trim() || (displayName ?? '').trim().slice(0, 24)
}

/** The config that starts the archive run of a day: the Daily of that day, as a replay. */
export function dailyArchiveConfig(challenge: DailyChallenge, teamName: string): GameConfig {
  return {
    league: challenge.league,
    mode: challenge.mode,
    formationId: challenge.formationId,
    style: challenge.style,
    teamName,
    // Every archive day is past the gate where the seed decides the edition; no menu choice applies.
    encyclopedia: dailyEncyclopediaForChallenge(challenge, false),
    manager: false,
    stars: challenge.stars,
    seed: challenge.seed,
    daily: challenge.number,
    dailyAttempt: DAILY_REPLAY_ATTEMPT,
    dailyReplay: 'archive',
  }
}

/**
 * `same`: the server published for that day exactly what this build deals. `differs`: it published
 * something else, so the day cannot be replayed as it was. `unknown`: nothing to compare with
 * (offline, slow, or a day without a published row).
 */
export type DailyArchiveCheck = 'same' | 'differs' | 'unknown'

function samePublishedDuel(published: unknown, local: DailyDuel | null): boolean {
  if (published === null || published === undefined) return local === null
  if (!local || typeof published !== 'object') return false
  const row = published as Record<string, unknown>
  return (['A', 'B'] as const).every((side) => {
    const player = row[side]
    if (!player || typeof player !== 'object') return false
    const { squadId, playerName, overall } = player as Record<string, unknown>
    return squadId === local[side].squadId && playerName === local[side].playerName && overall === local[side].overall
  })
}

function samePublishedDay(entry: DailyAgendaEntry, challenge: DailyChallenge, duel: DailyDuel | null): boolean {
  return entry.dayIndex === challenge.dayIndex && entry.dailyNumber === challenge.number &&
    entry.pool === challenge.group && entry.league === challenge.league && entry.mode === challenge.mode &&
    entry.formationId === challenge.formationId && entry.style === challenge.style &&
    entry.seed === challenge.seed && entry.stars === challenge.stars &&
    entry.encyclopedia === challenge.encyclopedia && samePublishedDuel(entry.duel, duel)
}

/**
 * Compares the day this build derives with the row the server published for it (`daily_agenda`).
 * The agenda of a day depends on the duels curated before it, so a build can derive another one;
 * the published row is what the players of that day got. Never rejects: a failed read or a pool
 * that does not load is `unknown`.
 */
export async function confirmDailyArchiveDay(challenge: DailyChallenge): Promise<DailyArchiveCheck> {
  try {
    const agenda = await fetchPublishedDailyAgenda(dailyChallengeDateIso(challenge.dayIndex))
    const entry = agenda.status === 'published' ? agenda.entries.main : null
    if (!entry) return 'unknown'
    return samePublishedDay(entry, challenge, await loadDailyDuel(challenge)) ? 'same' : 'differs'
  } catch {
    return 'unknown'
  }
}

/** The best result this device made in the archive run of a Daily. */
export type DailyArchiveResult = DailyChallengeScoreFields

const ARCHIVE_RESULTS_KEY = '38-0:daily-archive'

function validResult(value: unknown): value is DailyArchiveResult {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return (['points', 'wins', 'draws', 'losses', 'goalDifference'] as const).every((key) => Number.isInteger(row[key])) &&
    (row.finalPosition === null || Number.isInteger(row.finalPosition)) &&
    typeof row.wonTitle === 'boolean' && typeof row.isPerfect === 'boolean'
}

/** The archive results of this device, by Daily number. Read by the archive screen only. */
export function loadDailyArchiveResults(scope?: StorageScope): Record<number, DailyArchiveResult> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(scopedStorageKey(ARCHIVE_RESULTS_KEY, scope)) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const results: Record<number, DailyArchiveResult> = {}
    for (const [key, value] of Object.entries(parsed)) {
      const number = Number(key)
      if (Number.isInteger(number) && number > 0 && validResult(value)) results[number] = value
    }
    return results
  } catch {
    return {}
  }
}

/**
 * Keeps the result of a finished archive run when it beats the one stored for that Daily (the order
 * of the Daily ranking). It lives in a key of its own, on this device: no trophy, record, streak or
 * cloud copy reads it.
 */
export function recordDailyArchiveResult(dailyNumber: number, result: DailyArchiveResult, scope?: StorageScope): void {
  const results = loadDailyArchiveResults(scope)
  const stored = results[dailyNumber]
  if (stored && !shouldReplaceDailyChallengeScore(result, stored)) return
  results[dailyNumber] = result
  try {
    localStorage.setItem(scopedStorageKey(ARCHIVE_RESULTS_KEY, scope), JSON.stringify(results))
  } catch { /* no persistence: the row stays without its mark */ }
}
