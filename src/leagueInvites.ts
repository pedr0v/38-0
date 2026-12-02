import { getSupabase } from './lib/supabase'
import { isValidLeagueKey } from './multiplayerLeagues'

export interface LeagueInvite { id: string; leagueKey: string; leagueName: string; createdAt: string }
export async function listLeagueInvites(): Promise<LeagueInvite[]> {
  const client = await getSupabase()
  if (!client) return []
  const { data, error } = await client.rpc('league_invites_list')
  if (error) throw error
  return (data ?? []).flatMap((row: Record<string, unknown>) =>
    typeof row.id === 'string' && isValidLeagueKey(row.league_key) && typeof row.league_name === 'string'
      ? [{ id: row.id, leagueKey: row.league_key, leagueName: row.league_name, createdAt: String(row.created_at) }] : [])
}
export async function sendLeagueInvite(leagueKey: string, userKey: string): Promise<void> {
  const client = await getSupabase()
  if (!client) throw new Error('cloud-disabled')
  const { error } = await client.rpc('league_invite_send', { p_key: leagueKey, p_user_key: userKey })
  if (error) throw error
}
export async function dismissLeagueInvite(id: string): Promise<void> {
  const client = await getSupabase()
  if (!client) throw new Error('cloud-disabled')
  const { error } = await client.rpc('league_invite_dismiss', { p_id: id })
  if (error) throw error
}
