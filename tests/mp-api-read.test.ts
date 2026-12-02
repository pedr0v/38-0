// mp-api read API (issue #1, Phase 2, 2/5): the season boards read from the standings. These run
// the handler in Node with a fake database; tests/deno/mpReadApiDb.ts runs the same SQL as the
// mp_api_reader role against the db:verify database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OVERALL_RANKING_LIMIT } from '../src/overallRanking'
import { resetAuthCacheForTests } from '../workers/mp-api/src/auth'
import type { ReadDb } from '../workers/mp-api/src/db'
import type { Env } from '../workers/mp-api/src/env'
import { resetFlagsCacheForTests } from '../workers/mp-api/src/flags'
import { handleRequest } from '../workers/mp-api/src/handler'
import { parseBoardQuery, resetReadStateForTests, SEASON_PAGE_MAX_AGE_S } from '../workers/mp-api/src/rankings'
import { boardSeason, SEASON_PAGE_COUNT, SEASON_PAGE_SIZE } from '../workers/mp-api/src/seasonRanking'
import { createTestSigner, supabaseClaims, TEST_USER_ID } from './mp-api-jwt'
import type { TestSigner } from './mp-api-jwt'

const SUPABASE_URL = 'https://project-ref.supabase.co'
const ISSUER = `${SUPABASE_URL}/auth/v1`
// Season 6 runs from 2026-11-09 03:00 UTC to 2026-11-30 03:00 UTC (0154: 21-day seasons from S5).
const NOW = Date.parse('2026-11-20T12:00:00Z')

type Query = { text: string; params: unknown[] }

function dbRow(rank: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rank: String(rank),
    user_id: `00000000-0000-4000-8000-${String(rank).padStart(12, '0')}`,
    display_name: `Jogador ${rank}`,
    is_member: rank % 2 === 0,
    total_points: String(1000 - rank),
    titles: '2',
    rooms_played: '9',
    families_played: '4',
    passport_complete: false,
    passport_level: '12',
    passport_all_competitions: false,
    season_end: null,
    is_patron: rank === 1,
    equipped_frame_key: rank === 1 ? 'patron-gold' : null,
    equipped_medal_key: null,
    series: rank <= 2 ? 'A' : 'B',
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

describe('read API: query and season', () => {
  const parse = (query: string, withPage = true) => parseBoardQuery(new URL(`https://mp.38zero.com.br/v1/rankings/season${query}`), withPage)

  it('pages hold OVERALL_RANKING_LIMIT rows, up to rank 1,000 as the RPC offset cap', () => {
    expect(SEASON_PAGE_SIZE).toBe(OVERALL_RANKING_LIMIT)
    expect(SEASON_PAGE_SIZE * SEASON_PAGE_COUNT).toBe(1000)
  })

  it('takes the board and the page, with the current board and page 0 by default', () => {
    expect(parse('')).toEqual({ ok: true, board: 'current', page: 0 })
    expect(parse('?board=previous&page=49&limit=100&caller=x')).toEqual({ ok: true, board: 'previous', page: 49 })
    expect(parse('?board=previous', false)).toEqual({ ok: true, board: 'previous', page: 0 })
  })

  it('refuses anything else instead of guessing', () => {
    for (const query of ['?board=all', '?board=', '?board=Current']) expect(parse(query)).toEqual({ ok: false, error: 'bad-board' })
    for (const query of ['?page=50', '?page=-1', '?page=01', '?page=1.0', '?page=', '?page=1e1', '?page=%201']) {
      expect(parse(query)).toEqual({ ok: false, error: 'bad-page' })
    }
  })

  it('reads the season windows of multiplayer_season_window_at, and has no previous board in season 1', () => {
    expect(boardSeason('current', NOW)).toEqual({
      key: '2026-11-09', number: 6, startsAt: '2026-11-09T03:00:00.000Z', endsAt: '2026-11-30T03:00:00.000Z',
    })
    expect(boardSeason('previous', NOW)).toEqual({
      key: '2026-10-19', number: 5, startsAt: '2026-10-19T03:00:00.000Z', endsAt: '2026-11-09T03:00:00.000Z',
    })
    // The last microsecond of season 6 and the first of season 7.
    expect(boardSeason('current', Date.parse('2026-11-30T02:59:59.999Z'))?.number).toBe(6)
    expect(boardSeason('current', Date.parse('2026-11-30T03:00:00.000Z'))?.key).toBe('2026-11-30')
    expect(boardSeason('previous', Date.parse('2026-11-30T03:00:00.000Z'))?.key).toBe('2026-11-09')
    expect(boardSeason('previous', Date.parse('2026-08-10T00:00:00Z'))).toBeNull()
  })
})

describe('read API: handler', () => {
  let signer: TestSigner
  let logs: string[]
  let spies: Array<ReturnType<typeof vi.spyOn>>
  const flagsOn = flagStore({ MP_READ_API: 'on' })
  const env = (overrides: Env = {}): Env => ({ MP_ENV: 'staging', SUPABASE_URL, FLAGS: flagsOn, ...overrides })

  beforeEach(async () => {
    resetAuthCacheForTests()
    resetFlagsCacheForTests()
    resetReadStateForTests()
    signer = await createTestSigner()
    logs = []
    spies = (['log', 'error', 'warn'] as const).map((level) => vi.spyOn(console, level).mockImplementation((line: unknown) => { logs.push(String(line)) }))
  })

  afterEach(() => {
    for (const spy of spies) spy.mockRestore()
  })

  const jwksFetch = (async () => new Response(JSON.stringify(signer.jwks), { status: 200 })) as typeof fetch
  function call(path: string, deps: Parameters<typeof handleRequest>[2] = {}, init: RequestInit = {}, overrides: Env = {}) {
    return handleRequest(new Request(`https://mp.38zero.com.br${path}`, init), env(overrides), { fetchImpl: jwksFetch, now: () => NOW, cache: null, ...deps })
  }

  it('answers 503 read-api-off until MP_READ_API is on, and opens no database', async () => {
    const db = fakeDb(() => [])
    for (const flags of [undefined, flagStore({}), flagStore({ MP_READ_API: 'true' })]) {
      resetFlagsCacheForTests()
      const response = await call('/v1/rankings/season', { openDb: db.openDb }, {}, { FLAGS: flags })
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ ok: false, error: 'read-api-off' })
      expect(response.headers.get('cache-control')).toBe('no-store')
    }
    resetFlagsCacheForTests()
    const forced = await call('/v1/rankings/season', { openDb: db.openDb }, {}, { MP_FORCE_LEGACY: '1' })
    expect(forced.status).toBe(503)
    expect(db.counts().opened).toBe(0)
  })

  it('answers 503 db-unavailable while the deploy has no Hyperdrive binding', async () => {
    const response = await call('/v1/rankings/season')
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, error: 'db-unavailable' })
  })

  it('serves a page of the current board in the row shape of multiplayer_season_ranking', async () => {
    const db = fakeDb(() => [dbRow(21), dbRow(22, { series: null, is_patron: null })])
    const response = await call('/v1/rankings/season?page=1', { openDb: db.openDb })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe(`public, max-age=${SEASON_PAGE_MAX_AGE_S}`)
    expect(response.headers.get('x-mp-cache')).toBe('miss')
    const body = await response.json() as { rows: Record<string, unknown>[] } & Record<string, unknown>
    expect(body).toMatchObject({
      ok: true,
      board: 'current',
      season: { key: '2026-11-09', number: 6 },
      page: 1,
      pageSize: 20,
      generatedAt: new Date(NOW).toISOString(),
    })
    expect(body.rows[0]).toEqual({
      rank: 21,
      user_id: '00000000-0000-4000-8000-000000000021',
      display_name: 'Jogador 21',
      is_member: false,
      total_points: 979,
      titles: 2,
      rooms_played: 9,
      families_played: 4,
      passport_complete: false,
      season_key: '2026-11-09',
      season_ends_at: '2026-11-30T03:00:00.000Z',
      is_patron: false,
      equipped_frame_key: null,
      equipped_medal_key: null,
      series: 'B',
      passport_level: 12,
      passport_all_competitions: false,
    })
    expect(body.rows[1]).toMatchObject({ rank: 22, series: null, is_patron: null })
    // One statement, page bounds as parameters, the season key first.
    expect(db.queries).toHaveLength(1)
    expect(db.queries[0].params).toEqual(['2026-11-09', '20', '20'])
    expect(db.queries[0].text).toContain('from public.multiplayer_season_standings standings')
    expect(db.queries[0].text).toContain('public.mp_api_player_loadout(picked.user_id)')
    expect(db.queries[0].text).not.toMatch(/multiplayer_results|portfolio|award_/)
    expect(db.counts()).toEqual({ opened: 1, closed: 1 })
  })

  it('reads the previous board from the snapshot or the standings, with no série and no closure', async () => {
    const db = fakeDb(() => [dbRow(1, { season_end: '2026-11-09 03:00:00+00' })])
    const response = await call('/v1/rankings/season?board=previous', { openDb: db.openDb })
    const body = await response.json() as { rows: Record<string, unknown>[] } & Record<string, unknown>
    expect(body.season).toMatchObject({ key: '2026-10-19', number: 5 })
    expect(body.rows[0]).toMatchObject({ rank: 1, season_key: '2026-10-19', season_ends_at: '2026-11-09T03:00:00.000Z' })
    expect(body.rows[0]).not.toHaveProperty('series')
    expect(db.queries[0].params).toEqual(['2026-10-19', '0', '20'])
    expect(db.queries[0].text).toContain('from public.multiplayer_season_ranking_snapshots snapshots')
    expect(db.queries[0].text).not.toMatch(/award_|multiplayer_results/)
  })

  it('answers an empty previous board in season 1 without the database', async () => {
    const db = fakeDb(() => [])
    const response = await call('/v1/rankings/season?board=previous', { openDb: db.openDb, now: () => Date.parse('2026-08-10T00:00:00Z') })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, season: null, rows: [] })
    expect(db.counts().opened).toBe(0)
  })

  it('caches a page at the edge without CORS headers, and adds the caller\'s on each answer', async () => {
    const db = fakeDb(() => [dbRow(1)])
    const { cache, entries } = memoryCache()
    const first = await call('/v1/rankings/season', { openDb: db.openDb, cache }, { headers: { origin: 'https://38zero.com.br' } })
    expect(first.headers.get('access-control-allow-origin')).toBe('https://38zero.com.br')
    const firstBody = await first.text()
    expect([...entries.keys()]).toEqual(['https://mp.38zero.com.br/v1/rankings/season?board=current&season=2026-11-09&page=0'])
    const stored = [...entries.values()][0]
    expect(stored.headers.get('access-control-allow-origin')).toBeNull()
    expect(stored.headers.get('cache-control')).toBe('public, max-age=30')

    // Extra parameters and another origin land on the same key and read no database.
    const second = await call('/v1/rankings/season?page=0&limit=100&caller=x', { openDb: db.openDb, cache }, { headers: { origin: 'capacitor://localhost' } })
    expect(second.headers.get('x-mp-cache')).toBe('hit')
    expect(second.headers.get('access-control-allow-origin')).toBe('capacitor://localhost')
    expect(await second.text()).toBe(firstBody)
    const third = await call('/v1/rankings/season', { openDb: db.openDb, cache }, { headers: { origin: 'https://example.com' } })
    expect(third.headers.get('access-control-allow-origin')).toBeNull()
    expect(db.counts().opened).toBe(1)
  })

  it('keys the cache by season, so the new season never gets the last one\'s page', async () => {
    const db = fakeDb(() => [dbRow(1)])
    const { cache, entries } = memoryCache()
    await call('/v1/rankings/season', { openDb: db.openDb, cache, now: () => Date.parse('2026-11-30T02:59:59Z') })
    await call('/v1/rankings/season', { openDb: db.openDb, cache, now: () => Date.parse('2026-11-30T03:00:01Z') })
    expect([...entries.keys()].map((key) => new URL(key).searchParams.get('season'))).toEqual(['2026-11-09', '2026-11-30'])
    expect(db.counts().opened).toBe(2)
  })

  it('runs one statement for a burst of requests for the same page in one isolate', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((done) => { release = done })
    const db = fakeDb(async () => {
      await gate
      return [dbRow(1)]
    })
    const answers = Array.from({ length: 12 }, () => call('/v1/rankings/season', { openDb: db.openDb }))
    await new Promise((done) => setTimeout(done, 0))
    release()
    const responses = await Promise.all(answers)
    expect(responses.map((response) => response.status)).toEqual(Array(12).fill(200))
    expect(db.queries).toHaveLength(1)
    // The next request after the burst is a new load (no cache here): nothing stays in flight.
    await call('/v1/rankings/season', { openDb: db.openDb })
    expect(db.queries).toHaveLength(2)
  })

  it('answers 503 db-error on a database failure, logs the error class only, and does not cache it', async () => {
    const { cache, entries } = memoryCache()
    const failing = fakeDb(() => {
      throw new SyntaxError('invalid input syntax for type uuid: "secret-param"')
    })
    const response = await call('/v1/rankings/season', { openDb: failing.openDb, cache })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ ok: false, error: 'db-error' })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(entries.size).toBe(0)
    expect(logs).toContain(JSON.stringify({ evt: 'mp-api-read-error', route: 'season', error: 'SyntaxError' }))
    expect(logs.join('\n')).not.toContain('secret-param')
    expect(failing.counts()).toEqual({ opened: 1, closed: 1 })

    // A row the database cannot have (a rank beyond 2^53) is an error, not a wrong number.
    const odd = fakeDb(() => [dbRow(1, { rank: '9007199254740993' })])
    resetReadStateForTests()
    expect((await call('/v1/rankings/season', { openDb: odd.openDb })).status).toBe(503)
  })

  it('serves the caller\'s own row from the token, never from a parameter, and never cached', async () => {
    const db = fakeDb(({ params }) => params[1] === TEST_USER_ID ? [dbRow(431, { user_id: TEST_USER_ID })] : [])
    const { cache, entries } = memoryCache()
    const token = await signer.sign(supabaseClaims(ISSUER, NOW))
    const response = await call('/v1/rankings/season/me?user=00000000-0000-4000-8000-000000000001', { openDb: db.openDb, cache }, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toMatchObject({ ok: true, board: 'current', season: { key: '2026-11-09' }, row: { rank: 431, user_id: TEST_USER_ID } })
    expect(db.queries[0].params).toEqual(['2026-11-09', TEST_USER_ID])
    expect(db.queries[0].text).toContain('ranked.user_id = $2::uuid')
    expect(entries.size).toBe(0)
    expect(logs.join('\n')).not.toContain(TEST_USER_ID)
  })

  it('answers row null for a player with no row, and 401 without a token before any database work', async () => {
    const db = fakeDb(() => [])
    const token = await signer.sign(supabaseClaims(ISSUER, NOW))
    const none = await call('/v1/rankings/season/me?board=previous', { openDb: db.openDb }, { headers: { authorization: `Bearer ${token}` } })
    expect(await none.json()).toMatchObject({ ok: true, board: 'previous', row: null })
    const missing = await call('/v1/rankings/season/me', { openDb: db.openDb })
    expect(missing.status).toBe(401)
    expect(await missing.json()).toEqual({ ok: false, error: 'missing-token' })
    expect(db.counts().opened).toBe(1)
  })

  it('checks the query before the flag and the token, and takes GET only', async () => {
    const bad = await call('/v1/rankings/season?page=99')
    expect(bad.status).toBe(400)
    expect(await bad.json()).toEqual({ ok: false, error: 'bad-page' })
    const badMe = await call('/v1/rankings/season/me?board=week')
    expect(badMe.status).toBe(400)
    const post = await call('/v1/rankings/season', {}, { method: 'POST' })
    expect(post.status).toBe(405)
  })

  it('stays behind MP_API_DISABLED and the IP limit', async () => {
    const db = fakeDb(() => [dbRow(1)])
    const disabled = await call('/v1/rankings/season', { openDb: db.openDb }, {}, { MP_API_DISABLED: '1' })
    expect(disabled.status).toBe(503)
    expect(await disabled.json()).toEqual({ ok: false, error: 'mp-api-disabled' })
    const limited = await call('/v1/rankings/season', { openDb: db.openDb }, { headers: { 'cf-connecting-ip': '203.0.113.9' } }, {
      IP_LIMIT: { limit: async () => ({ success: false }) } as unknown as NonNullable<Env['IP_LIMIT']>,
    })
    expect(limited.status).toBe(429)
    expect(db.counts().opened).toBe(0)
  })
})
