// Chat moderators (migration 0161). A moderator applies and removes the same soft chat ban as
// the admin. The SQL function multiplayer_chat_moderator_ban is the authority: it reads the
// moderator row on each call, refuses protected targets and writes the audit row.
// This module only shapes the calls, so the tests can run it with a fake client.

type Row = Record<string, unknown>
type QueryError = { message?: string } | null
type QueryResult = { data: unknown; error: QueryError }

export type ChatModerationRole = 'admin' | 'moderator' | null

export const CHAT_MODERATION_ERRORS = new Set([
  'forbidden',
  'invalid-chat-ban',
  'invalid-chat-ban-target',
  'chat-moderation-protected-target',
])

const MODERATION_LOG_LIMIT = 100

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

// PostgREST puts the raised exception text in the message. Keep only the known codes, so the
// client never sees internal SQL text.
export function chatModerationErrorCode(message: string | null | undefined): string {
  const code = text(message) ?? ''
  return CHAT_MODERATION_ERRORS.has(code) ? code : 'chat-moderation-failed'
}

type ModeratorsClient = {
  from: (table: 'multiplayer_chat_moderators') => {
    select: (columns: string) => PromiseLike<QueryResult>
  }
}

export async function chatModeratorIds(client: unknown): Promise<string[]> {
  const { data, error } = await (client as ModeratorsClient)
    .from('multiplayer_chat_moderators')
    .select('auth_user_id')
  if (error) throw new Error(error.message ?? 'chat-moderators-query-failed')
  return (Array.isArray(data) ? data : [])
    .map((row) => text(record(row).auth_user_id))
    .filter((id): id is string => !!id)
}

// The client uses the role to show the ban controls. The server never trusts this result: each
// ban goes through the SQL check again. A moderator also gets the public keys of all moderators,
// so the client can hide the controls for them.
export async function chatModerationRole(
  client: unknown,
  user: { id: string },
  isAdmin: boolean,
  userKeyOf: (authUserId: string) => Promise<string>,
): Promise<{ chatModerationRole: ChatModerationRole; protectedUserKeys: string[] }> {
  if (isAdmin) return { chatModerationRole: 'admin', protectedUserKeys: [] }
  const ids = await chatModeratorIds(client)
  if (!ids.includes(user.id)) return { chatModerationRole: null, protectedUserKeys: [] }
  return {
    chatModerationRole: 'moderator',
    protectedUserKeys: await Promise.all(ids.map(userKeyOf)),
  }
}

type ModeratorBanRpcClient = {
  rpc: (fn: 'multiplayer_chat_moderator_ban', args: Row) => PromiseLike<QueryResult>
}

export interface ModeratorChatBanInput {
  actorUserId: string
  adminEmail: string
  roomId: string
  targetPlayerId: string
  banHours?: unknown
  banPermanent?: unknown
  unban?: unknown
  reason?: unknown
  now?: Date
}

export async function applyModeratorChatBan(client: unknown, input: ModeratorChatBanInput) {
  if (input.banHours !== undefined && (typeof input.banHours !== 'number' || !Number.isFinite(input.banHours))) {
    throw new Error('invalid-chat-ban')
  }
  const { data, error } = await (client as ModeratorBanRpcClient).rpc('multiplayer_chat_moderator_ban', {
    p_actor_user_id: input.actorUserId,
    p_admin_email: input.adminEmail,
    p_room_id: input.roomId,
    p_target_player_id: input.targetPlayerId,
    p_ban_hours: input.banHours === undefined ? null : input.banHours,
    p_ban_permanent: input.banPermanent === true,
    p_unban: input.unban === true,
    p_reason: typeof input.reason === 'string' ? input.reason : null,
    p_now: (input.now ?? new Date()).toISOString(),
  })
  if (error) throw new Error(chatModerationErrorCode(error.message))
  const result = record(data)
  return { banned_until: text(result.banned_until) }
}

type ModerationLogClient = {
  from: (table: 'multiplayer_chat_moderation_log') => {
    select: (columns: string) => {
      order: (column: string, options: { ascending: boolean }) => {
        limit: (count: number) => PromiseLike<QueryResult>
      }
    }
  }
}

export const MODERATION_LOG_COLUMNS = [
  'id',
  'created_at',
  'actor_auth_user_id',
  'actor_email',
  'actor_name',
  'action',
  'target_auth_user_id',
  'target_player_id',
  'target_name',
  'room_id',
  'room_code',
  'banned_until',
  'ban_permanent',
  'reason',
  'previous_ban',
  'context',
].join(',')

// Admin-only: the admin-members function calls this after its admin e-mail check.
export async function listChatModerationLog(client: unknown) {
  const { data, error } = await (client as ModerationLogClient)
    .from('multiplayer_chat_moderation_log')
    .select(MODERATION_LOG_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(MODERATION_LOG_LIMIT)
  if (error) throw new Error(error.message ?? 'chat-moderation-log-query-failed')
  return { entries: Array.isArray(data) ? data.map(record) : [] }
}
