// The three rules with which woovi-checkout reuses a charge instead of opening another, in the order
// the handler asks them:
//
// 1. Black Friday (`promo*`): one open charge per account and offer (0178).
// 2. PIX Automático (`recurring*`): one open mandate per account.
// 3. Every other one-off Pix (`oneOpenPix*`, `closedAttempt*`, `duplicateClaim*`): one open charge
//    per account and plan.
//
// Each function here only decides: it reads what the handler already read (a row, an RPC answer, the
// decision of `settlePromoChargeForPix` / `settleOpenPixCharge`) and says what the request does next.
// The reads, the provider calls and the writes stay in the handler, in the same order as before, so a
// rule never reads or closes anything it did not before. A step may carry the log line the handler
// prints; the handler prints it with the same arguments as before the split.
//
// woovi-checkout imports this file through `promoCharges.ts` (`export *`), so the entrypoint keeps the
// dependency list its tests load it with.
import type { OpenPixDecision, PixPromoDecision } from './promoCharges.ts'
import { wooviAttemptIdFromKey, wooviDeferredStartStale, wooviRecurringStartOf } from './woovi.ts'

/** The answer of the request. `body` is the JSON the page reads. */
export interface CheckoutReply {
  status: number
  body: Record<string, unknown>
}

/** A log line the handler prints as `console[level](...args)`. */
export interface CheckoutLog {
  level: 'log' | 'warn' | 'error'
  args: unknown[]
}

/** What the request does after one decision: answer now (`reply`), or go on. Either may log. */
export interface CheckoutStep {
  reply?: CheckoutReply
  log?: CheckoutLog
}

/** A fresh attempt ID for the page to retry with. The handler passes `crypto.randomUUID`. */
export type NewAttemptId = () => string

/**
 * The page goes to another attempt: the one the account holds open (its ID), or a fresh one it retries
 * with once. Without an ID the page shows that a code is still open.
 */
export function activeCheckoutReply(resumeAttemptId?: string | null): CheckoutReply {
  return resumeAttemptId
    ? { status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId } }
    : { status: 409, body: { error: 'woovi-active-checkout' } }
}

/**
 * Whether this browser's own attempt may still be paid (`error` is a failed status poll: the code may
 * still be payable), or was paid. Such an attempt resumes as it is, under every rule below.
 */
export function wooviAttemptOpen(status: unknown): boolean {
  return status === 'started' || status === 'error' || status === 'approved'
}

// --- 1. Black Friday: one open charge per account and offer ----------------------------------------

/** Whether the Black Friday rule runs: a plan of an offer, and no open attempt of this browser. */
export function promoReuseApplies(promoOnceKey: string | null | undefined, ownStatus: unknown): boolean {
  return !!promoOnceKey && !wooviAttemptOpen(ownStatus)
}

/**
 * The answer of `membership_promo_purchased`. An offer the account already bought is refused before
 * any provider call. The claim refuses it too, so a failed lookup only leaves that to the claim.
 */
export function promoPurchaseStep(result: { data: unknown; error: { code?: string } | null }): CheckoutStep {
  if (result.error) {
    return { log: { level: 'warn', args: ['[woovi-checkout] promo purchase lookup failed', result.error.code ?? 'unknown'] } }
  }
  if (result.data === true) return { reply: { status: 409, body: { error: 'billing-promo-already-used' } } }
  return {}
}

/** `membership_promo_open_charge` failed: without it the offer could get a second open charge. */
export function promoOpenChargeReadFailed(error: { code?: string }): CheckoutStep {
  return {
    reply: { status: 500, body: { error: 'woovi-attempt-read-failed' } },
    log: { level: 'error', args: ['[woovi-checkout] promo open charge lookup failed', error.code ?? 'unknown'] },
  }
}

/**
 * What `settlePromoChargeForPix` decided about the offer's open charge. The same QR is resumed while
 * Woovi still sells it; a refusal is answered as it came. Once the open charge was closed (or there
 * was none), a request of an attempt this browser already had, now closed (expired, or replaced by a
 * card checkout), never shows its QR again: the page retries once with a fresh attempt.
 */
export function promoChargeStep(
  decision: PixPromoDecision,
  input: { userId: string; promoOnceKey: string; ownAttempt: boolean; newAttemptId: NewAttemptId },
): CheckoutStep {
  if (decision.kind === 'resume') {
    const resumeAttemptId = wooviAttemptIdFromKey(decision.attemptKey, input.userId)
    if (!resumeAttemptId) return { reply: { status: 409, body: { error: 'billing-promo-pending' } } }
    return {
      reply: activeCheckoutReply(resumeAttemptId),
      log: { level: 'log', args: ['[woovi-checkout] promo Pix reused', input.promoOnceKey] },
    }
  }
  if (decision.kind === 'refuse') {
    return {
      reply: { status: decision.error === 'woovi-unavailable' ? 503 : 409, body: { error: decision.error } },
      log: { level: 'warn', args: ['[woovi-checkout] promo checkout refused', input.promoOnceKey, decision.error] },
    }
  }
  return input.ownAttempt ? { reply: activeCheckoutReply(input.newAttemptId()) } : {}
}

// --- 2. PIX Automático: one open mandate per account -----------------------------------------------

/** An attempt row as the recurring rule reads it. */
export interface MandateAttempt {
  status?: unknown
  attempt_key?: string | null
  context?: unknown
}

/**
 * Whether this browser's own attempt holds a mandate that can no longer start on its date (it was to
 * start after the paid period and nobody authorized it in time). The handler closes it, and the page
 * retries once under a fresh attempt.
 */
export function recurringOwnAttemptStale(own: MandateAttempt | null | undefined, now = new Date()): boolean {
  return own?.status === 'started' && wooviDeferredStartStale(wooviRecurringStartOf(own.context), now)
}

export type OpenMandateDecision =
  | { kind: 'proceed' }
  /** The open mandate of another attempt can no longer start on its date: it closes, and the request goes on. */
  | { kind: 'close' }
  | { kind: 'reply'; reply: CheckoutReply }

/**
 * The newest open recurring attempt of the account (`status = started`), read after this browser's
 * own one. Another attempt's mandate that can still start sends the page to it: no second mandate.
 */
export function openMandateDecision(
  open: MandateAttempt | null | undefined,
  input: { attemptKey: string; userId: string; now?: Date },
): OpenMandateDecision {
  if (!open?.attempt_key || open.attempt_key === input.attemptKey) return { kind: 'proceed' }
  if (wooviDeferredStartStale(wooviRecurringStartOf(open.context), input.now ?? new Date())) return { kind: 'close' }
  return { kind: 'reply', reply: activeCheckoutReply(wooviAttemptIdFromKey(open.attempt_key, input.userId)) }
}

// --- 3. Every other one-off Pix: one open charge per account and plan ------------------------------

/** Whether the one-open-charge rule runs: a one-off plan that is no Black Friday offer. */
export function oneOpenPixApplies(plan: { recurring: boolean }, promoOnceKey: string | null | undefined): boolean {
  return !plan.recurring && !promoOnceKey
}

/**
 * An attempt this browser had that is closed (its code expired, or another attempt took its place)
 * never opens a charge again. Asked before the claim: the page goes to the code the account still
 * holds open, or retries once with a fresh attempt.
 */
export function closedAttemptReply(decision: OpenPixDecision, input: { userId: string; newAttemptId: NewAttemptId }): CheckoutReply {
  const openAttemptId = decision.kind === 'resume' ? wooviAttemptIdFromKey(decision.attemptKey, input.userId) : null
  return activeCheckoutReply(openAttemptId ?? input.newAttemptId())
}

export type DuplicateClaimDecision =
  | { kind: 'proceed' }
  /** The account holds an open code of the plan: this claim closes and the page goes back to it. */
  | { kind: 'resume'; openAttemptKey: string; reply: CheckoutReply; log: CheckoutLog }

/**
 * A new attempt (another browser, a cleared one), asked after its claim is on record. When the
 * account already holds an open code of the plan, there is no second charge: the handler closes this
 * claim (`closeDuplicatePixClaim`) and the page goes back to that code.
 */
export function duplicateClaimDecision(
  decision: OpenPixDecision,
  input: { userId: string; plan: string },
): DuplicateClaimDecision {
  if (decision.kind !== 'resume') return { kind: 'proceed' }
  const openAttemptId = wooviAttemptIdFromKey(decision.attemptKey, input.userId)
  if (!openAttemptId) return { kind: 'proceed' }
  return {
    kind: 'resume',
    openAttemptKey: decision.attemptKey,
    reply: activeCheckoutReply(openAttemptId),
    log: { level: 'log', args: ['[woovi-checkout] open Pix reused', input.plan] },
  }
}
