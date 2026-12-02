// The calibration sweep of revision D (docs/sudamericana-pool-cutover.md), skipped unless asked for.
// It plays the Copa Sudamericana with the "best player on offer" drafter in the game's own field
// (buildSeasonFromConfig, groups and knockouts to the end), for a revision, a draft and a list of
// rivalEdge values, and writes as JSON the title rate of each value, how often the user leaves the
// group stage, and the distinct rival clubs and squads per field. A and D run on the same seeds with
// the same drafter: the paired measure.
//
//   SUDAMERICANA_SWEEP=/abs/out.json SUDAMERICANA_SWEEP_REVISION=v8-sudamericana-expansion \
//   SUDAMERICANA_SWEEP_STARS=1 SUDAMERICANA_SWEEP_EDGES=row,2,1.5,1 SUDAMERICANA_SWEEP_SEEDS=0-600 \
//   VITEST_MAX_WORKERS=1 npx vitest run tests/sudamericana-sweep.test.ts --pool=forks
//
// `row` is the revision's own rivalEdge (rivalEdgeFor); a number replaces it for the whole season.
import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { draftXI, playLeaguePhaseRound } from './harness'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import { playPlayoffLeg } from '../src/engine/season'
import { mulberry32 } from '../src/engine/rng'
import { loadCatalogPool } from '../src/catalogPools'

const env = process.env
const out = env.SUDAMERICANA_SWEEP

describe.skipIf(!out)('Sudamericana calibration sweep (SUDAMERICANA_SWEEP)', () => {
  it('measures the title rate per rivalEdge, the group stage and the variety of the field', async () => {
    const revision = env.SUDAMERICANA_SWEEP_REVISION ?? 'v8-sudamericana-expansion'
    const stars = env.SUDAMERICANA_SWEEP_STARS === '1'
    const edges = (env.SUDAMERICANA_SWEEP_EDGES ?? 'row').split(',')
    const [from, to] = (env.SUDAMERICANA_SWEEP_SEEDS ?? '0-600').split('-').map(Number)
    const pool = await loadCatalogPool('sudamericana', false, 8, revision)
    const clubOf = new Map(pool.map((squad) => [squad.id, squad.club]))
    const titles = Object.fromEntries(edges.map((edge) => [edge, 0]))
    const groupsPassed = Object.fromEntries(edges.map((edge) => [edge, 0]))
    const clubs: number[] = []
    const xiClubs: number[] = []
    const fieldSquads = new Set<string>()
    const xiSquads = new Set<string>()
    for (let seed = from; seed < to; seed++) {
      const cfg = {
        league: 'sudamericana' as const, mode: 'sudamericana' as const, formationId: '4-3-3', style: 'balanced' as const,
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
          const rivals = season.teams.filter((entry) => !entry.isUser)
          clubs.push(new Set(rivals.map((entry) => clubOf.get(entry.id))).size)
          for (const entry of rivals) fieldSquads.add(entry.id)
        }
        let guard = 0
        while (season.phase === 'league' && guard++ < 80) playLeaguePhaseRound(season, rng)
        if (season.phase !== 'failed') groupsPassed[edge]++
        guard = 0
        while (season.phase === 'playoffs' && guard++ < 60) playPlayoffLeg(season, rng)
        expect(['champion', 'eliminated', 'failed'], `seed ${seed}`).toContain(season.phase)
        if (season.phase === 'champion') titles[edge]++
      }
    }
    // The clubs and squads the drafter's XI took players from (variety of the draft itself).
    for (let seed = from; seed < to; seed++) {
      const xi = draftXI(pool, mulberry32(seed * 9 + 3), stars, undefined, revision)
      const owners = xi.map((entry) => pool.find((squad) => squad.players.some((player) => player.name === entry.name && player.overall === entry.overall))?.id)
      xiClubs.push(new Set(owners.map((id) => clubOf.get(id ?? ''))).size)
      for (const id of owners) if (id) xiSquads.add(id)
    }
    const seasons = to - from
    const stats = (values: number[]) => ({
      min: Math.min(...values), mean: Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)), max: Math.max(...values),
    })
    writeFileSync(out!, `${JSON.stringify({
      revision, stars, seeds: `${from}-${to}`, pool: pool.length,
      titles: Object.fromEntries(edges.map((edge) => [edge, titles[edge]])),
      titleRate: Object.fromEntries(edges.map((edge) => [edge, Number((titles[edge] / seasons).toFixed(4))])),
      groupsPassed: Object.fromEntries(edges.map((edge) => [edge, groupsPassed[edge]])),
      rivalClubsPerField: stats(clubs),
      rivalSquadsInAnyField: fieldSquads.size,
      xiClubsPerDraft: stats(xiClubs),
      xiSquadsInAnyDraft: xiSquads.size,
    }, null, 2)}\n`)
  }, 3_600_000)
})
