// The SQLite side of the room's storage rows (supabase/functions/_shared/mpCore/roomStore.ts).
//
// One table. `pos` only grows (AUTOINCREMENT), so `ORDER BY pos` gives the rows of a part back in
// the order they were appended, which is what roomStore's writes rely on: an update keeps the
// position of its row, an append goes after every row.
//
// `RoomSql` is the part of the Durable Object's `ctx.storage.sql` this needs, so the same code runs
// against Node's SQLite in tests/mp-room-storage.test.ts. Every call is synchronous. The caller
// wraps `applyRoomStoreWrites` in `ctx.storage.transactionSync`, so an input writes all of its
// rows or none.
import {
  ROOM_STORE_INPUT_BYTES_BUDGET,
  ROOM_STORE_ROW_BYTES_BUDGET,
  type RoomStoreRow,
  type RoomStoreWrite,
} from '../../../supabase/functions/_shared/mpCore/roomStore.ts'

export type RoomSqlValue = string | number | null

export interface RoomSql {
  exec(query: string, ...bindings: RoomSqlValue[]): Iterable<Record<string, unknown>>
}

// Runs a statement that returns no row. The cursor is read to its end, so the statement has run
// whatever the driver does with a cursor nobody reads.
function run(sql: RoomSql, query: string, ...bindings: RoomSqlValue[]): void {
  for (const row of sql.exec(query, ...bindings)) void row
}

export function ensureRoomStoreSchema(sql: RoomSql): void {
  run(
    sql,
    `create table if not exists room_rows (
       pos integer primary key autoincrement,
       part text not null,
       id text not null,
       body text not null,
       unique (part, id)
     )`,
  )
}

export function readRoomStoreRows(sql: RoomSql): RoomStoreRow[] {
  const rows: RoomStoreRow[] = []
  for (const row of sql.exec('select part, id, body from room_rows order by pos')) {
    rows.push({ part: row.part, key: row.id, value: row.body } as RoomStoreRow)
  }
  return rows
}

const encoder = new TextEncoder()

// UTF-8 bytes of a row's value. A UTF-16 unit is at most 3 bytes, so a short value needs no encoding.
function valueBytes(value: string, budget: number): number {
  return value.length * 3 <= budget ? value.length * 3 : encoder.encode(value).length
}

export class RoomStoreBudgetError extends Error {
  readonly part: string
  readonly bytes: number
  constructor(message: string, part: string, bytes: number) {
    super(message)
    this.name = 'RoomStoreBudgetError'
    this.part = part
    this.bytes = bytes
  }
}

// Throws RoomStoreBudgetError, before it writes anything, when a row or the whole input is over
// its budget: the caller keeps the previous state and refuses the input.
export function applyRoomStoreWrites(sql: RoomSql, writes: readonly RoomStoreWrite[]): void {
  let total = 0
  for (const write of writes) {
    if (write.op === 'delete') continue
    const bytes = valueBytes(write.value, ROOM_STORE_ROW_BYTES_BUDGET)
    if (bytes > ROOM_STORE_ROW_BYTES_BUDGET) throw new RoomStoreBudgetError('mp-room-storage: row over its budget', write.part, bytes)
    total += bytes
  }
  // The sum above counts a short value at 3 bytes per unit: measure again before refusing.
  if (total > ROOM_STORE_INPUT_BYTES_BUDGET) {
    total = 0
    for (const write of writes) {
      if (write.op !== 'delete') total += encoder.encode(write.value).length
    }
    if (total > ROOM_STORE_INPUT_BYTES_BUDGET) throw new RoomStoreBudgetError('mp-room-storage: input over its budget', 'input', total)
  }
  for (const write of writes) {
    if (write.op === 'delete') run(sql, 'delete from room_rows where part = ? and id = ?', write.part, write.key)
    else if (write.op === 'update') run(sql, 'update room_rows set body = ? where part = ? and id = ?', write.value, write.part, write.key)
    else run(sql, 'insert into room_rows (part, id, body) values (?, ?, ?)', write.part, write.key, write.value)
  }
}
