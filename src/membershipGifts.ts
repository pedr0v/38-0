import { L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import type { MembershipTier } from './membershipTiers'

export interface MembershipGift {
  id: string
  payerName: string
  tier: MembershipTier
  days: number
  message: string | null
  createdAt: string | null
  seenAt: string | null
}

/** The longest note a gift carries. The claim RPC and the Woovi checkout apply the same limit. */
export const GIFT_MESSAGE_LIMIT = 140

const GIFT_USER_KEY = /^[0-9a-f]{64}$/
const GIFT_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * Reads the public identifier a player pastes. It accepts a profile link, a `/u/<key|slug>` path,
 * an `@slug` handle or the bare value. The server resolves the account; this only cleans the text.
 */
export function parseGiftRecipient(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const path = trimmed.match(/\/u\/([^/?#\s]+)/i)
  let value = path ? path[1] : trimmed
  try {
    value = decodeURIComponent(value)
  } catch { /* a stray percent sign stays as typed */ }
  value = value.replace(/^@/, '').replace(/\/+$/, '').trim().toLowerCase()
  if (!value || /[\s/?#]/.test(value)) return null
  return GIFT_USER_KEY.test(value) || GIFT_SLUG.test(value) ? value : null
}

/** What a player reads when the recipient field holds no profile link or nickname. */
export function giftRecipientInvalidText(): string {
  return L(
    'Cola o link do perfil do teu amigo (38zero.com.br/u/…) ou o apelido público dele.',
    'Paste your friend’s profile link (38zero.com.br/u/…) or their public nickname.',
    'Pega el enlace del perfil de tu amigo (38zero.com.br/u/…) o su apodo público.',
  )
}

/** What a player reads when the recipient is their own profile. */
export function giftSelfText(): string {
  return L(
    'Esse é o teu próprio perfil. Presente é pra outra pessoa.',
    'That is your own profile. A gift goes to someone else.',
    'Ese es tu propio perfil. Un regalo es para otra persona.',
  )
}

/**
 * The gifts a viewer can buy for one multiplayer seat. A CPU seat, the viewer's own seat, a seat
 * without a public key and the native app get none: gifts are PIX-only (App Store rule 3.1.1). A
 * member gets only Patrono. A seat that is already Patrono gets none.
 */
export function multiplayerGiftTiers(
  seat: { id: string; is_cpu?: boolean; user_key: string | null; is_member?: boolean; is_patron?: boolean },
  viewerPlayerId: string | null | undefined,
  native: boolean,
): MembershipTier[] {
  if (native || seat.is_cpu === true || seat.id === viewerPlayerId) return []
  if (!seat.user_key || !GIFT_USER_KEY.test(seat.user_key)) return []
  if (seat.is_patron === true) return []
  return seat.is_member === true ? ['patron'] : ['member', 'patron']
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function toGift(row: unknown): MembershipGift | null {
  if (!isRecord(row)) return null
  const id = text(row.id)
  if (!id) return null
  return {
    id,
    payerName: text(row.payer_name) ?? 'alguém',
    tier: row.tier === 'patron' ? 'patron' : 'member',
    days: typeof row.days === 'number' && Number.isFinite(row.days) ? row.days : 0,
    message: text(row.message),
    createdAt: text(row.created_at),
    seenAt: text(row.seen_at),
  }
}

/** Gifts the signed-in account received. The RPC never exposes the payer's account id or email. */
export async function fetchMyGifts(): Promise<MembershipGift[]> {
  const supabase = await getSupabase()
  if (!supabase) return []
  const reply: RpcAnswer = await supabase.rpc('membership_my_gifts')
  const { data, error } = reply
  if (error || !Array.isArray(data)) return []
  return data.map(toGift).filter((gift): gift is MembershipGift => !!gift)
}

export async function markGiftSeen(id: string): Promise<boolean> {
  const supabase = await getSupabase()
  if (!supabase) return false
  const reply: RpcAnswer = await supabase.rpc('membership_gift_mark_seen', { p_id: id })
  const { data, error } = reply
  return !error && data === true
}
