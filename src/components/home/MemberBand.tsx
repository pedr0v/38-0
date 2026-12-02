import { useEffect, useRef } from 'react'
import { trackEvent } from '../../analytics'
import { L } from '../../i18n'
import { memberCallPromise, useMemberCallPrice, type MemberCallPromise } from '../../memberCallPrice'
import { useMemberCallSlot } from '../../memberCallSlot'
import { memberTrialShortCta, memberTrialThenLine } from '../../memberTrial'
import { isNativeExperience } from '../../native'
import { nativeBillingUnavailable } from '../../nativeBillingUnavailable'
import { LifetimePromoNotice } from '../LifetimePromoNotice'

interface MemberBandProps {
  /** Opens the offer. It receives what the line promised: the campaign year while it prints that price. */
  onSubscribe: (promised?: MemberCallPromise) => void
}

/**
 * The member line of the Home for a free player: one line with the pitch, the price and the link to
 * the offer (owner, 17/11: one member call per screen). The free × member table lives on /benefits.
 * It is the member call of the Home: the header button and the house ads give way to it. While the
 * 7-day trial is offered, the pitch is the trial and the price follows it (`depois R$10/mês`).
 * A native bundle without a store sells nothing (`nativeBillingUnavailable`): the whole line stays
 * out there, and the column closes over it (`.h1a-lower-main` spaces its children with `gap`).
 */
export function MemberBand({ onSubscribe }: MemberBandProps) {
  const bandRef = useRef<HTMLElement | null>(null)
  // The one price of every member call: the plan the picker opens on, or the Black Friday year.
  // Null in the native app, which shows the store price on the offer screen.
  const price = useMemberCallPrice()
  // The call of the Home on the website. The store apps keep their header button next to it.
  useMemberCallSlot('page', !isNativeExperience())
  const trial = price?.source === 'trial'

  // The band takes the place of the old house-ad card, so it keeps its impression event.
  useEffect(() => {
    const node = bandRef.current
    if (!node) return
    let seen = false
    const fire = () => {
      if (seen) return
      seen = true
      trackEvent('ad_slot_visible', { surface: 'horizontal' })
    }
    if (typeof window.IntersectionObserver !== 'function') {
      fire()
      return
    }
    const observer = new window.IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        fire()
        observer.disconnect()
      }
    }, { threshold: 0.5 })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  if (nativeBillingUnavailable()) return null

  return (
    <section ref={bandRef} className={`h1a-member${trial ? ' is-trial' : ''}`} aria-labelledby="home-member-title">
      <div className="h1a-member-copy">
        <h2 id="home-member-title">
          ★ {L('Membro 38-0', 'Member 38-0', 'Miembro 38-0')}: {trial ? price.label : L('mais jogo, zero anúncios', 'more game, zero ads', 'más juego, cero anuncios')}
        </h2>
        {price && (trial ? (
          <span className="h1a-member-price">{memberTrialThenLine()}</span>
        ) : (
          <span className="h1a-member-price">
            <b>{price.amount}</b>
            {price.period}
          </span>
        ))}
      </div>
      <button type="button" className="h1a-member-cta" onClick={() => onSubscribe(memberCallPromise(price))}>
        {trial ? memberTrialShortCta() : L('Assinar →', 'Subscribe →', 'Suscribirse →')}
      </button>
      <div className="h1a-member-lifetime"><LifetimePromoNotice /></div>
    </section>
  )
}
