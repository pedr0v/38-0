// Moderation name resets (migration 0234). The admin and the chat moderators (0161) reset the name
// of an account (profiles.display_name) and the name of its club (the free texts of
// profiles.club_identity). The SQL function moderation_reset_name is the authority: it tells the
// admin from a moderator, reads the moderator row on each call, refuses the protected targets and
// writes the audit row. This module only shapes the calls, so the tests can run it with a fake
// client.

import { NOT_AN_ERROR } from './errorLabel.ts'

type Row = Record<string, unknown>
type QueryError = { message?: string } | null
type QueryResult = { data: unknown; error: QueryError }

export type NameResetKind = 'display_name' | 'club_name'

export const NAME_RESET_ERRORS = new Set([
  'forbidden',
  'invalid-reset-name',
  'invalid-reset-name-target',
  'chat-moderation-protected-target',
  // 0236: a moderator already has 10 resets in the last hour.
  'rate-limited',
])

export const NAME_RESET_LOG_LIMIT = 100

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

// A request without a kind is the name reset of the builds from before the club reset.
export function nameResetKind(value: unknown): NameResetKind | null {
  if (value === undefined || value === null || value === 'display_name') return 'display_name'
  return value === 'club_name' ? 'club_name' : null
}

// PostgREST puts the raised exception text in the message. Keep only the known codes, so the
// client never sees internal SQL text.
export function nameResetErrorCode(message: string | null | undefined): string {
  const code = text(message) ?? ''
  return NAME_RESET_ERRORS.has(code) ? code : 'reset-name-failed'
}

type NameResetRpcClient = {
  rpc: (fn: 'moderation_reset_name' | 'moderation_find_users', args: Row) => PromiseLike<QueryResult>
}

export interface ModerationNameResetInput {
  actorUserId: string
  /** The edge function's own admin check (ADMIN_EMAIL). The SQL function checks the account again. */
  actorIsAdmin: boolean
  adminEmail: string
  kind: NameResetKind
  /** The dashboard path: the account itself. Admin only. */
  targetUserId?: string | null
  /** The room path: a seat of a room. */
  roomId?: string | null
  targetPlayerId?: string | null
}

export interface ModerationNameResetResult {
  kind: NameResetKind
  auth_user_id: string | null
  /** False when the club had no name, initials or stadium: nothing was written. */
  changed: boolean
  /** The new name of a `display_name` reset. */
  display_name: string | null
}

export async function applyModerationNameReset(
  client: unknown,
  input: ModerationNameResetInput,
): Promise<ModerationNameResetResult> {
  const { data, error } = await (client as NameResetRpcClient).rpc('moderation_reset_name', {
    p_actor_user_id: input.actorUserId,
    p_actor_is_admin: input.actorIsAdmin === true,
    p_admin_email: input.adminEmail,
    p_kind: input.kind,
    p_target_user_id: input.targetUserId ?? null,
    p_room_id: input.roomId ?? null,
    p_target_player_id: input.targetPlayerId ?? null,
  })
  if (error) {
    // The client gets a code; the reason stays in the function log.
    console.error('[moderation-name-reset]', input.kind, error.message ?? NOT_AN_ERROR)
    throw new Error(nameResetErrorCode(error.message))
  }
  const result = record(data)
  return {
    kind: input.kind,
    auth_user_id: text(result.auth_user_id),
    changed: result.changed === true,
    display_name: text(result.display_name),
  }
}

export interface ModerationUserMatch {
  auth_user_id: string
  display_name: string | null
  club_name: string
  initials: string
  stadium: string
  slug: string | null
}

// The search of the admin dashboard: an account id, an e-mail, or a part of the name, the club
// name or the profile slug.
export async function findModerationUsers(client: unknown, query: unknown): Promise<ModerationUserMatch[]> {
  const cleanQuery = (text(query) ?? '').slice(0, 120)
  if (cleanQuery.length < 2) return []
  const { data, error } = await (client as NameResetRpcClient).rpc('moderation_find_users', { p_query: cleanQuery })
  if (error) throw new Error(error.message ?? 'moderation-user-search-failed')
  return (Array.isArray(data) ? data : []).map(record).flatMap((row) => {
    const authUserId = text(row.auth_user_id)
    if (!authUserId) return []
    return [{
      auth_user_id: authUserId,
      display_name: text(row.display_name),
      club_name: text(row.club_name) ?? '',
      initials: text(row.initials) ?? '',
      stadium: text(row.stadium) ?? '',
      slug: text(row.slug),
    }]
  })
}

type NameResetLogClient = {
  from: (table: 'moderation_name_resets' | 'profiles') => {
    select: (columns: string) => {
      order: (column: string, options: { ascending: boolean }) => {
        limit: (count: number) => PromiseLike<QueryResult>
      }
      in: (column: string, values: string[]) => PromiseLike<QueryResult>
    }
  }
}

export const NAME_RESET_LOG_COLUMNS = [
  'id',
  'created_at',
  'actor_auth_user_id',
  'actor_role',
  'actor_email',
  'target_auth_user_id',
  'kind',
  'previous',
  'replacement',
  'room_id',
  'room_code',
].join(',')

export interface ModerationNameResetLogEntry {
  id: string
  created_at: string | null
  actor_auth_user_id: string | null
  actor_role: 'admin' | 'moderator' | null
  actor_email: string | null
  /** The name the actor has now. */
  actor_name: string | null
  target_auth_user_id: string | null
  /** The name the target has now (it may have changed again since the reset). */
  target_name: string | null
  kind: NameResetKind | null
  /** `{ display_name }` for a name reset, `{ clubName, initials, stadium }` for a club reset. */
  previous: Record<string, string>
  /** The new name; '' for a club reset (the club has no name). */
  replacement: string | null
  room_code: string | null
}

function stringRecord(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value)).flatMap(([key, item]) => typeof item === 'string' ? [[key, item]] : []))
}

// Admin-only: the admin-members function calls this after its admin e-mail check. The latest
// resets of moderation_name_resets (0234), with the names the actor and the target have now.
export async function listModerationNameResets(client: unknown): Promise<{ entries: ModerationNameResetLogEntry[] }> {
  const db = client as NameResetLogClient
  const { data, error } = await db
    .from('moderation_name_resets')
    .select(NAME_RESET_LOG_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(NAME_RESET_LOG_LIMIT)
  if (error) throw new Error(error.message ?? 'name-reset-log-query-failed')
  const rows = (Array.isArray(data) ? data : []).map(record)
  const ids = [...new Set(rows.flatMap((row) => [text(row.actor_auth_user_id), text(row.target_auth_user_id)]).filter((id): id is string => !!id))]
  const names = new Map<string, string | null>()
  if (ids.length) {
    const profiles = await db.from('profiles').select('id,display_name').in('id', ids)
    // The names only help to read the list: without them the rows still show the ids.
    if (profiles.error) console.error('[moderation-name-reset-log]', profiles.error.message ?? 'profiles-query-failed')
    for (const profile of (Array.isArray(profiles.data) ? profiles.data : []).map(record)) {
      const id = text(profile.id)
      if (id) names.set(id, text(profile.display_name))
    }
  }
  return {
    entries: rows.map((row) => {
      const actor = text(row.actor_auth_user_id)
      const target = text(row.target_auth_user_id)
      const role = row.actor_role === 'admin' || row.actor_role === 'moderator' ? row.actor_role : null
      const kind = row.kind === 'display_name' || row.kind === 'club_name' ? row.kind : null
      return {
        id: String(row.id ?? ''),
        created_at: text(row.created_at),
        actor_auth_user_id: actor,
        actor_role: role,
        actor_email: text(row.actor_email),
        actor_name: actor ? names.get(actor) ?? null : null,
        target_auth_user_id: target,
        target_name: target ? names.get(target) ?? null : null,
        kind,
        previous: stringRecord(row.previous),
        replacement: typeof row.replacement === 'string' ? row.replacement : null,
        room_code: text(row.room_code),
      }
    }),
  }
}
