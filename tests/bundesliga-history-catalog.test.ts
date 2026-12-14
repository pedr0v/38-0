// Revision C (`v8-bundesliga-history`): B's Bundesliga plus 89 of the 92 squads of the German
// history staging (3 are held without a dated natural XI), with its own manifest and rules. These tests pin what C is and what it is not:
// - its additions are the reviewed staging, byte for byte (scripts/bundesliga-history-catalog.mjs);
// - it changes the Bundesliga pool only: A and B, the Champions pool and its allowlist do not move;
// - the bug it exists for: the same seed and the same positional ops give another XI on another
//   pool, so a pinned room or save resolves its own revision before replaying anything;
// - its rules: the Stars field of the Bundesliga and its calibration are C's alone;
// - allocation: new Bundesliga sessions use E, while existing pins to C are still readable.
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { readdirSync, readFileSync } from 'node:fs'
import {
  BUNDESLIGA_HISTORY_CATALOG_REVISION, BUNDESLIGA_POSITIONS_CATALOG_REVISION as E,
  LEGACY_CATALOG_REVISION, POSITION_CATALOG_REVISION, SUDAMERICANA_EXPANSION_CATALOG_REVISION,
  catalogRevisionCoversLeague,
} from '../supabase/functions/_shared/catalogRevision'
import { allocatedCatalogRevision } from '../supabase/functions/_shared/catalogAllocation'
import { NEW_ROOM_CATALOG_REVISIONS, NEW_SOLO_CATALOG_REVISIONS } from '../src/data/catalogAdmission'
import { BUNDESLIGA_HISTORY_V8_DIGESTS } from '../supabase/functions/_shared/bundesligaHistoryCatalogV8.generated'
import { catalogPoolRef, isKnownCatalogRevision, roomCatalogPoolRef } from '../supabase/functions/_shared/catalogReplayPool'
import { bundesligaHistoryHeldIds, renderBundesligaHistoryAdditions, BUNDESLIGA_HISTORY_ADDITIONS_FILE } from '../scripts/bundesliga-history-catalog.mjs'
import { getChampionsPool, getPool, loadChampionsPool, loadPool } from '../src/data/squads'
import { loadCatalogPool } from '../src/catalogPools'
import { EUROPEAN_LEAGUE_POOLS } from '../src/data/europeanLeagues'
import { deriveMultiplayerDraftSeed, multiplayerCompetitionConfig, type MultiplayerCompetition, type MultiplayerDraftTraceOp } from '../src/multiplayer'
import { applyDraftTraceOps } from '../src/multiplayerDraft'
import { eligibleSlotsFor, isDraftDone, pickPlayer, potPicksFor, rerollBudget, startDraft, type DraftState } from '../src/engine/draft'
import { buildSeasonFromConfig, buildUserTeam } from '../src/engine/dailyReplay'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
import { BUNDESLIGA_HISTORY_RIVAL_EDGE, rivalEdgeFor } from '../src/engine/sim'
import { bestXI } from '../src/engine/team'
import { leagueProfile, LEAGUES } from '../src/engine/leagues'
import type { League, Squad } from '../src/data/types'
import { draftXI } from './harness'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const A = LEGACY_CATALOG_REVISION
const B = POSITION_CATALOG_REVISION
const C = BUNDESLIGA_HISTORY_CATALOG_REVISION
const D = SUDAMERICANA_EXPANSION_CATALOG_REVISION
const F433 = FORMATIONS.find((formation) => formation.id === '4-3-3')!
const COMPETITIONS: readonly MultiplayerCompetition[] = [
  'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions',
  'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls',
  'sudamericana', 'weekend',
]
const ids = (squads: readonly Squad[]) => squads.map((squad) => squad.id)
const additions = JSON.parse(readFileSync(new URL(`../${BUNDESLIGA_HISTORY_ADDITIONS_FILE}`, import.meta.url), 'utf8')) as Squad[]

async function bundesliga(revision: string): Promise<Squad[]> {
  await loadPool('bundesliga', false, 8, revision)
  return getPool('bundesliga', false, 8, revision)
}

describe('revision C (v8-bundesliga-history): its catalog', () => {
  // Skipped in the public repository: it reads the private source corpus (data-sources/ or data-staging/).
  it.skip('freezes the staged squads with a dated natural XI, byte for byte, and holds the other three', () => {
    expect(readFileSync(new URL(`../${BUNDESLIGA_HISTORY_ADDITIONS_FILE}`, import.meta.url), 'utf8')).toBe(renderBundesligaHistoryAdditions(ROOT))
    const held = bundesligaHistoryHeldIds(ROOT)
    expect(held).toEqual(['1956-borussia-dortmund', '1957-borussia-dortmund', '1963-borussia-dortmund'])
    expect(additions).toHaveLength(92 - held.length)
    expect(ids(additions).filter((id) => held.includes(id))).toEqual([])
    expect(additions.every((squad) => squad.league === 'bundesliga')).toBe(true)
  })

  it('is B\'s Bundesliga plus the additions, and nothing else moves', async () => {
    const [a, b, c] = await Promise.all([bundesliga(A), bundesliga(B), bundesliga(C)])
    // B: its own 32 squads and the 9 reused Champions squads (POSITION_V8_DIGESTS pins the bytes).
    expect(b).toHaveLength(41)
    expect(c).toHaveLength(41 + 89)
    expect(new Set(ids(c))).toEqual(new Set([...ids(b), ...ids(additions)]))
    // The squads C shares with B are B's own objects; the additions are new ids.
    const byId = new Map(c.map((squad) => [squad.id, squad]))
    for (const squad of b) expect(byId.get(squad.id), squad.id).toEqual(squad)
    expect(ids(additions).filter((id) => ids(b).includes(id) || ids(a).includes(id))).toEqual([])
    // Loading C after B and A leaves both as they were.
    expect(await bundesliga(B)).toEqual(b)
    expect(await bundesliga(A)).toEqual(a)
  })

  it('leaves the Champions pool, its allowlist and the reused squads as in B', async () => {
    await Promise.all([loadChampionsPool(8, B), loadChampionsPool(8, C), loadChampionsPool(8)])
    expect(getChampionsPool(8, C)).toEqual(getChampionsPool(8, B))
    expect(ids(getChampionsPool(8, C)).filter((id) => ids(additions).includes(id))).toEqual([])
    // EUROPEAN_LEAGUE_POOLS is the allowlist: no German history squad is a Champions entry.
    expect(EUROPEAN_LEAGUE_POOLS.bundesliga.champions.filter((id) => ids(additions).includes(id))).toEqual([])
    expect(EUROPEAN_LEAGUE_POOLS.bundesliga.fromChampions).toHaveLength(9)
  })

  it('has one immutable object, the Bundesliga room, and refuses every other group', () => {
    expect(Object.keys(BUNDESLIGA_HISTORY_V8_DIGESTS)).toEqual(['multi-bundesliga'])
    const ref = catalogPoolRef('multi-bundesliga', C)!
    expect(ref.path).toBe(`v8/revisions/${C}/multi-bundesliga-${BUNDESLIGA_HISTORY_V8_DIGESTS['multi-bundesliga']}.json`)
    expect(catalogPoolRef('multi-ligue1', C)).toBeNull()
    expect(catalogPoolRef('ch', C)).toBeNull()
    expect(isKnownCatalogRevision(C)).toBe(true)
    // A started room keeps its pin and its hash: C's digest under another pin is not C.
    expect(roomCatalogPoolRef('multi-bundesliga', C, ref.contentHash)).toEqual(ref)
    expect(roomCatalogPoolRef('multi-bundesliga', B, ref.contentHash)).toBeNull()
    expect(roomCatalogPoolRef('multi-bundesliga', C, catalogPoolRef('multi-bundesliga', B)!.contentHash)).toBeNull()
  })

  it('reads C only for the Bundesliga: a C pin on another league has no catalog', async () => {
    expect(catalogRevisionCoversLeague(C, 'bundesliga')).toBe(true)
    expect(catalogRevisionCoversLeague(C, 'ligue1')).toBe(false)
    expect(ids(await loadCatalogPool('bundesliga', false, 8, C))).toEqual(ids(await bundesliga(C)))
    await expect(loadCatalogPool('ligue1', false, 8, C)).rejects.toThrow('catalog-pool-unavailable')
  })
})

// A room draft is stored as positional ops: ['p', player index on the offer, slot]. The ops mean
// nothing without the pool they were drawn on, which is why a room pins the revision and its hash
// at the start and every reader resolves that pin before it replays anything.
describe('positional ops replay only on the pool of their pin', () => {
  const roomSeed = 4
  const budget = rerollBudget(false, true)
  const deal = (pool: Squad[], revision: string, slot: number) =>
    startDraft(pool, F433, mulberry32(deriveMultiplayerDraftSeed(roomSeed, slot)), budget.total, false, potPicksFor('roundRobin'), budget.adGated, 8, revision)
  function play(draft: DraftState): { ops: MultiplayerDraftTraceOp[]; draft: DraftState } {
    const ops: MultiplayerDraftTraceOp[] = []
    let state = draft
    while (!isDraftDone(state)) {
      const option = state.current.players
        .map((player, index) => ({ player, index, slots: eligibleSlotsFor(player, state) }))
        .filter((entry) => entry.slots.length > 0)
        .sort((x, y) => y.player.overall - x.player.overall)[0]
      ops.push(['p', option.index, option.slots[0]])
      state = pickPlayer(state, option.player, option.slots[0])
    }
    return { ops, draft: state }
  }
  const xi = (draft: DraftState) => draft.picks.map((pick) => `${pick!.squadId}:${pick!.name}`)

  it('gives another XI (or an illegal op) when the same seed and ops are replayed on another pool', async () => {
    const [b, c] = await Promise.all([bundesliga(B), bundesliga(C)])
    let differing = 0
    for (let slot = 1; slot <= 6; slot++) {
      const honest = play(deal(b, B, slot))
      const onC = applyDraftTraceOps(deal(c, C, slot), honest.ops, 'confirm')
      if (!onC.ok || xi(onC.draft).join() !== xi(honest.draft).join()) differing++
      // Resolving the pin first gives the same offer, picks and XI on every replay.
      const resumed = applyDraftTraceOps(deal(await loadCatalogPool('bundesliga', false, 8, B), B, slot), honest.ops, 'confirm')
      expect(resumed.ok).toBe(true)
      if (resumed.ok) expect(xi(resumed.draft)).toEqual(xi(honest.draft))
    }
    expect(differing).toBeGreaterThan(0)
  })

  it.each([A, B, C])('replays a draft pinned to %s on its own pool, on a cold reader too', async (revision) => {
    const pool = await loadCatalogPool('bundesliga', false, 8, revision)
    const first = play(deal(pool, revision, 2))
    const again = applyDraftTraceOps(deal([...(await loadCatalogPool('bundesliga', false, 8, revision))], revision, 2), first.ops, 'confirm')
    expect(again.ok).toBe(true)
    if (again.ok) expect(xi(again.draft)).toEqual(xi(first.draft))
  })
})

describe('the rules of C', () => {
  const field = (pool: Squad[], revision: string, stars: boolean, seed: number) => {
    const cfg = {
      league: 'bundesliga' as const, mode: 'roundRobin' as const, formationId: '4-3-3', style: 'balanced' as const,
      teamName: 'XI', encyclopedia: false, manager: false, stars, catalogRevision: revision, engineVersion: 8,
    }
    const xi = draftXI(pool, mulberry32(seed * 9 + 3), stars, undefined, revision)
    const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, mulberry32(seed * 7 + 11), null, { pool: () => pool, engineVersion: 8 })
    const byId = new Map(pool.map((squad) => [squad.id, squad]))
    return season.teams.filter((team) => !team.isUser).map((team) => byId.get(team.id)!.club)
  }

  // The gate of the Stars field (decision 4 of the activation card): over 600 seeds, no field of C
  // has a single rival club, and C's distribution of distinct rival clubs is not worse than B's.
  it('gives every Stars field of C more distinct rival clubs than B ever had (seeds 0-599)', async () => {
    const [b, c] = await Promise.all([bundesliga(B), bundesliga(C)])
    const distinct = (pool: Squad[], revision: string) => Array.from({ length: 600 }, (_, seed) => new Set(field(pool, revision, true, seed)).size)
    const inB = distinct(b, B)
    const inC = distinct(c, C)
    expect(Math.min(...inC)).toBeGreaterThanOrEqual(2)
    // First-order dominance: for every k, at least as many C fields as B fields have k or more clubs.
    for (let k = 1; k <= 17; k++) {
      expect(inC.filter((n) => n >= k).length, `fields with ${k}+ clubs`).toBeGreaterThanOrEqual(inB.filter((n) => n >= k).length)
    }
    expect(Math.min(...inC)).toBeGreaterThan(Math.max(...inB))
  }, 600_000)

  it('keeps the Classic field and every A/B field as they were', async () => {
    const [a, b] = await Promise.all([bundesliga(A), bundesliga(B)])
    // The Stars rule is C's: B and A Stars fields still take the strongest quarter as it comes.
    for (const [pool, revision] of [[a, A], [b, B]] as const) {
      const clubs = new Set(Array.from({ length: 48 }, (_, seed) => field(pool, revision, true, seed)).flat())
      expect(clubs.size, revision).toBeLessThanOrEqual(3)
    }
  }, 600_000)

  it('reads its own rivalEdge for the Bundesliga and leaves A, B and every other league alone', () => {
    expect(BUNDESLIGA_HISTORY_RIVAL_EDGE).toEqual({ stars: 1.25 })
    expect(rivalEdgeFor('bundesliga', false, C, 8)).toBeUndefined()
    expect(rivalEdgeFor('bundesliga', false, B, 8)).toBe(0.25)
    expect(rivalEdgeFor('bundesliga', true, C, 8)).toBe(1.25)
    expect(rivalEdgeFor('bundesliga', true, B, 8)).toBe(1.75)
    expect(rivalEdgeFor('bundesliga', true, A, 8)).toBe(leagueProfile('bundesliga').rivalEdge?.stars)
    expect(rivalEdgeFor('bundesliga', true, C, 7)).toBe(leagueProfile('bundesliga').rivalEdge?.stars)
    for (const league of Object.keys(LEAGUES) as League[]) {
      if (league === 'bundesliga') continue
      for (const stars of [false, true]) expect(rivalEdgeFor(league, stars, C, 8), league).toBe(rivalEdgeFor(league, stars, B, 8))
    }
  })

  // C follows B's rule: the CPU fields a natural XI or the squad has no place in the catalog. A held
  // squad of the staging still has none, so it throws, as B would.
  // Skipped in the public repository: it reads the private source corpus (data-sources/ or data-staging/).
  it.skip('fields a natural XI for every CPU squad of C, in every formation it is asked for', async () => {
    const c = await bundesliga(C)
    for (const squad of c) for (const formation of FORMATIONS) expect(bestXI(squad, formation, C), `${squad.id} ${formation.id}`).toHaveLength(11)
    const heldSquad = JSON.parse(readFileSync(new URL('../data-staging/bundesliga/1956-borussia-dortmund.json', import.meta.url), 'utf8')) as Squad
    expect(() => bestXI(heldSquad, F433, C)).toThrow('No natural XI for reviewed squad 1956-borussia-dortmund')
  })

  // C treats VOL/MEI as a reviewed position (every player of its batch has a detailed label). B's own
  // Bundesliga squads have VOL/MEI players too: C must not change the XI of any squad it inherits.
  it('fields the same CPU XI as B for each of B\'s 41 Bundesliga squads, in every formation', async () => {
    const b = await bundesliga(B)
    expect(b.filter((squad) => squad.players.some((player) => player.pos.join('/') === 'VOL/MEI')).length).toBeGreaterThan(0)
    for (const squad of b) {
      for (const formation of FORMATIONS) {
        const names = (revision: string) => bestXI(squad, formation, revision).map((entry) => `${entry.pos}:${entry.player.name}`)
        expect(names(C), `${squad.id} ${formation.id}`).toEqual(names(B))
      }
    }
  })
})

describe('allocation: the Bundesliga on E, every competition without a row on A', () => {
  // The Copa Sudamericana has its own row, on D (tests/sudamericana-expansion-catalog.test.ts).
  const rowed = (competition: string) => competition === 'bundesliga' ? E : competition === 'sudamericana' ? D : A

  it('has the Bundesliga on E in both maps and both drafts, and one other row, the Sudamericana on D', () => {
    expect(NEW_SOLO_CATALOG_REVISIONS).toEqual({ bundesliga: E, sudamericana: D })
    expect(NEW_ROOM_CATALOG_REVISIONS).toEqual({ bundesliga: E, sudamericana: D })
    for (const league of Object.keys(LEAGUES)) {
      for (const stars of [false, true]) {
        expect(allocatedCatalogRevision(NEW_SOLO_CATALOG_REVISIONS, league, league, stars), `solo ${league} stars=${stars}`).toBe(rowed(league))
      }
    }
    for (const competition of COMPETITIONS) {
      const { league } = multiplayerCompetitionConfig(competition)
      for (const stars of [false, true]) {
        expect(allocatedCatalogRevision(NEW_ROOM_CATALOG_REVISIONS, competition, league, stars), `room ${competition} stars=${stars}`).toBe(rowed(competition))
      }
    }
    // The Bundesliga is one league and one room competition: no other row can reach its pool.
    expect(COMPETITIONS.filter((competition) => multiplayerCompetitionConfig(competition).league === 'bundesliga')).toEqual(['bundesliga'])
  })

  // Rollback is taking the row out: the same question then answers A, with nothing else to undo, and
  // the row of the other competition stays where it is.
  it('goes back to A for new sessions when the row is taken out', () => {
    for (const map of [NEW_SOLO_CATALOG_REVISIONS, NEW_ROOM_CATALOG_REVISIONS]) {
      const withoutRow = Object.fromEntries(Object.entries(map).filter(([competition]) => competition !== 'bundesliga'))
      expect(withoutRow).toEqual({ sudamericana: D })
      for (const stars of [false, true]) {
        expect(allocatedCatalogRevision(withoutRow, 'bundesliga', 'bundesliga', stars)).toBe(A)
        expect(allocatedCatalogRevision(withoutRow, 'sudamericana', 'sudamericana', stars)).toBe(D)
      }
    }
  })

  // The maps are read in two places: the start of a solo campaign (App.tsx, never for a Daily slot or
  // a seed replay) and the creation of a room (multiplayer-room, private rooms only). Nothing else
  // imports them, and the engine bundle of daily-challenge-submit, leaderboard-verify and
  // email-automation does not carry them: a row cannot move a Daily, a verifier, the queue, a public
  // room, the Arena or the Weekend League.
  it('is read only by the solo start and by the creation of a room, and is not in the engine bundle', () => {
    const sources = (dir: string): string[] => readdirSync(new URL(`../${dir}/`, import.meta.url), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? (entry.name === 'node_modules' ? [] : sources(`${dir}/${entry.name}`))
        : /\.(ts|tsx|mts|mjs|js)$/.test(entry.name) ? [`${dir}/${entry.name}`] : [])
    const text = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    const readers = ['src', 'supabase/functions', 'workers', 'functions', 'scripts']
      .flatMap(sources)
      .filter((file) => file !== 'src/data/catalogAdmission.ts' && /NEW_(SOLO|ROOM)_CATALOG_REVISIONS|\/catalogAdmission(\.ts)?['"]/.test(text(file)))
    expect(readers.sort()).toEqual(['src/App.tsx', 'supabase/functions/multiplayer-room/index.ts'])
    expect(text('supabase/functions/_shared/engineBundle.mjs')).not.toMatch(/NEW_(SOLO|ROOM)_CATALOG_REVISIONS/)
  })

  it('resolves a row per competition, per draft, and never outside the leagues of its revision', () => {
    const map = { bundesliga: C, ligue1: B, seriea: C, mls: { classic: B, stars: A } } as const
    expect(allocatedCatalogRevision(map, 'bundesliga', 'bundesliga', false)).toBe(C)
    expect(allocatedCatalogRevision(map, 'ligue1', 'ligue1', true)).toBe(B)
    // C has no Serie A: its row allocates A.
    expect(allocatedCatalogRevision(map, 'seriea', 'seriea', false)).toBe(A)
    expect(allocatedCatalogRevision(map, 'mls', 'mls', false)).toBe(B)
    expect(allocatedCatalogRevision(map, 'mls', 'mls', true)).toBe(A)
    // The row of a competition never reaches another, or a key the map does not own.
    expect(allocatedCatalogRevision(map, 'argentina', 'argentina', false)).toBe(A)
    expect(allocatedCatalogRevision(map, 'toString', 'bundesliga', false)).toBe(A)
    // Rollback of C to B: the same row, moved; nothing else changes.
    expect(allocatedCatalogRevision({ ...map, bundesliga: B }, 'bundesliga', 'bundesliga', false)).toBe(B)
  })
})
