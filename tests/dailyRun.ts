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
  replayPoolKey,
  requiredPoolsForGroup,
  verifyDailyChallengeReplay,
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
import { FORMATIONS } from '../src/engine/formations'
import { mulberry32 } from '../src/engine/rng'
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
