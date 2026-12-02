// Cloud trophy-room sync. The local trophy room (localStorage) stays the source of truth for
// gameplay; when a registered user is signed in we mirror it to Supabase so it follows them across
// devices. Everything here is a no-op when Supabase isn't configured.

import { getSupabase } from './lib/supabase'
import { currentDailyHomeDayKey, loadDailyHomeSnapshot } from './dailyHome'
import {
  loadRecords, loadCareer, mergeRecords, mergeCareer, writeTrophyRoom, emptyCareer,
  claimAnonymousTrophyRoom, parseRecount, withoutRecount,
  type RecordEntry, type CareerStats,
} from './records'
import {
  loadDailyStreak, writeDailyStreak, mergeStreak, type DailyStreak,
  loadDailyPlayed, writeDailyPlayed, mergeDailyPlayed, claimAnonymousDailyProgress, type PlayedMap,
} from './persistence'

const TABLE = 'trophy_room'
const EMPTY_STREAK: DailyStreak = { current: 0, best: 0, last: -1 }

interface TrophyRow {
  records: RecordEntry[] | null
  career: CareerStats | null
  daily_streak?: DailyStreak | null
  daily_played?: PlayedMap | null
}

// The row as daily_home_snapshot returns it (to_jsonb of the whole trophy_room row), with the
// server's recount of the multiplayer counters, a column this client reads and never sends.
type CloudTrophyRow = TrophyRow & { career_recount?: unknown }

type PullResult =
  | { ok: true; row: CloudTrophyRow | null }
  | { ok: false }

type SyncResult =
  | { ok: true }
  | { ok: false }

const lastCloudHash = new Map<string, string>()
const syncedUsers = new Set<string>()

/** Fired on window once the sign-in merge of an account's trophy room has landed in localStorage. */
export const TROPHY_ROOM_SYNCED = '38-0:trophy-room-synced'

/**
 * True once this page merged the account's cloud trophy room into localStorage. Until then the
 * local Daily streak may be behind another device's (src/streakShield.ts waits for it, so it never
 * spends the week's shield on a day the other device played).
 */
export function trophyRoomSynced(userId: string): boolean {
  return syncedUsers.has(userId)
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonical(item)]),
  )
}

function trophyHash(row: TrophyRow): string {
  const input = JSON.stringify(canonical(row))
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < input.length; index++) {
    const code = input.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x85ebca6b)
  }
  return `${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`
}

async function pull(userId: string): Promise<PullResult> {
  const snapshot = await loadDailyHomeSnapshot(userId, currentDailyHomeDayKey())
  if (!snapshot.ok) {
    console.warn('[cloud] pull failed', snapshot.error ?? 'daily-home-failed')
    return { ok: false }
  }
  return { ok: true, row: (snapshot.trophyRoom as CloudTrophyRow | null) ?? null }
}

async function push(userId: string, row: Omit<TrophyRow, 'records' | 'career'> & { records: RecordEntry[]; career: CareerStats }): Promise<boolean> {
  const supabase = await getSupabase()
  if (!supabase) return false
  const { error } = await supabase
    .from(TABLE)
    .upsert({ user_id: userId, ...row, updated_at: new Date().toISOString() })
  if (!error) {
    lastCloudHash.set(userId, trophyHash(row))
    return true
  }
  // Graceful degradation: an older DB without the daily_played column (migration 0005 not yet run)
  // rejects the whole upsert. Retry without it so records/career/streak still sync.
  if (/daily_played/.test(error.message) && row.daily_played !== undefined) {
    const rest = { records: row.records, career: row.career, daily_streak: row.daily_streak }
    const { error: e2 } = await supabase
      .from(TABLE)
      .upsert({ user_id: userId, ...rest, updated_at: new Date().toISOString() })
    if (e2) console.warn('[cloud] push failed', e2.message)
    if (!e2) lastCloudHash.set(userId, trophyHash(rest))
    return !e2
  }
  console.warn('[cloud] push failed', error.message)
  return false
}

// Two-way merge on sign-in: pull the cloud copy, fold it together with the local one (dedup records,
// field-wise-max career, best-of daily streak), write it back to localStorage AND up to the cloud.
// The server's recount comes from its own column (a `recount` inside the career JSON is ignored),
// stays on this device and never goes up: the cloud gets the raw counters only, and the hash covers
// what is sent, so a new recount alone never causes a push.
export async function syncTrophyRoom(userId: string): Promise<SyncResult> {
  const pulled = await pull(userId)
  if (!pulled.ok) return { ok: false }
  claimAnonymousTrophyRoom(userId)
  claimAnonymousDailyProgress(userId)
  const cloud = pulled.row
  const records = mergeRecords(loadRecords(userId), cloud?.records ?? [])
  const cloudCareer: CareerStats = { ...(cloud?.career ?? emptyCareer()), recount: parseRecount(cloud?.career_recount) }
  const career = mergeCareer(loadCareer(userId), cloudCareer)
  const daily_streak = mergeStreak(loadDailyStreak(userId), cloud?.daily_streak ?? EMPTY_STREAK)
  const daily_played = mergeDailyPlayed(loadDailyPlayed(userId), cloud?.daily_played ?? {})
  writeTrophyRoom(records, career, userId)
  writeDailyStreak(daily_streak, userId)
  writeDailyPlayed(daily_played, userId)
  const merged = { records, career: withoutRecount(career), daily_streak, daily_played }
  const pulledHash = cloud ? trophyHash({
    records: cloud.records ?? [],
    career: cloud.career ?? emptyCareer(),
    daily_streak: cloud.daily_streak ?? EMPTY_STREAK,
    daily_played: cloud.daily_played ?? {},
  }) : 'missing'
  lastCloudHash.set(userId, pulledHash)
  syncedUsers.add(userId)
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(TROPHY_ROOM_SYNCED, { detail: { userId } }))
  if (trophyHash(merged) !== pulledHash) await push(userId, merged)
  return { ok: true }
}

// Push the current local state up (after a campaign finishes or a daily play/streak ticks while signed in).
export async function pushTrophyRoom(userId: string): Promise<void> {
  const row = {
    records: loadRecords(userId),
    career: withoutRecount(loadCareer(userId)),
    daily_streak: loadDailyStreak(userId),
    daily_played: loadDailyPlayed(userId),
  }
  if (lastCloudHash.get(userId) === trophyHash(row)) return
  await push(userId, row)
}
