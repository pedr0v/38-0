// The outbox of a room (issue #1, "Result write-back and idempotency" and "Timers"): the effects the
// reducer returned (supabase/functions/_shared/mpCore/room.ts, `RoomEffect`) wait here until mp-api
// takes them.
//
// An effect is written in the same `transactionSync` as the state that produced it
// (roomRuntime.ts), so a room that finished always has its `room_results` row, and a crash between
// the commit and the delivery only delays it. The row keeps the payload exactly as it was written:
// every attempt sends the same id, sequence and body, and mp-api deduplicates by the id. The row
// goes away in the transaction that applies mp-api's answer to the state, or when its deadline
// passes (never for `room_results`).
//
// Limits:
//   - a payload above ROOM_OUTBOX_ROW_BYTES_BUDGET, or the effects of one input above
//     ROOM_OUTBOX_INPUT_BYTES_BUDGET, refuse the input before anything is written;
//   - the chat effects (report, moderation, name reset) a user can trigger are capped at ROOM_OUTBOX_CHAT_MAX
//     waiting rows per room, on top of the reducer's 5 per account: over it the input is refused;
//   - the directory effects (seat claimed or released, room status) describe a current value, so a
//     newer one replaces the waiting older ones of the same account (or of the room), and a room
//     whose mp-api is down for hours keeps one row per account, not one per join and leave;
//   - a read of the room's gifts (`gift_sync`) replaces the one still waiting: one row at most;
//   - every kind has a deadline (ROOM_OUTBOX_EXPIRY_MS), except the results of the room.
import type { RoomEffect } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { RoomStoreBudgetError, type RoomSql, type RoomSqlValue } from './roomStorage.ts'

export type RoomEffectKind = RoomEffect['kind']

// The largest payload of one effect, UTF-8 bytes. Measured worst case: `room_results` and
// `round_played` carry the last live_state, ~80 KB for 64 humans in a Copa do Brasil (the same
// value the storage row `liveState` holds under its own 256 KiB budget).
export const ROOM_OUTBOX_ROW_BYTES_BUDGET = 256 * 1024
// The effects of one input. The input that finishes a room writes `round_played`, `room_results`
// and `room_status`: ~160 KB at most.
export const ROOM_OUTBOX_INPUT_BYTES_BUDGET = 512 * 1024
// Waiting chat_report, chat_moderate and name_reset rows of one room.
export const ROOM_OUTBOX_CHAT_MAX = 64

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

// After the first attempts, every 15 min for 24 h, then hourly (issue #1, "Result write-back").
const RETRY_STEPS_MS = [2_000, 10_000, MINUTE, 5 * MINUTE]
export const ROOM_OUTBOX_RETRY_FAST_WINDOW_MS = 24 * HOUR

// How long an effect is worth delivering, from its creation. Null: until mp-api takes it.
//   - chat: a report, a ban or a name reset mp-api could not take in an hour is dropped with an error line; the
//     command already answered `effect-timeout` after 60 s, and the player can send it again.
//   - directory: rows of a finished room never count, and the room finishes within 6 h.
//   - gift_sync: a read of the gifts, asked when a payment just cleared; the next payment asks again.
//   - round_played: the head-to-head history of a round.
//   - room_results: the ranking of the room. Never dropped (fail-open: the room happened).
export const ROOM_OUTBOX_EXPIRY_MS: Readonly<Record<RoomEffectKind, number | null>> = {
  chat_report: HOUR,
  chat_moderate: HOUR,
  name_reset: HOUR,
  gift_sync: 10 * MINUTE,
  seat_claimed: 24 * HOUR,
  seat_released: 24 * HOUR,
  room_status: 24 * HOUR,
  round_played: 24 * HOUR,
  room_results: null,
}

// The wait before attempt `attempts + 1`, after `attempts` failed ones, for a row created at `createdAt`.
export function roomOutboxRetryDelay(attempts: number, createdAt: number, now: number): number {
  if (attempts < RETRY_STEPS_MS.length) return RETRY_STEPS_MS[Math.max(0, attempts)]
  return now - createdAt < ROOM_OUTBOX_RETRY_FAST_WINDOW_MS ? 15 * MINUTE : HOUR
}

// The key a newer directory effect (or read of the gifts) replaces older ones by; null for the kinds
// that never coalesce.
export function roomOutboxCoalesceKey(effect: RoomEffect): string | null {
  if (effect.kind === 'seat_claimed' || effect.kind === 'seat_released') return `seat:${effect.userId}`
  if (effect.kind === 'room_status') return 'status'
  if (effect.kind === 'gift_sync') return 'gifts'
  return null
}

function isChatKind(kind: string): boolean {
  return kind === 'chat_report' || kind === 'chat_moderate' || kind === 'name_reset'
}

// The order of an effect inside its room: `<roomId>:<n>` (room.ts, effectId). mp-api applies a
// directory effect only when its sequence is newer than the one it holds for that key.
export function roomEffectSeq(id: string): number {
  const seq = Number(id.slice(id.lastIndexOf(':') + 1))
  return Number.isSafeInteger(seq) && seq > 0 ? seq : 0
}

export interface RoomOutboxRow {
  id: string
  seq: number
  kind: RoomEffectKind
  coalesceKey: string | null
  body: string
  createdAt: number
  attempts: number
  nextAt: number
  expiresAt: number | null
}

// What goes to mp-api, the same on every attempt but `attempt`. `roomCode` is not part of the
// stored row: it is the room's code in the committed state when the row is claimed (null when the
// room has no state), so mp-api can file a room_status of a room it has no directory row for.
export interface RoomOutboxEnvelope {
  id: string
  seq: number
  kind: RoomEffectKind
  attempt: number
  roomCode: string | null
  effect: RoomEffect
}

function run(sql: RoomSql, query: string, ...bindings: RoomSqlValue[]): void {
  for (const row of sql.exec(query, ...bindings)) void row
}

export function ensureRoomOutboxSchema(sql: RoomSql): void {
  run(
    sql,
    `create table if not exists room_outbox (
       pos integer primary key autoincrement,
       id text not null unique,
       seq integer not null,
       kind text not null,
       ckey text,
       body text not null,
       created_at integer not null,
       attempts integer not null,
       next_at integer not null,
       expires_at integer
     )`,
  )
}

function toRow(row: Record<string, unknown>): RoomOutboxRow {
  return {
    id: String(row.id),
    seq: Number(row.seq),
    kind: String(row.kind) as RoomEffectKind,
    coalesceKey: typeof row.ckey === 'string' ? row.ckey : typeof row.ckey === 'number' ? String(row.ckey) : null,
    body: String(row.body),
    createdAt: Number(row.created_at),
    attempts: Number(row.attempts),
    nextAt: Number(row.next_at),
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
  }
}

// Every waiting row, in the order they were written.
export function readRoomOutbox(sql: RoomSql): RoomOutboxRow[] {
  const rows: RoomOutboxRow[] = []
  for (const row of sql.exec('select id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at from room_outbox order by pos')) rows.push(toRow(row))
  return rows
}

const encoder = new TextEncoder()

export interface RoomOutboxInsert {
  effect: RoomEffect
  body: string
  coalesceKey: string | null
}

// Serializes and checks the effects of one input. Throws RoomStoreBudgetError before anything is
// written; `chatWaiting` is the number of chat rows already waiting.
export function planRoomOutbox(effects: readonly RoomEffect[], chatWaiting: number): RoomOutboxInsert[] {
  let total = 0
  let chat = chatWaiting
  const inserts: RoomOutboxInsert[] = []
  for (const effect of effects) {
    const body = JSON.stringify(effect)
    const bytes = encoder.encode(body).length
    if (bytes > ROOM_OUTBOX_ROW_BYTES_BUDGET) throw new RoomStoreBudgetError('mp-room-outbox: effect over its budget', effect.kind, bytes)
    total += bytes
    if (isChatKind(effect.kind)) {
      chat += 1
      if (chat > ROOM_OUTBOX_CHAT_MAX) throw new RoomStoreBudgetError('mp-room-outbox: too many chat effects waiting', effect.kind, chat)
    }
    inserts.push({ effect, body, coalesceKey: roomOutboxCoalesceKey(effect) })
  }
  if (total > ROOM_OUTBOX_INPUT_BYTES_BUDGET) throw new RoomStoreBudgetError('mp-room-outbox: effects over the input budget', 'outbox', total)
  return inserts
}

// Inside the caller's transaction. A directory effect deletes the waiting rows it replaces, except
// those in `inFlight` (an attempt is on the wire: the newer row waits for it, see deliverableRows).
export function insertRoomOutbox(sql: RoomSql, inserts: readonly RoomOutboxInsert[], now: number, inFlight: ReadonlySet<string>): void {
  for (const { effect, body, coalesceKey } of inserts) {
    if (coalesceKey != null) {
      for (const row of sql.exec('select id from room_outbox where ckey = ?', coalesceKey)) {
        const id = String(row.id)
        if (!inFlight.has(id)) run(sql, 'delete from room_outbox where id = ?', id)
      }
    }
    const expiry = ROOM_OUTBOX_EXPIRY_MS[effect.kind]
    run(
      sql,
      'insert into room_outbox (id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at) values (?, ?, ?, ?, ?, ?, 0, ?, ?)',
      effect.id,
      roomEffectSeq(effect.id),
      effect.kind,
      coalesceKey,
      body,
      now,
      now,
      expiry == null ? null : now + expiry,
    )
  }
}

export function countRoomOutboxChat(sql: RoomSql): number {
  for (const row of sql.exec(`select count(*) as n from room_outbox where kind in ('chat_report', 'chat_moderate', 'name_reset')`)) return Number(row.n)
  return 0
}

export function deleteRoomOutbox(sql: RoomSql, id: string): void {
  run(sql, 'delete from room_outbox where id = ?', id)
}

function readRoomOutboxRow(sql: RoomSql, id: string): RoomOutboxRow | null {
  for (const row of sql.exec('select id, seq, kind, ckey, body, created_at, attempts, next_at, expires_at from room_outbox where id = ?', id)) return toRow(row)
  return null
}

// Records an attempt before it goes out: a crash during the call retries at `nextAt`.
//
// The list a drain walks was read before its first call, and an input can run during each await:
// a newer seat or status effect deletes the waiting row it replaces, and an attempt that ended
// moved the row's retry time. So the row is read again here, inside the claim's transaction, and
// only the stored row goes out: null when it is gone, not due any more, or past its deadline.
export function claimRoomOutbox(sql: RoomSql, id: string, now: number): RoomOutboxRow | null {
  const row = readRoomOutboxRow(sql, id)
  if (!row || row.nextAt > now || (row.expiresAt != null && row.expiresAt <= now)) return null
  const nextAt = now + roomOutboxRetryDelay(row.attempts, row.createdAt, now)
  run(sql, 'update room_outbox set attempts = ?, next_at = ? where id = ?', row.attempts + 1, nextAt, row.id)
  return { ...row, attempts: row.attempts + 1, nextAt }
}

// The rows to send now: due, not on the wire, and with no older row of the same key still waiting
// (directory effects reach mp-api in the order they were written).
export function deliverableRows(rows: readonly RoomOutboxRow[], now: number, inFlight: ReadonlySet<string>): RoomOutboxRow[] {
  const blocked = new Set<string>()
  const out: RoomOutboxRow[] = []
  for (const row of rows) {
    const free = row.coalesceKey == null || !blocked.has(row.coalesceKey)
    if (row.coalesceKey != null) blocked.add(row.coalesceKey)
    if (!free || inFlight.has(row.id) || row.nextAt > now) continue
    if (row.expiresAt != null && row.expiresAt <= now) continue
    out.push(row)
  }
  return out
}

// The earliest time the outbox needs the alarm: a retry or a deadline. A row on the wire, and the
// rows of its key that wait behind it, do not count: the shell sets the alarm again when the
// attempt ends, and counting a time that passed during a slow call would fire the alarm in a loop.
export function roomOutboxWakeAt(rows: readonly RoomOutboxRow[], inFlight: ReadonlySet<string>): number | null {
  const heldKeys = new Set(rows.filter((row) => inFlight.has(row.id) && row.coalesceKey != null).map((row) => row.coalesceKey))
  let wake: number | null = null
  for (const row of rows) {
    if (inFlight.has(row.id) || (row.coalesceKey != null && heldKeys.has(row.coalesceKey))) continue
    for (const time of [row.nextAt, row.expiresAt]) if (time != null && (wake == null || time < wake)) wake = time
  }
  return wake
}

export function envelopeOf(row: RoomOutboxRow, roomCode: string | null): RoomOutboxEnvelope {
  return { id: row.id, seq: row.seq, kind: row.kind, attempt: row.attempts, roomCode, effect: JSON.parse(row.body) as RoomEffect }
}
