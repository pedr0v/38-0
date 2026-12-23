import { readFileSync } from 'node:fs'
import { DAILY_DUEL_CALENDAR } from '../src/data/dailyDuelCalendar'
import type { Squad } from '../src/data/types'
import { describe, expect, it } from 'vitest'
import {
  challengeDayFromNumber,
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  DAILY_DUEL_EXTRA_FIRST_DAY_INDEX,
  DAILY_ENCYCLOPEDIA_FROM,
  DAILY_MODIFIER_FIRST_DAY_INDEX,
  dailyChallengeFor,
  dailyExtraChallengeFor,
  resolveDailyExtraDuel,
  resolveDailyDuel,
  type DailyChallenge,
} from '../src/engine/daily'
import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { FORMATIONS } from '../src/engine/formations'
import {
  eligibleSlotsFor,
  isDraftDone,
  pickPlayer,
  potPicksFor,
  reroll,
  rerollBudget,
  startDraft,
  startDailyDuelDraft,
  type DraftState,
} from '../src/engine/draft'
import { mulberry32, type Rng } from '../src/engine/rng'
import {
  DAILY_NO_EFFECT_REROLLS_MAX,
  MissingReplayPool,
  REPLAY_POOL_CONFIGS,
  dailyTraceEntrySlotSeedKey,
  dailyTraceSeedKey,
  dailyWorldCupLineup,
  replayPoolKey,
  requiredPoolsForGroup,
  verifyDailyChallengeReplay as verifyDailyChallengeReplayFromPools,
  buildUserTeam,
  xiFromDraft,
  type DailyReplayScore,
  type DailyReplayScoreRow,
  type ReplayPoolGroup,
  type ReplayPoolSource,
} from '../src/engine/dailyReplay'
import {
  declineSeasonWorldCup,
  playPlayoffLeg,
  playLeagueRound,
  playGroupRound,
  playSeasonRound,
  seasonFixtureCompetition,
  type SeasonState,
} from '../src/engine/season'
import { combineMods, formationMods, isCupMode, STYLE_MODS } from '../src/engine/sim'
import { ratingsFromXI } from '../src/engine/team'
import { getChampionsPool, getPool, loadChampionsPool, loadPool } from '../src/data/squads'
import {
  buildSeasonFlow,
  startWorldCupDraftFlow,
} from '../src/gameFlow'
import type { GameConfig } from '../src/screens/Home'
import {
  appendDailyTracePick,
  appendDailyTraceReroll,
  appendDailyTraceSwap,
  createDailyChallengeTrace,
  dailyTraceAllowsSwap,
  markDailyTraceDuelChoicePending,
  markDailyTraceWorldCupDeclined,
  type DailyChallengeTrace,
} from '../src/dailyLeaderboard'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { DRAFT_TRACE_SWAPS_MAX } from '../src/draftTraceSwaps'
import { draftSwapTargets, swapDraftSlots } from '../src/engine/draftSwap'
import { replayDraftTraceOps } from '../src/multiplayerDraft'
import { buildEntrySlotSeason, entrySlotScoreOf, playCampaign, playDaily, seasonClientScore, signedIntoOtherSlots } from './dailyRun'
import { offeredMoves, playDraftWithSwaps, type DraftRunOp, type DraftSwapRun } from './draftSwapRun'
import { genericCompetitionText } from '../src/competitionBranding'
import { registerDisplayTextTransform } from '../src/i18n'
import {
  validateDailyChallengeIdentity as validateServerDailyChallengeIdentity,
  verifyDailyChallengeReplay as verifyServerDailyChallengeReplay,
  type ReplayPoolData,
} from '../supabase/functions/_shared/engineBundle.entry'

const DAY_MS = 24 * 3_600_000
const ROLLOVER_MS = 3 * 3_600_000

const clientReplayPools: ReplayPoolSource = {
  pool(league, isCup) {
    const pool = getPool(league, isCup, ENGINE_VERSION)
    if (pool.length === 0) throw new MissingReplayPool(replayPoolKey(league, isCup))
    return pool
  },
}

function verifyDailyChallengeReplay(
  row: DailyReplayScoreRow,
  rawTrace: unknown,
  options: { paidEntitled: boolean },
) {
  return verifyDailyChallengeReplayFromPools(row, rawTrace, options, clientReplayPools)
}

function challengeDateIso(dayIndex: number): string {
  return new Date(dayIndex * DAY_MS + ROLLOVER_MS).toISOString().slice(0, 10)
}

// The replay pool group of a Daily group; a group with no replay pool fails here instead of in the lookup.
function replayPoolGroup(group: string): ReplayPoolGroup {
  if (!Object.hasOwn(REPLAY_POOL_CONFIGS, group)) throw new Error(`no replay pool for group ${group}`)
  return group as ReplayPoolGroup
}

async function loadChallengePool(challenge: DailyChallenge) {
  if (challenge.league === 'champions') {
    await loadChampionsPool(ENGINE_VERSION)
    return getChampionsPool(ENGINE_VERSION)
  }
  // Season drafts from the league BASE pool even though isCupMode('season') is true — the cup
  // pool only supplies mid-season domestic-cup opponents (see getDraftPoolForConfig in gameFlow).
  const isCup = challenge.mode === 'season' ? false : isCupMode(challenge.mode)
  await loadPool(challenge.league, isCup, ENGINE_VERSION)
  return getPool(challenge.league, isCup, ENGINE_VERSION)
}

// The exact pool groups that scripts/build-engine-bundle.mjs ships in season.json.
async function seasonServerPools(): Promise<ReplayPoolData> {
  await Promise.all([
    loadPool('brasileirao', false, ENGINE_VERSION),
    loadPool('brasileirao', true, ENGINE_VERSION),
    loadPool('english', false, ENGINE_VERSION),
    loadPool('english', true, ENGINE_VERSION),
    loadPool('libertadores', false, ENGINE_VERSION),
    loadPool('wc2026', false, ENGINE_VERSION),
    loadChampionsPool(ENGINE_VERSION),
  ])
  return {
    engineVersion: ENGINE_VERSION,
    pool: 'season',
    pools: {
      'brasileirao:base': getPool('brasileirao', false, ENGINE_VERSION),
      'brasileirao:cup': getPool('brasileirao', true, ENGINE_VERSION),
      'english:base': getPool('english', false, ENGINE_VERSION),
      'english:cup': getPool('english', true, ENGINE_VERSION),
      'champions:base': getChampionsPool(ENGINE_VERSION),
      'libertadores:base': getPool('libertadores', false, ENGINE_VERSION),
      'wc2026:base': getPool('wc2026', false, ENGINE_VERSION),
    },
  }
}

async function captureGreedyTrace(
  challenge: DailyChallenge,
  options: { encyclopedia?: boolean; rerolls?: number; dailySlot?: 'x' } = {},
): Promise<DailyChallengeTrace> {
  const pool = await loadChallengePool(challenge)
  const formation = FORMATIONS.find((f) => f.id === challenge.formationId)!
  const encyclopedia = options.encyclopedia ?? challenge.encyclopedia ?? false
  const budget = rerollBudget(encyclopedia, false).total
  const isDailyDuel = options.dailySlot === 'x' || challenge.dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX
  let draft = isDailyDuel
    ? startDailyDuelDraft(
        pool,
        formation,
        mulberry32(challenge.seed),
        options.dailySlot === 'x'
          ? resolveDailyExtraDuel(challenge.dayIndex, pool)
          : resolveDailyDuel(challenge.dayIndex, pool),
        budget,
        challenge.stars,
        potPicksFor(challenge.mode),
        0,
      )
    : startDraft(pool, formation, mulberry32(challenge.seed), budget, challenge.stars, potPicksFor(challenge.mode), 0)
  let trace = createDailyChallengeTrace({
    formationId: challenge.formationId,
    style: challenge.style,
    attempt: 1,
    encyclopedia,
  })
  if (isDailyDuel) markDailyTraceDuelChoicePending(trace)
  for (let i = 0; i < (options.rerolls ?? 0); i++) {
    expect(draft.rerolls).toBeGreaterThan(0)
    trace = appendDailyTraceReroll(trace)
    draft = reroll(draft)
  }
  let guard = 0
  while (!isDraftDone(draft) && guard++ < 40) {
    const candidates = draft.current.players
      .map((player, index) => ({ player, index, slots: eligibleSlotsFor(player, draft) }))
      .filter((candidate) => candidate.slots.length > 0)
      .sort((a, b) => b.player.overall - a.player.overall)
    expect(candidates.length).toBeGreaterThan(0)
    const chosen = candidates[0]
    const slotIndex = chosen.slots[0]
    trace = appendDailyTracePick(trace, chosen.index, slotIndex)
    draft = pickPlayer(draft, chosen.player, slotIndex)
  }
  expect(isDraftDone(draft)).toBe(true)
  return trace
}

function playGreedyDraft(
  draft: DraftState,
  rerolls: number,
  record: (op: ['r'] | ['p', number, number]) => void,
  lastSlotOfPosition = false,
): DraftState {
  let state = draft
  for (let i = 0; i < rerolls; i++) {
    expect(state.rerolls).toBeGreaterThan(0)
    record(['r'])
    state = reroll(state)
  }
  let guard = 0
  while (!isDraftDone(state) && guard++ < 40) {
    const candidates = state.current.players
      .map((player, index) => ({ player, index, slots: eligibleSlotsFor(player, state) }))
      .filter((candidate) => candidate.slots.length > 0)
      .sort((a, b) => b.player.overall - a.player.overall)
    expect(candidates.length).toBeGreaterThan(0)
    const chosen = candidates[0]
    const { slots } = state.formation
    const same = chosen.slots.filter((slot) => slots[slot].pos === slots[chosen.slots[0]].pos)
    const slot = lastSlotOfPosition ? same[same.length - 1] : same[0]
    record(['p', chosen.index, slot])
    state = pickPlayer(state, chosen.player, slot)
  }
  expect(isDraftDone(state)).toBe(true)
  return state
}

function needsWorldCupDraft(s: SeasonState): boolean {
  const f = s.phase === 'league' ? s.seasonSchedule?.[s.round] : undefined
  return !!f && seasonFixtureCompetition(f.label, s.league) === 'worldCup' && !s.worldCupDraftDone
}

interface SeasonRunOptions {
  encyclopedia: boolean
  paid: boolean
  mainRerolls: number
  attempt: number
  worldCup: 'decline' | { rerolls: number }
  /** Both drafts are played by a player who moves his signings around, drawn by this seed. */
  moveSeed?: number
  /** Without moves: each signing of the first draft takes the last open slot of its position, not the first. */
  lastSlotOfPosition?: boolean
  /** The campaign of a build up to 841decc0 (dailyTraceEntrySlotSeedKey), its call-up as drafted. */
  entrySlotSeed?: boolean
  /** The save of an older build, resumed by this one before the call-up: this build completes the call-up. */
  resumedBeforeCallUp?: boolean
  /** After the call-up's last signing, the first two of its players who share a position change places. */
  exchangeInCallUp?: boolean
}

// One step of a draft, written to the Daily trace with the helpers the screens call.
function traceStep(trace: DailyChallengeTrace, op: DraftRunOp, stage: 'draft' | 'worldCup' = 'draft'): DailyChallengeTrace {
  if (op[0] === 'r') return appendDailyTraceReroll(trace, stage)
  if (op[0] === 'p') return appendDailyTracePick(trace, op[1], op[2], stage)
  return appendDailyTraceSwap(trace, op[1], op[2], stage)
}

// Plays a season Daily end to end EXACTLY like the real front-end does (startDraftFlow's engine
// calls, Season.tsx's kickOff via playSeasonRound, openWorldCupDraft/completeWorldCupDraft, the
// dailyLeaderboard trace helpers) — deliberately NOT via the gameFlow replay replica, so a client
// vs. server divergence in any of those steps fails this test instead of being masked.
async function playRealSeasonDaily(challenge: DailyChallenge, options: SeasonRunOptions) {
  const cfg: GameConfig = {
    league: challenge.league,
    mode: challenge.mode,
    formationId: challenge.formationId,
    style: challenge.style,
    teamName: 'MEU ESQUADRÃO',
    encyclopedia: options.encyclopedia,
    manager: false,
    stars: challenge.stars,
    paid: options.paid,
    seed: challenge.seed,
    daily: challenge.number,
    dailyAttempt: options.attempt,
  }
  const pool = await loadChallengePool(challenge)
  const formation = FORMATIONS.find((f) => f.id === cfg.formationId)!
  const budget = rerollBudget(cfg.encyclopedia, options.paid)
  let trace: DailyChallengeTrace = createDailyChallengeTrace({
    formationId: cfg.formationId,
    style: cfg.style,
    attempt: options.attempt,
    encyclopedia: options.encyclopedia || undefined,
  })
  const moves: DraftSwapRun[] = []
  const firstDraft = startDraft(pool, formation, mulberry32(cfg.seed!), budget.total, cfg.stars, potPicksFor(cfg.mode), budget.adGated)
  let draft: DraftState
  if (options.moveSeed === undefined) {
    draft = playGreedyDraft(firstDraft, options.mainRerolls, (op) => { trace = traceStep(trace, op, 'draft') }, options.lastSlotOfPosition)
  } else {
    moves.push(playDraftWithSwaps(firstDraft, {
      seed: options.moveSeed, rerolls: options.mainRerolls, record: (op) => { trace = traceStep(trace, op, 'draft') },
    }))
    draft = moves[0].draft
  }
  const xi = xiFromDraft(draft)
  const built = options.entrySlotSeed
    ? await buildEntrySlotSeason(cfg, xi, trace)
    : await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi, undefined, trace)
  const season = built.season
  const rng = built.liveRng!
  expect(rng).toBeTruthy()

  let guard = 0
  while (season.phase !== 'champion' && season.phase !== 'eliminated' && season.phase !== 'failed' && guard++ < 240) {
    if (needsWorldCupDraft(season)) {
      if (options.worldCup === 'decline') {
        trace = markDailyTraceWorldCupDeclined(trace)
        declineSeasonWorldCup(season)
      } else {
        const callUp = await startWorldCupDraftFlow(cfg, rng)
        let worldCupDraft: DraftState
        if (options.moveSeed === undefined) {
          worldCupDraft = playGreedyDraft(callUp, options.worldCup.rerolls, (op) => { trace = traceStep(trace, op, 'worldCup') })
        } else {
          moves.push(playDraftWithSwaps(callUp, {
            seed: options.moveSeed + 1, rerolls: options.worldCup.rerolls, record: (op) => { trace = traceStep(trace, op, 'worldCup') },
          }))
          worldCupDraft = moves[moves.length - 1].draft
        }
        if (options.exchangeInCallUp) {
          const { slots } = worldCupDraft.formation
          const [from, to] = offeredMoves(worldCupDraft).find(([a, b]) => slots[a].pos === slots[b].pos)!
          trace = traceStep(trace, ['s', from, to], 'worldCup')
          worldCupDraft = swapDraftSlots(worldCupDraft, from, to)
        }
        // completeWorldCupDraft in Season.tsx.
        const draftedXI = xiFromDraft(worldCupDraft)
        const worldCupXI = options.entrySlotSeed && !options.resumedBeforeCallUp ? draftedXI : dailyWorldCupLineup(draftedXI, trace)
        season.worldCupXI = worldCupXI
        season.worldCupTeam = {
          ...season.teams[season.userIndex],
          name: cfg.teamName,
          shortName: season.teams[season.userIndex].shortName,
          colors: { primary: '#009c3b', secondary: '#ffdf00' },
          ratings: ratingsFromXI(worldCupXI),
          mods: combineMods(STYLE_MODS[cfg.style], formationMods(worldCupDraft.formation)),
        }
        season.worldCupDraftDone = true
      }
      continue
    }
    if (season.phase === 'league') playSeasonRound(season, rng)
    else if (season.phase === 'playoffs') playPlayoffLeg(season, rng)
    else break
  }
  expect(['champion', 'eliminated', 'failed']).toContain(season.phase)
  return { trace, score: seasonClientScore(season), moves, season: { ...season, id: 0 } }
}

function rowFor(
  challenge: DailyChallenge,
  score: DailyReplayScore,
  duelSide?: DailyChallengeTrace['u'] | null,
  dailySlot?: 'x',
): DailyReplayScoreRow {
  const challengeDate = challengeDateIso(challenge.dayIndex)
  return {
    challenge_date: challengeDate,
    challenge_key: `${challengeDate}:${challenge.group}${dailySlot === 'x' ? ':x' : ''}`,
    pool: challenge.group,
    daily_number: challenge.number,
    league: challenge.league,
    mode: challenge.mode,
    duelSide,
    created_at: `${challengeDate}T12:00:00.000Z`,
    ...score,
  }
}

describe('daily replay verifier', () => {
  it('derives every replay pool manifest from the shared config rule', () => {
    const expected = {
      br: [['brasileirao', false], ['brasileirao', true]],
      en: [['english', false], ['english', true]],
      wc: [['selecoes', false], ['wc2026', false]],
      lib: [['libertadores', false]],
      ch: [['champions', false]],
      euro: [['euro', false]],
      season: [
        ['brasileirao', false],
        ['brasileirao', true],
        ['english', false],
        ['english', true],
        ['champions', false],
        ['libertadores', false],
        ['wc2026', false],
      ],
      'multi-brasileirao': [['brasileirao', false]],
      'multi-brasileirao_knockout': [['brasileirao', false]],
      'multi-copadobrasil': [['brasileirao', true]],
      'multi-brasileirao2026': [['brasileirao2026', false]],
      'multi-english': [['english', false]],
      'multi-selecoes': [['selecoes', false]],
      'multi-wc2026': [['wc2026', false]],
      'multi-champions': [['champions', false]],
      'multi-libertadores': [['libertadores', false]],
      'multi-euro': [['euro', false]],
      'multi-copaamerica': [['copaamerica', false]],
      'multi-clubworldcup': [['clubworldcup', false]],
      'multi-bundesliga': [['bundesliga', false]],
      'multi-seriea': [['seriea', false]],
      'multi-ligue1': [['ligue1', false]],
      'multi-ligamx': [['ligamx', false]],
      'multi-argentina': [['argentina', false]],
      'multi-mls': [['mls', false]],
      'multi-sudamericana': [['sudamericana', false]],
      'multi-weekend': [['brasileirao', true], ['brasileirao2026', false], ['english', true], ['selecoes', false], ['wc2026', false], ['champions', false], ['libertadores', false], ['euro', false], ['copaamerica', false], ['clubworldcup', false]],
    } as const
    expect(Object.keys(REPLAY_POOL_CONFIGS)).toEqual(Object.keys(expected))
    for (const group of Object.keys(expected) as (keyof typeof expected)[]) {
      const actualKeys = requiredPoolsForGroup(group)
        .map(({ league, isCup }) => replayPoolKey(league, isCup))
        .sort()
      const expectedKeys = expected[group]
        .map(([league, isCup]) => replayPoolKey(league, isCup))
        .sort()
      expect(actualKeys, group).toEqual(expectedKeys)
    }
  })

  it('accepts the scheduled Euro Daily identity in the server replay pipeline', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-07-30')
    const challenge = dailyChallengeFor('euro', dayIndex)
    expect(challenge).toMatchObject({
      group: 'euro',
      league: 'euro',
      mode: 'euro',
      duel: { pool: 'euro', source: 'schedule' },
    })
    expect(validateServerDailyChallengeIdentity(rowFor(challenge, {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }, 'A'))).toBe(true)
  })

  it('keeps the pre-cutover seed key byte-compatible and adds the duel choice only when present', () => {
    const trace = createDailyChallengeTrace({
      formationId: '4-3-3',
      style: 'balanced',
      attempt: 1,
    })
    expect(dailyTraceSeedKey(trace)).toBe('{"v":1,"f":"4-3-3","s":"balanced","a":1,"d":[]}')
    expect(dailyTraceSeedKey({ ...trace, e: 1 })).toBe(dailyTraceSeedKey(trace))
    expect(dailyTraceSeedKey({ ...trace, u: 'A' })).toBe('{"v":1,"f":"4-3-3","s":"balanced","a":1,"u":"A","d":[]}')
  })

  it('replays a scheduled Euro Daily run end to end through the server pipeline', async () => {
    // Regression: the Euro daily shipped twice with every layer whitelisted and zero submissions
    // landing, because no test ever replayed a full euro RUN — identity was covered, gameplay was
    // not. This drives today's scheduled duel through draft, campaign and both verifiers.
    const dayIndex = dailyDuelDayIndexForDate('2026-07-30')
    const challenge = dailyChallengeFor('euro', dayIndex)
    const trace = await captureGreedyTrace(challenge)
    const zeroScore: DailyReplayScore = {
      points: 0, wins: 0, draws: 0, losses: 0,
      goalDifference: 0, finalPosition: null, wonTitle: false, isPerfect: false,
    }
    const firstPass = await verifyDailyChallengeReplay(rowFor(challenge, zeroScore, trace.u), trace, { paidEntitled: false })
    expect(firstPass.status).toBe('mismatch')
    if (firstPass.status !== 'mismatch' || !firstPass.score) throw new Error('expected replayed euro score')

    const replayPool = await loadChallengePool(challenge)
    const serverPools: ReplayPoolData = {
      engineVersion: ENGINE_VERSION,
      pool: challenge.group,
      pools: { [`${challenge.league}:base`]: replayPool },
    }
    const serverVerified = await verifyServerDailyChallengeReplay(
      rowFor(challenge, firstPass.score, trace.u),
      trace,
      { paidEntitled: false },
      serverPools,
    )
    expect(serverVerified.status).toBe('match')
  })

  it('replays a captured real Daily Challenge trace and matches the submitted score fields', async () => {
    const challenge = dailyChallengeFor('wc', 21_000)
    const trace = await captureGreedyTrace(challenge)
    const zeroScore: DailyReplayScore = {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }
    const firstPass = await verifyDailyChallengeReplay(rowFor(challenge, zeroScore, trace.u), trace, { paidEntitled: false })
    expect(firstPass.status).toBe('mismatch')
    if (firstPass.status !== 'mismatch' || !firstPass.score) throw new Error('expected replayed score')

    const verified = await verifyDailyChallengeReplay(rowFor(challenge, firstPass.score, trace.u), trace, { paidEntitled: false })
    expect(verified.status).toBe('match')

    const replayPool = await loadChallengePool(challenge)
    const serverPools: ReplayPoolData = {
      engineVersion: ENGINE_VERSION,
      pool: challenge.group,
      pools: { [`${challenge.league}:${isCupMode(challenge.mode) ? 'cup' : 'base'}`]: replayPool },
    }
    const serverVerified = await verifyServerDailyChallengeReplay(
      rowFor(challenge, firstPass.score, trace.u),
      trace,
      { paidEntitled: false },
      serverPools,
    )
    expect(serverVerified).toEqual(verified)
  })

  it('rejects a post-gate trace whose edition disagrees with the seeded Daily config', async () => {
    const challenge = dailyChallengeFor('wc', DAILY_MODIFIER_FIRST_DAY_INDEX)
    expect(typeof challenge.encyclopedia).toBe('boolean')
    const trace = await captureGreedyTrace(challenge, { encyclopedia: !challenge.encyclopedia })
    const zeroScore: DailyReplayScore = {
      points: 0, wins: 0, draws: 0, losses: 0,
      goalDifference: 0, finalPosition: null, wonTitle: false, isPerfect: false,
    }

    await expect(verifyDailyChallengeReplay(
      rowFor(challenge, zeroScore, trace.u),
      trace,
      { paidEntitled: false },
    )).resolves.toEqual({ status: 'mismatch', reason: 'encyclopedia-config' })
  })

  it('replays a seeded Stars Daily end to end with the real heavyweight draft', async () => {
    const challenge = Array.from({ length: 200 }, (_, offset) => (
      dailyChallengeFor('wc', DAILY_MODIFIER_FIRST_DAY_INDEX + offset)
    )).find((candidate) => candidate.stars)
    expect(challenge).toBeDefined()
    if (!challenge) throw new Error('expected a Stars Daily in the modifier horizon')

    const trace = await captureGreedyTrace(challenge)
    const zeroScore: DailyReplayScore = {
      points: 0, wins: 0, draws: 0, losses: 0,
      goalDifference: 0, finalPosition: null, wonTitle: false, isPerfect: false,
    }
    const firstPass = await verifyDailyChallengeReplay(
      rowFor(challenge, zeroScore, trace.u),
      trace,
      { paidEntitled: false },
    )
    expect(firstPass.status).toBe('mismatch')
    if (firstPass.status !== 'mismatch' || !firstPass.score) throw new Error('expected replayed Stars score')

    await expect(verifyDailyChallengeReplay(
      rowFor(challenge, firstPass.score, trace.u),
      trace,
      { paidEntitled: false },
    )).resolves.toEqual({ status: 'match', score: firstPass.score })
  })

  it('accepts an extra-slot trace without changing the equivalent main-slot replay', async () => {
    const dayIndex = DAILY_DUEL_EXTRA_FIRST_DAY_INDEX
    const mainChallenge = dailyChallengeFor('wc', dayIndex)
    const extraChallenge = dailyExtraChallengeFor(dayIndex)
    expect(extraChallenge).not.toBeNull()
    if (!extraChallenge) throw new Error('expected extra challenge')

    const mainTrace = await captureGreedyTrace(mainChallenge)
    const extraTrace = await captureGreedyTrace(extraChallenge, { dailySlot: 'x' })
    const replayPool = await loadChallengePool(extraChallenge)
    const serverPools: ReplayPoolData = {
      engineVersion: ENGINE_VERSION,
      pool: extraChallenge.group,
      pools: { [`${extraChallenge.league}:${isCupMode(extraChallenge.mode) ? 'cup' : 'base'}`]: replayPool },
    }
    const zeroScore: DailyReplayScore = {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }

    for (const scenario of [
      { challenge: mainChallenge, trace: mainTrace, dailySlot: undefined },
      { challenge: extraChallenge, trace: extraTrace, dailySlot: 'x' as const },
    ]) {
      const unscoredRow = rowFor(scenario.challenge, zeroScore, scenario.trace.u, scenario.dailySlot)
      expect(validateServerDailyChallengeIdentity(unscoredRow)).toBe(true)
      const firstPass = await verifyServerDailyChallengeReplay(
        unscoredRow,
        scenario.trace,
        { paidEntitled: false },
        serverPools,
      )
      expect(firstPass.status).toBe('mismatch')
      if (firstPass.status !== 'mismatch' || !firstPass.score) throw new Error('expected replayed score')

      const scoredRow = rowFor(scenario.challenge, firstPass.score, scenario.trace.u, scenario.dailySlot)
      await expect(verifyServerDailyChallengeReplay(
        scoredRow,
        scenario.trace,
        { paidEntitled: false },
        serverPools,
      )).resolves.toEqual({ status: 'match', score: firstPass.score })
      await expect(verifyDailyChallengeReplay(scoredRow, scenario.trace, { paidEntitled: false }))
        .resolves.toEqual({ status: 'match', score: firstPass.score })
    }

    expect(rowFor(mainChallenge, zeroScore).challenge_key).not.toMatch(/:x$/)
    expect(rowFor(extraChallenge, zeroScore, extraTrace.u, 'x').challenge_key).toMatch(/:x$/)
  })

  it('requires the post-cutover side and proves it matches the opening A/B pick', async () => {
    const challenge = dailyChallengeFor('wc', DAILY_DUEL_CUTOVER_DAY_INDEX)
    const trace = await captureGreedyTrace(challenge)
    expect(trace.u).toMatch(/^[AB]$/)
    expect(trace).not.toHaveProperty('q')
    const score: DailyReplayScore = {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }
    const row = rowFor(challenge, score, trace.u)

    await expect(verifyDailyChallengeReplay(row, { ...trace, u: undefined }, { paidEntitled: false }))
      .resolves.toEqual({ status: 'mismatch', reason: 'duel-choice-missing' })
    await expect(verifyDailyChallengeReplay(
      { ...row, duelSide: trace.u === 'A' ? 'B' : 'A' },
      trace,
      { paidEntitled: false },
    )).resolves.toEqual({ status: 'mismatch', reason: 'duel-choice-row' })
    const opposite = trace.u === 'A' ? 'B' : 'A'
    await expect(verifyDailyChallengeReplay(
      { ...row, duelSide: opposite },
      { ...trace, u: opposite },
      { paidEntitled: false },
    )).resolves.toEqual({ status: 'mismatch', reason: 'duel-choice' })
  })

  it('rejects a duel choice on a legacy day without changing legacy trace parsing', async () => {
    const challenge = dailyChallengeFor('wc', DAILY_DUEL_CUTOVER_DAY_INDEX - 1)
    const score: DailyReplayScore = {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }
    const trace = createDailyChallengeTrace({
      formationId: challenge.formationId,
      style: challenge.style,
      duelSide: 'A',
    })
    await expect(verifyDailyChallengeReplay(rowFor(challenge, score), trace, { paidEntitled: false }))
      .resolves.toEqual({ status: 'mismatch', reason: 'duel-choice-not-allowed' })
    await expect(verifyDailyChallengeReplay(
      { ...rowFor(challenge, score), duelSide: 'A' },
      { ...trace, u: undefined },
      { paidEntitled: false },
    )).resolves.toEqual({ status: 'mismatch', reason: 'duel-choice-row-not-allowed' })
  })

  it('replays an encyclopedia Daily Challenge trace from challenge #25 onward', async () => {
    const challenge = dailyChallengeFor('wc', challengeDayFromNumber(DAILY_ENCYCLOPEDIA_FROM))
    const trace = await captureGreedyTrace(challenge, { encyclopedia: true, rerolls: 1 })
    expect(trace.e).toBe(1)
    const zeroScore: DailyReplayScore = {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }
    const firstPass = await verifyDailyChallengeReplay(rowFor(challenge, zeroScore), trace, { paidEntitled: false })
    expect(firstPass.status).toBe('mismatch')
    if (firstPass.status !== 'mismatch' || !firstPass.score) throw new Error('expected replayed score')

    const verified = await verifyDailyChallengeReplay(rowFor(challenge, firstPass.score), trace, { paidEntitled: false })
    expect(verified.status).toBe('match')
  })

  it('rejects encyclopedia trace claims before challenge #25', async () => {
    const challenge = dailyChallengeFor('wc', challengeDayFromNumber(DAILY_ENCYCLOPEDIA_FROM - 1))
    const trace = createDailyChallengeTrace({
      formationId: challenge.formationId,
      style: challenge.style,
      attempt: 1,
      encyclopedia: true,
    })
    const score: DailyReplayScore = {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }
    await expect(verifyDailyChallengeReplay(rowFor(challenge, score), trace, { paidEntitled: false }))
      .resolves.toEqual({ status: 'mismatch', reason: 'encyclopedia-not-allowed' })
  })

  it('leaves member-only attempt traces indeterminate when membership cannot be proven', async () => {
    const challenge = dailyChallengeFor('wc', 21_000)
    const trace = await captureGreedyTrace(challenge)
    trace.a = 2
    const score: DailyReplayScore = {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }
    const result = await verifyDailyChallengeReplay(rowFor(challenge, score, trace.u), trace, { paidEntitled: false })
    expect(result).toEqual({ status: 'indeterminate', reason: 'membership-unconfirmed' })
  })

  it('replays real season Daily runs deterministically and matches the client score for both leagues', async () => {
    // Two production regressions, 2026-07-10. (1) engineBundle.entry.ts split the full draft pool
    // into pots BEFORE the season branch of buildSeasonFlow, consuming drawRng draws the v2 client
    // no longer consumes (gameFlow.ts moved that split below the branch) — every season replay drew
    // a different opponent field than the player saw and rejected honest submissions with score
    // mismatches. (2) The replay config never set `paid`, so the mid-season World Cup call-up
    // replayed with the FREE reroll budget and a member's extra call-up reroll died as
    // worldCup:reroll-budget. Season is the only mode with either path, so only season desynced.
    const serverPools = await seasonServerPools()
    const scenarios: { dayIndex: number; options: SeasonRunOptions; paidEntitled: boolean }[] = [
      // Free player, no rerolls, declines the call-up.
      {
        dayIndex: DAILY_DUEL_CUTOVER_DAY_INDEX - 3,
        options: { encyclopedia: false, paid: false, mainRerolls: 0, attempt: 1, worldCup: 'decline' },
        paidEntitled: false,
      },
      // Member spending the full member budget on the call-up draft (regression 2).
      {
        dayIndex: DAILY_DUEL_CUTOVER_DAY_INDEX - 2,
        options: { encyclopedia: false, paid: true, mainRerolls: 1, attempt: 1, worldCup: { rerolls: 4 } },
        paidEntitled: true,
      },
      // Encyclopedia member, attempt 2, member call-up rerolls.
      {
        dayIndex: DAILY_DUEL_CUTOVER_DAY_INDEX - 1,
        options: { encyclopedia: true, paid: true, mainRerolls: 1, attempt: 2, worldCup: { rerolls: 2 } },
        paidEntitled: true,
      },
    ]
    const leagues = new Set<string>()
    for (const scenario of scenarios) {
      const challenge = dailyChallengeFor('season', scenario.dayIndex)
      leagues.add(challenge.league)
      // Native presentation must not change any result or serialized competition identifier.
      const restoreDisplayText = registerDisplayTextTransform(genericCompetitionText)
      let clientRun: Awaited<ReturnType<typeof playRealSeasonDaily>>
      try {
        clientRun = await playRealSeasonDaily(challenge, scenario.options)
      } finally {
        restoreDisplayText()
      }
      const { trace, score } = clientRun
      expect(score.wins + score.draws + score.losses).toBeGreaterThan(0)
      const row = rowFor(challenge, score)

      // The server replay must be identical across runs AND agree with the real client run.
      const runs: string[] = []
      for (let run = 0; run < 3; run++) {
        const verification = await verifyServerDailyChallengeReplay(
          row,
          trace,
          { paidEntitled: scenario.paidEntitled },
          serverPools,
        )
        runs.push(JSON.stringify(verification))
      }
      expect(runs[1]).toBe(runs[0])
      expect(runs[2]).toBe(runs[0])
      expect(JSON.parse(runs[0])).toEqual({ status: 'match', score })

      // The client-side replica (leaderboard self-check) must agree with the real run too.
      const replica = await verifyDailyChallengeReplay(row, trace, { paidEntitled: scenario.paidEntitled })
      expect(replica).toEqual({ status: 'match', score })
    }
    // Consecutive season days alternate leagues, so both season variants are covered.
    expect(leagues).toEqual(new Set(['brasileirao', 'english']))
  })

  it('stays indeterminate (never mismatch) when the server pool file misses an internal group', async () => {
    // Production regression 2026-07-09: v2/season.json shipped with only the two league bases, so
    // buildSeasonOpponents threw MissingReplayPool for the cup/continental/wc2026 groups. Anticheat
    // is fail-open: an incomplete pool is a technical failure, not proof of cheating.
    const challenge = dailyChallengeFor('season', DAILY_DUEL_CUTOVER_DAY_INDEX - 1)
    const trace = createDailyChallengeTrace({
      formationId: challenge.formationId,
      style: challenge.style,
      attempt: 1,
    })
    const score: DailyReplayScore = {
      points: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      goalDifference: 0,
      finalPosition: null,
      wonTitle: false,
      isPerfect: false,
    }
    const result = await verifyServerDailyChallengeReplay(
      rowFor(challenge, score),
      trace,
      { paidEntitled: false },
      { engineVersion: ENGINE_VERSION, pool: 'season', pools: {} },
    )
    expect(result.status).toBe('indeterminate')
    if (result.status !== 'indeterminate') throw new Error('expected indeterminate')
    expect(result.reason).toContain('pool-data:')
  })
})


describe('October calendar replay parity', () => {
  for (const entry of DAILY_DUEL_CALENDAR) {
    for (const side of ['A', 'B'] as const) {
      it(`${entry.date} ${entry.slot}: completes and verifies side ${side}`, async () => {
        const day = dailyDuelDayIndexForDate(entry.date)
        const challenge = entry.slot === 'extra' ? dailyExtraChallengeFor(day)! : dailyChallengeFor('br', day)
        expect(challenge.league).toBe(entry.pool)
        expect(challenge.mode).toBe(entry.mode)
        const dailySlot = entry.slot === 'extra' ? 'x' as const : undefined
        const cfg: GameConfig = {
          league: challenge.league, mode: challenge.mode, formationId: challenge.formationId,
          style: challenge.style, teamName: 'Calendar replay', encyclopedia: challenge.encyclopedia ?? false,
          manager: false, stars: challenge.stars, paid: side === 'B', seed: challenge.seed,
          daily: challenge.number, dailyAttempt: 1, dailySlot,
        }
        const pool = await loadChallengePool(challenge)
        const duel = dailySlot ? resolveDailyExtraDuel(day, pool) : resolveDailyDuel(day, pool)
        for (const selected of ['A', 'B'] as const) {
          const player = pool.find(squad => squad.id === entry[selected].squadId)!.players
            .find(candidate => candidate.name === entry[selected].playerName)!
          expect(player.pos).toEqual(entry[selected].pos)
        }
        const formation = FORMATIONS.find(f => f.id === cfg.formationId)!
        const budget = rerollBudget(cfg.encyclopedia, cfg.paid ?? false)
        let draft = startDailyDuelDraft(pool, formation, mulberry32(challenge.seed), duel,
          budget.total, cfg.stars, potPicksFor(cfg.mode), budget.adGated)
        let trace = createDailyChallengeTrace({ formationId: cfg.formationId, style: cfg.style,
          attempt: 1, encyclopedia: cfg.encyclopedia })
        markDailyTraceDuelChoicePending(trace)
        const index = side === 'A' ? 0 : 1
        const player = draft.current.players[index]
        const slotIndex = eligibleSlotsFor(player, draft)[0]
        expect(slotIndex).toBeDefined()
        trace = appendDailyTracePick(trace, index, slotIndex)
        draft = pickPlayer(draft, player, slotIndex)
        draft = playGreedyDraft(draft, side === 'B' ? 1 : 0, op => {
          trace = op[0] === 'r' ? appendDailyTraceReroll(trace) : appendDailyTracePick(trace, op[1], op[2])
        })
        expect(trace.u).toBe(side)
        const xi = xiFromDraft(draft)
        const built = await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi, undefined, trace)
        const season = built.season
        const rng = built.liveRng!
        let guard = 0
        while (season.phase === 'league' || season.phase === 'playoffs') {
          if (++guard > 240) throw new Error('Campaign did not finish')
          if (season.phase === 'playoffs') playPlayoffLeg(season, rng)
          else if (season.mode === 'champions' || season.mode === 'season') playSeasonRound(season, rng)
          else if (['worldcup', 'euro', 'copaamerica', 'clubworldcup', 'libertadores'].includes(season.mode)) {
            playGroupRound(season, rng)
          } else playLeagueRound(season, rng)
        }
        expect(['champion', 'eliminated', 'failed']).toContain(season.phase)
        const score = seasonClientScore(season)
        const row = rowFor(challenge, score, side, dailySlot)
        const options = { paidEntitled: cfg.paid ?? false }
        expect(await verifyDailyChallengeReplay(row, trace, options)).toEqual({ status: 'match', score })
        const group = replayPoolGroup(challenge.league === 'brasileirao2026' ? 'multi-brasileirao2026' : challenge.group)
        const snapshot: ReplayPoolData = { engineVersion: ENGINE_VERSION, pool: group, pools: {} }
        for (const req of requiredPoolsForGroup(group)) {
          await loadPool(req.league, req.isCup, ENGINE_VERSION)
          snapshot.pools[replayPoolKey(req.league, req.isCup)] = getPool(req.league, req.isCup, ENGINE_VERSION)
        }
        const productionPath = process.env.CALENDAR_REPLAY_POOLS
        const serverPool = productionPath
          ? (JSON.parse(readFileSync(productionPath, 'utf8')) as Record<string, ReplayPoolData>)[group]
          : snapshot
        expect(await verifyServerDailyChallengeReplay(row, trace, options, serverPool))
          .toEqual({ status: 'match', score })
        const bundlePath = '../supabase/functions/_shared/engineBundle.mjs'
        const bundle = await import(bundlePath)
        expect(await bundle.verifyDailyChallengeReplay(row, trace, options, serverPool))
          .toEqual({ status: 'match', score })
      })
    }
  }
})


// "Drag to swap" in the drafts of a Daily run: every move of a signed player is the op
// ['s', fromSlot, toSlot] of the trace (`d` for the first draft, `w` for the World Cup call-up of a
// season), and the server replays it with the rule the screen offers it by.
describe('moves of a signed player in a Daily trace', () => {
  function dailyDraft(challenge: DailyChallenge, pool: ReturnType<typeof getPool>): DraftState {
    const formation = FORMATIONS.find((f) => f.id === challenge.formationId)!
    const budget = rerollBudget(challenge.encyclopedia ?? false, false)
    return challenge.dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX
      ? startDailyDuelDraft(pool, formation, mulberry32(challenge.seed), resolveDailyDuel(challenge.dayIndex, pool),
          budget.total, challenge.stars, potPicksFor(challenge.mode), budget.adGated)
      : startDraft(pool, formation, mulberry32(challenge.seed), budget.total, challenge.stars, potPicksFor(challenge.mode), budget.adGated)
  }

  function emptyTrace(challenge: DailyChallenge): DailyChallengeTrace {
    const trace = createDailyChallengeTrace({
      formationId: challenge.formationId, style: challenge.style, attempt: 1, encyclopedia: challenge.encyclopedia ?? false,
    })
    return challenge.dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX ? markDailyTraceDuelChoicePending(trace) : trace
  }

  // The Daily of a day as the app plays it: the draft screen (signings, re-rolls and moves, each
  // written to the trace by the helper the screen calls), then the campaign on the XI it built.
  async function playDailyWithMoves(challenge: DailyChallenge, options: { seed: number; movesPerSigning?: number; entrySlotSeed?: boolean }) {
    const pool = await loadChallengePool(challenge)
    let trace = emptyTrace(challenge)
    const run = playDraftWithSwaps(dailyDraft(challenge, pool), {
      ...options, record: (op) => { trace = traceStep(trace, op) },
    })
    const cfg: GameConfig = {
      league: challenge.league, mode: challenge.mode, formationId: challenge.formationId, style: challenge.style,
      teamName: 'Moved XI', encyclopedia: challenge.encyclopedia ?? false, manager: false, stars: challenge.stars,
      paid: false, seed: challenge.seed, daily: challenge.number, dailyAttempt: 1,
    }
    const xi = xiFromDraft(run.draft)
    const built = options.entrySlotSeed
      ? await buildEntrySlotSeason(cfg, xi, trace)
      : await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi, undefined, trace)
    const season = built.season
    const rng = built.liveRng!
    playCampaign(season, rng)
    return { trace, run, xi, score: seasonClientScore(season), pool, cfg }
  }

  async function serverPoolsFor(challenge: DailyChallenge): Promise<ReplayPoolData> {
    const snapshot: ReplayPoolData = { engineVersion: ENGINE_VERSION, pool: challenge.group, pools: {} }
    for (const req of requiredPoolsForGroup(replayPoolGroup(challenge.group))) {
      await loadPool(req.league, req.isCup, ENGINE_VERSION)
      snapshot.pools[replayPoolKey(req.league, req.isCup)] = getPool(req.league, req.isCup, ENGINE_VERSION)
    }
    return snapshot
  }

  // A Duel day of the Brasileirão group, a Duel day of the Euro and a World Cup day from before the Duel.
  const days: [string, () => DailyChallenge][] = [
    ['br (Duel)', () => dailyChallengeFor('br', dailyDuelDayIndexForDate(DAILY_DUEL_CALENDAR.find((entry) => entry.slot !== 'extra')!.date))],
    ['euro (Duel)', () => dailyChallengeFor('euro', dailyDuelDayIndexForDate('2026-07-30'))],
    ['wc (before the Duel)', () => dailyChallengeFor('wc', DAILY_DUEL_CUTOVER_DAY_INDEX - 5)],
  ]

  for (const [label, challengeOf] of days) {
    it(`${label}: the server replays the draft with its moves to the XI and the score of the client`, async () => {
      const challenge = challengeOf()
      // The first seed whose draft has both kinds of move.
      let played: Awaited<ReturnType<typeof playDailyWithMoves>> | undefined
      for (let seed = 1; seed <= 40 && !played; seed++) {
        const candidate = await playDailyWithMoves(challenge, { seed })
        if (candidate.run.exchanges > 0 && candidate.run.intoOpenSlot > 0) played = candidate
      }
      if (!played) throw new Error('no seed in 1..40 gives a draft with both kinds of move')
      const { trace, run, xi, score, pool } = played
      expect(trace.d).toEqual(run.ops)
      expect(trace.d.filter((op) => op[0] === 's').length).toBe(run.exchanges + run.intoOpenSlot)
      expect(trace.w).toBeUndefined()

      // The XI: the trace replayed over the seeded draft is the line-up the screen showed.
      const replayed = replayDraftTraceOps(dailyDraft(challenge, pool), trace.d, 'draft')
      if (!replayed.ok) throw new Error(replayed.reason)
      expect(xiFromDraft(replayed.draft)).toEqual(xi)

      // The score: the client replica, the server entry and the generated bundle the functions import.
      const row = rowFor(challenge, score, trace.u)
      const options = { paidEntitled: false }
      const serverPools = await serverPoolsFor(challenge)
      expect(await verifyDailyChallengeReplay(row, trace, options)).toEqual({ status: 'match', score })
      expect(await verifyServerDailyChallengeReplay(row, trace, options, serverPools)).toEqual({ status: 'match', score })
      const bundlePath = '../supabase/functions/_shared/engineBundle.mjs'
      const bundle = await import(bundlePath)
      expect(await bundle.verifyDailyChallengeReplay(row, trace, options, serverPools)).toEqual({ status: 'match', score })
      // JSON round trip, as the trace travels and is stored.
      expect(await bundle.verifyDailyChallengeReplay(row, JSON.parse(JSON.stringify(trace)), options, serverPools))
        .toEqual({ status: 'match', score })

      // Two players changing places and back, with the eleven signed: the same XI, the same campaign.
      const [from, to] = offeredMoves(run.draft)[0]
      const shuffled = { ...trace, d: [...trace.d, ['s', from, to], ['s', to, from]] }
      expect(await bundle.verifyDailyChallengeReplay(row, shuffled, options, serverPools)).toEqual({ status: 'match', score })
    })

    it(`${label}: one line-up plays one campaign, whichever slots its players were signed into`, async () => {
      const challenge = challengeOf()
      const { trace, run, pool, cfg } = await playDailyWithMoves(challenge, { seed: 1, movesPerSigning: 0 })
      const slotOf = (op: DraftRunOp) => (op[0] === 'p' ? op[2] : undefined)
      // Two players who exchange slots at the end, against the same two signed into those slots.
      const pairs = offeredMoves(run.draft).flatMap(([from, to]) => {
        const direct = trace.d.map((op): DraftRunOp => {
          if (op[0] !== 'p') return op
          return ['p', op[1], slotOf(op) === from ? to : slotOf(op) === to ? from : op[2]]
        })
        const moved: DraftRunOp[] = [...trace.d, ['s', from, to]]
        const drafts = [direct, moved].map((ops) => replayDraftTraceOps(dailyDraft(challenge, pool), ops, 'draft'))
        // Another open slot may have dealt another squad: only the same eleven compares.
        if (!drafts[0].ok || !drafts[1].ok) return []
        const xi = xiFromDraft(drafts[1].draft)
        return JSON.stringify(xiFromDraft(drafts[0].draft)) === JSON.stringify(xi) ? [{ direct, moved, xi }] : []
      })
      expect(pairs.length).toBeGreaterThan(0)
      for (const { direct, moved, xi } of pairs) {
        const [directTrace, movedTrace] = [{ ...trace, d: direct }, { ...trace, d: moved }]
        expect(dailyTraceSeedKey(movedTrace)).toBe(dailyTraceSeedKey(directTrace))
        expect(dailyTraceEntrySlotSeedKey(movedTrace)).not.toBe(dailyTraceEntrySlotSeedKey(directTrace))
        const scores = await Promise.all([directTrace, movedTrace].map(async (played) => {
          const built = await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi, undefined, played)
          playCampaign(built.season, built.liveRng!)
          return seasonClientScore(built.season)
        }))
        expect(scores[1]).toEqual(scores[0])
      }
    })

    it(`${label}: two slots of one position are the same slot, by an exchange or by the signing itself`, async () => {
      const challenge = challengeOf()
      const { trace, run, pool, cfg, xi } = await playDailyWithMoves(challenge, { seed: 1, movesPerSigning: 0 })
      const serverPools = await serverPoolsFor(challenge)
      const bundlePath = '../supabase/functions/_shared/engineBundle.mjs'
      const bundle = await import(bundlePath)
      const campaign = ({ season, liveRng }: { season: SeasonState; liveRng?: Rng }) => {
        playCampaign(season, liveRng!)
        return { ...season, id: 0 }
      }
      const played = campaign(await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi, undefined, trace))
      const otherSlots = signedIntoOtherSlots({ trace, draft: run.draft }).trace.d
      const exchanged = offeredMoves(run.draft)
        .filter(([from, to]) => xi[from].pos === xi[to].pos)
        .map(([from, to]): DraftRunOp[] => [...trace.d, ['s', from, to]])
      expect(exchanged.length).toBeGreaterThan(0)
      expect(otherSlots).not.toEqual(trace.d)
      for (const d of [otherSlots, ...exchanged]) {
        const same = { ...trace, d }
        const replayed = replayDraftTraceOps(dailyDraft(challenge, pool), d, 'draft')
        if (!replayed.ok) throw new Error(replayed.reason)
        const sameXI = xiFromDraft(replayed.draft)
        expect(sameXI).not.toEqual(xi)
        expect(dailyTraceSeedKey(same)).toBe(dailyTraceSeedKey(trace))
        // The whole campaign, scorers and form included, not only its score.
        expect(campaign(await buildSeasonFlow(cfg, buildUserTeam(cfg, sameXI), sameXI, undefined, same))).toEqual(played)

        // What an older build gave the same run is still accepted; points of neither campaign are not.
        const older = seasonClientScore(campaign(await buildEntrySlotSeason(cfg, sameXI, same)))
        for (const score of [seasonClientScore(played), older]) {
          const row = rowFor(challenge, score, trace.u)
          expect(await verifyServerDailyChallengeReplay(row, same, { paidEntitled: false }, serverPools)).toEqual({ status: 'match', score })
          expect(await bundle.verifyDailyChallengeReplay(row, same, { paidEntitled: false }, serverPools)).toEqual({ status: 'match', score })
        }
        const forged = rowFor(challenge, { ...seasonClientScore(played), points: 999 }, trace.u)
        expect(await verifyServerDailyChallengeReplay(forged, same, { paidEntitled: false }, serverPools))
          .toEqual({ status: 'mismatch', reason: 'score:points', score: seasonClientScore(played) })
      }
    })

    it(`${label}: a run with moves played on the entry-slot seed still verifies, and a forged score does not`, async () => {
      const challenge = challengeOf()
      const serverPools = await serverPoolsFor(challenge)
      const bundlePath = '../supabase/functions/_shared/engineBundle.mjs'
      const bundle = await import(bundlePath)
      let otherCampaigns = 0
      for (let seed = 1; seed <= 6; seed++) {
        const older = await playDailyWithMoves(challenge, { seed, entrySlotSeed: true })
        const current = await playDailyWithMoves(challenge, { seed })
        expect(older.trace).toEqual(current.trace)
        if (JSON.stringify(older.score) !== JSON.stringify(current.score)) otherCampaigns++
        for (const { trace, score } of [older, current]) {
          const row = rowFor(challenge, score, trace.u)
          expect(await verifyServerDailyChallengeReplay(row, trace, { paidEntitled: false }, serverPools)).toEqual({ status: 'match', score })
          expect(await bundle.verifyDailyChallengeReplay(row, trace, { paidEntitled: false }, serverPools)).toEqual({ status: 'match', score })
        }
        // Points neither campaign gives.
        const forged = { ...current.score, points: 999 }
        expect(await verifyServerDailyChallengeReplay(rowFor(challenge, forged, current.trace.u), current.trace, { paidEntitled: false }, serverPools))
          .toEqual({ status: 'mismatch', reason: 'score:points', score: current.score })
      }
      expect(otherCampaigns).toBeGreaterThan(0)
    })

    it(`${label}: a trace without moves, as a build from before the op writes it, still verifies`, async () => {
      const challenge = challengeOf()
      const { trace, score } = await playDailyWithMoves(challenge, { seed: 1, movesPerSigning: 0 })
      expect(trace.d.every((op) => op[0] === 'p' || op[0] === 'r')).toBe(true)
      const row = rowFor(challenge, score, trace.u)
      const serverPools = await serverPoolsFor(challenge)
      expect(await verifyServerDailyChallengeReplay(row, trace, { paidEntitled: false }, serverPools)).toEqual({ status: 'match', score })
      const bundlePath = '../supabase/functions/_shared/engineBundle.mjs'
      const bundle = await import(bundlePath)
      expect(await bundle.verifyDailyChallengeReplay(row, trace, { paidEntitled: false }, serverPools)).toEqual({ status: 'match', score })
    })

    it(`${label}: a move the screen never offers is a mismatch, as an illegal signing is`, async () => {
      const challenge = challengeOf()
      const { trace, run, score, pool } = await playDailyWithMoves(challenge, { seed: 1, movesPerSigning: 0 })
      const row = rowFor(challenge, score, trace.u)
      const serverPools = await serverPoolsFor(challenge)
      const slots = run.draft.formation.slots.length
      // The draft after its first three signings.
      const opening = trace.d.slice(0, 3)
      const early = replayDraftTraceOps(dailyDraft(challenge, pool), opening, 'draft')
      if (!early.ok) throw new Error(early.reason)
      const signedSlot = early.draft.picks.findIndex((pick) => pick !== null)
      const openSlot = early.draft.picks.findIndex((pick) => pick === null)
      const refusedSlot = early.draft.formation.slots.findIndex((_, index) => index !== signedSlot && !draftSwapTargets(early.draft, signedSlot).includes(index))
      const illegal: [number, number][] = [
        [openSlot, signedSlot], // nobody signed for the slot
        [signedSlot, refusedSlot], // a slot outside draftSwapTargets
        [signedSlot, signedSlot],
        [signedSlot, slots], // past the formation: refused before the replay by the submit function, by the replay here
      ]
      for (const [from, to] of illegal) {
        const forged = { ...trace, d: [...opening, ['s', from, to], ...trace.d.slice(3)] }
        expect(await verifyServerDailyChallengeReplay(row, forged, { paidEntitled: false }, serverPools))
          .toEqual({ status: 'mismatch', reason: 'draft:illegal-swap' })
      }
      // Before the first signing nobody can move; in a Duel that is while it waits for its choice.
      const first = { ...trace, d: [['s', 0, 1], ...trace.d] }
      expect(await verifyServerDailyChallengeReplay(row, first, { paidEntitled: false }, serverPools))
        .toEqual({ status: 'mismatch', reason: 'draft:illegal-swap' })
      // A malformed move is no trace at all: the verifier cannot judge it (the submit function refuses the shape before).
      const malformed = { ...trace, d: [...opening, ['s', signedSlot], ...trace.d.slice(3)] }
      expect(await verifyServerDailyChallengeReplay(row, malformed, { paidEntitled: false }, serverPools))
        .toEqual({ status: 'indeterminate', reason: 'trace-shape' })
    })
  }

  // Not the br day: its drafts end with no two players who can take each other's position.
  for (const [label, challengeOf] of days.slice(1)) {
    it(`${label}: players who change places between two positions are another team, with another campaign`, async () => {
      const challenge = challengeOf()
      let otherScores = 0
      for (let seed = 1; seed <= 10 && !otherScores; seed++) {
        const played = await playDailyWithMoves(challenge, { seed, movesPerSigning: 0 })
        const { trace, run, pool, cfg, xi } = played
        for (const [from, to] of offeredMoves(run.draft).filter(([a, b]) => xi[a].pos !== xi[b].pos)) {
          const moved = appendDailyTraceSwap(trace, from, to)
          expect(dailyTraceSeedKey(moved)).not.toBe(dailyTraceSeedKey(trace))
          const replayed = replayDraftTraceOps(dailyDraft(challenge, pool), moved.d, 'draft')
          if (!replayed.ok) throw new Error(replayed.reason)
          const movedXI = xiFromDraft(replayed.draft)
          const { season, liveRng } = await buildSeasonFlow(cfg, buildUserTeam(cfg, movedXI), movedXI, undefined, moved)
          playCampaign(season, liveRng!)
          if (JSON.stringify(seasonClientScore(season)) !== JSON.stringify(played.score)) otherScores++
        }
      }
      expect(otherScores).toBeGreaterThan(0)
    })
  }

  it('a Duel does not move while it waits for its choice, and moves after it', async () => {
    const challenge = days[0][1]()
    const pool = await loadChallengePool(challenge)
    const waiting = dailyDraft(challenge, pool)
    expect(waiting.dailyDuel?.selected).toBeFalsy()
    expect(waiting.formation.slots.every((_, slot) => draftSwapTargets(waiting, slot).length === 0)).toBe(true)
  })

  it('season: moves in the first draft and in the World Cup call-up replay to the client score', async () => {
    const serverPools = await seasonServerPools()
    const challenge = dailyChallengeFor('season', DAILY_DUEL_CUTOVER_DAY_INDEX - 2)
    const options: SeasonRunOptions = {
      encyclopedia: false, paid: true, mainRerolls: 1, attempt: 1, worldCup: { rerolls: 2 }, moveSeed: 7,
    }
    const { trace, score, moves } = await playRealSeasonDaily(challenge, options)
    // Both drafts were played, and both moved.
    expect(moves).toHaveLength(2)
    expect(Array.isArray(trace.w)).toBe(true)
    const callUpOps = trace.w as DraftRunOp[]
    expect(trace.d.filter((op) => op[0] === 's').length).toBeGreaterThan(0)
    expect(callUpOps.filter((op) => op[0] === 's').length).toBeGreaterThan(0)
    expect(trace.d).toEqual(moves[0].ops)
    expect(callUpOps).toEqual(moves[1].ops)

    const row = rowFor(challenge, score)
    expect(await verifyServerDailyChallengeReplay(row, trace, { paidEntitled: true }, serverPools)).toEqual({ status: 'match', score })
    expect(await verifyDailyChallengeReplay(row, trace, { paidEntitled: true })).toEqual({ status: 'match', score })
    const bundlePath = '../supabase/functions/_shared/engineBundle.mjs'
    const bundle = await import(bundlePath)
    expect(await bundle.verifyDailyChallengeReplay(row, trace, { paidEntitled: true }, serverPools)).toEqual({ status: 'match', score })

    // A move the call-up never offers: nobody is signed when it opens.
    const forged = { ...trace, w: [['s', 0, 1], ...callUpOps] }
    expect(await verifyServerDailyChallengeReplay(row, forged, { paidEntitled: true }, serverPools))
      .toEqual({ status: 'mismatch', reason: 'worldCup:illegal-swap' })
  })

  it('season: a run with moves played on the entry-slot seed still verifies, call-up included', async () => {
    const serverPools = await seasonServerPools()
    const challenge = dailyChallengeFor('season', DAILY_DUEL_CUTOVER_DAY_INDEX - 2)
    for (const moveSeed of [7, 8, 9]) {
      const { trace, score } = await playRealSeasonDaily(challenge, {
        encyclopedia: false, paid: true, mainRerolls: 1, attempt: 1, worldCup: { rerolls: 2 }, moveSeed, entrySlotSeed: true,
      })
      expect(dailyTraceEntrySlotSeedKey(trace)).not.toBe(dailyTraceSeedKey(trace))
      expect(await verifyServerDailyChallengeReplay(rowFor(challenge, score), trace, { paidEntitled: true }, serverPools))
        .toEqual({ status: 'match', score })
    }
  })

  it('season: a run without moves played on the entry-slot seed still verifies, call-up included', async () => {
    const serverPools = await seasonServerPools()
    const challenge = dailyChallengeFor('season', DAILY_DUEL_CUTOVER_DAY_INDEX - 2)
    const options: SeasonRunOptions = {
      encyclopedia: false, paid: true, mainRerolls: 1, attempt: 1, worldCup: { rerolls: 2 }, lastSlotOfPosition: true,
    }
    const older = await playRealSeasonDaily(challenge, { ...options, entrySlotSeed: true })
    const current = await playRealSeasonDaily(challenge, options)
    expect(older.trace.d.every((op) => op[0] !== 's')).toBe(true)
    expect(older.score).not.toEqual(current.score)
    for (const { trace, score } of [older, current]) {
      expect(await verifyServerDailyChallengeReplay(rowFor(challenge, score), trace, { paidEntitled: true }, serverPools))
        .toEqual({ status: 'match', score })
    }
    // The squads of the call-up come from the match dice, so the older run is not even playable on the new seed.
    for (const { trace, score } of [older, current]) {
      expect(await verifyServerDailyChallengeReplay(rowFor(challenge, { ...score, points: 999 }), trace, { paidEntitled: true }, serverPools))
        .toMatchObject({ status: 'mismatch' })
    }
  })

  // A day of each league on which the order of the call-up reaches the score, not only the scorers: with
  // a club that has another campaign in each build, and with a club that has the same one in both.
  for (const [daysBefore, club, sameClub] of [[5, { moveSeed: 7 }, false], [23, {}, true]] as const) {
    const challenge = dailyChallengeFor('season', DAILY_DUEL_CUTOVER_DAY_INDEX - daysBefore)
    const options: SeasonRunOptions = { encyclopedia: false, paid: true, mainRerolls: 0, attempt: 1, worldCup: { rerolls: 0 }, ...club }

    it(`season (${challenge.league}): two players of a position exchanged in the call-up give the same campaign`, async () => {
      const serverPools = await seasonServerPools()
      const plain = await playRealSeasonDaily(challenge, options)
      const exchanged = await playRealSeasonDaily(challenge, { ...options, exchangeInCallUp: true })
      expect(exchanged.trace.w).toEqual([...plain.trace.w as DraftRunOp[], ['s', expect.any(Number), expect.any(Number)]])
      // The whole campaign, scorers and form of the World Cup included, not only its score.
      expect(exchanged.season).toEqual(plain.season)
      for (const { trace, score } of [plain, exchanged]) {
        expect(await verifyServerDailyChallengeReplay(rowFor(challenge, score), trace, { paidEntitled: true }, serverPools))
          .toEqual({ status: 'match', score })
      }
    })

    it(`season (${challenge.league}): an older campaign verifies with the call-up of either build, resumed before it or not`, async () => {
      const serverPools = await seasonServerPools()
      const bundlePath = '../supabase/functions/_shared/engineBundle.mjs'
      const bundle = await import(bundlePath)
      const run: SeasonRunOptions = { ...options, exchangeInCallUp: true }
      const current = await playRealSeasonDaily(challenge, run)
      const older = await playRealSeasonDaily(challenge, { ...run, entrySlotSeed: true })
      const resumed = await playRealSeasonDaily(challenge, { ...run, entrySlotSeed: true, resumedBeforeCallUp: true })
      expect(older.score).not.toEqual(current.score)
      expect(resumed.score).not.toEqual(older.score)
      if (sameClub) expect(resumed.season).toEqual(current.season)
      else expect(resumed.score).not.toEqual(current.score)
      for (const { trace, score } of [current, older, resumed]) {
        for (const verify of [verifyServerDailyChallengeReplay, bundle.verifyDailyChallengeReplay]) {
          expect(await verify(rowFor(challenge, score), trace, { paidEntitled: true }, serverPools)).toEqual({ status: 'match', score })
          expect(await verify(rowFor(challenge, { ...score, points: 999 }), trace, { paidEntitled: true }, serverPools))
            .toMatchObject({ status: 'mismatch' })
        }
      }
    })
  }

  it('verifies the older score of a run whose seed is the same in both rules and only the order of the XI differs', async () => {
    const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate('2026-12-05'))
    const isCup = challenge.mode !== 'season' && isCupMode(challenge.mode)
    const plain = playDaily(challenge, await loadPool(challenge.league, isCup, ENGINE_VERSION), ENGINE_VERSION)
    const { slots } = plain.draft.formation
    const serverPools = await serverPoolsFor(challenge)
    let otherScores = 0
    for (const [from, to] of offeredMoves(plain.draft).filter(([a, b]) => slots[a].pos === slots[b].pos)) {
      const replayed = replayDraftTraceOps(dailyDraft(challenge, await loadChallengePool(challenge)), [...plain.trace.d, ['s', from, to]], 'draft')
      if (!replayed.ok) throw new Error(replayed.reason)
      const run = { trace: appendDailyTraceSwap(plain.trace, from, to), draft: replayed.draft }
      expect(dailyTraceSeedKey(run.trace)).toBe(dailyTraceEntrySlotSeedKey(run.trace))
      const older = await entrySlotScoreOf(challenge, run, ENGINE_VERSION)
      const current = await entrySlotScoreOf(challenge, plain, ENGINE_VERSION)
      if (JSON.stringify(older) !== JSON.stringify(current)) otherScores++
      for (const score of [older, current]) {
        expect(await verifyServerDailyChallengeReplay(rowFor(challenge, score, run.trace.u), run.trace, { paidEntitled: false }, serverPools))
          .toEqual({ status: 'match', score })
      }
    }
    expect(otherScores).toBeGreaterThan(0)
  })

  it('leaves a run indeterminate when the entry-slot replay cannot finish, even if the new campaign contradicts its score', async () => {
    const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate('2026-12-05'))
    const { trace, score } = await playDailyWithMoves(challenge, { seed: 1 })
    expect(dailyTraceSeedKey(trace)).not.toBe(dailyTraceEntrySlotSeedKey(trace))
    let reads = 0
    let available = Infinity
    const pools: ReplayPoolSource = {
      pool(league, isCup) {
        if (++reads > available) throw new MissingReplayPool(replayPoolKey(league, isCup))
        return clientReplayPools.pool(league, isCup)
      },
    }
    const verify = (points: number) => {
      reads = 0
      return verifyDailyChallengeReplayFromPools(rowFor(challenge, { ...score, points }, trace.u), trace, { paidEntitled: false }, pools)
    }
    // An accepted run reads the pools of one replay: with no more than those, only the second one fails.
    expect(await verify(score.points)).toEqual({ status: 'match', score })
    const readsOfOneReplay = reads
    expect(await verify(999)).toEqual({ status: 'mismatch', reason: 'score:points', score })
    expect(reads).toBe(2 * readsOfOneReplay)
    available = readsOfOneReplay
    expect(await verify(score.points)).toEqual({ status: 'match', score })
    const unfinished = await verify(999)
    expect(unfinished.status).toBe('indeterminate')
    expect(unfinished).toMatchObject({ reason: expect.stringContaining('pool-data:') })
  })

  it('reads the final slot of every signing through any chain of moves', () => {
    const key = (d: DraftRunOp[]) => dailyTraceSeedKey({ ...createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 }), d })
    // Into an open slot, whose old slot another player takes later.
    expect(key([['p', 4, 1], ['s', 1, 2], ['r'], ['p', 6, 1]])).toBe(key([['p', 4, 2], ['r'], ['p', 6, 1]]))
    // Three players in a ring, by exchanges.
    expect(key([['p', 4, 1], ['p', 5, 2], ['p', 6, 3], ['s', 1, 2], ['s', 2, 3]])).toBe(key([['p', 4, 3], ['p', 5, 1], ['p', 6, 2]]))
    // Two slots of one position are one place, in the order of the signings.
    expect(key([['p', 4, 3], ['p', 5, 2]])).toBe(key([['p', 4, 2], ['p', 5, 3]]))
    expect(key([['p', 4, 2], ['p', 5, 3], ['s', 2, 3]])).toBe(key([['p', 4, 2], ['p', 5, 3]]))
    expect(key([['p', 5, 2], ['p', 4, 3]])).not.toBe(key([['p', 4, 2], ['p', 5, 3]]))
    // Another line-up, or another re-roll, is another key.
    expect(key([['p', 4, 1], ['s', 1, 2]])).not.toBe(key([['p', 4, 1]]))
    expect(key([['r'], ['p', 4, 1], ['s', 1, 2]])).not.toBe(key([['p', 4, 2]]))
  })

  it('writes a move to the stage it belongs to, and says when the trace has no room left for another', () => {
    let trace = createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 })
    trace = appendDailyTracePick(trace, 2, 3)
    trace = appendDailyTraceSwap(trace, 3, 2)
    expect(trace.d).toEqual([['p', 2, 3], ['s', 3, 2]])
    expect(trace.w).toBeUndefined()
    trace = appendDailyTraceSwap(trace, 1, 4, 'worldCup')
    expect(trace.d).toEqual([['p', 2, 3], ['s', 3, 2]])
    expect(trace.w).toEqual([['s', 1, 4]])
    // The seed of the matches reads the slot the player ends in, never the way there.
    expect(dailyTraceSeedKey(trace)).toBe('{"v":1,"f":"4-3-3","s":"balanced","a":1,"d":[["p",2,2]]}')
    expect(dailyTraceEntrySlotSeedKey(trace)).toBe('{"v":1,"f":"4-3-3","s":"balanced","a":1,"d":[["p",2,3]]}')
    expect(dailyTraceSeedKey(appendDailyTraceSwap(appendDailyTraceSwap(trace, 2, 3), 3, 2))).toBe(dailyTraceSeedKey(trace))
    expect(dailyTraceSeedKey(appendDailyTracePick(trace, 0, 0))).not.toBe(dailyTraceSeedKey(trace))

    // No trace (a solo campaign): no server replay, no cap.
    expect(dailyTraceAllowsSwap(null)).toBe(true)
    expect(dailyTraceAllowsSwap(undefined, 'worldCup')).toBe(true)
    let full = createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 })
    for (let i = 0; i < DRAFT_TRACE_SWAPS_MAX - 1; i++) full = appendDailyTraceSwap(full, 2, 3)
    expect(dailyTraceAllowsSwap(full)).toBe(true)
    full = appendDailyTraceSwap(full, 2, 3)
    expect(dailyTraceAllowsSwap(full)).toBe(false)
    // Each draft has its own trace and its own count.
    expect(dailyTraceAllowsSwap(full, 'worldCup')).toBe(true)
    expect(dailyTraceAllowsSwap({ ...full, w: 'decline' }, 'worldCup')).toBe(true)
    expect(dailyTraceAllowsSwap({ ...full, w: full.d }, 'worldCup')).toBe(false)
    // With every move spent the trace still holds a whole draft: 11 signings, 4 re-rolls.
    expect(full.d.length + 11 + rerollBudget(false, true).total).toBeLessThanOrEqual(80)
  })
})

// Clients before the fix wrote every tap on the re-roll button to the trace, also the ones that found
// no other club in the pot and changed nothing. Only a re-roll that drew a squad costs a credit.
describe('re-rolls that drew no squad in a Daily trace', () => {
  // The 20 clubs of this day make pots of 5, so a pot runs out of other clubs inside the draft.
  const SMALL_POOL_DAY = dailyDuelDayIndexForDate('2026-07-25')

  /**
   * The day as a client before the fix plays it: `effective` re-rolls as soon as they draw a squad,
   * then `empty` taps where the pot has no other club, all of them in the trace.
   */
  async function playWithRerolls(options: { effective: number; empty: number; credits: number }) {
    const challenge = dailyChallengeFor('br', SMALL_POOL_DAY)
    const pool = await loadChallengePool(challenge)
    const encyclopedia = challenge.encyclopedia ?? false
    const formation = FORMATIONS.find((f) => f.id === challenge.formationId)!
    let draft = startDailyDuelDraft(pool, formation, mulberry32(challenge.seed), resolveDailyDuel(challenge.dayIndex, pool),
      options.credits, challenge.stars, potPicksFor(challenge.mode), 0)
    let trace = markDailyTraceDuelChoicePending(createDailyChallengeTrace({
      formationId: challenge.formationId, style: challenge.style, attempt: 1, encyclopedia,
    }))
    let { effective, empty } = options
    while (!isDraftDone(draft)) {
      while (effective > 0 && reroll(draft) !== draft) {
        trace = appendDailyTraceReroll(trace)
        draft = reroll(draft)
        effective--
      }
      while (empty > 0 && draft.rerolls > 0 && reroll(draft) === draft) {
        trace = appendDailyTraceReroll(trace)
        empty--
      }
      const [chosen] = draft.current.players
        .map((player, index) => ({ player, index, slots: eligibleSlotsFor(player, draft) }))
        .filter((candidate) => candidate.slots.length > 0)
        .sort((a, b) => b.player.overall - a.player.overall)
      trace = appendDailyTracePick(trace, chosen.index, chosen.slots[0])
      draft = pickPlayer(draft, chosen.player, chosen.slots[0])
    }
    expect({ effective, empty }).toEqual({ effective: 0, empty: 0 })

    const cfg: GameConfig = {
      league: challenge.league, mode: challenge.mode, formationId: challenge.formationId, style: challenge.style,
      teamName: 'Small pool XI', encyclopedia, manager: false, stars: challenge.stars,
      paid: false, seed: challenge.seed, daily: challenge.number, dailyAttempt: 1,
    }
    const xi = xiFromDraft(draft)
    const built = await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi, undefined, trace)
    while (built.season.phase === 'league') playLeagueRound(built.season, built.liveRng!)
    const score = seasonClientScore(built.season)
    const row = rowFor(challenge, score, trace.u)
    const serverPools: ReplayPoolData = {
      engineVersion: ENGINE_VERSION, pool: 'br', pools: { [replayPoolKey(challenge.league, false)]: pool },
    }
    const verify = async (paidEntitled: boolean) => {
      const server = await verifyServerDailyChallengeReplay(row, trace, { paidEntitled }, serverPools)
      expect(await verifyDailyChallengeReplay(row, trace, { paidEntitled })).toEqual(server)
      return server
    }
    return { trace, score, verify }
  }

  const free = rerollBudget(false, false).total
  const member = rerollBudget(false, true).total

  it('accepts the honest score of a free player with empty taps over every budget, up to the ceiling', async () => {
    const run = await playWithRerolls({ effective: 1, empty: DAILY_NO_EFFECT_REROLLS_MAX, credits: free })
    expect(run.trace.d.filter((op) => op[0] === 'r').length).toBeGreaterThan(member)
    expect(await run.verify(false)).toEqual({ status: 'match', score: run.score })
  })

  it('refuses one empty tap over the ceiling, whatever the score and the membership', async () => {
    // Each tap is another seed of the matches for the same eleven.
    const run = await playWithRerolls({ effective: 0, empty: DAILY_NO_EFFECT_REROLLS_MAX + 1, credits: free })
    for (const paidEntitled of [false, true]) {
      expect(await run.verify(paidEntitled)).toEqual({ status: 'mismatch', reason: 'draft:no-effect-rerolls' })
    }
  })

  it('refuses a re-roll while the Duel waits for its choice', async () => {
    const run = await playWithRerolls({ effective: 0, empty: 0, credits: free })
    expect(await run.verify(false)).toEqual({ status: 'match', score: run.score })
    run.trace.d.unshift(['r'])
    for (const paidEntitled of [false, true]) {
      expect(await run.verify(paidEntitled)).toEqual({ status: 'mismatch', reason: 'draft:reroll-before-duel' })
    }
  })

  it('does not ask for a membership when only the empty taps pass the free budget', async () => {
    const run = await playWithRerolls({ effective: free - 1, empty: 2, credits: free })
    expect(run.trace.d.filter((op) => op[0] === 'r')).toHaveLength(member)
    expect(await run.verify(false)).toEqual({ status: 'match', score: run.score })
  })

  it('still asks for the membership when the re-rolls that drew a squad pass the free budget', async () => {
    const run = await playWithRerolls({ effective: member, empty: 0, credits: member })
    expect(await run.verify(false)).toEqual({ status: 'indeterminate', reason: 'membership-unconfirmed' })
    expect(await run.verify(true)).toEqual({ status: 'match', score: run.score })
  })

  it('still refuses more re-rolls that drew a squad than any budget has', async () => {
    const run = await playWithRerolls({ effective: member + 1, empty: 0, credits: member + 1 })
    for (const paidEntitled of [false, true]) {
      expect(await run.verify(paidEntitled)).toEqual({ status: 'mismatch', reason: 'draft:reroll-budget' })
    }
  })

  it('counts the World Cup call-up on its own, with the same rule', async () => {
    const challenge = dailyChallengeFor('season', DAILY_DUEL_CUTOVER_DAY_INDEX - 2)
    const { trace, score } = await playRealSeasonDaily(challenge, {
      encyclopedia: false, paid: true, mainRerolls: 1, attempt: 1, worldCup: { rerolls: member },
    })
    const row = rowFor(challenge, score)
    expect(await verifyDailyChallengeReplay(row, trace, { paidEntitled: false }))
      .toEqual({ status: 'indeterminate', reason: 'membership-unconfirmed' })
    const over = { ...trace, w: [['r'] as ['r'], ...(trace.w as Exclude<typeof trace.w, 'decline' | undefined>)] }
    expect(await verifyDailyChallengeReplay(row, over, { paidEntitled: true }))
      .toEqual({ status: 'mismatch', reason: 'worldCup:reroll-budget' })
  })

  it('puts the same ceiling on the empty taps of the World Cup call-up', async () => {
    const challenge = dailyChallengeFor('season', DAILY_DUEL_CUTOVER_DAY_INDEX - 2)
    const { trace, score } = await playRealSeasonDaily(challenge, {
      encyclopedia: false, paid: false, mainRerolls: 0, attempt: 1, worldCup: { rerolls: 0 },
    })
    const row = rowFor(challenge, score)
    // The real World Cup pots never run out in a call-up, so this one has one club per signing, each
    // a copy of the same squad: the last signing has no other club to draw.
    const formation = FORMATIONS.find((f) => f.id === challenge.formationId)!
    const lineupOf = (squad: Squad) => formation.slots.reduce<number[]>((chosen, slot) => {
      const index = squad.players.findIndex((player, i) => !chosen.includes(i) && player.pos.includes(slot.pos))
      return index < 0 ? chosen : [...chosen, index]
    }, [])
    const nation = (await loadPool('wc2026', false, ENGINE_VERSION)).find((squad) => lineupOf(squad).length === formation.slots.length)!
    const nations = formation.slots.map((_, copy) => ({
      ...nation,
      id: `${nation.id}-${copy}`,
      players: nation.players.map((player) => ({ ...player, name: `${player.name} ${copy}` })),
    }))
    const pools: ReplayPoolSource = {
      pool: (league, isCup) => league === 'wc2026' ? nations : clientReplayPools.pool(league, isCup),
    }
    const picks = lineupOf(nation).map((player, slot): ['p', number, number] => ['p', player, slot])
    const verify = (emptyTaps: number, claimed: DailyReplayScoreRow) => verifyDailyChallengeReplayFromPools(claimed, {
      ...trace,
      w: [...picks.slice(0, -1), ...Array.from({ length: emptyTaps }, () => ['r']), ...picks.slice(-1)],
    }, { paidEntitled: false }, pools)

    const without = await verify(0, row)
    if (!('score' in without) || !without.score) throw new Error(`the call-up did not replay: ${JSON.stringify(without)}`)
    const honest = rowFor(challenge, without.score)
    expect(await verify(DAILY_NO_EFFECT_REROLLS_MAX, honest)).toEqual({ status: 'match', score: without.score })
    expect(await verify(DAILY_NO_EFFECT_REROLLS_MAX + 1, honest))
      .toEqual({ status: 'mismatch', reason: 'worldCup:no-effect-rerolls' })
  })
})
