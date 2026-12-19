// The effect sink of the Durable Object rooms (issue #1, "Result write-back and idempotency" and
// "Rooms, directory and limits"; Phase 3, 4/7): what mp-api does with an effect a RoomDO sends
// from its outbox (workers/mp-rooms/src/roomOutbox.ts). mp-rooms calls it through a service
// binding to the RoomEffects entrypoint (index.ts); it is on no route.
//
// Everything is written to Postgres as mp_api_writer (migrations 0246, 0247 and 0248). The effects
// of the game, `room_results` and `round_played`, are in roomSettlement.ts; the chat effects,
// `chat_report` and `chat_moderate`, in roomChat.ts; the name reset of a moderator, `name_reset`,
// in roomNameReset.ts (0253); the read of the gifts paid in a room, `gift_sync`, in roomGifts.ts
// (0254, read only). This module checks every envelope and applies
// the directory effects, with one plain SQL statement each:
//   - seat_claimed / seat_released: upsert the member row (room, account), active or not, only when
//     the effect's sequence is newer than the stored one. The directory row must exist: the create
//     route writes it before the room exists, so a missing one is retried, never dropped;
//   - room_status: update the directory row (status, human count, start and finish times) only when
//     the sequence is newer; a room with no row yet gets one with its code and status.
// A seat effect whose account is gone (the member row's foreign key refuses it: the account was
// deleted after the room seated it, or while the effect waited in the room's outbox) records
// nothing and queues the deletion for that room (public.mp_room_account_deletion_enqueue, 0255),
// which the cron delivers (roomDeletions.ts): the room the deletion's own queue could not see
// forgets the account too. A failed enqueue is `retry`: the effect comes back and queues it then.
// An older or repeated effect changes nothing and is answered as applied: the room deletes its row.
// So an effect may arrive any number of times, late, or after a newer one of the same account or
// room (the room retries, and gives up a slow call it then sends again): the tables end the same.
//
// Everything the sink does not apply is answered `retry`, never `ok: false` (which deletes the
// row in the room): a malformed envelope, no database binding, a database error, and what
// roomSettlement.ts and roomChat.ts name. `room_results` is never refused (AGENTS.md, fail-open
// doctrine). The one `ok: false` is a chat effect or a name reset the database decided to refuse
// (roomChat.ts, roomNameReset.ts: a report over the limit, a moderation or a reset by someone who
// is not a moderator, of a protected target, over the moderator's ceiling, or that a newer decision
// superseded), or one whose `at` is outside the window mp-api takes (`chat-moderation-stale`,
// `name-reset-stale`): the room acks the command with that code.
//
// No flag is read here. The rooms exist only behind MP_ROOM_RUNTIME (the routes of rooms.ts); a
// room that started under the flag must still deliver after the flag goes back to `edge`.
//
// Logs: one JSON line per effect with the effect id, kind, sequence, attempt, outcome and error
// class, and for the effects of the game the number of rows. Never an account id, a seat id, a
// room code, a name, a chat text or a database message.
//
// Deno-clean (tests/deno/mpRoomEffectsDb.ts runs it against the db:verify database): relative
// imports only, no Worker, Node or npm import.
import type { RoomEffect, RoomFinishReason, RoomStatus } from '../../../supabase/functions/_shared/mpCore/room.ts'
import type { SqlClient } from '../../../supabase/functions/_shared/mpSettlement/writer.ts'
import { ROOM_SEATS_MAX, UUID, errorClass, intIn, isObject, oneOf, own, roomCode as roomCodeOf, sqlState, uuid } from './effectValues.ts'
import { applyChatModerate, applyChatReport, parseChatEffect, staleModeration, type ChatEffect, type ChatRefusal, type ChatRetry } from './roomChat.ts'
import { applyGiftSync, type GiftSyncEffect, type GiftSyncResult } from './roomGifts.ts'
import { applyNameReset, parseNameResetEffect, staleNameReset, type NameResetEffect, type NameResetRefusal, type NameResetResult, type NameResetRetry } from './roomNameReset.ts'
import { applyRoomResults, applyRoundPlayed, parseGameEffect, type GameEffect, type GameEffectError } from './roomSettlement.ts'
import { errorName } from '../../../supabase/functions/_shared/errorLabel.ts'

/** The part of postgres.js the sink uses: sql.unsafe with $n parameters, and sql.begin for the settlement. */
export type EffectSql = SqlClient

export type EffectDb = { sql: EffectSql; close: () => Promise<void> }

// The answer mp-rooms applies (RoomDelivery, workers/mp-rooms/src/roomRuntime.ts): `answered` with
// ok true deletes the outbox row; `retry` keeps it for the next attempt.
export type RoomEffectRetryError =
  | 'db-unavailable'
  | 'db-error'
  | 'room-not-in-directory'
  | 'directory-conflict'
  | 'standings-pending'
  | GameEffectError
  | ChatRetry
  | NameResetRetry

// `result` goes to the reducer with the answer: the points of a room_results (room.ts,
// handleResultsAnswer), the end of a chat ban and the new name of a reset (handleEffectResult), the
// gifts of the room (handleGiftsAnswer). A refusal is a chat effect's or a name reset's.
export type RoomEffectAnswer =
  | { status: 'answered'; ok: true; result?: { rankingPointsByPlayerId: Record<string, number> } | { bannedUntil: number | null } | NameResetResult | GiftSyncResult }
  | { status: 'answered'; ok: false; error: ChatRefusal | NameResetRefusal }
  | { status: 'retry'; error: RoomEffectRetryError }

// The kinds, statuses and finish reasons of the reducer (mpCore/room.ts). Each is a record over the
// reducer's own type, so one the reducer gains or loses does not compile here until this module
// (and the checks of migration 0246, for a status or a reason) says what to do with it.
type EffectKind = RoomEffect['kind']
const EFFECT_KIND_SET: Record<EffectKind, true> = {
  seat_claimed: true,
  seat_released: true,
  room_status: true,
  chat_report: true,
  chat_moderate: true,
  name_reset: true,
  gift_sync: true,
  round_played: true,
  room_results: true,
}
const ROOM_STATUS_SET: Record<RoomStatus, true> = { lobby: true, drafting: true, ready: true, live: true, finished: true }
const FINISH_REASON_SET: Record<RoomFinishReason, true> = { abandoned: true, lifetime: true, complete: true }
const EFFECT_KINDS = Object.keys(EFFECT_KIND_SET) as EffectKind[]
/** Every status and finish reason a room_status may carry (the db:verify suite writes each one). */
export const ROOM_EFFECT_STATUSES = Object.keys(ROOM_STATUS_SET) as RoomStatus[]
export const ROOM_EFFECT_FINISH_REASONS = Object.keys(FINISH_REASON_SET) as RoomFinishReason[]

export type SeatEffect = { kind: 'seat_claimed' | 'seat_released'; roomId: string; userId: string; seatId: string }
export type StatusEffect = { kind: 'room_status'; roomId: string; status: RoomStatus; humanCount: number; at: number; reason: RoomFinishReason | null }

interface EnvelopeHeader {
  id: string
  seq: number
  attempt: number
  roomCode: string | null
}

export interface DirectoryEnvelope extends EnvelopeHeader {
  effect: SeatEffect | StatusEffect
}

export interface GameEnvelope extends EnvelopeHeader {
  effect: GameEffect
}

export interface ChatEnvelope extends EnvelopeHeader {
  effect: ChatEffect
}

export interface NameResetEnvelope extends EnvelopeHeader {
  effect: NameResetEffect
}

export interface GiftSyncEnvelope extends EnvelopeHeader {
  effect: GiftSyncEffect
}

type Envelope = DirectoryEnvelope | GameEnvelope | ChatEnvelope | NameResetEnvelope | GiftSyncEnvelope

export type ParsedEnvelope =
  | { ok: true; envelope: Envelope }
  | { ok: false; error: GameEffectError; id: string | null; kind: EffectKind | null; seq: number | null }

/**
 * The envelope mp-rooms sends (RoomOutboxEnvelope plus `roomCode`), checked field by field. Extra
 * keys are ignored. `id`, `kind` and `seq` of a refused envelope are given back only when they
 * passed their own check, for the log.
 */
export function parseRoomEffectEnvelope(value: unknown): ParsedEnvelope {
  const rawId = own(value, 'id')
  const idParts = typeof rawId === 'string' ? /^([0-9a-f-]{36}):([1-9][0-9]{0,15})$/.exec(rawId) : null
  const id = idParts && UUID.test(idParts[1]) ? (rawId as string) : null
  const kind = oneOf(EFFECT_KINDS, own(value, 'kind'))
  const seq = intIn(own(value, 'seq'), 1, Number.MAX_SAFE_INTEGER)
  const bad = { ok: false as const, error: 'bad-envelope' as const, id, kind, seq }
  if (!isObject(value) || !idParts || id == null || kind == null || seq == null) return bad
  if (`${idParts[1]}:${seq}` !== id) return bad
  const attempt = intIn(own(value, 'attempt'), 1, Number.MAX_SAFE_INTEGER)
  const rawCode = own(value, 'roomCode')
  const roomCode = rawCode === null ? null : roomCodeOf(rawCode) ?? undefined
  const effect = own(value, 'effect')
  const roomId = uuid(own(effect, 'roomId'))
  if (attempt == null || roomCode === undefined || !isObject(effect)) return bad
  if (own(effect, 'id') !== id || own(effect, 'kind') !== kind || roomId == null || roomId !== idParts[1]) return bad
  if (kind === 'chat_report' || kind === 'chat_moderate') {
    const chat = parseChatEffect(kind, roomId, effect)
    return chat.ok ? { ok: true, envelope: { id, seq, attempt, roomCode, effect: chat.effect } } : bad
  }
  if (kind === 'name_reset') {
    const reset = parseNameResetEffect(roomId, effect)
    return reset.ok ? { ok: true, envelope: { id, seq, attempt, roomCode, effect: reset.effect } } : bad
  }
  // Nothing but the room: its id is the one of the effect id (checked above).
  if (kind === 'gift_sync') return { ok: true, envelope: { id, seq, attempt, roomCode, effect: { kind, roomId } } }
  if (kind === 'room_results' || kind === 'round_played') {
    const game = parseGameEffect(kind, roomId, effect)
    return game.ok ? { ok: true, envelope: { id, seq, attempt, roomCode, effect: game.effect } } : { ...bad, error: game.error }
  }
  if (kind === 'room_status') {
    const status = oneOf(ROOM_EFFECT_STATUSES, own(effect, 'status'))
    const humanCount = intIn(own(effect, 'humanCount'), 0, ROOM_SEATS_MAX)
    const at = intIn(own(effect, 'at'), 0, Number.MAX_SAFE_INTEGER)
    const rawReason = own(effect, 'reason')
    const reason = rawReason === null ? null : oneOf(ROOM_EFFECT_FINISH_REASONS, rawReason)
    // The reducer sends a reason with `finished` only.
    if (status == null || humanCount == null || at == null || (rawReason !== null && reason == null)) return bad
    if (status !== 'finished' && reason != null) return bad
    return { ok: true, envelope: { id, seq, attempt, roomCode, effect: { kind, roomId, status, humanCount, at, reason } } }
  }
  const userId = uuid(own(effect, 'userId'))
  const seatId = uuid(own(effect, 'seatId'))
  if (userId == null || seatId == null) return bad
  return { ok: true, envelope: { id, seq, attempt, roomCode, effect: { kind, roomId, userId, seatId } } }
}

// One statement: the member row moves only to a newer sequence. `in_directory` tells a missing
// directory row (retry) from an older or repeated effect (nothing written, answered).
export const SEAT_EFFECT_SQL = `
  with directory as (
    select d.room_id from public.multiplayer_room_directory d where d.room_id = $1::text::uuid
  ), written as (
    insert into public.multiplayer_room_members as m
      (room_id, user_id, seat_id, active, seq, joined_at, left_at, updated_at)
    select directory.room_id, $2::text::uuid, $3::text, $4::text::boolean, $5::text::bigint,
      case when $4::text::boolean then now() end,
      case when $4::text::boolean then null else now() end,
      now()
    from directory
    on conflict (room_id, user_id) do update set
      seat_id = excluded.seat_id,
      active = excluded.active,
      seq = excluded.seq,
      joined_at = coalesce(excluded.joined_at, m.joined_at),
      left_at = excluded.left_at,
      updated_at = excluded.updated_at
    where m.seq < excluded.seq
    returning 1
  )
  select (select count(*) from directory)::int as in_directory, (select count(*) from written)::int as written`

// One statement: a room with no directory row gets one (a room created before the create route
// existed); otherwise the row moves only to a newer sequence. The start is the first status that
// is not `lobby` and stays; the finish time and reason are those of the newest status, so they
// are set with `finished` and by nothing else (the reducer never leaves `finished`).
export const STATUS_EFFECT_SQL = `
  insert into public.multiplayer_room_directory as d
    (room_id, code, status, human_count, started_at, finished_at, finish_reason, status_seq, updated_at)
  values (
    $1::text::uuid, $2::text, $3::text, $4::text::integer,
    case when $3::text <> 'lobby' then to_timestamp($5::text::bigint / 1000.0) end,
    case when $3::text = 'finished' then to_timestamp($5::text::bigint / 1000.0) end,
    $6::text, $7::text::bigint, now()
  )
  on conflict (room_id) do update set
    status = excluded.status,
    human_count = excluded.human_count,
    started_at = coalesce(d.started_at, excluded.started_at),
    finished_at = excluded.finished_at,
    finish_reason = excluded.finish_reason,
    status_seq = excluded.status_seq,
    updated_at = excluded.updated_at
  where d.status_seq < excluded.status_seq
  returning 1 as written`

// The same update without the insert, for an envelope with no room code (the room's state was
// gone when it was sent): a room with no directory row then waits for one.
export const STATUS_EFFECT_UPDATE_SQL = `
  with directory as (
    select d.room_id from public.multiplayer_room_directory d where d.room_id = $1::text::uuid
  ), written as (
    update public.multiplayer_room_directory d set
      status = $2::text,
      human_count = $3::text::integer,
      started_at = coalesce(d.started_at, case when $2::text <> 'lobby' then to_timestamp($4::text::bigint / 1000.0) end),
      finished_at = case when $2::text = 'finished' then to_timestamp($4::text::bigint / 1000.0) end,
      finish_reason = $5::text,
      status_seq = $6::text::bigint,
      updated_at = now()
    where d.room_id = $1::text::uuid and d.status_seq < $6::text::bigint
    returning 1
  )
  select (select count(*) from directory)::int as in_directory, (select count(*) from written)::int as written`

// `account-gone-unqueued`: the foreign key said the account is gone but the enqueue found it (or
// no directory row): nothing to queue, an anomaly the log keeps.
export type DirectoryOutcome = 'applied' | 'unchanged' | 'account-gone' | 'account-gone-unqueued' | 'room-not-in-directory' | 'directory-conflict'

export const ACCOUNT_GONE_ENQUEUE_SQL = `select public.mp_room_account_deletion_enqueue($1::text::uuid, $2::text::uuid) as queued`

function count(rows: Record<string, unknown>[], column: string): number {
  return Number(rows[0]?.[column] ?? 0)
}

// The member row's foreign key to auth.users (0246): the account was deleted after it sat down.
const MEMBER_USER_FKEY = 'multiplayer_room_members_user_id_fkey'

function constraintOf(error: unknown): string | null {
  const name = own(error, 'constraint_name') ?? own(error, 'constraint')
  return typeof name === 'string' ? name : null
}

/** Applies one checked directory effect. Throws on a database error other than the ones it names. */
export async function applyDirectoryEffect(sql: EffectSql, envelope: DirectoryEnvelope): Promise<DirectoryOutcome> {
  const { effect, seq } = envelope
  if (effect.kind === 'room_status') {
    if (envelope.roomCode == null) {
      const rows = await sql.unsafe(STATUS_EFFECT_UPDATE_SQL, [effect.roomId, effect.status, String(effect.humanCount), String(effect.at), effect.reason, String(seq)])
      if (count(rows, 'in_directory') === 0) return 'room-not-in-directory'
      return count(rows, 'written') > 0 ? 'applied' : 'unchanged'
    }
    try {
      const rows = await sql.unsafe(STATUS_EFFECT_SQL, [effect.roomId, envelope.roomCode, effect.status, String(effect.humanCount), String(effect.at), effect.reason, String(seq)])
      return rows.length > 0 ? 'applied' : 'unchanged'
    } catch (error) {
      // Another room holds the code (codes are never reused): an anomaly to look at, kept.
      if (sqlState(error) === '23505') return 'directory-conflict'
      throw error
    }
  }
  try {
    const rows = await sql.unsafe(SEAT_EFFECT_SQL, [effect.roomId, effect.userId, effect.seatId, effect.kind === 'seat_claimed' ? 'true' : 'false', String(seq)])
    if (count(rows, 'in_directory') === 0) return 'room-not-in-directory'
    return count(rows, 'written') > 0 ? 'applied' : 'unchanged'
  } catch (error) {
    if (sqlState(error) !== '23503' || constraintOf(error) !== MEMBER_USER_FKEY) throw error
  }
  // Outside the failed statement (no transaction is open): a throw here is the caller's retry.
  const queued = await sql.unsafe(ACCOUNT_GONE_ENQUEUE_SQL, [effect.roomId, effect.userId])
  return queued[0]?.queued === true ? 'account-gone' : 'account-gone-unqueued'
}

export interface RoomEffectDeps {
  /** A client for this call, or null when the deploy has no writer binding. */
  openDb: () => EffectDb | null
  /** Keeps the close of the client alive after the answer (ctx.waitUntil). Without it: awaited. */
  waitUntil?: (promise: Promise<unknown>) => void
  /** One JSON-able line per effect (index.ts writes it to the Worker's log). */
  log: (line: Record<string, unknown>) => void
  /** mp-api's clock, epoch ms (the window of a moderation's `at`). Default: Date.now. */
  now?: () => number
}

function isGameEnvelope(envelope: Envelope): envelope is GameEnvelope {
  return envelope.effect.kind === 'room_results' || envelope.effect.kind === 'round_played'
}

function isChatEnvelope(envelope: Envelope): envelope is ChatEnvelope {
  return envelope.effect.kind === 'chat_report' || envelope.effect.kind === 'chat_moderate'
}

function isNameResetEnvelope(envelope: Envelope): envelope is NameResetEnvelope {
  return envelope.effect.kind === 'name_reset'
}

function isGiftSyncEnvelope(envelope: Envelope): envelope is GiftSyncEnvelope {
  return envelope.effect.kind === 'gift_sync'
}

/** One effect from a room, end to end: check, apply, answer, log. Never throws. */
export async function applyRoomEffect(value: unknown, deps: RoomEffectDeps): Promise<RoomEffectAnswer> {
  const log = deps.log
  const parsed = parseRoomEffectEnvelope(value)
  const base = parsed.ok
    ? { evt: 'mp-room-effect', effectId: parsed.envelope.id, kind: parsed.envelope.effect.kind, seq: parsed.envelope.seq, attempt: parsed.envelope.attempt }
    : { evt: 'mp-room-effect', effectId: parsed.id, kind: parsed.kind, seq: parsed.seq, attempt: null }
  const retry = (error: RoomEffectRetryError, extra: Record<string, unknown> = {}): RoomEffectAnswer => {
    log({ ...base, outcome: 'retry', error, ...extra })
    return { status: 'retry', error }
  }
  if (!parsed.ok) return retry(parsed.error)
  const moderation = parsed.envelope.effect
  if (moderation.kind === 'chat_moderate') {
    const stale = staleModeration(moderation, (deps.now ?? Date.now)())
    if (stale) {
      log({ ...base, outcome: stale.outcome })
      return { status: 'answered', ok: false, error: 'chat-moderation-stale' }
    }
  }
  if (moderation.kind === 'name_reset') {
    const stale = staleNameReset(moderation, (deps.now ?? Date.now)())
    if (stale) {
      log({ ...base, outcome: stale.outcome })
      return { status: 'answered', ok: false, error: 'name-reset-stale' }
    }
  }

  let db: EffectDb | null
  try {
    db = deps.openDb()
  } catch (error) {
    return retry('db-error', { errorClass: errorClass(error) })
  }
  if (!db) return retry('db-unavailable')
  try {
    const { envelope } = parsed
    if (isGameEnvelope(envelope)) {
      const { effect } = envelope
      if (effect.kind === 'round_played') {
        const round = await applyRoundPlayed(db.sql, effect)
        log({ ...base, outcome: round.written > 0 ? 'applied' : 'unchanged', fixtures: round.fixtures, written: round.written })
        return { status: 'answered', ok: true }
      }
      // The writer's own events (a hash mismatch, a standings failure), by name only.
      const settled = await applyRoomResults(db.sql, effect, (event) => log({ ...base, outcome: 'writer-event', event }))
      if (!settled.ok) return retry(settled.error, { settlement: settled.outcome, results: settled.results })
      log({ ...base, outcome: settled.outcome, results: settled.results })
      return { status: 'answered', ok: true, result: { rankingPointsByPlayerId: settled.rankingPointsByPlayerId } }
    }
    if (isChatEnvelope(envelope)) {
      const { effect } = envelope
      const chat = effect.kind === 'chat_report'
        ? await applyChatReport(db.sql, effect)
        : await applyChatModerate(db.sql, envelope.id, envelope.seq, effect)
      if (chat.status === 'retry') return retry(chat.error)
      log({ ...base, outcome: chat.outcome })
      return chat.ok
        ? { status: 'answered', ok: true, ...(chat.result ? { result: chat.result } : {}) }
        : { status: 'answered', ok: false, error: chat.error }
    }
    if (isNameResetEnvelope(envelope)) {
      const reset = await applyNameReset(db.sql, envelope.id, envelope.seq, envelope.effect)
      if (reset.status === 'retry') return retry(reset.error)
      log({ ...base, outcome: reset.outcome })
      return reset.ok
        ? { status: 'answered', ok: true, result: reset.result }
        : { status: 'answered', ok: false, error: reset.error }
    }
    if (isGiftSyncEnvelope(envelope)) {
      const gifts = await applyGiftSync(db.sql, envelope.effect)
      if (gifts.status === 'retry') return retry(gifts.error, { read: gifts.outcome })
      log({ ...base, outcome: gifts.outcome, gifts: gifts.count })
      return { status: 'answered', ok: true, result: gifts.result }
    }
    const outcome = await applyDirectoryEffect(db.sql, envelope)
    if (outcome === 'room-not-in-directory' || outcome === 'directory-conflict') return retry(outcome)
    log({ ...base, outcome })
    return { status: 'answered', ok: true }
  } catch (error) {
    return retry('db-error', { errorClass: errorClass(error) })
  } finally {
    const closing = db.close().catch((error: unknown) => {
      console.warn(JSON.stringify({ evt: 'mp-api-db-close-error', error: errorName(error) }))
    })
    if (deps.waitUntil) deps.waitUntil(closing)
    else await closing
  }
}
