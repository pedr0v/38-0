// The HTTPS side of Durable Object rooms (Phase 3 client): where mp-api is, whether this build
// may try it, and its two room routes (workers/README.md, "Create route" and "Room routes").
//
//   - `mp_room_do` (src/remoteFlags.ts) is this client's switch: off (the default), createMpRoom
//     sends nothing (it reads the switch itself) and every new room is a legacy room, as before.
//     On, a new custom room is asked from mp-api first; mp-api itself decides who gets one
//     (`MP_ROOM_RUNTIME`: do-staff, do-percent, do-all) and answers `room-runtime-off` to everyone
//     else, who then creates on the legacy runtime as today (see createMpRoom for when a legacy
//     create is safe). The flag is read without an exposure event: it is a switch, not a test.
//   - A room code of 7 characters is a Durable Object room (legacy codes have 6 or 8,
//     src/mpRoomRoute.ts). With the switch on, its requests go to its socket
//     (src/mpRoomTransport.ts), whose tickets come from here; only such a code reaches the ticket
//     route, and a legacy code never asks mp-api anything.
//   - Errors are the routes' own codes (`member-required`, `join-limit-active`...), the same the
//     legacy function answers for the same refusals, so the screen shows them as it does today.
// The access token goes only to mp-api, in the Authorization header. Nothing here logs.
import { isMpRoomCode, mpRoomRuntimeOn } from './mpRoomRoute'
import { MpRoomFatalError, type MpRoomTicket } from './mpRoomSocket'

export { isMpRoomCode } from './mpRoomRoute'

export const MP_API_PRODUCTION_ORIGIN = 'https://mp.38zero.com.br'
// A create or a ticket without an answer after this long is retried (same request id).
export const MP_API_REQUEST_TIMEOUT_MS = 8_000
// Retries of a create or a ticket that failed for a reason that may pass (a network error, 5xx).
export const MP_API_RETRY_DELAYS_MS: readonly number[] = [500, 1_500]

// workers/mp-api/src/roomCreate.ts: the legacy rule for a request id.
const CLIENT_REQUEST_ID = /^[a-z0-9:_-]{8,96}$/

// The origin of mp-api: VITE_MP_API_URL (staging, a local run), else production. Only https, or
// http on the local machine.
export function mpApiOrigin(configured: string | undefined = import.meta.env.VITE_MP_API_URL): string {
  const value = configured?.trim().replace(/\/+$/, '')
  if (value && (/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(value) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(value))) return value
  return MP_API_PRODUCTION_ORIGIN
}

export function mpRoomSocketUrl(code: string, origin = mpApiOrigin()): string {
  return `${origin.replace(/^http/i, 'ws')}/v1/rooms/${encodeURIComponent(code)}/ws`
}

// Whether this device may ask mp-api for a new room (src/mpRoomRoute.ts).
export function mpRoomCreateAllowed(): boolean {
  return mpRoomRuntimeOn()
}

export interface MpApiDeps {
  // The Supabase access token of the account, or null without a session.
  accessToken: () => Promise<string | null>
  // The switch of a new room on mp-api (mpRoomCreateAllowed, the flag `mp_room_do`).
  allowed?: () => boolean
  fetch?: typeof fetch
  origin?: string
  sleep?: (ms: number) => Promise<void>
}

export interface MpRoomCreateInput {
  competition: string
  visibility: 'public' | 'private'
  capacity: number
  clientRequestId: string
  formationId?: string
  stars?: boolean
  playStyle?: 'defensive' | 'offensive'
  speed?: 'normal' | 'fast'
  encyclopedia?: boolean
  clientPlatform?: string
  clientStoreVersion?: string
}

export type MpRoomCreateResult =
  | { kind: 'created'; code: string; created: boolean; ticket: MpRoomTicket }
  // mp-api certainly made no room for this request id (the switch is off, no session, or its first
  // answer refused before any write: room-runtime-off, 401; and no earlier call of the id was
  // uncertain): the legacy runtime creates it, as today.
  | { kind: 'legacy'; reason: string }
  // A refusal the screen shows (member-required, patron-required, create-limit-active...).
  // `noRoom`: mp-api certainly holds no room of this id (refused before anything was sent, or the
  // first answer of an id with no uncertain past). Without it, an earlier try of the id may have
  // reserved or made the room (a refusal on a retry reads the reservation's rules again).
  | { kind: 'refused'; error: string; noRoom?: true }
  // No answer we can trust (a network error, 5xx...), or no proof for an id that was uncertain
  // before: mp-api may have the room. Never a legacy create: show a failure that may pass and try
  // mp-api again with the same request id.
  | { kind: 'uncertain'; error: string }

export type MpRoomTicketResult =
  | { kind: 'ticket'; ticket: MpRoomTicket }
  // No session: the socket watches without a ticket.
  | { kind: 'spectator' }
  // join-limit-active, room-runtime-off, bad-request (`retry` false), or a failure that did not
  // pass after the retries here (`retry` true: the socket asks again later).
  | { kind: 'refused'; error: string; retry: boolean }

type Answer = { status: number; body: Record<string, unknown> | null } | { status: 0; body: null }

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function post(deps: MpApiDeps, path: string, token: string, body: unknown): Promise<Answer> {
  const doFetch = deps.fetch ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MP_API_REQUEST_TIMEOUT_MS)
  try {
    const response = await doFetch(`${deps.origin ?? mpApiOrigin()}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    let parsed: unknown = null
    try {
      parsed = await response.json()
    } catch {
      parsed = null
    }
    const row = parsed != null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
    return { status: response.status, body: row }
  } catch {
    return { status: 0, body: null }
  } finally {
    clearTimeout(timer)
  }
}

function errorOf(answer: Answer): string {
  const error = answer.body?.error
  return typeof error === 'string' && /^[a-z0-9-]{1,64}$/.test(error) ? error : answer.status === 0 ? 'network' : `http-${answer.status}`
}

function ticketOf(body: Record<string, unknown> | null): MpRoomTicket | null {
  const ticket = body?.ticket
  const expiresAt = body?.expiresAt
  if (typeof ticket !== 'string' || !ticket || typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))) return null
  return { ticket, expiresAt }
}

// 5xx, a network error or a timeout may pass; a 4xx is the answer.
function retryable(answer: Answer): boolean {
  return answer.status === 0 || answer.status >= 500
}

// The last answer, and whether an earlier try ended without one we can read (a network error, a
// timeout, 5xx): that try may have done its work on the server.
// `retryBody` is what the tries after an unreadable one send (the same body by default).
async function postWithRetries(deps: MpApiDeps, path: string, token: string, body: unknown, retryBody: unknown = body): Promise<Answer & { uncertain: boolean }> {
  const sleep = deps.sleep ?? defaultSleep
  let answer = await post(deps, path, token, body)
  let uncertain = false
  for (const delay of MP_API_RETRY_DELAYS_MS) {
    if (!retryable(answer)) break
    uncertain = true
    await sleep(delay)
    answer = await post(deps, path, token, retryBody)
  }
  return { ...answer, uncertain }
}

// POST /v1/rooms. The request id makes a retry the same room (the route keeps the room of the
// first try: its directory row is the reservation), so a lost answer never makes two rooms on mp-api.
//
// The legacy runtime creates the room only when mp-api certainly made none for this request id:
// the switch is off (no request at all), no session, or the FIRST answer refuses before the route
// writes anything (404 `room-runtime-off`, 401), and in all three only for an id with no uncertain
// past. An answer we could not read (a network error, a timeout, 5xx, a 200 without a usable room)
// is `uncertain`, also when a later try was a 404 or a 401: that try may have reserved or created
// the room, and a legacy create would make a second one. The route answers 401 before it reads the
// reservation, and 404 too while its runtime is `edge` or when that read fails (an account the flag
// does not pick gets its own reservation back when the read works, and the route reads it only for
// a body marked `recovery`, which every try of an uncertain id carries: roomCreate.ts), so they
// prove nothing for an id that was once uncertain: this module
// remembers such ids (UNCERTAIN_CREATES_MAX, the most recent; memory of the page only) until mp-api
// answers their room, and for them the switch off, no session, 404 and 401 are `uncertain` too.
//
// The contract of a screen that creates a room:
//   - one request id per room the player asks for: keep it for every try of that room (a tap on
//     "try again" after `uncertain` sends the SAME id, which finds the room if mp-api has it);
//   - `legacy`: create on the legacy runtime as today (the id has no uncertain past);
//   - `uncertain`: show a failure that may pass, never a legacy create; renew the session before
//     the next try (a 401 may be `token-expired` near the token's exp);
//   - a new id only when the player asks for another room (leaves the create, changes its
//     settings): that is a new request, and it may go legacy. mp-api still refuses a second room of
//     its own to a host of a live one (`create-limit-active`);
//   - two calls with the same id at once share one request (the second gets the first's result).
// The memory of this module is a help, not the record: a reload forgets it, and it keeps 64 ids.
// The record of a request that may have a room is src/mpRoomCreateRequest.ts (the account's rows
// in IndexedDB, committed before the first send), which calls with `recovery` for an id it read back:
// the same rules as an id this module remembers, whatever the memory of the page says.
export const UNCERTAIN_CREATES_MAX = 64
const uncertainCreates = new Set<string>()
const createsInFlight = new Map<string, Promise<MpRoomCreateResult>>()

// Whether a create with this request id once ended `uncertain` and mp-api has not answered its room.
export function mpRoomCreateUncertain(clientRequestId: string): boolean {
  return uncertainCreates.has(clientRequestId)
}

export function resetMpRoomCreatesForTests(): void {
  uncertainCreates.clear()
  createsInFlight.clear()
}

function rememberCreate(clientRequestId: string, result: MpRoomCreateResult): void {
  if (result.kind === 'created') {
    uncertainCreates.delete(clientRequestId)
  } else if (result.kind === 'uncertain') {
    uncertainCreates.delete(clientRequestId)
    uncertainCreates.add(clientRequestId)
    // The oldest first: a Set keeps the order of insertion.
    for (const old of uncertainCreates) {
      if (uncertainCreates.size <= UNCERTAIN_CREATES_MAX) break
      uncertainCreates.delete(old)
    }
  }
  // `legacy` and `refused` leave the past of the id as it was (a refusal after an uncertain try
  // is not proof that the room does not exist).
}

export interface MpRoomCreateOptions {
  // The caller knows this id may have a room (a request read back from storage after a reload,
  // or one the memory of the page lost): no answer short of the room proves there is none.
  recovery?: boolean
}

export function createMpRoom(input: MpRoomCreateInput, deps: MpApiDeps, options: MpRoomCreateOptions = {}): Promise<MpRoomCreateResult> {
  const id = input.clientRequestId
  const running = createsInFlight.get(id)
  if (running) return running
  const call = createOnce(input, deps, options.recovery === true || uncertainCreates.has(id))
    .then((result) => {
      rememberCreate(id, result)
      return result
    })
    .finally(() => createsInFlight.delete(id))
  createsInFlight.set(id, call)
  return call
}

async function createOnce(input: MpRoomCreateInput, deps: MpApiDeps, uncertainPast: boolean): Promise<MpRoomCreateResult> {
  // Without proof that no room exists: an uncertain id waits for mp-api to answer its room.
  const noRoomOnMpApi = (reason: string): MpRoomCreateResult => uncertainPast ? { kind: 'uncertain', error: reason } : { kind: 'legacy', reason }
  if (!(deps.allowed ?? mpRoomCreateAllowed)()) return noRoomOnMpApi('flag-off')
  if (!CLIENT_REQUEST_ID.test(input.clientRequestId)) return { kind: 'refused', error: 'bad-request', noRoom: true }
  const token = await deps.accessToken().catch(() => null)
  if (!token) return noRoomOnMpApi('no-session')
  // A try that may follow one with a room says so (`recovery`): only then does the route read the
  // reservation of an account its flag does not pick (a drain), so a new request of such an account
  // costs no read (workers/mp-api/src/roomCreate.ts). The rest of the body is the same on every try.
  const recovery = { ...input, recovery: true }
  const answer = await postWithRetries(deps, '/v1/rooms', token, uncertainPast ? recovery : input, recovery)
  const error = errorOf(answer)
  if (answer.status === 200 && answer.body?.ok === true) {
    const code = answer.body.code
    const ticket = ticketOf(answer.body)
    if (typeof code === 'string' && isMpRoomCode(code) && ticket) {
      return { kind: 'created', code, created: answer.body.created === true, ticket }
    }
    return { kind: 'uncertain', error: 'bad-answer' }
  }
  if (retryable(answer)) return { kind: 'uncertain', error }
  // room-runtime-off (the flag of mp-api, or an account it does not pick) and a token mp-api does
  // not take are answered before the route reads or writes the reservation: certain only for a
  // first answer of an id with no uncertain past.
  if (answer.status === 404 || answer.status === 401) return answer.uncertain ? { kind: 'uncertain', error } : noRoomOnMpApi(error)
  // The route's refusals (member-required, create-limit-active, rate-limited...) are answers.
  return uncertainPast || answer.uncertain ? { kind: 'refused', error } : { kind: 'refused', error, noRoom: true }
}

// POST /v1/rooms/<code>/ticket. Every connect of a socket needs a new one (the room burns its nonce).
export async function requestMpRoomTicket(code: string, deps: MpApiDeps, formationId?: string): Promise<MpRoomTicketResult> {
  if (!isMpRoomCode(code)) return { kind: 'refused', error: 'room-not-found', retry: false }
  const token = await deps.accessToken().catch(() => null)
  if (!token) return { kind: 'spectator' }
  const answer = await postWithRetries(deps, `/v1/rooms/${code}/ticket`, token, formationId ? { formationId } : {})
  if (answer.status === 200 && answer.body?.ok === true) {
    const ticket = ticketOf(answer.body)
    return ticket ? { kind: 'ticket', ticket } : { kind: 'refused', error: 'bad-answer', retry: true }
  }
  // A token mp-api does not take: the room is still there to watch.
  if (answer.status === 401) return { kind: 'spectator' }
  // 429: the account asked more than TICKET_LIMIT tickets in a minute.
  return { kind: 'refused', error: errorOf(answer), retry: retryable(answer) || answer.status === 429 }
}

// The ticket source of a room's socket (MpRoomSocketOptions.ticket): null watches without one, a
// refusal that may pass is a failure the socket retries, any other refusal stops it.
export function mpRoomTicketSource(code: string, deps: MpApiDeps, formationId?: () => string | undefined): () => Promise<MpRoomTicket | null> {
  return async () => {
    const result = await requestMpRoomTicket(code, deps, formationId?.())
    if (result.kind === 'ticket') return result.ticket
    if (result.kind === 'spectator') return null
    if (result.retry) throw new Error(result.error)
    throw new MpRoomFatalError(result.error)
  }
}
