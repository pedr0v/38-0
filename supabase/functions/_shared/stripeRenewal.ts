// Whether a Stripe subscription still renews. stripe-cancel uses it to pick what to cancel, and
// stripe-webhook to record the state of every subscription event on the profile (`stripe_canceled`,
// 0186), which Minha assinatura and the account drawer read as a canceled renewal.

/** Statuses in which Stripe can still charge the subscription again. */
const CHARGEABLE_STATUSES = new Set(['active', 'trialing', 'past_due', 'unpaid'])
/** Statuses of a subscription that is over and never charges again. */
const ENDED_STATUSES = new Set(['canceled', 'incomplete_expired'])

export interface StripeRenewalFields {
  status?: string | null
  cancel_at_period_end?: boolean | null
}

/** True when the subscription will not renew: it ends with the period already paid, or it is over. */
export function stripeRenewalCanceled(sub: StripeRenewalFields): boolean {
  return sub.cancel_at_period_end === true || ENDED_STATUSES.has(sub.status ?? '')
}

/** True when the subscription can still charge again and nothing set it to end yet. */
export function stripeRenewalCancelable(sub: StripeRenewalFields): boolean {
  return CHARGEABLE_STATUSES.has(sub.status ?? '') && sub.cancel_at_period_end !== true
}
