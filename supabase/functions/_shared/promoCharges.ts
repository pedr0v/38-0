// One open promotional charge per account and Black Friday offer (0178, lead decision of 11/11).
// Before a checkout opens a charge of an offer, the charge of that offer still open (a Pix QR or a
// hosted card checkout) is reused on the same rail, or closed at the provider, so two payable
// charges of one offer never exist at once. SQL keeps the last word: the Pix claim and
// `record_card_offer_checkout` refuse a second open charge under one lock per account and offer.
//
// Every provider call here is logged with the `[promo-charge]` tag; nothing here grants or removes
// access, and a charge that cannot be closed blocks only the new checkout, never a payment.
//
// A card charge of an offer is one of two things at Asaas: a hosted checkout (it expires by itself
// after 60 minutes), or an invoice asaas-checkout opened through the API with the renewal price
// already on its subscription (`asaasPromoInvoice.ts`). The invoice is recorded under its
// subscription ID and never expires by itself, so `sweepPromoInvoices` removes the ones nobody
// paid after the same 60 minutes.
//
// A Pix claim whose charge Woovi is still creating (`CREATING`, no charge ID yet) is neither reused
// nor closed: Woovi answers 404 for it until the create returns, which proves nothing. Closing a
// claim is a conditional write that lands only while the claim still points at the charge the
// decision saw, and woovi-checkout saves a new charge only while its claim is open (it deletes the
// charge otherwise). So a create that returns late never leaves a second payable QR (review, 11/11).
//
// The last part of the file is the same idea for every other one-off Pix plan: one open charge per
// account and plan (`settleOpenPixCharge`). It reuses the provider reads and the closing write above.
import type { BillingDbClient } from './billing.ts'
import { listAsaasPayments } from './asaasPayments.ts'
import { asaasPageUrl, closePromoInvoice, isPromoInvoiceId, type PromoInvoice } from './asaasPromoInvoice.ts'
import { brPlanFromKey, brRenewalPlan, type BrCheckoutPlan } from './brPlans.ts'
import type { RailDeps } from './membershipRails.ts'
import { wooviApiBaseUrl, WooviApiError, wooviApiRequest, wooviAttemptIdFromKey, wooviText } from './woovi.ts'
import { errorMessage } from './errorLabel.ts'

const ASAAS_API = 'https://api.asaas.com/v3'
const PROVIDER_TIMEOUT_MS = 15_000

/** A hosted card checkout lives 60 minutes (asaas-checkout); one with 15 minutes left is reused. */
export const PROMO_CARD_REUSE_MS = 45 * 60_000

/** An invoice opened through the API is removed once it is this old and nobody paid it. */
export const PROMO_INVOICE_TTL_MS = 60 * 60_000
/** What asaas-checkout writes on the attempt of an invoice it opened; the sweep reads only these. */
export const PROMO_INVOICE_EVENT = 'PROMO_INVOICE'
const INVOICE_SWEEP_SCAN = 50

/**
 * How long woovi-checkout may still be creating the charge of a claim. The create call gives up
 * after 15 s (`wooviApiRequest`), so a claim still `CREATING` 30 s after its last write lost it.
 */
export const WOOVI_CHARGE_CREATING_MS = 30_000

/**
 * The same for the claim of a PIX Automático, whose create is a read plus a create of up to 15 s each,
 * and both again when Woovi refuses the deferred start: 60 s, plus the writes in between.
 */
export const WOOVI_MANDATE_CREATING_MS = 90_000

/** Whether woovi-checkout may still be creating the charge of a claim (`CREATING`, written in the last `windowMs`). */
export function wooviChargeBeingCreated(
  providerStatus: unknown, updatedAt: unknown, now = Date.now(), windowMs = WOOVI_CHARGE_CREATING_MS,
): boolean {
  const updated = Date.parse(String(updatedAt ?? ''))
  return providerStatus === 'CREATING' && Number.isFinite(updated) && updated > now - windowMs
}

export interface OpenPromoCharge {
  provider: 'woovi' | 'asaas'
  /** `attempt:<user>:<attempt>` for a Pix claim, `checkout:<id>` for a hosted card checkout. */
  attemptKey: string
  plan: string
  /** The Woovi correlation ID, or the Asaas checkout ID. */
  checkoutId?: string
  /** The Woovi charge ID, once the provider created it. */
  paymentId?: string
  /** `CREATING` while woovi-checkout waits for Woovi to create the charge of a Pix claim. */
  providerStatus?: string
  createdAt?: string
  /** The last write of the attempt: the claim, or the charge woovi-checkout saved on it. */
  updatedAt?: string
  checkoutUrl?: string
}

export type PromoChargeState = 'active' | 'paid' | 'closed' | 'unknown'

/** What Woovi reports for a charge nobody can pay any more. */
const WOOVI_ENDED_CHARGE: readonly string[] = ['EXPIRED', 'DELETED', 'CANCELED', 'CANCELLED', 'REFUNDED']

/** Whether a Woovi charge status says the charge ended without a payment. An unknown status says nothing. */
export function wooviChargeEnded(status: unknown): boolean {
  return typeof status === 'string' && WOOVI_ENDED_CHARGE.includes(status.trim().toUpperCase())
}

/** `creating`: Woovi may still be creating the charge, so nothing can be said about it yet. */
export type PromoCloseResult = 'closed' | 'paid' | 'creating' | 'failed'

export type PixPromoDecision =
  | { kind: 'proceed' }
  /** The same QR is still payable: the client resumes that attempt. */
  | { kind: 'resume'; attemptKey: string }
  | { kind: 'refuse'; error: 'billing-promo-pending' | 'woovi-unavailable' }

export type CardPromoDecision =
  | { kind: 'proceed' }
  /** The same hosted checkout still has time: the client goes back to it. */
  | { kind: 'reuse'; url: string }
  | { kind: 'refuse'; error: 'billing-promo-pending' }

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** The open charge `membership_promo_open_charge` (or `membership_card_offer().open`) reported. */
export function openPromoChargeOf(value: unknown): OpenPromoCharge | null {
  const row = record(value)
  const provider = row.provider === 'woovi' || row.provider === 'asaas' ? row.provider : null
  const attemptKey = text(row.attemptKey)
  const plan = text(row.plan)
  if (!provider || !attemptKey || !plan) return null
  return {
    provider,
    attemptKey,
    plan,
    checkoutId: text(row.checkoutId),
    paymentId: text(row.paymentId),
    providerStatus: text(row.providerStatus),
    createdAt: text(row.createdAt),
    updatedAt: text(row.updatedAt),
    checkoutUrl: text(row.checkoutUrl),
  }
}

/** The hosted card checkout to send the player back to, while it has time left. */
export function reusableCardCheckout(open: OpenPromoCharge | null, now = Date.now()): string | null {
  if (!open || open.provider !== 'asaas' || !open.checkoutUrl) return null
  const created = Date.parse(open.createdAt ?? '')
  if (!Number.isFinite(created) || now - created > PROMO_CARD_REUSE_MS) return null
  // The URL came from Asaas when the checkout opened. Only an Asaas page is ever sent back.
  return asaasPageUrl(open.checkoutUrl)
}

function wooviAccess(deps: RailDeps): { apiUrl: string; appId: string } {
  const apiUrl = wooviApiBaseUrl(deps.wooviApiUrl)
  const appId = wooviText(deps.wooviAppId)
  if (!apiUrl || !appId) throw new Error('woovi-not-configured')
  return { apiUrl, appId }
}

function wooviNotFound(error: unknown): boolean {
  if (!(error instanceof WooviApiError)) return false
  if (error.status === 404) return true
  const reason = error.providerError?.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() ?? ''
  return error.status === 400 && (reason.includes('not found') || reason.includes('nao encontrad'))
}

/** What Woovi says about the Pix charge behind an open promo claim. Never throws. */
export async function wooviPromoChargeState(open: OpenPromoCharge, deps: RailDeps): Promise<PromoChargeState> {
  const correlationId = open.checkoutId
  if (open.provider !== 'woovi' || !correlationId) return 'unknown'
  try {
    const { apiUrl, appId } = wooviAccess(deps)
    const payload = await wooviApiRequest(apiUrl, appId, `/api/v1/charge/${encodeURIComponent(correlationId)}`, {}, deps.fetchImpl ?? fetch)
    const charge = record(payload.charge)
    if (wooviText(charge.correlationID) !== correlationId) return 'unknown'
    const status = wooviText(charge.status)?.toUpperCase()
    if (status === 'COMPLETED') return 'paid'
    if (status === 'ACTIVE') return 'active'
    if (wooviChargeEnded(status)) return 'closed'
    return 'unknown'
  } catch (error) {
    if (wooviNotFound(error)) return 'closed'
    console.warn('[promo-charge] woovi charge read failed', error instanceof WooviApiError ? error.diagnostic : errorMessage(error))
    return 'unknown'
  }
}

async function closeWooviCharge(open: OpenPromoCharge, deps: RailDeps, now = Date.now()): Promise<PromoCloseResult> {
  const correlationId = open.checkoutId
  if (!correlationId) return 'failed'
  // No charge yet and its create may still run: a 404 now says nothing, and a delete could miss it.
  if (!open.paymentId && wooviChargeBeingCreated(open.providerStatus, open.updatedAt, now)) return 'creating'
  const { apiUrl, appId } = wooviAccess(deps)
  let deleted = false
  try {
    // The QR stops being payable once the charge is deleted.
    await wooviApiRequest(apiUrl, appId, `/api/v1/charge/${encodeURIComponent(open.paymentId ?? correlationId)}`, {
      method: 'DELETE',
    }, deps.fetchImpl ?? fetch)
    deleted = true
  } catch (error) {
    // An expired, removed or paid charge refuses the delete. The read below says which one it is.
    console.warn('[promo-charge] woovi delete refused', error instanceof WooviApiError ? error.diagnostic : errorMessage(error))
  }
  const state = await wooviPromoChargeState(open, deps)
  if (state === 'paid') return 'paid'
  if (state === 'closed' || (deleted && state !== 'active')) return 'closed'
  // Deleted but still reported active: trust the delete only once the read agrees.
  return 'failed'
}

async function closeAsaasCheckout(open: OpenPromoCharge, deps: RailDeps): Promise<PromoCloseResult> {
  const checkoutId = open.checkoutId
  if (!checkoutId) return 'failed'
  if (!deps.asaasApiKey) throw new Error('asaas-not-configured')
  // An invoice opened through the API is not a hosted checkout: its subscription is removed.
  if (isPromoInvoiceId(checkoutId)) return await closePromoInvoice(checkoutId, deps)
  const fetchImpl = deps.fetchImpl ?? fetch
  const response = await fetchImpl(`${ASAAS_API}/checkouts/${encodeURIComponent(checkoutId)}/cancel`, {
    method: 'POST',
    headers: { access_token: deps.asaasApiKey, 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  })
  if (response.status === 404) return 'closed'
  if (response.ok) {
    const status = text(record(await response.json().catch(() => ({}))).status)?.toUpperCase()
    if (status === 'PAID') return 'paid'
    if (!status || status === 'CANCELED' || status === 'CANCELLED' || status === 'EXPIRED') return 'closed'
    return 'failed'
  }
  if (response.status !== 400) throw new Error(`asaas-checkout-cancel-http-${response.status}`)
  // Asaas refuses to cancel a checkout that already expired, was cancelled or was paid. Only a
  // payment of the checkout tells a paid one apart.
  const payments = await listAsaasPayments(deps.asaasApiKey, { checkoutSession: checkoutId }, fetchImpl)
  return payments.some((payment) => !payment.deleted) ? 'paid' : 'closed'
}

/**
 * Marks the open attempt closed, so the next checkout of the offer may open. Only while it is
 * still open (`started`, or `error` after a failed status poll): a paid attempt is never touched.
 *
 * `unchanged` (a decision about an open charge read from the database): the write also needs the
 * attempt to point at the Woovi charge the caller saw (its charge ID, or still none), and to land
 * on a row. A charge saved on the claim meanwhile keeps it open, and `false` tells the caller to
 * open nothing new. `since` (the `updated_at` the caller read) narrows that to a claim nothing wrote
 * since: one whose create was asked again meanwhile stays open too.
 */
export async function markPromoChargeClosed(
  db: BillingDbClient,
  userId: string,
  open: OpenPromoCharge,
  reason: string,
  options: { unchanged?: boolean; since?: string } = {},
): Promise<boolean> {
  let update = db.from('billing_attempts').update({
    status: 'canceled',
    error: reason,
    updated_at: new Date().toISOString(),
  }).eq('provider', open.provider).eq('attempt_key', open.attemptKey).eq('user_id', userId).in('status', ['started', 'error'])
  if (options.unchanged && open.provider === 'woovi') {
    update = open.paymentId ? update.eq('payment_id', open.paymentId) : update.is('payment_id', null)
    if (options.since) update = update.eq('updated_at', options.since)
  }
  const { data, error } = await update.select('attempt_key')
  if (error) {
    console.error('[promo-charge] closed charge not recorded', error.code ?? 'unknown')
    return false
  }
  if (options.unchanged && !data?.length) {
    console.warn('[promo-charge] open charge changed, not closed',
      JSON.stringify({ provider: open.provider, attempt: open.attemptKey, plan: open.plan, reason }))
    return false
  }
  if (open.provider === 'woovi' && open.checkoutId) {
    // The reconcile backstop stops polling a charge that no longer exists.
    const { error: targetError } = await db.rpc('upsert_woovi_reconcile_target', {
      p_correlation_id: open.checkoutId,
      p_user_id: userId,
      p_plan: open.plan,
      p_provider_id: open.paymentId ?? null,
      p_state: 'canceled',
      p_next_reconcile_at: null,
      p_error: reason,
    })
    if (targetError && targetError.code !== '42P01') console.warn('[promo-charge] reconcile target not closed', targetError.code ?? 'unknown')
  }
  return true
}

/** What the status poll of a Pix claim reports once `markPromoChargeClosed` closed it. */
export interface ClosedPromoClaim {
  status: 'canceled' | 'expired'
  /** `superseded`: the player opened the card checkout of the offer, which deleted this QR. */
  reason?: 'superseded'
}

/**
 * The status a Pix claim closed by the one-open-charge rule reports to the tab that still shows its
 * QR, from the attempt's `status` and the reason `markPromoChargeClosed` wrote. Woovi may no longer
 * know a deleted charge, so the claim is what says the QR cannot be paid. Null for any other claim.
 */
export function closedPromoClaim(status: unknown, reason: unknown): ClosedPromoClaim | null {
  if (status !== 'canceled') return null
  if (reason === 'promo-superseded') return { status: 'canceled', reason: 'superseded' }
  if (reason === 'promo-expired') return { status: 'expired' }
  if (reason === 'promo-abandoned') return { status: 'canceled' }
  return null
}

/**
 * Closes an open promotional charge at its provider (deletes the Woovi charge, cancels the Asaas
 * checkout or removes the subscription of an Asaas invoice) and marks its attempt closed. `paid` means a payment exists: the checkout must wait
 * for it instead of opening another charge. `unchanged`: see `markPromoChargeClosed`. Never throws.
 */
export async function closePromoCharge(
  db: BillingDbClient,
  input: { userId: string; open: OpenPromoCharge; reason: string; unchanged?: boolean; now?: number },
  deps: RailDeps,
): Promise<PromoCloseResult> {
  const { open } = input
  try {
    const result = open.provider === 'woovi' ? await closeWooviCharge(open, deps, input.now) : await closeAsaasCheckout(open, deps)
    if (result === 'closed'
      && !(await markPromoChargeClosed(db, input.userId, open, input.reason, { unchanged: input.unchanged }))) return 'failed'
    const line = JSON.stringify({ provider: open.provider, attempt: open.attemptKey, plan: open.plan, reason: input.reason, result })
    if (result === 'closed') console.log('[promo-charge] closed', line)
    else console.warn('[promo-charge] not closed', line)
    return result
  } catch (error) {
    console.error('[promo-charge] close failed', open.provider, open.attemptKey,
      error instanceof WooviApiError ? error.diagnostic : errorMessage(error))
    return 'failed'
  }
}

/**
 * Deletes at Woovi the charge woovi-checkout just created for a claim that was closed meanwhile
 * (another checkout of the offer found it abandoned), so that QR is never shown nor payable. The
 * claim keeps the state its closer wrote. Never throws.
 */
export async function deleteOrphanWooviCharge(open: OpenPromoCharge, deps: RailDeps): Promise<PromoCloseResult> {
  try {
    return await closeWooviCharge(open, deps)
  } catch (error) {
    console.error('[promo-charge] orphan charge not deleted', open.attemptKey,
      error instanceof WooviApiError ? error.diagnostic : errorMessage(error))
    return 'failed'
  }
}

/**
 * Before a new Pix claim of an offer: the same QR is resumed while Woovi still sells it, an expired
 * one (or a claim whose charge was never created) is closed, and a hosted card checkout of the offer
 * is cancelled (the player chose Pix). A QR still being created makes the new checkout wait.
 */
export async function settlePromoChargeForPix(
  db: BillingDbClient,
  input: { userId: string; open: OpenPromoCharge | null; now?: number },
  deps: RailDeps,
): Promise<PixPromoDecision> {
  const { open } = input
  if (!open) return { kind: 'proceed' }
  if (open.provider === 'woovi') {
    // Its create may still be running: Woovi answers 404 until it returns, which proves nothing.
    if (!open.paymentId && wooviChargeBeingCreated(open.providerStatus, open.updatedAt, input.now)) {
      console.warn('[promo-charge] not closed', JSON.stringify({ provider: 'woovi', attempt: open.attemptKey, plan: open.plan, result: 'creating' }))
      return { kind: 'refuse', error: 'billing-promo-pending' }
    }
    const state = await wooviPromoChargeState(open, deps)
    if (state === 'active') return { kind: 'resume', attemptKey: open.attemptKey }
    // Paid and not yet granted: the webhook (or the reconcile job) grants it in a moment.
    if (state === 'paid') return { kind: 'refuse', error: 'billing-promo-pending' }
    if (state === 'unknown') return { kind: 'refuse', error: 'woovi-unavailable' }
    // Expired or deleted at Woovi, or never created there (its create failed over 30 s ago).
    const reason = open.paymentId ? 'promo-expired' : 'promo-abandoned'
    if (!(await markPromoChargeClosed(db, input.userId, open, reason, { unchanged: true }))) return { kind: 'refuse', error: 'billing-promo-pending' }
    console.log('[promo-charge] closed', JSON.stringify({ provider: 'woovi', attempt: open.attemptKey, plan: open.plan, reason, result: 'closed' }))
    return { kind: 'proceed' }
  }
  const closed = await closePromoCharge(db, { userId: input.userId, open, reason: 'promo-superseded', unchanged: true, now: input.now }, deps)
  return closed === 'closed' ? { kind: 'proceed' } : { kind: 'refuse', error: 'billing-promo-pending' }
}

/**
 * Before a new hosted card checkout of an offer: the same checkout is reused while it has time
 * left; anything else open (an older checkout, a Pix QR) is closed first. A QR still being
 * created makes the new checkout wait.
 */
export async function settlePromoChargeForCard(
  db: BillingDbClient,
  input: { userId: string; open: OpenPromoCharge | null; now?: number },
  deps: RailDeps,
): Promise<CardPromoDecision> {
  const { open } = input
  if (!open) return { kind: 'proceed' }
  const url = reusableCardCheckout(open, input.now)
  if (url) return { kind: 'reuse', url }
  const closed = await closePromoCharge(db, { userId: input.userId, open, reason: 'promo-superseded', unchanged: true, now: input.now }, deps)
  return closed === 'closed' ? { kind: 'proceed' } : { kind: 'refuse', error: 'billing-promo-pending' }
}

/** `refused`: the database said no (`reason` is its code); otherwise a write failed. */
export type PromoInvoiceRecord = { ok: true } | { ok: false; reason: string; refused: boolean }

/**
 * Puts an invoice asaas-checkout opened on record, under the per-account lock of the offer
 * (`record_card_offer_checkout`, the same call a hosted checkout makes), with its subscription ID
 * standing where the checkout ID does. The payment of an invoice carries no checkout, so the
 * attempt also takes the subscription, the payment and the customer: the webhook maps the payment
 * to the account and to the plan through them, and the sweep finds the invoice by its mark.
 * Anything but `ok` means the caller has to remove the invoice again.
 */
export async function recordPromoInvoice(
  db: BillingDbClient,
  input: { userId: string; email?: string; plan: BrCheckoutPlan; invoice: PromoInvoice; replaces?: Record<string, string> },
): Promise<PromoInvoiceRecord> {
  const { invoice } = input
  const { error: recordError } = await db.rpc('record_card_offer_checkout', {
    p_user_id: input.userId,
    p_plan: input.plan.key,
    p_checkout_id: invoice.subscriptionId,
    p_email: input.email ?? null,
    p_checkout_url: invoice.url,
    p_replaces: input.replaces && Object.keys(input.replaces).length ? input.replaces : null,
  })
  if (recordError) return { ok: false, reason: (recordError.message ?? '').trim() || 'record-failed', refused: true }
  const linked = await db.from('billing_attempts').update({
    subscription_id: invoice.subscriptionId,
    payment_id: invoice.paymentId,
    customer_id: invoice.customerId,
    provider_status: 'INVOICE_CREATED',
    event_type: PROMO_INVOICE_EVENT,
    updated_at: new Date().toISOString(),
  }).eq('provider', 'asaas').eq('attempt_key', `checkout:${invoice.subscriptionId}`).eq('user_id', input.userId).select('attempt_key')
  if (linked.error || !linked.data?.length) {
    return { ok: false, reason: `invoice-link-failed:${linked.error?.code ?? 'no-row'}`, refused: false }
  }
  // asaas-reconcile reads the account's charges from here when the buyer comes back from the page.
  const session = await db.from('asaas_checkout_sessions').upsert({
    checkout_id: invoice.subscriptionId,
    user_id: input.userId,
  }, { onConflict: 'checkout_id' })
  if (session.error && session.error.code !== '42P01') {
    return { ok: false, reason: `invoice-session-failed:${session.error.code ?? 'unknown'}`, refused: false }
  }
  return { ok: true }
}

export interface PromoInvoiceSweep {
  /** Invoices removed at Asaas in this run. */
  closed: number
  /** Old enough to remove, but paid, being paid or not removable now: left as they are. */
  kept: number
  /** Old enough to remove and not reached in this run (its row limit or its time ended). */
  left: number
}

/**
 * Removes the promo invoices nobody paid within an hour of opening them (`PROMO_INVOICE_TTL_MS`),
 * so an abandoned one stops being payable at the promo price and Asaas stops reminding the buyer
 * of it. A hosted checkout needs no such run: Asaas expires it. Only attempts asaas-checkout
 * marked as its own invoice are read, and only while their recorded checkout is the subscription
 * itself; an invoice with a payment (paid or still being processed) is never removed.
 *
 * A run is bounded: at most `limit` invoices, and with `budgetMs` none starts after that time and
 * the run stops waiting for Asaas when it ends (the invoice in hand is read again next run).
 * Never throws and never grants.
 */
export async function sweepPromoInvoices(
  db: BillingDbClient,
  deps: RailDeps,
  options: { limit?: number; budgetMs?: number; now?: number } = {},
): Promise<PromoInvoiceSweep> {
  const sweep: PromoInvoiceSweep = { closed: 0, kept: 0, left: 0 }
  try {
    const now = options.now ?? Date.now()
    const limit = options.limit ?? 2
    const deadline = options.budgetMs === undefined ? undefined : Date.now() + options.budgetMs
    const { data, error } = await db.from('billing_attempts')
      .select('attempt_key,user_id,plan,checkout_id,subscription_id,created_at,updated_at')
      .eq('provider', 'asaas')
      .eq('status', 'started')
      .eq('event_type', PROMO_INVOICE_EVENT)
      // An invoice that could not be removed goes to the back, so one stuck row never holds the rest.
      .order('updated_at', { ascending: true })
      .limit(INVOICE_SWEEP_SCAN)
    if (error) throw new Error(`promo-invoices-read-failed:${error.code ?? 'unknown'}`)
    const due = (data ?? []).filter((row) => {
      const created = Date.parse(String(row.created_at ?? ''))
      const plan = brPlanFromKey(row.plan)
      return isPromoInvoiceId(row.checkout_id) && row.subscription_id === row.checkout_id
        && row.attempt_key === `checkout:${row.checkout_id}` && !!text(row.user_id)
        && !!plan && !!brRenewalPlan(plan.key)
        && Number.isFinite(created) && now - created >= PROMO_INVOICE_TTL_MS
    })
    let ran = 0
    for (const row of due) {
      if (ran >= limit || (deadline !== undefined && Date.now() >= deadline)) break
      ran += 1
      const open: OpenPromoCharge = {
        provider: 'asaas', attemptKey: String(row.attempt_key), plan: String(row.plan), checkoutId: String(row.checkout_id),
      }
      const closing = closePromoCharge(db, { userId: String(row.user_id), open, reason: 'promo-expired' }, deps)
      let timer: ReturnType<typeof setTimeout> | undefined
      const result = deadline === undefined ? await closing : await Promise.race([
        closing,
        new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), Math.max(1, deadline - Date.now())) }),
      ])
      clearTimeout(timer)
      if (result === 'closed') {
        sweep.closed += 1
        continue
      }
      sweep.kept += 1
      if (result === 'timeout') break
      const { error: touchError } = await db.from('billing_attempts')
        .update({ updated_at: new Date().toISOString() })
        .eq('provider', 'asaas').eq('attempt_key', open.attemptKey).eq('status', 'started')
      if (touchError) console.warn('[promo-charge] invoice sweep row not moved back', touchError.code ?? 'unknown')
    }
    sweep.left = Math.max(0, due.length - ran)
    if (due.length) console.log('[promo-charge] invoice sweep', JSON.stringify({ due: due.length, ...sweep }))
  } catch (error) {
    console.error('[promo-charge] invoice sweep stopped', errorMessage(error))
  }
  return sweep
}

// ---------------------------------------------------------------------------------------------
// One open Pix charge per account and plan.
//
// A one-off Pix plan outside Black Friday took any new attempt ID as a new charge, so a second
// browser, a cleared browser or a private window opened a second payable code of the same plan,
// and both could be paid. The page keeps one code per screen; this is the server's rule.
//
// - A new attempt first puts its claim on record, then looks at the other open claims of the same
//   account and plan (and, for a gift, the same recipient). While one of them can still be paid,
//   the new claim closes without a charge and the page goes back to that code (`resume`). One whose
//   charge ended at Woovi, or was never created, is closed, and the new charge opens.
// - Two new attempts at the same moment: each looks after its own claim is on record, so at least
//   one sees the other. The claim recorded later gives way at once (`claimPrecedes`). The earlier
//   one goes on only after it read that the later one closed: the time of a claim is when its
//   transaction began, not when it became visible, so the later one may have looked too soon,
//   seen nothing and gone to Woovi. Then the earlier one finds a charge on it and gives way instead.
// - An attempt that was closed never opens a charge again (woovi-checkout asks before it claims).
//
// Nothing here refuses a payment or a sale. A charge that cannot be read counts as open, because
// asking for the same attempt again can only reach the same charge (Woovi creates one charge per
// correlation ID). A database read that fails keeps the sale as it was before this rule.

/** Why a one-off Pix claim closed under this rule (`billing_attempts.error`). */
export const PIX_EXPIRED = 'pix-expired'
export const PIX_ABANDONED = 'pix-abandoned'
export const PIX_DUPLICATE = 'pix-duplicate'

// Rows read per check. A status poll leaves one `event:` row next to an open claim, so this covers
// more open claims of one plan than an account holds; the newest ones are looked at first.
const OPEN_PIX_SCAN = 30
// Charges asked of Woovi per check: each closed one costs a read, and the next check goes on.
const OPEN_PIX_CHECKS = 10
// How long a claim waits to learn what a claim recorded after it did, and how often it reads it.
// One that saw this claim closes within milliseconds; one that did not is creating its charge.
const LATER_CLAIM_WAIT_MS = 3_000
const LATER_CLAIM_POLL_MS = 150

export type OpenPixDecision =
  | { kind: 'proceed' }
  /** That claim holds the charge of this account and plan: the page resumes it. */
  | { kind: 'resume'; attemptKey: string }

/**
 * Whether claim `a` was put on record before claim `b`. Both of two requests at once compare the
 * same two rows, so they agree on which one goes on. PostgREST writes a timestamp with
 * microseconds: the text settles what `Date.parse` rounds to the same millisecond, and the key
 * settles an equal time.
 */
export function claimPrecedes(
  a: { createdAt?: string; attemptKey: string },
  b: { createdAt?: string; attemptKey: string },
): boolean {
  const left = Date.parse(a.createdAt ?? '')
  const right = Date.parse(b.createdAt ?? '')
  if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return left < right
  if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt && a.createdAt.length === b.createdAt.length) {
    return a.createdAt < b.createdAt
  }
  return a.attemptKey < b.attemptKey
}

/**
 * Whether a claim recorded after this request's holds the charge of the account and plan. It gives
 * way when it sees this one (false, once its row is closed). When it looked before this claim was
 * visible it goes on, and a charge appears on it (true). No answer within the wait is true as
 * well: this request then opens nothing, and asking for that attempt again reaches its one charge.
 */
async function laterClaimHolds(
  db: BillingDbClient,
  userId: string,
  open: OpenPromoCharge,
  waitMs = LATER_CLAIM_WAIT_MS,
): Promise<boolean> {
  if (open.paymentId) return true
  const deadline = Date.now() + waitMs
  for (;;) {
    const { data, error } = await db.from('billing_attempts')
      .select('status,payment_id')
      .eq('provider', 'woovi').eq('attempt_key', open.attemptKey).eq('user_id', userId)
      .maybeSingle()
    if (error) return true
    // Closed (it gave way, or another request closed it): it holds nothing. Paid counts as held.
    if (!data || (data.status !== 'started' && data.status !== 'error' && data.status !== 'approved')) return false
    if (text(data.payment_id) || data.status === 'approved' || Date.now() >= deadline) return true
    await new Promise((resolve) => setTimeout(resolve, LATER_CLAIM_POLL_MS))
  }
}

function claimKey(value: unknown, userId: string): string | undefined {
  const key = text(value)
  return key && wooviAttemptIdFromKey(key, userId) ? key : undefined
}

/**
 * The open one-off Pix charge of the account and plan that a checkout must go back to, if any.
 * `attemptKey` is the attempt of the request: a claim just put on record (a claim recorded after it
 * is expected to give way, see `laterClaimHolds`), or one that was closed (every open claim
 * counts). `laterClaimWaitMs` shortens that wait in tests. Never throws.
 */
export async function settleOpenPixCharge(
  db: BillingDbClient,
  input: { userId: string; plan: string; attemptKey: string; now?: number; laterClaimWaitMs?: number },
  deps: RailDeps,
): Promise<OpenPixDecision> {
  try {
    const { userId, plan, attemptKey } = input
    const ownRead = await db.from('billing_attempts')
      .select('attempt_key,status,created_at,beneficiary_user_id')
      .eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', userId)
      .maybeSingle()
    if (ownRead.error || !ownRead.data) throw new Error(`own-claim-read-failed:${ownRead.error?.code ?? 'no-row'}`)
    const own = { attemptKey, createdAt: text(ownRead.data.created_at) }
    const ownOpen = ownRead.data.status === 'started'
    const beneficiary = text(ownRead.data.beneficiary_user_id)

    const { data, error } = await db.from('billing_attempts')
      .select('attempt_key,plan,checkout_id,payment_id,provider_status,status,beneficiary_user_id,created_at,updated_at')
      .eq('provider', 'woovi')
      .eq('user_id', userId)
      .eq('plan', plan)
      // `error` is a failed status poll: the code may still be payable.
      .in('status', ['started', 'error'])
      .order('created_at', { ascending: false })
      .limit(OPEN_PIX_SCAN)
    if (error) throw new Error(`open-claims-read-failed:${error.code ?? 'unknown'}`)
    const others: OpenPromoCharge[] = []
    for (const row of data ?? []) {
      const key = claimKey(row.attempt_key, userId)
      // Status reads and provider events share the plan and the status; only a claim holds a charge.
      if (!key || key === attemptKey) continue
      // A gift for another player is another charge.
      if (text(row.beneficiary_user_id) !== beneficiary) continue
      others.push({
        provider: 'woovi',
        attemptKey: key,
        plan,
        checkoutId: text(row.checkout_id),
        paymentId: text(row.payment_id),
        providerStatus: text(row.provider_status),
        createdAt: text(row.created_at),
        updatedAt: text(row.updated_at),
      })
    }
    others.sort((a, b) => claimPrecedes(a, b) ? 1 : -1)

    let asked = 0
    for (const open of others) {
      // Two claims at once: the one recorded later gives way, and this earlier one goes on once
      // it read that the later one did.
      if (ownOpen && !claimPrecedes(open, own)) {
        if (await laterClaimHolds(db, userId, open, input.laterClaimWaitMs)) return { kind: 'resume', attemptKey: open.attemptKey }
        continue
      }
      // Its create may still be running: Woovi answers 404 until it returns, which proves nothing.
      if (!open.paymentId && wooviChargeBeingCreated(open.providerStatus, open.updatedAt, input.now)) {
        return { kind: 'resume', attemptKey: open.attemptKey }
      }
      if (asked >= OPEN_PIX_CHECKS) break
      asked += 1
      const state = await wooviPromoChargeState(open, deps)
      // Payable, paid and not yet granted (that page confirms it), or Woovi did not say.
      if (state !== 'closed') return { kind: 'resume', attemptKey: open.attemptKey }
      // Expired or deleted at Woovi, or never created there (its create failed over 30 s ago).
      const reason = open.paymentId ? PIX_EXPIRED : PIX_ABANDONED
      if (await markPromoChargeClosed(db, userId, open, reason, { unchanged: true, since: open.updatedAt })) {
        console.log('[pix-charge] closed', JSON.stringify({ attempt: open.attemptKey, plan, reason }))
        continue
      }
      // The claim changed since it was read: its create was asked again, a charge was saved on it,
      // or another request closed it. Only the last one lets this check go on.
      const again = await db.from('billing_attempts')
        .select('status')
        .eq('provider', 'woovi').eq('attempt_key', open.attemptKey).eq('user_id', userId)
        .maybeSingle()
      const status = again.data?.status
      if (again.error || status === 'started' || status === 'error') return { kind: 'resume', attemptKey: open.attemptKey }
    }
    return { kind: 'proceed' }
  } catch (error) {
    console.error('[pix-charge] open charges not read, checkout opened without the check',
      errorMessage(error))
    return { kind: 'proceed' }
  }
}

// Open attempts of the account read to decide where the abandoned-checkout e-mail goes back to.
const REMINDER_SCAN = 50

/** An attempt row as `reminderAttemptAfterDuplicate` reads it. */
export interface ReminderAttemptRow {
  provider?: unknown
  attempt_key?: unknown
  status?: unknown
  created_at?: unknown
}

/**
 * Whether a row is a checkout someone can still pay: a Woovi claim of the account, or a card checkout
 * (hosted, or an offer invoice). Audit rows (`event:`, `payment:`) share the status of the charge
 * they report and are no checkout of their own.
 */
function checkoutAttemptKey(value: unknown, userId: string): string | undefined {
  const key = text(value)
  if (!key) return undefined
  if (key.startsWith('attempt:')) return claimKey(key, userId)
  return key.startsWith('checkout:') || key.startsWith('promo-invoice:') ? key : undefined
}

/**
 * The attempt the abandoned-checkout e-mail goes back to once a duplicate claim closed. `rows` are
 * the attempts of the account in `started` or `error`. The open charge (`openAttemptKey`) is announced
 * again only when no open checkout of the account is newer than it: a newer one (another plan, a card
 * checkout) held the e-mail before the duplicate took it, and gets it back instead (review of PR #145).
 * Null when the open charge is not among the rows: it closed meanwhile, and a closed charge is no
 * reminder. Pure: `closeDuplicatePixClaim` reads the rows and writes the answer.
 */
export function reminderAttemptAfterDuplicate(
  rows: readonly ReminderAttemptRow[],
  input: { userId: string; openAttemptKey: string },
): { provider: string; attemptKey: string } | null {
  const open: Array<{ provider: string; attemptKey: string; createdAt?: string }> = []
  for (const row of rows) {
    if (row.status !== 'started' && row.status !== 'error') continue
    const attemptKey = checkoutAttemptKey(row.attempt_key, input.userId)
    const provider = text(row.provider)
    if (!attemptKey || !provider) continue
    open.push({ provider, attemptKey, createdAt: text(row.created_at) })
  }
  const charge = open.find((row) => row.provider === 'woovi' && row.attemptKey === input.openAttemptKey)
  if (!charge) return null
  const newest = open.reduce((held, row) => claimPrecedes(held, row) ? row : held, charge)
  return { provider: newest.provider, attemptKey: newest.attemptKey }
}

/**
 * Closes the claim a request just put on record, when the account already holds an open charge of
 * the plan (`openAttemptKey`) and the page goes back to it. Only while the claim is as the request
 * left it (no charge on it). `ignored`: the purchase attempt on record is the open claim, not this
 * one. Never throws.
 *
 * The e-mail of an abandoned checkout follows the newest attempt of the account (the trigger
 * `queue_email_candidate_from_billing_attempt`, 0112). The duplicate took that place when it was put
 * on record, and it gives the place up when it closes as `ignored`, which would leave the account
 * with no reminder of the charge it can still pay. So the newest open checkout of the account is
 * announced again (`reminderAttemptAfterDuplicate`): the open charge, unless a newer checkout is open.
 * A write of the provider a row already has changes nothing in it, and the trigger, which runs on a
 * write that names that column, puts the reminder back on that checkout. When the attempts cannot be
 * read, the open charge is announced, as before the rule.
 */
export async function closeDuplicatePixClaim(
  db: BillingDbClient,
  userId: string,
  attemptKey: string,
  openAttemptKey: string,
): Promise<void> {
  try {
    const { error } = await db.from('billing_attempts').update({
      status: 'ignored',
      error: PIX_DUPLICATE,
      updated_at: new Date().toISOString(),
    }).eq('provider', 'woovi').eq('attempt_key', attemptKey).eq('user_id', userId)
      .eq('status', 'started').is('payment_id', null)
    if (error) console.warn('[pix-charge] duplicate claim not closed', error.code ?? 'unknown')
    let target: { provider: string; attemptKey: string } | null = { provider: 'woovi', attemptKey: openAttemptKey }
    try {
      const { data, error: readError } = await db.from('billing_attempts')
        .select('provider,attempt_key,status,created_at')
        .eq('user_id', userId)
        .in('status', ['started', 'error'])
        .order('created_at', { ascending: false })
        .limit(REMINDER_SCAN)
      if (readError) throw new Error(readError.code ?? 'unknown')
      target = reminderAttemptAfterDuplicate(Array.isArray(data) ? data : [], { userId, openAttemptKey })
    } catch (readError) {
      console.warn('[pix-charge] open checkouts not read, reminder put back on the open charge',
        JSON.stringify({ attempt: openAttemptKey, code: errorMessage(readError) }))
    }
    if (!target) return
    if (target.attemptKey !== openAttemptKey) {
      console.log('[pix-charge] abandoned-checkout reminder kept on a newer checkout', JSON.stringify({ attempt: target.attemptKey }))
    }
    const announced = await db.from('billing_attempts').update({ provider: target.provider })
      .eq('provider', target.provider).eq('attempt_key', target.attemptKey).eq('user_id', userId)
    if (announced.error) {
      console.warn('[pix-charge] abandoned-checkout reminder not put back on the open charge',
        JSON.stringify({ attempt: target.attemptKey, code: announced.error.code ?? 'unknown' }))
    }
  } catch (error) {
    console.warn('[pix-charge] duplicate claim not closed', errorMessage(error))
  }
}

// The rules with which woovi-checkout reuses a charge. Exported from here so the entrypoint imports
// them with the module it already depends on.
export * from './wooviCheckoutReuse.ts'
