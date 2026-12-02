// mp-api create route (issue #1, Phase 3, 4/7): POST /v1/rooms creates a Durable Object room. These
// run the handler in Node with a fake writer database, flag store and RoomDO namespace;
// tests/deno/mpRoomCreateDb.ts runs the claims SQL and the directory insert as mp_api_writer
// against the db:verify database, and tests/mp-workers-runtime.test.ts creates a real room in
// workerd.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ENGINE_VERSION, ENGINE_VERSION_STARTS_AT_MS } from '../src/engine/engineVersion'
import type { RoomInit } from '../supabase/functions/_shared/mpCore/room'
import { roomTicketUsable, roomUserKey, verifyRoomTicket } from '../supabase/functions/_shared/mpCore/roomTicket'
import type { RoomTicketClaims } from '../supabase/functions/_shared/mpCore/roomTicket'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig, multiplayerHostNeedsMember } from '../supabase/functions/_shared/multiplayerRoomCreate'
import {
  MULTIPLAYER_ROOM_SIZES as CLIENT_ROOM_SIZES,
  multiplayerCompetitionConfig as clientCompetitionConfig,
  multiplayerCompetitionRequiresMemberToCreate,
  type MultiplayerCompetition,
} from '../src/multiplayer'
import { resetAuthCacheForTests } from '../workers/mp-api/src/auth'
import type { Env } from '../workers/mp-api/src/env'
import { parseFlags, resetFlagsCacheForTests, ROOM_STAFF_MAX, roomStaff } from '../workers/mp-api/src/flags'
import { handleRequest } from '../workers/mp-api/src/handler'
import type { EffectDb } from '../workers/mp-api/src/roomEffects'
import {
  createClaimsOf,
  newRoomCode,
  ROOM_CODE_TRIES,
  ROOM_CREATE_BODY_MAX_BYTES,
  ROOM_CREATE_CLAIMS_QUERY,
  ROOM_DIRECTORY_INSERT,
  ROOM_RESERVATION_QUERY,
  roomCreateRequestOf,
  roomRequestMatches,
  roomRuntimeBucket,
  roomRuntimePicks,
} from '../workers/mp-api/src/roomCreate'
import { createTestSigner, supabaseClaims, TEST_USER_ID } from './mp-api-jwt'
import type { TestSigner } from './mp-api-jwt'

const SUPABASE_URL = 'https://project-ref.supabase.co'
const ISSUER = `${SUPABASE_URL}/auth/v1`
// Before engine v8 (the start of season 7, 2026-11-30): the leagues of v8 are not live yet.
const NOW = Date.parse('2026-11-20T12:00:00Z')
const NOW_S = Math.floor(NOW / 1000)
// Season 7 (engine v8 live, the Patrono lock of the new leagues on).
const NOW_S7 = Date.parse('2026-12-05T12:00:00Z')
// Obviously fake: 38 characters, above the 32 the ticket module requires.
const SECRET = 'test-secret-0123456789-abcdefghijklmnop'
const NONCE = 'test_nonce-0123456789A'
const ROOM_ID = '7d1e3c52-4b0f-4f43-9c61-0d6a4c1f2b22'
const OTHER_ROOM_ID = '8e2f4d63-5c1a-4a54-8d72-1e7b5d2a3c33'
const CODE = 'ABC2345'
const REQUEST_ID = 'create:7f3a9c1e-2b4d'

type Query = { text: string; params: unknown[] }

function claimsRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    display_name: 'Ana Souza',
    is_member: true,
    is_patron: false,
    is_admin: false,
    is_moderator: false,
    chat_banned: false,
    chat_ban_until_ms: null,
    auth_version: '0',
    engine_starts_at_ms: String(ENGINE_VERSION_STARTS_AT_MS),
    hosts_active_room: false,
    existing_room_id: null,
    existing_code: null,
    existing_visibility: null,
    existing_competition: null,
    existing_capacity: null,
    existing_status: null,
    ...overrides,
  }
}

const EXISTING = {
  existing_room_id: OTHER_ROOM_ID,
  existing_code: 'XYZ6789',
  existing_visibility: 'public',
  existing_competition: 'worldcup',
  existing_capacity: 48,
  existing_status: 'lobby',
}

// The writer: the claims query answers `claims()` (one row), the insert answers `inserted()`, the
// reservation read answers `reserved()` (no row by default).
function fakeWriter(state: {
  claims: () => Record<string, unknown>[]
  inserted: () => Record<string, unknown>[]
  reserved?: () => Record<string, unknown>[]
  fail?: 'claims' | 'insert' | 'reservation'
}) {
  const queries: Query[] = []
  let opened = 0
  let closed = 0
  const openWriteDb = (): EffectDb => {
    opened += 1
    return {
      sql: {
        unsafe: async (text: string, params: unknown[] = []) => {
          queries.push({ text, params })
          if (text === ROOM_CREATE_CLAIMS_QUERY) {
            if (state.fail === 'claims') throw new Error(`permission denied for ${String(params[0])}`)
            return state.claims()
          }
          if (text === ROOM_RESERVATION_QUERY) {
            if (state.fail === 'reservation') throw new Error(`permission denied for ${String(params[0])}`)
            return state.reserved?.() ?? []
          }
          if (text === ROOM_DIRECTORY_INSERT) {
            if (state.fail === 'insert') throw new Error(`insert failed for ${String(params[2])}`)
            return state.inserted()
          }
          throw new Error('unexpected query')
        },
      } as unknown as EffectDb['sql'],
      close: async () => {
        closed += 1
      },
    }
  }
  return { openWriteDb, queries, counts: () => ({ opened, closed }) }
}

function flagStore(values: Record<string, string | null>) {
  return { get: async (key: string) => values[key] ?? null } as unknown as NonNullable<Env['FLAGS']>
}

type CreateAnswer = { committed: boolean; error: string | null } | Error
function fakeRooms(answer: () => CreateAnswer) {
  const calls: Array<{ name: string; init: RoomInit }> = []
  const rooms = {
    getByName: (name: string) => ({
      create: async (init: RoomInit) => {
        // The RPC structured-clones its argument.
        calls.push({ name, init: structuredClone(init) })
        const value = answer()
        if (value instanceof Error) throw value
        return { ...value, events: [], acks: [] }
      },
    }),
  } as unknown as NonNullable<Env['ROOMS']>
  return { rooms, calls }
}

function jwksFetch(signer: () => TestSigner, state: { calls: number }): typeof fetch {
  return (async () => {
    state.calls += 1
    return new Response(JSON.stringify(signer().jwks), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

const BODY = { competition: 'worldcup', visibility: 'public', capacity: 48, clientRequestId: REQUEST_ID }

describe('mp-api create route (POST /v1/rooms)', () => {
  let signer: TestSigner
  let jwks: { calls: number }
  let logs: string[]
  let spies: Array<ReturnType<typeof vi.spyOn>>
  let writer: ReturnType<typeof fakeWriter>
  let claims: Record<string, unknown>[][]
  let inserts: Record<string, unknown>[][]
  let writerState: Parameters<typeof fakeWriter>[0]
  let rooms: ReturnType<typeof fakeRooms>
  let roomAnswer: () => CreateAnswer
  let codes: string[]

  const env = (overrides: Env = {}): Env => ({
    MP_ENV: 'staging',
    SUPABASE_URL,
    FLAGS: flagStore({ MP_ROOM_RUNTIME: 'do-all' }),
    MP_TICKET_SECRET: SECRET,
    ROOMS: rooms.rooms,
    ...overrides,
  })

  type CallOptions = { env?: Env; body?: unknown; raw?: BodyInit; token?: string | null; claims?: Record<string, unknown>; now?: number; method?: string }

  async function create(options: CallOptions = {}): Promise<Response> {
    resetFlagsCacheForTests()
    const now = options.now ?? NOW
    const token = options.token === undefined ? await signer.sign(supabaseClaims(ISSUER, now, options.claims ?? {})) : options.token
    const headers: Record<string, string> = { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7' }
    if (token) headers.authorization = `Bearer ${token}`
    const body = options.raw ?? JSON.stringify(options.body ?? BODY)
    return handleRequest(new Request('https://mp.38zero.com.br/v1/rooms', { method: options.method ?? 'POST', headers, body: options.method === 'GET' ? undefined : body }), env(options.env), {
      fetchImpl: jwksFetch(() => signer, jwks),
      now: () => now,
      openWriteDb: writer.openWriteDb,
      newNonce: () => NONCE,
      newRoomId: () => ROOM_ID,
      newRoomCode: () => codes.shift() ?? CODE,
      newSeed: () => 1234,
    })
  }

  async function created(response: Response): Promise<{ body: Record<string, unknown>; claims: RoomTicketClaims }> {
    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    const ticket = await verifyRoomTicket(body.ticket, [SECRET])
    expect(ticket).not.toBeNull()
    return { body, claims: ticket as RoomTicketClaims }
  }

  async function error(response: Response): Promise<{ status: number; error: unknown }> {
    return { status: response.status, error: ((await response.json()) as Record<string, unknown>).error }
  }

  beforeEach(async () => {
    resetAuthCacheForTests()
    signer = await createTestSigner()
    jwks = { calls: 0 }
    claims = []
    inserts = []
    codes = []
    writerState = {
      claims: () => [claims.length > 0 ? claims.shift()![0] : claimsRow()],
      inserted: () => (inserts.length > 0 ? inserts.shift()! : [{ room_id: ROOM_ID }]),
    }
    writer = fakeWriter(writerState)
    roomAnswer = () => ({ committed: true, error: null })
    rooms = fakeRooms(() => roomAnswer())
    logs = []
    spies = (['log', 'error', 'warn'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((line: unknown) => { logs.push(String(line)) }))
  })

  afterEach(() => {
    for (const spy of spies) spy.mockRestore()
  })

  it('writes the directory row, creates the room and answers the creator\'s ticket', async () => {
    const response = await create({ body: { ...BODY, formationId: '4-3-3', stars: true, playStyle: 'offensive', speed: 'normal', encyclopedia: true } })
    expect(response.headers.get('cache-control')).toBe('no-store')
    const { body, claims: ticket } = await created(response)
    expect(body).toEqual({ ok: true, code: CODE, created: true, ticket: body.ticket, expiresAt: new Date((NOW_S + 3600) * 1000).toISOString() })
    expect(ticket).toEqual({
      userId: TEST_USER_ID,
      code: CODE,
      iat: NOW_S,
      exp: NOW_S + 3600,
      nonce: NONCE,
      displayName: 'Ana Souza',
      member: true,
      admin: false,
      mod: false,
      chatBan: null,
      formationId: '4-3-3',
      authVersion: 0,
    })
    expect(roomTicketUsable(ticket, CODE, NOW)).toBe(true)

    expect(writer.queries).toEqual([
      { text: ROOM_CREATE_CLAIMS_QUERY, params: [TEST_USER_ID, REQUEST_ID, ENGINE_VERSION] },
      { text: ROOM_DIRECTORY_INSERT, params: [ROOM_ID, CODE, TEST_USER_ID, REQUEST_ID, 'public', 'worldcup', 48] },
    ])
    expect(ROOM_CREATE_CLAIMS_QUERY).toContain('public.mp_room_create_claims($1::uuid, $2::text, $3::integer)')
    expect(ROOM_DIRECTORY_INSERT).toContain("'lobby'")
    expect(ROOM_DIRECTORY_INSERT).toContain('on conflict do nothing')
    expect(writer.counts()).toEqual({ opened: 1, closed: 1 })

    expect(rooms.calls).toHaveLength(1)
    expect(rooms.calls[0].name).toBe(CODE)
    expect(rooms.calls[0].init).toEqual({
      id: ROOM_ID,
      code: CODE,
      visibility: 'public',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 48,
      seed: 1234,
      engineVersion: 7,
      settings: { roundSpeed: 'normal', stars: true, playStyle: 'offensive', encyclopedia: true, memberRoom: true },
      creator: {
        socketId: 'create',
        userId: TEST_USER_ID,
        userKey: await roomUserKey(TEST_USER_ID),
        displayName: 'Ana Souza',
        isMember: true,
        isAdmin: false,
        isModerator: false,
        chatBan: null,
        ticketIssuedAt: NOW_S * 1000,
        formationId: '4-3-3',
      },
    } satisfies RoomInit)
    // No account id, room code, name, token or ticket in a log line.
    const text = logs.join('\n')
    for (const secret of [TEST_USER_ID, CODE, 'Ana Souza', String(body.ticket), REQUEST_ID]) expect(text).not.toContain(secret)
    expect(text).toContain('"evt":"mp-api-room-created"')
  })

  it('a host\'s defaults: fast, no stars, no style, no encyclopedia, no formation, not a member room', async () => {
    claims = [[claimsRow({ is_member: false, display_name: null })]]
    const { claims: ticket } = await created(await create())
    expect(ticket.displayName).toBeNull()
    expect(ticket.formationId).toBeNull()
    expect(rooms.calls[0].init.settings).toEqual({ roundSpeed: 'fast', stars: false, playStyle: null, encyclopedia: false, memberRoom: false })
    expect(rooms.calls[0].init.creator.isMember).toBe(false)
  })

  it('answers 404 room-runtime-off while MP_ROOM_RUNTIME is edge, before the token, the body or the database', async () => {
    for (const overrides of [
      { FLAGS: undefined },
      { FLAGS: flagStore({ MP_ROOM_RUNTIME: 'edge' }) },
      { FLAGS: flagStore({ MP_ROOM_RUNTIME: 'do-percent:0' }) },
      { FLAGS: flagStore({ MP_ROOM_RUNTIME: 'typo', MP_ROOM_STAFF: TEST_USER_ID }) },
      { FLAGS: flagStore({ MP_ROOM_RUNTIME: 'do-all' }), MP_FORCE_LEGACY: '1' },
    ] satisfies Env[]) {
      expect(await error(await create({ env: overrides, token: null, raw: 'not json' }))).toEqual({ status: 404, error: 'room-runtime-off' })
    }
    expect(jwks.calls).toBe(0)
    expect(writer.counts().opened).toBe(0)
    expect(rooms.calls).toHaveLength(0)
  })

  it('do-staff picks only the accounts of MP_ROOM_STAFF; the others get room-runtime-off with nothing written', async () => {
    const staff = flagStore({ MP_ROOM_RUNTIME: 'do-staff', MP_ROOM_STAFF: `${TEST_USER_ID.toUpperCase()}, 00000000-0000-4000-8000-000000000001` })
    await created(await create({ env: { FLAGS: staff } }))
    expect(writer.queries.map((query) => query.text)).toEqual([ROOM_CREATE_CLAIMS_QUERY, ROOM_DIRECTORY_INSERT])
    writer.queries.length = 0
    for (const value of [null, '00000000-0000-4000-8000-000000000001', 'not-a-uuid']) {
      expect(await error(await create({ env: { FLAGS: flagStore({ MP_ROOM_RUNTIME: 'do-staff', MP_ROOM_STAFF: value }) } }))).toEqual({ status: 404, error: 'room-runtime-off' })
    }
    // A new request (no `recovery`): nothing read, nothing written, no room.
    expect(writer.queries).toEqual([])
    expect(writer.counts()).toEqual({ opened: 1, closed: 1 })
    expect(rooms.calls).toHaveLength(1)
  })

  describe('an account the flag does not pick (a drain: do-staff with no staff)', () => {
    const drain = { FLAGS: flagStore({ MP_ROOM_RUNTIME: 'do-staff', MP_ROOM_STAFF: null }) } satisfies Env
    // The recovery of a request id the client is not sure about (src/mpRoomApi.ts).
    const RECOVERY = { ...BODY, recovery: true }

    it('a new request is answered room-runtime-off with no read of the database, even when the directory holds a reservation of the id', async () => {
      writerState.reserved = () => [{ reserved: true }]
      for (const body of [BODY, { ...BODY, recovery: false }, { ...BODY, recovery: 'true' }, { ...BODY, recovery: 1 }]) {
        expect(await error(await create({ env: drain, body }))).toEqual({ status: 404, error: 'room-runtime-off' })
      }
      expect(writer.queries).toEqual([])
      expect(writer.counts()).toEqual({ opened: 0, closed: 0 })
      expect(rooms.calls).toHaveLength(0)
    })

    it('do-percent: the creates of the accounts out of the bucket read the database only when marked recovery, one read each', async () => {
      const bucket = await roomRuntimeBucket(TEST_USER_ID)
      // The test account's bucket is 39: do-percent:<39> leaves it out.
      expect(bucket).toBeGreaterThanOrEqual(1)
      const out = { FLAGS: flagStore({ MP_ROOM_RUNTIME: `do-percent:${bucket}` }) } satisfies Env
      for (let i = 0; i < 5; i++) expect(await error(await create({ env: out }))).toEqual({ status: 404, error: 'room-runtime-off' })
      expect(writer.counts()).toEqual({ opened: 0, closed: 0 })
      for (let i = 0; i < 3; i++) expect(await error(await create({ env: out, body: RECOVERY }))).toEqual({ status: 404, error: 'room-runtime-off' })
      expect(writer.queries).toEqual([1, 2, 3].map(() => ({ text: ROOM_RESERVATION_QUERY, params: [TEST_USER_ID, REQUEST_ID] })))
      expect(writer.counts()).toEqual({ opened: 3, closed: 3 })
      expect(rooms.calls).toHaveLength(0)
    })

    it('a recovery of a request of its own the directory holds goes on as a retry and gets its room', async () => {
      writerState.reserved = () => [{ reserved: true }]
      claims = [[claimsRow(EXISTING)]]
      roomAnswer = () => ({ committed: false, error: 'room-exists' })
      const { body, claims: ticket } = await created(await create({ env: drain, body: RECOVERY }))
      expect(body).toMatchObject({ ok: true, code: 'XYZ6789', created: false })
      expect(ticket).toMatchObject({ userId: TEST_USER_ID, code: 'XYZ6789' })
      // The reservation of the verified account and this request id, then the retry path: no insert.
      expect(writer.queries).toEqual([
        { text: ROOM_RESERVATION_QUERY, params: [TEST_USER_ID, REQUEST_ID] },
        { text: ROOM_CREATE_CLAIMS_QUERY, params: [TEST_USER_ID, REQUEST_ID, ENGINE_VERSION] },
      ])
      expect(writer.counts()).toEqual({ opened: 2, closed: 2 })
      expect(rooms.calls.map((call) => call.init.id)).toEqual([OTHER_ROOM_ID])
      expect(logs.join('\n')).not.toContain(TEST_USER_ID)
    })

    it('the same under do-percent for an account out of the bucket', async () => {
      const bucket = await roomRuntimeBucket(TEST_USER_ID)
      writerState.reserved = () => [{ reserved: true }]
      claims = [[claimsRow(EXISTING)]]
      await created(await create({ env: { FLAGS: flagStore({ MP_ROOM_RUNTIME: `do-percent:${Math.max(1, bucket)}` }) }, body: RECOVERY }))
      expect(writer.queries[0].text).toBe(bucket >= 1 ? ROOM_RESERVATION_QUERY : ROOM_CREATE_CLAIMS_QUERY)
    })

    it('the retry keeps every rule of a retry: another body than its reservation is 409, a refusal is the refusal', async () => {
      writerState.reserved = () => [{ reserved: true }]
      claims = [[claimsRow(EXISTING)]]
      expect(await error(await create({ env: drain, body: { ...RECOVERY, visibility: 'private' } }))).toEqual({ status: 409, error: 'room-request-mismatch' })
      claims = [[claimsRow({ ...EXISTING, is_member: false, existing_visibility: 'private' })]]
      expect(await error(await create({ env: drain, body: { ...RECOVERY, visibility: 'private' } }))).toEqual({ status: 403, error: 'member-required' })
      expect(writer.queries.filter((query) => query.text === ROOM_DIRECTORY_INSERT)).toHaveLength(0)
      expect(rooms.calls).toHaveLength(0)
    })

    it('no reservation, no writer or a read that fails: room-runtime-off, nothing written, the failure logged by class', async () => {
      expect(await error(await create({ env: drain, body: RECOVERY }))).toEqual({ status: 404, error: 'room-runtime-off' })
      writerState.fail = 'reservation'
      expect(await error(await create({ env: drain, body: RECOVERY }))).toEqual({ status: 404, error: 'room-runtime-off' })
      expect(writer.queries.map((query) => query.text)).toEqual([ROOM_RESERVATION_QUERY, ROOM_RESERVATION_QUERY])
      expect(writer.counts()).toEqual({ opened: 2, closed: 2 })
      const failures = logs.filter((line) => line.includes('"evt":"mp-api-room-create-error"'))
      expect(failures).toEqual([JSON.stringify({ evt: 'mp-api-room-create-error', stage: 'reservation', error: 'Error' })])
      expect(logs.join('\n')).not.toContain(TEST_USER_ID)
      // No writer binding: the answer of before, nothing opened.
      const response = await handleRequest(new Request('https://mp.38zero.com.br/v1/rooms', {
        method: 'POST',
        headers: { authorization: `Bearer ${await signer.sign(supabaseClaims(ISSUER, NOW))}` },
        body: JSON.stringify(RECOVERY),
      }), env(drain), { fetchImpl: jwksFetch(() => signer, jwks), now: () => NOW })
      expect(await error(response)).toEqual({ status: 404, error: 'room-runtime-off' })
      expect(rooms.calls).toHaveLength(0)
    })

    it('a token, the address limit and the body come first: no read without a verified account and a request id', async () => {
      expect(await error(await create({ env: drain, body: RECOVERY, token: null }))).toEqual({ status: 401, error: 'missing-token' })
      expect(await error(await create({ env: drain, body: { ...RECOVERY, clientRequestId: 'short' } }))).toEqual({ status: 400, error: 'bad-request' })
      expect(await error(await create({ env: drain, body: { ...RECOVERY, quickPlay: {} } }))).toEqual({ status: 404, error: 'room-runtime-off' })
      expect(writer.counts().opened).toBe(0)
    })
  })

  it('do-percent:N picks a stable bucket of the account, and the staff whatever their bucket', async () => {
    const bucket = await roomRuntimeBucket(TEST_USER_ID)
    expect(bucket).toBe(await roomRuntimeBucket(TEST_USER_ID))
    const percent = (n: number, staff: string | null = null) => flagStore({ MP_ROOM_RUNTIME: `do-percent:${n}`, MP_ROOM_STAFF: staff })
    expect((await create({ env: { FLAGS: percent(bucket + 1) } })).status).toBe(200)
    if (bucket > 0) {
      expect(await error(await create({ env: { FLAGS: percent(bucket) } }))).toEqual({ status: 404, error: 'room-runtime-off' })
      expect((await create({ env: { FLAGS: percent(bucket, TEST_USER_ID) } })).status).toBe(200)
    }
    // The buckets spread: 1000 accounts, each bucket of 10 between 50 and 150.
    const counts = new Array(10).fill(0)
    for (let index = 0; index < 1000; index += 1) {
      const id = `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`
      counts[Math.floor((await roomRuntimeBucket(id)) / 10)] += 1
    }
    for (const count of counts) expect(count).toBeGreaterThan(50)
    for (const count of counts) expect(count).toBeLessThan(150)
  })

  it('roomRuntimePicks follows the four modes', async () => {
    const flags = (raw: string, staff: string | null = null) => parseFlags({ MP_ROOM_RUNTIME: raw, MP_ROOM_STAFF: staff })
    expect(await roomRuntimePicks(flags('edge', TEST_USER_ID), TEST_USER_ID)).toBe(false)
    expect(await roomRuntimePicks(flags('do-all'), TEST_USER_ID)).toBe(true)
    expect(await roomRuntimePicks(flags('do-staff'), TEST_USER_ID)).toBe(false)
    expect(await roomRuntimePicks(flags('do-staff', TEST_USER_ID), TEST_USER_ID)).toBe(true)
    expect(await roomRuntimePicks(flags('do-percent:100'), TEST_USER_ID)).toBe(true)
  })

  it('MP_ROOM_STAFF keeps UUIDs only, lower-cased, at most ROOM_STAFF_MAX', () => {
    expect([...roomStaff(` ${TEST_USER_ID.toUpperCase()},x;y  00000000-0000-4000-8000-000000000001\n`)]).toEqual([TEST_USER_ID, '00000000-0000-4000-8000-000000000001'])
    expect(roomStaff(null).size).toBe(0)
    const many = Array.from({ length: ROOM_STAFF_MAX + 10 }, (_, index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`).join(',')
    expect(roomStaff(many).size).toBe(ROOM_STAFF_MAX)
  })

  it('needs the token, and only POST', async () => {
    expect(await error(await create({ token: null }))).toEqual({ status: 401, error: 'missing-token' })
    expect((await create({ method: 'GET' })).status).toBe(405)
    expect(writer.counts().opened).toBe(0)
  })

  it('refuses a body it cannot read, before the database', async () => {
    const cases: Array<[string | Record<string, unknown>, number, string]> = [
      ['not json', 400, 'bad-request'],
      ['[1]', 400, 'bad-request'],
      ['x'.repeat(ROOM_CREATE_BODY_MAX_BYTES + 1), 400, 'bad-request'],
      [{ ...BODY, clientRequestId: undefined }, 400, 'bad-request'],
      [{ ...BODY, clientRequestId: 'short' }, 400, 'bad-request'],
      [{ ...BODY, clientRequestId: 'has spaces in it!' }, 400, 'bad-request'],
      [{ ...BODY, competition: 'nope' }, 400, 'invalid-room'],
      [{ ...BODY, visibility: 'secret' }, 400, 'invalid-room'],
      [{ ...BODY, capacity: '48' }, 400, 'invalid-room'],
      [{ ...BODY, capacity: 12 }, 400, 'invalid-capacity'],
      // Not a custom room: another runtime flag decides where it goes.
      [{ ...BODY, competition: 'weekend', capacity: 32 }, 404, 'room-runtime-off'],
      [{ ...BODY, dailyChallenge: true }, 404, 'room-runtime-off'],
      [{ ...BODY, weekendEventId: 'e' }, 404, 'room-runtime-off'],
      [{ ...BODY, quickPlay: {} }, 404, 'room-runtime-off'],
    ]
    for (const [body, status, code] of cases) {
      const response = await create(typeof body === 'string' ? { raw: body } : { body })
      expect(await error(response)).toEqual({ status, error: code })
    }
    expect(writer.counts().opened).toBe(0)
  })

  it('takes every size of the legacy table and no other', () => {
    for (const [competition, sizes] of Object.entries(MULTIPLAYER_ROOM_SIZES)) {
      if (competition === 'weekend') continue
      for (const capacity of sizes) expect(roomCreateRequestOf({ ...BODY, competition, capacity }).ok).toBe(true)
      expect(roomCreateRequestOf({ ...BODY, competition, capacity: sizes[0] + 1 })).toEqual({ ok: false, error: 'invalid-capacity' })
    }
  })

  it('answers 503 before writing anything when the secret, the rooms or the writer is missing', async () => {
    expect(await error(await create({ env: { MP_TICKET_SECRET: 'short' } }))).toEqual({ status: 503, error: 'ticket-unavailable' })
    expect(await error(await create({ env: { ROOMS: undefined } }))).toEqual({ status: 503, error: 'room-runtime-unavailable' })
    expect(writer.counts().opened).toBe(0)
    const response = await handleRequest(new Request('https://mp.38zero.com.br/v1/rooms', {
      method: 'POST',
      headers: { authorization: `Bearer ${await signer.sign(supabaseClaims(ISSUER, NOW))}` },
      body: JSON.stringify(BODY),
    }), env(), { fetchImpl: jwksFetch(() => signer, jwks), now: () => NOW })
    expect(await error(response)).toEqual({ status: 503, error: 'db-unavailable' })
    expect(rooms.calls).toHaveLength(0)
    expect(logs.join('\n')).not.toContain(SECRET)
  })

  describe('the rules of the legacy createRoom', () => {
    const refused = async (options: CallOptions, row: Record<string, unknown>, status: number, code: string) => {
      claims = [[claimsRow(row)]]
      expect(await error(await create(options))).toEqual({ status, error: code })
    }

    it('a private room and a member competition need a member; nothing is written', async () => {
      await refused({ body: { ...BODY, visibility: 'private' } }, { is_member: false }, 403, 'member-required')
      await refused({ body: { ...BODY, competition: 'champions', capacity: 36 } }, { is_member: false }, 403, 'member-required')
      claims = [[claimsRow({ is_member: true })]]
      await created(await create({ body: { ...BODY, competition: 'champions', capacity: 36, visibility: 'private' } }))
      expect(writer.queries.filter((query) => query.text === ROOM_DIRECTORY_INSERT)).toHaveLength(1)
    })

    it('a league of the next engine version waits for it, unless the store binary declares it', async () => {
      const bundesliga = { ...BODY, competition: 'bundesliga', capacity: 18 }
      await refused({ body: bundesliga }, {}, 403, 'competition-not-live')
      claims = [[claimsRow({ is_patron: true })]]
      await created(await create({ body: { ...bundesliga, clientPlatform: 'ios', clientStoreVersion: '1.0.3' } }))
      expect(rooms.calls[0].init.engineVersion).toBe(8)
      // The start comes from the database: one that moved earlier makes the league live.
      claims = [[claimsRow({ is_patron: true, engine_starts_at_ms: String(NOW - 1000) })]]
      await created(await create({ body: bundesliga }))
      expect(rooms.calls[1].init.engineVersion).toBe(8)
      // Without an answer from the calendar, the constant.
      claims = [[claimsRow({ engine_starts_at_ms: null })]]
      await created(await create())
      expect(rooms.calls[2].init.engineVersion).toBe(7)
    })

    it('the launch lock of season 7: a Patrono creates the new leagues, and a member still creates the Libertadores', async () => {
      const bundesliga = { ...BODY, competition: 'bundesliga', capacity: 18 }
      const libertadores = { ...BODY, competition: 'libertadores', capacity: 32 }
      await refused({ body: bundesliga, now: NOW_S7 }, { is_member: true, is_patron: false }, 403, 'patron-required')
      claims = [[claimsRow({ is_member: true, is_patron: true })]]
      await created(await create({ body: bundesliga, now: NOW_S7 }))
      // The Libertadores has no launch lock: in season 7 the member rule is its only gate.
      await refused({ body: libertadores, now: NOW_S7 }, { is_member: false, is_patron: false }, 403, 'member-required')
      claims = [[claimsRow({ is_member: true, is_patron: false })]]
      await created(await create({ body: libertadores, now: NOW_S7 }))
      claims = [[claimsRow({ is_member: true, is_patron: true })]]
      await created(await create({ body: libertadores, now: NOW_S7 }))
      // And before season 7, as it was.
      claims = [[claimsRow({ is_member: true })]]
      await created(await create({ body: libertadores }))
    })

    it('ends the Patrono launch lock at the opening of season 8, without ending the Libertadores member rule', async () => {
      const opening = Date.parse('2026-12-21T03:00:00Z')
      const bundesliga = { ...BODY, competition: 'bundesliga', capacity: 18 }
      const libertadores = { ...BODY, competition: 'libertadores', capacity: 32 }
      const member = { is_member: true, is_patron: false }
      const free = { is_member: false, is_patron: false }

      await refused({ body: bundesliga, now: opening - 1 }, free, 403, 'patron-required')
      await refused({ body: bundesliga, now: opening - 1 }, member, 403, 'patron-required')
      await refused({ body: libertadores, now: opening - 1 }, free, 403, 'member-required')
      await refused({ body: libertadores, now: opening }, free, 403, 'member-required')
      expect(rooms.calls).toHaveLength(0)
      expect(writer.queries.filter((query) => query.text === ROOM_DIRECTORY_INSERT)).toHaveLength(0)

      claims = [[claimsRow(free)]]
      await created(await create({ body: bundesliga, now: opening }))
      claims = [[claimsRow(member)]]
      await created(await create({ body: libertadores, now: opening }))
      expect(rooms.calls.map(({ init }) => [init.competition, init.engineVersion])).toEqual([
        ['bundesliga', 8],
        ['libertadores', 8],
      ])
    })

    it('one live room per host; the room of the same request is not another one', async () => {
      await refused({}, { hosts_active_room: true }, 409, 'create-limit-active')
      expect(rooms.calls).toHaveLength(0)
      claims = [[claimsRow({ hosts_active_room: true, ...EXISTING })]]
      const { body } = await created(await create())
      expect(body.code).toBe('XYZ6789')
    })
  })

  describe('idempotent create', () => {
    it('a retry of the same request gets the room of the first try and creates it again', async () => {
      claims = [[claimsRow(EXISTING)]]
      roomAnswer = () => ({ committed: false, error: 'room-exists' })
      const { body, claims: ticket } = await created(await create())
      expect(body).toMatchObject({ ok: true, code: 'XYZ6789', created: false })
      expect(ticket.code).toBe('XYZ6789')
      expect(writer.queries.map((query) => query.text)).toEqual([ROOM_CREATE_CLAIMS_QUERY])
      expect(rooms.calls[0].name).toBe('XYZ6789')
      expect(rooms.calls[0].init).toMatchObject({ id: OTHER_ROOM_ID, code: 'XYZ6789', competition: 'worldcup', league: 'selecoes', capacity: 48, visibility: 'public', engineVersion: 7 })
    })

    it('a retry that asks for another room than its reservation: 409, nothing written, no room, no ticket', async () => {
      const bundesliga = { ...EXISTING, existing_competition: 'bundesliga', existing_capacity: 18 }
      const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
        // The probe of the review: a bundesliga reservation and a World Cup body used to create the
        // bundesliga room on the World Cup's engine version (7).
        [bundesliga, BODY],
        // Another league of the same size: only the competition differs.
        [bundesliga, { ...BODY, competition: 'ligue1', capacity: 18 }],
        [EXISTING, { ...BODY, competition: 'brasileirao', capacity: 20 }],
        [EXISTING, { ...BODY, visibility: 'private' }],
        // A row whose capacity is not the body's (the body's is the only size of the table).
        [{ ...EXISTING, existing_capacity: 32 }, BODY],
      ]
      for (const [row, body] of cases) {
        claims = [[claimsRow({ is_patron: true, ...row })]]
        expect(await error(await create({ body, now: NOW_S7 }))).toEqual({ status: 409, error: 'room-request-mismatch' })
      }
      expect(writer.queries.map((query) => query.text)).toEqual(cases.map(() => ROOM_CREATE_CLAIMS_QUERY))
      expect(writer.counts()).toEqual({ opened: cases.length, closed: cases.length })
      expect(rooms.calls).toHaveLength(0)
      expect(logs.filter((line) => line.includes('"evt":"mp-api-room-create-refused"'))).toHaveLength(cases.length)
      expect(logs.join('\n')).not.toContain('XYZ6789')
      // The body of the reservation: the room of the first try, with the reservation's league and
      // the engine version of that league (8 in season 7), never the version of another body.
      claims = [[claimsRow({ is_patron: true, ...bundesliga })]]
      roomAnswer = () => ({ committed: true, error: null })
      const { body } = await created(await create({ body: { ...BODY, competition: 'bundesliga', capacity: 18 }, now: NOW_S7 }))
      expect(body).toMatchObject({ code: 'XYZ6789', created: false })
      expect(rooms.calls[0].init).toMatchObject({ id: OTHER_ROOM_ID, competition: 'bundesliga', league: 'bundesliga', capacity: 18, engineVersion: 8 })
    })

    it('roomRequestMatches compares competition, visibility and capacity with the reservation', () => {
      const parsed = roomCreateRequestOf(BODY)
      if (!parsed.ok) throw new Error('BODY must parse')
      const room = { competition: 'worldcup', visibility: 'public', capacity: 48 } as const
      expect(roomRequestMatches(parsed.request, room)).toBe(true)
      // The choices the row does not keep do not count.
      expect(roomRequestMatches({ ...parsed.request, speed: 'normal', stars: true, formationId: '4-3-3' }, room)).toBe(true)
      expect(roomRequestMatches(parsed.request, { ...room, competition: 'worldcup2026' })).toBe(false)
      expect(roomRequestMatches(parsed.request, { ...room, visibility: 'private' })).toBe(false)
      expect(roomRequestMatches(parsed.request, { ...room, capacity: 32 })).toBe(false)
    })

    it('a room that failed after the directory row is created by the retry', async () => {
      roomAnswer = () => new Error('Durable Object reset')
      expect(await error(await create())).toEqual({ status: 503, error: 'room-runtime-unavailable' })
      expect(writer.counts()).toEqual({ opened: 1, closed: 1 })
      roomAnswer = () => ({ committed: false, error: 'room-storage-full' })
      claims = [[claimsRow({ ...EXISTING, existing_room_id: ROOM_ID, existing_code: CODE })]]
      expect(await error(await create())).toEqual({ status: 503, error: 'room-runtime-unavailable' })
      // A retry with another body meanwhile: refused, the reservation stays the room of the request.
      claims = [[claimsRow({ ...EXISTING, existing_room_id: ROOM_ID, existing_code: CODE })]]
      expect(await error(await create({ body: { ...BODY, competition: 'brasileirao', capacity: 20 } }))).toEqual({ status: 409, error: 'room-request-mismatch' })
      roomAnswer = () => ({ committed: true, error: null })
      claims = [[claimsRow({ ...EXISTING, existing_room_id: ROOM_ID, existing_code: CODE })]]
      const { body } = await created(await create())
      expect(body).toMatchObject({ code: CODE, created: false })
      expect(rooms.calls.map((call) => call.init.id)).toEqual([ROOM_ID, ROOM_ID, ROOM_ID])
      expect(rooms.calls.map((call) => [call.init.competition, call.init.engineVersion])).toEqual([['worldcup', 7], ['worldcup', 7], ['worldcup', 7]])
      expect(writer.queries.filter((query) => query.text === ROOM_DIRECTORY_INSERT)).toHaveLength(1)
      expect(logs.join('\n')).not.toContain(CODE)
    })

    it('a code another room holds draws another one', async () => {
      codes = ['TAKEN11', 'TAKEN22', 'FREE333']
      inserts = [[], [], [{ room_id: ROOM_ID }]]
      const { body } = await created(await create())
      expect(body.code).toBe('FREE333')
      const inserted = writer.queries.filter((query) => query.text === ROOM_DIRECTORY_INSERT).map((query) => query.params[1])
      expect(inserted).toEqual(['TAKEN11', 'TAKEN22', 'FREE333'])
      // Each miss reads the claims again (was it this request's row?).
      expect(writer.queries.filter((query) => query.text === ROOM_CREATE_CLAIMS_QUERY)).toHaveLength(3)
      expect(rooms.calls[0].name).toBe('FREE333')
    })

    it('another try of the same request that won the row meanwhile: its room, no second row', async () => {
      inserts = [[]]
      claims = [[claimsRow()], [claimsRow(EXISTING)]]
      const { body } = await created(await create())
      expect(body).toMatchObject({ code: 'XYZ6789', created: false })
      expect(writer.queries.filter((query) => query.text === ROOM_DIRECTORY_INSERT)).toHaveLength(1)
      expect(rooms.calls[0].init).toMatchObject({ id: OTHER_ROOM_ID, competition: 'worldcup', engineVersion: 7 })
    })

    it('a concurrent try of the same request with another body won the row: 409, no room, no second row', async () => {
      inserts = [[]]
      claims = [[claimsRow()], [claimsRow({ ...EXISTING, existing_competition: 'brasileirao', existing_capacity: 20 })]]
      expect(await error(await create())).toEqual({ status: 409, error: 'room-request-mismatch' })
      expect(writer.queries.map((query) => query.text)).toEqual([ROOM_CREATE_CLAIMS_QUERY, ROOM_DIRECTORY_INSERT, ROOM_CREATE_CLAIMS_QUERY])
      expect(writer.counts()).toEqual({ opened: 1, closed: 1 })
      expect(rooms.calls).toHaveLength(0)
    })

    it(`gives up after ${ROOM_CODE_TRIES} taken codes`, async () => {
      inserts = Array.from({ length: ROOM_CODE_TRIES }, () => [])
      expect(await error(await create())).toEqual({ status: 503, error: 'code-collision' })
      expect(writer.queries.filter((query) => query.text === ROOM_DIRECTORY_INSERT)).toHaveLength(ROOM_CODE_TRIES)
      expect(rooms.calls).toHaveLength(0)
    })
  })

  it('a database error answers 503 db-error and logs its class only', async () => {
    writerState.fail = 'claims'
    expect(await error(await create())).toEqual({ status: 503, error: 'db-error' })
    writerState.fail = 'insert'
    expect(await error(await create())).toEqual({ status: 503, error: 'db-error' })
    expect(writer.counts()).toEqual({ opened: 2, closed: 2 })
    expect(rooms.calls).toHaveLength(0)
    expect(logs.join('\n')).not.toContain(TEST_USER_ID)
    expect(logs.filter((line) => line.includes('"evt":"mp-api-room-create-error"'))).toHaveLength(2)
  })

  it('a claims row it cannot read is a database error, never a room', async () => {
    expect(() => createClaimsOf(undefined)).toThrow()
    expect(() => createClaimsOf(claimsRow({ ...EXISTING, existing_code: 'ABC' }))).toThrow()
    expect(() => createClaimsOf(claimsRow({ ...EXISTING, existing_competition: null }))).toThrow()
    expect(() => createClaimsOf(claimsRow({ auth_version: '-1' }))).toThrow()
    claims = [[claimsRow({ ...EXISTING, existing_competition: 'weekend' })]]
    expect(await error(await create())).toEqual({ status: 503, error: 'db-error' })
    expect(rooms.calls).toHaveLength(0)
  })

  it('the server\'s table of a room (both runtimes) is the client\'s: sizes, league and format, member host', () => {
    const server = Object.keys(MULTIPLAYER_ROOM_SIZES).sort()
    expect(server).toEqual(Object.keys(CLIENT_ROOM_SIZES).sort())
    for (const competition of server as MultiplayerCompetition[]) {
      expect(MULTIPLAYER_ROOM_SIZES[competition], competition).toEqual(CLIENT_ROOM_SIZES[competition])
      // The Weekend room takes its league from the rotation of the edition, not from this map.
      if (competition !== 'weekend') expect(multiplayerCompetitionConfig(competition), competition).toEqual(clientCompetitionConfig(competition))
      expect(multiplayerHostNeedsMember(competition), competition).toBe(multiplayerCompetitionRequiresMemberToCreate(competition))
    }
  })

  it('a room code: 7 letters of the room alphabet', () => {
    for (let index = 0; index < 200; index += 1) expect(newRoomCode()).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{7}$/)
  })
})
