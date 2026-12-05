#!/usr/bin/env node
// Load driver of the Durable Object rooms (Phase 3, 7/7): N simulated humans per room, in one or
// more rooms at once, go through create, ticket, the WebSocket `hello`, lobby, draft, rounds and
// the end of a custom room of the new runtime (mp-api Worker + RoomDO of mp-rooms), each with the
// app's own client of such a room (scripts/mp-refactor/room-load/sim-client-do.ts). The driver of
// the legacy runtime is room-load.mjs; this file reuses its helpers and its report shapes.
//
// Two targets:
//   --target fixture (the default)
//     Everything on this machine: the driver starts both Workers in workerd (Wrangler's
//     createTestHarness) with isolated configuration and synthetic bindings. No Docker,
//     no Supabase, no network. mp-api has no Postgres there, so its create and
//     ticket routes cannot answer (503 `db-unavailable`). The driver then does what the workerd
//     tests do: it creates the room with RoomDO's own `create` RPC through mp-api's ROOMS binding,
//     with the init mp-api's create route builds, and signs every ticket itself with the fake
//     secret it starts the Workers with. From the socket on, the path is the deployed one: mp-api's
//     socket route (flags, ROOM_IP_LIMIT), RoomDO, its socket hub, the reducer, the engine bundle,
//     the SQLite storage, the alarm and the outbox.
//     NOT measured in fixture mode: mp-api's create and ticket routes (the JWT check, the claims
//     statements, the directory row, the join limit), Hyperdrive and Postgres, the RoomAuth
//     answers (every check fails: `auth-check-failed`) and the RoomEffects sinks (every effect is
//     answered `retry` `db-unavailable` and stays in the room's outbox), Cloudflare's network and
//     its edge, and R2 beyond the local bucket. One workerd process on this machine is not a
//     Durable Object on Cloudflare: read the numbers as a floor for the code, not as production.
//   --target api --base-url <url>
//     A real mp-api: `wrangler dev` on this machine with a local Supabase (127.0.0.1, localhost,
//     [::1]), or exactly https://mp-staging.38zero.com.br. Anything else is refused, production
//     (mp.38zero.com.br) first. The accounts come from --tokens-file (one Supabase access token
//     per line, chmod 600, never printed), or, for a local Supabase only, from sign-ups
//     (--env-file, the `supabase status -o env` file of room-load.mjs). The first --rooms accounts
//     host the rooms: mp-api must pick them (`MP_ROOM_RUNTIME=do-all`, or `do-staff` with those
//     accounts in `MP_ROOM_STAFF`). The driver writes nothing but what playing those rooms writes.
//     The replay pools mp-api's R2 bucket holds must be the ones of this checkout (--pools-dir).
//
// It measures, per phase (lobby, draft, matches, end) of each room:
//   - every request of the screen as the player waits for it (p50, p95, p99, max, errors by code),
//     under the legacy action names, so a legacy run and this one compare row by row;
//   - every command on the wire, from its frame to its ack, by op, and the ticket and create calls;
//   - frames and bytes in and out per socket, by frame kind; the handshake and the welcome;
//   - how long a room event takes to reach every socket of its room;
//   - every socket close by code and reason, upgrades refused (HTTP 429 counted apart), and
//     whether the app's client came back by itself, and after how long;
//   - the generator itself (event loop delay, CPU, RSS), so a slow generator is not read as a
//     slow server;
//   - fixture only: the Workers' structured log lines counted by event, level and outcome, the
//     latency mp-api logs per route, and the CPU and memory of the workerd process.
// It never prints or stores a token, a ticket, an e-mail or an account id.
//
// Run and report:
//   node scripts/mp-refactor/room-load-do.mjs run --clients 48 --out <dir> [--label base]
//   node scripts/mp-refactor/room-load-do.mjs run --competition copadobrasil --clients 64 --out <dir>
//   node scripts/mp-refactor/room-load-do.mjs run --target api --base-url https://mp-staging.38zero.com.br \
//     --tokens-file <file> --pools-dir <dir> --clients 48 --out <dir>
//   node scripts/mp-refactor/room-load-do.mjs report <result.json> [<result.json> ...]
//     (results of this driver and of room-load.mjs, side by side)
//
// `run` options (defaults): --clients 48 (humans per room), --rooms 1, --competition worldcup2026
// (copadobrasil is the 64-seat format), --join-window-s 60 (players arrive over this time; widened
// when the limits of mp-api need it, see joinPlan), --lobby-dwell-s 10 (the host presses "start"
// this long after the last player sat), --afk-share 0.1 (players who never pick), --auto-ready-share
// 0.3, --chat-mean-s 600 (0 = no chat), --linger-s 20, --max-minutes 25, --seed 1, --label,
// --drop-share 0 with --drop-at lobby|draft|matches (default matches) and --drop-after-s 5: that
// share of each room's sockets is cut, as a network that goes away, this long into that phase, and
// the app's client reconnects by itself; --client-addresses one|per-player (fixture only: one address
// for everyone, the worst case of a single generator, or one per player), --visibility
// public|private (public in the fixture; private on a real mp-api, where a public room is listed to
// every player of the Supabase project behind it and a private one needs a member as its host),
// --pick-delay-ms 4000,12000 and --ready-click-ms 1000,25000 (the person), --pools-dir <dir> (the
// export of `node scripts/build-engine-bundle.mjs --skip-engine --export-replay-pools
// --out-dir=<dir>`; the fixture target exports it itself when absent).
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { MP_CLIENT_PARSE_ERRORS, MP_EVENT_TYPES, MP_OPS } from '../../supabase/functions/_shared/mpCore/protocol.ts'
import { replayPoolFileHash, replayPoolPinnedKey } from '../mp-workers.mjs'
import { percentile } from './phase0-baseline.mjs'
import {
  P95_TARGET_MS,
  PHASES,
  api,
  buildSimBundle,
  errorList,
  formatResult,
  kb,
  ms,
  option,
  parseEnvFile,
  phaseAt,
  sleep,
  summarizeRequests,
  summarizeTransitions,
  verdict,
} from './room-load.mjs'

const run = promisify(execFile)
const root = resolve(import.meta.dirname, '..', '..')
const requireFromRoot = createRequire(join(root, 'package.json'))
const SAMPLE_MS = 5_000
// The timer of the event loop monitor, as in room-load.mjs: an idle loop reads about this much.
const LOOP_RESOLUTION_MS = 20
const RESULT_KIND = 'mp-room-do-load'

export const DO_STAGING_HOST = 'mp-staging.38zero.com.br'
const DO_PRODUCTION_HOST = 'mp.38zero.com.br'
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

// The limits of mp-api per minute (workers/mp-api/wrangler.jsonc; the keys are in src/handler.ts,
// src/rooms.ts and src/roomCreate.ts): ROOM_IP_LIMIT per address on the ticket and socket routes,
// IP_LIMIT per address on the create route, TICKET_LIMIT and CREATE_LIMIT per account.
export const MP_API_LIMITS = { roomIpPerMinute: 600, ipPerMinute: 120, ticketsPerAccountPerMinute: 60, createsPerAccountPerMinute: 20 }
// The upgrade bucket of one address in one room (workers/mp-rooms/src/roomSockets.ts,
// ROOM_UPGRADES_PER_CLIENT_BURST and ROOM_UPGRADES_PER_CLIENT_PER_SECOND).
export const ROOM_UPGRADE_BURST = 64
export const ROOM_UPGRADES_PER_SECOND = 2
// The share of a limit the driver plans to use: Cloudflare's counters are approximate.
const LIMIT_SHARE = 0.8

// Refusals that are the rules of the room, not failures. They are counted, with their code, apart
// from the failures:
//   - a seat that never confirmed its draft leaves when the draft time ends (mpCore/room.ts,
//     sweepExpiredDraft), and what that seat sends afterwards is answered with these codes. Only
//     for the seats the run made AFK: for any other seat it is a failure;
//   - a third chat line within 10 s (ROOM_CHAT_RATE_MAX): the simulated person typed too fast.
const DRAFT_SWEEP_ERRORS = new Set(['draft-abandoned', 'player-left'])
const CHAT_RATE_ERRORS = new Set(['chat-rate-limited', 'chat_rate_limited'])
const ROOM_STATUSES = new Set(['lobby', 'drafting', 'ready', 'live', 'finished'])

// Retain known diagnostic labels. Response messages, exception text and remote close reasons can
// contain account data or credentials, even when they arrive in a field named "error" or "code".
const DIAGNOSTICS = new Set([
  ...MP_CLIENT_PARSE_ERRORS, ...DRAFT_SWEEP_ERRORS, ...CHAT_RATE_ERRORS,
  'account-deleted', 'arena-waiting', 'auth-changed', 'auth-spectator', 'bad-answer',
  'bad-request', 'bye', 'closed', 'cmd-timeout', 'db-unavailable', 'engine-version',
  'hello-first', 'hello-timeout', 'hello-twice', 'join-limit-active', 'network-timeout', 'no-pong',
  'pending-full', 'rate-limited', 'refused', 'room-full', 'room-not-found',
  'room-request-mismatch', 'room-runtime-off', 'sockets-full', 'spectators-full',
  'ticket-expired', 'ticket-invalid', 'unauthorized', 'unsupported-op', 'user-sockets-full',
])

export function diagnosticCode(value) {
  return DIAGNOSTICS.has(value) ? value : 'unknown'
}

class DriverError extends Error {}

/** Whether a refused request is one of those rules (`afk`: the seat never picks in this run). */
export function expectedRefusal(request, afk) {
  if (request.ok) return false
  if (CHAT_RATE_ERRORS.has(request.error)) return request.action === 'send_chat' || request.action === 'chat_send'
  return afk && DRAFT_SWEEP_ERRORS.has(request.error)
}

// ---------------------------------------------------------------------------------------------
// The target

/**
 * The origin of the mp-api this driver may run against: one on this machine, or staging. Anything
 * else is refused, production by name. Only the origin it returns is used afterwards.
 */
export function assertDoTarget(baseUrl) {
  let url
  try {
    url = new URL(baseUrl)
  } catch {
    throw new DriverError('--base-url is not a URL')
  }
  const refuse = (why) => {
    throw new DriverError(`refusing --base-url: ${why}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') refuse('--base-url is an http(s) origin')
  if (url.username || url.password) refuse('a URL with user info is not accepted')
  if (url.pathname !== '/' || url.search || url.hash) refuse('--base-url is an origin: no path, query or fragment')
  if (LOCAL_HOSTS.has(url.hostname)) return { origin: url.origin, local: true }
  if (url.hostname === DO_PRODUCTION_HOST) refuse('that is production. The load driver never runs there')
  if (url.hostname !== DO_STAGING_HOST) refuse(`the load driver only runs against a local mp-api or ${DO_STAGING_HOST}`)
  if (url.protocol !== 'https:' || url.port !== '') refuse(`staging is https://${DO_STAGING_HOST}, on its own port`)
  return { origin: url.origin, local: false }
}

/** Check the destination before attaching credentials or opening a socket. */
export function onTarget(value, origin) {
  try {
    const url = new URL(value)
    if (url.username || url.password || url.hash) return false
    if (url.protocol === 'ws:') url.protocol = 'http:'
    if (url.protocol === 'wss:') url.protocol = 'https:'
    return ['http:', 'https:'].includes(url.protocol) && url.origin === origin
  } catch {
    return false
  }
}

/** The request's destination and redirect policy are enforced at the final transport. */
export function guardedFetch(origin, fetchImpl = fetch) {
  return (input, init) => {
    const value = input instanceof Request ? input.url : input
    if (!/^https?:/i.test(String(value)) || !onTarget(value, origin)) {
      throw new DriverError('refusing a request outside the target')
    }
    return fetchImpl(input, { ...init, redirect: 'error' })
  }
}

export function guardedSocket(Base, url, origin, options) {
  if (!/^wss?:/i.test(url) || !onTarget(url, origin)) {
    throw new DriverError('refusing a socket outside the target')
  }
  return new Base(url, { ...options, followRedirects: false })
}

/** Why a tokens file must not be read, or null: it holds access tokens, so only its owner reads it. */
export function tokensFileProblem(stat) {
  if (!stat.isFile()) return 'the tokens file is not a file'
  if ((stat.mode & 0o077) !== 0) return 'the tokens file must be readable by its owner only (chmod 600)'
  return null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * The accounts of a tokens file: one Supabase access token per line (blank lines and lines that
 * start with # are skipped). The account id is the token's `sub`, read here without checking the
 * signature (mp-api checks it). Counts what it leaves out; never returns or quotes a token in an
 * error.
 */
export function accountsOfTokens(text, nowMs) {
  const accounts = []
  const skipped = { malformed: 0, expired: 0, duplicate: 0 }
  const seen = new Set()
  for (const raw of text.split('\n')) {
    const token = raw.trim()
    if (!token || token.startsWith('#')) continue
    const parts = token.split('.')
    let claims = null
    try {
      claims = parts.length === 3 ? JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) : null
    } catch {
      claims = null
    }
    const userId = typeof claims?.sub === 'string' ? claims.sub.toLowerCase() : ''
    if (!UUID.test(userId) || typeof claims.exp !== 'number') skipped.malformed += 1
    else if (claims.exp * 1000 <= nowMs) skipped.expired += 1
    else if (seen.has(userId)) skipped.duplicate += 1
    else {
      seen.add(userId)
      accounts.push({ userId, accessToken: token, expiresAt: claims.exp * 1000 })
    }
  }
  return { accounts, skipped }
}

/**
 * The join window the limits allow. Behind one address every join is a ticket and an upgrade on
 * ROOM_IP_LIMIT, and each room lets one address open ROOM_UPGRADE_BURST sockets at once, then
 * ROOM_UPGRADES_PER_SECOND. One room of 48 or 64 fits in any window; more rooms than the limit
 * takes in a minute get a longer one. With an address per player nothing is shared.
 */
export function joinPlan({ clients, rooms, joinWindowS, oneAddress }) {
  const joins = clients * rooms
  const notes = []
  let windowS = joinWindowS
  if (oneAddress) {
    const joinsPerMinute = Math.floor((MP_API_LIMITS.roomIpPerMinute * LIMIT_SHARE) / 2)
    if (joins > joinsPerMinute) {
      const needed = Math.ceil((joins / joinsPerMinute) * 60)
      if (needed > windowS) {
        notes.push(`${joins} joins from one address are ${joins * 2} requests on ROOM_IP_LIMIT (${MP_API_LIMITS.roomIpPerMinute} a minute): the join window is ${needed} s, not ${joinWindowS} s`)
        windowS = needed
      }
    }
    if (clients > ROOM_UPGRADE_BURST) {
      const needed = Math.ceil((clients - ROOM_UPGRADE_BURST) / ROOM_UPGRADES_PER_SECOND)
      if (needed > windowS) {
        notes.push(`${clients} sockets of one address in one room are more than its upgrade bucket (${ROOM_UPGRADE_BURST}, then ${ROOM_UPGRADES_PER_SECOND} a second): the join window is ${needed} s`)
        windowS = needed
      }
    }
    if (rooms > MP_API_LIMITS.ipPerMinute * LIMIT_SHARE) notes.push(`${rooms} creates from one address are over IP_LIMIT (${MP_API_LIMITS.ipPerMinute} a minute): some will be refused`)
  }
  return { windowS, notes }
}

// ---------------------------------------------------------------------------------------------
// Frames and sockets

const CMD_FRAME = /^\{"type":"cmd","id":"([0-9a-f-]{36})","op":"([a-z_]+)"/
const ACK_FRAME = /^\{"type":"ack","id":"([0-9a-f-]{36})","ok":(true|false)(?:,"error":"([a-z0-9-]+)")?(,"result":\{"early":true\})?/
const EVENT_FRAME = /^\{"type":"event","seq":(\d+),"event":"([a-z_]+)"/
const SERVER_TIME = /"serverTime":(\d+)\}$/
const FRAME_TYPE = /^\{"type":"([a-z]+)"/
const FRAME_TYPES = new Set(['hello', 'auth', 'cmd', 'welcome', 'ack', 'event'])
const FRAME_OPS = new Set(MP_OPS)
const FRAME_EVENTS = new Set(MP_EVENT_TYPES)

/**
 * What a frame is, read from its first bytes (the encoders of mpCore/protocol.ts write the keys in
 * a fixed order; tests/mp-room-do-load.test.ts pins this reader against them). The frame is never
 * parsed whole: the app's client does that, and the generator must stay cheap.
 */
export function frameKind(text) {
  if (text === 'ping' || text === 'pong') return { kind: text }
  const head = text.slice(0, 120)
  const cmd = CMD_FRAME.exec(head)
  if (cmd && FRAME_OPS.has(cmd[2])) return { kind: `cmd:${cmd[2]}`, id: cmd[1], op: cmd[2] }
  const ack = ACK_FRAME.exec(head)
  // `early`: a `ready` before the room's broadcast ended (mpCore/room.ts, readyCmd); nothing was marked.
  if (ack) return { kind: 'ack', id: ack[1], ok: ack[2] === 'true', error: ack[3] ? diagnosticCode(ack[3]) : null, ...(ack[4] ? { early: true } : {}) }
  const event = EVENT_FRAME.exec(head)
  if (event && FRAME_EVENTS.has(event[2])) {
    const serverTime = SERVER_TIME.exec(text.slice(-40))
    return { kind: `event:${event[2]}`, seq: Number(event[1]), event: event[2], serverTime: serverTime ? Number(serverTime[1]) : null }
  }
  const type = FRAME_TYPE.exec(head)
  return { kind: FRAME_TYPES.has(type?.[1]) ? type[1] : 'other' }
}

/**
 * A WebSocket class for src/mpRoomSocket.ts (`new Socket(url)`, onopen, onmessage, onclose,
 * onerror) around the `ws` package. It refuses a URL
 * outside the target, counts every frame and tells `tap` about each connection: `connection(conn,
 * socket)` when it is made, `frame(conn, direction, kind, bytes)` per frame, `closed(conn)` once.
 * A socket the client closes is closed for the record at that moment, as it is for the client
 * (src/mpRoomSocket.ts never waits for the close event); `answeredMs` says how long the room took
 * to answer the close frame, null while it has not. `drop()` cuts the socket as a network that
 * went away (no close frame), once it is open and welcomed; `dispose()` ends one that is
 * still closing when the run stops.
 */
export function measuredSocketCtor({ Base, baseOptions, origin, tap, now = () => performance.now(), canJoin = () => true }) {
  return class MeasuredSocket {
    /** @type {((event: unknown) => void) | null} */
    onopen = null
    /** @type {((event: { data: unknown }) => void) | null} */
    onmessage = null
    /** @type {((event: { code: number, reason: string }) => void) | null} */
    onclose = null
    /** @type {((event: unknown) => void) | null} */
    onerror = null
    disposed = false

    constructor(url) {
      const inner = guardedSocket(Base, url, origin, baseOptions)
      const conn = {
        createdAt: now(), openMs: null, welcomeMs: null, closedAt: null, code: null, reason: '', http: null, by: null,
        framesIn: 0, framesOut: 0, bytesIn: 0, bytesOut: 0, wireIn: null, wireOut: null, deflate: false, answeredMs: null,
      }
      this.conn = conn
      tap.connection(conn, this)
      this.inner = inner
      // The `ws` package hands over the TCP socket of the upgrade: its counters are the bytes on
      // the wire (the handshake, the frame headers and, when negotiated, compressed payloads).
      let net = null
      if (typeof inner.on === 'function') inner.on('upgrade', (response) => { net = response.socket })
      this.finish = (code, reason) => {
        conn.closedAt = now()
        conn.code = code
        conn.reason = reason ? diagnosticCode(reason) : ''
        if (net) {
          conn.wireIn = net.bytesRead
          conn.wireOut = net.bytesWritten
        }
        tap.closed(conn)
      }
      inner.addEventListener('open', (event) => {
        conn.openMs = now() - conn.createdAt
        conn.deflate = /permessage-deflate/.test(String(inner.extensions ?? ''))
        this.onopen?.(event)
      })
      inner.addEventListener('message', (event) => {
        const text = typeof event.data === 'string' ? event.data : ''
        const bytes = typeof event.data === 'string' ? Buffer.byteLength(text) : Number(event.data?.byteLength ?? 0)
        const kind = frameKind(text)
        conn.framesIn += 1
        conn.bytesIn += bytes
        if (kind.kind === 'welcome' && conn.welcomeMs == null) conn.welcomeMs = now() - conn.createdAt
        tap.frame(conn, 'in', kind, bytes)
        this.onmessage?.({ data: event.data })
      })
      inner.addEventListener('error', (event) => {
        // An upgrade the server answered with a status (429 from a limit, 404 from a room that is gone).
        const status = /Unexpected server response: (\d{3})/.exec(String(event?.message ?? event?.error?.message ?? ''))
        if (status) conn.http = Number(status[1])
        this.onerror?.(event)
      })
      inner.addEventListener('close', (event) => {
        if (conn.closedAt == null) {
          conn.by ??= conn.http != null ? 'refused' : 'server'
          this.finish(Number(event.code), String(event.reason ?? ''))
        } else if (conn.by === 'client' && conn.answeredMs == null && !this.disposed && Number(event.code) !== 1006) {
          // 1006 is no answer: the socket was ended on this side (the `ws` package gives a close
          // frame 30 s to be answered, then destroys the connection).
          conn.answeredMs = now() - conn.closedAt
        }
        this.onclose?.({ code: Number(event.code), reason: String(event.reason ?? '') })
      })
    }

    send(data) {
      const text = String(data)
      const kind = frameKind(text)
      // The deadline can elapse before the shutdown timer runs, including during a reconnect.
      if (kind.op === 'join_seat' && !canJoin()) throw new DriverError('player admission closed')
      const bytes = Buffer.byteLength(text)
      this.inner.send(text)
      this.conn.framesOut += 1
      this.conn.bytesOut += bytes
      tap.frame(this.conn, 'out', kind, bytes)
    }

    close(code, reason) {
      if (this.conn.closedAt != null) return
      this.conn.by ??= 'client'
      this.inner.close(code, reason)
      this.finish(code ?? 1005, reason ?? '')
    }

    drop() {
      if (this.inner.readyState !== 1 || this.conn.welcomeMs == null || this.conn.by != null || this.conn.closedAt != null) return false
      this.conn.by = 'drop'
      if (typeof this.inner.terminate === 'function') this.inner.terminate()
      else this.inner.close()
      return true
    }

    async dispose() {
      this.disposed = true
      if (this.inner.readyState === 3) return
      await new Promise((done) => {
        this.inner.addEventListener('close', done, { once: true })
        this.inner.terminate()
      })
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Summaries

function sorted(values) {
  return [...values].sort((a, b) => a - b)
}

export function quantiles(values) {
  const list = sorted(values)
  return { count: list.length, p50: percentile(list, 50), p95: percentile(list, 95), p99: percentile(list, 99), max: list.at(-1) ?? null }
}

function countInto(map, key, by = 1) {
  map[key] = (map[key] ?? 0) + by
}

/**
 * The rows of room-load.mjs's `summarizeRequests` (one per action, one per action and phase), with
 * p99 added. The phase of a request is the phase of its own room at that moment (`marksByRoom`),
 * so rooms that run side by side do not blur each other's phases. A refusal marked `expected`
 * (expectedRefusal) is counted, with its code, and is not an unexpected error.
 */
export function summarizeActions(requests, marksByRoom) {
  const groups = new Map([['all', requests]])
  for (const request of requests) {
    const phase = phaseAt(marksByRoom[request.room ?? 0] ?? [], request.at) ?? 'lobby'
    const list = groups.get(phase) ?? []
    list.push(request)
    groups.set(phase, list)
  }
  const rows = []
  for (const [phase, list] of groups) {
    for (const row of summarizeRequests(list, [])) {
      if (row.phase !== 'all') continue
      const mine = list.filter((request) => request.action === row.action)
      const expectedErrors = mine.filter((request) => !request.ok && request.expected === true).length
      rows.push({ ...row, phase, p99: percentile(sorted(mine.map((request) => request.ms)), 99), expectedErrors, unexpectedErrors: Math.max(0, row.unexpectedErrors - expectedErrors) })
    }
  }
  return rows.sort((a, b) => a.action.localeCompare(b.action) || a.phase.localeCompare(b.phase))
}

const DRIVER_CUT_CAUSE = 'cut by the driver (a network that went away)'

function closeLabel(conn) {
  if (conn.by === 'drop') return DRIVER_CUT_CAUSE
  if (conn.http != null) return `upgrade refused: HTTP ${conn.http}`
  return `closed by the ${conn.by === 'client' ? 'client' : 'room'}: ${conn.code}${conn.reason ? ` ${diagnosticCode(conn.reason)}` : ''}`
}

/**
 * Every socket a player lost before the run stopped it, by cause, and whether the app's client
 * came back by itself: a later socket of the same player got its welcome before the run ended.
 * `recoveryMs` runs from the close to that welcome. `connections` are the records of measuredSocketCtor with `client`
 * added; a close the client asked for with 1000 (it left, or the run ended) is not a loss.
 */
export function summarizeRecoveries(connections, stoppedAt) {
  const byClient = new Map()
  for (const conn of connections) {
    const list = byClient.get(conn.client) ?? []
    list.push(conn)
    byClient.set(conn.client, list)
  }
  const groups = new Map()
  for (const list of byClient.values()) {
    list.sort((a, b) => a.createdAt - b.createdAt)
    list.forEach((conn, index) => {
      if (conn.closedAt == null || conn.closedAt >= stoppedAt) return
      if (conn.by === 'client' && conn.code === 1000) return
      // A later try that never opened (nothing answered it) belongs to the recovery of the loss
      // before it. One the server answered with a status is a refusal, and counts.
      if (index > 0 && conn.openMs == null && conn.http == null && conn.by !== 'drop') return
      const cause = closeLabel(conn)
      const group = groups.get(cause) ?? { cause, count: 0, recovered: 0, notRecovered: 0, ms: [], tries: [] }
      group.count += 1
      const later = list.slice(index + 1)
      const backAt = later.findIndex((next) => next.welcomeMs != null && next.createdAt + next.welcomeMs < stoppedAt)
      if (backAt < 0) group.notRecovered += 1
      else {
        group.recovered += 1
        group.ms.push(later[backAt].createdAt + later[backAt].welcomeMs - conn.closedAt)
        group.tries.push(backAt + 1)
      }
      groups.set(cause, group)
    })
  }
  return [...groups.values()].map(({ ms: times, tries, ...group }) => {
    const q = quantiles(times)
    return { ...group, p50: q.p50, p95: q.p95, max: q.max, maxTries: tries.length ? Math.max(...tries) : null }
  }).sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause))
}

// The fields of a Worker's log line that say what happened. Ids (an effect, a socket, a room)
// and anything else are left out: the summary holds counts only.
const WORKER_EVENTS = new Set([
  'mp-api-request', 'mp-room-effect', 'mp-api-room-auth-error', 'effect-retry', 'effect-expired',
  'socket-closed', 'auth-check-failed', 'upgrades-rate-limited', 'room-input-refused',
  'room-alarm-failed', 'client-address-missing', 'replay-pool-pinned-unavailable',
])
const LOG_LABELS = {
  kind: new Set(['seat_claimed', 'seat_left', 'room_status', 'round_played', 'room_results', 'chat_report', 'chat_moderated', 'name_reset']),
  outcome: new Set(['ok', 'retry', 'refused']),
  error: DIAGNOSTICS,
  reason: DIAGNOSTICS,
}
const LOG_LEVELS = new Set(['debug', 'log', 'info', 'warn', 'error'])
const ROOM_ROUTES = new Set(['room-ws', 'room-ticket', 'room-create'])

function logLabel(labels, value) {
  return labels.has(value) ? value : 'unknown'
}

/**
 * The structured log lines of both Workers (wrangler's harness: `{ level, message }`), counted by
 * source, event, level and what happened; the latency mp-api logs per route; the effects by kind
 * and outcome. Lines that are not JSON are counted as one group per level.
 */
export function summarizeWorkerLogs(entries) {
  const lines = new Map()
  const routes = new Map()
  const effects = {}
  for (const entry of entries) {
    const text = String(entry?.message ?? '')
    const start = text.indexOf('{')
    let row = null
    try {
      row = start >= 0 ? JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)) : null
    } catch {
      row = null
    }
    const isRow = row != null && typeof row === 'object' && !Array.isArray(row)
    const source = !isRow ? 'other' : typeof row.evt === 'string' ? 'mp-api' : row.source === 'mp-rooms' ? 'mp-rooms' : 'other'
    const name = !isRow ? '(not JSON)' : logLabel(WORKER_EVENTS, row.evt ?? row.message)
    const level = logLabel(LOG_LEVELS, (isRow && row.level) || entry?.level || 'log')
    if (name === 'mp-api-request') {
      const label = logLabel(ROOM_ROUTES, row.route)
      const route = routes.get(label) ?? { route: label, ms: [], statuses: {} }
      route.ms.push(Number(row.latency_ms) || 0)
      countInto(route.statuses, row.status >= 100 && row.status <= 599 && Number.isInteger(row.status) ? String(row.status) : 'unknown')
      routes.set(label, route)
      continue
    }
    const details = isRow ? Object.entries(LOG_LABELS).filter(([field]) => row[field] != null)
      .map(([field, labels]) => `${field}=${logLabel(labels, row[field])}`) : []
    if (isRow && Number.isInteger(row.code) && row.code >= 1000 && row.code <= 4999) details.push(`code=${row.code}`)
    if (name === 'mp-room-effect') {
      countInto(effects, [logLabel(LOG_LABELS.kind, row.kind), logLabel(LOG_LABELS.outcome, row.outcome), row.error == null ? '' : diagnosticCode(row.error)].join('\u0000'))
    }
    const detail = details.join(' ')
    const key = [source, name, level, detail].join('\u0000')
    lines.set(key, (lines.get(key) ?? 0) + 1)
  }
  return {
    lines: [...lines.entries()].map(([key, count]) => {
      const [source, name, level, detail] = key.split('\u0000')
      return { source, name, level, detail, count }
    }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name) || a.detail.localeCompare(b.detail)),
    routes: [...routes.values()].map(({ route, ms: times, statuses }) => {
      const q = quantiles(times)
      return { route, calls: q.count, p50: q.p50, p95: q.p95, max: q.max, statuses }
    }).sort((a, b) => a.route.localeCompare(b.route)),
    effects: Object.entries(effects).map(([key, count]) => {
      const [kind, outcome, error] = key.split('\u0000')
      return { kind, outcome, error: error || null, count }
    }).sort((a, b) => a.kind.localeCompare(b.kind) || a.outcome.localeCompare(b.outcome)),
  }
}

/** The cumulative CPU time `ps -o time=` prints (`M:SS.cc`, `H:MM:SS`, `D-HH:MM:SS`), in seconds. */
export function parsePsTime(text) {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(String(text).trim())
  if (!match) return null
  return (Number(match[1] ?? 0) * 24 + Number(match[2] ?? 0)) * 3600 + Number(match[3]) * 60 + Number(match[4])
}

/** Linux /proc/<pid>/stat fields 14 and 15 count user and system CPU in CLK_TCK units. */
export function parseProcCpuTime(stat, ticksPerSecond, parentPid) {
  // The process name is parenthesized and may itself contain spaces or a closing parenthesis.
  const nameEnd = stat.lastIndexOf(')')
  if (nameEnd < 0) return null
  const fields = stat.slice(nameEnd + 1).trim().split(/\s+/) // Starts at field 3 (state).
  const [userTicks, systemTicks] = fields.slice(11, 13)
  if (Number(fields[1]) !== parentPid || !/^\d+$/.test(userTicks ?? '') || !/^\d+$/.test(systemTicks ?? '')) return null
  return (Number(userTicks) + Number(systemTicks)) / ticksPerSecond
}

/** Select the driver's workerd processes from ps and total their CPU seconds and RSS in kB. */
export function workerdOf(psOutput, parentPid, cpuOf = (_pid, time) => parsePsTime(time)) {
  let cpuSeconds = 0
  let rssKb = 0
  let found = 0
  for (const line of psOutput.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line)
    if (!match || Number(match[2]) !== parentPid || !/(^|\/)workerd$/.test(match[5].trim())) continue
    const cpu = cpuOf(Number(match[1]), match[4])
    if (cpu == null) return null
    found += 1
    cpuSeconds += cpu
    rssKb += Number(match[3])
  }
  return found ? { cpuSeconds, rssKb } : null
}

// Past this the generator itself adds to every time it reports (an idle loop reads LOOP_RESOLUTION_MS).
export const GENERATOR_LOOP_LIMIT_MS = 100

export function isDoResult(result) {
  return result?.kind === RESULT_KIND
}

/**
 * The pass rule, the one of the legacy driver where it applies: every room ends, every player gets
 * its seat, no unexpected failure, every planned cut took place, every socket that was lost came
 * back, p95 of every request under 1 s. A generator that could not keep up makes the run inconclusive.
 */
export function verdictDo(result) {
  const reasons = []
  const total = result.config.clients * result.config.rooms
  for (const room of result.rooms) {
    if (room.finalStatus !== 'finished') reasons.push(`room ${room.index + 1} ended as "${room.finalStatus}", not finished`)
  }
  if (result.outcome.joined < total) reasons.push(`${total - result.outcome.joined} players never got a seat`)
  const rows = result.client.filter((row) => row.phase === 'all')
  const unexpected = rows.reduce((sum, row) => sum + row.unexpectedErrors, 0)
  if (unexpected > 0) reasons.push(`${unexpected} failed requests`)
  const { planned, cut } = result.reconnects.drop
  if (cut !== planned) reasons.push(`${cut} of ${planned} planned socket cuts were performed`)
  const recordedCuts = result.reconnects.rows.find((row) => row.cause === DRIVER_CUT_CAUSE)?.count ?? 0
  if (cut > 0 && recordedCuts !== cut) reasons.push(`${recordedCuts} of ${cut} performed socket cuts were recorded before the run ended`)
  const lost = result.reconnects.rows.reduce((sum, row) => sum + row.notRecovered, 0)
  if (lost > 0) reasons.push(`${lost} sockets were lost and did not come back`)
  const slow = rows.filter((row) => row.p95 > P95_TARGET_MS).map((row) => `${row.action} ${Math.round(row.p95)} ms`)
  if (slow.length) reasons.push(`p95 over ${P95_TARGET_MS} ms: ${slow.join(', ')}`)
  const generatorSlow = result.generator.loopDelayP99Ms > GENERATOR_LOOP_LIMIT_MS
  return {
    pass: reasons.length === 0 && !generatorSlow,
    inconclusive: generatorSlow,
    reasons: generatorSlow ? [...reasons, `the generator's event loop was late by ${Math.round(result.generator.loopDelayP99Ms)} ms at p99: the times are not the server's`] : reasons,
  }
}

function seconds(value) {
  return value == null ? '-' : `${Math.round(value)} s`
}

function codeList(codes) {
  return errorList(codes)
}

export function formatDoResult(result) {
  const lines = []
  const check = verdictDo(result)
  const { config, outcome, generator, sockets } = result
  const total = config.clients * config.rooms
  lines.push(`## ${config.clients} players x ${config.rooms} room${config.rooms > 1 ? 's' : ''}, ${config.competition}, Durable Object rooms (${config.target})${config.label ? ` (${config.label})` : ''}`, '')
  lines.push(`Result: **${check.pass ? 'pass' : check.inconclusive ? 'inconclusive' : 'fail'}**${check.reasons.length ? ` (${check.reasons.join('; ')})` : ''}.`)
  lines.push(`${outcome.joined}/${total} players seated; ${Math.round(outcome.wallSeconds)} s in all; ${outcome.sweptSeats} seats left with the draft time (${outcome.afkSeats} never picked).`)
  for (const room of result.rooms) {
    const seen = room.observer ? `; a new socket reads it as ${room.observer.status}, round ${room.observer.round}, ${room.observer.humans} humans and ${room.observer.cpus} CPU seats` : ''
    lines.push(`Room ${room.index + 1}: ${room.finalStatus} after round ${room.finalRound}; ${room.joined}/${config.clients} seated; ${PHASES.map((phase) => `${phase} ${seconds(room.phaseSeconds[phase])}`).join(', ')}${seen}.`)
  }
  lines.push(`Load generator: ${generator.cpuCores.toFixed(2)} cores on average, event loop delay p99 ${ms(generator.loopDelayP99Ms)} ms (max ${ms(generator.loopDelayMaxMs)} ms; an idle loop reads ${LOOP_RESOLUTION_MS} ms), ${generator.rssMb} MB at its peak.`, '')

  lines.push('### Requests as the player waits for them', '')
  lines.push('| Action | Calls | p50 ms | p95 ms | p99 ms | max ms | Mean size | Largest | Failed |', '|---|---|---|---|---|---|---|---|---|')
  for (const row of result.client.filter((item) => item.phase === 'all')) {
    lines.push(`| ${row.action} | ${row.calls} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.p99)} | ${ms(row.max)} | ${kb(row.meanBytes)} | ${kb(row.maxBytes)} | ${codeList(row.errorCodes)} |`)
  }
  lines.push('', 'The size of a request is what the player\'s socket received while it waited (the room\'s events come before the ack). `draft_progress` and `heartbeat` are the app\'s own draft sync and presence report, timed on the wire.')
  const phaseTable = (title, rows) => {
    lines.push('', title, '')
    lines.push(`| Action | ${PHASES.join(' | ')} |`, `|---|${PHASES.map(() => '---').join('|')}|`)
    for (const action of [...new Set(rows.map((row) => row.action))]) {
      const cells = PHASES.map((phase) => {
        const row = rows.find((item) => item.action === action && item.phase === phase)
        return row ? `${ms(row.p95)} / ${ms(row.p99)} (${row.calls})` : '-'
      })
      lines.push(`| ${action} | ${cells.join(' | ')} |`)
    }
  }
  phaseTable('### p95 / p99 per phase (ms, player side; calls in brackets)', result.client)

  lines.push('', '### Commands on the wire (from the frame to its ack)', '')
  lines.push('| Op | Calls | p50 ms | p95 ms | p99 ms | max ms | Mean ack | Largest ack | Refused |', '|---|---|---|---|---|---|---|---|---|')
  for (const row of result.commands.filter((item) => item.phase === 'all')) {
    lines.push(`| ${row.action} | ${row.calls} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.p99)} | ${ms(row.max)} | ${kb(row.meanBytes)} | ${kb(row.maxBytes)} | ${codeList(row.errorCodes)} |`)
  }
  phaseTable('### Commands: p95 / p99 per phase (ms; calls in brackets)', result.commands)
  lines.push('', `Commands sent again under the same id after a reconnect or a \`rate-limited\` ack: ${result.commandsResent}. Without an ack when the run stopped: ${result.commandsUnanswered}.`)
  if (result.readyEarly != null) lines.push(`\`ready\` acks that said \`early\` (the player's broadcast ended before the room's; nothing is marked and the screen sends it again): ${result.readyEarly}.`)

  lines.push('', '### Sockets', '')
  lines.push(`${sockets.connections} connections for ${total} players: ${sockets.welcomed} got a welcome. Handshake p50 ${ms(sockets.handshakeMs.p50)} ms, p95 ${ms(sockets.handshakeMs.p95)} ms, max ${ms(sockets.handshakeMs.max)} ms; from the connect to the welcome p50 ${ms(sockets.welcomeMs.p50)} ms, p95 ${ms(sockets.welcomeMs.p95)} ms, p99 ${ms(sockets.welcomeMs.p99)} ms, max ${ms(sockets.welcomeMs.max)} ms.`)
  lines.push(`Per player, whole run: ${kb(sockets.perPlayer.bytesIn.p50 ?? 0)} in at the median (p95 ${kb(sockets.perPlayer.bytesIn.p95 ?? 0)}, max ${kb(sockets.perPlayer.bytesIn.max ?? 0)}) in ${ms(sockets.perPlayer.framesIn.p50)} frames (max ${ms(sockets.perPlayer.framesIn.max)}); ${kb(sockets.perPlayer.bytesOut.p50 ?? 0)} out (max ${kb(sockets.perPlayer.bytesOut.max ?? 0)}) in ${ms(sockets.perPlayer.framesOut.p50)} frames (max ${ms(sockets.perPlayer.framesOut.max)}).`)
  lines.push(`All sockets: ${kb(sockets.totals.bytesIn)} in, ${kb(sockets.totals.bytesOut)} out of payload${sockets.totals.wireIn == null ? '' : `; ${kb(sockets.totals.wireIn)} in and ${kb(sockets.totals.wireOut)} out on the wire (handshake and frame headers included; ${sockets.deflate} of ${sockets.connections} connections compressed)`}.`)
  lines.push('', `| Frame | Direction | ${PHASES.map((phase) => `${phase} (frames, bytes)`).join(' | ')} | Whole run |`, `|---|---|${PHASES.map(() => '---').join('|')}|---|`)
  for (const row of sockets.frames) {
    const cells = PHASES.map((phase) => row.phases[phase] ? `${row.phases[phase].frames}, ${kb(row.phases[phase].bytes)}` : '-')
    lines.push(`| ${row.kind} | ${row.direction} | ${cells.join(' | ')} | ${row.frames}, ${kb(row.bytes)} |`)
  }
  lines.push('', `Closes: ${codeList(sockets.closes)}.`)
  lines.push(`Close frames of the client the room answered with its own before the run stopped: ${sockets.closeHandshakes.answered} of ${sockets.closeHandshakes.asked}${sockets.closeHandshakes.answered ? ` (p95 ${ms(sockets.closeHandshakes.ms.p95)} ms)` : ''}.`)

  lines.push('', '### How long a room event takes to reach the sockets of its room', '')
  lines.push('| Event | Phase | Events | Deliveries | After the first socket: p50 | p95 | p99 | max | Last socket: p95 | max | After the room sent it: p50 | p95 | max |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|')
  for (const row of result.fanout) {
    lines.push(`| ${row.event} | ${row.phase} | ${row.events} | ${row.deliveries} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.p99)} | ${ms(row.max)} | ${ms(row.lastP95)} | ${ms(row.lastMax)} | ${ms(row.sinceServerP50)} | ${ms(row.sinceServerP95)} | ${ms(row.sinceServerMax)} |`)
  }
  lines.push('', `"After the room sent it" compares the room's clock (\`serverTime\`) with this machine's: ${config.target === 'fixture' ? 'the same clock here' : 'two clocks, so read it as a trend, not as milliseconds'}.`)

  lines.push('', '### How long a room change takes to reach every player (ms after the first player)', '')
  lines.push('| Change | Players reached | p50 | p95 | max |', '|---|---|---|---|---|')
  for (const row of result.transitions) {
    lines.push(`| ${row.key} | ${row.reached}${row.missing > 0 ? ` (${row.missing} did not see it)` : ''} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.max)} |`)
  }

  lines.push('', '### Sockets lost and whether the client came back by itself', '')
  const drop = result.reconnects.drop
  lines.push(drop.planned > 0
    ? `Scenario: ${drop.cut} sockets cut ${config.dropAfterS} s into "${config.dropAt}" (${Math.round(config.dropShare * 100)}% of each room).`
    : 'No reconnect scenario in this run (--drop-share 0).')
  if (result.reconnects.rows.length) {
    lines.push('', '| Cause | Sockets | Came back | Did not | Back after: p50 ms | p95 ms | max ms | Most tries |', '|---|---|---|---|---|---|---|---|')
    for (const row of result.reconnects.rows) {
      lines.push(`| ${row.cause} | ${row.count} | ${row.recovered} | ${row.notRecovered} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.max)} | ${row.maxTries ?? '-'} |`)
    }
  } else {
    lines.push('No player lost a socket.')
  }
  const limits = result.rateLimits
  lines.push('', `Limits: HTTP 429 on a ticket ${limits.http429.ticket}, on a create ${limits.http429.create}, on an upgrade ${limits.http429.upgrade}; \`rate-limited\` acks ${limits.ackRateLimited}; sockets closed with 4429: ${codeList(limits.close4429)}.`)
  for (const note of result.plan.notes) lines.push(`Plan: ${note}.`)

  lines.push('', '### Server side', '')
  if (!result.server) {
    lines.push('Not reachable from here: the logs of a deployed Worker are read with `wrangler tail` or in the dashboard, by whoever runs the gate.')
  } else {
    const workerd = result.server.workerd
    if (workerd) lines.push(`workerd (both Workers and every room, one process): ${workerd.cpuSeconds.toFixed(2)} s of CPU, ${workerd.cores.toFixed(2)} cores on average, ${workerd.peakCores.toFixed(2)} in the busiest ${SAMPLE_MS / 1000} s, ${workerd.rssMb} MB at its peak.`, '')
    lines.push('| Route (mp-api\'s own log) | Calls | p50 ms | p95 ms | max ms | Status |', '|---|---|---|---|---|---|')
    for (const row of result.server.routes) lines.push(`| ${row.route} | ${row.calls} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.max)} | ${codeList(row.statuses)} |`)
    lines.push('', '| Worker | Log line | Level | What | Lines |', '|---|---|---|---|---|')
    for (const row of result.server.lines) lines.push(`| ${row.source} | ${row.name} | ${row.level} | ${row.detail || '-'} | ${row.count} |`)
    if (result.server.effects.length) {
      lines.push('', `Effects mp-api answered: ${result.server.effects.map((row) => `${row.kind} ${row.outcome}${row.error ? ` (${row.error})` : ''} ×${row.count}`).join(', ')}.`)
    }
  }
  lines.push('', '### Not measured in this run', '')
  for (const item of result.notMeasured) lines.push(`- ${item}`)
  const screenErrors = Object.entries(result.screenErrors)
  lines.push('', `What the players' screens got as errors: ${screenErrors.length ? screenErrors.map(([key, count]) => `${key} ×${count}`).join(', ') : 'none'}.`)
  return lines.join('\n')
}

/** One table for results of both drivers: the legacy runtime (room-load.mjs) and this one. */
export function formatDoComparison(results) {
  const lines = ['## Comparison', '']
  const head = results.map((result) => `${result.config.clients}${isDoResult(result) && result.config.rooms > 1 ? ` x ${result.config.rooms}` : ''}${result.config.label ? ` ${result.config.label}` : ''}`)
  lines.push(`| | ${head.join(' | ')} |`, `|---|${head.map(() => '---').join('|')}|`)
  const row = (title, cell) => lines.push(`| ${title} | ${results.map(cell).join(' | ')} |`)
  const all = (result) => result.client.filter((item) => item.phase === 'all')
  row('Runtime', (result) => isDoResult(result) ? `Durable Object (${result.config.target})` : 'legacy (Edge Function)')
  row('Result', (result) => {
    if (!isDoResult(result)) return verdict(result).pass ? 'pass' : 'fail'
    const check = verdictDo(result)
    return check.pass ? 'pass' : check.inconclusive ? 'inconclusive' : 'fail'
  })
  row('Room ended', (result) => `${result.outcome.finalStatus}, round ${result.outcome.finalRound}`)
  row('Players seated', (result) => `${result.outcome.joined}/${result.config.clients * (isDoResult(result) ? result.config.rooms : 1)}`)
  row('Wall time', (result) => seconds(result.outcome.wallSeconds))
  row('Requests', (result) => all(result).reduce((sum, item) => sum + item.calls, 0))
  row('Failed requests', (result) => all(result).reduce((sum, item) => sum + item.unexpectedErrors, 0))
  const actions = [...new Set(results.flatMap((result) => result.client.map((item) => item.action)))].sort()
  for (const action of actions) {
    row(`${action}: p50 / p95 / p99 / max ms (calls)`, (result) => {
      const item = result.client.find((entry) => entry.action === action && entry.phase === 'all')
      return item ? `${ms(item.p50)} / ${ms(item.p95)} / ${ms(item.p99)} / ${ms(item.max)} (${item.calls})` : '-'
    })
  }
  row('Slowest room change, max ms', (result) => ms(Math.max(0, ...result.transitions.map((item) => item.max ?? 0))))
  row('Generator: event loop p99 ms, cores, MB', (result) => `${ms(result.generator.loopDelayP99Ms)}, ${result.generator.cpuCores.toFixed(2)}, ${result.generator.rssMb}`)
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------
// The run

const DEFAULTS = {
  target: 'fixture',
  baseUrl: null,
  clients: 48,
  rooms: 1,
  competition: 'worldcup2026',
  label: '',
  joinWindowS: 60,
  lobbyDwellS: 10,
  afkShare: 0.1,
  autoReadyShare: 0.3,
  chatMeanS: 600,
  lingerS: 20,
  maxMinutes: 25,
  seed: 1,
  dropShare: 0,
  dropAt: 'matches',
  dropAfterS: 5,
  clientAddresses: 'one',
  // Null: public in the fixture, private on a real mp-api (a public room is listed to every player
  // of the Supabase project behind it; a private one needs a host who is a member).
  visibility: null,
  pickDelayMs: [4_000, 12_000],
  readyClickDelayMs: [1_000, 25_000],
}

function pair(text, name) {
  const values = String(text).split(',').map(Number)
  if (values.length !== 2 || !values.every((value) => Number.isFinite(value) && value >= 0) || values[0] > values[1]) throw new DriverError(`${name} needs two numbers, low,high`)
  return values
}

/** The config of a run from its options, checked. `sizes` are the room sizes of each competition. */
export function doConfig(input, sizes) {
  const config = { ...DEFAULTS }
  for (const name of Object.keys(config)) {
    if (input[name] !== undefined) config[name] = input[name]
  }
  if (config.target !== 'fixture' && config.target !== 'api') throw new DriverError('--target is fixture or api')
  if (config.target === 'api') config.baseUrl = assertDoTarget(config.baseUrl ?? '').origin
  else if (config.baseUrl) throw new DriverError('--base-url goes with --target api')
  const capacity = Object.hasOwn(sizes, config.competition) ? sizes[config.competition][0] : null
  if (!capacity || config.competition === 'weekend') throw new DriverError('--competition is not a competition of a custom room')
  const whole = (value, low) => Number.isInteger(value) && value >= low
  if (!whole(config.clients, 2) || config.clients > capacity) throw new DriverError(`--clients needs an integer from 2 to ${capacity}, the seats of ${config.competition}`)
  if (!/^[a-z0-9_-]{0,48}$/i.test(config.label)) throw new DriverError('--label needs up to 48 letters, digits, underscores or dashes')
  if (!whole(config.rooms, 1)) throw new DriverError('--rooms needs an integer of 1 or more')
  for (const name of ['afkShare', 'autoReadyShare', 'dropShare']) {
    if (!(config[name] >= 0 && config[name] <= 1)) throw new DriverError(`--${name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} is a share from 0 to 1`)
  }
  for (const name of ['joinWindowS', 'lobbyDwellS', 'chatMeanS', 'lingerS', 'dropAfterS']) {
    if (!Number.isFinite(config[name]) || config[name] < 0) throw new DriverError(`${name} needs a number of 0 or more`)
  }
  if (!Number.isFinite(config.maxMinutes) || config.maxMinutes <= 0) throw new DriverError('--max-minutes needs a number above 0')
  if (!Number.isInteger(config.seed)) throw new DriverError('--seed needs an integer')
  if (!['lobby', 'draft', 'matches'].includes(config.dropAt)) throw new DriverError('--drop-at is lobby, draft or matches')
  if (config.clientAddresses !== 'one' && config.clientAddresses !== 'per-player') throw new DriverError('--client-addresses is one or per-player')
  if (config.target === 'api' && config.clientAddresses !== 'one') throw new DriverError('--client-addresses per-player requires the workerd fixture')
  config.visibility ??= config.target === 'api' ? 'private' : 'public'
  if (config.visibility !== 'public' && config.visibility !== 'private') throw new DriverError('--visibility is public or private')
  return { ...config, capacity }
}

function inputOfArgs(args) {
  const number = (name) => {
    const value = option(args, name)
    return value === undefined ? undefined : Number(value)
  }
  const pairOf = (name) => {
    const value = option(args, name)
    return value === undefined ? undefined : pair(value, name)
  }
  return {
    target: option(args, '--target'),
    baseUrl: option(args, '--base-url'),
    clients: number('--clients'),
    rooms: number('--rooms'),
    competition: option(args, '--competition'),
    label: option(args, '--label'),
    joinWindowS: number('--join-window-s'),
    lobbyDwellS: number('--lobby-dwell-s'),
    afkShare: number('--afk-share'),
    autoReadyShare: number('--auto-ready-share'),
    chatMeanS: number('--chat-mean-s'),
    lingerS: number('--linger-s'),
    maxMinutes: number('--max-minutes'),
    seed: number('--seed'),
    dropShare: number('--drop-share'),
    dropAt: option(args, '--drop-at'),
    dropAfterS: number('--drop-after-s'),
    clientAddresses: option(args, '--client-addresses'),
    visibility: option(args, '--visibility'),
    pickDelayMs: pairOf('--pick-delay-ms'),
    readyClickDelayMs: pairOf('--ready-click-ms'),
  }
}

/**
 * Who does what, drawn from the seed before anything starts, so two runs with the same seed and
 * options make the same people: when each player arrives, who has auto ready on, who never picks,
 * whose socket is cut. Player 0 of each room hosts it and always drafts.
 */
export function playerPlan(config, joinWindowS, mulberry32) {
  const random = mulberry32(config.seed >>> 0)
  const players = []
  for (let room = 0; room < config.rooms; room += 1) {
    const cut = Math.round(config.dropShare * config.clients)
    const order = Array.from({ length: config.clients }, (_, seat) => ({ seat, draw: random() })).sort((a, b) => a.draw - b.draw)
    const cutSeats = new Set(order.slice(0, cut).map((entry) => entry.seat))
    for (let seat = 0; seat < config.clients; seat += 1) {
      const offsetMs = seat === 0 ? 0 : random() * joinWindowS * 1000
      const autoReady = random() < config.autoReadyShare
      const afk = random() < config.afkShare
      players.push({ index: room * config.clients + seat, room, seat, host: seat === 0, offsetMs, autoReady, afkInDraft: seat !== 0 && afk, cut: cutSeats.has(seat) })
    }
  }
  return players
}

// A storage that holds one thing: the QA override of src/remoteFlags.ts that turns `mp_room_do`
// on for this device (REMOTE_FLAGS_OVERRIDE_KEY). The app reads it as a browser's localStorage;
// nothing is ever written, so the players share no state through it.
const FLAG_STORAGE = {
  getItem: (key) => key === '38-0:flags:override:v1' ? JSON.stringify({ mp_room_do: true }) : null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {},
  key: () => null,
  length: 0,
}

function withFlagStorage() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { value: FLAG_STORAGE, configurable: true, writable: true })
  return () => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  }
}

const FIXTURE_ACCOUNT = (index) => `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, '0')}`
// TEST-NET-2 (RFC 5737) models independent clients inside the workerd fixture.
const PLAYER_ADDRESS = (index) => `198.51.100.${1 + (index % 250)}`

async function exportPools(outDir, engineVersion) {
  const dir = join(outDir, 'pools')
  // --export-replay-pools writes local files only (never --upload-replay-pools here).
  await run(process.execPath, [join(root, 'scripts', 'build-engine-bundle.mjs'), '--skip-engine', '--export-replay-pools', `--out-dir=${dir}`, `--engine-version=${engineVersion}`], { cwd: root, maxBuffer: 16 * 1024 * 1024 })
  return dir
}

/** Both Workers in workerd on this machine, with explicit fixture-only bindings. */
export async function startFixtureHarness() {
  // Miniflare would otherwise ask Cloudflare for a Request.cf sample, and Wrangler for metrics.
  process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false'
  process.env.WRANGLER_SEND_METRICS = 'false'
  const { createTestHarness } = await import(pathToFileURL(requireFromRoot.resolve('wrangler')).href)
  const secret = `fixture-${randomUUID()}-${randomUUID()}`
  const dir = mkdtempSync(join(tmpdir(), 'mp-room-load-config-'))
  let harness
  const close = async () => {
    try {
      await harness?.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  try {
    // An empty .dev.vars in a fresh directory blocks both dotenv and process-env bindings.
    writeFileSync(join(dir, '.dev.vars'), '')
    const apiName = 'mp-api-load-fixture'
    const roomsName = 'mp-rooms-load-fixture'
    const configPath = (worker, config) => {
      const path = join(dir, `${worker}.json`)
      writeFileSync(path, JSON.stringify({
        main: join(root, 'workers', worker, 'src', 'index.ts'),
        compatibility_date: '2026-07-01',
        workers_dev: false,
        ...config,
      }))
      return path
    }
    const apiConfig = configPath('mp-api', {
      name: apiName,
      compatibility_flags: ['nodejs_compat'],
      kv_namespaces: [{ binding: 'FLAGS' }],
      analytics_engine_datasets: [{ binding: 'METRICS', dataset: 'mp_load_fixture' }],
      ratelimits: Object.entries({
        IP_LIMIT: MP_API_LIMITS.ipPerMinute,
        ROOM_IP_LIMIT: MP_API_LIMITS.roomIpPerMinute,
        TICKET_LIMIT: MP_API_LIMITS.ticketsPerAccountPerMinute,
        CREATE_LIMIT: MP_API_LIMITS.createsPerAccountPerMinute,
      }).map(([name, limit], index) => ({
        name, namespace_id: String(index + 1), simple: { limit, period: 60 },
      })),
      durable_objects: { bindings: [{ name: 'ROOMS', class_name: 'RoomDO', script_name: roomsName }] },
    })
    const roomsConfig = configPath('mp-rooms', {
      name: roomsName,
      durable_objects: { bindings: [{ name: 'ROOMS', class_name: 'RoomDO' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['RoomDO'] }],
      services: [
        { binding: 'MP_AUTH', service: apiName, entrypoint: 'RoomAuth' },
        { binding: 'EFFECTS', service: apiName, entrypoint: 'RoomEffects' },
      ],
      r2_buckets: [{ binding: 'REPLAY_POOLS', bucket_name: 'mp-load-fixture-pools' }],
    })
    harness = createTestHarness({
      workers: [
        // No token route is called here, so no JWKS document is asked from this address.
        { configPath: apiConfig, vars: { MP_ENV: 'dev', SUPABASE_URL: 'http://127.0.0.1:9' }, secrets: { MP_TICKET_SECRET: secret } },
        { configPath: roomsConfig, secrets: { MP_TICKET_SECRET: secret } },
      ],
    })
    const { url } = await harness.listen()
    return { harness, roomsName, origin: assertDoTarget(url).origin, secret, close }
  } catch (error) {
    await close()
    throw error
  }
}

async function startFixture({ poolKey, poolText }) {
  const { harness, roomsName, origin, secret, close } = await startFixtureHarness()
  try {
    const apiEnv = await harness.getWorker().getEnv()
    // The socket route answers only under a Durable Object runtime (flags are read every 30 s).
    await apiEnv.FLAGS.put('MP_ROOM_RUNTIME', 'do-staff')
    const roomsEnv = await harness.getWorker(roomsName).getEnv()
    // The pool file and its copy by hash, as `npm run mp:pools` writes them.
    await roomsEnv.REPLAY_POOLS.put(replayPoolPinnedKey(poolKey, replayPoolFileHash(poolText)), poolText)
    await roomsEnv.REPLAY_POOLS.put(poolKey, poolText)
    return {
      origin,
      secret,
      createRoom: async (code, init) => {
        const answer = await apiEnv.ROOMS.getByName(code).create(init)
        return { committed: answer?.committed === true, error: answer?.error == null ? null : String(answer.error) }
      },
      logs: () => harness.getLogs(),
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

/** Cancels scheduled and active joins and waits for their preparation and cleanup. */
export function createPlayerAdmission(deadline, now = Date.now) {
  const controller = new AbortController()
  const { signal } = controller
  const starts = []
  const isOpen = () => !signal.aborted && now() < deadline
  return {
    signal,
    isOpen,
    start(offsetMs, prepare, admit) {
      const start = (async () => {
        if (offsetMs > 0) {
          try {
            await delay(offsetMs, undefined, { signal })
          } catch (error) {
            if (!signal.aborted) throw error
          }
        }
        if (!isOpen()) return
        const ready = await prepare()
        if (isOpen()) await admit(ready)
      })()
      starts.push(start)
      return start
    },
    async close() {
      controller.abort()
      await Promise.allSettled(starts)
    },
  }
}

async function localAccounts(envFile, count, log) {
  const env = parseEnvFile(readFileSync(envFile, 'utf8'))
  return setupLocalAccounts(env, count, log)
}

export async function setupLocalAccounts(env, count, log, fetchImpl = fetch) {
  const { origin, local } = assertDoTarget(env.API_URL ?? '')
  if (!local) throw new DriverError('account setup needs a local Supabase origin')
  const localFetch = guardedFetch(origin, fetchImpl)
  if (!env.ANON_KEY || !env.SERVICE_ROLE_KEY) throw new DriverError('the env file needs ANON_KEY and SERVICE_ROLE_KEY')
  log(`creating ${count} accounts on the local Supabase`)
  const password = `load-${randomUUID()}`
  const runId = Date.now().toString(36)
  const accounts = []
  for (let start = 0; start < count; start += 8) {
    const batch = Array.from({ length: Math.min(8, count - start) }, (_, offset) => start + offset)
    accounts.push(...await Promise.all(batch.map(async (index) => {
      const email = `mpdoload-${runId}-${index}@load.test`
      const created = await api({ ...env, API_URL: origin }, '/auth/v1/admin/users', {
        method: 'POST', body: { email, password, email_confirm: true }, fetchImpl: localFetch,
      })
      if (!created.ok) throw new DriverError(`account ${index} failed: ${created.status}`)
      const signedIn = await localFetch(`${origin}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { apikey: env.ANON_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const session = signedIn.ok ? await signedIn.json() : null
      if (typeof session?.access_token !== 'string') throw new DriverError(`sign-in of account ${index} failed: ${signedIn.status}`)
      return { userId: String(created.data.id).toLowerCase(), accessToken: session.access_token, expiresAt: Date.now() + (Number(session.expires_in) || 3600) * 1000 }
    })))
  }
  return accounts
}

/**
 * One run. `input` is the options of a run (doConfig checks them); `io` says where things are:
 * `outDir`, `poolsDir` (or `poolText`, the pool file itself) and, for the api target, `tokensFile`
 * or `envFile`. `log` gets the progress lines. Returns the result object, written to `outDir` too.
 * @param {Record<string, unknown>} input
 * @param {{ outDir?: string, poolsDir?: string, poolText?: string, tokensFile?: string, envFile?: string }} [io]
 * @param {(line: string) => void} [log]
 */
export async function runDoLoad(input, io = {}, log = () => {}) {
  // Before anything is built or started: a target this driver must not touch stops here.
  if ((input.target ?? DEFAULTS.target) === 'api') assertDoTarget(input.baseUrl ?? '')
  const outDir = resolve(io.outDir ?? join(process.env.TMPDIR ?? '.', 'mp-room-do-load'))
  mkdirSync(outDir, { recursive: true })
  const restoreStorage = withFlagStorage()
  let fixture = null
  let stopRun
  try {
    log('bundling the simulated player')
    // A request that forgot its origin goes to this dead local port, never to production.
    const bundle = await buildSimBundle(outDir, 'sim-client-do.ts', { VITE_MP_API_URL: 'http://127.0.0.1:9' })
    const bundleUrl = pathToFileURL(bundle).href
    const sim = await import(`${bundleUrl}?driver=${Date.now()}`)
    const config = doConfig(input, sim.MULTIPLAYER_ROOM_SIZES)
    const target = config.target === 'api' ? assertDoTarget(config.baseUrl) : null
    const { league, mode } = sim.multiplayerCompetitionConfig(config.competition)
    const engineVersion = sim.leagueEngineVersionAtStart(league, sim.activeEngineVersion())
    const group = sim.multiplayerReplayPoolGroup(config.competition)
    const poolKey = sim.multiplayerReplayPoolPath(group, engineVersion)
    let poolText = io.poolText ?? null
    if (poolText == null) {
      let poolsDir = io.poolsDir ? resolve(io.poolsDir) : null
      if (!poolsDir && config.target === 'api') throw new DriverError('--target api needs --pools-dir: the replay pools of the revision the Workers run')
      if (!poolsDir) {
        log('exporting the replay pools of this checkout')
        poolsDir = await exportPools(outDir, engineVersion)
      }
      const poolPath = join(poolsDir, poolKey)
      if (!existsSync(poolPath)) throw new DriverError('replay pool not found in --pools-dir')
      poolText = readFileSync(poolPath, 'utf8')
    }
    const pool = JSON.parse(poolText).pools[`${league}:${mode === 'copadobrasil' || mode === 'facup' ? 'cup' : 'base'}`]
    if (!Array.isArray(pool)) throw new DriverError('the replay pool has no part for this room')

    const total = config.clients * config.rooms
    const oneAddress = config.clientAddresses === 'one'
    const plan = joinPlan({ clients: config.clients, rooms: config.rooms, joinWindowS: config.joinWindowS, oneAddress })
    for (const note of plan.notes) log(note)
    const people = playerPlan(config, plan.windowS, sim.mulberry32)

    // The accounts and the place the rooms live.
    let accounts
    let origin
    if (config.target === 'fixture') {
      log('starting mp-api and mp-rooms in workerd')
      fixture = await startFixture({ poolKey, poolText })
      origin = fixture.origin
      accounts = people.map((person) => ({ userId: FIXTURE_ACCOUNT(person.index), accessToken: '', expiresAt: Date.now() + 3_600_000 }))
    } else {
      origin = target.origin
      if (io.tokensFile) {
        const problem = tokensFileProblem(statSync(io.tokensFile))
        if (problem) throw new DriverError(problem)
        const read = accountsOfTokens(readFileSync(io.tokensFile, 'utf8'), Date.now() + config.maxMinutes * 60_000)
        const left = Object.entries(read.skipped).filter(([, count]) => count > 0).map(([why, count]) => `${count} ${why}`)
        if (left.length) log(`tokens left out: ${left.join(', ')} (a token must outlive --max-minutes)`)
        accounts = read.accounts
      } else if (io.envFile) {
        // Sign-ups only ever go to a Supabase on this machine, next to an mp-api on this machine.
        if (!target.local) throw new DriverError('accounts are created on a local Supabase only: staging needs --tokens-file')
        accounts = await localAccounts(io.envFile, total, log)
      } else {
        throw new DriverError('--target api needs --tokens-file (or, for a local Supabase, --env-file)')
      }
      if (accounts.length < total) throw new DriverError(`${total} accounts are needed and ${accounts.length} are usable`)
    }

    // What the players and their sockets report.
    const requests = []
    const commands = []
    const seenEvents = []
    const connections = []
    const screenErrors = {}
    const leftSeats = new Map()
    const measuredSockets = []
    const pendingCommands = new Map()
    const frameCounts = new Map()
    const fanoutEvents = new Map()
    const fanoutLags = new Map()
    const http429 = { ticket: 0, create: 0, upgrade: 0 }
    let commandsResent = 0
    let readyEarly = 0
    let ackRateLimited = 0
    const joinedRooms = new Array(config.rooms).fill(0)
    const startedAt = Date.now()
    const startedPerf = performance.now()
    const deadline = startedAt + config.maxMinutes * 60_000
    const admission = createPlayerAdmission(deadline)
    const marksByRoom = Array.from({ length: config.rooms }, () => [{ phase: 'lobby', at: startedAt }])
    const phaseOfRoom = (room) => marksByRoom[room].at(-1).phase
    const mark = (room, phase) => {
      const marks = marksByRoom[room]
      for (const earlier of PHASES.slice(0, PHASES.indexOf(phase) + 1)) {
        if (marks.some((item) => item.phase === earlier)) continue
        marks.push({ phase: earlier, at: Date.now() })
        log(`room ${room + 1}: ${earlier}`)
      }
    }
    const players = people.map((person) => ({ ...person, account: accounts[person.index], client: null, socket: null, bytesIn: 0, bytesOut: 0, framesIn: 0, framesOut: 0, code: null }))
    const expectedOf = (event) => expectedRefusal(event, players[event.client].afkInDraft)
    const record = (event) => {
      if (event.type === 'request') requests.push({ ...event, error: event.ok ? null : diagnosticCode(event.error), expected: expectedOf(event) })
      else if (event.type === 'seen') {
        if (!/^(?:lobby|drafting|ready|live|finished):\d+$/.test(event.key)) return
        seenEvents.push(event)
        if (event.key.startsWith('drafting:')) mark(event.room, 'draft')
        else if (event.key.startsWith('ready:') || event.key.startsWith('live:')) mark(event.room, 'matches')
        else if (event.key.startsWith('finished:')) mark(event.room, 'end')
      } else if (event.type === 'screen-error') countInto(screenErrors, `${event.action}: ${diagnosticCode(event.error)}`)
      else if (event.type === 'joined') joinedRooms[event.room] += 1
      else if (event.type === 'left') leftSeats.set(event.client, event.reason)
    }

    const tapOf = (player) => ({
      connection: (conn, socket) => {
        conn.client = player.index
        conn.room = player.room
        conn.at = Date.now()
        player.socket = socket
        connections.push(conn)
        measuredSockets.push(socket)
      },
      frame: (conn, direction, kind, bytes) => {
        const phase = phaseOfRoom(player.room)
        const key = `${kind.kind}\u0000${direction}\u0000${phase}`
        const count = frameCounts.get(key) ?? { frames: 0, bytes: 0 }
        count.frames += 1
        count.bytes += bytes
        frameCounts.set(key, count)
        if (direction === 'out') {
          player.bytesOut += bytes
          player.framesOut += 1
          if (kind.op) {
            if (pendingCommands.has(kind.id)) commandsResent += 1
            else pendingCommands.set(kind.id, { op: kind.op, at: performance.now() })
          }
          return
        }
        player.bytesIn += bytes
        player.framesIn += 1
        if (kind.kind === 'ack') {
          const sent = pendingCommands.get(kind.id)
          if (!sent) return
          // The client sends a `rate-limited` command again under its id: its time goes on.
          if (kind.error === 'rate-limited') ackRateLimited += 1
          else pendingCommands.delete(kind.id)
          if (kind.early) readyEarly += 1
          const entry = { type: 'request', at: Date.now(), client: player.index, room: player.room, action: sent.op, ms: performance.now() - sent.at, status: kind.ok ? 200 : 400, bytes, ok: kind.ok, error: kind.ok ? null : kind.error ?? 'unknown' }
          entry.expected = expectedOf(entry)
          commands.push(entry)
          // The app's own draft sync and presence report never pass through the simulated person.
          if (sent.op === 'draft_ops') requests.push({ ...entry, action: 'draft_progress' })
          else if (sent.op === 'presence') requests.push({ ...entry, action: 'heartbeat' })
        } else if (kind.event) {
          const now = performance.now()
          const id = `${player.room}:${kind.seq}`
          const group = `${kind.event}\u0000${phase}`
          const lags = fanoutLags.get(group) ?? { after: [], server: [] }
          fanoutLags.set(group, lags)
          const first = fanoutEvents.get(id)
          if (first) {
            first.n += 1
            first.last = now
            lags.after.push(now - first.at)
          } else {
            fanoutEvents.set(id, { at: now, last: now, n: 1, group })
          }
          if (kind.serverTime != null) lags.server.push(Date.now() - kind.serverTime)
        }
      },
      closed: (conn) => {
        if (conn.http === 429) http429.upgrade += 1
      },
    })

    const Base = requireFromRoot('ws')
    const targetFetch = guardedFetch(origin)
    const addressOf = (index) => fixture && !oneAddress ? PLAYER_ADDRESS(index) : null
    const timedFetchOf = (player, admissionSignal) => async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const action = /\/v1\/rooms\/[^/]+\/ticket$/.test(new URL(url).pathname) ? 'ticket' : 'create_room'
      const requestStarted = performance.now()
      const address = addressOf(player.index)
      const headers = address ? { ...(init?.headers ?? {}), 'CF-Connecting-IP': address } : init?.headers
      try {
        const signal = admissionSignal && init?.signal ? AbortSignal.any([admissionSignal, init.signal]) : admissionSignal ?? init?.signal
        const response = await targetFetch(input, { ...init, headers, signal })
        const buffer = await response.arrayBuffer()
        const head = new TextDecoder().decode(buffer.slice(0, 256))
        const failed = !response.ok || head.includes('"ok":false')
        if (response.status === 429) http429[action === 'ticket' ? 'ticket' : 'create'] += 1
        requests.push({
          type: 'request', at: Date.now(), client: player.index, room: player.room, action, ms: performance.now() - requestStarted, status: response.status, bytes: buffer.byteLength,
          ok: !failed, error: failed ? (response.ok ? diagnosticCode(/"error":"([a-z0-9-]+)"/.exec(head)?.[1]) : `http-${response.status}`) : null, expected: false,
        })
        return new Response(buffer.byteLength > 0 ? buffer : null, { status: response.status, statusText: response.statusText, headers: response.headers })
      } catch (error) {
        requests.push({ type: 'request', at: Date.now(), client: player.index, room: player.room, action, ms: performance.now() - requestStarted, status: 0, bytes: 0, ok: false, error: error instanceof DriverError ? 'destination-refused' : 'network-error', expected: false })
        throw error
      }
    }
    // Fixture: the ticket mp-api's route would sign, signed here with the fixture's fake secret.
    const signTicket = async (player, code, formationId) => {
      const signStarted = performance.now()
      const iat = Math.floor(Date.now() / 1000)
      const exp = iat + 3600
      const ticket = await sim.signRoomTicket({
        userId: player.account.userId, code, iat, exp, nonce: sim.newRoomTicketNonce(), displayName: `Load ${player.index + 1}`,
        member: false, admin: false, mod: false, chatBan: null, formationId: formationId ?? null, authVersion: 0,
      }, fixture.secret)
      requests.push({ type: 'request', at: Date.now(), client: player.index, room: player.room, action: 'fixture:ticket_sign', ms: performance.now() - signStarted, status: 200, bytes: ticket.length, ok: true, error: null, expected: false })
      return { ticket, expiresAt: new Date(exp * 1000).toISOString() }
    }

    // The rooms. Fixture: made now, before the measurement, with the init of mp-api's create route.
    const roomRandom = sim.mulberry32((config.seed ^ 0x5bd1e995) >>> 0)
    const roomCodes = []
    const roomReady = []
    if (config.target === 'fixture') {
      for (let room = 0; room < config.rooms; room += 1) {
        const host = players[room * config.clients]
        const code = Array.from({ length: 7 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(roomRandom() * 32)]).join('')
        const now = Date.now()
        const iat = Math.floor(now / 1000)
        const claims = { userId: host.account.userId, code, iat, exp: iat + 3600, nonce: sim.newRoomTicketNonce(), displayName: `Load ${host.index + 1}`, member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0 }
        const created = await fixture.createRoom(code, {
          id: randomUUID(), code, visibility: config.visibility, competition: config.competition, league, mode, capacity: config.capacity,
          seed: Math.floor(roomRandom() * 0x7fffffff), engineVersion,
          settings: { roundSpeed: 'fast', stars: false, playStyle: null, encyclopedia: false, memberRoom: false },
          creator: sim.roomActorFromClaims(claims, 'create', await sim.roomUserKey(host.account.userId), now),
        })
        if (!created.committed) throw new DriverError(`room ${room + 1} was not created: ${diagnosticCode(created.error)}`)
        roomCodes.push(code)
        roomReady.push(Promise.resolve({ code, ticket: null }))
      }
      log(`${config.rooms} room${config.rooms > 1 ? 's' : ''} of ${config.capacity} seats (${config.competition}, engine v${engineVersion}) created through RoomDO's create RPC`)
    }

    // Measurement starts here.
    const loopDelay = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS })
    const loopWindow = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS })
    loopDelay.enable()
    loopWindow.enable()
    const cpuBefore = process.cpuUsage()
    const timeline = []
    const samplerStop = new AbortController()
    // Linux ps prints cumulative CPU time in whole seconds. Read native CPU ticks instead.
    const linuxFixture = fixture && process.platform === 'linux'
    const ticksPerSecond = linuxFixture
      ? await run('getconf', ['CLK_TCK']).then(({ stdout }) => Number(stdout.trim()), () => NaN)
      : null
    const cpuOf = linuxFixture
      ? (pid) => parseProcCpuTime(readFileSync(`/proc/${pid}/stat`, 'utf8'), ticksPerSecond, process.pid)
      : undefined
    const readWorkerd = async () => {
      if (!fixture) return null
      if (linuxFixture && (!Number.isSafeInteger(ticksPerSecond) || ticksPerSecond <= 0)) return null
      try {
        return workerdOf((await run('ps', ['-A', '-o', 'pid=,ppid=,rss=,time=,comm='])).stdout, process.pid, cpuOf)
      } catch {
        return null
      }
    }
    const workerdStart = await readWorkerd()
    const sampler = (async () => {
      let previous = { at: Date.now(), cpu: process.cpuUsage(), workerd: workerdStart, requests: 0 }
      while (!samplerStop.signal.aborted) {
        try {
          await delay(SAMPLE_MS, undefined, { signal: samplerStop.signal })
        } catch (error) {
          if (!samplerStop.signal.aborted) throw error
        }
        const at = Date.now()
        const cpu = process.cpuUsage()
        const workerd = await readWorkerd()
        const span = (at - previous.at) / 1000 || 1
        const window = requests.slice(previous.requests)
        timeline.push({
          t: Math.round((at - startedAt) / 1000),
          loopDelayP99Ms: loopWindow.percentile(99) / 1e6,
          generatorCores: (cpu.user + cpu.system - previous.cpu.user - previous.cpu.system) / 1e6 / span,
          rssMb: Math.round(process.memoryUsage().rss / 1048576),
          requestsPerSecond: window.length / span,
          p95: percentile(sorted(window.map((request) => request.ms)), 95),
          workerdCores: workerd && previous.workerd ? (workerd.cpuSeconds - previous.workerd.cpuSeconds) / span : null,
          workerdRssMb: workerd ? Math.round(workerd.rssKb / 1024) : null,
          socketsOpen: connections.filter((conn) => conn.welcomeMs != null && conn.closedAt == null).length,
        })
        loopWindow.reset()
        previous = { at, cpu, workerd, requests: requests.length }
      }
    })()

    const behaviourOf = (person) => ({
      autoReady: person.autoReady,
      afkInDraft: person.afkInDraft,
      hostAutoStart: true,
      hostStartDelayMs: config.lobbyDwellS * 1000,
      hostStartMaxWaitMs: (plan.windowS + config.lobbyDwellS + 30) * 1000,
      pickDelayMs: config.pickDelayMs,
      rerollChance: 0.12,
      readyClickDelayMs: config.readyClickDelayMs,
      chatMeanMs: config.chatMeanS * 1000,
    })
    const startError = (error) => {
      if (!admission.signal.aborted) countInto(screenErrors, `enter: ${diagnosticCode(error instanceof Error ? error.message : error)}`)
    }
    let stopping
    stopRun = (states = []) => {
      stopping ??= (async () => {
        const draining = admission.close()
        try {
          await Promise.all([
            draining,
            Promise.allSettled(roomReady),
            Promise.allSettled(players.map((player, index) => player.client?.stop({ leave: states[index]?.status === 'finished' }))),
          ])
          // Give the room a chance to answer the player's close frame, then wait for TCP teardown.
          if (measuredSockets.length > 0) await sleep(Math.min(2_000, config.lingerS * 1000))
          await Promise.all(measuredSockets.map((socket) => socket.dispose()))
        } finally {
          samplerStop.abort()
          await sampler
          loopDelay.disable()
          loopWindow.disable()
        }
      })()
      return stopping
    }
    if (config.target === 'api') {
      // Each room's host asks mp-api for it; the others wait for its code.
      for (let room = 0; room < config.rooms; room += 1) {
        const host = players[room * config.clients]
        roomReady.push((async () => {
          host.module = await import(`${bundleUrl}?player=${host.index}&run=${startedAt}`)
          if (!admission.isOpen()) return null
          const created = await host.module.createRoomOnApi({
            competition: config.competition, visibility: config.visibility, capacity: config.capacity, clientRequestId: `load-${randomUUID()}`, speed: 'fast',
          }, host.account, origin, timedFetchOf(host, admission.signal))
          if (created.kind !== 'created') throw new DriverError(`room ${room + 1} was not created: ${diagnosticCode(created.kind === 'legacy' ? created.reason : created.error)}`)
          roomCodes[room] = created.code
          return { code: created.code, ticket: created.ticket }
        })().catch((error) => {
          startError(error)
          return null
        }))
      }
    }
    for (const player of players) {
      void admission.start(player.offsetMs, async () => {
        const made = await roomReady[player.room]
        if (!made || !admission.isOpen()) return null
        const module = player.module ?? await import(`${bundleUrl}?player=${player.index}&run=${startedAt}`)
        return { made, module }
      }, async (ready) => {
        if (!ready) return
        const { made, module } = ready
        player.code = made.code
        const address = addressOf(player.index)
        player.client = module.createDoSimClient({
          index: player.index,
          room: player.room,
          code: made.code,
          account: { userId: player.account.userId, accessToken: player.account.accessToken },
          origin,
          WebSocket: measuredSocketCtor({
            Base, baseOptions: address ? { headers: { 'CF-Connecting-IP': address } } : undefined,
            origin, tap: tapOf(player), canJoin: admission.isOpen,
          }),
          admission,
          ...(fixture ? { ticket: (code, _account, formationId) => signTicket(player, code, formationId) } : {}),
          fetch: timedFetchOf(player),
          firstTicket: player.host ? made.ticket : null,
          expectedHumans: config.clients,
          pool,
          behaviour: behaviourOf(player),
          seed: config.seed,
          record,
          bytesIn: () => player.bytesIn,
        })
        await player.client.start()
      }).catch(startError)
    }

    // The reconnect scenario, once per room.
    const dropped = new Array(config.rooms).fill(false)
    const plannedCuts = players.filter((player) => player.cut).length
    let cut = 0
    const dropNow = (room) => {
      dropped[room] = true
      const selected = players.filter((player) => player.room === room && player.cut)
      let roomCuts = 0
      for (const player of selected) if (player.socket?.drop()) roomCuts += 1
      cut += roomCuts
      log(`room ${room + 1}: reconnect scenario, ${roomCuts} of ${selected.length} planned sockets cut`)
    }

    let allFinishedAt = null
    while (Date.now() < deadline) {
      await sleep(Math.min(250, Math.max(0, deadline - Date.now())))
      if (!admission.isOpen()) break
      for (let room = 0; room < config.rooms; room += 1) {
        const at = marksByRoom[room].find((item) => item.phase === config.dropAt)?.at
        const wanted = config.dropShare > 0
        if (wanted && !dropped[room] && at != null && phaseOfRoom(room) === config.dropAt && Date.now() >= at + config.dropAfterS * 1000) {
          dropNow(room)
        }
      }
      if (marksByRoom.every((marks) => marks.at(-1).phase === 'end')) {
        allFinishedAt ??= Date.now()
        if (Date.now() - allFinishedAt >= config.lingerS * 1000) break
      }
    }
    const endedAt = Date.now()
    const endedPerf = performance.now()
    if (plannedCuts > 0) log(`reconnect scenario total: ${cut} of ${plannedCuts} planned sockets cut`)
    await Promise.all([admission.close(), Promise.allSettled(roomReady)])

    // The room as a socket that comes now reads it: no ticket, the welcome's snapshot.
    const observe = (code) => new Promise((done) => {
      if (!code) return done(null)
      const socket = guardedSocket(Base, `${origin.replace(/^http/, 'ws')}/v1/rooms/${code}/ws`, origin)
      let view = null
      const timer = setTimeout(() => socket.terminate(), 5_000)
      socket.addEventListener('close', () => {
        clearTimeout(timer)
        done(view)
      })
      socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'hello', v: 1, clientBuildId: 'load-observer', engineVersion, engineFingerprint: '0'.repeat(64) })))
      socket.addEventListener('message', (event) => {
        try {
          const frame = JSON.parse(String(event.data))
          if (frame.type !== 'welcome') return
          const seats = frame.snapshot.players
          view = {
            status: ROOM_STATUSES.has(frame.snapshot.room.status) ? frame.snapshot.room.status : 'unknown',
            round: Number(frame.snapshot.room.current_round) || 0,
            humans: seats.filter((seat) => !seat.is_cpu && seat.draft_status !== 'left').length,
            cpus: seats.filter((seat) => seat.is_cpu).length,
            left: seats.filter((seat) => seat.draft_status === 'left').length,
          }
          socket.close(1000, 'bye')
        } catch {
          socket.terminate()
        }
      })
      socket.addEventListener('error', () => socket.terminate())
    })
    const observed = await Promise.all(roomCodes.map((code) => observe(code)))

    const states = players.map((player) => player.client?.state() ?? null)
    log(`stopping (${marksByRoom.map((marks) => marks.at(-1).phase).join(', ')})`)
    await stopRun(states)
    const stoppedAt = Date.now()
    const cpuAfter = process.cpuUsage(cpuBefore)
    // The log lines of a Worker reach the harness a moment later.
    if (fixture) await sleep(1_000)
    const workerdEnd = await readWorkerd()
    const logs = fixture ? summarizeWorkerLogs(fixture.logs()) : null

    // Summaries.
    const frames = new Map()
    for (const [key, count] of frameCounts) {
      const [kind, direction, phase] = key.split('\u0000')
      const row = frames.get(`${kind}\u0000${direction}`) ?? { kind, direction, frames: 0, bytes: 0, phases: {} }
      row.frames += count.frames
      row.bytes += count.bytes
      row.phases[phase] = count
      frames.set(`${kind}\u0000${direction}`, row)
    }
    const closes = {}
    for (const conn of connections) {
      if (conn.closedAt != null) countInto(closes, closeLabel(conn))
    }
    const close4429 = {}
    for (const conn of connections) {
      if (conn.code === 4429) countInto(close4429, conn.reason || '(no reason)')
    }
    const lastGroups = new Map()
    const eventCounts = new Map()
    for (const event of fanoutEvents.values()) {
      const list = lastGroups.get(event.group) ?? []
      list.push(event.last - event.at)
      lastGroups.set(event.group, list)
      const counts = eventCounts.get(event.group) ?? { events: 0, deliveries: 0 }
      counts.events += 1
      counts.deliveries += event.n
      eventCounts.set(event.group, counts)
    }
    const fanout = [...eventCounts.entries()].map(([key, counts]) => {
      const [event, phase] = key.split('\u0000')
      const lags = fanoutLags.get(key) ?? { after: [], server: [] }
      const after = quantiles(lags.after)
      const last = quantiles(lastGroups.get(key) ?? [])
      const server = quantiles(lags.server)
      return { event, phase, ...counts, p50: after.p50, p95: after.p95, p99: after.p99, max: after.max, lastP95: last.p95, lastMax: last.max, sinceServerP50: server.p50, sinceServerP95: server.p95, sinceServerMax: server.max }
    }).sort((a, b) => a.event.localeCompare(b.event) || PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase))
    const transitions = []
    for (let room = 0; room < config.rooms; room += 1) {
      for (const row of summarizeTransitions(seenEvents.filter((event) => event.room === room), joinedRooms[room])) {
        transitions.push({ ...row, key: config.rooms > 1 ? `room ${room + 1} ${row.key}` : row.key, room })
      }
    }
    const withWire = connections.filter((conn) => conn.wireIn != null)
    const rooms = marksByRoom.map((marks, index) => {
      const phaseSeconds = {}
      marks.forEach((item, at) => { phaseSeconds[item.phase] = ((marks[at + 1]?.at ?? stoppedAt) - item.at) / 1000 })
      const mine = states.filter((state, player) => state && players[player].room === index)
      const statuses = mine.map((state) => state.status).filter((status) => ROOM_STATUSES.has(status))
      const finalStatus = observed[index]?.status ?? (statuses.includes('finished') ? 'finished' : statuses.at(-1) ?? 'no room')
      return {
        index, capacity: config.capacity, humans: config.clients, joined: joinedRooms[index], finalStatus,
        finalRound: observed[index]?.round ?? Math.max(0, ...mine.map((state) => state.round ?? 0)),
        marks, phaseSeconds, observer: observed[index],
      }
    })
    const workerdSeconds = workerdStart && workerdEnd ? workerdEnd.cpuSeconds - workerdStart.cpuSeconds : null
    const wallSeconds = (endedAt - startedAt) / 1000
    const result = {
      kind: RESULT_KIND,
      version: 1,
      config: { ...config, joinWindowS: plan.windowS, socket: 'ws' },
      plan: { requestedJoinWindowS: config.joinWindowS, joinWindowS: plan.windowS, notes: plan.notes },
      startedAt: new Date(startedAt).toISOString(),
      outcome: {
        finished: rooms.every((room) => room.finalStatus === 'finished'),
        finalStatus: [...new Set(rooms.map((room) => room.finalStatus))].join(', '),
        finalRound: Math.max(0, ...rooms.map((room) => room.finalRound)),
        joined: joinedRooms.reduce((sum, count) => sum + count, 0),
        // Where the results land is Postgres, through the effect sink: see `server.effects`.
        resultRows: null,
        wallSeconds,
        afkSeats: players.filter((player) => player.afkInDraft).length,
        sweptSeats: [...leftSeats.values()].filter((reason) => reason === 'draft-abandoned').length,
      },
      rooms,
      phaseSeconds: rooms[0].phaseSeconds,
      marks: rooms[0].marks,
      generator: {
        cpuCores: (cpuAfter.user + cpuAfter.system) / 1000 / (stoppedAt - startedAt),
        loopDelayP99Ms: loopDelay.percentile(99) / 1e6,
        loopDelayMaxMs: loopDelay.max / 1e6,
        loopDelayMeanMs: loopDelay.mean / 1e6,
        rssMb: Math.max(Math.round(process.memoryUsage().rss / 1048576), ...timeline.map((sample) => sample.rssMb)),
      },
      client: summarizeActions(requests, marksByRoom),
      commands: summarizeActions(commands, marksByRoom),
      commandsResent,
      readyEarly,
      commandsUnanswered: pendingCommands.size,
      sockets: {
        connections: connections.length,
        welcomed: connections.filter((conn) => conn.welcomeMs != null).length,
        deflate: connections.filter((conn) => conn.deflate).length,
        handshakeMs: quantiles(connections.filter((conn) => conn.openMs != null).map((conn) => conn.openMs)),
        welcomeMs: quantiles(connections.filter((conn) => conn.welcomeMs != null).map((conn) => conn.welcomeMs)),
        perPlayer: {
          bytesIn: quantiles(players.map((player) => player.bytesIn)),
          bytesOut: quantiles(players.map((player) => player.bytesOut)),
          framesIn: quantiles(players.map((player) => player.framesIn)),
          framesOut: quantiles(players.map((player) => player.framesOut)),
        },
        totals: {
          bytesIn: players.reduce((sum, player) => sum + player.bytesIn, 0),
          bytesOut: players.reduce((sum, player) => sum + player.bytesOut, 0),
          framesIn: players.reduce((sum, player) => sum + player.framesIn, 0),
          framesOut: players.reduce((sum, player) => sum + player.framesOut, 0),
          wireIn: withWire.length ? withWire.reduce((sum, conn) => sum + conn.wireIn, 0) : null,
          wireOut: withWire.length ? withWire.reduce((sum, conn) => sum + conn.wireOut, 0) : null,
        },
        frames: [...frames.values()].sort((a, b) => a.direction.localeCompare(b.direction) || b.bytes - a.bytes),
        closes,
        closeHandshakes: {
          asked: connections.filter((conn) => conn.by === 'client').length,
          answered: connections.filter((conn) => conn.by === 'client' && conn.answeredMs != null).length,
          ms: quantiles(connections.filter((conn) => conn.by === 'client' && conn.answeredMs != null).map((conn) => conn.answeredMs)),
        },
      },
      fanout,
      transitions,
      reconnects: {
        drop: { planned: plannedCuts, cut },
        rows: summarizeRecoveries(connections, endedPerf),
      },
      rateLimits: { http429, ackRateLimited, close4429 },
      server: logs && {
        ...logs,
        workerd: workerdSeconds == null ? null : {
          cpuSeconds: workerdSeconds,
          cores: workerdSeconds / ((stoppedAt - startedAt) / 1000),
          peakCores: Math.max(0, ...timeline.map((sample) => sample.workerdCores ?? 0)),
          rssMb: Math.max(0, ...timeline.map((sample) => sample.workerdRssMb ?? 0), Math.round(workerdEnd.rssKb / 1024)),
        },
      },
      notMeasured: config.target === 'fixture' ? [
        'mp-api\'s create route (`POST /v1/rooms`) and ticket route: they need Postgres, which this target has none of. The rooms were made with RoomDO\'s `create` RPC and the tickets signed by the driver (`fixture:ticket_sign` is that signing, not a round trip).',
        'Postgres and Hyperdrive: the claims statements, the directory row, the join limit across both runtimes.',
        'The RoomAuth answers (every check of the rooms fails here) and the RoomEffects sinks: every effect is answered `retry` (`db-unavailable`) and waits in its room; no result, standing or directory row is written.',
        'Cloudflare itself: the edge, TLS, real networks, the real rate limit bindings, a Durable Object\'s own CPU limits and hibernation billing. One local workerd process runs both Workers and every room.',
      ] : [
        'The Workers\' logs and CPU: read them with `wrangler tail` or in the dashboard while the run goes.',
        'Postgres: statements and CPU of the Supabase project the Workers use.',
        'More than one generator address: every player of this run came from this machine.',
      ],
      screenErrors,
      timeline,
    }
    const name = `room-load-do-${config.clients}x${config.rooms}${config.label ? `-${config.label}` : ''}`
    writeFileSync(join(outDir, `${name}.json`), JSON.stringify(result, null, 2))
    writeFileSync(join(outDir, `${name}.md`), `${formatDoResult(result)}\n`)
    log(`wrote ${name}.{json,md} to the output directory`)
    return result
  } finally {
    try {
      await stopRun?.()
    } finally {
      restoreStorage()
      if (fixture) await fixture.close()
    }
  }
}

export async function main(argv) {
  const [command, ...args] = argv
  if (command === 'report') {
    if (!args.length) throw new DriverError('usage: report <result.json> [<result.json> ...]')
    const results = args.map((path) => JSON.parse(readFileSync(path, 'utf8')))
    return [formatDoComparison(results), ...results.map((result) => isDoResult(result) ? formatDoResult(result) : formatResult(result))].join('\n\n')
  }
  if (command === 'run') {
    const log = (message) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${message}`)
    const result = await runDoLoad(inputOfArgs(args), {
      outDir: option(args, '--out'),
      poolsDir: option(args, '--pools-dir'),
      tokensFile: option(args, '--tokens-file'),
      envFile: option(args, '--env-file'),
    }, log)
    return formatDoResult(result)
  }
  throw new DriverError('usage: room-load-do.mjs run [--target fixture | --target api --base-url <url> --tokens-file <file> --pools-dir <dir>] [options] | report <result.json> ...')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    console.log(await main(process.argv.slice(2)))
    process.exit(0)
  } catch (error) {
    console.error(error instanceof DriverError ? error.message : 'Load driver failed to run. Check local setup and input files.')
    process.exit(1)
  }
}
