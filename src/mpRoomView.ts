// The room a Durable Object room's socket shows (Phase 3 client, workers/README.md): the snapshot
// of the `welcome` (or of a `resync`), then every event folded into it in sequence order. The
// result is the same {room, players} the legacy `get_room` answers (MultiplayerSnapshot), so the
// renderers stay the same. Platform-free and synchronous: src/mpRoomSocket.ts owns the socket.
//
// What an event carries is decided by the reducer (supabase/functions/_shared/mpCore/room.ts,
// the end of reduceRoom): seats first, then the room, then the round, the ready set and the
// points. tests/mp-room-view.test.ts drives real rooms through the reducer and checks, after every
// input, that the fold equals the reducer's own snapshot for that viewer, except for:
//   - `last_seen_at` of a connected seat: the snapshot says "now", the fold says when the seat was
//     last reported (`presence_connected` tells a renderer that the seat is here);
//   - `room.updated_at` after a change of seats alone (no `room` event carries it);
//   - the viewer's own `draft_ops`: events go to every socket and never carry a trace, so the
//     fold keeps the one of the last snapshot (what a reload resumes from), and the client keeps
//     its own trace while it drafts;
//   - the viewer's own XI and average while the room drafts: events hide every XI then, so the
//     fold keeps the last ones it saw, and the client sets the XI it confirmed (withOwnXi).
// Anything the fold cannot place (an unknown seat, a round that is not the room's) is a gap: the
// caller asks the room again (`resync`), as for a gap in the sequence.
import type {
  MultiplayerChatMessage,
  MultiplayerLiveState,
  MultiplayerPlayer,
  MultiplayerRoom,
  MultiplayerSnapshot,
} from './multiplayer'
import type { MpRoomPlayer } from './mpRoomPresence'

interface MpRoomSnapshot extends MultiplayerSnapshot {
  players: MpRoomPlayer[]
}

// The chat lines a view keeps, oldest first (the room's own buffer, ROOM_CHAT_BUFFER_MAX).
export const MP_ROOM_VIEW_CHAT_MAX = 200

export interface MpRoomView {
  // The last event contained in `snapshot`.
  seq: number
  // The seat of this socket's account, or null (a spectator, or a ticket without a seat yet).
  playerId: string | null
  snapshot: MpRoomSnapshot
  chat: MultiplayerChatMessage[]
}

// The parts of a server frame the fold reads (mpCore/protocol.ts checked their envelope).
export interface MpRoomViewSource {
  seq: number
  playerId?: string | null
  snapshot: { room: Record<string, unknown>; players: Record<string, unknown>[] }
  chat?: Record<string, unknown>[]
}

export interface MpRoomViewEvent {
  seq: number
  event: string
  data: unknown
}

export type MpRoomFold =
  // The event is in the view (also an event this build does not read: the sequence moves on).
  // `chat` is the lines it added; `removed` the ids of the lines of the view it took back.
  | { kind: 'applied'; view: MpRoomView; chat: MultiplayerChatMessage[]; removed: string[] }
  // Already in the view (a duplicate, or older than its snapshot): nothing to do.
  | { kind: 'old' }
  // A missed event, or one the view cannot place: ask the room for a new snapshot.
  | { kind: 'gap' }

type Row = Record<string, unknown>

function isRow(value: unknown): value is Row {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

function rowId(value: unknown): string | null {
  return isRow(value) && typeof value.id === 'string' && value.id ? value.id : null
}

// The snapshot's order of seats (room.ts bySlot): slot, then joined_at, then id.
function bySlot(a: MultiplayerPlayer, b: MultiplayerPlayer): number {
  const slot = a.slot_number - b.slot_number
  if (slot !== 0) return slot
  const joined = Date.parse(a.joined_at) - Date.parse(b.joined_at)
  if (Number.isFinite(joined) && joined !== 0) return joined
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

function cleanChat(lines: readonly unknown[]): MultiplayerChatMessage[] {
  return lines.filter((line): line is MultiplayerChatMessage => rowId(line) != null).map((line) => ({ ...line }))
}

function appendChat(chat: readonly MultiplayerChatMessage[], lines: readonly MultiplayerChatMessage[]): { chat: MultiplayerChatMessage[]; added: MultiplayerChatMessage[] } {
  const known = new Set(chat.map((line) => line.id))
  const added = lines.filter((line) => {
    if (known.has(line.id)) return false
    known.add(line.id)
    return true
  })
  if (added.length === 0) return { chat: [...chat], added }
  return { chat: [...chat, ...added].slice(-MP_ROOM_VIEW_CHAT_MAX), added }
}

// A moderator reset the name of an account (mpCore/room.ts, renameAccount): the lines the seats of
// `playerIds` wrote take the new name, as the room's buffer did. Null: not a rename the room sends.
function renameChat(chat: MultiplayerChatMessage[], renamed: unknown): MultiplayerChatMessage[] | null {
  if (!isRow(renamed) || typeof renamed.displayName !== 'string' || !Array.isArray(renamed.playerIds)) return null
  if (!renamed.playerIds.every((id) => typeof id === 'string')) return null
  const seats = new Set(renamed.playerIds as string[])
  const name = renamed.displayName
  return chat.map((line) => (seats.has(line.player_id) ? { ...line, display_name: name } : line))
}

// An account was deleted (mpCore/room.ts, deleteAccount): the lines it wrote leave the view, as they
// left the room's buffer. Null: not a list of line ids.
function removeChat(chat: MultiplayerChatMessage[], removed: unknown): MultiplayerChatMessage[] | null {
  if (!Array.isArray(removed) || !removed.every((id) => typeof id === 'string')) return null
  const gone = new Set(removed as string[])
  return chat.filter((line) => !gone.has(line.id))
}

// A view from a welcome or a resync answer. The objects are copies: the caller's frame is never
// held, and a view is never changed after it is returned (each fold returns a new one).
export function mpRoomViewFrom(source: MpRoomViewSource, previous?: MpRoomView | null): MpRoomView {
  const snapshot = structuredClone(source.snapshot) as unknown as MpRoomSnapshot
  const playerId = source.playerId !== undefined ? source.playerId : previous?.playerId ?? null
  // A resync answer without chat keeps the lines the view had; a welcome brings its own.
  const chat = source.chat ? cleanChat(source.chat) : [...(previous?.chat ?? [])]
  return { seq: source.seq, playerId, snapshot, chat: chat.slice(-MP_ROOM_VIEW_CHAT_MAX) }
}

// The seat this socket's account took (`join_seat` answered `{playerId}`).
export function mpRoomViewWithSeat(view: MpRoomView, playerId: string): MpRoomView {
  return { ...view, playerId }
}

// The viewer's own XI after its confirm was accepted. While the room drafts, events hide every XI
// (the viewer's too); the XI the room keeps is the replay of the confirmed trace, which is the XI
// the client sent (a mismatch is refused, and an indeterminate replay keeps the sent XI).
export function mpRoomViewWithOwnXi(view: MpRoomView, xi: MultiplayerPlayer['xi'], average: number | null): MpRoomView {
  const playerId = view.playerId
  if (!playerId || view.snapshot.room.status !== 'drafting') return view
  const players = view.snapshot.players.map((player) => (player.id === playerId ? { ...player, xi: xi ? structuredClone(xi) : null, average } : player))
  return { ...view, snapshot: { ...view.snapshot, players } }
}

function withPlayers(view: MpRoomView, seq: number, room: MultiplayerRoom, players: MpRoomPlayer[]): MpRoomView {
  return { ...view, seq, snapshot: { room, players } }
}

function liveStateOf(room: MultiplayerRoom): MultiplayerLiveState | null {
  return isRow(room.live_state) ? room.live_state : null
}

function foldPlayer(view: MpRoomView, seq: number, data: Row): MpRoomView | null {
  const incoming = data.player
  const id = rowId(incoming)
  if (!id || !isRow(incoming)) return null
  const next = structuredClone(incoming) as unknown as MpRoomPlayer
  const players = [...view.snapshot.players]
  const index = players.findIndex((player) => player.id === id)
  const current = index >= 0 ? players[index] : null
  if (current && id === view.playerId) {
    // The viewer's own private fields (see the header): its trace, and while the room drafts its
    // XI and average, which an event hides from everyone. A seat given up (`left`) has none: the
    // room drops the XI of such a row.
    if (current.draft_ops !== undefined) next.draft_ops = current.draft_ops
    if (view.snapshot.room.status === 'drafting' && next.xi == null && next.draft_status !== 'left') {
      next.xi = current.xi
      next.average = current.average
    }
  }
  if (index >= 0) players[index] = next
  else players.push(next)
  players.sort(bySlot)
  return withPlayers(view, seq, view.snapshot.room, players)
}

function foldPresence(view: MpRoomView, seq: number, data: Row): MpRoomView | null {
  const id = typeof data.playerId === 'string' ? data.playerId : null
  if (!id || typeof data.connected !== 'boolean' || typeof data.idle !== 'boolean' || typeof data.lastSeenAt !== 'string') return null
  const index = view.snapshot.players.findIndex((player) => player.id === id)
  if (index < 0) return null
  const players = [...view.snapshot.players]
  players[index] = { ...players[index], presence_connected: data.connected, presence_idle: data.idle, last_seen_at: data.lastSeenAt }
  return withPlayers(view, seq, view.snapshot.room, players)
}

function foldRoom(view: MpRoomView, seq: number, data: Row): MpRoomView | null {
  const incoming = data.room
  const ids = data.playerIds
  if (!isRow(incoming) || !Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) return null
  const byId = new Map(view.snapshot.players.map((player) => [player.id, player]))
  const players: MpRoomPlayer[] = []
  for (const id of ids as string[]) {
    const player = byId.get(id)
    // Seats come before the room (reduceRoom): a seat the view does not know was missed.
    if (!player) return null
    players.push(player)
  }
  // The room event never carries live_state (the round, ready and points events do), nor the gift
  // notices of its settings (the gift event does): the view keeps the ones it has.
  const room = { ...(structuredClone(incoming) as unknown as MultiplayerRoom), live_state: view.snapshot.room.live_state }
  const gifts = giftEventsOf(view.snapshot.room)
  if (gifts) room.settings = { ...(isRow(room.settings) ? room.settings : {}), giftEvents: gifts } as MultiplayerRoom['settings']
  return withPlayers(view, seq, room, players)
}

function giftEventsOf(room: MultiplayerRoom): unknown[] | null {
  const settings = room.settings as unknown
  const gifts = isRow(settings) ? settings.giftEvents : undefined
  return Array.isArray(gifts) ? gifts : null
}

// Every gift notice of the room (mpCore/room.ts, roomGiftNotices), in room.settings.giftEvents
// where a snapshot carries them; an empty list leaves no key, as a snapshot without gifts. The
// screen reads them with multiplayerGiftEvents, which skips a bad item.
function foldGift(view: MpRoomView, seq: number, data: Row): MpRoomView | null {
  const gifts = data.giftEvents
  if (!Array.isArray(gifts)) return null
  const settings: Record<string, unknown> = { ...((isRow(view.snapshot.room.settings) ? view.snapshot.room.settings : {}) as Record<string, unknown>) }
  if (gifts.length > 0) settings.giftEvents = structuredClone(gifts)
  else delete settings.giftEvents
  const room = { ...view.snapshot.room, settings } as MultiplayerRoom
  return withPlayers(view, seq, room, view.snapshot.players)
}

function foldRound(view: MpRoomView, seq: number, data: Row): MpRoomView | null {
  if (!isRow(data.liveState) || data.round !== view.snapshot.room.current_round) return null
  const room = { ...view.snapshot.room, live_state: structuredClone(data.liveState) as unknown as MultiplayerLiveState }
  return withPlayers(view, seq, room, view.snapshot.players)
}

function foldLive(view: MpRoomView, seq: number, data: Row, field: 'readyPlayerIds' | 'rankingPointsByPlayerId'): MpRoomView | null {
  const live = liveStateOf(view.snapshot.room)
  const value = data[field]
  if (field === 'readyPlayerIds' ? !Array.isArray(value) : !isRow(value)) return null
  // A room that finished before its first round has no live_state to carry the points.
  if (!live) return field === 'rankingPointsByPlayerId' ? withPlayers(view, seq, view.snapshot.room, view.snapshot.players) : null
  if (data.round !== view.snapshot.room.current_round) return null
  const room = { ...view.snapshot.room, live_state: { ...live, [field]: structuredClone(value) } as MultiplayerLiveState }
  return withPlayers(view, seq, room, view.snapshot.players)
}

// Folds one event into the view. Never throws and never changes `view`.
export function foldMpRoomEvent(view: MpRoomView, event: MpRoomViewEvent): MpRoomFold {
  if (!Number.isSafeInteger(event.seq) || event.seq <= view.seq) return { kind: 'old' }
  if (event.seq !== view.seq + 1) return { kind: 'gap' }
  const data = event.data
  let next: MpRoomView | null
  let added: MultiplayerChatMessage[] = []
  let removed: string[] = []
  switch (event.event) {
    case 'player':
      next = isRow(data) ? foldPlayer(view, event.seq, data) : null
      break
    case 'presence':
      next = isRow(data) ? foldPresence(view, event.seq, data) : null
      break
    case 'room':
      next = isRow(data) ? foldRoom(view, event.seq, data) : null
      break
    case 'round':
      next = isRow(data) ? foldRound(view, event.seq, data) : null
      break
    case 'ready':
      next = isRow(data) ? foldLive(view, event.seq, data, 'readyPlayerIds') : null
      break
    case 'points':
      next = isRow(data) ? foldLive(view, event.seq, data, 'rankingPointsByPlayerId') : null
      break
    case 'gift':
      next = isRow(data) ? foldGift(view, event.seq, data) : null
      break
    case 'chat': {
      if (!isRow(data) || !Array.isArray(data.messages)) {
        next = null
        break
      }
      const appended = appendChat(view.chat, cleanChat(data.messages))
      const renamed = data.renamed === undefined ? appended.chat : renameChat(appended.chat, data.renamed)
      const kept = !renamed || data.removed === undefined ? renamed : removeChat(renamed, data.removed)
      if (!renamed || !kept) {
        next = null
        break
      }
      added = appended.added
      if (kept.length < renamed.length) {
        const stayed = new Set(kept.map((line) => line.id))
        removed = renamed.filter((line) => !stayed.has(line.id)).map((line) => line.id)
      }
      next = { ...view, seq: event.seq, chat: kept }
      break
    }
    default:
      // `finish` (the room event carries the status), the reserved `live_draft` and kinds
      // of a newer server: nothing in the snapshot. The sequence moves on.
      next = { ...view, seq: event.seq }
  }
  return next ? { kind: 'applied', view: next, chat: added, removed } : { kind: 'gap' }
}
