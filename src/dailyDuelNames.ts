import type { DailyChallengeSlot } from './dailyLeaderboard'
import { loadPool } from './data/squads'
import { dailyEngineVersion } from './engineSchedule'
import { resolveDailyDuel, resolveDailyExtraDuel, type DailyChallenge, type DailyDuel } from './engine/daily'
import { isCupMode } from './engine/sim'

export type DailyDuelNames = {
  dayIndex: number
  slot: DailyChallengeSlot
  A: string
  B: string
}

export function scheduledDailyDuelNames(
  challenge: DailyChallenge,
  slot: DailyChallengeSlot = 'main',
): DailyDuelNames | null {
  return scheduledDuelNames(challenge.duel?.scheduled, challenge.dayIndex, slot)
}

export function scheduledDuelNames(
  scheduled: NonNullable<DailyChallenge['duel']>['scheduled'],
  dayIndex: number,
  slot: DailyChallengeSlot = 'main',
): DailyDuelNames | null {
  return scheduled
    ? {
        dayIndex,
        slot,
        A: scheduled.A.flag ? `${scheduled.A.flag} ${scheduled.A.playerName}` : scheduled.A.playerName,
        B: scheduled.B.flag ? `${scheduled.B.playerName} ${scheduled.B.flag}` : scheduled.B.playerName,
      }
    : null
}

// The duel of a day as its draft opens it, resolved from the squad pool (a lazy chunk). Null on a
// day without a duel.
export async function loadDailyDuel(
  challenge: DailyChallenge,
  slot: DailyChallengeSlot = 'main',
): Promise<DailyDuel | null> {
  if (!challenge.duel) return null
  // Season drafts start from the league's base pool; its cup pool is only for mid-season opponents.
  // Resolve the forced Daily duel from that same base pool so the opening A/B pick exists in-draft.
  // The pool of the day's engine version: the duel of the day v8 starts is drawn from the v8 pool.
  const squads = await loadPool(
    challenge.duel.pool,
    challenge.mode === 'season' ? false : isCupMode(challenge.mode),
    dailyEngineVersion(challenge.dayIndex),
  )
  return slot === 'extra'
    ? resolveDailyExtraDuel(challenge.dayIndex, squads)
    : resolveDailyDuel(challenge.dayIndex, squads)
}

// The names of a duel, the way the Home shows them. A scheduled day has them in its plan; any other
// day reads them from the squad pool. The build runs this same function to write the table of the
// coming days (src/dailyDuelNamesTable.ts).
export async function loadDailyDuelNames(
  challenge: DailyChallenge,
  slot: DailyChallengeSlot = 'main',
): Promise<DailyDuelNames | null> {
  const scheduled = scheduledDailyDuelNames(challenge, slot)
  if (scheduled) return scheduled
  const duel = await loadDailyDuel(challenge, slot)
  return duel ? { dayIndex: challenge.dayIndex, slot, A: duel.A.playerName, B: duel.B.playerName } : null
}

/** One day of one slot: the two names, or null when the table has nothing to add (no duel that day,
 *  or a scheduled duel, whose names are already in the plan). */
export type DailyDuelNamesTableEntry = readonly [A: string, B: string] | null

/** The pool-read duel names of a run of days, written by the build. `from` is the day index of the
 *  first entry of both lists (the main slot rolls at 03:00 UTC, the extra one at 15:00 UTC). */
export type DailyDuelNamesTable = {
  from: number
  main: readonly DailyDuelNamesTableEntry[]
  extra: readonly DailyDuelNamesTableEntry[]
}

// What the table says about a day of a slot, for the first render of an unscheduled duel. Null when
// it has no entry (a day outside its window, a build without a table): the card then waits for the
// squad pool, as it did before the table.
export function tabledDailyDuelNames(
  table: DailyDuelNamesTable | null,
  dayIndex: number,
  slot: DailyChallengeSlot = 'main',
): DailyDuelNames | null {
  const entry = table ? (slot === 'extra' ? table.extra : table.main)[dayIndex - table.from] : null
  return entry ? { dayIndex, slot, A: entry[0], B: entry[1] } : null
}
