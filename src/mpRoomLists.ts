// The lobby lists of the Durable Object rooms on the client (Phase 3; workers/README.md, "Lobby
// lists"). With `mp_room_do` on, `list_public` and `list_my_rooms` (src/multiplayerClient.ts) also ask
// mp-api for the rooms of the directory (GET /v1/rooms/public, GET /v1/rooms/mine) and add them to the
// legacy answer, so a player who reloads finds a room of a Durable Object in "Suas salas" and in the
// open rooms, as a legacy room. The rows come in the legacy shapes (MultiplayerRoomSummary,
// MultiplayerOwnRoom); a 7-character code then goes to the room's socket (src/mpRoomRoute.ts).
// Loaded only with the switch on (a lazy import): with it off, the lists are the legacy ones exactly.
//
// When mp-api cannot answer (it fails, or has not answered in MP_ROOM_LIST_TIMEOUT_MS), the legacy
// answer decides: a failure of mp-api never hides a legacy room. For "Suas salas" the legacy rows
// still come, the rooms of other devices included, with `myRoomsPartial`: the list is the whole of
// the legacy rooms but may miss the account's Durable Object rooms, so the screen adds the seats of
// such rooms saved in this browser (src/screens/Multiplayer.tsx) and says the list may be
// incomplete. mp-api's `room-runtime-off` (no Durable Object room exists) and no account (a visitor
// or an anonymous session holds no seat in such a room) are whole answers with no room of mp-api.
// The public list just shows the legacy rooms that time.
//
// The access token goes only to mp-api, in the Authorization header. Nothing here logs.
import type { MultiplayerRoomSummary } from './multiplayer'
import type { MultiplayerOwnRoom } from './multiplayerClient'
import { mpApiOrigin } from './mpRoomApi'
import { isMpRoomCode } from './mpRoomRoute'
import { mpRoomAccountSession, type MpRoomAccount } from './mpRoomTransport'

// A list mp-api has not answered after this long is shown without its rooms.
export const MP_ROOM_LIST_TIMEOUT_MS = 5_000

export interface MpRoomListDeps {
  // The account signed in now (an anonymous session is none), for "Suas salas".
  session?: () => Promise<MpRoomAccount | null>
  fetch?: typeof fetch
  origin?: string
}

// The part of the legacy answer the lists read (MultiplayerResponse of src/multiplayerClient.ts).
export interface MpRoomListAnswer {
  ok: boolean
  error?: string
  rooms?: MultiplayerRoomSummary[]
  activeRooms?: MultiplayerRoomSummary[]
  myRooms?: MultiplayerOwnRoom[]
  // "Suas salas" without the rooms of mp-api: see the head of this module.
  myRoomsPartial?: boolean
}

type Fetched = { kind: 'rows'; body: Record<string, unknown> } | { kind: 'none' } | { kind: 'failed' }

async function getList(path: string, token: string | null, deps: MpRoomListDeps): Promise<Fetched> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MP_ROOM_LIST_TIMEOUT_MS)
  try {
    const response = await (deps.fetch ?? fetch)(`${deps.origin ?? mpApiOrigin()}${path}`, {
      method: 'GET',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    const row = body != null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
    // No Durable Object room exists while mp-api's runtime is off.
    if (response.status === 404 && row?.error === 'room-runtime-off') return { kind: 'none' }
    return response.ok && row?.ok === true ? { kind: 'rows', body: row } : { kind: 'failed' }
  } catch {
    return { kind: 'failed' }
  } finally {
    clearTimeout(timer)
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => value != null && typeof value === 'object' && !Array.isArray(value)

// A summary of mp-api's public list: a Durable Object room with the fields the lobby reads.
function summaryOf(value: unknown): MultiplayerRoomSummary | null {
  if (!isObject(value) || !isObject(value.room)) return null
  const room = value.room
  if (typeof room.code !== 'string' || !isMpRoomCode(room.code) || typeof room.id !== 'string' || typeof room.competition !== 'string'
    || typeof room.status !== 'string' || typeof room.updated_at !== 'string' || !Number.isSafeInteger(room.capacity)
    || !Number.isSafeInteger(value.onlineHumans) || !Number.isSafeInteger(value.humanCount)) return null
  return value as unknown as MultiplayerRoomSummary
}

function ownRoomOf(value: unknown): MultiplayerOwnRoom | null {
  if (!isObject(value)) return null
  if (typeof value.code !== 'string' || !isMpRoomCode(value.code) || typeof value.competition !== 'string' || typeof value.status !== 'string'
    || (value.role !== 'host' && value.role !== 'guest') || typeof value.playerId !== 'string' || !value.playerId
    || typeof value.updatedAt !== 'string' || !Number.isSafeInteger(value.capacity)) return null
  return value as unknown as MultiplayerOwnRoom
}

function listOf<T>(value: unknown, read: (item: unknown) => T | null): T[] {
  return Array.isArray(value) ? value.map(read).filter((item): item is T => item != null) : []
}

// The legacy rows first, then mp-api's rows of codes the legacy list does not have.
function merged<T>(legacy: T[] | undefined, extra: T[], codeOf: (item: T) => string): T[] {
  const rows = [...(legacy ?? [])]
  const codes = new Set(rows.map(codeOf))
  for (const item of extra) {
    if (!codes.has(codeOf(item))) rows.push(item)
  }
  return rows
}

/** The public rooms of mp-api, or null when it did not answer them. */
export async function fetchMpRoomPublicList(deps: MpRoomListDeps = {}): Promise<{ rooms: MultiplayerRoomSummary[]; activeRooms: MultiplayerRoomSummary[] } | null> {
  const fetched = await getList('/v1/rooms/public', null, deps)
  if (fetched.kind === 'none') return { rooms: [], activeRooms: [] }
  if (fetched.kind === 'failed') return null
  return { rooms: listOf(fetched.body.rooms, summaryOf), activeRooms: listOf(fetched.body.activeRooms, summaryOf) }
}

/** The rooms of mp-api where the account holds a seat, or null when it did not answer them. */
export async function fetchMpMyRooms(deps: MpRoomListDeps = {}): Promise<MultiplayerOwnRoom[] | null> {
  const account = await (deps.session ?? mpRoomAccountSession)()
  if (!account) return []
  const fetched = await getList('/v1/rooms/mine', account.accessToken, deps)
  if (fetched.kind === 'none') return []
  if (fetched.kind === 'failed') return null
  return listOf(fetched.body.myRooms, ownRoomOf)
}

/**
 * The answer of `list_public` or `list_my_rooms` with the rooms of mp-api added. `legacy` runs the
 * legacy request; both go out at once.
 */
export async function mpRoomListRequest<T extends MpRoomListAnswer>(action: 'list_public' | 'list_my_rooms', legacy: () => Promise<T>, deps: MpRoomListDeps = {}): Promise<T> {
  if (action === 'list_public') {
    const [answer, extra] = await Promise.all([legacy(), fetchMpRoomPublicList(deps)])
    if (!answer.ok || !extra) return answer
    const code = (summary: MultiplayerRoomSummary) => summary.room.code
    return { ...answer, rooms: merged(answer.rooms, extra.rooms, code), activeRooms: merged(answer.activeRooms, extra.activeRooms, code) } as T
  }
  const [answer, extra] = await Promise.all([legacy(), fetchMpMyRooms(deps)])
  if (!answer.ok) return answer
  // The legacy rooms, marked as a list that may miss the Durable Object rooms: see the head of this module.
  if (!extra) return { ...answer, myRoomsPartial: true } as T
  return { ...answer, myRooms: merged(answer.myRooms, extra, (room) => room.code) } as T
}
