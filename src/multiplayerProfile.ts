import { getSupabase, type RpcAnswer } from './lib/supabase'
import { highestMilestoneAwards, milestoneSourceSeasonNumber } from './milestoneFrames'
import { scalarText } from './scalarText'

export type MultiplayerProfileTheme = 'classic' | 'stadium' | 'midnight' | 'gold' | 'neon' | 'aurora'

export interface MultiplayerProfileThemeMeta {
  key: MultiplayerProfileTheme
  memberOnly: boolean
  animated: boolean
}

export const MULTIPLAYER_PROFILE_THEME_META = [
  { key: 'classic', memberOnly: false, animated: false },
  { key: 'stadium', memberOnly: false, animated: false },
  { key: 'midnight', memberOnly: false, animated: false },
  { key: 'gold', memberOnly: true, animated: true },
  { key: 'neon', memberOnly: true, animated: true },
  { key: 'aurora', memberOnly: true, animated: true },
] as const satisfies readonly MultiplayerProfileThemeMeta[]

export const MULTIPLAYER_PROFILE_THEMES: readonly MultiplayerProfileTheme[] =
  MULTIPLAYER_PROFILE_THEME_META.map((theme) => theme.key)

export function multiplayerThemeMeta(theme: MultiplayerProfileTheme): MultiplayerProfileThemeMeta {
  return MULTIPLAYER_PROFILE_THEME_META.find((candidate) => candidate.key === theme)
    ?? MULTIPLAYER_PROFILE_THEME_META[0]
}

export interface MultiplayerPublicMedal {
  medalKey: string
  seasonKey: string
  sourceSeasonNumber?: number | null
  finalRank: number | null
  awardedAt: string
  equipped: boolean
}

export interface MultiplayerCurrentSeason {
  rank: number
  displayName: string
  isMember: boolean
  totalPoints: number
  titles: number
  roomsPlayed: number
  familiesPlayed: number
  /** The 36 stamps before the miles; level 30 from the first season of the miles on. */
  passportComplete: boolean
  /** The miles of the season. 0 in a season of the stamps, on an older server or in an old cache row. */
  passportMiles: number
  /** The Passport level (1 to 30) in a season of the miles; 0 otherwise. */
  passportLevel: number
  /** The seal "Passaporte completo": every required competition played this season. */
  passportAllCompetitions: boolean
  seasonKey: string
  seasonEndsAt: string
}

export interface MultiplayerPublicProfile {
  slug: string | null
  userKey: string | null
  displayName: string
  bio: string | null
  theme: MultiplayerProfileTheme
  isOwner: boolean
  isMember: boolean
  isPatron: boolean
  memberSince: string | null
  equippedFrameKey: string | null
  equippedMedalKey: string | null
  medals: MultiplayerPublicMedal[]
  currentSeason: MultiplayerCurrentSeason | null
}

export interface MultiplayerProfileUpdateInput {
  slug: string
  bio: string | null
  theme: MultiplayerProfileTheme
}

export type MultiplayerProfileResult =
  | { ok: true; profile: MultiplayerPublicProfile | null }
  | { ok: false; error: string }

export type MultiplayerProfileUpdateResult =
  | { ok: true; profile: MultiplayerPublicProfile }
  | { ok: false; error: string }

type JsonRecord = Record<string, unknown>
const USER_KEY_PATTERN = /^[0-9a-f]{64}$/

function record(value: unknown): JsonRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function userKey(value: unknown): string | null {
  return typeof value === 'string' && USER_KEY_PATTERN.test(value) ? value : null
}

function profileTheme(value: unknown): MultiplayerProfileTheme {
  return MULTIPLAYER_PROFILE_THEMES.includes(value as MultiplayerProfileTheme)
    ? value as MultiplayerProfileTheme
    : 'classic'
}

function medalFromRow(value: unknown): MultiplayerPublicMedal | null {
  const row = record(value)
  if (!row || typeof row.medal_key !== 'string' || typeof row.season_key !== 'string') return null
  return {
    medalKey: row.medal_key,
    seasonKey: row.season_key,
    ...(row.source_season_number === undefined ? {} : { sourceSeasonNumber: milestoneSourceSeasonNumber(row.source_season_number) }),
    finalRank: row.final_rank === null || row.final_rank === undefined ? null : Number(row.final_rank),
    awardedAt: scalarText(row.awarded_at) ?? '',
    equipped: row.equipped === true,
  }
}

/** A count of the server; 0 for a key it does not send. */
function count(value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0
}

function currentSeasonFromRow(value: unknown): MultiplayerCurrentSeason | null {
  const row = record(value)
  if (!row) return null
  return {
    rank: Number(row.rank),
    displayName: scalarText(row.display_name) ?? '',
    isMember: row.is_member === true,
    totalPoints: Number(row.total_points),
    titles: Number(row.titles),
    roomsPlayed: Number(row.rooms_played),
    familiesPlayed: Number(row.families_played),
    passportComplete: row.passport_complete === true,
    passportMiles: count(row.passport_miles),
    passportLevel: count(row.passport_level),
    passportAllCompetitions: row.passport_all_competitions === true,
    seasonKey: scalarText(row.season_key) ?? '',
    seasonEndsAt: scalarText(row.season_ends_at) ?? '',
  }
}

export function multiplayerPublicProfileFromRow(value: unknown): MultiplayerPublicProfile | null {
  const row = record(value)
  if (!row) return null
  return {
    slug: nullableText(row.slug),
    userKey: userKey(row.user_key),
    displayName: scalarText(row.display_name) ?? '',
    bio: nullableText(row.bio),
    theme: profileTheme(row.theme),
    isOwner: row.is_owner === true,
    isMember: row.is_member === true,
    isPatron: row.is_patron === true,
    memberSince: nullableText(row.member_since),
    equippedFrameKey: nullableText(row.equipped_frame_key),
    equippedMedalKey: nullableText(row.equipped_medal_key),
    medals: Array.isArray(row.medals)
      ? highestMilestoneAwards(row.medals.map(medalFromRow).filter((medal): medal is MultiplayerPublicMedal => medal !== null))
      : [],
    currentSeason: currentSeasonFromRow(row.current_season),
  }
}

function firstProfileRow(data: unknown): MultiplayerPublicProfile | null {
  if (!Array.isArray(data) || data.length === 0) return null
  return multiplayerPublicProfileFromRow(data[0])
}

function rpcError(error: { message?: string } | null): string {
  return error?.message || 'multiplayer-profile-error'
}

export async function fetchMultiplayerPublicProfile(slug: string): Promise<MultiplayerProfileResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_public_profile', { profile_slug: slug })
  const { data, error } = answer
  if (error) return { ok: false, error: rpcError(error) }
  return { ok: true, profile: firstProfileRow(data) }
}

export async function fetchMultiplayerPublicProfileByUserKey(userKey: string): Promise<MultiplayerProfileResult> {
  if (!USER_KEY_PATTERN.test(userKey)) return { ok: false, error: 'invalid-user-key' }
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_public_profile_by_user_key', {
    profile_user_key: userKey,
  })
  const { data, error } = answer
  if (error) return { ok: false, error: rpcError(error) }
  return { ok: true, profile: firstProfileRow(data) }
}

export async function fetchMyMultiplayerPublicProfile(): Promise<MultiplayerProfileResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_my_public_profile')
  const { data, error } = answer
  if (error) return { ok: false, error: rpcError(error) }
  return { ok: true, profile: firstProfileRow(data) }
}

export async function updateMyMultiplayerPublicProfile(
  input: MultiplayerProfileUpdateInput,
): Promise<MultiplayerProfileUpdateResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const answer: RpcAnswer = await supabase.rpc('multiplayer_update_public_profile', {
    p_slug: input.slug,
    p_bio: input.bio,
    p_theme: input.theme,
  })
  const { data, error } = answer
  if (error) return { ok: false, error: rpcError(error) }
  const profile = firstProfileRow(data)
  return profile ? { ok: true, profile } : { ok: false, error: 'multiplayer-profile-not-found' }
}
