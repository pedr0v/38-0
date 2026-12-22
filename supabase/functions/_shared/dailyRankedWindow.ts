// The days a ranked Daily run is taken, for the function that takes it (daily-challenge-submit) and
// the one that settles it afterwards (leaderboard-verify). Each slot has its own clock: the main
// Daily turns at 03:00 UTC, the extra at 15:00 UTC.
// @deno-types="./engineBundle.d.ts"
import { challengeDayIndex } from './engineBundle.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const EXTRA_ROLLOVER_MS = 15 * 60 * 60 * 1000

// How many days before the current one of its slot a run is still taken: one that starts before the
// rollover and ends after it is an honest late run, in both slots. The client keeps the same number
// (src/dailyLeaderboard.ts); tests/daily-challenge-submit-behavior.test.ts holds this side to it.
export const DAILY_RANKED_DAYS_BACK = 2

export function currentDailyDayIndex(slot: 'main' | 'extra', nowMs: number): number {
  // The engine's day index owns rollover semantics (including the one-off early opening of the
  // first Duel day). Hand-rolling `now - 3h` here rejected early-window submissions as "future".
  return slot === 'extra' ? Math.floor((nowMs - EXTRA_ROLLOVER_MS) / DAY_MS) : challengeDayIndex(nowMs)
}

export function isDailyDayTaken(dayIndex: number, slot: 'main' | 'extra', nowMs: number): boolean {
  const current = currentDailyDayIndex(slot, nowMs)
  return dayIndex <= current && dayIndex >= current - DAILY_RANKED_DAYS_BACK
}

/**
 * The days leaderboard-verify looks at, newest first: every day a run of either slot is taken for at
 * `nowMs`. From 03:00 to 15:00 UTC the extra is a day behind the main Daily, hence one day more than
 * the main window. It stays for the rest of the day, so that a run taken just before 15:00 UTC is
 * still settled after it.
 */
export function dailyVerifyDates(nowMs: number): string[] {
  const newest = currentDailyDayIndex('main', nowMs)
  return Array.from({ length: DAILY_RANKED_DAYS_BACK + 2 }, (_, back) => new Date((newest - back) * DAY_MS).toISOString().slice(0, 10))
}
