import { useId } from 'react'
import { asaasCardOffersAvailable, stripeCardOffersAvailable, wooviPixAvailable, type CheckoutPlan } from '../billing'
import {
  blackFridayCountdown,
  blackFridayOfferTitle,
  blackFridayPriceLine,
  blackFridayRenewalNote,
  type BlackFridayOffer,
} from '../blackFriday'
import { L } from '../i18n'
import './BlackFridayBand.css'

interface Props {
  /** Open offers the account may take. The band renders nothing when the list is empty. */
  offers: readonly BlackFridayOffer[]
  now: number
  busy?: boolean
  /** The account pays a recurring subscription now: say what happens to it. */
  subscriber?: boolean
  /**
   * Inside a section that already has its title (the Patrono section of the plans page, the card of
   * a member): no headline of its own, only the campaign name, the countdown and the offers.
   */
  compact?: boolean
  /** The headline in place of "O melhor preço do ano." (the reminder of the last days). */
  headline?: string
  onBuy: (plan: CheckoutPlan) => void
}

/** Until when the campaign runs and where its prices hold: `Até sexta-feira, 27/11, 23:59 (Brasília). …`. */
export function BlackFridayDeadline({ endsAt, usd }: { endsAt: string; usd: boolean }) {
  return (
    <p className="black-friday-deadline">
      {L('Até ', 'Until ', 'Hasta ')}
      {new Date(endsAt).toLocaleString(L('pt-BR', 'en-GB', 'es-ES'), { timeZone: 'America/Sao_Paulo', weekday: 'long', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
      {usd
        ? L(' (Brasília). Preços em dólares, só no site.', ' (Brasília time). Prices in US dollars, website only.', ' (hora de Brasilia). Precios en dólares, solo en el sitio.')
        : L(' (Brasília). Preços em reais, só no site.', ' (Brasília time). Prices in BRL, website only.', ' (hora de Brasilia). Precios en reales, solo en el sitio.')}
    </p>
  )
}

/**
 * Black Friday offers with the "de/por" price. Prices and the deadline come from the server. The
 * offers of one band share a currency: BRL sells by card (Asaas) and Pix, USD by card (Stripe) only.
 */
export function BlackFridayBand({ offers, now, busy = false, subscriber = false, compact = false, headline, onBuy }: Props) {
  const titleId = useId()
  const usd = offers[0]?.currency === 'USD'
  const card = usd ? stripeCardOffersAvailable() : asaasCardOffersAvailable()
  const pix = !usd && wooviPixAvailable()
  if (offers.length === 0 || (!card && !pix)) return null
  const endsAt = offers[0].endsAt
  const countdown = blackFridayCountdown(endsAt, now)

  // tabIndex -1: the plans page can move the focus to the band or to one offer ("Voltar aos planos").
  return (
    <aside className={`black-friday-band${compact ? ' is-compact' : ''}`} aria-label="Black Friday 38-0" tabIndex={-1}>
      <div className="black-friday-head">
        <p className="black-friday-kicker">BLACK FRIDAY 38-0</p>
        {!compact && <h2>{headline ?? L('O melhor preço do ano.', 'The best price of the year.', 'El mejor precio del año.')}</h2>}
        {countdown && <p className="black-friday-clock">{L(`termina em ${countdown}`, `ends in ${countdown}`, `termina en ${countdown}`)}</p>}
      </div>
      <div className="black-friday-offers">
        {offers.map((offer) => {
          const price = blackFridayPriceLine(offer)
          const notes = blackFridayRenewalNote(offer)
          return (
            <section key={offer.key} className="black-friday-offer" data-offer={offer.key} tabIndex={-1} aria-labelledby={`${titleId}-${offer.key}`}>
              <h3 id={`${titleId}-${offer.key}`}>{blackFridayOfferTitle(offer.key)}</h3>
              <p className="black-friday-price">
                <s aria-label={L(`de ${price.from}`, `was ${price.from}`, `antes ${price.from}`)}>{price.from}</s>
                <b>{price.to}</b>
                <span>{price.period}</span>
              </p>
              <div className="black-friday-actions">
                {card && (
                  <button type="button" disabled={busy} onClick={() => onBuy(usd ? offer.usd : offer.card)}>
                    {L('Cartão', 'Card', 'Tarjeta')}
                  </button>
                )}
                {pix && (
                  <button type="button" disabled={busy} onClick={() => onBuy(offer.pix)}>
                    Pix
                  </button>
                )}
              </div>
              <ul className="black-friday-notes">
                {card && <li>{notes.card}</li>}
                {pix && notes.pix && <li>{notes.pix}</li>}
              </ul>
            </section>
          )
        })}
      </div>
      {subscriber && (
        // One note for both currencies. It names no offer: the band lists the yearly plans only, and
        // each of them ends the subscription the account pays.
        <p className="black-friday-subscriber">
          {L(
            'Já assina? Com o pagamento aprovado, a assinatura anterior é encerrada, sem cobrança dupla.',
            'Already subscribed? Once the payment is approved, your previous subscription ends, so you are never charged twice.',
            '¿Ya tienes suscripción? Con el pago aprobado, la suscripción anterior termina, sin cobro doble.',
          )}
        </p>
      )}
      {endsAt && <BlackFridayDeadline endsAt={endsAt} usd={usd} />}
    </aside>
  )
}
