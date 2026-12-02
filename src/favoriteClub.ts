import type { AuthValue } from './authContext'
import { getSupabase } from './lib/supabase'

// The favorite club ("time do coração") write path and the prompt gate.
// This module does not import the club list, so the main bundle stays small.

export interface FavoriteClubResult {
  ok: boolean
  error?: string
}

// Stores the club id through the caller-scoped RPC. A null id records a skip or clears the club.
export async function saveFavoriteClub(clubId: string | null): Promise<FavoriteClubResult> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { error } = await supabase.rpc('set_favorite_club', { p_club_id: clubId })
  if (error) return { ok: false, error: error.message || 'favorite-club-failed' }
  return { ok: true }
}

// The app asks a registered player once. The check is strict (=== false): a provider without the
// field, or a profile that is not loaded yet, never shows the prompt.
export function shouldPromptFavoriteClub(
  auth: Pick<AuthValue, 'cloudEnabled' | 'isRegistered'> & { favoriteClubPrompted?: boolean },
): boolean {
  return auth.cloudEnabled && auth.isRegistered && auth.favoriteClubPrompted === false
}
