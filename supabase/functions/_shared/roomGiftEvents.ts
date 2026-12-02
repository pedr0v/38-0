// The public room notice of a paid gift (migrations 0126 and 0238): the names the room shows for
// the payer and the recipient, and the newest ROOM_GIFT_EVENT_LIMIT notices. No imports: the legacy
// room function (through roomGift.ts) and the Durable Object rooms (mpCore/room.ts) read the same
// rules, in Deno, in Workers, in Node and in the browser bundle.

/** The room keeps the newest events only. The RPC in migration 0126 applies the same cap. */
export const ROOM_GIFT_EVENT_LIMIT = 20

export type RoomGiftTier = 'member' | 'patron'

/** The name of an account that a notice names and that has no seat row and no profile any more. */
export const ROOM_GIFT_UNKNOWN_NAME = 'Jogador'

/** The name an account has now, or nothing when it is not known. */
export type RoomGiftNameOf = (accountId: string) => string | null | undefined

/** One public room notice. It carries display names and the tier only, never an account id. */
export interface PublicRoomGiftEvent {
  id: string
  at: string
  payerName: string
  recipientName: string
  tier: RoomGiftTier
}

type Row = Record<string, unknown>

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** The account id of one side of a stored event, in the form the database writes it. */
function giftAccountId(value: unknown): string | undefined {
  const id = text(value)
  return id && UUID.test(id) ? id.toLowerCase() : undefined
}

/**
 * The name each account shows in the room: the name of its seat row. The order is the one the RPC
 * of 0126 used when it copied the name: a seat the account still holds first, then the newest row.
 *
 * The key is the account, not the row. In the lobby the 'left' row of a slot goes to the next
 * player (claim_multiplayer_room_seat, 0075) with another account and another name, so that player
 * is simply another key and never takes the name in a notice of whoever left.
 */
export function roomGiftSeatNames(players: unknown): Map<string, string> {
  const best = new Map<string, { left: boolean; joinedAt: number; name: string }>()
  for (const raw of Array.isArray(players) ? players : []) {
    const seat = record(raw)
    const account = giftAccountId(seat.auth_user_id)
    const name = text(seat.display_name)
    if (!account || !name || seat.is_cpu === true) continue
    const joinedAt = Date.parse(text(seat.joined_at) ?? '')
    const candidate = { left: seat.draft_status === 'left', joinedAt: Number.isFinite(joinedAt) ? joinedAt : 0, name }
    const current = best.get(account)
    const better = !current
      || (current.left && !candidate.left)
      || (current.left === candidate.left && candidate.joinedAt > current.joinedAt)
    if (better) best.set(account, candidate)
  }
  return new Map([...best].map(([account, seat]) => [account, seat.name.slice(0, 24)]))
}

/** The accounts that the stored events name, each one once. */
export function roomGiftAccountIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const ids = new Set<string>()
  for (const item of value) {
    const row = record(item)
    for (const id of [giftAccountId(row.payerUserId), giftAccountId(row.recipientUserId)]) {
      if (id) ids.add(id)
    }
  }
  return [...ids]
}

/**
 * The public part of `settings.giftEvents` for the room snapshot. It keeps the newest well-formed
 * events and drops everything else.
 *
 * A side that names its account shows what `nameOf` answers for it, and ROOM_GIFT_UNKNOWN_NAME
 * when it answers nothing: never the name the event holds, which may be one that was reset. A side
 * without an account (an event from before 0238) shows the name the event holds.
 */
export function publicRoomGiftEvents(value: unknown, nameOf: RoomGiftNameOf = () => undefined): PublicRoomGiftEvent[] {
  if (!Array.isArray(value)) return []
  const nameNow = (account: unknown, stored: unknown): string | undefined => {
    const id = giftAccountId(account)
    return id ? text(nameOf(id)) ?? ROOM_GIFT_UNKNOWN_NAME : text(stored)
  }
  return value.flatMap((item): PublicRoomGiftEvent[] => {
    const row = record(item)
    const id = text(row.id)
    const at = text(row.at)
    const payerName = nameNow(row.payerUserId, row.payerName)
    const recipientName = nameNow(row.recipientUserId, row.recipientName)
    const tier = row.tier === 'patron' ? 'patron' : row.tier === 'member' ? 'member' : null
    if (!id || !at || !Number.isFinite(Date.parse(at)) || !payerName || !recipientName || !tier) return []
    return [{
      id: id.slice(0, 64),
      at,
      payerName: payerName.slice(0, 24),
      recipientName: recipientName.slice(0, 24),
      tier,
    }]
  }).slice(-ROOM_GIFT_EVENT_LIMIT)
}
