// The room limits of an account across both runtimes (issue #1, "Rooms, directory and limits"):
// the legacy Edge Function (multiplayer-room assertCanCreateRoom / assertCanJoinRoom) and the ticket
// route of the Durable Object rooms (workers/mp-api/src/rooms.ts) read the other runtime's rooms
// from one SQL function, public.mp_room_live_rooms (migration 0250), and decide here. The create
// route of mp-api reads the legacy rooms through mp_room_create_claims (0249).
//
// Soft limits, as today (decision 12 of docs/multiplayer-refactor-plan.md): read before the room
// acts. No imports: the Edge Functions (Deno) and the Workers read this module.

/** At most this many rooms joined at once, a room the account hosts aside (assertCanJoinRoom). */
export const MULTIPLAYER_JOIN_LIMIT = 2

/** One row of public.mp_room_live_rooms (0250). */
export type MultiplayerLiveRooms = {
  /** The account hosts a live directory room (legacy create: `create-limit-active`). */
  hostsDirectoryRoom: boolean
  /** Live directory rooms it sits in and does not host, the room of the code asked aside. */
  directoryJoined: number
  /** Live legacy rooms it sits in and did not create. */
  legacyJoined: number
}

export const NO_LIVE_ROOMS: MultiplayerLiveRooms = Object.freeze({
  hostsDirectoryRoom: false,
  directoryJoined: 0,
  legacyJoined: 0,
})

// A count as the function returns it: a non-negative integer (postgres.js and PostgREST give an
// int4 as a number). Anything else throws: a limit read on a value it does not understand would
// let an account past it, or keep one out, at random.
function countOf(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  throw new Error('mp-room-live-rooms: bad count')
}

function flagOf(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  throw new Error('mp-room-live-rooms: bad flag')
}

/**
 * The row of mp_room_live_rooms. No row at all (the function returns exactly one; an empty answer
 * means nothing was read) counts nothing. A row with a value of another type throws.
 */
export function multiplayerLiveRoomsOf(row: unknown): MultiplayerLiveRooms {
  if (row == null) return NO_LIVE_ROOMS
  if (typeof row !== 'object' || Array.isArray(row)) throw new Error('mp-room-live-rooms: bad row')
  const value = row as Record<string, unknown>
  return {
    hostsDirectoryRoom: flagOf(value.hosts_directory_room),
    directoryJoined: countOf(value.directory_joined),
    legacyJoined: countOf(value.legacy_joined),
  }
}

/** Whether `joined` rooms (a hosted room aside) already fill the join limit. */
export function multiplayerJoinLimitReached(joined: number): boolean {
  return joined >= MULTIPLAYER_JOIN_LIMIT
}

/**
 * The ticket route of a Durable Object room: whether the account already sits in
 * MULTIPLAYER_JOIN_LIMIT rooms of either runtime that it does not host, the room of the ticket
 * aside. Such an account gets a ticket only when the room itself says it holds a seat there (a
 * reconnect, workers/mp-api/src/rooms.ts); the directory cannot say it, its member rows come
 * through the room's outbox and may be late in both directions.
 */
export function multiplayerTicketAtJoinLimit(live: MultiplayerLiveRooms): boolean {
  return multiplayerJoinLimitReached(live.legacyJoined + live.directoryJoined)
}
