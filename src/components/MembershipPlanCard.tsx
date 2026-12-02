import type { ReactNode, Ref } from 'react'
import { L } from '../i18n'
import type { MembershipPerk } from '../membershipPerks'
import type { MembershipTier } from '../membershipTiers'

// One card for both tiers. Benefits renders two of them; the account modal renders the Patrono one.
// Every price string arrives already formatted, so the card never decides money.

export interface MembershipPlanCardProps {
  tier: MembershipTier
  /** Short word above the title: the sales angle of the tier. */
  eyebrow: string
  title: string
  tagline: string
  price: string
  cadence: string
  perks: MembershipPerk[]
  /** Line under the perks: eligibility, a discount note or what happens to days already paid. */
  note?: string | null
  /** True marks the tier the player already holds. The card then shows status, not a price. */
  owned?: boolean
  ownedLabel?: string
  cta?: string
  ctaDisabled?: boolean
  ctaClassName?: string
  onCta?: () => void
  /** Cycle tabs, store-price status and legal disclosures ride here. */
  children?: ReactNode
  footer?: ReactNode
  /** The card element, for a caller that measures when the card is seen. */
  ref?: Ref<HTMLElement>
}

export function MembershipPlanCard({
  tier,
  eyebrow,
  title,
  tagline,
  price,
  cadence,
  perks,
  note,
  owned = false,
  ownedLabel,
  cta,
  ctaDisabled = false,
  ctaClassName,
  onCta,
  children,
  footer,
  ref,
}: MembershipPlanCardProps) {
  const patron = tier === 'patron'
  return (
    <article ref={ref} className={`plan-card${patron ? ' plan-card-patron' : ''}${owned ? ' plan-card-owned' : ''}`}>
      <header className="plan-card-head">
        <p className="plan-card-eyebrow">{eyebrow}</p>
        <h2 className="plan-card-title">{title}</h2>
        <p className="plan-card-tagline">{tagline}</p>
      </header>
      {owned ? (
        <p className="plan-card-owned-flag">
          <span aria-hidden="true">✓</span> {ownedLabel ?? L('Ativo na sua conta', 'Active on your account', 'Activo en tu cuenta')}
        </p>
      ) : (
        <p className="plan-card-price">
          <strong>{price}</strong>
          <small>{cadence}</small>
        </p>
      )}
      {children}
      <ul className="plan-card-perks">
        {perks.map((perk) => <li key={perk.id}>{perk.text}</li>)}
      </ul>
      {note && <p className="plan-card-note">{note}</p>}
      {cta && onCta && (
        <button
          type="button"
          className={`btn btn-primary plan-card-cta${patron ? ' plan-card-cta-patron' : ''}${ctaClassName ? ` ${ctaClassName}` : ''}`}
          disabled={ctaDisabled}
          onClick={onCta}
        >
          {cta}
        </button>
      )}
      {footer}
    </article>
  )
}
