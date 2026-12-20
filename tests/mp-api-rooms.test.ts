// mp-api room routes (issue #1, Phase 3, 4/7): POST /v1/rooms/<CODE>/ticket signs a room ticket,
// GET /v1/rooms/<CODE>/ws forwards the WebSocket to RoomDO. These run the handler in Node with a
// fake database, flag store and Durable Object namespace; tests/deno/mpRoomTicketClaimsDb.ts runs
// the claims SQL as mp_api_reader against the db:verify database. Also the RoomAuth entrypoint's
// logic (roomAuth.ts): what a room asks about its accounts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MP_TICKET_MAX_LENGTH } from '../supabase/functions/_shared/mpCore/protocol'
import { ROOM_FORMATION_IDS } from '../supabase/functions/_shared/mpCore/room'
import { roomTicketUsable, verifyRoomTicket } from '../supabase/functions/_shared/mpCore/roomTicket'
import type { RoomTicketClaims } from '../supabase/functions/_shared/mpCore/roomTicket'
import { isProfaneDisplayName } from '../supabase/functions/_shared/profanity'
import { resetAuthCacheForTests } from '../workers/mp-api/src/auth'
import type { ReadDb } from '../workers/mp-api/src/db'
import type { Env } from '../workers/mp-api/src/env'
import type { EffectDb } from '../workers/mp-api/src/roomEffects'
import { resetFlagsCacheForTests } from '../workers/mp-api/src/flags'
import { handleRequest } from '../workers/mp-api/src/handler'
import { ROOM_AUTH_ACCOUNTS_MAX, roomAccountAuth } from '../workers/mp-api/src/roomAuth'
import { ROOM_SEAT_CHECK_MS, ROOM_TICKET_BODY_MAX_BYTES, roomPathOf, roomSeatHeld, ticketFormation } from '../workers/mp-api/src/rooms'
import { ROOM_AUTH_STATE_QUERY, ROOM_TICKET_QUERY, ticketAccountOf, ticketDisplayName } from '../workers/mp-api/src/roomTicketClaims'
import { createTestSigner, supabaseClaims, TEST_USER_ID } from './mp-api-jwt'
import type { TestSigner } from './mp-api-jwt'

const SUPABASE_URL = 'https://project-ref.supabase.co'
const ISSUER = `${SUPABASE_URL}/auth/v1`
const NOW = Date.parse('2026-11-20T12:00:00Z')
const NOW_S = Math.floor(NOW / 1000)
// Obviously fake: 38 characters, above the 32 the ticket module requires.
const SECRET = 'test-secret-0123456789-abcdefghijklmnop'
const NONCE = 'test_nonce-0123456789A'
const CODE = 'ABC2345'

type Query = { text: string; params: unknown[] }

function claimsRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    display_name: 'Ana Souza',
    is_member: false,
    is_admin: false,
    is_moderator: false,
    chat_banned: false,
    chat_ban_until_ms: null,
    auth_version: '0',
    // mp_room_live_rooms (0250): nothing to count.
    hosts_directory_room: false,
    directory_joined: 0,
    legacy_joined: 0,
    // mp_room_prepare_ticket (0255).
    outcome: 'subscribed',
    ...overrides,
  }
}

function fakeDb(answer: () => Record<string, unknown>[] | Promise<Record<string, unknown>[]>) {
  const queries: Query[] = []
  let opened = 0
  let closed = 0
  const unsafe = async (text: string, params: unknown[] = []) => {
    queries.push({ text, params })
    return answer()
  }
  const openDb = (): ReadDb => {
    opened += 1
    return {
      sql: { unsafe },
      close: async () => {
        closed += 1
      },
    }
  }
  return { openDb, unsafe, queries, counts: () => ({ opened, closed }) }
}

function flagStore(roomRuntime: string | null) {
  return {
    get: async (key: string) => (key === 'MP_ROOM_RUNTIME' ? roomRuntime : null),
  } as unknown as NonNullable<Env['FLAGS']>
}

function fakeRooms(answer: Response | Error = new Response('from-room', { status: 200 })) {
  const calls: Array<{ name: string; request: Request }> = []
  const rooms = {
    getByName: (name: string) => ({
      fetch: async (request: Request) => {
        calls.push({ name, request })
        if (answer instanceof Error) throw answer
        return answer
      },
    }),
  } as unknown as NonNullable<Env['ROOMS']>
  return { rooms, calls }
}

// RoomDO's seat check (RoomDO.seatHeld): what the room answers, or a throw, or no answer at all.
function seatRooms(answer: unknown | Error | 'hang') {
  const asked: Array<{ name: string; userId: string }> = []
  const rooms = {
    getByName: (name: string) => ({
      seatHeld: async (userId: string) => {
        asked.push({ name, userId })
        if (answer instanceof Error) throw answer
        if (answer === 'hang') return new Promise(() => {})
        return answer
      },
      fetch: async () => { throw new Error('the ticket route never forwards a request') },
    }),
  } as unknown as NonNullable<Env['ROOMS']>
  return { rooms, asked }
}

function jwksFetch(signer: () => TestSigner, state: { calls: number; down: boolean }): typeof fetch {
  return (async () => {
    state.calls += 1
    if (state.down) throw new TypeError('fetch failed')
    return new Response(JSON.stringify(signer().jwks), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}

describe('mp-api room routes', () => {
  let signer: TestSigner
  let jwks: { calls: number; down: boolean }
  let logs: string[]
  let spies: Array<ReturnType<typeof vi.spyOn>>
  let db: ReturnType<typeof fakeDb>
  let rows: Record<string, unknown>[]
  let writer: ReturnType<typeof fakeDb>

  const env = (overrides: Env = {}): Env => ({
    MP_ENV: 'staging',
    SUPABASE_URL,
    FLAGS: flagStore('do-staff'),
    MP_TICKET_SECRET: SECRET,
    ...overrides,
  })

  type CallOptions = { env?: Env; headers?: Record<string, string>; body?: BodyInit | null; method?: string; now?: () => number }

  async function call(path: string, options: CallOptions = {}): Promise<Response> {
    // The flag cache lives for 30 s per isolate; every call here reads the store of its own env.
    resetFlagsCacheForTests()
    const init: RequestInit & { duplex?: 'half' } = { method: options.method ?? 'POST', headers: options.headers }
    if (options.body !== undefined) init.body = options.body
    if (options.body instanceof ReadableStream) init.duplex = 'half'
    return handleRequest(new Request(`https://mp.38zero.com.br${path}`, init), env(options.env), {
      fetchImpl: jwksFetch(() => signer, jwks),
      now: options.now ?? (() => NOW),
      openDb: db.openDb,
      openWriteDb: () => ({ ...writer.openDb(), sql: { unsafe: async (text, params) => writer.unsafe(text, params), begin: async () => { throw new Error('unexpected transaction') } } } satisfies EffectDb),
      newNonce: () => NONCE,
    })
  }

  async function token(overrides: Record<string, unknown> = {}): Promise<string> {
    return signer.sign(supabaseClaims(ISSUER, NOW, overrides))
  }

  async function ticketCall(options: CallOptions & { claims?: Record<string, unknown>; code?: string } = {}) {
    const headers = { authorization: `Bearer ${await token(options.claims)}`, ...options.headers }
    return call(`/v1/rooms/${options.code ?? CODE}/ticket`, { ...options, headers })
  }

  async function issued(response: Response): Promise<{ body: Record<string, unknown>; claims: RoomTicketClaims }> {
    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    const claims = await verifyRoomTicket(body.ticket, [SECRET])
    expect(claims).not.toBeNull()
    return { body, claims: claims as RoomTicketClaims }
  }

  beforeEach(async () => {
    resetAuthCacheForTests()
    signer = await createTestSigner()
    jwks = { calls: 0, down: false }
    rows = [claimsRow()]
    db = fakeDb(() => { throw new Error('unexpected reader query') })
    writer = fakeDb(() => rows)
    logs = []
    spies = (['log', 'error', 'warn'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((line: unknown) => { logs.push(String(line)) }))
  })

  afterEach(() => {
    for (const spy of spies) spy.mockRestore()
  })

  describe('POST /v1/rooms/<CODE>/ticket', () => {
    it.each([48, 64])('uses one database round trip per initial ticket and reconnect in a %i-seat room', async (capacity) => {
      const accounts = Array.from({ length: capacity }, (_, index) =>
        `233019b4-090e-420d-9aa7-${String(index + 1).padStart(12, '0')}`)
      const sessions = await Promise.all(accounts.map((sub) => token({ sub })))
      const askForTickets = async () => {
        const responses = await Promise.all(sessions.map((session) => call(`/v1/rooms/${CODE}/ticket`, {
          env: { ROOMS: rooms as unknown as Env['ROOMS'] },
          headers: { authorization: `Bearer ${session}` },
        })))
        const tickets = await Promise.all(responses.map(issued))
        expect(tickets.map(({ claims }) => claims.userId)).toEqual(accounts)
        expect(tickets.every(({ claims }) => claims.code === CODE)).toBe(true)
      }
      const seats = new Set<string>()
      const asked: string[] = []
      const rooms = { getByName: (name: string) => ({ seatHeld: async (account: string) => {
        expect(name).toBe(CODE)
        asked.push(account)
        return seats.has(account)
      } }) }
      await askForTickets()
      expect(asked).toEqual([])
      const initial = { reader: db.queries.length, writer: writer.queries.length }

      // The room is full and everyone has two other rooms. The directory projection may be late;
      // only the DO confirms these reconnects. All these accounts already had tickets.
      for (const account of accounts) seats.add(account)
      rows = [claimsRow({ legacy_joined: 2 })]
      await askForTickets()
      expect(asked.sort()).toEqual([...accounts].sort())
      expect({ initial, reconnect: {
        reader: db.queries.length - initial.reader,
        writer: writer.queries.length - initial.writer,
      } }).toEqual({ initial: { reader: 0, writer: capacity }, reconnect: { reader: 0, writer: capacity } })
    })

    it('does not sign without exactly one confirmed preparation from the writer', async () => {
      for (const [answer, status, error] of [
        [[{ outcome: 'room-not-in-directory' }], 404, 'room-not-found'],
        [[claimsRow({ outcome: 'invalid-answer' })], 503, 'db-error'],
        [[claimsRow({ outcome: undefined })], 503, 'db-error'],
        [[claimsRow(), claimsRow()], 503, 'db-error'],
        [[], 503, 'db-error'],
      ] as const) {
        rows = [...answer]
        const response = await ticketCall()
        expect(response.status).toBe(status)
        expect(await response.json()).toEqual({ ok: false, error })
      }
      expect(writer.counts()).toEqual({ opened: 5, closed: 5 })
    })

    it('signs a ticket for the account and the room, with no-store', async () => {
      const response = await ticketCall({ code: 'abc2345' })
      expect(response.headers.get('cache-control')).toBe('no-store')
      const { body, claims } = await issued(response)
      expect(claims).toEqual({
        userId: TEST_USER_ID,
        code: CODE,
        iat: NOW_S,
        exp: NOW_S + 3600,
        nonce: NONCE,
        displayName: 'Ana Souza',
        member: false,
        admin: false,
        mod: false,
        chatBan: null,
        formationId: null,
        authVersion: 0,
      })
      expect(body).toEqual({ ok: true, ticket: body.ticket, expiresAt: new Date((NOW_S + 3600) * 1000).toISOString() })
      expect(roomTicketUsable(claims, CODE, NOW)).toBe(true)
      // Another secret does not verify it.
      expect(await verifyRoomTicket(body.ticket, ['another-secret-0123456789-abcdefghij'])).toBeNull()
      expect(writer.queries).toEqual([{ text: ROOM_TICKET_QUERY, params: [TEST_USER_ID, CODE] }])
      expect(writer.queries[0].text).toContain('public.mp_room_prepare_ticket($1::uuid, $2::text)')
      expect(writer.counts()).toEqual({ opened: 1, closed: 1 })
      expect(db.counts()).toEqual({ opened: 0, closed: 0 })
    })

    it('answers a token whose account was deleted since as it answers a token it refuses (401 invalid-token), and signs nothing', async () => {
      // A Supabase token stays valid until its exp after the deletion: the read says the account is
      // gone. A deleted account gets no ticket even at the join limit; the room is not asked.
      // The answer must not say whether the account exists: status, body and headers are the ones of
      // a token signed by another key.
      const shape = async (response: Response) => ({ status: response.status, body: await response.text(), headers: [...response.headers].sort() })
      const forged = await (await createTestSigner(signer.kid)).sign(supabaseClaims(ISSUER, NOW))
      const refused = await shape(await call(`/v1/rooms/${CODE}/ticket`, { headers: { authorization: `Bearer ${forged}` } }))
      expect(refused).toMatchObject({ status: 401, body: JSON.stringify({ ok: false, error: 'invalid-token' }) })
      const asked: string[] = []
      const rooms = { getByName: (name: string) => ({ seatHeld: async () => { asked.push(name); return true } }) }
      rows = [{ outcome: 'account-deleted', legacy_joined: 2 }]
      const deleted = await ticketCall({ env: { ROOMS: rooms as never } })
      expect(await shape(deleted)).toEqual(refused)
      expect(logs).toContain(JSON.stringify({ evt: 'mp-api-ticket-refused', reason: 'account-deleted' }))
      expect(logs.join('\n')).not.toContain(TEST_USER_ID)
      expect(asked).toEqual([])
      rows = [claimsRow()]
      await issued(await ticketCall())
    })

    it('answers 404 room-runtime-off while MP_ROOM_RUNTIME is edge, before the token or the database', async () => {
      for (const overrides of [
        { FLAGS: undefined },
        { FLAGS: flagStore('edge') },
        { FLAGS: flagStore('do-percent:0') },
        { FLAGS: flagStore('typo') },
        { FLAGS: flagStore('do-all'), MP_FORCE_LEGACY: '1' },
      ] satisfies Env[]) {
        const response = await ticketCall({ env: overrides })
        expect(response.status).toBe(404)
        expect(await response.json()).toEqual({ ok: false, error: 'room-runtime-off' })
      }
      expect(jwks.calls).toBe(0)
      expect(writer.counts().opened).toBe(0)
    })

    it('issues tickets under every DO runtime mode', async () => {
      for (const mode of ['do-staff', 'do-percent:5', 'do-percent:100', 'do-all']) {
        expect((await ticketCall({ env: { FLAGS: flagStore(mode) } })).status).toBe(200)
      }
    })

    it('answers 404 not-found for a code that is not 7 letters and digits', async () => {
      for (const code of ['ABC234', 'ABC23456', 'ABC-234', 'ABC 234', '%41BC2345', 'ÁBC2345', 'ABC234_', '']) {
        const response = await ticketCall({ code })
        expect(response.status).toBe(404)
        expect(await response.json()).toEqual({ ok: false, error: 'not-found' })
      }
      expect(roomPathOf('/v1/rooms/abc2345/ticket')).toEqual({ route: 'room-ticket', code: CODE })
      expect(roomPathOf('/v1/rooms/ABC2345/ws')).toEqual({ route: 'room-ws', code: CODE })
      expect(roomPathOf('/v1/rooms/ABC2345/ticket/')).toBeNull()
      expect(roomPathOf('/v1/rooms/ABC23/ws')).toEqual({ route: 'room-ws', code: null })
      expect(jwks.calls).toBe(0)
    })

    it('takes POST only, and answers the CORS preflight', async () => {
      const get = await call(`/v1/rooms/${CODE}/ticket`, { method: 'GET' })
      expect(get.status).toBe(405)
      expect(get.headers.get('allow')).toBe('POST, OPTIONS')
      const preflight = await call(`/v1/rooms/${CODE}/ticket`, { method: 'OPTIONS', headers: { origin: 'https://38zero.com.br' } })
      expect(preflight.status).toBe(204)
      expect(preflight.headers.get('access-control-allow-origin')).toBe('https://38zero.com.br')
      expect(preflight.headers.get('access-control-allow-methods')).toContain('POST')
      const ok = await ticketCall({ headers: { origin: 'https://38nil.fun' } })
      expect(ok.headers.get('access-control-allow-origin')).toBe('https://38nil.fun')
      const other = await ticketCall({ headers: { origin: 'https://example.com' } })
      expect(other.headers.get('access-control-allow-origin')).toBeNull()
    })

    it('needs a valid Supabase token: 401 without one or with a bad one, 503 when the keys are down', async () => {
      const missing = await call(`/v1/rooms/${CODE}/ticket`)
      expect(missing.status).toBe(401)
      expect(await missing.json()).toEqual({ ok: false, error: 'missing-token' })

      const forged = await (await createTestSigner(signer.kid)).sign(supabaseClaims(ISSUER, NOW))
      const refused = await call(`/v1/rooms/${CODE}/ticket`, { headers: { authorization: `Bearer ${forged}` } })
      expect(refused.status).toBe(401)
      expect(await refused.json()).toEqual({ ok: false, error: 'invalid-token' })

      const expired = await ticketCall({ claims: { exp: NOW_S - 1 } })
      expect(expired.status).toBe(401)
      expect(await expired.json()).toEqual({ ok: false, error: 'token-expired' })

      resetAuthCacheForTests()
      jwks.down = true
      const down = await ticketCall()
      expect(down.status).toBe(503)
      expect(await down.json()).toEqual({ ok: false, error: 'auth-unavailable' })
      expect(writer.counts().opened).toBe(0)
    })

    it('gives anonymous Supabase accounts a ticket, as the legacy server seats them', async () => {
      const { claims } = await issued(await ticketCall({ claims: { is_anonymous: true } }))
      expect(claims.userId).toBe(TEST_USER_ID)
    })

    it('caps exp at one hour after iat, keeps a shorter token exp, and refuses an exp at iat', async () => {
      const long = await issued(await ticketCall({ claims: { exp: NOW_S + 7200 } }))
      expect(long.claims.exp).toBe(NOW_S + 3600)
      expect(long.body.expiresAt).toBe(new Date((NOW_S + 3600) * 1000).toISOString())

      const short = await issued(await ticketCall({ claims: { exp: NOW_S + 600 } }))
      expect(short.claims.exp).toBe(NOW_S + 600)
      expect(short.body.expiresAt).toBe(new Date((NOW_S + 600) * 1000).toISOString())

      // The clock read by the handler is ahead of the one the JWT check read (a step of NTP):
      // the token is still valid for the check, but the ticket would end before it starts.
      let reads = 0
      const steppedBack = () => (reads++ === 0 ? NOW + 5000 : NOW)
      const late = await ticketCall({ claims: { exp: NOW_S + 2 }, now: steppedBack })
      expect(late.status).toBe(401)
      expect(await late.json()).toEqual({ ok: false, error: 'token-expired' })
      expect(writer.counts().opened).toBe(2)
    })

    it('maps the claims row: member, admin, moderator and the chat ban', async () => {
      const cases: Array<[Record<string, unknown>, Partial<RoomTicketClaims>]> = [
        [{ is_member: true }, { member: true, admin: false, mod: false, chatBan: null }],
        [{ is_admin: true }, { member: false, admin: true, mod: false }],
        [{ is_moderator: true }, { admin: false, mod: true }],
        [{ is_admin: true, is_moderator: true, is_member: true }, { member: true, admin: true, mod: true }],
        [{ chat_banned: true, chat_ban_until_ms: null }, { chatBan: { until: null } }],
        [{ chat_banned: true, chat_ban_until_ms: '1795000000123' }, { chatBan: { until: 1795000000123 } }],
        // A value a ticket cannot carry is a ban without an end, never no ban.
        [{ chat_banned: true, chat_ban_until_ms: '99999999999999999999' }, { chatBan: { until: null } }],
        [{ chat_banned: true, chat_ban_until_ms: 'garbage' }, { chatBan: { until: null } }],
        [{ chat_banned: false, chat_ban_until_ms: '1795000000123' }, { chatBan: null }],
        // Booleans only count when they are true booleans.
        [{ is_member: 'true', is_admin: 1, is_moderator: 't', chat_banned: 'true' }, { member: false, admin: false, mod: false, chatBan: null }],
      ]
      for (const [row, expected] of cases) {
        rows = [claimsRow(row)]
        const { claims } = await issued(await ticketCall())
        expect(claims).toMatchObject(expected)
      }
      // The standalone read-only claims parser defaults to a plain profile.
      expect(ticketAccountOf(undefined)).toMatchObject({ displayName: null, member: false, admin: false, mod: false, chatBan: null })
    })

    it('cleans the display name as the legacy seat does, and cuts a long one to 24 code points', async () => {
      const profane = 'arrombado'
      expect(isProfaneDisplayName(profane)).toBe(true)
      const fourByte = '𝔄'.repeat(30)
      const cases: Array<[unknown, string | null]> = [
        ['  Ana \n\t Souza  ', 'Ana Souza'],
        ['A'.repeat(40), 'A'.repeat(24)],
        [fourByte, '𝔄'.repeat(24)],
        // A cut that ends on a space keeps it, as `.slice(0, 24)` does.
        [`${'B'.repeat(23)} tail`, `${'B'.repeat(23)} `],
        [profane, null],
        [`Sou ${profane}`, null],
        ['   ', null],
        ['', null],
        [null, null],
        [42, null],
      ]
      for (const [stored, expected] of cases) {
        expect(ticketDisplayName(stored)).toBe(expected)
        rows = [claimsRow({ display_name: stored })]
        const { body, claims } = await issued(await ticketCall())
        expect(claims.displayName).toBe(expected)
        expect(String(body.ticket).length).toBeLessThanOrEqual(MP_TICKET_MAX_LENGTH)
      }
      expect(ticketAccountOf(undefined)).toEqual({ displayName: null, member: false, admin: false, mod: false, chatBan: null, authVersion: 0 })
    })

    it('reads an optional formation from the body; an unknown one is null', async () => {
      const cases: Array<[BodyInit | null | undefined, string | null]> = [
        [undefined, null],
        ['', null],
        ['  ', null],
        ['{}', null],
        [JSON.stringify({ formationId: '4-4-2' }), '4-4-2'],
        [JSON.stringify({ formationId: '9-9-9' }), null],
        [JSON.stringify({ formationId: 442 }), null],
        [JSON.stringify({ formationId: ' 4-4-2' }), null],
        [JSON.stringify({ formationId: 'constructor' }), null],
        ['{"__proto__": {"formationId": "4-4-2"}}', null],
        [JSON.stringify({ other: 'x', formationId: '3-5-2' }), '3-5-2'],
      ]
      for (const [body, expected] of cases) {
        const { claims } = await issued(await ticketCall({ body }))
        expect(claims.formationId).toBe(expected)
      }
      for (const id of ROOM_FORMATION_IDS) expect(ticketFormation(JSON.stringify({ formationId: id }))).toBe(id)
    })

    it('answers 400 bad-request for a body that is not a JSON object, not UTF-8 or over 1 KB', async () => {
      const fitted = JSON.stringify({ formationId: '4-4-2' })
      const exact = fitted + ' '.repeat(ROOM_TICKET_BODY_MAX_BYTES - fitted.length)
      expect((await issued(await ticketCall({ body: exact }))).claims.formationId).toBe('4-4-2')

      const stream = (text: string) => new ReadableStream<Uint8Array>({
        start(controller) {
          const bytes = new TextEncoder().encode(text)
          // Two chunks, so the limit is counted across them.
          controller.enqueue(bytes.slice(0, 600))
          controller.enqueue(bytes.slice(600))
          controller.close()
        },
      })
      const bad: Array<[BodyInit, Record<string, string>?]> = [
        ['{"formationId": '],
        ['[]'],
        ['null'],
        ['"4-4-2"'],
        ['42'],
        [new Uint8Array([0x7b, 0xff, 0x7d])],
        [exact + ' '],
        [stream(exact + ' ')],
        // A chunk that is not bytes is refused too.
        [new ReadableStream<string>({ start(controller) { controller.enqueue(fitted); controller.close() } })],
        // A declared length over the limit is refused before reading.
        [fitted, { 'content-length': String(ROOM_TICKET_BODY_MAX_BYTES + 1) }],
      ]
      for (const [body, headers] of bad) {
        const response = await ticketCall({ body, headers })
        expect(response.status).toBe(400)
        expect(await response.json()).toEqual({ ok: false, error: 'bad-request' })
      }
      expect((await issued(await ticketCall({ body: stream(exact) }))).claims.formationId).toBe('4-4-2')
      expect(writer.counts().opened).toBe(2)
    })

    it('answers 503 ticket-unavailable without a usable secret, and never logs it', async () => {
      const short = 'short-secret-0123456789-abcdefg'
      expect(short.length).toBe(31)
      for (const secret of [undefined, '', short]) {
        const response = await ticketCall({ env: { MP_TICKET_SECRET: secret } })
        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({ ok: false, error: 'ticket-unavailable' })
      }
      expect(writer.counts().opened).toBe(0)
      expect(logs.filter((line) => line.includes('mp-api-ticket-secret-unusable'))).toEqual([
        JSON.stringify({ evt: 'mp-api-ticket-secret-unusable', reason: 'missing' }),
        JSON.stringify({ evt: 'mp-api-ticket-secret-unusable', reason: 'too-short' }),
        JSON.stringify({ evt: 'mp-api-ticket-secret-unusable', reason: 'too-short' }),
      ])
      expect(logs.join('\n')).not.toContain(short)
    })

    it('answers 503 when the database is missing or fails, logging the error class only', async () => {
      const noDb = await handleRequest(
        new Request(`https://mp.38zero.com.br/v1/rooms/${CODE}/ticket`, { method: 'POST', headers: { authorization: `Bearer ${await token()}` } }),
        env(),
        { fetchImpl: jwksFetch(() => signer, jwks), now: () => NOW, openWriteDb: () => null },
      )
      expect(noDb.status).toBe(503)
      expect(await noDb.json()).toEqual({ ok: false, error: 'db-unavailable' })

      writer = fakeDb(() => { throw new SyntaxError(`invalid input syntax for type uuid: "${TEST_USER_ID}"`) })
      const failed = await ticketCall()
      expect(failed.status).toBe(503)
      expect(await failed.json()).toEqual({ ok: false, error: 'db-error' })
      expect(writer.counts()).toEqual({ opened: 1, closed: 1 })
      expect(logs).toContain(JSON.stringify({ evt: 'mp-api-ticket-claims-error', error: 'SyntaxError' }))
      expect(logs.join('\n')).not.toContain(TEST_USER_ID)
    })

    it('answers 503 when the preparation rejects an invalid account id, and logs no id', async () => {
      const odd = '00000000-0000-0000-0000-000000000001'
      const response = await ticketCall({ claims: { sub: odd } })
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ ok: false, error: 'db-error' })
      expect(logs).toContain(JSON.stringify({ evt: 'mp-api-ticket-claims-error', error: 'Error' }))
      expect(logs.join('\n')).not.toContain(odd)
    })

    it('keeps the kill switch and the room limit per address in front of the token check, not IP_LIMIT', async () => {
      const disabled = await ticketCall({ env: { MP_API_DISABLED: '1' } })
      expect(disabled.status).toBe(503)
      expect(await disabled.json()).toEqual({ ok: false, error: 'mp-api-disabled' })
      const keys: string[] = []
      const refusing = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false } } } as unknown as RateLimit
      const limited = await ticketCall({ env: { ROOM_IP_LIMIT: refusing }, headers: { 'cf-connecting-ip': '203.0.113.7' } })
      expect(limited.status).toBe(429)
      expect(await limited.json()).toEqual({ ok: false, error: 'rate-limited' })
      expect(keys).toEqual(['203.0.113.7'])
      expect(jwks.calls).toBe(0)
      // The limit of the other routes (120 a minute) does not count here: a room of 64 behind one
      // address asks for its tickets and opens its sockets at once.
      const other = await ticketCall({ env: { IP_LIMIT: refusing }, headers: { 'cf-connecting-ip': '203.0.113.7' } })
      expect(other.status).toBe(200)
      // A limiter that fails lets the request through.
      const broken = { limit: async () => { throw new Error('down') } } as unknown as RateLimit
      expect((await ticketCall({ env: { ROOM_IP_LIMIT: broken }, headers: { 'cf-connecting-ip': '203.0.113.7' } })).status).toBe(200)
    })

    it('limits the tickets of one account, keyed by the account and after the token check', async () => {
      const keys: string[] = []
      let allow = true
      const perAccount = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: allow } } } as unknown as RateLimit
      expect((await ticketCall({ env: { TICKET_LIMIT: perAccount } })).status).toBe(200)
      allow = false
      const refused = await ticketCall({ env: { TICKET_LIMIT: perAccount } })
      expect(refused.status).toBe(429)
      expect(refused.headers.get('retry-after')).toBe('60')
      expect(keys).toEqual([TEST_USER_ID, TEST_USER_ID])
      // Refused before the database; no token, no call to the limiter.
      expect(writer.counts().opened).toBe(1)
      expect((await call(`/v1/rooms/${CODE}/ticket`, { env: { TICKET_LIMIT: perAccount } })).status).toBe(401)
      expect(keys).toHaveLength(2)
      expect(logs.join('\n')).not.toContain(TEST_USER_ID)
    })

    it('signs the authorization version read with the claims, and refuses to sign one it cannot read', async () => {
      rows = [claimsRow({ auth_version: '7', is_moderator: true })]
      expect((await issued(await ticketCall())).claims).toMatchObject({ authVersion: 7, mod: true })
      rows = [claimsRow({ auth_version: 3 })]
      expect((await issued(await ticketCall())).claims.authVersion).toBe(3)
      for (const bad of ['-1', '1.5', 'x', null, '99999999999999999999']) {
        rows = [claimsRow({ auth_version: bad })]
        const response = await ticketCall()
        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({ ok: false, error: 'db-error' })
      }
    })

    describe('join limit across both runtimes (0250)', () => {
      const refusedLine = JSON.stringify({ evt: 'mp-api-ticket-refused', reason: 'join-limit-active' })
      const seatHeldLine = JSON.stringify({ evt: 'mp-api-ticket-seat-held' })
      const AT_LIMIT = [
        { legacy_joined: 2, directory_joined: 0 },
        { legacy_joined: 0, directory_joined: 2 },
        { legacy_joined: 1, directory_joined: 1 },
        { legacy_joined: 3, directory_joined: 4 },
        // Hosting a room counts for the create limit only, never here.
        { legacy_joined: 2, directory_joined: 0, hosts_directory_room: true },
      ]
      const noLeak = () => {
        const everything = logs.join('\n')
        expect(everything).not.toContain(TEST_USER_ID)
        expect(everything).not.toContain(CODE)
        expect(everything).not.toContain('Ana Souza')
      }

      it('lets the account in under the limit without asking the room', async () => {
        const { rooms, asked } = seatRooms(new Error('the room must not be asked under the limit'))
        for (const live of [
          { legacy_joined: 0, directory_joined: 0 },
          { legacy_joined: 1, directory_joined: 0 },
          { legacy_joined: 0, directory_joined: 1 },
          { legacy_joined: 1, directory_joined: 0, hosts_directory_room: true },
        ]) {
          logs.length = 0
          rows = [claimsRow(live)]
          const { claims } = await issued(await ticketCall({ env: { ROOMS: rooms } }))
          expect(claims.userId, JSON.stringify(live)).toBe(TEST_USER_ID)
          expect(logs).not.toContain(refusedLine)
        }
        // No binding is needed under the limit either.
        expect((await ticketCall()).status).toBe(200)
        expect(asked).toEqual([])
      })

      it('refuses an account at the limit whose room says it holds no seat there, and signs nothing', async () => {
        // No seat: never seated, the seat given up with `leave` (a new join, as the legacy rejoin
        // after `left`), a room nobody created. The directory may still hold an active member row
        // for that room a moment after the `leave`: it is not read for the room of the ticket.
        const { rooms, asked } = seatRooms(false)
        for (const live of AT_LIMIT) {
          logs.length = 0
          rows = [claimsRow(live)]
          const response = await ticketCall({ env: { ROOMS: rooms } })
          expect(response.status, JSON.stringify(live)).toBe(409)
          expect(await response.json()).toEqual({ ok: false, error: 'join-limit-active' })
          expect(logs).toContain(refusedLine)
          expect(logs).not.toContain(seatHeldLine)
          noLeak()
        }
        // One question per ticket, to the room of the ticket, about the account of the token.
        expect(asked).toEqual(AT_LIMIT.map(() => ({ name: CODE, userId: TEST_USER_ID })))
        // The read is the one statement of the ticket; the client is closed before the room is asked.
        expect(writer.counts()).toEqual({ opened: AT_LIMIT.length, closed: AT_LIMIT.length })
      })

      it('lets an account at the limit back into a room whose RoomDO says it holds a seat, member row or not', async () => {
        // The QA case of #313: the host of a room, or a player seated by join_seat, whose member row
        // has not reached the directory (outbox late, sink down) and who sits in 2 other rooms.
        const { rooms, asked } = seatRooms(true)
        for (const live of AT_LIMIT) {
          logs.length = 0
          rows = [claimsRow(live)]
          const { claims } = await issued(await ticketCall({ env: { ROOMS: rooms } }))
          expect(claims, JSON.stringify(live)).toMatchObject({ userId: TEST_USER_ID, code: CODE })
          expect(logs).toContain(seatHeldLine)
          expect(logs).not.toContain(refusedLine)
          noLeak()
        }
        expect(asked).toHaveLength(AT_LIMIT.length)
      })

      it('answers 503 room-runtime-unavailable at the limit when the room cannot say, never a ticket', async () => {
        rows = [claimsRow({ legacy_joined: 2 })]
        const cases: Array<[Env, string]> = [
          [{}, 'no-binding'],
          [{ ROOMS: seatRooms(new TypeError(`Durable Object ${CODE} reset`)).rooms }, 'TypeError'],
          ...(['true', 1, null, undefined, { seated: true }].map((answer) => [{ ROOMS: seatRooms(answer).rooms }, 'bad-answer'] as [Env, string])),
        ]
        for (const [overrides, error] of cases) {
          logs.length = 0
          const response = await ticketCall({ env: overrides })
          expect(response.status, error).toBe(503)
          expect(await response.json()).toEqual({ ok: false, error: 'room-runtime-unavailable' })
          expect(logs).toContain(JSON.stringify({ evt: 'mp-api-ticket-seat-check-error', error }))
          expect(logs).not.toContain(refusedLine)
          noLeak()
        }
      })

      it('gives up a room that does not answer in time: no ticket, the timer cleared', async () => {
        expect(ROOM_SEAT_CHECK_MS).toBe(3000)
        const { rooms } = seatRooms('hang')
        const timeoutLine = JSON.stringify({ evt: 'mp-api-ticket-seat-check-error', error: 'timeout' })
        const started = Date.now()
        expect(await roomSeatHeld({ ROOMS: rooms }, CODE, TEST_USER_ID, 20)).toBeNull()
        expect(Date.now() - started).toBeLessThan(1000)
        expect(logs).toContain(timeoutLine)
        // The route waits ROOM_SEAT_CHECK_MS, then answers 503.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          rows = [claimsRow({ directory_joined: 2 })]
          logs.length = 0
          let settled = false
          const pending = ticketCall({ env: { ROOMS: rooms } }).finally(() => { settled = true })
          // The token check and the read run first (WebCrypto, outside the fake clock) and only then
          // does the seat check set its timer: wait for the timer by the real clock, not by a number
          // of turns (a loaded machine takes more of them than any count, and a timer set after the
          // last turn is moved by nobody).
          const timerBy = performance.now() + 10_000
          while (!settled && vi.getTimerCount() === 0 && performance.now() < timerBy) await new Promise((done) => setImmediate(done))
          expect(settled).toBe(false)
          expect(vi.getTimerCount()).toBe(1)
          // The whole wait and not a millisecond more: the clock moves by ROOM_SEAT_CHECK_MS in all.
          await vi.advanceTimersByTimeAsync(ROOM_SEAT_CHECK_MS - 1)
          expect(settled).toBe(false)
          await vi.advanceTimersByTimeAsync(1)
          const response = await pending
          expect(response.status).toBe(503)
          expect(await response.json()).toEqual({ ok: false, error: 'room-runtime-unavailable' })
          expect(logs).toContain(timeoutLine)
          expect(vi.getTimerCount()).toBe(0)
        } finally {
          vi.useRealTimers()
        }
        // An answer in time leaves no timer behind.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          expect(await roomSeatHeld({ ROOMS: seatRooms(true).rooms }, CODE, TEST_USER_ID)).toBe(true)
          expect(vi.getTimerCount()).toBe(0)
        } finally {
          vi.useRealTimers()
        }
      })

      it('asks about the code of the ticket, upper-cased as the room has it', async () => {
        const { rooms, asked } = seatRooms(false)
        rows = [claimsRow({ legacy_joined: 2 })]
        expect((await ticketCall({ code: 'xyz2345', env: { ROOMS: rooms } })).status).toBe(409)
        expect(writer.queries.at(-1)?.params).toEqual([TEST_USER_ID, 'XYZ2345'])
        expect(asked).toEqual([{ name: 'XYZ2345', userId: TEST_USER_ID }])
      })

      it('answers 503 and signs nothing when it cannot read the live rooms', async () => {
        const { rooms, asked } = seatRooms(true)
        for (const bad of [
          { legacy_joined: null },
          { legacy_joined: '1' },
          { directory_joined: -1 },
          { directory_joined: 1.5 },
          { hosts_directory_room: null },
          { hosts_directory_room: undefined },
        ]) {
          rows = [claimsRow(bad)]
          const response = await ticketCall({ env: { ROOMS: rooms } })
          expect(response.status, JSON.stringify(bad)).toBe(503)
          expect(await response.json()).toEqual({ ok: false, error: 'db-error' })
        }
        expect(asked).toEqual([])
      })
    })

    it('logs the route and status only: no ticket, token, user id, name, body or code', async () => {
      rows = [claimsRow({ display_name: 'Nome Secreto', chat_banned: true, chat_ban_until_ms: '1795000000123' })]
      const jwt = await token()
      const body = JSON.stringify({ formationId: '4-3-3', note: 'body-marker' })
      const response = await call(`/v1/rooms/${CODE}/ticket?debug=query-marker`, { headers: { authorization: `Bearer ${jwt}` }, body })
      const { body: answer } = await issued(response)
      expect(logs).toEqual([JSON.stringify({ evt: 'mp-api-request', route: 'room-ticket', method: 'POST', status: 200, latency_ms: 0 })])
      const everything = logs.join('\n')
      const ticket = String(answer.ticket)
      for (const secret of [ticket, ...ticket.split('.').slice(1), jwt, jwt.split('.')[2], TEST_USER_ID, 'Nome Secreto', 'body-marker', 'query-marker', CODE, NONCE, SECRET]) {
        expect(everything).not.toContain(secret)
      }
    })
  })

  describe('GET /v1/rooms/<CODE>/ws', () => {
    const upgrade = { upgrade: 'websocket' }

    it('forwards the upgrade request itself to RoomDO(<CODE>) and returns its answer as is', async () => {
      const answer = new Response('from-room', { status: 200, headers: { 'x-room': 'yes' } })
      const { rooms, calls } = fakeRooms(answer)
      const request = new Request(`https://mp.38zero.com.br/v1/rooms/abc2345/ws`, { headers: { upgrade: 'WebSocket', 'sec-websocket-protocol': 'mp.v1' } })
      resetFlagsCacheForTests()
      const response = await handleRequest(request, env({ ROOMS: rooms }), { fetchImpl: jwksFetch(() => signer, jwks), now: () => NOW })
      expect(response).toBe(answer)
      expect(calls).toHaveLength(1)
      expect(calls[0].name).toBe(CODE)
      expect(calls[0].request).toBe(request)
      // No token on this route: the ticket travels in the hello frame.
      expect(jwks.calls).toBe(0)
      expect(logs).toEqual([JSON.stringify({ evt: 'mp-api-request', route: 'room-ws', method: 'GET', status: 200, latency_ms: 0 })])
    })

    it('answers 426 upgrade-required without a WebSocket upgrade', async () => {
      const { rooms, calls } = fakeRooms()
      for (const headers of [{}, { upgrade: 'h2c' }, { upgrade: 'websocket2' }] as Array<Record<string, string>>) {
        const response = await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', headers, env: { ROOMS: rooms } })
        expect(response.status).toBe(426)
        expect(response.headers.get('upgrade')).toBe('websocket')
        expect(await response.json()).toEqual({ ok: false, error: 'upgrade-required' })
      }
      expect((await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', headers: { upgrade: ' WEBSOCKET ' }, env: { ROOMS: rooms } })).status).toBe(200)
      expect(calls).toHaveLength(1)
    })

    it('answers 404 room-runtime-off while the runtime is edge, before the upgrade check', async () => {
      const { rooms, calls } = fakeRooms()
      for (const overrides of [{ FLAGS: undefined }, { FLAGS: flagStore('edge') }, { MP_FORCE_LEGACY: '1' }] satisfies Env[]) {
        const response = await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', env: { ...overrides, ROOMS: rooms } })
        expect(response.status).toBe(404)
        expect(await response.json()).toEqual({ ok: false, error: 'room-runtime-off' })
      }
      expect(calls).toHaveLength(0)
    })

    it('answers 404 for a bad code, 405 for another method, 503 without the binding or when it fails', async () => {
      const { rooms, calls } = fakeRooms()
      for (const code of ['ABC234', 'ABC23456', 'ABC_234']) {
        expect((await call(`/v1/rooms/${code}/ws`, { method: 'GET', headers: upgrade, env: { ROOMS: rooms } })).status).toBe(404)
      }
      const post = await call(`/v1/rooms/${CODE}/ws`, { method: 'POST', headers: upgrade, env: { ROOMS: rooms } })
      expect(post.status).toBe(405)
      expect(post.headers.get('allow')).toBe('GET, OPTIONS')
      expect(calls).toHaveLength(0)

      const missing = await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', headers: upgrade })
      expect(missing.status).toBe(503)
      expect(await missing.json()).toEqual({ ok: false, error: 'room-runtime-unavailable' })

      const broken = fakeRooms(new TypeError(`Durable Object ${CODE} reset`))
      const failed = await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', headers: upgrade, env: { ROOMS: broken.rooms } })
      expect(failed.status).toBe(503)
      expect(await failed.json()).toEqual({ ok: false, error: 'room-runtime-unavailable' })
      expect(logs).toContain(JSON.stringify({ evt: 'mp-api-room-forward-error', error: 'TypeError' }))
      expect(logs.join('\n')).not.toContain(CODE)
    })

    it('keeps the kill switch and the room limit per address', async () => {
      const { rooms, calls } = fakeRooms()
      expect((await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', headers: upgrade, env: { ROOMS: rooms, MP_API_DISABLED: '1' } })).status).toBe(503)
      const refusing = { limit: async () => ({ success: false }) } as unknown as RateLimit
      const limited = await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', headers: { ...upgrade, 'cf-connecting-ip': '203.0.113.7' }, env: { ROOMS: rooms, ROOM_IP_LIMIT: refusing } })
      expect(limited.status).toBe(429)
      expect(calls).toHaveLength(0)
      // IP_LIMIT, the limit of the other routes, does not stop a room's sockets.
      expect((await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', headers: { ...upgrade, 'cf-connecting-ip': '203.0.113.7' }, env: { ROOMS: rooms, IP_LIMIT: refusing } })).status).toBe(200)
    })

    it('forwards the client address Cloudflare wrote, untouched, for the room\'s own limit', async () => {
      const { rooms, calls } = fakeRooms()
      await call(`/v1/rooms/${CODE}/ws`, { method: 'GET', headers: { ...upgrade, 'cf-connecting-ip': '2001:db8::7' }, env: { ROOMS: rooms } })
      expect(calls[0].request.headers.get('cf-connecting-ip')).toBe('2001:db8::7')
    })
  })

  describe('RoomAuth: what a room asks about its accounts', () => {
    const A = '22222222-2222-4222-8222-222222222202'
    const B = '22222222-2222-4222-8222-222222222203'

    it('reads the version, roles and ban of the accounts in one statement, and closes the client', async () => {
      db = fakeDb(() => [
        { user_id: A, auth_version: '4', is_admin: false, is_moderator: true, chat_banned: false, chat_ban_until_ms: null },
        { user_id: B, auth_version: 0, is_admin: false, is_moderator: false, chat_banned: true, chat_ban_until_ms: '1795000000123' },
      ])
      const closing: Promise<unknown>[] = []
      const answer = await roomAccountAuth(env({ HYPERDRIVE: {} as Hyperdrive }), [A, B.toUpperCase(), A], { openDb: db.openDb, waitUntil: (promise) => closing.push(promise) })
      expect(answer).toEqual([
        { userId: A, version: 4, admin: false, mod: true, chatBan: null },
        { userId: B, version: 0, admin: false, mod: false, chatBan: { until: 1795000000123 } },
      ])
      expect(db.queries).toEqual([{ text: ROOM_AUTH_STATE_QUERY, params: [`{${A},${B}}`] }])
      expect(db.queries[0].text).toContain('public.mp_room_auth_state($1::text::uuid[])')
      await Promise.all(closing)
      expect(db.counts()).toEqual({ opened: 1, closed: 1 })
    })

    it('answers nothing for no account, and throws (never guesses) when it cannot answer', async () => {
      expect(await roomAccountAuth(env(), [], { openDb: db.openDb })).toEqual([])
      expect(db.counts().opened).toBe(0)
      const tooMany = Array.from({ length: ROOM_AUTH_ACCOUNTS_MAX + 1 }, () => A)
      for (const bad of [tooMany, 'not-a-list', null, [42], ['not-an-id']]) {
        await expect(roomAccountAuth(env(), bad, { openDb: db.openDb })).rejects.toThrow()
      }
      await expect(roomAccountAuth(env(), [A], { openDb: () => null })).rejects.toThrow('room-auth: db unavailable')
      db = fakeDb(() => { throw new SyntaxError(`invalid input syntax for type uuid: "${A}"`) })
      await expect(roomAccountAuth(env(), [A], { openDb: db.openDb })).rejects.toThrow('room-auth: failed')
      expect(db.counts()).toEqual({ opened: 1, closed: 1 })
      // An answer that misses an account asked, or holds one not asked, is no answer.
      db = fakeDb(() => [{ user_id: B, auth_version: '1', is_admin: false, is_moderator: false, chat_banned: false, chat_ban_until_ms: null }])
      await expect(roomAccountAuth(env(), [A], { openDb: db.openDb })).rejects.toThrow('room-auth: failed')
      expect(logs).toContain(JSON.stringify({ evt: 'mp-api-room-auth-error', error: 'db-unavailable', accounts: 1 }))
      expect(logs).toContain(JSON.stringify({ evt: 'mp-api-room-auth-error', error: 'SyntaxError', accounts: 1 }))
      expect(logs.join('\n')).not.toContain(A)
    })
  })
})
