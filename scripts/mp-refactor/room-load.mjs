#!/usr/bin/env node
// Load test of one multiplayer room of the legacy runtime (the `multiplayer-room` Edge Function):
// N simulated humans go through lobby, draft, matches and the end of an Arena (daily) room, each
// with the app's own room connection (scripts/mp-refactor/room-load/sim-client.ts). By default it
// runs against a LOCAL Supabase stack and refuses any API that is not on this machine. With
// `--target staging --staging-ref <ref>` it runs against the staging project instead, and then
// API_URL must be exactly https://<ref>.supabase.co. Production is refused in every combination
// (its ref as --staging-ref too), before any request goes out.
//
// It measures, per phase (lobby, draft, matches, end):
//   - round-trip time of every multiplayer-room action as the player sees it (p50, p95, max, size);
//   - the function's own `mp-request` log lines (time inside the function, SQL calls per request);
//   - errors on both sides, worker limit lines included;
//   - CPU time of the Edge runtime, the database and the other containers (cgroup counters);
//   - the most expensive statements (pg_stat_statements, reset at the start of the run);
//   - Realtime broadcasts: sent by the database triggers and delivered to the players;
//   - how long a room change takes to reach every player.
//
// Local stack (once per session; nothing here touches the committed files):
//   1. In a scratch worktree, edit supabase/config.toml: a project_id of your own, [api] enabled
//      with a free port, a free [db] port, [db.migrations] enabled, [storage] enabled,
//      [edge_runtime] enabled with policy = "per_worker", [auth.email] enable_confirmations = false
//      and [auth.rate_limit] sign_in_sign_ups = 10000. Then `supabase start` in that worktree.
//   2. `supabase status -o env > <file outside git>` (chmod 600): API_URL, ANON_KEY, SERVICE_ROLE_KEY.
//   3. `node scripts/build-engine-bundle.mjs --skip-engine --export-replay-pools --out-dir=<dir>`
//      (never --upload-replay-pools: that one reads SUPABASE_URL and may reach production).
//
//   4. Optional, for the season reads to cost what they cost in production:
//      `node scripts/mp-refactor/room-load.mjs seed-season --env-file <file> --project-id <id>`
//      (once per stack: 800 accounts, ~13k season results, ~250k older ones, the divisões).
//      `docker update --cpus 2 supabase_db_<id>` gives the database the 2 cores of production.
//
//   5. Kong of the CLI stack runs one nginx worker with nginx's default of 512 connections (its
//      template has no `worker_connections`). 48 players fill it: nginx then closes idle
//      connections to make room ("worker_connections are not enough, reusing connections") and a
//      function request that goes out on one of them fails with "connection closed before message
//      completed" or "Connection reset by peer". Production has no such Kong (see
//      docs/multiplayer-room-load-test.md). After each `supabase start`:
//      `docker exec supabase_kong_<id> sh -c 'sed -i "s/    multi_accept on;/    multi_accept on;\n    worker_connections 4096;/" /usr/local/kong/nginx.conf && kill -HUP 1'`
//      `run` reads the value and counts Kong's warnings.
//
// Run and report:
//   node scripts/mp-refactor/room-load.mjs run --env-file <file> --project-id <id> \
//     --pools-dir <dir> --clients 48 --out <dir> [--competition worldcup2026] [--label before]
//   node scripts/mp-refactor/room-load.mjs report <result.json> [<result.json> ...]
//
// Staging (the A/B/B/A rehearsal against room-load-do.mjs; nothing else runs there):
//   node scripts/mp-refactor/room-load.mjs run --target staging --staging-ref <ref> \
//     --env-file <file> --db-url-file <file> --pools-dir <dir> --clients 48 --out <dir> --label legacy
//   - --env-file holds API_URL=https://<ref>.supabase.co, ANON_KEY and SERVICE_ROLE_KEY of staging;
//     --db-url-file holds one postgres:// URL of the staging database, direct
//     (db.<ref>.supabase.co, user postgres) or through the pooler (user postgres.<ref>). Both files
//     must be chmod 600, and the ref in both must be --staging-ref. Neither value is ever printed.
//   - the replay pool goes to the staging Storage and the accounts are new synthetic ones
//     (@load.test), as on a local stack. `seed-season` stays local only.
//   - what only the local Docker stack shows (container CPU, the Edge Function log lines, Kong) is
//     written as "not measured" in the result and the report, never as zero. pg_stat_statements,
//     realtime.messages and the result rows are read over SQL; a read staging refuses is "not
//     measured" too, with its SQLSTATE.
//
// `run` options (defaults): --join-window-s 60 (players arrive over this time), --lobby-dwell-s 30
// (a room that does not fill waits this long, then the lobby timer is moved to its end instead of
// waiting 5 minutes), --afk-share 0.1 (players who never pick), --auto-ready-share 0.3,
// --chat-mean-s 600 (mean gap between two messages of one player; 0 = no chat; production sent
// 339 messages in all rooms on 18/11),
// --drop-share 0 (fraction of seats whose Realtime WebSocket is cut once),
// --drop-at lobby|draft|matches (default matches), --drop-after-s 5,
// --linger-s 20 (players stay this long after the end), --max-minutes 25, --seed 1,
// --entry join_room|enter_daily (enter_daily is the Arena button; it needs an open Arena window
// and today's competition, so the default seeds the daily room and every player joins it).
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { percentile } from './phase0-baseline.mjs'

const run = promisify(execFile)
const require = createRequire(import.meta.url)
export const PHASES = ['lobby', 'draft', 'matches', 'end']
const SERVICES = ['edge_runtime', 'db', 'rest', 'realtime', 'auth', 'kong']
const SAMPLE_MS = 5_000
// Answers the app treats as normal: a seat that asks to start before the queue room is full.
const EXPECTED_ERRORS = new Set(['arena-waiting'])
export const P95_TARGET_MS = 1_000
export const DRIVER_CUT_CAUSE = 'cut by the driver (a network that went away)'

/** The load test only ever talks to a stack on this machine. */
export function assertLocalApi(url) {
  let host
  try {
    host = new URL(url).hostname
  } catch {
    throw new Error('API_URL is not a URL')
  }
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') {
    throw new Error(`refusing to run against ${host}: the load test only runs against a local stack`)
  }
  return url
}

// The production project of the legacy runtime. Refused by name wherever a ref or a URL comes in.
export const LEGACY_PRODUCTION_REF = 'qrmhjbpautuaccksglhs'
const SUPABASE_REF = /^[a-z]{20}$/
export const NOT_MEASURED = 'not measured'

/** A ref given as staging: a Supabase project ref, and never production's. */
export function assertStagingRef(stagingRef) {
  const value = String(stagingRef ?? '')
  if (!value) throw new Error('refusing the staging target: --target staging needs --staging-ref <project ref>')
  if (value.toLowerCase().includes(LEGACY_PRODUCTION_REF)) {
    throw new Error('refusing the staging target: that ref is production. The load test never runs there')
  }
  if (!SUPABASE_REF.test(value)) throw new Error('refusing the staging target: --staging-ref is a Supabase project ref (20 lowercase letters)')
  return value
}

/**
 * The API this run may talk to. `local` (the default) is assertLocalApi, as before. `staging` takes
 * exactly https://<staging ref>.supabase.co, and returns its origin, the only value used afterwards.
 * Nothing here touches the network.
 * @param {{ apiUrl?: string, target?: string, stagingRef?: string }} [options]
 */
export function legacyTarget({ apiUrl, target = 'local', stagingRef } = {}) {
  if (target !== 'local' && target !== 'staging') throw new Error('--target is local or staging')
  const raw = String(apiUrl ?? '')
  if (raw.toLowerCase().includes(LEGACY_PRODUCTION_REF)) {
    throw new Error('refusing API_URL: that is production. The load test never runs there')
  }
  if (target === 'local') {
    if (stagingRef != null) throw new Error('--staging-ref needs --target staging')
    return { kind: 'local', apiUrl: assertLocalApi(raw) }
  }
  const ref = assertStagingRef(stagingRef)
  const refuse = (why) => {
    throw new Error(`refusing API_URL for staging: ${why}`)
  }
  let url
  try {
    url = new URL(raw)
  } catch {
    refuse('it is not a URL')
  }
  if (url.protocol !== 'https:') refuse('staging is https only')
  if (url.username || url.password) refuse('a URL with user info is not accepted')
  if (url.port !== '' || /^https:\/\/[^/]*:/i.test(raw)) refuse('staging takes no port')
  if (url.pathname !== '/' || url.search || url.hash || raw.includes('?') || raw.includes('#')) refuse('it is an origin: no path, query or fragment')
  const origin = `https://${ref}.supabase.co`
  if (raw !== origin && raw !== `${origin}/`) refuse('it must be exactly https://<staging ref>.supabase.co, the ref of --staging-ref')
  return { kind: 'staging', apiUrl: origin, ref }
}

/** Why a file that holds a credential must not be read, or null. */
export function secretFileProblem(stat, what) {
  if (!stat.isFile()) return `${what} is not a file`
  if ((stat.mode & 0o077) !== 0) return `${what} must be readable by its owner only (chmod 600)`
  return null
}

const DIRECT_DB_HOST = /^db\.([a-z]{20})\.supabase\.co$/
const POOLER_HOST = /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/

/**
 * The connection options of the staging database, from the one URL of --db-url-file. The ref is in
 * the host of a direct connection and in the user of a pooler one; either way it must be the staging
 * ref. The messages never repeat the URL.
 */
export function stagingDatabaseOptions(text, stagingRef) {
  const ref = assertStagingRef(stagingRef)
  const refuse = (why) => {
    throw new Error(`refusing the staging database URL: ${why}`)
  }
  const value = String(text ?? '').trim()
  if (value.toLowerCase().includes(LEGACY_PRODUCTION_REF)) refuse('it points at production. The load test never runs there')
  if (!value || /\s/.test(value)) refuse('the file holds one URL, on one line')
  let url
  try {
    url = new URL(value)
  } catch {
    refuse('it is not a URL')
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') refuse('it is a postgres:// URL')
  let user
  let password
  try {
    user = decodeURIComponent(url.username)
    password = decodeURIComponent(url.password)
  } catch {
    refuse('its user or password is not valid percent-encoding')
  }
  if (!user || !password) refuse('it needs a user and a password')
  if (url.hash) refuse('it takes no fragment')
  for (const [key, setting] of url.searchParams) {
    // Only `require`: the connection below cannot verify the certificate, so `verify-full` is refused, not downgraded.
    if (key !== 'sslmode' || setting !== 'require') refuse('the only query parameter accepted is sslmode=require')
  }
  if (url.pathname !== '/postgres') refuse('the database is postgres')
  const port = url.port === '' ? 5432 : Number(url.port)
  if (port !== 5432 && port !== 6543) refuse('the port is 5432 (direct or session pooler) or 6543 (transaction pooler)')
  const host = url.hostname
  let named
  const direct = DIRECT_DB_HOST.exec(host)
  if (direct) {
    if (user !== 'postgres' || port !== 5432) refuse('a direct connection is postgres@db.<ref>.supabase.co:5432')
    named = direct[1]
  } else if (POOLER_HOST.test(host)) {
    const pooled = /^postgres\.([a-z]{20})$/.exec(user)
    if (!pooled) refuse('a pooler URL names its project in the user: postgres.<ref>')
    named = pooled[1]
  } else {
    refuse('the host is db.<ref>.supabase.co or the Supabase pooler')
  }
  if (named === LEGACY_PRODUCTION_REF) refuse('it points at production. The load test never runs there')
  if (named !== ref) refuse('it names another project than --staging-ref')
  return { host, port, user, password, database: 'postgres' }
}

/** A SQL failure on staging, reduced to its SQLSTATE: a server message can carry values. */
export class StagingSqlError extends Error {
  constructor(error) {
    const code = typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : 'error'
    super(`staging SQL failed (${code})`)
    this.code = code
  }
}

/**
 * The staging database, checked before it is opened: the file is chmod 600 and its URL is the
 * staging one. `connect` is the `postgres` package (a double in the tests).
 * @param {string} file
 * @param {string} stagingRef
 * @param {{ stat?: typeof statSync, read?: typeof readFileSync, connect?: (options: object) => any }} [deps]
 */
export async function openStagingSql(file, stagingRef, { stat = statSync, read = readFileSync, connect } = {}) {
  const problem = secretFileProblem(stat(file), 'the database URL file')
  if (problem) throw new Error(problem)
  const options = stagingDatabaseOptions(read(file, 'utf8'), stagingRef)
  const postgres = connect ?? (await import('postgres')).default
  // ssl 'require' encrypts the connection but does not verify the server certificate (postgres.js).
  const client = postgres({ ...options, ssl: 'require', max: 1, prepare: false, connect_timeout: 15, idle_timeout: 5, onnotice: () => {} })
  return {
    // The first column of the first row, as `psql -At` prints it: json as JSON text.
    async query(statement) {
      let rows
      try {
        rows = await client.unsafe(statement)
      } catch (error) {
        throw new StagingSqlError(error)
      }
      const first = rows?.[0] ? Object.values(rows[0])[0] : null
      if (first == null) return ''
      return typeof first === 'object' ? JSON.stringify(first) : String(first)
    },
    end: () => client.end({ timeout: 5 }),
  }
}

export function parseEnvFile(text) {
  const values = {}
  for (const line of text.split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match) values[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
  return values
}

/** marks: [{ phase, at }] in time order. A moment before the first mark has no phase. */
export function phaseAt(marks, at) {
  let phase = null
  for (const mark of marks) {
    if (at >= mark.at) phase = mark.phase
  }
  return phase
}

function summarizeLatencies(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return { p50: percentile(sorted, 50), p95: percentile(sorted, 95), max: sorted.at(-1) ?? null }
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

/**
 * Cut only an open WebSocket that the real client has subscribed on. The app and Supabase
 * reconnect on their own. An open replacement socket alone does not restore the subscription.
 * `target` is { target, stagingRef } as legacyTarget takes it; without it, a local API only.
 */
export function trackRealtimeRecovery(Base, apiUrl, now = Date.now, target = {}) {
  const checked = legacyTarget({ ...target, apiUrl })
  const where = checked.kind === 'local' ? 'local' : 'staging'
  const endpoint = new URL('/realtime/v1/websocket', checked.apiUrl)
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:'
  let current = null
  let subscribed = null
  let cutSocket = null
  const measurement = { performed: false, closedAt: null, recoveredAt: null }

  class Transport extends Base {
    constructor(address, protocols) {
      const url = new URL(address)
      if (url.origin !== endpoint.origin || url.pathname !== endpoint.pathname || url.username || url.password) {
        throw new Error(`refusing a Realtime socket outside the ${where} endpoint`)
      }
      super(url, protocols, { followRedirects: false })
      current = this
    }
  }

  return {
    Transport,
    onRealtimeStatus(connected) {
      subscribed = connected ? current : null
      if (cutSocket && connected && current !== cutSocket && current?.readyState === 1
          && measurement.closedAt != null && measurement.recoveredAt == null) {
        measurement.recoveredAt = now()
      }
    },
    drop() {
      if (cutSocket || current == null || subscribed !== current || current.readyState !== 1) return false
      cutSocket = current
      cutSocket.once('close', () => { measurement.closedAt = now() })
      cutSocket.terminate()
      measurement.performed = true
      return true
    },
    measurement,
  }
}

export function summarizeRealtimeRecoveries(planned, measurements, endedAt) {
  const cut = measurements.filter((entry) => entry.performed).length
  const closed = measurements.filter((entry) => entry.closedAt != null && entry.closedAt < endedAt)
  const times = closed.filter((entry) => entry.recoveredAt != null && entry.recoveredAt < endedAt)
    .map((entry) => entry.recoveredAt - entry.closedAt)
  return {
    drop: { planned, cut },
    rows: closed.length ? [{
      cause: DRIVER_CUT_CAUSE,
      count: closed.length,
      recovered: times.length,
      notRecovered: closed.length - times.length,
      ...summarizeLatencies(times),
    }] : [],
  }
}

function countInto(map, key) {
  map[key] = (map[key] ?? 0) + 1
}

/** Client-side summary: one row per action, plus one per action and phase. */
export function summarizeRequests(requests, marks) {
  const groups = new Map()
  const add = (key, request) => {
    const group = groups.get(key) ?? { ms: [], bytes: 0, maxBytes: 0, errors: {} }
    group.ms.push(request.ms)
    group.bytes += request.bytes
    group.maxBytes = Math.max(group.maxBytes, request.bytes)
    if (!request.ok) countInto(group.errors, request.error ?? 'unknown')
    groups.set(key, group)
  }
  for (const request of requests) {
    add(`${request.action}\u0000all`, request)
    add(`${request.action}\u0000${phaseAt(marks, request.at) ?? 'before'}`, request)
  }
  return [...groups.entries()].map(([key, group]) => {
    const [action, phase] = key.split('\u0000')
    const errors = Object.values(group.errors).reduce((sum, count) => sum + count, 0)
    const unexpected = Object.entries(group.errors)
      .filter(([code]) => !EXPECTED_ERRORS.has(code))
      .reduce((sum, [, count]) => sum + count, 0)
    return {
      action,
      phase,
      calls: group.ms.length,
      ...summarizeLatencies(group.ms),
      meanBytes: Math.round(group.bytes / group.ms.length),
      maxBytes: group.maxBytes,
      errors,
      unexpectedErrors: unexpected,
      errorCodes: group.errors,
    }
  }).sort((a, b) => a.action.localeCompare(b.action) || a.phase.localeCompare(b.phase))
}

/** `docker logs -t` line of the Edge runtime -> { at, entry } for an `mp-request` line. */
export function parseRequestLogLine(line) {
  const start = line.indexOf('{"tag":"mp-request"')
  if (start < 0) return null
  const at = Date.parse(line.slice(0, line.indexOf(' ')))
  try {
    return { at: Number.isFinite(at) ? at : null, entry: JSON.parse(line.slice(start, line.lastIndexOf('}') + 1)) }
  } catch {
    return null
  }
}

export function summarizeServerLogs(lines, marks) {
  const groups = new Map()
  for (const line of lines) {
    const parsed = parseRequestLogLine(line)
    if (!parsed) continue
    for (const phase of ['all', phaseAt(marks, parsed.at ?? 0) ?? 'before']) {
      const key = `${parsed.entry.action}\u0000${phase}`
      const group = groups.get(key) ?? { ms: [], sql: 0, auth: 0, storage: 0, errors: {} }
      group.ms.push(Number(parsed.entry.latencyMs) || 0)
      group.sql += Number(parsed.entry.sql) || 0
      group.auth += Number(parsed.entry.auth) || 0
      group.storage += Number(parsed.entry.storage) || 0
      if (parsed.entry.ok === false) countInto(group.errors, String(parsed.entry.error ?? parsed.entry.status))
      groups.set(key, group)
    }
  }
  return [...groups.entries()].map(([key, group]) => {
    const [action, phase] = key.split('\u0000')
    const calls = group.ms.length
    return {
      action,
      phase,
      calls,
      ...summarizeLatencies(group.ms),
      sqlPerRequest: group.sql / calls,
      authPerRequest: group.auth / calls,
      storagePerRequest: group.storage / calls,
      errorCodes: group.errors,
    }
  }).sort((a, b) => a.action.localeCompare(b.action) || a.phase.localeCompare(b.phase))
}

// What the Edge runtime writes about its workers. A worker that used up its CPU budget is retired
// (soft limit: it finishes its requests and a new worker boots, with empty caches) or killed (hard
// limit, memory, wall clock: its requests fail). Locally a worker gets 1 s (soft) and 2 s (hard) of
// CPU, 256 MB and 400 s, the values the Supabase CLI sets.
const RUNTIME_LINES = {
  cpuSoftLimit: /cpu time soft limit reached/i,
  cpuHardLimit: /cpu time hard limit reached/i,
  memoryLimit: /memory limit reached/i,
  wallClockLimit: /wall clock duration reached/i,
  earlyTermination: /early termination has been triggered/i,
  workerErrors: /WORKER_LIMIT|WORKER_ERROR|BOOT_ERROR|worker error/,
}
const KILLED = ['cpuHardLimit', 'memoryLimit', 'wallClockLimit', 'workerErrors']

// Requests that never reached the function code, by cause. Both are local: production function logs
// have neither line (docs/multiplayer-room-load-test.md).
const LOST_REQUEST_LINES = {
  // A request queued for a worker that had just retired at the CPU soft limit. The CLI's main worker
  // replays it only when it has no body, and every multiplayer-room request has one.
  onRetiredWorker: /user worker failed to respond: .*already retired/,
  // A call of the function to Kong on a connection Kong had just closed to make room.
  gatewayConnectionLost: /error sending request .*(connection closed before message completed|Connection reset by peer)/,
}

export function summarizeLostRequestLines(lines) {
  const counts = Object.fromEntries(Object.keys(LOST_REQUEST_LINES).map((key) => [key, 0]))
  for (const line of lines) {
    for (const [key, pattern] of Object.entries(LOST_REQUEST_LINES)) {
      if (pattern.test(line)) counts[key] += 1
    }
  }
  return counts
}

/** `worker_connections` of Kong's nginx.conf; nginx's default (512) when the template sets none. */
export function kongWorkerConnections(nginxConf) {
  const events = /^events\s*\{([^}]*)\}/m.exec(nginxConf)
  const value = events ? /^\s*worker_connections\s+(\d+)\s*;/m.exec(events[1]) : null
  return value ? Number(value[1]) : 512
}

/** Times Kong ran out of connections and closed idle ones in the run. */
export function countKongConnectionReuse(lines) {
  return lines.filter((line) => line.includes('worker_connections are not enough')).length
}

export function summarizeRuntimeLines(lines) {
  const counts = Object.fromEntries(Object.keys(RUNTIME_LINES).map((key) => [key, 0]))
  const isolates = new Set()
  for (const line of lines) {
    for (const [key, pattern] of Object.entries(RUNTIME_LINES)) {
      if (pattern.test(line)) counts[key] += 1
    }
    const isolate = /isolate: ([0-9a-f-]{36})/.exec(line)
    if (isolate) isolates.add(isolate[1])
  }
  return { ...counts, isolatesNamed: isolates.size, killed: KILLED.reduce((sum, key) => sum + counts[key], 0) }
}

/** How long each room change took to reach every player, after the first one saw it. */
export function summarizeTransitions(seenEvents, clients) {
  const byKey = new Map()
  for (const event of seenEvents) {
    // Players reach the lobby when they arrive: that is the join window, not a room change.
    if (event.key === 'lobby:0') continue
    const list = byKey.get(event.key) ?? []
    list.push(event.at)
    byKey.set(event.key, list)
  }
  return [...byKey.entries()].map(([key, times]) => {
    const first = Math.min(...times)
    const lags = times.map((at) => at - first).sort((a, b) => a - b)
    return { key, firstAt: first, reached: times.length, missing: clients - times.length, p50: percentile(lags, 50), p95: percentile(lags, 95), max: lags.at(-1) }
  }).sort((a, b) => a.firstAt - b.firstAt)
}

/**
 * The pass rule of the card: the room ends, no unexpected error, p95 of every action under 1 s.
 * On staging `runtime` is null (no Edge log), so worker kills cannot fail the run there: the
 * reports print that row as not measured.
 */
export function verdict(result) {
  const reasons = []
  if (!result.outcome.finished) reasons.push(`room ended as "${result.outcome.finalStatus}", not finished`)
  if (result.outcome.joined < result.config.clients) reasons.push(`${result.config.clients - result.outcome.joined} players never got a seat`)
  const rows = result.client.filter((row) => row.phase === 'all')
  const unexpected = rows.reduce((sum, row) => sum + row.unexpectedErrors, 0)
  if (unexpected > 0) reasons.push(`${unexpected} failed requests`)
  if (result.reconnects) {
    const { planned, cut } = result.reconnects.drop
    const summary = result.reconnects.rows.find((row) => row.cause === DRIVER_CUT_CAUSE)
    const recorded = summary?.count ?? 0
    const recovered = summary?.recovered ?? 0
    if (cut !== planned) reasons.push(`${cut} of ${planned} planned socket cuts were performed`)
    if (recorded !== cut) reasons.push(`${recorded} of ${cut} performed socket cuts closed before the run ended`)
    if (recovered !== recorded) reasons.push(`${recovered} of ${recorded} closed sockets resubscribed before the run ended`)
  }
  if (result.runtime?.killed > 0) reasons.push(`${result.runtime.killed} worker kill or error lines in the Edge log`)
  const slow = rows.filter((row) => row.p95 > P95_TARGET_MS).map((row) => `${row.action} ${Math.round(row.p95)} ms`)
  if (slow.length) reasons.push(`p95 over ${P95_TARGET_MS} ms: ${slow.join(', ')}`)
  return { pass: reasons.length === 0, reasons }
}

export function ms(value) {
  return value == null ? '-' : String(Math.round(value))
}

export function kb(bytes) {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(bytes >= 102_400 ? 0 : 1)} kB` : `${bytes} B`
}

export function errorList(codes) {
  const entries = Object.entries(codes)
  return entries.length ? entries.map(([code, count]) => `${code} ×${count}`).join(', ') : '-'
}

export function formatResult(result) {
  const lines = []
  const check = verdict(result)
  const { config, outcome } = result
  lines.push(`## ${config.clients} players, ${config.competition}${config.label ? ` (${config.label})` : ''}`, '')
  lines.push(`Result: **${check.pass ? 'pass' : 'fail'}**${check.reasons.length ? ` (${check.reasons.join('; ')})` : ''}.`)
  if (result.target === 'staging') {
    const gaps = Object.entries(result.notMeasured ?? {})
    lines.push(`Target: the staging Supabase project.${gaps.length ? ` Not measured there: ${gaps.map(([key, why]) => `${key} (${why})`).join('; ')}.` : ''}`)
  }
  lines.push(`Room ${outcome.finalStatus} after round ${outcome.finalRound}; ${outcome.joined}/${config.clients} players seated; ${outcome.resultRows == null ? `result rows ${NOT_MEASURED}` : `${outcome.resultRows} result rows`}; ${Math.round(outcome.wallSeconds)} s in all.`)
  lines.push(`Phases: ${PHASES.map((phase) => `${phase} ${result.phaseSeconds[phase] == null ? '-' : `${Math.round(result.phaseSeconds[phase])} s`}`).join(', ')}.`)
  lines.push(`Load generator: ${result.generator.cpuCores.toFixed(2)} cores on average, event loop delay p99 ${ms(result.generator.loopDelayP99Ms)} ms, ${result.generator.rssMb} MB.`, '')

  lines.push('### Requests as the player sees them', '')
  lines.push('| Action | Calls | p50 ms | p95 ms | max ms | Mean size | Largest | Failed |', '|---|---|---|---|---|---|---|---|')
  for (const row of result.client.filter((item) => item.phase === 'all')) {
    lines.push(`| ${row.action} | ${row.calls} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.max)} | ${kb(row.meanBytes)} | ${kb(row.maxBytes)} | ${errorList(row.errorCodes)} |`)
  }
  lines.push('', '### p95 per phase (ms, player side; calls in brackets)', '')
  lines.push(`| Action | ${PHASES.join(' | ')} |`, `|---|${PHASES.map(() => '---').join('|')}|`)
  const actions = [...new Set(result.client.map((row) => row.action))]
  for (const action of actions) {
    const cells = PHASES.map((phase) => {
      const row = result.client.find((item) => item.action === action && item.phase === phase)
      return row ? `${ms(row.p95)} (${row.calls})` : '-'
    })
    lines.push(`| ${action} | ${cells.join(' | ')} |`)
  }

  lines.push('', '### Inside the function (`mp-request` log lines)', '')
  if (result.server == null) {
    lines.push(`Not measured: ${result.notMeasured?.edgeLogs ?? 'no Edge Function log lines in this run'}. Edge workers: ${NOT_MEASURED}.`)
  } else {
    lines.push('| Action | Calls | p50 ms | p95 ms | max ms | SQL/req | GoTrue/req | Failed |', '|---|---|---|---|---|---|---|---|')
    for (const row of result.server.filter((item) => item.phase === 'all')) {
      lines.push(`| ${row.action} | ${row.calls} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.max)} | ${row.sqlPerRequest.toFixed(2)} | ${row.authPerRequest.toFixed(2)} | ${errorList(row.errorCodes)} |`)
    }
    const runtime = result.runtime
    lines.push('', `Edge workers: ${runtime.cpuSoftLimit} retired at the CPU soft limit, ${runtime.earlyTermination} ended early, ${runtime.cpuHardLimit} killed at the CPU hard limit, ${runtime.memoryLimit} at the memory limit, ${runtime.wallClockLimit} at the wall clock limit, ${runtime.workerErrors} worker error lines. \`[multiplayer-room]\` error lines: ${result.errorLogLines}.`)
  }
  if (result.lostRequests) {
    const kong = result.kong ?? {}
    lines.push('', `Requests lost by the local stack: ${result.lostRequests.onRetiredWorker} sent to a worker that had just retired (\`WorkerAlreadyRetired\`), ${result.lostRequests.gatewayConnectionLost} function calls to Kong on a connection Kong had closed. Kong: ${kong.workerConnections ?? '?'} connections, ${kong.connectionsReused ?? '?'} \"worker_connections are not enough\" warnings.`)
  }

  lines.push('', '### CPU (seconds of CPU, average cores and the busiest 5 s)', '')
  if (result.cpu == null) {
    lines.push(`Not measured: ${result.notMeasured?.cpu ?? 'no container CPU in this run'}. Edge runtime CPU per request: ${NOT_MEASURED}.`)
  } else {
    lines.push(`| Container | ${PHASES.map((phase) => `${phase}`).join(' | ')} | Whole run | Peak cores |`, `|---|${PHASES.map(() => '---').join('|')}|---|---|`)
    for (const service of SERVICES) {
      const cpu = result.cpu[service]
      if (!cpu) continue
      const cells = PHASES.map((phase) => cpu.phases[phase] ? `${cpu.phases[phase].seconds.toFixed(1)} s (${cpu.phases[phase].cores.toFixed(2)})` : '-')
      lines.push(`| ${service} | ${cells.join(' | ')} | ${cpu.seconds.toFixed(1)} s (${cpu.cores.toFixed(2)}) | ${cpu.peakCores.toFixed(2)} |`)
    }
    lines.push('', `Edge runtime CPU per request: ${result.edgeCpuMsPerRequest == null ? '-' : `${result.edgeCpuMsPerRequest.toFixed(1)} ms`} (container CPU divided by the requests the function logged).`)
  }

  lines.push('', '### Realtime', '')
  lines.push('| Phase | Sent by the database | per s | Delivered to players | per s | Busiest second (delivered) |', '|---|---|---|---|---|---|')
  for (const phase of PHASES) {
    const row = result.realtime.phases[phase]
    if (!row) continue
    const sent = row.sent == null ? `${NOT_MEASURED} | -` : `${row.sent} | ${row.sentPerSecond.toFixed(2)}`
    lines.push(`| ${phase} | ${sent} | ${row.delivered} | ${row.deliveredPerSecond.toFixed(1)} | ${row.peakDelivered} |`)
  }
  lines.push('', `Sent by event: ${result.realtime.sentByEvent == null ? NOT_MEASURED : errorList(result.realtime.sentByEvent)}. Players without a Realtime channel at the end: ${result.realtime.disconnectedAtEnd}.`)

  if (result.reconnects?.drop.planned) {
    const { planned, cut } = result.reconnects.drop
    const row = result.reconnects.rows[0]
    lines.push('', '### Realtime recovery after a socket cut', '')
    lines.push(`${cut}/${planned} planned cuts performed ${config.dropAfterS} s into "${config.dropAt}". ${row?.count ?? 0} sockets closed and ${row?.recovered ?? 0} room channels resubscribed before the run ended.`)
    lines.push(`Close to room channel resubscription: p50 ${ms(row?.p50)} ms, p95 ${ms(row?.p95)} ms, max ${ms(row?.max)} ms. HTTP polling stays available during the cut.`)
  }

  lines.push('', '### How long a room change takes to reach every player (ms after the first player)', '')
  lines.push('| Change | Players reached | p50 | p95 | max |', '|---|---|---|---|---|')
  for (const row of result.transitions) {
    lines.push(`| ${row.key} | ${row.reached}${row.missing > 0 ? ` (${row.missing} went straight to the next)` : ''} | ${ms(row.p50)} | ${ms(row.p95)} | ${ms(row.max)} |`)
  }

  lines.push('', '### Most expensive statements (pg_stat_statements, whole run)', '')
  if (result.statements == null) {
    lines.push(`Not measured: ${result.notMeasured?.statements ?? 'no statements in this run'}.`)
  } else {
    lines.push('| # | Role | Calls | Total ms | Mean ms | Rows | Statement |', '|---|---|---|---|---|---|---|')
    result.statements.slice(0, 12).forEach((row, index) => {
      const query = row.query.replace(/\s+/g, ' ').trim()
      const short = query.length > 150 ? `${query.slice(0, 147)}...` : query
      lines.push(`| ${index + 1} | ${row.rolname} | ${row.calls} | ${Math.round(row.total_exec_time)} | ${Number(row.mean_exec_time).toFixed(2)} | ${row.rows} | \`${short.replace(/\|/g, '\\|').replace(/`/g, "'")}\` |`)
    })
  }

  const screenErrors = Object.entries(result.screenErrors)
  lines.push('', `What the players' screens got as errors: ${screenErrors.length ? screenErrors.map(([key, count]) => `${key} ×${count}`).join(', ') : 'none'}.`)
  return lines.join('\n')
}

export function formatComparison(results) {
  const lines = ['## Comparison', '']
  const head = results.map((result) => `${result.config.clients}${result.config.label ? ` ${result.config.label}` : ''}`)
  lines.push(`| | ${head.join(' | ')} |`, `|---|${head.map(() => '---').join('|')}|`)
  const row = (title, cell) => lines.push(`| ${title} | ${results.map(cell).join(' | ')} |`)
  row('Result', (result) => verdict(result).pass ? 'pass' : 'fail')
  row('Room ended', (result) => `${result.outcome.finalStatus}, round ${result.outcome.finalRound}`)
  row('Requests', (result) => result.client.filter((item) => item.phase === 'all').reduce((sum, item) => sum + item.calls, 0))
  row('Failed requests', (result) => result.client.filter((item) => item.phase === 'all').reduce((sum, item) => sum + item.unexpectedErrors, 0))
  row('Workers retired at the CPU soft limit', (result) => result.runtime == null ? NOT_MEASURED : result.runtime.cpuSoftLimit)
  row('Workers killed or failed', (result) => result.runtime == null ? NOT_MEASURED : result.runtime.killed)
  const actions = [...new Set(results.flatMap((result) => result.client.map((item) => item.action)))].sort()
  for (const action of actions) {
    row(`${action} p95 ms (calls)`, (result) => {
      const item = result.client.find((entry) => entry.action === action && entry.phase === 'all')
      return item ? `${ms(item.p95)} (${item.calls})` : '-'
    })
  }
  row('Edge CPU s (peak cores)', (result) => result.cpu == null ? NOT_MEASURED : result.cpu.edge_runtime ? `${result.cpu.edge_runtime.seconds.toFixed(0)} (${result.cpu.edge_runtime.peakCores.toFixed(2)})` : '-')
  row('Database CPU s (peak cores)', (result) => result.cpu == null ? NOT_MEASURED : result.cpu.db ? `${result.cpu.db.seconds.toFixed(0)} (${result.cpu.db.peakCores.toFixed(2)})` : '-')
  row('Edge CPU ms per request', (result) => result.cpu == null ? NOT_MEASURED : result.edgeCpuMsPerRequest == null ? '-' : result.edgeCpuMsPerRequest.toFixed(1))
  row('Broadcasts delivered', (result) => PHASES.reduce((sum, phase) => sum + (result.realtime.phases[phase]?.delivered ?? 0), 0))
  row('Slowest room change, max ms', (result) => ms(Math.max(0, ...result.transitions.map((item) => item.max ?? 0))))
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------
// Everything below talks to the target: the local stack, or staging through legacyTarget.

export function option(args, name, fallback) {
  const index = args.indexOf(name)
  if (index < 0) return fallback
  const value = args[index + 1]
  if (value === undefined) throw new Error(`${name} needs a value`)
  return value
}

export function sleep(msDelay) {
  return new Promise((done) => setTimeout(done, msDelay))
}

function poolGroup(competition) {
  // multiplayerReplayPoolGroup of supabase/functions/multiplayer-room/index.ts.
  if (competition === 'worldcup') return 'multi-selecoes'
  if (competition === 'worldcup2026') return 'multi-wc2026'
  return `multi-${competition}`
}

// `entry` is a file of room-load/: this tool's own player, or the one of room-load-do.mjs, which
// also adds values to the bundle's `import.meta.env`.
export async function buildSimBundle(outDir, entry = 'sim-client.ts', env = {}) {
  // Use the same SSR bundling mode as the replay-pool exporter to resolve the catalog's Vite globs.
  const { build } = await import('vite')
  const filename = entry.replace(/\.ts$/, '.mjs')
  await build({
    root: resolve(import.meta.dirname, '../..'),
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: 'error',
    define: {
      ...Object.fromEntries(Object.entries(env).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])),
      __BUILD_SHA__: JSON.stringify('load-test'),
    },
    resolve: {
      alias: [{ find: /.*\/lib\/supabase$/, replacement: join(import.meta.dirname, 'room-load', 'supabase-shim.ts') }],
    },
    ssr: { noExternal: true },
    build: {
      ssr: join(import.meta.dirname, 'room-load', entry),
      outDir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      rollupOptions: { output: { entryFileNames: filename, codeSplitting: false } },
    },
  })
  return join(outDir, filename)
}

export async function api(env, path, { method = 'GET', body, headers = {}, fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`${env.API_URL}${path}`, {
    method,
    redirect: 'error',
    headers: {
      apikey: env.SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SERVICE_ROLE_KEY}`,
      ...(body === undefined || typeof body === 'string' ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body),
  })
  const text = await response.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { ok: response.ok, status: response.status, data }
}

async function sql(container, statement, { notices = false } = {}) {
  const { stdout, stderr } = await run('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', statement], { maxBuffer: 64 * 1024 * 1024 })
  return notices ? (/ms=(\d+)/.exec(stderr)?.[1] ?? '') : stdout.trim()
}

/**
 * Clears pg_stat_statements where the measurement starts. A local stack that refuses ends the run,
 * as it always did; staging may refuse, and its statements are then not measured (false).
 */
export function resetStatements(probe) {
  return probe.sql('select extensions.pg_stat_statements_reset()').then(() => true, (error) => {
    if (probe.local) throw error
    return false
  })
}

/**
 * What the run reads beside the API on a local stack: the Docker containers of `supabase start`.
 * `runImpl` is execFile (a double in the tests).
 * @param {string} projectId
 * @param {(file: string, args: string[], options?: object) => Promise<{ stdout: string, stderr: string }>} [runImpl]
 */
export function localProbe(projectId, runImpl = run) {
  const containers = Object.fromEntries(SERVICES.map((service) => [service, `supabase_${service}_${projectId}`]))
  const logs = (args) => runImpl('docker', args, { maxBuffer: 512 * 1024 * 1024 })
  return {
    local: true,
    ready: () => runImpl('docker', ['inspect', '--format', '{{.State.Running}}', containers.db, containers.edge_runtime]),
    kongConf: () => runImpl('docker', ['exec', containers.kong, 'cat', '/usr/local/kong/nginx.conf']).then((out) => out.stdout, () => null),
    async cpuSample(service) {
      try {
        const { stdout } = await runImpl('docker', ['exec', containers[service], 'cat', '/sys/fs/cgroup/cpu.stat'])
        const usage = /usage_usec (\d+)/.exec(stdout)
        return usage ? Number(usage[1]) / 1e6 : null
      } catch {
        return null
      }
    },
    async edgeLogs(sinceIso) {
      const { stdout, stderr } = await logs(['logs', '-t', '--since', sinceIso, containers.edge_runtime])
      return `${stdout}\n${stderr}`.split('\n')
    },
    kongLogs: (sinceIso) => logs(['logs', '--since', sinceIso, containers.kong]).then((out) => `${out.stdout}\n${out.stderr}`.split('\n'), () => null),
    async sql(statement) {
      const { stdout } = await runImpl('docker', ['exec', '-i', containers.db, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', statement], { maxBuffer: 64 * 1024 * 1024 })
      return stdout.trim()
    },
    end: async () => {},
  }
}

// What staging cannot show this driver: it has no Docker container to read.
export const STAGING_NOT_MEASURED = {
  edgeLogs: 'the Edge Function log lines (`mp-request`, worker limits) are read from the local Docker container',
  cpu: 'container CPU is read from the cgroups of the local Docker containers',
  kong: 'Kong and its connections exist only in the local stack',
}

/** The staging side: SQL over `database` (openStagingSql) and nothing else. Never Docker. */
export function stagingProbe(database) {
  return {
    local: false,
    ready: async () => {},
    kongConf: async () => null,
    cpuSample: null,
    edgeLogs: null,
    kongLogs: null,
    sql: (statement) => database.query(statement),
    end: () => database.end(),
  }
}

const STATEMENTS_SQL = `select coalesce(json_agg(t), '[]') from (select r.rolname, s.calls, s.total_exec_time, s.mean_exec_time, s.rows, left(s.query, 400) as query from extensions.pg_stat_statements s join pg_roles r on r.oid = s.userid where s.dbid = (select oid from pg_database where datname = current_database()) order by s.total_exec_time desc limit 25) t`

/**
 * The server side of a run, after the players stopped. On a local stack, what it always read; on
 * staging, the SQL reads only, and every other figure is null with its reason in `notMeasured`.
 * @param {any} probe
 * @param {{ startedIso: string, marks: { phase: string, at: number }[], stoppedAt: number, cpuSamples: object[], roomId: string | null, kongConnections?: number | null, statementsReset?: boolean }} run
 */
export async function collectServerSide(probe, { startedIso, marks, stoppedAt, cpuSamples, roomId, kongConnections = null, statementsReset = true }) {
  const notMeasured = {}
  // A local read that fails ends the run, as before. A staging read that fails is not measured.
  const measure = async (key, read) => {
    if (probe.local) return read()
    try {
      return await read()
    } catch (error) {
      notMeasured[key] = error instanceof StagingSqlError ? error.message : 'staging SQL failed'
      return null
    }
  }
  const side = { logLines: null, server: null, runtime: null, lostRequests: null, kong: null, errorLogLines: null, cpu: null }
  if (probe.local) {
    side.logLines = await probe.edgeLogs(startedIso)
    side.server = summarizeServerLogs(side.logLines, marks)
    side.runtime = summarizeRuntimeLines(side.logLines)
    side.lostRequests = summarizeLostRequestLines(side.logLines)
    const kongLog = await probe.kongLogs(startedIso)
    side.kong = { workerConnections: kongConnections, connectionsReused: kongLog ? countKongConnectionReuse(kongLog) : null }
    side.errorLogLines = side.logLines.filter((line) => line.includes('[multiplayer-room]')).length
  } else {
    Object.assign(notMeasured, STAGING_NOT_MEASURED)
  }
  let statements = null
  if (statementsReset) statements = await measure('statements', async () => JSON.parse(await probe.sql(STATEMENTS_SQL)))
  else notMeasured.statements = 'pg_stat_statements could not be reset at the start, so its totals are not this run\'s'
  const sentRows = await measure('realtimeSent', async () => JSON.parse(await probe.sql(`select coalesce(json_agg(t), '[]') from (select floor(extract(epoch from inserted_at))::bigint as second, event, count(*)::int as sent from realtime.messages where inserted_at >= '${startedIso}'::timestamptz group by 1, 2) t`)))
  const resultRows = roomId ? await measure('resultRows', async () => Number(await probe.sql(`select count(*) from public.multiplayer_results where room_id = '${roomId}'`))) : 0
  if (probe.local) side.cpu = summarizeCpu(cpuSamples, marks, stoppedAt)
  const serverCalls = side.server ? side.server.filter((row) => row.phase === 'all').reduce((sum, row) => sum + row.calls, 0) : 0
  return {
    ...side,
    edgeCpuMsPerRequest: side.cpu?.edge_runtime && serverCalls ? side.cpu.edge_runtime.seconds * 1000 / serverCalls : null,
    statements,
    sentRows,
    resultRows,
    notMeasured,
  }
}

function summarizeCpu(samples, marks, endAt) {
  const out = {}
  for (const service of SERVICES) {
    const series = samples.filter((sample) => sample[service] != null)
    if (series.length < 2) continue
    const total = series.at(-1)[service] - series[0][service]
    const wall = (series.at(-1).at - series[0].at) / 1000
    let peak = 0
    for (let i = 1; i < series.length; i++) {
      const cores = (series[i][service] - series[i - 1][service]) / ((series[i].at - series[i - 1].at) / 1000)
      peak = Math.max(peak, cores)
    }
    const phases = {}
    marks.forEach((mark, index) => {
      const until = marks[index + 1]?.at ?? endAt
      const inside = series.filter((sample) => sample.at >= mark.at - SAMPLE_MS / 2 && sample.at <= until + SAMPLE_MS / 2)
      if (inside.length < 2) return
      const seconds = inside.at(-1)[service] - inside[0][service]
      phases[mark.phase] = { seconds, cores: seconds / ((inside.at(-1).at - inside[0].at) / 1000) }
    })
    out[service] = { seconds: total, cores: total / wall, peakCores: peak, phases }
  }
  return out
}

async function runLoad(args) {
  const envFile = option(args, '--env-file')
  const projectId = option(args, '--project-id')
  const poolsDir = option(args, '--pools-dir')
  const targetName = option(args, '--target', 'local')
  const stagingRef = option(args, '--staging-ref')
  const dbUrlFile = option(args, '--db-url-file')
  // Every check of the target comes before the first request, the first Docker call and the bundle.
  if (targetName !== 'local' && targetName !== 'staging') throw new Error('--target is local or staging')
  if (targetName === 'staging') {
    assertStagingRef(stagingRef)
    if (!envFile || !dbUrlFile || !poolsDir) throw new Error('run --target staging needs --staging-ref, --env-file, --db-url-file and --pools-dir')
    const problem = secretFileProblem(statSync(envFile), 'the env file')
    if (problem) throw new Error(problem)
  } else {
    if (stagingRef != null) throw new Error('--staging-ref needs --target staging')
    if (dbUrlFile != null) throw new Error('--db-url-file needs --target staging')
    if (!envFile || !projectId || !poolsDir) throw new Error('run needs --env-file, --project-id and --pools-dir')
  }
  const env = parseEnvFile(readFileSync(envFile, 'utf8'))
  const target = legacyTarget({ apiUrl: env.API_URL ?? '', target: targetName, stagingRef })
  env.API_URL = target.apiUrl
  if (!env.ANON_KEY || !env.SERVICE_ROLE_KEY) throw new Error('the env file needs ANON_KEY and SERVICE_ROLE_KEY')
  const probe = target.kind === 'staging' ? stagingProbe(await openStagingSql(dbUrlFile, target.ref)) : localProbe(projectId)

  const config = {
    clients: Number(option(args, '--clients', '48')),
    competition: option(args, '--competition', 'worldcup2026'),
    label: option(args, '--label', ''),
    entry: option(args, '--entry', 'join_room'),
    joinWindowS: Number(option(args, '--join-window-s', '60')),
    lobbyDwellS: Number(option(args, '--lobby-dwell-s', '30')),
    afkShare: Number(option(args, '--afk-share', '0.1')),
    autoReadyShare: Number(option(args, '--auto-ready-share', '0.3')),
    chatMeanS: Number(option(args, '--chat-mean-s', '600')),
    lingerS: Number(option(args, '--linger-s', '20')),
    maxMinutes: Number(option(args, '--max-minutes', '25')),
    seed: Number(option(args, '--seed', '1')),
    dropShare: Number(option(args, '--drop-share', '0')),
    dropAt: option(args, '--drop-at', 'matches'),
    dropAfterS: Number(option(args, '--drop-after-s', '5')),
  }
  if (!Number.isInteger(config.clients) || config.clients < 2) throw new Error('--clients needs an integer of 2 or more')
  if (!Number.isFinite(config.dropShare) || config.dropShare < 0 || config.dropShare > 1) throw new Error('--drop-share must be between 0 and 1')
  if (!PHASES.slice(0, -1).includes(config.dropAt)) throw new Error('--drop-at is lobby, draft or matches')
  if (!Number.isFinite(config.dropAfterS) || config.dropAfterS < 0) throw new Error('--drop-after-s must be nonnegative')
  const outDir = resolve(option(args, '--out', join(process.env.TMPDIR ?? '.', 'mp-room-load')))
  mkdirSync(outDir, { recursive: true })
  await probe.ready()

  const log = (message) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${message}`)
  if (target.kind === 'staging') log('target: the staging Supabase project (container CPU, Edge logs and Kong are not measured there)')
  const kongConf = await probe.kongConf()
  const kongConnections = kongConf == null ? null : kongWorkerConnections(kongConf)
  if (kongConnections != null && kongConnections < 2048) {
    log(`Kong allows ${kongConnections} connections: with many players it closes idle ones and function calls fail (setup step 5 of this file)`)
  }
  log(`bundling the simulated player`)
  const bundle = await buildSimBundle(outDir)
  const sim = await import(pathToFileURL(bundle).href)

  // Replay pool of the room, in the local Storage.
  const group = poolGroup(config.competition)
  const poolPath = join(poolsDir, `v${sim.ENGINE_VERSION}`, `${group}.json`)
  if (!existsSync(poolPath)) throw new Error(`replay pool not found: ${poolPath}`)
  const poolText = readFileSync(poolPath, 'utf8')
  await api(env, '/storage/v1/bucket', { method: 'POST', body: { id: 'replay-pools', name: 'replay-pools', public: false } })
  const uploaded = await api(env, `/storage/v1/object/replay-pools/v${sim.ENGINE_VERSION}/${group}.json`, {
    method: 'POST', body: poolText, headers: { 'Content-Type': 'application/json', 'x-upsert': 'true' },
  })
  if (!uploaded.ok) throw new Error(`replay pool upload failed: ${uploaded.status}`)
  const { league, mode } = sim.multiplayerCompetitionConfig(config.competition)
  const pool = JSON.parse(poolText).pools[`${league}:${mode === 'copadobrasil' || mode === 'facup' ? 'cup' : 'base'}`]
  if (!Array.isArray(pool)) throw new Error('the replay pool has no part for this room')

  // Accounts, new for every run: old seats and daily attempts never get in the way.
  const runId = `${Date.now().toString(36)}`
  const password = `load-${crypto.randomUUID()}`
  log(`creating ${config.clients} accounts`)
  const users = []
  for (let start = 0; start < config.clients; start += 8) {
    const batch = Array.from({ length: Math.min(8, config.clients - start) }, (_, offset) => start + offset)
    users.push(...await Promise.all(batch.map(async (index) => {
      const email = `mpload-${runId}-${index}@load.test`
      const created = await api(env, '/auth/v1/admin/users', { method: 'POST', body: { email, password, email_confirm: true } })
      if (!created.ok) throw new Error(`account ${index} failed: ${created.status}`)
      return { email, id: created.data.id }
    })))
  }

  // The daily room. The seeded row has what create_room writes for an Arena room.
  let roomCode = null
  let creatorSeat = null
  if (config.entry === 'join_room') {
    let challenge = null
    for (let day = 0; day < 16 && !challenge; day++) {
      const candidate = sim.multiplayerDailyChallengeForDate(new Date(Date.now() + day * 86_400_000).toISOString().slice(0, 10))
      if (candidate.competition === config.competition) challenge = candidate
    }
    if (!challenge) throw new Error(`${config.competition} is not an Arena competition`)
    roomCode = Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('')
    const inserted = await api(env, '/rest/v1/multiplayer_rooms', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: {
        code: roomCode,
        visibility: 'public',
        competition: challenge.competition,
        league,
        mode,
        capacity: challenge.capacity,
        seed: Math.floor(Math.random() * 0x7fffffff),
        engine_version: sim.ENGINE_VERSION,
        settings: {
          dailyChallenge: challenge,
          formationId: challenge.formationId,
          ...(challenge.stars ? { stars: true } : {}),
          ...(challenge.playStyle !== 'balanced' ? { playStyle: challenge.playStyle } : {}),
          roundSpeed: 'fast',
        },
        creator_auth_user_id: users[0].id,
      },
    })
    if (!inserted.ok) throw new Error(`room insert failed: ${inserted.status} ${JSON.stringify(inserted.data).slice(0, 200)}`)
    // create_room seats the creator and makes that seat the host in the same request. An empty
    // room would be closed by the first request that reads it.
    const playerToken = crypto.randomUUID()
    const claimed = await api(env, '/rest/v1/rpc/claim_multiplayer_room_seat', {
      method: 'POST',
      body: {
        p_room_id: inserted.data[0].id,
        p_auth_user_id: users[0].id,
        p_display_name: 'Load Test',
        p_formation_id: challenge.formationId,
        p_guest_token_hash: createHash('sha256').update(playerToken).digest('hex'),
        p_is_member: false,
        p_is_admin: false,
        p_now: new Date().toISOString(),
      },
    })
    const creator = Array.isArray(claimed.data) ? claimed.data[0] : claimed.data
    if (!claimed.ok || !creator?.id) throw new Error(`creator seat failed: ${claimed.status}`)
    await api(env, `/rest/v1/multiplayer_rooms?code=eq.${roomCode}`, { method: 'PATCH', body: { host_player_id: creator.id } })
    creatorSeat = { playerId: creator.id, playerToken }
    log(`room ${roomCode}: ${challenge.competition}, ${challenge.capacity} seats, formation ${challenge.formationId}${challenge.stars ? ', stars' : ''}`)
  }

  // The first request after a deploy boots the function (about 5 s here). That is not load, so it
  // happens before the measurement.
  await fetch(`${env.API_URL}/functions/v1/multiplayer-room`, {
    method: 'POST',
    redirect: 'error',
    headers: { apikey: env.ANON_KEY, Authorization: `Bearer ${env.ANON_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'list_public' }),
  }).then((response) => response.arrayBuffer())

  // Measurement starts here. Staging may refuse the reset: its statements are then not measured.
  const statementsReset = await resetStatements(probe)
  const startedAt = Date.now()
  const startedIso = new Date(startedAt).toISOString()
  const requests = []
  const seenEvents = []
  const screenErrors = {}
  const deliveredPerSecond = new Map()
  let joined = 0
  const record = (event) => {
    if (event.type === 'request') requests.push(event)
    else if (event.type === 'seen') seenEvents.push(event)
    else if (event.type === 'screen-error') countInto(screenErrors, `${event.action}: ${event.error}`)
    else if (event.type === 'broadcast') deliveredPerSecond.set(Math.floor(event.at / 1000), (deliveredPerSecond.get(Math.floor(event.at / 1000)) ?? 0) + 1)
    else if (event.type === 'joined') joined += 1
  }

  const cpuSamples = []
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      const sample = { at: Date.now() }
      if (probe.cpuSample) await Promise.all(SERVICES.map(async (service) => { sample[service] = await probe.cpuSample(service) }))
      cpuSamples.push(sample)
      await sleep(SAMPLE_MS)
    }
  })()
  const loopDelay = monitorEventLoopDelay({ resolution: 20 })
  loopDelay.enable()
  const cpuBefore = process.cpuUsage()

  const marks = [{ phase: 'lobby', at: startedAt }]
  const mark = (phase) => {
    if (marks.some((item) => item.phase === phase)) return
    marks.push({ phase, at: Date.now() })
    log(`phase ${phase}`)
  }
  let room = null
  const readRoom = async () => {
    if (!roomCode) return null
    const res = await api(env, `/rest/v1/multiplayer_rooms?code=eq.${roomCode}&select=id,status,current_round,updated_at,settings`)
    return res.ok && Array.isArray(res.data) ? res.data[0] ?? null : null
  }

  // Players arrive over the join window, in a random order of gaps.
  const randomGap = sim.mulberry32(config.seed)
  const scenario = config.dropShare > 0
    ? playerPlan({ ...config, rooms: 1 }, config.joinWindowS, sim.mulberry32)
    : Array.from({ length: config.clients }, (_, index) => index === 0 ? 0 : randomGap() * config.joinWindowS * 1000)
      .sort((a, b) => a - b).map((offsetMs, index) => ({ index, offsetMs }))
  const selected = scenario.filter((player) => player.cut)
  const RealtimeSocket = selected.length ? require('ws') : null
  const recoveries = new Map(selected.map(({ index }) => [index, trackRealtimeRecovery(RealtimeSocket, env.API_URL, Date.now, { target: targetName, stagingRef })]))
  const clients = []
  const starts = scenario.map(async ({ index, offsetMs, autoReady, afkInDraft }) => {
    await sleep(offsetMs)
    const recovery = recoveries.get(index)
    const module = await import(`${pathToFileURL(bundle).href}?player=${index}`)
    const client = module.createSimClient({
      index,
      supabaseUrl: env.API_URL,
      anonKey: env.ANON_KEY,
      email: users[index].email,
      password,
      roomCode,
      savedSeat: index === 0 ? creatorSeat : null,
      entry: config.entry,
      pool,
      seed: config.seed,
      record,
      realtimeTransport: recovery?.Transport,
      onRealtimeStatus: recovery?.onRealtimeStatus,
      behaviour: {
        autoReady: autoReady ?? randomGap() < config.autoReadyShare,
        afkInDraft: afkInDraft ?? randomGap() < config.afkShare,
        pickDelayMs: [4_000, 12_000],
        rerollChance: 0.12,
        readyClickDelayMs: [1_000, 25_000],
        chatMeanMs: config.chatMeanS * 1000,
        weekendStatusEveryMs: 120_000,
      },
    })
    clients.push(client)
    try {
      await client.start()
    } catch (error) {
      countInto(screenErrors, `enter: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  let dropAttempted = false
  let lobbyMovedAt = null
  let everyoneInAt = null
  let finishedAt = null
  const deadline = startedAt + config.maxMinutes * 60_000
  while (Date.now() < deadline) {
    await sleep(1000)
    room = await readRoom() ?? room
    if (!room) continue
    if (room.status === 'drafting') mark('draft')
    else if (room.status === 'ready' || room.status === 'live') {
      mark('draft')
      mark('matches')
    } else if (room.status === 'finished') {
      mark('draft')
      mark('matches')
      mark('end')
      finishedAt ??= Date.now()
      if (Date.now() - finishedAt >= config.lingerS * 1000) break
    }
    const now = Date.now()
    const currentPhase = marks.at(-1)
    if (recoveries.size && !dropAttempted && now < deadline
        && currentPhase.phase === config.dropAt && now >= currentPhase.at + config.dropAfterS * 1000) {
      dropAttempted = true
      const cut = [...recoveries.values()].filter((recovery) => recovery.drop()).length
      log(`reconnect scenario: ${cut} of ${recoveries.size} planned Realtime sockets cut`)
    }
    if (room.status === 'lobby' && joined >= config.clients) {
      everyoneInAt ??= Date.now()
      // A room that will not fill: skip the rest of the 5-minute lobby timer, which is idle time.
      if (!lobbyMovedAt && Date.now() - everyoneInAt >= config.lobbyDwellS * 1000 && room.settings?.lobbyReadyAt) {
        lobbyMovedAt = Date.now()
        const lobbyReadyAt = new Date(Date.now() - sim.MULTIPLAYER_TIMING.lobbyTimeoutMs - 1000).toISOString()
        await api(env, `/rest/v1/multiplayer_rooms?code=eq.${roomCode}&status=eq.lobby`, { method: 'PATCH', body: { settings: { ...room.settings, lobbyReadyAt } } })
        log('lobby timer moved to its end')
      }
    }
  }
  const endedAt = Date.now()
  log(`stopping (${room?.status ?? 'no room'})`)
  await Promise.all(clients.map((client) => client.stop({ leave: room?.status === 'finished' })))
  await Promise.race([Promise.all(starts), sleep(5_000)])
  const stoppedAt = Date.now()
  sampling = false
  await sampler
  loopDelay.disable()
  const cpuAfter = process.cpuUsage(cpuBefore)

  // Server side of the story.
  const side = await collectServerSide(probe, { startedIso, marks, stoppedAt, cpuSamples, roomId: room?.id ?? null, kongConnections, statementsReset })
  await probe.end()
  const { logLines, sentRows } = side

  const phaseSeconds = {}
  const realtimePhases = {}
  marks.forEach((item, index) => {
    const until = marks[index + 1]?.at ?? stoppedAt
    const seconds = (until - item.at) / 1000
    phaseSeconds[item.phase] = seconds
    const sent = sentRows == null ? null : sentRows.filter((row) => row.second * 1000 >= item.at - 999 && row.second * 1000 < until).reduce((sum, row) => sum + row.sent, 0)
    let delivered = 0
    let peakDelivered = 0
    for (const [second, count] of deliveredPerSecond) {
      if (second * 1000 < item.at - 999 || second * 1000 >= until) continue
      delivered += count
      peakDelivered = Math.max(peakDelivered, count)
    }
    const perSecond = (count) => seconds > 0 ? count / seconds : 0
    realtimePhases[item.phase] = { sent, sentPerSecond: sent == null ? null : perSecond(sent), delivered, deliveredPerSecond: perSecond(delivered), peakDelivered }
  })
  const sentByEvent = sentRows == null ? null : {}
  for (const row of sentRows ?? []) sentByEvent[row.event] = (sentByEvent[row.event] ?? 0) + row.sent
  const result = {
    config,
    startedAt: startedIso,
    outcome: {
      finished: room?.status === 'finished',
      finalStatus: room?.status ?? 'no room',
      finalRound: room?.current_round ?? 0,
      joined,
      resultRows: side.resultRows,
      wallSeconds: (endedAt - startedAt) / 1000,
    },
    phaseSeconds,
    marks,
    generator: {
      cpuCores: (cpuAfter.user + cpuAfter.system) / 1000 / (stoppedAt - startedAt),
      loopDelayP99Ms: loopDelay.percentile(99) / 1e6,
      rssMb: Math.round(process.memoryUsage().rss / 1048576),
    },
    client: summarizeRequests(requests, marks),
    server: side.server,
    runtime: side.runtime,
    lostRequests: side.lostRequests,
    kong: side.kong,
    errorLogLines: side.errorLogLines,
    cpu: side.cpu,
    edgeCpuMsPerRequest: side.edgeCpuMsPerRequest,
    realtime: {
      phases: realtimePhases,
      sentByEvent,
      disconnectedAtEnd: clients.filter((client) => !client.state().realtime).length,
    },
    ...(recoveries.size ? {
      reconnects: summarizeRealtimeRecoveries(recoveries.size, [...recoveries.values()].map((recovery) => recovery.measurement), Math.min(endedAt, deadline)),
    } : {}),
    transitions: summarizeTransitions(seenEvents, config.clients),
    statements: side.statements,
    screenErrors,
    timeline: cpuSamples.map((sample, index) => {
      const previous = cpuSamples[index - 1]
      const inWindow = requests.filter((request) => request.at > (previous?.at ?? startedAt) && request.at <= sample.at)
      const seconds = (sample.at - (previous?.at ?? startedAt)) / 1000 || 1
      return {
        t: Math.round((sample.at - startedAt) / 1000),
        requestsPerSecond: inWindow.length / seconds,
        failed: inWindow.filter((request) => !request.ok && !EXPECTED_ERRORS.has(request.error)).length,
        p95: percentile(inWindow.map((request) => request.ms).sort((a, b) => a - b), 95),
        edgeCores: previous && sample.edge_runtime != null && previous.edge_runtime != null ? (sample.edge_runtime - previous.edge_runtime) / seconds : null,
        dbCores: previous && sample.db != null && previous.db != null ? (sample.db - previous.db) / seconds : null,
      }
    }),
    // Only a staging run says so: a local result keeps the shape it always had.
    ...(target.kind === 'staging' ? { target: 'staging', notMeasured: side.notMeasured } : {}),
  }
  const name = `room-load-${config.clients}${config.label ? `-${config.label}` : ''}`
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify(result, null, 2))
  writeFileSync(join(outDir, `${name}.md`), `${formatResult(result)}\n`)
  if (logLines) writeFileSync(join(outDir, `${name}.edge.log`), logLines.filter((line) => line.length > 31 && !line.includes('"tag":"mp-request"') && !line.includes('serving the request')).join('\n'))
  log(`wrote ${join(outDir, name)}.{json,md${logLines ? ',edge.log' : ''}}`)
  return formatResult(result)
}

// Production numbers this seed copies by default (read-only reads of 2026-11-19): 799 players in
// the season ranking, 12,405 season results, 253,845 results in all, divisões A 20, B 30, C 40,
// D 15. With an average of ~12 humans per room that is ~1,000 rooms in the season and ~20,000
// before it.
async function seedSeason(args) {
  const envFile = option(args, '--env-file')
  const projectId = option(args, '--project-id')
  if (args.includes('--target') || args.includes('--staging-ref') || args.includes('--db-url-file')) {
    throw new Error('seed-season only runs on a local stack: it takes no --target, --staging-ref or --db-url-file')
  }
  if (!envFile || !projectId) throw new Error('seed-season needs --env-file and --project-id')
  const env = parseEnvFile(readFileSync(envFile, 'utf8'))
  legacyTarget({ apiUrl: env.API_URL ?? '' })
  const users = Number(option(args, '--users', '800'))
  const rooms = Number(option(args, '--rooms', '1000'))
  const historyRooms = Number(option(args, '--history-rooms', '20000'))
  const series = { A: 20, B: 30, C: 40, D: 15 }
  const container = `supabase_db_${projectId}`
  const log = (message) => console.error(`[${new Date().toISOString().slice(11, 19)}] ${message}`)

  log(`creating ${users} accounts`)
  const password = `seed-${crypto.randomUUID()}`
  const runId = Date.now().toString(36)
  const ids = []
  for (let start = 0; start < users; start += 16) {
    const batch = Array.from({ length: Math.min(16, users - start) }, (_, offset) => start + offset)
    ids.push(...await Promise.all(batch.map(async (index) => {
      const created = await api(env, '/auth/v1/admin/users', {
        method: 'POST',
        body: { email: `mpseed-${runId}-${index}@load.test`, password, email_confirm: true },
      })
      if (!created.ok) throw new Error(`seed account ${index} failed: ${created.status}`)
      return created.data.id
    })))
  }
  log(`writing ${rooms} season rooms and ${historyRooms} older rooms`)
  const text = readFileSync(join(import.meta.dirname, 'room-load', 'seed-season.sql'), 'utf8')
    .replaceAll('__USERS_JSON__', JSON.stringify(ids))
    .replaceAll('__SERIES_JSON__', JSON.stringify(series))
    .replaceAll('__HISTORY_ROOMS__', String(historyRooms))
    .replaceAll('__ROOMS__', String(rooms))
  const started = Date.now()
  await new Promise((done, fail) => {
    const child = execFile('docker', ['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { maxBuffer: 16 * 1024 * 1024 }, (error) => error ? fail(error) : done())
    child.stdin.end(text)
  })
  log(`seeded in ${Math.round((Date.now() - started) / 1000)} s`)
  const summary = await sql(container, `select json_build_object(
    'results', (select count(*) from public.multiplayer_results),
    'season_results', (select count(*) from public.multiplayer_results r, public.multiplayer_season_window_at(now()) w where coalesce(r.season_started_at, r.created_at) >= w.season_start),
    'ranking_rows', (select count(*) from public.multiplayer_profile_season_cache),
    'assignments', (select count(*) from public.multiplayer_series_assignments))`)
  // One timed read, as a player opening the multiplayer screen does.
  const timed = await sql(container, `do $timed$ declare t0 timestamptz := clock_timestamp(); begin
    perform public.multiplayer_series_table(null, 30, '${ids[users - 1]}'::uuid);
    raise notice 'ms=%', round(extract(epoch from clock_timestamp() - t0) * 1000);
  end $timed$`, { notices: true })
  return `seeded: ${summary}
one multiplayer_series_table read: ${Math.round(Number(timed))} ms`
}

export async function main(argv) {
  const [command, ...args] = argv
  if (command === 'run') return runLoad(args)
  if (command === 'seed-season') return seedSeason(args)
  if (command === 'report') {
    if (!args.length) throw new Error('usage: report <result.json> [<result.json> ...]')
    const results = args.map((path) => JSON.parse(readFileSync(path, 'utf8')))
    return [formatComparison(results), ...results.map(formatResult)].join('\n\n')
  }
  throw new Error('usage: room-load.mjs run --env-file <file> --project-id <id> --pools-dir <dir> [options] | run --target staging --staging-ref <ref> --env-file <file> --db-url-file <file> --pools-dir <dir> [options] | seed-season --env-file <file> --project-id <id> | report <result.json> ...')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    console.log(await main(process.argv.slice(2)))
    process.exit(0)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
