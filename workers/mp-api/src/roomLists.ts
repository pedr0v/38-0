// The lobby lists of the Durable Object rooms (issue #1, "Rooms, directory and limits": "Public
// list"; Phase 3, 4/7): the statements mp-api runs for GET /v1/rooms/public and GET /v1/rooms/mine
// (roomListRoutes.ts) and the rows they answer, in the shape the legacy function answers its own
// lists (list_public, list_my_rooms), so the client adds them to its lists as they are
// (src/mpRoomLists.ts). What each column means is in migration 0251.
//
// Deno-clean (tests/deno/mpRoomListsDb.ts runs it in Deno against the db:verify database):
// relative imports, no Worker or Node API, no npm import.
import { ticketDisplayName } from './roomTicketClaims.ts'
import { validCompetition, type Competition } from '../../../supabase/functions/_shared/multiplayerResultRows.ts'

/** The part of postgres.js the lists use (sql.unsafe with $n parameters). */
export interface ListSql {
  unsafe(query: string, params?: unknown[]): PromiseLike<Record<string, unknown>[]>
}

export const ROOM_PUBLIC_LIST_QUERY = `
  select rooms.list_kind, rooms.room_id, rooms.code, rooms.competition, rooms.capacity, rooms.status,
    rooms.human_count, rooms.created_ms, rooms.updated_ms, rooms.host_name, rooms.host_is_member,
    rooms.host_is_admin
  from public.mp_room_public_rooms() rooms`

export const ROOM_MY_ROOMS_QUERY = `
  select rooms.code, rooms.competition, rooms.capacity, rooms.status, rooms.is_host, rooms.seat_id,
    rooms.updated_ms
  from public.mp_room_my_rooms($1::uuid) rooms`

type ListedStatus = 'lobby' | 'drafting' | 'ready' | 'live'

/** A room of the public list: MultiplayerRoomSummary of the client (src/multiplayer.ts). */
export type RoomListSummary = {
  room: {
    id: string
    code: string
    visibility: 'public'
    competition: Competition
    capacity: number
    status: ListedStatus
    // A Durable Object room keeps its lobby timer, stars and encyclopedia in the room, not in the
    // directory: the list has no timer for it (the screen shows the seats), and the room shows the
    // rest once opened.
    settings: { lobbyReadyAt: null }
    updated_at: string
  }
  humanCount: number
  onlineHumans: number
  memberRoom: boolean
  hostName: string | null
  hostIsMember: boolean
  hostIsAdmin: boolean
}

/** A room of "Suas salas": MultiplayerOwnRoom of the client (src/multiplayerClient.ts). */
export type RoomListOwn = {
  code: string
  competition: Competition
  capacity: number
  status: ListedStatus
  role: 'host' | 'guest'
  playerId: string
  updatedAt: string
}

// The code of a Durable Object room (rooms.ts): a row with another code is not one of its rooms.
const DO_ROOM_CODE = /^[A-Z0-9]{7}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// A seat id of a room (mpCore/room.ts gives UUIDs; any short id of safe characters reads).
const SEAT_ID = /^[A-Za-z0-9_-]{1,64}$/
const LISTED: Record<ListedStatus, true> = { lobby: true, drafting: true, ready: true, live: true }

function listedStatus(value: unknown): ListedStatus | null {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LISTED, value) ? value as ListedStatus : null
}

function countOf(value: unknown, max: number): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(n) && n >= 0 && n <= max ? n : null
}

function isoOf(value: unknown): string | null {
  const ms = countOf(value, Number.MAX_SAFE_INTEGER)
  if (ms == null) return null
  const date = new Date(ms)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function roomFields(row: Record<string, unknown>): { code: string; competition: Competition; capacity: number; status: ListedStatus } | null {
  const code = typeof row.code === 'string' ? row.code : ''
  const competition = validCompetition(row.competition)
  const capacity = countOf(row.capacity, 64)
  const status = listedStatus(row.status)
  if (!DO_ROOM_CODE.test(code) || !competition || competition === 'weekend' || capacity == null || capacity < 2 || !status) return null
  return { code, competition, capacity, status }
}

/**
 * The rows of mp_room_public_rooms as the legacy list answers them: lobby rooms and games, each list
 * with the most seats first and then the most recent. A row it cannot read is left out (the list is a
 * way in, never the room).
 */
export function publicRoomListOf(rows: readonly Record<string, unknown>[]): { rooms: RoomListSummary[]; activeRooms: RoomListSummary[] } {
  const lobby: Array<{ summary: RoomListSummary; at: number }> = []
  const active: Array<{ summary: RoomListSummary; at: number }> = []
  for (const row of rows) {
    const room = roomFields(row)
    const id = typeof row.room_id === 'string' ? row.room_id.toLowerCase() : ''
    const humans = countOf(row.human_count, 64)
    const updatedAt = isoOf(row.updated_ms)
    const kind = row.list_kind === 'lobby' || row.list_kind === 'active' ? row.list_kind : null
    if (!room || !UUID.test(id) || humans == null || humans === 0 || !updatedAt || !kind) continue
    // A lobby row is a room in the lobby, a game row a room past it: anything else is not listed.
    if ((kind === 'lobby') !== (room.status === 'lobby')) continue
    const hostIsMember = row.host_is_member === true
    const summary: RoomListSummary = {
      room: { id, code: room.code, visibility: 'public', competition: room.competition, capacity: room.capacity, status: room.status, settings: { lobbyReadyAt: null }, updated_at: updatedAt },
      humanCount: humans,
      onlineHumans: humans,
      memberRoom: hostIsMember,
      hostName: ticketDisplayName(row.host_name),
      hostIsMember,
      hostIsAdmin: row.host_is_admin === true,
    }
    ;(kind === 'lobby' ? lobby : active).push({ summary, at: Date.parse(updatedAt) })
  }
  const order = (a: { summary: RoomListSummary; at: number }, b: { summary: RoomListSummary; at: number }) =>
    b.summary.onlineHumans - a.summary.onlineHumans || b.at - a.at || (a.summary.room.code < b.summary.room.code ? -1 : 1)
  return { rooms: lobby.sort(order).map((entry) => entry.summary), activeRooms: active.sort(order).map((entry) => entry.summary) }
}

/** The rows of mp_room_my_rooms as listMyRooms answers them (newest first, as the function orders them). */
export function myRoomListOf(rows: readonly Record<string, unknown>[]): RoomListOwn[] {
  const rooms: RoomListOwn[] = []
  for (const row of rows) {
    const room = roomFields(row)
    const playerId = typeof row.seat_id === 'string' ? row.seat_id : ''
    const updatedAt = isoOf(row.updated_ms)
    if (!room || !SEAT_ID.test(playerId) || !updatedAt) continue
    rooms.push({ ...room, role: row.is_host === true ? 'host' : 'guest', playerId, updatedAt })
  }
  return rooms
}

export async function readPublicRoomList(sql: ListSql): Promise<{ rooms: RoomListSummary[]; activeRooms: RoomListSummary[] }> {
  return publicRoomListOf(await sql.unsafe(ROOM_PUBLIC_LIST_QUERY))
}

export async function readMyRoomList(sql: ListSql, userId: string): Promise<RoomListOwn[]> {
  return myRoomListOf(await sql.unsafe(ROOM_MY_ROOMS_QUERY, [userId]))
}
