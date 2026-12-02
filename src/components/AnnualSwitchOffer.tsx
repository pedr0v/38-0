// The annual plan offered to a monthly member, as a quiet card: inside the actions of "Minha
// assinatura" and inside the plan block of the account drawer. All the rules live in
// src/annualSwitchOffer.ts; the host only hands over its checkout and its busy state.
import { useId } from 'react'
import { annualSwitchCopy, useAnnualSwitchOffer, type AnnualSwitchSurface } from '../annualSwitchOffer'
import './AnnualSwitchOffer.css'

interface Props {
  surface: AnnualSwitchSurface
  /** Opens the checkout of the annual card plan (`card-annual`). */
  onCheckout: () => void
  busy?: boolean
}

export function AnnualSwitchOffer({ surface, onCheckout, busy = false }: Props) {
  const { offer, click, dismiss } = useAnnualSwitchOffer(surface)
  const titleId = useId()
  const copy = offer ? annualSwitchCopy(offer) : null
  if (!offer || !copy) return null
  const drawer = surface === 'account_drawer'
  return (
    <section className="annual-switch-offer" data-offer="annual-switch" data-rail={offer.rail} aria-labelledby={titleId}>
      <strong id={titleId} className="annual-switch-offer-title">{copy.title}</strong>
      <p className="annual-switch-offer-body">{copy.body}</p>
      <p className="annual-switch-offer-note">{copy.note}</p>
      <div className="annual-switch-offer-actions">
        <button
          type="button"
          className={drawer ? 'account-plan-button annual-switch-offer-cta' : 'btn ghost annual-switch-offer-cta'}
          disabled={busy}
          onClick={() => { click(); onCheckout() }}
        >
          {copy.cta}
        </button>
        <button type="button" className="link-btn annual-switch-offer-dismiss" onClick={dismiss}>{copy.dismiss}</button>
      </div>
    </section>
  )
}
