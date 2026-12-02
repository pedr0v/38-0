// The notice of the Passport miles (owner's decision, 22/11/2026): from the season they start with,
// the notification center lists the novelty and counts it as one unread notification until the
// player opens the center. It is a line of the center, never a dialog over the game, and it sells
// nothing, so the store apps list it too.
//
// The device keeps the receipt, as for the other notices that need no list of accounts
// (src/libertadoresMemberNotice.ts): a visitor without an account reads it too.
import { campaignNoticeShownHere } from './campaignNotice'
import { L } from './i18n'
import { PASS_FIRST_SEASON, PASS_MAX_LEVEL, passBonusStepsText, passStartsAtMs } from './multiplayerPass'
import { passNow, passSeasonLive } from './multiplayerPassLive'
import { multiplayerSeasonStartMs } from '../supabase/functions/_shared/multiplayerCreateLock'

export const PASS_MILES_NOTICE = 'pass-miles-2026-11'

/** Where this device keeps that an account (or the visitor) opened the center with the notice in it. */
export const passMilesNoticeReceipt = (userId: string | null): string => `${PASS_MILES_NOTICE}:${userId ?? 'guest'}`

/** The center lists the notice from the first season of the miles on. */
export function passMilesNoticeListed(now: number = passNow()): boolean {
  return passSeasonLive(now)
}

/**
 * The notice counts as unread: it is listed, the first season of the miles is still on (in the next
 * one it is no longer news) and this device has not shown it to the account.
 */
export function passMilesNoticeUnread(userId: string | null, now: number = passNow()): boolean {
  if (!passMilesNoticeListed(now)) return false
  const nextSeason = multiplayerSeasonStartMs(PASS_FIRST_SEASON + 1)
  if (nextSeason !== null && now >= nextSeason) return false
  return !campaignNoticeShownHere(passMilesNoticeReceipt(userId))
}

/** The day the miles start, as the other lines of the center date theirs: "30.11.2026". */
function startDay(): string {
  const startsAt = passStartsAtMs()
  if (startsAt === null) return ''
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', ...options }).format(startsAt)
  return `${part({ day: '2-digit' })}.${part({ month: '2-digit' })}.${part({ year: 'numeric' })}`
}

export interface PassMilesNoticeText {
  kicker: string
  title: string
  body: string
  action: string
}

export function passMilesNoticeText(): PassMilesNoticeText {
  const steps = passBonusStepsText()
  return {
    kicker: [startDay(), 'MULTIPLAYER'].filter(Boolean).join(' · '),
    title: L('O Passaporte agora tem milhas', 'The Passport now has miles', 'El Pasaporte ahora tiene millas'),
    body: L(
      `Toda sala rende milhas, que sobem seu Passaporte por ${PASS_MAX_LEVEL} níveis. Jogar campeonatos diferentes sobe mais rápido, e o bônus dos pontos da temporada vem em degraus: ${steps}.`,
      `Every room earns miles, which take your Passport through ${PASS_MAX_LEVEL} levels. Playing different competitions levels you up faster, and the bonus on your season points comes in steps: ${steps}.`,
      `Cada sala da millas, que suben tu Pasaporte por ${PASS_MAX_LEVEL} niveles. Jugar campeonatos distintos sube más rápido, y el bono de los puntos de la temporada llega por escalones: ${steps}.`,
    ),
    action: L('Ver meu Passaporte →', 'See my Passport →', 'Ver mi Pasaporte →'),
  }
}
