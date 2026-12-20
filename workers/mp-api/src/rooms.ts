// Room routes of mp-api (issue #1, "Protocol" and "Auth"; Phase 3, 4/7).
//
//   POST /v1/rooms/<CODE>/ticket
//     Needs the Supabase token. Answers a room ticket (mpCore/roomTicket.ts) for that account and
//     that room. One writer statement (mp_room_prepare_ticket, 0255) durably subscribes even
//     without a seat and returns the claims, their authorization version and live-room limits.
//     `exp` is the token's `exp`, at most one hour
//     after `iat`. Optional body `{formationId}`; a formation the rooms do not know is null. At
//     most TICKET_LIMIT tickets a minute per account (wrangler.jsonc), on top of the routes' limit
//     per address. An account at the join limit across both runtimes gets a ticket only for a room
//     whose RoomDO says it holds a seat there (`seatHeld`, below): 409 `join-limit-active` when it
//     holds none, 503 `room-runtime-unavailable` when the room cannot say. A token whose account
//     was deleted since it was issued gets the answer of a token the route refuses, 401
//     `invalid-token` (0255): the answer says nothing about the account.
//   GET /v1/rooms/<CODE>/ws
//     The WebSocket of the room. No token here: the ticket travels in the `hello` frame, which
//     RoomDO checks. mp-api forwards the upgrade request, untouched, to RoomDO(<CODE>) through the
//     ROOMS binding (mp-rooms) and returns its answer as is. Untouched matters: RoomDO counts the
//     upgrades of a client by CF-Connecting-IP, which Cloudflare writes on the request (a client
//     cannot set it) and the forward keeps. A code no room has gets 404 from RoomDO, which writes
//     nothing for it.
//
// Only 7-character codes reach a Durable Object (issue #1, "Phase 3": legacy rooms keep 6 or 8),
// and both routes answer 404 `room-runtime-off` while MP_ROOM_RUNTIME is `edge`, so a client falls
// back to the legacy runtime. Whether a NEW room goes to a Durable Object (do-staff, do-percent) is
// the create route's decision, not these.
//
// A revoked Supabase session keeps its token until `exp` (workers/README.md, "Room routes"), and
// a ticket signed with it lives as long: at most one hour. Decided: that hour is accepted. The
// token only ever gets what the account has; what a moderator or a ban change takes is taken by
// the authorization version (roomTicket.ts), not by the session.
//
// Never log a ticket, a token, a user id, the body or a name: the logs carry the route, the status
// and an error code (index.ts), and the failures below log their class only.
import { authFailureStatus, bearerToken, verifySupabaseJwt } from './auth.ts'
import { openWriteDb } from './db.ts'
import type { Env } from './env.ts'
import { readFlags } from './flags.ts'
import { errorJson, json } from './http.ts'
import { limited } from './limits.ts'
import type { ReadDeps } from './rankings.ts'
import { readRoomTicket, type RoomTicketAccount } from './roomTicketClaims.ts'
import { multiplayerTicketAtJoinLimit } from '../../../supabase/functions/_shared/multiplayerRoomLimits.ts'
import {
  newRoomTicketNonce,
  ROOM_TICKET_MAX_LIFETIME_MS,
  ROOM_TICKET_SECRET_MIN_LENGTH,
  signRoomTicket,
} from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { ROOM_FORMATION_IDS } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

export type RoomRoute = 'room-ticket' | 'room-ws'

export type RoomRouteDeps = ReadDeps & {
  /** The writer client for ticket preparation (tests pass a fake). */
  openWriteDb?: typeof openWriteDb
  /** A new ticket nonce (tests pin it). */
  newNonce?: () => string
}

// Room codes of the Durable Object runtime: 7 characters (issue #1, "Rooms, directory and limits").
const DO_ROOM_CODE = /^[A-Z0-9]{7}$/
const ROOM_PATH = /^\/v1\/rooms\/([^/]+)\/(ticket|ws)$/
/** The largest ticket request body: `{"formationId":"4-2-3-1"}` is 25 bytes. */
export const ROOM_TICKET_BODY_MAX_BYTES = 1024
/** How long a ticket at the join limit waits for the room's seat check (RoomDO.seatHeld). */
export const ROOM_SEAT_CHECK_MS = 3000

export type RoomPath = { route: RoomRoute; code: string | null }

/** The room route of a path, with its code when it is a Durable Object code (else null: 404). */
export function roomPathOf(pathname: string): RoomPath | null {
  const match = ROOM_PATH.exec(pathname)
  if (!match) return null
  const code = match[1].toUpperCase()
  return { route: match[2] === 'ticket' ? 'room-ticket' : 'room-ws', code: DO_ROOM_CODE.test(code) ? code : null }
}

export class BadBody extends Error {
  constructor() {
    super('bad-request')
    this.name = 'BadBody'
  }
}

// The body, up to `max` bytes, read as bytes so a long body is refused without being held whole.
export async function smallBody(request: Request, max: number = ROOM_TICKET_BODY_MAX_BYTES): Promise<string> {
  const declared = request.headers.get('content-length')
  if (declared !== null && !(Number(declared) <= max)) throw new BadBody()
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const read: ReadableStreamReadResult<unknown> = await reader.read()
    if (read.done) break
    const value = read.value
    // Workers always hand request bodies over as bytes; anything else fails as it did before the check.
    if (!(value instanceof Uint8Array)) throw new TypeError('mp-api-body-chunk-not-bytes')
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => console.warn(JSON.stringify({ evt: 'mp-api-body-cancel-error' })))
      throw new BadBody()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
  } catch {
    throw new BadBody()
  }
}

/** The formation of a ticket request: an empty body, or a JSON object whose formationId may be anything. */
export function ticketFormation(body: string): string | null {
  if (!body.trim()) return null
  return roomFormationOf(jsonObject(body))
}

/** A JSON object body, or BadBody. */
export function jsonObject(body: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    throw new BadBody()
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new BadBody()
  return value as Record<string, unknown>
}

/** The `formationId` of a request body: one the rooms know, else null (the room's default). */
export function roomFormationOf(body: Record<string, unknown>): string | null {
  const formation = Object.prototype.hasOwnProperty.call(body, 'formationId') ? body.formationId : null
  return typeof formation === 'string' && ROOM_FORMATION_IDS.includes(formation) ? formation : null
}

/** The ticket secret when it can sign, else null after logging which case (never the value). */
export function usableTicketSecret(env: Env): string | null {
  const secret = env.MP_TICKET_SECRET
  if (typeof secret === 'string' && secret.length >= ROOM_TICKET_SECRET_MIN_LENGTH) return secret
  console.error(JSON.stringify({ evt: 'mp-api-ticket-secret-unusable', reason: typeof secret === 'string' ? 'too-short' : 'missing' }))
  return null
}

/** The `exp` of a ticket signed now for a token that ends at `tokenExp` (s); null when none is left. */
export function ticketExp(tokenExp: number, now: number): { iat: number; exp: number } | null {
  const iat = Math.floor(now / 1000)
  const exp = Math.min(tokenExp, iat + ROOM_TICKET_MAX_LIFETIME_MS / 1000)
  return exp > iat ? { iat, exp } : null
}

/** Signs the ticket of `account` for room `code` (the claims of roomTicketClaims.ts). */
export async function issueRoomTicket(
  secret: string,
  args: { userId: string; code: string; iat: number; exp: number; nonce: string; account: RoomTicketAccount; formationId: string | null },
): Promise<{ ticket: string; expiresAt: string }> {
  const { account } = args
  const ticket = await signRoomTicket(
    {
      userId: args.userId,
      code: args.code,
      iat: args.iat,
      exp: args.exp,
      nonce: args.nonce,
      displayName: account.displayName,
      member: account.member,
      admin: account.admin,
      mod: account.mod,
      chatBan: account.chatBan,
      formationId: args.formationId,
      authVersion: account.authVersion,
    },
    secret,
  )
  return { ticket, expiresAt: new Date(args.exp * 1000).toISOString() }
}

type RoomSeatStub = { seatHeld(userId: string): Promise<unknown> }

/**
 * Whether the account holds a seat of the room of `code`, as the room itself says (RoomDO.seatHeld,
 * one RPC through ROOMS). Null when the room could not say: no binding, a throw, no answer within
 * `timeoutMs`, an answer that is not a boolean. Logs the case, never the account or the code.
 */
export async function roomSeatHeld(env: Env, code: string, userId: string, timeoutMs: number = ROOM_SEAT_CHECK_MS): Promise<boolean | null> {
  const failed = (error: string) => {
    console.error(JSON.stringify({ evt: 'mp-api-ticket-seat-check-error', error }))
    return null
  }
  if (!env.ROOMS) return failed('no-binding')
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<'timeout'>((done) => { timer = setTimeout(() => done('timeout'), timeoutMs) })
  try {
    const answer = await Promise.race([(env.ROOMS.getByName(code) as unknown as RoomSeatStub).seatHeld(userId), timeout])
    if (answer === 'timeout') return failed('timeout')
    return typeof answer === 'boolean' ? answer : failed('bad-answer')
  } catch (error) {
    return failed(errorName(error))
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

async function runtimeOff(env: Env, now: number): Promise<boolean> {
  return (await readFlags(env, now)).roomRuntime.mode === 'edge'
}

export async function handleRoomTicket(request: Request, env: Env, deps: RoomRouteDeps, code: string, now: number): Promise<Response> {
  if (await runtimeOff(env, now)) return errorJson(request, env, 'room-runtime-off', 404)

  // Anonymous Supabase accounts get a ticket too: the legacy server seats them (it only logs
  // `isAnonymous` on a seat claim, multiplayer-room/index.ts:4560 and
  // _shared/multiplayerRequestLog.ts:46-53); the client keeps them out (src/multiplayerClient.ts:868).
  // Decision 5 of the plan (no seats for anonymous accounts) is not in force yet.
  const auth = await verifySupabaseJwt(bearerToken(request), env.SUPABASE_URL, deps)
  if (!auth.ok) return errorJson(request, env, auth.error, authFailureStatus(auth.error))
  if (await limited(env.TICKET_LIMIT, auth.user.userId)) return errorJson(request, env, 'rate-limited', 429, { 'Retry-After': '60' })

  let formationId: string | null
  try {
    formationId = ticketFormation(await smallBody(request))
  } catch {
    return errorJson(request, env, 'bad-request', 400)
  }

  const secret = usableTicketSecret(env)
  if (!secret) return errorJson(request, env, 'ticket-unavailable', 503)

  const times = ticketExp(auth.user.exp, now)
  if (!times) return errorJson(request, env, 'token-expired', 401)

  // A ticket holder can leave an identity in SQLite without ever claiming a seat. Use the
  // writer's single statement for both enrollment (before signing) and the canonical reads.
  const db = (deps.openWriteDb ?? openWriteDb)(env)
  if (!db) return errorJson(request, env, 'db-unavailable', 503)
  let read
  try {
    read = await readRoomTicket(db.sql, auth.user.userId, code)
  } catch (error) {
    // The error class only: a database error message may quote the user id.
    console.error(JSON.stringify({ evt: 'mp-api-ticket-claims-error', error: errorName(error) }))
    return errorJson(request, env, 'db-error', 503)
  } finally {
    const closing = db.close()
    if (deps.waitUntil) deps.waitUntil(closing)
    else await closing
  }

  // A Supabase token outlives the deletion of its account until `exp`: no ticket for an account
  // that is gone (its rooms forget it through the deletion queue, roomDeletions.ts). The answer is
  // the one of a token the route refuses, status and body: it does not say whether the account
  // exists. The reason stays in the log, with no account. The client watches the room without a
  // ticket after a 401 (src/mpRoomApi.ts), as any visitor may.
  if (read.outcome === 'account-deleted') {
    console.warn(JSON.stringify({ evt: 'mp-api-ticket-refused', reason: 'account-deleted' }))
    return errorJson(request, env, 'invalid-token', authFailureStatus('invalid-token'))
  }
  if (read.outcome === 'room-not-in-directory') return errorJson(request, env, 'room-not-found', 404)

  // The join limit across both runtimes (0250, _shared/multiplayerRoomLimits.ts): an account that
  // already sits in 2 rooms it does not host, legacy or Durable Object (this one aside), gets a
  // ticket only when this room says it holds a seat here, a reconnect: the room, not the directory,
  // whose member rows come through the room's outbox and can be late both ways (a seat whose row has
  // not landed, a `leave` whose row is still active). A seat given up is a new join (409, as the
  // legacy rejoin after `left`). A room that cannot say gets 503 and no ticket: an unknown is never
  // a new join past the limit. The cost (one RPC to RoomDO, which may wake it) is paid only here,
  // at the limit; under it nothing is asked. Refused, the account still watches the room through
  // the socket without a ticket. Soft, as the legacy limit: read before the room seats it.
  if (multiplayerTicketAtJoinLimit(read.live)) {
    const seated = await roomSeatHeld(env, code, auth.user.userId)
    if (seated === null) return errorJson(request, env, 'room-runtime-unavailable', 503)
    if (!seated) {
      console.warn(JSON.stringify({ evt: 'mp-api-ticket-refused', reason: 'join-limit-active' }))
      return errorJson(request, env, 'join-limit-active', 409)
    }
    console.log(JSON.stringify({ evt: 'mp-api-ticket-seat-held' }))
  }
  const { account } = read

  const issued = await issueRoomTicket(secret, {
    userId: auth.user.userId,
    code,
    ...times,
    nonce: (deps.newNonce ?? newRoomTicketNonce)(),
    account,
    formationId,
  })
  return json(request, env, { ok: true, ...issued })
}

export async function handleRoomSocket(request: Request, env: Env, code: string, now: number): Promise<Response> {
  if (await runtimeOff(env, now)) return errorJson(request, env, 'room-runtime-off', 404)
  if ((request.headers.get('upgrade') ?? '').trim().toLowerCase() !== 'websocket') {
    return errorJson(request, env, 'upgrade-required', 426, { Upgrade: 'websocket' })
  }
  if (!env.ROOMS) return errorJson(request, env, 'room-runtime-unavailable', 503)
  try {
    return await env.ROOMS.getByName(code).fetch(request)
  } catch (error) {
    console.error(JSON.stringify({ evt: 'mp-api-room-forward-error', error: errorName(error) }))
    return errorJson(request, env, 'room-runtime-unavailable', 503)
  }
}
