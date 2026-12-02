import { ROOM_EVENT_LOG_BYTES_MAX, ROOM_EVENT_LOG_MAX, ROOM_STATE_BYTES_BUDGET, type RoomState } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { roomStoreEmptyIndex, roomStoreLoad, roomStoreWrites, type RoomStoreIndex } from '../../../supabase/functions/_shared/mpCore/roomStore.ts'
import { RoomStoreBudgetError, applyRoomStoreWrites, ensureRoomStoreSchema, readRoomStoreRows, type RoomSql, type RoomSqlValue } from './roomStorage.ts'

export interface RoomTransactionalStorage {
  readonly sql: RoomSql
  transactionSync<T>(run: () => T): T
}

const encoder = new TextEncoder()

function utf8(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length
}

// The serialized event log at its bounds (room.ts, `emit`): at most ROOM_EVENT_LOG_MAX events whose
// JSON adds up to at most ROOM_EVENT_LOG_BYTES_MAX bytes, plus the commas and the brackets.
export const ROOM_EVENT_LOG_FULL_BYTES = ROOM_EVENT_LOG_BYTES_MAX + ROOM_EVENT_LOG_MAX + 1
// What an over-budget room may add outside its event log: counters that gain a digit (seq,
// effectSeq, eventBytes), a reconnect on a socket id of another length, and a few commands.
export const ROOM_OVER_BUDGET_SLACK_BYTES = 4 * 1024
// The end of that slack no command may take: whatever players send, a disconnect and a reconnect
// (and a counter that gains a digit) still fit.
export const ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES = 1024
// The most a room may weigh after a step of the game. The budget and a room's ceiling hold what
// players add around the game (chat, reports, seats, sockets); the game itself (the alarm, an
// answer of mp-api, a draft or round command that moved the game) goes on above them, up to here: a
// room that reached its ceiling still starts its draft, plays its rounds and writes its results
// (fail-open: a room that happened is never left short of its ranking). Sized from the largest
// rooms there are, stored above the budget in the lobby and played with the engine's round
// builder (tests/mp-room-runtime.test.ts): the start of the draft adds at most 122,797 B (Copa do
// Brasil, 2 humans and 62 CPUs; 92,036 B in a World Cup of 48) and the whole game, to its results,
// 318,764 B (Copa do Brasil, 64 humans; 271,931 B in a World Cup of 48), under a third of the
// 1 MiB this leaves over the budget. The row (256 KiB) and input (512 KiB) budgets hold for every
// commit, and above this nothing commits.
export const ROOM_STATE_GAME_BYTES_MAX = 2 * 1024 * 1024

// What an input may add to the room, chosen by the shell from the input it built itself, never
// from a field of a client's frame:
//   `game`: a step of the game. Up to ROOM_STATE_GAME_BYTES_MAX, past the budget and the ceiling.
//   `command`: anything else a player sends. The budget; in an over-budget room, the ceiling less
//     ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES.
//   `other`: presence (connect, disconnect) and the rest. The budget, or the whole ceiling.
export type RoomBudgetClass = 'game' | 'command' | 'other'

export interface RoomCommitted {
  // The input changed a stored row of the state.
  changed: boolean
  // UTF-8 bytes of the state when the commit moved the room's ceiling up (a step of the game that
  // did not fit under it), for the shell's log line; null otherwise.
  grewTo: number | null
  // The room had no ceiling before (it was under the budget).
  crossedBudget: boolean
}

// UTF-8 bytes of the state with an empty event log (`{...state, events: []}`), from the bytes of
// the whole state: the log is the only part of an over-budget room that may grow back to its
// bound, so the rest is measured on its own.
export function roomStateOutsideLogBytes(state: RoomState, bytes = utf8(state)): number {
  return bytes - utf8(state.events) + 2
}

// The ceiling of a room opened above the budget, for the part outside its event log: the size
// that part opened with, plus the slack. The log has its own bound in the reducer, so the whole
// state stays under this plus ROOM_EVENT_LOG_FULL_BYTES. A disconnect and a reconnect add events
// and give back what they took elsewhere, so they fit with a short log or a full one; chat and
// other commands cannot take the room the log will need once it fills.
export function roomOverBudgetCeiling(state: RoomState): number {
  return roomStateOutsideLogBytes(state) + ROOM_OVER_BUDGET_SLACK_BYTES
}

function run(sql: RoomSql, query: string, ...bindings: RoomSqlValue[]): void {
  for (const row of sql.exec(query, ...bindings)) void row
}

// The ceiling of an over-budget room (outside its log) is stored, so a new incarnation keeps the
// one the room got when it first opened: computed again at every eviction, it would let the room
// grow by the slack each time.
function ensureCeilingSchema(sql: RoomSql): void {
  run(sql, 'create table if not exists room_ceiling (id integer primary key check (id = 1), bytes integer not null)')
}

function readCeiling(sql: RoomSql): number | null {
  for (const row of sql.exec('select bytes from room_ceiling where id = 1')) return Number(row.bytes)
  return null
}

function writeCeiling(sql: RoomSql, bytes: number | null): void {
  if (bytes == null) run(sql, 'delete from room_ceiling where id = 1')
  else run(sql, 'insert into room_ceiling (id, bytes) values (1, ?) on conflict (id) do update set bytes = excluded.bytes', bytes)
}

// One instance per DO incarnation. State and index describe the same committed rows. Callers
// pass reducer-owned values (the reducer does not mutate its input) and may publish acks/events
// only after commit returns. Never await between reading, reducing and committing an input.
//
// A room stored above ROOM_STATE_BYTES_BUDGET (a deploy lowered the budget, or a reducer change
// grew a list) still opens: refusing to load it would end a live room over a limit of our own.
// The part of it outside the event log gets the ceiling roomOverBudgetCeiling (stored in
// `room_ceiling`, kept by later incarnations), and a command may not use the last
// ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES of it; the log keeps its own bound, so the whole state
// stays under that ceiling plus ROOM_EVENT_LOG_FULL_BYTES (checked too). It keeps playing, players
// leave and come back, and an input that would grow it past that is refused. The ceiling does not
// follow the state down while the room stays above the budget (a disconnect would leave no room
// for the reconnect); it goes back to the budget, and the row away, in the commit that brings the
// state under it. Nothing stored is ever dropped to fit. `openedOverBudget` gives the shell the
// bytes for its error line.
//
// A step of the game (RoomBudgetClass `game`) is not held by the budget or the ceiling, only by
// ROOM_STATE_GAME_BYTES_MAX. When it leaves the part outside the log less than
// ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES short of the ceiling (or takes a room over the budget for
// the first time), the ceiling moves up to that part plus the reserve, in the same transaction:
// players still drop and come back after it, and no other command gets new room from it.
export class RoomPersistence {
  readonly #storage: RoomTransactionalStorage
  #state: RoomState | null
  #index: RoomStoreIndex
  // Over the budget only: the ceiling of the part outside the event log.
  #outsideLogCeiling: number | null = null
  readonly openedOverBudget: number | null = null

  constructor(storage: RoomTransactionalStorage) {
    this.#storage = storage
    const { sql } = storage
    ensureRoomStoreSchema(sql)
    ensureCeilingSchema(sql)
    const loaded = roomStoreLoad(readRoomStoreRows(sql))
    this.#state = loaded?.state ?? null
    this.#index = loaded?.index ?? roomStoreEmptyIndex()
    const stored = readCeiling(sql)
    const bytes = this.#state ? utf8(this.#state) : 0
    if (this.#state && bytes > ROOM_STATE_BYTES_BUDGET) {
      // A stored ceiling below the state (a deploy changed how the state serializes) is raised to
      // the state's own: the room still opens, and does not grow past what it has.
      const outside = roomStateOutsideLogBytes(this.#state, bytes)
      this.#outsideLogCeiling = stored == null ? outside + ROOM_OVER_BUDGET_SLACK_BYTES : Math.max(stored, outside)
      this.openedOverBudget = bytes
    }
    if (this.#outsideLogCeiling !== stored) storage.transactionSync(() => writeCeiling(sql, this.#outsideLogCeiling))
  }

  read(): RoomState | null {
    return this.#state
  }

  // The most UTF-8 bytes the next state may have: the budget, or for a room opened above it (until
  // a commit brings it under the budget) the ceiling outside its log plus the log at its bound.
  get ceiling(): number {
    return this.#outsideLogCeiling == null ? ROOM_STATE_BYTES_BUDGET : this.#outsideLogCeiling + ROOM_EVENT_LOG_FULL_BYTES
  }

  // Over the budget: the most UTF-8 bytes the state outside its event log may have (a command
  // stops ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES below it). Null for a room under the budget.
  get outsideLogCeiling(): number | null {
    return this.#outsideLogCeiling
  }

  // `alsoWrite` runs inside the same transaction, after the state rows (the outbox rows of the
  // input): if it throws, nothing of the input is stored and the cache keeps the previous state.
  // `budget`: what the input may add (RoomBudgetClass).
  commit(next: RoomState, alsoWrite?: () => void, budget: RoomBudgetClass = 'other'): RoomCommitted {
    if (this.#state && this.#state.id !== next.id) throw new Error('mp-room-storage: room identity changed')
    // Serialize for the exact UTF-8 limit, but write only changed rows. The cost of this check
    // is part of the staging budget; exceeding it never replaces the last committed state.
    const bytes = utf8(next)
    const over = bytes > ROOM_STATE_BYTES_BUDGET
    const ceiling = this.#outsideLogCeiling
    const outside = over ? roomStateOutsideLogBytes(next, bytes) : 0
    if (over && budget === 'game') {
      if (bytes > ROOM_STATE_GAME_BYTES_MAX) throw new RoomStoreBudgetError('mp-room-storage: state over its budget', 'state', bytes)
    } else if (over) {
      const limit = ceiling == null ? null : ceiling - (budget === 'command' ? ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES : 0)
      if (limit == null || bytes > this.ceiling || outside > limit) {
        throw new RoomStoreBudgetError('mp-room-storage: state over its budget', 'state', bytes)
      }
    }
    const { index, writes } = roomStoreWrites(this.#index, next)
    // A step of the game that changed the room and left less than the reserve under the ceiling
    // (or none: it went past it, or the room had no ceiling yet): the ceiling goes up to keep it.
    const needed = outside + ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES
    const raised = over && budget === 'game' && writes.length > 0 && (ceiling == null || needed > ceiling) ? needed : null
    // Back under the budget: the room's own ceiling goes in the same transaction as the state.
    const backUnder = ceiling != null && !over
    if (writes.length > 0 || alsoWrite || backUnder) {
      this.#storage.transactionSync(() => {
        if (writes.length > 0) applyRoomStoreWrites(this.#storage.sql, writes)
        alsoWrite?.()
        if (backUnder) writeCeiling(this.#storage.sql, null)
        if (raised != null) writeCeiling(this.#storage.sql, raised)
      })
    }
    this.#state = next
    this.#index = index
    if (backUnder) this.#outsideLogCeiling = null
    if (raised != null) this.#outsideLogCeiling = raised
    return { changed: writes.length > 0, grewTo: raised == null ? null : bytes, crossedBudget: raised != null && ceiling == null }
  }
}
