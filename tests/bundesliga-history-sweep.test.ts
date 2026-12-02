// The calibration sweep of revision C (docs/bundesliga-history-rollout.md), skipped unless asked for.
// It plays the Bundesliga with the "best player on offer" drafter in the game's own field, for a
// revision, a draft and a list of rivalEdge values, and writes the title rate of each value and the
// distribution of distinct rival clubs per field as JSON.
//
//   BUNDESLIGA_SWEEP=/abs/out.json BUNDESLIGA_SWEEP_REVISION=v8-bundesliga-history \
//   BUNDESLIGA_SWEEP_STARS=1 BUNDESLIGA_SWEEP_EDGES=row,1,1.25,1.5 BUNDESLIGA_SWEEP_SEEDS=0-2400 \
//   VITEST_MAX_WORKERS=1 npx vitest run tests/bundesliga-history-sweep.test.ts --pool=forks
//
// `row` is the revision's own rivalEdge (rivalEdgeFor); a number replaces it for the whole season.
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { draftXI, playLeaguePhaseRound } from './harness'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import { mulberry32 } from '../src/engine/rng'
import { loadCatalogPool } from '../src/catalogPools'

const env = process.env
const out = env.BUNDESLIGA_SWEEP

describe.skipIf(!out)('Bundesliga calibration sweep (BUNDESLIGA_SWEEP)', () => {
  it('measures the title rate per rivalEdge and the distinct rival clubs per field', async () => {
    const revision = env.BUNDESLIGA_SWEEP_REVISION ?? 'v8-bundesliga-history'
    const stars = env.BUNDESLIGA_SWEEP_STARS === '1'
    const edges = (env.BUNDESLIGA_SWEEP_EDGES ?? 'row').split(',')
    const [from, to] = (env.BUNDESLIGA_SWEEP_SEEDS ?? '0-600').split('-').map(Number)
    const pool = await loadCatalogPool('bundesliga', false, 8, revision)
    const clubOf = new Map(pool.map((squad) => [squad.id, squad.club]))
    const titles = Object.fromEntries(edges.map((edge) => [edge, 0]))
    const distinct: Record<number, number> = {}
    for (let seed = from; seed < to; seed++) {
      const cfg = {
        league: 'bundesliga' as const, mode: 'roundRobin' as const, formationId: '4-3-3', style: 'balanced' as const,
        teamName: 'XI', encyclopedia: false, manager: false, stars, catalogRevision: revision, engineVersion: 8,
      }
      const xi = draftXI(pool, mulberry32(seed * 9 + 3), stars, undefined, revision)
      expect(xi, `seed ${seed}`).toHaveLength(11)
      for (const edge of edges) {
        const team = buildUserTeam(cfg, xi)
        if (edge !== 'row') team.rivalEdge = Number(edge) === 0 ? undefined : Number(edge)
        const rng = mulberry32(seed * 7 + 11)
        const { season } = buildSeasonFromConfig(cfg, team, xi, rng, null, { pool: () => pool, engineVersion: 8 })
        if (edge === edges[0]) {
          const clubs = new Set(season.teams.filter((entry) => !entry.isUser).map((entry) => clubOf.get(entry.id))).size
          distinct[clubs] = (distinct[clubs] ?? 0) + 1
        }
        let guard = 0
        while (season.phase === 'league' && guard++ < 80) playLeaguePhaseRound(season, rng)
        expect(['champion', 'eliminated', 'failed'], `seed ${seed}`).toContain(season.phase)
        if (season.phase === 'champion') titles[edge]++
      }
    }
    const seasons = to - from
    writeFileSync(out!, `${JSON.stringify({
      revision, stars, seeds: `${from}-${to}`, pool: pool.length,
      titleRate: Object.fromEntries(edges.map((edge) => [edge, Number((titles[edge] / seasons).toFixed(4))])),
      distinctRivalClubs: distinct,
    }, null, 2)}\n`)
  }, 3_600_000)
})
