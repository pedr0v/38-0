import type { BillingDbClient } from './billing.ts'
import type { RoomGiftTier } from './roomGiftEvents.ts'
import { errorMessage } from './errorLabel.ts'

// The public part of the notices (the names the room shows) lives in roomGiftEvents.ts, a module
// without imports: the Durable Object rooms (mpCore/room.ts) show the same list.
export {
  publicRoomGiftEvents,
  ROOM_GIFT_EVENT_LIMIT,
  ROOM_GIFT_UNKNOWN_NAME,
  roomGiftAccountIds,
  roomGiftSeatNames,
} from './roomGiftEvents.ts'
export type { PublicRoomGiftEvent, RoomGiftNameOf, RoomGiftTier } from './roomGiftEvents.ts'

// A gift that a player buys inside a multiplayer room announces itself in that room.
// 1. woovi-checkout checks the room with resolveGiftRoomContext and stores it on the attempt.
// 2. The Woovi grant path calls announceRoomGift after the payment clears.
// 3. The multiplayer-room snapshot exposes the list through publicRoomGiftEvents.
//
// An event names the accounts of the payer and of the recipient (payerUserId, recipientUserId,
// migration 0238), and the snapshot shows the name each account has in the room now. A name reset
// renames the seat rows and the profile, so the notice follows it. The two names an event also
// holds are what a function from before 0238 shows, and what an event without accounts shows.
//
// A Durable Object room (multiplayer refactor, migration 0254) has no row in multiplayer_rooms. When
// the code names no legacy room, step 1 asks the directory (mp_room_gift_room) and stores the context
// with `runtime: 'do'`; step 2 then records the event with mp_room_gift_record, and the room pulls its
// list through mp-api (mp_room_gifts).

/** What `billing_attempts.context` stores for a gift from a multiplayer room. */
export interface GiftRoomContext {
  room_id: string
  room_code: string
  /** 'do' for a Durable Object room of the directory (0254). Absent for a legacy room. */
  runtime?: 'do'
}

export type GiftRoomContextFailure =
  | 'invalid-room-code'
  | 'room-not-found'
  | 'room-finished'
  | 'payer-seat-missing'
  | 'room-read-failed'

export type GiftRoomContextResult =
  | { ok: true; context: GiftRoomContext | null }
  | { ok: false; reason: GiftRoomContextFailure }

export interface RoomGiftAnnouncement {
  /** The Woovi correlation id. It finds the attempt that holds the room context. */
  correlationId: string
  /** The grant key of the payment. The RPC uses it to keep the announcement idempotent. */
  grantKey: string
  payerUserId: string
  recipientUserId: string
  tier: RoomGiftTier
}

export type RoomGiftAnnouncementResult =
  | 'no-context'
  | 'recorded'
  | 'duplicate'
  | 'room-not-found'
  | 'room-finished'
  | 'failed'

type Row = Record<string, unknown>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ROOM_CODE = /^[A-Z0-9]{4,8}$/

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * The key of the checkout row. woovi-checkout writes `attempt:<user id>:<attempt id>`, and the
 * correlation id is `<user id>:<attempt id>` (wooviCorrelationId), so the two always match.
 */
export function roomGiftAttemptKey(correlationId: string): string {
  return `attempt:${correlationId}`
}

/** A room code has four to eight letters or digits. The function returns it in upper case. */
export function normalizeGiftRoomCode(value: unknown): string | null {
  const code = text(value)?.toUpperCase()
  return code && ROOM_CODE.test(code) ? code : null
}

/**
 * Checks the room that a gift checkout names. The room must be open and the payer must hold an
 * active seat in it. No context is a valid result: the gift then has no room announcement.
 */
export async function resolveGiftRoomContext(
  db: BillingDbClient,
  payerUserId: string,
  rawContext: unknown,
): Promise<GiftRoomContextResult> {
  if (rawContext === undefined || rawContext === null) return { ok: true, context: null }
  const code = normalizeGiftRoomCode(record(rawContext).roomCode)
  if (!code) return { ok: false, reason: 'invalid-room-code' }

  const { data: room, error: roomError } = await db.from('multiplayer_rooms')
    .select('id,status')
    .eq('code', code)
    .maybeSingle()
  if (roomError) return { ok: false, reason: 'room-read-failed' }
  const roomId = text(room?.id)
  if (!roomId) return resolveDirectoryGiftRoom(db, payerUserId, code)
  if (room?.status === 'finished') return { ok: false, reason: 'room-finished' }

  const { data: seats, error: seatError } = await db.from('multiplayer_players')
    .select('id,draft_status,is_cpu')
    .eq('room_id', roomId)
    .eq('auth_user_id', payerUserId)
    .limit(5)
  if (seatError) return { ok: false, reason: 'room-read-failed' }
  const seated = (seats ?? []).some((seat) => seat.is_cpu !== true && seat.draft_status !== 'left')
  if (!seated) return { ok: false, reason: 'payer-seat-missing' }
  return { ok: true, context: { room_id: roomId, room_code: code } }
}

/**
 * The Durable Object room a code names (mp_room_gift_room, 0254), asked when no legacy room has the
 * code. Until the function is deployed (PGRST202) the answer stays what it was: room-not-found.
 */
async function resolveDirectoryGiftRoom(
  db: BillingDbClient,
  payerUserId: string,
  code: string,
): Promise<GiftRoomContextResult> {
  try {
    const { data, error } = await db.rpc('mp_room_gift_room', { p_code: code, p_payer_user_id: payerUserId })
    if (error) {
      if (error.code === 'PGRST202') return { ok: false, reason: 'room-not-found' }
      console.warn('[room-gift] directory room read failed', error.code ?? 'unknown')
      return { ok: false, reason: 'room-read-failed' }
    }
    const answer = record(data)
    if (answer.ok === true) {
      const roomId = text(answer.roomId)
      if (!roomId || !UUID.test(roomId)) return { ok: false, reason: 'room-read-failed' }
      return { ok: true, context: { room_id: roomId, room_code: code, runtime: 'do' } }
    }
    const reason = text(answer.reason)
    if (reason === 'room-not-found' || reason === 'room-finished' || reason === 'payer-seat-missing') {
      return { ok: false, reason }
    }
    return { ok: false, reason: 'room-read-failed' }
  } catch {
    return { ok: false, reason: 'room-read-failed' }
  }
}

/**
 * Announces a paid gift in the room where its checkout started. The grant already landed, so this
 * step never throws. A failure only writes a log line; the next replay of the payment retries it.
 */
export async function announceRoomGift(
  db: BillingDbClient,
  gift: RoomGiftAnnouncement,
): Promise<RoomGiftAnnouncementResult> {
  try {
    // Read the checkout row by its own key. The grant writes a `payment:` audit row with the same
    // checkout_id just before this step. That row is newer and has no context.
    const { data, error } = await db.from('billing_attempts')
      .select('context')
      .eq('provider', 'woovi')
      .eq('attempt_key', roomGiftAttemptKey(gift.correlationId))
      .maybeSingle()
    if (error && error.code !== 'PGRST116') {
      console.warn('[room-gift] context read failed', error.code ?? 'unknown')
      return 'failed'
    }
    const context = record(record(data).context)
    const roomId = text(context.room_id)
    if (!roomId || !UUID.test(roomId)) return 'no-context'

    // A Durable Object room keeps its gifts in mp_room_gifts (0254); a legacy room in its settings.
    const recordRpc = context.runtime === 'do' ? 'mp_room_gift_record' : 'record_multiplayer_room_gift'
    const { data: outcome, error: rpcError } = await db.rpc(recordRpc, {
      p_room_id: roomId,
      p_grant_key: gift.grantKey,
      p_payer_user_id: gift.payerUserId,
      p_recipient_user_id: gift.recipientUserId,
      p_tier: gift.tier,
    })
    if (rpcError) {
      console.warn('[room-gift] announcement failed', rpcError.code ?? 'unknown')
      return 'failed'
    }
    const result = record(outcome)
    if (result.recorded === true) return 'recorded'
    const reason = text(result.reason)
    if (reason === 'room-not-found' || reason === 'room-finished') return reason
    return 'duplicate'
  } catch (error) {
    console.warn('[room-gift] announcement failed', errorMessage(error))
    return 'failed'
  }
}
