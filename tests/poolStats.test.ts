import { describe, expect, it } from 'vitest'

import { poolStatsFor, SQUAD_COLLECTION } from '../src/data/poolStats'
import { loadPool } from '../src/data/squads'
import { POOLS } from './harness'
import type { League } from '../src/engine/sim'
import { ENGINE_VERSION } from '../src/engine/engineVersion'

describe('pool stats manifest', () => {
  for (const c of [
    { label: 'brasileirao', league: 'brasileirao' as League, isCup: false, pool: 'brasileirao' },
    { label: 'brasileirao 2026', league: 'brasileirao2026' as League, isCup: false, pool: 'brasileirao2026' },
    { label: 'copa do brasil', league: 'brasileirao' as League, isCup: true, pool: 'brasileiraoCup' },
    { label: 'english', league: 'english' as League, isCup: false, pool: 'english' },
    { label: 'fa cup', league: 'english' as League, isCup: true, pool: 'englishCup' },
    { label: 'classic world cup', league: 'selecoes' as League, isCup: true, pool: 'selecoes' },
    { label: 'world cup 2026', league: 'wc2026' as League, isCup: true, pool: 'wc2026' },
    { label: 'euro', league: 'euro' as League, isCup: false, pool: 'euro' },
    { label: 'libertadores', league: 'libertadores' as League, isCup: false, pool: 'libertadores' },
    { label: 'champions', league: 'champions' as League, isCup: false, pool: 'champions' },
    { label: 'club world cup', league: 'clubworldcup' as League, isCup: false, pool: 'clubworldcup' },
    { label: 'bundesliga', league: 'bundesliga' as League, isCup: false, pool: 'bundesliga' },
    { label: 'serie a', league: 'seriea' as League, isCup: false, pool: 'seriea' },
    { label: 'ligue 1', league: 'ligue1' as League, isCup: false, pool: 'ligue1' },
    { label: 'mls', league: 'mls' as League, isCup: false, pool: 'mls' },
    { label: 'liga mx', league: 'ligamx' as League, isCup: false, pool: 'ligamx' },
    { label: 'argentina', league: 'argentina' as League, isCup: false, pool: 'argentina' },
    { label: 'sudamericana', league: 'sudamericana' as League, isCup: false, pool: 'sudamericana' },
  ]) {
    it(`${c.label} matches the squad data`, () => {
      const pool = POOLS[c.pool]()
      expect(poolStatsFor(c.league, c.isCup)).toEqual({
        squads: pool.length,
        players: pool.reduce((total, squad) => total + squad.players.length, 0),
      })
    })
  }

  it('loads the brasileirao2026 lazy pool', async () => {
    const pool = await loadPool('brasileirao2026', false, ENGINE_VERSION)
    expect(pool).toHaveLength(20)
    expect(pool.reduce((total, squad) => total + squad.players.length, 0)).toBe(518)
  })

  it('loads the sourced Euro lazy pool', async () => {
    const pool = await loadPool('euro', false, ENGINE_VERSION)
    expect(pool).toHaveLength(124)
    expect(pool.reduce((total, squad) => total + squad.players.length, 0)).toBe(2807)
  })

  it('counts the whole collection once, with the year range the Home prints', () => {
    const squads = new Map(Object.values(POOLS).flatMap((load) => load()).map((squad) => [squad.id, squad]))
    const years = [...squads.values()].map((squad) => squad.year)
    expect(SQUAD_COLLECTION).toEqual({
      squads: squads.size,
      firstYear: Math.min(...years),
      lastYear: Math.max(...years),
    })
  })
})
