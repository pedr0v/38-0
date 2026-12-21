import { L } from './i18n'
import { getSupabase, type RpcAnswer } from './lib/supabase'
import { giftRecipientInvalidText, giftSelfText } from './membershipGifts'
import { isNativeExperience } from './native'

// The Patrono monthly gift (migration 0219): an active Patrono gives 1 month of Membro, once per
// calendar month in São Paulo time, to an account that is not a member. Free: no checkout opens.
// The server owns every rule; this module only asks and words the answers.

/**
 * The gift is a website thing, like every other gift (App Store rule 3.1.1, see `multiplayerGiftTiers`
 * in membershipGifts.ts): it moves no money, but it unlocks Membro for another account. This is the
 * one switch for the apps: while it is false the account block and the Patrono perk line stay out of
 * them, and the website keeps both. The server takes the gift of any Patrono account: the block is
 * what the apps do not show.
 */
export const PATRON_GIFT_IN_NATIVE_APPS = false

/** Whether this build offers the Patrono monthly gift (block and perk line). */
export function patronMonthlyGiftOn(): boolean {
  return PATRON_GIFT_IN_NATIVE_APPS || !isNativeExperience()
}

/** The days the gift adds to the friend's member clock. The server grants the same number. */
export const PATRON_GIFT_DAYS = 30

export type PatronGiftError =
  | 'patron-gift-not-patron'
  | 'patron-gift-already-used'
  | 'patron-gift-recipient-required'
  | 'patron-gift-recipient-not-found'
  | 'patron-gift-self'
  | 'patron-gift-recipient-member'
  | 'patron-gift-message-too-long'
  | 'patron-gift-unavailable'

const SERVER_ERRORS: readonly PatronGiftError[] = [
  'patron-gift-not-patron',
  'patron-gift-already-used',
  'patron-gift-recipient-required',
  'patron-gift-recipient-not-found',
  'patron-gift-self',
  'patron-gift-recipient-member',
  'patron-gift-message-too-long',
]

export interface PatronGiftSent {
  recipientName: string
  sentAt: string
}

export interface PatronGiftStatus {
  patron: boolean
  available: boolean
  usedThisMonth: boolean
  /** When the next calendar month (São Paulo) opens a new gift. */
  nextAt: string | null
  lastGift: PatronGiftSent | null
}

export type PatronGiftSendResult =
  | { ok: true, recipientName: string, sentAt: string, nextAt: string | null }
  | { ok: false, error: PatronGiftError }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function sentOf(value: unknown): PatronGiftSent | null {
  if (!isRecord(value)) return null
  const sentAt = text(value.sentAt)
  if (!sentAt) return null
  return { recipientName: text(value.recipientName) ?? L('um amigo', 'a friend', 'un amigo'), sentAt }
}

/** Reads the answer of `patron_gift_status`. Anything malformed reads as no answer. */
export function parsePatronGiftStatus(data: unknown): PatronGiftStatus | null {
  if (!isRecord(data) || typeof data.patron !== 'boolean' || typeof data.available !== 'boolean') return null
  return {
    patron: data.patron,
    available: data.available,
    usedThisMonth: data.usedThisMonth === true,
    nextAt: text(data.nextAt),
    lastGift: sentOf(data.lastGift),
  }
}

/** Reads the answer of `patron_gift_send`. An unknown refusal reads as unavailable. */
export function parsePatronGiftSend(data: unknown): PatronGiftSendResult {
  if (!isRecord(data)) return { ok: false, error: 'patron-gift-unavailable' }
  if (data.ok === true) {
    const sentAt = text(data.sentAt)
    if (!sentAt) return { ok: false, error: 'patron-gift-unavailable' }
    return {
      ok: true,
      recipientName: text(data.recipientName) ?? L('um amigo', 'a friend', 'un amigo'),
      sentAt,
      nextAt: text(data.nextAt),
    }
  }
  const error = SERVER_ERRORS.find((code) => code === data.error)
  return { ok: false, error: error ?? 'patron-gift-unavailable' }
}

/** The caller's own gift status, or null when the server did not answer. */
export async function fetchPatronGiftStatus(): Promise<PatronGiftStatus | null> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return null
    const reply: RpcAnswer = await supabase.rpc('patron_gift_status')
    const { data, error } = reply
    if (error) return null
    return parsePatronGiftStatus(data)
  } catch {
    return null
  }
}

/** Sends this month's gift. `recipient` is the cleaned identifier of `parseGiftRecipient`. */
export async function sendPatronGift(recipient: string, message?: string): Promise<PatronGiftSendResult> {
  try {
    const supabase = await getSupabase()
    if (!supabase) return { ok: false, error: 'patron-gift-unavailable' }
    const reply: RpcAnswer = await supabase.rpc('patron_gift_send', {
      p_recipient: recipient,
      p_message: message ?? null,
    })
    const { data, error } = reply
    if (error) return { ok: false, error: 'patron-gift-unavailable' }
    return parsePatronGiftSend(data)
  } catch {
    return { ok: false, error: 'patron-gift-unavailable' }
  }
}

/** The words a player reads for each refusal. */
export function patronGiftErrorText(error: PatronGiftError): string {
  switch (error) {
    case 'patron-gift-not-patron':
      return L('Só um Patrono ativo dá o presente do mês.', 'Only an active Patron gives the gift of the month.', 'Solo un Patrono activo da el regalo del mes.')
    case 'patron-gift-already-used':
      return L('O presente deste mês já foi dado.', 'This month’s gift was already given.', 'El regalo de este mes ya se dio.')
    case 'patron-gift-recipient-required':
      return giftRecipientInvalidText()
    case 'patron-gift-recipient-not-found':
      return L('Não achamos esse perfil. Confere o link ou o apelido.', 'We could not find that profile. Check the link or the nickname.', 'No encontramos ese perfil. Revisa el enlace o el apodo.')
    case 'patron-gift-self':
      return giftSelfText()
    case 'patron-gift-recipient-member':
      return L('Esse amigo já é membro. O presente vai pra quem ainda não é.', 'That friend is already a member. The gift goes to someone who is not.', 'Ese amigo ya es miembro. El regalo va para quien todavía no lo es.')
    case 'patron-gift-message-too-long':
      return L('O recado passa de 140 caracteres.', 'The note is over 140 characters.', 'La nota pasa de 140 caracteres.')
    default:
      return L('Não deu pra enviar agora. Tenta de novo daqui a pouco.', 'Could not send it right now. Try again in a moment.', 'No se pudo enviar ahora. Inténtalo de nuevo en un momento.')
  }
}
