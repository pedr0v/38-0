// The input path of RoomDO (workers/mp-rooms/src/roomRuntime.ts) over Node's SQLite: nothing goes
// out before its transaction commits, the effects of an input are stored with its state, the outbox
// sends the same effect on every attempt and drops it only with the answer, chat effects and every
// kind but the results have limits, a room stored above its budget still opens, and the game goes
// on past the budget and the ceiling that hold what players add around it.
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { buildMultiplayerLiveRound } from '../src/multiplayerLive'
import { MP_DRAFT_OPS_MAX, parseClientMessage, type MpCmdMessage, type MpDraftOp } from '../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_AUTO_START_RETRY_MS,
  ROOM_DRAFT_SWEEP_MS,
  ROOM_EFFECT_TIMEOUT_MS,
  ROOM_LIVE_TICK_MS,
  ROOM_EVENT_LOG_MAX,
  ROOM_GIFT_SYNC_MIN_MS,
  ROOM_LOBBY_ONLINE_MS,
  ROOM_LOBBY_TIMEOUT_MS,
  ROOM_PENDING_KEEP_MS,
  ROOM_PENDING_ROOM_MAX,
  ROOM_ROUND_READY_TIMEOUT_MS,
  ROOM_ROUND_START_TIMEOUT_MS,
  ROOM_STATE_BYTES_BUDGET,
  reduceRoom,
  roomChatHistory,
  roomDeadline,
  roomGameDeadline,
  type RoomActor,
  type RoomDeps,
  type RoomInput,
  type RoomLog,
  type RoomOutput,
  type RoomState,
} from '../supabase/functions/_shared/mpCore/room.ts'
import { roomStoreEmptyIndex, roomStoreWrites } from '../supabase/functions/_shared/mpCore/roomStore.ts'
import {
  ROOM_OUTBOX_CHAT_MAX,
  ROOM_OUTBOX_EXPIRY_MS,
  ROOM_OUTBOX_RETRY_FAST_WINDOW_MS,
  claimRoomOutbox,
  ensureRoomOutboxSchema,
  readRoomOutbox,
  roomOutboxRetryDelay,
  type RoomOutboxEnvelope,
} from '../workers/mp-rooms/src/roomOutbox.ts'
import {
  ROOM_EVENT_LOG_FULL_BYTES,
  ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES,
  ROOM_OVER_BUDGET_SLACK_BYTES,
  ROOM_STATE_GAME_BYTES_MAX,
  RoomPersistence,
  roomOverBudgetCeiling,
  roomStateOutsideLogBytes,
} from '../workers/mp-rooms/src/roomPersistence.ts'
import {
  ROOM_CEILING_LOG_STEP_BYTES,
  ROOM_DRAIN_BUDGET_MS,
  ROOM_DRAIN_HOLD_MAX_MS,
  ROOM_ACCOUNT_DELETED_VERSION,
  ROOM_EFFECT_CALL_MS,
  ROOM_TICKET_NONCES_LOOSE_MAX,
  ROOM_TICKET_NONCES_PER_USER,
  RoomRuntime,
  roomCmdInput,
  roomDeliveryOf,
  roomGameStep,
  roomInputBudget,
  roomSendTo,
  type RoomApplied,
  type RoomDelivery,
} from '../workers/mp-rooms/src/roomRuntime.ts'
import { SEAT_EFFECT_SQL, STATUS_EFFECT_SQL, applyRoomEffect, parseRoomEffectEnvelope } from '../workers/mp-api/src/roomEffects.ts'
import { RoomStoreBudgetError, applyRoomStoreWrites, ensureRoomStoreSchema, type RoomSql, type RoomSqlValue } from '../workers/mp-rooms/src/roomStorage.ts'
import { COPA_DO_BRASIL, FullRoom, WORLD_CUP_2026, type FullRoomKind, type LegacyRoundBuilder } from './mpRoomFull'
import { CONFIRM, ROOM_ID, Room, T0, U, actor, confirmAll, fakeRound, lobbyOfThree, type Who } from './mpRoomHarness'

const FAKE_BROADCAST_MS = 90 * ROOM_LIVE_TICK_MS.fast + 1300
const MINUTE = 60_000
const HOUR = 60 * MINUTE

function openStorage() {
  const db = new DatabaseSync(':memory:')
  const statements: string[] = []
  const sql: RoomSql = {
    exec(query: string, ...bindings: RoomSqlValue[]) {
      statements.push(query.trim().split(/\s+/)[0])
      return db.prepare(query).all(...bindings) as Record<string, unknown>[]
    },
  }
  const storage = {
    sql,
    transactionSync<T>(run: () => T): T {
      db.exec('begin')
      try {
        const result = run()
        db.exec('commit')
        return result
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
  }
  return { db, storage, statements }
}

// A room driven by the reducer harness up to some point, then handed to the runtime as RoomDO
// would find it in storage.
function runtimeOf(room: Room) {
  const { db, storage, statements } = openStorage()
  new RoomPersistence(storage).commit(room.state)
  const logs: RoomLog[] = []
  const open = () => new RoomRuntime(storage, room.h.deps, (entry) => logs.push(entry))
  return { db, storage, statements, logs, runtime: open(), open }
}

function cmd(who: Who, id: string, op: string, args: Record<string, unknown>): RoomInput {
  return { type: 'cmd', actor: actor(who), id, op, args } as RoomInput
}

function liveLastRound(): Room {
  const room = lobbyOfThree()
  room.h.rounds = 1
  confirmAll(room, ['creator', 'ana', 'bia'])
  room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
  room.at(ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS).alarm()
  expect(room.state.status).toBe('live')
  return room
}

const END = T0 + ROOM_ROUND_START_TIMEOUT_MS + FAKE_BROADCAST_MS

function recorder(answer: (envelope: RoomOutboxEnvelope) => RoomDelivery) {
  const sent: RoomOutboxEnvelope[] = []
  const send = async (envelope: RoomOutboxEnvelope) => {
    sent.push(structuredClone(envelope))
    return answer(envelope)
  }
  return { sent, send }
}

const down = (): RoomDelivery => ({ status: 'retry', error: 'sink-unavailable' })

describe('room runtime: commit before anything goes out', () => {
  it('stores the state and the effects of an input in one transaction, then returns events and acks', () => {
    const room = new Room(4)
    room.connect('ana')
    const { runtime, open } = runtimeOf(room)
    const out = runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', 'join_seat', {}), T0 + 1000)
    expect(out).toMatchObject({ committed: true, error: null })
    expect(out.acks).toEqual([expect.objectContaining({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', ok: true })])
    expect(out.events.map((event) => event.event)).toContain('player')
    const reopened = open()
    expect(reopened.state()).toEqual(runtime.state())
    expect(reopened.outbox().map((row) => [row.kind, row.attempts])).toEqual([['seat_claimed', 0]])
    expect(reopened.outbox()[0]).toMatchObject({ seq: reopened.state()!.effectSeq, coalesceKey: `seat:${U.ana}` })
  })

  it('returns nothing and keeps state and outbox when the outbox write fails late in the transaction', () => {
    const room = liveLastRound()
    const { db, runtime, open } = runtimeOf(room)
    const before = runtime.state()
    db.exec(`create trigger reject_results before insert on room_outbox when new.kind = 'room_results'
             begin select raise(abort, 'fixture rejected results row'); end`)
    expect(() => runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009', 'ready', { round: 1 }), END)).toThrow('fixture rejected results row')
    expect(runtime.state()).toEqual(before)
    expect(open().state()).toEqual(before)
    expect(open().outbox()).toEqual([])
    db.exec('drop trigger reject_results')
    // The same command id goes through once the write works: nothing was cached under it.
    const out = runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009', 'ready', { round: 1 }), END)
    expect(out.committed).toBe(true)
    const reopened = open()
    expect(reopened.state()).toMatchObject({ status: 'finished', finishReason: 'complete' })
    expect(reopened.outbox().map((row) => row.kind)).toEqual(['room_results', 'room_status'])
    expect(reopened.outbox().find((row) => row.kind === 'room_results')!.expiresAt).toBeNull()
  })

  it('refuses a command over the state budget with an uncached ack and writes nothing', () => {
    const room = lobbyOfThree()
    const { storage, statements, logs, open } = runtimeOf(room)
    const full = atBudget(room.state)
    commitInSteps(new RoomPersistence(storage), full)
    const runtime = open()
    statements.length = 0
    const out = runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000021', 'chat_send', { clientMessageId: 'msg-full-01', body: 'oi' }), T0 + 1000)
    expect(out).toEqual({ committed: false, error: 'room-storage-full', events: [], acks: [{ socketId: 'socket-ana', id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000021', ok: false, error: 'room-storage-full' }] })
    expect(statements.filter((statement) => statement !== 'select')).toEqual([])
    expect(open().state()).toEqual(full)
    expect(logs).toContainEqual({ level: 'error', message: 'room-input-refused', data: expect.objectContaining({ input: 'cmd', op: 'chat_send', error: 'room-storage-full', part: 'state' }) })
  })
})

// Each row fits; only the aggregate reaches the ceiling (4-byte characters: bytes, not UTF-16 units).
// One input may write 512 KiB: store the large unbans a few at a time.
function commitInSteps(persistence: RoomPersistence, state: RoomState): void {
  for (const size of [2, 4, 5]) persistence.commit({ ...state, chatUnbans: state.chatUnbans.slice(0, size) })
}

function atBudget(state: RoomState, extra = 0): RoomState {
  const chatUnbans = Array.from({ length: 5 }, (_, index) => ({ userId: `${index}${'😀'.repeat(50_000)}`, at: 0 }))
  const next = { ...state, chatUnbans }
  chatUnbans[0].userId += 'x'.repeat(ROOM_STATE_BYTES_BUDGET + extra - new TextEncoder().encode(JSON.stringify(next)).length)
  return next
}

// A room grown by steps of the game to exactly ROOM_STATE_GAME_BYTES_MAX: ~200 KB rows, each within
// the row and input budgets, the last one padded to the byte.
function atGameCap(persistence: RoomPersistence, start: RoomState): RoomState {
  let state = start
  for (let index = 0; ; index += 1) {
    const next = { ...state, chatUnbans: [...state.chatUnbans, { userId: `p${index}${'😀'.repeat(50_000)}`, at: 0 }] }
    if (bytesOf(next) >= ROOM_STATE_GAME_BYTES_MAX) {
      const last = { userId: `p${index}`, at: 0 }
      const padded = { ...state, chatUnbans: [...state.chatUnbans, last] }
      last.userId += 'x'.repeat(ROOM_STATE_GAME_BYTES_MAX - bytesOf(padded))
      persistence.commit(padded, undefined, 'game')
      expect(bytesOf(padded)).toBe(ROOM_STATE_GAME_BYTES_MAX)
      return padded
    }
    persistence.commit(next, undefined, 'game')
    state = next
  }
}

// As a deploy with a larger budget (or a smaller list bound) would have left it: row by row.
function storedOverBudget(room: Room | { state: RoomState; deps: RoomDeps }, extra: number, over = atBudget(room.state, extra)) {
  const { db, storage, statements } = openStorage()
  const logs: RoomLog[] = []
  const deps = 'h' in room ? room.h.deps : room.deps
  ensureRoomStoreSchema(storage.sql)
  for (const write of roomStoreWrites(roomStoreEmptyIndex(), over).writes) applyRoomStoreWrites(storage.sql, [write])
  const open = () => new RoomRuntime(storage, deps, (entry) => logs.push(entry))
  const storedCeiling = () => (db.prepare('select bytes from room_ceiling').all() as { bytes: number }[]).map((row) => row.bytes)
  // The statements that write, since the last call.
  const writes = () => statements.splice(0).filter((statement) => statement !== 'select')
  return { db, storage, logs, over, open, storedCeiling, writes }
}

// A room stored above the budget that an earlier incarnation opened at exactly this size: its
// ceiling is its own size, and no command fits.
function storedAtCeiling(room: Room) {
  const stored = storedOverBudget(room, 4096)
  new RoomPersistence(stored.storage)
  stored.db.exec(`update room_ceiling set bytes = ${outsideLog(stored.over)}`)
  return stored
}

const bytesOf = (state: unknown) => new TextEncoder().encode(JSON.stringify(state)).length
const outsideLog = (state: RoomState | null) => bytesOf({ ...state!, events: [] })
const biaLeaves: RoomInput = { type: 'disconnect', socketId: 'socket-bia' }
const biaComesBack: RoomInput = { type: 'connect', actor: actor('bia') }
const online = (runtime: RoomRuntime) => runtime.state()!.connections.some((entry) => entry.socketId === 'socket-bia')

// Bia drops and comes back `inputs` times, the instance reopening (an eviction) every `reopenEvery`
// inputs. Every input must commit, the part of the room outside its log never passes the ceiling
// it got when it first opened (nor the whole room that plus the log at its bound), and every
// incarnation keeps that ceiling.
function dropAndComeBack(stored: ReturnType<typeof storedOverBudget>, ceiling: number, inputs: number, reopenEvery: number, from = T0 + 1000) {
  let runtime = stored.open()
  const refused: string[] = []
  for (let index = 0; index < inputs; index += 1) {
    if (index > 0 && index % reopenEvery === 0) {
      runtime = stored.open()
      expect(new RoomPersistence(stored.storage).outsideLogCeiling).toBe(ceiling)
    }
    const leaving = index % 2 === 0
    const out = runtime.input(leaving ? biaLeaves : biaComesBack, from + index)
    if (!out.committed) refused.push(`${index}:${out.error}`)
    expect(online(runtime)).toBe(!leaving)
    expect(outsideLog(runtime.state())).toBeLessThanOrEqual(ceiling)
    expect(bytesOf(runtime.state())).toBeLessThanOrEqual(ceiling + ROOM_EVENT_LOG_FULL_BYTES)
  }
  expect(refused).toEqual([])
  expect(stored.storedCeiling()).toEqual([ceiling])
  // Nothing stored was dropped to fit.
  expect(runtime.state()!.chatUnbans).toEqual(stored.over.chatUnbans)
  return runtime
}

const chatId = (index: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(500_000 + index).padStart(12, '0')}`

describe('room runtime: a room stored above the budget', () => {
  it('opens, logs its size and ceiling, and stores that ceiling for the next incarnations', () => {
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    const runtime = stored.open()
    const bytes = ROOM_STATE_BYTES_BUDGET + 4096
    const ceiling = roomOverBudgetCeiling(stored.over)
    // The size it opened with outside its log, and the slack; the log keeps its own bound.
    expect(roomStateOutsideLogBytes(stored.over)).toBe(outsideLog(stored.over))
    expect(ceiling).toBe(outsideLog(stored.over) + ROOM_OVER_BUDGET_SLACK_BYTES)
    expect(runtime.state()).toEqual(stored.over)
    expect(stored.logs).toContainEqual({
      level: 'error',
      message: 'room-opened-over-budget',
      data: { bytes, budget: ROOM_STATE_BYTES_BUDGET, ceiling: ceiling + ROOM_EVENT_LOG_FULL_BYTES, outsideLogCeiling: ceiling },
    })
    expect(stored.storedCeiling()).toEqual([ceiling])
    expect(runtime.input({ type: 'alarm' }, T0 + 1000).committed).toBe(true)
    // A later incarnation keeps the stored ceiling; one below the state (a deploy changed how it
    // serializes) is raised to the state's size, never past it.
    stored.db.exec(`update room_ceiling set bytes = ${ceiling - 100}`)
    expect(new RoomPersistence(stored.storage).outsideLogCeiling).toBe(ceiling - 100)
    stored.db.exec('update room_ceiling set bytes = 1')
    expect(new RoomPersistence(stored.storage).outsideLogCeiling).toBe(outsideLog(runtime.state()))
    expect(stored.storedCeiling()).toEqual([outsideLog(runtime.state())])
  })

  it('refuses an input that would grow it past its ceiling, writes nothing and drops nothing', () => {
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    // An earlier incarnation opened it at exactly this size: no room left to grow.
    new RoomPersistence(stored.storage)
    stored.db.exec(`update room_ceiling set bytes = ${outsideLog(stored.over)}`)
    const runtime = stored.open()
    const out = runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000031', 'chat_send', { clientMessageId: 'msg-over-01', body: 'oi' }), T0 + 2000)
    expect(out).toEqual({ committed: false, error: 'room-storage-full', events: [], acks: [{ socketId: 'socket-ana', id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000031', ok: false, error: 'room-storage-full' }] })
    expect(stored.open().state()).toEqual(stored.over)
    expect(stored.storedCeiling()).toEqual([outsideLog(stored.over)])
    // The whole state stays under the ceiling plus the log at its bound: a log past its bound is
    // refused, even with nothing else grown.
    const persistence = new RoomPersistence(stored.storage)
    const [first] = stored.over.events
    const longLog: RoomState = { ...stored.over, events: [{ ...first, data: { ...first.data, pad: 'x'.repeat(ROOM_EVENT_LOG_FULL_BYTES) } }] }
    expect(outsideLog(longLog)).toBe(outsideLog(stored.over))
    expect(() => persistence.commit(longLog)).toThrow('mp-room-storage: state over its budget')
    expect(stored.open().state()).toEqual(stored.over)
  })

  it('keeps the end of the slack for presence: a command cannot take it, a reconnect can', () => {
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    new RoomPersistence(stored.storage)
    // Less room left than the reserve: commands stop, Bia still drops and comes back.
    const ceiling = outsideLog(stored.over) + ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES - 1
    stored.db.exec(`update room_ceiling set bytes = ${ceiling}`)
    const runtime = stored.open()
    const out = runtime.input(cmd('ana', chatId(0), 'chat_send', { clientMessageId: 'msg-reserve-01', body: 'oi' }), T0 + 2000)
    expect(out).toMatchObject({ committed: false, error: 'room-storage-full', events: [] })
    expect(outsideLog(runtime.state())).toBe(outsideLog(stored.over))
    dropAndComeBack(stored, ceiling, 40, 9, T0 + 3000)
  })

  it('takes a player back after a disconnect with a full event log, across incarnations', () => {
    const room = lobbyOfThree()
    // Bia's own drops and returns fill the log first (one presence event each).
    while (room.state.events.length < ROOM_EVENT_LOG_MAX) {
      room.disconnect('bia')
      room.connect('bia')
    }
    const stored = storedOverBudget(room, 50_000)
    const ceiling = roomOverBudgetCeiling(stored.over)
    dropAndComeBack(stored, ceiling, 60, 7)
  })

  it('takes a player back after a disconnect with a short event log, until the log is full and after', () => {
    const room = lobbyOfThree()
    expect(room.state.events.length).toBeLessThan(10)
    const stored = storedOverBudget(room, 4096)
    const ceiling = roomOverBudgetCeiling(stored.over)
    // The first disconnect grows the room (its event goes into a log with room to spare); the
    // instance reopens between it and the reconnect.
    const runtime = dropAndComeBack(stored, ceiling, ROOM_EVENT_LOG_MAX + 60, 101)
    expect(runtime.state()!.events).toHaveLength(ROOM_EVENT_LOG_MAX)
    // The part outside the log grew by no more than the slack.
    expect(outsideLog(runtime.state()) - outsideLog(stored.over)).toBeLessThanOrEqual(ROOM_OVER_BUDGET_SLACK_BYTES)
    const reopened = stored.open()
    expect(reopened.input(biaLeaves, T0 + 5000).committed).toBe(true)
    expect(stored.open().input(biaComesBack, T0 + 5001).committed).toBe(true)
  })

  it('takes a player back after chat used what it could, while the log fills and after', () => {
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    expect(bytesOf(stored.over.events)).toBeLessThan(ROOM_EVENT_LOG_FULL_BYTES / 10)
    const ceiling = roomOverBudgetCeiling(stored.over)
    let runtime = stored.open()
    // Chat (three seats, each within its rate, all of it before the lobby starts on its own) until
    // the room refuses it; the instance reopens along the way. The log had room for ~127 KiB more:
    // chat cannot take it.
    const body = 'a'.repeat(200)
    let accepted = 0
    let refusal: unknown = null
    let at = T0
    for (let index = 0; index < 100 && refusal == null; index += 1) {
      at += 1700
      if (index % 3 === 2) runtime = stored.open()
      const who = (['ana', 'bia', 'creator'] as const)[index % 3]
      const before = runtime.state()
      const out = runtime.input(cmd(who, chatId(index), 'chat_send', { clientMessageId: `msg-chat-${index}`, body }), at)
      if (out.committed) {
        expect(out.acks).toEqual([expect.objectContaining({ ok: true })])
        accepted += 1
      } else {
        refusal = out
        expect(runtime.state()).toEqual(before)
      }
    }
    expect(accepted).toBeGreaterThan(0)
    expect(refusal).toEqual({ committed: false, error: 'room-storage-full', events: [], acks: [expect.objectContaining({ ok: false, error: 'room-storage-full' })] })
    // Chat stopped before the reserve of presence.
    expect(outsideLog(runtime.state())).toBeLessThanOrEqual(ceiling - ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES)
    expect(runtime.state()!.chat).toHaveLength(accepted)
    // Then Bia drops and comes back until the log is full, and on: every reconnect commits.
    const last = dropAndComeBack(stored, ceiling, 2 * ROOM_EVENT_LOG_MAX + 60, 101, at + 1000)
    expect(last.state()!.events).toHaveLength(ROOM_EVENT_LOG_MAX)
    expect(bytesOf(last.state()!.events)).toBeGreaterThan(bytesOf(stored.over.events))
    expect(last.state()!.chat).toHaveLength(accepted)
    expect(outsideLog(last.state()) - outsideLog(stored.over)).toBeLessThanOrEqual(ROOM_OVER_BUDGET_SLACK_BYTES)
  })

  it('goes back to the budget, and drops its stored ceiling, once the state is under it', () => {
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    const persistence = new RoomPersistence(stored.storage)
    expect(persistence.outsideLogCeiling).toBe(roomOverBudgetCeiling(stored.over))
    expect(persistence.ceiling).toBe(roomOverBudgetCeiling(stored.over) + ROOM_EVENT_LOG_FULL_BYTES)
    const smaller = { ...stored.over, chatUnbans: stored.over.chatUnbans.slice(1) }
    persistence.commit(smaller)
    expect(persistence.ceiling).toBe(ROOM_STATE_BYTES_BUDGET)
    expect(persistence.outsideLogCeiling).toBeNull()
    expect(stored.storedCeiling()).toEqual([])
    expect(() => persistence.commit(stored.over)).toThrow('mp-room-storage: state over its budget')
    const reopened = new RoomPersistence(stored.storage)
    expect(reopened.ceiling).toBe(ROOM_STATE_BYTES_BUDGET)
    expect(reopened.outsideLogCeiling).toBeNull()
    expect(reopened.openedOverBudget).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------
// The game past the budget and the ceiling
// ---------------------------------------------------------------------------------------------

// Bia drops and comes back `times` times: every one of them commits.
function comesBack(runtime: RoomRuntime, at: number, times = 3): void {
  for (let index = 0; index < times; index += 1) {
    expect(runtime.input(biaLeaves, at + 2 * index)).toMatchObject({ committed: true, error: null })
    expect(online(runtime)).toBe(false)
    expect(runtime.input(biaComesBack, at + 2 * index + 1)).toMatchObject({ committed: true, error: null })
    expect(online(runtime)).toBe(true)
  }
}

// Chat from the three seats, each within its rate and all of it before the lobby starts on its
// own, until the room refuses a line. Returns the time of the last line.
function chatUntilRefused(stored: ReturnType<typeof storedOverBudget>, runtime: RoomRuntime): number {
  let at = T0
  for (let index = 0; index < 100; index += 1) {
    at += 1700
    const who = (['ana', 'bia', 'creator'] as const)[index % 3]
    const out = runtime.input(cmd(who, chatId(index), 'chat_send', { clientMessageId: `msg-chat-${index}`, body: 'a'.repeat(200) }), at)
    if (!out.committed) {
      expect(out).toMatchObject({ error: 'room-storage-full', events: [] })
      expect(index).toBeGreaterThan(0)
      return at
    }
  }
  throw new Error('chat was never refused')
}

const gameId = (index: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(700_000 + index).padStart(12, '0')}`

describe('room runtime: the game goes on past the budget and the ceiling', () => {
  it('starts the draft after chat took what it could, and plays to the results; every reconnect passes', async () => {
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    let runtime = stored.open()
    const chatted = chatUntilRefused(stored, runtime)
    const opened = roomOverBudgetCeiling(stored.over)
    expect(runtime.state()).toMatchObject({ status: 'lobby' })
    expect(chatted).toBeLessThan(T0 + ROOM_LOBBY_TIMEOUT_MS)
    comesBack(runtime, chatted + 100)

    // The lobby's time passes and the alarm has not run yet: Bia drops at that moment. The start
    // of the draft does not fit in what chat left, and it is not her input's to fit: the step of
    // the game commits first, past the ceiling, then her disconnect.
    let now = runtime.state()!.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS
    const lobby = runtime.state()!
    const dropped = runtime.input(biaLeaves, now)
    expect(dropped).toMatchObject({ committed: true, error: null })
    expect(runtime.state()).toMatchObject({ status: 'drafting', startedAt: now })
    expect(online(runtime)).toBe(false)
    expect(dropped.events.map((event) => event.event)).toEqual(expect.arrayContaining(['room', 'presence']))
    expect(outsideLog(runtime.state())).toBeGreaterThan(opened)
    expect(stored.logs).toContainEqual({ level: 'warn', message: 'room-time-step-first', data: { input: 'disconnect', op: null } })
    expect(stored.logs).toContainEqual({ level: 'warn', message: 'room-grew-past-ceiling', data: expect.objectContaining({ input: 'alarm', budget: ROOM_STATE_BYTES_BUDGET }) })
    expect(stored.logs.filter((entry) => entry.message === 'room-input-refused' && entry.data?.input !== 'cmd')).toEqual([])
    // What the alarm alone would have left, then the disconnect: the same room.
    const alarmFirst = reduceRoom(reduceRoom(lobby, { type: 'alarm' }, now, room.h.deps).state, biaLeaves, now, room.h.deps).state
    expect(runtime.state()!.seats.map((seat) => [seat.slot, seat.draftStatus, seat.isCpu])).toEqual(alarmFirst.seats.map((seat) => [seat.slot, seat.draftStatus, seat.isCpu]))
    // The new ceiling is stored with the step, and the next incarnation keeps it.
    const raised = new RoomPersistence(stored.storage).outsideLogCeiling!
    expect(stored.storedCeiling()).toEqual([raised])
    expect(raised).toBeGreaterThan(opened)
    runtime = stored.open()
    expect(runtime.input(biaComesBack, now + 1)).toMatchObject({ committed: true })
    comesBack(runtime, now + 10)
    // Chat got nothing from the game's step.
    const chat = (index: number, at: number) => runtime.input(cmd('ana', chatId(900 + index), 'chat_send', { clientMessageId: `msg-late-${index}`, body: 'a'.repeat(200) }), at)
    expect(chat(0, now + 100)).toMatchObject({ committed: false, error: 'room-storage-full' })

    // The draft: a trace in two parts and a confirm per seat, each one a step of the game.
    const trace: MpDraftOp[] = Array.from({ length: 22 }, (_, index) => (index % 2 === 0 ? ['p', index, index % 11] : ['s', 10, index]))
    let sent = 0
    for (const who of ['creator', 'ana', 'bia'] as const) {
      now += 1000
      for (const fromIndex of [0, 11]) {
        const out = runtime.input(cmd(who, gameId(sent += 1), 'draft_ops', { fromIndex, ops: trace.slice(fromIndex, fromIndex + 11) }), now)
        expect(out).toMatchObject({ committed: true, acks: [{ ok: true, result: { opsCount: fromIndex + 11 } }] })
      }
      if (who === 'ana') runtime = stored.open()
      expect(runtime.input(cmd(who, gameId(sent += 1), 'confirm_draft', CONFIRM), now)).toMatchObject({ committed: true, acks: [{ ok: true }] })
      comesBack(runtime, now + 10)
    }
    expect(runtime.state()).toMatchObject({ status: 'ready' })
    expect(runtime.state()!.seats.filter((seat) => !seat.isCpu).map((seat) => seat.draftStatus)).toEqual(['confirmed', 'confirmed', 'confirmed'])
    expect(chat(1, now + 100)).toMatchObject({ committed: false, error: 'room-storage-full' })

    // The rounds, on the room's own timers and the players' ready, to the end.
    for (let guard = 0; runtime.state()!.status !== 'finished'; guard += 1) {
      expect(guard).toBeLessThan(20)
      const state = runtime.state()!
      if (guard % 2 === 1) runtime = stored.open()
      if (state.status === 'ready') {
        now = state.roundReadyAt! + ROOM_ROUND_START_TIMEOUT_MS
        expect(runtime.input({ type: 'alarm' }, now)).toMatchObject({ committed: true })
        expect(runtime.state()!.status).toBe('live')
      } else {
        now = state.live!.startedAt + state.live!.durationMs
        for (const who of ['creator', 'ana', 'bia'] as const) {
          if (runtime.state()!.status !== 'live' || runtime.state()!.currentRound !== state.currentRound) break
          expect(runtime.input(cmd(who, gameId(sent += 1), 'ready', { round: state.currentRound }), now)).toMatchObject({ committed: true, acks: [{ ok: true }] })
        }
      }
      comesBack(runtime, now + 10)
      expect(bytesOf(runtime.state())).toBeLessThan(ROOM_STATE_GAME_BYTES_MAX)
    }
    expect(runtime.state()).toMatchObject({ status: 'finished', finishReason: 'complete', currentRound: 2 })
    // The results wait in the outbox, and mp-api's answer applies.
    expect(runtime.outbox().map((row) => row.kind)).toContain('room_results')
    const points = Object.fromEntries(runtime.state()!.seats.filter((seat) => !seat.isCpu).map((seat, index) => [seat.id, 10 + index]))
    runtime = stored.open()
    const applied = await runtime.deliver(async (envelope) => (envelope.kind === 'room_results' ? { status: 'answered', ok: true, result: { rankingPointsByPlayerId: points } } : down()), () => now + 1000)
    expect(applied.filter((entry) => !entry.committed && entry.error != null)).toEqual([])
    expect(stored.open().state()!.results).toMatchObject({ points })
    // Nothing stored was dropped to fit, and what the lobby's chat had kept is all the chat there is.
    expect(runtime.state()!.chatUnbans).toEqual(stored.over.chatUnbans)
    expect(runtime.state()!.chat).toEqual(lobby.chat)
    expect(stored.logs.filter((entry) => entry.message === 'room-input-refused').map((entry) => entry.data?.op)).toEqual(['chat_send', 'chat_send', 'chat_send'])
  })

  it('commits the time step before a command too, and keeps every reconnect passing across incarnations', () => {
    // The pace of the review's probe: chat every 6 s, the last lines after the lobby's 5 minutes.
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    let runtime = stored.open()
    let at = T0
    const late: RoomApplied[] = []
    for (let index = 0; index < 60; index += 1) {
      at += 6000
      const before = runtime.state()!.status
      const out = runtime.input(cmd((['ana', 'bia', 'creator'] as const)[index % 3], chatId(index), 'chat_send', { clientMessageId: `msg-slow-${index}`, body: 'a'.repeat(200) }), at)
      if (before === 'lobby' && runtime.state()!.status === 'drafting') late.push(out)
    }
    expect(at).toBeGreaterThan(T0 + ROOM_LOBBY_TIMEOUT_MS)
    // The first line after the lobby's time: the draft starts, its events go out, and the line
    // itself is still refused (chat has no room), with its error ack.
    expect(late).toHaveLength(1)
    expect(late[0]).toMatchObject({ committed: false, error: 'room-storage-full', acks: [{ ok: false, error: 'room-storage-full' }] })
    expect(late[0].events.map((event) => event.event)).toContain('room')
    expect(late[0].events.every((event) => event.event !== 'chat')).toBe(true)
    expect(stored.logs.filter((entry) => entry.message === 'room-time-step-first')).toEqual([{ level: 'warn', message: 'room-time-step-first', data: { input: 'cmd', op: 'chat_send' } }])
    const chat = runtime.state()!.chat
    const refused: string[] = []
    for (let index = 0; index < 2 * ROOM_EVENT_LOG_MAX + 60; index += 1) {
      if (index > 0 && index % 101 === 0) runtime = stored.open()
      const out = runtime.input(index % 2 === 0 ? biaLeaves : biaComesBack, at + 1000 + index)
      if (!out.committed) refused.push(`${index}:${out.error}`)
      expect(online(runtime)).toBe(index % 2 === 1)
    }
    expect(refused).toEqual([])
    expect(runtime.state()).toMatchObject({ status: 'drafting', chat })
    expect(runtime.state()!.events).toHaveLength(ROOM_EVENT_LOG_MAX)
    // No one confirms: the draft's time sweeps the seats on the alarm, and the room still ends.
    const swept = runtime.input({ type: 'alarm' }, runtime.state()!.startedAt! + ROOM_DRAFT_SWEEP_MS)
    expect(swept.committed).toBe(true)
    expect(runtime.state()).toMatchObject({ status: 'finished', finishReason: 'abandoned' })
  })

  it('takes a room at the budget over it on a step of the game, with a ceiling for what players add', () => {
    const room = lobbyOfThree()
    const { storage, logs, open } = runtimeOf(room)
    const full = atBudget(room.state)
    commitInSteps(new RoomPersistence(storage), full)
    let runtime = open()
    expect(new RoomPersistence(storage).outsideLogCeiling).toBeNull()
    const start = full.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS
    expect(runtime.input({ type: 'alarm' }, start)).toMatchObject({ committed: true, error: null })
    const drafting = runtime.state()!
    expect(drafting.status).toBe('drafting')
    const bytes = bytesOf(drafting)
    expect(bytes).toBeGreaterThan(ROOM_STATE_BYTES_BUDGET)
    // The incident is logged once as an error; the ceiling keeps the reserve of presence over the
    // state the step left, and goes into storage with it.
    const ceiling = outsideLog(drafting) + ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES
    expect(logs).toContainEqual({ level: 'error', message: 'room-grew-past-ceiling', data: { input: 'alarm', bytes, budget: ROOM_STATE_BYTES_BUDGET, ceiling: ceiling + ROOM_EVENT_LOG_FULL_BYTES, outsideLogCeiling: ceiling } })
    const reopened = new RoomPersistence(storage)
    expect(reopened.read()).toEqual(drafting)
    expect(reopened.outsideLogCeiling).toBe(ceiling)
    expect(reopened.openedOverBudget).toBe(bytes)
    runtime = open()
    // Chat has no room, a player drops and comes back, and a command of the draft goes on.
    expect(runtime.input(cmd('ana', chatId(1), 'chat_send', { clientMessageId: 'msg-cross-01', body: 'oi' }), start + 1000)).toMatchObject({ committed: false, error: 'room-storage-full' })
    comesBack(runtime, start + 2000, 20)
    expect(runtime.input(cmd('ana', gameId(1), 'confirm_draft', CONFIRM), start + 3000)).toMatchObject({ committed: true, acks: [{ ok: true }] })
    expect(logs.filter((entry) => entry.message === 'room-grew-past-ceiling').map((entry) => entry.level)).toEqual(['error', 'warn'])
    // A step that changes nothing never moves the ceiling.
    const before = new RoomPersistence(storage).outsideLogCeiling
    expect(runtime.input({ type: 'alarm' }, start + 3001).committed).toBe(true)
    expect(new RoomPersistence(storage).outsideLogCeiling).toBe(before)
  })

  it('keeps the commands that are not steps of the game at the ceiling, a refused draft or round command too', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    const stored = storedOverBudget(room, 4096)
    // An earlier incarnation opened it at exactly this size: no room left to grow.
    new RoomPersistence(stored.storage)
    stored.db.exec(`update room_ceiling set bytes = ${outsideLog(stored.over)}`)
    const runtime = stored.open()
    const at = T0 + 2000
    const refusedOps: [Who, string, Record<string, unknown>][] = [
      ['ana', 'chat_send', { clientMessageId: 'msg-held-01', body: 'oi' }],
      ['ana', 'presence', { idle: true }],
      ['ana', 'set_speed', { speed: 'fast' }],
      ['carla', 'join_seat', {}],
      // Commands of the game the room refuses (not seated; a seat of another account): they only
      // add a command record, and get no room for it.
      ['carla', 'confirm_draft', CONFIRM],
      ['carla', 'ready', { round: 1 }],
      ['carla', 'draft_ops', { fromIndex: 0, ops: [['p', 1, 0]] }],
    ]
    for (const [index, [who, op, args]] of refusedOps.entries()) {
      const out = runtime.input(cmd(who, gameId(100 + index), op, args), at + index)
      expect([op, out.committed, out.error]).toEqual([op, false, 'room-storage-full'])
      expect(out.acks).toEqual([expect.objectContaining({ ok: false, error: 'room-storage-full' })])
    }
    expect(runtime.state()).toEqual(stored.over)
    expect(stored.storedCeiling()).toEqual([outsideLog(stored.over)])
    // A step of the game that changes nothing commits and leaves the ceiling where it was, with
    // nothing of the reserve left under it.
    expect(runtime.input({ type: 'alarm' }, at + 50)).toEqual({ committed: true, error: null, events: [], acks: [] })
    expect(stored.storedCeiling()).toEqual([outsideLog(stored.over)])
    expect(stored.logs.filter((entry) => entry.message === 'room-grew-past-ceiling')).toEqual([])
    // The same room takes the draft's own commands.
    expect(runtime.input(cmd('ana', gameId(200), 'draft_ops', { fromIndex: 0, ops: [['p', 1, 0]] }), at + 100)).toMatchObject({ committed: true, acks: [{ ok: true, result: { opsCount: 1 } }] })
    expect(runtime.input(cmd('ana', gameId(201), 'confirm_draft', CONFIRM), at + 101)).toMatchObject({ committed: true, acks: [{ ok: true }] })
    expect(stored.storedCeiling()).toEqual([outsideLog(runtime.state()) + ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES])
  })

  it('answers 1100 ready commands for a round that is not on without storing them: the room and its ceiling stay', () => {
    // The probe of the review of 3c32eb9e: chat until the room refuses it, then one seated player
    // sends a ready the room accepts and that changes nothing, again and again, in the lobby.
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    let runtime = stored.open()
    let at = chatUntilRefused(stored, runtime)
    const ceiling = roomOverBudgetCeiling(stored.over)
    let kept = 0
    let peak = 0
    for (let index = 0; index < 1100; index += 1) {
      at += 100
      if (index > 0 && index % 101 === 0) runtime = stored.open()
      const before = runtime.state()
      const id = gameId(1000 + index)
      stored.writes()
      const out = runtime.input(cmd('ana', id, 'ready', { round: 99 }), at)
      // The answer of the reducer, whether the record of the command fit or not.
      expect([index, out.error, out.acks]).toEqual([index, null, [{ socketId: 'socket-ana', id, ok: true, result: {} }]])
      if (out.committed) {
        kept += 1
      } else {
        expect([index, out.events, stored.writes()]).toEqual([index, [], []])
        expect(runtime.state()).toEqual(before)
      }
      peak = Math.max(peak, outsideLog(runtime.state()))
    }
    expect(at).toBeLessThan(T0 + ROOM_LOBBY_TIMEOUT_MS)
    expect(runtime.state()).toMatchObject({ status: 'lobby' })
    // A few records fit in what chat left under the commands' own limit, as any command would;
    // the other thousand left nothing.
    expect(kept).toBeLessThan(20)
    expect(peak).toBeLessThanOrEqual(ceiling - ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES)
    expect(stored.storedCeiling()).toEqual([ceiling])
    expect(new RoomPersistence(stored.storage).outsideLogCeiling).toBe(ceiling)
    expect(stored.logs.filter((entry) => entry.message === 'room-grew-past-ceiling')).toEqual([])
    expect(stored.logs.filter((entry) => entry.message === 'room-input-refused').map((entry) => entry.data?.op)).toEqual(['chat_send'])
    comesBack(runtime, at + 10)
  })

  it('gives the room of the game only to a draft or round command that moves the game, in every status', () => {
    const room = lobbyOfThree()
    room.cmd('creator', 'start_draft', {})
    const stored = storedAtCeiling(room)
    let runtime = stored.open()
    let now = T0 + 2000
    let sent = 0
    // Accepted, and it changes nothing of the game: answered as the reducer answers it, with
    // nothing stored (the state, the ceiling) and not a log line.
    const nothing = (who: Who, op: string, args: Record<string, unknown>, result: Record<string, unknown>) => {
      const before = runtime.state()!
      const ceiling = stored.storedCeiling()
      const lines = stored.logs.length
      const id = gameId(2000 + (sent += 1))
      stored.writes()
      const out = runtime.input(cmd(who, id, op, args), now)
      expect([before.status, op, args, out, stored.writes()]).toEqual([before.status, op, args, { committed: false, error: null, events: [], acks: [{ socketId: `socket-${who}`, id, ok: true, result }] }, []])
      expect(runtime.state()).toEqual(before)
      expect(stored.storedCeiling()).toEqual(ceiling)
      expect(stored.logs).toHaveLength(lines)
    }
    // A step of the game: stored with its record, past the ceiling, which keeps the reserve over it.
    const step = (who: Who, op: string, args: Record<string, unknown>) => {
      const id = gameId(2000 + (sent += 1))
      const out = runtime.input(cmd(who, id, op, args), now)
      expect([op, args, out.committed, out.error]).toEqual([op, args, true, null])
      expect(out.acks).toContainEqual(expect.objectContaining({ socketId: `socket-${who}`, id, ok: true }))
      expect(runtime.state()!.cmds.some((record) => record.id === id)).toBe(true)
      expect(stored.storedCeiling()[0]).toBeGreaterThanOrEqual(outsideLog(runtime.state()) + ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES)
    }
    // A command the room refuses is held as before.
    const refused = (who: Who, op: string, args: Record<string, unknown>) => {
      const before = runtime.state()
      const out = runtime.input(cmd(who, gameId(2000 + (sent += 1)), op, args), now)
      expect([op, out.committed, out.error]).toEqual([op, false, 'room-storage-full'])
      expect(runtime.state()).toEqual(before)
    }
    const pick: MpDraftOp[] = [['p', 1, 0]]

    // The draft.
    expect(runtime.state()!.status).toBe('drafting')
    nothing('ana', 'ready', { round: 1 }, {})
    nothing('ana', 'ready', { round: 99 }, {})
    nothing('ana', 'start_draft', {}, {})
    nothing('creator', 'start_draft', {}, {})
    // A delta that does not start where the stored trace ends is ignored.
    nothing('ana', 'draft_ops', { fromIndex: 5, ops: pick }, { opsCount: 0 })
    step('ana', 'draft_ops', { fromIndex: 0, ops: pick })
    // The trace the room already has.
    nothing('ana', 'draft_ops', { fromIndex: 0, ops: pick }, { opsCount: 1 })
    step('ana', 'confirm_draft', CONFIRM)
    nothing('ana', 'confirm_draft', CONFIRM, {})
    nothing('ana', 'draft_ops', { fromIndex: 0, ops: pick }, { opsCount: 0 })
    runtime = stored.open()
    step('creator', 'confirm_draft', CONFIRM)
    step('bia', 'confirm_draft', CONFIRM)

    // Between the draft and the first round.
    expect(runtime.state()).toMatchObject({ status: 'ready', currentRound: 0 })
    now += 1000
    nothing('ana', 'ready', { round: 99 }, {})
    nothing('bia', 'draft_ops', { fromIndex: 0, ops: pick }, { opsCount: 0 })
    nothing('bia', 'confirm_draft', CONFIRM, {})
    nothing('creator', 'start_draft', {}, {})
    refused('ana', 'ready', { round: 1 })
    // The host's ready for the next round is the kickoff.
    step('creator', 'ready', { round: 1 })

    // The round on the air.
    expect(runtime.state()).toMatchObject({ status: 'live', currentRound: 1 })
    now += 1000
    nothing('ana', 'ready', { round: 1 }, { early: true })
    nothing('ana', 'ready', { round: 2 }, {})
    nothing('ana', 'ready', { round: 99 }, {})
    nothing('ana', 'draft_ops', { fromIndex: 0, ops: pick }, { opsCount: 0 })
    nothing('ana', 'start_draft', {}, {})
    refused('ana', 'confirm_draft', CONFIRM)
    // Its broadcast is over: a seat is ready once, and the ready that makes the majority closes the round.
    now = runtime.state()!.live!.startedAt + runtime.state()!.live!.durationMs
    step('ana', 'ready', { round: 1 })
    expect(runtime.state()!.live!.ready).toEqual([room.seat('ana')!.id])
    nothing('ana', 'ready', { round: 1 }, {})
    runtime = stored.open()
    step('bia', 'ready', { round: 1 })
    expect(runtime.state()).toMatchObject({ status: 'ready', currentRound: 1, roundReadyAt: now })
    nothing('bia', 'ready', { round: 1 }, {})
    step('creator', 'ready', { round: 2 })
    expect(runtime.state()).toMatchObject({ status: 'live', currentRound: 2 })
    // The last round: the first ready after its broadcast ends the room and writes its results.
    now = runtime.state()!.live!.startedAt + runtime.state()!.live!.durationMs
    step('bia', 'ready', { round: 2 })
    expect(runtime.state()).toMatchObject({ status: 'finished', finishReason: 'complete' })
    expect(runtime.outbox().map((row) => row.kind)).toContain('room_results')

    // After the end.
    now += 1000
    nothing('ana', 'ready', { round: 2 }, {})
    nothing('ana', 'start_draft', {}, {})
    nothing('ana', 'draft_ops', { fromIndex: 0, ops: pick }, { opsCount: 0 })
    refused('ana', 'confirm_draft', CONFIRM)
    // Chat got nothing from any of it, and nothing stored was dropped.
    refused('ana', 'chat_send', { clientMessageId: 'msg-after-01', body: 'oi' })
    expect(runtime.state()!.chatUnbans).toEqual(stored.over.chatUnbans)
    expect(stored.logs.filter((entry) => entry.message === 'room-input-refused').map((entry) => entry.data?.op)).toEqual(['ready', 'confirm_draft', 'confirm_draft', 'chat_send'])
  })

  it('commits what time changed alone when a command that changes nothing arrives with it', () => {
    const room = lobbyOfThree()
    const stored = storedAtCeiling(room)
    const runtime = stored.open()
    const lobby = runtime.state()!
    const now = lobby.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS
    const id = gameId(3000)
    // The lobby's time is up and the alarm has not run: the draft starts as the alarm would have
    // started it, past the ceiling, and the ready gets its answer and leaves nothing.
    const out = runtime.input(cmd('ana', id, 'ready', { round: 99 }), now)
    expect(out).toMatchObject({ committed: false, error: null, acks: [{ socketId: 'socket-ana', id, ok: true, result: {} }] })
    expect(out.acks).toHaveLength(1)
    expect(out.events.map((event) => event.event)).toContain('room')
    const drafting = runtime.state()!
    expect(drafting).toMatchObject({ status: 'drafting', startedAt: now })
    expect(drafting.cmds.map((record) => record.id)).toEqual(lobby.cmds.map((record) => record.id))
    expect(drafting.events.map((event) => event.seq)).toEqual([...lobby.events, ...out.events].map((event) => event.seq))
    expect(drafting.seats.find((seat) => seat.userId === U.ana)!.lastSeenAt).toBe(lobby.seats.find((seat) => seat.userId === U.ana)!.lastSeenAt)
    expect(stored.logs).toContainEqual({ level: 'warn', message: 'room-time-step-first', data: { input: 'cmd', op: 'ready' } })
    expect(stored.logs.filter((entry) => entry.message === 'room-grew-past-ceiling').map((entry) => entry.data?.input)).toEqual(['alarm'])
    expect(stored.logs.filter((entry) => entry.message === 'room-input-refused')).toEqual([])
    // The ceiling is the one the step of the game left: the command took nothing of it.
    expect(stored.storedCeiling()).toEqual([outsideLog(drafting) + ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES])
    expect(stored.open().state()).toEqual(drafting)
  })

  it('logs the ceiling going up once per incarnation and once per 64 KiB, not at every step of the game', () => {
    const room = lobbyOfThree()
    // A round whose live state weighs ~70 KB.
    room.h.liveResult = (input) => {
      const built = fakeRound(room.h, input)
      if (built.ok && built.liveState) built.liveState.pad = 'x'.repeat(70_000)
      return built
    }
    const stored = storedAtCeiling(room)
    let runtime = stored.open()
    const lines = () => stored.logs.filter((entry) => entry.message === 'room-grew-past-ceiling').map((entry) => entry.data.input)
    let now = room.state.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS
    expect(runtime.input({ type: 'alarm' }, now).committed).toBe(true)
    expect(runtime.state()!.status).toBe('drafting')
    expect(lines()).toEqual(['alarm'])
    // Every confirm moves the ceiling a little: no line.
    const raised = stored.storedCeiling()[0]
    for (const [index, who] of (['creator', 'ana', 'bia'] as const).entries()) {
      expect(runtime.input(cmd(who, gameId(5000 + index), 'confirm_draft', CONFIRM), now + 1000).committed).toBe(true)
    }
    expect(runtime.state()!.status).toBe('ready')
    expect(stored.storedCeiling()[0]).toBeGreaterThan(raised)
    expect(lines()).toEqual(['alarm'])
    // The kickoff moves it by more than the step since the last line.
    now += 1000 + ROOM_ROUND_START_TIMEOUT_MS
    expect(runtime.input({ type: 'alarm' }, now).committed).toBe(true)
    expect(runtime.state()!.status).toBe('live')
    expect(lines()).toEqual(['alarm', 'alarm'])
    const [, kickoff] = stored.logs.filter((entry) => entry.message === 'room-grew-past-ceiling')
    expect(kickoff.data.outsideLogCeiling as number).toBeGreaterThanOrEqual(raised + ROOM_CEILING_LOG_STEP_BYTES)
    expect(kickoff.level).toBe('warn')
    // A new incarnation logs its first raise, a small one.
    runtime = stored.open()
    now = runtime.state()!.live!.startedAt + runtime.state()!.live!.durationMs
    expect(runtime.input(cmd('ana', gameId(5010), 'ready', { round: 1 }), now).committed).toBe(true)
    expect(lines()).toEqual(['alarm', 'alarm', 'cmd'])
    expect(runtime.input(cmd('bia', gameId(5011), 'ready', { round: 1 }), now).committed).toBe(true)
    expect(runtime.state()!.status).toBe('ready')
    expect(lines()).toEqual(['alarm', 'alarm', 'cmd'])
  })

  it('does not cache the answer of a command it did not store: the same id is a step of the game later', () => {
    const room = lobbyOfThree()
    room.h.rounds = 1
    confirmAll(room, ['creator', 'ana', 'bia'])
    room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
    expect(room.state.status).toBe('live')
    const stored = storedAtCeiling(room)
    const runtime = stored.open()
    const id = gameId(4000)
    const ready = cmd('ana', id, 'ready', { round: 1 })
    // Before the end of the broadcast the ready is early, twice.
    for (const at of [1000, 2000]) {
      expect(runtime.input(ready, room.now + at)).toEqual({ committed: false, error: null, events: [], acks: [{ socketId: 'socket-ana', id, ok: true, result: { early: true } }] })
    }
    expect(runtime.state()).toEqual(stored.over)
    // After it, the same command ends the last round.
    const end = stored.over.live!.startedAt + stored.over.live!.durationMs
    const out = runtime.input(ready, end)
    expect(out).toMatchObject({ committed: true, error: null })
    expect(out.acks).toContainEqual({ socketId: 'socket-ana', id, ok: true, result: {} })
    expect(runtime.state()).toMatchObject({ status: 'finished', finishReason: 'complete' })
    // Now it is stored, and the same id gets the same answer again.
    expect(runtime.input(ready, end + 1000)).toEqual({ committed: true, error: null, events: [], acks: [{ socketId: 'socket-ana', id, ok: true, result: {} }] })
  })

  it('names the room an input may use from the input the shell built and the answer of the reducer', () => {
    const room = lobbyOfThree()
    const classOf = (input: RoomInput, state = room.state, at = T0 + 1000) => roomInputBudget(input, state, reduceRoom(state, input, at, room.h.deps), at, room.h.deps)
    expect(classOf({ type: 'alarm' })).toBe('game')
    expect(classOf({ type: 'effect_result', effectId: 'none', ok: true })).toBe('game')
    expect(classOf({ type: 'connect', actor: actor('carla') })).toBe('other')
    expect(classOf({ type: 'disconnect', socketId: 'socket-bia' })).toBe('other')
    expect(classOf({ type: 'chat_ban', userId: U.ana, ban: null })).toBe('other')
    // What mp-api says the roles and bans of accounts are reaches a full room too.
    expect(classOf({ type: 'account_auth', accounts: [{ userId: U.ana, isAdmin: false, isModerator: false, chatBan: { until: null } }], at: T0 + 500 })).toBe('game')
    const lobby: [Who, string, Record<string, unknown>, string][] = [
      ['creator', 'start_draft', {}, 'game'],
      // Not the host; not drafting yet.
      ['ana', 'start_draft', {}, 'command'],
      ['ana', 'confirm_draft', CONFIRM, 'command'],
      ['ana', 'draft_ops', { fromIndex: 0, ops: [['r']] }, 'command'],
      ['ana', 'chat_send', { clientMessageId: 'msg-class-01', body: 'oi' }, 'command'],
      ['ana', 'presence', { idle: true }, 'command'],
      ['ana', 'set_speed', { speed: 'fast' }, 'command'],
      ['ana', 'leave', {}, 'command'],
      ['carla', 'join_seat', {}, 'command'],
      ['ana', 'resync', {}, 'command'],
      ['ana', 'chat_moderate', { targetPlayerId: 'x' }, 'command'],
    ]
    for (const [who, op, args, expected] of lobby) expect([op, classOf(cmd(who, gameId(300), op, args))]).toEqual([op, expected])
    // Accepted in the lobby, and it changes nothing: a ready is only for a round.
    expect(classOf(cmd('ana', gameId(300), 'ready', { round: 1 }))).toBe('command')
    expect(classOf(cmd('ana', gameId(300), 'ready', { round: 99 }))).toBe('command')
    // Nor when the socket was idle: any command makes it active again, and what follows from that
    // (here the lobby's timer starts, with two seats online again) is not the ready's.
    const idle = lobbyOfThree()
    idle.cmd('ana', 'presence', { idle: true })
    idle.cmd('bia', 'presence', { idle: true })
    expect(idle.state.lobbyReadyAt).toBeNull()
    const woke = reduceRoom(idle.state, cmd('ana', gameId(300), 'ready', { round: 99 }), T0 + 1000, idle.h.deps)
    expect(woke.state.lobbyReadyAt).toBe(T0 + 1000)
    expect(roomInputBudget(cmd('ana', gameId(300), 'ready', { round: 99 }), idle.state, woke, T0 + 1000, idle.h.deps)).toBe('command')
    room.cmd('creator', 'start_draft', {})
    const drafting = room.state
    expect(classOf(cmd('ana', gameId(301), 'draft_ops', { fromIndex: 0, ops: [['r']] }), drafting)).toBe('game')
    expect(classOf(cmd('ana', gameId(302), 'confirm_draft', CONFIRM), drafting)).toBe('game')
    // An ack for another socket or another id does not make a command the game's.
    const at = T0 + 1000
    const deps = room.h.deps
    const input = cmd('ana', gameId(303), 'confirm_draft', CONFIRM)
    const out: RoomOutput = reduceRoom(drafting, input, at, deps)
    expect(roomInputBudget(input, drafting, out, at, deps)).toBe('game')
    expect(roomInputBudget(input, drafting, { ...out, acks: out.acks.map((ack) => ({ ...ack, socketId: 'socket-bia' })) }, at, deps)).toBe('command')
    expect(roomInputBudget(input, drafting, { ...out, acks: out.acks.map((ack) => ({ ...ack, id: gameId(304) })) }, at, deps)).toBe('command')
    expect(roomInputBudget(input, drafting, { ...out, acks: out.acks.map((ack) => ({ ...ack, ok: false, error: 'draft-mismatch' })) }, at, deps)).toBe('command')
    // Nor does an ok ack alone: the command must have moved the game, past what any command of
    // that socket does (an active presence) and past its own record and the events.
    expect(roomInputBudget(input, out.state, out, at, deps)).toBe('command')
    expect(roomGameStep(input, drafting, out, at, deps)).toBe(true)
    expect(roomGameStep(input, out.state, out, at, deps)).toBe(false)
    const active = reduceRoom(drafting, { ...input, op: 'presence', args: { idle: false } } as RoomInput, at, deps).state
    const written: RoomState = { ...active, seq: active.seq + 7, eventBytes: active.eventBytes + 700, events: [], cmds: [] }
    expect(roomGameStep(input, drafting, { ...out, state: written }, at, deps)).toBe(false)
    // Anything else is: one more field of the room, or of a seat, or of a socket.
    expect(roomGameStep(input, drafting, { ...out, state: { ...written, updatedAt: written.updatedAt + 1 } }, at, deps)).toBe(true)
    expect(roomGameStep(input, drafting, { ...out, state: { ...written, effectSeq: written.effectSeq + 1 } }, at, deps)).toBe(true)
    expect(roomGameStep(input, drafting, { ...out, state: { ...written, seats: written.seats.map((seat, index) => (index === 1 ? { ...seat, picksCount: 1 } : seat)) } }, at, deps)).toBe(true)
    expect(roomGameStep(input, drafting, { ...out, state: { ...written, seats: written.seats.map((seat, index) => (index === 1 ? { ...seat, lastSeenAt: at + 1 } : seat)) } }, at, deps)).toBe(true)
    expect(roomGameStep(input, drafting, { ...out, state: { ...written, connections: written.connections.slice(1) } }, at, deps)).toBe(true)
    // Only a draft or round command can be one, whatever the states say.
    expect(roomGameStep(cmd('ana', gameId(303), 'chat_send', { clientMessageId: 'msg-class-02', body: 'oi' }), drafting, out, at, deps)).toBe(false)
    expect(roomGameStep({ type: 'alarm' }, drafting, out, at, deps)).toBe(false)

    // The commands the room accepts and that change nothing, in each status of the game.
    const ops = (who: Who, state: RoomState, at: number, list: [string, Record<string, unknown>, Record<string, unknown>][]) => {
      for (const [op, args, result] of list) {
        const answer = reduceRoom(state, cmd(who, gameId(310), op, args), at, room.h.deps)
        expect([state.status, op, args, answer.acks, roomInputBudget(cmd(who, gameId(310), op, args), state, answer, at, room.h.deps)]).toEqual([state.status, op, args, [{ socketId: `socket-${who}`, id: gameId(310), ok: true, result }], 'command'])
      }
    }
    ops('ana', drafting, T0 + 1000, [['ready', { round: 1 }, {}], ['start_draft', {}, {}], ['draft_ops', { fromIndex: 3, ops: [['r']] }, { opsCount: 0 }]])
    ops('creator', drafting, T0 + 1000, [['start_draft', {}, {}]])
    room.at(1000)
    confirmAll(room, ['creator', 'ana', 'bia'])
    const between = room.state
    ops('ana', between, T0 + 2000, [['ready', { round: 99 }, {}], ['confirm_draft', CONFIRM, {}], ['draft_ops', { fromIndex: 0, ops: [['r']] }, { opsCount: 0 }], ['start_draft', {}, {}]])
    // The kickoff is the host's ready for the next round.
    expect(classOf(cmd('creator', gameId(320), 'ready', { round: 1 }), between, T0 + 2000)).toBe('game')
    room.at(2000).cmd('creator', 'ready', { round: 1 })
    const live = room.state
    expect(live.status).toBe('live')
    ops('ana', live, T0 + 3000, [['ready', { round: 1 }, { early: true }], ['ready', { round: 2 }, {}], ['draft_ops', { fromIndex: 0, ops: [['r']] }, { opsCount: 0 }], ['start_draft', {}, {}]])
    // After the broadcast (the alarm ran): a first ready is a step, a second one of the same seat
    // is not, and the one that makes the majority closes the round.
    const end = live.live!.startedAt + live.live!.durationMs
    room.now = end
    room.alarm()
    expect(classOf(cmd('ana', gameId(330), 'ready', { round: 1 }), room.state, end)).toBe('game')
    room.cmd('ana', 'ready', { round: 1 })
    ops('ana', room.state, end + 1, [['ready', { round: 1 }, {}]])
    const closing = reduceRoom(room.state, cmd('bia', gameId(331), 'ready', { round: 1 }), end + 1, room.h.deps)
    expect(closing.state).toMatchObject({ status: 'ready', currentRound: 1 })
    expect(roomInputBudget(cmd('bia', gameId(331), 'ready', { round: 1 }), room.state, closing, end + 1, room.h.deps)).toBe('game')
  })

  it('builds a command from a parsed frame and the actor of the ticket: a frame never chooses the input type', () => {
    const ana = actor('ana')
    const id = gameId(400)
    // Fields of a forged frame: the parser keeps the known ones of a cmd, and the type and the
    // actor of the input are never the frame's.
    const forged = { type: 'cmd', id, op: 'chat_send', args: { clientMessageId: 'msg-forged-01', body: 'oi', type: 'alarm' }, actor: actor('admin'), kind: 'game', budget: 'game', socketId: 'socket-admin' }
    const parsed = parseClientMessage(JSON.stringify(forged))
    expect(parsed.ok).toBe(true)
    const input = roomCmdInput(ana, (parsed as { message: MpCmdMessage }).message)
    expect(input).toEqual({ type: 'cmd', actor: ana, id, op: 'chat_send', args: { clientMessageId: 'msg-forged-01', body: 'oi' } })
    expect(Object.keys(input)).toEqual(['type', 'actor', 'id', 'op', 'args'])
    // A frame of any other input type is not a client message at all.
    for (const type of ['alarm', 'effect_result', 'connect', 'disconnect', 'chat_ban', 'account_auth', 'create']) {
      expect(parseClientMessage(JSON.stringify({ ...forged, type }))).toMatchObject({ ok: false, error: 'unknown-type' })
    }
  })

  it('lets the game grow a room up to its cap and no further, and nothing else past the ceiling', () => {
    const room = liveLastRound()
    const stored = storedOverBudget(room, 4096)
    const persistence = new RoomPersistence(stored.storage)
    // ~200 KB each, one row each: every step fits the row and input budgets.
    const unban = (index: number) => ({ userId: `g${index}${'😀'.repeat(50_000)}`, at: 0 })
    let state = stored.over
    let steps = 0
    for (;;) {
      const next = { ...state, chatUnbans: [...state.chatUnbans, unban(steps)] }
      if (bytesOf(next) > ROOM_STATE_GAME_BYTES_MAX) {
        expect(() => persistence.commit(next, undefined, 'game')).toThrow('mp-room-storage: state over its budget')
        break
      }
      expect(() => persistence.commit(next, undefined, 'other')).toThrow('mp-room-storage: state over its budget')
      expect(() => persistence.commit(next, undefined, 'command')).toThrow('mp-room-storage: state over its budget')
      expect(persistence.commit(next, undefined, 'game')).toEqual({ changed: true, grewTo: bytesOf(next), crossedBudget: false })
      expect(persistence.outsideLogCeiling).toBe(outsideLog(next) + ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES)
      state = next
      steps += 1
    }
    expect(steps).toBeGreaterThan(3)
    const reopened = new RoomPersistence(stored.storage)
    expect(reopened.read()).toEqual(state)
    expect(reopened.outsideLogCeiling).toBe(outsideLog(state) + ROOM_OVER_BUDGET_COMMAND_RESERVE_BYTES)
    // To the byte.
    const { storage } = openStorage()
    const exact = new RoomPersistence(storage)
    const atCap = atGameCap(exact, lobbyOfThree().state)
    const [first, ...rest] = atCap.chatUnbans
    expect(() => exact.commit({ ...atCap, chatUnbans: [{ ...first, userId: `${first.userId}x` }, ...rest] }, undefined, 'game')).toThrow('mp-room-storage: state over its budget')
    expect(new RoomPersistence(storage).read()).toEqual(atCap)
    // A command that moves the game does not fit there either: refused, not answered ok.
    const drafting = lobbyOfThree()
    drafting.cmd('creator', 'start_draft', {})
    const full = openStorage()
    const capped = atGameCap(new RoomPersistence(full.storage), drafting.state)
    const runtime = new RoomRuntime(full.storage, drafting.h.deps, () => {})
    const id = gameId(500)
    expect(runtime.input(cmd('ana', id, 'draft_ops', { fromIndex: 0, ops: [['p', 1, 0]] }), T0 + 2000)).toEqual({ committed: false, error: 'room-storage-full', events: [], acks: [{ socketId: 'socket-ana', id, ok: false, error: 'room-storage-full' }] })
    expect(runtime.state()).toEqual(capped)
  })
})

// The state padded to `target` UTF-8 bytes with rows that each fit the row budget.
function paddedTo(state: RoomState, target: number): RoomState {
  const fill = target - bytesOf(state)
  const rows = Math.ceil(fill / 200_000)
  const chatUnbans = Array.from({ length: rows }, (_, index) => ({ userId: `${index}${'😀'.repeat(Math.floor(fill / rows / 4) - 16)}`, at: 0 }))
  const next = { ...state, chatUnbans }
  chatUnbans[0].userId += 'x'.repeat(target - bytesOf(next))
  return next
}

// The largest rooms there are, stored above the budget in the lobby, through the runtime with the
// engine's round builder: what the game adds from the start of its draft to its results is what
// ROOM_STATE_GAME_BYTES_MAX is sized from.
const realBuilder = buildMultiplayerLiveRound as unknown as LegacyRoundBuilder
const OVER_LOBBY_EXTRA = 64 * 1024

interface FullGame {
  draftStart: number
  peak: number
  opened: number
  refusedOps: string[]
  // Draft or round commands that changed nothing and were answered without being stored.
  answeredOps: string[]
  // Inputs that moved the stored ceiling up, and the log lines about it.
  raises: number
  ceilingLines: number
}

async function playOverBudget(kind: FullRoomKind, humans: number): Promise<FullGame> {
  let runtime: RoomRuntime | null = null
  const refusedOps: string[] = []
  const answeredOps: string[] = []
  let raises = 0
  let peak = 0
  let stored: ReturnType<typeof storedOverBudget> | null = null
  const room = new FullRoom({
    kind,
    buildLiveRound: realBuilder,
    reduce: (state, input, now, deps) => {
      if (!runtime) return reduceRoom(state, input, now, deps)
      const ceiling = stored!.storedCeiling()[0]
      const applied: RoomApplied = runtime.input(input, now)
      if (stored!.storedCeiling()[0] > ceiling) raises += 1
      if (applied.error != null) refusedOps.push(input.type === 'cmd' ? input.op : input.type)
      else if (!applied.committed) {
        // Not stored and not refused: a ready of a seat the room already counts as ready (out of
        // the cup, or the round closed on its own at that moment), answered ok.
        expect(applied.acks).toEqual([expect.objectContaining({ ok: true, result: {} })])
        answeredOps.push(input.type === 'cmd' ? input.op : input.type)
      }
      const next = runtime.state()!
      peak = Math.max(peak, bytesOf(next))
      return { state: next, events: applied.events, acks: applied.acks, effects: [], logs: [] }
    },
  })
  const players: RoomActor[] = room.actors.slice(0, humans)
  for (const [index, entry] of players.entries()) {
    room.run('connect', { type: 'connect', actor: entry })
    if (index > 0) room.cmd(entry, 'join_seat', {})
  }
  stored = storedOverBudget(room, OVER_LOBBY_EXTRA, paddedTo(room.state, ROOM_STATE_BYTES_BUDGET + OVER_LOBBY_EXTRA))
  const opened = bytesOf(stored.over)
  room.state = stored.over
  runtime = stored.open()
  const reopen = () => {
    stored!.logs.push({ level: 'info', message: 'test-reopen', data: {} })
    runtime = stored!.open()
  }
  // Chat takes what it can of the slack, then the lobby's time passes.
  for (let index = 0; index < 20 && !refusedOps.includes('chat_send'); index += 1) {
    room.now += 6000
    room.chatLine(players[index % players.length])
  }
  expect(refusedOps).toEqual(['chat_send'])
  room.now = room.state.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS
  const before = bytesOf(room.state)
  room.run('alarm', { type: 'alarm' })
  expect(room.state.status).toBe('drafting')
  expect(room.state.seats.filter((seat) => seat.isCpu)).toHaveLength(kind.capacity - humans)
  const draftStart = bytesOf(room.state) - before
  reopen()
  const dropAndReturn = (who: RoomActor) => {
    room.run('disconnect', { type: 'disconnect', socketId: who.socketId })
    room.run('connect', { type: 'connect', actor: who })
  }
  // The longest trace the protocol takes, in four parts, and the confirm, for every human.
  const trace: MpDraftOp[] = Array.from({ length: MP_DRAFT_OPS_MAX }, (_, index) => (index % 3 === 2 ? ['s', 10, 999] : ['p', 999, index % 11]))
  room.now += 1000
  for (const [index, entry] of players.entries()) {
    for (let from = 0; from < trace.length; from += 20) room.cmd(entry, 'draft_ops', { fromIndex: from, ops: trace.slice(from, from + 20) })
    if (index % 16 === 1) dropAndReturn(entry)
  }
  reopen()
  for (const entry of players) room.cmd(entry, 'confirm_draft', CONFIRM)
  expect(room.state.status).toBe('ready')
  let rounds = 0
  for (let turns = 0; room.state.status !== 'finished'; turns += 1) {
    // A step the room refuses leaves it where it was: fail, do not spin.
    expect(turns).toBeLessThan(80)
    if (room.state.status === 'ready') {
      // The host starts the round; out of the cup, the room's own timer does.
      room.now += 1000
      room.cmd(players[0], 'ready', { round: room.state.currentRound + 1 }, 'kickoff')
      if (room.state.status === 'ready') {
        room.now = room.state.roundReadyAt! + ROOM_ROUND_START_TIMEOUT_MS
        room.run('kickoff', { type: 'alarm' })
      }
      rounds += 1
      if (rounds % 2 === 0) reopen()
      dropAndReturn(players[1])
      room.chatLine(players[1])
      continue
    }
    const live = room.state.live!
    room.now = live.startedAt + live.durationMs
    for (const entry of players) {
      if (room.state.status === 'live' && room.state.currentRound === live.round) room.cmd(entry, 'ready', { round: live.round })
    }
    if (room.state.status === 'live' && room.state.currentRound === live.round) {
      room.now += ROOM_ROUND_READY_TIMEOUT_MS
      room.run('ready-timeout', { type: 'alarm' })
    }
  }
  expect(room.state.finishReason).toBe('complete')
  const results = runtime.outbox().find((row) => row.kind === 'room_results')!
  const points = Object.fromEntries(room.state.seats.filter((seat) => !seat.isCpu).map((seat, index) => [seat.id, 100 - index]))
  reopen()
  await runtime.deliver(async (envelope) => (envelope.id === results.id ? { status: 'answered', ok: true, result: { rankingPointsByPlayerId: points } } : down()), () => room.now + 1000)
  const end = runtime.state()!
  peak = Math.max(peak, bytesOf(end))
  expect(end.results).toMatchObject({ points })
  expect(end.chatUnbans).toEqual(stored.over.chatUnbans)
  dropAndReturn(players[1])
  // One line when an incarnation first moves the ceiling, then one each time it moved
  // ROOM_CEILING_LOG_STEP_BYTES past the last line.
  let last: number | null = null
  let ceilingLines = 0
  for (const entry of stored.logs) {
    if (entry.message === 'test-reopen') last = null
    if (entry.message !== 'room-grew-past-ceiling') continue
    const moved = entry.data.outsideLogCeiling as number
    if (last != null) expect(moved - last).toBeGreaterThanOrEqual(ROOM_CEILING_LOG_STEP_BYTES)
    expect(entry.level).toBe('warn')
    last = moved
    ceilingLines += 1
  }
  return { draftStart, peak, opened, refusedOps, answeredOps, raises, ceilingLines }
}

describe('room runtime: the largest rooms, stored above the budget in the lobby', () => {
  const cases: [string, FullRoomKind, number][] = [
    ['World Cup 2026, 48 humans', WORLD_CUP_2026, 48],
    ['World Cup 2026, 2 humans and 46 CPUs', WORLD_CUP_2026, 2],
    ['Copa do Brasil, 64 humans', COPA_DO_BRASIL, 64],
    ['Copa do Brasil, 2 humans and 62 CPUs', COPA_DO_BRASIL, 2],
  ]

  it.each(cases)('%s: starts its draft, plays to its results and takes every reconnect', async (_label, kind, humans) => {
    const game = await playOverBudget(kind, humans)
    // Only what is not the game was refused: chat, and nothing else (no connect, disconnect,
    // alarm, draft or round command, nor the results).
    expect([...new Set(game.refusedOps)]).toEqual(['chat_send'])
    // And only a ready that changed nothing was answered without being stored.
    expect([...new Set(game.answeredOps)].filter((op) => op !== 'ready')).toEqual([])
    expect(game.opened).toBe(ROOM_STATE_BYTES_BUDGET + OVER_LOBBY_EXTRA)
    // The ceiling moved at most steps of the game; its log line came once per incarnation that
    // moved it and once per ROOM_CEILING_LOG_STEP_BYTES, not once per step.
    // Measured (27/11/2026): 9 lines for 279 raises (World Cup, 48 humans), 10 for 330 (Copa do
    // Brasil, 64), 6 for 20 and 19 (2 humans).
    expect(game.ceilingLines).toBeGreaterThan(0)
    expect(game.ceilingLines * 3).toBeLessThanOrEqual(game.raises)
    // Measured (27/11/2026), start of the draft / whole game past the opening size: World Cup 48
    // humans 75,267 / 271,931 B, 2 humans 92,036 / 245,447 B; Copa do Brasil 64 humans 100,204 /
    // 318,764 B, 2 humans 122,797 / 269,959 B (the readies of seats the room already counted, 76 and
    // 233 with 48 and 64 humans, are answered and not stored). The start of the draft fits in a
    // quarter of what the cap leaves over the budget, the whole game in half.
    const room = ROOM_STATE_GAME_BYTES_MAX - ROOM_STATE_BYTES_BUDGET
    expect(game.draftStart).toBeGreaterThan(ROOM_OVER_BUDGET_SLACK_BYTES)
    expect(game.draftStart).toBeLessThan(room / 4)
    expect(game.peak - game.opened).toBeLessThan(room / 2)
  }, 120_000)
})

describe('room runtime: the outbox', () => {
  it('reads a coalescing key that is not text or a number as no key', () => {
    const stored = { id: 'e1', seq: 1, kind: 'gift_sync', body: '{}', created_at: 0, attempts: 0, next_at: 0, expires_at: null }
    const outboxOf = (ckey: unknown) => readRoomOutbox({ exec: () => [{ ...stored, ckey }] })
    expect(outboxOf('gifts')[0]?.coalesceKey).toBe('gifts')
    expect(outboxOf(7)[0]?.coalesceKey).toBe('7')
    expect(outboxOf(null)[0]?.coalesceKey).toBeNull()
    expect(outboxOf(new Uint8Array([1, 2]).buffer)[0]?.coalesceKey).toBeNull()
  })

  it('lets the reducer keep every waiting chat effect until the outbox answers or drops it', () => {
    // The room holds as many unanswered effects as the outbox holds chat rows, and gives one up
    // only after its row's deadline and the last call that could still answer it.
    expect(ROOM_PENDING_ROOM_MAX).toBe(ROOM_OUTBOX_CHAT_MAX)
    for (const kind of ['chat_report', 'chat_moderate', 'name_reset'] as const) {
      expect(ROOM_PENDING_KEEP_MS).toBeGreaterThan(ROOM_OUTBOX_EXPIRY_MS[kind]! + ROOM_EFFECT_CALL_MS)
    }
  })

  it('sends the same id, sequence and payload on every attempt, and drops the row only with the answer', async () => {
    const room = liveLastRound()
    const { runtime, open } = runtimeOf(room)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000041', 'ready', { round: 1 }), END)
    let answer: () => RoomDelivery = down
    const { sent, send } = recorder(() => answer())
    let now = END
    const clock = () => now
    await runtime.deliver(send, clock)
    // Directory rows of the room go in order; the results row does not wait for them.
    const results = () => sent.filter((envelope) => envelope.kind === 'room_results')
    expect(results()).toHaveLength(1)
    const first = results()[0]
    // The room's code rides next to the stored payload (mp-api files a room_status with it).
    expect(first).toMatchObject({ id: `${ROOM_ID}:${first.seq}`, attempt: 1, roomCode: runtime.state()!.code })
    expect(runtime.state()!.code).toMatch(/^[A-Z0-9]{4,8}$/)
    expect(sent.every((envelope) => envelope.roomCode === runtime.state()!.code)).toBe(true)
    expect(runtime.outbox().find((row) => row.kind === 'room_results')).toMatchObject({ attempts: 1, nextAt: END + 2000 })
    expect(runtime.nextAlarm(END)).toBe(END + 2000)

    // Not due yet: nothing is sent.
    now = END + 1999
    sent.length = 0
    await runtime.deliver(send, clock)
    expect(sent).toEqual([])

    // A restart in between changes nothing: same row, same payload.
    const reopened = open()
    now = END + 2000
    await reopened.deliver(send, clock)
    expect(results()).toEqual([{ ...first, attempt: 2 }])

    // A month later, still there (the results never expire) and still the same payload.
    now = END + 30 * 24 * HOUR
    sent.length = 0
    await reopened.deliver(send, clock)
    expect(results()).toEqual([{ ...first, attempt: 3 }])
    expect(reopened.outbox().find((row) => row.kind === 'room_results')).toMatchObject({ attempts: 3, nextAt: now + MINUTE, expiresAt: null })

    const ana = reopened.state()!.seats.find((seat) => seat.userId === U.ana)!.id
    answer = () => ({ status: 'answered', ok: true, result: { rankingPointsByPlayerId: { [ana]: 12 } } })
    now += MINUTE
    const applied = await reopened.deliver(send, clock)
    expect(applied.flatMap((entry) => entry.events)).toContainEqual(expect.objectContaining({ event: 'points', data: { round: 1, rankingPointsByPlayerId: { [ana]: 12 } } }))
    const final = open()
    expect(final.outbox()).toEqual([])
    expect(final.state()!.results).toMatchObject({ points: { [ana]: 12 } })
    expect(final.nextAlarm(now)).toBeNull()
  })

  it('retries on the issue schedule: 2 s, 10 s, 1 min, 5 min, every 15 min for a day, then hourly', () => {
    expect([0, 1, 2, 3, 4].map((attempts) => roomOutboxRetryDelay(attempts, 0, 0))).toEqual([2000, 10_000, MINUTE, 5 * MINUTE, 15 * MINUTE])
    expect(roomOutboxRetryDelay(9, 0, ROOM_OUTBOX_RETRY_FAST_WINDOW_MS - 1)).toBe(15 * MINUTE)
    expect(roomOutboxRetryDelay(9, 0, ROOM_OUTBOX_RETRY_FAST_WINDOW_MS)).toBe(HOUR)
    expect(ROOM_OUTBOX_EXPIRY_MS.room_results).toBeNull()
  })

  it('reads the gifts through the outbox: one waiting read at most, its answer applied, given up after 10 min', async () => {
    const room = lobbyOfThree()
    const { runtime, logs, open } = runtimeOf(room)
    let now = T0 + 1000
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000101', 'gift_sync', {}), now)
    const giftRows = () => runtime.outbox().filter((row) => row.kind === 'gift_sync')
    expect(giftRows()).toMatchObject([{ coalesceKey: 'gifts', expiresAt: now + 10 * MINUTE }])
    expect(ROOM_OUTBOX_EXPIRY_MS.gift_sync).toBe(10 * MINUTE)
    // A newer read replaces the waiting one: the room waits for the newer id.
    now += ROOM_GIFT_SYNC_MIN_MS
    runtime.input(cmd('bia', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000102', 'gift_sync', {}), now)
    expect(giftRows().map((row) => row.id)).toEqual([runtime.state()!.giftSync!.effectId])
    const gift = { id: '0123456789abcdef0123456789abcdef', at: now - 500, payerUserId: U.ana, recipientUserId: U.bia, tier: 'member' }
    const { sent, send } = recorder((envelope) => envelope.kind === 'gift_sync' ? { status: 'answered', ok: true, result: { gifts: [gift] } } : { status: 'answered', ok: true })
    const applied = await runtime.deliver(send, () => now)
    expect(sent.filter((envelope) => envelope.kind === 'gift_sync')).toHaveLength(1)
    expect(giftRows()).toEqual([])
    expect(runtime.state()!.gifts).toEqual([gift])
    expect(runtime.state()!.giftSync).toEqual({ effectId: null, at: now })
    expect(applied.flatMap((entry) => entry.events).filter((event) => event.event === 'gift').map((event) => event.data)).toEqual([
      { giftEvents: [{ id: gift.id, at: new Date(gift.at).toISOString(), payerName: 'Ana', recipientName: 'Bia', tier: 'member' }] },
    ])
    // Stored: a reload reads the same gifts.
    expect(open().state()).toEqual(runtime.state())
    // mp-api down past the read's 10 min: given up, the room stops waiting for it.
    now += ROOM_GIFT_SYNC_MIN_MS
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000103', 'gift_sync', {}), now)
    const waiting = giftRows()[0]
    await runtime.deliver(recorder(down).send, () => now + 10 * MINUTE)
    expect(giftRows()).toEqual([])
    expect(logs).toContainEqual({ level: 'error', message: 'effect-expired', data: { effectId: waiting.id, kind: 'gift_sync', attempts: 0 } })
    expect(logs).toContainEqual({ level: 'warn', message: 'gift-sync-failed', data: { roomId: ROOM_ID, effectId: waiting.id, error: 'effect-expired' } })
    expect(runtime.state()!.giftSync).toEqual({ effectId: null, at: now })
    expect(runtime.state()!.gifts).toEqual([gift])
  })

  it('keeps one directory row per account while mp-api is down, in the order they were written', async () => {
    const room = new Room(4)
    room.connect('ana')
    const { runtime } = runtimeOf(room)
    let now = T0 + 1000
    const ids = ['01', '02', '03'].map((tail) => `aaaaaaaa-aaaa-4aaa-8aaa-0000000000${tail}`)
    runtime.input(cmd('ana', ids[0], 'join_seat', {}), now)
    runtime.input(cmd('ana', ids[1], 'leave', {}), now)
    runtime.input(cmd('ana', ids[2], 'join_seat', {}), now)
    const anaRows = () => runtime.outbox().filter((row) => row.coalesceKey === `seat:${U.ana}`)
    expect(anaRows().map((row) => row.kind)).toEqual(['seat_claimed'])
    expect(anaRows()[0].seq).toBe(runtime.state()!.effectSeq)

    // An attempt on the wire is not replaced; the newer row waits for it and replaces it after a retry.
    let release: (delivery: RoomDelivery) => void = () => {}
    const sent: RoomOutboxEnvelope[] = []
    const send = (envelope: RoomOutboxEnvelope) => {
      sent.push(envelope)
      if (envelope.effect.kind !== 'seat_claimed' || envelope.effect.userId !== U.ana) return Promise.resolve(down())
      return new Promise<RoomDelivery>((resolve) => { release = resolve })
    }
    const draining = runtime.deliver(send, () => now)
    await Promise.resolve()
    const onWire = sent.find((envelope) => envelope.effect.kind === 'seat_claimed' && envelope.effect.userId === U.ana)!
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004', 'leave', {}), now)
    expect(anaRows().map((row) => [row.id, row.kind])).toEqual([[onWire.id, 'seat_claimed'], [`${ROOM_ID}:${runtime.state()!.effectSeq}`, 'seat_released']])
    // A slow call: its retry time passes while it is on the wire. Another drain sends nothing of
    // that account, and neither row asks for the alarm (it would fire in a loop).
    now += 5000
    sent.length = 0
    await runtime.deliver(send, () => now)
    expect(sent.filter((envelope) => 'userId' in envelope.effect && envelope.effect.userId === U.ana)).toEqual([])
    const others = runtime.outbox().filter((row) => row.coalesceKey !== `seat:${U.ana}`)
    expect(runtime.nextAlarm(now)).toBe(Math.min(roomDeadline(runtime.state()!, now) ?? Infinity, ...others.map((row) => row.nextAt)))
    expect(runtime.nextAlarm(now)).toBeGreaterThan(now)
    release(down())
    await draining
    expect(anaRows().map((row) => row.kind)).toEqual(['seat_released'])
    sent.length = 0
    now += 10 * MINUTE
    await runtime.deliver(send, () => now)
    expect(sent.filter((envelope) => envelope.effect.kind === 'seat_released' && envelope.effect.userId === U.ana)).toHaveLength(1)
  })

  // Both drains below hold a list read before their first call; an input or another drain changes
  // the outbox during that call.
  function twoSeatRows() {
    const room = new Room(4)
    room.connect('ana')
    room.connect('bia')
    const { runtime } = runtimeOf(room)
    runtime.input(cmd('bia', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000081', 'join_seat', {}), T0 + 1000)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000082', 'join_seat', {}), T0 + 1000)
    const seatRows = () => runtime.outbox().filter((row) => row.kind === 'seat_claimed' || row.kind === 'seat_released')
    expect(seatRows().map((row) => row.coalesceKey)).toEqual([`seat:${U.bia}`, `seat:${U.ana}`])
    let release: (delivery: RoomDelivery) => void = () => {}
    const sent: RoomOutboxEnvelope[] = []
    // Bia's row hangs on the wire until released; everything else answers "retry".
    const send = (envelope: RoomOutboxEnvelope) => {
      sent.push(structuredClone(envelope))
      if (envelope.effect.kind === 'seat_claimed' && envelope.effect.userId === U.bia) return new Promise<RoomDelivery>((resolve) => { release = resolve })
      return Promise.resolve(down())
    }
    return { runtime, seatRows, sent, send, release: (delivery: RoomDelivery) => release(delivery) }
  }

  it('does not send a row an input replaced while the drain waited on another call', async () => {
    const { runtime, seatRows, sent, send, release } = twoSeatRows()
    const now = T0 + 1000
    const anaClaimed = seatRows()[1].id
    const draining = runtime.deliver(send, () => now)
    await Promise.resolve()
    expect(sent.map((envelope) => envelope.effect.kind === 'seat_claimed' && envelope.effect.userId)).toEqual([U.bia])
    // Ana leaves during Bia's call: her waiting seat_claimed is replaced by a seat_released.
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000083', 'leave', {}), now)
    expect(seatRows().filter((row) => row.coalesceKey === `seat:${U.ana}`).map((row) => row.kind)).toEqual(['seat_released'])
    release({ status: 'answered', ok: true })
    await draining
    // The replaced row never went out; the one that replaced it goes on the next drain.
    expect(sent.map((envelope) => envelope.id)).not.toContain(anaClaimed)
    sent.length = 0
    await runtime.deliver(send, () => now)
    expect(sent.map((envelope) => [envelope.effect.kind, 'userId' in envelope.effect && envelope.effect.userId])).toEqual([['seat_released', U.ana]])
  })

  it('keeps the order of an account on the wire when a second drain sends the row that replaced the first', async () => {
    const { runtime, seatRows, sent, send, release } = twoSeatRows()
    const now = T0 + 1000
    const first = runtime.deliver(send, () => now)
    await Promise.resolve()
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000084', 'leave', {}), now)
    const released = seatRows().find((row) => row.coalesceKey === `seat:${U.ana}`)!
    expect(released.kind).toBe('seat_released')
    // The alarm drains again while Bia's call is still on the wire: Ana's seat_released goes out.
    await runtime.deliver(send, () => now)
    release({ status: 'answered', ok: true })
    await first
    // Ana's effects reached the wire in seq order: only the newer one, never the replaced claim after it.
    const ana = sent.filter((envelope) => 'userId' in envelope.effect && envelope.effect.userId === U.ana)
    expect(ana.map((envelope) => [envelope.effect.kind, envelope.seq])).toEqual([['seat_released', released.seq]])
  })

  it('does not send a row twice when another drain attempted it during an earlier call', async () => {
    const { runtime, seatRows, sent, send, release } = twoSeatRows()
    const now = T0 + 1000
    const anaRow = seatRows()[1]
    const first = runtime.deliver(send, () => now)
    await Promise.resolve()
    // A second drain (the alarm, say) runs while Bia's call is on the wire: it sends Ana's row,
    // which fails and moves to its next retry.
    await runtime.deliver(send, () => now)
    expect(sent.filter((envelope) => envelope.id === anaRow.id).map((envelope) => envelope.attempt)).toEqual([1])
    release(down())
    await first
    expect(sent.filter((envelope) => envelope.id === anaRow.id).map((envelope) => envelope.attempt)).toEqual([1])
    expect(runtime.outbox().find((row) => row.id === anaRow.id)).toMatchObject({ attempts: 1, nextAt: now + roomOutboxRetryDelay(0, anaRow.createdAt, now) })
  })

  it('claims only the stored row: due, not past its deadline, and still there', () => {
    const { storage } = openStorage()
    ensureRoomOutboxSchema(storage.sql)
    storage.sql.exec(`insert into room_outbox (id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at) values ('r:1', 1, 'chat_report', null, '{}', ?, 2, ?, ?)`, T0, T0 + 5000, T0 + HOUR)
    expect(claimRoomOutbox(storage.sql, 'r:1', T0 + 4999)).toBeNull()
    expect(claimRoomOutbox(storage.sql, 'r:1', T0 + HOUR)).toBeNull()
    expect(claimRoomOutbox(storage.sql, 'r:2', T0 + 5000)).toBeNull()
    expect(readRoomOutbox(storage.sql)).toMatchObject([{ id: 'r:1', attempts: 2, nextAt: T0 + 5000 }])
    expect(claimRoomOutbox(storage.sql, 'r:1', T0 + 5000)).toMatchObject({ id: 'r:1', attempts: 3, nextAt: T0 + 5000 + roomOutboxRetryDelay(2, T0, T0 + 5000) })
    expect(readRoomOutbox(storage.sql)).toMatchObject([{ id: 'r:1', attempts: 3 }])
  })

  it('refuses a chat effect over the room cap, without caching the command', () => {
    const room = lobbyOfThree()
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-cap-0001', body: 'linha' })
    const line = room.state.chat.at(-1)!
    const { storage, runtime } = runtimeOf(room)
    for (let index = 0; index < ROOM_OUTBOX_CHAT_MAX; index += 1) {
      storage.sql.exec(`insert into room_outbox (id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at) values (?, ?, 'chat_report', null, '{}', ?, 0, ?, ?)`, `x:${index}`, 0, T0, T0 + HOUR, T0 + HOUR)
    }
    const report = cmd('bia', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000051', 'chat_report', { messageId: line.id, reason: 'spam' })
    const before = runtime.state()
    const refused = runtime.input(report, T0 + 1000)
    expect(refused).toMatchObject({ committed: false, error: 'effect-queue-full', acks: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000051', ok: false, error: 'effect-queue-full' }] })
    expect(runtime.state()).toEqual(before)
    storage.sql.exec(`delete from room_outbox where id = 'x:0'`)
    const accepted = runtime.input(report, T0 + 2000)
    expect(accepted.committed).toBe(true)
    expect(runtime.outbox().filter((row) => row.kind === 'chat_report' && row.id.startsWith(ROOM_ID))).toHaveLength(1)
  })

  it('counts a name reset among the chat effects of the room cap, with the hour of a chat effect', () => {
    const room = lobbyOfThree()
    room.connect('mod')
    room.cmd('mod', 'join_seat', {})
    const target = room.seat('ana')!.id
    const { storage, runtime } = runtimeOf(room)
    for (let index = 0; index < ROOM_OUTBOX_CHAT_MAX; index += 1) {
      storage.sql.exec(`insert into room_outbox (id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at) values (?, ?, 'chat_report', null, '{}', ?, 0, ?, ?)`, `x:${index}`, 0, T0, T0 + HOUR, T0 + HOUR)
    }
    const reset = cmd('mod', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000071', 'name_reset', { targetPlayerId: target, kind: 'display_name' })
    expect(runtime.input(reset, T0 + 1000)).toMatchObject({ committed: false, error: 'effect-queue-full' })
    storage.sql.exec(`delete from room_outbox where id like 'x:%'`)
    expect(runtime.input(reset, T0 + 2000).committed).toBe(true)
    const row = runtime.outbox().find((entry) => entry.kind === 'name_reset')!
    expect(row.expiresAt).toBe(T0 + 2000 + HOUR)
    // Waiting name resets fill the cap for the other chat effects too.
    for (let index = 1; index < ROOM_OUTBOX_CHAT_MAX; index += 1) {
      storage.sql.exec(`insert into room_outbox (id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at) values (?, ?, 'name_reset', null, '{}', ?, 0, ?, ?)`, `y:${index}`, 0, T0, T0 + HOUR, T0 + HOUR)
    }
    const ban = cmd('mod', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000072', 'chat_moderate', { targetPlayerId: target, banHours: 1 })
    expect(runtime.input(ban, T0 + 3000)).toMatchObject({ committed: false, error: 'effect-queue-full' })
  })

  it('keeps the name a reset gave to the chat lines of the account after the room reloads from storage', () => {
    const room = lobbyOfThree()
    room.connect('mod')
    room.cmd('mod', 'join_seat', {})
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-ren-0001', body: 'oi' })
    const { runtime, open } = runtimeOf(room)
    runtime.input(cmd('mod', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000091', 'name_reset', { targetPlayerId: room.seat('ana')!.id, kind: 'display_name' }), T0 + 1000)
    const row = runtime.outbox().find((entry) => entry.kind === 'name_reset')!
    runtime.input({ type: 'effect_result', effectId: row.id, ok: true, result: { displayName: 'Jogador 0123456789abcdef' } }, T0 + 2000)
    expect(runtime.state()!.chat.at(-1)!.displayName).toBe('Jogador 0123456789abcdef')
    const reopened = open()
    expect(reopened.state()).toEqual(runtime.state())
    expect(roomChatHistory(reopened.state()!).at(-1)).toMatchObject({ display_name: 'Jogador 0123456789abcdef', body: 'oi' })
  })

  it('expires a chat effect after its deadline, answers the room and logs ids only', async () => {
    const room = lobbyOfThree()
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-exp-0001', body: 'texto secreto' })
    const line = room.state.chat.at(-1)!
    const { runtime, logs } = runtimeOf(room)
    runtime.input(cmd('bia', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000061', 'chat_report', { messageId: line.id, reason: 'spam' }), T0 + 1000)
    expect(runtime.state()!.reports).toHaveLength(1)
    const row = runtime.outbox().find((entry) => entry.kind === 'chat_report')!
    expect(row.expiresAt).toBe(T0 + 1000 + HOUR)
    // A day of retries would pass the deadline; the alarm wakes for it.
    expect(runtime.nextAlarm(T0 + 1000 + HOUR - 1)).toBeLessThanOrEqual(T0 + 1000 + HOUR)
    const { sent, send } = recorder(down)
    await runtime.deliver(send, () => T0 + 1000 + HOUR)
    expect(sent.filter((envelope) => envelope.kind === 'chat_report')).toEqual([])
    expect(runtime.outbox().find((entry) => entry.kind === 'chat_report')).toBeUndefined()
    expect(runtime.state()!.reports).toEqual([])
    expect(logs).toContainEqual({ level: 'error', message: 'effect-expired', data: { effectId: row.id, kind: 'chat_report', attempts: 0 } })
    const text = JSON.stringify(logs)
    expect(text).not.toContain('texto secreto')
    for (const user of Object.values(U)) expect(text).not.toContain(user)
  })

  it('drops an expired row even when the room cannot take its answer, so the alarm does not loop', async () => {
    const room = lobbyOfThree()
    const { storage, logs, open } = runtimeOf(room)
    // At the most a step of the game may leave it (an answer of mp-api is one).
    atGameCap(new RoomPersistence(storage), room.state)
    storage.sql.exec(`insert into room_outbox (id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at) values (?, 1, 'chat_report', null, '{}', ?, 0, ?, ?)`, `${ROOM_ID}:999`, T0, T0 + HOUR * 2, T0 + HOUR)
    const runtime = open()
    // An hour later the lobby starts the draft on its own: the answer would grow the room past that.
    const [applied] = await runtime.deliver(recorder(down).send, () => T0 + HOUR)
    expect(applied).toMatchObject({ committed: false, error: 'room-storage-full' })
    expect(runtime.outbox()).toEqual([])
    expect(logs).toContainEqual({ level: 'error', message: 'room-input-refused', data: expect.objectContaining({ input: 'effect_result', error: 'room-storage-full' }) })
  })

  it('sends, at the alarm after the window, the read a gift_sync inside it left due: the tab closed, no other input', async () => {
    const room = lobbyOfThree()
    const { runtime, open } = runtimeOf(room)
    let now = T0 + 1000
    const giftRows = () => runtime.outbox().filter((row) => row.kind === 'gift_sync')
    // The first read goes out before the payment lands, and finds nothing.
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000111', 'gift_sync', {}), now)
    const gift = { id: '0123456789abcdef0123456789abcdef', at: now + 2_000, payerUserId: U.ana, recipientUserId: U.bia, tier: 'member' }
    let paid = false
    const { sent, send } = recorder((envelope) => envelope.kind === 'gift_sync' ? { status: 'answered', ok: true, result: { gifts: paid ? [gift] : [] } } : { status: 'answered', ok: true })
    await runtime.deliver(send, () => now)
    expect(sent.filter((envelope) => envelope.kind === 'gift_sync')).toHaveLength(1)
    // Paid: the client asks inside the window, then the tab closes.
    paid = true
    now += 3_000
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000112', 'gift_sync', {}), now)
    expect(giftRows()).toEqual([])
    runtime.input({ type: 'disconnect', socketId: 'socket-ana' }, now)
    const due = T0 + 1000 + ROOM_GIFT_SYNC_MIN_MS
    // The mark is stored: the room that wakes from storage asks for the alarm at its time.
    const woken = open()
    expect(woken.state()!.giftSync).toMatchObject({ dueAt: due })
    expect(woken.nextAlarm(now)).toBe(due)
    // The alarm, the only input: the read goes out and its answer shows the gift.
    expect(woken.input({ type: 'alarm' }, due)).toMatchObject({ committed: true })
    expect(woken.outbox().filter((row) => row.kind === 'gift_sync')).toHaveLength(1)
    now = due
    const applied = await woken.deliver(send, () => now)
    expect(sent.filter((envelope) => envelope.kind === 'gift_sync')).toHaveLength(2)
    expect(woken.state()!.gifts).toEqual([gift])
    expect(applied.flatMap((entry) => entry.events).filter((event) => event.event === 'gift').map((event) => event.data)).toEqual([
      { giftEvents: [{ id: gift.id, at: new Date(gift.at).toISOString(), payerName: 'Ana', recipientName: 'Bia', tier: 'member' }] },
    ])
    expect(woken.state()!.giftSync).toEqual({ effectId: null, at: due })
  })

  it('sets the alarm at the earlier of the reducer deadline and the outbox', async () => {
    const room = new Room(4)
    room.connect('ana')
    const { runtime } = runtimeOf(room)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000071', 'join_seat', {}), T0 + 1000)
    // A new row is due at once.
    expect(runtime.nextAlarm(T0 + 1000)).toBe(T0 + 1000)
    await runtime.deliver(recorder(down).send, () => T0 + 1000)
    const deadline = roomDeadline(runtime.state()!, T0 + 1000)!
    expect(runtime.nextAlarm(T0 + 1000)).toBe(Math.min(deadline, T0 + 3000))
  })

  it('reads the answer that came over the wire: anything it cannot read is a retry and keeps the row', async () => {
    expect(roomDeliveryOf({ status: 'answered', ok: true })).toEqual({ status: 'answered', ok: true })
    expect(roomDeliveryOf({ status: 'answered', ok: false, error: 'chat-ban-refused', result: { a: 1 }, extra: 1 }))
      .toEqual({ status: 'answered', ok: false, error: 'chat-ban-refused', result: { a: 1 } })
    // An error that is not a code is left out; the decision (ok) stands.
    expect(roomDeliveryOf({ status: 'answered', ok: false, error: 'Has Spaces' })).toEqual({ status: 'answered', ok: false })
    expect(roomDeliveryOf({ status: 'retry', error: 'db-unavailable' })).toEqual({ status: 'retry', error: 'db-unavailable' })
    expect(roomDeliveryOf({ status: 'retry', error: 'x'.repeat(65) })).toEqual({ status: 'retry', error: 'other' })
    for (const bad of [null, undefined, 'ok', [], {}, { status: 'answered' }, { status: 'answered', ok: 'true' }, { status: 'answered', ok: 1 },
      { status: 'answered', ok: true, result: [] }, { status: 'answered', ok: true, result: null }, { status: 'done', ok: true },
      Object.create({ status: 'answered', ok: false })]) {
      expect(roomDeliveryOf(bad)).toEqual({ status: 'retry', error: 'bad-answer' })
    }

    const room = new Room(4)
    room.connect('ana')
    const { runtime, logs } = runtimeOf(room)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000091', 'join_seat', {}), T0 + 1000)
    const [row] = runtime.outbox()
    // A sink of another version answers something else, or `ok: false` without saying it decided:
    // the row is not deleted.
    for (const [index, garbage] of [{ status: 'answered' }, { ok: false }, 'answered', null].entries()) {
      const now = T0 + 1000 + index * HOUR
      await runtime.deliver(async () => garbage, () => now)
      expect(runtime.outbox()).toEqual([{ ...row, attempts: index + 1, nextAt: now + roomOutboxRetryDelay(index, row.createdAt, now) }])
    }
    expect(logs.filter((entry) => entry.message === 'effect-retry').map((entry) => entry.data.error)).toEqual(['bad-answer', 'bad-answer', 'bad-answer', 'bad-answer'])
  })

  it('mp-api reads every envelope the runtime sends: the directory kinds and the results are applied', async () => {
    const lines: Record<string, unknown>[] = []
    const queries: unknown[][] = []
    // mp-api's sink with a database that writes every statement: the directory's answer, and the
    // settlement writer's (a new settlement row, every result row written).
    const unsafe = async (text: string, params: unknown[] = []) => {
      queries.push(params)
      if (/insert into public\.multiplayer_room_settlements/.test(text)) return [{ room_id: params[0] }]
      if (/insert into public\.multiplayer_results/.test(text)) return (JSON.parse(params[0] as string) as { user_id: string }[]).map((row, index) => ({ id: `r${index}`, user_id: row.user_id, server_verified: true }))
      if (/set result_count =/.test(text)) return [{ result_count: 1 }]
      if (/multiplayer_room_directory|multiplayer_room_members/.test(text)) return [{ in_directory: 1, written: 1 }]
      return []
    }
    const sink = async (envelope: RoomOutboxEnvelope) => applyRoomEffect(structuredClone(envelope), {
      openDb: () => ({ sql: { unsafe, begin: async (fn) => fn({ unsafe }) }, close: async () => {} }),
      log: (line) => lines.push(line),
    })
    const { sent, send } = recorder(() => down())
    const both = async (envelope: RoomOutboxEnvelope) => { await send(envelope); return sink(envelope) }

    const lobby = new Room(4)
    lobby.connect('ana')
    const seats = runtimeOf(lobby)
    seats.runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000092', 'join_seat', {}), T0 + 1000)
    await seats.runtime.deliver(both, () => T0 + 1000)
    seats.runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000093', 'leave', {}), T0 + 2000)
    await seats.runtime.deliver(both, () => T0 + 2000)
    expect(seats.runtime.outbox()).toEqual([])

    const live = liveLastRound()
    const finish = runtimeOf(live)
    finish.runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000094', 'ready', { round: 1 }), END)
    await finish.runtime.deliver(both, () => END)

    expect([...new Set(sent.map((envelope) => envelope.kind))].sort()).toEqual(['room_results', 'room_status', 'seat_claimed', 'seat_released'])
    for (const envelope of sent) {
      const parsed = parseRoomEffectEnvelope(structuredClone(envelope))
      expect(parsed, envelope.kind).toMatchObject({ ok: true, envelope: { id: envelope.id, seq: envelope.seq, roomCode: envelope.roomCode } })
    }
    // The finished room's status reached the SQL with its code, and its results their settlement row.
    expect(queries).toContainEqual([ROOM_ID, live.state.code, 'finished', expect.any(String), String(END), 'complete', expect.any(String)])
    expect(queries.some((params) => params[0] === ROOM_ID && params[1] === live.state.code && /^[0-9a-f]{64}$/.test(String(params[2])))).toBe(true)
    expect(finish.runtime.outbox()).toEqual([])
    expect(lines.map((line) => line.outcome)).toEqual(sent.map((envelope) => (envelope.kind === 'room_results' ? 'settled' : 'applied')))
  })

  it('the send gives up a slow call, and a room without the binding keeps every row', async () => {
    const room = new Room(4)
    room.connect('ana')
    const { runtime, logs } = runtimeOf(room)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000095', 'join_seat', {}), T0 + 1000)
    const [row] = runtime.outbox()
    const errors = () => logs.filter((entry) => entry.message === 'effect-retry').map((entry) => entry.data.error)

    await runtime.deliver(roomSendTo(undefined), () => T0 + 1000)
    expect(errors()).toEqual(['sink-unavailable'])

    // A call that never answers, and one that fails after the room stopped waiting for it.
    const calls: RoomOutboxEnvelope[] = []
    let failLate: (error: Error) => void = () => {}
    const hanging = { apply: (envelope: RoomOutboxEnvelope) => { calls.push(envelope); return new Promise<unknown>((_, reject) => { failLate = reject }) } }
    const started = Date.now()
    await runtime.deliver(roomSendTo(hanging, 30), () => T0 + HOUR)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(calls.map((envelope) => envelope.id)).toEqual([row.id])
    expect(errors()).toEqual(['sink-unavailable', 'send-timeout'])
    failLate(new Error('late'))
    await new Promise((done) => setTimeout(done, 0))

    // A binding that throws at once, or rejects: the same retry, the row stays.
    await runtime.deliver(roomSendTo({ apply: () => { throw new Error('no such entrypoint') } }), () => T0 + 2 * HOUR)
    await runtime.deliver(roomSendTo({ apply: async () => { throw new Error('mp-api down') } }), () => T0 + 3 * HOUR)
    expect(errors()).toEqual(['sink-unavailable', 'send-timeout', 'send-failed', 'send-failed'])
    expect(runtime.outbox()).toMatchObject([{ id: row.id, attempts: 4 }])

    // An answer in time is the answer.
    const applied = await runtime.deliver(roomSendTo({ apply: async () => ({ status: 'answered', ok: true }) }), () => T0 + 4 * HOUR)
    expect(applied[0]).toMatchObject({ committed: true, error: null })
    expect(runtime.outbox().map((entry) => entry.id)).not.toContain(row.id)
    // The default wait is the one the drain plans with.
    expect(ROOM_EFFECT_CALL_MS).toBe(5000)
  })

  it('starts no call that could still be on the wire at the game\'s next step, and waits for that step', async () => {
    const room = lobbyOfThree()
    const { runtime } = runtimeOf(room)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000096', 'leave', {}), T0 + 1000)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000097', 'join_seat', {}), T0 + 1000)
    // The lobby's own start: a step of the game.
    const step = roomGameDeadline(runtime.state()!, T0 + 1000)!
    expect(step).toBe(runtime.state()!.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS)
    expect(step).toBeGreaterThan(T0 + 1000 + 2 * ROOM_EFFECT_CALL_MS)
    const { sent, send } = recorder(down)

    // One millisecond too close: nothing goes out, the row stays untouched and the alarm is asked
    // for the step, not for now (it would fire again and again until then).
    const close = step - ROOM_EFFECT_CALL_MS + 1
    expect(await runtime.deliver(send, () => close)).toEqual([])
    expect(sent).toEqual([])
    expect(runtime.outbox()).toMatchObject([{ attempts: 0, nextAt: T0 + 1000 }])
    expect(runtime.nextAlarm(close)).toBe(step)
    expect(runtime.nextAlarm(step - 1)).toBe(step)

    // With exactly the time of one call left, it goes.
    const enough = step - ROOM_EFFECT_CALL_MS
    expect(runtime.nextAlarm(enough)).toBe(enough)
    await runtime.deliver(send, () => enough)
    expect(sent).toHaveLength(1)
    // Its retry falls inside the held stretch: it waits for the step too.
    expect(runtime.outbox()).toMatchObject([{ attempts: 1, nextAt: enough + 2000 }])
    expect(runtime.nextAlarm(enough + 2000)).toBe(step)

    // At the step the alarm runs it first (the lobby starts the draft); then the row goes out.
    runtime.input({ type: 'alarm' }, step)
    expect(runtime.state()!.status).toBe('drafting')
    const after = roomGameDeadline(runtime.state()!, step)
    expect(after).toBe(step + ROOM_DRAFT_SWEEP_MS)
    expect(runtime.nextAlarm(step)).toBe(step)
    await runtime.deliver(send, () => step)
    expect(sent.map((envelope) => envelope.id)).toContain(sent[0].id)
    expect(sent.filter((envelope) => envelope.id === sent[0].id).map((envelope) => envelope.attempt)).toEqual([1, 2])
  })

  it('a mark that is not a step of the game holds no call: a seat going stale, a command waiting for mp-api', async () => {
    // A lobby whose next mark is a seat's, minutes before its own start.
    const room = new Room(4)
    room.connect('ana')
    const { runtime } = runtimeOf(room)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000098', 'join_seat', {}), T0 + 1000)
    runtime.input({ type: 'disconnect', socketId: 'socket-ana' }, T0 + 2000)
    const mark = roomDeadline(runtime.state()!, T0 + 2000)!
    // A seat stops counting as online in the lobby: long before the lobby's own start.
    expect(runtime.state()!.seats.map((seat) => seat.lastSeenAt + ROOM_LOBBY_ONLINE_MS)).toContain(mark)
    expect(roomGameDeadline(runtime.state()!, T0 + 2000)).toBeGreaterThan(mark + ROOM_EFFECT_CALL_MS)
    const { sent, send } = recorder(() => ({ status: 'answered', ok: true }))
    const close = mark - 1
    expect(runtime.nextAlarm(close)).toBe(close)
    await runtime.deliver(send, () => close)
    expect(sent.length).toBeGreaterThan(0)
    expect(runtime.outbox()).toEqual([])

    // A report waits for mp-api: its timeout is a mark of the reducer, one millisecond away, and
    // the row of another effect still goes out.
    const lobby = lobbyOfThree()
    lobby.cmd('ana', 'chat_send', { clientMessageId: 'msg-hold-0001', body: 'linha' })
    const line = lobby.state.chat.at(-1)!
    const opened = runtimeOf(lobby)
    opened.runtime.input(cmd('bia', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099', 'chat_report', { messageId: line.id, reason: 'spam' }), T0 + 1000)
    const stuck = recorder((envelope) => (envelope.kind === 'chat_report' ? down() : { status: 'answered', ok: true }))
    await opened.runtime.deliver(stuck.send, () => T0 + 1000)
    const timeout = T0 + 1000 + ROOM_EFFECT_TIMEOUT_MS
    expect(roomDeadline(opened.runtime.state()!, timeout - 1)).toBe(timeout)
    opened.runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-00000000009a', 'leave', {}), timeout - 1)
    expect(opened.runtime.nextAlarm(timeout - 1)).toBe(timeout - 1)
    await opened.runtime.deliver(stuck.send, () => timeout - 1)
    expect(stuck.sent.at(-1)).toMatchObject({ kind: 'seat_released' })
    expect(opened.runtime.outbox().map((row) => row.kind)).toEqual(['chat_report'])
  })

  // The room as RoomDO drives it (workers/mp-rooms/src/index.ts): the alarm at `nextAlarm` runs the
  // reducer's step and then the drain, and the commands of the sockets come in between. A call
  // takes `latency` of the clock, so a step that came due during one runs late, and shows.
  function driven(runtime: RoomRuntime, start: number, latency: number, answer: (envelope: RoomOutboxEnvelope, now: number) => RoomDelivery) {
    const clock = { now: start }
    const calls: { id: string; kind: string; attempt: number; at: number }[] = []
    const acks: (RoomApplied['acks'][number] & { at: number })[] = []
    const steps: { mark: number; ranAt: number }[] = []
    const queue: { at: number; input: RoomInput }[] = []
    const take = (applied: RoomApplied) => { for (const ack of applied.acks) acks.push({ ...ack, at: clock.now }) }
    const send = async (envelope: RoomOutboxEnvelope) => {
      calls.push({ id: envelope.id, kind: envelope.kind, attempt: envelope.attempt, at: clock.now })
      const delivery = answer(envelope, clock.now)
      clock.now += latency
      return delivery
    }
    const run = async (until: number) => {
      // Bounded: a step that made no progress would spin here for ever.
      for (let turn = 0; turn < 20_000; turn += 1) {
        const alarmAt = runtime.nextAlarm(clock.now)
        const cmdAt = queue.length > 0 ? Math.max(queue[0].at, clock.now) : Infinity
        const at = Math.min(alarmAt ?? Infinity, cmdAt)
        if (at > until) return
        const mark = roomGameDeadline(runtime.state()!, clock.now - 1)
        clock.now = Math.max(clock.now, at)
        if (mark != null && clock.now >= mark) steps.push({ mark, ranAt: clock.now })
        if (alarmAt != null && alarmAt <= cmdAt) {
          take(runtime.input({ type: 'alarm' }, clock.now))
          await runtime.deliver(send, () => clock.now, take)
        } else {
          take(runtime.input(queue.shift()!.input, clock.now))
        }
      }
      throw new Error('the driven room did not reach its time')
    }
    return { clock, calls, acks, steps, queue, run }
  }

  it('commands that wait for mp-api, one timeout every 4 s from three accounts, hold neither the results of the room nor a new report, and no step of the game runs late', async () => {
    const room = lobbyOfThree()
    room.h.rounds = 1
    const who = ['creator', 'ana', 'bia'] as const
    // Ten lines to report: two per seat every 10 s (the chat's own limit).
    for (const [batch, at] of [0, 10_000].entries()) {
      room.at(at)
      for (const name of who) for (const n of [0, 1]) room.cmd(name, 'chat_send', { clientMessageId: `msg-s1-${batch}${name}${n}`, body: `linha ${batch} ${name} ${n}` })
    }
    const lines = room.state.chat.map((line) => line.id)
    expect(lines.length).toBeGreaterThanOrEqual(10)
    const { runtime, logs } = runtimeOf(room)

    const R0 = T0 + 20_000
    const UP = R0 + 57_000
    const points = () => Object.fromEntries(runtime.state()!.seats.filter((seat) => seat.userId != null && !seat.isCpu).map((seat) => [seat.id, 7]))
    // mp-api is away for the first minute. Back, it takes every effect in 300 ms.
    const room1 = driven(runtime, T0 + 10_000, 300, (envelope, now) => {
      if (now < UP) return down()
      return envelope.kind === 'room_results' ? { status: 'answered', ok: true, result: { rankingPointsByPlayerId: points() } } : { status: 'answered', ok: true }
    })
    // One report every 4 s, the three accounts in turn, for two minutes: each account keeps as
    // many waiting as the room lets it (five), and sends the next as the oldest times out.
    const reportId = (index: number) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, '0')}`
    const reports = Array.from({ length: 30 }, (_, index) => ({ id: reportId(index), at: R0 + index * 4000, who: who[index % 3], line: lines[Math.floor(index / 3)] }))
    for (const report of reports) room1.queue.push({ at: report.at, input: cmd(report.who, report.id, 'chat_report', { messageId: report.line, reason: 'spam' }) })
    // Meanwhile the game goes on: the draft is confirmed at R0 + 48 s, so the kickoff, the end of
    // the only round and the end of its ready window (the room finishes there) fall among the timeouts.
    const CONFIRMED = R0 + 48_500
    room1.queue.push({ at: CONFIRMED, input: cmd('creator', 'cccccccc-cccc-4ccc-8ccc-000000000001', 'start_draft', {}) })
    for (const [index, name] of who.entries()) room1.queue.push({ at: CONFIRMED, input: cmd(name, `cccccccc-cccc-4ccc-8ccc-00000000001${index}`, 'confirm_draft', CONFIRM) })
    room1.queue.sort((a, b) => a.at - b.at)

    await room1.run(R0 + 4 * MINUTE)

    // (A command that arrives during a call is taken right after it here; in RoomDO it would not wait.)
    const confirmedAt = room1.acks.find((ack) => ack.id === 'cccccccc-cccc-4ccc-8ccc-000000000012')!.at
    expect(confirmedAt - CONFIRMED).toBeLessThanOrEqual(2 * 300)
    const KICKOFF = confirmedAt + ROOM_ROUND_START_TIMEOUT_MS
    const ROUND_END = KICKOFF + FAKE_BROADCAST_MS
    const FINISH = ROUND_END + ROOM_ROUND_READY_TIMEOUT_MS

    // Every report was accepted by the room (none refused for a full queue or a slot not yet free).
    const refused = room1.acks.filter((ack) => !ack.ok && ack.error !== 'effect-timeout')
    expect(refused).toEqual([])
    // The reports mp-api never got in their minute did time out, one every 4 s: the marks that
    // used to hold the drain. They are all from before mp-api was back.
    const timedOut = room1.acks.filter((ack) => ack.error === 'effect-timeout')
    expect(timedOut.length).toBeGreaterThanOrEqual(10)
    // (A timeout that came due during a call runs right after it: it is not a step of the game.)
    const lateBy = timedOut.map((ack, index) => ack.at - (R0 + ROOM_EFFECT_TIMEOUT_MS + index * 4000))
    expect(Math.min(...lateBy)).toBe(0)
    expect(Math.max(...lateBy)).toBeLessThanOrEqual(2 * 300)
    const sentAt = new Map(reports.map((report) => [report.id, report.at]))
    for (const ack of timedOut) expect(sentAt.get(ack.id)!).toBeLessThan(UP - 10_000)
    // Every report sent with mp-api back was answered, within a call's wait of a step of the game.
    const later = reports.filter((report) => report.at >= UP)
    expect(later).toHaveLength(15)
    for (const report of later) {
      const ack = room1.acks.find((entry) => entry.id === report.id)!
      expect(ack, report.id).toMatchObject({ ok: true })
      expect(ack.at - report.at, report.id).toBeLessThanOrEqual(ROOM_EFFECT_CALL_MS + 3 * 300)
    }
    // The room finished at the end of the ready window and its results left in that same alarm.
    expect(runtime.state()).toMatchObject({ status: 'finished', finishReason: 'complete', finishedAt: FINISH })
    const results = room1.calls.filter((call) => call.kind === 'room_results')
    expect(results).toHaveLength(1)
    expect(results[0].at).toBeGreaterThanOrEqual(FINISH)
    expect(results[0].at - FINISH).toBeLessThanOrEqual(3 * 300)
    expect(runtime.state()!.results!.points).toEqual(points())
    expect(runtime.outbox()).toEqual([])
    // The three steps of the game ran at their own time, and no call started inside the wait of
    // one before any of them.
    expect(room1.steps).toEqual([KICKOFF, ROUND_END, FINISH].map((mark) => ({ mark, ranAt: mark })))
    for (const mark of [KICKOFF, ROUND_END, FINISH]) {
      expect(room1.calls.filter((call) => call.at < mark && call.at + ROOM_EFFECT_CALL_MS > mark)).toEqual([])
    }
    expect(logs.filter((entry) => entry.message === 'drain-hold-limit')).toEqual([])
  })

  // The QA of #307 (t_5ebba0c9): three accounts reporting every 4.2 s kept a pending-command
  // deadline within 5 s at all times, and a seat taken at t0 + 71.5 s reached Postgres 110.7 s
  // later. The limit now: a directory effect waits for no mark but a step of the game, so it
  // leaves in the drain after its commit (one call of mp-api); a step of the game can hold it for
  // ROOM_DRAIN_HOLD_MAX_MS at most (the test below).
  it('the QA case of #307: three accounts reporting every 4.2 s no longer hold a seat effect (110.7 s before)', async () => {
    const room = lobbyOfThree()
    const who = ['creator', 'ana', 'bia'] as const
    for (const [batch, at] of [0, 10_000].entries()) {
      room.at(at)
      for (const name of who) for (const n of [0, 1]) room.cmd(name, 'chat_send', { clientMessageId: `msg-qa-${batch}${name}${n}`, body: `linha ${batch} ${name} ${n}` })
    }
    const lines = room.state.chat.map((line) => line.id)
    const { runtime } = runtimeOf(room)
    const R0 = T0 + 20_000
    // mp-api is up and quick; as in this part of the sink, it answers a chat effect retry.
    const LATENCY = 30
    const qa = driven(runtime, R0, LATENCY, (envelope) => (envelope.kind === 'chat_report' ? { status: 'retry', error: 'effect-kind-unsupported' } : { status: 'answered', ok: true }))
    const reportId = (index: number) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, '0')}`
    const reports = Array.from({ length: 30 }, (_, index) => ({ id: reportId(index), at: R0 + Math.round(index * 4200), who: who[index % 3], line: lines[Math.floor(index / 3)] }))
    for (const report of reports) qa.queue.push({ at: report.at, input: cmd(report.who, report.id, 'chat_report', { messageId: report.line, reason: 'spam' }) })
    const SEAT_AT = R0 + 71_500
    qa.queue.push({ at: SEAT_AT - 500, input: { type: 'connect', actor: actor('carla') } as RoomInput })
    qa.queue.push({ at: SEAT_AT, input: cmd('carla', 'dddddddd-dddd-4ddd-8ddd-000000000001', 'join_seat', {}) })
    qa.queue.sort((a, b) => a.at - b.at)

    await qa.run(R0 + 4 * MINUTE)

    // The reports did keep a deadline within 5 s the whole time: each timed out at its own 60 s.
    const timedOut = qa.acks.filter((ack) => ack.error === 'effect-timeout')
    expect(timedOut.length).toBeGreaterThanOrEqual(15)
    const sentAt = new Map(reports.map((report) => [report.id, report.at]))
    for (const ack of timedOut) expect(ack.at - sentAt.get(ack.id)! - ROOM_EFFECT_TIMEOUT_MS, ack.id).toBeLessThanOrEqual(LATENCY)
    // Carla's seat: taken at SEAT_AT, sent to mp-api in the drain that follows its commit.
    expect(qa.acks.find((ack) => ack.id === 'dddddddd-dddd-4ddd-8ddd-000000000001')).toMatchObject({ ok: true, at: SEAT_AT })
    const carla = runtime.state()!.seats.find((seat) => seat.userId === U.carla)!
    const claims = qa.calls.filter((call) => call.kind === 'seat_claimed' && call.at >= SEAT_AT)
    expect(claims.length).toBeGreaterThan(0)
    const lag = claims[0].at - SEAT_AT
    // 110.7 s in the QA of #307; now inside one call of mp-api, far inside ROOM_DRAIN_HOLD_MAX_MS.
    expect(lag).toBeLessThanOrEqual(ROOM_EFFECT_CALL_MS)
    expect(lag).toBeLessThan(ROOM_DRAIN_HOLD_MAX_MS)
    expect(carla).toBeDefined()
    // And no directory effect of the room waited longer than that at any time.
    expect(runtime.outbox().filter((row) => row.kind !== 'chat_report')).toEqual([])
  })

  it('no stretch of holds outlasts its limit: one call goes out, the alarm is asked for it, and the next row waits again', async () => {
    const room = lobbyOfThree()
    // The lobby's own start fails every time: the room tries again every 30 s.
    room.h.draftResult = () => ({ ok: false, error: 'pool-unavailable' })
    const { runtime, logs } = runtimeOf(room)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000c1', 'leave', {}), T0 + 1000)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000c2', 'join_seat', {}), T0 + 1000)
    runtime.input(cmd('bia', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000c3', 'leave', {}), T0 + 1000)
    expect(runtime.outbox().map((row) => row.coalesceKey)).toEqual([`seat:${U.ana}`, `seat:${U.bia}`])
    const { sent, send } = recorder(() => ({ status: 'answered', ok: true }))
    const first = roomGameDeadline(runtime.state()!, T0 + 1000)!

    // A drain that only ever runs inside the wait before a step (as it would if the steps of the
    // game came closer than a call): held, and the alarm is asked for the step.
    const held = first - 4000
    expect(await runtime.deliver(send, () => held)).toEqual([])
    expect(runtime.nextAlarm(held)).toBe(first)
    runtime.input({ type: 'alarm' }, first)
    expect(runtime.state()!.status).toBe('lobby')
    const second = roomGameDeadline(runtime.state()!, first)!
    expect(second).toBe(first + ROOM_AUTO_START_RETRY_MS)
    // Still inside the limit, counted from the first hold.
    const again = held + ROOM_DRAIN_HOLD_MAX_MS - 1
    expect(again).toBeGreaterThan(second - ROOM_EFFECT_CALL_MS)
    expect(await runtime.deliver(send, () => again)).toEqual([])
    expect(sent).toEqual([])
    // The alarm is asked for the end of the stretch when that comes before the step.
    expect(runtime.nextAlarm(again)).toBe(held + ROOM_DRAIN_HOLD_MAX_MS)
    expect(held + ROOM_DRAIN_HOLD_MAX_MS).toBeLessThan(second)

    // At the limit one row goes, and only one: the next waits for the step, in a new stretch.
    const limit = held + ROOM_DRAIN_HOLD_MAX_MS
    expect(runtime.nextAlarm(limit)).toBe(limit)
    await runtime.deliver(send, () => limit)
    expect(sent.map((envelope) => envelope.effect.kind)).toEqual(['seat_claimed'])
    expect(runtime.outbox().map((row) => row.coalesceKey)).toEqual([`seat:${U.bia}`])
    expect(logs.filter((entry) => entry.message === 'drain-hold-limit')).toEqual([{ level: 'warn', message: 'drain-hold-limit', data: { heldMs: ROOM_DRAIN_HOLD_MAX_MS } }])
    expect(runtime.nextAlarm(limit)).toBe(second)

    // A drain that is not held ends the stretch: the next hold counts from its own start.
    runtime.input({ type: 'alarm' }, second)
    await runtime.deliver(send, () => second)
    expect(runtime.outbox()).toEqual([])
    runtime.input(cmd('bia', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000c4', 'join_seat', {}), second)
    const third = roomGameDeadline(runtime.state()!, second)!
    expect(await runtime.deliver(send, () => third - 1000)).toEqual([])
    expect(runtime.nextAlarm(third - 1000)).toBe(third)
    expect(logs.filter((entry) => entry.message === 'drain-hold-limit')).toHaveLength(1)
  })

  it('a stretch of holds ends when nothing is due any more: a later row is held from its own start', async () => {
    const room = lobbyOfThree()
    room.h.draftResult = () => ({ ok: false, error: 'pool-unavailable' })
    const { runtime, storage, logs } = runtimeOf(room)
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000d1', 'leave', {}), T0 + 1000)
    const { sent, send } = recorder(() => ({ status: 'answered', ok: true }))
    const first = roomGameDeadline(runtime.state()!, T0 + 1000)!
    expect(await runtime.deliver(send, () => first - 4000)).toEqual([])
    // The row goes another way (here: deleted), and the alarm drains with nothing due.
    storage.sql.exec('delete from room_outbox')
    await runtime.deliver(send, () => first - 3000)
    runtime.input({ type: 'alarm' }, first)
    const second = roomGameDeadline(runtime.state()!, first)!
    // More than the limit after that first hold, a new row comes due inside the wait before a step.
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000d2', 'join_seat', {}), second - 1000)
    expect(second - 1000 - (first - 4000)).toBeGreaterThan(ROOM_DRAIN_HOLD_MAX_MS)
    expect(await runtime.deliver(send, () => second - 1000)).toEqual([])
    expect(sent).toEqual([])
    expect(logs.filter((entry) => entry.message === 'drain-hold-limit')).toEqual([])
  })

  it('the steps of the game, status by status: the only marks that hold the drain', () => {
    const room = lobbyOfThree()
    room.h.rounds = 2
    const game = () => roomGameDeadline(room.state, room.now)
    const any = () => roomDeadline(room.state, room.now)
    const lobbyStart = room.state.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS
    expect(game()).toBe(lobbyStart)
    // A report that waits for mp-api and a seat that dropped add marks, never a step of the game.
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-step-0001', body: 'linha' })
    room.cmd('bia', 'chat_report', { messageId: room.state.chat.at(-1)!.id, reason: 'spam' })
    room.disconnect('bia')
    expect(any()).toBe(room.now + ROOM_EFFECT_TIMEOUT_MS)
    expect(game()).toBe(lobbyStart)
    // A start that failed is tried again later: that is the step then.
    room.h.draftResult = () => ({ ok: false, error: 'pool-unavailable' })
    room.at(lobbyStart - T0).alarm()
    expect(game()).toBe(lobbyStart + ROOM_AUTO_START_RETRY_MS)
    room.h.draftResult = null
    room.connect('bia')
    room.cmd('creator', 'start_draft', {})
    expect(game()).toBe(room.state.startedAt! + ROOM_DRAFT_SWEEP_MS)
    confirmAll(room, ['creator', 'ana', 'bia'])
    const kickoff = room.now + ROOM_ROUND_START_TIMEOUT_MS
    expect(room.state.status).toBe('ready')
    expect(game()).toBe(kickoff)
    room.at(kickoff - T0).alarm()
    expect(room.state.status).toBe('live')
    // The end of the broadcast, then the end of its ready window.
    expect(game()).toBe(kickoff + FAKE_BROADCAST_MS)
    room.at(kickoff + FAKE_BROADCAST_MS - T0).alarm()
    expect(game()).toBe(kickoff + FAKE_BROADCAST_MS + ROOM_ROUND_READY_TIMEOUT_MS)
    // Never later than the reducer's own next mark, and never in the past.
    expect(any()).toBeLessThanOrEqual(game()!)
    expect(roomGameDeadline(room.state, kickoff + FAKE_BROADCAST_MS + ROOM_ROUND_READY_TIMEOUT_MS)).toBeNull()
    // A finished room has none, whatever still waits for mp-api.
    room.h.rounds = 1
    const last = liveLastRound()
    last.cmd('ana', 'chat_send', { clientMessageId: 'msg-step-0002', body: 'linha' })
    last.cmd('bia', 'chat_report', { messageId: last.state.chat.at(-1)!.id, reason: 'spam' })
    last.cmd('ana', 'ready', { round: 1 })
    expect(last.state.status).toBe('finished')
    expect(roomDeadline(last.state, last.now)).toBe(last.now + ROOM_EFFECT_TIMEOUT_MS)
    expect(roomGameDeadline(last.state, last.now)).toBeNull()
  })

  it('one drain stops after its budget and leaves the rest due, and hands every answer over as it lands', async () => {
    const room = new Room(8)
    for (const who of ['ana', 'bia', 'carla', 'mod'] as const) room.connect(who)
    const { runtime } = runtimeOf(room)
    for (const [index, who] of (['ana', 'bia', 'carla', 'mod'] as const).entries()) {
      runtime.input(cmd(who, `aaaaaaaa-aaaa-4aaa-8aaa-0000000000a${index}`, 'join_seat', {}), T0 + 1000)
    }
    const waiting = runtime.outbox().length
    expect(waiting).toBeGreaterThanOrEqual(4)
    // Every call takes the whole 5 s (a slow mp-api): the second starts at 5 s, and at 10 s the
    // budget is spent.
    let now = T0 + 1000
    const sent: string[] = []
    const seen: number[] = []
    const send = async (envelope: RoomOutboxEnvelope): Promise<RoomDelivery> => {
      sent.push(envelope.id)
      now += ROOM_EFFECT_CALL_MS
      return { status: 'answered', ok: true }
    }
    const applied = await runtime.deliver(send, () => now, () => seen.push(sent.length))
    expect(ROOM_DRAIN_BUDGET_MS).toBe(2 * ROOM_EFFECT_CALL_MS)
    expect(sent).toHaveLength(2)
    // `each` ran once per answer, right after it and before the next call.
    expect(seen).toEqual([1, 2])
    expect(applied).toHaveLength(2)
    expect(runtime.outbox()).toHaveLength(waiting - 2)
    // What is left is due: the alarm comes back at once and the next drain goes on.
    expect(runtime.nextAlarm(now)).toBe(now)
    await runtime.deliver(send, () => now)
    expect(sent).toHaveLength(4)
    expect(runtime.outbox()).toHaveLength(waiting - 4)
  })

  // mp-api's sink over a stand-in for the two tables that keeps what the real statements keep: the
  // newest sequence per member and per room (the statements themselves run against Postgres in
  // tests/deno/mpRoomEffectsDb.ts). `fails` makes the database refuse an effect.
  function directorySink(fails: (envelope: RoomOutboxEnvelope) => boolean = () => false) {
    const members = new Map<string, { seq: number; active: boolean }>()
    const rooms = new Map<string, { seq: number; status: string }>()
    const lines: Record<string, unknown>[] = []
    let writes = 0
    const newer = <T extends { seq: number }>(map: Map<string, T>, key: string, row: T): boolean => {
      if ((map.get(key)?.seq ?? 0) >= row.seq) return false
      map.set(key, row)
      writes += 1
      return true
    }
    const apply = (envelope: RoomOutboxEnvelope) => applyRoomEffect(structuredClone(envelope), {
      openDb: () => ({
        sql: {
          unsafe: async (text: string, params: unknown[] = []) => {
            if (fails(envelope)) throw Object.assign(new Error('canceling statement due to statement timeout'), { name: 'PostgresError', code: '57014' })
            if (text === SEAT_EFFECT_SQL) {
              const written = newer(members, `${params[0]}|${params[1]}`, { seq: Number(params[4]), active: params[3] === 'true' })
              return [{ in_directory: 1, written: written ? 1 : 0 }]
            }
            if (text === STATUS_EFFECT_SQL) return newer(rooms, String(params[0]), { seq: Number(params[6]), status: String(params[2]) }) ? [{ written: 1 }] : []
            throw new Error('a statement the stand-in does not know')
          },
          begin: async () => { throw new Error('a directory effect opened a transaction') },
        },
        close: async () => {},
      }),
      log: (line) => lines.push(line),
    })
    return { apply, members, rooms, lines, writes: () => writes }
  }

  function threeSeatRows() {
    const room = new Room(8)
    const who = ['ana', 'bia', 'carla'] as const
    for (const entry of who) room.connect(entry)
    const opened = runtimeOf(room)
    for (const [index, entry] of who.entries()) opened.runtime.input(cmd(entry, `aaaaaaaa-aaaa-4aaa-8aaa-0000000000b${index}`, 'join_seat', {}), T0 + 1000)
    expect(opened.runtime.outbox().map((row) => row.coalesceKey)).toEqual(who.map((entry) => `seat:${U[entry]}`))
    return opened
  }

  it('an effect the database refuses does not hold the others: they are applied in the same drain, and it goes on its retry', async () => {
    const { runtime, logs } = threeSeatRows()
    let broken = true
    const sink = directorySink((envelope) => broken && 'userId' in envelope.effect && envelope.effect.userId === U.bia)
    await runtime.deliver(sink.apply, () => T0 + 1000)
    // Bia's row was refused by the database (the second of three): Ana's and Carla's are recorded and gone.
    expect(sink.lines.map((line) => [line.outcome, line.error ?? null])).toEqual([['applied', null], ['retry', 'db-error'], ['applied', null]])
    expect([...sink.members.keys()].sort()).toEqual([`${ROOM_ID}|${U.ana}`, `${ROOM_ID}|${U.carla}`].sort())
    expect(runtime.outbox()).toMatchObject([{ coalesceKey: `seat:${U.bia}`, attempts: 1, nextAt: T0 + 3000 }])
    expect(logs.filter((entry) => entry.message === 'effect-retry').map((entry) => entry.data.error)).toEqual(['db-error'])
    // Still refused at its retries, it never stops what comes after it: a new effect goes through.
    runtime.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000b8', 'leave', {}), T0 + 3000)
    await runtime.deliver(sink.apply, () => T0 + 3000)
    expect(sink.members.get(`${ROOM_ID}|${U.ana}`)).toMatchObject({ active: false })
    expect(runtime.outbox()).toMatchObject([{ coalesceKey: `seat:${U.bia}`, attempts: 2, nextAt: T0 + 13_000 }])
    // The database takes it again: recorded, the outbox is empty.
    broken = false
    await runtime.deliver(sink.apply, () => T0 + 13_000)
    expect(sink.members.get(`${ROOM_ID}|${U.bia}`)).toMatchObject({ active: true })
    expect(runtime.outbox()).toEqual([])
  })

  it('a lost answer, a call given up and a restart: mp-api gets the effect again and records it once', async () => {
    const { runtime, open, logs } = threeSeatRows()
    const sink = directorySink()
    const attempts: number[] = []
    // mp-api applies every effect; its answer to the room is lost the first time (the call fails
    // on the way back), and the second call is one the room gave up waiting for.
    let lost = 1
    const losing = async (envelope: RoomOutboxEnvelope) => {
      attempts.push(envelope.attempt)
      const answer = await sink.apply(envelope)
      if (lost > 0) throw new Error('connection lost')
      return answer
    }
    await runtime.deliver(losing, () => T0 + 1000)
    lost = 0
    expect(sink.writes()).toBe(3)
    expect(runtime.outbox().map((row) => row.attempts)).toEqual([1, 1, 1])
    expect(logs.filter((entry) => entry.message === 'effect-retry').map((entry) => entry.data.error)).toEqual(['send-failed', 'send-failed', 'send-failed'])

    // The room restarts before the retry: the rows are in storage, with their attempt recorded.
    const reopened = open()
    expect(reopened.outbox().map((row) => [row.attempts, row.nextAt])).toEqual([[1, T0 + 3000], [1, T0 + 3000], [1, T0 + 3000]])
    let release: () => void = () => {}
    const slow = { apply: async (envelope: RoomOutboxEnvelope) => { attempts.push(envelope.attempt); await new Promise<void>((done) => { release = done }); return sink.apply(envelope) } }
    await reopened.deliver(async (envelope) => (envelope.effect.kind === 'seat_claimed' && envelope.effect.userId === U.ana ? roomSendTo(slow, 20)(envelope) : losing(envelope)), () => T0 + 3000)
    // Ana's call was given up and lands after it; Bia's and Carla's were answered `unchanged`.
    expect(reopened.outbox()).toMatchObject([{ coalesceKey: `seat:${U.ana}`, attempts: 2 }])
    release()
    await new Promise((done) => setTimeout(done, 0))
    await reopened.deliver(losing, () => T0 + 13_000)
    expect(reopened.outbox()).toEqual([])
    // Three effects, seven calls in all, three rows written once each.
    expect(attempts).toEqual([1, 1, 1, 2, 2, 2, 3])
    expect(sink.writes()).toBe(3)
    expect(sink.lines.map((line) => line.outcome)).toEqual(['applied', 'applied', 'applied', 'unchanged', 'unchanged', 'unchanged', 'unchanged'])
    expect([...sink.members.values()]).toEqual([{ seq: expect.any(Number), active: true }, { seq: expect.any(Number), active: true }, { seq: expect.any(Number), active: true }])
  })
})

describe('room runtime: a ticket opens one socket', () => {
  const nonces = (db: DatabaseSync) => (db.prepare('select nonce, expires_at from room_ticket_nonce order by nonce').all() as { nonce: string; expires_at: number }[]).map((row) => [row.nonce, row.expires_at])
  const second = { ...actor('bia'), socketId: 'socket-bia-2' }
  const tk = (nonce: string, expiresAt: number, authVersion = 0) => ({ nonce, expiresAt, authVersion })

  it('stores the connect and the nonce of its ticket in one transaction, and refuses the nonce after that', () => {
    const room = lobbyOfThree()
    const { db, logs, runtime, open } = runtimeOf(room)
    const at = T0 + 1000
    const opened = runtime.connect(second, tk('nonce-one', at + HOUR), at)
    expect(opened).toMatchObject({ committed: true, error: null })
    expect(runtime.state()!.connections.map((entry) => entry.socketId)).toContain('socket-bia-2')
    expect(nonces(db)).toEqual([['nonce-one', at + HOUR]])
    // The same ticket on another socket, in this incarnation and in the next.
    const before = runtime.state()
    for (const again of [runtime, open()]) {
      expect(again.connect({ ...second, socketId: 'socket-bia-3' }, tk('nonce-one', at + HOUR), at + 1)).toEqual({ committed: false, error: 'ticket-replayed', events: [], acks: [], authRaised: false })
      expect(again.state()).toEqual(before)
    }
    expect(logs.filter((entry) => entry.message === 'ticket-replayed')).toEqual([
      { level: 'warn', message: 'ticket-replayed', data: { socketId: 'socket-bia-3' } },
      { level: 'warn', message: 'ticket-replayed', data: { socketId: 'socket-bia-3' } },
    ])
    // A new ticket of a socket that is already connected (an auth) changes no row of the state,
    // and its nonce is stored all the same.
    expect(runtime.connect(second, tk('nonce-two', at + 2 * HOUR), at + 2)).toMatchObject({ committed: true })
    expect(nonces(db)).toEqual([['nonce-one', at + HOUR], ['nonce-two', at + 2 * HOUR]])
    // A nonce goes when its ticket stopped working anyway: with the next connect at or after it.
    expect(runtime.connect(second, tk('nonce-three', at + 3 * HOUR), at + HOUR)).toMatchObject({ committed: true })
    expect(nonces(db)).toEqual([['nonce-three', at + 3 * HOUR], ['nonce-two', at + 2 * HOUR]])
  })

  it('stores neither the connect nor the nonce when the transaction fails late', () => {
    const room = lobbyOfThree()
    const { db, storage, runtime, open } = runtimeOf(room)
    const before = runtime.state()
    const exec = storage.sql.exec.bind(storage.sql)
    storage.sql.exec = (query, ...bindings) => {
      if (query.startsWith('insert into room_ticket_nonce')) throw new Error('disk')
      return exec(query, ...bindings)
    }
    expect(() => runtime.connect(second, tk('nonce-one', T0 + HOUR), T0 + 1000)).toThrow('disk')
    storage.sql.exec = exec
    expect(runtime.state()).toEqual(before)
    expect(open().state()).toEqual(before)
    expect(nonces(db)).toEqual([])
    // The ticket was not used: it opens the socket once the write works.
    expect(runtime.connect(second, tk('nonce-one', T0 + HOUR), T0 + 2000)).toMatchObject({ committed: true })
    expect(nonces(db)).toEqual([['nonce-one', T0 + HOUR]])
  })

  it('takes no nonce for a connect the room refused, so the same ticket can try again', () => {
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    // An earlier incarnation opened it at exactly this size: a new socket does not fit.
    new RoomPersistence(stored.storage)
    stored.db.exec(`update room_ceiling set bytes = ${outsideLog(stored.over)}`)
    const runtime = stored.open()
    expect(runtime.connect(second, tk('nonce-one', T0 + HOUR), T0 + 1000)).toEqual({ committed: false, error: 'room-storage-full', events: [], acks: [], authRaised: false })
    expect(nonces(stored.db)).toEqual([])
    expect(runtime.state()).toEqual(stored.over)
    // Her first socket closes: a socket fits in its place, with the same ticket.
    expect(runtime.input(biaLeaves, T0 + 2000)).toMatchObject({ committed: true })
    expect(runtime.connect({ ...second, socketId: 'socket-bi2' }, tk('nonce-one', T0 + HOUR), T0 + 3000)).toMatchObject({ committed: true, error: null })
    expect(nonces(stored.db)).toEqual([['nonce-one', T0 + HOUR]])
  })

  it('commits a late step of the game before the connect, and the nonce with the connect', () => {
    const room = lobbyOfThree()
    const stored = storedOverBudget(room, 4096)
    const runtime = stored.open()
    const chatted = chatUntilRefused(stored, runtime)
    // Bia drops a second before the lobby's time. It passes, the alarm has not run, and she comes
    // back with a ticket.
    const now = runtime.state()!.lobbyReadyAt! + ROOM_LOBBY_TIMEOUT_MS
    expect(chatted).toBeLessThan(now - 1000)
    expect(runtime.input(biaLeaves, now - 1000)).toMatchObject({ committed: true })
    const back = runtime.connect(actor('bia'), tk('nonce-late', now + HOUR), now)
    expect(back).toMatchObject({ committed: true, error: null })
    expect(runtime.state()).toMatchObject({ status: 'drafting', startedAt: now })
    expect(online(runtime)).toBe(true)
    // The step's events, then her own, in sequence.
    expect(back.events.map((event) => event.event)).toEqual(['player', 'player', 'player', 'player', 'room', 'presence'])
    expect(back.events.map((event) => event.seq)).toEqual(back.events.map((_, index) => back.events[0].seq + index))
    expect(stored.logs).toContainEqual({ level: 'warn', message: 'room-time-step-first', data: { input: 'connect', op: null } })
    expect(nonces(stored.db)).toEqual([['nonce-late', now + HOUR]])
  })

  const fill = (db: DatabaseSync, rows: number, userOf: (index: number) => string, expiresAt: (index: number) => number) => {
    db.exec('begin')
    const insert = db.prepare('insert into room_ticket_nonce (nonce, user_id, expires_at) values (?, ?, ?)')
    for (let index = 0; index < rows; index += 1) insert.run(`n-${userOf(index)}-${index}`, userOf(index), expiresAt(index))
    db.exec('commit')
  }
  const strangerOf = (index: number) => `99999999-9999-4999-8999-${String(Math.floor(index / ROOM_TICKET_NONCES_PER_USER)).padStart(12, '0')}`

  it('never refuses a seat for the nonces of accounts without one, and refuses one more of those', () => {
    const room = lobbyOfThree()
    const { db, logs, runtime } = runtimeOf(room)
    const at = T0 + 1000
    // Accounts that never sit fill their whole pool, each up to its own cap.
    fill(db, ROOM_TICKET_NONCES_LOOSE_MAX, strangerOf, (index) => (index === 0 ? at + MINUTE : at + HOUR))
    const before = runtime.state()
    // Carla has no seat: refused, with nothing stored.
    const carla = { ...actor('carla'), socketId: 'socket-carla' }
    expect(runtime.connect(carla, tk('nonce-carla', at + HOUR), at)).toEqual({ committed: false, error: 'ticket-nonces-full', events: [], acks: [], authRaised: false })
    expect(runtime.state()).toEqual(before)
    expect(logs).toContainEqual({ level: 'error', message: 'ticket-nonces-full', data: { socketId: 'socket-carla', max: ROOM_TICKET_NONCES_LOOSE_MAX, pool: 'loose' } })
    // Bia and Ana have seats: each reconnect goes through, however full the pool of the others.
    for (let index = 0; index < 20; index += 1) {
      const who = index % 2 === 0 ? 'bia' : 'ana'
      expect(runtime.connect({ ...actor(who), socketId: `socket-${who}-${index}` }, tk(`nonce-seat-${index}`, at + HOUR), at + index)).toMatchObject({ committed: true, error: null })
    }
    // The seats' nonces do not count against the pool of the others: still full for Carla.
    expect(runtime.connect(carla, tk('nonce-carla', at + HOUR), at + 30)).toMatchObject({ committed: false, error: 'ticket-nonces-full' })
    // One of the others expired: Carla's ticket opens a socket.
    expect(runtime.connect(carla, tk('nonce-carla', at + HOUR), at + MINUTE)).toMatchObject({ committed: true })
  })

  it('caps the live nonces of one account, a seat too, and frees them as they expire', () => {
    const room = lobbyOfThree()
    const { db, logs, runtime } = runtimeOf(room)
    const at = T0 + 1000
    fill(db, ROOM_TICKET_NONCES_PER_USER, () => U.bia, (index) => (index === 0 ? at + MINUTE : at + HOUR))
    expect(runtime.connect(second, tk('nonce-one', at + HOUR), at)).toMatchObject({ committed: false, error: 'ticket-nonces-full' })
    expect(logs).toContainEqual({ level: 'error', message: 'ticket-nonces-full', data: { socketId: 'socket-bia-2', max: ROOM_TICKET_NONCES_PER_USER, pool: 'user' } })
    // Ana's own cap is untouched.
    expect(runtime.connect({ ...actor('ana'), socketId: 'socket-ana-2' }, tk('nonce-ana', at + HOUR), at)).toMatchObject({ committed: true })
    expect(runtime.connect(second, tk('nonce-one', at + HOUR), at + MINUTE)).toMatchObject({ committed: true })
    // The expired one went with that connect.
    expect((db.prepare('select count(*) as n from room_ticket_nonce where user_id = ?').get(U.bia) as { n: number }).n).toBe(ROOM_TICKET_NONCES_PER_USER)
  })

  it('reads the nonces through their indexes', () => {
    const { db } = runtimeOf(lobbyOfThree())
    const plan = (query: string, ...bindings: (string | number)[]) => (db.prepare(`explain query plan ${query}`).all(...bindings) as { detail: string }[]).map((row) => row.detail).join(' | ')
    expect(plan('delete from room_ticket_nonce where expires_at <= ?', 1)).toMatch(/USING (COVERING )?INDEX room_ticket_nonce_expires/)
    expect(plan('select count(*) as n from room_ticket_nonce where expires_at > ?', 1)).toMatch(/USING (COVERING )?INDEX room_ticket_nonce_expires/)
    expect(plan('select count(*) as n from room_ticket_nonce where user_id = ? and expires_at > ?', U.bia, 1)).toMatch(/USING (COVERING )?INDEX room_ticket_nonce_user/)
  })

  it('refuses a ticket below the authorization version the room holds, and stores a higher one with its connect', () => {
    const room = lobbyOfThree()
    const { db, logs, runtime, open } = runtimeOf(room)
    const at = T0 + 1000
    const versions = () => db.prepare('select user_id, version from room_account_auth order by user_id').all()
    // The first ticket of an account sets its version; it raised nothing that was there before.
    expect(runtime.connect(second, tk('nonce-one', at + HOUR, 3), at)).toMatchObject({ committed: true, authRaised: false })
    expect(versions()).toEqual([{ user_id: U.bia, version: 3 }])
    // A ticket signed before a change of her roles or ban: refused, in this incarnation and the
    // next, with no nonce taken and nothing of the state changed.
    const before = runtime.state()
    for (const again of [runtime, open()]) {
      expect(again.connect({ ...second, socketId: 'socket-bia-3' }, tk('nonce-old', at + HOUR, 2), at + 1)).toEqual({ committed: false, error: 'ticket-auth-stale', events: [], acks: [], authRaised: false })
      expect(again.state()).toEqual(before)
    }
    expect(nonces(db)).toEqual([['nonce-one', at + HOUR]])
    expect(logs).toContainEqual({ level: 'warn', message: 'ticket-auth-stale', data: { socketId: 'socket-bia-3', version: 2, known: 3 } })
    // The same version: no change. A higher one: stored with the connect, and reported.
    expect(runtime.connect(second, tk('nonce-same', at + HOUR, 3), at + 2)).toMatchObject({ committed: true, authRaised: false })
    expect(runtime.connect(second, tk('nonce-new', at + HOUR, 5), at + 3)).toMatchObject({ committed: true, authRaised: true })
    expect(versions()).toEqual([{ user_id: U.bia, version: 5 }])
    expect(runtime.authVersion(U.bia)).toBe(5)
  })

  it('stores the versions mp-api reports above the ones it holds, and returns them', () => {
    const room = lobbyOfThree()
    const { runtime, open } = runtimeOf(room)
    const at = T0 + 1000
    runtime.connect(second, tk('nonce-one', at + HOUR, 3), at)
    const before = runtime.state()
    expect(runtime.raiseAuthVersions([{ userId: U.bia, version: 3 }, { userId: U.ana, version: 0 }, { userId: U.creator, version: 7 }])).toEqual([{ userId: U.ana, version: 0 }, { userId: U.creator, version: 7 }])
    expect(runtime.raiseAuthVersions([{ userId: U.bia, version: 2 }, { userId: U.bia, version: 4 }])).toEqual([{ userId: U.bia, version: 4 }])
    expect(open().authVersion(U.bia)).toBe(4)
    expect(open().authVersion(U.creator)).toBe(7)
    expect(runtime.state()).toEqual(before)
    // A ticket of the version before the report is now stale.
    expect(runtime.connect({ ...second, socketId: 'socket-bia-4' }, tk('nonce-two', at + HOUR, 3), at + 1)).toMatchObject({ committed: false, error: 'ticket-auth-stale' })
  })
})

describe('room runtime: the deletion of an account', () => {
  const tk = (nonce: string, expiresAt: number, authVersion = 0) => ({ nonce, expiresAt, authVersion })
  const nonceUsers = (db: DatabaseSync) => (db.prepare('select user_id from room_ticket_nonce order by nonce').all() as { user_id: string }[]).map((row) => row.user_id)
  const authRows = (db: DatabaseSync) => db.prepare('select user_id, version from room_account_auth order by user_id').all() as { user_id: string; version: number }[]

  it('scrubs the room and keeps the account out, in one transaction, across incarnations', () => {
    const room = lobbyOfThree()
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-del-0001', body: 'oi' })
    room.state.gifts.push({ id: '0123456789abcdef0123456789abcdef', at: room.now, payerUserId: U.ana, recipientUserId: U.bia, tier: 'member' })
    const { db, logs, runtime, open } = runtimeOf(room)
    const at = T0 + 1000
    expect(runtime.connect({ ...actor('ana'), socketId: 'socket-ana-2' }, tk('nonce-ana', at + HOUR, 3), at)).toMatchObject({ committed: true })
    expect(runtime.connect({ ...actor('bia'), socketId: 'socket-bia-2' }, tk('nonce-bia', at + HOUR), at)).toMatchObject({ committed: true })
    expect(authRows(db)).toEqual([{ user_id: U.ana, version: 3 }, { user_id: U.bia, version: 0 }])

    const applied = runtime.accountDeleted(U.ana, at + 1000)
    expect(applied).toMatchObject({ committed: true, error: null })
    expect(applied.events.map((event) => event.event)).toEqual(['chat', 'player', 'gift'])
    expect(JSON.stringify(runtime.state())).not.toContain(U.ana)
    // Her nonces go, Bia's stay; her version is the deleted one.
    expect(nonceUsers(db)).toEqual([U.bia])
    expect(authRows(db)).toEqual([{ user_id: U.ana, version: ROOM_ACCOUNT_DELETED_VERSION }, { user_id: U.bia, version: 0 }])
    // The account's own row is the one trace of it in storage.
    const rows = (db.prepare('select * from room_rows').all() as Record<string, unknown>[]).map((row) => JSON.stringify(row))
    expect(rows.some((row) => row.includes(U.ana))).toBe(false)
    // A reload reads the same room, the gift with no account on her side included.
    const reopened = open()
    expect(reopened.state()).toEqual(runtime.state())
    expect(reopened.state()!.gifts[0]).toMatchObject({ payerUserId: null, recipientUserId: U.bia })
    // No ticket of hers gets in again, whatever version it carries, an old one or a new one.
    for (const [index, version] of [0, 3, 4, ROOM_ACCOUNT_DELETED_VERSION].entries()) {
      for (const target of [runtime, reopened]) {
        const before = target.state()
        expect(target.connect({ ...actor('ana'), socketId: `socket-ana-${index + 3}` }, tk(`nonce-ana-${index}`, at + HOUR, version), at + 2000)).toEqual({ committed: false, error: 'account-deleted', events: [], acks: [], authRaised: false })
        expect(target.state()).toEqual(before)
      }
    }
    expect(nonceUsers(db)).toEqual([U.bia])
    expect(logs.filter((entry) => entry.message === 'account-deleted')).toHaveLength(8)
    expect(JSON.stringify(logs)).not.toContain(U.ana)
    // Nothing of mp-api's checks lowers it: a version it reports is ignored.
    expect(runtime.raiseAuthVersions([{ userId: U.ana, version: 9 }])).toEqual([])
    expect(runtime.syncAuth([{ userId: U.ana, version: 9, isAdmin: true, isModerator: true, chatBan: null }], at + 3000, at + 3000).raised).toEqual([])
    expect(authRows(db)[0]).toEqual({ user_id: U.ana, version: ROOM_ACCOUNT_DELETED_VERSION })
    // Others still get in, and a second delivery changes nothing.
    expect(runtime.connect({ ...actor('carla'), socketId: 'socket-carla' }, tk('nonce-carla', at + HOUR), at + 4000)).toMatchObject({ committed: true })
    const before = runtime.state()!
    const again = runtime.accountDeleted(U.ana, at + 5000)
    expect(again).toMatchObject({ committed: true, events: [] })
    // The log the clients folded stays (a repeat keeps it), and a reload reads the same room.
    expect(runtime.state()).toEqual(before)
    expect(open().state()).toEqual(before)
  })

  it('keeps revocation across reload while the queue retries a scrub that could not fit', () => {
    const room = lobbyOfThree()
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-del-budget', body: 'oi' })
    const { storage, runtime, open } = runtimeOf(room)
    const before = runtime.state()
    const commit = storage.transactionSync.bind(storage)
    storage.transactionSync = () => { throw new RoomStoreBudgetError('test refusal', 'state', 1) }
    try {
      expect(runtime.accountDeleted(U.ana, T0 + 1000)).toMatchObject({ committed: false, error: 'room-storage-full' })
    } finally {
      storage.transactionSync = commit
    }
    const reloaded = open()
    expect(reloaded.state()).toEqual(before)
    expect(reloaded.connect(actor('ana'), tk('test-deleted-nonce', T0 + HOUR), T0 + 2000)).toMatchObject({ error: 'account-deleted' })
    const line = before!.chat[0]
    expect(reloaded.input(cmd('ana', 'aaaaaaaa-aaaa-4aaa-8aaa-000000000471', 'chat_report', { messageId: line.id, reason: 'spam' }), T0 + 2000)).toMatchObject({ committed: false, error: 'account-deleted' })
    expect(reloaded.state()).toEqual(before)
    expect(reloaded.accountDeleted(U.ana, T0 + 3000)).toMatchObject({ committed: true })
    expect(JSON.stringify(open().state())).not.toContain(U.ana)
  })

  it('writes only the account row in an object with no room, and nothing when the write fails', () => {
    const empty = openStorage()
    const bare = new RoomRuntime(empty.storage, lobbyOfThree().h.deps, () => {})
    expect(bare.state()).toBeNull()
    expect(bare.accountDeleted(U.ana, T0)).toEqual({ committed: true, error: null, events: [], acks: [] })
    expect(authRows(empty.db)).toEqual([{ user_id: U.ana, version: ROOM_ACCOUNT_DELETED_VERSION }])

    const room = lobbyOfThree()
    const { db, storage, runtime, open } = runtimeOf(room)
    expect(runtime.connect({ ...actor('ana'), socketId: 'socket-ana-2' }, tk('nonce-ana', T0 + HOUR), T0 + 1000)).toMatchObject({ committed: true })
    const before = runtime.state()
    const exec = storage.sql.exec.bind(storage.sql)
    storage.sql.exec = (query, ...bindings) => {
      if (query.startsWith('insert into room_account_auth')) throw new Error('disk')
      return exec(query, ...bindings)
    }
    expect(() => runtime.accountDeleted(U.ana, T0 + 2000)).toThrow('disk')
    storage.sql.exec = exec
    expect(runtime.state()).toEqual(before)
    expect(open().state()).toEqual(before)
    expect(nonceUsers(db)).toEqual([U.ana])
    expect(authRows(db)).toEqual([{ user_id: U.ana, version: 0 }])
  })
})
