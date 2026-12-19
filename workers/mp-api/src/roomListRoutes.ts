// The lobby list routes of the Durable Object rooms (issue #1, "Rooms, directory and limits";
// Phase 3, 4/7). The rows and their rules are in roomLists.ts and migration 0251.
//
//   GET /v1/rooms/public
//     Public, no token. The public rooms of the directory, in the shape of the legacy list_public
//     (`rooms` in the lobby, `activeRooms` in a game). Cached at the edge for 5 s (issue #1: "reads
//     the directory with a 5 s edge cache"), the same for every caller; one statement per isolate on
//     a miss however many requests arrive together.
//   GET /v1/rooms/mine
//     Needs the Supabase token. The rooms where the account holds a seat, in the shape of the legacy
//     list_my_rooms (`myRooms`). Never cached.
//
// Both answer 404 `room-runtime-off` while MP_ROOM_RUNTIME is `edge` (no token check, no database),
// as the other room routes do: there is no Durable Object room to list, and the client keeps its
// legacy lists. 503 `db-unavailable` without the reader binding, 503 `db-error` on a failed read: the
// client shows the legacy lists alone in every such case.
//
// Never log a token, a user id, a room code, a name or a row: failures log their class only.
import { authFailureStatus, bearerToken, verifySupabaseJwt } from './auth.ts'
import { openReadDb, type ReadDb } from './db.ts'
import type { Env } from './env.ts'
import { readFlags } from './flags.ts'
import { corsHeaders, errorJson, json } from './http.ts'
import type { ReadDeps } from './rankings.ts'
import { readMyRoomList, readPublicRoomList } from './roomLists.ts'

export type RoomListRoute = 'room-list-public' | 'room-list-mine'

/** Seconds the public list stays in the edge cache and in the browser. */
export const ROOM_PUBLIC_LIST_MAX_AGE_S = 5

// One load of the public list per isolate at a time.
let inflight: Promise<string> | null = null

export function resetRoomListStateForTests(): void {
  inflight = null
}

function defaultCache(): Cache | null {
  const storage = (globalThis as { caches?: { default?: Cache } }).caches
  return storage?.default ?? null
}

/** The cache key of the public list: the host and the path only, so a query cannot add keys. */
export function publicListCacheKey(url: URL): string {
  return `https://${url.host}/v1/rooms/public`
}

class ListUnavailable extends Error {
  constructor() {
    super('db-unavailable')
    this.name = 'ListUnavailable'
  }
}

async function withDb<T>(env: Env, deps: ReadDeps, run: (db: ReadDb) => Promise<T>): Promise<T> {
  const db = (deps.openDb ?? openReadDb)(env)
  if (!db) throw new ListUnavailable()
  try {
    return await run(db)
  } finally {
    const closing = db.close()
    if (deps.waitUntil) deps.waitUntil(closing)
    else await closing
  }
}

function listFailure(request: Request, env: Env, route: RoomListRoute, error: unknown): Response {
  if (error instanceof ListUnavailable) return errorJson(request, env, 'db-unavailable', 503)
  // The error class only: a database error message may quote a parameter.
  console.error(JSON.stringify({ evt: 'mp-api-room-list-error', route, error: error instanceof Error ? error.name : 'unknown' }))
  return errorJson(request, env, 'db-error', 503)
}

function cachedJson(request: Request, env: Env, body: string, cacheState: 'hit' | 'miss'): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${ROOM_PUBLIC_LIST_MAX_AGE_S}`,
      'X-Content-Type-Options': 'nosniff',
      'X-Mp-Cache': cacheState,
      ...corsHeaders(request, env),
    },
  })
}

export async function handleRoomList(request: Request, env: Env, deps: ReadDeps, route: RoomListRoute, url: URL, now: number): Promise<Response> {
  if ((await readFlags(env, now)).roomRuntime.mode === 'edge') return errorJson(request, env, 'room-runtime-off', 404)

  if (route === 'room-list-mine') {
    const auth = await verifySupabaseJwt(bearerToken(request), env.SUPABASE_URL, deps)
    if (!auth.ok) return errorJson(request, env, auth.error, authFailureStatus(auth.error))
    try {
      const myRooms = await withDb(env, deps, (db) => readMyRoomList(db.sql, auth.user.userId))
      return json(request, env, { ok: true, myRooms })
    } catch (error) {
      return listFailure(request, env, route, error)
    }
  }

  const cache = deps.cache === undefined ? defaultCache() : deps.cache
  const key = publicListCacheKey(url)
  if (cache) {
    try {
      const hit = await cache.match(key)
      if (hit) return cachedJson(request, env, await hit.text(), 'hit')
    } catch (error) {
      // A cache failure is a miss.
      console.warn(JSON.stringify({ evt: 'mp-api-cache-read-error', route: 'room-list', error: error instanceof Error ? error.name : 'unknown' }))
    }
  }
  let load = inflight
  if (!load) {
    load = withDb(env, deps, async (db) => JSON.stringify({ ok: true, ...await readPublicRoomList(db.sql), generatedAt: new Date(now).toISOString() }))
    inflight = load
    // The request that awaits the load logs its failure. This only waits for it to settle.
    const settled = Promise.allSettled([load]).then(() => {
      if (inflight === load) inflight = null
    })
    if (deps.waitUntil) deps.waitUntil(settled)
  }
  let body: string
  try {
    body = await load
  } catch (error) {
    return listFailure(request, env, route, error)
  }
  if (cache) {
    // The stored copy has no CORS header: every answer adds the one of its own request.
    const stored = new Response(body, {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${ROOM_PUBLIC_LIST_MAX_AGE_S}` },
    })
    const write = cache.put(key, stored).catch((error: unknown) => {
      console.warn(JSON.stringify({ evt: 'mp-api-cache-write-error', route: 'room-list', error: error instanceof Error ? error.name : 'unknown' }))
    })
    if (deps.waitUntil) deps.waitUntil(write)
    else await write
  }
  return cachedJson(request, env, body, 'miss')
}
