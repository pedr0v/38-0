// The effect sink of the Durable Object rooms, part 3 (issue #1, refactor plan 3.3): what mp-api does
// with the two chat effects a room sends.
//
//   - chat_report: a player reported a line. mp-api files it in multiplayer_chat_reports through
//     public.mp_room_chat_report (migration 0248), as reportChatMessage does for a legacy room.
//   - chat_moderate: the admin or a seated moderator banned or unbanned a seat's account. mp-api
//     applies it through public.mp_room_chat_moderate (0248): one transaction that checks the role
//     in Postgres (never the room's claim), the seat and the protected targets, writes the ban and,
//     for a moderator, the audit row with the context the room sent.
//
// The two functions decide; this module checks the effect, calls one statement and turns the
// function's answer into the room's:
//   - a decision is `answered`: ok (filed, repeated, banned, unbanned, expired) or a refusal with
//     the code the room acks the command with (`report-rate-limited`, `forbidden`,
//     `chat-moderation-protected-target`, `invalid-chat-ban-target`, `chat-moderation-superseded`,
//     `chat-moderation-stale`). A refusal deletes the row in the room: a retry would get the same
//     answer;
//   - no directory row, or a member row still on its way: `retry`.
// A ban's answer carries `bannedUntil`, epoch ms (null: permanent), the end the database wrote, so
// the room refuses the target's next line until then (mpCore/room.ts, answeredBanUntil). A ban that
// ran out before it arrived (`expired`) answers the ban that stands, or its own past end.
//
// Order. A moderation carries `at`, when the room took the command. The function refuses it
// (`superseded`) when a newer decision about the account was taken anywhere (another room, the
// dashboard, a legacy room), so a late delivery never undoes it. mp-api takes `at` only within the
// life of the effect in the room's outbox (an hour) and up to a minute ahead of its own clock
// (`chat-moderation-stale` otherwise, before the database is opened).
//
// Once, however many times the effect arrives: a report is unique on reporter and line; a
// moderation keeps its answer under the effect id, and a repeat gets it back (0248).
//
// What the room sends that mp-api does not trust: the role (`actorRole` only says which check to
// run), the names and e-mails (the function reads the profile and auth.users). What it does take
// from the room: the reported line, its author and the context lines, which exist nowhere else
// (the chat of a Durable Object room lives in the room). Each is checked against the reducer's own
// limits, and only the known keys of a context line are kept.
//
// Logs (roomEffects.ts writes them): the outcome only. Never an account id, a seat id, a name, a
// chat text, a reason or a database message.
//
// Deno-clean (tests/deno/mpRoomChatDb.ts runs it against the db:verify database): relative imports
// only, no Worker, Node or npm import.
import {
  MP_CHAT_BAN_HOURS_MAX,
  MP_CHAT_BAN_REASON_MAX,
  MP_CHAT_BODY_MAX,
  MP_CHAT_REPORT_DETAIL_MAX,
  MP_CHAT_REPORT_REASONS,
  type MpChatReportReason,
} from '../../../supabase/functions/_shared/mpCore/protocol.ts'
import {
  ROOM_MODERATION_ROOM_CONTEXT,
  ROOM_MODERATION_TARGET_CONTEXT,
  ROOM_REPORT_CONTEXT_MAX,
} from '../../../supabase/functions/_shared/mpCore/room.ts'
import type { SqlClient } from '../../../supabase/functions/_shared/mpSettlement/writer.ts'
import { cleanName } from '../../../supabase/functions/_shared/multiplayerResultRows.ts'
import { intIn, isObject, oneOf, own, textOrEmpty, uuid } from './effectValues.ts'

// A seat's name as the room holds it (the same bound as roomSettlement.ts).
const DISPLAY_NAME_MAX = 200
// A context line's time: the reducer writes toISOString().
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
// The window of a moderation's `at` against mp-api's clock: the room drops a chat effect an hour
// after it took it (ROOM_OUTBOX_EXPIRY_MS, mp-rooms/src/roomOutbox.ts), plus a margin for a slow
// last delivery; ahead, a minute of clock difference between the room and mp-api.
export const CHAT_MODERATION_MAX_AGE_MS = 65 * 60 * 1000
export const CHAT_MODERATION_MAX_AHEAD_MS = 60 * 1000

export interface ContextLine {
  display_name: string
  body: string
  created_at: string
}

export interface ReportEffect {
  kind: 'chat_report'
  roomId: string
  reporterUserId: string
  reason: MpChatReportReason
  reasonDetail: string | null
  message: { id: string; seatId: string; authorUserId: string | null; displayName: string; body: string; createdAt: number }
  context: ContextLine[]
}

export interface ModerateEffect {
  kind: 'chat_moderate'
  roomId: string
  actorUserId: string
  actorRole: 'admin' | 'moderator'
  targetUserId: string
  targetSeatId: string
  at: number
  action: 'ban' | 'unban'
  banHours: number | null
  permanent: boolean
  reason: string | null
  context: (ContextLine & { is_target: boolean })[]
}

export type ChatEffect = ReportEffect | ModerateEffect
export type ParsedChatEffect = { ok: true; effect: ChatEffect } | { ok: false; error: 'bad-envelope' }

// Code points, as the protocol cuts chat text (protocol.ts) and as char_length counts in Postgres.
function textUpTo(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  // A string of `max` UTF-16 units or fewer has `max` code points or fewer; past that, count them
  // (the payload of a row is at most 256 KiB, roomOutbox.ts).
  if (value.length <= max) return value
  return Array.from(value).length <= max ? value : null
}

function contextLines(value: unknown, max: number, withTarget: false): ContextLine[] | null
function contextLines(value: unknown, max: number, withTarget: true): (ContextLine & { is_target: boolean })[] | null
function contextLines(value: unknown, max: number, withTarget: boolean): (ContextLine & { is_target?: boolean })[] | null {
  if (!Array.isArray(value) || value.length > max) return null
  const out: (ContextLine & { is_target?: boolean })[] = []
  for (const raw of value) {
    const displayName = textUpTo(own(raw, 'display_name'), DISPLAY_NAME_MAX)
    const body = textUpTo(own(raw, 'body'), MP_CHAT_BODY_MAX)
    const createdAt = own(raw, 'created_at')
    if (!isObject(raw) || displayName == null || body == null || typeof createdAt !== 'string' || !ISO_TIME.test(createdAt)) return null
    if (!Number.isFinite(Date.parse(createdAt))) return null
    const line: ContextLine & { is_target?: boolean } = { display_name: displayName, body, created_at: createdAt }
    if (withTarget) {
      const isTarget = own(raw, 'is_target')
      if (typeof isTarget !== 'boolean') return null
      line.is_target = isTarget
    }
    out.push(line)
  }
  return out
}

/**
 * The `effect` of a chat_report or chat_moderate envelope whose header roomEffects.ts already checked
 * (id, kind, sequence, and that `roomId` is the room of the id). Extra keys are ignored and dropped.
 */
export function parseChatEffect(kind: 'chat_report' | 'chat_moderate', roomId: string, effect: unknown): ParsedChatEffect {
  const bad = { ok: false as const, error: 'bad-envelope' as const }
  if (kind === 'chat_report') {
    const reporterUserId = uuid(own(effect, 'reporterUserId'))
    const reason = oneOf(MP_CHAT_REPORT_REASONS, own(effect, 'reason'))
    const rawDetail = own(effect, 'reasonDetail')
    const reasonDetail = rawDetail === null ? null : textUpTo(rawDetail, MP_CHAT_REPORT_DETAIL_MAX)
    const message = own(effect, 'message')
    const id = uuid(own(message, 'id'))
    const seatId = uuid(own(message, 'seatId'))
    const rawAuthor = own(message, 'authorUserId')
    const authorUserId = rawAuthor === null ? null : uuid(rawAuthor)
    const displayName = textUpTo(own(message, 'displayName'), DISPLAY_NAME_MAX)
    const body = textUpTo(own(message, 'body'), MP_CHAT_BODY_MAX)
    const createdAt = intIn(own(message, 'createdAt'), 1, 8_640_000_000_000_000)
    const context = contextLines(own(effect, 'context'), ROOM_REPORT_CONTEXT_MAX, false)
    if (reporterUserId == null || reason == null || (rawDetail !== null && reasonDetail == null) || !isObject(message)) return bad
    if (id == null || seatId == null || (rawAuthor !== null && authorUserId == null) || displayName == null || body == null) return bad
    if (createdAt == null || context == null) return bad
    return {
      ok: true,
      effect: {
        kind,
        roomId,
        reporterUserId,
        reason,
        reasonDetail,
        // The name a report stores, as reportChatMessage cleans it.
        message: { id, seatId, authorUserId, displayName: cleanName(displayName), body, createdAt },
        context: context.map((line) => ({ ...line, display_name: cleanName(line.display_name) })),
      },
    }
  }

  const actorUserId = uuid(own(effect, 'actorUserId'))
  const actorRole = oneOf(['admin', 'moderator'] as const, own(effect, 'actorRole'))
  const targetUserId = uuid(own(effect, 'targetUserId'))
  const targetSeatId = uuid(own(effect, 'targetSeatId'))
  const action = oneOf(['ban', 'unban'] as const, own(effect, 'action'))
  const at = intIn(own(effect, 'at'), 1, 8_640_000_000_000_000)
  const rawHours = own(effect, 'banHours')
  const permanent = own(effect, 'permanent')
  const rawReason = own(effect, 'reason')
  const reason = rawReason === null ? null : textUpTo(rawReason, MP_CHAT_BAN_REASON_MAX)
  const context = contextLines(own(effect, 'context'), ROOM_MODERATION_ROOM_CONTEXT + ROOM_MODERATION_TARGET_CONTEXT, true)
  if (actorUserId == null || actorRole == null || targetUserId == null || targetSeatId == null || action == null || at == null) return bad
  if (typeof permanent !== 'boolean' || (rawReason !== null && reason == null) || context == null) return bad
  const banHours = rawHours === null ? null
    : typeof rawHours === 'number' && Number.isFinite(rawHours) && rawHours > 0 && rawHours <= MP_CHAT_BAN_HOURS_MAX ? rawHours
    : undefined
  if (banHours === undefined) return bad
  // An unban carries no length; a ban exactly one of hours and permanent (banAction, room.ts).
  if (action === 'unban' ? banHours != null || permanent : (banHours != null) === permanent) return bad
  return { ok: true, effect: { kind, roomId, actorUserId, actorRole, targetUserId, targetSeatId, at, action, banHours, permanent, reason, context } }
}

export const CHAT_REPORT_SQL = `
  select public.mp_room_chat_report(
    $1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid, $5::text::uuid,
    $6::text, $7::text, to_timestamp($8::text::bigint / 1000.0), $9::text::jsonb, $10::text, $11::text
  ) as outcome`

export const CHAT_MODERATE_SQL = `
  select m.outcome, m.banned_until_ms
  from public.mp_room_chat_moderate(
    $1::text, $2::text::uuid, $3::text::bigint, to_timestamp($4::text::bigint / 1000.0),
    $5::text::uuid, $6::text, $7::text::uuid, $8::text::uuid,
    $9::text, $10::text::numeric, $11::text::boolean, $12::text, $13::text::jsonb
  ) m`

/** The codes a refused chat effect is answered with; the room acks the command with it. */
export type ChatRefusal =
  | 'report-rate-limited'
  | 'forbidden'
  | 'chat-moderation-protected-target'
  | 'invalid-chat-ban-target'
  | 'chat-moderation-superseded'
  | 'chat-moderation-stale'

export type ChatRetry = 'room-not-in-directory' | 'member-pending' | 'db-error'

export type ChatOutcome =
  | { status: 'answered'; ok: true; outcome: string; result?: { bannedUntil: number | null } }
  | { status: 'answered'; ok: false; outcome: string; error: ChatRefusal }
  | { status: 'retry'; outcome: string; error: ChatRetry }

const REPORT_OUTCOMES: Record<string, ChatOutcome> = {
  filed: { status: 'answered', ok: true, outcome: 'filed' },
  repeated: { status: 'answered', ok: true, outcome: 'repeated' },
  'rate-limited': { status: 'answered', ok: false, outcome: 'rate-limited', error: 'report-rate-limited' },
  'room-not-in-directory': { status: 'retry', outcome: 'room-not-in-directory', error: 'room-not-in-directory' },
}

const MODERATE_REFUSALS: Record<string, ChatRefusal> = {
  forbidden: 'forbidden',
  'protected-target': 'chat-moderation-protected-target',
  'invalid-target': 'invalid-chat-ban-target',
  superseded: 'chat-moderation-superseded',
}

function bannedUntilOf(value: unknown): number | null | undefined {
  if (value == null) return null
  const ms = typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value) ? Number(value) : NaN
  return Number.isSafeInteger(ms) ? ms : undefined
}

/**
 * A moderation whose `at` is outside the window mp-api takes (older than the effect's life in the
 * room, or ahead of mp-api's clock): refused before the database is opened. Null: inside it.
 */
export function staleModeration(effect: ModerateEffect, now: number): ChatOutcome | null {
  if (effect.at >= now - CHAT_MODERATION_MAX_AGE_MS && effect.at <= now + CHAT_MODERATION_MAX_AHEAD_MS) return null
  return { status: 'answered', ok: false, outcome: 'stale', error: 'chat-moderation-stale' }
}

/** Files one checked report. Throws on a database error. */
export async function applyChatReport(sql: SqlClient, effect: ReportEffect): Promise<ChatOutcome> {
  const { message } = effect
  const rows = await sql.unsafe(CHAT_REPORT_SQL, [
    effect.roomId, effect.reporterUserId, message.id, message.authorUserId, message.seatId,
    message.displayName, message.body, String(message.createdAt), JSON.stringify(effect.context),
    effect.reason, effect.reasonDetail,
  ])
  const outcome = textOrEmpty(rows[0]?.outcome)
  return REPORT_OUTCOMES[outcome] ?? { status: 'retry', outcome: 'unknown', error: 'db-error' }
}

/** Applies one checked moderation, keyed by its effect id. Throws on a database error. */
export async function applyChatModerate(sql: SqlClient, effectId: string, seq: number, effect: ModerateEffect): Promise<ChatOutcome> {
  const rows = await sql.unsafe(CHAT_MODERATE_SQL, [
    effectId, effect.roomId, String(seq), String(effect.at), effect.actorUserId, effect.actorRole, effect.targetUserId, effect.targetSeatId,
    effect.action, effect.banHours == null ? null : String(effect.banHours), String(effect.permanent), effect.reason,
    JSON.stringify(effect.context),
  ])
  const outcome = textOrEmpty(rows[0]?.outcome)
  if (outcome === 'banned' || outcome === 'expired') {
    const bannedUntil = bannedUntilOf(rows[0]?.banned_until_ms)
    // A ban that ran out always comes with an end: without one the room would start it again.
    if (outcome === 'expired' && bannedUntil === undefined) return { status: 'retry', outcome: 'unknown', error: 'db-error' }
    // A ban with no readable end: the room keeps what the moderator asked (answeredBanUntil).
    return bannedUntil === undefined
      ? { status: 'answered', ok: true, outcome }
      : { status: 'answered', ok: true, outcome, result: { bannedUntil } }
  }
  if (outcome === 'unbanned') return { status: 'answered', ok: true, outcome }
  const refusal = MODERATE_REFUSALS[outcome]
  if (refusal) return { status: 'answered', ok: false, outcome, error: refusal }
  if (outcome === 'room-not-in-directory' || outcome === 'member-pending') return { status: 'retry', outcome, error: outcome }
  return { status: 'retry', outcome: 'unknown', error: 'db-error' }
}
