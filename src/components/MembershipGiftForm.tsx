import { useState } from 'react'
import { L } from '../i18n'
import { trackEvent } from '../analytics'
import { useGiftRecipientForm } from '../useGiftRecipientForm'
import { GiftRecipientFields } from './GiftRecipientFields'
import {
  giftPlanFor,
  membershipPlanPriceLabel,
  membershipTierLabel,
  type MembershipTier,
} from '../membershipTiers'
import type { CheckoutPlan } from '../billing'

interface Props {
  /** Where the form sits. It only labels the analytics event. */
  surface: 'benefits' | 'account_modal'
  busy?: boolean
  /** The host is opening a payment. Without it, `busy` says so. */
  opening?: boolean
  onGift: (plan: CheckoutPlan, options: { recipient: string; message?: string }) => void
}

// Gifts run on one-off PIX only. The server resolves the recipient and rejects a self gift; this
// form checks the same two rules first so the player never opens a checkout that cannot close.
export function MembershipGiftForm({ surface, busy = false, opening = busy, onGift }: Props) {
  const [tier, setTier] = useState<MembershipTier>('member')
  const form = useGiftRecipientForm()

  const plan = giftPlanFor(tier)

  const submit = () => {
    if (!plan) return
    const input = form.read()
    if (!input) return
    trackEvent('membership_cta_clicked', { surface, action: 'gift', tier })
    onGift(plan.key as CheckoutPlan, input)
  }

  return (
    <section className="gift-form" aria-label={L('Presentear um amigo', 'Gift a friend', 'Regalar a un amigo')}>
      <p className="plan-card-eyebrow">{L('Presentear', 'Gift', 'Regalar')}</p>
      <h2>{L('Dá 30 dias pra quem joga contigo.', 'Give 30 days to whoever plays with you.', 'Regala 30 días a quien juega contigo.')}</h2>
      <p className="gift-form-lead">{L(
        'Você paga no PIX, o amigo recebe na hora. Sem assinatura, sem renovação.',
        'You pay by PIX and your friend gets it right away. No subscription, no renewal.',
        'Pagas por PIX y tu amigo lo recibe al instante. Sin suscripción, sin renovación.',
      )}</p>
      <div className="gift-form-tiers" role="radiogroup" aria-label={L('Tipo de presente', 'Gift type', 'Tipo de regalo')}>
        {(['member', 'patron'] as const).map((option) => {
          const optionPlan = giftPlanFor(option)
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={tier === option}
              className={tier === option ? 'active' : ''}
              onClick={() => setTier(option)}
            >
              <strong>{membershipTierLabel(option)}</strong>
              <b>{optionPlan ? membershipPlanPriceLabel(optionPlan) : '—'}</b>
            </button>
          )
        })}
      </div>
      <GiftRecipientFields form={form} />
      <button type="button" className="btn btn-primary gift-form-cta" disabled={busy} onClick={submit}>
        {opening
          ? L('Abrindo…', 'Opening…', 'Abriendo…')
          : L(
              `Presentear ${membershipTierLabel(tier)} · ${plan ? membershipPlanPriceLabel(plan) : ''}`,
              `Gift ${membershipTierLabel(tier)} · ${plan ? membershipPlanPriceLabel(plan) : ''}`,
              `Regalar ${membershipTierLabel(tier)} · ${plan ? membershipPlanPriceLabel(plan) : ''}`,
            )}
      </button>
    </section>
  )
}
