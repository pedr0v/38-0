// The effect sink of the Durable Object rooms: the name reset a moderator or the admin asked in a
// room (`name_reset`, mpCore/room.ts), the admin_reset_name of a legacy room. mp-api applies it
// through public.mp_room_name_reset (migration 0253): one transaction that checks the role in
// Postgres (never the room's claim), the seats and the protected targets, and resets with the write
// of the legacy path (moderation_name_reset_write: the moderator's ceiling of 10 an hour across
// both runtimes, admin_reset_display_name, the row of moderation_name_resets).
//
// The function decides; this module checks the effect, calls one statement and turns the answer
// into the room's:
//   - a decision is `answered`: ok (`reset`, or `unchanged` for a club with nothing to reset) with
//     the new name of a `display_name` reset, which the room gives the account's seats and chat
//     lines; or a refusal with the code the room acks the command with (`forbidden`,
//     `chat-moderation-protected-target`, `invalid-reset-name-target`, `name-reset-rate-limited`,
//     `name-reset-superseded`), which deletes the row in the room: a retry would get the same answer;
//   - no directory row, or a member row still on its way: `retry`.
// A reset whose `at` is outside the effect's life in the room's outbox (an hour) or more than a
// minute ahead of mp-api's clock is refused before the database is opened (`name-reset-stale`).
//
// Once, however many times the effect arrives: the function keeps its answer under the effect id
// (mp_room_name_resets), and a repeat gets it back without a second reset.
//
// What the room sends that mp-api does not trust: the role (`actorRole` only says which check to
// run). No name, e-mail or chat text travels in this effect.
//
// Logs (roomEffects.ts writes them): the outcome only. Never an account id, a seat id or a name.
//
// Deno-clean (tests/deno/mpRoomNameResetDb.ts runs it against the db:verify database): relative
// imports only, no Worker, Node or npm import.
import { MP_NAME_RESET_KINDS, type MpNameResetKind } from '../../../supabase/functions/_shared/mpCore/protocol.ts'
import type { SqlClient } from '../../../supabase/functions/_shared/mpSettlement/writer.ts'
import { CHAT_MODERATION_MAX_AGE_MS, CHAT_MODERATION_MAX_AHEAD_MS } from './roomChat.ts'
import { intIn, oneOf, own, textOrEmpty, uuid } from './effectValues.ts'

export interface NameResetEffect {
  kind: 'name_reset'
  roomId: string
  actorUserId: string
  actorRole: 'admin' | 'moderator'
  targetUserId: string
  targetSeatId: string
  at: number
  resetKind: MpNameResetKind
}

export type ParsedNameResetEffect = { ok: true; effect: NameResetEffect } | { ok: false; error: 'bad-envelope' }

/**
 * The `effect` of a name_reset envelope whose header roomEffects.ts already checked (id, kind,
 * sequence, and that `roomId` is the room of the id). Extra keys are ignored and dropped.
 */
export function parseNameResetEffect(roomId: string, effect: unknown): ParsedNameResetEffect {
  const actorUserId = uuid(own(effect, 'actorUserId'))
  const actorRole = oneOf(['admin', 'moderator'] as const, own(effect, 'actorRole'))
  const targetUserId = uuid(own(effect, 'targetUserId'))
  const targetSeatId = uuid(own(effect, 'targetSeatId'))
  const at = intIn(own(effect, 'at'), 1, 8_640_000_000_000_000)
  const resetKind = oneOf(MP_NAME_RESET_KINDS, own(effect, 'resetKind'))
  if (actorUserId == null || actorRole == null || targetUserId == null || targetSeatId == null || at == null || resetKind == null) {
    return { ok: false, error: 'bad-envelope' }
  }
  return { ok: true, effect: { kind: 'name_reset', roomId, actorUserId, actorRole, targetUserId, targetSeatId, at, resetKind } }
}

export const NAME_RESET_SQL = `
  select r.outcome, r.display_name
  from public.mp_room_name_reset(
    $1::text, $2::text::uuid, $3::text::bigint, to_timestamp($4::text::bigint / 1000.0),
    $5::text::uuid, $6::text, $7::text, $8::text::uuid, $9::text::uuid
  ) r`

/** The codes a refused reset is answered with; the room acks the command with it. */
export type NameResetRefusal =
  | 'forbidden'
  | 'chat-moderation-protected-target'
  | 'invalid-reset-name-target'
  | 'name-reset-rate-limited'
  | 'name-reset-superseded'
  | 'name-reset-stale'

export type NameResetRetry = 'room-not-in-directory' | 'member-pending' | 'db-error'

/** What the room gets with an applied reset (mpCore/room.ts, answeredResetName). */
// A type, not an interface: the room reads it as a plain record (RoomDelivery's `result`).
export type NameResetResult = {
  changed: boolean
  /** The new name of a `display_name` reset; null for a club reset. */
  displayName: string | null
}

export type NameResetOutcome =
  | { status: 'answered'; ok: true; outcome: string; result: NameResetResult }
  | { status: 'answered'; ok: false; outcome: string; error: NameResetRefusal }
  | { status: 'retry'; outcome: string; error: NameResetRetry }

const REFUSALS: Record<string, NameResetRefusal> = {
  forbidden: 'forbidden',
  'protected-target': 'chat-moderation-protected-target',
  'invalid-target': 'invalid-reset-name-target',
  'rate-limited': 'name-reset-rate-limited',
  superseded: 'name-reset-superseded',
}

// The name admin_reset_display_name writes: 'Jogador' and 16 upper-case hex digits (0242). The
// answer is read as any short name; the room cleans it again.
const RESET_NAME_MAX = 64

/**
 * A reset whose `at` is outside the window mp-api takes (older than the effect's life in the room,
 * or ahead of mp-api's clock): refused before the database is opened. Null: inside it. The window
 * of a chat moderation: both effects live an hour in the outbox.
 */
export function staleNameReset(effect: NameResetEffect, now: number): NameResetOutcome | null {
  if (effect.at >= now - CHAT_MODERATION_MAX_AGE_MS && effect.at <= now + CHAT_MODERATION_MAX_AHEAD_MS) return null
  return { status: 'answered', ok: false, outcome: 'stale', error: 'name-reset-stale' }
}

/** Applies one checked reset, keyed by its effect id. Throws on a database error. */
export async function applyNameReset(sql: SqlClient, effectId: string, seq: number, effect: NameResetEffect): Promise<NameResetOutcome> {
  const rows = await sql.unsafe(NAME_RESET_SQL, [
    effectId, effect.roomId, String(seq), String(effect.at), effect.actorUserId, effect.actorRole, effect.resetKind,
    effect.targetUserId, effect.targetSeatId,
  ])
  const outcome = textOrEmpty(rows[0]?.outcome)
  if (outcome === 'reset' || outcome === 'unchanged') {
    const raw = rows[0]?.display_name
    const displayName = effect.resetKind === 'display_name' && typeof raw === 'string' && raw.length > 0 && raw.length <= RESET_NAME_MAX ? raw : null
    // A name reset that wrote a name always answers it: without one the room would keep the old.
    if (effect.resetKind === 'display_name' && outcome === 'reset' && displayName == null) return { status: 'retry', outcome: 'unknown', error: 'db-error' }
    return { status: 'answered', ok: true, outcome, result: { changed: outcome === 'reset', displayName } }
  }
  const refusal = REFUSALS[outcome]
  if (refusal) return { status: 'answered', ok: false, outcome, error: refusal }
  if (outcome === 'room-not-in-directory' || outcome === 'member-pending') return { status: 'retry', outcome, error: outcome }
  return { status: 'retry', outcome: 'unknown', error: 'db-error' }
}
