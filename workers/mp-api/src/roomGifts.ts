// The effect sink of the Durable Object rooms: the gifts paid in a room (`gift_sync`,
// mpCore/room.ts). A seated player's client asks right after its gift checkout answered paid; the
// room sends this effect, and mp-api reads the room's gifts from Postgres through
// public.mp_room_gifts (migration 0254): the newest 20, oldest first, with the accounts and the
// tier (no name: the room shows the names the accounts have in it). The Edge Function of the payment wrote them (_shared/roomGift.ts,
// mp_room_gift_record), so what a room shows always comes from a payment Postgres recorded, never
// from a client.
//
// Read only, so any number of deliveries of one effect give the same kind of answer: `answered`
// ok with `result.gifts` (the room keeps the ones it does not hold yet). A database error is
// `retry`. The list carries account ids to the room, which keeps them on the server: a snapshot
// sends names only (roomGiftNotices).
//
// Logs (roomEffects.ts writes them): the outcome and the number of gifts. Never an account id.
//
// Deno-clean (tests/deno/mpRoomGiftDb.ts runs it against the db:verify database): relative imports
// only, no Worker, Node or npm import.
import type { SqlClient } from '../../../supabase/functions/_shared/mpSettlement/writer.ts'

export interface GiftSyncEffect {
  kind: 'gift_sync'
  roomId: string
}

export const GIFT_SYNC_SQL = `select public.mp_room_gifts($1::text::uuid) as gifts`

// The function answers 20 at most (ROOM_GIFT_EVENT_LIMIT); more is not its answer.
const GIFTS_MAX = 20

// A type, not an interface: the room reads it as a plain record (RoomDelivery's `result`).
export type GiftSyncResult = {
  gifts: Record<string, unknown>[]
}

export type GiftSyncOutcome =
  | { status: 'answered'; ok: true; outcome: 'read'; count: number; result: GiftSyncResult }
  | { status: 'retry'; outcome: 'unreadable'; error: 'db-error' }

/** Reads the gifts of the room. Throws on a database error. */
export async function applyGiftSync(sql: SqlClient, effect: GiftSyncEffect): Promise<GiftSyncOutcome> {
  const rows = await sql.unsafe(GIFT_SYNC_SQL, [effect.roomId])
  let gifts: unknown = rows[0]?.gifts
  // postgres.js parses jsonb; a client without that parser gives its text.
  if (typeof gifts === 'string') {
    try {
      gifts = JSON.parse(gifts) as unknown
    } catch {
      gifts = null
    }
  }
  if (!Array.isArray(gifts) || gifts.length > GIFTS_MAX || !gifts.every((gift) => gift != null && typeof gift === 'object' && !Array.isArray(gift))) {
    return { status: 'retry', outcome: 'unreadable', error: 'db-error' }
  }
  const list = gifts as Record<string, unknown>[]
  return { status: 'answered', ok: true, outcome: 'read', count: list.length, result: { gifts: list } }
}
