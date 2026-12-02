import { useEffect, useState } from 'react'
import { useNoticeDialog } from './useNoticeDialog'
import { useAuth } from '../authContext'
import {
  BLACK_FRIDAY_CAMPAIGN,
  blackFridayAccount,
  blackFridayAccountKey,
  blackFridayMoney,
  blackFridayOfferVisible,
  blackFridayRailsSell,
  blackFridaySubscriber,
  useBlackFridayOffers,
  useFinishedCampaign,
  type BlackFridayOffer,
} from '../blackFriday'
import { BLACK_FRIDAY_LAST_DAYS_CAMPAIGN, blackFridayLastDaysOn } from '../blackFridayLastDays'
import { campaignNoticeClaimMade, campaignNoticeSeen, markCampaignNoticeShown } from '../campaignNotice'
import { L } from '../i18n'
import { storeSubscriptionCopy } from '../storeSubscription'
import type { CheckoutPlan } from '../billing'
import { BlackFridayBand, BlackFridayDeadline } from './BlackFridayBand'

/** The price of a yearly offer the server reports open, e.g. `R$59` or `US$29`; null without that row. */
function offerPrice(offers: readonly BlackFridayOffer[], key: BlackFridayOffer['key']): string | null {
  const offer = offers.find((row) => row.key === key)
  return offer ? blackFridayMoney(offer, offer.price) : null
}

/**
 * "Últimos dias da Black Friday": one reminder on the website on 26/11 and 27/11 (Brasília), also to
 * a player who already saw the one-time notice (src/blackFridayLastDays.ts). Same dialog and band as
 * `BlackFridayNotice`, the headline says the campaign is ending.
 *
 * It waits for what the one-time notice waits for: a finished first campaign, and the clear Home
 * (`eligible`, from App). It opens in the app shell of the website too, where the club notices are
 * items of Notificações, but never on the native apps (they have no offers). Its receipt is per
 * browser and account (`black-friday-2026-last-days:<account>`), written when it opens.
 *
 * Where the one-time notice can open by itself (`original`: the website without the shell), the
 * reminder waits for that notice's claim: if the notice opens on this visit, it already tells the
 * same and the reminder is spent with it; if it does not (already shown), the reminder opens. A
 * notice opened from its item of Notificações counts the same way.
 */
export function BlackFridayLastDaysNotice({ eligible, original, onBuy, onOffers }: {
  eligible: boolean
  original: boolean
  onBuy: (plan: CheckoutPlan) => void
  onOffers: () => void
}) {
  const auth = useAuth()
  const userId = auth.userId
  const account = blackFridayAccount(auth)
  const { offers, now } = useBlackFridayOffers(blackFridayAccountKey({ ...account, userId }))
  const [visible, setVisible] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const finishedCampaign = useFinishedCampaign(userId)
  const mine = offers.filter((offer) => blackFridayOfferVisible(offer, account, now))
  const canBuy = mine.length > 0 && blackFridayRailsSell(mine)
  // An offer of the account that no rail sells now: the reminder says the purchase is unavailable.
  const unavailable = mine.length > 0 && !canBuy && !auth.storeSubscriptionRenews
  // Once per browser: a reminder seen by the visitor is not shown again to the account that signs in.
  const seen = campaignNoticeSeen(BLACK_FRIDAY_LAST_DAYS_CAMPAIGN, userId) || campaignNoticeSeen(BLACK_FRIDAY_LAST_DAYS_CAMPAIGN, null)
  const allowed = eligible && auth.ready && !!auth.paidResolved && offers.length > 0 && blackFridayLastDaysOn(now) && finishedCampaign
  const waiting = allowed && !visible && !seen
  useEffect(() => {
    if (!waiting) return
    // The one-time notice claims in its own effect, which runs before this one (App renders it
    // first). While it has not, `now` (one tick a second while the window is open) looks again.
    const claim = campaignNoticeClaimMade(BLACK_FRIDAY_CAMPAIGN, userId)
    if (!claim && original) return
    let cancelled = false
    void (claim ?? Promise.resolve(false)).then((originalOpens) => {
      if (cancelled) return
      markCampaignNoticeShown(`${BLACK_FRIDAY_LAST_DAYS_CAMPAIGN}:${userId ?? 'guest'}`)
      if (!originalOpens) setVisible(true)
    })
    return () => { cancelled = true }
  }, [waiting, original, userId, now])
  const open = allowed && visible && !dismissed
  const dismiss = () => setDismissed(true)
  const dialog = useNoticeDialog(open)
  if (!open) return null
  const title = L('Últimos dias da Black Friday', 'Last days of Black Friday', 'Últimos días del Black Friday')
  const endsAt = offers[0]?.endsAt ?? null
  const usd = offers[0]?.currency === 'USD'
  const member = offerPrice(offers, 'member-annual')
  const patron = offerPrice(offers, 'patron-annual')
  const prices = [
    member && L(`Membro anual por ${member}`, `Yearly Member for ${member}`, `Miembro anual por ${member}`),
    patron && L(`Patrono anual por ${patron}`, `Yearly Patron for ${patron}`, `Patrono anual por ${patron}`),
  ].filter(Boolean).join(L(' e ', ' and ', ' y '))
  return (
    <dialog ref={dialog} className="lifetime-dialog app-launch-dialog black-friday-dialog black-friday-last-days" aria-label={title} onCancel={dismiss}>
      <header className="app-launch-masthead">
        <span className="app-launch-wordmark"><b>38<span>-0</span></b> · {L('AVISO DO CLUBE', 'CLUB ANNOUNCEMENT', 'AVISO DEL CLUB')}</span>
        <button type="button" autoFocus onClick={dismiss} aria-label={L('Fechar aviso', 'Close announcement', 'Cerrar aviso')}>×</button>
      </header>
      {canBuy
        ? <BlackFridayBand offers={mine} now={now} headline={title} subscriber={blackFridaySubscriber(account, mine)} onBuy={(plan) => { dismiss(); onBuy(plan) }} />
        : (
          <section className="black-friday-band black-friday-info">
            <p className="black-friday-kicker">BLACK FRIDAY 38-0</p>
            <h2>{title}</h2>
            {unavailable
              // The account has an offer but no rail sells it now (rails switched off): no price
              // that reads as a purchase open, only that it is not available now.
              ? <p>{L(
                  'A compra da Black Friday está indisponível agora. Tente de novo mais tarde.',
                  'Black Friday checkout is unavailable right now. Please try again later.',
                  'La compra del Black Friday no está disponible ahora. Inténtalo de nuevo más tarde.',
                )}</p>
              : <p>{prices && L(
                  `${prices} no 1º ano, só no site. `,
                  `${prices} for the first year, on the website only. `,
                  `${prices} el primer año, solo en el sitio. `,
                )}{auth.storeSubscriptionRenews
                  // A subscription that renews in the App Store or Google Play: the site sells it nothing.
                  ? storeSubscriptionCopy()
                  : L(
                      'Sua conta já tem o melhor que dá para levar, então chame os amigos.',
                      'Your account already has the best it can take, so bring your friends.',
                      'Tu cuenta ya tiene lo mejor que puede llevar, así que invita a tus amigos.',
                    )}</p>}
            {endsAt && <BlackFridayDeadline endsAt={endsAt} usd={usd} />}
          </section>
        )}
      <div className="black-friday-dialog-actions">
        <button className="lifetime-dialog-skip" onClick={() => { dismiss(); onOffers() }}>
          {L('Ver todos os planos', 'See every plan', 'Ver todos los planes')}
        </button>
        <button className="lifetime-dialog-skip" onClick={dismiss}>{L('Agora não, vou jogar', 'Not now, let’s play', 'Ahora no, voy a jugar')}</button>
      </div>
    </dialog>
  )
}
