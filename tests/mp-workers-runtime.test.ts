// The two multiplayer Workers in the real Workers runtime (workerd), started from their own
// wrangler.jsonc. The unit tests call the handlers in Node; this file is the proof that the same
// code bundles and behaves in the runtime it deploys to: the WebCrypto ES256 check, the local KV,
// rate limit and Analytics Engine bindings, the Durable Object class with its migration, and the
// service bindings of the rooms to mp-api's entrypoints (RoomAuth, and RoomEffects for the outbox).
//
// It also bundles every environment of both Workers with `wrangler deploy --dry-run`, which
// validates the config and writes nothing to Cloudflare (no login, no network).
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestHarness } from 'wrangler'
import { CLIENT_BUILD_ID } from '../src/clientBuild'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { createTestSigner, supabaseClaims, TEST_USER_ID } from './mp-api-jwt'
import type { TestSigner } from './mp-api-jwt'
import { newRoomTicketNonce, signRoomTicket } from '../supabase/functions/_shared/mpCore/roomTicket.ts'
import { ROOM_DRAFT_SWEEP_MS, ROOM_ROUND_START_TIMEOUT_MS, createRoom, reduceRoom, type RoomInput, type RoomState } from '../supabase/functions/_shared/mpCore/room.ts'
import { buildRoomAutoDrafts, readReplayPoolFile } from '../supabase/functions/_shared/multiplayerAutoDrafts.ts'
import { roomDeps, roomDepsWith, roomEngine } from '../workers/mp-rooms/src/roomDeps.ts'
import { replayPoolPinnedPath } from '../workers/mp-rooms/src/roomPools.ts'
import { ROOM_UPGRADES_PER_CLIENT_BURST, ROOM_UPGRADES_PER_CLIENT_PER_SECOND } from '../workers/mp-rooms/src/roomSockets.ts'
import { ROOM_ID, U, actor, confirmAll, lobbyOfThree } from './mpRoomHarness'
import { honestConfirm, roomPoolFile } from './mpRoomPools'

const rootDir = resolve(import.meta.dirname, '..')
const MP_API_CONFIG = resolve(rootDir, 'workers/mp-api/wrangler.jsonc')
const MP_ROOMS_CONFIG = resolve(rootDir, 'workers/mp-rooms/wrangler.jsonc')
// A fake ticket secret for the Workers started here (the deployed ones get theirs with `wrangler
// secret put`).
const WORKERS_SECRET = 'test-secret-workers-0123456789-abcdefgh'

// A client's whole upgrade burst, then upgrades of the same client until RoomDO refuses one: the
// refusal. The bucket refills ROOM_UPGRADES_PER_CLIENT_PER_SECOND upgrades a second on RoomDO's
// clock, so a burst slowed down by a loaded machine (CI runs three test files at once) earns that
// many more before the 429. Each upgrade let through after the burst must be paid by the time
// spent since the burst began, read before its first upgrade: more than that, and the bucket is
// not the one the burst emptied (another key per address, or no bucket), which fails here.
// (The fixture's fetch answers miniflare's Response, mp-api's harness the global one: only what both have.)
interface UpgradeAnswer { status: number; json(): Promise<unknown> }
async function refusedAfterBurst<T extends UpgradeAnswer>(upgrade: (index: number) => Promise<T>, after: (index: number) => Promise<T>): Promise<T> {
  const startedAt = performance.now()
  const statuses: number[] = []
  for (let index = 0; index < ROOM_UPGRADES_PER_CLIENT_BURST; index += 1) statuses.push((await upgrade(index)).status)
  expect(statuses.every((status) => status === 101)).toBe(true)
  for (let extra = 0; ; extra += 1) {
    const response = await after(extra)
    if (response.status !== 101) return response
    const refilled = Math.floor(((performance.now() - startedAt) * ROOM_UPGRADES_PER_CLIENT_PER_SECOND) / 1000)
    expect(extra + 1, 'upgrades past the burst, more than the refill since it began').toBeLessThanOrEqual(refilled)
  }
}

describe('multiplayer Workers in workerd', () => {
  let signer: TestSigner
  let jwksServer: Server
  let jwksRequests = 0
  let supabaseUrl = ''
  // Both Workers in one runtime: mp-api binds RoomDO of mp-rooms (ROOMS) and mp-rooms binds mp-api's
  // RoomAuth and RoomEffects entrypoints (MP_AUTH, EFFECTS), and workerd refuses to start either
  // without the other. `fetch` goes to mp-api, the first.
  let api: ReturnType<typeof createTestHarness>
  let rooms: ReturnType<ReturnType<typeof createTestHarness>['getWorker']>

  beforeAll(async () => {
    signer = await createTestSigner()
    // A stand-in for Supabase Auth: it serves the JWKS document and nothing else.
    jwksServer = createServer((req, res) => {
      if (req.url === '/auth/v1/.well-known/jwks.json') {
        jwksRequests += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(signer.jwks))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((done) => jwksServer.listen(0, '127.0.0.1', done))
    supabaseUrl = `http://127.0.0.1:${(jwksServer.address() as AddressInfo).port}`

    api = createTestHarness({
      workers: [
        { configPath: MP_API_CONFIG, env: 'staging', vars: { SUPABASE_URL: supabaseUrl, MP_TICKET_SECRET: WORKERS_SECRET } },
        { configPath: MP_ROOMS_CONFIG, env: 'staging', vars: { MP_TICKET_SECRET: WORKERS_SECRET } },
      ],
    })
    await api.listen()
    rooms = api.getWorker('mp-rooms-staging')
    // The room routes answer only under a DO runtime. Each isolate keeps the flags 30 s, so the
    // flag is set before any request reads them.
    const flags = (await api.getWorker<{ FLAGS: KVNamespace }>().getEnv()).FLAGS
    await flags.put('MP_ROOM_RUNTIME', 'do-staff')
    // The create route picks only the staff under do-staff: the test account is one.
    await flags.put('MP_ROOM_STAFF', TEST_USER_ID)
  })

  afterAll(async () => {
    await api?.close()
    await new Promise<void>((done) => jwksServer.close(() => done()))
  })

  it('mp-api answers the probe with this build and engine', async () => {
    const response = await api.fetch(`/v1/probe?engineFingerprint=${ENGINE_FINGERPRINT}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json() as Record<string, unknown>
    expect(body).toMatchObject({
      ok: true,
      service: 'mp-api',
      env: 'staging',
      clientBuildId: CLIENT_BUILD_ID,
      engineFingerprint: ENGINE_FINGERPRINT,
    })
    expect(Number.isInteger(body.engineVersion)).toBe(true)
  })

  it('mp-api verifies an ES256 Supabase token with the published keys, and reads them once', async () => {
    const token = await signer.sign(supabaseClaims(`${supabaseUrl}/auth/v1`, Date.now()))
    const first = await api.fetch('/v1/whoami', { headers: { authorization: `Bearer ${token}` } })
    expect(first.status).toBe(200)
    expect(await first.json()).toMatchObject({ ok: true, userId: TEST_USER_ID, isAnonymous: false })

    const second = await api.fetch('/v1/whoami', { headers: { authorization: `Bearer ${token}` } })
    expect(second.status).toBe(200)
    expect(jwksRequests).toBe(1)
  })

  it('mp-api refuses a missing token and a token signed by another key', async () => {
    const missing = await api.fetch('/v1/whoami')
    expect(missing.status).toBe(401)
    expect(await missing.json()).toEqual({ ok: false, error: 'missing-token' })

    const stranger = await createTestSigner(signer.kid)
    const forged = await stranger.sign(supabaseClaims(`${supabaseUrl}/auth/v1`, Date.now()))
    const refused = await api.fetch('/v1/whoami', { headers: { authorization: `Bearer ${forged}` } })
    expect(refused.status).toBe(401)
    expect(await refused.json()).toEqual({ ok: false, error: 'invalid-token' })
  })

  it('mp-api loads the read API (postgres.js under nodejs_compat) and keeps it off by default', async () => {
    // The local FLAGS namespace is empty, so MP_READ_API reads as off: the route answers before any
    // database work, which this config could not do anyway (no Hyperdrive binding until the first
    // deploy of the read API).
    const response = await api.fetch('/v1/rankings/season?page=0')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, error: 'read-api-off' })
    const bad = await api.fetch('/v1/rankings/season?page=50')
    expect(bad.status).toBe(400)
  })

  it('mp-api echoes only an allowed origin', async () => {
    const site = await api.fetch('/v1/probe', { headers: { origin: 'https://38zero.com.br' } })
    expect(site.headers.get('access-control-allow-origin')).toBe('https://38zero.com.br')
    const other = await api.fetch('/v1/probe', { headers: { origin: 'https://example.com' } })
    expect(other.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('mp-rooms starts with the RoomDO class and exposes no route', async () => {
    const response = await rooms.fetch('/')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ ok: false, error: 'not-found' })
  })

  // The room routes of mp-api in front of the real RoomDO of mp-rooms.
  type RoomCreate = { create(init: unknown): Promise<{ committed: boolean; error: string | null }> }
  async function roomOn(code: string): Promise<void> {
    const env = await api.getWorker<{ ROOMS: DurableObjectNamespace }>().getEnv()
    const init = { id: ROOM_ID, code, visibility: 'public', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 4, seed: 7, engineVersion: 8, settings: {}, creator: actor('creator') }
    const room = env.ROOMS.getByName(code) as unknown as RoomCreate
    expect(await room.create(init)).toMatchObject({ committed: true, error: null })
  }

  it('mp-api forwards a room\'s WebSocket to RoomDO: a signed ticket gets a welcome', async () => {
    await roomOn('WSA2345')
    const { url } = await api.listen()
    const iat = Math.floor(Date.now() / 1000)
    const ticket = await signRoomTicket({ userId: U.bia, code: 'WSA2345', iat, exp: iat + 3600, nonce: newRoomTicketNonce(), displayName: 'Bia', member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0 }, WORKERS_SECRET)
    const socket = new WebSocket(new URL('/v1/rooms/WSA2345/ws', url).toString().replace(/^http/, 'ws'))
    const frames: Record<string, unknown>[] = []
    socket.addEventListener('message', (event) => { frames.push(JSON.parse(String(event.data))) })
    await new Promise<void>((done, fail) => {
      socket.addEventListener('open', () => done())
      socket.addEventListener('error', () => fail(new Error('socket error')))
    })
    socket.send(JSON.stringify({ type: 'hello', v: 1, ticket, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) }))
    const deadline = Date.now() + 10_000
    while (frames.length === 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50))
    expect(frames[0]).toMatchObject({ type: 'welcome', role: 'spectator' })
    socket.close(1000, 'done')
  })

  it('RoomDO answers mp-api\'s seat check (seatHeld, the ticket at the join limit): a seat the room holds, not the directory', async () => {
    // The QA case of #313, in the runtime: the seat lives in the room the moment it is taken, while
    // its member row waits for the outbox (no writer here: the directory never gets it).
    const code = 'SEA2345'
    const roomId = '33333333-3333-4333-8333-333333333302'
    const env = await api.getWorker<{ ROOMS: DurableObjectNamespace }>().getEnv()
    const init = { id: roomId, code, visibility: 'public', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 4, seed: 7, engineVersion: 8, settings: {}, creator: actor('creator') }
    expect(await (env.ROOMS.getByName(code) as unknown as RoomCreate).create(init)).toMatchObject({ committed: true, error: null })
    const seatHeld = (userId: unknown) => (env.ROOMS.getByName(code) as unknown as { seatHeld(userId: unknown): Promise<unknown> }).seatHeld(userId)
    // The host holds its seat from the create on; an account never seated holds none.
    expect(await seatHeld(U.creator)).toBe(true)
    expect(await seatHeld(U.bia)).toBe(false)
    expect(await seatHeld(42)).toBe(false)
    // A code no room has: no seat (and nothing written, the fixture test below).
    expect(await (env.ROOMS.getByName('NOS2345') as unknown as { seatHeld(userId: string): Promise<unknown> }).seatHeld(U.creator)).toBe(false)

    const { url } = await api.listen()
    const iat = Math.floor(Date.now() / 1000)
    async function command(userId: string, op: string): Promise<Record<string, unknown> | undefined> {
      const ticket = await signRoomTicket({ userId, code, iat, exp: iat + 3600, nonce: newRoomTicketNonce(), displayName: 'Bia', member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0 }, WORKERS_SECRET)
      const socket = new WebSocket(new URL(`/v1/rooms/${code}/ws`, url).toString().replace(/^http/, 'ws'))
      const frames: Record<string, unknown>[] = []
      socket.addEventListener('message', (event) => { frames.push(JSON.parse(String(event.data))) })
      await new Promise<void>((done, fail) => {
        socket.addEventListener('open', () => done())
        socket.addEventListener('error', () => fail(new Error('socket error')))
      })
      socket.send(JSON.stringify({ type: 'hello', v: 1, ticket, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) }))
      const id = crypto.randomUUID()
      let deadline = Date.now() + 10_000
      while (!frames.some((frame) => frame.type === 'welcome') && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50))
      socket.send(JSON.stringify({ type: 'cmd', id, op, args: {} }))
      deadline = Date.now() + 10_000
      while (!frames.some((frame) => frame.type === 'ack' && frame.id === id) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50))
      socket.close(1000, 'done')
      return frames.find((frame) => frame.type === 'ack' && frame.id === id)
    }
    // A player seated by join_seat: a seat at once.
    expect(await command(U.bia, 'join_seat')).toMatchObject({ ok: true })
    expect(await seatHeld(U.bia)).toBe(true)
    // A seat given up with leave is none: coming back is a new join, host or not.
    expect(await command(U.bia, 'leave')).toMatchObject({ ok: true })
    expect(await seatHeld(U.bia)).toBe(false)
    // Taken again, held again.
    expect(await command(U.bia, 'join_seat')).toMatchObject({ ok: true })
    expect(await seatHeld(U.bia)).toBe(true)
    expect(await command(U.creator, 'leave')).toMatchObject({ ok: true })
    expect(await seatHeld(U.creator)).toBe(false)
    expect(await seatHeld(U.bia)).toBe(true)
  })

  it('mp-api passes the client address through to RoomDO, which counts an IPv6 client by its /64', async () => {
    await roomOn('IPA2345')
    const upgrade = (address: string) => api.fetch('/v1/rooms/IPA2345/ws', { headers: { upgrade: 'websocket', 'cf-connecting-ip': address } })
    // One IPv4 address: the burst of a whole room, then 429 from RoomDO; another address goes on.
    const refused = await refusedAfterBurst(() => upgrade('198.51.100.7'), () => upgrade('198.51.100.7'))
    expect(refused.status).toBe(429)
    expect(await refused.json()).toEqual({ ok: false, error: 'rate-limited' })
    expect((await upgrade('198.51.100.8')).status).toBe(101)
    // One /64: any address in it shares the bucket (the burst and the refusal come from different
    // addresses of it); the next /64 has its own.
    const refusedBlock = await refusedAfterBurst(
      (index) => upgrade(`2001:db8:1:1::${(index + 1).toString(16)}`),
      (extra) => upgrade(`2001:db8:1:1:ffff:ffff:ffff:${(0xffff - extra).toString(16)}`),
    )
    expect(refusedBlock.status).toBe(429)
    expect((await upgrade('2001:db8:1:2::1')).status).toBe(101)
    // The address is never logged.
    const logged = JSON.stringify(api.getLogs())
    for (const address of ['198.51.100.7', '2001:db8:1:1', '2001:db8:1:2']) expect(logged).not.toContain(address)
  })

  it('the create route reads MP_ROOM_STAFF: another account gets room-runtime-off, a staff account reaches the writer (none here: 503, no room)', async () => {
    const create = async (sub: string) => api.fetch('/v1/rooms', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await signer.sign(supabaseClaims(`${supabaseUrl}/auth/v1`, Date.now(), { sub }))}`,
        'content-type': 'application/json',
        'cf-connecting-ip': '198.51.100.20',
      },
      body: JSON.stringify({ competition: 'worldcup', visibility: 'public', capacity: 48, clientRequestId: 'workerd-create-1' }),
    })
    const other = await create(U.bia)
    expect(other.status).toBe(404)
    expect(await other.json()).toEqual({ ok: false, error: 'room-runtime-off' })
    const staff = await create(TEST_USER_ID)
    expect(staff.status).toBe(503)
    expect(await staff.json()).toEqual({ ok: false, error: 'db-unavailable' })
    const logged = JSON.stringify(api.getLogs())
    expect(logged).not.toContain(TEST_USER_ID)
    expect(logged).not.toContain('workerd-create-1')
  })

  it('the lobby lists answer in workerd: the edge cache is read, no reader binding here is 503, /mine needs a token', async () => {
    const list = await api.fetch('/v1/rooms/public', { headers: { 'cf-connecting-ip': '198.51.100.21', origin: 'https://38zero.com.br' } })
    expect(list.status).toBe(503)
    expect(await list.json()).toEqual({ ok: false, error: 'db-unavailable' })
    expect(list.headers.get('access-control-allow-origin')).toBe('https://38zero.com.br')
    expect((await api.fetch('/v1/rooms/mine', { headers: { 'cf-connecting-ip': '198.51.100.21' } })).status).toBe(401)
    const mine = await api.fetch('/v1/rooms/mine', {
      headers: { authorization: `Bearer ${await signer.sign(supabaseClaims(`${supabaseUrl}/auth/v1`, Date.now()))}`, 'cf-connecting-ip': '198.51.100.21' },
    })
    expect(mine.status).toBe(503)
    expect(await mine.json()).toEqual({ ok: false, error: 'db-unavailable' })
    expect((await api.fetch('/v1/rooms/public', { method: 'POST', headers: { 'cf-connecting-ip': '198.51.100.21' } })).status).toBe(405)
  })

  it('a code no room has gets 404 through mp-api (RoomDO writes nothing for it: the fixture test below)', async () => {
    const response = await api.fetch('/v1/rooms/NOR2345/ws', { headers: { upgrade: 'websocket', 'cf-connecting-ip': '198.51.100.9' } })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ ok: false, error: 'room-not-found' })
  })

  it('mp-rooms reaches mp-api\'s RoomAuth entrypoint through MP_AUTH', async () => {
    const env = await rooms.getEnv() as unknown as { MP_AUTH: { roomAccountAuth(userIds: string[]): Promise<unknown[]>; subscribeReport(roomId: string, userId: string): Promise<unknown> } }
    expect(await env.MP_AUTH.roomAccountAuth([])).toEqual([])
    // No Hyperdrive here: it refuses to answer rather than guess.
    let refusal: unknown = null
    try {
      await env.MP_AUTH.roomAccountAuth([U.bia])
    } catch (error) {
      refusal = error
    }
    expect(String(refusal)).toContain('room-auth: db unavailable')
    expect(await env.MP_AUTH.subscribeReport(ROOM_ID, U.bia)).toBeNull()
  })

  it('the alarm of a room sends its outbox through EFFECTS to mp-api, which has no writer here: a retry on both sides, nothing dropped', async () => {
    // A room id of its own: the logs of the harness hold the lines of every room of this file.
    const roomId = '33333333-3333-4333-8333-333333333301'
    const env = await api.getWorker<{ ROOMS: DurableObjectNamespace }>().getEnv()
    const init = { id: roomId, code: 'SNK2345', visibility: 'public', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 4, seed: 7, engineVersion: 8, settings: {}, creator: actor('creator') }
    expect(await (env.ROOMS.getByName('SNK2345') as unknown as RoomCreate).create(init)).toMatchObject({ committed: true, error: null })
    // The creator's seat is the room's first effect, and the create sets the alarm for now.
    const effectId = `${roomId}:1`
    const linesOf = (marker: string) => api.getLogs()
      .map((log) => log.message)
      .filter((line) => line.includes(`"effectId":"${effectId}"`) && line.includes(marker))
      .map((line) => JSON.parse(line.slice(line.indexOf('{'))) as Record<string, unknown>)
    const deadline = Date.now() + 15_000
    while (linesOf('"message":"effect-retry"').length === 0) {
      if (Date.now() > deadline) throw new Error('the alarm never attempted the row')
      await new Promise((done) => setTimeout(done, 100))
    }
    // mp-api took the envelope and had no database to write it to.
    expect(linesOf('"evt":"mp-room-effect"')[0]).toEqual({ evt: 'mp-room-effect', effectId, kind: 'seat_claimed', seq: 1, attempt: 1, outcome: 'retry', error: 'db-unavailable' })
    // The room got that answer (not its own `sink-unavailable`, nor a failed call) and keeps the row for its next retry.
    expect(linesOf('"message":"effect-retry"')[0]).toEqual({ source: 'mp-rooms', level: 'warn', message: 'effect-retry', effectId, kind: 'seat_claimed', attempts: 1, error: 'db-unavailable' })
    // Never an account id in a log of either Worker.
    const logged = api.getLogs().map((log) => log.message).join('\n')
    for (const account of Object.values(U)) expect(logged).not.toContain(account)
  })

  it('RoomEffects answers through the service binding: retry for a bad envelope or no writer (directory, game and chat effects), never ok:false', async () => {
    const env = await rooms.getEnv() as unknown as { EFFECTS: { apply(envelope: unknown): Promise<unknown> } }
    const seat = { id: `${ROOM_ID}:3`, seq: 3, kind: 'seat_claimed', attempt: 1, roomCode: 'ABC2345', effect: { id: `${ROOM_ID}:3`, kind: 'seat_claimed', roomId: ROOM_ID, userId: U.ana, seatId: '00000000-0000-4000-8000-000000000042' } }
    expect(await env.EFFECTS.apply(seat)).toEqual({ status: 'retry', error: 'db-unavailable' })
    expect(await env.EFFECTS.apply({ ...seat, seq: 4 })).toEqual({ status: 'retry', error: 'bad-envelope' })
    expect(await env.EFFECTS.apply(null)).toEqual({ status: 'retry', error: 'bad-envelope' })
    // An empty chat effect or result is refused field by field.
    const emptyReport = { ...seat, kind: 'chat_report', effect: { id: seat.id, kind: 'chat_report', roomId: ROOM_ID } }
    expect(await env.EFFECTS.apply(emptyReport)).toEqual({ status: 'retry', error: 'bad-envelope' })
    // A sound report and moderation reach the chat code in workerd (the name cleaning of the report)
    // and wait for the writer that is not bound here.
    const context = [{ display_name: 'Ana', body: 'oi', created_at: '2026-11-27T10:00:00.000Z' }]
    const report = { ...seat, kind: 'chat_report', effect: { id: seat.id, kind: 'chat_report', roomId: ROOM_ID, roomCode: 'ABC2345', reporterUserId: U.bia, reason: 'spam', reasonDetail: null, message: { id: '00000000-0000-4000-8000-000000000051', seatId: '00000000-0000-4000-8000-000000000042', authorUserId: U.ana, displayName: 'Ana', body: 'oi', createdAt: 1_795_000_000_000 }, context } }
    expect(await env.EFFECTS.apply(report)).toEqual({ status: 'retry', error: 'db-unavailable' })
    const moderation = { ...seat, kind: 'chat_moderate', effect: { id: seat.id, kind: 'chat_moderate', roomId: ROOM_ID, roomCode: 'ABC2345', actorUserId: U.bia, actorRole: 'moderator', targetUserId: U.ana, targetSeatId: '00000000-0000-4000-8000-000000000042', at: Date.now(), action: 'ban', banHours: 1, permanent: false, reason: null, context: context.map((line) => ({ ...line, is_target: true })) } }
    expect(await env.EFFECTS.apply(moderation)).toEqual({ status: 'retry', error: 'db-unavailable' })
    const empty = { ...seat, kind: 'room_results', effect: { id: seat.id, kind: 'room_results', roomId: ROOM_ID } }
    expect(await env.EFFECTS.apply(empty)).toEqual({ status: 'retry', error: 'bad-envelope' })
    // A sound room_results and round_played reach the settlement code in workerd (the public keys
    // of the head-to-head rows, the payload hash), and wait for the writer that is not bound here.
    const players = [{ seatId: '00000000-0000-4000-8000-000000000042', userId: U.ana, displayName: 'Ana', isMember: false, average: 80, slot: 1 }, { seatId: '00000000-0000-4000-8000-000000000043', userId: U.bia, displayName: 'Bia', isMember: true, average: 79, slot: 2 }]
    const liveState = { roundNumber: 2, createdAt: '2026-11-27T10:00:00.000Z', engineVersion: ENGINE_VERSION, tournamentComplete: true, championPlayerId: players[0].seatId, fixtures: [{ id: 'm1', homePlayerId: players[0].seatId, awayPlayerId: players[1].seatId, homeGoals: 1, awayGoals: 0 }], table: [] }
    const results = { ...seat, kind: 'room_results', effect: { id: seat.id, kind: 'room_results', roomId: ROOM_ID, roomCode: 'ABC2345', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', visibility: 'private', engineVersion: ENGINE_VERSION, createdAt: 1_795_000_000_000, startedAt: 1_795_000_060_000, finishedAt: 1_795_000_900_000, settings: { stars: false, encyclopedia: false }, players, liveState } }
    expect(await env.EFFECTS.apply(results)).toEqual({ status: 'retry', error: 'db-unavailable' })
    const round = { ...seat, kind: 'round_played', effect: { id: seat.id, kind: 'round_played', roomId: ROOM_ID, competition: 'brasileirao', engineVersion: ENGINE_VERSION, round: 2, players, liveState } }
    expect(await env.EFFECTS.apply(round)).toEqual({ status: 'retry', error: 'db-unavailable' })
  })

  it('mp-api serves RoomEffects on no route: the sink is reachable only through a binding', async () => {
    for (const path of ['/RoomEffects', '/v1/effects', '/v1/rooms/effects', '/v1/rooms/SNK2345/effects']) {
      const response = await api.fetch(path, { method: 'POST', body: '{}' })
      expect(response.status, path).toBe(404)
    }
  })

  it('the cron of mp-api runs the deletion queue in workerd: no writer here, so nothing is claimed and the line says so', async () => {
    const linesOf = () => api.getLogs()
      .map((log) => String(log.message))
      .filter((line) => line.includes('"evt":"mp-room-account-deletions"'))
      .map((line) => JSON.parse(line.slice(line.indexOf('{'))) as Record<string, unknown>)
    expect(linesOf()).toEqual([])
    const result = await api.getWorker().scheduled({ cron: '* * * * *', scheduledTime: new Date() })
    expect(result.outcome).toBe('ok')
    const deadline = Date.now() + 15_000
    while (linesOf().length === 0) {
      if (Date.now() > deadline) throw new Error('the cron never logged its run')
      await new Promise((done) => setTimeout(done, 100))
    }
    expect(linesOf()).toEqual([{ evt: 'mp-room-account-deletions', level: 'warn', outcome: 'db-unavailable', claimed: 0, delivered: 0, failed: 0 }])
  })
})

describe('RoomDO persistence in workerd', () => {
  const configPath = resolve(rootDir, 'tests/fixtures/mp-room-workerd/wrangler.json')
  const fixture = createTestHarness({ workers: [{ configPath }] })
  beforeAll(async () => { await fixture.listen() })
  afterAll(async () => { await fixture.close() })

  it('answers 426 to a RoomDO request that is not a WebSocket upgrade', async () => {
    const response = await fixture.fetch('/real-ws/plain')
    expect(response.status).toBe(426)
    expect(await response.json()).toEqual({ ok: false, error: 'upgrade-required' })
  })

  it('rolls back a late write, reloads committed rows and isolates two DO names', async () => {
    const room = lobbyOfThree()
    const before = room.state
    const other = { ...before, code: 'OTHER' }
    const after = room.cmd('ana', 'chat_send', { clientMessageId: 'msg-tx-0001', body: 'oi' }).state
    const send = (path: string, state: typeof before) => fixture.fetch(path, { method: 'POST', body: JSON.stringify(state) })
    // Each body is read as its response arrives, not after both have: miniflare wraps undici's Response
    // and drops the original, and undici cancels the unread body of a Response the GC collected
    // (https://github.com/cloudflare/workers-sdk/issues/16217).
    const write = async (path: string, state: typeof before) => {
      const response = await send(path, state)
      expect(response.status).toBe(200)
      return await response.json() as { generation: string; state: unknown }
    }
    const [one, two] = await Promise.all([write('/one/write', before), write('/two/write', other)])
    expect(one.state).toEqual(before)
    expect(two).toMatchObject({ state: other })

    const failed = await send('/one/fail', after)
    expect(failed.status).toBe(409)
    expect(await failed.json()).toEqual({ state: before })
    expect((await fixture.fetch('/one/restart')).status).toBe(204)
    const reopened = await (await fixture.fetch('/one/read')).json() as typeof one
    expect(reopened.generation).not.toBe(one.generation)
    expect(reopened.state).toEqual(before)

    const committed = await send('/one/write', after)
    expect(committed.status).toBe(200)
    expect(await committed.json()).toMatchObject({ state: after })
    expect((await fixture.fetch('/one/restart')).status).toBe(204)
    const persisted = await (await fixture.fetch('/one/read')).json() as typeof one
    expect(persisted.generation).not.toBe(reopened.generation)
    expect(persisted.state).toEqual(after)
    expect(await (await fixture.fetch('/two/read')).json()).toMatchObject({ state: other })
  })

  // The fixture's MP_TICKET_SECRET is this fake value (tests/fixtures/mp-room-workerd/wrangler.json);
  // the deployed Workers get theirs with `wrangler secret put`.
  const FIXTURE_SECRET = 'test-secret-0123456789-abcdefghijklmnop'

  function socketTo(url: URL) {
    const socket = new WebSocket(url.toString().replace(/^http/, 'ws'))
    const frames: Record<string, unknown>[] = []
    const waiters: (() => void)[] = []
    let closed: { code: number; reason: string } | null = null
    const wake = () => { for (const waiter of waiters.splice(0)) waiter() }
    socket.addEventListener('message', (event) => { frames.push(JSON.parse(String(event.data))); wake() })
    socket.addEventListener('close', (event) => { closed = { code: event.code, reason: event.reason }; wake() })
    const opened = new Promise<void>((done, fail) => {
      socket.addEventListener('open', () => done())
      socket.addEventListener('error', () => fail(new Error('socket error')))
    })
    async function until(check: () => boolean): Promise<void> {
      const deadline = Date.now() + 10_000
      while (!check()) {
        if (Date.now() > deadline) throw new Error('timeout waiting for the room')
        await new Promise<void>((done) => { waiters.push(done); setTimeout(done, 200) })
      }
    }
    return { socket, frames, opened, until, closed: () => closed }
  }

  it('runs the real RoomDO over a WebSocket: hello with a signed ticket, a command, a replay refused', async () => {
    const now = Date.now()
    const creator = actor('creator')
    const init = { id: ROOM_ID, code: 'ABC2345', visibility: 'public', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 4, seed: 7, engineVersion: 8, settings: {}, creator }
    const created = await fixture.fetch('/real-ws/ws-one', { method: 'POST', body: JSON.stringify(init) })
    const body = await created.json() as Record<string, { committed: boolean; error: string | null }>
    expect(body.created).toMatchObject({ committed: true, error: null })
    expect(body.again).toMatchObject({ committed: false, error: 'room-exists' })

    const iat = Math.floor(now / 1000)
    const ticket = await signRoomTicket({ userId: U.bia, code: 'ABC2345', iat, exp: iat + 3600, nonce: newRoomTicketNonce(), displayName: 'Bia', member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0 }, FIXTURE_SECRET)
    const { url } = await fixture.listen()
    const hello = { type: 'hello', v: 1, ticket, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) }

    const bia = socketTo(new URL('/real-ws/ws-one', url))
    await bia.opened
    bia.socket.send(JSON.stringify(hello))
    await bia.until(() => bia.frames.length >= 1)
    expect(bia.frames[0]).toMatchObject({ type: 'welcome', v: 1, role: 'spectator' })
    bia.socket.send(JSON.stringify({ type: 'cmd', id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', op: 'join_seat', args: {} }))
    await bia.until(() => bia.frames.some((frame) => frame.type === 'ack'))
    expect(bia.frames.find((frame) => frame.type === 'ack')).toMatchObject({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', ok: true })
    expect(bia.frames.some((frame) => frame.type === 'event' && frame.event === 'player')).toBe(true)

    // The same ticket on a second socket: 4401, and a spectator socket still reads.
    const replay = socketTo(new URL('/real-ws/ws-one', url))
    await replay.opened
    replay.socket.send(JSON.stringify(hello))
    await replay.until(() => replay.closed() != null)
    expect(replay.closed()).toEqual({ code: 4401, reason: 'ticket-replayed' })
    expect(replay.frames).toEqual([])

    const spectator = socketTo(new URL('/real-ws/ws-one', url))
    await spectator.opened
    spectator.socket.send(JSON.stringify({ ...hello, ticket: undefined }))
    await spectator.until(() => spectator.frames.length >= 1)
    expect(spectator.frames[0]).toMatchObject({ type: 'welcome', role: 'spectator' })
    const players = (spectator.frames[0].snapshot as { players: { user_key: string | null; display_name: string }[] }).players
    expect(players.some((player) => player.display_name === 'Bia')).toBe(true)

    bia.socket.close(1000, 'done')
    spectator.socket.close(1000, 'done')
    // A room that does not exist answers 404 before any upgrade, and its object writes nothing:
    // no table, no alarm (mp-api forwards any 7-character code).
    expect((await fixture.fetch('/real-ws/ws-none', { headers: { upgrade: 'websocket' } })).status).toBe(404)
    // Nor does the seat check of a ticket at the join limit: no seat, and still nothing stored.
    expect(await (await fixture.fetch(`/real-ws/ws-none?seat=${U.bia}`)).json()).toEqual({ seated: false })
    expect(await (await fixture.fetch('/real-ws/ws-none?tables')).json()).toEqual({ tables: [], alarm: null })
    expect(await (await fixture.fetch(`/real-ws/ws-one?seat=${U.bia}`)).json()).toEqual({ seated: true })
    expect(await (await fixture.fetch('/real-ws/ws-one?tables')).json()).toMatchObject({ tables: expect.arrayContaining(['room_rows', 'room_outbox', 'room_ticket_nonce']) })
  })

  it('forgets a deleted account in the real RoomDO (accountDeleted): its socket closes with 4403, its lines leave, its tickets stay out', async () => {
    const creator = actor('creator')
    const init = { id: '33333333-3333-4333-8333-333333333303', code: 'DEL2345', visibility: 'public', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 4, seed: 7, engineVersion: 8, settings: {}, creator }
    expect(((await (await fixture.fetch('/real-ws/ws-del', { method: 'POST', body: JSON.stringify(init) })).json()) as Record<string, unknown>).created).toMatchObject({ committed: true })
    const { url } = await fixture.listen()
    const hello = async (userId: string | null) => {
      const iat = Math.floor(Date.now() / 1000)
      const ticket = userId ? await signRoomTicket({ userId, code: 'DEL2345', iat, exp: iat + 3600, nonce: newRoomTicketNonce(), displayName: 'Bia', member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0 }, FIXTURE_SECRET) : undefined
      return JSON.stringify({ type: 'hello', v: 1, ticket, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) })
    }
    const bia = socketTo(new URL('/real-ws/ws-del', url))
    await bia.opened
    bia.socket.send(await hello(U.bia))
    await bia.until(() => bia.frames.length >= 1)
    bia.socket.send(JSON.stringify({ type: 'cmd', id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000011', op: 'join_seat', args: {} }))
    bia.socket.send(JSON.stringify({ type: 'cmd', id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000012', op: 'chat_send', args: { clientMessageId: 'msg-del-0001', body: 'oi' } }))
    await bia.until(() => bia.frames.filter((frame) => frame.type === 'ack').length >= 2)
    const spectator = socketTo(new URL('/real-ws/ws-del', url))
    await spectator.opened
    spectator.socket.send(await hello(null))
    await spectator.until(() => spectator.frames.length >= 1)
    expect((spectator.frames[0].chat as unknown[]).length).toBe(1)
    expect(await (await fixture.fetch(`/real-ws/ws-del?seat=${U.bia}`)).json()).toEqual({ seated: true })

    expect(await (await fixture.fetch(`/real-ws/ws-del?deleted=${U.bia}`)).json()).toEqual({ taken: true })
    await bia.until(() => bia.closed() != null)
    expect(bia.closed()).toEqual({ code: 4403, reason: 'account-deleted' })
    await spectator.until(() => spectator.frames.some((frame) => frame.type === 'event' && frame.event === 'chat'))
    const chat = spectator.frames.find((frame) => frame.type === 'event' && frame.event === 'chat')
    expect((chat?.data as { removed: unknown[] }).removed).toHaveLength(1)
    expect(await (await fixture.fetch(`/real-ws/ws-del?seat=${U.bia}`)).json()).toEqual({ seated: false })
    // A new ticket of hers: refused for good.
    const back = socketTo(new URL('/real-ws/ws-del', url))
    await back.opened
    back.socket.send(await hello(U.bia))
    await back.until(() => back.closed() != null)
    expect(back.closed()).toEqual({ code: 4403, reason: 'account-deleted' })
    // A malformed id: refused, nothing written. A code no room has: taken, nothing written.
    expect(await (await fixture.fetch('/real-ws/ws-del?deleted=42')).json()).toEqual({ taken: false })
    expect(await (await fixture.fetch(`/real-ws/ws-nodel?deleted=${U.bia}`)).json()).toEqual({ taken: true })
    expect(await (await fixture.fetch('/real-ws/ws-nodel?tables')).json()).toEqual({ tables: [], alarm: null })
    spectator.socket.close(1000, 'done')
  })

  it('kicks a round off with the engine bundle\'s round builder inside workerd, as the same room does in Node', async () => {
    // Three humans and a CPU seat confirmed: the room waits in `ready` for the first round.
    const room = lobbyOfThree()
    confirmAll(room, ['creator', 'ana', 'bia'])
    expect(room.state.status).toBe('ready')
    const now = room.now + ROOM_ROUND_START_TIMEOUT_MS
    const response = await fixture.fetch('/engine-round/engine-one', { method: 'POST', body: JSON.stringify({ state: room.state, now }) })
    expect(response.status).toBe(200)
    const kicked = await response.json() as { error: string | null; logs: unknown[]; state: RoomState }
    expect(kicked.error).toBeNull()
    expect(kicked.logs).toEqual([])
    expect(kicked.state).toMatchObject({ status: 'live', currentRound: 1 })
    const live = kicked.state.live!
    expect(live.state).toMatchObject({ roundNumber: 1, phase: 'league', engineVersion: 8, speed: room.state.settings.roundSpeed })
    expect(live.state.fixtures).toHaveLength(2)
    // The same input reduced in Node with RoomDO's deps: the same round, to the byte.
    const node = reduceRoom(room.state, { type: 'alarm' }, now, roomDeps).state
    expect(JSON.stringify(live)).toBe(JSON.stringify(node.live))
  })

  it('starts a draft from the replay pool in R2: the squads the same room gets in Node, and no start without the file', async () => {
    const { url } = await fixture.listen()
    const kind = { competition: 'copaamerica', league: 'copaamerica', mode: 'copaamerica', capacity: 16 }
    const file = await roomPoolFile(kind, 8)
    const put = await fixture.fetch(`/pool/${file.path}`, { method: 'PUT', body: file.body })
    expect(await put.json()).toMatchObject({ size: new TextEncoder().encode(file.body).length })
    const ticketOf = async (who: 'creator' | 'bia', code: string) => {
      const iat = Math.floor(Date.now() / 1000)
      return signRoomTicket({ userId: U[who], code, iat, exp: iat + 3600, nonce: newRoomTicketNonce(), displayName: actor(who).displayName, member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0 }, FIXTURE_SECRET)
    }
    // A room with its creator and Bia seated, both sockets open; then the creator's start_draft.
    const startDraft = async (name: string, code: string, init: Record<string, unknown>) => {
      const created = await fixture.fetch(`/real-ws/${name}`, { method: 'POST', body: JSON.stringify({ id: ROOM_ID, code, visibility: 'private', seed: 20261127, engineVersion: 8, settings: {}, creator: actor('creator'), ...init }) })
      expect(await created.json()).toMatchObject({ created: { committed: true } })
      const sockets = { creator: socketTo(new URL(`/real-ws/${name}`, url)), bia: socketTo(new URL(`/real-ws/${name}`, url)) }
      for (const who of ['creator', 'bia'] as const) {
        const { socket, opened, until, frames } = sockets[who]
        await opened
        socket.send(JSON.stringify({ type: 'hello', v: 1, ticket: await ticketOf(who, code), clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) }))
        await until(() => frames.some((frame) => frame.type === 'welcome'))
      }
      sockets.bia.socket.send(JSON.stringify({ type: 'cmd', id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', op: 'join_seat', args: {} }))
      await sockets.bia.until(() => sockets.bia.frames.some((frame) => frame.type === 'ack'))
      expect(sockets.bia.frames.find((frame) => frame.type === 'ack')).toMatchObject({ ok: true })
      const id = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'
      sockets.creator.socket.send(JSON.stringify({ type: 'cmd', id, op: 'start_draft', args: {} }))
      await sockets.creator.until(() => sockets.creator.frames.some((frame) => frame.type === 'ack' && frame.id === id))
      const ack = sockets.creator.frames.find((frame) => frame.type === 'ack' && frame.id === id)!
      // What anyone sees of the room afterwards.
      const spectator = socketTo(new URL(`/real-ws/${name}`, url))
      await spectator.opened
      spectator.socket.send(JSON.stringify({ type: 'hello', v: 1, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) }))
      await spectator.until(() => spectator.frames.length >= 1)
      const snapshot = spectator.frames[0].snapshot as { room: { status: string }; players: { slot_number: number; is_cpu: boolean; display_name: string; display_names: unknown; average: number | null; draft_status: string }[] }
      for (const { socket } of [sockets.creator, sockets.bia, spectator]) socket.close(1000, 'done')
      return { ack, snapshot }
    }

    const drafted = await startDraft('draft-one', 'DRAFT23', kind)
    expect(drafted.ack).toMatchObject({ ok: true })
    expect(drafted.snapshot.room.status).toBe('drafting')
    expect(drafted.snapshot.players).toHaveLength(16)
    // The same pool file and room in Node: every CPU seat is that squad (a snapshot shows no
    // average during the draft).
    const pool = (await readReplayPoolFile(file.body, 'multi-copaamerica', 8))!
    const node = buildRoomAutoDrafts({
      room: { seed: 20261127, capacity: 16, competition: 'copaamerica', league: 'copaamerica', mode: 'copaamerica', engineVersion: 8, stars: false },
      humans: [1, 2].map((slot) => ({ seatId: `seat-${slot}`, slot, displayName: slot === 1 ? 'Creator' : 'Bia', formationId: '4-3-3' })),
    }, roomEngine, pool)
    if (!node.ok) throw new Error(node.error)
    const cpus = drafted.snapshot.players.filter((player) => player.is_cpu)
    expect(cpus.map((player) => player.slot_number)).toEqual(Array.from({ length: 14 }, (_, index) => index + 3))
    expect(new Set(cpus.map((player) => player.display_name)).size).toBe(14)
    for (const cpu of cpus) {
      const squad = node.bySlot[cpu.slot_number]
      expect({ name: cpu.display_name, names: cpu.display_names, status: cpu.draft_status }).toEqual({ name: squad.displayName, names: squad.displayNames, status: 'confirmed' })
    }
    expect(drafted.snapshot.players.filter((player) => !player.is_cpu).map((player) => [player.slot_number, player.display_name, player.draft_status])).toEqual([[1, 'Creator', 'drafting'], [2, 'Bia', 'drafting']])

    // A competition whose file is not in the bucket: the start is refused with the legacy code,
    // the room stays in its lobby with its two humans, and the log names the file. (The pools are
    // cached per isolate, shared by every room of this fixture: a competition no other test uses.)
    fixture.clearLogs()
    const waiting = await startDraft('draft-two', 'DRAFT45', { competition: 'ligue1', league: 'ligue1', mode: 'roundRobin', capacity: 18 })
    expect(waiting.ack).toMatchObject({ ok: false, error: 'draft-verifier-unavailable' })
    expect(waiting.snapshot.room.status).toBe('lobby')
    expect(waiting.snapshot.players).toHaveLength(2)
    const logged = () => fixture.getLogs().map((entry) => String(entry.message)).filter((line) => line.includes('replay-pool-missing'))
    // The log lines of a Worker reach the harness a moment later.
    for (let tries = 0; logged().length === 0 && tries < 50; tries += 1) await new Promise((done) => setTimeout(done, 100))
    const missing = logged()
    expect(missing.length).toBeGreaterThan(0)
    expect(JSON.parse(missing[0])).toEqual({ source: 'mp-rooms', level: 'error', message: 'replay-pool-missing', path: 'v8/multi-ligue1.json' })
  })

  it('replays a confirm in workerd on the pool the draft started on: an honest trace keeps the XI drafted, another XI is refused', async () => {
    const { url } = await fixture.listen()
    const kind = { competition: 'copaamerica', league: 'copaamerica', mode: 'copaamerica', capacity: 16 }
    const file = await roomPoolFile(kind, 8)
    await fixture.fetch(`/pool/${file.path}`, { method: 'PUT', body: file.body })
    const pool = (await readReplayPoolFile(file.body, 'multi-copaamerica', 8))!
    const code = 'CONF234'
    const created = await fixture.fetch('/real-ws/confirm-one', { method: 'POST', body: JSON.stringify({ id: ROOM_ID, code, visibility: 'private', seed: 20261127, engineVersion: 8, settings: {}, creator: actor('creator'), ...kind }) })
    expect(await created.json()).toMatchObject({ created: { committed: true } })
    const sockets = { creator: socketTo(new URL('/real-ws/confirm-one', url)), bia: socketTo(new URL('/real-ws/confirm-one', url)) }
    for (const who of ['creator', 'bia'] as const) {
      const { socket, opened, until, frames } = sockets[who]
      await opened
      const iat = Math.floor(Date.now() / 1000)
      const ticket = await signRoomTicket({ userId: U[who], code, iat, exp: iat + 3600, nonce: newRoomTicketNonce(), displayName: actor(who).displayName, member: false, admin: false, mod: false, chatBan: null, formationId: null, authVersion: 0 }, FIXTURE_SECRET)
      socket.send(JSON.stringify({ type: 'hello', v: 1, ticket, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) }))
      await until(() => frames.some((frame) => frame.type === 'welcome'))
    }
    let n = 0
    const send = async (who: 'creator' | 'bia', op: string, args: unknown) => {
      n += 1
      const id = `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
      const { socket, until, frames } = sockets[who]
      socket.send(JSON.stringify({ type: 'cmd', id, op, args }))
      await until(() => frames.some((frame) => frame.type === 'ack' && frame.id === id))
      return frames.find((frame) => frame.type === 'ack' && frame.id === id)!
    }
    expect(await send('bia', 'join_seat', {})).toMatchObject({ ok: true })
    expect(await send('creator', 'start_draft', {})).toMatchObject({ ok: true })
    const room = { seed: 20261127, league: kind.league, mode: kind.mode, stars: false, engineVersion: 8 }
    const mine = honestConfirm(room, pool, { slot: 1, formationId: '4-3-3', member: false }, 1)
    const hers = honestConfirm(room, pool, { slot: 2, formationId: '4-3-3', member: false })
    // The creator saves half of its trace, then confirms all of it.
    expect(await send('creator', 'draft_ops', { fromIndex: 0, ops: mine.ops.slice(0, 5) })).toMatchObject({ ok: true, result: { opsCount: 5 } })
    expect(await send('creator', 'confirm_draft', mine)).toMatchObject({ ok: true })
    // Bia's frame claims a better goalkeeper than her draft gave her: refused, and she still drafts.
    const claimed = { ...hers, xi: hers.xi.map((entry, index) => (index === 0 ? { ...entry, overall: entry.overall + 5 } : entry)) }
    expect(await send('bia', 'confirm_draft', claimed)).toMatchObject({ ok: false, error: 'invalid-confirm-xi', result: { reason: 'xi:0' } })
    expect(await send('bia', 'confirm_draft', hers)).toMatchObject({ ok: true })
    // Both confirmed: the room is ready and every XI public, each the one its client drafted.
    const spectator = socketTo(new URL('/real-ws/confirm-one', url))
    await spectator.opened
    spectator.socket.send(JSON.stringify({ type: 'hello', v: 1, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) }))
    await spectator.until(() => spectator.frames.length >= 1)
    const snapshot = spectator.frames[0].snapshot as { room: { status: string }; players: { slot_number: number; is_cpu: boolean; xi: unknown }[] }
    for (const { socket } of [sockets.creator, sockets.bia, spectator]) socket.close(1000, 'done')
    expect(snapshot.room.status).toBe('ready')
    const humans = snapshot.players.filter((player) => !player.is_cpu).sort((a, b) => a.slot_number - b.slot_number)
    expect(humans.map((player) => player.xi)).toEqual([mine.xi, hers.xi])
  })

  it('the alarm of a room whose draft ran out of time reads from R2 the pool it started on, not the file uploaded since, and gives the open seat a squad of it', async () => {
    const kind = { competition: 'euro', league: 'euro', mode: 'euro', capacity: 24 }
    const file = await roomPoolFile(kind, 8)
    const pool = (await readReplayPoolFile(file.body, 'multi-euro', 8))!
    // In Node, with the same pool: a room whose draft started more than its time ago, the creator
    // confirmed and Bia still drafting.
    const deps = roomDepsWith(() => pool)
    const started = Date.now() - ROOM_DRAFT_SWEEP_MS - 5000
    const creator = actor('creator')
    const bia = actor('bia')
    let state = createRoom({ id: ROOM_ID, code: 'ALARM23', visibility: 'private', ...kind, seed: 20261127, engineVersion: 8, settings: {}, creator }, started - 1000, deps).state
    const run = (input: RoomInput, at: number) => {
      const out = reduceRoom(state, input, at, deps)
      expect(out.acks.every((ack) => ack.ok)).toBe(true)
      state = out.state
    }
    run({ type: 'connect', actor: creator }, started - 1000)
    run({ type: 'connect', actor: bia }, started - 1000)
    run({ type: 'cmd', actor: bia, id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', op: 'join_seat', args: {} }, started - 1000)
    run({ type: 'cmd', actor: creator, id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002', op: 'start_draft', args: {} }, started)
    const confirm = honestConfirm({ seed: 20261127, league: 'euro', mode: 'euro', stars: false, engineVersion: 8 }, pool, { slot: 1, formationId: '4-3-3', member: creator.isMember })
    run({ type: 'cmd', actor: creator, id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003', op: 'confirm_draft', args: confirm }, started + 1000)
    expect(state.seats.find((seat) => seat.userId === U.creator)).toMatchObject({ draftStatus: 'confirmed', xi: confirm.xi })
    expect(state).toMatchObject({ status: 'drafting', replayPoolHash: pool.contentHash })
    const node = buildRoomAutoDrafts({
      room: { seed: 20261127, capacity: 24, competition: 'euro', league: 'euro', mode: 'euro', engineVersion: 8, stars: false },
      humans: [{ seatId: state.seats.find((seat) => seat.userId === U.creator)!.id, slot: 1, displayName: 'Creator', formationId: '4-3-3' }],
    }, roomEngine, pool)
    if (!node.ok) throw new Error(node.error)
    // An upload since the start: the file of the group no longer has the squad the sweep gives
    // the seat. The pool the room started on is in its copy by hash (mp:pools).
    const parsed = JSON.parse(file.body) as { pools: Record<string, { club: string; year: number }[]> }
    const other = JSON.stringify({ ...parsed, pools: Object.fromEntries(Object.entries(parsed.pools).map(([key, squads]) => [key, squads.filter((squad) => `${squad.club} ${squad.year}` !== node.bySlot[2].displayName)])) })
    expect(other.length).toBeLessThan(file.body.length)
    await fixture.fetch(`/pool/${file.path}`, { method: 'PUT', body: other })
    // In workerd, a room whose pool has no copy (another hash: the pools are cached per isolate,
    // so not this one's path): the alarm takes no pool, not even the file of the group, and the
    // room does not move.
    const unknown = { ...state, replayPoolHash: 'c'.repeat(64) }
    const waiting = (await (await fixture.fetch('/real-alarm/alarm-one', { method: 'POST', body: JSON.stringify(unknown) })).json() as { state: RoomState }).state
    const draw = (seats: RoomState['seats']) => seats.map((seat) => [seat.id, seat.slot, seat.draftStatus, seat.isCpu, seat.displayName, seat.xi])
    expect(waiting.status).toBe('drafting')
    expect(waiting.autoStartRetryAt).toBeGreaterThan(state.startedAt! + ROOM_DRAFT_SWEEP_MS)
    expect(draw(waiting.seats)).toEqual(draw(state.seats))
    await fixture.fetch(`/pool/${replayPoolPinnedPath('multi-euro', 8, pool.contentHash)}`, { method: 'PUT', body: file.body })
    // The room that started on the pool of `file`: a fresh object sweeps with its copy.
    const response = await fixture.fetch('/real-alarm/alarm-two', { method: 'POST', body: JSON.stringify(state) })
    const swept = (await response.json() as { state: RoomState }).state
    expect(swept.status).toBe('ready')
    expect(swept.seats.find((seat) => seat.userId === U.bia)).toMatchObject({ draftStatus: 'left', slot: 24 + 2 })
    const taken = swept.seats.find((seat) => seat.slot === 2)!
    expect({ isCpu: taken.isCpu, status: taken.draftStatus, name: taken.displayName, names: taken.displayNames, xi: taken.xi, average: taken.average })
      .toEqual({ isCpu: true, status: 'confirmed', name: node.bySlot[2].displayName, names: node.bySlot[2].displayNames, xi: node.bySlot[2].xi, average: node.bySlot[2].average })
    // The other CPU seats keep the squads of the start.
    expect(swept.seats.filter((seat) => seat.isCpu && seat.slot !== 2)).toEqual(state.seats.filter((seat) => seat.isCpu))
  })

  it('refuses a ticket below the account\'s version and closes older sockets, and slows one address past its burst', async () => {
    const creator = actor('creator')
    const init = { id: ROOM_ID, code: 'ABC2345', visibility: 'public', competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 4, seed: 7, engineVersion: 8, settings: {}, creator }
    await fixture.fetch('/real-ws/ws-auth', { method: 'POST', body: JSON.stringify(init) })
    const iat = Math.floor(Date.now() / 1000)
    const ticketOf = (authVersion: number) => signRoomTicket({ userId: U.bia, code: 'ABC2345', iat, exp: iat + 3600, nonce: newRoomTicketNonce(), displayName: 'Bia', member: false, admin: false, mod: true, chatBan: null, formationId: null, authVersion }, FIXTURE_SECRET)
    const { url } = await fixture.listen()
    const helloOf = (ticket: string) => JSON.stringify({ type: 'hello', v: 1, ticket, clientBuildId: 'build-test', engineVersion: 8, engineFingerprint: '0'.repeat(64) })
    const connect = async (authVersion: number) => {
      const socket = socketTo(new URL('/real-ws/ws-auth', url))
      await socket.opened
      socket.socket.send(helloOf(await ticketOf(authVersion)))
      await socket.until(() => socket.frames.length >= 1 || socket.closed() != null)
      return socket
    }
    const first = await connect(1)
    expect(first.frames[0]).toMatchObject({ type: 'welcome' })
    // Her moderator role was removed: the new ticket carries version 2.
    const second = await connect(2)
    expect(second.frames[0]).toMatchObject({ type: 'welcome' })
    await first.until(() => first.closed() != null)
    expect(first.closed()).toEqual({ code: 4401, reason: 'auth-changed' })
    // A ticket of the old version, never used: refused.
    const stale = await connect(1)
    expect(stale.closed()).toEqual({ code: 4401, reason: 'ticket-auth-stale' })
    expect(stale.frames).toEqual([])
    second.socket.close(1000, 'done')

    // One address: the burst of a whole room, then 429 before any socket opens; another address
    // goes on.
    const upgrade = (address: string) => fixture.fetch('/real-ws/ws-auth', { headers: { upgrade: 'websocket', 'cf-connecting-ip': address } })
    const refused = await refusedAfterBurst(() => upgrade('198.51.100.7'), () => upgrade('198.51.100.7'))
    expect(refused.status).toBe(429)
    expect(await refused.json()).toEqual({ ok: false, error: 'rate-limited' })
    expect((await upgrade('198.51.100.8')).status).toBe(101)
  })
})

describe('multiplayer Workers config', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'mp-workers-dry-run-'))
  afterAll(() => rmSync(outDir, { recursive: true, force: true }))

  const cases = [
    ['mp-api', MP_API_CONFIG, 'staging'],
    ['mp-api', MP_API_CONFIG, 'production'],
    ['mp-rooms', MP_ROOMS_CONFIG, 'staging'],
    ['mp-rooms', MP_ROOMS_CONFIG, 'production'],
  ] as const

  it.each(cases)('%s bundles for %s (config %s)', (worker, config, env) => {
    const out = join(outDir, `${worker}-${env}`)
    const result = spawnSync(
      process.execPath,
      [resolve(rootDir, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--config', config, '--env', env, '--outdir', out],
      {
        cwd: rootDir,
        encoding: 'utf8',
        // No credentials reach the dry run: it must not need any.
        env: { PATH: process.env.PATH ?? '', HOME: outDir, WRANGLER_SEND_METRICS: 'false', CI: 'true' },
      },
    )
    expect(result.stderr + result.stdout).not.toMatch(/\[ERROR\]/)
    expect(result.status).toBe(0)
    expect(readdirSync(out)).toContain('index.js')
  })
})
