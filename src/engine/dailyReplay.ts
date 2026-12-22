import { combineWeekendPools, weekendPoolRequirementsFor } from './weekendPool'
import type { WeekendPoolKind } from '../weekendRotation'
import type { Squad } from '../data/types'
import {
  sanitizeDraftTraceOps,
  type MultiplayerDraftTraceOp,
} from '../multiplayerDraft'
import {
  challengeDayFromNumber,
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  DAILY_ENCYCLOPEDIA_FROM,
  dailyChallengeFor,
  dailyExtraChallengeFor,
  dailyDrawSeed,
  resolveDailyExtraDuel,
  resolveDailyDuel,
  type DailyChallenge,
  type DailyDuelSide,
  type DailyGroup,
} from './daily'
import {
  eligibleSlotsFor,
  isDraftDone,
  pickPlayer,
  potPicksFor,
  reroll,
  rerollBudget,
  splitPots,
  startDailyDuelDraft,
  startDraft,
  type DraftState,
} from './draft'
import { swapDraftSlots } from './draftSwap'
import { FORMATIONS, orderWithinPositions } from './formations'
import { mulberry32, randomSeed, shuffle, type Rng } from './rng'
import {
  createSeason,
  declineSeasonWorldCup,
  playGroupRound,
  playLeagueRound,
  playPlayoffLeg,
  playSeasonRound,
  requiredSeasonTrophies,
  seasonFixtureCompetition,
  seasonTrophyCount,
  userRecord,
  type SeasonState,
  type UserMatch,
} from './season'
import {
  combineMods,
  formationMods,
  isCupMode,
  rivalEdgeFor,
  STYLE_MODS,
  sortTable,
  teamsFor,
  type League,
  type Mode,
  type PlayStyle,
  type XIEntry,
} from './sim'
import { ratingsFromXI, squadOpponent, type TeamInfo } from './team'
import { usesBundesligaHistoryCatalog, usesPositionCatalog } from './positionCatalog'
import { leagueProfile, seasonCalendarCompetitionsFor, seasonCalendarFor } from './leagues'

const DAY_MS = 24 * 3_600_000
const ROLLOVER_MS = 3 * 3_600_000

type DailyTraceDraftOp = MultiplayerDraftTraceOp
type DailyTraceWorldCup = 'decline' | DailyTraceDraftOp[]

export interface DailyChallengeTrace {
  v: 1
  f: string
  s: PlayStyle
  a?: number
  e?: 1
  u?: DailyDuelSide
  q?: 1
  d: DailyTraceDraftOp[]
  w?: DailyTraceWorldCup
}

export interface ReplayGameConfig {
  catalogRevision?: string
  engineVersion?: number
  weekendPool?: boolean
  // Weekend rotation rooms draft from the whole Weekend pool, clubs only or national teams only.
  weekendPoolKind?: WeekendPoolKind
  league: League
  mode: Mode
  formationId: string
  style: PlayStyle
  teamName: string
  encyclopedia: boolean
  manager: boolean
  stars: boolean
  paid?: boolean
  seed?: number
  daily?: number
  dailyAttempt?: number
  dailySlot?: 'x'
}

export type ReplayPoolConfig = Pick<ReplayGameConfig, 'league' | 'mode' | 'weekendPool' | 'weekendPoolKind'>

export interface ReplayPoolRequirement {
  league: League
  isCup: boolean
}

export interface ReplayPoolSource {
  // The engine version of these pools: drafts on them use that version's identity map
  // (src/engine/draft.ts). Missing means ENGINE_VERSION.
  engineVersion?: number
  // Throw MissingReplayPool when the requested snapshot is unavailable.
  pool(league: League, isCup: boolean): Squad[]
}

export class MissingReplayPool extends Error {
  constructor(key: string) {
    super(`pool-data:${key}`)
  }
}

export interface SeasonBuildResult {
  season: SeasonState
  liveRng?: Rng
}

export interface DailyReplayScore {
  points: number
  wins: number
  draws: number
  losses: number
  goalDifference: number
  finalPosition: number | null
  wonTitle: boolean
  isPerfect: boolean
}

export interface DailyReplayScoreRow extends DailyReplayScore {
  challenge_date: string
  challenge_key: string
  pool: DailyGroup
  daily_number: number
  league: League
  mode: Mode
  duelSide?: DailyDuelSide | null
  created_at?: string
}

export type DailyReplayVerification =
  | { status: 'match'; score: DailyReplayScore }
  | { status: 'mismatch'; reason: string; score?: DailyReplayScore }
  | { status: 'indeterminate'; reason: string }

export type AuthoritativeDailyChallenge = DailyChallenge

// Each config represents one field shape that a replay group can require.
export const REPLAY_POOL_CONFIGS = {
  br: [
    { league: 'brasileirao', mode: 'roundRobin' },
    { league: 'brasileirao', mode: 'copadobrasil' },
  ],
  en: [
    { league: 'english', mode: 'roundRobin' },
    { league: 'english', mode: 'facup' },
  ],
  wc: [
    { league: 'selecoes', mode: 'worldcup' },
    { league: 'wc2026', mode: 'worldcup' },
  ],
  lib: [{ league: 'libertadores', mode: 'libertadores' }],
  ch: [{ league: 'champions', mode: 'champions' }],
  euro: [{ league: 'euro', mode: 'euro' }],
  season: [
    { league: 'brasileirao', mode: 'season' },
    { league: 'english', mode: 'season' },
  ],
  'multi-brasileirao': [{ league: 'brasileirao', mode: 'roundRobin' }],
  'multi-brasileirao_knockout': [{ league: 'brasileirao', mode: 'knockout2002' }],
  'multi-copadobrasil': [{ league: 'brasileirao', mode: 'copadobrasil' }],
  'multi-brasileirao2026': [{ league: 'brasileirao2026', mode: 'roundRobin' }],
  'multi-english': [{ league: 'english', mode: 'roundRobin' }],
  'multi-selecoes': [{ league: 'selecoes', mode: 'worldcup' }],
  'multi-wc2026': [{ league: 'wc2026', mode: 'worldcup' }],
  'multi-champions': [{ league: 'champions', mode: 'champions' }],
  'multi-libertadores': [{ league: 'libertadores', mode: 'libertadores' }],
  'multi-euro': [{ league: 'euro', mode: 'euro' }],
  'multi-copaamerica': [{ league: 'copaamerica', mode: 'copaamerica' }],
  'multi-clubworldcup': [{ league: 'clubworldcup', mode: 'clubworldcup' }],
  'multi-bundesliga': [{ league: 'bundesliga', mode: 'roundRobin' }],
  'multi-seriea': [{ league: 'seriea', mode: 'roundRobin' }],
  'multi-ligue1': [{ league: 'ligue1', mode: 'roundRobin' }],
  'multi-ligamx': [{ league: 'ligamx', mode: 'knockout2002' }],
  'multi-argentina': [{ league: 'argentina', mode: 'knockout2002' }],
  'multi-mls': [{ league: 'mls', mode: 'knockout2002' }],
  'multi-sudamericana': [{ league: 'sudamericana', mode: 'sudamericana' }],
  'multi-weekend': [{ league: 'brasileirao', mode: 'copadobrasil', weekendPool: true }],
} as const satisfies Record<string, readonly ReplayPoolConfig[]>

export type ReplayPoolGroup = keyof typeof REPLAY_POOL_CONFIGS

export function replayPoolKey(league: League, isCup: boolean): string {
  return `${league}:${isCup ? 'cup' : 'base'}`
}

function uniqueRequirements(requirements: ReplayPoolRequirement[]): ReplayPoolRequirement[] {
  const seen = new Set<string>()
  return requirements.filter((requirement) => {
    const key = replayPoolKey(requirement.league, requirement.isCup)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function requiredPoolsFor(cfg: ReplayPoolConfig): ReplayPoolRequirement[] {
  if (cfg.weekendPool) return [...weekendPoolRequirementsFor(cfg.weekendPoolKind)]
  if (cfg.mode === 'champions' || cfg.league === 'champions') {
    return [{ league: 'champions', isCup: false }]
  }
  if (cfg.mode === 'season') {
    const { league } = seasonCalendarFor(cfg.league)
    const continental = seasonCalendarCompetitionsFor(cfg.league).continental.league
    return uniqueRequirements([
      { league, isCup: false },
      { league, isCup: true },
      { league: continental, isCup: false },
      { league: 'wc2026', isCup: false },
    ])
  }
  return [{ league: cfg.league, isCup: isCupMode(cfg.mode) }]
}

export function requiredPoolsForGroup(group: ReplayPoolGroup): ReplayPoolRequirement[] {
  return uniqueRequirements(REPLAY_POOL_CONFIGS[group].flatMap((cfg) => requiredPoolsFor(cfg)))
}

export function draftPoolForConfig(cfg: ReplayPoolConfig, pools: ReplayPoolSource): Squad[] {
  if (cfg.weekendPool) return combineWeekendPools(weekendPoolRequirementsFor(cfg.weekendPoolKind).map(({ league, isCup }) => pools.pool(league, isCup)))
  if (cfg.mode === 'champions' || cfg.league === 'champions') return pools.pool('champions', false)
  if (cfg.mode === 'season') return pools.pool(seasonCalendarFor(cfg.league).league, false)
  return pools.pool(cfg.league, isCupMode(cfg.mode))
}

export function xiFromDraft(draft: DraftState): XIEntry[] {
  return draft.picks.map((pick, index) => ({
    pos: draft.formation.slots[index].pos,
    name: pick!.name,
    overall: pick!.overall,
  }))
}

function spreadPick<T>(pool: T[], need: number): T[] {
  if (need <= 0) return []
  if (pool.length <= need) return [...pool]
  return Array.from({ length: need }, (_, index) => (
    pool[Math.round((index * (pool.length - 1)) / (need - 1))]
  ))
}

function pickProgressive(pool: Squad[], rng: Rng, potOrder: number[]): Squad[] {
  const pots = splitPots(pool).map((pot) => shuffle(pot, rng))
  const used = new Set<string>()
  const picked: Squad[] = []
  const take = (pot: number): Squad | undefined => {
    for (let index = Math.min(3, Math.max(0, pot)); index >= 0; index--) {
      while (pots[index]?.length) {
        const squad = pots[index].shift()!
        if (used.has(squad.id)) continue
        used.add(squad.id)
        return squad
      }
    }
    for (let index = 0; index < pots.length; index++) {
      while (pots[index]?.length) {
        const squad = pots[index].shift()!
        if (used.has(squad.id)) continue
        used.add(squad.id)
        return squad
      }
    }
    return undefined
  }
  for (const pot of potOrder) {
    const squad = take(pot)
    if (squad) picked.push(squad)
  }
  return picked
}

function seasonContinentalPool(cfg: ReplayPoolConfig, pools: ReplayPoolSource): Squad[] {
  // The same choice as the schedule built from these opponents (buildSeasonSchedule in season.ts).
  const continental = seasonCalendarCompetitionsFor(cfg.league).continental
  const pool = pools.pool(continental.league, false)
  const titleType = continental.seasonTitleType
  return titleType === undefined
    ? pool
    : pool.filter((squad) => squad.league === continental.league || squad.titleType === titleType)
}

function seasonWorldCupPool(rng: Rng, pools: ReplayPoolSource): Squad[] {
  return pickProgressive(pools.pool('wc2026', false), rng, [0, 1, 1, 1, 2, 2, 3, 3])
}

function seasonOpponent(squad: Squad, competition: TeamInfo['seasonCompetition'], catalogRevision?: string) {
  const opponent = squadOpponent(squad, catalogRevision)
  opponent.team.seasonCompetition = competition
  return opponent
}

function buildSeasonOpponents(
  cfg: ReplayPoolConfig,
  rng: Rng,
  pools: ReplayPoolSource,
  catalogRevision?: string,
): { team: TeamInfo; xi: XIEntry[] }[] {
  const calendar = seasonCalendarFor(cfg.league)
  const leaguePool = pools.pool(calendar.league, false)
  const cupPool = pools.pool(calendar.league, true)
  const continentalPool = seasonContinentalPool(cfg, pools)
  const league = spreadPick(shuffle(leaguePool, rng), calendar.leagueTeams - 1)
    .map((squad) => seasonOpponent(squad, 'league', catalogRevision))
  const domesticCup = pickProgressive(cupPool, rng, [...calendar.domesticCupPotOrder])
    .map((squad) => seasonOpponent(squad, 'domesticCup', catalogRevision))
  const continental = pickProgressive(continentalPool, rng, [...calendar.continentalPotOrder])
    .map((squad) => seasonOpponent(squad, 'continental', catalogRevision))
  const worldCup = seasonWorldCupPool(rng, pools)
    .map((squad) => seasonOpponent(squad, 'worldCup', catalogRevision))
  return [...league, ...domesticCup, ...continental, ...worldCup]
}

export function buildUserTeam(cfg: ReplayGameConfig, xi: XIEntry[]): TeamInfo {
  const formation = FORMATIONS.find((item) => item.id === cfg.formationId)!
  return {
    id: 'user',
    name: cfg.teamName,
    shortName: 'VOC',
    colors: { primary: '#19713a', secondary: '#f0b313' },
    ratings: ratingsFromXI(xi),
    mods: combineMods(STYLE_MODS[cfg.style], formationMods(formation)),
    form: 0,
    isUser: true,
    cupEdge: cfg.stars ? undefined
      : cfg.mode === 'copadobrasil' ? 13
        : cfg.mode === 'facup' ? 6
          : cfg.mode === 'worldcup' ? (cfg.league === 'wc2026' ? 3 : undefined)
            : undefined,
    rivalEdge: rivalEdgeFor(cfg.league, cfg.stars, cfg.catalogRevision, cfg.engineVersion),
  }
}

function teamsForConfig(cfg: ReplayPoolConfig): number {
  return teamsFor(cfg.league, cfg.mode)
}

function hashString(input: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function avalanche(seed: number): number {
  let hash = seed >>> 0
  hash ^= hash >>> 15
  hash = Math.imul(hash, 0x2c1b3c6d)
  hash ^= hash >>> 12
  hash = Math.imul(hash, 0x297a2d39)
  hash ^= hash >>> 15
  return hash >>> 0
}

function traceSeedKey(trace: DailyChallengeTrace, draftOps: readonly DailyTraceDraftOp[]): string {
  return JSON.stringify({
    v: trace.v,
    f: trace.f,
    s: trace.s,
    a: trace.a ?? 1,
    ...(trace.u ? { u: trace.u } : {}),
    d: draftOps,
  })
}

// The signings and the re-rolls in their order, each signing with the slot its player ends the draft in.
function opsWithFinalSlots(ops: readonly DailyTraceDraftOp[]): DailyTraceDraftOp[] {
  const kept: DailyTraceDraftOp[] = []
  const signingAt = new Map<number, number>()
  for (const operation of ops) {
    if (operation[0] !== 's') {
      if (operation[0] === 'p') signingAt.set(operation[2], kept.length)
      kept.push(operation)
      continue
    }
    const [, from, to] = operation
    const moved = signingAt.get(from)
    const other = signingAt.get(to)
    signingAt.delete(from)
    signingAt.delete(to)
    if (moved !== undefined) signingAt.set(to, moved)
    if (other !== undefined) signingAt.set(from, other)
  }
  for (const [slot, index] of signingAt) {
    const signing = kept[index]
    if (signing[0] === 'p') kept[index] = ['p', signing[1], slot]
  }
  return kept
}

// The slots of one position are the same place to the engine: the players of a position take them in
// the order they were signed.
function opsWithCanonicalSlots(ops: readonly DailyTraceDraftOp[], formationId: string): DailyTraceDraftOp[] {
  const slots = FORMATIONS.find((item) => item.id === formationId)?.slots ?? []
  const taken = new Set<number>()
  return opsWithFinalSlots(ops).map((operation) => {
    if (operation[0] !== 'p') return operation
    const pos = slots[operation[2]]?.pos
    const slot = slots.findIndex((candidate, index) => candidate.pos === pos && !taken.has(index))
    if (slot < 0) return operation
    taken.add(slot)
    return ['p', operation[1], slot]
  })
}

/**
 * What the seed of the matches reads of a trace. Neither a move of a signed player (`['s', from, to]`)
 * nor the choice between two slots of one position changes the team, so neither may buy another
 * campaign: a player counts in the position he ends the draft in.
 */
export function dailyTraceSeedKey(trace: DailyChallengeTrace): string {
  return traceSeedKey(trace, opsWithCanonicalSlots(trace.d, trace.f))
}

// The line-up a Daily campaign plays with. The engine draws scorers, assists and penalty takers by
// walking the XI in its order, and they feed the form of the players: with one seed, two players of a
// position in the other order can still end in another score. So the XI follows the slots of the seed.
function lineupInSigningOrder(xi: XIEntry[], ops: readonly DailyTraceDraftOp[]): XIEntry[] {
  const signedAt = new Map(opsWithFinalSlots(ops).flatMap((operation, index): [number, number][] => (
    operation[0] === 'p' ? [[operation[2], index]] : []
  )))
  return orderWithinPositions(xi, (_, slot) => signedAt.get(slot) ?? ops.length)
}

// Whether the slots of a draft already are the ones `lineupInSigningOrder` gives.
function endsInSigningOrder(ops: readonly DailyTraceDraftOp[], formationId: string): boolean {
  return JSON.stringify(opsWithFinalSlots(ops)) === JSON.stringify(opsWithCanonicalSlots(ops, formationId))
}

/** The line-up the World Cup matches of a Daily season play with, by the rule of the club's XI. */
export function dailyWorldCupLineup(xi: XIEntry[], trace: DailyChallengeTrace): XIEntry[] {
  return Array.isArray(trace.w) ? lineupInSigningOrder(xi, trace.w) : xi
}

/**
 * The key of the builds up to 841decc0, which read the slot each player was signed into. Only the
 * verifier uses it, with the XI in the order of its slots, as those builds played it. It can go once no
 * such build is in use and no run started on one can still arrive.
 */
export function dailyTraceEntrySlotSeedKey(trace: DailyChallengeTrace): string {
  return traceSeedKey(trace, trace.d.filter((operation) => operation[0] !== 's'))
}

export function newMatchRng(): Rng {
  return mulberry32(randomSeed())
}

function dailyMatchSeed(cfg: ReplayGameConfig, seedKey: string): number {
  return avalanche((cfg.seed ?? 0) ^ hashString(seedKey) ^ 0x3800)
}

/** The campaign of a run as a build up to 841decc0 plays it. */
export function entrySlotLiveRng(cfg: ReplayGameConfig, trace: DailyChallengeTrace): Rng {
  return mulberry32(dailyMatchSeed(cfg, dailyTraceEntrySlotSeedKey(trace)))
}

function dailyLiveRng(cfg: ReplayGameConfig, trace?: DailyChallengeTrace | null): Rng {
  if (cfg.daily && trace && cfg.seed !== undefined) return mulberry32(dailyMatchSeed(cfg, dailyTraceSeedKey(trace)))
  return newMatchRng()
}

export function drawRngForConfig(cfg: ReplayGameConfig, currentRng?: Rng | null): Rng {
  return cfg.seed !== undefined
    ? mulberry32(dailyDrawSeed(cfg.seed))
    : (currentRng ?? newMatchRng())
}

// Revision C's Stars field (its own rule; A and B keep the one above): the German history puts a
// dozen Bayern editions at the top of the pool, so taking the strongest quarter as it comes gives a
// field of one or two clubs. The same strong half (pots 4 and 3, in the order they were shuffled)
// is walked twice: first one edition per club, then the other editions, in that order.
function bundesligaHistoryStarsField(pots: Squad[][], need: number): Squad[] {
  const strong = [...pots[3], ...pots[2]]
  const clubs = new Set<string>()
  const first: Squad[] = []
  const rest: Squad[] = []
  for (const squad of strong) {
    if (clubs.has(squad.club)) rest.push(squad)
    else {
      clubs.add(squad.club)
      first.push(squad)
    }
  }
  return [...first, ...rest].slice(0, need)
}

export function buildSeasonFromConfig(
  cfg: ReplayGameConfig,
  team: TeamInfo,
  draftedXI: XIEntry[],
  drawRng: Rng,
  dailyTrace: DailyChallengeTrace | null | undefined,
  pools: ReplayPoolSource,
): SeasonBuildResult {
  const xi = cfg.daily && dailyTrace && !cfg.manager ? lineupInSigningOrder(draftedXI, dailyTrace.d) : draftedXI
  const catalogRevision = usesPositionCatalog(cfg.catalogRevision, pools.engineVersion ?? cfg.engineVersion) ? cfg.catalogRevision : undefined
  const teamCount = teamsForConfig(cfg)
  const need = teamCount - 1
  const isCdB = cfg.mode === 'copadobrasil'
  const isFACup = cfg.mode === 'facup'
  const isWC = cfg.mode === 'worldcup'
  const isEuro = cfg.mode === 'euro'
  const isLib = cfg.mode === 'libertadores' || cfg.mode === 'sudamericana'
  const isChampions = cfg.mode === 'champions'

  if (cfg.mode === 'season') {
    const opponents = buildSeasonOpponents(cfg, drawRng, pools, catalogRevision)
    return {
      season: createSeason(cfg.mode, cfg.league, team, xi, opponents, drawRng),
      liveRng: cfg.seed !== undefined ? dailyLiveRng(cfg, dailyTrace) : undefined,
    }
  }

  const pool = draftPoolForConfig(cfg, pools)
  const pots = splitPots(pool).map((pot) => shuffle(pot, drawRng))
  const cupElite = 24
  let chosen: Squad[] = []

  // A regular phase + knockout plays the exact field of its format (createSeason refuses any other
  // size). Stars draws the opponents from the two strongest quarters of the pool; when a league with
  // such a format has fewer squads there than the field needs, its Stars campaign draws the
  // opponents as the full pool does.
  const starsField = cfg.stars && !(
    cfg.mode === 'knockout2002' && leagueProfile(cfg.league).regularPhase !== undefined && pots[3].length + pots[2].length < need
  )

  if (isWC || isEuro || isLib || isChampions) {
    chosen = spreadPick([...pots[3], ...pots[2], ...pots[1], ...pots[0]], need)
  } else if (starsField && cfg.league === 'bundesliga' && usesBundesligaHistoryCatalog(catalogRevision, pools.engineVersion ?? cfg.engineVersion)) {
    chosen = bundesligaHistoryStarsField(pots, need)
  } else if (starsField) {
    chosen = pots[3].slice(0, need)
    if (chosen.length < need) chosen = [...chosen, ...pots[2].slice(0, need - chosen.length)]
  } else if (isFACup) {
    const giants = pots[3].slice(0, 48)
    const lower = [...pots[0], ...pots[1], ...pots[2]].slice(0, need - giants.length)
    chosen = [...lower, ...giants]
  } else if (isCdB) {
    const elite = pots[3].slice(0, cupElite)
    const earlyNeed = need - elite.length
    const strong = Math.round(earlyNeed * 0.23)
    const mid = Math.round(earlyNeed * 0.36)
    const early = [
      ...pots[0].slice(0, earlyNeed - strong - mid),
      ...pots[1].slice(0, mid),
      ...pots[2].slice(0, strong),
    ]
    chosen = [...early, ...elite]
  } else {
    const weights = [1, 2, 4, 5]
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
    const wanted = weights.map((weight) => Math.round(need * weight / totalWeight))
    for (let potIndex = 0; potIndex < 4; potIndex++) {
      for (let index = 0; index < wanted[potIndex] && pots[potIndex].length; index++) {
        chosen.push(pots[potIndex].shift()!)
      }
    }
    for (let potIndex = 3; potIndex >= 0 && chosen.length < need; potIndex--) {
      while (pots[potIndex].length && chosen.length < need) chosen.push(pots[potIndex].shift()!)
    }
  }

  const opponents = chosen.slice(0, need)
    .map((squad) => squadOpponent(squad, catalogRevision))
  return {
    season: createSeason(cfg.mode, cfg.league, team, xi, opponents, drawRng),
    liveRng: cfg.seed !== undefined ? dailyLiveRng(cfg, dailyTrace) : undefined,
  }
}

export function startWorldCupDraftFromConfig(
  cfg: ReplayGameConfig,
  currentRng: Rng | null | undefined,
  pools: ReplayPoolSource,
): DraftState {
  const formation = FORMATIONS.find((item) => item.id === cfg.formationId)!
  const { total, adGated } = rerollBudget(cfg.encyclopedia, !!cfg.paid)
  return startDraft(
    pools.pool('wc2026', false),
    formation,
    currentRng ?? newMatchRng(),
    total,
    cfg.stars,
    potPicksFor('worldcup'),
    adGated,
    pools.engineVersion ?? cfg.engineVersion,
    cfg.catalogRevision,
  )
}

function dailyChallengeDateIso(dayIndex: number): string {
  return new Date(dayIndex * DAY_MS + ROLLOVER_MS).toISOString().slice(0, 10)
}

function isDailyGroup(value: string): value is DailyGroup {
  return ['br', 'en', 'wc', 'lib', 'ch', 'euro', 'season', 'sbr', 'sen'].includes(value)
}

export function validateDailyChallengeIdentity(
  row: {
    challenge_date: string
    challenge_key: string
    pool: string
    daily_number: number
    league: string
    mode: string
  },
  authoritative?: AuthoritativeDailyChallenge | null,
): boolean {
  if (!isDailyGroup(row.pool) || !Number.isSafeInteger(row.daily_number) || row.daily_number < 1) return false
  const dayIndex = challengeDayFromNumber(row.daily_number)
  const isExtraSlot = row.challenge_key === `${row.challenge_date}:${row.pool}:x`
  const expected = authoritative ?? (
    isExtraSlot ? dailyExtraChallengeFor(dayIndex) : dailyChallengeFor(row.pool, dayIndex)
  )
  return expected !== null && dailyChallengeDateIso(dayIndex) === row.challenge_date &&
    expected.group === row.pool &&
    expected.league === row.league &&
    expected.mode === row.mode
}

function normalizeTrace(value: unknown): DailyChallengeTrace | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const ops = sanitizeDraftTraceOps(row.d)
  if (row.v !== 1 || typeof row.f !== 'string' || typeof row.s !== 'string' || !ops) return null
  const trace: DailyChallengeTrace = {
    v: 1,
    f: row.f,
    s: row.s as PlayStyle,
    d: ops,
  }
  if (Number.isInteger(row.a) && Number(row.a) > 0) trace.a = Number(row.a)
  if (row.e === 1 || row.e === true) trace.e = 1
  else if (row.e !== undefined) return null
  if (row.u === 'A' || row.u === 'B') trace.u = row.u
  else if (row.u !== undefined) return null
  if (row.q !== undefined) return null
  if (row.w === 'decline') trace.w = 'decline'
  else if (row.w !== undefined) {
    const worldCupOps = sanitizeDraftTraceOps(row.w)
    if (!worldCupOps) return null
    trace.w = worldCupOps
  }
  return trace
}

// Counted from the credits the replay spent, not from the `r` ops: a tap with no other club left in
// the pot changes nothing and costs nothing, but clients before the fix wrote it to the trace.
function needsMemberRerolls(draft: DraftState, encyclopedia: boolean): boolean {
  return draft.rerollsTotal - draft.rerolls > rerollBudget(encyclopedia, false).total
}

function duelSideFromDraftOps(ops: DailyTraceDraftOp[]): DailyDuelSide | undefined {
  const firstPick = ops.find((operation) => operation[0] === 'p')
  if (!firstPick || firstPick[0] !== 'p') return undefined
  if (firstPick[1] === 0) return 'A'
  if (firstPick[1] === 1) return 'B'
  return undefined
}

// The `r` ops of one draft that may draw no squad (the pot has no other club). They cost no credit,
// but they stay in the seed of the matches (dailyTraceSeedKey) for the runs of the clients that wrote
// them, so without a ceiling one eleven could try a new campaign with every extra tap. 4 is the
// largest re-roll budget: those clients never had more than 4 `r` ops accepted, of either kind.
export const DAILY_NO_EFFECT_REROLLS_MAX = 4

function applyDailyDraftTraceOps(
  draft: DraftState,
  ops: DailyTraceDraftOp[],
  label: string,
): { ok: true; draft: DraftState } | { ok: false; reason: string } {
  let state = draft
  let noEffectRerolls = 0
  if (ops.length > 80) return { ok: false, reason: `${label}:too-many-ops` }
  for (const operation of ops) {
    if (operation[0] === 'r') {
      if (isDraftDone(state)) return { ok: false, reason: `${label}:reroll-after-complete` }
      // The draft has no credit until the Duel choice, so no screen ever offered this re-roll.
      if (state.dailyDuel && !state.dailyDuel.selected) return { ok: false, reason: `${label}:reroll-before-duel` }
      if (state.rerolls <= 0) return { ok: false, reason: `${label}:reroll-budget` }
      const rerolled = reroll(state)
      if (rerolled === state && ++noEffectRerolls > DAILY_NO_EFFECT_REROLLS_MAX) {
        return { ok: false, reason: `${label}:no-effect-rerolls` }
      }
      state = rerolled
      continue
    }
    if (operation[0] === 's') {
      // Same rule as replayDraftTraceOps (src/multiplayerDraft.ts): the move the screen offers, and
      // none while the Duel waits for its choice.
      const moved = swapDraftSlots(state, operation[1], operation[2])
      if (moved === state) return { ok: false, reason: `${label}:illegal-swap` }
      state = moved
      continue
    }
    if (isDraftDone(state)) return { ok: false, reason: `${label}:pick-after-complete` }
    const player = state.current.players[operation[1]]
    if (!player) return { ok: false, reason: `${label}:player-index` }
    const slotIndex = operation[2]
    if (!eligibleSlotsFor(player, state).includes(slotIndex)) {
      return { ok: false, reason: `${label}:illegal-pick` }
    }
    state = pickPlayer(state, player, slotIndex)
  }
  if (!isDraftDone(state)) return { ok: false, reason: `${label}:incomplete` }
  return { ok: true, draft: state }
}

function scoreForReplayMatch(match: UserMatch): [number, number] {
  return match.home
    ? [match.score.homeGoals, match.score.awayGoals]
    : [match.score.awayGoals, match.score.homeGoals]
}

function terminalSeason(season: SeasonState): boolean {
  return season.phase === 'champion' || season.phase === 'eliminated' || season.phase === 'failed'
}

function groupReplayMode(season: SeasonState): boolean {
  return season.mode === 'worldcup' || season.mode === 'euro' || season.mode === 'libertadores' || season.mode === 'sudamericana'
}

function seasonReplayMode(season: SeasonState): boolean {
  return season.mode === 'season' || season.mode === 'champions'
}

function needsReplayWorldCupDraft(season: SeasonState): boolean {
  const fixture = season.mode === 'season' && season.phase === 'league'
    ? season.seasonSchedule?.[season.round]
    : undefined
  return !!fixture &&
    seasonFixtureCompetition(fixture.label, season.league) === 'worldCup' &&
    !season.worldCupDraftDone
}

const MEMBERSHIP_UNCONFIRMED = { ok: false, reason: 'membership-unconfirmed', indeterminate: true } as const

function applyReplayWorldCupChoice(
  cfg: ReplayGameConfig,
  season: SeasonState,
  rng: Rng,
  trace: DailyChallengeTrace,
  pools: ReplayPoolSource,
  paidEntitled: boolean,
  callUpAsDrafted: boolean,
): { ok: true } | { ok: false; reason: string; indeterminate?: boolean } {
  if (trace.w === 'decline') {
    declineSeasonWorldCup(season)
    return { ok: true }
  }
  if (!Array.isArray(trace.w)) {
    return { ok: false, reason: 'worldcup-trace-missing', indeterminate: true }
  }
  const draft = startWorldCupDraftFromConfig(cfg, rng, pools)
  const applied = applyDailyDraftTraceOps(draft, trace.w, 'worldCup')
  if (!applied.ok) return applied
  if (!paidEntitled && needsMemberRerolls(applied.draft, cfg.encyclopedia)) return MEMBERSHIP_UNCONFIRMED
  const draftedXI = xiFromDraft(applied.draft)
  const xi = callUpAsDrafted ? draftedXI : dailyWorldCupLineup(draftedXI, trace)
  season.worldCupXI = xi
  season.worldCupTeam = {
    ...season.teams[season.userIndex],
    name: cfg.teamName,
    shortName: season.teams[season.userIndex].shortName,
    colors: { primary: '#009c3b', secondary: '#ffdf00' },
    ratings: ratingsFromXI(xi),
    mods: combineMods(STYLE_MODS[cfg.style], formationMods(applied.draft.formation)),
  }
  season.worldCupDraftDone = true
  return { ok: true }
}

function scoreFromSeason(season: SeasonState): DailyReplayScore {
  const record = userRecord(season)
  const goals = season.history.reduce(
    (totals, match) => {
      const [forGoals, againstGoals] = scoreForReplayMatch(match)
      return { for: totals.for + forGoals, against: totals.against + againstGoals }
    },
    { for: 0, against: 0 },
  )
  const table = sortTable(season.table)
  const userTableRow = season.table[season.userIndex]
  const hasLeagueTable = !!userTableRow && userTableRow.w + userTableRow.d + userTableRow.l > 0
  const finalPosition = hasLeagueTable
    ? table.findIndex((row) => row.team === season.userIndex) + 1
    : null
  const trophies = season.mode === 'season' ? seasonTrophyCount(season) : 0
  const wonTitle = season.mode === 'season'
    ? season.phase === 'champion' || trophies > 0
    : season.phase === 'champion'
  return {
    points: record.w * 3 + record.d,
    wins: record.w,
    draws: record.d,
    losses: record.l,
    goalDifference: goals.for - goals.against,
    finalPosition,
    wonTitle,
    isPerfect: wonTitle && record.l === 0 && record.d === 0,
  }
}

function sameReplayScore(row: DailyReplayScoreRow, score: DailyReplayScore): string | null {
  if (row.points !== score.points) return 'points'
  if (row.wins !== score.wins) return 'wins'
  if (row.draws !== score.draws) return 'draws'
  if (row.losses !== score.losses) return 'losses'
  if (row.goalDifference !== score.goalDifference) return 'goal_difference'
  if (row.finalPosition !== score.finalPosition) return 'final_position'
  if (row.wonTitle !== score.wonTitle) return 'won_title'
  if (row.isPerfect !== score.isPerfect) return 'is_perfect'
  return null
}

// Which build played each part of a campaign. A build up to 841decc0 seeds the matches with the entry
// slots and plays both line-ups as drafted. A run it saved before the call-up and this one resumed has
// its club and its seed, and the call-up of this one.
interface DailyCampaignRules {
  entrySlots: boolean
  callUpAsDrafted: boolean
}

function olderCampaigns(trace: DailyChallengeTrace): DailyCampaignRules[] {
  const sameClub = dailyTraceEntrySlotSeedKey(trace) === dailyTraceSeedKey(trace) && endsInSigningOrder(trace.d, trace.f)
  const sameCallUp = !Array.isArray(trace.w) || endsInSigningOrder(trace.w, trace.f)
  if (sameClub && sameCallUp) return []
  const older = { entrySlots: true, callUpAsDrafted: true }
  return sameClub || sameCallUp ? [older] : [older, { entrySlots: true, callUpAsDrafted: false }]
}

function replayDailyChallengeScore(
  row: DailyReplayScoreRow,
  trace: DailyChallengeTrace,
  pools: ReplayPoolSource,
  paidEntitled: boolean,
  authoritative: AuthoritativeDailyChallenge | null | undefined,
  { entrySlots, callUpAsDrafted }: DailyCampaignRules,
): { ok: true; score: DailyReplayScore } | { ok: false; reason: string; indeterminate?: boolean } {
  const dayIndex = challengeDayFromNumber(row.daily_number)
  const isExtraSlot = row.challenge_key === `${row.challenge_date}:${row.pool}:x`
  const expected = authoritative ?? (
    isExtraSlot ? dailyExtraChallengeFor(dayIndex) : dailyChallengeFor(row.pool, dayIndex)
  )
  if (!expected) return { ok: false, reason: 'challenge-slot' }
  const isDailyDuel = isExtraSlot || dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX
  if (dailyChallengeDateIso(dayIndex) !== row.challenge_date) {
    return { ok: false, reason: 'challenge-date' }
  }
  if (isDailyDuel && row.pool !== expected.group) return { ok: false, reason: 'challenge-pool' }
  if (expected.league !== row.league || expected.mode !== row.mode) {
    return { ok: false, reason: 'challenge-config' }
  }
  if (trace.f !== expected.formationId || trace.s !== expected.style) {
    return { ok: false, reason: 'trace-config' }
  }
  if (expected.encyclopedia !== null && (trace.e === 1) !== expected.encyclopedia) {
    return { ok: false, reason: 'encyclopedia-config' }
  }

  const cfg: ReplayGameConfig = {
    league: expected.league,
    mode: expected.mode,
    formationId: expected.formationId,
    style: expected.style,
    teamName: 'Replay',
    encyclopedia: trace.e === 1,
    manager: false,
    stars: expected.stars,
    paid: true,
    seed: expected.seed,
    daily: expected.number,
    dailyAttempt: trace.a,
    ...(isExtraSlot ? { dailySlot: 'x' as const } : {}),
  }
  const formation = FORMATIONS.find((item) => item.id === cfg.formationId)
  if (!formation) return { ok: false, reason: 'formation' }
  const pool = draftPoolForConfig(cfg, pools)
  const rerolls = rerollBudget(cfg.encyclopedia, true).total
  const draft = isDailyDuel
    ? startDailyDuelDraft(
        pool,
        formation,
        mulberry32(expected.seed),
        isExtraSlot ? resolveDailyExtraDuel(dayIndex, pool) : resolveDailyDuel(dayIndex, pool),
        rerolls,
        expected.stars,
        potPicksFor(cfg.mode),
        0,
        pools.engineVersion,
      )
    : startDraft(
        pool,
        formation,
        mulberry32(expected.seed),
        rerolls,
        expected.stars,
        potPicksFor(cfg.mode),
        0,
        pools.engineVersion,
      )
  const applied = applyDailyDraftTraceOps(draft, trace.d, 'draft')
  if (!applied.ok) return applied
  if (!paidEntitled && needsMemberRerolls(applied.draft, cfg.encyclopedia)) return MEMBERSHIP_UNCONFIRMED
  const xi = xiFromDraft(applied.draft)
  const team = buildUserTeam(cfg, xi)
  const { season } = buildSeasonFromConfig(
    cfg,
    team,
    xi,
    drawRngForConfig(cfg),
    entrySlots ? null : trace,
    pools,
  )
  const matchRng = entrySlots ? entrySlotLiveRng(cfg, trace) : dailyLiveRng(cfg, trace)

  let guard = 0
  while (!terminalSeason(season) && guard++ < 240) {
    if (needsReplayWorldCupDraft(season)) {
      const callup = applyReplayWorldCupChoice(cfg, season, matchRng, trace, pools, paidEntitled, callUpAsDrafted)
      if (!callup.ok) return callup
      continue
    }
    if (season.phase === 'league') {
      if (seasonReplayMode(season)) playSeasonRound(season, matchRng)
      else if (groupReplayMode(season)) playGroupRound(season, matchRng)
      else playLeagueRound(season, matchRng)
      continue
    }
    if (season.phase === 'playoffs') {
      playPlayoffLeg(season, matchRng)
      continue
    }
    break
  }
  if (!terminalSeason(season)) return { ok: false, reason: 'replay-guard', indeterminate: true }
  if (
    season.mode === 'season' &&
    season.phase === 'champion' &&
    seasonTrophyCount(season) < requiredSeasonTrophies(season)
  ) {
    return { ok: false, reason: 'season-trophy-count', indeterminate: true }
  }
  return { ok: true, score: scoreFromSeason(season) }
}

export async function verifyDailyChallengeReplay(
  row: DailyReplayScoreRow,
  rawTrace: unknown,
  options: { paidEntitled: boolean; authoritativeChallenge?: AuthoritativeDailyChallenge | null },
  pools: ReplayPoolSource,
): Promise<DailyReplayVerification> {
  if (!isDailyGroup(row.pool)) return { status: 'mismatch', reason: 'pool' }
  const trace = normalizeTrace(rawTrace)
  if (!trace) return { status: 'indeterminate', reason: 'trace-shape' }
  const dayIndex = challengeDayFromNumber(row.daily_number)
  const isDailyDuel = row.challenge_key === `${row.challenge_date}:${row.pool}:x` ||
    dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX
  if (isDailyDuel) {
    if (!trace.u) return { status: 'mismatch', reason: 'duel-choice-missing' }
    if (row.duelSide !== trace.u) return { status: 'mismatch', reason: 'duel-choice-row' }
    if (duelSideFromDraftOps(trace.d) !== trace.u) {
      return { status: 'mismatch', reason: 'duel-choice' }
    }
  } else if (trace.u) {
    return { status: 'mismatch', reason: 'duel-choice-not-allowed' }
  } else if (row.duelSide != null) {
    return { status: 'mismatch', reason: 'duel-choice-row-not-allowed' }
  }
  if (trace.e === 1 && row.daily_number < DAILY_ENCYCLOPEDIA_FROM) {
    return { status: 'mismatch', reason: 'encyclopedia-not-allowed' }
  }
  if ((trace.a ?? 1) > 2) return { status: 'mismatch', reason: 'attempt-budget' }
  if ((trace.a ?? 1) > 1 && !options.paidEntitled) {
    return { status: 'indeterminate', reason: 'membership-unconfirmed' }
  }

  const verification = verifyCampaign(row, trace, options, pools, { entrySlots: false, callUpAsDrafted: false })
  if (verification.status === 'match') return verification
  // An older build may have played the run, with moves or without, or this one on a campaign it resumed
  // from an older build's save, which no declared fingerprint tells. It is refused only when every
  // campaign it can have contradicts its score.
  const older = olderCampaigns(trace).map((rules) => verifyCampaign(row, trace, options, pools, rules))
  return older.find(({ status }) => status === 'match') ??
    older.find(({ status }) => status === 'indeterminate') ??
    verification
}

function verifyCampaign(
  row: DailyReplayScoreRow,
  trace: DailyChallengeTrace,
  options: { paidEntitled: boolean; authoritativeChallenge?: AuthoritativeDailyChallenge | null },
  pools: ReplayPoolSource,
  rules: DailyCampaignRules,
): DailyReplayVerification {
  try {
    const replay = replayDailyChallengeScore(
      row,
      trace,
      pools,
      options.paidEntitled,
      options.authoritativeChallenge,
      rules,
    )
    if (!replay.ok) {
      return replay.indeterminate
        ? { status: 'indeterminate', reason: replay.reason }
        : { status: 'mismatch', reason: replay.reason }
    }
    const mismatch = sameReplayScore(row, replay.score)
    if (mismatch) return { status: 'mismatch', reason: `score:${mismatch}`, score: replay.score }
    return { status: 'match', score: replay.score }
  } catch (error) {
    if (error instanceof MissingReplayPool) {
      return { status: 'indeterminate', reason: error.message }
    }
    const message = error instanceof Error ? error.message : String(error)
    return { status: 'indeterminate', reason: `exception:${message}` }
  }
}
