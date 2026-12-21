import { getSupabase, type RpcAnswer } from './lib/supabase'
import {
  MULTIPLAYER_DAILY_COMPETITIONS,
  MULTIPLAYER_DAILY_ATTEMPT_LIMIT,
  MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT,
  multiplayerDailyAttemptLimit,
  multiplayerDailyChallenge,
  multiplayerDailyChallengeForDate,
  multiplayerDailyDate,
  multiplayerCompetitionFamily,
  MULTIPLAYER_DAILY_WINDOWS,
  multiplayerDailyWindowState,
  multiplayerDailyHourLabel,
  multiplayerDailyScheduleLabel,
  multiplayerDailyCountdownLabel,
  type MultiplayerDailyChallenge,
  type MultiplayerDailyWindow,
  type MultiplayerDailyWindowState,
  type MultiplayerPassportFamily,
} from '../supabase/functions/_shared/multiplayerDaily'

export {
  MULTIPLAYER_DAILY_COMPETITIONS,
  MULTIPLAYER_DAILY_ATTEMPT_LIMIT,
  MULTIPLAYER_DAILY_MEMBER_ATTEMPT_LIMIT,
  multiplayerDailyAttemptLimit,
  multiplayerDailyChallenge,
  multiplayerDailyChallengeForDate,
  multiplayerDailyDate,
  multiplayerCompetitionFamily,
  MULTIPLAYER_DAILY_WINDOWS,
  multiplayerDailyWindowState,
  multiplayerDailyHourLabel,
  multiplayerDailyScheduleLabel,
  multiplayerDailyCountdownLabel,
}
export type { MultiplayerDailyChallenge, MultiplayerDailyWindow, MultiplayerDailyWindowState, MultiplayerPassportFamily }

export interface MultiplayerDailyStatus {
  attemptsUsed: number
  bestPoints: number
  bestStars: number
  rank: number | null
}

export interface MultiplayerDailyStatusResult {
  ok: boolean
  status: MultiplayerDailyStatus
  error?: string
}

const EMPTY_DAILY_STATUS: MultiplayerDailyStatus = {
  attemptsUsed: 0,
  bestPoints: 0,
  bestStars: 0,
  rank: null,
}

export async function fetchMultiplayerDailyStatus(
  challenge: Pick<MultiplayerDailyChallenge, 'key'>,
): Promise<MultiplayerDailyStatusResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, status: EMPTY_DAILY_STATUS, error: 'cloud-disabled' }
  const reply: RpcAnswer = await supabase.rpc('multiplayer_daily_status', { challenge_key: challenge.key })
  const { data, error } = reply
  if (error) return { ok: false, status: EMPTY_DAILY_STATUS, error: error.message }
  const row = Array.isArray(data) ? data[0] as Record<string, unknown> | undefined : undefined
  return {
    ok: true,
    status: row ? {
      attemptsUsed: Number(row.attempts_used ?? 0),
      bestPoints: Number(row.best_points ?? 0),
      bestStars: Number(row.best_stars ?? 0),
      rank: row.rank == null ? null : Number(row.rank),
    } : EMPTY_DAILY_STATUS,
  }
}
