import type { DraftState, RosterDraftState } from './engine/draft'
import {
  challengeDayFromNumber,
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  groupForDaily,
  type DailyGroup,
} from './engine/daily'
import { markDailyTraceDuelChoicePending, type DailyChallengeTrace } from './dailyLeaderboard'
import { isRankedDaily } from './dailyReplayRun'
import { clearDraftSnapshot, recordDailyPerfect, recordDailyPlay, saveDraftSnapshot } from './persistence'
import type { GameConfig } from './screens/Home'
import type { StorageScope } from './storageScope'

export interface DailyStartCommit {
  group: DailyGroup
  streak: number
}

export function commitDailyDraftStart(
  config: GameConfig,
  draft: DraftState | null,
  rosterDraft: RosterDraftState | null,
  dailyTrace?: DailyChallengeTrace | null,
  scope?: StorageScope,
): DailyStartCommit | undefined {
  if (!config.daily) return undefined
  const dayIndex = challengeDayFromNumber(config.daily)
  if (dayIndex >= DAILY_DUEL_CUTOVER_DAY_INDEX) {
    if (!dailyTrace) throw new Error('daily-duel-trace-missing')
    markDailyTraceDuelChoicePending(dailyTrace)
  }
  if (!saveDraftSnapshot({ config, draft, rosterDraft, dailyTrace }, scope)) {
    throw new Error('daily-draft-persistence-failed')
  }
  // A replay is resumable like any draft, and stops here: no attempt, no streak.
  if (!isRankedDaily(config)) return undefined
  const group = groupForDaily(config.league, config.mode)
  const slot = config.dailySlot === 'x' ? 'extra' : 'main'
  let streak: number
  try {
    streak = recordDailyPlay(group, dayIndex, scope, slot).current
  } catch {
    // Never leave a resumable Daily draft that did not durably consume its attempt.
    clearDraftSnapshot(scope)
    throw new Error('daily-attempt-persistence-failed')
  }
  return {
    group,
    streak,
  }
}

export function recordDailyPerfectForConfig(config: GameConfig, scope?: StorageScope): void {
  if (!isRankedDaily(config) || config.daily === undefined) return
  recordDailyPerfect(
    groupForDaily(config.league, config.mode),
    challengeDayFromNumber(config.daily),
    scope,
    config.dailySlot === 'x' ? 'extra' : 'main',
  )
}
