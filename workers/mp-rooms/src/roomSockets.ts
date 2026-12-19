// The sockets of a room (issue #1, "Protocol", "Auth", "Presence", "Spectators"): the frames a
// client sends, read with mpCore/protocol.ts, turned into RoomRuntime inputs, and what the room
// sends back. Platform-free: RoomDO (index.ts) adapts Cloudflare's hibernatable WebSockets to
// RoomSocket, and tests/mp-room-sockets.test.ts drives it with fake sockets.
//
// A socket's life:
//   1. accepted: it has ROOM_SOCKET_HELLO_MS to send `hello`, or it closes with 4400;
//   2. `hello` without a ticket: a spectator. It reads (welcome, events, `resync`) and nothing else.
//      `hello` with a ticket: the ticket is verified (MAC, room, lifetime; roomTicket.ts), then the
//      connect input and the ticket's nonce commit in one transaction (RoomRuntime.connect). The
//      actor of every later command is built from that verified ticket, never from the frame;
//   3. `auth {ticket}` replaces the ticket of the same account before `exp` + 60 s, or the socket
//      closes with 4401 (the alarm sweeps it);
//   4. closed: the disconnect input.
//
// Nothing goes out before its commit: events go to every welcomed socket, acks to the socket of
// the command. The new socket gets its welcome after the others got the events of its connect,
// and the welcome's snapshot already holds them. A refused input can still bring the events of a
// step of the game the runtime committed before it (RoomRuntime.input): they go out too.
//
// Who can keep whom out. A socket costs nothing to open, so the sockets that showed no ticket
// have pools of their own, and neither can take the place of a ticket holder's socket:
//   - an upgrade: each client address (CF-Connecting-IP, which Cloudflare writes and a client
//     cannot set; an IPv6 address counts by its /64, the block one subscriber gets; kept only as a
//     salted hash, roomClientKey) has a bucket of ROOM_UPGRADES_PER_CLIENT_BURST upgrades, refilled
//     at ROOM_UPGRADES_PER_CLIENT_PER_SECOND. The burst is a whole room behind one address (a
//     school, a LAN party, a carrier's NAT) all coming back at once; one address past it gets 429
//     before any socket is opened (RoomDO). A request without a readable address (never one that
//     came through Cloudflare's edge: a local run, a broken binding) shares one bucket with every
//     other such request, which still lets a whole room in at once, and RoomDO logs
//     `client-address-missing` once per incarnation;
//   - waiting for its hello: at most ROOM_SOCKETS_PENDING_MAX. One more closes a waiting socket,
//     never the new one. First the sockets of addresses that never brought a ticket the room took
//     (a player's address, once it connected, keeps its place while unknown addresses flood), then
//     the address that holds the most waiting sockets, then the oldest: a flood from one address
//     only pushes out its own sockets, and a real client, whose hello follows its open at once,
//     keeps its place. A first connect from an address the room never saw can still be pushed out
//     by a flood of as many fresh addresses as the pool holds; its client opens a new socket (the
//     close code says why, 4429) and the gate of staging measures that recovery;
//   - spectators: ROOM_SPECTATORS_MAX, and one more is refused (the snapshot route serves them).
//     A spectator reads the whole room again at most once in ROOM_SPECTATOR_RESYNC_MS;
//   - ticket holders: ROOM_SOCKETS_PER_USER each, ROOM_TICKET_SOCKETS_MAX in the room. A ticket
//     costs a call to mp-api with an account. When the room is full of them, an account with a
//     seat takes the place of the oldest socket of an account without one.
//
// How fast a socket may go. Every command (`cmd`) spends one token of the socket's bucket:
// ROOM_SOCKET_CMD_BURST at once, then ROOM_SOCKET_CMD_PER_SECOND. The rate is the legacy budget of
// an account (MULTIPLAYER_USER_BUDGET_PER_MINUTE, 240 a minute, consume_multiplayer_user_budget),
// which this bucket replaces (plan, section 4). A command past the bucket gets the ack
// `rate-limited` and runs nothing: no reducer, nothing stored, its id not taken, so the same
// command goes through when the client sends it again. The socket stays open. Only a socket that
// keeps sending past that, ROOM_SOCKET_FRAMES_MAX frames of any kind in
// ROOM_SOCKET_FRAMES_WINDOW_MS, is closed with 4429: a client that waits for its answers never
// gets there (the bucket lets at most BURST + 10 x PER_SECOND = 70 commands through in 10 s).
//
// The attachment of a socket (what survives hibernation, at most 16 KB) holds its id, its phase and
// its verified ticket claims. The buckets and frame counters live in memory only: a room wakes
// from hibernation with full buckets, and a room only hibernates when its sockets are quiet.
//
// Revocation (roomTicket.ts). A socket acts with the roles and the ban of its ticket, kept current
// three ways:
//   - the check: while ticket sockets are open the room asks mp-api (MP_AUTH) every
//     ROOM_AUTH_CHECK_MS for the version, the roles and the ban of their accounts. A higher version
//     closes every socket of that account with an older ticket with 4401 (`auth-changed`, the client
//     comes back with a new ticket), and the roles and the ban of the answer go into the room state
//     (the seat's flags, a ban given or lifted outside the room; RoomRuntime.syncAuth);
//   - the admission: a ticket older than ROOM_AUTH_FRESH_MS (mp-api signs one just before the
//     connect, so a client that waited is rare) has its account asked first, at most
//     ROOM_AUTH_ADMIT_TIMEOUT_MS: a newer version refuses it (`ticket-auth-stale`), for an account
//     the room never saw too;
//   - elevated roles (admin, moderator) count only while proved within ROOM_AUTH_VALID_MS: by the
//     ticket's issue time, or by an answer of mp-api with the ticket's version. When mp-api does
//     not answer (down, a timeout), the room keeps the game and the chat going, the checks go on,
//     and the roles of a socket lapse when its last proof is older than that: a revoked moderator
//     moderates for at most ROOM_AUTH_VALID_MS after mp-api stopped answering, never for the
//     ticket's hour.
// A connect whose ticket has proved roles brings that ticket's roles and ban into the room the same
// way (read ROOM_AUTH_TICKET_CLOCK_MARGIN_MS before its `iat`): a ticket mp-api signed after the
// room learned a ban, without it, lifts it. The connect input itself only adds a ticket's ban
// (room.ts, rememberTicketBan).
//
// Logs: socket ids, close codes and error codes. Never a ticket, a frame, a name, chat text, an
// account id or an address.
import {
  MP_CLOSE_CODES,
  MP_PROTOCOL_VERSION,
  encodeServerMessage,
  parseClientMessage,
  type MpAckMessage,
  type MpCmdMessage,
  type MpServerMessage,
} from '../../../supabase/functions/_shared/mpCore/protocol.ts'
import { roomChatHistory, roomSeatOfUser, roomSnapshot, type RoomAckOut, type RoomLog, type RoomLoggedEvent } from '../../../supabase/functions/_shared/mpCore/room.ts'
import {
  roomActorFromClaims,
  roomTicketDeadline,
  roomTicketExpired,
  roomTicketUsable,
  isAuthVersion,
  roomUserKey,
  verifyRoomTicket,
  type RoomAccountAuth,
  type RoomTicketClaims,
} from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { roomCmdInput, type RoomApplied, type RoomAuthAnswer, type RoomAuthVersion, type RoomConnected, type RoomRuntime } from './roomRuntime.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

// issue #1: `hello` first, within 5 s.
export const ROOM_SOCKET_HELLO_MS = 5_000
// issue #1, "Spectators": a room accepts 300 spectator sockets; above it, the snapshot route.
export const ROOM_SPECTATORS_MAX = 300
// Sockets of one account (two tabs and a phone, plus a reconnect racing the old socket's close).
export const ROOM_SOCKETS_PER_USER = 4
// Sockets that have not sent their hello yet (they have ROOM_SOCKET_HELLO_MS).
export const ROOM_SOCKETS_PENDING_MAX = 64
// Ticket holders' sockets of the whole room: 64 seats x ROOM_SOCKETS_PER_USER, and as many again
// for accounts on their way to a seat. Above it a new ticket socket is refused.
export const ROOM_TICKET_SOCKETS_MAX = 512
// A spectator's `resync` (the whole snapshot and the chat again) at most once in this long. A
// client needs it after a gap in the event sequence, which a healthy socket never has.
export const ROOM_SPECTATOR_RESYNC_MS = 10_000
// The command bucket of a socket. The largest burst of a real client is its reconnect: resync,
// presence, and what it held while it was away (draft ops, confirm, ready, speed, two chat lines);
// a dozen commands at most. The bucket holds well over twice that.
export const ROOM_SOCKET_CMD_BURST = 30
// The refill, per second: 240 a minute (multiplayer-room/index.ts:491,
// `MULTIPLAYER_USER_BUDGET_PER_MINUTE ... 240`).
export const ROOM_SOCKET_CMD_PER_SECOND = 4
// Frames of any kind (commands refused by the bucket too) a socket may send in a window before it
// is closed with 4429: a client that ignores `rate-limited` and keeps going.
export const ROOM_SOCKET_FRAMES_MAX = 120
export const ROOM_SOCKET_FRAMES_WINDOW_MS = 10_000
// Upgrades of one client address: every seat of the largest room (64) at once, then two a second.
export const ROOM_UPGRADES_PER_CLIENT_BURST = 64
export const ROOM_UPGRADES_PER_CLIENT_PER_SECOND = 2
// The addresses whose buckets the room keeps in memory; past it the one unseen the longest goes
// (it comes back with a full bucket).
export const ROOM_UPGRADE_CLIENTS_MAX = 4096
// The room asks mp-api for the authorization versions of the accounts of its ticket sockets this
// often, and this soon after a connect whose ticket is older than ROOM_AUTH_FRESH_MS (a ticket
// mp-api signed just before the connect already carries the current roles).
export const ROOM_AUTH_CHECK_MS = 30_000
export const ROOM_AUTH_CHECK_SOON_MS = 2_000
export const ROOM_AUTH_FRESH_MS = 10_000
// How long the room waits for mp-api's answer.
export const ROOM_AUTH_CHECK_TIMEOUT_MS = 5_000
// How long the room waits for it before it admits a ticket older than ROOM_AUTH_FRESH_MS (the
// socket's hello already came; the alarm closes a socket still in hello after ROOM_SOCKET_HELLO_MS).
export const ROOM_AUTH_ADMIT_TIMEOUT_MS = 2_000
// The roles of a socket count while their last proof (the ticket's issue time, or an answer of
// mp-api with the ticket's version) is at most this old: three checks, so one answer that fails
// changes nothing and two in a row suspend them.
export const ROOM_AUTH_VALID_MS = 90_000
// A ticket's state counts as read this long before its `iat` when it moves a ban in the room:
// mp-api and the room run on different clocks, and a ticket must never lift a ban the room
// learned just after mp-api read the account.
export const ROOM_AUTH_TICKET_CLOCK_MARGIN_MS = 2_000

export type RoomSocketPhase = 'hello' | 'open' | 'closed'

export interface RoomSocketAttachment {
  socketId: string
  openedAt: number
  phase: RoomSocketPhase
  // The verified ticket of a player socket; null for a spectator (and before the hello).
  claims: RoomTicketClaims | null
  userKey: string | null
  // The salted hash of the client's address (roomClientKey), for the pool of the sockets that wait
  // for their hello. Null when the request had none.
  client: string | null
}

export interface RoomSocket {
  send(text: string): void
  close(code: number, reason: string): void
  attachment(): RoomSocketAttachment | null
  attach(value: RoomSocketAttachment): void
}

export interface RoomSocketHubDeps {
  runtime: () => RoomRuntime
  sockets: () => RoomSocket[]
  // MP_TICKET_SECRET and, while it rotates, the previous one.
  secrets: () => readonly (string | null | undefined)[]
  clock: () => number
  log: (entry: RoomLog) => void
  newSocketId: () => string
  // What mp-api says about these accounts: version, roles and ban (RoomDO: the MP_AUTH service
  // binding). Absent: the room asks nothing; elevated roles then count only ROOM_AUTH_VALID_MS
  // after their ticket was issued.
  accountAuth?: (userIds: string[]) => Promise<RoomAccountAuth[]>
  // Authorize newly submitted evidence against the writer, without touching queued evidence.
  subscribeReport: (roomId: string, userId: string) => Promise<unknown>
}

// What counts as one client in the buckets: an IPv4 address as it is, an IPv6 address by its /64
// (a subscriber gets a /64 or more and picks any address in it; an IPv4 written as IPv6,
// ::ffff:a.b.c.d, is that IPv4). Null for anything that is not an address.
export function roomClientAddress(raw: string | null): string | null {
  const text = raw?.trim().toLowerCase() ?? ''
  if (IPV4.test(text)) return ipv4Of(text)
  if (!text.includes(':') || !/^[0-9a-f:.]+$/.test(text)) return null
  const halves = text.split('::')
  if (halves.length > 2) return null
  const words = (part: string): string[] | null => {
    if (part === '') return []
    const out: string[] = []
    const pieces = part.split(':')
    for (const [index, piece] of pieces.entries()) {
      if (index === pieces.length - 1 && piece.includes('.')) {
        const v4 = ipv4Of(piece)
        if (!v4) return null
        const [a, b, c, d] = v4.split('.').map(Number)
        out.push(((a << 8) | b).toString(16), ((c << 8) | d).toString(16))
      } else if (/^[0-9a-f]{1,4}$/.test(piece)) {
        out.push(piece)
      } else {
        return null
      }
    }
    return out
  }
  const head = words(halves[0])
  const tail = halves.length === 2 ? words(halves[1]) : []
  if (!head || !tail) return null
  const missing = 8 - head.length - tail.length
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null
  const all = [...head, ...Array<string>(missing).fill('0'), ...tail].map((word) => parseInt(word, 16))
  if (all.slice(0, 5).every((word) => word === 0) && all[5] === 0xffff) {
    return [all[6] >> 8, all[6] & 0xff, all[7] >> 8, all[7] & 0xff].join('.')
  }
  return `${all.slice(0, 4).map((word) => word.toString(16)).join(':')}::/64`
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

function ipv4Of(text: string): string | null {
  if (!IPV4.test(text)) return null
  const parts = text.split('.').map(Number)
  return parts.every((part) => part <= 255) ? parts.join('.') : null
}

// The key of a client in the room's buckets and pools: the first 16 hex characters of
// sha256(salt + roomClientAddress). RoomDO draws the salt at random once per incarnation, so the
// key is stable while the room is awake and never stored or logged as an address. Null without
// a readable address.
export async function roomClientKey(address: string | null, salt: string): Promise<string | null> {
  const client = roomClientAddress(address)
  if (!client) return null
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${salt}|${client}`)))
  return Array.from(bytes.subarray(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

// An answer of mp-api about one account, as the hub takes it: one of the accounts asked, a
// version, two flags and a ban (null, or `until` null or a positive epoch ms). Anything else is
// dropped.
function authAnswerOf(entry: unknown, asked: ReadonlySet<string>): (RoomAuthAnswer & { deleted?: true }) | null {
  if (entry == null || typeof entry !== 'object') return null
  const value = entry as Partial<Record<keyof RoomAccountAuth, unknown>>
  const { userId, version, admin, mod, chatBan } = value
  if (typeof userId !== 'string' || !asked.has(userId) || !isAuthVersion(version) || typeof admin !== 'boolean' || typeof mod !== 'boolean') return null
  let ban: { until: number | null } | null
  if (chatBan === null) ban = null
  else if (chatBan != null && typeof chatBan === 'object' && 'until' in chatBan) {
    const until = (chatBan as { until: unknown }).until
    if (until !== null && !(typeof until === 'number' && Number.isSafeInteger(until) && until > 0)) return null
    ban = { until: until as number | null }
  } else return null
  return { userId, version, isAdmin: admin, isModerator: mod, chatBan: ban, ...(value.deleted === true ? { deleted: true } : {}) }
}

export class RoomSocketHub {
  readonly #deps: RoomSocketHubDeps
  readonly #frames = new Map<string, { since: number; count: number }>()
  // The command bucket of each socket: tokens left at `at`.
  readonly #buckets = new Map<string, { at: number; tokens: number }>()
  // When each spectator socket last read the whole room (memory only, like the frame counters).
  readonly #resyncs = new Map<string, number>()
  // The sockets whose failed send is already in the log: a room publishes each event to every
  // socket, so a socket that died between its close and its close event would log once per frame.
  readonly #sendFailed = new Set<string>()
  // The upgrade bucket of each client address (key: roomClientKey), in the order last seen.
  // `trusted`: a socket of the address brought a ticket the room took (the hello pool keeps those).
  readonly #upgrades = new Map<string, { at: number; tokens: number; refused: boolean; trusted: boolean }>()
  // When the room asks mp-api for the authorization versions next; null: no ticket socket was
  // opened in this incarnation, or a check is on the wire.
  #authCheckAt: number | null = null
  #authChecking = false
  // The last answer of mp-api for each account with a ticket socket: its version and when the
  // room asked (memory only: a room that wakes proves the roles again with its first check).
  readonly #proofs = new Map<string, { version: number; at: number }>()
  // Admission checks on the wire, by account (two sockets of one account ask once).
  readonly #admitting = new Map<string, Promise<void>>()

  constructor(deps: RoomSocketHubDeps) {
    this.#deps = deps
    // A room that wakes (a restart, hibernation) with ticket sockets checks them soon.
    if (this.#ticketSockets().length > 0) this.#authCheckAt = deps.clock() + ROOM_AUTH_CHECK_SOON_MS
  }

  // Whether a client address may open one more socket now (RoomDO answers 429 when not). Takes one
  // upgrade of its bucket. A request without an address shares the bucket of the null key.
  admit(client: string | null): boolean {
    const key = client ?? ''
    const now = this.#deps.clock()
    const last = this.#upgrades.get(key)
    const refill = last ? (Math.max(0, now - last.at) * ROOM_UPGRADES_PER_CLIENT_PER_SECOND) / 1000 : ROOM_UPGRADES_PER_CLIENT_BURST
    const tokens = Math.min(ROOM_UPGRADES_PER_CLIENT_BURST, (last?.tokens ?? 0) + refill)
    this.#upgrades.delete(key)
    this.#upgrades.set(key, { at: Math.max(now, last?.at ?? now), tokens: tokens >= 1 ? tokens - 1 : tokens, refused: tokens < 1, trusted: last?.trusted ?? false })
    while (this.#upgrades.size > ROOM_UPGRADE_CLIENTS_MAX) {
      const oldest = this.#upgrades.keys().next().value
      if (oldest === undefined) break
      this.#upgrades.delete(oldest)
    }
    if (tokens >= 1) return true
    // One line when the address runs out, not one per refused upgrade.
    if (!last?.refused) this.#deps.log({ level: 'warn', message: 'upgrades-rate-limited', data: { burst: ROOM_UPGRADES_PER_CLIENT_BURST } })
    return false
  }

  // A new socket waits for its hello. Over ROOM_SOCKETS_PENDING_MAX of them a waiting socket goes,
  // never the new one: of an address that never brought a ticket the room took, first; then of
  // the address that holds the most; then the oldest.
  accept(socket: RoomSocket, client: string | null = null): void {
    const now = this.#deps.clock()
    const socketId = this.#deps.newSocketId()
    const waiting = this.#live().filter((entry) => entry.attachment.phase === 'hello')
    socket.attach({ socketId, openedAt: now, phase: 'hello', claims: null, userKey: null, client })
    let over = waiting.length + 1 - ROOM_SOCKETS_PENDING_MAX
    while (over > 0 && waiting.length > 0) {
      const counts = new Map<string, number>([[client ?? '', 1]])
      for (const { attachment } of waiting) counts.set(attachment.client ?? '', (counts.get(attachment.client ?? '') ?? 0) + 1)
      // Among the ones that can go (not the new one): an unknown address before a player's, then
      // the address with the most waiting sockets, then the older socket.
      const rank = (entry: RoomSocketAttachment): [number, number, number] => [
        this.#trusted(entry.client) ? 0 : 1,
        counts.get(entry.client ?? '') ?? 0,
        -entry.openedAt,
      ]
      let pick = 0
      for (let index = 1; index < waiting.length; index += 1) {
        const [a, b] = [rank(waiting[index].attachment), rank(waiting[pick].attachment)]
        if (a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2])))) pick = index
      }
      const [gone] = waiting.splice(pick, 1)
      this.#close(gone.socket, MP_CLOSE_CODES.rateLimited, 'pending-full')
      over -= 1
    }
  }

  // When the room must ask mp-api for the authorization versions, for the alarm; null: never.
  authCheckDue(): number | null {
    if (!this.#deps.accountAuth || this.#authChecking || this.#ticketSockets().length === 0) return null
    return this.#authCheckAt
  }

  // From the alarm: asks mp-api about the accounts of the ticket sockets, when due (#ask).
  async checkAuth(): Promise<void> {
    const due = this.authCheckDue()
    if (due == null || this.#deps.clock() < due) return
    const accounts = [...new Set(this.#ticketSockets().map((entry) => entry.claims.userId))]
    for (const userId of this.#proofs.keys()) if (!accounts.includes(userId)) this.#proofs.delete(userId)
    this.#authChecking = true
    try {
      await this.#ask(accounts, ROOM_AUTH_CHECK_TIMEOUT_MS, 'auth-check-failed')
    } finally {
      this.#authChecking = false
      this.#authCheckAt = this.#deps.clock() + ROOM_AUTH_CHECK_MS
    }
  }

  // Asks mp-api about `accounts`, waiting at most `timeoutMs`. What it answers proves the roles of
  // the sockets whose ticket has the answered version, closes the sockets with an older ticket and
  // brings the roles and bans into the room (RoomRuntime.syncAuth). False when it did not answer.
  async #ask(accounts: string[], timeoutMs: number, failure: string): Promise<boolean> {
    const source = this.#deps.accountAuth
    if (!source || accounts.length === 0) return false
    const askedAt = this.#deps.clock()
    let answer: unknown
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('auth-check-timeout')), timeoutMs)
      })
      answer = await Promise.race([source(accounts), timeout])
    } catch (error) {
      const reason = error instanceof Error && error.message === 'auth-check-timeout' ? 'timeout' : 'failed'
      this.#deps.log({ level: 'warn', message: failure, data: { reason, accounts: accounts.length } })
      return false
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    if (!Array.isArray(answer)) {
      this.#deps.log({ level: 'warn', message: failure, data: { reason: 'invalid', accounts: accounts.length } })
      return false
    }
    const asked = new Set(accounts)
    const answers: RoomAuthAnswer[] = []
    for (const entry of answer) {
      const checked = authAnswerOf(entry, asked)
      if (!checked) continue
      if (checked.deleted) this.accountDeleted(checked.userId)
      else answers.push(checked)
    }
    for (const { userId, version } of answers) {
      const proof = this.#proofs.get(userId)
      if (!proof || version >= proof.version) this.#proofs.set(userId, { version, at: askedAt })
    }
    const synced = this.#deps.runtime().syncAuth(answers, askedAt, this.#deps.clock())
    this.authChanged(synced.raised)
    if (synced.applied) this.publish(synced.applied)
    return true
  }

  // Whether the admin and moderator roles of these claims count at `now` (see the header).
  #rolesProven(claims: RoomTicketClaims, now: number): boolean {
    if (now - Math.min(claims.iat * 1000, now) <= ROOM_AUTH_VALID_MS) return true
    const proof = this.#proofs.get(claims.userId)
    return proof != null && proof.version === claims.authVersion && now - proof.at <= ROOM_AUTH_VALID_MS
  }

  // The claims a socket acts with at `now`: its ticket's, without the elevated roles when they
  // are not proved.
  #acting(claims: RoomTicketClaims, now: number): RoomTicketClaims {
    if ((!claims.admin && !claims.mod) || this.#rolesProven(claims, now)) return claims
    return { ...claims, admin: false, mod: false }
  }

  // Before a ticket older than ROOM_AUTH_FRESH_MS connects: its account's current version, when
  // the room has no recent answer for it. A failure admits it (the game and the chat go on) with
  // its roles unproved.
  async #admit(claims: RoomTicketClaims): Promise<void> {
    const now = this.#deps.clock()
    if (!this.#deps.accountAuth || now - Math.min(claims.iat * 1000, now) <= ROOM_AUTH_FRESH_MS) return
    const proof = this.#proofs.get(claims.userId)
    if (proof && now - proof.at <= ROOM_AUTH_FRESH_MS) return
    let asking = this.#admitting.get(claims.userId)
    if (!asking) {
      asking = this.#ask([claims.userId], ROOM_AUTH_ADMIT_TIMEOUT_MS, 'auth-admit-unverified').then(
        () => undefined,
        (error: unknown) => {
          this.#deps.log({ level: 'warn', message: 'auth-admit-failed', data: { reason: error instanceof Error ? error.name : 'unknown' } })
        },
      )
      this.#admitting.set(claims.userId, asking)
      void asking.finally(() => this.#admitting.delete(claims.userId))
    }
    await asking
  }

  #trusted(client: string | null): boolean {
    return this.#upgrades.get(client ?? '')?.trusted === true
  }

  // A socket of this address brought a ticket the room took: its waiting sockets keep their place
  // in the hello pool while unknown addresses flood it.
  #trust(client: string | null): void {
    const key = client ?? ''
    const entry = this.#upgrades.get(key)
    if (entry) entry.trusted = true
    else this.#upgrades.set(key, { at: this.#deps.clock(), tokens: ROOM_UPGRADES_PER_CLIENT_BURST, refused: false, trusted: true })
    while (this.#upgrades.size > ROOM_UPGRADE_CLIENTS_MAX) {
      const oldest = this.#upgrades.keys().next().value
      if (oldest === undefined) break
      this.#upgrades.delete(oldest)
    }
  }

  // The account was deleted (RoomDO.accountDeleted): the room forgets it and keeps it out
  // (RoomRuntime.accountDeleted), every socket gets what changed, and then the account's sockets
  // close with 4403 `account-deleted`, which a client takes as the end (its ticket is refused for
  // good). The events go out first: a close publishes a disconnect, whose events come after them.
  // False when the room could not take it: mp-api asks again.
  accountDeleted(userId: string): boolean {
    const applied = this.#deps.runtime().accountDeleted(userId, this.#deps.clock())
    this.#proofs.delete(userId)
    this.publish(applied)
    let closed = 0
    for (const { socket, attachment } of this.#live()) {
      if (attachment.phase !== 'open' || attachment.claims?.userId !== userId) continue
      this.#close(socket, MP_CLOSE_CODES.forbidden, 'account-deleted')
      closed += 1
    }
    this.#deps.log({ level: 'info', message: 'account-deleted', data: { closed } })
    return applied.committed
  }

  // Accounts whose authorization version rose: their sockets with an older ticket close with 4401.
  authChanged(raised: readonly RoomAuthVersion[]): void {
    if (raised.length === 0) return
    const versions = new Map(raised.map((entry) => [entry.userId, entry.version]))
    let closed = 0
    for (const { socket, attachment } of this.#live()) {
      const claims = attachment.phase === 'open' ? attachment.claims : null
      const version = claims ? versions.get(claims.userId) : undefined
      if (claims && version != null && claims.authVersion < version) {
        this.#close(socket, MP_CLOSE_CODES.ticketInvalid, 'auth-changed')
        closed += 1
      }
    }
    this.#deps.log({ level: 'info', message: 'auth-versions-raised', data: { accounts: raised.length, closed } })
  }

  async message(socket: RoomSocket, raw: unknown): Promise<void> {
    const attachment = socket.attachment()
    if (!attachment || attachment.phase === 'closed') return
    if (!this.#withinFrames(attachment.socketId)) {
      this.#close(socket, MP_CLOSE_CODES.rateLimited, 'rate-limited')
      return
    }
    const parsed = parseClientMessage(raw)
    if (attachment.phase === 'hello') {
      if (!parsed.ok || parsed.message.type !== 'hello') {
        this.#close(socket, MP_CLOSE_CODES.badHello, parsed.ok ? 'hello-first' : parsed.error)
        return
      }
      await this.#hello(socket, attachment, parsed.message.ticket, parsed.message.engineVersion)
      return
    }
    if (!parsed.ok) {
      // A command with a readable id gets its error; anything else is a broken client.
      if (parsed.id && !this.#spend(attachment.socketId)) this.#sendAck(socket, { socketId: attachment.socketId, id: parsed.id, ok: false, error: 'rate-limited' })
      else if (parsed.id) this.#sendAck(socket, { socketId: attachment.socketId, id: parsed.id, ok: false, error: parsed.error })
      else this.#close(socket, MP_CLOSE_CODES.badHello, parsed.error)
      return
    }
    const message = parsed.message
    if (message.type === 'hello') this.#close(socket, MP_CLOSE_CODES.badHello, 'hello-twice')
    else if (message.type === 'auth') await this.#auth(socket, attachment, message.ticket)
    else if (!this.#spend(attachment.socketId)) this.#sendAck(socket, { socketId: attachment.socketId, id: message.id, ok: false, error: 'rate-limited' })
    else if (message.op === 'chat_report' && attachment.claims) await this.#report(socket, attachment.claims, message)
    else this.#cmd(socket, attachment, message)
  }

  // The socket closed (the client, the network or the runtime). Idempotent.
  closed(socket: RoomSocket): void {
    const attachment = socket.attachment()
    if (!attachment || attachment.phase === 'closed') return
    this.#frames.delete(attachment.socketId)
    this.#buckets.delete(attachment.socketId)
    this.#resyncs.delete(attachment.socketId)
    this.#sendFailed.delete(attachment.socketId)
    const wasPlayer = attachment.phase === 'open' && attachment.claims != null
    this.#attach(socket, { ...attachment, phase: 'closed' })
    if (wasPlayer) this.publish(this.#deps.runtime().input({ type: 'disconnect', socketId: attachment.socketId }, this.#deps.clock()))
  }

  // From the alarm: sockets past their hello time or their ticket, and connections of the room
  // state whose socket is gone (a restart drops every socket without a close event).
  sweep(): void {
    const now = this.#deps.clock()
    for (const socket of this.#deps.sockets()) {
      const attachment = socket.attachment()
      if (!attachment || attachment.phase === 'closed') continue
      if (attachment.phase === 'hello' && now >= attachment.openedAt + ROOM_SOCKET_HELLO_MS) this.#close(socket, MP_CLOSE_CODES.badHello, 'hello-timeout')
      else if (attachment.phase === 'open' && attachment.claims && roomTicketExpired(attachment.claims, now)) this.#close(socket, MP_CLOSE_CODES.ticketInvalid, 'ticket-expired')
    }
    this.reconcile()
  }

  // Disconnects the connections of the state that no open socket holds.
  reconcile(): void {
    const runtime = this.#deps.runtime()
    const state = runtime.state()
    if (!state) return
    const live = new Set(this.#live().filter((entry) => entry.attachment.phase === 'open' && entry.attachment.claims).map((entry) => entry.attachment.socketId))
    for (const connection of state.connections) {
      if (!live.has(connection.socketId)) this.publish(runtime.input({ type: 'disconnect', socketId: connection.socketId }, this.#deps.clock()))
    }
  }

  // The earliest hello or ticket deadline of the sockets, or the next check of the authorization
  // versions, for the alarm.
  nextDeadline(): number | null {
    let next: number | null = this.authCheckDue()
    for (const { attachment } of this.#live()) {
      const at = attachment.phase === 'hello' ? attachment.openedAt + ROOM_SOCKET_HELLO_MS : attachment.claims ? roomTicketDeadline(attachment.claims) : null
      if (at != null && (next == null || at < next)) next = at
    }
    return next
  }

  // What an input produced, after its commit: its events to every welcomed socket (but `except`),
  // its acks to their sockets. An input that did not commit brings its error acks, and the events
  // of a step of the game committed before it.
  publish(applied: RoomApplied, except?: string): void {
    const now = this.#deps.clock()
    const open = this.#live().filter((entry) => entry.attachment.phase === 'open')
    for (const event of applied.events) {
      const frame = this.#eventFrame(event, now)
      for (const entry of open) if (entry.attachment.socketId !== except) this.#send(entry.socket, frame)
    }
    for (const ack of applied.acks) {
      const target = open.find((entry) => entry.attachment.socketId === ack.socketId)
      if (target) this.#sendAck(target.socket, ack)
    }
  }

  async #hello(socket: RoomSocket, attachment: RoomSocketAttachment, ticket: string | undefined, engineVersion: number): Promise<void> {
    const state = this.#deps.runtime().state()
    if (!state) return this.#close(socket, MP_CLOSE_CODES.roomGone, 'room-not-found')
    // A room keeps the engine it started with; another engine cannot replay its draft.
    if (engineVersion !== state.engineVersion) return this.#close(socket, MP_CLOSE_CODES.clientBuildStale, 'engine-version')
    if (ticket === undefined) {
      const spectators = this.#live().filter((entry) => entry.attachment.phase === 'open' && !entry.attachment.claims).length
      if (spectators >= ROOM_SPECTATORS_MAX) return this.#close(socket, MP_CLOSE_CODES.rateLimited, 'spectators-full')
      this.#attach(socket, { ...attachment, phase: 'open' })
      return this.#welcome(socket, null)
    }
    const verified = await this.#verified(ticket, state.code)
    if (verified) await this.#admit(verified.claims)
    // The socket may have closed, or sent another frame, while the MAC was checked or mp-api asked.
    const current = socket.attachment()
    if (!current || current.phase !== 'hello') return
    if (!verified) return this.#close(socket, MP_CLOSE_CODES.ticketInvalid, 'ticket-invalid')
    const { claims, userKey } = verified
    const now = this.#deps.clock()
    const holders = this.#live().filter((entry) => entry.attachment.phase === 'open' && entry.attachment.claims)
    const sameUser = holders.filter((entry) => entry.attachment.claims?.userId === claims.userId).length
    if (sameUser >= ROOM_SOCKETS_PER_USER) return this.#close(socket, MP_CLOSE_CODES.rateLimited, 'user-sockets-full')
    if (holders.length >= ROOM_TICKET_SOCKETS_MAX) {
      // Full. An account with a seat still gets in, in the place of the oldest socket of an
      // account without one (the seats' own sockets never fill it: ROOM_SOCKETS_PER_USER each).
      const room = this.#deps.runtime().state()
      const seated = (userId: string | undefined) => room != null && userId != null && roomSeatOfUser(room, userId) != null
      const loose = seated(claims.userId)
        ? holders.filter((entry) => !seated(entry.attachment.claims?.userId)).sort((a, b) => a.attachment.openedAt - b.attachment.openedAt)[0]
        : undefined
      if (!loose) return this.#close(socket, MP_CLOSE_CODES.rateLimited, 'sockets-full')
      this.#close(loose.socket, MP_CLOSE_CODES.rateLimited, 'sockets-full')
    }
    const applied = this.#connect(claims, current.socketId, userKey, now)
    if (!applied.committed) {
      this.publish(applied)
      return this.#close(socket, this.#refusalCode(applied.error), applied.error ?? 'refused')
    }
    this.#attach(socket, { ...current, phase: 'open', claims, userKey })
    this.#trust(current.client)
    this.publish(applied, current.socketId)
    this.#welcome(socket, claims.userId)
    this.#connected(claims, applied, now)
  }

  async #auth(socket: RoomSocket, attachment: RoomSocketAttachment, ticket: string): Promise<void> {
    const state = this.#deps.runtime().state()
    if (!state) return this.#close(socket, MP_CLOSE_CODES.roomGone, 'room-not-found')
    // A spectator that signs in opens a new socket with its ticket.
    if (!attachment.claims) return this.#close(socket, MP_CLOSE_CODES.ticketInvalid, 'auth-spectator')
    const verified = await this.#verified(ticket, state.code)
    if (verified && verified.claims.userId === attachment.claims.userId) await this.#admit(verified.claims)
    const current = socket.attachment()
    if (!current || current.phase !== 'open' || !current.claims) return
    if (!verified || verified.claims.userId !== current.claims.userId) return this.#close(socket, MP_CLOSE_CODES.ticketInvalid, 'ticket-invalid')
    const { claims, userKey } = verified
    const now = this.#deps.clock()
    const applied = this.#connect(claims, current.socketId, userKey, now)
    if (!applied.committed) {
      this.publish(applied)
      return this.#close(socket, this.#refusalCode(applied.error), applied.error ?? 'refused')
    }
    this.#attach(socket, { ...current, claims, userKey })
    this.publish(applied)
    this.#connected(claims, applied, now)
  }

  #connect(claims: RoomTicketClaims, socketId: string, userKey: string, now: number): RoomConnected {
    const ticket = { nonce: claims.nonce, expiresAt: roomTicketDeadline(claims), authVersion: claims.authVersion }
    return this.#deps.runtime().connect(roomActorFromClaims(this.#acting(claims, now), socketId, userKey, now), ticket, now)
  }

  // After a committed connect: the other sockets of the account go when the ticket raised its
  // version; the roles and the ban of a ticket whose roles are proved go into the room (a ban
  // lifted since the room learned it, a role given or taken: RoomRuntime.syncAuth keeps only what
  // is newer than what the room knows); and a ticket mp-api did not sign just now gets its account
  // checked soon.
  #connected(claims: RoomTicketClaims, applied: RoomConnected, now: number): void {
    if (applied.authRaised) this.authChanged([{ userId: claims.userId, version: claims.authVersion }])
    if (this.#rolesProven(claims, now)) {
      const state = { userId: claims.userId, version: claims.authVersion, isAdmin: claims.admin, isModerator: claims.mod, chatBan: claims.chatBan }
      const synced = this.#deps.runtime().syncAuth([state], claims.iat * 1000 - ROOM_AUTH_TICKET_CLOCK_MARGIN_MS, now)
      if (synced.applied) this.publish(synced.applied)
    }
    const soon = now + (now - claims.iat * 1000 > ROOM_AUTH_FRESH_MS ? ROOM_AUTH_CHECK_SOON_MS : ROOM_AUTH_CHECK_MS)
    if (this.#authCheckAt == null || soon < this.#authCheckAt) this.#authCheckAt = soon
  }

  async #report(socket: RoomSocket, claims: RoomTicketClaims, message: MpCmdMessage): Promise<void> {
    const { userId } = claims
    const runtime = this.#deps.runtime()
    const room = runtime.state()
    if (!room) return this.#close(socket, MP_CLOSE_CODES.roomGone, 'room-not-found')
    if (runtime.isAccountDeleted(userId)) return this.#close(socket, MP_CLOSE_CODES.forbidden, 'account-deleted')
    if (roomTicketExpired(claims, this.#deps.clock())) return this.#close(socket, MP_CLOSE_CODES.ticketInvalid, 'ticket-expired')

    let timer: ReturnType<typeof setTimeout> | undefined
    let answer: unknown
    try {
      const timeout = new Promise<null>((done) => { timer = setTimeout(() => done(null), ROOM_AUTH_ADMIT_TIMEOUT_MS) })
      answer = await Promise.race([this.#deps.subscribeReport(room.id, userId), timeout])
    } catch (error) {
      // A missing or failed writer is not proof the account is alive or deleted.
      this.#deps.log({ level: 'warn', message: 'report-auth-check-failed', data: { error: errorName(error) } })
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
    if (answer === 'account-deleted') {
      this.accountDeleted(userId)
      return
    }
    // The socket may have closed or been revoked while the writer was consulted. #cmd also
    // checks the tombstone: a delayed 'subscribed' cannot resurrect a deleted account.
    const current = socket.attachment()
    if (current?.phase !== 'open' || current.claims?.userId !== userId) return
    if (answer !== 'subscribed') {
      this.#deps.log({ level: 'warn', message: 'report-auth-unavailable', data: {} })
      this.#sendAck(socket, { socketId: current.socketId, id: message.id, ok: false, error: 'report-auth-unavailable' })
      return
    }
    this.#cmd(socket, current, message)
  }

  #cmd(socket: RoomSocket, attachment: RoomSocketAttachment, message: MpCmdMessage): void {
    const runtime = this.#deps.runtime()
    const now = this.#deps.clock()
    const { claims, userKey, socketId } = attachment
    if (!claims || !userKey) {
      // A spectator reads the room again, now and then, and does nothing else.
      const state = runtime.state()
      if (message.op === 'resync' && state) {
        const last = this.#resyncs.get(socketId)
        if (last != null && now - last < ROOM_SPECTATOR_RESYNC_MS) {
          this.#sendAck(socket, { socketId, id: message.id, ok: false, error: 'rate-limited' })
          return
        }
        this.#resyncs.set(socketId, now)
        this.#sendAck(socket, { socketId, id: message.id, ok: true, result: { seq: state.seq, snapshot: roomSnapshot(state, null, now), chat: roomChatHistory(state) } })
      } else {
        this.#sendAck(socket, { socketId, id: message.id, ok: false, error: 'forbidden' })
      }
      return
    }
    if (roomTicketExpired(claims, now)) return this.#close(socket, MP_CLOSE_CODES.ticketInvalid, 'ticket-expired')
    const acting = this.#acting(claims, now)
    if (acting !== claims && (message.op === 'chat_moderate' || message.op === 'name_reset')) this.#deps.log({ level: 'warn', message: 'auth-roles-unproved', data: { socketId } })
    const applied = runtime.input(roomCmdInput(roomActorFromClaims(acting, socketId, userKey, now), message), now)
    if (applied.error === 'account-deleted') return this.#close(socket, MP_CLOSE_CODES.forbidden, applied.error)
    this.publish(applied)
  }

  async #verified(ticket: string, code: string): Promise<{ claims: RoomTicketClaims; userKey: string; now: number } | null> {
    const claims = await verifyRoomTicket(ticket, this.#deps.secrets())
    if (!claims) return null
    const userKey = await roomUserKey(claims.userId)
    const now = this.#deps.clock()
    return roomTicketUsable(claims, code, now) ? { claims, userKey, now } : null
  }

  #welcome(socket: RoomSocket, userId: string | null): void {
    const state = this.#deps.runtime().state()
    if (!state) return
    const now = this.#deps.clock()
    const seat = roomSeatOfUser(state, userId)
    const base = { type: 'welcome', v: MP_PROTOCOL_VERSION, seq: state.seq, serverTime: now, capabilities: {}, snapshot: roomSnapshot(state, seat?.id ?? null, now), chat: roomChatHistory(state) } as const
    const message: MpServerMessage = seat ? { ...base, role: 'seat', playerId: seat.id } : { ...base, role: 'spectator' }
    this.#send(socket, encodeServerMessage(message))
  }

  #eventFrame(event: RoomLoggedEvent, now: number): string {
    return encodeServerMessage({ type: 'event', seq: event.seq, event: event.event, data: event.data, serverTime: now } as MpServerMessage)
  }

  #sendAck(socket: RoomSocket, ack: RoomAckOut): void {
    const base = { type: 'ack' as const, id: ack.id, serverTime: this.#deps.clock(), ...(ack.result ? { result: ack.result } : {}) }
    const message: MpAckMessage = ack.ok ? { ...base, ok: true } : { ...base, ok: false, error: ack.error ?? 'error' }
    this.#send(socket, encodeServerMessage(message))
  }

  #refusalCode(error: RoomApplied['error']): number {
    if (error === 'ticket-replayed' || error === 'ticket-auth-stale') return MP_CLOSE_CODES.ticketInvalid
    // The account was deleted: no ticket of it gets in again, so the client must not ask for one.
    if (error === 'account-deleted') return MP_CLOSE_CODES.forbidden
    if (error === 'room-not-found') return MP_CLOSE_CODES.roomGone
    if (error === 'ticket-nonces-full') return MP_CLOSE_CODES.rateLimited
    // room-storage-full and the like: the client reconnects later.
    return 1013
  }

  #withinFrames(socketId: string): boolean {
    const now = this.#deps.clock()
    const window = this.#frames.get(socketId)
    if (!window || now - window.since >= ROOM_SOCKET_FRAMES_WINDOW_MS) {
      this.#frames.set(socketId, { since: now, count: 1 })
      return true
    }
    window.count += 1
    return window.count <= ROOM_SOCKET_FRAMES_MAX
  }

  // Takes one token of the socket's command bucket; false when it is empty.
  #spend(socketId: string): boolean {
    const now = this.#deps.clock()
    const last = this.#buckets.get(socketId)
    // A clock that went back refills nothing (and takes nothing back).
    const refill = last ? (Math.max(0, now - last.at) * ROOM_SOCKET_CMD_PER_SECOND) / 1000 : ROOM_SOCKET_CMD_BURST
    const tokens = Math.min(ROOM_SOCKET_CMD_BURST, (last?.tokens ?? 0) + refill)
    if (tokens < 1) {
      this.#buckets.set(socketId, { at: Math.max(now, last?.at ?? now), tokens })
      return false
    }
    this.#buckets.set(socketId, { at: Math.max(now, last?.at ?? now), tokens: tokens - 1 })
    return true
  }

  #ticketSockets(): (RoomSocketAttachment & { claims: RoomTicketClaims })[] {
    return this.#live().map((entry) => entry.attachment).filter((attachment): attachment is RoomSocketAttachment & { claims: RoomTicketClaims } => attachment.phase === 'open' && attachment.claims != null)
  }

  #live(): { socket: RoomSocket; attachment: RoomSocketAttachment }[] {
    const out: { socket: RoomSocket; attachment: RoomSocketAttachment }[] = []
    for (const socket of this.#deps.sockets()) {
      const attachment = socket.attachment()
      if (attachment && attachment.phase !== 'closed') out.push({ socket, attachment })
    }
    return out
  }

  #attach(socket: RoomSocket, value: RoomSocketAttachment): void {
    try {
      socket.attach(value)
    } catch {
      // The socket is already gone; its close event (or the sweep) finishes it.
      this.#deps.log({ level: 'info', message: 'socket-attach-failed', data: {} })
    }
  }

  #send(socket: RoomSocket, frame: string): void {
    try {
      socket.send(frame)
    } catch {
      // A socket that closed meanwhile; its close event follows.
      const socketId = socket.attachment()?.socketId ?? null
      if (socketId != null) {
        if (this.#sendFailed.has(socketId)) return
        this.#sendFailed.add(socketId)
      }
      this.#deps.log({ level: 'info', message: 'socket-send-failed', data: { socketId } })
    }
  }

  // Closes a socket the room gives up on. A player socket's connection goes at once (the close
  // event of a socket the server closed may never come).
  #close(socket: RoomSocket, code: number, reason: string): void {
    const attachment = socket.attachment()
    this.#deps.log({ level: 'warn', message: 'socket-closed', data: { socketId: attachment?.socketId ?? null, code, reason } })
    if (attachment) this.closed(socket)
    try {
      socket.close(code, reason)
    } catch {
      // Already closed.
      this.#deps.log({ level: 'info', message: 'socket-close-failed', data: { code } })
    }
  }
}
