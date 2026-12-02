// One structured log line per multiplayer-room request (issue #1, Phase 0 baseline).
//
// The line carries only operational fields: the action, the outcome, the latency, how many
// PostgREST/GoTrue/Storage calls the request made, the client build and platform, and two
// booleans (seat role and anonymous account). It never carries a token, a user id, an e-mail, a
// display name, a room code, an IP or chat text. Every field goes through an allow-list or a
// strict pattern, so a hostile request body cannot inject text into the log.
import { clientBuildAccepted } from '../../../src/clientBuild.ts'

export const MULTIPLAYER_REQUEST_LOG_TAG = 'mp-request'

// Every action the router knows. Anything else is logged as `unknown`.
export const MULTIPLAYER_LOGGED_ACTIONS = [
  'start_votekick',
  'vote_kick',
  'get_room',
  'weekend_status',
  'list_public',
  'list_chat',
  'player_profile',
  'live_draft_state',
  'list_my_rooms',
  'enter_weekend',
  'enter_daily',
  'enter_quick',
  'create_room',
  'join_room',
  'start_draft',
  'draft_progress',
  'live_draft_act',
  'confirm_draft',
  'set_speed',
  'start_live_round',
  'mark_live_ready',
  'send_chat',
  'report_chat_message',
  'admin_reset_name',
  'chat_moderation_role',
  'admin_chat_ban',
  'leave_room',
  'heartbeat',
] as const

const LOGGED_ACTIONS: ReadonlySet<string> = new Set(MULTIPLAYER_LOGGED_ACTIONS)

// Actions that put the caller in a seat. Only these log `isAnonymous` (open decision 5).
export const MULTIPLAYER_SEAT_CLAIM_ACTIONS: ReadonlySet<string> = new Set([
  'create_room',
  'join_room',
  'enter_daily',
  'enter_weekend',
  'enter_quick',
])

// Actions that a seat and a spectator both call. These log the viewer role.
const ROLE_ACTIONS: ReadonlySet<string> = new Set(['get_room', 'live_draft_state', 'live_draft_act'])

export type ClientPlatform = 'web' | 'ios' | 'android' | 'unknown'

export function logAction(value: unknown): string {
  if (typeof value !== 'string' || !value) return 'missing'
  return LOGGED_ACTIONS.has(value) ? value : 'unknown'
}

export function logClientPlatform(value: unknown): ClientPlatform {
  return value === 'web' || value === 'ios' || value === 'android' ? value : 'unknown'
}

// Build ids look like `2026-10-02.1`.
const CLIENT_BUILD_PATTERN = /^\d{4}-\d{2}-\d{2}\.\d{1,3}$/

export function logClientBuildId(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'missing'
  return typeof value === 'string' && CLIENT_BUILD_PATTERN.test(value) ? value : 'invalid'
}

// Router errors are short slugs (`room-not-found`). Free text, such as a raw database message,
// can quote row values, so it is logged as `internal`. The existing error log keeps the detail.
const ERROR_CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

// Router errors that append a detail after `:` (`chat_banned:<until>`, `invalid-capacity:<mode>:<n>`).
// Only these known codes are logged, and only by their prefix: the detail never reaches the log.
export const MULTIPLAYER_PREFIXED_ERROR_CODES: ReadonlySet<string> = new Set([
  'chat_banned',
  'invalid-capacity',
  'invalid-confirm-xi',
  'missing-cpu-draft',
  'missing-human-fallback-draft',
])

export function logErrorCode(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') return 'internal'
  if (ERROR_CODE_PATTERN.test(value)) return value
  const separator = value.indexOf(':')
  const prefix = separator > 0 ? value.slice(0, separator) : ''
  return MULTIPLAYER_PREFIXED_ERROR_CODES.has(prefix) ? prefix : 'internal'
}

export type MultiplayerRequestCounts = { sql: number; auth: number; storage: number; other: number }

export function emptyRequestCounts(): MultiplayerRequestCounts {
  return { sql: 0, auth: 0, storage: 0, other: 0 }
}

export function requestCountKey(url: string): keyof MultiplayerRequestCounts {
  let path: string
  try {
    path = new URL(url).pathname
  } catch {
    return 'other'
  }
  if (path.startsWith('/rest/v1/')) return 'sql'
  if (path.startsWith('/auth/v1/')) return 'auth'
  if (path.startsWith('/storage/v1/')) return 'storage'
  return 'other'
}

// A fetch for supabase-js clients that counts each call by API. One PostgREST call is one SQL
// statement or RPC, so `sql` is the number of database round trips of the request.
export function countingFetch(
  counts: MultiplayerRequestCounts,
  base: typeof fetch = fetch,
): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    counts[requestCountKey(url)]++
    return base(input, init)
  }) as typeof fetch
}

export type MultiplayerRequestLogInput = {
  body: Record<string, unknown>
  status: number
  error?: unknown
  latencyMs: number
  counts: MultiplayerRequestCounts
  isAnonymous?: boolean
}

export type MultiplayerRequestLog = {
  tag: typeof MULTIPLAYER_REQUEST_LOG_TAG
  action: string
  status: number
  ok: boolean
  error: string | null
  latencyMs: number
  sql: number
  auth: number
  storage: number
  clientBuildId: string
  buildAccepted: boolean
  platform: ClientPlatform
  role?: 'seat' | 'spectator'
  isAnonymous?: boolean
}

export function multiplayerRequestLog(input: MultiplayerRequestLogInput): MultiplayerRequestLog {
  const action = logAction(input.body.action)
  const error = logErrorCode(input.error)
  const entry: MultiplayerRequestLog = {
    tag: MULTIPLAYER_REQUEST_LOG_TAG,
    action,
    status: Number.isInteger(input.status) ? input.status : 0,
    ok: input.status < 400 && error === null,
    error,
    latencyMs: Math.max(0, Math.round(input.latencyMs)),
    sql: input.counts.sql,
    auth: input.counts.auth,
    storage: input.counts.storage,
    clientBuildId: logClientBuildId(input.body.clientBuildId),
    buildAccepted: clientBuildAccepted(input.body.clientBuildId),
    platform: logClientPlatform(input.body.clientPlatform),
  }
  if (ROLE_ACTIONS.has(action)) {
    const token = input.body.playerToken
    entry.role = typeof token === 'string' && token ? 'seat' : 'spectator'
  }
  if (MULTIPLAYER_SEAT_CLAIM_ACTIONS.has(action) && typeof input.isAnonymous === 'boolean') {
    entry.isAnonymous = input.isAnonymous
  }
  return entry
}
