// Readers of the fields of an effect envelope, shared by the parts of the effect sink
// (roomEffects.ts, roomSettlement.ts). Every one reads own keys only and answers null for anything
// it does not accept. Deno-clean: no import.

// The ids a room holds: lower-case UUIDs, the pattern of the reducer and of the ticket (mpCore
// room.ts and roomTicket.ts, `UUID`). An account whose id does not match never gets a seat.
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
// createRoom (room.ts) accepts 4-8; Durable Object rooms get 7.
export const ROOM_CODE = /^[A-Z0-9]{4,8}$/
// The largest room (64 seats, room.ts createRoom).
export const ROOM_SEATS_MAX = 64

export function own(value: unknown, key: string): unknown {
  return value != null && typeof value === 'object' && !Array.isArray(value) && Object.prototype.hasOwnProperty.call(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

export function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null
}

export function intIn(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : null
}

/** A text column read as text; '' when it is null or not text. */
export function textOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function uuid(value: unknown): string | null {
  return typeof value === 'string' && UUID.test(value) ? value : null
}

export function roomCode(value: unknown): string | null {
  return typeof value === 'string' && ROOM_CODE.test(value) ? value : null
}

/** The SQLSTATE of a database error, or null. */
export function sqlState(error: unknown): string | null {
  const code = own(error, 'code')
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : null
}

/** What a log line may say of an error: its class name and its SQLSTATE, never its message. */
export function errorClass(error: unknown): string {
  const name = error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : 'unknown'
  const state = sqlState(error)
  return state ? `${name}:${state}` : name
}
