// mp-api lobby lists of the Durable Object rooms (issue #1, Phase 3, 4/7): GET /v1/rooms/public and
// GET /v1/rooms/mine. These run the handler in Node with a fake reader database;
// tests/deno/mpRoomListsDb.ts runs the SQL of migration 0251 as mp_api_reader against the db:verify
// database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetAuthCacheForTests } from '../workers/mp-api/src/auth'
import type { ReadDb } from '../workers/mp-api/src/db'
import type { Env } from '../workers/mp-api/src/env'
import { resetFlagsCacheForTests } from '../workers/mp-api/src/flags'
import { handleRequest } from '../workers/mp-api/src/handler'
import { publicListCacheKey, resetRoomListStateForTests, ROOM_PUBLIC_LIST_MAX_AGE_S } from '../workers/mp-api/src/roomListRoutes'
import { myRoomListOf, publicRoomListOf, ROOM_MY_ROOMS_QUERY, ROOM_PUBLIC_LIST_QUERY } from '../workers/mp-api/src/roomLists'
import type { MultiplayerRoomSummary } from '../src/multiplayer'
import type { MultiplayerOwnRoom } from '../src/multiplayerClient'
import { createTestSigner, supabaseClaims, TEST_USER_ID } from './mp-api-jwt'
import type { TestSigner } from './mp-api-jwt'

const SUPABASE_URL = 'https://project-ref.supabase.co'
const ISSUER = `${SUPABASE_URL}/auth/v1`
const NOW = Date.parse('2026-11-20T12:00:00Z')
const ROOM_A = '7d1e3c52-4b0f-4f43-9c61-0d6a4c1f2b22'
const ROOM_B = '8e2f4d63-5c1a-4a54-8d72-1e7b5d2a3c33'
const ROOM_C = '9f305e74-6d2b-4b65-9e83-2f8c6e3b4d44'
const SEAT = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'

type Query = { text: string; params: unknown[] }

function publicRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    list_kind: 'lobby',
    room_id: ROOM_A,
    code: 'ABC2345',
    competition: 'worldcup',
    capacity: 48,
    status: 'lobby',
    human_count: 3,
    created_ms: String(NOW - 60_000),
    updated_ms: String(NOW - 30_000),
    host_name: '  Ana   Souza ',
    host_is_member: true,
    host_is_admin: false,
    ...overrides,
  }
}

function mineRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    code: 'ABC2345',
    competition: 'brasileirao',
    capacity: 20,
    status: 'drafting',
    is_host: true,
    seat_id: SEAT,
    updated_ms: String(NOW - 5_000),
    ...overrides,
  }
}

function fakeDb(answer: (query: Query) => Record<string, unknown>[] | Promise<Record<string, unknown>[]>) {
  const queries: Query[] = []
  let opened = 0
  let closed = 0
  const openDb = (): ReadDb => {
    opened += 1
    return {
      sql: {
        unsafe: async (text: string, params: unknown[] = []) => {
          const query = { text, params }
          queries.push(query)
          return answer(query)
        },
      },
      close: async () => {
        closed += 1
      },
    }
  }
  return { openDb, queries, counts: () => ({ opened, closed }) }
}

function memoryCache() {
  const entries = new Map<string, { body: string; headers: Headers }>()
  const cache = {
    match: async (key: string) => {
      const entry = entries.get(key)
      return entry ? new Response(entry.body, { headers: entry.headers }) : undefined
    },
    put: async (key: string, response: Response) => {
      entries.set(key, { body: await response.text(), headers: response.headers })
    },
  } as unknown as Cache
  return { cache, entries }
}

function flagStore(values: Record<string, string>): NonNullable<Env['FLAGS']> {
  return { get: async (key: string) => values[key] ?? null } as unknown as NonNullable<Env['FLAGS']>
}

describe('room lists: rows', () => {
  it('a public row in the shape of the legacy list_public summary, the host name cleaned as a ticket cleans it', () => {
    const list = publicRoomListOf([publicRow()])
    // The client's own type takes the row as it is, without the two counts the legacy list does not
    // send either (list_public_multiplayer_rooms, 0202).
    const typed: Omit<MultiplayerRoomSummary, 'confirmedHumans' | 'cpuCount'>[] = list.rooms
    expect(list).toEqual({
      rooms: [{
        room: {
          id: ROOM_A,
          code: 'ABC2345',
          visibility: 'public',
          competition: 'worldcup',
          capacity: 48,
          status: 'lobby',
          settings: { lobbyReadyAt: null },
          updated_at: new Date(NOW - 30_000).toISOString(),
        },
        humanCount: 3,
        onlineHumans: 3,
        memberRoom: true,
        hostName: 'Ana Souza',
        hostIsMember: true,
        hostIsAdmin: false,
      }],
      activeRooms: [],
    })
    expect(typed[0].room.code).toBe('ABC2345')
    // A profane name is no name (the room shows its default), and no host is no name.
    expect(publicRoomListOf([publicRow({ host_name: 'hitler' })]).rooms[0].hostName).toBeNull()
    expect(publicRoomListOf([publicRow({ host_name: null, host_is_member: false })]).rooms[0]).toMatchObject({ hostName: null, hostIsMember: false, memberRoom: false })
  })

  it('lobby rooms and games apart, each with the most seats first, then the most recent', () => {
    const list = publicRoomListOf([
      publicRow({ room_id: ROOM_A, code: 'AAAAAA2', human_count: 2, updated_ms: String(NOW - 1000) }),
      publicRow({ room_id: ROOM_B, code: 'BBBBBB2', human_count: 5, updated_ms: String(NOW - 9000) }),
      publicRow({ room_id: ROOM_C, code: 'CCCCCC2', human_count: 2, updated_ms: String(NOW - 500) }),
      publicRow({ list_kind: 'active', status: 'live', room_id: ROOM_A, code: 'DDDDDD2', human_count: 4 }),
      publicRow({ list_kind: 'active', status: 'drafting', room_id: ROOM_B, code: 'EEEEEE2', human_count: 7 }),
    ])
    expect(list.rooms.map((summary) => summary.room.code)).toEqual(['BBBBBB2', 'CCCCCC2', 'AAAAAA2'])
    expect(list.activeRooms.map((summary) => summary.room.code)).toEqual(['EEEEEE2', 'DDDDDD2'])
  })

  it('leaves out a row it cannot read: no seat, a code of another runtime, a finished room, a list that is not its status', () => {
    for (const row of [
      { human_count: 0 },
      { human_count: '-1' },
      { code: 'ABC234' },
      { code: 'abc2345' },
      { code: 'ABC23456' },
      { status: 'finished' },
      { list_kind: 'active' },
      { list_kind: 'lobby', status: 'live' },
      { list_kind: 'other' },
      { competition: 'weekend' },
      { competition: 'nope' },
      { capacity: 1 },
      { capacity: 65 },
      { room_id: 'not-a-uuid' },
      { updated_ms: null },
      { updated_ms: 'yesterday' },
    ]) {
      const list = publicRoomListOf([publicRow(row)])
      expect([...list.rooms, ...list.activeRooms], JSON.stringify(row)).toEqual([])
    }
    // Numbers as postgres.js gives them (bigint as text) read.
    expect(publicRoomListOf([publicRow({ human_count: '4', capacity: '48' })]).rooms[0]).toMatchObject({ humanCount: 4, room: { capacity: 48 } })
  })

  it('a row of "Suas salas" in the shape of listMyRooms', () => {
    const rooms = myRoomListOf([mineRow(), mineRow({ code: 'XYZ6789', is_host: false, status: 'lobby', seat_id: 'cpu_2' })])
    const typed: MultiplayerOwnRoom[] = rooms
    expect(typed).toEqual([
      { code: 'ABC2345', competition: 'brasileirao', capacity: 20, status: 'drafting', role: 'host', playerId: SEAT, updatedAt: new Date(NOW - 5_000).toISOString() },
      { code: 'XYZ6789', competition: 'brasileirao', capacity: 20, status: 'lobby', role: 'guest', playerId: 'cpu_2', updatedAt: new Date(NOW - 5_000).toISOString() },
    ])
    for (const row of [{ status: 'finished' }, { code: 'ABC234' }, { seat_id: '' }, { seat_id: 'x y' }, { seat_id: null }, { updated_ms: null }, { competition: 'weekend' }]) {
      expect(myRoomListOf([mineRow(row)]), JSON.stringify(row)).toEqual([])
    }
  })
})

describe('room lists: routes', () => {
  let signer: TestSigner
  let logs: string[]
  let spies: Array<ReturnType<typeof vi.spyOn>>
  const env = (overrides: Env = {}): Env => ({ MP_ENV: 'staging', SUPABASE_URL, FLAGS: flagStore({ MP_ROOM_RUNTIME: 'do-staff' }), ...overrides })

  beforeEach(async () => {
    resetAuthCacheForTests()
    resetFlagsCacheForTests()
    resetRoomListStateForTests()
    signer = await createTestSigner()
    logs = []
    spies = (['log', 'error', 'warn'] as const).map((level) => vi.spyOn(console, level).mockImplementation((line: unknown) => { logs.push(String(line)) }))
  })

  afterEach(() => {
    for (const spy of spies) spy.mockRestore()
  })

  async function call(path: string, options: { env?: Env; db?: ReturnType<typeof fakeDb>; cache?: Cache | null; token?: string | null; method?: string; origin?: string } = {}): Promise<Response> {
    resetFlagsCacheForTests()
    const headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.7' }
    if (options.token) headers.authorization = `Bearer ${options.token}`
    if (options.origin) headers.origin = options.origin
    const jwks = (async () => new Response(JSON.stringify(signer.jwks), { status: 200 })) as typeof fetch
    return handleRequest(new Request(`https://mp.38zero.com.br${path}`, { method: options.method ?? 'GET', headers }), env(options.env), {
      fetchImpl: jwks,
      now: () => NOW,
      openDb: options.db?.openDb ?? (() => null),
      cache: options.cache === undefined ? null : options.cache,
    })
  }

  it('GET /v1/rooms/public: the rooms of the directory, public, cached 5 s at the edge, no token read', async () => {
    const db = fakeDb(() => [publicRow(), publicRow({ list_kind: 'active', status: 'ready', room_id: ROOM_B, code: 'XYZ6789' })])
    const { cache, entries } = memoryCache()
    const first = await call('/v1/rooms/public?x=1', { db, cache, origin: 'https://38zero.com.br' })
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toBe(`public, max-age=${ROOM_PUBLIC_LIST_MAX_AGE_S}`)
    expect(ROOM_PUBLIC_LIST_MAX_AGE_S).toBe(5)
    expect(first.headers.get('x-mp-cache')).toBe('miss')
    expect(first.headers.get('access-control-allow-origin')).toBe('https://38zero.com.br')
    const body = await first.json() as Record<string, unknown>
    expect(body).toEqual({ ok: true, ...publicRoomListOf([publicRow(), publicRow({ list_kind: 'active', status: 'ready', room_id: ROOM_B, code: 'XYZ6789' })]), generatedAt: new Date(NOW).toISOString() })
    expect(db.queries).toEqual([{ text: ROOM_PUBLIC_LIST_QUERY, params: [] }])
    expect(ROOM_PUBLIC_LIST_QUERY).toContain('public.mp_room_public_rooms()')
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
    // One key whatever the query, without a CORS header in the stored copy.
    expect([...entries.keys()]).toEqual([publicListCacheKey(new URL('https://mp.38zero.com.br/v1/rooms/public'))])
    expect(entries.get('https://mp.38zero.com.br/v1/rooms/public')?.headers.get('access-control-allow-origin')).toBeNull()

    const second = await call('/v1/rooms/public', { db, cache, origin: 'https://38nil.fun' })
    expect(second.headers.get('x-mp-cache')).toBe('hit')
    expect(second.headers.get('access-control-allow-origin')).toBe('https://38nil.fun')
    expect(await second.json()).toEqual(body)
    expect(db.queries).toHaveLength(1)
    // Nothing of a row in a log line.
    expect(logs.join('\n')).not.toContain('ABC2345')
    expect(logs.join('\n')).not.toContain('Ana')
  })

  it('requests that arrive together share one statement', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const db = fakeDb(async () => {
      await gate
      return [publicRow()]
    })
    const answers = Promise.all([1, 2, 3].map(() => call('/v1/rooms/public', { db })))
    await vi.waitFor(() => expect(db.queries).toHaveLength(1))
    release()
    const responses = await answers
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200])
    expect(db.queries).toHaveLength(1)
    // The next one after the load ends runs its own.
    await call('/v1/rooms/public', { db })
    expect(db.queries).toHaveLength(2)
  })

  it('GET /v1/rooms/mine: the rooms of the token\'s account, never cached', async () => {
    const db = fakeDb(() => [mineRow()])
    const response = await call('/v1/rooms/mine', { db, token: await signer.sign(supabaseClaims(ISSUER, NOW)) })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ ok: true, myRooms: myRoomListOf([mineRow()]) })
    // The account of the verified token, never one of the request.
    expect(db.queries).toEqual([{ text: ROOM_MY_ROOMS_QUERY, params: [TEST_USER_ID] }])
    expect(ROOM_MY_ROOMS_QUERY).toContain('public.mp_room_my_rooms($1::uuid)')
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
    expect(logs.join('\n')).not.toContain(TEST_USER_ID)
  })

  it('/v1/rooms/mine needs a token; a query cannot name another account', async () => {
    const db = fakeDb(() => [mineRow()])
    expect((await call('/v1/rooms/mine', { db })).status).toBe(401)
    expect((await call('/v1/rooms/mine?userId=00000000-0000-4000-8000-000000000001', { db, token: 'not-a-token' })).status).toBe(401)
    expect(db.queries).toHaveLength(0)
    await call('/v1/rooms/mine?userId=00000000-0000-4000-8000-000000000001', { db, token: await signer.sign(supabaseClaims(ISSUER, NOW)) })
    expect(db.queries.map((query) => query.params)).toEqual([[TEST_USER_ID]])
  })

  it('404 room-runtime-off while MP_ROOM_RUNTIME is edge, before the token and the database', async () => {
    const db = fakeDb(() => [publicRow()])
    for (const overrides of [{ FLAGS: undefined }, { FLAGS: flagStore({ MP_ROOM_RUNTIME: 'edge' }) }, { MP_FORCE_LEGACY: '1' }] satisfies Env[]) {
      for (const path of ['/v1/rooms/public', '/v1/rooms/mine']) {
        const response = await call(path, { env: overrides, db })
        expect(response.status, path).toBe(404)
        expect(await response.json()).toEqual({ ok: false, error: 'room-runtime-off' })
      }
    }
    expect(db.counts().opened).toBe(0)
  })

  it('503 without the reader or on a failed read, logged by class; only GET', async () => {
    const token = await signer.sign(supabaseClaims(ISSUER, NOW))
    for (const path of ['/v1/rooms/public', '/v1/rooms/mine']) {
      expect(await (await call(path, { token })).json()).toEqual({ ok: false, error: 'db-unavailable' })
    }
    const failing = fakeDb(() => { throw new Error(`permission denied for ${TEST_USER_ID}`) })
    for (const path of ['/v1/rooms/public', '/v1/rooms/mine']) {
      const response = await call(path, { db: failing, token })
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ ok: false, error: 'db-error' })
    }
    expect(logs.filter((line) => line.includes('"evt":"mp-api-room-list-error"'))).toEqual([
      JSON.stringify({ evt: 'mp-api-room-list-error', route: 'room-list-public', error: 'Error' }),
      JSON.stringify({ evt: 'mp-api-room-list-error', route: 'room-list-mine', error: 'Error' }),
    ])
    expect(logs.join('\n')).not.toContain(TEST_USER_ID)
    expect(failing.counts()).toEqual({ opened: 2, closed: 2 })
    for (const path of ['/v1/rooms/public', '/v1/rooms/mine']) expect((await call(path, { method: 'POST', token })).status).toBe(405)
  })
})
