import { SUDAMERICANA_SQUAD_COUNT } from '../src/data/sudamericanaPool'
import { COPA_AMERICA_NATIONS, COPA_AMERICA_GENERATED_SQUAD_COUNT, COPA_AMERICA_SQUAD_COUNT } from '../src/data/copaAmericaPool'
import { getPool, loadPool } from '../src/data/squads'
import { loadCatalogPool } from '../src/catalogPools'
import { poolStatsFor } from '../src/data/poolStats'
import { neutralVenueForCompetition, singleLegStage } from '../src/engine/season'
import { describe, it, expect, vi } from 'vitest'
import { POOLS, runSeason, draftXI, loadDir, playLeaguePhaseRound, F433, type RunResult } from './harness'
import { mulberry32 } from '../src/engine/rng'
import {
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  DAILY_DUEL_FORMATION_IDS,
  DAILY_GROUPS,
  DAILY_MODIFIER_FIRST_DAY_INDEX,
  dailyChallengeFor,
  dailyDrawSeed,
  dailyExtraChallengeFor,
  groupForDaily,
  groupForLeague,
  resolveDailyDuel,
} from '../src/engine/daily'
import { competitionBlurb, competitionName, easeOff, emptyTable, hardCaps, matchLambdas, matchOdds, maxGamesFor, MODE_CONFIG, modesForLeague, pickScorers, pickAssist, rivalEdgeFor, simMatch, sortTable, teamsFor, type League, type Mode, type TableRow, type XIEntry } from '../src/engine/sim'
import { ARGENTINA_FORMAT, LEAGUES, LIGA_MX_FORMAT, MLS_FORMAT, regularPhaseShape, seasonCalendarCompetitionsFor, seasonCalendarFor, seasonCompetitionsFor, type LeagueProfile } from '../src/engine/leagues'
import { maxSubstitutions } from '../src/engine/liveMatch'
import { getLang, setLang } from '../src/i18n'
import { buildSeasonFromConfig, buildUserTeam, draftPoolForConfig, drawRngForConfig, REPLAY_POOL_CONFIGS, requiredPoolsFor, xiFromDraft } from '../src/engine/dailyReplay'
import { clearFreeDraftSlot, fitsFreeDraftSlot, freeDraftCandidates, placeFreeDraftPlayer, startFreeDraft } from '../src/engine/freeDraft'
import { practiceCompetitions } from '../src/practiceCompetitions'
import { practiceConfig } from '../src/practiceRun'
import { soloCompetitions } from '../src/soloCompetitions'
import { competitionAccess } from '../src/entitlements'
import {
  canSign,
  eligibleSlotsFor,
  isDraftDone,
  nextSquad,
  noSignableLeft,
  personKey,
  pickPlayer,
  potPicksFor,
  rerollBudget,
  rosterDraftDone,
  samePersonInDraft,
  canSignMidSeasonPlayer,
  midSeasonDraftDone,
  signMidSeasonPlayer,
  sign,
  splitPots,
  startDraft,
  startDailyDuelDraft,
  startMidSeasonDraft,
  startRosterDraft,
  MIDSEASON_DRAFT_PICKS,
  MIDSEASON_ROSTER_TARGET,
  reroll,
  type DraftState,
  type PickedPlayer,
} from '../src/engine/draft'
import { FORMATIONS, type Formation } from '../src/engine/formations'
import { bracketSlots, commitUserPlayoffMatch, commitUserSeasonMatch, createSeason, CUP_ELITE, CUP_MID, CUP_PHASE1, decideTwoLeg, declineSeasonWorldCup, managerMidSeasonDraftReady, MAX_SHOOTOUT_SUDDEN_DEATH_ROUNDS, neutralVenueForMatchLabel, playGroupRound, playLeagueRound, playPlayoffLeg, playPlayoffLegPartial, playSeasonRound, runShootout, runShootoutWithXI, seasonCompetitionSummaries, seasonCompetitionTable, seasonEliminationStage, seasonFixtureCompetition, seasonTrophyCount, userMatchOutcome, userRecord, type SeasonCompetitionKey, type SeasonState, type Tie, type UserMatch } from '../src/engine/season'
import { PENALTIES_PER_TEAM_MATCH, PENALTY_OPEN_PLAY_XG_DEBIT, simulatePenaltyIncidents } from '../src/engine/penalties'
import { libertadoresGroupFixtures, singleRoundRobin, type Fixture } from '../src/engine/schedule'
import { bestXI, ratingsFromXI, xiEntries, type TeamInfo } from '../src/engine/team'

import { autoPickLineup, type RosterPlayer } from '../src/engine/roster'
import { BR_WINS_TIEBREAK_FROM_ENGINE_VERSION, ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { championsClubYearKey } from '../src/data/championsPool'
import { EUROPEAN_LEAGUE_POOLS, EUROPEAN_LEAGUES, type EuropeanLeague } from '../src/data/europeanLeagues'
import { AMERICAS_LEAGUE_POOLS, ARGENTINE_LEAGUE_CHAMPIONS } from '../src/data/americasLeagues'
import { DAILY_DUEL_FORMATION_V2_DAY_INDEX, DAILY_DUEL_POOLS, DAILY_DUEL_POOLS_V2, DAILY_DUEL_RIVALRIES, DAILY_DUEL_RIVALRIES_V2, dailyDuelDayIndexForDate, dailyDuelPoolForDay } from '../src/data/dailyDuels'
import { DAILY_DUEL_CALENDAR } from '../src/data/dailyDuelCalendar'
import type { Player, Pos, Squad } from '../src/data/types'

import { CAREER_REGIONS, careerLeaguePoolFor } from '../src/career/calendar'
import { isCareerDraftDone, pickCareerDraftPlayer, startCareerPlayerDraft } from '../src/career/careerDraft'

describe('Career draft invariants', () => {
  it.each(CAREER_REGIONS)('offers a complete unique 22-player draft in %s', (region) => {
    const pool = POOLS[careerLeaguePoolFor(region)]()
    let draft = startCareerPlayerDraft(pool, 321)
    for (let round = 0; round < 22; round++) {
      expect(draft.round).toBe(round)
      expect(draft.options.length).toBeGreaterThan(0)
      const candidate = draft.options[0]
      expect(draft.picked.some((player) => player.id === candidate.id || player.name === candidate.name)).toBe(false)
      draft = pickCareerDraftPlayer(draft, pool, candidate.id)
    }
    expect(isCareerDraftDone(draft)).toBe(true)
    expect(draft.picked).toHaveLength(22)
    expect(new Set(draft.picked.map((player) => player.id)).size).toBe(22)
    expect(draft.options).toEqual([])
  })
})

const POSITIONS_REVISION = 'v8-league-positions'
const LEGACY_REVISION = 'v8-legacy'
const calibrationDrafts = [LEGACY_REVISION, POSITIONS_REVISION].flatMap((catalogRevision) => [
  { draft: 'classic', stars: false, catalogRevision },
  { draft: 'Stars', stars: true, catalogRevision },
])

function calibrationPool(league: League, catalogRevision: string): Promise<Squad[]> {
  // The bundled v8 pool is A; the corrected live JSON contains B's roster inputs.
  return catalogRevision === LEGACY_REVISION
    ? loadCatalogPool(league, false, ENGINE_VERSION, LEGACY_REVISION)
    : Promise.resolve(POOLS[league]())
}

function isUnverifiedPositionArray(positions: readonly string[]): boolean {
  return ['ZAG/LD/LE', 'VOL/MEI', 'CA/PD/PE'].includes(positions.join('/'))
}

// These policies only apply to the revision with reviewed league squads.
describe('catalog position revision', () => {
  it('fits every owned squad without emergency positions or generic arrays', () => {
    const chunks = ['argentina', 'bundesliga', 'ligamx', 'ligue1', 'mls', 'seriea']
    const squads = chunks.flatMap((chunk) => loadDir(chunk))
    expect(squads).toHaveLength(199)
    let switches = 0
    for (const squad of squads) {
      for (const requested of FORMATIONS) {
        const xi = xiEntries(squad, requested, POSITIONS_REVISION)
        const label = `${squad.id} requested ${requested.id}`
        expect(xi, label).toHaveLength(11)
        expect(new Set(xi.map(({ name }) => name)).size, label).toBe(11)
        for (const { name, overall, pos } of xi) {
          const player = squad.players.find((p) => p.name === name)!
          expect(player.pos, `${label}: ${name}`).toContain(pos)
          expect(isUnverifiedPositionArray(player.pos), `${label}: ${name}`).toBe(false)
          expect(overall, `${label}: ${name}`).toBe(player.overall)
        }
        const natural = [requested, ...FORMATIONS.filter((f) => f.id !== requested.id)].find((f) => {
          const qualified = { ...squad, players: squad.players.filter((p) => !isUnverifiedPositionArray(p.pos)) }
          const fit = bestXI(qualified, f)
          return fit.length === 11 && fit.every(({ pos, player }) => player.pos.includes(pos))
        })!
        expect(xi.map(({ pos }) => pos), label).toEqual(natural.slots.map(({ pos }) => pos))
        if (natural !== requested) switches++
      }
    }
    expect(switches).toBeGreaterThan(0)
  })

  it('uses the chosen CPU XI for both its sector ratings and scorers in a solo season', () => {
    const league = 'mls'
    const pool = POOLS[league]()
    const cfg = { league, mode: 'knockout2002', formationId: '4-3-3', style: 'balanced', teamName: 'XI', encyclopedia: false, manager: false, stars: false } as const
    const xi = draftXI(pool, mulberry32(31))
    const run = (catalogRevision?: string) => buildSeasonFromConfig(
      { ...cfg, catalogRevision }, buildUserTeam(cfg, xi), xi, mulberry32(32), null, { pool: () => pool },
    ).season
    const legacy = run()
    expect(run(LEGACY_REVISION)).toEqual({ ...legacy, id: legacy.id + 1 })
    const b = run(POSITIONS_REVISION)
    expect(run(POSITIONS_REVISION)).toEqual({ ...b, id: b.id + 1 })
    const v7 = buildSeasonFromConfig(
      { ...cfg, catalogRevision: POSITIONS_REVISION, engineVersion: PREVIOUS_ENGINE_VERSION }, buildUserTeam(cfg, xi),
      xi, mulberry32(32), null, { engineVersion: PREVIOUS_ENGINE_VERSION, pool: () => pool },
    ).season
    expect(v7).toEqual({ ...legacy, id: v7.id })
    expect(b.teams.map(({ id }) => id)).toEqual(legacy.teams.map(({ id }) => id))
    expect(b.xiByTeam).not.toEqual(legacy.xiByTeam)
    for (const [index, team] of b.teams.entries()) {
      if (team.isUser) continue
      const starters = b.xiByTeam[index]
      expect(starters, team.id).toEqual(xiEntries(pool.find((s) => s.id === team.id)!, FORMATIONS[1], POSITIONS_REVISION))
      expect(team.ratings, team.id).toEqual(ratingsFromXI(starters))
    }
  })

  it('keeps reused Champions and Libertadores squads on their unreviewed legacy selection', () => {
    const reused = [
      ...EUROPEAN_LEAGUES.flatMap((league) => POOLS[league]().filter((s) => s.league !== league)),
      ...(['argentina', 'ligamx'] as const).flatMap((league) => POOLS[league]().filter((s) => s.league !== league)),
    ]
    expect(reused).toHaveLength(77)
    expect(reused.some((s) => s.id === '2010-inter-milan' && s.league === 'champions')).toBe(true)
    const exceptions = reused.filter((squad) => bestXI(squad).some(({ pos, player }) => !player.pos.includes(pos)))
    expect(exceptions.length).toBeGreaterThan(0)
    for (const squad of reused) {
      for (const formation of FORMATIONS) {
        expect(xiEntries(squad, formation, POSITIONS_REVISION), `${squad.id} ${formation.id}`)
          .toEqual(xiEntries(squad, formation))
      }
    }
  })

  it('only splits the corrected Jorge Rodríguez namesakes on B, including after draft serialization', () => {
    const pool = loadDir('ligamx')
    const old = pool.find((s) => s.id === '1997-santos-laguna')!
    const current = pool.find((s) => s.id === '2025-monterrey')!
    const other = pool.find((s) => s.id === '2023-toluca')!
    const jorge = (squad: typeof current) => squad.players.find((p) => p.name === 'Jorge Rodríguez')!
    const first = { name: jorge(old).name, squadId: old.id }
    const second = { name: jorge(current).name, squadId: current.id }
    const third = { name: jorge(other).name, squadId: other.id }
    for (const revision of [undefined, LEGACY_REVISION, POSITIONS_REVISION]) {
      const canSplit = revision === POSITIONS_REVISION
      expect(samePersonInDraft(first, second, ENGINE_VERSION, revision)).toBe(!canSplit)
      expect(samePersonInDraft(second, first, ENGINE_VERSION, revision)).toBe(!canSplit)
      expect(samePersonInDraft(second, third, ENGINE_VERSION, revision)).toBe(true)
      expect(samePersonInDraft(first, second, PREVIOUS_ENGINE_VERSION, revision)).toBe(true)
      const draft = startFreeDraft(pool, FORMATIONS[1], ENGINE_VERSION, revision)
      expect(draft.catalogRevision).toBe(revision)
      const slot = FORMATIONS[1].slots.findIndex(({ pos }) => jorge(old).pos.includes(pos))
      const signed = placeFreeDraftPlayer(draft, old, jorge(old), slot)
      const resumed: DraftState = JSON.parse(JSON.stringify(signed))
      const secondSlot = FORMATIONS[1].slots.findIndex(({ pos }, i) => i !== slot && jorge(current).pos.includes(pos))
      expect(fitsFreeDraftSlot(resumed, current, jorge(current), secondSlot)).toBe(canSplit)

      const manager = startRosterDraft([old], mulberry32(23), 0, 0, false, undefined, ENGINE_VERSION, revision)
      const signedRoster = sign(manager, jorge(old))
      expect(signedRoster.catalogRevision).toBe(revision)
      expect(signedRoster.roster).toHaveLength(1)
      expect(canSign(signedRoster, jorge(current), current.id)).toBe(canSplit)
      const reinforcements = pool.map((squad) => ({ ...squad, players: [jorge(current)], id: current.id }))
      const startArrival = () => startMidSeasonDraft(reinforcements, mulberry32(29), signedRoster.roster, ENGINE_VERSION, revision)
      if (canSplit) expect(canSignMidSeasonPlayer(startArrival(), jorge(current))).toBe(true)
      else expect(startArrival).toThrow('No mid-season draft squad available')
    }
  })

  it('keeps v8 aliases and the conservative rule for unmapped namesakes', () => {
    const aliased = { name: 'Danilo Santos', squadId: '2026-brazil' }
    const canonical = { name: 'Danilo', squadId: '2026-botafogo' }
    for (const revision of [undefined, LEGACY_REVISION, POSITIONS_REVISION]) {
      expect(samePersonInDraft(aliased, canonical, ENGINE_VERSION, revision)).toBe(true)
      expect(samePersonInDraft(canonical, aliased, ENGINE_VERSION, revision)).toBe(true)
      expect(samePersonInDraft(aliased, canonical, PREVIOUS_ENGINE_VERSION, revision)).toBe(false)
      expect(samePersonInDraft(
        { name: 'Jorge Rodriguez', squadId: '1997-santos-laguna' },
        { name: 'Jorge Rodríguez', squadId: 'unmapped-squad' }, ENGINE_VERSION, revision,
      )).toBe(true)
    }
  })
})

// Each playable (mode, league) combo with its tuned cupEdge, plus what the knockout should do.
// `et`: do single-match knockout draws play extra time?  `pens`: does the mode produce shootouts?
// `band`: the champion-rate window (loose, so real difficulty breaks trip it but noise doesn't).
type Lg = 'brasileirao' | 'english' | 'selecoes' | 'wc2026' | 'champions'
const MODES: {
  mode: Mode; league: Lg; pool: keyof typeof POOLS; cupEdge: number; n: number
  et?: boolean; pens?: boolean; band?: [number, number]
}[] = [
  { mode: 'roundRobin', league: 'brasileirao', pool: 'brasileirao', cupEdge: 0, n: 20 },
  { mode: 'roundRobin', league: 'english', pool: 'english', cupEdge: 0, n: 20 },
  { mode: 'knockout2002', league: 'brasileirao', pool: 'brasileirao', cupEdge: 0, n: 30 },
  // The cup/WC modes use a bigger sample so the champion-rate window isn't flaky. They draft the
  // weaker CUP_POT_PICKS (3-4-2-2) so a trophy stays earned — the cups land ~13-15%, and the Classic
  // World Cup is the hardest (~1.7%) so its lower bound is 0. Bands are loose: catch a difficulty
  // regression (a draft/edge change swinging it back toward "too easy" or "impossible"), not noise.
  { mode: 'copadobrasil', league: 'brasileirao', pool: 'brasileiraoCup', cupEdge: 13, n: 120, et: false, pens: true, band: [0.04, 0.27] },
  { mode: 'facup', league: 'english', pool: 'englishCup', cupEdge: 6, n: 120, et: true, pens: true, band: [0.04, 0.26] },
  { mode: 'worldcup', league: 'selecoes', pool: 'selecoes', cupEdge: 0, n: 120, et: true, pens: true, band: [0, 0.08] },
  { mode: 'worldcup', league: 'wc2026', pool: 'wc2026', cupEdge: 3, n: 120, et: true, pens: true, band: [0.04, 0.27] },
]

const ALL_MODE_CASES: {
  name: string
  mode: Mode
  league: League
  pool: keyof typeof POOLS
  cupEdge: number
}[] = [
  { name: 'Brasileirão league', mode: 'roundRobin', league: 'brasileirao', pool: 'brasileirao', cupEdge: 0 },
  { name: 'Brasileirão 2026 league', mode: 'roundRobin', league: 'brasileirao2026', pool: 'brasileirao2026', cupEdge: 0 },
  { name: 'Premier League', mode: 'roundRobin', league: 'english', pool: 'english', cupEdge: 0 },
  { name: 'Bundesliga', mode: 'roundRobin', league: 'bundesliga', pool: 'bundesliga', cupEdge: 0 },
  { name: 'Serie A', mode: 'roundRobin', league: 'seriea', pool: 'seriea', cupEdge: 0 },
  { name: 'Ligue 1', mode: 'roundRobin', league: 'ligue1', pool: 'ligue1', cupEdge: 0 },
  { name: '2002 knockout', mode: 'knockout2002', league: 'brasileirao', pool: 'brasileirao', cupEdge: 0 },
  { name: 'Copa do Brasil', mode: 'copadobrasil', league: 'brasileirao', pool: 'brasileiraoCup', cupEdge: 13 },
  { name: 'FA Cup', mode: 'facup', league: 'english', pool: 'englishCup', cupEdge: 6 },
  { name: 'Classic World Cup', mode: 'worldcup', league: 'selecoes', pool: 'selecoes', cupEdge: 0 },
  { name: 'World Cup 2026', mode: 'worldcup', league: 'wc2026', pool: 'wc2026', cupEdge: 3 },
  { name: 'Libertadores', mode: 'libertadores', league: 'libertadores', pool: 'libertadores', cupEdge: 0 },
  { name: 'Copa Sudamericana', mode: 'sudamericana', league: 'sudamericana', pool: 'sudamericana', cupEdge: 0 },
  { name: 'Champions', mode: 'champions', league: 'champions', pool: 'champions', cupEdge: 0 },
  { name: 'Brazilian Season', mode: 'season', league: 'brasileirao', pool: 'brasileirao', cupEdge: 0 },
  { name: 'English Season', mode: 'season', league: 'english', pool: 'english', cupEdge: 0 },
]

const invariantRunCache = new Map<string, RunResult | null>()

function invariantRun(entry: (typeof ALL_MODE_CASES)[number], seed = 17, cupEdge = entry.cupEdge): RunResult {
  const key = `${entry.mode}:${entry.league}:${entry.pool}:${seed}:${cupEdge}`
  if (!invariantRunCache.has(key)) {
    invariantRunCache.set(key, runSeason(entry.mode, entry.league, POOLS[entry.pool](), seed, cupEdge))
  }
  const result = invariantRunCache.get(key)
  if (!result) throw new Error(`${entry.name} did not produce a season`)
  return result
}

const CHAMPION_ROUND_CASES: {
  entry: (typeof ALL_MODE_CASES)[number]
  rounds: [string, number][]
}[] = [
  {
    entry: ALL_MODE_CASES.find((entry) => entry.mode === 'copadobrasil')!,
    rounds: [['phase1', 8], ['phase2', 8], ['phase3', 8], ['phase4', 8], ['phase5', 16], ['round16', 8], ['quarterfinals', 4], ['semifinals', 2], ['final', 1]],
  },
  {
    entry: ALL_MODE_CASES.find((entry) => entry.mode === 'facup')!,
    rounds: [['faround1', 32], ['faround2', 16], ['faround3', 32], ['faround4', 16], ['faround5', 8], ['quarterfinals', 4], ['semifinals', 2], ['final', 1]],
  },
  {
    entry: ALL_MODE_CASES.find((entry) => entry.mode === 'champions')!,
    rounds: [['championsplayoff', 8], ['round16', 8], ['quarterfinals', 4], ['semifinals', 2], ['final', 1]],
  },
  {
    entry: ALL_MODE_CASES.find((entry) => entry.mode === 'libertadores')!,
    rounds: [['round16', 8], ['quarterfinals', 4], ['semifinals', 2], ['final', 1]],
  },
]

function championInvariantRun(entry: (typeof ALL_MODE_CASES)[number]): RunResult {
  for (let seed = 0; seed < 40; seed++) {
    const result = invariantRun(entry, seed, 100)
    if (result.season.phase === 'champion') return result
  }
  throw new Error(`${entry.name} produced no champion run with the invariant test edge`)
}

const fixtureOpponent = (f: Fixture, team: number): number =>
  f.home === team ? f.away : f.home

const testXI: XIEntry[] = [
  { pos: 'GOL', name: 'Keeper', overall: 70 },
  { pos: 'LD', name: 'RB', overall: 70 },
  { pos: 'ZAG', name: 'CB1', overall: 70 },
  { pos: 'ZAG', name: 'CB2', overall: 70 },
  { pos: 'LE', name: 'LB', overall: 70 },
  { pos: 'VOL', name: 'DM', overall: 70 },
  { pos: 'MEI', name: 'AM', overall: 70 },
  { pos: 'PE', name: 'LW', overall: 70 },
  { pos: 'PD', name: 'RW', overall: 70 },
  { pos: 'CA', name: 'ST1', overall: 70 },
  { pos: 'CA', name: 'ST2', overall: 70 },
]

const testTeam = (i: number): TeamInfo => ({
  id: `team-${i}`,
  name: `Team ${i}`,
  shortName: `T${i}`,
  colors: { primary: '#111111', secondary: '#eeeeee' },
  ratings: { def: 70, mid: 70, atk: 70, overall: 70 },
  mods: { own: 1, opp: 1 },
  form: 0,
  isUser: i === 0,
})

const ratedXI = (overall: number): XIEntry[] =>
  testXI.map((p) => ({ ...p, overall }))

const ratedTeam = (i: number, overall: number, sourceLeague: League = 'champions'): TeamInfo => ({
  ...testTeam(i),
  sourceLeague,
  ratings: { def: overall, mid: overall, atk: overall, overall },
})

const seasonTeam = (i: number, seasonCompetition: SeasonCompetitionKey, sourceLeague: League = 'brasileirao'): TeamInfo => ({
  ...testTeam(i),
  sourceLeague,
  seasonCompetition,
})

const seedPosition = (seedOrder: number[], team: number): number => seedOrder.indexOf(team) + 1

const championsPlayoffPath = (position: number): 'I' | 'II' | 'III' | 'IV' => {
  if ([9, 10, 23, 24].includes(position)) return 'I'
  if ([11, 12, 21, 22].includes(position)) return 'II'
  if ([13, 14, 19, 20].includes(position)) return 'III'
  if ([15, 16, 17, 18].includes(position)) return 'IV'
  throw new Error(`invalid Champions playoff position ${position}`)
}

const expectChampionsPlayoffDraw = (seedOrder: number[], ties: { a: number; b: number }[]) => {
  expect(ties).toHaveLength(8)
  expect(new Set(ties.flatMap((t) => [t.a, t.b])).size).toBe(16)
  for (const tie of ties) {
    const aPos = seedPosition(seedOrder, tie.a)
    const bPos = seedPosition(seedOrder, tie.b)
    const seeded = [aPos, bPos].find((p) => p >= 9 && p <= 16)
    const unseeded = [aPos, bPos].find((p) => p >= 17 && p <= 24)
    expect(seeded, `tie ${aPos}v${bPos} must have one 9-16 seed`).toBeDefined()
    expect(unseeded, `tie ${aPos}v${bPos} must have one 17-24 seed`).toBeDefined()
    expect(championsPlayoffPath(seeded!)).toBe(championsPlayoffPath(unseeded!))
  }
}

const expectChampionsRound16Draw = (seedOrder: number[], ties: { a: number; b: number }[]) => {
  const topSeedsBySlot = [[1, 2], [7, 8], [3, 4], [5, 6], [1, 2], [7, 8], [3, 4], [5, 6]]
  const playoffPathBySlot = ['IV', 'I', 'III', 'II', 'IV', 'I', 'III', 'II'] as const
  expect(ties).toHaveLength(8)
  expect(new Set(ties.flatMap((t) => [t.a, t.b])).size).toBe(16)
  for (const [i, tie] of ties.entries()) {
    const seededPos = seedPosition(seedOrder, tie.a)
    const playoffWinnerPos = seedPosition(seedOrder, tie.b)
    expect(topSeedsBySlot[i], `round16 slot ${i + 1} top seed`).toContain(seededPos)
    expect(championsPlayoffPath(playoffWinnerPos), `round16 slot ${i + 1} playoff path`).toBe(playoffPathBySlot[i])
  }
}

function expectFairChampionsLeaguePhase(season: SeasonState): void {
  const participants = season.seasonCompetitionTeams!.continental!
  const others = participants
    .filter((team) => team !== season.userIndex)
    .sort((a, b) => season.teams[b].ratings.overall - season.teams[a].ratings.overall)
  const pots = [
    [season.userIndex, ...others.slice(0, 8)],
    others.slice(8, 17),
    others.slice(17, 26),
    others.slice(26, 35),
  ]
  const potOf = new Map(pots.flatMap((pot, index) => pot.map((team) => [team, index] as const)))
  const rounds = season.seasonSchedule!.filter((f) => f.label.includes('Champions · fase de liga'))
  const fixtures = rounds.flatMap((round) => round.roundFixtures!)

  expect(rounds).toHaveLength(8)
  for (const round of rounds) {
    expect(round.roundFixtures).toHaveLength(18)
    expect(new Set(round.roundFixtures!.flatMap((f) => [f.home, f.away])).size).toBe(36)
  }
  for (const team of participants) {
    const matches = fixtures.filter((f) => f.home === team || f.away === team)
    const opponents = matches.map((f) => f.home === team ? f.away : f.home)
    const opponentsPerPot = [0, 0, 0, 0]
    opponents.forEach((opponent) => opponentsPerPot[potOf.get(opponent)!]++)
    expect(matches, `team ${team} must play eight league-phase matches`).toHaveLength(8)
    expect(new Set(opponents).size, `team ${team} repeated an opponent`).toBe(8)
    expect(matches.filter((f) => f.home === team), `team ${team} home split`).toHaveLength(4)
    expect(opponentsPerPot, `team ${team} pot split`).toEqual([2, 2, 2, 2])
  }
}

const forceUserThroughCurrentTwoLegTie = (season: ReturnType<typeof createSeason>, rng: () => number) => {
  const first = playPlayoffLegPartial(season, rng)
  commitUserPlayoffMatch(season, first, [{ minute: 12, team: 'user' as const, scorer: 'Forced Goal' }], rng)
  const second = playPlayoffLegPartial(season, rng)
  commitUserPlayoffMatch(season, second, [{ minute: 12, team: 'user' as const, scorer: 'Forced Goal' }], rng)
}

describe('Brazilian multiplayer format contracts', () => {
  it('exports the exact single-player fields and staggered Copa entrant waves', () => {
    expect(MODE_CONFIG.knockout2002.teams).toBe(26)
    expect(MODE_CONFIG.knockout2002.maxGames).toBe(31)
    expect(MODE_CONFIG.copadobrasil.teams).toBe(64)
    expect(MODE_CONFIG.copadobrasil.maxGames).toBe(13)
    expect(CUP_PHASE1 + CUP_MID * 3 + CUP_ELITE).toBe(MODE_CONFIG.copadobrasil.teams)
    expect(CUP_PHASE1).toBe(16)
    expect(CUP_MID).toBe(8)
    expect(CUP_ELITE).toBe(24)
    expect(new Set(bracketSlots(32))).toEqual(new Set(Array.from({ length: 32 }, (_, index) => index)))
  })
})

describe('neutral venue invariants', () => {
  it('keeps equal-team neutral lambdas symmetric while league matches favor home', () => {
    const home = testTeam(1)
    const away = testTeam(2)
    const regular = matchLambdas(home, away)
    const neutral = matchLambdas(home, away, true)

    expect(regular.home).toBeGreaterThan(regular.away)
    expect(neutral.home).toBeCloseTo(neutral.away, 5)
    expect(neutral.home).toBeCloseTo(regular.home, 5) // both sides carry the home xG on neutral ground
  })

  it('marks World Cups and one-off club finals neutral, but not earlier rounds or two-legged finals', () => {
    expect(neutralVenueForMatchLabel('worldcup', 'selecoes', 'Grupos · 1ª rodada')).toBe(true)
    expect(neutralVenueForMatchLabel('worldcup', 'wc2026', 'FINAL')).toBe(true)

    expect(neutralVenueForMatchLabel('champions', 'champions', 'FINAL')).toBe(true)
    expect(neutralVenueForMatchLabel('facup', 'english', 'FINAL')).toBe(true)
    expect(neutralVenueForMatchLabel('facup', 'english', 'Semifinal')).toBe(true)
    expect(neutralVenueForMatchLabel('season', 'english', 'FA Cup · semifinal')).toBe(true)
    expect(neutralVenueForMatchLabel('copadobrasil', 'brasileirao', 'Copa do Brasil · FINAL')).toBe(true)
    expect(neutralVenueForMatchLabel('libertadores', 'libertadores', 'Libertadores · FINAL')).toBe(true)

    expect(neutralVenueForMatchLabel('facup', 'english', '3ª fase')).toBe(false)
    expect(neutralVenueForMatchLabel('champions', 'champions', 'Semifinal')).toBe(false)
    expect(neutralVenueForMatchLabel('copadobrasil', 'brasileirao', 'Copa do Brasil · 1ª fase')).toBe(false)
    expect(neutralVenueForMatchLabel('knockout2002', 'brasileirao', 'FINAL — ida')).toBe(false)
    expect(neutralVenueForMatchLabel('roundRobin', 'brasileirao', 'Rodada 1')).toBe(false)
  })
})

describe('in-match penalty incidents', () => {
  it('uses the calibrated penalty rate and balances it against open-play xG', () => {
    expect(PENALTIES_PER_TEAM_MATCH).toBe(0.15)
    expect(PENALTY_OPEN_PLAY_XG_DEBIT).toBeCloseTo(0.1125, 5)
  })

  it('adds a narrated converted penalty without using the goalkeeper as the taker', () => {
    const xi: XIEntry[] = [
      { pos: 'GOL', name: 'Keeper', overall: 99 },
      { pos: 'LD', name: 'RB', overall: 70 },
      { pos: 'ZAG', name: 'CB1', overall: 70 },
      { pos: 'ZAG', name: 'CB2', overall: 70 },
      { pos: 'LE', name: 'LB', overall: 70 },
      { pos: 'VOL', name: 'DM', overall: 70 },
      { pos: 'MEI', name: 'AM', overall: 78 },
      { pos: 'PE', name: 'LW', overall: 75 },
      { pos: 'PD', name: 'RW', overall: 75 },
      { pos: 'CA', name: 'Striker', overall: 90 },
      { pos: 'CA', name: 'ST2', overall: 80 },
    ]
    const draws = [0, 0.8, 0.5, 0]
    const rng = () => draws.shift() ?? 0.99
    const result = simulatePenaltyIncidents([{ team: 'user', xi, opponentXI: xi }], 0, 90, rng)

    expect(result.goals).toEqual([{ minute: 46, team: 'user', scorer: 'Striker', penalty: true }])
    expect(result.incidents).toHaveLength(2)
    expect(result.incidents[0]).toMatchObject({ minute: 45, icon: '⚪' })
    expect(result.incidents[1]).toMatchObject({ minute: 46, icon: '⚽', team: 'user' })
  })

  it('uses match RNG to vary the weighted outfield taker instead of always choosing the best player', () => {
    const xi = testXI.map((player, index) => ({
      ...player,
      name: index === 9 ? 'Best Striker' : player.name,
      overall: index === 9 ? 99 : 70,
    }))
    const draws = [0, 0, 0.5, 0]
    const result = simulatePenaltyIncidents(
      [{ team: 'user', xi, opponentXI: xi }],
      0,
      90,
      () => draws.shift() ?? 0.99,
    )

    expect(result.goals).toHaveLength(1)
    expect(result.goals[0].scorer).toBe('RB')
    expect(result.goals[0].scorer).not.toBe('Best Striker')
  })
})

describe('round-robin league fixtures', () => {
  for (const league of ['brasileirao', 'english'] as League[]) {
    it(`${league} plays turn and return in mirrored order`, () => {
      const opponents = Array.from({ length: 19 }, (_, i) => ({ team: testTeam(i + 1), xi: testXI }))
      const season = createSeason('roundRobin', league, testTeam(0), testXI, opponents, mulberry32(123))
      expect(season.fixtures).toHaveLength(38)

      const firstTurnUserOpponents = season.fixtures.slice(0, 19).map((round) => {
        const fixture = round.find((f) => f.home === 0 || f.away === 0)
        expect(fixture, 'user must have one match per round').toBeDefined()
        return fixtureOpponent(fixture!, 0)
      })
      expect(new Set(firstTurnUserOpponents)).toEqual(new Set(Array.from({ length: 19 }, (_, i) => i + 1)))

      const secondTurnUserOpponents = season.fixtures.slice(19).map((round) => {
        const fixture = round.find((f) => f.home === 0 || f.away === 0)
        expect(fixture, 'user must have one match per return round').toBeDefined()
        return fixtureOpponent(fixture!, 0)
      })
      expect(secondTurnUserOpponents).toEqual(firstTurnUserOpponents)

      for (let round = 0; round < 19; round++) {
        expect(season.fixtures[round + 19]).toEqual(
          season.fixtures[round].map((f) => ({ home: f.away, away: f.home })),
        )
      }
    })
  }
})

describe('competition table tiebreaks and engine bounds', () => {
  const tiedRows: TableRow[] = [
    { team: 0, pts: 10, w: 3, d: 1, l: 2, gf: 8, ga: 7 },
    { team: 1, pts: 10, w: 2, d: 4, l: 0, gf: 12, ga: 4 },
  ]

  it('keeps the gated Brazilian ordering inert with the exact legacy GD-first result', () => {
    expect(sortTable(tiedRows, 'brasileirao').map((row) => row.team)).toEqual([1, 0])
    expect(sortTable(tiedRows, 'brasileirao2026').map((row) => row.team)).toEqual([1, 0])
    expect(emptyTable(2, 'brasileirao').every((row) => row.tieBreak === undefined)).toBe(true)
  })

  it('orders gated Brazilian rows by wins and persists that choice on a new table', () => {
    expect(sortTable(tiedRows, 'brasileirao', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION).map((row) => row.team)).toEqual([0, 1])
    expect(sortTable(tiedRows, 'brasileirao2026', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION).map((row) => row.team)).toEqual([0, 1])

    const table = emptyTable(2, 'brasileirao', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION)
    Object.assign(table[0], tiedRows[0])
    Object.assign(table[1], tiedRows[1])

    expect(table[0].tieBreak).toBe('br-wins-v1')
    expect(sortTable(table).map((row) => row.team)).toEqual([0, 1])
  })

  it('never applies the Brazilian rule to non-Brazilian competitions', () => {
    expect(sortTable(tiedRows, 'english').map((row) => row.team)).toEqual([1, 0])
    expect(sortTable(tiedRows, 'english', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION).map((row) => row.team)).toEqual([1, 0])
    expect(sortTable(tiedRows, 'champions', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION).map((row) => row.team)).toEqual([1, 0])
  })

  it('uses engine version 8 and the widest real Season calendar bound', () => {
    expect(ENGINE_VERSION).toBe(8)
    expect(MODE_CONFIG.season.maxGames).toBe(69)
  })
})

describe('user-regime squad gap stretch', () => {
  const gapTeam = (overall: number, isUser: boolean, cupEdge?: number): TeamInfo => ({
    id: `${isUser ? 'user' : 'ai'}-${overall}`,
    name: isUser ? 'User' : 'AI',
    shortName: isUser ? 'USR' : 'AI',
    colors: { primary: '#111111', secondary: '#eeeeee' },
    ratings: { def: overall, mid: overall, atk: overall, overall },
    mods: { own: 1, opp: 1 },
    form: 0,
    isUser,
    cupEdge,
  })

  it('strictly increases home-win probability as a user favorite grows past the old cap', () => {
    const ai = gapTeam(75, false)
    const winProbabilities = [85, 90, 95, 99].map((overall) =>
      matchOdds(gapTeam(overall, true), ai, true).w,
    )

    for (let i = 1; i < winProbabilities.length; i++) {
      expect(winProbabilities[i]).toBeGreaterThan(winProbabilities[i - 1])
    }
  })

  it('widens the lambda and hard caps only after the configured squad gap', () => {
    const fullGapUser = gapTeam(99, true)
    const fullGapAi = gapTeam(75, false)
    const fullGap = matchLambdas(fullGapUser, fullGapAi)
    expect(fullGap.home).toBeCloseTo(3.1)
    expect(fullGap.away).toBeCloseTo(0.195)
    expect(hardCaps(fullGapUser, fullGapAi)).toEqual({ home: 3.4, away: 3.0 })

    const smallGapUser = gapTeam(85, true)
    const smallGapAi = gapTeam(80, false)
    expect(matchLambdas(smallGapUser, smallGapAi).home).toBe(2.6)
    expect(hardCaps(smallGapUser, smallGapAi)).toEqual({ home: 3.0, away: 3.0 })
  })

  it('leaves AI-vs-AI matches on the original table cap', () => {
    expect(matchLambdas(gapTeam(99, false), gapTeam(75, false)).home).toBe(2.3)
  })

  it('switches the stretch off when either side has cup magic', () => {
    const user = gapTeam(99, true, 6)
    const ai = gapTeam(75, false)
    const lambdas = matchLambdas(user, ai)

    expect(lambdas.home).toBe(2.6)
    expect(lambdas.away).toBe(0.3)
    expect(hardCaps(user, ai)).toEqual({ home: 3.0, away: 3.0 })
  })
})

describe('malformed field guards', () => {
  it('rejects odd round-robin and seeded fields loudly', () => {
    expect(() => singleRoundRobin(3)).toThrow(/even team count/)
    const opponents = Array.from({ length: 14 }, (_, i) => ({ team: testTeam(i + 1), xi: testXI }))
    expect(() => createSeason('copadobrasil', 'brasileirao', testTeam(0), testXI, opponents, mulberry32(1)))
      .toThrow(/pairBySeed requires an even field/)
  })

  it('rejects a non-power-of-two fixed World Cup bracket', () => {
    const opponents = Array.from({ length: 43 }, (_, i) => ({
      team: ratedTeam(i + 1, 40, 'wc2026'),
      xi: ratedXI(40),
    }))
    const season = createSeason('worldcup', 'wc2026', ratedTeam(0, 99, 'wc2026'), ratedXI(99), opponents, mulberry32(2))
    const userGroup = season.groups!.groups[season.groups!.userGroup]
    const userLocalIndex = userGroup.teams.indexOf(season.userIndex)
    Object.assign(userGroup.table[userLocalIndex], { pts: 99, w: 33 })
    const rng = mulberry32(3)

    expect(() => {
      while (season.phase === 'league') playGroupRound(season, rng)
    }).toThrow(/buildFixedBracket requires a power-of-two field/)
  })

  it('rejects a Season calendar without all required unique opponent fields', () => {
    const leagueOnly = Array.from({ length: 19 }, (_, i) => ({
      team: seasonTeam(i + 1, 'league', 'brasileirao'),
      xi: testXI,
    }))
    expect(() => createSeason('season', 'brasileirao', testTeam(0), testXI, leagueOnly, mulberry32(4)))
      .toThrow(/domestic cup field requires at least 31 unique opponents/)
  })
})

describe('daily challenge groups', () => {
  it('uses one shared daily group for season mode', () => {
    expect(groupForLeague('brasileirao')).toBe('br')
    expect(groupForLeague('english')).toBe('en')
    expect(groupForDaily('brasileirao', 'season')).toBe('season')
    expect(groupForDaily('english', 'season')).toBe('season')
    const seen = new Set<string>()
    for (let d = 20_000; d < 20_020; d++) seen.add(dailyChallengeFor('season', d).league)
    expect(seen).toEqual(new Set(['brasileirao', 'english']))
    const legacyDay = 20_629
    const merged = dailyChallengeFor('season', legacyDay)
    const legacyBrazilian = dailyChallengeFor('sbr', legacyDay)
    expect({
      league: merged.league,
      mode: merged.mode,
      formationId: merged.formationId,
      style: merged.style,
      seed: merged.seed,
    }).toEqual({
      league: legacyBrazilian.league,
      mode: legacyBrazilian.mode,
      formationId: legacyBrazilian.formationId,
      style: legacyBrazilian.style,
      seed: legacyBrazilian.seed,
    })
  })
})

describe('Daily Duel invariants', () => {
  it('pins the final pre-cutover config exactly and adds no Duel plan', () => {
    expect(dailyChallengeFor('wc', DAILY_DUEL_CUTOVER_DAY_INDEX - 1)).toEqual({
      group: 'wc',
      league: 'wc2026',
      mode: 'worldcup',
      formationId: '3-5-2',
      style: 'defensive',
      seed: 1939388874,
      dayIndex: 20650,
      number: 31,
      stars: false,
      encyclopedia: null,
    })
  })

  it('derives one global post-cutover challenge and a deterministic Duel', () => {
    const configs = DAILY_GROUPS.map((group) => dailyChallengeFor(group, DAILY_DUEL_CUTOVER_DAY_INDEX))
    for (const config of configs.slice(1)) expect(config).toEqual(configs[0])
    expect(configs[0]).toMatchObject({
      group: 'wc',
      league: 'wc2026',
      mode: 'worldcup',
      duel: { pool: 'wc2026', source: 'schedule' },
    })

    const pool = POOLS.wc2026()
    const first = resolveDailyDuel(DAILY_DUEL_CUTOVER_DAY_INDEX, pool)
    const second = resolveDailyDuel(DAILY_DUEL_CUTOVER_DAY_INDEX, pool)
    expect(first).toEqual(second)
    expect(first.A.playerName).toBe('Emiliano Martínez')
    expect(first.B.playerName).toBe('Unai Simón')
  })

  it('uses only formations with a natural slot for every player position', () => {
    const allPositions: Pos[] = ['GOL', 'LD', 'ZAG', 'LE', 'VOL', 'MEI', 'PD', 'PE', 'CA']
    for (const formationId of DAILY_DUEL_FORMATION_IDS) {
      const positions = new Set(FORMATIONS.find((formation) => formation.id === formationId)!.slots.map((slot) => slot.pos))
      expect([...positions].sort()).toEqual([...allPositions].sort())
    }
    // Before the widened-formation gate the Duel only drew full-coverage shapes, so membership in
    // that list was the whole guarantee.
    for (let dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX; dayIndex < DAILY_DUEL_FORMATION_V2_DAY_INDEX; dayIndex++) {
      expect(DAILY_DUEL_FORMATION_IDS).toContain(
        dailyChallengeFor('br', dayIndex).formationId as typeof DAILY_DUEL_FORMATION_IDS[number],
      )
    }

    // After it, any of the nine shapes may come up and the guarantee moves to the pair: whatever is
    // drawn, both duel players must have a natural slot in it. That is the property that actually
    // matters — a shape nobody can be fielded in is the only real failure.
    for (let dayIndex = DAILY_DUEL_FORMATION_V2_DAY_INDEX; dayIndex < DAILY_DUEL_FORMATION_V2_DAY_INDEX + 60; dayIndex++) {
      const config = dailyChallengeFor('br', dayIndex)
      const pool = POOLS[dailyDuelPoolForDay(dayIndex)]()
      const positions = FORMATIONS.find((formation) => formation.id === config.formationId)
      expect(positions, `unknown formation ${config.formationId}`).toBeDefined()
      const slots = new Set(positions!.slots.map((slot) => slot.pos))
      const duel = resolveDailyDuel(dayIndex, pool)
      for (const side of ['A', 'B'] as const) {
        const squad = pool.find((candidate) => candidate.id === duel[side].squadId)!
        const player = squad.players.find((candidate) => candidate.name === duel[side].playerName)!
        expect(
          player.pos.some((position) => slots.has(position)),
          `${config.formationId} has no slot for ${player.name} (${player.pos.join('/')})`,
        ).toBe(true)
      }
    }
  })

  it('equalizes the opening A/B offer, fixes the choice into the XI, and blocks only the unchosen player', () => {
    // Messi (MEI/PD) x Yamal (PD-only) exercises the narrowest scheduled position shape.
    const dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX + 2
    const config = dailyChallengeFor('br', dayIndex)
    const pool = POOLS.wc2026()
    const duel = resolveDailyDuel(dayIndex, pool)
    const formation = FORMATIONS.find((candidate) => candidate.id === config.formationId)!
    let draft = startDailyDuelDraft(
      pool,
      formation,
      mulberry32(config.seed),
      duel,
      3,
      false,
      potPicksFor(config.mode),
    )

    expect(duel.equalizedOverall).toBe(91)
    expect(duel.A.overall).toBe(91)
    expect(duel.B.overall).toBe(91)
    expect(draft.current.players.map((player) => [player.name, player.overall])).toEqual([
      ['Lionel Messi', 91],
      ['Lamine Yamal', 91],
    ])
    expect(draft.pot).toBe(0)
    expect(draft.potSchedule[0]).toBe(0)
    expect(draft.rerolls).toBe(0)
    expect(draft.rerollsTotal).toBe(0)
    expect(reroll(draft)).toBe(draft)

    const yamal = draft.current.players[1]
    const yamalSlot = eligibleSlotsFor(yamal, draft)[0]
    expect(formation.slots[yamalSlot].pos).toBe('PD')
    draft = pickPlayer(draft, yamal, yamalSlot)
    expect(draft.dailyDuel?.selected).toBe('B')
    expect(draft.rerolls).toBe(3)
    expect(draft.rerollsTotal).toBe(3)
    expect(draft.picks[yamalSlot]).toMatchObject({
      name: 'Lamine Yamal',
      squadId: '2026-spain',
      overall: 91,
    })

    const argentina = pool.find((squad) => squad.id === '2026-argentina')!
    const messi = argentina.players.find((player) => player.name === 'Lionel Messi')!
    const keeper = argentina.players.find((player) => player.name === 'Emiliano Martínez')!
    const argentinaOffer = { ...draft, current: argentina }
    expect(eligibleSlotsFor(messi, argentinaOffer)).toEqual([])
    expect(eligibleSlotsFor(keeper, argentinaOffer).length).toBeGreaterThan(0)

    let guard = 0
    while (!isDraftDone(draft) && guard++ < 30) {
      const choice = draft.current.players
        .map((player) => ({ player, slots: eligibleSlotsFor(player, draft) }))
        .filter(({ slots }) => slots.length > 0)
        .sort((a, b) => b.player.overall - a.player.overall)[0]
      expect(choice).toBeDefined()
      draft = pickPlayer(draft, choice.player, choice.slots[0])
    }

    expect(isDraftDone(draft)).toBe(true)
    expect(draft.picks).toHaveLength(11)
    expect(draft.picks.filter((pick) => pick?.name === 'Lamine Yamal')).toHaveLength(1)
    expect(draft.picks.some((pick) => pick?.name === 'Lionel Messi')).toBe(false)
    expect([0, 1, 2, 3].map((pot) => draft.potSchedule.filter((entry) => entry === pot).length))
      .toEqual([...potPicksFor(config.mode)])
  })

  it('uses each side\'s resolved overall in an unequalized Daily Duel offer and pick', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-08-04')
    const config = dailyChallengeFor('wc', dayIndex)
    const pool = POOLS.brasileirao()
    const duel = resolveDailyDuel(dayIndex, pool)
    const formation = FORMATIONS.find((candidate) => candidate.id === config.formationId)!
    let draft = startDailyDuelDraft(
      pool,
      formation,
      mulberry32(config.seed),
      duel,
      3,
      false,
      potPicksFor(config.mode),
    )

    expect(draft.current.players.map((player) => [player.name, player.overall])).toEqual([
      ['Capone', 82],
      ['Marques', 86],
    ])
    expect(draft.dailyDuel).toMatchObject({
      A: { name: 'Capone', overall: 82 },
      B: { name: 'Marques', overall: 86 },
    })

    const marques = draft.current.players[1]
    const marquesSlot = eligibleSlotsFor(marques, draft)[0]
    draft = pickPlayer(draft, marques, marquesSlot)
    expect(draft.picks[marquesSlot]).toMatchObject({
      name: 'Marques',
      squadId: '1999-atletico-mg-vice',
      overall: 86,
    })
  })

  it('keeps the forced Daily Duel opener and deals only heavyweights afterward in Stars mode', () => {
    const config = Array.from({ length: 200 }, (_, offset) => (
      dailyChallengeFor('wc', DAILY_MODIFIER_FIRST_DAY_INDEX + offset)
    )).find((candidate) => (
      candidate.stars && (candidate.league === 'brasileirao' || candidate.league === 'english')
    ))
    expect(config).toBeDefined()
    if (!config || (config.league !== 'brasileirao' && config.league !== 'english')) {
      throw new Error('expected a club-pool Stars Daily')
    }
    const pool = config.league === 'english' ? POOLS.english() : POOLS.brasileirao()
    const duel = resolveDailyDuel(config.dayIndex, pool)
    const formation = FORMATIONS.find((candidate) => candidate.id === config.formationId)!
    let draft = startDailyDuelDraft(
      pool,
      formation,
      mulberry32(config.seed),
      duel,
      1,
      true,
      potPicksFor(config.mode),
    )

    expect(draft.stars).toBe(true)
    expect(draft.pots).toHaveLength(1)
    expect(new Set(draft.potSchedule)).toEqual(new Set([0]))
    const heavyweightSquads = new Set(draft.pots[0].map((squad) => squad.id))
    const forced = draft.current.players[0]
    const forcedSlot = eligibleSlotsFor(forced, draft)[0]
    draft = pickPlayer(draft, forced, forcedSlot)

    let guard = 0
    while (!isDraftDone(draft) && guard++ < 30) {
      expect(heavyweightSquads.has(draft.current.id)).toBe(true)
      const choice = draft.current.players
        .map((player) => ({ player, slots: eligibleSlotsFor(player, draft) }))
        .find(({ slots }) => slots.length > 0)
      expect(choice).toBeDefined()
      draft = pickPlayer(draft, choice!.player, choice!.slots[0])
    }

    expect(isDraftDone(draft)).toBe(true)
    expect(draft.picks.filter((_, index) => index !== forcedSlot).every((pick) => (
      pick !== null && heavyweightSquads.has(pick.squadId)
    ))).toBe(true)
  })
})

describe('Libertadores group fixtures', () => {
  it('plays ida-e-volta in mirrored order without three straight home games', () => {
    const fixtures = libertadoresGroupFixtures()
    expect(fixtures).toHaveLength(6)

    const userOpponents = fixtures.map((round) => {
      const fixture = round.find((f) => f.home === 0 || f.away === 0)
      expect(fixture, 'user must have one match per group round').toBeDefined()
      return fixtureOpponent(fixture!, 0)
    })
    expect(userOpponents).toEqual([1, 2, 3, 3, 2, 1])

    for (let round = 0; round < 3; round++) {
      expect(fixtures[5 - round]).toEqual(
        fixtures[round].map((f) => ({ home: f.away, away: f.home })),
      )
    }

    const pairHomes = new Map<string, Set<number>>()
    for (const round of fixtures) {
      for (const f of round) {
        const key = [f.home, f.away].sort((a, b) => a - b).join('-')
        pairHomes.set(key, (pairHomes.get(key) ?? new Set()).add(f.home))
      }
    }
    expect(pairHomes.size).toBe(6)
    for (const homes of pairHomes.values()) expect(homes.size).toBe(2)

    for (let team = 0; team < 4; team++) {
      const homeRun = fixtures.map((round) => round.some((f) => f.home === team) ? 'H' : 'A').join('')
      expect(homeRun).not.toContain('HHH')
    }
  })

  it('is wired into the Libertadores group stage', () => {
    const opponents = Array.from({ length: 31 }, (_, i) => ({ team: testTeam(i + 1), xi: testXI }))
    const season = createSeason('libertadores', 'libertadores', testTeam(0), testXI, opponents, mulberry32(123))
    expect(season.groups?.fixtures).toEqual(libertadoresGroupFixtures())
  })
})

describe('season mode calendar', () => {
  it('has a European pool with Champions finalists, Europa League winners and historic guests', () => {
    const pool = POOLS.champions()
    expect(pool.length).toBeGreaterThan(350)
    expect(pool.some((s) => s.id === '2024-man-city')).toBe(true)
    expect(pool.some((s) => s.titleType === 'champions')).toBe(true)
    expect(pool.some((s) => s.titleType === 'championsrunnerup')).toBe(true)
    expect(pool.some((s) => s.titleType === 'europaleague')).toBe(true)
    expect(pool.some((s) => s.titleType === 'euroguest')).toBe(true)
    expect(pool.some((s) => s.id === '2025-paris-saint-germain')).toBe(true)
    expect(pool.some((s) => s.id === '2025-inter-milan')).toBe(true)
    expect(pool.some((s) => s.id === '2025-tottenham-hotspur')).toBe(true)
  })

  it('reuses existing English squads in Champions instead of duplicating club-years', () => {
    const championsPool = POOLS.champions()
    const englishPool = POOLS.english()
    const keys = new Set<string>()
    for (const squad of championsPool) {
      const key = championsClubYearKey(squad)
      expect(keys.has(key), `duplicated Champions club-year ${key}`).toBe(false)
      keys.add(key)
    }

    const englishUnited = englishPool.find((s) => s.id === '1999-man-united')!
    const championsUnited = championsPool.find((s) => s.id === '1999-man-united')!
    expect(championsUnited.league).toBe('champions')
    expect(championsUnited.players.map((p) => [p.name, p.overall])).toEqual(englishUnited.players.map((p) => [p.name, p.overall]))
    expect(championsPool.some((s) => s.id === '1999-manchester-united')).toBe(false)
  })

  it('keeps Champions elite ratings rare inside each squad', () => {
    const limits: Record<string, { elite: number; strong: number }> = {
      champions: { elite: 4, strong: 7 },
      championsrunnerup: { elite: 3, strong: 6 },
      europaleague: { elite: 2, strong: 5 },
      euroguest: { elite: 2, strong: 5 },
    }
    for (const squad of POOLS.champions()) {
      const limit = limits[squad.titleType ?? '']
      if (!limit) continue
      const elite = squad.players.filter((p) => p.overall >= 90).length
      const strong = squad.players.filter((p) => p.overall >= 88).length
      expect(elite, `${squad.id} has too many 90+ players`).toBeLessThanOrEqual(limit.elite)
      expect(strong, `${squad.id} has too many 88+ players`).toBeLessThanOrEqual(limit.strong)
    }
  })

  it('keeps Messi 2011 as the only 97 and Cristiano Ronaldo peak at 96', () => {
    const elite = POOLS.champions().flatMap((squad) =>
      squad.players.map((player) => ({ squad, player })),
    )
    const rated97 = elite.filter(({ player }) => player.overall === 97)
    expect(rated97.map(({ squad, player }) => `${squad.id}:${player.name}`)).toEqual(['2011-barcelona:Lionel Messi'])

    const cristianos = elite.filter(({ player }) => player.name === 'Cristiano Ronaldo')
    expect(Math.max(...cristianos.map(({ player }) => player.overall))).toBe(96)
    expect(cristianos.some(({ squad, player }) => squad.id === '2017-real-madrid' && player.overall === 96)).toBe(true)
  })

  it('keeps generated European standouts on the same scale as the English pool', () => {
    const pool = POOLS.champions()
    const city2021 = pool.find((s) => s.id === '2021-man-city')!
    const atletico2010 = pool.find((s) => s.id === '2010-atletico-madrid')!
    const psg2020 = pool.find((s) => s.id === '2020-paris-saint-germain')!
    const celtic1967 = pool.find((s) => s.id === '1967-celtic')!
    const napoli1989 = pool.find((s) => s.id === '1989-napoli')!
    const redStar1991 = pool.find((s) => s.id === '1991-red-star-belgrade')!
    const tottenham2025 = pool.find((s) => s.id === '2025-tottenham-hotspur')!
    expect(pool.some((s) => s.id === '2021-manchester-city')).toBe(false)
    expect(city2021.players.find((p) => p.name === 'Sergio Aguero')?.overall).toBe(82)
    expect(atletico2010.players.find((p) => p.name === 'Sergio Aguero')?.overall).toBe(88)
    expect(atletico2010.players.find((p) => p.name === 'Diego Forlan')?.overall).toBe(90)
    expect(psg2020.players.find((p) => p.name === 'Thilo Kehrer')).toMatchObject({
      pos: ['ZAG', 'LD'],
      overall: 77,
    })
    expect(psg2020.players.find((p) => p.name === 'Marquinhos')).toMatchObject({
      pos: ['ZAG', 'VOL'],
      overall: 88,
    })
    expect(celtic1967.players.find((p) => p.name === 'Jim Craig')).toMatchObject({
      pos: ['LD'],
      overall: 84,
    })
    expect(napoli1989.players.find((p) => p.name === 'Diego Maradona')).toMatchObject({
      pos: ['MEI', 'CA'],
      overall: 94,
    })
    expect(redStar1991.players.find((p) => p.name === 'Darko Pancev')).toMatchObject({
      pos: ['CA'],
      overall: 91,
    })
    expect(tottenham2025.players.find((p) => p.name === 'Heung-Min Son')).toMatchObject({
      pos: ['PE', 'CA'],
      overall: 81,
    })
  })

  it('does not leak broad generated positions into the Champions expansion', () => {
    const englishKeys = new Set(POOLS.english().map(championsClubYearKey))
    // The league champions of the European chunks join with the positions of their own pool, not
    // the generated ones of the expansion.
    const leagueChampionIds = new Set(EUROPEAN_LEAGUES.flatMap((league) => EUROPEAN_LEAGUE_POOLS[league].champions))
    const expansionPlayers = POOLS.champions()
      .filter((squad) => !englishKeys.has(championsClubYearKey(squad)) && !leagueChampionIds.has(squad.id))
      .flatMap((squad) => squad.players.map((player) => ({ squad, player })))
    const tooBroad = expansionPlayers.filter(({ player }) => player.pos.length > 3)
    expect(tooBroad.map(({ squad, player }) => `${squad.id}:${player.name}:${player.pos.join('/')}`)).toEqual([])

    const threePositionPlayers = expansionPlayers.filter(({ player }) => player.pos.length === 3)
    expect([...new Set(threePositionPlayers.map(({ player }) => player.name))].sort()).toEqual([
      'Cristiano Ronaldo',
      'Lionel Messi',
    ])
  })

  it('builds an interleaved Brazilian season and plays it to the end', () => {
    const opponents = [
      ...Array.from({ length: 19 }, (_, i) => ({ team: seasonTeam(i + 1, 'league', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 31 }, (_, i) => ({ team: seasonTeam(i + 20, 'domesticCup', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 7 }, (_, i) => ({ team: seasonTeam(i + 51, 'continental', 'libertadores'), xi: testXI })),
      ...Array.from({ length: 8 }, (_, i) => ({ team: { ...seasonTeam(i + 58, 'worldCup', 'wc2026'), id: `2026-nation-${i}` }, xi: testXI })),
    ]
    const season = createSeason('season', 'brasileirao', testTeam(0), testXI, opponents, mulberry32(123))
    const schedule = season.seasonSchedule!
    const originalLength = schedule.length
    expect(schedule).toHaveLength(68)
    expect(schedule.filter((f) => f.table)).toHaveLength(38)
    expect(schedule.some((f) => f.label.includes('Brasileirão'))).toBe(true)
    expect(schedule.some((f) => f.label.includes('Copa do Brasil'))).toBe(true)
    expect(schedule.some((f) => f.label === 'Copa do Brasil · 5ª fase — ida')).toBe(true)
    expect(schedule.some((f) => f.label.includes('Libertadores'))).toBe(true)
    expect(schedule.some((f) => f.label.includes('Copa do Mundo'))).toBe(true)
    expect(schedule.filter((f) => f.label.includes('Copa do Mundo')).every((f) => season.teams[f.home === 0 ? f.away : f.home].id.startsWith('2026-'))).toBe(true)
    expect(schedule.filter((f) => f.label.includes('Brasileirão')).every((f) => season.teams[f.home === 0 ? f.away : f.home].seasonCompetition === 'league')).toBe(true)
    expect(schedule.filter((f) => f.label.includes('Copa do Brasil')).every((f) => season.teams[f.home === 0 ? f.away : f.home].seasonCompetition === 'domesticCup')).toBe(true)
    expect(schedule.filter((f) => f.label.includes('Libertadores')).every((f) => season.teams[f.home === 0 ? f.away : f.home].seasonCompetition === 'continental')).toBe(true)
    const firstWorldCup = schedule.findIndex((f) => f.label.includes('Copa do Mundo'))
    expect(schedule.slice(0, firstWorldCup).filter((f) => f.table).at(-1)?.label).toContain('19ª rodada')
    expect(schedule.slice(firstWorldCup).find((f) => f.table)?.label).toContain('20ª rodada')

    const rng = mulberry32(456)
    let guard = 0
    while (season.phase === 'league' && guard++ < 80) playSeasonRound(season, rng)
    expect(season.history.length).toBe(season.round)
    expect(season.history.length).toBeLessThanOrEqual(originalLength)
    expect(['champion', 'failed']).toContain(season.phase)
    expect(seasonCompetitionSummaries(season)).toHaveLength(4)
    expect(seasonTrophyCount(season)).toBeGreaterThanOrEqual(0)
  })

  it('opens the manager mid-season window after Brasileirão round 19 before the Brazilian World Cup call-up', () => {
    const normal = createSeason(
      'roundRobin',
      'brasileirao',
      testTeam(0),
      testXI,
      Array.from({ length: 19 }, (_, i) => ({ team: seasonTeam(i + 1, 'league', 'brasileirao'), xi: testXI })),
      mulberry32(123),
    )
    const normalRng = mulberry32(321)
    for (let i = 0; i < 18; i++) playLeagueRound(normal, normalRng)
    expect(managerMidSeasonDraftReady(normal, 38)).toBe(false)
    playLeagueRound(normal, normalRng)
    expect(managerMidSeasonDraftReady(normal, 38)).toBe(true)

    const opponents = [
      ...Array.from({ length: 19 }, (_, i) => ({ team: seasonTeam(i + 1, 'league', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 31 }, (_, i) => ({ team: seasonTeam(i + 20, 'domesticCup', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 7 }, (_, i) => ({ team: seasonTeam(i + 51, 'continental', 'libertadores'), xi: testXI })),
      ...Array.from({ length: 8 }, (_, i) => ({ team: { ...seasonTeam(i + 58, 'worldCup', 'wc2026'), id: `2026-nation-${i}` }, xi: testXI })),
    ]
    const season = createSeason('season', 'brasileirao', testTeam(0), testXI, opponents, mulberry32(123))
    const seasonRng = mulberry32(456)
    while (season.history.filter((m) => seasonFixtureCompetition(m.label, season.league) === 'league').length < 18) playSeasonRound(season, seasonRng)
    expect(managerMidSeasonDraftReady(season, season.seasonSchedule!.length)).toBe(false)
    while (season.history.filter((m) => seasonFixtureCompetition(m.label, season.league) === 'league').length < 19) playSeasonRound(season, seasonRng)
    expect(managerMidSeasonDraftReady(season, season.seasonSchedule!.length)).toBe(true)
    expect(season.seasonSchedule![season.round].label).toContain('Copa do Mundo')
  })

  it('keeps season two-legged cup ties on the same opponent and eliminates aggregate losers', () => {
    const opponents = [
      ...Array.from({ length: 19 }, (_, i) => ({ team: seasonTeam(i + 1, 'league', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 31 }, (_, i) => ({ team: seasonTeam(i + 20, 'domesticCup', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 7 }, (_, i) => ({ team: seasonTeam(i + 51, 'continental', 'libertadores'), xi: testXI })),
      ...Array.from({ length: 8 }, (_, i) => ({ team: { ...seasonTeam(i + 58, 'worldCup', 'wc2026'), id: `2026-nation-${i}` }, xi: testXI })),
    ]
    const season = createSeason('season', 'brasileirao', testTeam(0), testXI, opponents, mulberry32(123))
    const schedule = season.seasonSchedule!
    const cdbFifthPhase = schedule.filter((f) => f.label.includes('Copa do Brasil · 5ª fase'))
    expect(cdbFifthPhase).toHaveLength(2)
    expect(cdbFifthPhase[0].home === 0 ? cdbFifthPhase[0].away : cdbFifthPhase[0].home).toBe(cdbFifthPhase[1].home === 0 ? cdbFifthPhase[1].away : cdbFifthPhase[1].home)

    const idaIdx = schedule.findIndex((f) => f.label === 'Copa do Brasil · 5ª fase — ida')
    season.round = idaIdx
    const ida = season.seasonSchedule![season.round]
    const idaOpp = ida.home === 0 ? ida.away : ida.home
    const idaMatch = commitUserSeasonMatch(
      season,
      { opponent: idaOpp, home: ida.home === 0, label: ida.label },
      [{ minute: 30, team: 'opp', scorer: 'Cup Scorer' }],
      [],
      mulberry32(1),
    )
    expect(idaMatch.aggregate).toBeUndefined()
    expect(idaMatch.tieOutcome).toBeUndefined()
    season.round = season.seasonSchedule!.findIndex((f) => f.label === 'Copa do Brasil · 5ª fase — volta')
    const volta = season.seasonSchedule![season.round]
    expect(volta.label).toBe('Copa do Brasil · 5ª fase — volta')
    const voltaOpp = volta.home === 0 ? volta.away : volta.home
    expect(voltaOpp).toBe(idaOpp)
    const voltaMatch = commitUserSeasonMatch(
      season,
      { opponent: voltaOpp, home: volta.home === 0, label: volta.label },
      [{ minute: 30, team: 'opp', scorer: 'Cup Scorer' }],
      [],
      mulberry32(2),
    )

    expect(voltaMatch.aggregate).toEqual({ us: 0, them: 2 })
    expect(voltaMatch.tieOutcome).toBe('eliminated')
    expect(season.seasonEliminated?.domesticCup).toBe(true)
    expect(season.seasonSchedule!.slice(season.round).some((f) => f.label.includes('Copa do Brasil'))).toBe(false)
  })

  it('summarizes knockout exits without the return-leg label and treats final losses as runner-up', () => {
    expect(seasonEliminationStage('Copa do Brasil · semifinal — volta')).toBe('semifinal')
    expect(seasonEliminationStage('Libertadores · quartas — vuelta')).toMatch(/quartas|quarterfinals|cuartos/)

    const finalLoss: UserMatch = {
      opponent: 1,
      home: true,
      score: { homeGoals: 0, awayGoals: 1 },
      scorers: [],
      oppScorers: [],
      events: [],
      label: 'Copa do Brasil · FINAL',
      tieOutcome: 'eliminated',
    }
    const season = {
      mode: 'season',
      league: 'brasileirao',
      userIndex: 0,
      history: [finalLoss],
      table: [],
      seasonEliminated: { domesticCup: true },
    } as unknown as SeasonState

    expect(seasonCompetitionSummaries(season).find((c) => c.key === 'domesticCup')?.status).toMatch(/Vice|Runner-up|Subcampeón/)
  })

  it('skips the current World Cup fixture when the season call-up is declined', () => {
    const opponents = [
      ...Array.from({ length: 19 }, (_, i) => ({ team: seasonTeam(i + 1, 'league', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 31 }, (_, i) => ({ team: seasonTeam(i + 20, 'domesticCup', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 7 }, (_, i) => ({ team: seasonTeam(i + 51, 'continental', 'libertadores'), xi: testXI })),
      ...Array.from({ length: 8 }, (_, i) => ({ team: { ...seasonTeam(i + 58, 'worldCup', 'wc2026'), id: `2026-nation-${i}` }, xi: testXI })),
    ]
    const season = createSeason('season', 'brasileirao', testTeam(0), testXI, opponents, mulberry32(123))
    const firstWorldCup = season.seasonSchedule!.findIndex((f) => f.label.includes('Copa do Mundo'))
    expect(firstWorldCup).toBeGreaterThan(0)
    season.round = firstWorldCup

    declineSeasonWorldCup(season)

    expect(season.worldCupDeclined).toBe(true)
    expect(season.seasonSchedule!.slice(season.round).some((f) => f.label.includes('Copa do Mundo'))).toBe(false)
    expect(season.seasonSchedule![season.round].label).toContain('Brasileirão · 20ª rodada')
    const match = playSeasonRound(season, mulberry32(456))
    expect(match.label).toContain('Brasileirão')
    expect(season.teams[match.opponent].seasonCompetition).toBe('league')
    expect(seasonCompetitionSummaries(season).find((c) => c.key === 'worldCup')?.status).toMatch(/Recusada|Declined|Rechazada/)
  })

  it('keeps club and World Cup player form separated during the season call-up', () => {
    const opponents = [
      ...Array.from({ length: 19 }, (_, i) => ({ team: seasonTeam(i + 1, 'league', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 31 }, (_, i) => ({ team: seasonTeam(i + 20, 'domesticCup', 'brasileirao'), xi: testXI })),
      ...Array.from({ length: 7 }, (_, i) => ({ team: seasonTeam(i + 51, 'continental', 'libertadores'), xi: testXI })),
      ...Array.from({ length: 8 }, (_, i) => ({ team: { ...seasonTeam(i + 58, 'worldCup', 'wc2026'), id: `2026-nation-${i}` }, xi: testXI })),
    ]
    const season = createSeason('season', 'brasileirao', testTeam(0), testXI, opponents, mulberry32(123))
    const wcXI = testXI.map((p) => ({ ...p, name: `WC ${p.name}` }))
    season.worldCupXI = wcXI
    season.worldCupTeam = { ...testTeam(0), name: 'Brasil', colors: { primary: '#009c3b', secondary: '#ffdf00' } }
    season.worldCupDraftDone = true
    season.playerForm = { ST1: 2.4, AM: 1.2 }
    season.round = season.seasonSchedule!.findIndex((f) => f.label.includes('Copa do Mundo'))

    let guard = 0
    while (season.seasonSchedule?.[season.round] && seasonFixtureCompetition(season.seasonSchedule[season.round].label, season.league) === 'worldCup' && guard++ < 10) {
      const f = season.seasonSchedule[season.round]
      const opponent = f.home === 0 ? f.away : f.home
      commitUserSeasonMatch(
        season,
        { opponent, home: f.home === 0, label: f.label },
        [{ minute: 12, team: 'user', scorer: 'WC ST1', assist: 'WC AM' }],
        [],
        mulberry32(200 + guard),
      )
      if (guard === 1) {
        expect(season.playerForm.ST1).toBeUndefined()
        expect(season.playerForm['WC ST1']).toBeGreaterThan(0)
        expect(season.clubPlayerFormBeforeWorldCup).toEqual({ ST1: 2.4, AM: 1.2 })
        expect(season.worldCupTeam.form).toBe(1)
        expect(season.teams[season.userIndex].form).toBe(0)
      }
    }

    expect(season.seasonSchedule?.[season.round]?.label).toContain('Brasileirão')
    expect(season.playerForm).toEqual({ ST1: 2.4, AM: 1.2 })
    expect(season.worldCupPlayerForm?.['WC ST1']).toBeGreaterThan(0)
    expect(season.clubPlayerFormBeforeWorldCup).toBeUndefined()
  })

  it('builds the English season with modern Champions league-phase fixtures', () => {
    const opponents = [
      ...Array.from({ length: 19 }, (_, i) => ({ team: seasonTeam(i + 1, 'league', 'english'), xi: testXI })),
      ...Array.from({ length: 63 }, (_, i) => ({ team: seasonTeam(i + 20, 'domesticCup', 'english'), xi: testXI })),
      ...Array.from({ length: 35 }, (_, i) => ({ team: { ...seasonTeam(i + 83, 'continental', 'champions'), id: `2026-euro-${i}` }, xi: testXI })),
      ...Array.from({ length: 8 }, (_, i) => ({ team: { ...seasonTeam(i + 118, 'worldCup', 'wc2026'), id: `2026-nation-${i}` }, xi: testXI })),
    ]
    const season = createSeason('season', 'english', testTeam(0), testXI, opponents, mulberry32(123))
    const schedule = season.seasonSchedule!

    expect(schedule).toHaveLength(69)
    expect(schedule.filter((f) => f.table)).toHaveLength(38)
    expect(schedule.filter((f) => f.label.includes('FA Cup'))).toHaveLength(6)
    expect(schedule.some((f) => f.label === 'FA Cup · 3ª fase')).toBe(true)
    expect(schedule.filter((f) => f.label.includes('Champions · fase de liga'))).toHaveLength(8)
    expect(schedule.some((f) => f.label === 'Champions · play-off — ida')).toBe(true)
    expect(schedule.some((f) => f.label === 'Champions · FINAL')).toBe(true)
    expect(season.seasonCompetitionTeams?.continental).toHaveLength(36)
    expect(season.seasonCompetitionTeams?.domesticCup).toHaveLength(64)
    expectFairChampionsLeaguePhase(season)
    for (const f of schedule.filter((x) => x.label.includes('Champions · fase de liga'))) {
      expect(f.tableKey).toBe('continental')
      expect(f.roundFixtures).toHaveLength(18)
      expect(new Set(f.roundFixtures!.flatMap((x) => [x.home, x.away])).size).toBe(36)
    }
    expect(schedule.filter((f) => f.label.includes('Champions')).every((f) => {
      const opp = season.teams[f.home === 0 ? f.away : f.home]
      return opp.sourceLeague === 'champions' && opp.seasonCompetition === 'continental'
    })).toBe(true)
    const firstWorldCup = schedule.findIndex((f) => f.label.includes('Copa do Mundo'))
    const lastClub = schedule.map((f, i) => ({ f, i })).filter(({ f }) => !f.label.includes('Copa do Mundo')).at(-1)!.i
    expect(firstWorldCup).toBeGreaterThan(lastClub)

    const rng = mulberry32(456)
    while (season.phase === 'league' && season.history.filter((m) => m.label.includes('Champions · fase de liga')).length < 8) {
      playSeasonRound(season, rng)
    }
    const championsTable = seasonCompetitionTable(season, 'continental')
    expect(championsTable).toHaveLength(36)
    expect(championsTable.every((row) => row.w + row.d + row.l === 8)).toBe(true)
  })

  it('builds standalone Champions with the 36-team league phase before qualification', () => {
    const opponents = Array.from({ length: 35 }, (_, i) => ({ team: { ...testTeam(i + 1), id: `2026-euro-${i}`, sourceLeague: 'champions' as const }, xi: testXI }))
    const season = createSeason('champions', 'champions', testTeam(0), testXI, opponents, mulberry32(123))
    const schedule = season.seasonSchedule!

    expect(schedule).toHaveLength(8)
    expect(schedule.filter((f) => f.label.includes('Champions · fase de liga'))).toHaveLength(8)
    expect(schedule.some((f) => f.label.includes('play-off'))).toBe(false)
    expect(season.seasonCompetitionTeams?.continental).toHaveLength(36)
    expectFairChampionsLeaguePhase(season)
    for (const f of schedule.filter((x) => x.label.includes('Champions · fase de liga'))) {
      expect(f.tableKey).toBe('continental')
      expect(f.roundFixtures).toHaveLength(18)
      expect(new Set(f.roundFixtures!.flatMap((x) => [x.home, x.away])).size).toBe(36)
    }

    const rng = mulberry32(456)
    while (season.phase === 'league' && season.history.filter((m) => m.label.includes('Champions · fase de liga')).length < 8) {
      playSeasonRound(season, rng)
    }
    const championsTable = seasonCompetitionTable(season, 'continental')
    expect(championsTable).toHaveLength(36)
    expect(championsTable.every((row) => row.w + row.d + row.l === 8)).toBe(true)
    const position = championsTable.findIndex((row) => row.team === season.userIndex) + 1
    if (position <= 8) expect(season.playoffs?.stage).toBe('round16')
    else if (position <= 24) expect(season.playoffs?.stage).toBe('championsplayoff')
    else expect(season.phase).toBe('failed')
  })

  it('uses Champions qualification cutoffs: top 8, 9-24 and 25-36', () => {
    const makeSeason = (userOverall: number, seed: number) => {
      const userXI = ratedXI(userOverall)
      const opponents = Array.from({ length: 35 }, (_, i) => {
        const overall = 94 - Math.floor(i / 3)
        return { team: ratedTeam(i + 1, overall, 'champions'), xi: ratedXI(overall) }
      })
      const season = createSeason('champions', 'champions', ratedTeam(0, userOverall, 'champions'), userXI, opponents, mulberry32(seed))
      const rng = mulberry32(1000 + seed)
      while (season.phase === 'league') playSeasonRound(season, rng)
      const position = seasonCompetitionTable(season, 'continental').findIndex((row) => row.team === season.userIndex) + 1
      return { season, position }
    }

    const direct = makeSeason(99, 123)
    expect(direct.position).toBeLessThanOrEqual(8)
    expect(direct.season.playoffs?.stage).toBe('round16')
    expect(direct.season.playoffs?.rounds?.[0].stage).toBe('championsplayoff')
    expectChampionsPlayoffDraw(direct.season.playoffs!.seedOrder, direct.season.playoffs!.rounds![0].ties)
    expectChampionsRound16Draw(direct.season.playoffs!.seedOrder, direct.season.playoffs!.ties)

    const playoff = makeSeason(90, 1)
    expect(playoff.position).toBeGreaterThanOrEqual(9)
    expect(playoff.position).toBeLessThanOrEqual(24)
    expect(playoff.season.playoffs?.stage).toBe('championsplayoff')
    expectChampionsPlayoffDraw(playoff.season.playoffs!.seedOrder, playoff.season.playoffs!.ties)
    forceUserThroughCurrentTwoLegTie(playoff.season, mulberry32(777))
    expect(playoff.season.playoffs?.stage).toBe('round16')
    expectChampionsRound16Draw(playoff.season.playoffs!.seedOrder, playoff.season.playoffs!.ties)

    const out = makeSeason(65, 123)
    expect(out.position).toBeGreaterThan(24)
    expect(out.season.phase).toBe('failed')
  })

  it('settles a level Champions aggregate with extra time before penalties', () => {
    const opponents = Array.from({ length: 35 }, (_, i) => ({ team: ratedTeam(i + 1, 80, 'champions'), xi: ratedXI(80) }))
    const season = createSeason('champions', 'champions', ratedTeam(0, 80, 'champions'), ratedXI(80), opponents, mulberry32(123))
    const championsTie: Tie = {
      a: 0,
      b: 1,
      g1: { homeGoals: 1, awayGoals: 0 },
      g2: { homeGoals: 1, awayGoals: 0 },
    }
    decideTwoLeg(season, championsTie, mulberry32(456), 'champions')
    expect(championsTie.et).toBeDefined()
    expect(championsTie.winner).toBeTypeOf('number')

    const cdbTie: Tie = {
      a: 0,
      b: 1,
      g1: { homeGoals: 1, awayGoals: 0 },
      g2: { homeGoals: 1, awayGoals: 0 },
    }
    decideTwoLeg(season, cdbTie, mulberry32(456), 'copadobrasil')
    expect(cdbTie.et).toBeUndefined()
    expect(cdbTie.pens).toBeDefined()
  })
})

// One pass per mode checks ALL the knockout invariants at once (cheap + catches the recent bugs):
// never stuck, every tie resolves, shootout is consistent, extra time only where it should be,
// and the champion rate stays in band.
describe('engine invariants per mode', () => {
  for (const m of MODES) {
    it(`${m.league}/${m.mode}`, () => {
      const pool = POOLS[m.pool]()
      let played = 0, champ = 0, shootouts = 0, singleDraws = 0, userPens = 0, maxGoals = 0
      for (let seed = 0; seed < m.n; seed++) {
        const r = runSeason(m.mode, m.league, pool, seed, m.cupEdge)
        if (!r) continue
        played++
        expect(['champion', 'eliminated', 'failed'], 'season got stuck').toContain(r.season.phase)
        if (r.season.phase === 'champion') champ++
        // Global scoreline sanity (engine v3 loosened the easeOff brake to 75%): the xG caps must
        // still keep every displayed score humane — a 13x0, let alone a 15x0, is a calibration bug.
        for (const um of r.season.history) maxGoals = Math.max(maxGoals, um.score.homeGoals, um.score.awayGoals)
        // The USER's own matches must follow the mode's knockout rule — this is what the final paper,
        // history and broadcast all read. A shootout is a win/loss, NEVER a draw (the "EMPATE shown
        // for a penalty elimination" regression).
        for (const um of r.season.history) {
          if (!m.pens) { expect(um.pens, `${m.mode} must never produce penalties`).toBeUndefined(); continue }
          if (!um.pens) continue
          userPens++
          expect(userMatchOutcome(um), `${m.mode}: shootout read as a draw`).not.toBe('draw')
          expect(userMatchOutcome(um)).toBe(um.pens.won ? 'win' : 'loss')
          expect(um.pens.us, 'a shootout cannot be level').not.toBe(um.pens.them)
          if (m.et) expect(um.et, `${m.mode}: penalties should follow extra time`).toBeDefined()
          else expect(um.et, `${m.mode}: should go straight to penalties`).toBeUndefined()
        }
        for (const t of r.knockoutTies) {
          expect(t.winner, `tie ${t.a}v${t.b} unresolved`).toBeTypeOf('number')
          for (const leg of [t.g1, t.g2]) if (leg) maxGoals = Math.max(maxGoals, leg.homeGoals, leg.awayGoals)
          if (t.shootout) {
            shootouts++
            const a = t.shootout.filter((k) => k.side === 'a' && k.scored).length
            const b = t.shootout.filter((k) => k.side === 'b' && k.scored).length
            expect(a).not.toBe(b)
            expect(t.pens).toEqual({ a, b })
            expect(t.winner).toBe(a > b ? t.a : t.b)
            expect(t.decidedByPens).toBe(true)
          }
          // A single-match tie has only g1 (no second leg). A drawn one must follow the ET rule.
          if (t.g1 && !t.g2 && t.g1.homeGoals === t.g1.awayGoals) {
            singleDraws++
            if (m.et) expect(t.et, `${m.mode} draw should have extra time`).toBeDefined()
            else expect(t.et, `${m.mode} should go straight to penalties`).toBeUndefined()
          }
        }
      }
      expect(played).toBeGreaterThan(0)
      expect(maxGoals, `absurd scoreline: a side scored ${maxGoals}`).toBeLessThanOrEqual(12)
      if (m.pens) expect(shootouts, 'no shootouts produced').toBeGreaterThan(0)
      if (m.pens) expect(userPens, `${m.mode}: no user shootout produced to check`).toBeGreaterThan(0)
      if (m.et !== undefined) expect(singleDraws, 'no single-match draws to check').toBeGreaterThan(0)
      if (m.band) {
        const rate = champ / played
        expect(rate, `champion rate ${rate.toFixed(3)} outside [${m.band[0]}, ${m.band[1]}]`).toBeGreaterThanOrEqual(m.band[0])
        expect(rate).toBeLessThanOrEqual(m.band[1])
      }
    })
  }
})

describe('full-season structural invariants', () => {
  const expectFixture = (fixture: Fixture, teamCount: number, label: string) => {
    expect(Number.isInteger(fixture.home), `${label}: home is undefined or non-integer`).toBe(true)
    expect(Number.isInteger(fixture.away), `${label}: away is undefined or non-integer`).toBe(true)
    expect(fixture.home, `${label}: home index out of range`).toBeGreaterThanOrEqual(0)
    expect(fixture.away, `${label}: away index out of range`).toBeGreaterThanOrEqual(0)
    expect(fixture.home, `${label}: home index out of range`).toBeLessThan(teamCount)
    expect(fixture.away, `${label}: away index out of range`).toBeLessThan(teamCount)
    expect(fixture.home, `${label}: self-fixture`).not.toBe(fixture.away)
  }

  for (const entry of ALL_MODE_CASES) {
    it(`${entry.name} has no self-fixture or malformed bracket tie`, () => {
      const result = invariantRun(entry)
      const season = result.season
      for (const [roundIndex, round] of season.fixtures.entries()) {
        for (const fixture of round) expectFixture(fixture, season.teams.length, `${entry.name} league round ${roundIndex + 1}`)
      }
      for (const [roundIndex, calendar] of (season.seasonSchedule ?? []).entries()) {
        expectFixture(calendar, season.teams.length, `${entry.name} calendar ${roundIndex + 1}`)
        for (const fixture of calendar.roundFixtures ?? []) {
          expectFixture(fixture, season.teams.length, `${entry.name} calendar field ${roundIndex + 1}`)
        }
      }
      if (season.groups) {
        for (const [groupIndex, group] of season.groups.groups.entries()) {
          for (const [roundIndex, round] of season.groups.fixtures.entries()) {
            for (const fixture of round) {
              expectFixture(
                { home: group.teams[fixture.home], away: group.teams[fixture.away] },
                season.teams.length,
                `${entry.name} group ${groupIndex + 1} round ${roundIndex + 1}`,
              )
            }
          }
        }
      }
      const ties = [
        ...result.knockoutTies,
        ...(season.playoffs?.rounds ?? []).flatMap((round) => round.ties),
        ...(season.playoffs?.ties ?? []),
      ]
      for (const tie of ties) {
        expect(Number.isInteger(tie.a), `${entry.name}: tie side A malformed`).toBe(true)
        expect(Number.isInteger(tie.b), `${entry.name}: tie side B malformed`).toBe(true)
        expect(tie.a, `${entry.name}: bracket self-tie`).not.toBe(tie.b)
        expect(tie.a).toBeGreaterThanOrEqual(0)
        expect(tie.b).toBeGreaterThanOrEqual(0)
        expect(tie.a).toBeLessThan(season.teams.length)
        expect(tie.b).toBeLessThan(season.teams.length)
      }
    })
  }

  it('conserves goals, wins/losses and points in every completed league or group table', () => {
    let checked = 0
    for (const entry of ALL_MODE_CASES) {
      const season = invariantRun(entry).season
      const tables: TableRow[][] = [
        season.table,
        ...Object.values(season.seasonTables ?? {}).filter((table): table is TableRow[] => !!table),
        ...(season.groups?.groups.map((group) => group.table) ?? []),
      ]
      for (const table of tables) {
        if (!table.some((row) => row.w + row.d + row.l > 0)) continue
        checked++
        const totals = table.reduce(
          (sum, row) => ({
            gf: sum.gf + row.gf,
            ga: sum.ga + row.ga,
            w: sum.w + row.w,
            d: sum.d + row.d,
            l: sum.l + row.l,
            pts: sum.pts + row.pts,
          }),
          { gf: 0, ga: 0, w: 0, d: 0, l: 0, pts: 0 },
        )
        expect(totals.gf, `${entry.name}: goals for/against`).toBe(totals.ga)
        expect(totals.w, `${entry.name}: wins/losses`).toBe(totals.l)
        expect(totals.d % 2, `${entry.name}: draws must come in pairs`).toBe(0)
        expect(totals.pts, `${entry.name}: aggregate points`).toBe(3 * totals.w + totals.d)
        for (const row of table) expect(row.pts, `${entry.name}: team ${row.team} points`).toBe(3 * row.w + row.d)
      }
    }
    expect(checked).toBeGreaterThan(0)
  })
})

describe('European league pools: Bundesliga, Serie A, Ligue 1', () => {
  const CASES = [
    { league: 'bundesliga', clubs: 18, rounds: 34 },
    { league: 'seriea', clubs: 20, rounds: 38 },
    { league: 'ligue1', clubs: 18, rounds: 34 },
  ] as const satisfies readonly { league: EuropeanLeague; clubs: number; rounds: number }[]

  it('covers every European league', () => {
    expect(CASES.map((item) => item.league)).toEqual([...EUROPEAN_LEAGUES])
  })

  for (const { league, clubs, rounds } of CASES) {
    it(`${league}: a full round-robin season of ${clubs} clubs plays ${rounds} rounds`, () => {
      expect(modesForLeague(league)).toEqual(['roundRobin'])
      expect(teamsFor(league, 'roundRobin')).toBe(clubs)
      expect(maxGamesFor(league, 'roundRobin')).toBe(rounds)
      expect(rounds).toBe((clubs - 1) * 2)
      const pool = POOLS[league]()
      expect(pool.length, `${league} pool must be larger than its field`).toBeGreaterThan(clubs)
      expect(new Set(pool.map((squad) => squad.id)).size, `${league} pool repeats a squad`).toBe(pool.length)
      for (const seed of [1, 2, 3]) {
        const result = runSeason('roundRobin', league, pool, seed, 0)
        expect(result, `${league} seed ${seed} drafted no XI`).not.toBeNull()
        const season = result!.season
        expect(['champion', 'eliminated', 'failed'], `${league} seed ${seed} got stuck`).toContain(season.phase)
        expect(season.teams).toHaveLength(clubs)
        expect(season.table).toHaveLength(clubs)
        expect(season.fixtures).toHaveLength(rounds)
        expect(season.history, `${league} seed ${seed}: the user plays every round`).toHaveLength(rounds)
        for (const row of season.table) expect(row.w + row.d + row.l, `${league} team ${row.team} games`).toBe(rounds)
      }
    })
  }

  it('builds each league field in the game from distinct squads of its pool', async () => {
    for (const { league, clubs, rounds } of CASES) {
      await loadPool(league, false, ENGINE_VERSION)
      const pool = getPool(league, false, ENGINE_VERSION)
      expect(pool.length, league).toBeGreaterThan(clubs)
      const cfg = {
        league, mode: 'roundRobin' as const, formationId: '4-3-3', style: 'balanced' as const, teamName: 'Euro', encyclopedia: false, manager: false, stars: false,
      }
      const xi = draftXI(pool, mulberry32(31))
      const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, mulberry32(32), null, { pool: (l: League, isCup: boolean) => getPool(l, isCup, ENGINE_VERSION) })
      expect(season.teams, league).toHaveLength(clubs)
      expect(season.fixtures, league).toHaveLength(rounds)
      const opponents = season.teams.slice(1).map((team) => team.id)
      expect(new Set(opponents).size, `${league}: a club plays itself`).toBe(clubs - 1)
    }
  })

  // The title rate of a drafter who always takes the best-rated player on offer, in the game's own
  // field (buildSeasonFromConfig), with the classic draft and with the Stars draft. The rule: at most
  // 15% in each, twice the 7.5% of the Premier League by the same measure (the Brasileirão gives
  // 13.7%). The league rows carry the rivalEdge that keeps it (src/engine/leagues.ts). Measured over
  // 600 seeds on 20 Nov 2026, without the rivalEdge -> with it, and the 150 seeds below:
  //   Bundesliga   classic  8.7% (no rivalEdge), 8.7% below;  Stars 32.2% -> 10.0%, 12.0% below
  //   Serie A      classic 27.5% -> 12.2%, 13.3% below;       Stars 61.8% ->  8.5%,  8.7% below
  //   Ligue 1      classic 12.3% (no rivalEdge), 11.3% below; Stars 51.5% ->  9.0%,  8.7% below
  // The ceiling of every band is the rule. The floor catches a league that became too hard.
  it.each(calibrationDrafts)('keeps the title rate of each league in its band, $draft draft ($catalogRevision)', async ({ stars, catalogRevision }) => {
    const BAND: [number, number] = [0.04, 0.15]
    for (const { league } of CASES) {
      const pool = await calibrationPool(league, catalogRevision)
      let champion = 0
      const seasons = 150
      for (let seed = 0; seed < seasons; seed++) {
        const cfg = {
          league, mode: 'roundRobin' as const, formationId: '4-3-3', style: 'balanced' as const, teamName: 'Euro', encyclopedia: false, manager: false, stars, catalogRevision,
        }
        const xi = draftXI(pool, mulberry32(seed * 9 + 3), stars, undefined, catalogRevision)
        expect(xi, `${league} seed ${seed} drafted no XI`).toHaveLength(11)
        const rng = mulberry32(seed * 7 + 11)
        const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, rng, null, { pool: () => pool })
        let guard = 0
        while (season.phase === 'league' && guard++ < 80) playLeaguePhaseRound(season, rng)
        expect(['champion', 'eliminated', 'failed'], `${league} seed ${seed} got stuck`).toContain(season.phase)
        if (season.phase === 'champion') champion++
      }
      const rate = champion / seasons
      expect(rate, `${league} title rate ${rate.toFixed(3)} outside [${BAND}]`).toBeGreaterThanOrEqual(BAND[0])
      expect(rate, `${league} title rate ${rate.toFixed(3)} outside [${BAND}]`).toBeLessThanOrEqual(BAND[1])
    }
  }, 120_000)

  // Revision C (v8-bundesliga-history): B's Bundesliga plus 89 historical squads, with its own
  // rivalEdge and its own Stars field (docs/bundesliga-history-rollout.md). Over seeds 0-2399:
  // classic 7.5% (no rivalEdge; B's 0.25 gives 4.8%, and 2.0% in these 150 seeds), Stars 7.8%
  // (rivalEdge 1.25; B's 1.75 gives 3.7%).
  it.each([false, true])('keeps the Bundesliga title rate of revision C in its band, stars=%s', async (stars) => {
    const BAND: [number, number] = [0.04, 0.15]
    const catalogRevision = 'v8-bundesliga-history'
    const pool = await loadCatalogPool('bundesliga', false, ENGINE_VERSION, catalogRevision)
    expect(pool).toHaveLength(41 + 89)
    let champion = 0
    const seasons = 150
    for (let seed = 0; seed < seasons; seed++) {
      const cfg = {
        league: 'bundesliga' as const, mode: 'roundRobin' as const, formationId: '4-3-3', style: 'balanced' as const, teamName: 'Euro', encyclopedia: false, manager: false, stars, catalogRevision,
      }
      const xi = draftXI(pool, mulberry32(seed * 9 + 3), stars, undefined, catalogRevision)
      expect(xi, `seed ${seed} drafted no XI`).toHaveLength(11)
      const rng = mulberry32(seed * 7 + 11)
      const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, rng, null, { pool: () => pool })
      let guard = 0
      while (season.phase === 'league' && guard++ < 80) playLeaguePhaseRound(season, rng)
      expect(['champion', 'eliminated', 'failed'], `seed ${seed} got stuck`).toContain(season.phase)
      if (season.phase === 'champion') champion++
    }
    const rate = champion / seasons
    expect(rate, `title rate ${rate.toFixed(3)} outside [${BAND}]`).toBeGreaterThanOrEqual(BAND[0])
    expect(rate, `title rate ${rate.toFixed(3)} outside [${BAND}]`).toBeLessThanOrEqual(BAND[1])
  }, 120_000)

  it('puts every league champion in the Champions pool once, and no club-year twice', () => {
    const champions = POOLS.champions()
    const ids = champions.map((squad) => squad.id)
    for (const league of EUROPEAN_LEAGUES) {
      for (const id of EUROPEAN_LEAGUE_POOLS[league].champions) {
        expect(ids.filter((item) => item === id), `${league} champion ${id}`).toHaveLength(1)
      }
    }
    expect(new Set(ids).size, 'Champions pool repeats an id').toBe(ids.length)
    expect(new Set(champions.map(championsClubYearKey)).size, 'Champions pool repeats a club-year').toBe(champions.length)
  })
})

// MLS: a solo competition of the 'knockout2002' mode in the format of its league row. Its pool is the
// MLS Cup finalists and nothing else: no other pool takes them and no room plays them.
describe('MLS pool: two conferences of 15 and single-game play-offs', () => {
  const CLUBS = 30
  const ROUNDS = 34
  const GAMES = 38
  const config = (stars: boolean) => ({
    league: 'mls' as const, mode: 'knockout2002' as const, formationId: '4-3-3', style: 'balanced' as const, teamName: 'MLS', encyclopedia: false, manager: false, stars,
  })

  it('plays only the regular phase + knockout, with the MLS format of its row', () => {
    expect(modesForLeague('mls')).toEqual(['knockout2002'])
    expect(LEAGUES.mls.regularPhase).toBe(MLS_FORMAT)
    expect(regularPhaseShape(MLS_FORMAT)).toEqual({ rounds: ROUNDS, qualifiers: 16, entryStage: 'round16', knockoutRounds: 4, maxGames: GAMES })
    expect(teamsFor('mls', 'knockout2002')).toBe(CLUBS)
    expect(maxGamesFor('mls', 'knockout2002')).toBe(GAMES)
    // The name of the league, not the Mata-Mata of the Brazilian pool.
    const before = getLang()
    try {
      for (const lang of ['pt', 'en', 'es'] as const) {
        setLang(lang)
        expect(competitionName('mls', 'knockout2002'), lang).toBe('MLS')
        expect(competitionBlurb('mls', 'knockout2002'), lang).toMatch(/38-0/)
        expect(competitionName('brasileirao', 'knockout2002'), lang).toBe('Mata-Mata')
      }
    } finally {
      setLang(before)
    }
    // Wins come before goal difference in MLS. The row says so, and the rule is behind the same
    // gate as the Brazilian leagues (BR_WINS_TIEBREAK_FROM_ENGINE_VERSION): inert today.
    expect(LEAGUES.mls.winsTiebreak).toBe(true)
    const rows: TableRow[] = [
      { team: 0, pts: 6, w: 1, d: 3, l: 0, gf: 9, ga: 0 },
      { team: 1, pts: 6, w: 2, d: 0, l: 2, gf: 2, ga: 2 },
    ]
    expect(sortTable(rows, 'mls', BR_WINS_TIEBREAK_FROM_ENGINE_VERSION).map((row) => row.team)).toEqual([1, 0])
    expect(sortTable(rows, 'mls').map((row) => row.team)).toEqual(sortTable(rows, 'brasileirao').map((row) => row.team))
    expect(emptyTable(2, 'mls').map((row) => row.tieBreak)).toEqual(emptyTable(2, 'brasileirao').map((row) => row.tieBreak))
  })

  it('allows the five substitutions of a modern league, and the three of 2002 in the Brazilian Mata-Mata', () => {
    expect(maxSubstitutions('knockout2002', MLS_FORMAT)).toBe(5)
    expect(maxSubstitutions('knockout2002')).toBe(3)
    expect(maxSubstitutions('roundRobin')).toBe(5)
    const pool = POOLS.mls()
    const mls = runSeason('knockout2002', 'mls', pool, 1, 0)!.season
    expect(maxSubstitutions(mls.mode, mls.regularPhase)).toBe(5)
    const brazil = runSeason('knockout2002', 'brasileirao', POOLS.brasileirao(), 1, 0)!.season
    expect(maxSubstitutions(brazil.mode, brazil.regularPhase)).toBe(3)
  })

  it('plays whole seasons of 30 clubs: 34 rounds in two zones of 15, then single games', () => {
    const pool = POOLS.mls()
    expect(pool.length, 'the MLS pool must be larger than its field').toBeGreaterThan(CLUBS)
    expect(new Set(pool.map((squad) => squad.id)).size, 'the MLS pool repeats a squad').toBe(pool.length)
    for (const squad of pool) expect(squad.league, squad.id).toBe('mls')
    // No Daily replay pool group holds the MLS, only the group of its own room (multi-mls), and no
    // other pool its squads.
    expect(Object.entries(REPLAY_POOL_CONFIGS).filter(([group, configs]) => /mls/.test(group) || configs.some((item) => item.league === 'mls')).map(([group]) => group)).toEqual(['multi-mls'])
    const own = new Set(pool.map((squad) => squad.id))
    for (const [name, load] of Object.entries(POOLS)) {
      if (name !== 'mls') expect(load().filter((squad) => own.has(squad.id) || squad.league === 'mls').map((squad) => squad.id), name).toEqual([])
    }
    for (const seed of [1, 2, 3]) {
      const result = runSeason('knockout2002', 'mls', pool, seed, 0)
      expect(result, `seed ${seed} drafted no XI`).not.toBeNull()
      const season = result!.season
      expect(['champion', 'eliminated', 'failed'], `seed ${seed} got stuck`).toContain(season.phase)
      expect(season.regularPhase).toEqual(MLS_FORMAT)
      expect(season.teams).toHaveLength(CLUBS)
      expect(season.table).toHaveLength(CLUBS)
      expect(season.fixtures).toHaveLength(ROUNDS)
      expect(season.zones).toHaveLength(2)
      expect(season.zones!.map((zone) => zone.length)).toEqual([15, 15])
      expect(season.zones![0]).toContain(season.userIndex)
      expect(new Set(season.zones!.flat()).size).toBe(CLUBS)
      for (const row of season.table) expect(row.w + row.d + row.l, `seed ${seed} team ${row.team} games`).toBe(ROUNDS)
      // The user plays every round, and one game for each knockout stage reached.
      expect(season.history.length, `seed ${seed}`).toBeGreaterThanOrEqual(ROUNDS)
      expect(season.history.length, `seed ${seed}`).toBeLessThanOrEqual(GAMES)
      if (season.phase === 'champion') expect(season.history).toHaveLength(GAMES)
      if (season.phase === 'failed') expect(season.history).toHaveLength(ROUNDS)
      for (const tie of result!.knockoutTies) expect(tie.g2, `seed ${seed}: a play-off tie had a second leg`).toBeUndefined()
    }
  })

  it('builds the field in the game from 30 distinct squads of the pool', async () => {
    await loadPool('mls', false, ENGINE_VERSION)
    const pool = getPool('mls', false, ENGINE_VERSION)
    expect(pool.map((squad) => squad.id).sort()).toEqual(POOLS.mls().map((squad) => squad.id).sort())
    const cfg = config(false)
    const xi = draftXI(pool, mulberry32(31))
    const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, mulberry32(32), null, { pool: (l: League, isCup: boolean) => getPool(l, isCup, ENGINE_VERSION) })
    expect(season.teams).toHaveLength(CLUBS)
    expect(season.fixtures).toHaveLength(ROUNDS)
    const opponents = season.teams.slice(1).map((team) => team.id)
    expect(new Set(opponents).size, 'a club plays itself').toBe(CLUBS - 1)
  })

  // Stars draws the opponents from the two strongest quarters of the pool. The MLS pool has 43
  // squads and the two quarters hold 21: fewer than the 29 the format needs, and createSeason
  // refuses a field of another size. Its Stars campaign draws the opponents as the full pool does.
  it('fills the field of a Stars campaign, with the opponents of the full pool', () => {
    const pool = POOLS.mls()
    const quarters = splitPots(pool)
    expect(quarters[3].length + quarters[2].length).toBeLessThan(CLUBS - 1)
    for (const seed of [1, 2, 3]) {
      const fields = [false, true].map((stars) => {
        const cfg = config(stars)
        const xi = draftXI(pool, mulberry32(seed), stars)
        expect(xi, `seed ${seed} stars ${stars}`).toHaveLength(11)
        const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, mulberry32(seed + 100), null, { pool: () => pool })
        return season.teams.slice(1).map((team) => team.id)
      })
      expect(fields[1]).toHaveLength(CLUBS - 1)
      expect(new Set(fields[1]).size).toBe(CLUBS - 1)
      expect(fields[1]).toEqual(fields[0])
    }
    // A league whose two strongest quarters fill the field keeps the Stars field.
    const brazil = POOLS.brasileirao()
    const strongest = new Set(splitPots(brazil)[3].map((squad) => squad.id))
    const cfg = { ...config(true), league: 'brasileirao' as const }
    const xi = draftXI(brazil, mulberry32(1), true)
    const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, mulberry32(101), null, { pool: () => brazil })
    expect(season.teams.slice(1).every((team) => strongest.has(team.id))).toBe(true)
  })

  // Liga MX and the Argentine league are solo competitions as the MLS is: the same rule for the three.
  it('is no Daily: no rotation, calendar or pool group draws the MLS, Liga MX or the Argentine league', () => {
    const soloOnly: readonly League[] = ['mls', 'ligamx', 'argentina']
    for (const league of soloOnly) {
      expect(DAILY_DUEL_RIVALRIES[league], league).toEqual([])
      expect(DAILY_DUEL_RIVALRIES_V2[league], league).toEqual([])
      expect([...DAILY_DUEL_POOLS, ...DAILY_DUEL_POOLS_V2], league).not.toContain(league)
      expect(DAILY_DUEL_CALENDAR.map((entry) => entry.pool), league).not.toContain(league)
      // Only the replay pool group of the league's own multiplayer room holds it.
      expect(Object.entries(REPLAY_POOL_CONFIGS).filter(([group, configs]) => group.includes(league) || configs.some((item) => item.league === league)).map(([group]) => group), league).toEqual([`multi-${league}`])
    }
    // Three years of both slots from the cutover on, and every legacy pool before it.
    for (let dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX; dayIndex < DAILY_DUEL_CUTOVER_DAY_INDEX + 1100; dayIndex++) {
      expect(soloOnly, `main ${dayIndex}`).not.toContain(dailyDuelPoolForDay(dayIndex))
      expect(soloOnly, `main ${dayIndex}`).not.toContain(dailyChallengeFor('wc', dayIndex).league)
      const extra = dailyExtraChallengeFor(dayIndex)
      if (extra) expect(soloOnly, `extra ${dayIndex}`).not.toContain(extra.league)
    }
    for (const group of [...DAILY_GROUPS, 'sbr', 'sen'] as const) {
      for (let dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX - 40; dayIndex < DAILY_DUEL_CUTOVER_DAY_INDEX; dayIndex++) {
        expect(soloOnly, `${group} ${dayIndex}`).not.toContain(dailyChallengeFor(group, dayIndex).league)
      }
    }
  })

  // The title rate of a drafter who always takes the best-rated player on offer, in the game's own
  // field (buildSeasonFromConfig), by the measure and the rule of the European leagues above: at most
  // 15% of titles in each draft. Measured over 600 seeds on 20 Nov 2026, titles and seasons in the
  // play-offs (16 of the 30 clubs qualify), without the rivalEdge of the league row -> with it:
  //   classic  21.7% and 99.5% ->  9.3% and 94.8%; the 150 seeds below give 10.0% and 92.7%
  //   Stars    27.3% and 100%  -> 10.3% and 91.8%; the 150 seeds below give  9.3% and 94.7%
  // The Brasileirão Mata-Mata gives 10.7% and 75.0% by the same measure (classic).
  // The ceiling of the title band is the rule; the floor catches a league that became too hard. The
  // play-off band has no room for the rate without the rivalEdge.
  it.each(calibrationDrafts)('keeps the title rate and the play-off rate of the MLS in their bands, $draft draft ($catalogRevision)', async ({ stars, catalogRevision }) => {
    const TITLE_BAND: [number, number] = [0.04, 0.15]
    const PLAYOFF_BAND: [number, number] = [0.85, 0.98]
    const pool = await calibrationPool('mls', catalogRevision)
    const cfg = { ...config(stars), catalogRevision }
    let champion = 0
    let playoffs = 0
    const seasons = 150
    for (let seed = 0; seed < seasons; seed++) {
      const xi = draftXI(pool, mulberry32(seed * 9 + 3), stars, undefined, catalogRevision)
      expect(xi, `seed ${seed} drafted no XI`).toHaveLength(11)
      const rng = mulberry32(seed * 7 + 11)
      const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, rng, null, { pool: () => pool })
      let guard = 0
      while (season.phase === 'league' && guard++ < 80) playLeaguePhaseRound(season, rng)
      if (season.phase === 'playoffs') playoffs++
      guard = 0
      while (season.phase === 'playoffs' && guard++ < 60) playPlayoffLeg(season, rng)
      expect(['champion', 'eliminated', 'failed'], `seed ${seed} got stuck`).toContain(season.phase)
      if (season.phase === 'champion') champion++
    }
    const titleRate = champion / seasons
    const playoffRate = playoffs / seasons
    expect(titleRate, `title rate ${titleRate.toFixed(3)} outside [${TITLE_BAND}]`).toBeGreaterThanOrEqual(TITLE_BAND[0])
    expect(titleRate, `title rate ${titleRate.toFixed(3)} outside [${TITLE_BAND}]`).toBeLessThanOrEqual(TITLE_BAND[1])
    expect(playoffRate, `play-off rate ${playoffRate.toFixed(3)} outside [${PLAYOFF_BAND}]`).toBeGreaterThanOrEqual(PLAYOFF_BAND[0])
    expect(playoffRate, `play-off rate ${playoffRate.toFixed(3)} outside [${PLAYOFF_BAND}]`).toBeLessThanOrEqual(PLAYOFF_BAND[1])
  }, 120_000)
})

// Liga MX and the Argentine league: solo competitions of the 'knockout2002' mode in the format of
// their league rows. Each pool is the champions and runners-up of the league plus the Libertadores
// squads of the clubs of that country (src/data/americasLeagues.ts); no other pool takes the squads
// of the two league chunks and no room plays them.
type Band = [number, number]
describe.each([
  {
    league: 'ligamx' as const, label: 'Liga MX', format: LIGA_MX_FORMAT, clubs: 18, rounds: 17, games: 23, zones: 0, legs: 2,
    shape: { rounds: 17, qualifiers: 8, entryStage: 'quarterfinals', knockoutRounds: 3, maxGames: 23 },
    names: { pt: 'Liga MX', en: 'Liga MX', es: 'Liga MX' }, own: 40, reused: 3,
    bands: {
      classic: { title: [0.04, 0.15] as Band, playoff: [0.58, 0.8] as Band },
      stars: { title: [0.04, 0.15] as Band, playoff: [0.58, 0.8] as Band },
    },
  },
  {
    league: 'argentina' as const, label: 'the Argentine league', format: ARGENTINA_FORMAT, clubs: 30, rounds: 16, games: 20, zones: 2, legs: 1,
    shape: { rounds: 16, qualifiers: 16, entryStage: 'round16', knockoutRounds: 4, maxGames: 20 },
    names: { pt: 'Campeonato Argentino', en: 'Argentine League', es: 'Campeonato Argentino' }, own: 21, reused: 47,
    bands: {
      classic: { title: [0.005, 0.15] as Band, playoff: [0.62, 0.92] as Band },
      stars: { title: [0.04, 0.15] as Band, playoff: [0.76, 0.95] as Band },
    },
  },
])('$label pool: the format of its row and the squads of its country', ({ league, format, clubs, rounds, games, zones, legs, shape, names, own, reused, bands }) => {
  const config = (stars: boolean) => ({
    league, mode: 'knockout2002' as const, formationId: '4-3-3', style: 'balanced' as const, teamName: 'XI', encyclopedia: false, manager: false, stars,
  })
  const playToTheEnd = (season: SeasonState, rng: ReturnType<typeof mulberry32>) => {
    let guard = 0
    while (season.phase === 'league' && guard++ < 80) playLeaguePhaseRound(season, rng)
    const reachedPlayoffs = season.phase === 'playoffs'
    guard = 0
    while (season.phase === 'playoffs' && guard++ < 60) playPlayoffLeg(season, rng)
    return reachedPlayoffs
  }

  it('plays only the regular phase + knockout, with the format of its row', () => {
    expect(modesForLeague(league)).toEqual(['knockout2002'])
    expect(LEAGUES[league].regularPhase).toBe(format)
    expect(regularPhaseShape(format)).toEqual(shape)
    expect(teamsFor(league, 'knockout2002')).toBe(clubs)
    expect(maxGamesFor(league, 'knockout2002')).toBe(games)
    // The name of the league, not the Mata-Mata of the Brazilian pool.
    const before = getLang()
    try {
      for (const lang of ['pt', 'en', 'es'] as const) {
        setLang(lang)
        expect(competitionName(league, 'knockout2002'), lang).toBe(names[lang])
        expect(competitionBlurb(league, 'knockout2002'), lang).toContain(`${games}-0`)
        expect(competitionBlurb(league, 'knockout2002'), lang).toContain(`${clubs} club`)
      }
    } finally {
      setLang(before)
    }
    // Points, goal difference, goals for: no wins tiebreak in the row.
    expect(LEAGUES[league].winsTiebreak).toBe(false)
    const rows: TableRow[] = [
      { team: 0, pts: 6, w: 1, d: 3, l: 0, gf: 9, ga: 0 },
      { team: 1, pts: 6, w: 2, d: 0, l: 2, gf: 2, ga: 2 },
    ]
    expect(sortTable(rows, league, BR_WINS_TIEBREAK_FROM_ENGINE_VERSION).map((row) => row.team)).toEqual([0, 1])
    // A modern league: five substitutions.
    expect(maxSubstitutions('knockout2002', LEAGUES[league].regularPhase)).toBe(5)
  })

  it('plays whole seasons of its field: the regular phase, then the knockout of its format', () => {
    const pool = POOLS[league]()
    expect(pool).toHaveLength(own + reused)
    expect(pool.length, 'the pool must be larger than its field').toBeGreaterThan(clubs)
    expect(new Set(pool.map((squad) => squad.id)).size, 'the pool repeats a squad').toBe(pool.length)
    // Its own squads and the listed Libertadores squads, nothing else.
    expect(pool.filter((squad) => squad.league === league)).toHaveLength(own)
    expect(pool.filter((squad) => squad.league !== league).map((squad) => squad.id).sort()).toEqual([...AMERICAS_LEAGUE_POOLS[league].fromLibertadores].sort())
    // Solo only: no other pool holds the squads of the league chunk, but the Libertadores pool, which
    // plays the Argentine league champions from engine v8 on (ARGENTINE_LEAGUE_CHAMPIONS).
    const ownIds = new Set(pool.filter((squad) => squad.league === league).map((squad) => squad.id))
    for (const [name, load] of Object.entries(POOLS)) {
      const allowed = new Set<string>(league === 'argentina' && name === 'libertadores' ? ARGENTINE_LEAGUE_CHAMPIONS : [])
      if (name !== league) expect(load().filter((squad) => (ownIds.has(squad.id) || squad.league === league) && !allowed.has(squad.id)).map((squad) => squad.id), name).toEqual([])
    }
    for (const seed of [1, 2, 3]) {
      const result = runSeason('knockout2002', league, pool, seed, 0)
      expect(result, `seed ${seed} drafted no XI`).not.toBeNull()
      const season = result!.season
      expect(['champion', 'eliminated', 'failed'], `seed ${seed} got stuck`).toContain(season.phase)
      expect(season.regularPhase).toEqual(format)
      expect(season.teams).toHaveLength(clubs)
      expect(season.table).toHaveLength(clubs)
      expect(season.fixtures).toHaveLength(rounds)
      if (zones === 0) {
        expect(season.zones, 'one table has no zones').toBeUndefined()
      } else {
        expect(season.zones).toHaveLength(zones)
        expect(season.zones!.map((zone) => zone.length)).toEqual([15, 15])
        expect(season.zones![0]).toContain(season.userIndex)
        expect(new Set(season.zones!.flat()).size).toBe(clubs)
      }
      for (const row of season.table) expect(row.w + row.d + row.l, `seed ${seed} team ${row.team} games`).toBe(rounds)
      // The user plays every round, and every leg of each knockout stage reached.
      expect(season.history.length, `seed ${seed}`).toBeGreaterThanOrEqual(rounds)
      expect(season.history.length, `seed ${seed}`).toBeLessThanOrEqual(games)
      expect((season.history.length - rounds) % legs, `seed ${seed}: a knockout stage was left halfway`).toBe(0)
      if (season.phase === 'champion') expect(season.history).toHaveLength(games)
      if (season.phase === 'failed') expect(season.history).toHaveLength(rounds)
      for (const tie of result!.knockoutTies) {
        if (legs === 1) expect(tie.g2, `seed ${seed}: a play-off tie had a second leg`).toBeUndefined()
        else expect(tie.g2, `seed ${seed}: a liguilla tie had no second leg`).toBeDefined()
      }
      expect(maxSubstitutions(season.mode, season.regularPhase)).toBe(5)
    }
  })

  it('builds the field in the game from distinct squads of the pool', async () => {
    await loadPool(league, false, ENGINE_VERSION)
    const pool = getPool(league, false, ENGINE_VERSION)
    expect(pool.map((squad) => squad.id).sort()).toEqual(POOLS[league]().map((squad) => squad.id).sort())
    const cfg = config(false)
    const xi = draftXI(pool, mulberry32(31))
    const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, mulberry32(32), null, { pool: (l: League, isCup: boolean) => getPool(l, isCup, ENGINE_VERSION) })
    expect(season.teams).toHaveLength(clubs)
    expect(season.fixtures).toHaveLength(rounds)
    expect(season.regularPhase).toEqual(format)
    const opponents = season.teams.slice(1).map((team) => team.id)
    expect(new Set(opponents).size, 'a club plays itself').toBe(clubs - 1)
    const ids = new Set(pool.map((squad) => squad.id))
    for (const id of opponents) expect(ids.has(id), id).toBe(true)
  })

  // Stars draws the opponents from the two strongest quarters of the pool, and a format plays the
  // exact field of its row. Unlike the MLS pool (21 squads there for 29 opponents), these two pools
  // have enough squads in the two quarters: their Stars campaign keeps the Stars field.
  it('fills the field of a Stars campaign from the two strongest quarters, and plays it to the end', () => {
    const pool = POOLS[league]()
    const quarters = splitPots(pool)
    const strongest = new Set([...quarters[3], ...quarters[2]].map((squad) => squad.id))
    expect(strongest.size).toBeGreaterThanOrEqual(clubs - 1)
    for (const seed of [1, 2, 3]) {
      const cfg = config(true)
      const xi = draftXI(pool, mulberry32(seed), true)
      expect(xi, `seed ${seed}`).toHaveLength(11)
      const rng = mulberry32(seed + 100)
      const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, rng, null, { pool: () => pool })
      const opponents = season.teams.slice(1).map((team) => team.id)
      expect(opponents).toHaveLength(clubs - 1)
      expect(new Set(opponents).size).toBe(clubs - 1)
      expect(opponents.filter((id) => !strongest.has(id)), `seed ${seed}: an opponent from the weaker half`).toEqual([])
      // Every squad of the strongest quarter is in the field before one of the second quarter.
      const top = quarters[3].map((squad) => squad.id)
      expect(top.filter((id) => opponents.includes(id))).toHaveLength(Math.min(top.length, clubs - 1))
      expect(season.fixtures).toHaveLength(rounds)
      playToTheEnd(season, rng)
      expect(['champion', 'eliminated', 'failed'], `seed ${seed} got stuck`).toContain(season.phase)
      expect(season.history.length).toBeGreaterThanOrEqual(rounds)
      expect(season.history.length).toBeLessThanOrEqual(games)
    }
  })

  // The title rate of a drafter who always takes the best-rated player on offer, in the game's own
  // field (buildSeasonFromConfig), by the measure and the rule of the MLS above: at most 15% of
  // titles in each draft. Measured over 600 seeds on 20 Nov 2026, titles and seasons in the knockout,
  // without the rivalEdge of the league row -> with it, and the 150 seeds below:
  //   Liga MX (8 of 18 qualify)
  //     classic  19.2% and 86.2% ->  9.2% and 69.8%;  8.7% and 68.7% below
  //     Stars    30.3% and 90.3% -> 12.5% and 67.2%; 14.0% and 70.0% below
  //   Argentina (16 of 30 qualify)
  //     classic   5.8% and 78.8% (no rivalEdge);      3.3% and 76.7% below
  //     Stars    27.5% and 97.5% ->  8.8% and 85.5%; 10.7% and 86.0% below
  // The Brasileirão Mata-Mata gives 10.7% and 75.0% by the same measure (classic).
  // The ceiling of every title band is the rule; the floor catches a league that became too hard.
  // Where the row has a rivalEdge, the play-off band has no room for the rate without it.
  it.each(calibrationDrafts)('keeps the title rate and the play-off rate in their bands, $draft draft ($catalogRevision)', async ({ stars, catalogRevision }) => {
    const { title: titleBand, playoff: playoffBand } = bands[stars ? 'stars' : 'classic']
    const pool = await calibrationPool(league, catalogRevision)
    const cfg = { ...config(stars), catalogRevision }
    let champion = 0
    let playoffs = 0
    const seasons = 150
    for (let seed = 0; seed < seasons; seed++) {
      const xi = draftXI(pool, mulberry32(seed * 9 + 3), stars, undefined, catalogRevision)
      expect(xi, `seed ${seed} drafted no XI`).toHaveLength(11)
      const rng = mulberry32(seed * 7 + 11)
      const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, rng, null, { pool: () => pool })
      if (playToTheEnd(season, rng)) playoffs++
      expect(['champion', 'eliminated', 'failed'], `seed ${seed} got stuck`).toContain(season.phase)
      if (season.phase === 'champion') champion++
    }
    const titleRate = champion / seasons
    const playoffRate = playoffs / seasons
    expect(titleRate, `title rate ${titleRate.toFixed(3)} outside [${titleBand}]`).toBeGreaterThanOrEqual(titleBand[0])
    expect(titleRate, `title rate ${titleRate.toFixed(3)} outside [${titleBand}]`).toBeLessThanOrEqual(titleBand[1])
    expect(playoffRate, `play-off rate ${playoffRate.toFixed(3)} outside [${playoffBand}]`).toBeGreaterThanOrEqual(playoffBand[0])
    expect(playoffRate, `play-off rate ${playoffRate.toFixed(3)} outside [${playoffBand}]`).toBeLessThanOrEqual(playoffBand[1])
  }, 120_000)
})

describe('knockout archive invariants', () => {
  it('advances the aggregate leader in every archived unequal two-leg tie', () => {
    let checked = 0
    for (const { entry } of CHAMPION_ROUND_CASES) {
      const rounds = championInvariantRun(entry).season.playoffs?.rounds ?? []
      for (const tie of rounds.flatMap((round) => round.ties)) {
        if (!tie.g1 || !tie.g2) continue
        const aggregateA = tie.g1.awayGoals + tie.g2.homeGoals + (tie.et?.a ?? 0)
        const aggregateB = tie.g1.homeGoals + tie.g2.awayGoals + (tie.et?.b ?? 0)
        if (aggregateA === aggregateB) continue
        checked++
        expect(tie.winner, `${entry.name}: wrong aggregate winner`).toBe(aggregateA > aggregateB ? tie.a : tie.b)
      }
    }
    expect(checked, 'no unequal archived two-leg tie was checked').toBeGreaterThan(0)
  })

  for (const { entry, rounds: expectedRounds } of CHAMPION_ROUND_CASES) {
    it(`${entry.name} produces one champion through the expected halving bracket`, () => {
      const season = championInvariantRun(entry).season
      const rounds = season.playoffs?.rounds ?? []
      expect(season.phase).toBe('champion')
      expect(rounds.map((round) => [round.stage, round.ties.length])).toEqual(expectedRounds)
      for (const round of rounds) {
        expect(round.ties.every((tie) => tie.winner !== undefined), `${entry.name} ${round.stage} unresolved`).toBe(true)
        expect(new Set(round.ties.flatMap((tie) => [tie.a, tie.b])).size, `${entry.name} ${round.stage} duplicate team`)
          .toBe(round.ties.length * 2)
      }
      const final = rounds.at(-1)!
      expect(final.stage).toBe('final')
      expect(final.ties).toHaveLength(1)
      expect(final.ties[0].winner).toBe(season.userIndex)
      expect(new Set(final.ties.map((tie) => tie.winner)).size).toBe(1)
    })
  }
})

// Engine v3 loosened the blowout brake (easeOff): past 6 goals each extra one now counts 75% of
// the time (was 35%). The xG caps control blowouts at the source, so the brake only shaves the far
// tail. These invariants pin BOTH sides of that owner call: normal scorelines stay untouched, and
// the kept-goal rate stays at 75% (a revert to the old choke or a full removal both fail here).
describe('easeOff blowout brake (engine v3: light 75% brake past 6 goals)', () => {
  it('never touches a scoreline up to 6 goals — and never draws rng for one', () => {
    const forbidden = () => { throw new Error('easeOff must not consume rng for <= 6 goals') }
    for (let g = 0; g <= 6; g++) expect(easeOff(g, forbidden)).toBe(g)
  })

  it('keeps every rout between 6 and the raw goal count', () => {
    const rng = mulberry32(7)
    for (let i = 0; i < 6000; i++) {
      const raw = 7 + (i % 6) // 7..12
      const shown = easeOff(raw, rng)
      expect(shown).toBeGreaterThanOrEqual(6)
      expect(shown).toBeLessThanOrEqual(raw)
    }
  })

  it('keeps extra goals at the 75% rate (loose goleadas), not the old 35% choke', () => {
    const rng = mulberry32(42)
    const RAW = 12, N = 20_000
    let kept = 0
    for (let i = 0; i < N; i++) kept += easeOff(RAW, rng) - 6
    const rate = kept / (N * (RAW - 6))
    expect(rate, `kept-goal rate ${rate.toFixed(4)} drifted from 0.75`).toBeGreaterThan(0.73)
    expect(rate).toBeLessThan(0.77)
  })

  it('even a maxed attack stays humane over thousands of matches (xG caps keep raw in reach)', () => {
    const galactic: TeamInfo = {
      ...testTeam(0), isUser: true,
      ratings: { def: 99, mid: 99, atk: 99, overall: 99 },
    }
    const minnow: TeamInfo = {
      ...testTeam(1),
      ratings: { def: 65, mid: 65, atk: 65, overall: 65 },
    }
    const rng = mulberry32(2026)
    let max = 0, routs = 0
    for (let i = 0; i < 30_000; i++) {
      const s = simMatch(galactic, minnow, rng)
      max = Math.max(max, s.homeGoals)
      if (s.homeGoals > 6) routs++
    }
    expect(max, `absurd scoreline: ${max} goals in one match`).toBeLessThanOrEqual(12)
    // The brake is light, not a wall: 7+ must still happen (~1 in 64 at this matchup).
    expect(routs).toBeGreaterThan(200)
  })
})

// Libertadores: real continental format — you enter the GROUP STAGE (8 groups of 4), top 2 of each
// reach the round of 16, then a TWO-LEGGED knockout (oitavas → semis) and a SINGLE-match final. A
// level aggregate goes to penalties; a level final plays extra time then penalties. Separate from the
// per-mode block above because that one assumes single-match knockouts (here most ties are two legs).
describe('Libertadores: group stage → two-legged knockout, single final', () => {
  it('resolves every run, the bracket is two-legged with a one-off final, shootouts are sound', () => {
    const pool = POOLS.libertadores()
    let played = 0, champ = 0, twoLeg = 0, singleTies = 0, shootouts = 0, userPens = 0
    for (let seed = 0; seed < 120; seed++) {
      const r = runSeason('libertadores', 'libertadores', pool, seed, 0)
      if (!r) continue
      played++
      expect(['champion', 'eliminated', 'failed'], 'season got stuck').toContain(r.season.phase)
      if (r.season.phase === 'champion') champ++
      for (const t of r.knockoutTies) {
        expect(t.winner, `tie ${t.a}v${t.b} unresolved`).toBeTypeOf('number')
        if (t.g2) twoLeg++ // a second leg → two-legged tie (oitavas/quartas/semis)
        if (t.g1 && !t.g2) singleTies++ // single match → the final
        if (t.shootout) {
          shootouts++
          const a = t.shootout.filter((k) => k.side === 'a' && k.scored).length
          const b = t.shootout.filter((k) => k.side === 'b' && k.scored).length
          expect(a).not.toBe(b)
          expect(t.pens).toEqual({ a, b })
          expect(t.winner).toBe(a > b ? t.a : t.b)
          expect(t.decidedByPens).toBe(true)
        }
      }
      // The user's own shootouts are wins or losses, never draws (the same regression as the cups).
      for (const um of r.season.history) {
        if (!um.pens) continue
        userPens++
        expect(userMatchOutcome(um), 'shootout read as a draw').not.toBe('draw')
        expect(userMatchOutcome(um)).toBe(um.pens.won ? 'win' : 'loss')
        expect(um.pens.us).not.toBe(um.pens.them)
      }
    }
    expect(played, 'no Libertadores seasons ran').toBeGreaterThan(0)
    expect(twoLeg, 'no two-legged ties — knockout should be ida e volta').toBeGreaterThan(0)
    expect(singleTies, 'no single-match final found').toBeGreaterThan(0)
    expect(shootouts, 'no shootouts produced').toBeGreaterThan(0)
    expect(userPens, 'no user shootouts to check').toBeGreaterThan(0)
    // The continental title is the hardest trophy by design: the Libertadores spread drafts 4 minnows
    // (LIBERTADORES_POT_PICKS) against a 293-squad pool (102 of the Libertadores chunk, 179 Brazilian,
    // and from engine v8 the 12 Argentine league champions). Measured over 800 seeds of this harness
    // (Nov 2026): 7.2% titles without the Argentine champions, 7.4% with them (the game's own field:
    // 7.4% and 7.6%). Loose floor — a real difficulty break (rate → 0, mode unwinnable) trips it, the
    // small 120-seed sample's noise at ~7% doesn't.
    const rate = champ / played
    expect(rate, `champion rate ${rate.toFixed(3)} outside [0.02, 0.45]`).toBeGreaterThanOrEqual(0.02)
    expect(rate).toBeLessThanOrEqual(0.45)
  })
})

// Copa Sudamericana: 8 groups of 4 played home and away. The group winner goes to the round of 16;
// the runner-up of group k meets the third of group k+1 in a two-legged play-off; the round of 16
// pairs the winner of group k with the winner of play-off k+4. Two legs up to the semis, a one-off
// final at a neutral ground. Fourth place is out.
describe('Copa Sudamericana: groups, play-off for runners-up and thirds, two-legged knockout, single final', () => {
  it('loads the 48 campaign squads with unique ids and accurate statistics', async () => {
    const pool = await loadPool('sudamericana', false, ENGINE_VERSION)
    expect(getPool('sudamericana', false, ENGINE_VERSION)).toEqual(pool)
    expect(pool.map((squad) => squad.id).sort()).toEqual(POOLS.sudamericana().map((squad) => squad.id).sort())
    expect(pool).toHaveLength(SUDAMERICANA_SQUAD_COUNT)
    expect(SUDAMERICANA_SQUAD_COUNT).toBe(48)
    expect(new Set(pool.map((squad) => squad.id)).size).toBe(pool.length)
    expect(poolStatsFor('sudamericana', false)).toEqual({
      squads: pool.length, players: pool.reduce((total, squad) => total + squad.players.length, 0),
    })
    // The Libertadores pool does not change: the new chunk is read only by the Sudamericana.
    expect((await loadPool('libertadores', false, ENGINE_VERSION)).some((squad) => squad.id.endsWith('-sula'))).toBe(false)
  })

  it('plays the real path: group winners skip the play-off, 2nd and 3rd play it, 4th is out', () => {
    const pool = POOLS.sudamericana()
    const outcomes = { first: 0, playoff: 0, out: 0, champion: 0 }
    let twoLeg = 0, finals = 0, shootouts = 0
    for (let seed = 0; seed < 120; seed++) {
      const r = runSeason('sudamericana', 'sudamericana', pool, seed, 0)
      expect(r).not.toBeNull()
      const { season, knockoutTies } = r!
      expect(['champion', 'eliminated', 'failed']).toContain(season.phase)
      const gs = season.groups!
      expect(gs.groups).toHaveLength(8)
      expect(gs.fixtures).toEqual(libertadoresGroupFixtures())
      for (const group of gs.groups) expect(group.table.every((row) => row.w + row.d + row.l === 6)).toBe(true)
      const ranked = gs.groups.map((group) => sortTable(group.table).map((row) => group.teams[row.team]))
      const userRank = ranked[gs.userGroup].indexOf(season.userIndex)
      if (userRank === 3) {
        expect(season.phase).toBe('failed')
        expect(season.playoffs).toBeUndefined()
        outcomes.out++
        continue
      }
      const rounds = season.playoffs!.rounds!
      expect(rounds[0].stage).toBe('playoff')
      expect(rounds[0].ties.map(({ a, b }) => ({ a, b }))).toEqual(ranked.map((rows, k) => ({ a: rows[1], b: ranked[(k + 1) % 8][2] })))
      for (const tie of rounds[0].ties) {
        expect(tie.g1).toBeDefined()
        expect(tie.g2).toBeDefined()
      }
      if (rounds[1]) {
        expect(rounds[1].stage).toBe('round16')
        const playoffWinners = rounds[0].ties.map((tie) => tie.winner!)
        expect(rounds[1].ties.map(({ a, b }) => ({ a, b }))).toEqual(ranked.map((rows, k) => ({ a: rows[0], b: playoffWinners[(k + 4) % 8] })))
      }
      const userPlayedPlayoff = season.history.some((match) => /^(Repescagem|Knockout play-off|Repechaje)/.test(match.label))
      if (userRank === 0) {
        outcomes.first++
        expect(userPlayedPlayoff).toBe(false)
      } else {
        outcomes.playoff++
        expect(userPlayedPlayoff).toBe(true)
      }
      if (season.phase === 'champion') {
        outcomes.champion++
        expect(season.history).toHaveLength(userRank === 0 ? 13 : 15)
        expect(rounds.map((round) => [round.stage, round.ties.length])).toEqual([
          ['playoff', 8], ['round16', 8], ['quarterfinals', 4], ['semifinals', 2], ['final', 1],
        ])
      }
      for (const tie of knockoutTies) {
        expect(tie.winner, `tie ${tie.a}v${tie.b} unresolved`).toBeTypeOf('number')
        if (tie.g2) twoLeg++
        else finals++
        if (tie.shootout) {
          shootouts++
          expect(tie.decidedByPens).toBe(true)
        }
      }
    }
    expect(outcomes.first).toBeGreaterThan(0)
    expect(outcomes.playoff).toBeGreaterThan(0)
    expect(outcomes.out).toBeGreaterThan(0)
    // Difficulty: the field is level and the user drafts its best players, so the opponents of the
    // user get the rivalEdge of the league row, the same in both drafts. Without it the title comes
    // in 40% of the runs.
    expect(rivalEdgeFor('sudamericana', false)).toBe(2)
    expect(rivalEdgeFor('sudamericana', true)).toBe(2)
    expect(rivalEdgeFor('libertadores', false)).toBeUndefined()
    expect(rivalEdgeFor('libertadores', true)).toBeUndefined()
    const rate = outcomes.champion / 120
    expect(rate, `champion rate ${rate.toFixed(3)} outside [0.04, 0.27]`).toBeGreaterThanOrEqual(0.04)
    expect(rate).toBeLessThanOrEqual(0.27)
    expect(twoLeg).toBeGreaterThan(0)
    expect(finals).toBeGreaterThan(0)
    expect(shootouts).toBeGreaterThan(0)
    expect(singleLegStage('final', 'sudamericana')).toBe(true)
    expect(singleLegStage('playoff', 'sudamericana')).toBe(false)
    expect(neutralVenueForCompetition('sudamericana', 'sudamericana')).toBe(false)
    expect(neutralVenueForMatchLabel('sudamericana', 'sudamericana', 'FINAL')).toBe(true)
  })
})

// Revision D (v8-sudamericana-expansion): A's 48 finalists plus 69 campaigns, with its own rivalEdge
// (Classic 1.5, Stars 1.25), measured paired with A (docs/sudamericana-pool-cutover.md): the same
// drafter and seeds on A with its 2/2 and on D with its own row. Over seeds 0-2399 the title comes in
// 13.50% (A) and 13.50% (D) of the Classic campaigns, 27.29% and 28.13% of the Stars ones. The
// Classic band of A holds for D; Stars keeps A's level, with no new ceiling.
describe('Copa Sudamericana of revision D: the title rate of A, paired', () => {
  it.each([false, true])('reproduces the title rate of A within 6 points, stars=%s', async (stars) => {
    const rate = async (catalogRevision: string) => {
      const pool = await loadCatalogPool('sudamericana', false, 8, catalogRevision)
      let champion = 0
      const seasons = 150
      for (let seed = 0; seed < seasons; seed++) {
        const cfg = {
          league: 'sudamericana' as const, mode: 'sudamericana' as const, formationId: '4-3-3', style: 'balanced' as const,
          teamName: 'XI', encyclopedia: false, manager: false, stars, catalogRevision, engineVersion: 8,
        }
        const xi = draftXI(pool, mulberry32(seed * 9 + 3), stars, undefined, catalogRevision)
        expect(xi, `seed ${seed}`).toHaveLength(11)
        const rng = mulberry32(seed * 7 + 11)
        const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, rng, null, { pool: () => pool, engineVersion: 8 })
        let guard = 0
        while (season.phase === 'league' && guard++ < 80) playLeaguePhaseRound(season, rng)
        guard = 0
        while (season.phase === 'playoffs' && guard++ < 60) playPlayoffLeg(season, rng)
        expect(['champion', 'eliminated', 'failed'], `seed ${seed} got stuck`).toContain(season.phase)
        if (season.phase === 'champion') champion++
      }
      return champion / seasons
    }
    const a = await rate('v8-legacy')
    const d = await rate('v8-sudamericana-expansion')
    expect(Math.abs(d - a), `A ${a.toFixed(3)}, D ${d.toFixed(3)}`).toBeLessThanOrEqual(0.06)
    expect(d).toBeGreaterThanOrEqual(0.04)
    if (!stars) expect(d).toBeLessThanOrEqual(0.27)
  }, 120_000)
})

// The rivalEdge of a league row moves every solo result of that league. Only the Copa Sudamericana
// and the six leagues calibrated by the title-rate bands above have one: any other row must stay
// without it, so that no older competition changes by accident.
describe('rivalEdge of the league rows', () => {
  const ROWS: Partial<Record<League, { classic?: number; stars?: number }>> = {
    bundesliga: { stars: 1.5 },
    seriea: { classic: 1, stars: 2 },
    ligue1: { stars: 1.75 },
    mls: { classic: 1.25, stars: 2.5 },
    ligamx: { classic: 0.75, stars: 1.5 },
    argentina: { stars: 1.5 },
    sudamericana: { classic: 2, stars: 2 },
  }
  const leagues = Object.keys(LEAGUES) as League[]

  it('is set in the seven rows of the list and in no other', () => {
    for (const league of leagues) {
      if (ROWS[league]) expect(LEAGUES[league].rivalEdge, league).toEqual(ROWS[league])
      else expect('rivalEdge' in LEAGUES[league], `${league} gained a rivalEdge`).toBe(false)
    }
    expect(leagues.filter((league) => LEAGUES[league].rivalEdge !== undefined).sort()).toEqual(Object.keys(ROWS).sort())
  })

  it('reaches the user team by league and by draft, whatever the mode', () => {
    const xi = draftXI(POOLS.brasileirao(), mulberry32(1))
    for (const league of leagues) {
      for (const stars of [false, true]) {
        const expected = ROWS[league]?.[stars ? 'stars' : 'classic']
        expect(rivalEdgeFor(league, stars), `${league} stars ${stars}`).toBe(expected)
        for (const mode of LEAGUES[league].modes) {
          const cfg = { league, mode, formationId: '4-3-3', style: 'balanced' as const, teamName: 'XI', encyclopedia: false, manager: false, stars }
          expect(buildUserTeam(cfg, xi).rivalEdge, `${league} ${mode} stars ${stars}`).toBe(expected)
        }
      }
    }
    // A league outside the table (an old save, a hand-edited URL) has none.
    expect(rivalEdgeFor('nowhere' as League, false)).toBeUndefined()
    expect(rivalEdgeFor('nowhere' as League, true)).toBeUndefined()
  })
})

describe('World Cup group stage qualifies exactly 32 (top 2 + 8 best thirds)', () => {
  for (const m of [
    { league: 'selecoes' as Lg, pool: 'selecoes' as const, cupEdge: 0 },
    { league: 'wc2026' as Lg, pool: 'wc2026' as const, cupEdge: 3 },
  ]) {
    it(`${m.league}`, () => {
      const pool = POOLS[m.pool]()
      let checked = 0
      for (let seed = 0; seed < 30; seed++) {
        const r = runSeason('worldcup', m.league, pool, seed, m.cupEdge)
        if (!r) continue
        const round32 = r.knockoutTies.slice(0, 16) // 16 ties = 32 teams
        if (round32.length === 16) {
          checked++
          expect(new Set(round32.flatMap((t) => [t.a, t.b])).size).toBe(32)
        }
      }
      expect(checked).toBeGreaterThan(0)
    })
  }
})

// The bracket tree (chaveamento) is drawn from playoffs.rounds — the engine must archive every
// resolved knockout round, in order, none lost, before `ties` is overwritten.
describe('World Cup bracket archive retains every resolved round', () => {
  const WC_ORDER = ['wcround32', 'round16', 'quarterfinals', 'semifinals', 'final']
  const SIZE: Record<string, number> = { wcround32: 16, round16: 8, quarterfinals: 4, semifinals: 2, final: 1 }
  for (const m of [
    { league: 'selecoes' as Lg, pool: 'selecoes' as const, cupEdge: 0 },
    { league: 'wc2026' as Lg, pool: 'wc2026' as const, cupEdge: 3 },
  ]) {
    it(`${m.league}`, () => {
      const pool = POOLS[m.pool]()
      let checked = 0, deepest = 0
      for (let seed = 0; seed < 80; seed++) {
        const r = runSeason('worldcup', m.league, pool, seed, m.cupEdge)
        const po = r?.season.playoffs
        if (!po?.rounds || po.rounds.length === 0) continue
        checked++
        const stages = po.rounds.map((x) => x.stage)
        expect(new Set(stages).size, 'a round was archived twice').toBe(stages.length)
        // Archived in canonical WC order, no out-of-sequence rounds.
        const idx = stages.map((s) => WC_ORDER.indexOf(s))
        expect(idx).toEqual([...idx].sort((a, b) => a - b))
        for (const x of po.rounds) expect(x.ties.length, `${x.stage} should have ${SIZE[x.stage]} ties`).toBe(SIZE[x.stage])
        deepest = Math.max(deepest, po.rounds.length)
        // A champion ran the whole tree, R32 → final.
        if (r!.season.phase === 'champion') expect(stages).toEqual(WC_ORDER)
      }
      expect(checked, 'no WC knockout was archived').toBeGreaterThan(0)
      expect(deepest, 'the bracket never advanced past the first round').toBeGreaterThan(1)
    })
  }
})

describe('the draft always yields a valid XI', () => {
  for (const name of Object.keys(POOLS) as (keyof typeof POOLS)[]) {
    for (const stars of [false, true]) {
      it(`${name}${stars ? ' (stars)' : ''}`, () => {
        const pool = POOLS[name]()
        for (let seed = 0; seed < 8; seed++) {
          const xi = draftXI(pool, mulberry32(seed * 7 + 1), stars)
          expect(xi.length, 'incomplete XI').toBe(11)
          expect(xi.filter((p) => p.pos === 'GOL').length, 'must have exactly one keeper').toBe(1)
          expect(new Set(xi.map((p) => p.name)).size, 'duplicate player drafted').toBe(11)
        }
      })
    }
  }
})

describe('draft homonym identity', () => {
  const champions = POOLS.champions()
  const spanishSquad = champions.find((squad) => squad.id === '1961-barcelona')!
  const spanishSuarez = spanishSquad.players.find((player) => player.name === 'Luis Suarez')!
  const uruguaySquad = POOLS.selecoes().find((squad) => squad.id === 'uruguay-2010')!
  const uruguayanSuarez = uruguaySquad.players.find((player) => player.name === 'Luis Suárez')!
  const uruguayanBarcelona = champions.find((squad) => squad.id === '2015-barcelona')!
  const barcelonaSuarez = uruguayanBarcelona.players.find((player) => player.name === 'Luis Suarez')!

  const pickedPlayer = (squad: Squad, player: Player): PickedPlayer => ({
    name: player.name,
    overall: player.overall,
    squadId: squad.id,
    club: squad.club,
    year: squad.year,
    title: squad.title,
    colors: squad.colors,
    legacy: player.facts.legado,
  })

  const rosterPlayer = (squad: Squad, player: Player): RosterPlayer => ({
    name: player.name,
    pos: player.pos,
    overall: player.overall,
    club: squad.club,
    year: squad.year,
    squadId: squad.id,
    legacy: player.facts.legado,
    yellowCards: 0,
    suspendedGames: 0,
    injuredGames: 0,
    fatigue: 0,
  })

  const draftWithPick = (
    formation: Formation,
    current: Squad,
    pickedSquad: Squad,
    picked: Player,
    slot: number,
  ): DraftState => {
    const picks: DraftState['picks'] = formation.slots.map(() => null)
    picks[slot] = pickedPlayer(pickedSquad, picked)
    return {
      formation,
      pots: [[], [], [], []],
      potPos: [-1, -1, -1, -1],
      potSchedule: formation.slots.map(() => 0),
      pot: 0,
      stars: false,
      current,
      rerolls: 0,
      rerollsTotal: 0,
      adGated: 0,
      picks,
      skipped: [],
    }
  }

  it('keeps the Spanish and Uruguayan Luis Suárez eligible in either pick order', () => {
    const afterUruguayan = draftWithPick(F433, spanishSquad, uruguaySquad, uruguayanSuarez, 9)
    expect(eligibleSlotsFor(spanishSuarez, afterUruguayan).length).toBeGreaterThan(0)

    const afterSpanish = draftWithPick(F433, uruguaySquad, spanishSquad, spanishSuarez, 6)
    expect(eligibleSlotsFor(uruguayanSuarez, afterSpanish)).toContain(9)
  })

  it('allows the distinct Luis Suárez pair in either RosterDraft order', () => {
    expect(canSign(
      { roster: [rosterPlayer(uruguaySquad, uruguayanSuarez)] },
      spanishSuarez,
      spanishSquad.id,
    )).toBe(true)
    expect(canSign(
      { roster: [rosterPlayer(spanishSquad, spanishSuarez)] },
      uruguayanSuarez,
      uruguaySquad.id,
    )).toBe(true)
  })

  it('still blocks the Uruguayan Suárez across Uruguay 2010 and Barcelona 2015', () => {
    const twoStrikers = FORMATIONS.find((formation) => formation.id === '4-4-2')!
    const normalDraft = draftWithPick(
      twoStrikers,
      uruguayanBarcelona,
      uruguaySquad,
      uruguayanSuarez,
      9,
    )
    expect(eligibleSlotsFor(barcelonaSuarez, normalDraft)).toEqual([])
    expect(canSign(
      { roster: [rosterPlayer(uruguaySquad, uruguayanSuarez)] },
      barcelonaSuarez,
      uruguayanBarcelona.id,
    )).toBe(false)
  })
})

describe('stars draft never repeats a World Cup squad', () => {
  it('uses the strongest available fallback when a small pool has fewer than eleven elite clubs', () => {
    const pool = POOLS.brasileirao2026()
    const tiers = splitPots(pool)
    const expected = new Set([
      ...tiers[3].map((squad) => squad.id),
      ...tiers[2].map((squad) => squad.id),
      tiers[1][tiers[1].length - 1].id,
    ])
    const draft = startDraft(pool, F433, mulberry32(19), 0, true, potPicksFor('roundRobin'))

    expect(new Set(draft.pots[0].map((squad) => squad.id))).toEqual(expected)
  })

  for (const m of [
    { name: 'classic world cup', pool: 'selecoes' as const, seed: 4 },
    { name: 'world cup 2026', pool: 'wc2026' as const, seed: 7 },
  ]) {
    it(`${m.name}: normal draft uses each squad once`, () => {
      let d = startDraft(POOLS[m.pool](), F433, mulberry32(m.seed), 0, true, potPicksFor('worldcup'))
      const deckIds = d.pots[0].map((s) => s.id)
      expect(new Set(deckIds).size, 'stars deck must not contain duplicate squads').toBe(deckIds.length)

      const seen = new Set<string>()
      let guard = 0
      while (!isDraftDone(d) && guard++ < 30) {
        expect(seen.has(d.current.id), `squad repeated in stars draft: ${d.current.id}`).toBe(false)
        seen.add(d.current.id)
        const cands = d.current.players
          .map((p) => ({ p, slots: eligibleSlotsFor(p, d) }))
          .filter((x) => x.slots.length > 0)
          .sort((a, b) => b.p.overall - a.p.overall)
        expect(cands.length).toBeGreaterThan(0)
        d = pickPlayer(d, cands[0].p, cands[0].slots[0])
      }

      expect(isDraftDone(d)).toBe(true)
      expect(seen.size).toBe(11)
    })

    it(`${m.name}: manager draft uses each squad once`, () => {
      let rd = startRosterDraft(POOLS[m.pool](), mulberry32(m.seed), 0, 0, true, potPicksFor('worldcup'))
      const deckIds = (rd.pots?.[0] ?? []).map((s) => s.id)
      expect(new Set(deckIds).size, 'stars roster deck must not contain duplicate squads').toBe(deckIds.length)

      const drawn = new Set<string>()
      let guard = 0
      while (!rosterDraftDone(rd) && guard++ < 80) {
        if (rd.picksInCurrent === 0) {
          expect(drawn.has(rd.current.id), `squad repeated in manager stars draft: ${rd.current.id}`).toBe(false)
          drawn.add(rd.current.id)
        }
        const choices = rd.current.players
          .filter((p) => canSign(rd, p, rd.current.id))
          .sort((a, b) => b.overall - a.overall)
        if (choices.length === 0 && noSignableLeft(rd)) {
          rd = nextSquad(rd)
          continue
        }
        expect(choices.length).toBeGreaterThan(0)
        rd = sign(rd, choices[0])
      }

      expect(rosterDraftDone(rd)).toBe(true)
      expect(drawn.size).toBe(11)
      const rosterCounts = new Map<string, number>()
      for (const p of rd.roster) rosterCounts.set(p.squadId, (rosterCounts.get(p.squadId) ?? 0) + 1)
      for (const count of rosterCounts.values()) expect(count).toBeLessThanOrEqual(2)
    })
  }
})

describe('draft exhaustion and lineup assignment invariants', () => {
  const player = (name: string, pos: Player['pos'], overall: number): Player => ({
    name, pos, overall, facts: { role: 'titular' },
  })
  const squad = (index: number, players: Player[]): Squad => ({
    id: `tiny-${index}`,
    club: `Tiny ${index}`,
    shortName: `T${index}`,
    year: 2000 + index,
    title: 'Test',
    titleType: 'guest',
    colors: { primary: '#111111', secondary: '#eeeeee' },
    curiosity: 'Test',
    players,
  })

  it('skips an exhausted opening pot and fails loudly only when no squad is signable', () => {
    const pool = [
      squad(0, []),
      squad(1, [player('Forward 1', ['CA'], 71)]),
      squad(2, [player('Forward 2', ['CA'], 72)]),
      squad(3, [player('Forward 3', ['CA'], 73)]),
    ]
    const draft = startRosterDraft(pool, () => 0, 0, 0, false, [1, 0, 0, 0])
    expect(draft.current.players).not.toHaveLength(0)
    expect(draft.current.players.some((candidate) => canSign(draft, candidate, draft.current.id))).toBe(true)

    const exhausted = Array.from({ length: 4 }, (_, index) => squad(index, []))
    expect(() => startRosterDraft(exhausted, () => 0, 0, 0, false, [1, 0, 0, 0]))
      .toThrow(/at least one squad with a signable player/)
  })

  it('falls through to an unused pot instead of repeating a club when the scheduled pot is empty', () => {
    const formation: Formation = {
      id: 'two-strikers', name: 'Two strikers',
      slots: [{ pos: 'CA', label: 'CA 1' }, { pos: 'CA', label: 'CA 2' }],
    }
    const pool = Array.from({ length: 4 }, (_, i) => squad(i, [player(`Striker ${i}`, ['CA'], 70 + i)]))
    let draft = startDraft(pool, formation, mulberry32(1), 0, false, [2, 0, 0, 0])
    const firstClub = draft.current.id
    draft = pickPlayer(draft, draft.current.players[0], 0)

    expect(draft.current.id).not.toBe(firstClub)
    expect(draft.picks[0]?.squadId).toBe(firstClub)
  })

  it('does not spend a re-roll when the current pot has no different legal club', () => {
    const formation: Formation = { id: 'one-striker', name: 'One striker', slots: [{ pos: 'CA', label: 'CA' }] }
    const pool = Array.from({ length: 4 }, (_, i) => squad(i, [player(`Striker ${i}`, ['CA'], 70 + i)]))
    const draft = startDraft(pool, formation, mulberry32(1), 4, false, [1, 0, 0, 0])
    const after = reroll(draft)

    expect(after).toBe(draft)
    expect(after.rerolls).toBe(4)
    expect(after.current.id).toBe(draft.current.id)
  })

  it('wraps through unpicked rerolls while preserving POT_PICKS in the smallest real pool', () => {
    let draft = startDraft(POOLS.brasileirao2026(), F433, mulberry32(17), 4)
    const offers = new Set([draft.current.id])
    while (draft.rerolls > 0) {
      const before = draft
      draft = reroll(draft)
      expect(draft.rerolls).toBe(before.rerolls - 1)
      expect(offers.has(draft.current.id)).toBe(false)
      offers.add(draft.current.id)
    }
    expect(offers.size).toBe(5)

    const picksPerPot = [0, 0, 0, 0]
    let guard = 0
    while (!isDraftDone(draft) && guard++ < 20) {
      const choice = draft.current.players
        .map((candidate) => ({ candidate, slots: eligibleSlotsFor(candidate, draft) }))
        .filter(({ slots }) => slots.length > 0)
        .sort((a, b) => b.candidate.overall - a.candidate.overall)[0]
      expect(choice).toBeDefined()
      picksPerPot[draft.pot]++
      draft = pickPlayer(draft, choice.candidate, choice.slots[0])
    }

    expect(isDraftDone(draft)).toBe(true)
    expect(picksPerPot).toEqual([...potPicksFor('roundRobin')])
    const pickedSquads = draft.picks.map((pick) => pick!.squadId)
    expect(new Set(pickedSquads).size).toBe(11)
  })

  it('assigns flexible players globally so every available natural role is covered', () => {
    const formation: Formation = {
      id: 'right-side', name: 'Right side',
      slots: [{ pos: 'LD', label: 'LD' }, { pos: 'ZAG', label: 'ZAG' }],
    }
    const flexible = player('Flexible', ['LD', 'ZAG'], 99)
    const rightBack = player('Right back', ['LD'], 90)
    const champion = squad(0, [flexible, rightBack])
    expect(bestXI(champion, formation).map((entry) => entry.player.name)).toEqual(['Right back', 'Flexible'])

    const roster = [flexible, rightBack].map((p, index): RosterPlayer => ({
      ...p,
      club: 'Test', year: 2000, squadId: `squad-${index}`,
      yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
    }))
    expect(autoPickLineup(roster, formation)).toEqual([1, 0])
  })
})

// The simulation must be a PURE function of its rng seed — no Date.now()/Math.random() leaking into
// a draw or a match. That purity is what lets the Daily Challenge fix the DRAW (field, fixtures, World
// Cup groups) identically for everyone from a shared seed (the live app then re-seeds AFTER the draw,
// so the matches stay random). Here we drive a whole run from one seed twice; both must match exactly.
describe('the simulation is a pure function of its seed (deterministic daily draw)', () => {
  const lineOf = (r: RunResult) =>
    r.season.history.map((m) => `${m.opponent}:${m.score.homeGoals}-${m.score.awayGoals}${m.et ? 'et' : ''}`)
  for (const m of MODES) {
    it(`${m.league}/${m.mode} replays identically`, () => {
      const pool = POOLS[m.pool]()
      const seed = dailyDrawSeed(dailyChallengeFor(groupForLeague(m.league), 42).seed)
      const a = runSeason(m.mode, m.league, pool, seed, m.cupEdge)
      const b = runSeason(m.mode, m.league, pool, seed, m.cupEdge)
      expect(a, 'run A produced no season').toBeTruthy()
      expect(b, 'run B produced no season').toBeTruthy()
      expect(lineOf(a!)).toEqual(lineOf(b!))
      expect(a!.season.phase).toBe(b!.season.phase)
      expect(a!.season.table).toEqual(b!.season.table)
      expect(a!.season.goals).toEqual(b!.season.goals)
      expect(a!.season.assists).toEqual(b!.season.assists)
      expect(a!.season.playoffs?.rounds ?? []).toEqual(b!.season.playoffs?.rounds ?? [])
    })
  }
})

// Goalkeepers don't score or assist from open play (only real outfielders do). A high-rated keeper
// in the XI must still never be credited.
describe('keepers never score or assist from open play', () => {
  const xi: XIEntry[] = [
    { pos: 'GOL', name: 'KEEPER', overall: 95 }, // deliberately the best-rated player
    { pos: 'ZAG', name: 'CB1', overall: 80 }, { pos: 'ZAG', name: 'CB2', overall: 80 },
    { pos: 'LD', name: 'RB', overall: 78 }, { pos: 'LE', name: 'LB', overall: 78 },
    { pos: 'VOL', name: 'DM', overall: 82 }, { pos: 'MEI', name: 'AM', overall: 84 },
    { pos: 'PE', name: 'LW', overall: 86 }, { pos: 'PD', name: 'RW', overall: 86 },
    { pos: 'CA', name: 'ST1', overall: 88 }, { pos: 'CA', name: 'ST2', overall: 88 },
  ]

  it('pickScorers never credits the keeper across thousands of goals', () => {
    const rng = mulberry32(1)
    const all: string[] = []
    for (let i = 0; i < 1000; i++) all.push(...pickScorers(xi, 3, rng))
    expect(all.length).toBeGreaterThan(0)
    expect(all).not.toContain('KEEPER')
  })

  it('pickAssist never credits the keeper', () => {
    const rng = mulberry32(2)
    for (let i = 0; i < 2000; i++) {
      const a = pickAssist(xi, 'ST1', rng)
      if (a) expect(a).not.toBe('KEEPER')
    }
  })
})

describe('shootout termination', () => {
  it('settles within the hard cap even when every random kick converts', () => {
    const aXI = testXI.map((player) => ({ ...player, name: `A ${player.name}` }))
    const bXI = testXI.map((player) => ({ ...player, name: `B ${player.name}` }))
    const result = runShootoutWithXI(7, 11, aXI, bXI, () => 0)
    const maxKicks = 2 * (5 + MAX_SHOOTOUT_SUDDEN_DEATH_ROUNDS + 1)

    expect(result.kicks.length).toBeLessThanOrEqual(maxKicks)
    expect(result.a).not.toBe(result.b)
    expect(result.winner).toBe(7)
    expect(result.a).toBe(result.kicks.filter((kick) => kick.side === 'a' && kick.scored).length)
    expect(result.b).toBe(result.kicks.filter((kick) => kick.side === 'b' && kick.scored).length)
  })
})

// In a shootout the goalkeeper is the last resort: they never take one of the first ten kicks,
// only stepping up deep into sudden death once every outfielder has gone.
describe('shootout: the keeper takes a penalty only as a last resort', () => {
  it('the user keeper is never among the first ten takers for their side', () => {
    const pool = POOLS.englishCup()
    let checked = 0
    for (let seed = 0; seed < 80; seed++) {
      const r = runSeason('facup', 'english', pool, seed, 6)
      if (!r) continue
      const keeper = r.season.xiByTeam[0].find((p) => p.pos === 'GOL')!.name
      for (const t of r.knockoutTies) {
        if (!t.shootout || (t.a !== 0 && t.b !== 0)) continue
        const side = t.a === 0 ? 'a' : 'b'
        const ours = t.shootout.filter((k) => k.side === side)
        checked++
        const gkIdx = ours.findIndex((k) => k.taker === keeper)
        if (gkIdx !== -1) expect(gkIdx, 'keeper kicked too early').toBeGreaterThanOrEqual(10)
      }
    }
    expect(checked, 'no user shootouts to check').toBeGreaterThan(0)
  })

  it('no keeper is among the first ten takers for either side in real shootouts', () => {
    const pool = POOLS.englishCup()
    let checked = 0
    for (let seed = 0; seed < 80; seed++) {
      const r = runSeason('facup', 'english', pool, seed, 6)
      if (!r) continue
      for (const t of r.knockoutTies) {
        if (!t.shootout) continue
        for (const side of ['a', 'b'] as const) {
          const teamIdx = t[side]
          const keeper = r.season.xiByTeam[teamIdx].find((p) => p.pos === 'GOL')?.name
          if (!keeper) continue
          const kicks = t.shootout.filter((k) => k.side === side)
          if (kicks.length === 0) continue
          checked++
          expect(kicks.slice(0, 10).map((k) => k.taker), 'keeper kicked too early').not.toContain(keeper)
          const gkIdx = kicks.findIndex((k) => k.taker === keeper)
          if (gkIdx !== -1) expect(gkIdx, 'keeper kicked before all outfielders').toBeGreaterThanOrEqual(10)
        }
      }
    }
    expect(checked, 'no shootout sides to check').toBeGreaterThan(0)
  })
})

describe('shootout: dead kicks are not taken', () => {
  const shootoutXI = (prefix: string): XIEntry[] => [
    { pos: 'GOL', name: `${prefix} Keeper`, overall: 80 },
    { pos: 'LD', name: `${prefix} RB`, overall: 80 },
    { pos: 'ZAG', name: `${prefix} CB1`, overall: 80 },
    { pos: 'ZAG', name: `${prefix} CB2`, overall: 80 },
    { pos: 'LE', name: `${prefix} LB`, overall: 80 },
    { pos: 'VOL', name: `${prefix} DM`, overall: 80 },
    { pos: 'MEI', name: `${prefix} AM`, overall: 80 },
    { pos: 'PE', name: `${prefix} LW`, overall: 80 },
    { pos: 'PD', name: `${prefix} RW`, overall: 80 },
    { pos: 'CA', name: `${prefix} ST1`, overall: 80 },
    { pos: 'CA', name: `${prefix} ST2`, overall: 80 },
  ]
  const sequenceRng = (values: number[]) => {
    let i = 0
    return () => values[i++] ?? 0.99
  }

  it('does not let the second side take a fifth kick after the first side misses and cannot catch up', () => {
    const orderDraws = new Array(18).fill(0)
    const conversions = [
      0.01, 0.01, // 1-1
      0.01, 0.01, // 2-2
      0.99, 0.01, // 2-3
      0.99, 0.99, // still 2-3 after four each
      0.99,       // side A misses the fifth: side B has already won
      0.01,       // would be an invalid dead kick if consumed
    ]
    const result = runShootout(
      { xiByTeam: [shootoutXI('A'), shootoutXI('B')] } as Parameters<typeof runShootout>[0],
      { a: 0, b: 1 } as Parameters<typeof runShootout>[1],
      sequenceRng([...orderDraws, ...conversions]),
    )

    expect(result.winner).toBe(1)
    expect(result.a).toBe(2)
    expect(result.b).toBe(3)
    expect(result.kicks).toHaveLength(9)
    expect(result.kicks.at(-1)).toMatchObject({ side: 'a', scored: false })
  })
})

// A knockout settled on penalties is a win or a loss for the user — NEVER a draw — even though the
// 90'/120' score is level. This is the helper the final paper, history and broadcast all share, so
// "EMPATE" can never be shown again for a shootout elimination.
describe('userMatchOutcome: a shootout is a win/loss, not a draw', () => {
  const mk = (over: Partial<UserMatch>): UserMatch => ({
    opponent: 1, home: true, score: { homeGoals: 1, awayGoals: 1 },
    scorers: [], oppScorers: [], events: [], label: 'x', ...over,
  })

  it('reads the scoreline when there are no penalties (home and away perspective)', () => {
    expect(userMatchOutcome(mk({ score: { homeGoals: 2, awayGoals: 1 } }))).toBe('win')
    expect(userMatchOutcome(mk({ score: { homeGoals: 1, awayGoals: 1 } }))).toBe('draw')
    expect(userMatchOutcome(mk({ score: { homeGoals: 0, awayGoals: 2 } }))).toBe('loss')
    // the user is away → their goals are the away goals
    expect(userMatchOutcome(mk({ home: false, score: { homeGoals: 1, awayGoals: 2 } }))).toBe('win')
  })

  it('a level score decided on penalties is a win or a loss, never a draw', () => {
    expect(userMatchOutcome(mk({ pens: { won: true, us: 4, them: 3 } }))).toBe('win')
    expect(userMatchOutcome(mk({ pens: { won: false, us: 3, them: 4 } }))).toBe('loss')
  })

  it('uses that same shootout outcome in the campaign record and Daily score source', () => {
    const history = [
      mk({ pens: { won: true, us: 4, them: 3 } }),
      mk({ pens: { won: false, us: 3, them: 4 } }),
      mk({ score: { homeGoals: 2, awayGoals: 2 } }),
    ]
    expect(userRecord({ history } as SeasonState)).toEqual({ w: 1, d: 1, l: 1 })
  })
})

// Re-roll budget: how many re-rolls a draft gets. Members get one extra; almanaque (encyclopedia)
// is the hard mode, so it gets fewer. Video ads were removed, so adGated is always 0.
//   normal: 3 (member 4) · almanaque: 1 (member 2)
describe('re-roll budget', () => {
  it('normal gets 3, almanaque gets 1 — no ad gate', () => {
    expect(rerollBudget(false, false)).toEqual({ total: 3, adGated: 0 })
    expect(rerollBudget(true, false)).toEqual({ total: 1, adGated: 0 })
  })

  it('members get one extra re-roll in each mode', () => {
    expect(rerollBudget(false, true)).toEqual({ total: 4, adGated: 0 })
    expect(rerollBudget(true, true)).toEqual({ total: 2, adGated: 0 })
  })

  it('the classic draft carries the budget, and a re-roll just decrements (engine stays pure)', () => {
    const pool = POOLS.brasileirao()
    const f = FORMATIONS.find((x) => x.id === '4-3-3')!
    const { total, adGated } = rerollBudget(false, true) // member: 4
    const d = startDraft(pool, f, mulberry32(1), total, false, undefined, adGated)
    expect(d.rerolls).toBe(4)
    expect(d.rerollsTotal).toBe(4)
    expect(d.adGated).toBe(0)
    expect(reroll(d).rerolls).toBe(3)
  })

  it('the manager (roster) draft carries the same budget', () => {
    const pool = POOLS.brasileirao()
    const { total, adGated } = rerollBudget(true, false) // almanaque non-member: 1
    const rd = startRosterDraft(pool, mulberry32(2), total, adGated)
    expect(rd.rerollsTotal).toBe(1)
    expect(rd.adGated).toBe(0)
  })

  it('the manager draft uses the same pot schedule as the normal draft, with two picks per squad', () => {
    const pool = POOLS.selecoes()
    const potPicks = potPicksFor('worldcup')
    const rd = startRosterDraft(pool, mulberry32(3), 0, 0, false, potPicks)
    const counts = [0, 0, 0, 0]
    for (const pot of rd.potSchedule ?? []) counts[pot]++
    expect(counts).toEqual(potPicks)

    const firstSquad = rd.current.id
    const choices = rd.current.players
      .filter((p) => canSign(rd, p, rd.current.id))
      .sort((a, b) => b.overall - a.overall)
    expect(choices.length).toBeGreaterThanOrEqual(2)
    const afterOne = sign(rd, choices[0])
    expect(afterOne.current.id).toBe(firstSquad)
    expect(afterOne.picksInCurrent).toBe(1)
    const afterTwo = sign(afterOne, choices[1])
    expect(afterTwo.current.id).not.toBe(firstSquad)
    expect(afterTwo.picksInCurrent).toBe(0)
    expect(afterTwo.schedulePos).toBe(1)
  })

  it('mid-season manager draft adds three players from giant, zebra and strong/mid pots', () => {
    const pool = POOLS.brasileirao()
    let rd = startRosterDraft(pool, mulberry32(4), 0)
    let guard = 0
    while (!rosterDraftDone(rd) && guard++ < 80) {
      const choices = rd.current.players
        .filter((p) => canSign(rd, p, rd.current.id))
        .sort((a, b) => b.overall - a.overall)
      rd = choices.length ? sign(rd, choices[0]) : nextSquad(rd)
    }
    expect(rd.roster).toHaveLength(22)

    let md = startMidSeasonDraft(pool, mulberry32(5), rd.roster)
    expect(md.potSchedule).toHaveLength(MIDSEASON_DRAFT_PICKS)
    expect(md.potSchedule).toContain(3)
    expect(md.potSchedule).toContain(0)
    expect(md.potSchedule.some((p) => p === 1 || p === 2)).toBe(true)

    const drawnSquads: string[] = []
    guard = 0
    while (!midSeasonDraftDone(md) && guard++ < 10) {
      drawnSquads.push(md.current.id)
      const choice = md.current.players
        .filter((p) => canSignMidSeasonPlayer(md, p))
        .sort((a, b) => b.overall - a.overall)[0]
      expect(choice, `no mid-season player signable from ${md.current.id}`).toBeDefined()
      md = signMidSeasonPlayer(md, choice)
    }

    expect(md.signings).toHaveLength(MIDSEASON_DRAFT_PICKS)
    expect(md.roster).toHaveLength(MIDSEASON_ROSTER_TARGET)
    expect(new Set(md.signings.map((p) => p.squadId)).size).toBe(MIDSEASON_DRAFT_PICKS)
    expect(new Set(drawnSquads).size).toBe(MIDSEASON_DRAFT_PICKS)
  })
})


describe.each([
  { mode: 'copaamerica' as const, groups: 4, stages: ['quarterfinals', 'semifinals', 'final'], counts: [4, 2, 1] },
  { mode: 'clubworldcup' as const, groups: 8, stages: ['round16', 'quarterfinals', 'semifinals', 'final'], counts: [8, 4, 2, 1] },
])('$mode tournament invariants', ({ mode, groups, stages, counts }) => {
  it('loads the complete pool with unique ids and accurate statistics', async () => {
    const [pool, concurrent] = await Promise.all([loadPool(mode, false, ENGINE_VERSION), loadPool(mode, false, ENGINE_VERSION)])
    expect(concurrent).toEqual(pool)
    expect(getPool(mode, false, ENGINE_VERSION)).toEqual(pool)
    expect(pool.map((squad) => squad.id).sort()).toEqual(POOLS[mode]().map((squad) => squad.id).sort())
    expect(new Set(pool.map((squad) => squad.id)).size).toBe(pool.length)
    expect(poolStatsFor(mode, false)).toEqual({
      squads: pool.length, players: pool.reduce((total, squad) => total + squad.players.length, 0),
    })
    if (mode === 'copaamerica') {
      expect(pool).toHaveLength(COPA_AMERICA_SQUAD_COUNT)
      expect(pool.filter((squad) => squad.league === 'copaamerica')).toHaveLength(COPA_AMERICA_GENERATED_SQUAD_COUNT)
      expect(pool.every((squad) => squad.players.length >= 11 && squad.players.some((player) => player.pos.includes('GOL')))).toBe(true)
      expect(pool.every((squad) => COPA_AMERICA_NATIONS.includes(squad.club))).toBe(true)
    }
  })

  it('resolves seasons with the required groups, pairings, and single-match knockout stages', () => {
    let champions = 0, extraTimes = 0, shootouts = 0
    for (let seed = 0; seed < 120; seed++) {
      const result = runSeason(mode, mode, POOLS[mode](), seed, 0)
      expect(result).not.toBeNull()
      const { season, knockoutTies } = result!
      expect(['champion', 'eliminated', 'failed']).toContain(season.phase)
      expect(neutralVenueForCompetition(mode, mode)).toBe(true)
      const gs = season.groups!
      expect(gs.groups).toHaveLength(groups)
      expect(gs.round).toBe(3)
      expect(gs.fixtures).toHaveLength(3)
      expect(gs.fixtures.flat().length * groups).toBe(groups * 6)
      expect(new Set(gs.groups.flatMap((group) => group.teams)).size).toBe(groups * 4)
      for (const group of gs.groups) {
        expect(group.teams).toHaveLength(4)
        expect(group.table.every((row) => row.w + row.d + row.l === 3)).toBe(true)
        expect(group.table.reduce((total, row) => total + row.gf - row.ga, 0)).toBe(0)
        const pairs = gs.fixtures.flat().map(({ home, away }) => {
          expect(home).not.toBe(away)
          return [home, away].sort().join(':')
        })
        expect(new Set(pairs).size).toBe(6)
      }
      if (season.playoffs) {
        const ranked = gs.groups.map((group) => sortTable(group.table).map((row) => group.teams[row.team]))
        const expected = Array.from({ length: groups / 2 }, (_, i) => [
          { a: ranked[i * 2][0], b: ranked[i * 2 + 1][1] },
          { a: ranked[i * 2 + 1][0], b: ranked[i * 2][1] },
        ]).flat()
        expect(season.playoffs.rounds![0].ties.map(({ a, b }) => ({ a, b }))).toEqual(expected)
      }
      for (const tie of knockoutTies) {
        expect(tie.a).not.toBe(tie.b)
        expect([tie.a, tie.b]).toContain(tie.winner)
        expect(tie.g1).toBeDefined()
        expect(tie.g2).toBeUndefined()
        if (tie.g1!.homeGoals === tie.g1!.awayGoals) {
          expect(tie.et).toBeDefined()
          extraTimes++
        }
        if (tie.pens) {
          shootouts++
          expect(tie.et!.a).toBe(tie.et!.b)
          const a = tie.shootout!.filter((kick) => kick.side === 'a' && kick.scored).length
          const b = tie.shootout!.filter((kick) => kick.side === 'b' && kick.scored).length
          expect(tie.pens).toEqual({ a, b })
          expect(a).not.toBe(b)
          expect(tie.winner).toBe(a > b ? tie.a : tie.b)
        }
      }
      if (season.phase === 'champion') {
        champions++
        expect(season.playoffs!.rounds!.map((round) => round.stage)).toEqual(stages)
        expect(season.playoffs!.rounds!.map((round) => round.ties.length)).toEqual(counts)
        expect(knockoutTies).toHaveLength(groups * 2 - 1)
        expect(season.history).toHaveLength(MODE_CONFIG[mode].maxGames)
        for (const round of season.playoffs!.rounds!) expect(singleLegStage(round.stage, mode)).toBe(true)
      }
    }
    expect(champions).toBeGreaterThan(0)
    expect(extraTimes).toBeGreaterThan(0)
    expect(shootouts).toBeGreaterThan(0)
  })
})

describe('league table (src/engine/leagues.ts)', () => {
  const leagues = Object.keys(LEAGUES) as League[]

  it('answers every per-league question from one row', () => {
    for (const league of leagues) {
      const profile = LEAGUES[league]
      expect(modesForLeague(league)).toEqual([...profile.modes])
      expect(groupForLeague(league)).toBe(profile.dailyGroup)
      expect(DAILY_GROUPS).toContain(profile.dailyGroup)
      if (profile.modes.includes('season')) {
        expect(profile.season, league).toBeDefined()
        expect(profile.seasonCompetitions, league).toBeDefined()
      }
    }
  })

  it('sizes a round-robin league by its row: (clubs - 1) x 2 games', () => {
    for (const league of leagues.filter((item) => LEAGUES[item].modes.includes('roundRobin'))) {
      const teams = teamsFor(league, 'roundRobin')
      expect(teams, league).toBe(LEAGUES[league].roundRobinTeams)
      expect(teams % 2, league).toBe(0)
      expect(maxGamesFor(league, 'roundRobin'), league).toBe((teams - 1) * 2)
    }
    // A regular phase + knockout is sized by the format of its row (the MLS, Liga MX and the Argentine
    // league), and every league without one plays the 2002 Brasileirão. Every other format keeps one size for every league.
    for (const league of leagues) {
      for (const mode of (Object.keys(MODE_CONFIG) as Mode[]).filter((item) => item !== 'roundRobin' && item !== 'season')) {
        const format = mode === 'knockout2002' ? LEAGUES[league].regularPhase : undefined
        expect(teamsFor(league, mode), `${league}/${mode}`).toBe(format ? format.teams : MODE_CONFIG[mode].teams)
        expect(maxGamesFor(league, mode), `${league}/${mode}`).toBe(format ? regularPhaseShape(format).maxGames : MODE_CONFIG[mode].maxGames)
      }
    }
    expect(leagues.filter((league) => LEAGUES[league].regularPhase)).toEqual(['mls', 'ligamx', 'argentina'])
  })

  it('keeps every Season calendar consistent with its own field', () => {
    for (const league of leagues.filter((item) => LEAGUES[item].modes.includes('season'))) {
      const calendar = LEAGUES[league].season!
      const leagueRounds = (calendar.leagueTeams - 1) * 2
      // user + league rivals + cup + continental + the 8 World Cup nations
      expect(calendar.fieldSize, league).toBe(1 + (calendar.leagueTeams - 1) + calendar.domesticCupOpponents + calendar.continentalOpponents + 8)
      expect(teamsFor(league, 'season')).toBe(calendar.fieldSize)
      expect(calendar.domesticCupPotOrder).toHaveLength(calendar.domesticCupOpponents)
      expect(calendar.continentalPotOrder).toHaveLength(calendar.continentalOpponents)
      expect(calendar.domesticCupFieldSize).toBeLessThanOrEqual(calendar.domesticCupOpponents + 1)
      for (const [round] of [...calendar.domesticCupAfterLeagueRound, ...calendar.continentalAfterLeagueRound]) {
        expect(round, league).toBeGreaterThanOrEqual(0)
        expect(round, league).toBeLessThan(leagueRounds)
      }
      if (calendar.worldCupAfterLeagueRound !== null) expect(calendar.worldCupAfterLeagueRound).toBeLessThan(leagueRounds)
      expect(seasonCalendarFor(league)).toBe(calendar)
    }
  })

  it('stores the same fixture labels the saves and replay traces already hold', () => {
    expect(seasonCompetitionsFor('brasileirao')).toMatchObject({
      league: { label: 'Brasileirão' }, domesticCup: { label: 'Copa do Brasil', mode: 'copadobrasil' }, continental: { label: 'Libertadores', mode: 'libertadores' },
    })
    expect(seasonCompetitionsFor('english')).toMatchObject({
      league: { label: 'Premier League' }, domesticCup: { label: 'FA Cup', mode: 'facup' }, continental: { label: 'Champions', mode: 'champions' },
    })
    expect(seasonCompetitionsFor('champions').continental.label).toBe('Champions')
    for (const league of leagues) {
      const competitions = seasonCompetitionsFor(league)
      expect(seasonFixtureCompetition(`${competitions.domesticCup.label} · FINAL`, league)).toBe('domesticCup')
      expect(seasonFixtureCompetition(`${competitions.continental.label} · oitavas — ida`, league)).toBe('continental')
      expect(seasonFixtureCompetition(`${competitions.league.label} · 3ª rodada`, league)).toBe('league')
    }
  })

  // A private copy of the engine for one test: the modules are evaluated again and the rows change
  // in that copy only, so the table every other test reads is never written to.
  async function engineWithRows(rows: Partial<Record<League, Partial<LeagueProfile>>>) {
    vi.resetModules()
    try {
      const table = await import('../src/engine/leagues')
      for (const [league, row] of Object.entries(rows)) Object.assign(table.LEAGUES[league as League], row)
      const [sim, replay] = await Promise.all([import('../src/engine/sim'), import('../src/engine/dailyReplay')])
      return { table, sim, replay }
    } finally {
      vi.resetModules() // a later import reads the untouched modules again
    }
  }

  const pools = { pool: (league: League, isCup: boolean) => getPool(league, isCup, ENGINE_VERSION) }
  const configFor = (league: League, mode: Mode) => ({
    league, mode, formationId: '4-3-3', style: 'balanced' as const, teamName: 'Table', encyclopedia: false, manager: false, stars: false,
  })

  it('a league row of 18 clubs plays an 18-club, 34-round league', async () => {
    await loadPool('brasileirao2026', false, ENGINE_VERSION)
    const { table, sim, replay } = await engineWithRows({ brasileirao2026: { roundRobinTeams: 18 } })
    expect(table.LEAGUES).not.toBe(LEAGUES)
    expect(sim.teamsFor('brasileirao2026', 'roundRobin')).toBe(18)
    expect(sim.maxGamesFor('brasileirao2026', 'roundRobin')).toBe(34)
    const cfg = configFor('brasileirao2026', 'roundRobin')
    const xi = draftXI(getPool('brasileirao2026', false, ENGINE_VERSION), mulberry32(18))
    const { season } = replay.buildSeasonFromConfig(cfg, replay.buildUserTeam(cfg, xi), xi, mulberry32(19), null, pools)
    expect(season.teams).toHaveLength(18)
    expect(season.fixtures).toHaveLength(34)
    // The table of this file kept its row.
    expect(LEAGUES.brasileirao2026.roundRobinTeams).toBe(20)
    expect(teamsFor('brasileirao2026', 'roundRobin')).toBe(20)
  })

  it('a Season calendar plays the competitions of the league it comes from, in the schedule and in the opponents drawn for it', async () => {
    for (const league of leagues) {
      expect(seasonCalendarCompetitionsFor(league), league).toBe(seasonCompetitionsFor(seasonCalendarFor(league).league))
      // A league with Season Mode plays its own competitions, so the labels of its calendar are the ones its row names.
      if (LEAGUES[league].modes.includes('season')) expect(seasonCalendarCompetitionsFor(league), league).toBe(seasonCompetitionsFor(league))
    }

    for (const isCup of [false, true]) await loadPool('brasileirao', isCup, ENGINE_VERSION)
    await loadPool('libertadores', false, ENGINE_VERSION)
    await loadPool('wc2026', false, ENGINE_VERSION)
    const xi = draftXI(getPool('brasileirao', false, ENGINE_VERSION), mulberry32(7))
    const seasonOf = (engine: { buildSeasonFromConfig: typeof buildSeasonFromConfig; buildUserTeam: typeof buildUserTeam }, league: League) => {
      const cfg = configFor(league, 'season')
      return engine.buildSeasonFromConfig(cfg, engine.buildUserTeam(cfg, xi), xi, mulberry32(8), null, pools).season
    }
    const brazilian = seasonOf({ buildSeasonFromConfig, buildUserTeam }, 'brasileirao')
    const labels = (season: SeasonState) => new Set(season.seasonSchedule!.map((fixture) => fixture.label.split(' · ')[0]))
    expect(labels(brazilian)).toEqual(new Set(['Brasileirão', 'Copa do Brasil', 'Libertadores', 'Copa do Mundo']))

    // A new league with competitions of its own (here the English ones) and no Season calendar reads
    // the default calendar. Its opponents are drawn for the default continental cup, so its schedule
    // must be built for that cup too: the whole default Season, not a Champions league phase with
    // seven Libertadores sides.
    const { replay } = await engineWithRows({ brasileirao2026: { modes: ['roundRobin', 'season'], seasonCompetitions: LEAGUES.english.seasonCompetitions } })
    expect(replay.requiredPoolsFor({ league: 'brasileirao2026', mode: 'season' })).toEqual(requiredPoolsFor({ league: 'brasileirao', mode: 'season' }))
    const borrowed = seasonOf(replay, 'brasileirao2026')
    expect(borrowed.teams.map((team) => team.id)).toEqual(brazilian.teams.map((team) => team.id))
    expect(borrowed.seasonSchedule).toEqual(brazilian.seasonSchedule)
    expect(borrowed.seasonCompetitionTeams).toEqual(brazilian.seasonCompetitionTeams)

    // The Champions row is such a league in the real table (competitions, no calendar).
    expect(LEAGUES.champions.seasonCompetitions).toBeDefined()
    expect(LEAGUES.champions.season).toBeUndefined()
    expect(requiredPoolsFor({ league: 'selecoes', mode: 'season' })).toEqual(requiredPoolsFor({ league: 'brasileirao', mode: 'season' }))
    const champions = seasonOf({ buildSeasonFromConfig, buildUserTeam }, 'champions')
    expect(champions.seasonSchedule).toEqual(brazilian.seasonSchedule)
    expect(champions.seasonCompetitionTeams).toEqual(brazilian.seasonCompetitionTeams)
  })
})

// The practice run of the Patrono (src/engine/freeDraft.ts, src/practiceRun.ts): the XI is picked
// by hand from the pool the drawn draft uses, under the same slot and identity rules, and the
// season is built and played by the same code as any solo campaign.
describe('free draft: the practice run of the Patrono', () => {
  const competitions = practiceCompetitions(true, Date.now())

  async function gamePools(cfg: { league: League; mode: Mode }) {
    for (const { league, isCup } of requiredPoolsFor(cfg)) await loadPool(league, isCup, ENGINE_VERSION)
    return { engineVersion: ENGINE_VERSION, pool: (league: League, isCup: boolean) => getPool(league, isCup, ENGINE_VERSION) }
  }

  // The strongest XI a player can build: the best candidate of every slot, in slot order.
  function strongestXI(pool: Squad[], formation: Formation): DraftState {
    let draft = startFreeDraft(pool, formation)
    formation.slots.forEach((_, slotIndex) => {
      const [best] = freeDraftCandidates(draft, pool, slotIndex).sort((a, b) => b.player.overall - a.player.overall)
      if (!best) throw new Error(`${formation.id}: nobody for slot ${slotIndex}`)
      draft = placeFreeDraftPlayer(draft, best.squad, best.player, slotIndex)
    })
    return draft
  }

  it('offers every solo competition a member can enter, and the 2026 eras', () => {
    expect(competitions.length).toBeGreaterThan(0)
    expect(new Set(competitions.map((entry) => entry.key)).size).toBe(competitions.length)
    for (const solo of soloCompetitions()) {
      if (!competitionAccess(solo.league, solo.mode, true, Date.now()).canEnter) continue
      expect(competitions.some((entry) => entry.league === solo.league && entry.mode === solo.mode), solo.id).toBe(true)
    }
    for (const entry of competitions) expect(entry.name.trim(), entry.key).not.toBe('')
  })

  it('signs a player exactly as the drawn draft signs him', async () => {
    await loadPool('brasileirao', false, ENGINE_VERSION)
    const pool = getPool('brasileirao', false, ENGINE_VERSION)
    const formation = FORMATIONS.find((item) => item.id === '4-3-3')!
    const drawn = startDraft(pool, formation, mulberry32(11))
    const player = drawn.current.players.find((candidate) => eligibleSlotsFor(candidate, drawn).length > 0)!
    const [slotIndex] = eligibleSlotsFor(player, drawn)
    const free = placeFreeDraftPlayer(startFreeDraft(pool, formation), drawn.current, player, slotIndex)
    expect(free.picks[slotIndex]).toEqual(pickPlayer(drawn, player, slotIndex).picks[slotIndex])
    expect(free.picks[slotIndex]).not.toBeNull()
  })

  it('builds a valid XI for every formation of every competition', async () => {
    for (const competition of competitions) {
      const pool = draftPoolForConfig(competition, await gamePools(competition))
      for (const formation of FORMATIONS) {
        const where = `${competition.key} ${formation.id}`
        const draft = strongestXI(pool, formation)
        expect(isDraftDone(draft), where).toBe(true)
        const xi = xiFromDraft(draft)
        expect(xi, where).toHaveLength(11)
        expect(xi.filter((entry) => entry.pos === 'GOL'), where).toHaveLength(1)
        const picks = draft.picks as PickedPlayer[]
        picks.forEach((pick, slotIndex) => {
          const source = pool.find((squad) => squad.id === pick.squadId)?.players.find((player) => player.name === pick.name)
          expect(source, `${where}: ${pick.name} is not in the pool`).toBeDefined()
          expect(source!.pos, `${where}: ${pick.name} out of position`).toContain(formation.slots[slotIndex].pos)
          expect(pick.overall, `${where}: ${pick.name}`).toBe(source!.overall)
          expect(xi[slotIndex], where).toEqual({ pos: formation.slots[slotIndex].pos, name: pick.name, overall: pick.overall })
        })
        for (let a = 0; a < picks.length; a++) {
          for (let b = a + 1; b < picks.length; b++) {
            expect(samePersonInDraft(picks[a], picks[b]), `${where}: ${picks[a].name} twice`).toBe(false)
          }
        }
      }
    }
  }, 120_000)

  it('refuses the same person twice, by the identity rule of the drawn draft', () => {
    const pool = POOLS.brasileirao()
    const formation = FORMATIONS.find((item) => item.slots.filter((slot) => slot.pos === 'ZAG').length >= 2)!
    const [first, second] = formation.slots.flatMap((slot, index) => (slot.pos === 'ZAG' ? [index] : []))
    // One centre-back who is in two squads of the pool under one person key.
    const byPerson = new Map<string, { squad: Squad; player: Squad['players'][number] }[]>()
    for (const squad of pool) {
      for (const player of squad.players) {
        if (!player.pos.includes('ZAG')) continue
        const key = personKey(player.name, squad.id)
        byPerson.set(key, [...(byPerson.get(key) ?? []), { squad, player }])
      }
    }
    const twice = [...byPerson.values()].find((entries) => entries.length >= 2)
    expect(twice, 'the pool has no centre-back in two squads').toBeDefined()
    const [early, late] = twice!

    const start = startFreeDraft(pool, formation)
    const signed = placeFreeDraftPlayer(start, early.squad, early.player, first)
    expect(signed.picks[first]?.name).toBe(early.player.name)
    // The other squad's copy of him is no candidate for the second slot, and placing it changes nothing.
    expect(fitsFreeDraftSlot(signed, late.squad, late.player, second)).toBe(false)
    expect(freeDraftCandidates(signed, pool, second).some((candidate) => samePersonInDraft(
      { name: candidate.player.name, squadId: candidate.squad.id }, signed.picks[first]!,
    ))).toBe(false)
    expect(placeFreeDraftPlayer(signed, late.squad, late.player, second)).toBe(signed)
    // In his own slot he may be swapped for his other year: the slot is being replaced.
    expect(fitsFreeDraftSlot(signed, late.squad, late.player, first)).toBe(true)
    expect(placeFreeDraftPlayer(signed, late.squad, late.player, first).picks[first]?.squadId).toBe(late.squad.id)
    // Out of position, or a player the squad does not have: no placement.
    const keeper = pool.flatMap((squad) => squad.players.map((player) => ({ squad, player }))).find(({ player }) => player.pos.length === 1 && player.pos[0] === 'GOL')!
    expect(placeFreeDraftPlayer(signed, keeper.squad, keeper.player, second)).toBe(signed)
    expect(placeFreeDraftPlayer(signed, late.squad, keeper.player, second)).toBe(signed)
    // Emptying a slot frees the person again.
    const cleared = clearFreeDraftSlot(signed, first)
    expect(cleared.picks[first]).toBeNull()
    expect(fitsFreeDraftSlot(cleared, late.squad, late.player, second)).toBe(true)
  })

  it('builds a season that plays to the end in every competition', async () => {
    for (const [index, competition] of competitions.entries()) {
      const pools = await gamePools(competition)
      const formation = FORMATIONS[index % FORMATIONS.length]
      const cfg = {
        ...practiceConfig({ league: competition.league, mode: competition.mode, formationId: formation.id, style: 'balanced', teamName: 'Treino' }),
        seed: 3800 + index,
        engineVersion: ENGINE_VERSION,
      }
      const xi = xiFromDraft(strongestXI(draftPoolForConfig(cfg, pools), formation))
      const { season } = buildSeasonFromConfig(cfg, buildUserTeam(cfg, xi), xi, drawRngForConfig(cfg), null, pools)
      expect(season.mode, competition.key).toBe(competition.mode)
      const rng = mulberry32(cfg.seed)
      let guard = 0
      while (season.phase === 'league' && guard++ < 120) playLeaguePhaseRound(season, rng)
      guard = 0
      while (season.phase === 'playoffs' && guard++ < 80) playPlayoffLeg(season, rng)
      expect(['champion', 'eliminated', 'failed'], `${competition.key} got stuck in ${season.phase}`).toContain(season.phase)
      expect(season.history.length, competition.key).toBeGreaterThan(0)
    }
  }, 120_000)

  it('leaves the drawn draft of a seed and the pool as they were', () => {
    const pool = POOLS.brasileirao()
    const poolBefore = JSON.stringify(pool)
    // The same seeded drawn draft, alone and with a free draft built on the same pool in between.
    const drawn = (withFreeDraft: boolean) => {
      const rng = mulberry32(20261120)
      let draft = startDraft(pool, F433, rng, 3)
      let free = startFreeDraft(pool, F433)
      let guard = 0
      while (!isDraftDone(draft) && guard++ < 60) {
        if (withFreeDraft) {
          const slotIndex = free.picks.findIndex((pick) => pick === null)
          const [candidate] = slotIndex < 0 ? [] : freeDraftCandidates(free, pool, slotIndex)
          if (candidate) free = placeFreeDraftPlayer(free, candidate.squad, candidate.player, slotIndex)
        }
        if (guard === 2) draft = reroll(draft)
        const options = draft.current.players
          .map((player) => ({ player, slots: eligibleSlotsFor(player, draft) }))
          .filter((option) => option.slots.length > 0)
          .sort((a, b) => b.player.overall - a.player.overall)
        draft = pickPlayer(draft, options[0].player, options[0].slots[0])
      }
      return { state: JSON.stringify(draft), nextRandom: rng(), freeDone: isDraftDone(free) }
    }
    const alone = drawn(false)
    const together = drawn(true)
    expect(together.freeDone).toBe(true)
    expect(together.state).toBe(alone.state)
    expect(together.nextRandom).toBe(alone.nextRandom)
    expect(JSON.stringify(pool)).toBe(poolBefore)
  })
})
