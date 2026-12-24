// What a paid Stripe checkout is worth while its subscription cannot be read, and how the resent
// event completes it. The session proves the payment but holds neither the tier nor the dates of the
// subscription, and a resent event has the same grant key, so SQL never applies its dates: they are
// written here, only while that event is still the newest Stripe event of the profile.
import type { BillingDbClient } from './billing.ts'
import type { MembershipTier } from './brPlans.ts'
import { errorMessage, errorName } from './errorLabel.ts'
import { stripeOfferPlanFromRequest } from './stripeOffers.ts'

/** Patrono by card lasts this much longer than its period, so a renewal has time to arrive. */
const PATRON_GRACE_MS = 3 * 24 * 3600_000

/** Bounds each read a checkout waits for: the SDK's own limit is 80 seconds, before any access. */
export const STRIPE_CHECKOUT_READ = { timeout: 3000, maxNetworkRetries: 1 }

export interface StripeSessionTerms {
  id: string
  created?: number | null
  metadata?: Record<string, string> | null
}

export function stripePatronUntil(periodEndMs: number): string {
  return new Date(periodEndMs + PATRON_GRACE_MS).toISOString()
}

/** The tier a session was sold as: its offer, its own stamp, or the row create-checkout saved. */
export async function stripeSessionTier(db: BillingDbClient, session: StripeSessionTerms): Promise<MembershipTier> {
  const offer = stripeOfferPlanFromRequest(session.metadata?.plan)
  if (offer) return offer.includes('patron') ? 'patron' : 'member'
  const stamped = session.metadata?.tier
  if (stamped === 'patron' || stamped === 'member') return stamped
  let reason = 'no-row'
  try {
    const { data, error } = await db.from('billing_attempts').select('tier')
      .eq('provider', 'stripe').eq('attempt_key', `checkout:${session.id}`).maybeSingle()
    if (data?.tier === 'patron' || data?.tier === 'member') return data.tier
    if (error) reason = error.code ?? 'unknown'
  } catch (error) {
    reason = errorName(error)
  }
  console.error('[stripe-webhook] tier of the checkout unknown; granting member', session.id, reason)
  return 'member'
}

/**
 * The Patrono clock of a session whose subscription was not read: one period from the session. The
 * session opens before its subscription starts, so this ends before the real clock, except around
 * the end of a month: opened on January 30 and paid on January 31, both months end on February 28,
 * and this one can end later in that day. The excess is under a day and is never taken back; a
 * later real end replaces this one.
 */
export function provisionalPatronUntil(session: StripeSessionTerms, eventCreated: number): string {
  const start = new Date((session.created ?? eventCreated) * 1000)
  const months = stripeOfferPlanFromRequest(session.metadata?.plan)?.includes('annual') ? 12 : 1
  const end = new Date(start)
  end.setUTCMonth(end.getUTCMonth() + months)
  // January 31 plus a month overflows into March; Stripe bills on the last day of February.
  if (end.getUTCDate() !== start.getUTCDate()) end.setUTCDate(0)
  return stripePatronUntil(end.getTime())
}

/**
 * The provisional clock as it is granted. SQL keeps only the later clock, so Patrono time the account
 * already had cannot be put back once this one covers it. Such an account gets one millisecond more,
 * which is no longer the value clearProvisionalPatronUntil clears. An unread profile counts as one.
 */
export async function grantableProvisionalPatronUntil(db: BillingDbClient, userId: string, provisional: string): Promise<string> {
  const end = Date.parse(provisional)
  let hadPatron = true
  try {
    const { data, error } = await db.from('profiles').select('patron_until').eq('id', userId).maybeSingle()
    if (error) throw new Error(error.code ?? 'unknown')
    const current = Date.parse(String(data?.patron_until ?? ''))
    hadPatron = current > Date.now() && current !== end
  } catch (error) {
    console.warn('[stripe-webhook] Patrono clock not read before a provisional grant', errorMessage(error))
  }
  return hadPatron ? new Date(end + 1).toISOString() : provisional
}

/**
 * Takes back the provisional clock of an event whose subscription turned out to be over. It clears
 * only that exact value, while the profile still stands at this event without a renewal date. Patrono
 * time from anywhere else stays. A failed write throws, and the event Stripe resends tries again.
 */
export async function clearProvisionalPatronUntil(db: BillingDbClient, input: {
  userId: string
  eventCreated: number
  provisional: string
}): Promise<void> {
  const { error } = await db.from('profiles').update({ patron_until: null })
    .eq('id', input.userId).eq('stripe_event_created_at', input.eventCreated)
    .is('renews_at', null).eq('patron_until', input.provisional)
  if (error) throw new Error(`provisional-patron-not-cleared: ${error.code ?? 'unknown'}`)
}

/**
 * Writes the dates an already applied checkout event left out. Each write only fills or extends, and
 * only while the profile still stands at this event, so a cancellation, a plan change or any newer
 * event wins. A failed write throws, and Stripe resends the event.
 */
export async function fillStripeCheckoutDates(db: BillingDbClient, input: {
  userId: string
  eventCreated: number
  renewsAt: string | null
  patronUntil: string | undefined
}): Promise<void> {
  const { renewsAt, patronUntil } = input
  const update = (values: Record<string, unknown>) => db.from('profiles').update(values)
    .eq('id', input.userId).eq('stripe_event_created_at', input.eventCreated).eq('paid', true)
  const writes = [
    ...(renewsAt ? [update({ renews_at: renewsAt }).is('renews_at', null)] : []),
    ...(patronUntil
      ? [
          update({ patron_until: patronUntil }).is('patron_until', null),
          update({ patron_until: patronUntil }).lt('patron_until', patronUntil),
        ]
      : []),
  ]
  for (const write of writes) {
    const { error } = await write
    if (error) throw new Error(`checkout-dates-not-saved: ${error.code ?? 'unknown'}`)
  }
}

/** True while the profile still holds the access this event gave without reading the subscription. */
export async function grantedWithoutSubscription(db: BillingDbClient, userId: string, eventCreated: number): Promise<boolean> {
  const { data, error } = await db.from('profiles').select('paid,renews_at,stripe_event_created_at').eq('id', userId).maybeSingle()
  if (error) throw new Error(`checkout-profile-not-read: ${error.code ?? 'unknown'}`)
  return data?.paid === true && !data.renews_at && Number(data.stripe_event_created_at) === eventCreated
}
