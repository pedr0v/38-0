// The storage rows of a room (issue #1, "Persistence and recovery"; refactor plan, Phase 3, 3/7).
//
// The reducer (room.ts) takes the whole state and returns the whole next state. The Durable Object
// must not write that whole state on every input: with every list at its bound it is ~1 MiB, and
// one chat line would rewrite all of it. This module splits the state into rows and, for an input,
// names only the rows that changed:
//
//   core       1 row     every field that is not a list, and `live` without its `state`
//   liveState  0-1 row   `live.state`, the round on the air (the largest value, written at kickoff)
//   seat       per seat  one row each, by seat id
//   conn       per open socket
//   chat       per line (a name reset renames the lines of an account)
//   event      per logged event, `report` per report: rows that never change
//   cmd        per command id, `ban`, `unban` and `reset` (a name reset) per account
//   gift       per gift paid in the room (at most 20; an account deletion clears its side)
//
// Storage keeps the rows of a part in the order they were appended (the shell reads them back by
// an increasing position, workers/mp-rooms/src/roomStorage.ts). An array of the state is rebuilt
// in that order, so the writes keep it: a row stays where it is while the array before it is a
// prefix-subsequence of what storage holds, and everything after the first row that is new (or
// that moved) is deleted and appended again. The lists of the room only grow at the end and lose
// rows at the front or in the middle, so in practice an input appends its new rows, deletes the
// trimmed ones and updates the few it changed.
//
// `roomStoreLoad(rows)` gives back a state that plays the same game: tests/mp-core-room-store.test.ts
// runs a room that reloads before every input next to one that never does and compares every output.
//
// Same module rules as protocol.ts and room.ts. No byte counting here (it needs an encoder): the
// tests measure the UTF-8 bytes of the rows against the budgets below, and the shell enforces them.
import type { RoomState } from './room.ts'

export const ROOM_STORE_PARTS = ['core', 'liveState', 'seat', 'conn', 'chat', 'ban', 'unban', 'reset', 'gift', 'report', 'event', 'cmd'] as const
export type RoomStorePart = typeof ROOM_STORE_PARTS[number]

// The largest row, in UTF-8 bytes, a room may write. Measured worst case (64 humans through a Copa
// do Brasil with the real round builder, the room with the most seats): the `round` event and the
// `liveState` row, ~80 KB each (~59 KB for 48 humans through a World Cup 2026). A SQLite-backed
// Durable Object refuses a row above 2 MB; the shell refuses one above this budget first, so a room
// never reaches that limit.
export const ROOM_STORE_ROW_BYTES_BUDGET = 256 * 1024
// The most UTF-8 bytes one input may write. Measured worst case: a kickoff of that room (the
// liveState row, the `round` event, the core and the seats that changed), ~166 KB. With every list
// at its bound a chat line writes at most ~7.5 KB and a ready mark ~11 KB, of a state of ~1 MiB.
export const ROOM_STORE_INPUT_BYTES_BUDGET = 512 * 1024

export interface RoomStoreRow {
  part: RoomStorePart
  key: string
  value: string
}

export type RoomStoreWrite =
  | { op: 'delete'; part: RoomStorePart; key: string }
  // The row keeps its position.
  | { op: 'update'; part: RoomStorePart; key: string; value: string }
  // A new row, after every row of its part.
  | { op: 'append'; part: RoomStorePart; key: string; value: string }

interface RoomStorePartIndex {
  // Keys in storage order.
  keys: string[]
  // The stored value of each key, for the parts whose rows can change. Null for the parts whose
  // rows never change (report, event): those are compared by key only.
  values: string[] | null
}

// What storage holds, as this module last read or wrote it. The shell keeps it next to the state.
export type RoomStoreIndex = Record<RoomStorePart, RoomStorePartIndex>

// A report and a logged event are records of the past: the reducer appends them and drops them, and
// never edits one. A chat line is edited once in a while: a moderator's reset of its author's name
// renames the lines of that account in the buffer (room.ts, renameAccount), and that name must still
// be the one a reload of the room reads. So is a gift: the deletion of an account takes it off its
// side of the gift (room.ts, deleteAccount), and a reload must not bring the account back.
const FROZEN: Readonly<Record<RoomStorePart, boolean>> = {
  core: false,
  liveState: false,
  seat: false,
  conn: false,
  chat: false,
  ban: false,
  unban: false,
  reset: false,
  gift: false,
  report: true,
  event: true,
  cmd: false,
}

// The arrays of the state that have rows of their own.
const LIST_FIELDS: ReadonlySet<string> = new Set(['seats', 'connections', 'chat', 'chatBans', 'chatUnbans', 'nameResets', 'gifts', 'reports', 'events', 'cmds'])

interface PartRows {
  keys: string[]
  valueAt(index: number): string
}

function rowsOf<T>(list: readonly T[], keyOf: (entry: T) => string): PartRows {
  return { keys: list.map(keyOf), valueAt: (index) => JSON.stringify(list[index]) }
}

function coreValue(state: RoomState): string {
  const core: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(state)) {
    if (!LIST_FIELDS.has(field)) core[field] = value
  }
  // `live.state` has its own row; the marker tells a load that the row must exist.
  if (state.live) core.live = { ...state.live, state: null }
  return JSON.stringify(core)
}

function partRows(state: RoomState): Record<RoomStorePart, PartRows> {
  const live = state.live
  return {
    core: { keys: [''], valueAt: () => coreValue(state) },
    liveState: { keys: live ? [''] : [], valueAt: () => JSON.stringify(live ? live.state : null) },
    seat: rowsOf(state.seats, (seat) => seat.id),
    conn: rowsOf(state.connections, (connection) => connection.socketId),
    chat: rowsOf(state.chat, (line) => line.id),
    ban: rowsOf(state.chatBans, (ban) => ban.userId),
    unban: rowsOf(state.chatUnbans, (unban) => unban.userId),
    reset: rowsOf(state.nameResets, (reset) => reset.userId),
    gift: rowsOf(state.gifts, (gift) => gift.id),
    report: rowsOf(state.reports, (report) => `${report.reporterUserId}:${report.messageId}`),
    event: rowsOf(state.events, (event) => String(event.seq)),
    cmd: rowsOf(state.cmds, (record) => record.id),
  }
}

export function roomStoreEmptyIndex(): RoomStoreIndex {
  const index = {} as RoomStoreIndex
  for (const part of ROOM_STORE_PARTS) index[part] = { keys: [], values: FROZEN[part] ? null : [] }
  return index
}

function partWrites(part: RoomStorePart, held: RoomStorePartIndex, next: PartRows, writes: RoomStoreWrite[]): RoomStorePartIndex {
  const heldKeys = held.keys
  const nextKeys = next.keys
  if (new Set(nextKeys).size !== nextKeys.length) throw new Error(`mp-room-store: duplicate key in ${part}`)
  // The longest prefix of the next keys that storage already holds in that order.
  const keptAt: number[] = []
  let cursor = 0
  while (keptAt.length < nextKeys.length) {
    const key = nextKeys[keptAt.length]
    let at = cursor
    while (at < heldKeys.length && heldKeys[at] !== key) at += 1
    if (at === heldKeys.length) break
    keptAt.push(at)
    cursor = at + 1
  }
  let kept = 0
  for (let at = 0; at < heldKeys.length; at += 1) {
    if (kept < keptAt.length && keptAt[kept] === at) kept += 1
    else writes.push({ op: 'delete', part, key: heldKeys[at] })
  }
  const values: string[] | null = held.values ? [] : null
  for (let index = 0; index < nextKeys.length; index += 1) {
    if (index < keptAt.length) {
      if (!values || !held.values) continue
      const value = next.valueAt(index)
      if (value !== held.values[keptAt[index]]) writes.push({ op: 'update', part, key: nextKeys[index], value })
      values.push(value)
    } else {
      const value = next.valueAt(index)
      writes.push({ op: 'append', part, key: nextKeys[index], value })
      if (values) values.push(value)
    }
  }
  return { keys: nextKeys, values }
}

// The writes that take storage from what `index` describes to `next`, and the index after them.
// The first write of a room starts from roomStoreEmptyIndex(). Throws only on a state the reducer
// never builds (two rows of a part with one key): the shell then keeps the previous state.
export function roomStoreWrites(index: RoomStoreIndex, next: RoomState): { writes: RoomStoreWrite[]; index: RoomStoreIndex } {
  const rows = partRows(next)
  const writes: RoomStoreWrite[] = []
  const after = {} as RoomStoreIndex
  for (const part of ROOM_STORE_PARTS) after[part] = partWrites(part, index[part], rows[part], writes)
  return { writes, index: after }
}

function isPart(value: unknown): value is RoomStorePart {
  return typeof value === 'string' && (ROOM_STORE_PARTS as readonly string[]).includes(value)
}

// The state the rows hold, with its index. `rows` come in storage order. Null when there is no row
// (the room was never created). Throws on rows this module did not write: an unknown part, no core
// row, a state of another version, a round on the air without its row.
export function roomStoreLoad(rows: Iterable<RoomStoreRow>): { state: RoomState; index: RoomStoreIndex } | null {
  const index = roomStoreEmptyIndex()
  const values = {} as Record<RoomStorePart, string[]>
  for (const part of ROOM_STORE_PARTS) values[part] = []
  let count = 0
  for (const row of rows) {
    if (!isPart(row.part)) throw new Error('mp-room-store: unknown part')
    index[row.part].keys.push(row.key)
    index[row.part].values?.push(row.value)
    values[row.part].push(row.value)
    count += 1
  }
  if (count === 0) return null
  for (const part of ROOM_STORE_PARTS) {
    if (new Set(index[part].keys).size !== index[part].keys.length) throw new Error(`mp-room-store: duplicate key in ${part}`)
  }
  if (values.core.length !== 1 || values.liveState.length > 1) throw new Error('mp-room-store: no single core row')
  const core = JSON.parse(values.core[0]) as Record<string, unknown>
  if (core.v !== 1) throw new Error('mp-room-store: unknown state version')
  const list = (part: RoomStorePart): unknown[] => values[part].map((value) => JSON.parse(value) as unknown)
  const live = core.live as Record<string, unknown> | null
  if ((live == null) !== (values.liveState.length === 0)) throw new Error('mp-room-store: live round and its row do not match')
  if (live) live.state = JSON.parse(values.liveState[0]) as unknown
  const state = {
    ...core,
    // A room stored before gifts existed has no such field.
    giftSync: core.giftSync ?? null,
    seats: list('seat'),
    connections: list('conn'),
    chat: list('chat'),
    chatBans: list('ban'),
    chatUnbans: list('unban'),
    nameResets: list('reset'),
    gifts: list('gift'),
    reports: list('report'),
    events: list('event'),
    cmds: list('cmd'),
  } as unknown as RoomState
  return { state, index }
}
