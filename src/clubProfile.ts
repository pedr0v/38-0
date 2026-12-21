import { getSupabase, type RpcAnswer } from './lib/supabase'
import { multiplayerPublicProfileFromRow, type MultiplayerPublicProfile } from './multiplayerProfile'
import { normalizeClubIdentity, type ClubIdentity } from './clubIdentity'
export interface ClubProfile extends MultiplayerPublicProfile { identity: ClubIdentity; earnedTitles: string[] }
export function clubProfileFromRow(row: unknown): ClubProfile | null {
  const profile = multiplayerPublicProfileFromRow(row)
  if (!profile || !row || typeof row !== 'object') return null
  const r = row as Record<string, unknown>
  return { ...profile, identity: normalizeClubIdentity(r.club_identity), earnedTitles: Array.isArray(r.earned_titles) ? r.earned_titles.filter((x): x is string => typeof x === 'string') : [] }
}
export async function fetchClubProfile(slug: string | null, userKey: string | null = null): Promise<ClubProfile | null> {
  const db = await getSupabase()
  if (!db) return null
  const reply: RpcAnswer = await db.rpc('club_profile', { p_slug: slug, p_user_key: userKey })
  const { data, error } = reply
  if (error) return null
  return clubProfileFromRow(data)
}
export async function saveClubProfile(input: { slug: string; bio: string; theme: string; identity: ClubIdentity; frame: string; medalId: string | null }): Promise<{ok: true; profile: ClubProfile} | {ok: false; error: string}> {
  try {
    const db = await getSupabase()
    if (!db) return { ok: false, error: 'network' }
    const reply: RpcAnswer = await db.rpc('club_update', { p_slug: input.slug, p_bio: input.bio, p_theme: input.theme, p_identity: input.identity, p_frame: input.frame, p_medal: input.medalId })
    const { data, error } = reply
    if (error) return { ok: false, error: error.message }
    const profile = clubProfileFromRow(data)
    return profile ? { ok: true, profile } : { ok: false, error: 'network' }
  } catch { return { ok: false, error: 'network' } }
}
