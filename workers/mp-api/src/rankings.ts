// Routes of the read API (issue #1, Phase 2): the season boards.
//
//   GET /v1/rankings/season?board=current|previous&page=0..49
//     Public. One page of 20 rows, cached at the edge for 30 s, the same for every caller.
//   GET /v1/rankings/season/me?board=current|previous
//     The caller's own row, wherever it ranks. Needs the Supabase token; never cached.
//
// Both answer 503 `read-api-off` until the flag MP_READ_API is `on`, and 503 `db-unavailable` while
// the deploy has no Hyperdrive binding: the client keeps calling its RPCs in either case.
//
// Load: a cached page costs no database work. On a miss, one isolate runs one statement per page and
// season however many requests arrive together (`inflight`); the other isolates of the colo find the
// page in the edge cache 30 s later. Nothing here scans results: see seasonRanking.ts.
import { authFailureStatus, bearerToken, verifySupabaseJwt } from './auth.ts'
import type { AuthDeps } from './auth.ts'
import { openReadDb } from './db.ts'
import type { ReadDb } from './db.ts'
import type { Env } from './env.ts'
import { readFlags } from './flags.ts'
import { corsHeaders, errorJson, json } from './http.ts'
import { boardSeason, readSeasonPage, readSeasonRowOf, SEASON_PAGE_COUNT, SEASON_PAGE_SIZE } from './seasonRanking.ts'
import type { SeasonBoard, SeasonInfo } from './seasonRanking.ts'

export type ReadDeps = AuthDeps & {
  /** Database client for one request (tests pass a fake). */
  openDb?: (env: Env) => ReadDb | null
  /** Edge cache; caches.default in the Worker, none when the runtime has no Cache API. */
  cache?: Cache | null
  /** ExecutionContext.waitUntil: work after the answer (closing the client, the cache write). */
  waitUntil?: (promise: Promise<unknown>) => void
}

export type ReadRoute = 'season' | 'season-me'

/** Seconds a page stays in the edge cache and in the browser (issue #1: 30 s). */
export const SEASON_PAGE_MAX_AGE_S = 30

const PAGE_PATTERN = /^(0|[1-9]\d?)$/

type Query = { ok: true; board: SeasonBoard; page: number } | { ok: false; error: string }

/** The query of a board route. Unknown parameters are ignored; known ones must be valid. */
export function parseBoardQuery(url: URL, withPage: boolean): Query {
  const boardParam = url.searchParams.get('board') ?? 'current'
  if (boardParam !== 'current' && boardParam !== 'previous') return { ok: false, error: 'bad-board' }
  let page = 0
  if (withPage) {
    const pageParam = url.searchParams.get('page') ?? '0'
    if (!PAGE_PATTERN.test(pageParam) || Number(pageParam) >= SEASON_PAGE_COUNT) return { ok: false, error: 'bad-page' }
    page = Number(pageParam)
  }
  return { ok: true, board: boardParam, page }
}

// One load per page per isolate at a time. The key names the season, so a page of the season that
// just ended is never answered for the new one.
const inflight = new Map<string, Promise<string>>()

export function resetReadStateForTests(): void {
  inflight.clear()
}

function defaultCache(): Cache | null {
  const storage = (globalThis as { caches?: { default?: Cache } }).caches
  return storage?.default ?? null
}

/** The cache key of a page: only normalized values, so a query cannot add keys. */
export function seasonPageCacheKey(url: URL, board: SeasonBoard, season: SeasonInfo, page: number): string {
  return `https://${url.host}/v1/rankings/season?board=${board}&season=${season.key}&page=${page}`
}

async function withDb<T>(env: Env, deps: ReadDeps, run: (db: ReadDb) => Promise<T>): Promise<T> {
  const db = (deps.openDb ?? openReadDb)(env)
  if (!db) throw new ReadUnavailable()
  try {
    return await run(db)
  } finally {
    const closing = db.close()
    if (deps.waitUntil) deps.waitUntil(closing)
    else await closing
  }
}

class ReadUnavailable extends Error {
  constructor() {
    super('db-unavailable')
    this.name = 'ReadUnavailable'
  }
}

function readFailure(request: Request, env: Env, route: ReadRoute, error: unknown): Response {
  if (error instanceof ReadUnavailable) return errorJson(request, env, 'db-unavailable', 503)
  // The error class only: a database error message may quote a parameter.
  console.error(JSON.stringify({ evt: 'mp-api-read-error', route, error: error instanceof Error ? error.name : 'unknown' }))
  return errorJson(request, env, 'db-error', 503)
}

function cachedJson(request: Request, env: Env, body: string, cacheState: 'hit' | 'miss'): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${SEASON_PAGE_MAX_AGE_S}`,
      'X-Content-Type-Options': 'nosniff',
      'X-Mp-Cache': cacheState,
      ...corsHeaders(request, env),
    },
  })
}

export async function handleReadRoute(
  request: Request,
  env: Env,
  deps: ReadDeps,
  route: ReadRoute,
  url: URL,
  now: number,
): Promise<Response> {
  const query = parseBoardQuery(url, route === 'season')
  if (!query.ok) return errorJson(request, env, query.error, 400)
  if ((await readFlags(env, now)).readApi !== 'on') return errorJson(request, env, 'read-api-off', 503)

  if (route === 'season-me') {
    const auth = await verifySupabaseJwt(bearerToken(request), env.SUPABASE_URL, deps)
    if (!auth.ok) return errorJson(request, env, auth.error, authFailureStatus(auth.error))
    const season = boardSeason(query.board, now)
    if (!season) return json(request, env, { ok: true, board: query.board, season: null, row: null })
    try {
      const row = await withDb(env, deps, (db) => readSeasonRowOf(db.sql, query.board, season, auth.user.userId))
      return json(request, env, { ok: true, board: query.board, season, row })
    } catch (error) {
      return readFailure(request, env, route, error)
    }
  }

  const season = boardSeason(query.board, now)
  if (!season) {
    return cachedJson(request, env, JSON.stringify(pageBody(query.board, null, query.page, [], now)), 'miss')
  }
  const cache = deps.cache === undefined ? defaultCache() : deps.cache
  const key = seasonPageCacheKey(url, query.board, season, query.page)
  if (cache) {
    try {
      const hit = await cache.match(key)
      if (hit) return cachedJson(request, env, await hit.text(), 'hit')
    } catch (error) {
      // A cache failure is a miss.
      console.warn(JSON.stringify({ evt: 'mp-api-cache-read-error', route: 'rankings', error: error instanceof Error ? error.name : 'unknown' }))
    }
  }

  let load = inflight.get(key)
  if (!load) {
    load = withDb(env, deps, async (db) => {
      const rows = await readSeasonPage(db.sql, query.board, season, query.page)
      return JSON.stringify(pageBody(query.board, season, query.page, rows, now))
    })
    inflight.set(key, load)
    // The request that awaits the load logs its failure. This only waits for it to settle.
    const settled = Promise.allSettled([load]).then(() => { inflight.delete(key) })
    if (deps.waitUntil) deps.waitUntil(settled)
  }
  let body: string
  try {
    body = await load
  } catch (error) {
    return readFailure(request, env, route, error)
  }
  if (cache) {
    // The stored copy has no CORS header: every answer adds the one of its own request.
    const stored = new Response(body, {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${SEASON_PAGE_MAX_AGE_S}` },
    })
    const write = cache.put(key, stored).catch((error: unknown) => {
      console.warn(JSON.stringify({ evt: 'mp-api-cache-write-error', route: 'rankings', error: error instanceof Error ? error.name : 'unknown' }))
    })
    if (deps.waitUntil) deps.waitUntil(write)
    else await write
  }
  return cachedJson(request, env, body, 'miss')
}

function pageBody(board: SeasonBoard, season: SeasonInfo | null, page: number, rows: unknown[], now: number) {
  return {
    ok: true,
    board,
    season,
    page,
    pageSize: SEASON_PAGE_SIZE,
    rows,
    generatedAt: new Date(now).toISOString(),
  }
}
