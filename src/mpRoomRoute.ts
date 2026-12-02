// Which runtime a room request goes to (Phase 3, the screen wiring; workers/README.md, "The
// screens"). Small on purpose: src/multiplayerClient.ts reads it on every request, and the client of
// a Durable Object room (src/mpRoomTransport.ts, the socket, the protocol) is loaded only when a
// request goes there, so with the switch off nothing of it is in the page.
//
//   - `mp_room_do` (src/remoteFlags.ts) is this client's switch. Off (the default): every request
//     goes to the legacy function exactly as before, a 7-character code too (the legacy function
//     answers `room-not-found`, as it does today), and no request reaches mp-api.
//   - On: a room code of 7 characters (legacy codes have 6 or 8) is a Durable Object room, and its
//     room requests go to its socket (mpRoomTransport). A new custom room is asked from mp-api first
//     (src/mpRoomCreateFlow.ts); mp-api decides who gets one (`MP_ROOM_RUNTIME`).
// The flag is read without an exposure event: it is a switch, not a test.
import { normalizeRoomCode } from './multiplayer'
import { remoteFlagUnexposed } from './remoteFlags'
import { scopedStorageKey } from './storageScope'

const DO_ROOM_CODE = /^[A-Z0-9]{7}$/

// The `playerToken` of the session of a Durable Object room (MultiplayerSession). Such a room knows
// the account by its ticket, not by a token of the seat: the screen keeps a session (it decides
// what the room shows) and this marker in place of a secret. Nothing reads it as a credential.
export const MP_ROOM_SESSION_TOKEN = 'mp-room-do'

// Whether a (normalized) room code names a Durable Object room.
export function isMpRoomCode(code: string): boolean {
  return DO_ROOM_CODE.test(code)
}

// The switch of this client: whether it may ask mp-api for a room or open a room's socket.
export function mpRoomRuntimeOn(): boolean {
  return remoteFlagUnexposed('mp_room_do')
}

// Whether a request about this room goes to its socket (a 7-character code, with the switch on).
export function mpRoomRoutes(code: string | null | undefined): boolean {
  return typeof code === 'string' && isMpRoomCode(normalizeRoomCode(code)) && mpRoomRuntimeOn()
}

// The actions of the legacy function that name one room (its `code`): with mpRoomRoutes, the room's
// socket answers them (src/mpRoomTransport.ts). Any other action goes to the legacy function.
export const MP_ROOM_ROUTED_ACTIONS: readonly string[] = [
  'get_room',
  'join_room',
  'start_draft',
  'draft_progress',
  'confirm_draft',
  'set_speed',
  'start_live_round',
  'mark_live_ready',
  'list_chat',
  'send_chat',
  'report_chat_message',
  'admin_chat_ban',
  'admin_reset_name',
  'leave_room',
  'heartbeat',
  'live_draft_state',
  'live_draft_act',
]

// Whether a request goes to the room's socket.
export function mpRoomRoutesRequest(action: string, code: string | null | undefined): boolean {
  return MP_ROOM_ROUTED_ACTIONS.includes(action) && mpRoomRoutes(code)
}

// The lobby lists that also hold the rooms of mp-api while the switch is on (src/mpRoomLists.ts adds
// them to the legacy answer). Any other action, and these with the switch off, are the legacy ones.
export function mpRoomListsRequest(action: string): action is 'list_public' | 'list_my_rooms' {
  return (action === 'list_public' || action === 'list_my_rooms') && mpRoomRuntimeOn()
}

// The account once asked mp-api for a room on this device: its record of requests
// (src/mpRoomCreateRequest.ts, in IndexedDB) may hold one that has a room. The screen reads that
// record before a create only while the switch is on or with this mark: with the switch off and no
// mark, a create goes to the legacy function exactly as before (nothing opened, nothing read). The
// mark is written before the first request of the account and never removed, so a switch turned
// off (the kill switch) still finds a request on record and allows no second room beside it.
export const MP_ROOM_CREATE_MARK_KEY = '38-0:mp-room-create:v1:asked'

export function markMpRoomCreateAsked(userId: string): void {
  try {
    localStorage.setItem(scopedStorageKey(MP_ROOM_CREATE_MARK_KEY, userId), '1')
  } catch {
    // Without the mark the switch on still reads the record; see above.
  }
}

export function mpRoomCreateAsked(userId: string): boolean {
  try {
    return localStorage.getItem(scopedStorageKey(MP_ROOM_CREATE_MARK_KEY, userId)) === '1'
  } catch {
    return false
  }
}

// Whether a create of this account goes through its record (src/mpRoomCreateFlow.ts).
export function mpRoomCreateUsesRecord(userId: string | null | undefined): boolean {
  return !!userId && (mpRoomRuntimeOn() || mpRoomCreateAsked(userId))
}
