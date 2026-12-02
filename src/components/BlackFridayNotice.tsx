import { useEffect, useState } from 'react'
import { useNoticeDialog } from './useNoticeDialog'
import { useAuth } from '../authContext'
import {
  BLACK_FRIDAY_CAMPAIGN,
  blackFridayAccount,
  blackFridayAccountKey,
  blackFridayMoney,
  blackFridayOfferVisible,
  blackFridaySubscriber,
  useBlackFridayOffers,
  useFinishedCampaign,
  type BlackFridayOffer,
  type BlackFridayOfferKey,
} from '../blackFriday'
import { claimCampaignNotice, markCampaignNoticeShown } from '../campaignNotice'
import { L } from '../i18n'
import { storeSubscriptionCopy } from '../storeSubscription'
import type { CheckoutPlan } from '../billing'
import { BlackFridayBand } from './BlackFridayBand'

// The owner-approved prices, printed only if the open window has no row for that offer.
const FALLBACK_PRICES = {
  BRL: { 'member-annual': 59, 'patron-annual': 179 },
  USD: { 'member-annual': 29, 'patron-annual': 89 },
} as const

/** The price of a yearly offer in the currency of the open offers, e.g. `R$59` or `US$29`. */
function price(offers: readonly BlackFridayOffer[], key: Exclude<BlackFridayOfferKey, 'patron-upgrade'>): string {
  const currency = offers[0]?.currency ?? 'BRL'
  return blackFridayMoney({ currency }, offers.find((offer) => offer.key === key)?.price ?? FALLBACK_PRICES[currency][key])
}

/**
 * One "BLACK FRIDAY 38-0" notice per account, across devices (`claim_black_friday_notice`), while
 * the server window is open. Same masthead as the other club notices. Never on the native apps.
 *
 * It never opens on a first visit: only after the player has finished a first campaign (a season,
 * a Daily Challenge or a room), and only where `eligible` says so, which is the Home with nothing
 * else open. So it never covers a match or a result (Pedro, 17/11).
 */
export function BlackFridayNotice({ eligible, onBuy, onOffers }: {
  eligible: boolean
  onBuy: (plan: CheckoutPlan) => void
  onOffers: () => void
}) {
  const auth = useAuth()
  const account = blackFridayAccount(auth)
  const { offers, now } = useBlackFridayOffers(blackFridayAccountKey({ ...account, userId: auth.userId }))
  const [visible, setVisible] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  // The server's answer for this account (it knows what was already bought) hides what it refuses.
  const mine = offers.filter((offer) => blackFridayOfferVisible(offer, account, now))
  // Every account hears about the Black Friday once while the window is open (Pedro, 13/11). An
  // account with nothing left to buy gets the announcement without the buy buttons.
  const hasOffers = offers.length > 0
  const canBuy = mine.length > 0
  const member = price(offers, 'member-annual')
  const patron = price(offers, 'patron-annual')
  // Outside Brazil the offers sell by card on Stripe: no Pix there.
  const rails = offers[0]?.currency === 'USD'
    ? L('no cartão', 'by card', 'con tarjeta')
    : L('no Pix ou no cartão', 'by Pix or card', 'por Pix o tarjeta')
  const finishedCampaign = useFinishedCampaign(auth.userId)
  // Nothing is claimed before the first campaign ends, so the one showing is not spent unseen.
  const allowed = eligible && auth.ready && auth.paidResolved && hasOffers && finishedCampaign
  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    const { key, result } = claimCampaignNotice(BLACK_FRIDAY_CAMPAIGN, auth.userId, 'claim_black_friday_notice')
    void result.then((show) => {
      if (cancelled || !show) return
      markCampaignNoticeShown(key)
      setVisible(true)
    })
    return () => { cancelled = true }
  }, [allowed, auth.userId])
  const open = allowed && visible && !dismissed
  const dismiss = () => setDismissed(true)
  const dialog = useNoticeDialog(open)
  if (!open) return null
  return (
    <dialog ref={dialog} className="lifetime-dialog app-launch-dialog black-friday-dialog" aria-label="Black Friday 38-0" onCancel={dismiss}>
      <header className="app-launch-masthead">
        <span className="app-launch-wordmark"><b>38<span>-0</span></b> · {L('AVISO DO CLUBE', 'CLUB ANNOUNCEMENT', 'AVISO DEL CLUB')}</span>
        <button type="button" autoFocus onClick={dismiss} aria-label={L('Fechar aviso', 'Close announcement', 'Cerrar aviso')}>×</button>
      </header>
      {canBuy
        ? <BlackFridayBand offers={mine} now={now} subscriber={blackFridaySubscriber(account, mine)} onBuy={(plan) => { dismiss(); onBuy(plan) }} />
        : (
          <section className="black-friday-band black-friday-info">
            <h2>BLACK FRIDAY 38-0</h2>
            <p>{L(
              `A Black Friday do 38-0 está no ar até 27/11: Membro anual por ${member} e Patrono anual por ${patron} no 1º ano, só no site, ${rails}.`,
              `The 38-0 Black Friday is on until Nov 27: Yearly Member for ${member} and Yearly Patron for ${patron} for the first year, on the website only, ${rails}.`,
              `La Black Friday de 38-0 está activa hasta el 27/11: Miembro anual por ${member} y Patrono anual por ${patron} el primer año, solo en el sitio, ${rails}.`,
            )} {auth.storeSubscriptionRenews
              // A subscription that renews in the App Store or Google Play is not the best the account
              // can take: the site sells it nothing while the store keeps charging (0184).
              ? storeSubscriptionCopy()
              : L(
                  'Sua conta já tem o melhor que dá para levar, então chame os amigos.',
                  'Your account already has the best it can take, so bring your friends.',
                  'Tu cuenta ya tiene lo mejor que puede llevar, así que invita a tus amigos.',
                )}</p>
          </section>
        )}
      {/* The way out stays on screen: the row sticks to the bottom edge of the dialog, whatever
          the height of the offers above it. */}
      <div className="black-friday-dialog-actions">
        <button className="lifetime-dialog-skip" onClick={() => { dismiss(); onOffers() }}>
          {L('Ver todos os planos', 'See every plan', 'Ver todos los planes')}
        </button>
        <button className="lifetime-dialog-skip" onClick={dismiss}>{L('Agora não, vou jogar', 'Not now, let’s play', 'Ahora no, voy a jugar')}</button>
      </div>
    </dialog>
  )
}
