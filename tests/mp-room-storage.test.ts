// The SQLite side of the room's storage rows (workers/mp-rooms/src/roomStorage.ts) against a real
// SQLite (Node's), with the statements the Durable Object runs: the rows come back in the order
// the store relies on, an input over its budget writes nothing, and the largest room there is
// goes through it input by input.
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { buildMultiplayerLiveRound } from '../src/multiplayerLive'
import { ROOM_ROUND_START_TIMEOUT_MS, ROOM_STATE_BYTES_BUDGET, reduceRoom, type RoomState } from '../supabase/functions/_shared/mpCore/room.ts'
import {
  ROOM_STORE_INPUT_BYTES_BUDGET,
  ROOM_STORE_ROW_BYTES_BUDGET,
  roomStoreEmptyIndex,
  roomStoreLoad,
  roomStoreWrites,
  type RoomStoreWrite,
} from '../supabase/functions/_shared/mpCore/roomStore.ts'
import {
  RoomStoreBudgetError,
  applyRoomStoreWrites,
  ensureRoomStoreSchema,
  readRoomStoreRows,
  type RoomSql,
  type RoomSqlValue,
} from '../workers/mp-rooms/src/roomStorage.ts'
import { RoomPersistence } from '../workers/mp-rooms/src/roomPersistence.ts'
import { Room, lobbyOfThree } from './mpRoomHarness'
import { COPA_DO_BRASIL, FullRoom, WORLD_CUP_2026, type LegacyRoundBuilder } from './mpRoomFull'

function transactionalSql() {
  const { sql, db, statements } = openSql()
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
  return { storage, db, statements }
}

// Each row and the transition fit; only their aggregate crosses the ceiling. Use the real
// UTF-8 JSON shape, with four-byte characters to distinguish bytes from UTF-16 units.
function atStateBudget(state: RoomState): RoomState {
  const chatUnbans = Array.from({ length: 5 }, (_, index) => ({ userId: `${index}${'😀'.repeat(50_000)}`, at: 0 }))
  const next = { ...state, chatUnbans }
  chatUnbans[0].userId += 'x'.repeat(ROOM_STATE_BYTES_BUDGET - new TextEncoder().encode(JSON.stringify(next)).length)
  return next
}

describe('transactional room persistence', () => {
  it('keeps both the cache and the durable rows after a late SQLite write fails', () => {
    const { storage, db } = transactionalSql()
    const persistence = new RoomPersistence(storage)
    expect(persistence.read()).toBeNull()
    const room = lobbyOfThree()
    const before = room.state
    persistence.commit(before)
    const after = room.cmd('ana', 'chat_send', { clientMessageId: 'msg-tx-0001', body: 'oi' }).state
    db.exec(`create trigger test_reject_cmd before insert on room_rows when new.part = 'cmd'
             begin select raise(abort, 'fixture rejected command row'); end`)
    expect(() => persistence.commit(after)).toThrow('fixture rejected command row')
    expect(persistence.read()).toEqual(before)
    expect(new RoomPersistence(storage).read()).toEqual(before)
    db.exec('drop trigger test_reject_cmd')
    persistence.commit(after)
    expect(persistence.read()).toEqual(after)
    expect(new RoomPersistence(storage).read()).toEqual(after)
  })

  it('accepts the exact byte budget and refuses one more UTF-8 byte without writing', () => {
    const { storage, statements } = transactionalSql()
    const persistence = new RoomPersistence(storage)
    const next = atStateBudget(lobbyOfThree().state)
    const { chatUnbans } = next
    persistence.commit({ ...next, chatUnbans: chatUnbans.slice(0, 2) })
    persistence.commit({ ...next, chatUnbans: chatUnbans.slice(0, 4) })
    persistence.commit(next)
    expect(new TextEncoder().encode(JSON.stringify(persistence.read())).length).toBe(ROOM_STATE_BYTES_BUDGET)
    const over = { ...next, chatUnbans: chatUnbans.map((row, index) => index === 4 ? { ...row, userId: row.userId + 'x' } : row) }
    statements.length = 0
    expect(() => persistence.commit(over)).toThrow('mp-room-storage: state over its budget')
    expect(statements).toEqual([])
    expect(persistence.read()).toEqual(next)
    expect(new RoomPersistence(storage).read()).toEqual(next)
  })

  it('does not overwrite a persisted room with another room ID', () => {
    const { storage, statements } = transactionalSql()
    const persistence = new RoomPersistence(storage)
    const state = lobbyOfThree().state
    persistence.commit(state)
    statements.length = 0
    expect(() => persistence.commit({ ...state, id: '33333333-3333-4333-8333-333333333333' })).toThrow('mp-room-storage: room identity changed')
    expect(statements).toEqual([])
    expect(new RoomPersistence(storage).read()).toEqual(state)
  })
})

// The Durable Object's `ctx.storage.sql.exec`, over Node's SQLite.
function openSql(): { sql: RoomSql; db: DatabaseSync; statements: string[] } {
  const db = new DatabaseSync(':memory:')
  const statements: string[] = []
  const sql: RoomSql = {
    exec(query: string, ...bindings: RoomSqlValue[]) {
      statements.push(query.trim().split(/\s+/)[0])
      return db.prepare(query).all(...bindings) as Record<string, unknown>[]
    },
  }
  ensureRoomStoreSchema(sql)
  return { sql, db, statements }
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(entry).sort()) sorted[key] = (entry as Record<string, unknown>)[key]
    return sorted
  })
}

function count(db: DatabaseSync): number {
  return (db.prepare('select count(*) as n from room_rows').get() as { n: number }).n
}

describe('mp room storage: the rows in SQLite', () => {
  it('creates its table once and reads nothing from a new one', () => {
    const { sql } = openSql()
    ensureRoomStoreSchema(sql)
    expect(readRoomStoreRows(sql)).toEqual([])
    expect(roomStoreLoad(readRoomStoreRows(sql))).toBeNull()
  })

  it('stores a room and loads the same state and the same index', () => {
    const { sql } = openSql()
    const room = lobbyOfThree()
    room.cmd('ana', 'chat_send', { clientMessageId: 'msg-sql-0001', body: 'boa \u{1F600}' })
    const first = roomStoreWrites(roomStoreEmptyIndex(), room.state)
    applyRoomStoreWrites(sql, first.writes)
    const loaded = roomStoreLoad(readRoomStoreRows(sql))!
    expect(loaded.state).toEqual(room.state)
    expect(loaded.index).toEqual(first.index)
  })

  it('keeps a row in its place on update and puts an appended row last', () => {
    const { sql, db } = openSql()
    const base = structuredClone(new Room(4).state)
    const withUnbans = (keys: string[], at: Record<string, number> = {}): RoomState => ({ ...base, chatUnbans: keys.map((userId) => ({ userId, at: at[userId] ?? 0 })) })
    const order = () => (db.prepare("select id from room_rows where part = 'unban' order by pos").all() as { id: string }[]).map((row) => row.id)
    let index = roomStoreEmptyIndex()
    const write = (state: RoomState) => {
      const result = roomStoreWrites(index, state)
      applyRoomStoreWrites(sql, result.writes)
      index = result.index
      expect(roomStoreLoad(readRoomStoreRows(sql))!.state.chatUnbans).toEqual(state.chatUnbans)
    }
    write(withUnbans(['a', 'b', 'c']))
    write(withUnbans(['a', 'b', 'c'], { b: 5 }))
    expect(order()).toEqual(['a', 'b', 'c'])
    write(withUnbans(['a', 'c', 'b'], { b: 5 }))
    expect(order()).toEqual(['a', 'c', 'b'])
    // The last row goes and a new one comes: the new position is still after every row.
    write(withUnbans(['a', 'c', 'd']))
    write(withUnbans(['c', 'd', 'a', 'e']))
    expect(order()).toEqual(['c', 'd', 'a', 'e'])
  })

  it('runs one statement per write and no other', () => {
    const { sql, statements } = openSql()
    const room = lobbyOfThree()
    const first = roomStoreWrites(roomStoreEmptyIndex(), room.state)
    applyRoomStoreWrites(sql, first.writes)
    statements.length = 0
    const out = room.cmd('ana', 'chat_send', { clientMessageId: 'msg-sql-0002', body: 'oi' })
    const { writes } = roomStoreWrites(first.index, out.state)
    applyRoomStoreWrites(sql, writes)
    expect(statements).toEqual(['update', 'insert', 'insert', 'insert'])
  })

  it('refuses a row over the row budget before it writes anything', () => {
    const { sql, db } = openSql()
    const room = lobbyOfThree()
    const first = roomStoreWrites(roomStoreEmptyIndex(), room.state)
    applyRoomStoreWrites(sql, first.writes)
    const rows = count(db)
    const before = canonical(readRoomStoreRows(sql))
    const small: RoomStoreWrite = { op: 'append', part: 'chat', key: 'small', value: '"ok"' }
    // 4-byte characters: one over the budget in bytes, far under it in UTF-16 units.
    const over: RoomStoreWrite = { op: 'append', part: 'chat', key: 'big', value: '\u{1F600}'.repeat(ROOM_STORE_ROW_BYTES_BUDGET / 4 + 1) }
    let thrown: unknown
    try {
      applyRoomStoreWrites(sql, [small, over])
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(RoomStoreBudgetError)
    expect(thrown).toMatchObject({ message: 'mp-room-storage: row over its budget', part: 'chat', bytes: ROOM_STORE_ROW_BYTES_BUDGET + 4 })
    expect(count(db)).toBe(rows)
    expect(canonical(readRoomStoreRows(sql))).toBe(before)
    // The budget is in bytes: a row of ASCII at the budget is stored.
    applyRoomStoreWrites(sql, [{ op: 'append', part: 'chat', key: 'ascii', value: 'a'.repeat(ROOM_STORE_ROW_BYTES_BUDGET) }])
    expect(count(db)).toBe(rows + 1)
  })

  it('refuses an input over the input budget before it writes anything', () => {
    const { sql, db } = openSql()
    const row = (key: string, bytes: number): RoomStoreWrite => ({ op: 'append', part: 'event', key, value: 'a'.repeat(bytes) })
    const half = ROOM_STORE_INPUT_BYTES_BUDGET / 4
    expect(() => applyRoomStoreWrites(sql, [row('1', half), row('2', half), row('3', half), row('4', half), row('5', 1)])).toThrow('mp-room-storage: input over its budget')
    expect(count(db)).toBe(0)
    // Deletes are free, and the sum is of bytes: four rows at a quarter each fit.
    applyRoomStoreWrites(sql, [row('1', half), row('2', half), row('3', half), row('4', half)])
    applyRoomStoreWrites(sql, [{ op: 'delete', part: 'event', key: '1' }, { op: 'delete', part: 'event', key: '2' }, row('6', half), row('7', half), row('8', half), row('9', half)])
    expect(count(db)).toBe(6)
    // Rows short enough to be counted at 3 bytes per UTF-16 unit are measured before a refusal.
    const sixth = ROOM_STORE_INPUT_BYTES_BUDGET / 6
    applyRoomStoreWrites(sql, [row('a', sixth), row('b', sixth), row('c', sixth), row('d', sixth)])
    expect(count(db)).toBe(10)
  })

  it('deletes a row of one part and leaves the row of another part with the same key', () => {
    const { sql } = openSql()
    applyRoomStoreWrites(sql, [
      { op: 'append', part: 'ban', key: 'same', value: '1' },
      { op: 'append', part: 'unban', key: 'same', value: '2' },
      { op: 'append', part: 'core', key: '', value: '3' },
      { op: 'append', part: 'liveState', key: '', value: '4' },
    ])
    applyRoomStoreWrites(sql, [{ op: 'delete', part: 'ban', key: 'same' }, { op: 'update', part: 'core', key: '', value: '5' }, { op: 'delete', part: 'liveState', key: '' }])
    expect(readRoomStoreRows(sql)).toEqual([{ part: 'unban', key: 'same', value: '2' }, { part: 'core', key: '', value: '5' }])
  })
})

describe.each([WORLD_CUP_2026, COPA_DO_BRASIL])('mp room storage: $capacity humans input by input', (kind) => {
  it('holds the room after every round, and a room reloaded from SQLite goes on the same way', () => {
    const { storage, db } = transactionalSql()
    const persistence = new RoomPersistence(storage)
    const room = new FullRoom({
      kind,
      buildLiveRound: buildMultiplayerLiveRound as unknown as LegacyRoundBuilder,
      onStep: ({ out }) => persistence.commit(out.state),
    })
    persistence.commit(room.state)
    const check = () => {
      const loaded = new RoomPersistence(storage).read()!
      expect(canonical(loaded)).toBe(canonical(room.state))
      return loaded
    }
    room.seatEveryone()
    check()
    room.draft(false)
    check()
    room.playRound()
    // A restart in the middle of the cup: the room read from SQLite kicks the next round off
    // exactly as the one in memory does.
    const loaded = check()
    const now = room.now + ROOM_ROUND_START_TIMEOUT_MS
    const fromMemory = reduceRoom(room.state, { type: 'alarm' }, now, room.deps)
    const fromStorage = reduceRoom(loaded, { type: 'alarm' }, now, room.deps)
    expect(fromMemory.state.status).toBe('live')
    expect(JSON.stringify([fromStorage.events.map((event) => ({ ...event, data: canonical(event.data) })), fromStorage.acks, fromStorage.effects.map((effect) => effect.kind)]))
      .toBe(JSON.stringify([fromMemory.events.map((event) => ({ ...event, data: canonical(event.data) })), fromMemory.acks, fromMemory.effects.map((effect) => effect.kind)]))
    room.playToTheEnd()
    check()
    room.fillChat(400)
    check()
    expect(room.state).toMatchObject({ status: 'finished', finishReason: 'complete' })
    expect(count(db)).toBeGreaterThan(1000)
  }, 240_000)
})
