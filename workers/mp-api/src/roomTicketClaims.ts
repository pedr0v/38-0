// What a room ticket says about its account (issue #1, "Auth"; Phase 3, 4/7): the display name,
// membership, admin and moderator roles, the chat ban and the authorization version, read in one
// statement from public.mp_room_ticket_claims (migration 0245) and cleaned the way the legacy Edge
// Function cleans a seat's name. The migration header names the legacy rule behind every column.
//
// The room's periodic check reads the same roles, ban and version for a batch of accounts from
// public.mp_room_auth_state (readRoomAuthStates). Both map a row through accountAuthOf, so a ticket
// and a check never read one account two ways.
//
// Deno-clean (tests/deno/mpRoomTicketClaimsDb.ts runs it in Deno against the db:verify database):
// relative imports, no Worker or Node API, no npm import.
import { isAuthVersion, type RoomAccountAuth } from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { multiplayerLiveRoomsOf, type MultiplayerLiveRooms } from '../../../supabase/functions/_shared/multiplayerRoomLimits.ts'
import { isProfaneDisplayName } from '../../../supabase/functions/_shared/profanity.ts'
import { text } from '../../../supabase/functions/_shared/rowValues.ts'
import { UUID as ROOM_ACCOUNT_UUID } from './effectValues.ts'

/** The part of postgres.js the claims read uses (sql.unsafe with $n parameters). */
export interface ClaimsSql {
  unsafe(query: string, params?: unknown[]): PromiseLike<Record<string, unknown>[]>
}

export type RoomTicketAccount = {
  /** Null when the account has no usable name: the room shows its default ('Jogador'). */
  displayName: string | null
  member: boolean
  admin: boolean
  mod: boolean
  /** The ban the ticket carries: `until` in epoch ms, null for permanent. */
  chatBan: { until: number | null } | null
  /** The account's authorization version (mp_room_auth_versions, 0245): 0 until a role or ban changes. */
  authVersion: number
}

// cleanName, _shared/multiplayerResultRows.ts:64-71, and the ticket's own limit
// (DISPLAY_NAME_MAX of mpCore/roomTicket.ts).
export const TICKET_DISPLAY_NAME_MAX = 24

export const ROOM_TICKET_CLAIMS_QUERY = `
  select claims.display_name, claims.is_member, claims.is_admin, claims.is_moderator,
    claims.chat_banned, claims.chat_ban_until_ms, claims.auth_version
  from public.mp_room_ticket_claims($1::uuid) claims`

// The ticket route's single writer statement (0255): enroll under the account lock and return
// the canonical claims and live-room counts. The reader still serves the read-only consumers.
export const ROOM_TICKET_QUERY = 'select * from public.mp_room_prepare_ticket($1::uuid, $2::text)'

// The most accounts one mp_room_auth_state call answers (the function refuses more than 1024).
export const ROOM_AUTH_STATE_MAX = 1024

export const ROOM_AUTH_STATE_QUERY = `
  select state.user_id::text as user_id, state.auth_version, state.is_admin, state.is_moderator,
    state.chat_banned, state.chat_ban_until_ms, public.mp_room_account_exists(state.user_id) as account_exists
  from public.mp_room_auth_state($1::text::uuid[]) state`

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The seat name of a stored profile name, as cleanDisplayName (_shared/multiplayerResultRows.ts:64-67):
 * trimmed, whitespace runs collapsed to one space, cut at 24 characters, and no name at all when it
 * is profane. One difference, on purpose: the cut counts code points (Postgres `char_length`, the
 * ticket's own check) where the legacy `.slice(0, 24)` counts UTF-16 units, so a name with emoji
 * keeps up to 24 characters here and never ends on half a surrogate pair.
 */
export function ticketDisplayName(value: unknown): string | null {
  const collapsed = text(value)?.replace(/\s+/g, ' ')
  if (!collapsed) return null
  const name = Array.from(collapsed).slice(0, TICKET_DISPLAY_NAME_MAX).join('')
  return name && !isProfaneDisplayName(name) ? name : null
}

function untilOf(value: unknown): number | null {
  if (value == null) return null
  const ms = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  // A value the ticket cannot carry (beyond a safe integer) is a ban without an end: a ticket may
  // only make a ban longer, never lift it.
  return Number.isSafeInteger(ms) && ms > 0 ? ms : null
}

// postgres.js gives a bigint as a string. Anything that is not a safe non-negative integer throws:
// the route answers 503 rather than sign (or a room apply) a version that is not the account's.
function authVersionOf(value: unknown): number {
  const version = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  if (!isAuthVersion(version)) throw new Error('mp-room-ticket-claims: bad auth version')
  return version
}

/** Roles, chat ban and version of one row of either function. */
function accountAuthOf(row: Record<string, unknown> | undefined): Omit<RoomAccountAuth, 'userId'> {
  return {
    // No row at all (a null id) is an account that never changed: version 0.
    version: row ? authVersionOf(row.auth_version) : 0,
    admin: row?.is_admin === true,
    mod: row?.is_moderator === true,
    chatBan: row?.chat_banned === true ? { until: untilOf(row.chat_ban_until_ms) } : null,
  }
}

/** The claims of one account. An account with no profile or e-mail row reads as a plain one. */
export function ticketAccountOf(row: Record<string, unknown> | undefined): RoomTicketAccount {
  const { version, admin, mod, chatBan } = accountAuthOf(row)
  return {
    displayName: ticketDisplayName(row?.display_name),
    member: row?.is_member === true,
    admin,
    mod,
    chatBan,
    authVersion: version,
  }
}

export async function readRoomTicketAccount(sql: ClaimsSql, userId: string): Promise<RoomTicketAccount> {
  const rows = await sql.unsafe(ROOM_TICKET_CLAIMS_QUERY, [userId])
  return ticketAccountOf(rows[0])
}

export type RoomTicketPreparation =
  | { outcome: 'subscribed'; account: RoomTicketAccount; live: MultiplayerLiveRooms }
  | { outcome: 'account-deleted' }
  | { outcome: 'room-not-in-directory' }

/** Enroll and read the claims and live-room counts in one writer statement. No confirmation, no ticket. */
export async function readRoomTicket(sql: ClaimsSql, userId: string, code: string): Promise<RoomTicketPreparation> {
  if (!ROOM_ACCOUNT_UUID.test(userId)) throw new Error('mp-room-prepare-ticket: invalid account id')
  const rows = await sql.unsafe(ROOM_TICKET_QUERY, [userId, code])
  const row = rows[0]
  if (rows.length !== 1) throw new Error('mp-room-prepare-ticket: invalid row count')
  const outcome = row.outcome
  if (outcome === 'account-deleted') return { outcome }
  if (outcome === 'room-not-in-directory') return { outcome }
  if (outcome !== 'subscribed') throw new Error('mp-room-prepare-ticket: invalid outcome')
  return { outcome, account: ticketAccountOf(row), live: multiplayerLiveRoomsOf(row) }
}

/**
 * Version, roles and chat ban of a batch of accounts, one entry per distinct id (lower-cased), in
 * the order first asked. Throws on an id that is not a UUID, on more than ROOM_AUTH_STATE_MAX
 * distinct ids, and on an answer that does not cover exactly the ids asked. No query for no id.
 */
export async function readRoomAuthStates(sql: ClaimsSql, userIds: string[]): Promise<RoomAccountAuth[]> {
  const ids: string[] = []
  const asked = new Set<string>()
  for (const raw of userIds) {
    const id = typeof raw === 'string' ? raw.toLowerCase() : ''
    if (!UUID.test(id)) throw new Error('mp-room-auth-state: bad account id')
    if (asked.has(id)) continue
    asked.add(id)
    ids.push(id)
  }
  if (ids.length > ROOM_AUTH_STATE_MAX) throw new Error(`mp-room-auth-state: more than ${ROOM_AUTH_STATE_MAX} accounts`)
  if (ids.length === 0) return []

  // One text parameter, an array literal of ids already checked as UUIDs: the Worker's client runs
  // without type lookups (db.ts, fetch_types off), so it cannot send a typed array.
  const rows = await sql.unsafe(ROOM_AUTH_STATE_QUERY, [`{${ids.join(',')}}`])
  const byId = new Map<string, RoomAccountAuth>()
  for (const row of rows) {
    const userId = typeof row.user_id === 'string' ? row.user_id.toLowerCase() : ''
    if (!asked.has(userId) || byId.has(userId)) throw new Error('mp-room-auth-state: unexpected account in answer')
    byId.set(userId, { userId, ...accountAuthOf(row), ...(row.account_exists === false ? { deleted: true } : {}) })
  }
  return ids.map((id) => {
    const auth = byId.get(id)
    if (!auth) throw new Error('mp-room-auth-state: account missing from answer')
    return auth
  })
}
