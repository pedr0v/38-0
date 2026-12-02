// Account notices: a club notice for a list of accounts, shown once per account across devices.
// The server picks the accounts (`public.account_notices`, migration 0183) and the first device
// that asks claims the notice (`claim_account_notice`). The text lives here, so a new notice is a
// migration with its rows plus a new entry in `ACCOUNT_NOTICES` below. The same accounts may get
// the text by email (email-broadcast, audience `account-notice:<key>`).
//
// Unlike the campaign notices, an account notice sells nothing, so it also opens in the native apps.
// A notice may carry an action that leads to the plans page (`action`): the text opens everywhere,
// its button only where the Patrono tier sells (`patronCallAvailable`, src/patronOffer.ts).
import { useEffect, useMemo, useState } from 'react'
import { useAuth } from './authContext'
import { campaignNoticeSaidNo, claimCampaignNotice, markCampaignNoticeShown } from './campaignNotice'
import { L, type Lang } from './i18n'

export interface AccountNoticeText {
  title: string
  body: string
  signature: string
}

export interface AccountNotice {
  key: string
  /** The client stops asking from this moment on (one RPC per visit of every signed-in account). */
  until: number
  text: Record<Lang, AccountNoticeText>
  /**
   * A second button under the text. `see_patron` leads to the Patrono section of the plans page;
   * the dialog shows it only where a call for the Patrono tier may show (`patronCallAvailable`).
   */
  action?: 'see_patron'
}

/**
 * Private leagues become a Patrono benefit (owner's decision, 19/11/2026). The season of every
 * league ends on 29/11 with the final table and the champion saved; from 30/11 00:00 Brasília a
 * league only scores while its owner is a Patrono, and it holds up to 100 players. The server
 * lists the league owners under the first key and the other league members under the second (an
 * account gets at most one of the two). Both texts speak of 29/11 as a day to come, so the client
 * stops asking when the season turns.
 */
const LEAGUE_PATRON_UNTIL = Date.parse('2026-11-30T03:00:00Z')
const TEAM_SIGNATURE = { pt: '— Equipe 38-0', en: '— The 38-0 team', es: '— Equipo 38-0' } as const

export const LEAGUE_PATRON_OWNER_NOTICE: AccountNotice = {
  key: 'league-patron-owner-2026-11',
  until: LEAGUE_PATRON_UNTIL,
  action: 'see_patron',
  text: {
    pt: {
      title: 'Sua liga muda na próxima temporada',
      body: 'A temporada da sua liga encerra em 29/11, com a tabela final e o campeão gravados. A partir de 30/11, a liga só pontua se o dono for Patrono, e passa a caber até 100 participantes. Se você virar Patrono, ela continua. Se não, ela fica congelada: todos ainda veem a liga, e ela volta quando você virar Patrono.',
      signature: TEAM_SIGNATURE.pt,
    },
    en: {
      title: 'Your league changes next season',
      body: "Your league's season ends on November 29, and the final table and the champion are saved. From November 30, a league only scores if its owner is a Patron, and it holds up to 100 players. If you become a Patron, it carries on. If not, it is frozen: everyone still sees the league, and it comes back when you become a Patron.",
      signature: TEAM_SIGNATURE.en,
    },
    es: {
      title: 'Tu liga cambia la próxima temporada',
      body: 'La temporada de tu liga termina el 29/11, con la tabla final y el campeón guardados. Desde el 30/11, la liga solo puntúa si su dueño es Patrono, y admite hasta 100 participantes. Si te haces Patrono, sigue. Si no, queda congelada: todos siguen viendo la liga, y vuelve cuando te hagas Patrono.',
      signature: TEAM_SIGNATURE.es,
    },
  },
}

export const LEAGUE_PATRON_MEMBER_NOTICE: AccountNotice = {
  key: 'league-patron-member-2026-11',
  until: LEAGUE_PATRON_UNTIL,
  text: {
    pt: {
      title: 'A liga muda na próxima temporada',
      body: 'A temporada da liga em que você joga encerra em 29/11, com a tabela final e o campeão gravados. A partir de 30/11, a liga só pontua se o dono for Patrono. Se o dono não for Patrono, ela fica congelada até ele virar. Entrar numa liga continua grátis, e só o Patrono cria liga nova.',
      signature: TEAM_SIGNATURE.pt,
    },
    en: {
      title: 'The league changes next season',
      body: 'The season of the league you play in ends on November 29, and the final table and the champion are saved. From November 30, a league only scores if its owner is a Patron. If the owner is not a Patron, it is frozen until they become one. Joining a league stays free, and only a Patron creates a new league.',
      signature: TEAM_SIGNATURE.en,
    },
    es: {
      title: 'La liga cambia la próxima temporada',
      body: 'La temporada de la liga en la que juegas termina el 29/11, con la tabla final y el campeón guardados. Desde el 30/11, la liga solo puntúa si su dueño es Patrono. Si el dueño no es Patrono, queda congelada hasta que lo sea. Entrar a una liga sigue siendo gratis, y solo un Patrono crea una liga nueva.',
      signature: TEAM_SIGNATURE.es,
    },
  },
}

/**
 * The membership CTA surface of the "Ver o Patrono" button of the league owner's notice: a call
 * for the Patrono tier (`isPatronCallSurface`, src/patronOffer.ts), so the plans page lands on its
 * Patrono section.
 */
export const PATRON_LEAGUE_NOTICE_SURFACE = 'patron_league_notice'

/**
 * Apology to the members whose Pix Automático renewal was charged while an error of ours did not
 * renew their membership (Pedro, 13/11). Their accounts were fixed by hand: one more month and
 * Patrono until the end of that period. The text speaks of that period, which ends in December for
 * every account on the list, so the client stops asking at the turn of the year. The email of
 * campaigns/desculpas-pix-2026-11 carries the same Portuguese text.
 */
export const PIX_RENEWAL_NOTICE: AccountNotice = {
  key: 'pix-renewal-2026-11',
  until: Date.parse('2027-01-01T00:00:00-03:00'),
  text: {
    pt: {
      title: 'Desculpa pela falha no seu membro',
      body: 'A renovação automática do seu Pix foi cobrada, mas um erro nosso não renovou o seu membro. Já corrigimos: seu membro está ativo, e como pedido de desculpas você é Patrono até o fim deste período. Obrigado pela paciência.',
      signature: '— Pedro, 38-0',
    },
    en: {
      title: 'Sorry about the problem with your membership',
      body: 'Your automatic Pix renewal was charged, but an error on our side did not renew your membership. We have fixed it: your membership is active, and as an apology you are a Patron until the end of this period. Thank you for your patience.',
      signature: '— Pedro, 38-0',
    },
    es: {
      title: 'Disculpa por la falla en tu membresía',
      body: 'La renovación automática de tu Pix se cobró, pero un error nuestro no renovó tu membresía. Ya lo corregimos: tu membresía está activa y, como disculpa, eres Patrono hasta el final de este período. Gracias por tu paciencia.',
      signature: '— Pedro, 38-0',
    },
  },
}

/** Every notice, in the order the client asks for them: the first one the server grants opens first. */
const ACCOUNT_NOTICES: readonly AccountNotice[] = [LEAGUE_PATRON_OWNER_NOTICE, LEAGUE_PATRON_MEMBER_NOTICE, PIX_RENEWAL_NOTICE]

/** The notices the client asks for now, in order; a notice leaves the list once its `until` has passed. */
export function activeAccountNotices(now: number): AccountNotice[] {
  return ACCOUNT_NOTICES.filter((notice) => now < notice.until)
}

export function accountNoticeText(notice: AccountNotice): AccountNoticeText {
  const { pt, en, es } = notice.text
  return { title: L(pt.title, en.title, es.title), body: L(pt.body, en.body, es.body), signature: L(pt.signature, en.signature, es.signature) }
}

export interface AccountNoticeState {
  /** The claimed notice, until the player closes it. */
  notice: AccountNotice | null
  /**
   * True once this account has nothing left to show: a visitor, an account on no list, every
   * notice already shown, or the last one closed. The campaign notices wait for it, so an account
   * notice is never stacked under or over a sales notice, nor a second account notice behind them.
   */
  settled: boolean
  dismiss: () => void
}

/**
 * How long a device keeps the server's "no" for an account and a notice (off the list, or the
 * notice already shown on another device). Every signed-in account asks, and only a few are on a
 * list: one claim a day per device and notice instead of one per visit.
 */
export const ACCOUNT_NOTICE_NO_TTL_MS = 24 * 60 * 60 * 1000

/** What this visit learned about each notice of an account: open on screen, or nothing (left) to show. */
type NoticeAnswers = { userId: string; byKey: Readonly<Record<string, 'open' | 'done'>> }
const NO_ANSWERS: NoticeAnswers['byKey'] = {}

/**
 * Asks the server for the active notices one at a time, in order, and only when a notice can open
 * at once: on the Home with nothing over it (`eligible`) and with the account's profile in
 * (`paidResolved`, as the Black Friday notice), since the profile tells whether the favorite-club
 * question is still to come and cover the Home. A claim marks the notice as shown on the server, so
 * the next key is asked only after the server said no to the one before, or the player closed it:
 * one notice on screen at a time, and none marked as shown behind another. A device that showed a
 * notice keeps a local receipt and never asks for it again. A server "no" is kept for a day per
 * notice, and a visit whose every notice has one settles at once. A failed claim counts as nothing
 * to show, so it never holds the other notices back, and the next visit asks again.
 */
export function useAccountNotice(eligible: boolean): AccountNoticeState {
  const auth = useAuth()
  const userId = auth.isRegistered ? auth.userId : null
  // The visit's start is enough for a cutoff at a turn of season or year and for a day-old "no".
  const [startedAt] = useState(Date.now)
  // The notices this account may still be asked for in this visit, in order.
  const pending = useMemo(
    () => (userId
      ? activeAccountNotices(startedAt).filter((notice) => !campaignNoticeSaidNo(notice.key, userId, ACCOUNT_NOTICE_NO_TTL_MS, startedAt))
      : []),
    [userId, startedAt],
  )
  const [answers, setAnswers] = useState<NoticeAnswers | null>(null)
  const answered = answers && answers.userId === userId ? answers.byKey : NO_ANSWERS
  const open = pending.find((notice) => answered[notice.key] === 'open') ?? null
  // The next key to ask: none while a notice is on screen.
  const next = open ? null : pending.find((notice) => !(notice.key in answered)) ?? null
  const canClaim = auth.ready && !!userId && !!next && eligible && auth.paidResolved
  useEffect(() => {
    if (!canClaim || !userId || !next) return
    let cancelled = false
    const { key, result } = claimCampaignNotice(next.key, userId, 'claim_account_notice', { keepNoFor: ACCOUNT_NOTICE_NO_TTL_MS })
    void result.then(show => {
      if (cancelled) return
      if (show) markCampaignNoticeShown(key)
      setAnswers(current => ({ userId, byKey: { ...(current?.userId === userId ? current.byKey : NO_ANSWERS), [next.key]: show ? 'open' : 'done' } }))
    })
    return () => { cancelled = true }
  }, [canClaim, userId, next])
  return {
    notice: open,
    // `next` stays set while the account may still be asked (the profile not in, the Home covered).
    settled: auth.ready && !open && !next,
    dismiss: () => {
      if (open && userId) setAnswers({ userId, byKey: { ...answered, [open.key]: 'done' } })
    },
  }
}
