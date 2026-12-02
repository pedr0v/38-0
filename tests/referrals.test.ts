import { describe, expect, it } from 'vitest'
import { captureReferralLink, normalizeReferralCode, pendingReferralCode, rememberManualReferral } from '../src/referrals'
import { referralPaymentFromAudit, stripeCheckoutInvoiceId } from '../supabase/functions/_shared/referralBilling'
import type { AttemptRow } from '../supabase/functions/_shared/membership'

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: key => { values.delete(key) },
    setItem: (key, value) => { values.set(key, value) },
  }
}

describe('influencer referral capture', () => {
  it('keeps the first valid link until an explicit manual entry', () => {
    const storage = memoryStorage()
    expect(captureReferralLink('?ref=%3Cscript%3E', storage)).toBeNull()
    expect(captureReferralLink('?ref=goal-20', storage)).toBe('GOAL-20')
    expect(captureReferralLink('?ref=other-20', storage)).toBe('GOAL-20')
    expect(rememberManualReferral(' creator-7 ', storage)).toBe('CREATOR-7')
    expect(pendingReferralCode(storage)).toBe('CREATOR-7')
    expect(normalizeReferralCode('a b')).toBeNull()
  })
})

describe('verified referral charge selection', () => {
  const checkout = (patch: Record<string, unknown> = {}) => ({
    attempt_key: 'checkout:cs_1', status: 'approved', provider_status: 'paid',
    checkout_id: 'cs_1', amount: 7.5, currency: 'BRL', ...patch,
  }) as AttemptRow

  it('uses the actual discounted payment and stable payment id', () => {
    expect(referralPaymentFromAudit('stripe', 'buyer', 'checkout.session.completed',
      checkout({ payment_id: 'pi_1' }))).toMatchObject({ paymentKey: 'pi_1', amount: 7.5, currency: 'BRL' })
  })

  it('keeps the original checkout invoice when a subscription has since renewed', () => {
    const checkoutSession = { invoice: 'in_initial', subscription: { latest_invoice: 'in_renewal' } }
    expect(stripeCheckoutInvoiceId(checkoutSession)).toBe('in_initial')
    expect(stripeCheckoutInvoiceId({ invoice: { id: 'in_expanded' } })).toBe('in_expanded')
    expect(stripeCheckoutInvoiceId({ invoice: null })).toBeUndefined()
  })

  it('excludes unpaid, free and sandbox events, and attributes gifts only to a known payer', () => {
    expect(referralPaymentFromAudit('stripe', 'buyer', 'checkout.session.completed', checkout({ provider_status: 'unpaid' }))).toBeNull()
    expect(referralPaymentFromAudit('stripe', 'buyer', 'checkout.session.completed', checkout({ amount: 0 }))).toBeNull()
    expect(referralPaymentFromAudit('woovi', 'buyer', 'OPENPIX:CHARGE_COMPLETED', checkout({ beneficiary_user_id: 'recipient' }))).toBeNull()
    expect(referralPaymentFromAudit('woovi', 'buyer', 'OPENPIX:CHARGE_COMPLETED', checkout({ user_id: 'buyer', beneficiary_user_id: 'recipient' }))).toMatchObject({ userId: 'buyer' })
    expect(referralPaymentFromAudit('apple', 'buyer', 'SUBSCRIBED', checkout({ context: { store_environment: 'sandbox' } }))).toBeNull()
  })

  it('does not use a renewal as an AbacatePay first purchase', () => {
    expect(referralPaymentFromAudit('abacatepay', 'buyer', 'subscription.renewed', checkout())).toMatchObject({ eligible: false })
  })

  it('reserves a paid event with missing amount without awarding a later renewal', () => {
    expect(referralPaymentFromAudit('asaas', 'buyer', 'PAYMENT_RECEIVED', checkout({ amount: undefined, payment_id: 'pay_1' })))
      .toMatchObject({ paymentKey: 'pay_1', amount: null, currency: null })
    expect(referralPaymentFromAudit('asaas', 'buyer', 'PAYMENT_RECEIVED', checkout({ amount: 0, payment_id: 'pay_free' })))
      .toBeNull()
  })
})
