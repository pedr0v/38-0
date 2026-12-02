// The create route of the Durable Object rooms (issue #1, "Rooms, directory and limits"; Phase 3,
// 4/7):
//
//   POST /v1/rooms
//     Needs the Supabase token. Body (2 KB at most): competition, visibility, capacity, a client
//     request id (required: a retry with the same id gets the same room), and the host's choices
//     as the legacy create_room takes them (formationId, stars, playStyle, speed, encyclopedia,
//     clientPlatform, clientStoreVersion). Answers the room's code and the creator's ticket, so the
//     client opens the room's WebSocket (`GET /v1/rooms/<code>/ws`) with no other call.
//
// Which runtime a new custom room gets is this route's decision (MP_ROOM_RUNTIME, flags.ts): `edge`
// answers 404 `room-runtime-off` before anything else (no token check, no database, no secret). An
// account the flag does not pick (do-staff: the accounts of MP_ROOM_STAFF; do-percent:N: a stable
// bucket of the account id, plus the staff; do-all: everyone) gets `room-runtime-off` too, with no
// read of the database, unless the client marks the body as the recovery of a request id it is not
// sure about (`recovery: true`: a request read back from the client's record, or one whose earlier
// try had no answer it could read) and the directory holds a reservation of its own for that id: a
// request the account sent while the flag picked it, whose answer it lost (a drain moves
// MP_ROOM_RUNTIME to do-staff with no staff while such rooms live). That request goes on as a retry
// (below) and gets its room, so the client's record of it ends with the room instead of waiting for
// the player to give up. A new request of an account out of the group (no mark) costs nothing on the
// database, so `do-percent` adds no read to the creates of the accounts it leaves out. The read is
// one indexed statement keyed by the verified account and the request id: it never sees another
// account's row, and it writes nothing. The mark only allows that read: a body that carries it
// without a reservation of its own gets `room-runtime-off`, and with one it is a retry like any
// other. When the read fails the answer is still `room-runtime-off`: the client takes a 404 as
// proof of no room only for an id with no uncertain past (src/mpRoomApi.ts), and an id with no
// uncertain past was never sent, so it has no reservation.
// A client that reads `room-runtime-off` creates the room on the legacy runtime, as before. An
// Arena room, a Weekend room and "Jogar agora" are not custom rooms: they answer `room-runtime-off`
// too (MP_ARENA_RUNTIME and MP_WEEKEND_RUNTIME, later phases).
//
// The rules are the legacy createRoom's (multiplayer-room/index.ts:2469-2600), read from the same
// shared modules: the competition and its sizes, league and format (multiplayerRoomCreate.ts), the
// competitions only a member hosts and a private room (multiplayerPrivateRooms.ts), the launch lock
// of a season (multiplayerCreateLock.ts), the engine version live now and the leagues it plays
// (competitionLaunch.ts, with the start of the version read from the database as engineSchedule.ts
// reads it) and the limit of one live room per host, across both runtimes. What the account is
// (name, membership, Patrono, roles, ban, its live rooms, the room of this request) comes from one
// statement, public.mp_room_create_claims (migration 0249), as mp_api_writer.
//
// Then, in this order:
//   1. the directory row (multiplayer_room_directory, 0246) with the host, the request id and the
//      room's settings, status `lobby`. Its unique keys make the create idempotent: the same
//      (host, request id) finds the row of the first try; a code another room holds draws another.
//      That row is the reservation: a retry whose competition, visibility or capacity is not the
//      row's answers 409 `room-request-mismatch` and changes nothing (no rule is read from a body
//      that is not the room's, so the league and the engine version are always the row's);
//   2. RoomDO(<code>).create(init) through the ROOMS binding (an RPC, no route). A room that exists
//      already (a retry after a lost answer) answers `room-exists`, which is a success here;
//   3. the creator's ticket, signed with the claims of step 0, which the creator's seat took too.
// A failure after step 1 answers 503 and the client retries with the same request id: the retry
// finds the row and creates the room. A row whose room never comes (the client gave up) holds no
// seat; it stops counting for the host's limit after 2 minutes, and the room code is never reused.
//
// Never log a token, a ticket, a user id, a room code, a name or the body: the failures below log
// their class or their code only.
import { authFailureStatus, bearerToken, verifySupabaseJwt } from './auth.ts'
import { openWriteDb } from './db.ts'
import type { Env } from './env.ts'
import { readFlags, type MpFlags } from './flags.ts'
import { errorJson, json } from './http.ts'
import { limited } from './limits.ts'
import type { EffectDb } from './roomEffects.ts'
import { ticketAccountOf, type RoomTicketAccount } from './roomTicketClaims.ts'
import type { RoomRouteDeps } from './rooms.ts'
import { BadBody, issueRoomTicket, jsonObject, roomFormationOf, smallBody, ticketExp, usableTicketSecret } from './rooms.ts'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT_MS, engineVersionAt } from '../../../src/engine/engineVersion.ts'
import { leagueEngineVersionAtStart, leaguePlaysOnEngineVersion, storeBinaryDeclaresLeague } from '../../../supabase/functions/_shared/competitionLaunch.ts'
import type { RoomInit } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { newRoomTicketNonce, roomActorFromClaims, roomUserKey } from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { multiplayerCreateLockAt, multiplayerCreateLockError } from '../../../supabase/functions/_shared/multiplayerCreateLock.ts'
import { canHostMultiplayerVisibility } from '../../../supabase/functions/_shared/multiplayerPrivateRooms.ts'
import { validCompetition, validVisibility, type Competition, type Visibility } from '../../../supabase/functions/_shared/multiplayerResultRows.ts'
import {
  MULTIPLAYER_ROOM_CODE_ALPHABET,
  multiplayerCompetitionConfig,
  multiplayerHostNeedsMember,
  multiplayerRoomSizeAllowed,
} from '../../../supabase/functions/_shared/multiplayerRoomCreate.ts'

/** The largest create body: the fields below with long values are ~400 bytes. */
export const ROOM_CREATE_BODY_MAX_BYTES = 2048
/** Codes drawn before the route gives up (32^7 codes: a collision is already rare). */
export const ROOM_CODE_TRIES = 5
const ROOM_CODE_LENGTH = 7

export const ROOM_CREATE_CLAIMS_QUERY = `
  select claims.display_name, claims.is_member, claims.is_patron, claims.is_admin, claims.is_moderator,
    claims.chat_banned, claims.chat_ban_until_ms, claims.auth_version, claims.engine_starts_at_ms,
    claims.hosts_active_room, claims.existing_room_id::text as existing_room_id, claims.existing_code,
    claims.existing_visibility, claims.existing_competition, claims.existing_capacity, claims.existing_status
  from public.mp_room_create_claims($1::uuid, $2::text, $3::integer) claims`

// Whether this (host, request id) holds a directory row: the unique key (host_user_id,
// client_request_id) of 0246, read as mp_api_writer (select on the directory, 0246).
export const ROOM_RESERVATION_QUERY = `
  select true as reserved
  from public.multiplayer_room_directory directory
  where directory.host_user_id = $1::uuid
    and directory.client_request_id = $2::text
  limit 1`

// `on conflict do nothing` covers both unique keys: no row back is a code another room holds or a
// row of this (host, request id) another try inserted meanwhile; the route reads the claims again
// to tell which.
export const ROOM_DIRECTORY_INSERT = `
  insert into public.multiplayer_room_directory
    (room_id, code, host_user_id, client_request_id, visibility, competition, capacity, status)
  values ($1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text, $7::integer, 'lobby')
  on conflict do nothing
  returning room_id::text as room_id`

export type RoomCreateDeps = RoomRouteDeps & {
  newRoomId?: () => string
  newRoomCode?: () => string
  newSeed?: () => number
}

/** The answer of RoomDO.create (RoomApplied of mp-rooms; only these fields are read). */
type RoomCreateAnswer = { committed?: unknown; error?: unknown }
type RoomCreateStub = { create(init: RoomInit): Promise<RoomCreateAnswer> }

export type RoomCreateRequest = {
  competition: Competition
  visibility: Visibility
  capacity: number
  clientRequestId: string
  // The client is not sure an earlier try of this id made no room (see the head of this module):
  // only this lets an account the flag does not pick have its reservation read. Not a rule of the
  // room, so not compared with the reservation.
  recovery: boolean
  formationId: string | null
  stars: boolean
  playStyle: 'defensive' | 'offensive' | null
  speed: 'normal' | 'fast'
  encyclopedia: boolean
  clientPlatform: unknown
  clientStoreVersion: unknown
}

export type RoomCreateParse =
  | { ok: true; request: RoomCreateRequest }
  | { ok: false; error: 'room-runtime-off' | 'invalid-room' | 'invalid-capacity' | 'bad-request' }

// cleanClientId of the legacy runtime (multiplayer-room/index.ts:680-684); required here.
const CLIENT_REQUEST_ID = /^[a-z0-9:_-]{8,96}$/i

/** The create request of a body, or why it is refused. Pure. */
export function roomCreateRequestOf(body: Record<string, unknown>): RoomCreateParse {
  // Not a custom room: another runtime flag decides where it goes (later phases).
  if (body.competition === 'weekend' || body.weekendEventId != null || body.dailyChallenge === true || body.quickPlay != null) {
    return { ok: false, error: 'room-runtime-off' }
  }
  const clientRequestId = typeof body.clientRequestId === 'string' ? body.clientRequestId.trim() : ''
  if (!CLIENT_REQUEST_ID.test(clientRequestId)) return { ok: false, error: 'bad-request' }
  const competition = validCompetition(body.competition)
  const visibility = validVisibility(body.visibility)
  const capacity = typeof body.capacity === 'number' && Number.isSafeInteger(body.capacity) ? body.capacity : null
  if (!competition || competition === 'weekend' || !visibility || !capacity) return { ok: false, error: 'invalid-room' }
  if (!multiplayerRoomSizeAllowed(competition, capacity)) return { ok: false, error: 'invalid-capacity' }
  return {
    ok: true,
    request: {
      competition,
      visibility,
      capacity,
      clientRequestId,
      recovery: body.recovery === true,
      formationId: roomFormationOf(body),
      stars: body.stars === true,
      playStyle: body.playStyle === 'defensive' || body.playStyle === 'offensive' ? body.playStyle : null,
      speed: body.speed === 'normal' ? 'normal' : 'fast',
      encyclopedia: body.encyclopedia === true,
      clientPlatform: body.clientPlatform,
      clientStoreVersion: body.clientStoreVersion,
    },
  }
}

/**
 * Whether a request is the one its reservation was written for: the directory row of the same
 * (host, request id) keeps competition, visibility and capacity, and a retry must ask for the same.
 * The other choices (speed, stars, style, encyclopedia, formation) are not kept by the row: the
 * create that reaches RoomDO first sets them, and RoomDO answers `room-exists` to any later one.
 */
export function roomRequestMatches(request: RoomCreateRequest, room: { competition: Competition; visibility: Visibility; capacity: number }): boolean {
  return request.competition === room.competition && request.visibility === room.visibility && request.capacity === room.capacity
}

/** The bucket (0..99) of an account under do-percent: the same account always lands in the same one. */
export async function roomRuntimeBucket(userId: string): Promise<number> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`38-0:mp-room-runtime:${userId}`)))
  return (((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0) % 100
}

/** Whether the flags put a new custom room of this account on a Durable Object. */
export async function roomRuntimePicks(flags: MpFlags, userId: string): Promise<boolean> {
  const runtime = flags.roomRuntime
  if (runtime.mode === 'edge') return false
  if (runtime.mode === 'do-all') return true
  if (flags.roomStaff.has(userId.toLowerCase())) return true
  if (runtime.mode === 'do-staff') return false
  return (await roomRuntimeBucket(userId)) < runtime.percent
}

export function newRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH)
  crypto.getRandomValues(bytes)
  let code = ''
  for (const byte of bytes) code += MULTIPLAYER_ROOM_CODE_ALPHABET[byte % MULTIPLAYER_ROOM_CODE_ALPHABET.length]
  return code
}

// randomSeed of the legacy runtime (multiplayer-room/index.ts:840-844).
export function newRoomSeed(): number {
  const bytes = new Uint32Array(1)
  crypto.getRandomValues(bytes)
  return bytes[0] & 0x7fffffff
}

type CreateClaims = {
  account: RoomTicketAccount
  patron: boolean
  engineStartsAtMs: number | null
  hostsActiveRoom: boolean
  existing: { roomId: string; code: string; visibility: Visibility; competition: Competition; capacity: number } | null
}

function msOf(value: unknown): number | null {
  const ms = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(ms) ? ms : null
}

/** The claims row of mp_room_create_claims. Throws on a row it cannot read (the route answers 503). */
export function createClaimsOf(row: Record<string, unknown> | undefined): CreateClaims {
  if (!row) throw new Error('mp-room-create-claims: no row')
  const existingId = typeof row.existing_room_id === 'string' ? row.existing_room_id.toLowerCase() : null
  let existing: CreateClaims['existing'] = null
  if (existingId) {
    const competition = validCompetition(row.existing_competition)
    const visibility = validVisibility(row.existing_visibility)
    const capacity = typeof row.existing_capacity === 'number' ? row.existing_capacity : Number(row.existing_capacity)
    const code = typeof row.existing_code === 'string' ? row.existing_code : ''
    // A row this route wrote has all of them; one without (a room_status of a room that was never
    // created here) cannot be this request's room.
    if (!competition || competition === 'weekend' || !visibility || !Number.isSafeInteger(capacity) || !/^[A-Z0-9]{7}$/.test(code)) {
      throw new Error('mp-room-create-claims: unreadable room of the request')
    }
    existing = { roomId: existingId, code, visibility, competition, capacity }
  }
  return {
    account: ticketAccountOf(row),
    patron: row.is_patron === true,
    engineStartsAtMs: msOf(row.engine_starts_at_ms),
    hostsActiveRoom: row.hosts_active_room === true,
    existing,
  }
}

type Refusal = 'member-required' | 'patron-required' | 'competition-not-live' | 'create-limit-active'

/** What the legacy createRoom refuses, for this account and request, at `now`. Pure. */
export function roomCreateRefusal(request: RoomCreateRequest, claims: CreateClaims, now: number): { refusal: Refusal } | { engineVersion: number } {
  const { league } = multiplayerCompetitionConfig(request.competition)
  const live = engineVersionAt(now, claims.engineStartsAtMs ?? ENGINE_VERSION_STARTS_AT_MS)
  if (!leaguePlaysOnEngineVersion(league, live) && !storeBinaryDeclaresLeague(league, request.clientPlatform, request.clientStoreVersion)) {
    return { refusal: 'competition-not-live' }
  }
  const isMember = claims.account.member
  if (!canHostMultiplayerVisibility(request.visibility, isMember)) return { refusal: 'member-required' }
  if (multiplayerHostNeedsMember(request.competition) && !isMember) return { refusal: 'member-required' }
  const lock = multiplayerCreateLockError(multiplayerCreateLockAt(request.competition, now), { isMember, isPatron: claims.patron })
  if (lock) return { refusal: lock }
  // The room of this request is not "another live room": a retry passes.
  if (!claims.existing && claims.hostsActiveRoom) return { refusal: 'create-limit-active' }
  return { engineVersion: leagueEngineVersionAtStart(league, live) }
}

const REFUSAL_STATUS: Record<Refusal, number> = {
  'member-required': 403,
  'patron-required': 403,
  'competition-not-live': 403,
  'create-limit-active': 409,
}

class CreateFailed extends Error {
  readonly code: 'code-collision' | 'room-runtime-unavailable'
  constructor(code: 'code-collision' | 'room-runtime-unavailable') {
    super(code)
    this.name = 'CreateFailed'
    this.code = code
  }
}

/**
 * Whether the account holds a reservation (a directory row) of this request id. False when it cannot
 * be read: see the head of this module for why that answer is safe. Logs the class of a failure only.
 */
async function reservationHeld(env: Env, deps: RoomCreateDeps, userId: string, clientRequestId: string): Promise<boolean> {
  const db = (deps.openWriteDb ?? openWriteDb)(env)
  if (!db) return false
  try {
    const rows = await db.sql.unsafe(ROOM_RESERVATION_QUERY, [userId, clientRequestId]) as Record<string, unknown>[]
    return rows.length > 0
  } catch (error) {
    console.error(JSON.stringify({ evt: 'mp-api-room-create-error', stage: 'reservation', error: error instanceof Error ? error.name : 'unknown' }))
    return false
  } finally {
    const closing = db.close()
    if (deps.waitUntil) deps.waitUntil(closing)
    else await closing
  }
}

async function readClaims(db: EffectDb, userId: string, clientRequestId: string): Promise<CreateClaims> {
  const rows = await db.sql.unsafe(ROOM_CREATE_CLAIMS_QUERY, [userId, clientRequestId, ENGINE_VERSION]) as Record<string, unknown>[]
  return createClaimsOf(rows[0])
}

export async function handleRoomCreate(request: Request, env: Env, deps: RoomCreateDeps, now: number): Promise<Response> {
  const flags = await readFlags(env, now)
  if (flags.roomRuntime.mode === 'edge') return errorJson(request, env, 'room-runtime-off', 404)

  const auth = await verifySupabaseJwt(bearerToken(request), env.SUPABASE_URL, deps)
  if (!auth.ok) return errorJson(request, env, auth.error, authFailureStatus(auth.error))
  const userId = auth.user.userId
  if (await limited(env.CREATE_LIMIT, userId)) return errorJson(request, env, 'rate-limited', 429, { 'Retry-After': '60' })

  let parsed: RoomCreateParse
  try {
    parsed = roomCreateRequestOf(jsonObject(await smallBody(request, ROOM_CREATE_BODY_MAX_BYTES)))
  } catch (error) {
    if (error instanceof BadBody) return errorJson(request, env, 'bad-request', 400)
    throw error
  }
  if (!parsed.ok) return errorJson(request, env, parsed.error, parsed.error === 'room-runtime-off' ? 404 : 400)
  const body = parsed.request
  // An account the flag does not pick: only the recovery of a reservation of its own goes on (a
  // retry); a new request is answered with no read.
  if (!(await roomRuntimePicks(flags, userId)) && !(body.recovery && await reservationHeld(env, deps, userId, body.clientRequestId))) {
    return errorJson(request, env, 'room-runtime-off', 404)
  }

  // Everything the create needs, before it writes anything.
  const secret = usableTicketSecret(env)
  if (!secret) return errorJson(request, env, 'ticket-unavailable', 503)
  const times = ticketExp(auth.user.exp, now)
  if (!times) return errorJson(request, env, 'token-expired', 401)
  if (!env.ROOMS) return errorJson(request, env, 'room-runtime-unavailable', 503)
  const db = (deps.openWriteDb ?? openWriteDb)(env)
  if (!db) return errorJson(request, env, 'db-unavailable', 503)

  // A retry that asks for another room than its reservation: refused, the row left as it is.
  const mismatch = () => {
    console.warn(JSON.stringify({ evt: 'mp-api-room-create-refused', reason: 'room-request-mismatch' }))
    return errorJson(request, env, 'room-request-mismatch', 409)
  }

  try {
    let claims = await readClaims(db, userId, body.clientRequestId)
    if (claims.existing && !roomRequestMatches(body, claims.existing)) return mismatch()
    // The body is the reservation's (or there is none yet): its rules are the room's.
    const decided = roomCreateRefusal(body, claims, now)
    if ('refusal' in decided) return errorJson(request, env, decided.refusal, REFUSAL_STATUS[decided.refusal])

    let room = claims.existing
    for (let tries = 0; !room && tries < ROOM_CODE_TRIES; tries += 1) {
      const roomId = (deps.newRoomId ?? (() => crypto.randomUUID()))()
      const code = (deps.newRoomCode ?? newRoomCode)()
      const inserted = await db.sql.unsafe(ROOM_DIRECTORY_INSERT, [
        roomId, code, userId, body.clientRequestId, body.visibility, body.competition, body.capacity,
      ]) as Record<string, unknown>[]
      if (inserted.length > 0) {
        room = { roomId, code, visibility: body.visibility, competition: body.competition, capacity: body.capacity }
        break
      }
      // Another try of this request won the row, or the code is taken: the claims tell which.
      claims = await readClaims(db, userId, body.clientRequestId)
      room = claims.existing
      // A concurrent try of this request with another body won the row.
      if (room && !roomRequestMatches(body, room)) return mismatch()
    }
    if (!room) throw new CreateFailed('code-collision')
    const created = !claims.existing

    const { league, mode } = multiplayerCompetitionConfig(room.competition)
    const userKey = await roomUserKey(userId)
    const nonce = (deps.newNonce ?? newRoomTicketNonce)()
    const ticketClaims = {
      userId,
      code: room.code,
      ...times,
      nonce,
      displayName: claims.account.displayName,
      member: claims.account.member,
      admin: claims.account.admin,
      mod: claims.account.mod,
      chatBan: claims.account.chatBan,
      formationId: body.formationId,
      authVersion: claims.account.authVersion,
    }
    const init: RoomInit = {
      id: room.roomId,
      code: room.code,
      visibility: room.visibility,
      competition: room.competition,
      league,
      mode,
      capacity: room.capacity,
      seed: (deps.newSeed ?? newRoomSeed)(),
      engineVersion: decided.engineVersion,
      settings: {
        roundSpeed: body.speed,
        stars: body.stars,
        playStyle: body.playStyle,
        encyclopedia: body.encyclopedia,
        memberRoom: claims.account.member,
      },
      // The seat holds no socket: the creator connects with the ticket below.
      creator: roomActorFromClaims(ticketClaims, 'create', userKey, now),
    }

    let answer: RoomCreateAnswer
    try {
      answer = await (env.ROOMS.getByName(room.code) as unknown as RoomCreateStub).create(init)
    } catch (error) {
      console.error(JSON.stringify({ evt: 'mp-api-room-create-error', stage: 'room', error: error instanceof Error ? error.name : 'unknown' }))
      throw new CreateFailed('room-runtime-unavailable')
    }
    if (answer?.committed !== true && answer?.error !== 'room-exists') {
      console.error(JSON.stringify({ evt: 'mp-api-room-create-error', stage: 'room', code: typeof answer?.error === 'string' ? answer.error : 'unknown' }))
      throw new CreateFailed('room-runtime-unavailable')
    }

    const issued = await issueRoomTicket(secret, { userId, code: room.code, ...times, nonce, account: claims.account, formationId: body.formationId })
    console.log(JSON.stringify({ evt: 'mp-api-room-created', created, competition: room.competition, capacity: room.capacity }))
    return json(request, env, { ok: true, code: room.code, created, ...issued })
  } catch (error) {
    if (error instanceof CreateFailed) {
      if (error.code === 'code-collision') console.error(JSON.stringify({ evt: 'mp-api-room-create-error', stage: 'code', tries: ROOM_CODE_TRIES }))
      return errorJson(request, env, error.code, 503)
    }
    // The error class only: a database error message may quote the user id.
    console.error(JSON.stringify({ evt: 'mp-api-room-create-error', stage: 'db', error: error instanceof Error ? error.name : 'unknown' }))
    return errorJson(request, env, 'db-error', 503)
  } finally {
    const closing = db.close()
    if (deps.waitUntil) deps.waitUntil(closing)
    else await closing
  }
}
