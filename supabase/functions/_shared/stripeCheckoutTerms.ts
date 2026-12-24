// What a paid Stripe checkout is worth while its subscription cannot be read, and how the resent
// event completes it. The session proves the payment but holds neither the tier nor the dates of the
// subscription, and a resent event has the same grant key, so SQL never applies its dates. Those and
// the provisional one are written here, only while that event is the profile's newest Stripe event.
import type { BillingDbClient, BillingDbMutation } from './billing.ts'
import type { MembershipTier } from './brPlans.ts'
import { errorName } from './errorLabel.ts'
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

interface CheckoutEvent {
  userId: string
  eventCreated: number
}

/** An update of the profile that lands only while it is still paid by this event. */
function updatePaidBy(db: BillingDbClient, event: CheckoutEvent, values: Record<string, unknown>): BillingDbMutation {
  return db.from('profiles').update(values)
    .eq('id', event.userId).eq('stripe_event_created_at', event.eventCreated).eq('paid', true)
}

/** Runs the updates in order. A failed one throws, and the event Stripe resends tries again. */
async function save(writes: BillingDbMutation[], failure: string): Promise<void> {
  for (const write of writes) {
    const { error } = await write
    if (error) throw new Error(`${failure}: ${error.code ?? 'unknown'}`)
  }
}

/**
 * Gives the provisional clock after the grant, which leaves patron_until alone. Each update decides on
 * the row it writes, never on an earlier read, so Patrono time another payment adds at any moment is
 * seen. An account that has such time gets one millisecond more: clearProvisionalPatronUntil does not
 * clear that value, because the time it covers cannot be put back. A longer clock is left as it is.
 */
export function writeProvisionalPatronUntil(db: BillingDbClient, input: CheckoutEvent & { provisional: string }): Promise<void> {
  const { provisional } = input
  const overPaidTime = new Date(Date.parse(provisional) + 1).toISOString()
  return save([
    updatePaidBy(db, input, { patron_until: provisional }).is('patron_until', null),
    updatePaidBy(db, input, { patron_until: provisional }).lt('patron_until', new Date().toISOString()),
    updatePaidBy(db, input, { patron_until: overPaidTime }).lt('patron_until', provisional),
  ], 'provisional-patron-not-saved')
}

/**
 * Takes back the provisional clock of an event whose subscription turned out to be over. It clears
 * only that exact value, while the profile still stands at this event without a renewal date. Patrono
 * time from anywhere else stays. A failed write throws, and the event Stripe resends tries again.
 */
export async function clearProvisionalPatronUntil(db: BillingDbClient, input: CheckoutEvent & { provisional: string }): Promise<void> {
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
export function fillStripeCheckoutDates(db: BillingDbClient, input: CheckoutEvent & {
  renewsAt: string | null
  patronUntil: string | undefined
}): Promise<void> {
  const { renewsAt, patronUntil } = input
  return save([
    ...(renewsAt ? [updatePaidBy(db, input, { renews_at: renewsAt }).is('renews_at', null)] : []),
    ...(patronUntil
      ? [
          updatePaidBy(db, input, { patron_until: patronUntil }).is('patron_until', null),
          updatePaidBy(db, input, { patron_until: patronUntil }).lt('patron_until', patronUntil),
        ]
      : []),
  ], 'checkout-dates-not-saved')
}

/**
 * True while the account is still paid and this is its newest Stripe event. A payment on another rail
 * may have set a renewal date since: the grant, which holds the row, decides what is left (0273).
 */
export async function stillPaidAtCheckout(db: BillingDbClient, userId: string, eventCreated: number): Promise<boolean> {
  const { data, error } = await db.from('profiles').select('paid,stripe_event_created_at').eq('id', userId).maybeSingle()
  if (error) throw new Error(`checkout-profile-not-read: ${error.code ?? 'unknown'}`)
  return data?.paid === true && Number(data.stripe_event_created_at) === eventCreated
}
