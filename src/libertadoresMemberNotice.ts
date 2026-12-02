// The notice of the Libertadores becoming a member cup in solo play (owner's decision, 19/11/2026;
// the rule is libertadoresIsMemberCup in src/entitlements.ts). Before the rule starts, a free
// player who played the Libertadores lately reads it once, on the Home.
//
// The server keeps no record of a solo game, so there is no list of accounts to make
// (src/accountNotices.ts needs one): the device answers from what it holds. That also reaches a
// visitor without an account. A player "played the Libertadores lately" when this device has
// - a campaign or a draft of the Libertadores in progress, or
// - the Libertadores as the competition the Home opens on, or
// - a Libertadores campaign of the last 30 days on the trophy wall. The wall keeps the 20 best
//   campaigns and does not tell a Daily Challenge run from a campaign, so a few players who only
//   played the Libertadores Daily read the notice too; it tells them that the Daily stays open.
//
// It sells nothing and has no button besides "close", so it opens in the store apps too.
import { useEffect, useMemo, useState } from 'react'
import type { AccountNotice } from './accountNotices'
import { useAuth } from './authContext'
import { campaignNoticeShownHere, markCampaignNoticeShown } from './campaignNotice'
import { engineVersionStartsAtMs } from './engineSchedule'
import { libertadoresIsMemberCup } from './entitlements'
import { campaignsInProgress, loadMenuPrefs } from './persistence'
import { loadRecords, recordKind } from './records'
import { serverNow } from './serverClock'
import type { StorageScope } from './storageScope'

export const LIBERTADORES_MEMBER_NOTICE = 'libertadores-member-2026-11'

/** How far back a campaign on the trophy wall counts as "lately". */
export const LIBERTADORES_NOTICE_LOOKBACK_DAYS = 30

const DAY_MS = 86_400_000

const isLibertadores = (entry: { league?: string; mode: string }): boolean =>
  entry.league === 'libertadores' || entry.mode === 'libertadores'

/** This device holds a sign that its player played the solo Libertadores lately (see the top of the file). */
export function playedLibertadoresLately(scope: StorageScope, now: number): boolean {
  if (campaignsInProgress(scope).some(isLibertadores)) return true
  if (loadMenuPrefs(scope).league === 'libertadores') return true
  // A record carries the day it ended ("2026-11-12"), in UTC.
  const since = new Date(now - LIBERTADORES_NOTICE_LOOKBACK_DAYS * DAY_MS).toISOString().slice(0, 10)
  return loadRecords(scope).some((record) => recordKind(record) === 'single' && isLibertadores(record) && record.date >= since)
}

// The day the rule starts, as a reader in Brazil dates it: "30/11", "November 30".
function startDay(startsAt: number): { numeric: string; english: string } {
  const part = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', ...options }).format(startsAt)
  return {
    numeric: `${part({ day: '2-digit' })}/${part({ month: '2-digit' })}`,
    english: `${part({ month: 'long' })} ${part({ day: 'numeric' })}`,
  }
}

/**
 * The notice, in the shape the club notice dialog draws (AccountNoticeDialog). `startsAt` is the
 * moment the rule starts (epoch ms): the text names that day and the client stops showing it then.
 */
export function libertadoresMemberNotice(startsAt: number): AccountNotice {
  const day = startDay(startsAt)
  return {
    key: LIBERTADORES_MEMBER_NOTICE,
    until: startsAt,
    text: {
      pt: {
        title: `A Libertadores muda em ${day.numeric}`,
        body: `A partir de ${day.numeric}, a Libertadores passa a ser uma copa de Membro para jogar sozinho. A campanha que você já começou vai até o fim normalmente. E a Libertadores continua aberta a todos no Desafio do Dia, na Arena e na Liga do Fim de Semana.`,
        signature: '— Equipe 38-0',
      },
      en: {
        title: `The Libertadores changes on ${day.english}`,
        body: `From ${day.english}, the Libertadores becomes a member cup in solo play. A campaign you have already started goes on to its end as usual. And the Libertadores stays open to everyone in the Daily Challenge, the Arena and the Weekend League.`,
        signature: '— The 38-0 team',
      },
      es: {
        title: `La Libertadores cambia el ${day.numeric}`,
        body: `Desde el ${day.numeric}, la Libertadores pasa a ser una copa de Miembro para jugar solo. La campaña que ya empezaste sigue hasta el final con normalidad. Y la Libertadores sigue abierta a todos en el Desafío del Día, la Arena y la Liga del Fin de Semana.`,
        signature: '— Equipo 38-0',
      },
    },
  }
}

/** Where this device keeps that it showed the notice to an account (or to the visitor). */
export const libertadoresMemberNoticeReceipt = (userId: string | null): string => `${LIBERTADORES_MEMBER_NOTICE}:${userId ?? 'guest'}`

export interface LibertadoresMemberNoticeState {
  /** The notice, while it is open. */
  notice: AccountNotice | null
  /**
   * True once this visit has nothing of this notice to show: a member, a player without a sign of
   * the Libertadores, a notice already shown on this device, the rule already on, or the notice
   * closed. The campaign notices wait for it, so this one is never stacked with a sales notice.
   */
  settled: boolean
  dismiss: () => void
}

/**
 * Opens the notice once per device and account, when it can show at once: on the Home with nothing
 * over it (`eligible`) and with the profile of a signed-in account in, which tells a member from a
 * free player. The device keeps a receipt as soon as the notice opens.
 */
export function useLibertadoresMemberNotice(eligible: boolean): LibertadoresMemberNoticeState {
  const auth = useAuth()
  const userId = auth.userId
  // The start of the visit is enough for a rule that starts on a day and for a 30-day window.
  const [startedAt] = useState(serverNow)
  const receipt = libertadoresMemberNoticeReceipt(userId)
  // Read on every render: the server can move the start after the first one (noteServerEngineSchedule).
  const startsAt = engineVersionStartsAtMs()
  const notice = useMemo(() => libertadoresMemberNotice(startsAt), [startsAt])
  const due = useMemo(
    () => !libertadoresIsMemberCup(startedAt) && !campaignNoticeShownHere(receipt) && playedLibertadoresLately(userId, startedAt),
    [startedAt, receipt, userId],
  )
  // `paid` is only known once the profile of a signed-in account is in.
  const profileIn = auth.ready && auth.paidResolved
  const wanted = due && profileIn && !auth.paid
  const [closed, setClosed] = useState<string | null>(null)
  const open = wanted && eligible && closed !== receipt
  useEffect(() => {
    if (open) markCampaignNoticeShown(receipt)
  }, [open, receipt])
  return {
    notice: open ? notice : null,
    settled: !due || (profileIn && (auth.paid || closed === receipt)),
    dismiss: () => setClosed(receipt),
  }
}
