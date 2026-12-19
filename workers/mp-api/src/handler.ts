// mp-api: the HTTPS routes of the multiplayer refactor (issue #1, Phase 2). The Worker's entry
// (index.ts) adds the RPC entrypoint the rooms call; this module holds no `cloudflare:workers`
// import, so the Node tests load it.
//
// /v1/probe tells the release gate which build and engine the deploy speaks. /v1/client-flags is
// the flag epoch of the client (clientFlags.ts), public and answered from KV. /v1/whoami answers who
// the bearer token belongs to, which is how staging proves the local JWT check against real
// Supabase tokens. /v1/rankings/season(/me) are the first routes of the read API (rankings.ts),
// behind the flag MP_READ_API. /v1/rooms/<CODE>/ticket and /v1/rooms/<CODE>/ws are the room routes
// (rooms.ts, Phase 3), behind MP_ROOM_RUNTIME, with a rate limit of their own; POST /v1/rooms creates
// a room (roomCreate.ts), behind the same flag, and GET /v1/rooms/public and /v1/rooms/mine are the
// lobby lists of those rooms (roomListRoutes.ts), behind it too. The Settler arrives in a later PR.
//
// Logs are JSON with the route, the status and the latency. Never a token, a ticket, a header, a
// user id, a room code, a body or a query string.
import { authFailureStatus, bearerToken, verifySupabaseJwt } from './auth.ts'
import { readClientFlags } from './clientFlags.ts'
import type { Env } from './env.ts'
import { errorJson, json, preflight } from './http.ts'
import { probeBody } from './probe.ts'
import { handleReadRoute } from './rankings.ts'
import { handleRoomCreate, type RoomCreateDeps } from './roomCreate.ts'
import { handleRoomList, type RoomListRoute } from './roomListRoutes.ts'
import { handleRoomSocket, handleRoomTicket, roomPathOf } from './rooms.ts'
import type { RoomRoute } from './rooms.ts'
import { limited } from './limits.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

export type HandlerDeps = RoomCreateDeps

type Route = 'probe' | 'client-flags' | 'whoami' | 'season' | 'season-me' | 'room-create' | RoomListRoute | RoomRoute | 'not-found'

function routeOf(pathname: string): { name: Route; roomCode: string | null } {
  if (pathname === '/v1/probe') return { name: 'probe', roomCode: null }
  if (pathname === '/v1/client-flags') return { name: 'client-flags', roomCode: null }
  if (pathname === '/v1/whoami') return { name: 'whoami', roomCode: null }
  if (pathname === '/v1/rankings/season') return { name: 'season', roomCode: null }
  if (pathname === '/v1/rankings/season/me') return { name: 'season-me', roomCode: null }
  if (pathname === '/v1/rooms') return { name: 'room-create', roomCode: null }
  if (pathname === '/v1/rooms/public') return { name: 'room-list-public', roomCode: null }
  if (pathname === '/v1/rooms/mine') return { name: 'room-list-mine', roomCode: null }
  // A room path whose code no Durable Object room can have is not a route.
  const room = roomPathOf(pathname)
  if (room?.code) return { name: room.route, roomCode: room.code }
  return { name: 'not-found', roomCode: null }
}

async function route(request: Request, env: Env, deps: HandlerDeps, name: Route, roomCode: string | null, url: URL, now: number): Promise<Response> {
  if (name === 'not-found') return errorJson(request, env, 'not-found', 404)
  const method = name === 'room-ticket' || name === 'room-create' ? 'POST' : 'GET'
  if (request.method !== method) return errorJson(request, env, 'method-not-allowed', 405, { Allow: `${method}, OPTIONS` })

  if (name === 'probe') return json(request, env, probeBody(url, env, now))
  // The kill switch of the client's flags keeps working when mp-api itself is switched off.
  if (name === 'client-flags') {
    // A limit of its own: devices behind one carrier NAT or school network read the epoch too, and
    // that must not spend the IP_LIMIT budget of whoami and the rankings.
    if (await limited(env.FLAGS_IP_LIMIT, request.headers.get('cf-connecting-ip'))) return errorJson(request, env, 'rate-limited', 429, { 'Retry-After': '60' })
    return json(request, env, await readClientFlags(env, now))
  }

  if (env.MP_API_DISABLED === '1') return errorJson(request, env, 'mp-api-disabled', 503)
  if (name === 'room-ticket' || name === 'room-ws') {
    // The room routes have a limit of their own per address (ROOM_IP_LIMIT): a whole room behind
    // one address asks for a ticket and opens a socket at once, which IP_LIMIT would refuse.
    if (!roomCode) return errorJson(request, env, 'not-found', 404)
    if (await limited(env.ROOM_IP_LIMIT, request.headers.get('cf-connecting-ip'))) return errorJson(request, env, 'rate-limited', 429, { 'Retry-After': '60' })
    return name === 'room-ticket' ? handleRoomTicket(request, env, deps, roomCode, now) : handleRoomSocket(request, env, roomCode, now)
  }
  if (await limited(env.IP_LIMIT, request.headers.get('cf-connecting-ip'))) return errorJson(request, env, 'rate-limited', 429, { 'Retry-After': '60' })
  // One room per host at a time: the create is no burst of a whole room, so the address limit of
  // the other routes (IP_LIMIT) holds, with CREATE_LIMIT per account on top (roomCreate.ts).
  if (name === 'room-create') return handleRoomCreate(request, env, deps, now)
  if (name === 'season' || name === 'season-me') return handleReadRoute(request, env, deps, name, url, now)
  if (name === 'room-list-public' || name === 'room-list-mine') return handleRoomList(request, env, deps, name, url, now)

  const auth = await verifySupabaseJwt(bearerToken(request), env.SUPABASE_URL, deps)
  if (!auth.ok) return errorJson(request, env, auth.error, authFailureStatus(auth.error))
  return json(request, env, {
    ok: true,
    userId: auth.user.userId,
    isAnonymous: auth.user.isAnonymous,
    expiresAt: new Date(auth.user.exp * 1000).toISOString(),
  })
}

export async function handleRequest(request: Request, env: Env, deps: HandlerDeps = {}): Promise<Response> {
  const now = (deps.now ?? (() => Date.now()))()
  const url = new URL(request.url)
  const { name, roomCode } = routeOf(url.pathname)
  if (request.method === 'OPTIONS') return preflight(request, env)

  let response: Response
  try {
    response = await route(request, env, deps, name, roomCode, url, now)
  } catch (error) {
    // The error class only: a message may quote input.
    console.error(JSON.stringify({ evt: 'mp-api-error', route: name, error: errorName(error) }))
    response = errorJson(request, env, 'internal', 500)
  }

  const latencyMs = (deps.now ?? (() => Date.now()))() - now
  console.log(JSON.stringify({ evt: 'mp-api-request', route: name, method: request.method, status: response.status, latency_ms: latencyMs }))
  try {
    env.METRICS?.writeDataPoint({ blobs: [name, request.method, String(response.status)], doubles: [latencyMs], indexes: [name] })
  } catch (error) {
    // Metrics never fail a request.
    console.warn(JSON.stringify({ evt: 'mp-api-metrics-error', route: name, error: errorName(error) }))
  }
  return response
}
