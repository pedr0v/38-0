type QueryError = { message?: string; code?: string }
type QueryResult = { error: QueryError | null }
type ChatBanTable = {
  delete: () => {
    eq: (column: string, value: string) => PromiseLike<QueryResult>
  }
  upsert: (
    values: Record<string, unknown>,
    options: { onConflict: string },
  ) => PromiseLike<QueryResult>
}
type ChatBanClient = {
  from: (table: 'multiplayer_chat_bans') => ChatBanTable
  rpc: (fn: 'mp_room_chat_ban_lift', args: { p_user_id: string }) => PromiseLike<QueryResult>
}

// PostgREST's answer for a function it does not know: migration 0248 is not applied yet.
const FUNCTION_NOT_FOUND = 'PGRST202'

export interface ChatBanChange {
  authUserId: string
  banHours?: unknown
  banPermanent?: unknown
  unban?: unknown
  reason?: unknown
  createdBy?: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function cleanText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export async function updateChatBan(adminClient: unknown, change: ChatBanChange) {
  if (!UUID_RE.test(change.authUserId)) throw new Error('invalid-chat-ban-target')
  const hasBanHours = change.banHours !== undefined
  const banPermanent = change.banPermanent === true
  const unban = change.unban === true
  if (Number(hasBanHours) + Number(banPermanent) + Number(unban) !== 1) {
    throw new Error('invalid-chat-ban')
  }
  if (hasBanHours && (
    typeof change.banHours !== 'number' ||
    !Number.isFinite(change.banHours) ||
    change.banHours <= 0
  )) {
    throw new Error('invalid-chat-ban')
  }

  const admin = adminClient as ChatBanClient
  if (unban) {
    // The delete and, with no ban row, the record of the decision, in one transaction under the
    // lock the Durable Object rooms' moderations take (0248): a room's older ban that arrives
    // later does not undo this unban.
    const lifted = await admin.rpc('mp_room_chat_ban_lift', { p_user_id: change.authUserId })
    if (!lifted.error) return {}
    if (lifted.error.code !== FUNCTION_NOT_FOUND) throw new Error(lifted.error.message ?? 'chat-ban-delete-failed')
    const { error } = await admin.from('multiplayer_chat_bans').delete().eq('auth_user_id', change.authUserId)
    if (error) throw new Error(error.message ?? 'chat-ban-delete-failed')
    return {}
  }

  const createdBy = cleanText(change.createdBy)
  if (!createdBy) throw new Error('forbidden')
  const nowMs = Date.now()
  const bannedUntil = banPermanent
    ? null
    : new Date(nowMs + (change.banHours as number) * 60 * 60 * 1000)
  if (bannedUntil && !Number.isFinite(bannedUntil.getTime())) throw new Error('invalid-chat-ban')
  const bannedUntilIso = bannedUntil?.toISOString() ?? null
  const reason = cleanText(change.reason)?.replace(/\s+/g, ' ').slice(0, 200) ?? null
  const { error } = await admin.from('multiplayer_chat_bans').upsert({
    auth_user_id: change.authUserId,
    banned_until: bannedUntilIso,
    reason,
    created_at: new Date(nowMs).toISOString(),
    created_by: createdBy,
  }, { onConflict: 'auth_user_id' })
  if (error) throw new Error(error.message ?? 'chat-ban-upsert-failed')
  return { banned_until: bannedUntilIso }
}
