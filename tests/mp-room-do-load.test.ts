// The load driver of the Durable Object rooms (scripts/mp-refactor/room-load-do.mjs): its target
// guard and its pure helpers, then one small room played from the lobby to the end through the
// driver, with both Workers in workerd on this machine (no Docker, no Supabase, no network).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

import {
  DO_STAGING_HOST,
  GENERATOR_LOOP_LIMIT_MS,
  MP_API_LIMITS,
  ROOM_UPGRADES_PER_SECOND,
  ROOM_UPGRADE_BURST,
  accountsOfTokens,
  assertDoTarget,
  createPlayerAdmission,
  doConfig,
  expectedRefusal,
  formatDoComparison,
  formatDoResult,
  frameKind,
  guardedFetch,
  guardedSocket,
  isDoResult,
  joinPlan,
  measuredSocketCtor,
  onTarget,
  parseProcCpuTime,
  parsePsTime,
  playerPlan,
  quantiles,
  runDoLoad,
  setupLocalAccounts,
  startFixtureHarness,
  summarizeActions,
  summarizeRecoveries,
  summarizeWorkerLogs,
  tokensFileProblem,
  verdictDo,
  workerdOf,
} from '../scripts/mp-refactor/room-load-do.mjs'
import { summarizeRequests, summarizeRuntimeLines, summarizeServerLogs } from '../scripts/mp-refactor/room-load.mjs'
import { createDoSimClient, type DoSimClientOptions } from '../scripts/mp-refactor/room-load/sim-client-do'
import { mulberry32 } from '../src/engine/rng'
import { activeEngineVersion } from '../src/engineSchedule'
import { REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'
import { leagueEngineVersionAtStart } from '../supabase/functions/_shared/competitionLaunch.ts'
import { encodeClientMessage, encodeServerMessage } from '../supabase/functions/_shared/mpCore/protocol.ts'
import { MULTIPLAYER_ROOM_SIZES } from '../supabase/functions/_shared/multiplayerRoomCreate.ts'
import { ROOM_UPGRADES_PER_CLIENT_BURST, ROOM_UPGRADES_PER_CLIENT_PER_SECOND } from '../workers/mp-rooms/src/roomSockets.ts'
import { roomPoolFile } from './mpRoomPools'

const marks = [
  { phase: 'lobby', at: 1_000 },
  { phase: 'draft', at: 2_000 },
  { phase: 'matches', at: 3_000 },
  { phase: 'end', at: 4_000 },
]

function request(action: string, at: number, ms: number, error: string | null = null, extra: Record<string, unknown> = {}) {
  return { type: 'request', at, client: 0, room: 0, action, ms, status: error ? 400 : 200, bytes: 100, ok: !error, error, expected: false, ...extra }
}

// A token in the shape of a Supabase access token, with nothing secret in it.
function fakeToken(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'ES256', typ: 'JWT' })}.${part(claims)}.fake-signature`
}

describe('the target of the load driver of the Durable Object rooms', () => {
  it('accepts an mp-api on this machine, on any port, and staging by its exact name', () => {
    expect(assertDoTarget('http://127.0.0.1:8787')).toEqual({ origin: 'http://127.0.0.1:8787', local: true })
    expect(assertDoTarget('http://localhost:8787/')).toEqual({ origin: 'http://localhost:8787', local: true })
    expect(assertDoTarget('http://[::1]:8787')).toEqual({ origin: 'http://[::1]:8787', local: true })
    expect(assertDoTarget(`https://${DO_STAGING_HOST}`)).toEqual({ origin: 'https://mp-staging.38zero.com.br', local: false })
    expect(assertDoTarget('https://MP-Staging.38zero.com.br/')).toEqual({ origin: 'https://mp-staging.38zero.com.br', local: false })
  })

  it('refuses production by name', () => {
    expect(() => assertDoTarget('https://mp.38zero.com.br')).toThrow(/production/)
    expect(() => assertDoTarget('https://mp.38zero.com.br:443/')).toThrow(/production/)
  })

  it('refuses every other host, and the ones that only look like an accepted one', () => {
    for (const url of [
      'https://38zero.com.br',
      'https://mp-staging.38zero.com.br.evil.com',
      'https://mp-staging.38zero.com.br.',
      'https://xmp-staging.38zero.com.br',
      'https://staging.38zero.com.br',
      'https://mp-staging.38zero.com',
      'http://127.0.0.1.evil.com',
      'http://localhost.evil.com:8787',
      'https://abcdefgh.supabase.co',
      'https://mp-staging.38zero.com.br\n.evil.com',
    ]) {
      expect(() => assertDoTarget(url), url).toThrow(/only runs against a local mp-api or mp-staging\.38zero\.com\.br/)
    }
  })

  it('refuses user info, a path, a query, another scheme, and staging off https or its port', () => {
    expect(() => assertDoTarget('https://mp-staging.38zero.com.br@evil.com')).toThrow(/user info/)
    expect(() => assertDoTarget('http://127.0.0.1@evil.com:8787')).toThrow(/user info/)
    expect(() => assertDoTarget('https://user:secret@mp-staging.38zero.com.br')).toThrow(/user info/)
    expect(() => assertDoTarget('https://mp-staging.38zero.com.br/v1')).toThrow(/an origin/)
    expect(() => assertDoTarget('https://example.invalid/mp-staging.38zero.com.br')).toThrow(/an origin/)
    expect(() => assertDoTarget('https://mp-staging.38zero.com.br\\@evil.com')).toThrow(/an origin/)
    expect(() => assertDoTarget('http://127.0.0.1:8787/?to=https://mp.38zero.com.br')).toThrow(/an origin/)
    expect(() => assertDoTarget('http://mp-staging.38zero.com.br')).toThrow(/staging is https/)
    expect(() => assertDoTarget('https://mp-staging.38zero.com.br:8443')).toThrow(/staging is https/)
    expect(() => assertDoTarget('ftp://127.0.0.1')).toThrow(/http\(s\) origin/)
    expect(() => assertDoTarget('')).toThrow(/not a URL/)
    expect(() => assertDoTarget('mp-staging.38zero.com.br')).toThrow(/not a URL/)
  })

  it('a run stops at the guard before it builds or starts anything', async () => {
    const outDir = join(tmpdir(), `mp-room-do-load-refused-${process.pid}`)
    await expect(runDoLoad({ target: 'api', baseUrl: 'https://mp.38zero.com.br' }, { outDir })).rejects.toThrow(/production/)
    await expect(runDoLoad({ target: 'api' }, { outDir })).rejects.toThrow(/not a URL/)
    expect(existsSync(outDir)).toBe(false)
  })

  it('keeps every request and socket on the target', () => {
    const origin = 'https://mp-staging.38zero.com.br'
    expect(onTarget('https://mp-staging.38zero.com.br/v1/rooms/ABC2345/ticket', origin)).toBe(true)
    expect(onTarget('wss://mp-staging.38zero.com.br/v1/rooms/ABC2345/ws', origin)).toBe(true)
    expect(onTarget('wss://mp.38zero.com.br/v1/rooms/ABC2345/ws', origin)).toBe(false)
    expect(onTarget('https://mp.38zero.com.br/v1/rooms', origin)).toBe(false)
    expect(onTarget('ws://mp-staging.38zero.com.br/v1/rooms/ABC2345/ws', origin)).toBe(false)
    expect(onTarget('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws', 'http://127.0.0.1:8787')).toBe(true)
    expect(onTarget('ws://127.0.0.1:8788/v1/rooms/ABC2345/ws', 'http://127.0.0.1:8787')).toBe(false)
    expect(onTarget('https://user:pass@mp-staging.38zero.com.br/v1/rooms', origin)).toBe(false)
    expect(onTarget('blob:https://mp-staging.38zero.com.br/abc', origin)).toBe(false)
    expect(onTarget('not a url', origin)).toBe(false)
  })
})

async function localServer(listener: RequestListener) {
  const server = createServer(listener)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture server has no port')
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  }
}

describe('redirect refusal at the final transport', () => {
  it('refuses HTTP redirects for creation and tickets, even when the caller requests follow', async () => {
    const requests: string[] = []
    const source = await localServer((req, res) => {
      requests.push(req.url ?? '')
      res.writeHead(307, { Location: '/redirect-destination' }).end()
    })
    try {
      const send = guardedFetch(source.origin)
      for (const path of ['/v1/rooms', '/v1/rooms/ABC2345/ticket']) {
        await expect(send(new Request(source.origin + path, { method: 'POST' }), {
          redirect: 'follow', headers: { Authorization: 'Bearer synthetic-auth' },
        })).rejects.toThrow()
      }
      expect(() => send('http://127.0.0.1:9/v1/rooms')).toThrow(/outside the target/)
      expect(requests).toEqual(['/v1/rooms', '/v1/rooms/ABC2345/ticket'])
    } finally {
      await source.close()
    }
  })

  it('refuses a WebSocket redirect after an override and guards unmeasured observer sockets too', async () => {
    const Base = createRequire(import.meta.url)('ws')
    const requests: string[] = []
    const source = await localServer((req, res) => {
      requests.push(req.url ?? '')
      res.writeHead(302, { Location: '/redirect-destination' }).end()
    })
    try {
      const url = source.origin.replace(/^http/, 'ws') + '/v1/rooms/ABC2345/ws'
      const socket = guardedSocket(Base, url, source.origin, { followRedirects: true })
      const error = await new Promise<Error>((done) => socket.once('error', done))
      expect(error.message).toMatch(/Unexpected server response: 302/)
      expect(() => guardedSocket(Base, 'ws://127.0.0.1:9/v1/rooms/ABC2345/ws', source.origin)).toThrow(/outside the target/)
      expect(requests).toEqual(['/v1/rooms/ABC2345/ws'])
    } finally {
      await source.close()
    }
  })

  it.each(['/auth/v1/admin/users', '/auth/v1/token?grant_type=password'])('refuses redirects at %s on the local Auth origin', async (redirectPath) => {
    const requests: string[] = []
    const source = await localServer((req, res) => {
      requests.push(req.url ?? '')
      if (req.url === redirectPath) res.writeHead(307, { Location: '/redirect-destination' }).end()
      else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'synthetic-account' }))
    })
    const setup = { API_URL: source.origin, ANON_KEY: 'synthetic-anon', SERVICE_ROLE_KEY: 'synthetic-service' }
    try {
      await expect(setupLocalAccounts({ ...setup, API_URL: `https://${DO_STAGING_HOST}` }, 1, () => {})).rejects.toThrow(/local Supabase/)
      await expect(setupLocalAccounts(setup, 1, () => {})).rejects.toThrow()
      expect(requests).toEqual(redirectPath === '/auth/v1/admin/users' ? [redirectPath] : ['/auth/v1/admin/users', redirectPath])
    } finally {
      await source.close()
    }
  })
})

describe('the accounts of a tokens file', () => {
  const now = 1_800_000_000_000
  const later = now / 1000 + 3600

  it('reads a file only its owner can read', () => {
    const stat = (mode: number, file = true) => ({ isFile: () => file, mode })
    expect(tokensFileProblem(stat(0o100600))).toBeNull()
    expect(tokensFileProblem(stat(0o100400))).toBeNull()
    expect(tokensFileProblem(stat(0o100640))).toMatch(/chmod 600/)
    expect(tokensFileProblem(stat(0o100604))).toMatch(/chmod 600/)
    expect(tokensFileProblem(stat(0o100644))).toMatch(/chmod 600/)
    expect(tokensFileProblem(stat(0o040700, false))).toMatch(/not a file/)
  })

  it('takes the account id from each token and leaves out what it cannot use, without quoting a token', () => {
    const ana = fakeToken({ sub: 'AAAAAAAA-aaaa-4aaa-8aaa-aaaaaaaaaaaa', exp: later })
    const bia = fakeToken({ sub: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', exp: later })
    const expired = fakeToken({ sub: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', exp: now / 1000 })
    const noSubject = fakeToken({ exp: later })
    const read = accountsOfTokens(['# the QA accounts', ana, '', `  ${bia}  `, ana, expired, noSubject, 'not-a-token', 'a.b.c'].join('\n'), now)
    expect(read.accounts).toEqual([
      { userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', accessToken: ana, expiresAt: later * 1000 },
      { userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', accessToken: bia, expiresAt: later * 1000 },
    ])
    expect(read.skipped).toEqual({ malformed: 3, expired: 1, duplicate: 1 })
    expect(JSON.stringify(read.skipped)).not.toContain('fake-signature')
  })
})

describe('the join window the limits of mp-api and of a room allow', () => {
  it('mirrors the limits it plans with', () => {
    // workers/mp-api/wrangler.jsonc and workers/mp-rooms/src/roomSockets.ts.
    const config = readFileSync(join(import.meta.dirname, '..', 'workers', 'mp-api', 'wrangler.jsonc'), 'utf8')
    const limit = (name: string) => Number(new RegExp(`"name": "${name}", "namespace_id": "38\\d2", "simple": \\{ "limit": (\\d+), "period": 60 \\}`).exec(config)?.[1])
    expect(MP_API_LIMITS).toEqual({
      roomIpPerMinute: limit('ROOM_IP_LIMIT'),
      ipPerMinute: limit('IP_LIMIT'),
      ticketsPerAccountPerMinute: limit('TICKET_LIMIT'),
      createsPerAccountPerMinute: limit('CREATE_LIMIT'),
    })
    expect(MP_API_LIMITS.roomIpPerMinute).toBe(600)
    expect([ROOM_UPGRADE_BURST, ROOM_UPGRADES_PER_SECOND]).toEqual([ROOM_UPGRADES_PER_CLIENT_BURST, ROOM_UPGRADES_PER_CLIENT_PER_SECOND])
  })

  it('one room of 48 or of 64 behind one address fits in the window asked, even none', () => {
    expect(joinPlan({ clients: 48, rooms: 1, joinWindowS: 60, oneAddress: true })).toEqual({ windowS: 60, notes: [] })
    expect(joinPlan({ clients: 64, rooms: 1, joinWindowS: 0, oneAddress: true })).toEqual({ windowS: 0, notes: [] })
    // 240 joins a minute are 80% of ROOM_IP_LIMIT: 5 rooms of 48 are exactly that.
    expect(joinPlan({ clients: 48, rooms: 5, joinWindowS: 30, oneAddress: true })).toEqual({ windowS: 30, notes: [] })
  })

  it('more joins than one address may make in a minute get a longer window', () => {
    const plan = joinPlan({ clients: 64, rooms: 4, joinWindowS: 60, oneAddress: true })
    // 256 joins are 512 requests on a limit of 600 a minute, planned at 80%: 64 s.
    expect(plan.windowS).toBe(64)
    expect(plan.notes).toHaveLength(1)
    expect(plan.notes[0]).toContain('ROOM_IP_LIMIT (600 a minute)')
    expect(joinPlan({ clients: 64, rooms: 8, joinWindowS: 60, oneAddress: true }).windowS).toBe(128)
    // A window already long enough stays.
    expect(joinPlan({ clients: 64, rooms: 8, joinWindowS: 300, oneAddress: true })).toEqual({ windowS: 300, notes: [] })
  })

  it('an address per player shares no limit', () => {
    expect(joinPlan({ clients: 64, rooms: 8, joinWindowS: 10, oneAddress: false })).toEqual({ windowS: 10, notes: [] })
  })

  it('a room larger than its upgrade bucket takes the refill into account', () => {
    const plan = joinPlan({ clients: 100, rooms: 1, joinWindowS: 5, oneAddress: true })
    expect(plan.windowS).toBe(18)
    expect(plan.notes[0]).toContain('upgrade bucket (64, then 2 a second)')
  })
})

describe('frames as the driver reads them', () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
  const snapshot = { room: { id: 'room', status: 'lobby' }, players: [] }

  it('reads the frames the protocol encodes, by their first bytes', () => {
    expect(frameKind('ping')).toEqual({ kind: 'ping' })
    expect(frameKind('pong')).toEqual({ kind: 'pong' })
    expect(frameKind(encodeClientMessage({ type: 'hello', v: 1, clientBuildId: 'build', engineVersion: 8, engineFingerprint: '0'.repeat(64) }))).toEqual({ kind: 'hello' })
    expect(frameKind(encodeClientMessage({ type: 'auth', ticket: 'test-ticket_0123.sig-ABC_xyz' }))).toEqual({ kind: 'auth' })
    expect(frameKind(encodeClientMessage({ type: 'cmd', id, op: 'join_seat', args: {} }))).toEqual({ kind: 'cmd:join_seat', id, op: 'join_seat' })
    expect(frameKind(encodeClientMessage({ type: 'cmd', id, op: 'chat_send', args: { clientMessageId: 'msg-00000001', body: '{"type":"ack"' } }))).toEqual({ kind: 'cmd:chat_send', id, op: 'chat_send' })
    expect(frameKind(encodeServerMessage({ type: 'welcome', v: 1, role: 'spectator', seq: 3, serverTime: 1_795_000_000_000, capabilities: {}, snapshot, chat: [] }))).toEqual({ kind: 'welcome' })
    expect(frameKind(encodeServerMessage({ type: 'ack', id, ok: true, result: { playerId: 'seat' }, serverTime: 1_795_000_000_000 }))).toEqual({ kind: 'ack', id, ok: true, error: null })
    expect(frameKind(encodeServerMessage({ type: 'ack', id, ok: false, error: 'rate-limited', serverTime: 1_795_000_000_000 }))).toEqual({ kind: 'ack', id, ok: false, error: 'rate-limited' })
    expect(frameKind(encodeServerMessage({ type: 'ack', id, ok: true, result: { early: true }, serverTime: 1_795_000_000_000 }))).toEqual({ kind: 'ack', id, ok: true, error: null, early: true })
    expect(frameKind(encodeServerMessage({ type: 'ack', id, ok: true, result: {}, serverTime: 1_795_000_000_000 }))).toEqual({ kind: 'ack', id, ok: true, error: null })
    expect(frameKind(encodeServerMessage({ type: 'event', seq: 41, event: 'chat', data: { messages: [{ id: 'm', body: '"serverTime":1}' }] }, serverTime: 1_795_000_000_123 })))
      .toEqual({ kind: 'event:chat', seq: 41, event: 'chat', serverTime: 1_795_000_000_123 })
    expect(frameKind(encodeServerMessage({ type: 'event', seq: 42, event: 'round', data: { round: 1, liveState: {} }, serverTime: 1_795_000_000_456 })))
      .toEqual({ kind: 'event:round', seq: 42, event: 'round', serverTime: 1_795_000_000_456 })
    expect(frameKind('{"type":"later","x":1}')).toEqual({ kind: 'other' })
    expect(frameKind('garbage')).toEqual({ kind: 'other' })
  })

  // A WebSocket the test drives by hand, with the surface the driver uses of the `ws` package.
  class FakeSocket {
    static last: FakeSocket
    readonly listeners = new Map<string, ((event: Record<string, unknown>) => void)[]>()
    readonly sent: string[] = []
    readonly handlers = new Map<string, (value: unknown) => void>()
    extensions = 'permessage-deflate'
    readyState = 0
    closed: unknown[] | null = null
    terminated = false
    readonly url: string
    readonly options: unknown
    constructor(url: string, options?: unknown) {
      this.url = url
      this.options = options
      FakeSocket.last = this
    }
    addEventListener(type: string, listener: (event: Record<string, unknown>) => void) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
    }
    on(type: string, handler: (value: unknown) => void) { this.handlers.set(type, handler) }
    emit(type: string, event: Record<string, unknown> = {}) { for (const listener of this.listeners.get(type) ?? []) listener(event) }
    send(text: string) { this.sent.push(text) }
    close(...args: unknown[]) { this.closed = args }
    terminate() { this.terminated = true }
  }

  function measured(origin = 'http://127.0.0.1:8787', canJoin = () => true) {
    let clock = 1_000
    const seen: { connections: Record<string, unknown>[]; frames: unknown[][]; closed: Record<string, unknown>[] } = { connections: [], frames: [], closed: [] }
    const Socket = measuredSocketCtor({
      Base: FakeSocket,
      baseOptions: { headers: { 'CF-Connecting-IP': '198.51.100.7' }, followRedirects: true },
      origin,
      tap: {
        connection: (conn: Record<string, unknown>) => { seen.connections.push(conn) },
        frame: (_conn: unknown, direction: string, kind: { kind: string }, bytes: number) => { seen.frames.push([direction, kind.kind, bytes]) },
        closed: (conn: Record<string, unknown>) => { seen.closed.push(conn) },
      },
      now: () => clock,
      canJoin,
    })
    return { Socket, seen, tick: (ms: number) => { clock += ms } }
  }

  it('blocks a join at the wire deadline and keeps other frames available for shutdown', () => {
    let now = 1000
    const admission = createPlayerAdmission(1050, () => now)
    const { Socket, seen } = measured(undefined, admission.isOpen)
    const socket = new Socket('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
    const joinSeat = encodeClientMessage({ type: 'cmd', id, op: 'join_seat', args: {} })
    socket.send(joinSeat)
    now = 1050
    expect(() => socket.send(joinSeat)).toThrow('player admission closed')
    const leave = encodeClientMessage({ type: 'cmd', id, op: 'leave', args: {} })
    socket.send(leave)
    expect(FakeSocket.last.sent).toEqual([joinSeat, leave])
    expect(seen.frames.map(([, kind]) => kind)).toEqual(['cmd:join_seat', 'cmd:leave'])
  })

  it('a measured socket counts frames and bytes both ways, the handshake and the welcome', () => {
    const { Socket, seen, tick } = measured()
    const socket = new Socket('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    const inner = FakeSocket.last
    expect(inner.url).toBe('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    expect(inner.options).toEqual({ headers: { 'CF-Connecting-IP': '198.51.100.7' }, followRedirects: false })
    const got: unknown[] = []
    let opened = 0
    socket.onopen = () => { opened += 1 }
    socket.onmessage = (event: { data: unknown }) => { got.push(event.data) }
    tick(7)
    inner.emit('open')
    expect(opened).toBe(1)
    const hello = encodeClientMessage({ type: 'hello', v: 1, clientBuildId: 'build', engineVersion: 8, engineFingerprint: '0'.repeat(64) })
    socket.send(hello)
    expect(inner.sent).toEqual([hello])
    tick(5)
    const welcome = encodeServerMessage({ type: 'welcome', v: 1, role: 'spectator', seq: 0, serverTime: 1, capabilities: {}, snapshot: { room: { name: 'São Paulo' }, players: [] }, chat: [] })
    inner.emit('message', { data: welcome })
    inner.emit('message', { data: 'pong' })
    expect(got).toEqual([welcome, 'pong'])
    const conn = seen.connections[0]
    expect(conn).toMatchObject({ openMs: 7, welcomeMs: 12, deflate: true, framesIn: 2, framesOut: 1, bytesOut: hello.length, closedAt: null })
    // UTF-8 bytes, not characters: "ã" is two.
    expect(conn.bytesIn).toBe(welcome.length + 1 + 4)
    expect(seen.frames).toEqual([['out', 'hello', hello.length], ['in', 'welcome', welcome.length + 1], ['in', 'pong', 4]])
  })

  it('a close of the room is the room\'s, with its code and the bytes of the wire', () => {
    const { Socket, seen, tick } = measured()
    const socket = new Socket('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    const inner = FakeSocket.last
    const closes: unknown[] = []
    socket.onclose = (event: unknown) => { closes.push(event) }
    inner.handlers.get('upgrade')?.({ socket: { bytesRead: 900, bytesWritten: 300 } })
    tick(40)
    inner.emit('close', { code: 4429, reason: 'pending-full' })
    inner.emit('close', { code: 4429, reason: 'pending-full' })
    expect(closes).toEqual([{ code: 4429, reason: 'pending-full' }, { code: 4429, reason: 'pending-full' }])
    expect(seen.closed).toHaveLength(1)
    expect(seen.closed[0]).toMatchObject({ by: 'server', code: 4429, reason: 'pending-full', closedAt: 1_040, wireIn: 900, wireOut: 300, http: null })
  })

  it('an upgrade the server refuses keeps its status', () => {
    const { Socket, seen } = measured()
    const socket = new Socket('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    let errors = 0
    socket.onerror = () => { errors += 1 }
    FakeSocket.last.emit('error', { message: 'Unexpected server response: 429' })
    FakeSocket.last.emit('close', { code: 1006, reason: '' })
    expect(errors).toBe(1)
    expect(seen.closed[0]).toMatchObject({ by: 'refused', http: 429, code: 1006 })
  })

  it('a close of the client counts at once, and the room\'s answer to it is timed', () => {
    const { Socket, seen, tick } = measured()
    const socket = new Socket('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    const inner = FakeSocket.last
    socket.close(1000, 'bye')
    socket.close(1000, 'bye')
    expect(inner.closed).toEqual([1000, 'bye'])
    expect(seen.closed).toHaveLength(1)
    expect(seen.closed[0]).toMatchObject({ by: 'client', code: 1000, reason: 'bye', closedAt: 1_000, answeredMs: null })
    tick(30)
    inner.emit('close', { code: 1000, reason: 'bye' })
    expect(seen.closed).toHaveLength(1)
    expect(seen.closed[0]).toMatchObject({ by: 'client', answeredMs: 30 })

    // A close frame nobody answered: the `ws` package ends the socket itself, with 1006.
    const silent = new Socket('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    silent.close(1000, 'bye')
    tick(30_000)
    FakeSocket.last.emit('close', { code: 1006, reason: '' })
    expect(seen.closed[1]).toMatchObject({ by: 'client', code: 1000, answeredMs: null })
  })

  it('a cut socket ends without a close frame, and one still closing is ended when the run stops', async () => {
    const { Socket, seen } = measured()
    const cut = new Socket('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    const inner = FakeSocket.last
    expect(cut.drop()).toBe(false)
    inner.readyState = 1
    inner.emit('open')
    expect(cut.drop()).toBe(false)
    inner.emit('message', { data: '{"type":"welcome"}' })
    inner.readyState = 2
    expect(cut.drop()).toBe(false)
    expect(inner.terminated).toBe(false)
    inner.readyState = 1
    expect(cut.drop()).toBe(true)
    expect(cut.drop()).toBe(false)
    expect(inner.terminated).toBe(true)
    expect(inner.closed).toBeNull()
    inner.emit('close', { code: 1006, reason: '' })
    expect(seen.closed[0]).toMatchObject({ by: 'drop', code: 1006 })
    expect(cut.drop()).toBe(false)

    const closing = new Socket('ws://127.0.0.1:8787/v1/rooms/ABC2345/ws')
    const second = FakeSocket.last
    closing.close(1000, 'bye')
    const closed = vi.fn()
    const disposal = closing.dispose().then(closed)
    expect(second.terminated).toBe(true)
    await Promise.resolve()
    expect(closed).not.toHaveBeenCalled()
    second.emit('close', { code: 1006, reason: '' })
    await disposal
    expect(closed).toHaveBeenCalledOnce()
    // Ended by the driver: not an answer of the room.
    expect(seen.closed[1]).toMatchObject({ by: 'client', code: 1000, answeredMs: null })
  })

  it('a socket outside the target is never opened', () => {
    const { Socket, seen } = measured('https://mp-staging.38zero.com.br')
    const before = FakeSocket.last
    expect(() => new Socket('wss://mp.38zero.com.br/v1/rooms/ABC2345/ws')).toThrow(/outside the target/)
    expect(() => new Socket('ws://mp-staging.38zero.com.br/v1/rooms/ABC2345/ws')).toThrow(/outside the target/)
    expect(FakeSocket.last).toBe(before)
    expect(seen.connections).toEqual([])
    expect(new Socket('wss://mp-staging.38zero.com.br/v1/rooms/ABC2345/ws')).toBeTruthy()
  })
})

describe('the summaries of a run', () => {
  it('rows have the shape of the legacy driver\'s, with p99, and a phase is the phase of the request\'s own room', () => {
    const late = marks.map((mark) => ({ ...mark, at: mark.at + 10_000 }))
    const requests = [
      ...Array.from({ length: 100 }, (_, index) => request('mark_live_ready', 3_500, index + 1)),
      request('join_room', 1_500, 30),
      // The same moment is "matches" in room 0 and still "lobby" in room 1.
      request('join_room', 3_500, 50, null, { room: 1 }),
      request('confirm_draft', 2_500, 80, 'draft-abandoned', { expected: true }),
      request('confirm_draft', 2_600, 90, 'invalid-confirm-xi:xi:0'),
    ]
    const rows = summarizeActions(requests, [marks, late])
    const row = (action: string, phase: string) => rows.find((item: { action: string; phase: string }) => item.action === action && item.phase === phase)
    expect(row('mark_live_ready', 'all')).toMatchObject({ calls: 100, p50: 50, p95: 95, p99: 99, max: 100, errors: 0, unexpectedErrors: 0, expectedErrors: 0 })
    expect(row('mark_live_ready', 'matches')).toMatchObject({ calls: 100, p99: 99 })
    expect(row('mark_live_ready', 'lobby')).toBeUndefined()
    expect(row('join_room', 'all')).toMatchObject({ calls: 2 })
    expect(row('join_room', 'lobby')).toMatchObject({ calls: 2, max: 50 })
    expect(row('join_room', 'matches')).toBeUndefined()
    expect(row('confirm_draft', 'draft')).toMatchObject({ calls: 2, errors: 2, expectedErrors: 1, unexpectedErrors: 1, errorCodes: { 'draft-abandoned': 1, 'invalid-confirm-xi:xi:0': 1 } })
    // Every key of a legacy row is there, so both kinds of result share one table.
    const legacy = summarizeRequests(requests, marks).find((item: { action: string; phase: string }) => item.action === 'mark_live_ready' && item.phase === 'all')
    if (!legacy) throw new Error('no legacy row')
    expect(Object.keys(row('mark_live_ready', 'all') ?? {})).toEqual(expect.arrayContaining(Object.keys(legacy)))
    expect(row('mark_live_ready', 'all')).toMatchObject(legacy)
  })

  it('a refusal that is a rule of the room is not a failure, and only where the rule applies', () => {
    expect(expectedRefusal(request('confirm_draft', 0, 1, 'draft-abandoned'), true)).toBe(true)
    expect(expectedRefusal(request('join_room', 0, 1, 'player-left'), true)).toBe(true)
    // A seat that was drafting and lost its seat all the same is a failure.
    expect(expectedRefusal(request('confirm_draft', 0, 1, 'draft-abandoned'), false)).toBe(false)
    expect(expectedRefusal(request('send_chat', 0, 1, 'chat_rate_limited'), false)).toBe(true)
    expect(expectedRefusal(request('chat_send', 0, 1, 'chat-rate-limited'), false)).toBe(true)
    expect(expectedRefusal(request('mark_live_ready', 0, 1, 'chat-rate-limited'), false)).toBe(false)
    expect(expectedRefusal(request('mark_live_ready', 0, 1, 'rate-limit'), true)).toBe(false)
    expect(expectedRefusal(request('confirm_draft', 0, 1), true)).toBe(false)
  })

  it('quantiles of nothing are empty', () => {
    expect(quantiles([])).toEqual({ count: 0, p50: null, p95: null, p99: null, max: null })
    expect(quantiles([3, 1, 2])).toEqual({ count: 3, p50: 2, p95: 3, p99: 3, max: 3 })
  })

  const conn = (client: number, createdAt: number, rest: Record<string, unknown>) => ({
    client, createdAt, openMs: 5, welcomeMs: null, closedAt: null, code: null, reason: '', http: null, by: null, ...rest,
  })

  it('a lost socket came back when a later socket of the same player got its welcome', () => {
    const rows = summarizeRecoveries([
      // Player 0: cut, refused twice at the upgrade, then back 3.2 s after the cut.
      conn(0, 0, { welcomeMs: 10, closedAt: 1_000, code: 1006, by: 'drop' }),
      conn(0, 1_500, { openMs: null, closedAt: 1_510, code: 1006, http: 429, by: 'refused' }),
      conn(0, 2_500, { openMs: null, closedAt: 2_510, code: 1006, http: 429, by: 'refused' }),
      conn(0, 4_100, { welcomeMs: 100 }),
      // Player 1: pushed out of the hello pool, back at once.
      conn(1, 0, { closedAt: 900, code: 4429, reason: 'pending-full', by: 'server' }),
      conn(1, 2_900, { welcomeMs: 50 }),
      // Player 2: cut, and its next sockets never got in (the server was gone): one loss, not three.
      conn(2, 0, { welcomeMs: 10, closedAt: 1_000, code: 1006, by: 'drop' }),
      conn(2, 1_500, { openMs: null, closedAt: 1_600, code: 1006, by: 'server' }),
      conn(2, 2_500, { openMs: null, closedAt: 2_600, code: 1006, by: 'server' }),
      // Player 3 left by itself, and player 4's socket closed when the run stopped: no loss.
      conn(3, 0, { welcomeMs: 10, closedAt: 3_000, code: 1000, reason: 'bye', by: 'client' }),
      conn(4, 0, { welcomeMs: 10, closedAt: 9_500, code: 1006, by: 'server' }),
      // Player 5: the client gave a silent socket up and opened another.
      conn(5, 0, { welcomeMs: 10, closedAt: 5_000, code: 4000, reason: 'no-pong', by: 'client' }),
      conn(5, 5_600, { welcomeMs: 20 }),
    ], 9_000)
    expect(rows).toEqual([
      { cause: 'cut by the driver (a network that went away)', count: 2, recovered: 1, notRecovered: 1, p50: 3_200, p95: 3_200, max: 3_200, maxTries: 3 },
      { cause: 'upgrade refused: HTTP 429', count: 2, recovered: 2, notRecovered: 0, p50: 1_690, p95: 2_690, max: 2_690, maxTries: 2 },
      { cause: 'closed by the client: 4000 no-pong', count: 1, recovered: 1, notRecovered: 0, p50: 620, p95: 620, max: 620, maxTries: 1 },
      { cause: 'closed by the room: 4429 pending-full', count: 1, recovered: 1, notRecovered: 0, p50: 2_050, p95: 2_050, max: 2_050, maxTries: 1 },
    ])
  })

  it('ignores a welcome that arrives after the measurement window', () => {
    const rows = summarizeRecoveries([
      conn(0, 0, { welcomeMs: 10, closedAt: 1_000, code: 1006, by: 'drop' }),
      conn(0, 1_500, { welcomeMs: 600 }),
    ], 2_000)
    expect(rows).toMatchObject([{ count: 1, recovered: 0, notRecovered: 1 }])
  })

  it('counts the Workers\' log lines by what happened, and keeps no id', () => {
    const roomId = '33333333-3333-4333-8333-333333333301'
    const entries = [
      { level: 'log', message: JSON.stringify({ evt: 'mp-api-request', route: 'room-ws', method: 'GET', status: 101, latency_ms: 3 }) },
      { level: 'log', message: JSON.stringify({ evt: 'mp-api-request', route: 'room-ws', method: 'GET', status: 101, latency_ms: 9 }) },
      { level: 'log', message: JSON.stringify({ evt: 'mp-api-request', route: 'room-ws', method: 'GET', status: 429, latency_ms: 1 }) },
      { level: 'warn', message: JSON.stringify({ evt: 'mp-room-effect', effectId: `${roomId}:1`, kind: 'seat_claimed', seq: 1, attempt: 1, outcome: 'retry', error: 'db-unavailable' }) },
      { level: 'warn', message: JSON.stringify({ evt: 'mp-room-effect', effectId: `${roomId}:1`, kind: 'seat_claimed', seq: 1, attempt: 2, outcome: 'retry', error: 'db-unavailable' }) },
      { level: 'warn', message: JSON.stringify({ source: 'mp-rooms', level: 'warn', message: 'effect-retry', effectId: `${roomId}:1`, kind: 'seat_claimed', attempts: 1, error: 'db-unavailable' }) },
      { level: 'warn', message: JSON.stringify({ source: 'mp-rooms', level: 'warn', message: 'socket-closed', socketId: 'socket-1', code: 4429, reason: 'pending-full' }) },
      { level: 'warn', message: 'a line that is not JSON, with {braces' },
    ]
    const summary = summarizeWorkerLogs(entries)
    expect(summary.routes).toEqual([{ route: 'room-ws', calls: 3, p50: 3, p95: 9, max: 9, statuses: { 101: 2, 429: 1 } }])
    expect(summary.effects).toEqual([{ kind: 'seat_claimed', outcome: 'retry', error: 'db-unavailable', count: 2 }])
    expect(summary.lines).toEqual([
      { source: 'mp-api', name: 'mp-room-effect', level: 'warn', detail: 'kind=seat_claimed outcome=retry error=db-unavailable', count: 2 },
      { source: 'other', name: '(not JSON)', level: 'warn', detail: '', count: 1 },
      { source: 'mp-rooms', name: 'effect-retry', level: 'warn', detail: 'kind=seat_claimed error=db-unavailable', count: 1 },
      { source: 'mp-rooms', name: 'socket-closed', level: 'warn', detail: 'reason=pending-full code=4429', count: 1 },
    ])
    const text = JSON.stringify(summary)
    expect(text).not.toContain(roomId)
    expect(text).not.toContain('socket-1')
  })

  it('does not copy free text from diagnostic fields or WebSocket frames into reports', () => {
    const privateValue = 'synthetic-private-value'
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'
    const summary = summarizeWorkerLogs([
      { level: privateValue, message: JSON.stringify({ evt: privateValue, reason: 'test-account@example.invalid' }) },
      { level: 'warn', message: JSON.stringify({ evt: 'mp-room-effect', kind: 'seat_claimed', outcome: 'retry', error: privateValue }) },
      { level: 'log', message: JSON.stringify({ evt: 'mp-api-request', route: privateValue, status: privateValue }) },
    ])
    const recovery = summarizeRecoveries([
      { client: 0, createdAt: 0, closedAt: 1, code: 4403, reason: privateValue },
    ], 10)
    const ack = frameKind(JSON.stringify({ type: 'ack', id, ok: false, error: privateValue }))
    expect(ack).toMatchObject({ kind: 'ack', ok: false, error: 'unknown' })
    expect(JSON.stringify({ summary, recovery })).not.toContain(privateValue)
    expect(JSON.stringify(summary)).not.toContain('test-account@example.invalid')
  })

  it('reads the CPU time and the memory of the workerd it started', () => {
    expect(parsePsTime('0:01.50')).toBe(1.5)
    expect(parsePsTime(' 12:34.56 ')).toBeCloseTo(754.56)
    expect(parsePsTime('1:02:03')).toBe(3723)
    expect(parsePsTime('2-01:02:03')).toBe(2 * 86_400 + 3723)
    expect(parsePsTime('soon')).toBeNull()
    const ps = [
      '  101     1  50000   9:00.00 /sbin/launchd',
      '  200   100 204800   0:12.25 /repo/node_modules/@cloudflare/workerd-darwin-arm64/bin/workerd',
      '  201   100   1024   0:00.75 workerd',
      '  300   999 409600   5:00.00 /other/checkout/bin/workerd',
      '  400   100  10000   0:03.00 /usr/local/bin/node',
      '  500   100  10000   0:03.00 /usr/local/bin/not-workerd',
    ].join('\n')
    expect(workerdOf(ps, 100)).toEqual({ cpuSeconds: 13, rssKb: 205_824 })
    expect(workerdOf(ps, 42)).toBeNull()
  })

  it('keeps subsecond CPU samples even when ps only prints whole seconds', () => {
    const ps = [
      '  200   100 204800   00:00:00 workerd',
      '  201   100   1024   00:00:00 workerd',
      '  300   999 409600   00:00:00 workerd',
    ].join('\n')
    const stats = new Map([
      [200, '200 (workerd) S 100 1 1 0 -1 0 0 0 0 0 21 4 18 6'],
      [201, '201 (work) erd) R 100 1 1 0 -1 0 0 0 0 0 11 2 8 6'],
    ])
    const readCpu = vi.fn((pid: number) => parseProcCpuTime(stats.get(pid) ?? '', 100, 100))
    expect(workerdOf(ps, 100, readCpu)).toEqual({ cpuSeconds: 0.38, rssKb: 205_824 })
    expect(readCpu.mock.calls).toEqual([[200, '00:00:00'], [201, '00:00:00']])
    expect(parseProcCpuTime(stats.get(200) ?? '', 250, 100)).toBe(0.1)
    expect(parseProcCpuTime(stats.get(200) ?? '', 100, 999)).toBeNull()
    stats.delete(201)
    expect(workerdOf(ps, 100, readCpu)).toBeNull()
  })
})

describe('the people of a run', () => {
  const config = doConfig({ clients: 48, rooms: 2, dropShare: 0.25, seed: 7 }, MULTIPLAYER_ROOM_SIZES)

  it('checks the options of a run', () => {
    expect(config).toMatchObject({ target: 'fixture', competition: 'worldcup2026', capacity: 48, clients: 48, rooms: 2, joinWindowS: 60, afkShare: 0.1, autoReadyShare: 0.3, dropAt: 'matches', clientAddresses: 'one' })
    expect(doConfig({ competition: 'copadobrasil', clients: 64 }, MULTIPLAYER_ROOM_SIZES)).toMatchObject({ capacity: 64, clients: 64 })
    expect(() => doConfig({ clients: 49 }, MULTIPLAYER_ROOM_SIZES)).toThrow(/from 2 to 48/)
    expect(() => doConfig({ clients: 1 }, MULTIPLAYER_ROOM_SIZES)).toThrow(/from 2 to 48/)
    expect(() => doConfig({ competition: 'weekend' }, MULTIPLAYER_ROOM_SIZES)).toThrow(/not a competition of a custom room/)
    expect(() => doConfig({ competition: 'nope' }, MULTIPLAYER_ROOM_SIZES)).toThrow(/not a competition of a custom room/)
    expect(() => doConfig({ dropShare: 1.5 }, MULTIPLAYER_ROOM_SIZES)).toThrow(/--drop-share is a share/)
    expect(() => doConfig({ dropAt: 'end' }, MULTIPLAYER_ROOM_SIZES)).toThrow(/--drop-at/)
    expect(() => doConfig({ target: 'production' }, MULTIPLAYER_ROOM_SIZES)).toThrow(/fixture or api/)
    expect(() => doConfig({ baseUrl: 'http://127.0.0.1:8787' }, MULTIPLAYER_ROOM_SIZES)).toThrow(/goes with --target api/)
    expect(() => doConfig({ target: 'api', baseUrl: 'https://mp.38zero.com.br' }, MULTIPLAYER_ROOM_SIZES)).toThrow(/production/)
    expect(doConfig({ target: 'api', baseUrl: 'http://localhost:8787/' }, MULTIPLAYER_ROOM_SIZES)).toMatchObject({ baseUrl: 'http://localhost:8787', visibility: 'private' })
    expect(() => doConfig({ target: 'api', baseUrl: 'http://localhost:8787', clientAddresses: 'per-player' }, MULTIPLAYER_ROOM_SIZES)).toThrow(/requires the workerd fixture/)
    // A room of a real mp-api is private unless the run says otherwise: a public one is listed.
    expect(config.visibility).toBe('public')
    expect(doConfig({ target: 'api', baseUrl: `https://${DO_STAGING_HOST}`, visibility: 'public' }, MULTIPLAYER_ROOM_SIZES).visibility).toBe('public')
    expect(() => doConfig({ visibility: 'secret' }, MULTIPLAYER_ROOM_SIZES)).toThrow(/--visibility/)
  })

  it('draws the same people from the same seed, and other people from another', () => {
    const people = playerPlan(config, 60, mulberry32)
    expect(playerPlan(config, 60, mulberry32)).toEqual(people)
    expect(playerPlan({ ...config, seed: 8 }, 60, mulberry32)).not.toEqual(people)
    expect(people).toHaveLength(96)
    expect(people.map((person: { index: number }) => person.index)).toEqual(Array.from({ length: 96 }, (_, index) => index))
    for (const room of [0, 1]) {
      const mine = people.filter((person: { room: number }) => person.room === room)
      expect(mine).toHaveLength(48)
      // The host arrives first and always drafts.
      expect(mine[0]).toMatchObject({ seat: 0, host: true, offsetMs: 0, afkInDraft: false })
      expect(mine.filter((person: { host: boolean }) => person.host)).toHaveLength(1)
      expect(mine.filter((person: { cut: boolean }) => person.cut)).toHaveLength(12)
      expect(mine.every((person: { offsetMs: number }) => person.offsetMs >= 0 && person.offsetMs < 60_000)).toBe(true)
    }
    const afk = people.filter((person: { afkInDraft: boolean }) => person.afkInDraft).length
    const autoReady = people.filter((person: { autoReady: boolean }) => person.autoReady).length
    expect(afk).toBeGreaterThan(2)
    expect(afk).toBeLessThan(25)
    expect(autoReady).toBeGreaterThan(15)
    expect(autoReady).toBeLessThan(45)
    expect(playerPlan({ ...config, afkShare: 0, autoReadyShare: 1, dropShare: 0 }, 60, mulberry32).every((person: { afkInDraft: boolean; autoReady: boolean; cut: boolean }) => !person.afkInDraft && person.autoReady && !person.cut)).toBe(true)
  })
})

// A result as a run writes it, small.
function doResult(overrides: Record<string, unknown> = {}) {
  const requests = [request('join_room', 1_500, 40), request('mark_live_ready', 3_500, 60), request('confirm_draft', 2_500, 80, 'draft-abandoned', { expected: true })]
  const quiet = { count: 0, p50: null, p95: null, p99: null, max: null }
  return {
    kind: 'mp-room-do-load',
    config: { target: 'fixture', clients: 2, rooms: 1, competition: 'copaamerica', label: 'unit', dropShare: 0, dropAt: 'matches', dropAfterS: 5 },
    plan: { notes: [] },
    outcome: { finished: true, finalStatus: 'finished', finalRound: 5, joined: 2, resultRows: null, wallSeconds: 95, afkSeats: 1, sweptSeats: 1 },
    rooms: [{ index: 0, joined: 2, finalStatus: 'finished', finalRound: 5, phaseSeconds: { lobby: 1, draft: 1, matches: 80, end: 1 }, observer: { status: 'finished', round: 5, humans: 2, cpus: 14, left: 0 } }],
    generator: { cpuCores: 0.02, loopDelayP99Ms: 21, loopDelayMaxMs: 25, rssMb: 200 },
    client: summarizeActions(requests, [marks]),
    commands: summarizeActions([request('join_seat', 1_500, 4), request('ready', 3_500, 6)], [marks]),
    commandsResent: 0,
    readyEarly: 3,
    commandsUnanswered: 0,
    sockets: {
      connections: 2, welcomed: 2, deflate: 2, handshakeMs: { ...quiet, p50: 3, p95: 4, max: 4 }, welcomeMs: { ...quiet, p50: 6, p95: 9, p99: 9, max: 9 },
      perPlayer: { bytesIn: { ...quiet, p50: 2048, p95: 4096, max: 4096 }, bytesOut: { ...quiet, p50: 512, max: 600 }, framesIn: { ...quiet, p50: 90, max: 95 }, framesOut: { ...quiet, p50: 20, max: 22 } },
      totals: { bytesIn: 6144, bytesOut: 1112, framesIn: 185, framesOut: 42, wireIn: 3000, wireOut: 900 },
      frames: [{ kind: 'event:round', direction: 'in', frames: 10, bytes: 5000, phases: { matches: { frames: 10, bytes: 5000 } } }],
      closes: { 'closed by the client: 1000 bye': 2 },
      closeHandshakes: { asked: 2, answered: 0, ms: quiet },
    },
    fanout: [{ event: 'round', phase: 'matches', events: 5, deliveries: 10, p50: 0, p95: 1, p99: 1, max: 1, lastP95: 1, lastMax: 1, sinceServerP50: 2, sinceServerP95: 3, sinceServerMax: 3 }],
    transitions: [{ key: 'live:1', firstAt: 3_000, reached: 2, missing: 0, p50: 0, p95: 1, max: 1 }],
    reconnects: { drop: { planned: 0, cut: 0 }, rows: [] },
    rateLimits: { http429: { ticket: 0, create: 0, upgrade: 0 }, ackRateLimited: 0, close4429: {} },
    server: null,
    notMeasured: ['Postgres'],
    screenErrors: {},
    ...overrides,
  }
}

describe('the verdict and the report of a run', () => {
  it('passes a run whose only refusals are the rules of the room', () => {
    expect(isDoResult(doResult())).toBe(true)
    expect(verdictDo(doResult())).toEqual({ pass: true, inconclusive: false, reasons: [] })
  })

  it('fails on a room that did not end, a missing seat, a failure, a socket that stayed lost and a slow request', () => {
    const room = { ...doResult().rooms[0], finalStatus: 'live' }
    expect(verdictDo(doResult({ rooms: [room] })).reasons).toEqual(['room 1 ended as "live", not finished'])
    expect(verdictDo(doResult({ outcome: { ...doResult().outcome, joined: 1 } })).reasons).toEqual(['1 players never got a seat'])
    const failed = summarizeActions([request('confirm_draft', 2_500, 80, 'draft-abandoned')], [marks])
    expect(verdictDo(doResult({ client: failed }))).toMatchObject({ pass: false, reasons: ['1 failed requests'] })
    const lost = [{ cause: 'cut by the driver (a network that went away)', count: 3, recovered: 2, notRecovered: 1, p50: 600, p95: 700, max: 700, maxTries: 1 }]
    expect(verdictDo(doResult({ reconnects: { ...doResult().reconnects, rows: lost } })).reasons).toEqual(['1 sockets were lost and did not come back'])
    const slow = summarizeActions([request('mark_live_ready', 3_500, 1_001)], [marks])
    expect(verdictDo(doResult({ client: slow })).reasons).toEqual(['p95 over 1000 ms: mark_live_ready 1001 ms'])
  })

  it.each([
    { planned: 1, cut: 0, reason: '0 of 1 planned socket cuts were performed' },
    { planned: 1, cut: 1, reason: '0 of 1 performed socket cuts were recorded before the run ended' },
  ])('fails when $reason', ({ planned, cut, reason }) => {
    const result = doResult({ reconnects: { drop: { planned, cut }, rows: [] } })
    expect(verdictDo(result)).toEqual({ pass: false, inconclusive: false, reasons: [reason] })
  })

  it('a generator that could not keep up makes the run inconclusive, whatever the times say', () => {
    const generator = { ...doResult().generator, loopDelayP99Ms: GENERATOR_LOOP_LIMIT_MS + 1 }
    const check = verdictDo(doResult({ generator }))
    expect(check).toMatchObject({ pass: false, inconclusive: true })
    expect(check.reasons[0]).toContain('the generator\'s event loop was late by 101 ms')
    expect(verdictDo(doResult({ generator: { ...generator, loopDelayP99Ms: GENERATOR_LOOP_LIMIT_MS } })).pass).toBe(true)
    expect(formatDoResult(doResult({ generator }))).toContain('Result: **inconclusive**')
  })

  it('writes the report of a run', () => {
    const text = formatDoResult(doResult())
    expect(text).toContain('## 2 players x 1 room, copaamerica, Durable Object rooms (fixture) (unit)')
    expect(text).toContain('Result: **pass**.')
    expect(text).toContain('| confirm_draft | 1 | 80 | 80 | 80 | 80 | 100 B | 100 B | draft-abandoned ×1 |')
    expect(text).toContain('| join_seat | 1 | 4 | 4 | 4 | 4 | 100 B | 100 B | - |')
    expect(text).toContain('| mark_live_ready | - | - | 60 / 60 (1) | - |')
    expect(text).toContain('`ready` acks that said `early` (the player\'s broadcast ended before the room\'s; nothing is marked and the screen sends it again): 3.')
    expect(text).toContain('No reconnect scenario in this run')
    expect(text).toContain('Close frames of the client the room answered with its own before the run stopped: 0 of 2.')
    expect(text).toContain('Not reachable from here')
    expect(text).toContain('- Postgres')
  })

  it('puts a legacy run and a Durable Object run in one table', () => {
    const legacyRequests = [request('join_room', 1_500, 300), request('get_room', 3_500, 700), request('mark_live_ready', 3_500, 900)]
    const legacy = {
      config: { clients: 2, competition: 'worldcup2026', label: 'legacy' },
      outcome: { finished: true, finalStatus: 'finished', finalRound: 8, joined: 2, resultRows: 2, wallSeconds: 300 },
      generator: { cpuCores: 0.1, loopDelayP99Ms: 21, rssMb: 300 },
      client: summarizeRequests(legacyRequests, marks),
      server: summarizeServerLogs([], marks),
      runtime: summarizeRuntimeLines([]),
      transitions: [{ key: 'live:1', firstAt: 3_000, reached: 2, missing: 0, p50: 200, p95: 400, max: 400 }],
    }
    const reconnects = {
      drop: { planned: 1, cut: 1 },
      rows: [{
        cause: 'cut by the driver (a network that went away)', count: 1, recovered: 1, notRecovered: 0,
        p50: 225, p95: 225, max: 225,
      }],
    }
    const rows = formatDoComparison([{ ...legacy, reconnects }, doResult({ reconnects })]).split('\n')
    const row = (title: string) => rows.find((line) => line.startsWith(`| ${title} |`))
    expect(rows[2]).toBe('| | 2 legacy | 2 unit |')
    expect(row('Runtime')).toBe('| Runtime | legacy (Edge Function) | Durable Object (fixture) |')
    expect(row('Result')).toBe('| Result | pass | pass |')
    expect(row('Room ended')).toBe('| Room ended | finished, round 8 | finished, round 5 |')
    expect(row('Players seated')).toBe('| Players seated | 2/2 | 2/2 |')
    expect(row('Failed requests')).toBe('| Failed requests | 0 | 0 |')
    expect(row('join_room: p50 / p95 / p99 / max ms (calls)')).toBe('| join_room: p50 / p95 / p99 / max ms (calls) | 300 / 300 / - / 300 (1) | 40 / 40 / 40 / 40 (1) |')
    expect(row('get_room: p50 / p95 / p99 / max ms (calls)')).toBe('| get_room: p50 / p95 / p99 / max ms (calls) | 700 / 700 / - / 700 (1) | - |')
    expect(row('Socket cuts performed / planned')).toBe('| Socket cuts performed / planned | 1 / 1 | 1 / 1 |')
    expect(row('Cut recovery: p50 / p95 / max ms')).toBe('| Cut recovery: p50 / p95 / max ms | 225 / 225 / 225 | 225 / 225 / 225 |')
    expect(row('Recovery measured until')).toBe('| Recovery measured until | Realtime room channel resubscribed | room welcome after reconnect |')
    expect(row('Slowest room change, max ms')).toBe('| Slowest room change, max ms | 400 | 1 |')
  })
})

describe('player admission shutdown', () => {
  function simulatedPlayer(admission: ReturnType<typeof createPlayerAdmission>, overrides: Partial<DoSimClientOptions> = {}) {
    const sockets: Socket[] = []
    class Socket {
      onopen: ((event: unknown) => void) | null = null
      onmessage: ((event: { data: unknown }) => void) | null = null
      onclose = null
      onerror = null
      send = vi.fn()
      close = vi.fn()
      constructor() { sockets.push(this) }
    }
    const record = vi.fn()
    const client = createDoSimClient({
      index: 0, room: 0, code: 'ABC2345', account: { userId: 'test-player', accessToken: 'synthetic-token' },
      origin: 'http://127.0.0.1:9', WebSocket: Socket, admission, expectedHumans: 1, pool: [], seed: 1, record,
      behaviour: {
        autoReady: false, afkInDraft: false, hostAutoStart: false, hostStartDelayMs: 0, hostStartMaxWaitMs: 0,
        pickDelayMs: [0, 0], rerollChance: 0, readyClickDelayMs: [0, 0], chatMeanMs: 0,
      },
      ...overrides,
    })
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key === REMOTE_FLAGS_OVERRIDE_KEY ? JSON.stringify({ mp_room_do: true }) : null,
    })
    resetRemoteFlagsForTests()
    return { client, sockets, record }
  }

  async function stopSimulatedPlayer(client: ReturnType<typeof createDoSimClient>) {
    await client.stop()
    vi.unstubAllGlobals()
    resetRemoteFlagsForTests()
  }

  it('closes an already-started client before a late first welcome can send join_seat', async () => {
    let now = 1000
    const admission = createPlayerAdmission(1050, () => now)
    const { client, sockets, record } = simulatedPlayer(admission, {
      ticket: async () => ({ ticket: 'synthetic-ticket', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    })
    const started = admission.start(0, () => null, () => client.start())
    // Attach immediately so cleanup on a failing assertion cannot leave a rejected promise.
    void started.catch(() => {})
    try {
      await vi.waitFor(() => expect(sockets).toHaveLength(1))
      const [socket] = sockets
      socket.onopen?.({})
      expect(socket.send.mock.calls.map(([text]) => frameKind(text).kind)).toEqual(['hello'])
      now = 1050
      const draining = admission.close()
      socket.onmessage?.({ data: encodeServerMessage({
        type: 'welcome', v: 1, role: 'spectator', seq: 0, serverTime: Date.now(), capabilities: {},
        snapshot: { room: { id: 'room', status: 'lobby' }, players: [] }, chat: [],
      }) })
      await Promise.resolve()
      expect(socket.send.mock.calls.map(([text]) => frameKind(text).kind)).toEqual(['hello'])
      expect(socket.close).toHaveBeenCalledOnce()
      await draining
      expect(record.mock.calls.some(([event]) => event.type === 'joined')).toBe(false)
    } finally {
      await stopSimulatedPlayer(client)
      await admission.close()
    }
  })

  it('aborts and drains a pending ticket fetch before admission closes', async () => {
    const admission = createPlayerAdmission(Infinity)
    let ticketSignal: AbortSignal | null | undefined
    let finishFetch!: () => void
    const fetchTicket = vi.fn<typeof fetch>((_input, init) => new Promise((_resolve, reject) => {
      ticketSignal = init?.signal
      finishFetch = () => reject(new DOMException('Canceled', 'AbortError'))
    }))
    const { client, sockets } = simulatedPlayer(admission, { fetch: fetchTicket })
    const started = admission.start(0, () => null, () => client.start())
    void started.catch(() => {})
    try {
      await vi.waitFor(() => expect(fetchTicket).toHaveBeenCalledOnce())
      const onDrained = vi.fn()
      const draining = admission.close().then(onDrained)
      expect(ticketSignal?.aborted).toBe(true)
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(onDrained).not.toHaveBeenCalled()
      finishFetch()
      await draining
      expect(fetchTicket).toHaveBeenCalledOnce()
      expect(sockets).toHaveLength(0)
    } finally {
      finishFetch?.()
      await stopSimulatedPlayer(client)
    }
  })

  it('cancels a scheduled join and drains preparation that finishes after the deadline', async () => {
    let now = 1000
    let releaseImport!: () => void
    const imported = new Promise<void>((resolve) => { releaseImport = resolve })
    const admission = createPlayerAdmission(1050, () => now)
    const prepareScheduled = vi.fn()
    const admit = vi.fn()

    const scheduled = admission.start(60_000, prepareScheduled, admit)
    const importing = admission.start(0, () => imported, admit)
    await Promise.resolve()
    now = 1050
    const onDrained = vi.fn()
    const draining = admission.close().then(onDrained)
    await scheduled
    expect(prepareScheduled).not.toHaveBeenCalled()
    expect(onDrained).not.toHaveBeenCalled()
    releaseImport()
    await Promise.all([importing, draining])
    expect(admit).not.toHaveBeenCalled()
    expect(onDrained).toHaveBeenCalledOnce()
  })

  it('rejects a completed preparation at the deadline even before shutdown runs', async () => {
    let now = 1000
    const admission = createPlayerAdmission(1050, () => now)
    const admit = vi.fn()
    await admission.start(0, () => { now = 1050 }, admit)
    expect(admit).not.toHaveBeenCalled()
    await admission.close()
  })
})

describe.runIf(process.env.MP_ROOM_DO_LOAD_E2E === '1')('fixture bindings in workerd', () => {
  it('uses synthetic bindings even when Wrangler is configured to inherit the process environment', async () => {
    vi.stubEnv('CLOUDFLARE_INCLUDE_PROCESS_ENV', 'true')
    vi.stubEnv('CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV', 'true')
    vi.stubEnv('MP_TICKET_SECRET_PREVIOUS', 'synthetic-local-previous')
    vi.stubEnv('MP_ADMIN_SECRET', 'synthetic-local-unrelated')
    vi.stubEnv('SUPABASE_URL', 'http://127.0.0.1:9999')
    let fixture: Awaited<ReturnType<typeof startFixtureHarness>> | undefined
    try {
      fixture = await startFixtureHarness()
      const api = await fixture.harness.getWorker().getEnv()
      const rooms = await fixture.harness.getWorker(fixture.roomsName).getEnv()
      expect(api.SUPABASE_URL === 'http://127.0.0.1:9').toBe(true)
      expect(api.MP_TICKET_SECRET === fixture.secret && rooms.MP_TICKET_SECRET === fixture.secret).toBe(true)
      for (const env of [api, rooms]) {
        expect(Object.hasOwn(env, 'MP_TICKET_SECRET_PREVIOUS')).toBe(false)
        expect(Object.hasOwn(env, 'MP_ADMIN_SECRET')).toBe(false)
      }
      expect(Object.hasOwn(rooms, 'SUPABASE_URL')).toBe(false)
    } finally {
      await fixture?.close()
      vi.unstubAllEnvs()
    }
  }, 30_000)
})

// Over 2 minutes of broadcasts, so it is not part of the whole suite: `npm run mp:check` runs it
// (scripts/mp-workers.mjs sets MP_ROOM_DO_LOAD_E2E), and so does
// `MP_ROOM_DO_LOAD_E2E=1 npx vitest run tests/mp-room-do-load.test.ts`.
describe.runIf(process.env.MP_ROOM_DO_LOAD_E2E === '1')('a small room through the driver, in workerd', () => {
  let outDir = ''
  afterAll(() => {
    if (outDir) rmSync(outDir, { recursive: true, force: true })
  })

  it('reports the players admitted before the deadline and cancels the scheduled join', async () => {
    const kind = { competition: 'copaamerica', league: 'copaamerica', mode: 'copaamerica', capacity: 16 }
    const pool = await roomPoolFile(kind, leagueEngineVersionAtStart(kind.league, activeEngineVersion()))
    const dir = mkdtempSync(join(tmpdir(), 'mp-room-do-load-deadline-'))
    const input = { competition: 'copaamerica', clients: 2, joinWindowS: 60, maxMinutes: 0.03, lingerS: 0, label: 'deadline' }
    const config = doConfig(input, MULTIPLAYER_ROOM_SIZES)
    expect(playerPlan(config, input.joinWindowS, mulberry32)[1].offsetMs).toBeGreaterThan(8_000)
    try {
      const result = await runDoLoad(input, { outDir: dir, poolText: pool.body })
      expect(result.outcome).toMatchObject({ finished: false, joined: 1 })
      expect(result.sockets).toMatchObject({ connections: 1, welcomed: 1 })
      expect(result.rooms[0].observer).toMatchObject({ status: 'lobby', humans: 1 })
      const report = JSON.parse(readFileSync(join(dir, 'room-load-do-2x1-deadline.json'), 'utf8'))
      expect(report.outcome).toEqual(result.outcome)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)

  // The smallest format a room has: 16 seats and 6 rounds. A round cannot be shorter than its
  // broadcast (90 minutes at 60 ms a minute, more with extra time and a shootout, plus the hold of
  // each goal: 15 to 45 s a round), which is the 2 minutes and a bit this test takes.
  it('plays 2 humans and 14 CPU seats from the lobby to the end, cuts one socket in a round and sees it come back', async () => {
    const kind = { competition: 'copaamerica', league: 'copaamerica', mode: 'copaamerica', capacity: 16 }
    const pool = await roomPoolFile(kind, leagueEngineVersionAtStart(kind.league, activeEngineVersion()))
    const progress: string[] = []
    outDir = mkdtempSync(join(tmpdir(), 'mp-room-do-load-'))
    const result = await runDoLoad({
      competition: 'copaamerica',
      clients: 2,
      joinWindowS: 1,
      lobbyDwellS: 0,
      afkShare: 0,
      autoReadyShare: 1,
      chatMeanS: 6,
      lingerS: 1,
      maxMinutes: 4,
      pickDelayMs: [30, 80],
      dropShare: 0.5,
      dropAt: 'matches',
      dropAfterS: 2,
      label: 'test',
    }, { outDir, poolText: pool.body }, (line: string) => progress.push(line))

    // The room ended, as its players and as a socket that comes afterwards read it.
    expect(result.rooms).toHaveLength(1)
    expect(result.rooms[0]).toMatchObject({ finalStatus: 'finished', joined: 2, capacity: 16 })
    expect(result.rooms[0].observer).toMatchObject({ status: 'finished', humans: 2, cpus: 14 })
    expect(result.rooms[0].finalRound).toBeGreaterThanOrEqual(3)
    expect(result.outcome).toMatchObject({ finished: true, joined: 2, sweptSeats: 0 })
    expect(Object.keys(result.rooms[0].phaseSeconds)).toEqual(['lobby', 'draft', 'matches', 'end'])
    expect(progress).toContain('room 1: end')

    // Every step of a player went through the app's client and was timed.
    const calls = (rows: { action: string; phase: string; calls: number; unexpectedErrors: number }[], action: string) => rows.find((row) => row.action === action && row.phase === 'all')
    for (const action of ['join_room', 'start_draft', 'confirm_draft', 'start_live_round', 'mark_live_ready', 'leave_room', 'fixture:ticket_sign']) {
      expect(calls(result.client, action), action).toMatchObject({ unexpectedErrors: 0 })
      expect(calls(result.client, action)?.calls, action).toBeGreaterThan(0)
    }
    expect(calls(result.client, 'join_room')?.calls).toBe(2)
    expect(calls(result.client, 'confirm_draft')?.calls).toBe(2)
    expect(calls(result.commands, 'join_seat')?.calls).toBe(2)
    expect(calls(result.commands, 'confirm_draft')).toMatchObject({ calls: 2, unexpectedErrors: 0 })
    expect(calls(result.commands, 'ready')?.calls).toBeGreaterThanOrEqual(result.rooms[0].finalRound)
    expect(result.client.reduce((sum: number, row: { phase: string; unexpectedErrors: number }) => sum + (row.phase === 'all' ? row.unexpectedErrors : 0), 0)).toBe(0)
    expect(result.commandsUnanswered).toBe(0)

    // The socket that was cut came back by itself, with a new ticket.
    expect(progress).toContain('room 1: reconnect scenario, 1 of 1 planned sockets cut')
    expect(result.reconnects.drop).toMatchObject({ planned: 1, cut: 1 })
    expect(result.reconnects.rows).toHaveLength(1)
    expect(result.reconnects.rows[0]).toMatchObject({ cause: 'cut by the driver (a network that went away)', count: 1, recovered: 1, notRecovered: 0 })
    expect(result.reconnects.rows[0].max).toBeLessThan(10_000)
    expect(result.sockets).toMatchObject({ connections: 3, welcomed: 3 })
    expect(calls(result.client, 'fixture:ticket_sign')?.calls).toBe(3)
    expect(result.sockets.totals.bytesIn).toBeGreaterThan(result.sockets.totals.bytesOut)
    expect(result.sockets.frames.find((row: { kind: string }) => row.kind === 'welcome')).toMatchObject({ direction: 'in', frames: 3 })

    // Every round reached both sockets, and the room's events were timed.
    const rounds = result.fanout.filter((row: { event: string }) => row.event === 'round')
    expect(rounds.reduce((sum: number, row: { events: number }) => sum + row.events, 0)).toBe(result.rooms[0].finalRound)
    expect(result.transitions.map((row: { key: string }) => row.key)).toEqual(expect.arrayContaining(['drafting:0', 'live:1', `finished:${result.rooms[0].finalRound}`]))

    // The server side, from the Workers' own logs: the sockets went through mp-api's route, and
    // with no database every effect waits in its room, the results of the room included.
    const server = result.server
    if (!server?.workerd) throw new Error('no server summary')
    expect(server.routes).toEqual([expect.objectContaining({ route: 'room-ws', statuses: { 101: 4 } })])
    expect(server.effects).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'room_results', outcome: 'retry', error: 'db-unavailable' }),
      expect.objectContaining({ kind: 'round_played', outcome: 'retry', error: 'db-unavailable' }),
    ]))
    expect(server.effects.every((row: { outcome: string }) => row.outcome === 'retry')).toBe(true)
    expect(server.workerd.cpuSeconds).toBeGreaterThan(0)
    expect(verdictDo(result).reasons.filter((reason: string) => !reason.includes('generator'))).toEqual([])

    // What it wrote: the result and its report, with no account in them.
    const json = readFileSync(join(outDir, 'room-load-do-2x1-test.json'), 'utf8')
    const report = readFileSync(join(outDir, 'room-load-do-2x1-test.md'), 'utf8')
    expect(JSON.parse(json).kind).toBe('mp-room-do-load')
    expect(report).toContain('## 2 players x 1 room, copaamerica, Durable Object rooms (fixture) (test)')
    for (const text of [json, report, progress.join('\n')]) {
      expect(text).not.toMatch(/00000000-0000-4000-8000-0000000000/)
      expect(text).not.toMatch(/fixture-[0-9a-f]{8}-/)
    }
  }, 240_000)
})
