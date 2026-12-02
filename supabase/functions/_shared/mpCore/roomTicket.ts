// Room tickets (issue #1, "Auth"): what lets a socket act as an account in one room.
//
// mp-api issues a ticket (`POST /v1/rooms/<code>/ticket`) after it checked the Supabase JWT and
// read the account's name, membership, roles and chat ban. RoomDO checks the ticket with no call
// out: the MAC, the claims below, and a nonce it never accepted before. It then builds the actor
// the reducer takes. No RoomDO input carries an actor from anywhere else.
//
// Format: `v1.<payload>.<mac>`, both base64url without padding.
//   payload  UTF-8 JSON with short keys, so the worst case (a 24-character name of 4-byte
//            characters, every flag set, a timed ban) stays under MP_TICKET_MAX_LENGTH (pinned in
//            tests/mp-room-ticket.test.ts):
//              u userId, c room code, i iat (s), e exp (s), n nonce, d display name or null,
//              m member, a admin, o moderator, b chat ban (null, or {t: until ms or null}),
//              f formation id or null, v authorization version of the account
//   mac      HMAC-SHA256 over `mp-room-ticket.v1.<payload>` with MP_TICKET_SECRET, a secret both
//            Workers hold (at least 32 characters). A second secret is accepted while one rotates.
//
// Lifetime: `exp` is the JWT's `exp`, at most ROOM_TICKET_MAX_LIFETIME_MS after `iat`, so a leaked
// ticket or a signing bug cannot give a socket more than one access token's life. A socket whose
// ticket passed `exp` plus the grace without an `auth {ticket}` closes with 4401.
//
// Revocation. The roles and the chat ban of a ticket are what the account had when mp-api signed
// it; they can change within its hour (a moderator removed, a ban given). `v` is the account's
// authorization version: a counter Postgres raises with every change of a role or a ban of that
// account (mp-api reads it with the claims). A room keeps the highest version it saw for each
// account (roomRuntime.ts, room_account_auth): a ticket below it is refused (`ticket-auth-stale`,
// the client asks for a new one, which carries the current roles), and a higher version, from a
// ticket or from the room's own periodic check with mp-api (RoomDO), closes the sockets of that
// account that hold an older one. A renewed ticket never brings back what was revoked, and a live
// socket loses it within one check.
//
// `ticketIssuedAt` is `iat` in milliseconds: the reducer ignores a chat ban carried by a ticket
// issued before the room's last unban of that account (room.ts, RoomActor). An `iat` ahead of the
// room's clock counts as `now`, so clock skew between mp-api and the room can never make a ticket
// look younger than an unban the room already applied.
//
// Never log a ticket, a payload or a MAC. Same module rules as protocol.ts.
import { MP_TICKET_MAX_LENGTH } from './protocol.ts'
import { ROOM_FORMATION_IDS, type RoomActor } from './room.ts'

// A ticket past `exp` still works this long, so a refresh in flight does not drop the socket
// (issue #1: without a new ticket the room closes 60 s after `exp`).
export const ROOM_TICKET_EXPIRY_GRACE_MS = 60 * 1000
// The most an `iat` may run ahead of the room's clock.
export const ROOM_TICKET_CLOCK_SKEW_MS = 60 * 1000
// The longest `exp - iat`: one Supabase access token (the project's JWT expiry, 3600 s).
export const ROOM_TICKET_MAX_LIFETIME_MS = 60 * 60 * 1000
// The shortest secret either Worker accepts. A shorter one signs and checks nothing.
export const ROOM_TICKET_SECRET_MIN_LENGTH = 32

const VERSION = 'v1'
const MAC_CONTEXT = `mp-room-ticket.${VERSION}.`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
// 16 random bytes.
const NONCE = /^[A-Za-z0-9_-]{22}$/
const BASE64URL = /^[A-Za-z0-9_-]+$/
// cleanName, _shared/multiplayerResultRows.ts:64-71: names are cut at 24 characters.
const DISPLAY_NAME_MAX = 24
// Room codes are 4 to 8 characters (issue #1, "Phase 3").
const CODE = /^[A-Z0-9]{4,8}$/

export interface RoomTicketClaims {
  userId: string
  code: string
  // Seconds since the epoch, as in the JWT the ticket came from.
  iat: number
  exp: number
  nonce: string
  displayName: string | null
  member: boolean
  admin: boolean
  mod: boolean
  // The account's chat ban when the ticket was issued: `until` in epoch ms, null for permanent.
  chatBan: { until: number | null } | null
  formationId: string | null
  // The account's authorization version when the ticket was issued (see above).
  authVersion: number
}

// What mp-api answers about an account when a room asks (the MP_AUTH binding of RoomDO): its
// authorization version and, read in the same statement, the roles and the chat ban of that
// version. The room keeps its seats and bans in line with the answer (room.ts, `account_auth`).
export interface RoomAccountAuth {
  /** The authorization check confirmed that this account is absent from auth.users. */
  deleted?: true
  userId: string
  version: number
  admin: boolean
  mod: boolean
  chatBan: { until: number | null } | null
}

function own(value: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined
}

function seconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && Number.isSafeInteger(value * 1000) ? value : null
}

function chatBanOf(value: unknown): RoomTicketClaims['chatBan'] | undefined {
  if (value === null) return null
  if (value == null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const until = own(value as Record<string, unknown>, 't')
  if (until === null) return { until: null }
  return typeof until === 'number' && Number.isSafeInteger(until) && until > 0 ? { until } : undefined
}

function displayNameOf(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value !== 'string' || Array.from(value).length > DISPLAY_NAME_MAX) return undefined
  return value
}

function flag(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

// The claims of a decoded payload, or null when one is missing or malformed. Shape only: time and
// room are checked by roomTicketUsable.
function readClaims(raw: unknown): RoomTicketClaims | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  const userId = own(value, 'u')
  const code = own(value, 'c')
  const nonce = own(value, 'n')
  const iat = seconds(own(value, 'i'))
  const exp = seconds(own(value, 'e'))
  const displayName = displayNameOf(own(value, 'd'))
  const member = flag(own(value, 'm'))
  const admin = flag(own(value, 'a'))
  const mod = flag(own(value, 'o'))
  const chatBan = chatBanOf(own(value, 'b'))
  const formation = own(value, 'f')
  const authVersion = own(value, 'v')
  if (typeof userId !== 'string' || !UUID.test(userId) || typeof code !== 'string' || !CODE.test(code)) return null
  if (typeof nonce !== 'string' || !NONCE.test(nonce) || iat == null || exp == null) return null
  if (displayName === undefined || member === undefined || admin === undefined || mod === undefined || chatBan === undefined) return null
  if (formation !== null && (typeof formation !== 'string' || !ROOM_FORMATION_IDS.includes(formation))) return null
  if (!isAuthVersion(authVersion)) return null
  return { userId, code, iat, exp, nonce, displayName, member, admin, mod, chatBan, formationId: formation, authVersion }
}

function wirePayload(claims: RoomTicketClaims): Record<string, unknown> {
  return {
    u: claims.userId,
    c: claims.code,
    i: claims.iat,
    e: claims.exp,
    n: claims.nonce,
    d: claims.displayName,
    m: claims.member,
    a: claims.admin,
    o: claims.mod,
    b: claims.chatBan == null ? null : { t: claims.chatBan.until },
    f: claims.formationId,
    v: claims.authVersion,
  }
}

// An authorization version: an integer from 0 (an account whose roles and ban never changed) up.
export function isAuthVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function roomTicketExpired(claims: Pick<RoomTicketClaims, 'exp'>, now: number): boolean {
  return now >= roomTicketDeadline(claims)
}

// When a socket of these claims must have a new ticket: `exp` plus the grace.
export function roomTicketDeadline(claims: Pick<RoomTicketClaims, 'exp'>): number {
  return claims.exp * 1000 + ROOM_TICKET_EXPIRY_GRACE_MS
}

// Whether verified claims open a socket in room `code` at `now`: the right room, `exp` after
// `iat` by at most the maximum lifetime, not past `exp` plus the grace, and not issued beyond the
// clock skew.
export function roomTicketUsable(claims: RoomTicketClaims, code: string, now: number): boolean {
  if (claims.code !== code || claims.exp <= claims.iat) return false
  if ((claims.exp - claims.iat) * 1000 > ROOM_TICKET_MAX_LIFETIME_MS) return false
  return !roomTicketExpired(claims, now) && claims.iat * 1000 <= now + ROOM_TICKET_CLOCK_SKEW_MS
}

// ---------------------------------------------------------------------------------------------
// Encoding and the MAC (WebCrypto: the same in Workers, Deno, Node and the browser).
// ---------------------------------------------------------------------------------------------

const encoder = new TextEncoder()

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!BASE64URL.test(text) || text.length % 4 === 1) return null
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  // Only the canonical spelling: no trailing bits a re-encoding would drop.
  return toBase64Url(bytes) === text ? bytes : null
}

const keys = new Map<string, Promise<CryptoKey>>()

function macKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret)
  if (!key) {
    key = crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
    keys.set(secret, key)
  }
  return key
}

function usableSecrets(secrets: readonly (string | null | undefined)[]): string[] {
  return secrets.filter((secret): secret is string => typeof secret === 'string' && secret.length >= ROOM_TICKET_SECRET_MIN_LENGTH)
}

// A new nonce: 16 random bytes.
export function newRoomTicketNonce(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
}

// mp-api's side. Throws on a secret below the minimum length, claims that would not read back,
// or a ticket over the protocol's length.
export async function signRoomTicket(claims: RoomTicketClaims, secret: string): Promise<string> {
  if (usableSecrets([secret]).length === 0) throw new Error('mp-room-ticket: secret too short')
  const payloadJson = JSON.stringify(wirePayload(claims))
  const readBack = readClaims(JSON.parse(payloadJson))
  if (!readBack || JSON.stringify(wirePayload(readBack)) !== payloadJson) throw new Error('mp-room-ticket: invalid claims')
  const payload = toBase64Url(encoder.encode(payloadJson))
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await macKey(secret), encoder.encode(MAC_CONTEXT + payload)))
  const ticket = `${VERSION}.${payload}.${toBase64Url(mac)}`
  if (ticket.length > MP_TICKET_MAX_LENGTH) throw new Error('mp-room-ticket: ticket too long')
  return ticket
}

// RoomDO's side: the claims of a ticket whose MAC one of `secrets` made, or null. Time and room
// are checked apart (roomTicketUsable), the nonce by the room's own table.
export async function verifyRoomTicket(ticket: unknown, secrets: readonly (string | null | undefined)[]): Promise<RoomTicketClaims | null> {
  if (typeof ticket !== 'string' || ticket.length > MP_TICKET_MAX_LENGTH) return null
  const parts = ticket.split('.')
  if (parts.length !== 3 || parts[0] !== VERSION) return null
  const [, payloadText, macText] = parts
  const mac = fromBase64Url(macText)
  const payload = fromBase64Url(payloadText)
  if (!mac || mac.length !== 32 || !payload) return null
  const signed = encoder.encode(MAC_CONTEXT + payloadText)
  let authentic = false
  for (const secret of usableSecrets(secrets)) {
    // crypto.subtle.verify compares in constant time.
    if (await crypto.subtle.verify('HMAC', await macKey(secret), mac, signed)) {
      authentic = true
      break
    }
  }
  if (!authentic) return null
  try {
    return readClaims(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(payload)))
  } catch {
    return null
  }
}

// The public moderation key of an account: sha256 of '38-0:moderation:' + user id, in hex, as the
// legacy snapshot's `user_key` (multiplayer-room/index.ts:877-879, multiplayerRoomTokenHash).
export async function roomUserKey(userId: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`38-0:moderation:${userId}`)))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// The actor of a socket, from claims that were verified and are usable at `now`.
export function roomActorFromClaims(claims: RoomTicketClaims, socketId: string, userKey: string, now: number): RoomActor {
  return {
    socketId,
    userId: claims.userId,
    userKey,
    displayName: claims.displayName,
    isMember: claims.member,
    isAdmin: claims.admin,
    isModerator: claims.mod,
    chatBan: claims.chatBan,
    ticketIssuedAt: Math.min(claims.iat * 1000, now),
    formationId: claims.formationId,
  }
}
