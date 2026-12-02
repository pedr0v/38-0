import { getSupabase } from './lib/supabase'

export interface RatingSuggestionInput {
  userId: string
  pool: string
  team: string
  player: string
  suggestedOverall: number
  reason: string
}

export async function submitRatingSuggestion(input: RatingSuggestionInput): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await getSupabase()
  if (!supabase) return { ok: false, error: 'cloud-disabled' }
  const { error } = await supabase.from('rating_suggestions').insert({
    user_id: input.userId,
    pool: input.pool,
    team: input.team,
    player: input.player,
    suggested_overall: input.suggestedOverall,
    reason: input.reason,
  })
  if (error) return { ok: false, error: error.message }
  return { ok: true }
}
