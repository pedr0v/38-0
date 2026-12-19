import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfigFromFile, type Plugin, type PluginOption } from 'vite'

// One pool can be made to fail, to stand for a day whose duel does not resolve.
const brokenPool = vi.hoisted(() => ({ league: null as string | null }))

vi.mock('../src/data/squads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/data/squads')>()
  return {
    ...actual,
    loadPool: async (...args: Parameters<typeof actual.loadPool>) => {
      if (args[0] === brokenPool.league) throw new Error(`pool ${args[0]} is broken`)
      return actual.loadPool(...args)
    },
  }
})

import { tabledDailyDuelNames, type DailyDuelNamesTable } from '../src/dailyDuelNames'
import { DAILY_DUEL_NAMES_TABLE } from '../src/dailyDuelNamesTable'
import {
  DAILY_DUEL_NAMES_TABLE_DAYS,
  buildDailyDuelNamesTable,
  dailyDuelNamesTableWindow,
} from '../src/dailyDuelNamesTableBuild'
import {
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  dailyDuelDayIndexForDate,
  resolveDailyDuel,
  resolveDailyExtraDuel,
} from '../src/data/dailyDuels'
import { loadPool } from '../src/data/squads'
import {
  challengeDayIndex,
  dailyChallengeFor,
  dailyExtraChallengeFor,
  extraChallengeDayIndex,
  type DailyChallenge,
} from '../src/engine/daily'
import { isCupMode } from '../src/engine/sim'
import { computeDailyDuelNamesTable, dailyDuelNamesTable } from '../vite.daily-duel-names'
import { ENGINE_VERSION } from '../src/engine/engineVersion'

const ROOT = resolve(__dirname, '..')
const HOUR = 3_600_000
const DAY = 24 * HOUR
// A build made on 2026-11-18, mid-afternoon in Brasília.
const BUILD_NOW = Date.UTC(2026, 10, 18, 18, 30, 0)

// What the Home resolves once the squad pool has landed, written out here on purpose: the table has
// to give this same answer for the day, whatever the build does to get it.
async function resolvedAtRuntime(challenge: DailyChallenge | null, slot: 'main' | 'extra'): Promise<[string, string] | null> {
  if (!challenge?.duel || challenge.duel.scheduled) return null
  const squads = await loadPool(challenge.duel.pool, challenge.mode === 'season' ? false : isCupMode(challenge.mode), ENGINE_VERSION)
  const duel = slot === 'extra'
    ? resolveDailyExtraDuel(challenge.dayIndex, squads)
    : resolveDailyDuel(challenge.dayIndex, squads)
  return [duel.A.playerName, duel.B.playerName]
}

afterEach(() => {
  brokenPool.league = null
})

describe('daily duel names table: what the build writes', () => {
  it('holds, for every day of its window, the names the resolver gives once the pool has loaded', async () => {
    const { from, days } = dailyDuelNamesTableWindow(BUILD_NOW)
    const table = await buildDailyDuelNamesTable(from, days)

    expect(table.from).toBe(from)
    expect(table.main).toHaveLength(days)
    expect(table.extra).toHaveLength(days)
    for (let offset = 0; offset < days; offset++) {
      const dayIndex = from + offset
      const main = await resolvedAtRuntime(dailyChallengeFor('br', dayIndex), 'main')
      const extra = await resolvedAtRuntime(dailyExtraChallengeFor(dayIndex), 'extra')
      expect(table.main[offset], `main ${dayIndex}`).toEqual(main)
      expect(table.extra[offset], `extra ${dayIndex}`).toEqual(extra)
      expect(tabledDailyDuelNames(table, dayIndex, 'main')).toEqual(main && { dayIndex, slot: 'main', A: main[0], B: main[1] })
      expect(tabledDailyDuelNames(table, dayIndex, 'extra')).toEqual(extra && { dayIndex, slot: 'extra', A: extra[0], B: extra[1] })
    }
    // Every day from 2026-10-18 on is an unscheduled duel in both slots: nothing is left out.
    expect(table.main.every((entry) => entry !== null)).toBe(true)
    expect(table.extra.every((entry) => entry !== null)).toBe(true)
    // Two slots of one day are two different duels.
    expect(table.main).not.toEqual(table.extra)
  })

  it('covers what the Home shows on each of the 60 days from the build date, at any hour', () => {
    expect(DAILY_DUEL_NAMES_TABLE_DAYS).toBe(60)
    for (const builtAt of [Date.UTC(2026, 10, 18, 3, 0, 0), BUILD_NOW, Date.UTC(2026, 10, 19, 2, 59, 59)]) {
      const { from, days } = dailyDuelNamesTableWindow(builtAt)
      const covered = (dayIndex: number) => dayIndex >= from && dayIndex < from + days
      const firstDay = challengeDayIndex(builtAt)
      for (let day = 0; day < DAILY_DUEL_NAMES_TABLE_DAYS; day++) {
        // The main slot rolls at 03:00 UTC and the extra one at 15:00 UTC; before 15:00 the card of
        // the extra shows the next one, still locked.
        for (const hour of [3, 14.99, 15, 26.99]) {
          const now = (firstDay + day) * DAY + hour * HOUR
          expect(challengeDayIndex(now)).toBe(firstDay + day)
          expect(covered(challengeDayIndex(now))).toBe(true)
          expect(covered(extraChallengeDayIndex(now))).toBe(true)
          expect(covered(extraChallengeDayIndex(now) + 1)).toBe(true)
        }
      }
      // Nothing more than that: the table is paid for in the Home chunk.
      expect(days).toBe(DAILY_DUEL_NAMES_TABLE_DAYS + 2)
    }
  })

  it('leaves out the days whose names do not come from the pool', async () => {
    // 2026-10-02 to 2026-10-05 are scheduled duels (names in the plan) in both slots.
    const scheduledFrom = dailyDuelDayIndexForDate('2026-10-02')
    const scheduled = await buildDailyDuelNamesTable(scheduledFrom, 4)
    expect(scheduled.main).toEqual([null, null, null, null])
    expect(scheduled.extra).toEqual([null, null, null, null])
    expect(tabledDailyDuelNames(scheduled, scheduledFrom, 'main')).toBeNull()

    // Before the Duel cutover the Daily was not a duel, and the extra slot did not exist.
    const before = await buildDailyDuelNamesTable(DAILY_DUEL_CUTOVER_DAY_INDEX - 2, 2)
    expect(before.main).toEqual([null, null])
    expect(before.extra).toEqual([null, null])
  })

  it('answers nothing outside its window, and nothing at all without a table', () => {
    const table: DailyDuelNamesTable = { from: 100, main: [['A', 'B'], null], extra: [null, ['C', 'D']] }
    expect(tabledDailyDuelNames(table, 100)).toEqual({ dayIndex: 100, slot: 'main', A: 'A', B: 'B' })
    expect(tabledDailyDuelNames(table, 101, 'extra')).toEqual({ dayIndex: 101, slot: 'extra', A: 'C', B: 'D' })
    expect(tabledDailyDuelNames(table, 101, 'main')).toBeNull()
    expect(tabledDailyDuelNames(table, 100, 'extra')).toBeNull()
    expect(tabledDailyDuelNames(table, 99)).toBeNull()
    expect(tabledDailyDuelNames(table, 102)).toBeNull()
    expect(tabledDailyDuelNames(table, 102, 'extra')).toBeNull()
    expect(tabledDailyDuelNames(null, 100)).toBeNull()
  })

  it('reports a day that does not resolve and leaves it out, instead of dropping the whole table', async () => {
    const { from } = dailyDuelNamesTableWindow(BUILD_NOW)
    const whole = await buildDailyDuelNamesTable(from, 8)
    const broken = dailyChallengeFor('br', from + 1).duel!.pool
    brokenPool.league = broken
    const brokenDays = (slot: 'main' | 'extra') => Array.from({ length: 8 }, (_, offset) => from + offset).filter((dayIndex) => (
      (slot === 'main' ? dailyChallengeFor('br', dayIndex) : dailyExtraChallengeFor(dayIndex))?.duel?.pool === broken
    ))
    expect(brokenDays('main')).toContain(from + 1)

    await expect(buildDailyDuelNamesTable(from, 8)).rejects.toThrow(`pool ${broken} is broken`)

    const reported: [number, string, string][] = []
    const partial = await buildDailyDuelNamesTable(from, 8, (dayIndex, slot, error) => {
      reported.push([dayIndex, slot, (error as Error).message])
    })
    expect(reported.filter(([, slot]) => slot === 'main').map(([dayIndex]) => dayIndex)).toEqual(brokenDays('main'))
    expect(reported.filter(([, slot]) => slot === 'extra').map(([dayIndex]) => dayIndex)).toEqual(brokenDays('extra'))
    expect(reported.every(([, , message]) => message === `pool ${broken} is broken`)).toBe(true)
    expect(partial.main).toEqual(whole.main.map((entry, offset) => brokenDays('main').includes(from + offset) ? null : entry))
    expect(partial.extra).toEqual(whole.extra.map((entry, offset) => brokenDays('extra').includes(from + offset) ? null : entry))
    expect(partial.main.some((entry) => entry !== null)).toBe(true)
  })
})

describe('daily duel names table: the build plugin', () => {
  const TABLE_ID = resolve(ROOT, 'src/dailyDuelNamesTable.ts')

  function plugin(now: () => number): Plugin {
    const made = dailyDuelNamesTable(now) as Plugin
    ;(made.configResolved as (config: { root: string }) => void)({ root: ROOT })
    return made
  }
  const load = (made: Plugin, id: string, context: { warn: (message: string) => void } = { warn: () => {} }) => (
    (made.load as (this: typeof context, id: string) => Promise<string> | null).call(context, id)
  )

  it('has no table in the source module, the one a run without the plugin gets', () => {
    expect(DAILY_DUEL_NAMES_TABLE).toBeNull()
  })

  it('replaces the source module with the table of the build date, computed by its own Vite server', async () => {
    const made = plugin(() => BUILD_NOW)
    const source = await load(made, TABLE_ID)

    const prefix = 'export const DAILY_DUEL_NAMES_TABLE = '
    expect(source?.startsWith(prefix)).toBe(true)
    const written = JSON.parse(source!.slice(prefix.length)) as DailyDuelNamesTable
    const { from, days } = dailyDuelNamesTableWindow(BUILD_NOW)
    // The plugin's server loads src/ on its own; it has to reach what this test run resolves.
    expect(written).toEqual(await buildDailyDuelNamesTable(from, days))
    expect(tabledDailyDuelNames(written, challengeDayIndex(BUILD_NOW))).not.toBeNull()

    // One computation a build, whatever asks for the module.
    expect(await load(made, `${TABLE_ID}?import`)).toBe(source)
  })

  it('leaves every other module alone', () => {
    const made = plugin(() => BUILD_NOW)
    expect(load(made, resolve(ROOT, 'src/dailyDuelNames.ts'))).toBeNull()
    expect(load(made, resolve(ROOT, 'src/dailyDuelNamesTableBuild.ts'))).toBeNull()
    expect(load(made, resolve(ROOT, 'elsewhere/src/dailyDuelNamesTable.ts'))).toBeNull()
  })

  it('follows the date of the build', async () => {
    const later = BUILD_NOW + 30 * DAY
    const table = await computeDailyDuelNamesTable(ROOT, later)
    expect(table.from).toBe(challengeDayIndex(later) - 1)
    expect(table.main).toHaveLength(DAILY_DUEL_NAMES_TABLE_DAYS + 2)
  })

  it('is part of the Vite config of the website and of the app', async () => {
    const names = (plugins: PluginOption[] | undefined): string[] => (plugins ?? []).flat(Infinity as 1)
      .filter((entry): entry is Plugin => !!entry && typeof entry === 'object' && 'name' in entry)
      .map((entry) => entry.name)
    for (const native of ['', '1']) {
      vi.stubEnv('VITE_NATIVE_APP', native)
      const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, resolve(ROOT, 'vite.config.ts'), ROOT)
      expect(names(loaded?.config.plugins)).toContain('daily-duel-names-table')
    }
    vi.unstubAllEnvs()
  })
})
