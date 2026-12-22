import type { SupabaseClient } from '@supabase/supabase-js'
import type { AuthValue } from './authContext'
import type { InvokeAnswer } from './lib/supabase'

/** The stored session is not the one that asked: nothing was sent. */
export const SESSION_UNAVAILABLE = 'session-unavailable'

export interface Confirmation {
  userId: string | null
  isCurrent: () => boolean
}

/**
 * The session on screen now, for an action that outlives the component that starts it: a purchase goes
 * on after its drawer closes.
 */
export function sessionOnScreen({ userId, isSessionCurrent }: Pick<AuthValue, 'userId' | 'isSessionCurrent'>): Confirmation {
  return { userId, isCurrent: () => isSessionCurrent?.() ?? true }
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
    return { data: null, error: { message: SESSION_UNAVAILABLE } }
  }
  return client.functions.invoke(name, { body, headers: { Authorization: `Bearer ${session.access_token}` } })
}
