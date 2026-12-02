import { buildCopaAmericaPool } from '../src/data/copaAmericaPool'
import { buildClubWorldCupPool } from '../src/data/clubWorldCupPool'
import { buildSudamericanaPool } from '../src/data/sudamericanaPool'
// Shared test harness: load real squad data, auto-draft an XI and run a full season to the end —
// the same path App.tsx drives, so the engine is exercised exactly as in the game.
import { readFileSync, readdirSync } from 'fs'
import { resolve } from 'path'
import { startDraft, splitPots, isDraftDone, pickPlayer, eligibleSlotsFor, potPicksFor, POT_PICKS } from '../src/engine/draft'
import { squadToTeam, xiEntries, ratingsFromXI } from '../src/engine/team'
import { FORMATIONS } from '../src/engine/formations'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { mulberry32, shuffle, type Rng } from '../src/engine/rng'
import {
  createSeason, playPlayoffLeg, playGroupRound, playLeagueRound, playSeasonRound,
  type SeasonState, type Tie,
} from '../src/engine/season'
import { combineMods, STYLE_MODS, formationMods, rivalEdgeFor, teamsFor, type Mode, type League, type XIEntry } from '../src/engine/sim'
import type { Squad } from '../src/data/types'
import type { TeamInfo } from '../src/engine/team'
import { SQUADS as CHAMPIONS_SQUADS } from '../src/data/squadsData.champions'
import { buildChampionsPool } from '../src/data/championsPool'
import { buildEuropeanLeaguePool, europeanLeagueChampions } from '../src/data/europeanLeagues'
import { argentineLeagueChampions, buildAmericasLeaguePool } from '../src/data/americasLeagues'
import { usesGroupStage } from '../src/gameModes'

const DIR = resolve(__dirname, '../src/data/squads')
const _cache: Record<string, Squad[]> = {}
export const loadDir = (name: string): Squad[] =>
  (_cache[name] ??= readdirSync(`${DIR}/${name}`).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(`${DIR}/${name}/${f}`, 'utf8'))))

export const F433 = FORMATIONS.find((f) => f.id === '4-3-3')!

// Greedy auto-draft: always take the best eligible player. Returns the XI entries.
export function draftXI(pool: Squad[], rng: Rng, stars = false, potPicks: readonly number[] = POT_PICKS, catalogRevision?: string): XIEntry[] {
  let d = startDraft(pool, F433, rng, 0, stars, potPicks, 0, ENGINE_VERSION, catalogRevision)
  let guard = 0
  while (!isDraftDone(d) && guard++ < 60) {
    const cands = d.current.players
      .map((p) => ({ p, slots: eligibleSlotsFor(p, d) }))
      .filter((x) => x.slots.length > 0)
    if (!cands.length) break
    cands.sort((a, b) => b.p.overall - a.p.overall)
    d = pickPlayer(d, cands[0].p, cands[0].slots[0])
  }
  return d.picks.filter(Boolean).map((p, i) => ({ pos: F433.slots[i].pos, name: p!.name, overall: p!.overall }))
}

export function buildUser(xi: XIEntry[], cupEdge = 0): TeamInfo {
  return {
    id: 'user', name: 'U', shortName: 'U', colors: { primary: '#000', secondary: '#fff' },
    ratings: ratingsFromXI(xi), mods: combineMods(STYLE_MODS.balanced, formationMods(F433)),
    form: 0, isUser: true, cupEdge: cupEdge || undefined,
  }
}

// The opponent field per mode — mirrors App.tsx buildSeason so tests see the real matchups.
export function fieldFor(mode: Mode, pots: Squad[][], need: number): Squad[] {
  if (mode === 'copadobrasil') {
    const elite = pots[3].slice(0, 24)
    const e = need - elite.length
    return [
      ...pots[0].slice(0, Math.max(0, e - Math.round(e * 0.59))),
      ...pots[1].slice(0, Math.round(e * 0.36)),
      ...pots[2].slice(0, Math.round(e * 0.23)),
      ...elite,
    ].slice(0, need)
  }
  if (mode === 'facup') {
    const giants = pots[3].slice(0, 48)
    const lower = [...pots[0], ...pots[1], ...pots[2]].slice(0, need - giants.length)
    return [...lower, ...giants]
  }
  if (mode === 'worldcup' || mode === 'euro' || mode === 'copaamerica' || mode === 'clubworldcup' || mode === 'libertadores' || mode === 'sudamericana' || mode === 'season' || mode === 'champions') {
    const all = [...pots[3], ...pots[2], ...pots[1], ...pots[0]]
    return all.length <= need ? all : Array.from({ length: need }, (_, i) => all[Math.round((i * (all.length - 1)) / (need - 1))])
  }
  // roundRobin / knockout2002: strong-tilted spread (1:2:4:5), good enough for tests.
  const all = [...pots[3], ...pots[3], ...pots[2], ...pots[2], ...pots[1], ...pots[0]]
  return all.slice(0, need)
}

const uniqueSquads = (squads: Squad[]): Squad[] =>
  [...new Map(squads.map((squad) => [squad.id, squad])).values()]

function takeSeasonField(squads: Squad[], count: number, rng: Rng, label: string): Squad[] {
  const available = uniqueSquads(squads)
  if (available.length < count) throw new Error(`${label} requires ${count} squads (received ${available.length})`)
  return shuffle(available, rng).slice(0, count)
}

export function seasonFieldFor(league: League, rng: Rng): { team: TeamInfo; xi: XIEntry[] }[] {
  if (league !== 'brasileirao' && league !== 'english') {
    throw new Error(`season harness does not support ${league}`)
  }
  const tagged = (squad: Squad, competition: TeamInfo['seasonCompetition']) => {
    const team = squadToTeam(squad)
    team.seasonCompetition = competition
    return { team, xi: xiEntries(squad) }
  }
  const leaguePool = league === 'english' ? loadDir('english') : loadDir('brasileirao')
  const cupPool = league === 'english'
    ? [...loadDir('english'), ...loadDir('englishcup')]
    : [...loadDir('brasileirao'), ...loadDir('cup')]
  const continentalPool = league === 'english'
    ? buildChampionsPool(CHAMPIONS_SQUADS, loadDir('english'))
    : [...loadDir('libertadores'), ...loadDir('brasileirao')]
  const leagueField = takeSeasonField(leaguePool, 19, rng, 'season league field').map((squad) => tagged(squad, 'league'))
  const domesticField = takeSeasonField(cupPool, league === 'english' ? 63 : 31, rng, 'season domestic cup field')
    .map((squad) => tagged(squad, 'domesticCup'))
  const continentalField = takeSeasonField(continentalPool, league === 'english' ? 35 : 7, rng, 'season continental field')
    .map((squad) => tagged(squad, 'continental'))
  const worldField = takeSeasonField(loadDir('wc2026'), 8, rng, 'season World Cup field')
    .map((squad) => tagged(squad, 'worldCup'))
  return [...leagueField, ...domesticField, ...continentalField, ...worldField]
}

export interface RunResult {
  season: SeasonState
  knockoutTies: Tie[] // every resolved knockout tie across the run
}

// The strength pots of a pool. Splitting a pool builds the best XI of every squad, the expensive
// part of starting a season, and a test starts the same pool once per seed, so a pool is split once.
// The pots depend on the squads alone, and the squads are read-only here (loadDir hands the same
// objects to every test of a file); a pool that no longer holds the same squads, or a squad with
// another player list, is split again.
const splitPools = new WeakMap<Squad[], { squads: Squad[]; players: Squad['players'][]; pots: Squad[][] }>()
function potsOf(pool: Squad[]): Squad[][] {
  const known = splitPools.get(pool)
  if (known && known.squads.length === pool.length && pool.every((squad, at) => squad === known.squads[at] && squad.players === known.players[at])) return known.pots
  const pots = splitPots(pool)
  // Shared by every season of the pool: each one shuffles its own copy.
  pots.forEach((pot) => Object.freeze(pot))
  splitPools.set(pool, { squads: [...pool], players: pool.map((squad) => squad.players), pots })
  return pots
}

// Draft an XI and build a fresh season (nothing played yet), exactly as runSeason starts one.
export function startSeason(mode: Mode, league: League, pool: Squad[], seed: number, cupEdge: number, stars = false, potPicks: readonly number[] = potPicksFor(mode)): { s: SeasonState; rng: Rng } | null {
  const rng = mulberry32(seed * 9 + 3)
  const xi = draftXI(pool, rng, stars, potPicks)
  if (xi.length < 11) return null
  const user = buildUser(xi, cupEdge)
  user.rivalEdge = rivalEdgeFor(league, stars)
  const need = teamsFor(league, mode) - 1 // a round-robin league is sized by its row (src/engine/leagues.ts)
  const pots = potsOf(pool).map((p) => shuffle(p, rng))
  const opp = mode === 'season'
    ? seasonFieldFor(league, rng)
    : fieldFor(mode, pots, need).slice(0, need).map((q) => ({ team: squadToTeam(q), xi: xiEntries(q) }))
  return { s: createSeason(mode, league, user, xi, opp, rng), rng }
}

// One step of the first phase ('league'): a group matchday, a calendar fixture or a league round.
export function playLeaguePhaseRound(s: SeasonState, rng: Rng): void {
  if (s.mode === 'season' || s.mode === 'champions') playSeasonRound(s, rng)
  else (usesGroupStage(s.mode) ? playGroupRound : playLeagueRound)(s, rng)
}

// Build and play a whole season to a terminal phase, collecting every resolved knockout tie.
export function runSeason(mode: Mode, league: League, pool: Squad[], seed: number, cupEdge: number, stars = false, potPicks: readonly number[] = potPicksFor(mode)): RunResult | null {
  const started = startSeason(mode, league, pool, seed, cupEdge, stars, potPicks)
  if (!started) return null
  const { s, rng } = started

  let guard = 0
  while (s.phase === 'league' && guard++ < 80) playLeaguePhaseRound(s, rng)

  const seen = new Set<Tie>()
  const knockoutTies: Tie[] = []
  const collect = () => {
    if (!s.playoffs) return
    for (const t of s.playoffs.ties) if (t.winner !== undefined && !seen.has(t)) { seen.add(t); knockoutTies.push(t) }
  }
  guard = 0
  while (s.phase === 'playoffs' && guard++ < 60) {
    const before = s.playoffs!.ties
    playPlayoffLeg(s, rng)
    for (const t of before) if (t.winner !== undefined && !seen.has(t)) { seen.add(t); knockoutTies.push(t) }
    collect()
  }
  collect()
  return { season: s, knockoutTies }
}

export const POOLS: Record<string, () => Squad[]> = {
  brasileirao: () => loadDir('brasileirao'),
  brasileirao2026: () => loadDir('brasileirao2026'),
  brasileiraoCup: () => [...loadDir('brasileirao'), ...loadDir('cup')],
  english: () => loadDir('english'),
  englishCup: () => [...loadDir('english'), ...loadDir('englishcup')],
  champions: () => buildChampionsPool(CHAMPIONS_SQUADS, loadDir('english'), undefined, europeanLeagueChampions({
    bundesliga: loadDir('bundesliga'), seriea: loadDir('seriea'), ligue1: loadDir('ligue1'),
  })),
  selecoes: () => loadDir('selecoes'),
  wc2026: () => loadDir('wc2026'),
  copaamerica: () => buildCopaAmericaPool([...loadDir('copaamerica'), ...loadDir('selecoes'), ...loadDir('wc2026')]),
  clubworldcup: () => buildClubWorldCupPool(
    POOLS.champions(), loadDir('libertadores'), loadDir('brasileirao'), loadDir('clubworldcup'),
  ),
  euro: () => loadDir('euro'),
  // exclusive clubs ∪ all Brazilian sides ∪ the Argentine league champions (the pool of ENGINE_VERSION)
  libertadores: () => [...loadDir('libertadores'), ...loadDir('brasileirao'), ...argentineLeagueChampions(loadDir('argentina'))],
  bundesliga: () => buildEuropeanLeaguePool('bundesliga', loadDir('bundesliga'), POOLS.champions()),
  seriea: () => buildEuropeanLeaguePool('seriea', loadDir('seriea'), POOLS.champions()),
  ligue1: () => buildEuropeanLeaguePool('ligue1', loadDir('ligue1'), POOLS.champions()),
  mls: () => loadDir('mls'),
  ligamx: () => buildAmericasLeaguePool('ligamx', loadDir('ligamx'), loadDir('libertadores')),
  argentina: () => buildAmericasLeaguePool('argentina', loadDir('argentina'), loadDir('libertadores')),
  sudamericana: () => buildSudamericanaPool(loadDir('libertadores'), loadDir('sudamericana')),
}
