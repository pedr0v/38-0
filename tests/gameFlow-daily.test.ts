// @vitest-environment jsdom
import './dom-setup'
import { afterEach, describe, expect, it } from 'vitest'

import { dailyDuelDayIndexForDate, dailyDuelExtraDayIndexForDate } from '../src/data/dailyDuels'
import {
  DAILY_DUEL_EXTRA_FIRST_DAY_INDEX,
  dailyChallengeFor,
  dailyEncyclopediaForChallenge,
  dailyExtraChallengeFor,
  type DailyChallenge,
} from '../src/engine/daily'
import { dailyTraceSeedKey, requiredPoolsFor, verifyDailyChallengeReplay } from '../src/engine/dailyReplay'
import { eligibleSlotsFor, isDraftDone, pickPlayer, type DraftState } from '../src/engine/draft'
import { PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { dailyArchiveConfig } from '../src/dailyArchive'
import {
  appendDailyTracePick,
  createDailyChallengeTrace,
  dailyChallengeDateIso,
  pendingDailySubmissions,
  type DailyChallengeTrace,
} from '../src/dailyLeaderboard'
import { dailyRematchConfig } from '../src/dailyRematch'
import { DAILY_REPLAY_ATTEMPT } from '../src/dailyReplayRun'
import { buildSeasonFlow, buildUserTeam, engineVersionForNewGame, startDraftFlow, xiFromDraft } from '../src/gameFlow'
import {
  dailyAttemptsToday,
  loadDailyPlayed,
  loadDailyStreak,
  loadDraftSnapshot,
  rankedDailyRunInProgress,
} from '../src/persistence'
import { RECORDS_CHANGED } from '../src/records'
import type { GameConfig } from '../src/screens/Home'

function configFor(challenge: DailyChallenge, dailySlot?: 'x'): GameConfig {
  return {
    league: challenge.league,
    mode: challenge.mode,
    formationId: challenge.formationId,
    style: challenge.style,
    teamName: 'Test XI',
    encyclopedia: false,
    manager: false,
    stars: false,
    seed: challenge.seed,
    daily: challenge.number,
    ...(dailySlot === 'x' ? { dailySlot } : {}),
  }
}

async function openingDuel(challenge: DailyChallenge, dailySlot?: 'x') {
  const cfg = configFor(challenge, dailySlot)
  const trace = createDailyChallengeTrace({
    formationId: challenge.formationId,
    style: challenge.style,
    attempt: 1,
  })
  const started = await startDraftFlow(cfg, false, trace, `game-flow-${dailySlot ?? 'main'}`)
  expect(started.draft?.dailyDuel).toBeTruthy()
  return started.draft!.dailyDuel!
}

describe('Daily Duel draft flow', () => {
  afterEach(() => localStorage.clear())

  it('uses the shared replay pool rule for the Daily draft', () => {
    const challenge = dailyChallengeFor('wc', DAILY_DUEL_EXTRA_FIRST_DAY_INDEX)
    expect(requiredPoolsFor(configFor(challenge))).toEqual([
      { league: challenge.league, isCup: false },
    ])
  })

  it('opens the 2026-07-18 Main and Extra slots with their own scheduled pair', async () => {
    const mainChallenge = dailyChallengeFor('wc', DAILY_DUEL_EXTRA_FIRST_DAY_INDEX)
    const extraChallenge = dailyExtraChallengeFor(DAILY_DUEL_EXTRA_FIRST_DAY_INDEX)
    expect(extraChallenge).not.toBeNull()
    if (!extraChallenge) throw new Error('expected extra challenge')

    const main = await openingDuel(mainChallenge)
    const extra = await openingDuel(extraChallenge, 'x')

    expect([main.A.name, main.B.name]).toEqual(['Enzo Fernández', 'Rodri'])
    expect([extra.A.name, extra.B.name]).toEqual(['Jude Bellingham', 'Kylian Mbappé'])
  })

  it('opens the 2026-07-19 Extra draft with Messi versus Cristiano at fixed 96 OVR', async () => {
    const dayIndex = dailyDuelExtraDayIndexForDate('2026-07-19')
    const extraChallenge = dailyExtraChallengeFor(dayIndex)
    expect(extraChallenge).not.toBeNull()
    if (!extraChallenge) throw new Error('expected extra challenge')

    const extra = await openingDuel(extraChallenge, 'x')

    expect([extra.A.name, extra.B.name]).toEqual(['Lionel Messi', 'Cristiano Ronaldo'])
    expect([extra.A.overall, extra.B.overall]).toEqual([96, 96])
  })
})

// The archive of past Dailies (a Patrono perk) starts the Daily of a past day as a replay
// (src/dailyReplayRun.ts). The engine must deal that replay exactly what the ranked Daily of the
// day dealt (the draft, the duel, the field and the draw) and nothing of it may count.
describe('a past Daily replayed from the archive', () => {
  afterEach(() => localStorage.clear())

  // A scheduled duel with Stars and Encyclopedia, a cup day (two pools), a Stars fallback duel
  // and a 2026 World Cup day.
  const DAYS = ['2026-10-10', '2026-10-22', '2026-11-19', '2026-11-17']

  /** The config of the ranked Daily of a day, as the Home builds it and App stamps it. */
  function rankedConfig(challenge: DailyChallenge, attempt: number): GameConfig {
    const config: GameConfig = {
      league: challenge.league,
      mode: challenge.mode,
      formationId: challenge.formationId,
      style: challenge.style,
      teamName: 'Test XI',
      encyclopedia: dailyEncyclopediaForChallenge(challenge, false),
      manager: false,
      stars: challenge.stars,
      seed: challenge.seed,
      daily: challenge.number,
      dailyAttempt: attempt,
    }
    return { ...config, paid: true, engineVersion: engineVersionForNewGame(config) }
  }

  function archiveConfig(challenge: DailyChallenge): GameConfig {
    const config = dailyArchiveConfig(challenge, 'Test XI')
    return { ...config, paid: true, engineVersion: engineVersionForNewGame(config) }
  }

  const traceFor = (config: GameConfig) => createDailyChallengeTrace({
    formationId: config.formationId,
    style: config.style,
    attempt: config.dailyAttempt,
    encyclopedia: config.encyclopedia,
  })

  /** Side A of the duel, then the best player on offer at every step. */
  function playDraft(start: DraftState, startTrace: DailyChallengeTrace) {
    let draft = start
    let trace = startTrace
    let guard = 0
    while (!isDraftDone(draft) && guard++ < 40) {
      const candidates = draft.current.players
        .map((player, index) => ({ player, index, slots: eligibleSlotsFor(player, draft) }))
        .filter((candidate) => candidate.slots.length > 0)
      const chosen = guard === 1 ? candidates[0] : [...candidates].sort((a, b) => b.player.overall - a.player.overall)[0]
      trace = appendDailyTracePick(trace, chosen.index, chosen.slots[0])
      draft = pickPlayer(draft, chosen.player, chosen.slots[0])
    }
    expect(isDraftDone(draft)).toBe(true)
    return { draft, trace }
  }

  async function startBoth(date: string) {
    const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate(date))
    const ranked = rankedConfig(challenge, 1)
    const archive = archiveConfig(challenge)
    const rankedTrace = traceFor(ranked)
    const archiveTrace = traceFor(archive)
    const rankedStart = await startDraftFlow(ranked, true, rankedTrace, 'ranked-player')
    const archiveStart = await startDraftFlow(archive, true, archiveTrace, 'archive-player')
    return { challenge, ranked, archive, rankedTrace, archiveTrace, rankedStart, archiveStart }
  }

  it.each(DAYS)('deals the draft, the duel, the field and the draw of the ranked Daily of %s', async (date) => {
    const { challenge, ranked, archive, rankedTrace, archiveTrace, rankedStart, archiveStart } = await startBoth(date)

    // The same day, on the engine version and the squads of that day.
    expect(archive).toMatchObject({ daily: challenge.number, seed: challenge.seed, dailyReplay: 'archive' })
    expect(archive.engineVersion).toBe(ranked.engineVersion)
    expect(archive.engineVersion).toBe(PREVIOUS_ENGINE_VERSION)

    // The opening deal: the duel on the table, the squads behind it and the re-rolls.
    expect(archiveStart.draft?.dailyDuel).toBeTruthy()
    expect(archiveStart.draft).toEqual(rankedStart.draft)

    // The same picks reach the same XI, and that XI meets the same opponents in the same draw.
    const rankedDraft = playDraft(rankedStart.draft!, rankedTrace)
    const archiveDraft = playDraft(archiveStart.draft!, archiveTrace)
    expect(archiveDraft.draft).toEqual(rankedDraft.draft)
    expect(archiveDraft.trace.d).toEqual(rankedDraft.trace.d)
    expect(archiveDraft.trace.u).toBe('A')
    const xi = xiFromDraft(rankedDraft.draft)
    const rankedSeason = await buildSeasonFlow(ranked, buildUserTeam(ranked, xi), xi, undefined, rankedDraft.trace)
    const archiveSeason = await buildSeasonFlow(archive, buildUserTeam(archive, xi), xi, undefined, archiveDraft.trace)
    expect({ ...archiveSeason.season, id: 0 }).toEqual({ ...rankedSeason.season, id: 0 })
  })

  it('plays the matches with dice of its own, never those of a ranked attempt', async () => {
    const { challenge, ranked, archive, rankedTrace, archiveTrace, rankedStart, archiveStart } = await startBoth(DAYS[0])
    const picks = playDraft(rankedStart.draft!, rankedTrace)
    const replay = playDraft(archiveStart.draft!, archiveTrace)
    const xi = xiFromDraft(picks.draft)
    const dice = async (config: GameConfig, trace: DailyChallengeTrace) => {
      const built = await buildSeasonFlow(config, buildUserTeam(config, xi), xi, undefined, trace)
      return Array.from({ length: 6 }, () => built.liveRng!())
    }
    const second = rankedConfig(challenge, 2)
    const secondTrace = { ...picks.trace, a: 2 }
    const archiveDice = await dice(archive, replay.trace)
    // The trace of a replay carries the attempt no ranked run has, and the dice follow the trace.
    expect(replay.trace.a).toBe(DAILY_REPLAY_ATTEMPT)
    expect(dailyTraceSeedKey(replay.trace)).not.toBe(dailyTraceSeedKey(picks.trace))
    expect(archiveDice).not.toEqual(await dice(ranked, picks.trace))
    expect(archiveDice).not.toEqual(await dice(second, secondTrace))
    // A replay is deterministic too: the same picks play the same matches again.
    expect(archiveDice).toEqual(await dice(archive, replay.trace))
  })

  it('uses no attempt, moves no streak and leaves a draft that resumes as a replay', async () => {
    let cloudSignals = 0
    const onChange = () => { cloudSignals += 1 }
    window.addEventListener(RECORDS_CHANGED, onChange)
    try {
      const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate(DAYS[2]))
      const archive = archiveConfig(challenge)
      const started = await startDraftFlow(archive, true, traceFor(archive), 'archive-player')

      expect(started.daily).toBeUndefined()
      expect(dailyAttemptsToday(challenge.group, challenge.dayIndex, 'archive-player')).toBe(0)
      expect(loadDailyPlayed('archive-player')).toEqual({})
      expect(loadDailyStreak('archive-player')).toEqual({ current: 0, best: 0, last: -1 })
      expect(pendingDailySubmissions('archive-player')).toEqual([])
      // Nothing asked the cloud layer to push.
      expect(cloudSignals).toBe(0)
      // The draft is resumable, and resumes as what it is.
      expect(loadDraftSnapshot('archive-player')?.config).toMatchObject({ daily: challenge.number, dailyReplay: 'archive' })
      expect(rankedDailyRunInProgress('archive-player')).toBe(false)

      // The ranked Daily of the same day, for contrast: one attempt, the streak and the signal.
      const ranked = rankedConfig(challenge, 1)
      const rankedStart = await startDraftFlow(ranked, true, traceFor(ranked), 'ranked-player')
      expect(rankedStart.daily).toEqual({ group: challenge.group, streak: 1 })
      expect(dailyAttemptsToday(challenge.group, challenge.dayIndex, 'ranked-player')).toBe(1)
      expect(loadDailyStreak('ranked-player').last).toBe(challenge.dayIndex)
      expect(cloudSignals).toBe(1)
      expect(rankedDailyRunInProgress('ranked-player')).toBe(true)
    } finally {
      window.removeEventListener(RECORDS_CHANGED, onChange)
    }
  })

  // A friend's rematch (src/dailyRematch.ts) is the other kind of replay: the friend, a free
  // account or a member, gets the deal of the ranked Daily of that day, and nothing of it counts.
  function rematchConfig(challenge: DailyChallenge, paid: boolean): GameConfig {
    const config = dailyRematchConfig({ id: 'rematch-1', rival: { userKey: 'ab'.repeat(32), displayName: 'Fulano' } }, challenge, 'Test XI')
    return { ...config, paid, engineVersion: engineVersionForNewGame(config) }
  }

  it.each(DAYS)('deals a friend\'s rematch of %s what the ranked Daily of the day dealt, to a free account and to a member', async (date) => {
    const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate(date))
    for (const paid of [false, true]) {
      localStorage.clear()
      const ranked = { ...rankedConfig(challenge, 1), paid }
      const rematch = rematchConfig(challenge, paid)
      expect(rematch).toMatchObject({
        daily: challenge.number, seed: challenge.seed, dailyReplay: 'rematch', dailyAttempt: DAILY_REPLAY_ATTEMPT,
        dailyRematch: { id: 'rematch-1', rivalName: 'Fulano' }, engineVersion: ranked.engineVersion,
      })
      const rankedTrace = traceFor(ranked)
      const rematchTrace = traceFor(rematch)
      const rankedStart = await startDraftFlow(ranked, paid, rankedTrace, 'ranked-player')
      const rematchStart = await startDraftFlow(rematch, paid, rematchTrace, 'rematch-player')

      // The opening deal, then the same picks to the same XI, the same opponents and the same draw.
      expect(rematchStart.draft?.dailyDuel).toBeTruthy()
      expect(rematchStart.draft).toEqual(rankedStart.draft)
      const rankedDraft = playDraft(rankedStart.draft!, rankedTrace)
      const rematchDraft = playDraft(rematchStart.draft!, rematchTrace)
      expect(rematchDraft.draft).toEqual(rankedDraft.draft)
      expect(rematchDraft.trace.d).toEqual(rankedDraft.trace.d)
      const xi = xiFromDraft(rankedDraft.draft)
      const rankedSeason = await buildSeasonFlow(ranked, buildUserTeam(ranked, xi), xi, undefined, rankedDraft.trace)
      const rematchSeason = await buildSeasonFlow(rematch, buildUserTeam(rematch, xi), xi, undefined, rematchDraft.trace)
      expect({ ...rematchSeason.season, id: 0 }).toEqual({ ...rankedSeason.season, id: 0 })

      // Dice of its own, as every replay: the trace carries the attempt no ranked run has.
      expect(rematchDraft.trace.a).toBe(DAILY_REPLAY_ATTEMPT)
      expect(dailyTraceSeedKey(rematchDraft.trace)).not.toBe(dailyTraceSeedKey(rankedDraft.trace))
    }
  })

  it('starts a rematch with no attempt, no streak and no word to the cloud, and resumes it as a rematch', async () => {
    let cloudSignals = 0
    const onChange = () => { cloudSignals += 1 }
    window.addEventListener(RECORDS_CHANGED, onChange)
    try {
      const challenge = dailyChallengeFor('br', dailyDuelDayIndexForDate(DAYS[2]))
      const rematch = rematchConfig(challenge, false)
      const started = await startDraftFlow(rematch, false, traceFor(rematch), 'rematch-player')

      expect(started.daily).toBeUndefined()
      expect(dailyAttemptsToday(challenge.group, challenge.dayIndex, 'rematch-player')).toBe(0)
      expect(loadDailyPlayed('rematch-player')).toEqual({})
      expect(loadDailyStreak('rematch-player')).toEqual({ current: 0, best: 0, last: -1 })
      expect(pendingDailySubmissions('rematch-player')).toEqual([])
      expect(cloudSignals).toBe(0)
      expect(loadDraftSnapshot('rematch-player')?.config).toMatchObject({
        daily: challenge.number, dailyReplay: 'rematch', dailyRematch: { id: 'rematch-1', rivalName: 'Fulano' },
      })
      expect(rankedDailyRunInProgress('rematch-player')).toBe(false)
    } finally {
      window.removeEventListener(RECORDS_CHANGED, onChange)
    }
  })

  it('carries a trace the replay verifier of the server refuses before it replays anything', async () => {
    const { challenge, archiveTrace, archiveStart } = await startBoth(DAYS[0])
    const { trace } = playDraft(archiveStart.draft!, archiveTrace)
    const date = dailyChallengeDateIso(challenge.dayIndex)
    const row = {
      challenge_date: date, challenge_key: `${date}:${challenge.group}`, pool: challenge.group,
      daily_number: challenge.number, league: challenge.league, mode: challenge.mode, duelSide: trace.u,
      created_at: `${date}T12:00:00.000Z`,
      points: 0, wins: 0, draws: 0, losses: 0, goalDifference: 0, finalPosition: null, wonTitle: false, isPerfect: false,
    }
    const noPools = { engineVersion: PREVIOUS_ENGINE_VERSION, pool: () => { throw new Error('the verifier must stop before the pools') } }
    expect(await verifyDailyChallengeReplay(row, trace, { paidEntitled: true }, noPools))
      .toEqual({ status: 'mismatch', reason: 'attempt-budget' })
  })
})
