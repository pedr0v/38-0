import { dailyChallengeAttemptLimit } from './entitlements'
import type { DailyChallenge } from './engine/daily'
import { dailyAttemptsToday, dailyPerfectToday, type DailyAttemptSlot } from './persistence'
import type { StorageScope } from './storageScope'

export interface DailyAttemptState {
  /** Attempts this device recorded for the challenge today. */
  used: number
  /** Attempts the player gets today: 1 for a free player, 2 for a member. */
  limit: number
  /** Attempts that remain. A perfect run closes the day. */
  left: number
  perfect: boolean
  /** True when no attempt remains. */
  done: boolean
}

/** The attempt count of one Daily Challenge slot. The Home card and the menu read this one value. */
export function dailyAttemptState(
  challenge: Pick<DailyChallenge, 'group' | 'dayIndex'>,
  slot: DailyAttemptSlot,
  paid: boolean,
  scope?: StorageScope,
): DailyAttemptState {
  const used = dailyAttemptsToday(challenge.group, challenge.dayIndex, scope, slot)
  const perfect = dailyPerfectToday(challenge.group, challenge.dayIndex, scope, slot)
  const limit = dailyChallengeAttemptLimit(paid)
  const left = perfect ? 0 : Math.max(0, limit - used)
  return { used, limit, left, perfect, done: left === 0 }
}
