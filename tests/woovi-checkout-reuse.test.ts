// The charge-reuse rules of woovi-checkout, one by one (`_shared/wooviCheckoutReuse.ts`), and where
// the abandoned-checkout e-mail goes once a duplicate Pix claim closes (`reminderAttemptAfterDuplicate`).
// The entrypoint tests (woovi-checkout-integrity, woovi-one-open-pix, woovi-deferred-mandate,
// black-friday-billing, double-charge-rails...) run the same rules through the real handler.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BillingDbClient } from '../supabase/functions/_shared/billing'
import {
  activeCheckoutReply,
  closedAttemptReply,
  closeDuplicatePixClaim,
  duplicateClaimDecision,
  oneOpenPixApplies,
  openMandateDecision,
  promoChargeStep,
  promoOpenChargeReadFailed,
  promoPurchaseStep,
  promoReuseApplies,
  recurringOwnAttemptStale,
  recurringOwnAttemptUnusable,
  reminderAttemptAfterDuplicate,
  wooviAttemptOpen,
} from '../supabase/functions/_shared/promoCharges'
import { account, otherAccount, pixWorld as world, tabA, tabB, tabC } from './woovi-pix-world'

const keyOf = (tab: string, owner = account) => `attempt:${owner}:${tab}`
const fresh = '00000000-0000-4000-8000-0000000000ff'
const newAttemptId = vi.fn(() => fresh)
const now = new Date('2026-11-20T12:00:00Z')
const deferred = (days: number) => ({ recurringStart: { mode: 'deferred', firstChargeAt: new Date(now.getTime() + days * 86_400_000).toISOString() } })

afterEach(() => {
  newAttemptId.mockClear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('rule 1, Black Friday: one open charge per account and offer', () => {
  it('runs for an offer plan, unless this browser holds an attempt that may still be paid or was paid', () => {
    for (const status of ['started', 'error', 'approved']) {
      expect(wooviAttemptOpen(status)).toBe(true)
      expect(promoReuseApplies('black-friday', status)).toBe(false)
    }
    for (const status of [undefined, 'canceled', 'expired', 'ignored']) {
      expect(wooviAttemptOpen(status)).toBe(false)
      expect(promoReuseApplies('black-friday', status)).toBe(true)
    }
    expect(promoReuseApplies(null, undefined)).toBe(false)
    expect(promoReuseApplies(undefined, 'canceled')).toBe(false)
  })

  it('refuses an offer already bought, and leaves a failed lookup to the claim with a log line', () => {
    expect(promoPurchaseStep({ data: true, error: null })).toEqual({ reply: { status: 409, body: { error: 'billing-promo-already-used' } } })
    expect(promoPurchaseStep({ data: false, error: null })).toEqual({})
    expect(promoPurchaseStep({ data: null, error: null })).toEqual({})
    // A lookup that failed is no proof: the request goes on, and the claim decides.
    expect(promoPurchaseStep({ data: true, error: { code: '57014' } })).toEqual({
      log: { level: 'warn', args: ['[woovi-checkout] promo purchase lookup failed', '57014'] },
    })
    expect(promoPurchaseStep({ data: null, error: {} }).log?.args).toEqual(['[woovi-checkout] promo purchase lookup failed', 'unknown'])
    expect(promoOpenChargeReadFailed({ code: 'XX000' })).toEqual({
      reply: { status: 500, body: { error: 'woovi-attempt-read-failed' } },
      log: { level: 'error', args: ['[woovi-checkout] promo open charge lookup failed', 'XX000'] },
    })
  })

  it('resumes the open QR of the offer, answers a refusal as it came, and retries a closed own attempt once', () => {
    const input = { userId: account, promoOnceKey: 'black-friday', ownAttempt: false, newAttemptId }
    expect(promoChargeStep({ kind: 'resume', attemptKey: keyOf(tabA) }, input)).toEqual({
      reply: { status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA } },
      log: { level: 'log', args: ['[woovi-checkout] promo Pix reused', 'black-friday'] },
    })
    // An open charge whose key names no attempt of this account cannot be shown: the offer stays pending.
    expect(promoChargeStep({ kind: 'resume', attemptKey: keyOf(tabA, otherAccount) }, input))
      .toEqual({ reply: { status: 409, body: { error: 'billing-promo-pending' } } })
    expect(promoChargeStep({ kind: 'resume', attemptKey: 'checkout:cs_1' }, input))
      .toEqual({ reply: { status: 409, body: { error: 'billing-promo-pending' } } })
    expect(promoChargeStep({ kind: 'refuse', error: 'billing-promo-pending' }, input)).toEqual({
      reply: { status: 409, body: { error: 'billing-promo-pending' } },
      log: { level: 'warn', args: ['[woovi-checkout] promo checkout refused', 'black-friday', 'billing-promo-pending'] },
    })
    expect(promoChargeStep({ kind: 'refuse', error: 'woovi-unavailable' }, input).reply)
      .toEqual({ status: 503, body: { error: 'woovi-unavailable' } })
    // Nothing open: a new attempt goes on; this browser's own closed attempt retries once, fresh.
    expect(promoChargeStep({ kind: 'proceed' }, input)).toEqual({})
    expect(newAttemptId).not.toHaveBeenCalled()
    expect(promoChargeStep({ kind: 'proceed' }, { ...input, ownAttempt: true }))
      .toEqual({ reply: { status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: fresh } } })
    expect(newAttemptId).toHaveBeenCalledTimes(1)
  })
})

describe('rule 2, PIX Automático: one open mandate per account', () => {
  it('closes this browser\'s own mandate only when it is open and can no longer start on its date', () => {
    expect(recurringOwnAttemptStale({ status: 'started', context: deferred(1) }, now)).toBe(true)
    expect(recurringOwnAttemptStale({ status: 'started', context: deferred(20) }, now)).toBe(false)
    expect(recurringOwnAttemptStale({ status: 'error', context: deferred(1) }, now)).toBe(false)
    expect(recurringOwnAttemptStale({ status: 'started', context: { recurringStart: { mode: 'now' } } }, now)).toBe(false)
    expect(recurringOwnAttemptStale({ status: 'started', context: null }, now)).toBe(false)
    expect(recurringOwnAttemptStale(null, now)).toBe(false)
  })

  it('sends the page to the open mandate of the same plan, or closes it when it can no longer start', () => {
    const input = { attemptKey: keyOf(tabB), userId: account, plan: 'pix-recurring', now }
    const member = { plan: 'pix-recurring', status: 'started' }
    const nothing = { kind: 'proceed', close: [] }
    expect(openMandateDecision([], input)).toEqual(nothing)
    expect(openMandateDecision([{ ...member, attempt_key: null }], input)).toEqual(nothing)
    // A payment that was refused leaves an audit row, not a checkout.
    expect(openMandateDecision([{ ...member, plan: 'patron-pix-recurring', attempt_key: 'event:made-up' }], input)).toEqual(nothing)
    // This browser's own attempt is no other mandate.
    expect(openMandateDecision([{ ...member, attempt_key: keyOf(tabB), context: deferred(1) }], input)).toEqual(nothing)
    const stale = { ...member, attempt_key: keyOf(tabA), context: deferred(1) }
    expect(openMandateDecision([stale], input))
      .toEqual({ kind: 'proceed', close: [{ row: stale, reason: 'deferred-start-stale' }] })
    expect(openMandateDecision([{ ...member, attempt_key: keyOf(tabA), context: deferred(20) }], input))
      .toEqual({ kind: 'reply', reply: { status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA } } })
    expect(openMandateDecision([{ ...member, attempt_key: keyOf(tabA), context: null }], input))
      .toEqual({ kind: 'reply', reply: activeCheckoutReply(tabA) })
    // A key the page cannot resume still holds the mandate: no second one, and no ID to follow.
    expect(openMandateDecision([{ ...member, attempt_key: 'attempt:legacy', context: null }], input))
      .toEqual({ kind: 'reply', reply: { status: 409, body: { error: 'woovi-active-checkout' } } })
  })

  it('closes every open mandate of another plan, but never the one the account pays', () => {
    const input = { attemptKey: keyOf(tabB), userId: account, plan: 'patron-pix-recurring', now }
    const member = { plan: 'pix-recurring', status: 'started', attempt_key: keyOf(tabA), subscription_id: 'sub-a' }
    const failedPoll = { plan: 'pix-recurring', status: 'error', attempt_key: keyOf(tabC), subscription_id: 'sub-c' }
    expect(openMandateDecision([member, failedPoll], input)).toEqual({
      kind: 'proceed',
      close: [{ row: member, reason: 'plan-switched' }, { row: failedPoll, reason: 'plan-switched' }],
    })
    expect(openMandateDecision([failedPoll], { ...input, heldMandate: 'sub-c' })).toEqual({ kind: 'proceed', close: [] })
    // A code of the plan asked for that is already open wins: nothing closes.
    const asked = { plan: 'patron-pix-recurring', status: 'started', attempt_key: keyOf(tabC) }
    expect(openMandateDecision([member, asked], input)).toEqual({ kind: 'reply', reply: activeCheckoutReply(tabC) })
  })

  it('gives up this browser\'s own attempt when it is of another plan or its mandate was canceled', () => {
    const own = { plan: 'pix-recurring', status: 'started', provider_status: 'ACTIVE' }
    expect(recurringOwnAttemptUnusable(null, 'pix-recurring')).toBe(false)
    expect(recurringOwnAttemptUnusable(own, 'pix-recurring')).toBe(false)
    expect(recurringOwnAttemptUnusable(own, 'patron-pix-recurring')).toBe(true)
    expect(recurringOwnAttemptUnusable({ ...own, status: 'canceled', provider_status: 'CANCELED' }, 'pix-recurring')).toBe(true)
    expect(recurringOwnAttemptUnusable({ ...own, status: 'canceled', provider_status: 'EXPIRED' }, 'pix-recurring')).toBe(false)
  })
})

describe('rule 3, every other one-off Pix: one open charge per account and plan', () => {
  it('runs for one-off plans that are no offer', () => {
    expect(oneOpenPixApplies({ recurring: false }, null)).toBe(true)
    expect(oneOpenPixApplies({ recurring: false }, 'black-friday')).toBe(false)
    expect(oneOpenPixApplies({ recurring: true }, null)).toBe(false)
  })

  it('sends a closed attempt of this browser to the open code, or to a fresh attempt', () => {
    const input = { userId: account, newAttemptId }
    expect(closedAttemptReply({ kind: 'resume', attemptKey: keyOf(tabA) }, input)).toEqual(activeCheckoutReply(tabA))
    expect(newAttemptId).not.toHaveBeenCalled()
    expect(closedAttemptReply({ kind: 'proceed' }, input))
      .toEqual({ status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: fresh } })
    expect(closedAttemptReply({ kind: 'resume', attemptKey: keyOf(tabA, otherAccount) }, input)).toEqual(activeCheckoutReply(fresh))
    expect(newAttemptId).toHaveBeenCalledTimes(2)
  })

  it('closes a new claim when the account holds an open code of the plan, and only then', () => {
    expect(duplicateClaimDecision({ kind: 'resume', attemptKey: keyOf(tabA) }, { userId: account, plan: 'pix' })).toEqual({
      kind: 'resume',
      openAttemptKey: keyOf(tabA),
      reply: { status: 409, body: { ok: false, error: 'woovi-active-checkout', resumeAttemptId: tabA } },
      log: { level: 'log', args: ['[woovi-checkout] open Pix reused', 'pix'] },
    })
    expect(duplicateClaimDecision({ kind: 'proceed' }, { userId: account, plan: 'pix' })).toEqual({ kind: 'proceed' })
    expect(duplicateClaimDecision({ kind: 'resume', attemptKey: keyOf(tabA, otherAccount) }, { userId: account, plan: 'pix' }))
      .toEqual({ kind: 'proceed' })
  })
})

describe('the abandoned-checkout e-mail after a duplicate Pix claim closes', () => {
  const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString()
  const open = { provider: 'woovi', attempt_key: keyOf(tabA), status: 'started', created_at: at(10) }
  const input = { userId: account, openAttemptKey: keyOf(tabA) }

  it('goes back to the open charge when no open checkout of the account is newer', () => {
    expect(reminderAttemptAfterDuplicate([open], input)).toEqual({ provider: 'woovi', attemptKey: keyOf(tabA) })
    expect(reminderAttemptAfterDuplicate([{ ...open, status: 'error' }], input)).toEqual({ provider: 'woovi', attemptKey: keyOf(tabA) })
    expect(reminderAttemptAfterDuplicate([
      { provider: 'woovi', attempt_key: keyOf(tabC), status: 'started', created_at: at(20) },
      open,
      { provider: 'asaas', attempt_key: 'checkout:old', status: 'started', created_at: at(30) },
    ], input)).toEqual({ provider: 'woovi', attemptKey: keyOf(tabA) })
  })

  it('stays on a newer open checkout of the account: another plan, or a card checkout', () => {
    expect(reminderAttemptAfterDuplicate([
      { provider: 'woovi', attempt_key: keyOf(tabC), status: 'started', created_at: at(5) },
      open,
    ], input)).toEqual({ provider: 'woovi', attemptKey: keyOf(tabC) })
    expect(reminderAttemptAfterDuplicate([
      { provider: 'asaas', attempt_key: 'checkout:cs_2', status: 'started', created_at: at(2) },
      { provider: 'woovi', attempt_key: keyOf(tabC), status: 'error', created_at: at(5) },
      open,
    ], input)).toEqual({ provider: 'asaas', attemptKey: 'checkout:cs_2' })
    expect(reminderAttemptAfterDuplicate([
      { provider: 'asaas', attempt_key: `promo-invoice:${account}:black-friday`, status: 'started', created_at: at(1) },
      open,
    ], input)).toEqual({ provider: 'asaas', attemptKey: `promo-invoice:${account}:black-friday` })
  })

  it('ignores what is no open checkout of the account: closed rows, audit rows, the duplicate itself', () => {
    expect(reminderAttemptAfterDuplicate([
      { provider: 'woovi', attempt_key: keyOf(tabB), status: 'ignored', created_at: at(0) },
      { provider: 'woovi', attempt_key: keyOf(tabC), status: 'canceled', created_at: at(1) },
      { provider: 'woovi', attempt_key: 'event:evt_1', status: 'started', created_at: at(1) },
      { provider: 'woovi', attempt_key: 'payment:pay_1', status: 'started', created_at: at(1) },
      { provider: 'woovi', attempt_key: keyOf(tabC, otherAccount), status: 'started', created_at: at(1) },
      { provider: 'stripe', attempt_key: 'subscription:sub_1', status: 'started', created_at: at(1) },
      { provider: null, attempt_key: 'checkout:cs_3', status: 'started', created_at: at(1) },
      open,
    ], input)).toEqual({ provider: 'woovi', attemptKey: keyOf(tabA) })
  })

  it('announces nothing once the open charge closed', () => {
    expect(reminderAttemptAfterDuplicate([], input)).toBeNull()
    expect(reminderAttemptAfterDuplicate([{ ...open, status: 'approved' }], input)).toBeNull()
    expect(reminderAttemptAfterDuplicate([
      { provider: 'woovi', attempt_key: keyOf(tabC), status: 'started', created_at: at(5) },
    ], input)).toBeNull()
    // The same key on another rail is no Woovi charge.
    expect(reminderAttemptAfterDuplicate([{ ...open, provider: 'asaas' }], input)).toBeNull()
  })

  it('orders two checkouts of the same millisecond by the microseconds PostgREST writes', () => {
    expect(reminderAttemptAfterDuplicate([
      { ...open, created_at: '2026-11-20T11:50:00.000100+00:00' },
      { provider: 'woovi', attempt_key: keyOf(tabC), status: 'started', created_at: '2026-11-20T11:50:00.000200+00:00' },
    ], input)).toEqual({ provider: 'woovi', attemptKey: keyOf(tabC) })
    expect(reminderAttemptAfterDuplicate([
      { ...open, created_at: '2026-11-20T11:50:00.000300+00:00' },
      { provider: 'woovi', attempt_key: keyOf(tabC), status: 'started', created_at: '2026-11-20T11:50:00.000200+00:00' },
    ], input)).toEqual({ provider: 'woovi', attemptKey: keyOf(tabA) })
  })
})

describe('closeDuplicatePixClaim through the real woovi-checkout', () => {
  const quiet = () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  }

  it('keeps the e-mail on a newer open charge of another plan instead of the older open charge', async () => {
    quiet()
    const w = world()
    await w.open(tabA)
    // A newer checkout of another plan holds the e-mail.
    expect((await w.open(tabC, 'patron-pix')).body).toMatchObject({ ok: true, attemptId: tabC })
    expect(w.reminderOf()).toBe(keyOf(tabC))
    // A second browser of the first plan goes back to its open charge, and the e-mail stays on the newer one.
    expect((await w.open(tabB)).body).toMatchObject({ resumeAttemptId: tabA })
    expect(w.claimOf(tabB)).toMatchObject({ status: 'ignored', error: 'pix-duplicate' })
    expect(w.reminderOf()).toBe(keyOf(tabC))
    expect(w.claimOf(tabC)).toMatchObject({ status: 'started', plan: 'patron-pix' })
  })

  it('still puts the e-mail back on the open charge when the other open checkout is older', async () => {
    quiet()
    const w = world()
    await w.open(tabC, 'patron-pix')
    await w.open(tabA)
    expect(w.reminderOf()).toBe(keyOf(tabA))
    expect((await w.open(tabB)).body).toMatchObject({ resumeAttemptId: tabA })
    expect(w.reminderOf()).toBe(keyOf(tabA))
  })

  it('keeps the e-mail on a card checkout opened after the open charge', async () => {
    quiet()
    const w = world()
    w.seed(tabA, { payment_id: 'charge-a' }, 10)
    w.charges.set(w.correlationOf(tabA), { globalID: 'charge-a', status: 'ACTIVE', value: 1200, brCode: 'code-a' })
    w.seed('card', { provider: 'asaas', attempt_key: 'checkout:cs_open', plan: 'card', checkout_id: 'cs_open' }, 5)
    expect(w.reminderOf()).toBe('checkout:cs_open')
    expect((await w.open(tabB)).body).toMatchObject({ resumeAttemptId: tabA })
    expect(w.claimOf(tabB)).toMatchObject({ status: 'ignored', error: 'pix-duplicate' })
    expect(w.reminderOf()).toBe('checkout:cs_open')
  })

  it('puts the e-mail back on the open charge when the card checkout opened after it is closed', async () => {
    quiet()
    const w = world()
    w.seed(tabA, { payment_id: 'charge-a' }, 10)
    w.charges.set(w.correlationOf(tabA), { globalID: 'charge-a', status: 'ACTIVE', value: 1200, brCode: 'code-a' })
    // Paid on the card: the trigger drops the e-mail, and the open Pix gets it back after the duplicate.
    w.seed('card', { provider: 'asaas', attempt_key: 'checkout:cs_paid', plan: 'card', checkout_id: 'cs_paid', status: 'approved' }, 5)
    expect(w.reminderOf()).toBeNull()
    expect((await w.open(tabB)).body).toMatchObject({ resumeAttemptId: tabA })
    expect(w.reminderOf()).toBe(keyOf(tabA))
  })
})

describe('closeDuplicatePixClaim when the open checkouts cannot be read', () => {
  /** A db that records the writes and fails the read of the open checkouts. */
  function failingReadDb() {
    const writes: Array<{ row: Record<string, unknown>; filters: Array<[string, unknown]> }> = []
    const db = {
      from: () => {
        let row: Record<string, unknown> | null = null
        const filters: Array<[string, unknown]> = []
        const query = {
          update: (value: Record<string, unknown>) => { row = value; return query },
          select: () => query,
          eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
          in: () => query,
          is: () => query,
          order: () => query,
          limit: () => query,
          then: (done: (value: unknown) => unknown) => {
            if (!row) return Promise.resolve({ data: null, error: { code: 'XX000' } }).then(done)
            writes.push({ row, filters })
            return Promise.resolve({ data: null, error: null }).then(done)
          },
        }
        return query
      },
      rpc: async () => ({ data: null, error: null }),
    }
    return { db: db as unknown as BillingDbClient, writes }
  }

  it('puts the e-mail back on the open charge, as before the rule, and logs the failed read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { db, writes } = failingReadDb()
    await closeDuplicatePixClaim(db, account, keyOf(tabB), keyOf(tabA))
    expect(writes.map(({ row }) => Object.keys(row).sort().join(','))).toEqual(['error,status,updated_at', 'provider'])
    expect(writes[1]).toEqual({
      row: { provider: 'woovi' },
      filters: [['provider', 'woovi'], ['attempt_key', keyOf(tabA)], ['user_id', account]],
    })
    expect(warn).toHaveBeenCalledWith('[pix-charge] open checkouts not read, reminder put back on the open charge',
      JSON.stringify({ attempt: keyOf(tabA), code: 'XX000' }))
  })
})
