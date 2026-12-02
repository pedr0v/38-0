// Build-time only: the app never imports this module. The Vite plugin (vite.daily-duel-names.ts)
// runs it to write the table that replaces src/dailyDuelNamesTable.ts.
import {
  loadDailyDuelNames,
  scheduledDailyDuelNames,
  tabledDailyDuelNames,
  type DailyDuelNamesTable,
  type DailyDuelNamesTableEntry,
} from './dailyDuelNames'
import type { DailyChallengeSlot } from './dailyLeaderboard'
import {
  challengeDayIndex,
  dailyChallengeFor,
  dailyExtraChallengeFor,
  msUntilNextChallenge,
  type DailyChallenge,
} from './engine/daily'

/** How many days ahead of the build date the table covers. */
export const DAILY_DUEL_NAMES_TABLE_DAYS = 60

// The Home shows the main slot of the current day, and the extra slot of the day before, of the
// current day or of the next one (it rolls at 15:00 UTC and shows the next one while it is locked).
// So the table starts one day before the build date and ends one day after the last day it covers.
export function dailyDuelNamesTableWindow(nowMs: number): { from: number; days: number } {
  return { from: challengeDayIndex(nowMs) - 1, days: DAILY_DUEL_NAMES_TABLE_DAYS + 2 }
}

export type DailyDuelNamesTableError = (dayIndex: number, slot: DailyChallengeSlot, error: unknown) => void

async function entryFor(
  challenge: DailyChallenge | null,
  slot: DailyChallengeSlot,
  onError: DailyDuelNamesTableError | undefined,
): Promise<DailyDuelNamesTableEntry> {
  // A scheduled duel has its names in the plan: the Home never asks the table for it.
  if (!challenge?.duel || challenge.duel.scheduled) return null
  try {
    const names = await loadDailyDuelNames(challenge, slot)
    return names ? [names.A, names.B] : null
  } catch (error) {
    if (!onError) throw error
    onError(challenge.dayIndex, slot, error)
    return null
  }
}

/** Without `onError` a day that fails to resolve throws; with it, the day is reported and left out. */
export async function buildDailyDuelNamesTable(
  from: number,
  days: number,
  onError?: DailyDuelNamesTableError,
): Promise<DailyDuelNamesTable> {
  const main: DailyDuelNamesTableEntry[] = []
  const extra: DailyDuelNamesTableEntry[] = []
  for (let dayIndex = from; dayIndex < from + days; dayIndex++) {
    // The Daily has been one challenge for every pool since the Duel cutover: the group is ignored.
    main.push(await entryFor(dailyChallengeFor('br', dayIndex), 'main', onError))
    extra.push(await entryFor(dailyExtraChallengeFor(dayIndex), 'extra', onError))
  }
  return { from, main, extra }
}

/** A day of the main slot the way the first render of the Home shows it: the two names of its
 *  title, and the instants between which it is the Daily of the day. */
export type DailyDuelMainDay = { dayIndex: number; opensAt: number; closesAt: number; names: readonly [string, string] }

const DAY_MS = 24 * 3_600_000

// Asked to the engine's clock, so the rollover hour stays written in one place: at 00:00 UTC of a
// day index the Daily is still the one of the day before.
function mainDayOpensAt(dayIndex: number): number {
  const midnight = dayIndex * DAY_MS
  return midnight + msUntilNextChallenge(midnight)
}

/** The main-slot days of a table that have a duel title: the names of a scheduled duel come from
 *  its plan, the others from the table. A day the table left out is left out here too. */
export function dailyDuelMainDays(table: DailyDuelNamesTable): DailyDuelMainDay[] {
  return table.main.flatMap((_, offset) => {
    const dayIndex = table.from + offset
    const names = scheduledDailyDuelNames(dailyChallengeFor('br', dayIndex)) ?? tabledDailyDuelNames(table, dayIndex)
    return names
      ? [{ dayIndex, opensAt: mainDayOpensAt(dayIndex), closesAt: mainDayOpensAt(dayIndex + 1), names: [names.A, names.B] as const }]
      : []
  })
}
