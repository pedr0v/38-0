import { getSupabase, type RpcAnswer } from './lib/supabase'
import { highestMilestoneAwards, MILESTONE_FAMILIES, parseMilestoneFrame, type MilestoneFamily } from './milestoneFrames'
import { multiplayerPassLevelMedal, shapeMultiplayerMedal, type MultiplayerMedalAward } from './multiplayerMedals'

export interface AchievementProgress {
  family: MilestoneFamily
  count: number
  targets: [number, number, number]
}

export interface MultiplayerAchievements {
  seasonNumber: number | null
  progress: AchievementProgress[]
  awards: MultiplayerMedalAward[]
  /** The frame other players see (`none` when the club hides it); undefined on an older backend. */
  equippedFrameKey?: string | null
  /** Room reads: whether this account's result of the room is stored (its awards are then final). */
  resultRecorded: boolean | null
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export async function fetchMultiplayerAchievements(roomId?: string): Promise<MultiplayerAchievements | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const reply: RpcAnswer = await supabase.rpc('multiplayer_achievements', roomId ? { p_room_id: roomId } : {})
    const { data, error } = reply
    const payload = record(data)
    if (error || !payload) return null
    const season = payload.season_number
    const seasonNumber = integer(season) && season > 0 ? season : null
    const counts = record(payload.counts)
    const targets = record(payload.targets)
    // Without a season, counts may still be lifetime totals from an older RPC.
    const progress = seasonNumber === null ? [] : MILESTONE_FAMILIES.flatMap((family): AchievementProgress[] => {
      const count = counts?.[family]
      const marks = targets?.[family]
      if (!integer(count) || !Array.isArray(marks) || marks.length !== 3 || !marks.every(integer)) return []
      return [{ family, count, targets: [marks[0], marks[1], marks[2]] }]
    })
    const awards = Array.isArray(payload.awards) ? payload.awards.flatMap((value: unknown) => {
      const row = record(value)
      if (!row || typeof row.id !== 'string' || !row.id || typeof row.medal_key !== 'string') return []
      return parseMilestoneFrame(row.medal_key) || multiplayerPassLevelMedal(row.medal_key) ? [shapeMultiplayerMedal(row)] : []
    }) : []
    const frame = payload.equipped_frame_key
    const equippedFrameKey = typeof frame === 'string' && frame ? frame : frame === null ? null : undefined
    const resultRecorded = typeof payload.result_recorded === 'boolean' ? payload.result_recorded : null
    // Room reads only contain awards sourced by that room. Filtering against awards from
    // other rooms is the server's responsibility; do not add a second (collection) read.
    return { seasonNumber, progress, awards: highestMilestoneAwards(awards), ...(equippedFrameKey === undefined ? {} : { equippedFrameKey }), resultRecorded }
  } catch {
    // Older backends and an unavailable connection must leave the existing Passport and final intact.
    return null
  }
}

export type EquipAchievementFrameResult = { ok: true; frameKey: string } | { ok: false; error: string }

/**
 * The Passport's explicit choice: the award becomes the frame other players see, replacing an
 * active Patrono frame (multiplayer_equip_medal keeps that one and only swaps the reserve award).
 * Success means the server read the new effective frame back.
 */
export async function equipAchievementFrame(awardId: string): Promise<EquipAchievementFrameResult> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'cloud-disabled' }
    const reply: RpcAnswer = await supabase.rpc('multiplayer_equip_achievement_frame', { p_award_id: awardId })
    const { data, error } = reply
    if (error) return { ok: false, error: error.message.includes('multiplayer-frame-medal-not-owned') ? 'medal-not-owned' : error.message }
    const frameKey = record(data)?.equipped_frame_key
    return typeof frameKey === 'string' && frameKey ? { ok: true, frameKey } : { ok: false, error: 'frame-not-applied' }
  } catch {
    return { ok: false, error: 'network' }
  }
}

type ReceiptSurface = 'room' | 'passport'

function receiptKey(surface: ReceiptSurface, userId: string, awardId: string): string {
  return `38-0:achievement-seen:v1:${surface}:${encodeURIComponent(userId)}:${encodeURIComponent(awardId)}`
}

export function unseenAchievementAwards(surface: ReceiptSurface, userId: string, awards: MultiplayerMedalAward[]): MultiplayerMedalAward[] {
  try {
    return awards.filter((award) => window.localStorage?.getItem(receiptKey(surface, userId, award.id)) !== 'seen')
  } catch {
    return awards
  }
}

export function markAchievementAwardsSeen(surface: ReceiptSurface, userId: string, awards: MultiplayerMedalAward[]): void {
  try {
    for (const award of awards) window.localStorage?.setItem(receiptKey(surface, userId, award.id), 'seen')
  } catch {
    // Storage can be blocked; the notice still dismisses in the current view.
  }
}
