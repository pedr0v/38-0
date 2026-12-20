import { getSupabase } from './lib/supabase'
import { isValidLeagueKey } from './multiplayerLeagues'
import { isRecord } from './shareMeta'

export interface LeagueInvite { id: string; leagueKey: string; leagueName: string; createdAt: string }
export async function listLeagueInvites(): Promise<LeagueInvite[]> {
  const client = await getSupabase()
  if (!client) return []
  const answer = await client.rpc('league_invites_list')
  if (answer.error) throw answer.error
  // A list that isn't an array, or a row of the wrong shape, reads as no invite.
  const data: unknown = answer.data
  const rows: unknown[] = Array.isArray(data) ? data : []
  return rows.flatMap((row) =>
    isRecord(row) && typeof row.id === 'string' && isValidLeagueKey(row.league_key) && typeof row.league_name === 'string'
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
