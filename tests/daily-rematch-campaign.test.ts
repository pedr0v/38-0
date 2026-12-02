// The fewest games a whole campaign of a Daily has, as `daily_rematch_finish` reads it (migration
// 0231, `daily_rematch_min_games`): the opponent's result of a rematch with fewer games is refused.
// The table lives in SQL, where the result is judged, and the engine is what plays the campaigns:
// this file reads the rows of the migration and compares them with real campaigns. A false refusal
// would cost a friend a whole campaign played, so a row may never ask for more games than the
// shortest real campaign of its format has.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { POOLS, runSeason } from './harness'
import { DAILY_GROUPS } from '../src/engine/daily'
import { LEAGUES, leagueProfile, regularPhaseShape } from '../src/engine/leagues'
import { userRecord } from '../src/engine/season'
import { maxGamesFor, modesForLeague, type League, type Mode } from '../src/engine/sim'

const migration = readFileSync(resolve(__dirname, '../supabase/migrations/0231_daily_rematches.sql'), 'utf8')

/** The rows of `daily_rematch_min_games`, as `league:mode` -> games. */
function sqlFloors(): Map<string, number> {
  const start = migration.indexOf('create function public.daily_rematch_min_games(')
  const body = migration.slice(start, migration.indexOf('$$;', start))
  const rows = [...body.matchAll(/\('([A-Za-z0-9]+)', '([A-Za-z0-9]+)', (\d+)\)/g)]
  return new Map(rows.map(([, league, mode, games]) => [`${league}:${mode}`, Number(games)]))
}

// Every competition a Daily of the main slot can be: the formats of each league but the full
// Season, which only the extra slot draws (a rematch is of the main slot).
const FORMATS: [League, Mode][] = (Object.keys(LEAGUES) as League[])
  .flatMap((league) => modesForLeague(league).filter((mode) => mode !== 'season').map((mode): [League, Mode] => [league, mode]))

// The squads each format drafts from in the harness.
const poolFor = (league: League, mode: Mode) =>
  mode === 'copadobrasil' ? POOLS.brasileiraoCup() : mode === 'facup' ? POOLS.englishCup() : POOLS[league]()

const SEEDS = 40

describe('daily rematch · the games of a whole campaign', () => {
  const floors = sqlFloors()

  it('has one row per competition of the Daily, and no other', () => {
    expect(DAILY_GROUPS.length).toBeGreaterThan(0)
    expect(FORMATS.length).toBeGreaterThanOrEqual(20)
    expect([...floors.keys()].sort()).toEqual(FORMATS.map(([league, mode]) => `${league}:${mode}`).sort())
  })

  it('asks a league for every round, and a regular phase for all of its rounds', () => {
    for (const [league, mode] of FORMATS) {
      const floor = floors.get(`${league}:${mode}`)
      if (mode === 'roundRobin') expect(floor, `${league}:${mode}`).toBe(maxGamesFor(league, mode))
      const regularPhase = mode === 'knockout2002' ? leagueProfile(league).regularPhase : undefined
      if (regularPhase) expect(floor, `${league}:${mode}`).toBe(regularPhaseShape(regularPhase).rounds)
    }
    // The table as it is: a change of a format changes its row in a new migration, on purpose.
    expect(Object.fromEntries([...floors].sort(([a], [b]) => a.localeCompare(b)))).toEqual({
      'argentina:knockout2002': 16,
      'brasileirao2026:roundRobin': 38,
      'brasileirao:copadobrasil': 1,
      'brasileirao:knockout2002': 25,
      'brasileirao:roundRobin': 38,
      'bundesliga:roundRobin': 34,
      'champions:champions': 8,
      'clubworldcup:clubworldcup': 3,
      'copaamerica:copaamerica': 3,
      'english:facup': 1,
      'english:roundRobin': 38,
      'euro:euro': 3,
      'libertadores:libertadores': 6,
      'ligamx:knockout2002': 17,
      'ligue1:roundRobin': 34,
      'mls:knockout2002': 34,
      'selecoes:worldcup': 3,
      'seriea:roundRobin': 38,
      'sudamericana:sudamericana': 6,
      'wc2026:worldcup': 3,
    })
  })

  it.each(FORMATS)('never asks %s %s for more games than a real campaign has', (league, mode) => {
    const floor = floors.get(`${league}:${mode}`) ?? 1
    const pool = poolFor(league, mode)
    let played = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      const run = runSeason(mode, league, pool, seed, 0)
      if (!run) continue
      played++
      const record = userRecord(run.season)
      const games = record.w + record.d + record.l
      expect(games, `seed ${seed}`).toBeGreaterThanOrEqual(floor)
      expect(games, `seed ${seed}`).toBeLessThanOrEqual(maxGamesFor(league, mode))
    }
    expect(played).toBeGreaterThan(SEEDS / 2)
  })
})
