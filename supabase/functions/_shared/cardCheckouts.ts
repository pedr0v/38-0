// One open card checkout per account.
//
// A card checkout that is paid becomes a subscription, and its first payment removes the card
// subscription the account held when the checkout opened (`replaceCardSubscription`). Two card
// checkouts open at once name the same earlier subscription: with both paid, the earlier one is
// removed and the two new ones keep charging. The website does not offer a second purchase to an
// account that holds the plan, but that is the page's rule; this one is the server's, and it holds
// for a call made straight to `asaas-checkout` too.
//
// Before `asaas-checkout` opens a card checkout, every card checkout the account still has open and
// unpaid is cancelled at Asaas, so the one about to open is the only one that can be paid. One that
// cannot be closed (a payment of it exists, or Asaas does not answer) refuses the new checkout with
// 409 `billing-card-checkout-pending`, and nothing new is opened. Two requests at once both find
// nothing open, so each one looks again once its own checkout is on record, and one that sees
// another closes its own (`otherOpenCardCheckout`).
//
// The earlier checkout is closed, never handed back to the buyer: whether its page still takes a
// payment is known to Asaas alone (the buyer may have cancelled it there), and a buyer sent to a
// dead page could not pay at all. A buyer who comes back and tries again always gets a new page.
//
// Nothing here grants or removes access, and no payment is ever refused: a checkout that cannot be
// closed blocks only the new checkout. The provider calls are the ones of the Black Friday rule
// (`promoCharges.ts`), with its `[promo-charge]` log lines.
import type { BillingDbClient } from './billing.ts'
import { brCardSubscriptionPlan, brPlanFromKey, type BrCheckoutPlan } from './brPlans.ts'
import type { RailDeps } from './membershipRails.ts'
import { closePromoCharge, type OpenPromoCharge } from './promoCharges.ts'

/** The account has a card checkout that could not be closed: the new one is not opened (409). */
export const CARD_CHECKOUT_PENDING = 'billing-card-checkout-pending'

/**
 * How long a card checkout counts as open. The hosted checkout expires 60 minutes after it opens
 * (`minutesToExpire` in asaas-checkout) and an invoice opened through the API is removed after the
 * same hour; five minutes more cover the clocks, as `membership_promo_open_charge` does.
 */
export const CARD_CHECKOUT_OPEN_MS = 65 * 60_000

/** Why a checkout was closed: the account opened another one after it, or at the same moment. */
export const CARD_SUPERSEDED = 'card-superseded'
export const CARD_DUPLICATE = 'card-duplicate'

// An account has a handful of open attempts at most; this bounds the read.
const OPEN_SCAN = 50

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * The card checkouts of the account that can still be paid: opened in the last 65 minutes, still
 * `started`, and with no approved payment on record. The webhook writes the payment of a hosted
 * checkout on its own row and leaves the checkout's row as it was, so the row alone does not say
 * whether it was paid.
 */
export async function openCardCheckouts(db: BillingDbClient, userId: string, now = Date.now()): Promise<OpenPromoCharge[]> {
  const { data, error } = await db.from('billing_attempts')
    .select('attempt_key,plan,checkout_id,provider_status,created_at,updated_at')
    .eq('provider', 'asaas')
    .eq('user_id', userId)
    .eq('status', 'started')
    .order('created_at', { ascending: false })
    .limit(OPEN_SCAN)
  if (error) throw new Error(`card-checkouts-read-failed:${error.code ?? 'unknown'}`)
  const open: OpenPromoCharge[] = []
  for (const row of data ?? []) {
    const attemptKey = text(row.attempt_key)
    const checkoutId = text(row.checkout_id)
    const plan = brPlanFromKey(row.plan)
    const created = Date.parse(String(row.created_at ?? ''))
    if (!attemptKey?.startsWith('checkout:') || !checkoutId || !brCardSubscriptionPlan(plan)) continue
    if (!Number.isFinite(created) || created <= now - CARD_CHECKOUT_OPEN_MS) continue
    open.push({
      provider: 'asaas',
      attemptKey,
      plan: plan.key,
      checkoutId,
      providerStatus: text(row.provider_status),
      createdAt: text(row.created_at),
      updatedAt: text(row.updated_at),
    })
  }
  if (!open.length) return open
  // An approved row that names the checkout is its payment (`payment:<id>`, written by the webhook).
  const { data: paid, error: paidError } = await db.from('billing_attempts')
    .select('checkout_id')
    .eq('provider', 'asaas')
    .eq('status', 'approved')
    .in('checkout_id', open.map((checkout) => checkout.checkoutId))
  if (paidError) throw new Error(`card-checkout-payments-read-failed:${paidError.code ?? 'unknown'}`)
  const paidCheckouts = new Set((paid ?? []).map((row) => text(row.checkout_id)))
  return open.filter((checkout) => !paidCheckouts.has(checkout.checkoutId))
}

/**
 * Before a new card checkout: every card checkout the account still has open is cancelled at Asaas
 * and its attempt closed. True when none is left open and the new one may open. False when one
 * could not be closed (a payment of it exists, or Asaas refused or did not answer): the caller
 * opens nothing. A database read that fails keeps the sale: the checkout opens as it did before
 * this rule. Never throws.
 */
export async function closeOpenCardCheckouts(
  db: BillingDbClient,
  input: { userId: string; plan: BrCheckoutPlan; now?: number },
  deps: RailDeps,
): Promise<boolean> {
  let open: OpenPromoCharge[]
  try {
    open = await openCardCheckouts(db, input.userId, input.now)
  } catch (error) {
    console.error('[card-checkout] open checkouts not read, checkout opened without the check',
      error instanceof Error ? error.message : 'unknown-error')
    return true
  }
  for (const checkout of open) {
    const closed = await closePromoCharge(db, { userId: input.userId, open: checkout, reason: CARD_SUPERSEDED, now: input.now }, deps)
    if (closed !== 'closed') {
      console.warn('[card-checkout] refused: an earlier card checkout is still open',
        JSON.stringify({ plan: input.plan.key, open: checkout.attemptKey, openPlan: checkout.plan, result: closed }))
      return false
    }
  }
  return true
}

/**
 * Once a checkout is on record: another card checkout of the account that is open too, when there
 * is one. Two requests at once both found nothing open before they opened theirs. Each one looks
 * again here, after its own row is written, so at least one of the two sees the other, and
 * whoever sees another closes its own checkout and answers 409 (the caller does both). Two never
 * stay open; when both see each other, neither does, and the next try opens one.
 *
 * Null when no other is open, or when the read fails: the sale is kept. Never throws.
 */
export async function otherOpenCardCheckout(
  db: BillingDbClient,
  input: { userId: string; own: string; now?: number },
): Promise<OpenPromoCharge | null> {
  try {
    const open = await openCardCheckouts(db, input.userId, input.now)
    return open.find((checkout) => checkout.attemptKey !== input.own) ?? null
  } catch (error) {
    console.error('[card-checkout] open checkouts not read after the checkout opened',
      error instanceof Error ? error.message : 'unknown-error')
    return null
  }
}
