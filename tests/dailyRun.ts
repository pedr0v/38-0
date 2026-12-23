// A Daily of a day, played and scored as the app does it, for tests that need a real trace and the
// score its replay gives (tests/engine-editions.test.ts, tests/daily-challenge-submit-behavior.test.ts).
import { expect } from 'vitest'
import { getPool, loadPool } from '../src/data/squads'
import {
  appendDailyTracePick,
  appendDailyTraceSwap,
  createDailyChallengeTrace,
  markDailyTraceDuelChoicePending,
  type DailyChallengeTrace,
} from '../src/dailyLeaderboard'
import { resolveDailyDuel, resolveDailyExtraDuel, type DailyChallenge } from '../src/engine/daily'
import {
  REPLAY_POOL_CONFIGS,
  buildUserTeam,
  entrySlotLiveRng,
  replayPoolKey,
  requiredPoolsForGroup,
  verifyDailyChallengeReplay,
  xiFromDraft,
  type DailyReplayScore,
  type DailyReplayScoreRow,
  type ReplayPoolSource,
} from '../src/engine/dailyReplay'
import {
  eligibleSlotsFor,
  isDraftDone,
  pickPlayer,
  potPicksFor,
  rerollBudget,
  startDailyDuelDraft,
  type DraftState,
} from '../src/engine/draft'
import {
  playGroupRound,
  playLeagueRound,
  playPlayoffLeg,
  playSeasonRound,
  seasonTrophyCount,
  userRecord,
  type SeasonState,
  type UserMatch,
} from '../src/engine/season'
import { sortTable, type XIEntry } from '../src/engine/sim'
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32, type Rng } from '../src/engine/rng'
import { buildSeasonFlow } from '../src/gameFlow'
import type { GameConfig } from '../src/screens/Home'
import { playDraftWithSwaps } from './draftSwapRun'

type Squads = ReturnType<typeof getPool>

// The Daily of a day, played as the client plays it: duel side A, then the best eligible player of
// every offer. Returns the trace and the draft. With `moveSeed` the player also moves his signings
// around after each one ("drag to swap"), and every move goes to the trace. The extra of a day has a
// Duel of its own: `slot` says which of the two `challenge` is.
export function playDaily(challenge: DailyChallenge, pool: Squads, engineVersion: number, moveSeed?: number, slot: 'main' | 'extra' = 'main'): { trace: DailyChallengeTrace; draft: DraftState } {
  const formation = FORMATIONS.find((item) => item.id === challenge.formationId)!
  const budget = rerollBudget(false, false)
  let draft = startDailyDuelDraft(pool, formation, mulberry32(challenge.seed),
    slot === 'extra' ? resolveDailyExtraDuel(challenge.dayIndex, pool) : resolveDailyDuel(challenge.dayIndex, pool),
    budget.total, challenge.stars, potPicksFor(challenge.mode), budget.adGated, engineVersion)
  let trace = markDailyTraceDuelChoicePending(createDailyChallengeTrace({
    formationId: challenge.formationId, style: challenge.style, attempt: 1, encyclopedia: challenge.encyclopedia === true,
  }))
  if (moveSeed !== undefined) {
    const run = playDraftWithSwaps(draft, {
      seed: moveSeed,
      record: (op) => {
        if (op[0] === 'p') trace = appendDailyTracePick(trace, op[1], op[2])
        else if (op[0] === 's') trace = appendDailyTraceSwap(trace, op[1], op[2])
      },
    })
    return { trace, draft: run.draft }
  }
  let guard = 0
  while (!isDraftDone(draft) && guard++ < 40) {
    const options = draft.current.players
      .map((player, index) => ({ player, index, slots: eligibleSlotsFor(player, draft) }))
      .filter((option) => option.slots.length > 0)
      .sort((a, b) => b.player.overall - a.player.overall)
    const chosen = guard === 1 ? options.find((option) => option.index === 0)! : options[0]
    trace = appendDailyTracePick(trace, chosen.index, chosen.slots[0])
    draft = pickPlayer(draft, chosen.player, chosen.slots[0])
  }
  expect(isDraftDone(draft)).toBe(true)
  return { trace, draft }
}

/** The pools the replay of a Daily reads, as the client holds them. */
export async function replayPoolsFor(challenge: DailyChallenge, engineVersion: number): Promise<ReplayPoolSource> {
  for (const requirement of requiredPoolsForGroup(challenge.group as keyof typeof REPLAY_POOL_CONFIGS)) {
    await loadPool(requirement.league, requirement.isCup, engineVersion)
  }
  return {
    engineVersion,
    pool: (league, isCup) => getPool(league, isCup, engineVersion),
  }
}

/**
 * The object daily-challenge-submit downloads from the `replay-pools` bucket for a pool group
 * (scripts/build-engine-bundle.mjs writes one per group and version).
 */
export async function replayPoolObjectFor(group: keyof typeof REPLAY_POOL_CONFIGS, engineVersion: number): Promise<{
  engineVersion: number
  pool: string
  pools: Record<string, Squads>
}> {
  const pools: Record<string, Squads> = {}
  for (const requirement of requiredPoolsForGroup(group)) {
    pools[replayPoolKey(requirement.league, requirement.isCup)] = await loadPool(requirement.league, requirement.isCup, engineVersion)
  }
  return { engineVersion, pool: group, pools }
}

export type DailyRunRow = Omit<DailyReplayScoreRow, keyof DailyReplayScore>

/** The score the replay of a trace gives: what an honest client sends with it. */
export async function replayedScoreOf(row: DailyRunRow, trace: DailyChallengeTrace, pools: ReplayPoolSource): Promise<DailyReplayScore> {
  const unscored: DailyReplayScoreRow = {
    ...row, points: 0, wins: 0, draws: 0, losses: 0, goalDifference: 0, finalPosition: null, wonTitle: false, isPerfect: false,
  }
  const replayed = await verifyDailyChallengeReplay(unscored, trace, { paidEntitled: false }, pools)
  if (replayed.status !== 'mismatch' || !replayed.score) throw new Error(`expected a replayed score, got ${JSON.stringify(replayed)}`)
  return replayed.score
}

function scoreForClientMatch(m: UserMatch): [number, number] {
  return m.home ? [m.score.homeGoals, m.score.awayGoals] : [m.score.awayGoals, m.score.homeGoals]
}

// The Daily score exactly as Season.tsx computes it for submitDailyChallengeScoreWithRetry.
export function seasonClientScore(season: SeasonState): DailyReplayScore {
  const rec = userRecord(season)
  const goals = season.history.reduce(
    (acc, m) => {
      const [gf, ga] = scoreForClientMatch(m)
      return { gf: acc.gf + gf, ga: acc.ga + ga }
    },
    { gf: 0, ga: 0 },
  )
  const table = sortTable(season.table)
  const userTableRow = season.table[season.userIndex]
  const hasLeagueTable = !!userTableRow && userTableRow.w + userTableRow.d + userTableRow.l > 0
  const finalPosition = hasLeagueTable ? table.findIndex((r) => r.team === season.userIndex) + 1 : 0
  const wonTitle = season.phase === 'champion' || seasonTrophyCount(season) > 0
  return {
    points: rec.w * 3 + rec.d,
    wins: rec.w,
    draws: rec.d,
    losses: rec.l,
    goalDifference: goals.gf - goals.ga,
    finalPosition: finalPosition || null,
    wonTitle,
    isPerfect: season.phase === 'champion' && rec.l === 0 && rec.d === 0,
  }
}

/** Plays a campaign with no call-up to its end, as the season screen does. */
export function playCampaign(season: SeasonState, rng: Rng): void {
  let guard = 0
  while (season.phase === 'league' || season.phase === 'playoffs') {
    if (++guard > 240) throw new Error('Campaign did not finish')
    if (season.phase === 'playoffs') playPlayoffLeg(season, rng)
    else if (season.mode === 'champions') playSeasonRound(season, rng)
    else if (['worldcup', 'euro', 'copaamerica', 'clubworldcup', 'libertadores', 'sudamericana'].includes(season.mode)) playGroupRound(season, rng)
    else playLeagueRound(season, rng)
  }
  expect(['champion', 'eliminated', 'failed']).toContain(season.phase)
}

/**
 * The run of playDaily by a player who signs the same players the other way round inside each
 * position: the last ZAG slot where the run took the first one. No move, the same team.
 */
export function signedIntoOtherSlots(run: { trace: DailyChallengeTrace; draft: DraftState }): { trace: DailyChallengeTrace; draft: DraftState } {
  const { slots } = run.draft.formation
  const mirrored = slots.map(({ pos }, slot) => {
    const same = slots.flatMap((other, index) => (other.pos === pos ? [index] : []))
    return same[same.length - 1 - same.indexOf(slot)]
  })
  return {
    trace: { ...run.trace, d: run.trace.d.map((op) => (op[0] === 'p' ? ['p', op[1], mirrored[op[2]]] : op)) },
    draft: { ...run.draft, picks: mirrored.map((slot) => run.draft.picks[slot]) },
  }
}

/** The season and the match dice a build up to 841decc0 gives a run: the XI by slot, the seed of the entry slots. */
export async function buildEntrySlotSeason(cfg: GameConfig, xi: XIEntry[], trace: DailyChallengeTrace): Promise<{ season: SeasonState; liveRng: Rng }> {
  const { season } = await buildSeasonFlow(cfg, buildUserTeam(cfg, xi), xi)
  return { season, liveRng: entrySlotLiveRng(cfg, trace) }
}

/** The score a build up to 841decc0 gives a run of playDaily. */
export async function entrySlotScoreOf(challenge: DailyChallenge, run: { trace: DailyChallengeTrace; draft: DraftState }, engineVersion: number): Promise<DailyReplayScore> {
  const cfg: GameConfig = {
    league: challenge.league, mode: challenge.mode, formationId: challenge.formationId, style: challenge.style,
    teamName: 'Older build XI', encyclopedia: challenge.encyclopedia === true, manager: false, stars: challenge.stars,
    paid: false, seed: challenge.seed, daily: challenge.number, dailyAttempt: 1, engineVersion,
  }
  const xi = xiFromDraft(run.draft)
  const built = await buildEntrySlotSeason(cfg, xi, run.trace)
  playCampaign(built.season, built.liveRng)
  return seasonClientScore(built.season)
}
