import type { SupabaseClient } from '@supabase/supabase-js'
import type { InvokeAnswer } from './lib/supabase'

export interface Confirmation {
  userId: string | null
  isCurrent: () => boolean
}

// Another tab can replace the stored session before this tab receives the auth event.
export async function invokeConfirmed(
  client: SupabaseClient,
  name: string,
  body: Record<string, unknown>,
  origin: Confirmation,
): Promise<InvokeAnswer> {
  const { data: { session }, error } = await client.auth.getSession()
  if (error || !session || session.user.id !== origin.userId || !origin.isCurrent()) {
    console.warn('[auth] confirmation refused: session changed or unavailable')
    return { data: null, error: { message: 'session-unavailable' } }
  }
  return client.functions.invoke(name, { body, headers: { Authorization: `Bearer ${session.access_token}` } })
}
