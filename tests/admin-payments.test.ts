import { describe, expect, it } from 'vitest'
import { adminCheckoutAttempts, canonicalAdminPayments, type AdminPaymentAttempt } from '../supabase/functions/_shared/adminPayments'
import {
  adminAnalyticsHeadline, buildAdminBusinessMetrics, buildRenewalProjection,
  calculateRenewalByMethod, sequenceSuccessfulPayments, summarizeAdminRevenue,
} from '../supabase/functions/_shared/adminMembers'

const paidAt = '2026-09-11T12:00:00.000Z'
const updatedAt = '2026-09-15T12:00:00.000Z'
const now = Date.parse(updatedAt)

describe('dashboard payment evidence', () => {
  it('counts recovered card renewals separately and excludes the checkout alias', () => {
    const dates = ['2026-06-22T15:00:00Z', '2026-07-22T15:00:00Z', '2026-08-22T15:00:00Z']
    const attempts = dates.map((date, index) => ({ provider: 'asaas', userId: 'one', checkoutId: 'shared',
      attemptKey: `payment:p${index}`, paymentId: `p${index}`, createdAt: date, updatedAt,
      status: 'approved', plan: 'card', amount: 10, currency: 'BRL' }))
    const payments = sequenceSuccessfulPayments([
      ...attempts,
      { ...attempts[1], attemptKey: 'checkout:shared', createdAt: dates[0] },
    ], [
      ...dates.map((createdAt, index) => ({ provider: 'asaas', userId: 'one', grantKey: `payment:p${index}`, createdAt })),
      { provider: 'asaas', userId: 'one', grantKey: 'checkout:shared', createdAt: dates[0], eventType: 'CHECKOUT_PAYMENT_ALIAS' },
    ])
    expect(payments).toHaveLength(3)
    expect(payments.map((p) => p.paymentAt)).toEqual([...dates].reverse())
    expect(payments.reduce((total, p) => total + (p.amount ?? 0), 0)).toBe(30)
    expect(sequenceSuccessfulPayments([], [{ provider: 'asaas', userId: 'one', grantKey: 'checkout:shared', createdAt: dates[0], eventType: 'CHECKOUT_PAYMENT_ALIAS' }])).toEqual([])
  })

  it('counts the Woovi checkout, poll, receipt and grant as one payment at its first approval', () => {
    const common = { provider: 'woovi', userId: 'one', checkoutId: 'correlation', status: 'approved', updatedAt, plan: 'pix' }
    const attempts = [
      { ...common, attemptKey: 'attempt:one', paymentId: 'charge-one', amount: 12, currency: 'BRL', createdAt: '2026-09-11T11:00:00.000Z' },
      { ...common, attemptKey: 'event:charge-one', eventType: 'WOOVI:CHARGE_STATUS', createdAt: '2026-09-11T11:01:00.000Z' },
      { ...common, attemptKey: 'payment:charge-one', paymentId: 'charge-one', amount: 12, currency: 'BRL', createdAt: paidAt },
    ]
    const original = structuredClone(attempts)
    const payments = sequenceSuccessfulPayments(attempts, [
      { provider: 'woovi', grantKey: 'charge:charge-one', userId: 'one', createdAt: paidAt },
    ])
    expect(payments).toHaveLength(1)
    expect(payments[0]).toMatchObject({ paymentId: 'charge-one', amount: 12, paymentAt: paidAt, paymentSequence: 1, paymentDateSource: 'grant' })
    expect(attempts).toEqual(original)
    expect(adminCheckoutAttempts(attempts, payments)).toHaveLength(1)
  })

  it('preserves separate installments and simultaneous charges without counting mandate approval', () => {
    const common = { provider: 'woovi', userId: 'one', checkoutId: 'same-mandate', subscriptionId: 'subscription', status: 'approved', updatedAt, plan: 'pix-recurring', amount: 10, currency: 'BRL' }
    const payments = sequenceSuccessfulPayments([
      { ...common, attemptKey: 'attempt:one', createdAt: paidAt },
      { ...common, attemptKey: 'event:mandate', eventType: 'PIX_AUTOMATIC_APPROVED', createdAt: paidAt },
      { ...common, attemptKey: 'payment:first', paymentId: 'first', createdAt: paidAt },
      { ...common, attemptKey: 'payment:second', paymentId: 'second', createdAt: updatedAt },
      { ...common, attemptKey: 'payment:third', paymentId: 'third', createdAt: updatedAt },
    ], [{ provider: 'woovi', grantKey: 'installment:first', userId: 'one', createdAt: paidAt }])
    expect(payments.map((row) => row.paymentId)).toEqual(['third', 'second', 'first'])
    expect(payments.map((row) => row.paymentSequence)).toEqual([3, 2, 1])
    expect(payments.reduce((sum, row) => sum + row.amount!, 0)).toBe(30)
  })

  it('recovers an Asaas approval overwritten by NO_PAYMENT without moving revenue into the reconciliation month', () => {
    const attempts = [{
      provider: 'asaas', userId: 'one', attemptKey: 'checkout:one', checkoutId: 'one', status: 'started',
      providerStatus: 'NO_PAYMENT', eventType: 'RECONCILE', amount: 12, currency: 'BRL', plan: 'pix',
      createdAt: '2026-07-01T12:00:00.000Z', updatedAt,
    }]
    const payments = sequenceSuccessfulPayments(attempts, [
      { provider: 'asaas', grantKey: 'checkout:one', userId: 'one', createdAt: '2026-07-01T12:10:00.000Z' },
    ])
    expect(payments).toHaveLength(1)
    expect(payments[0]).toMatchObject({ paymentAt: '2026-07-01T12:10:00.000Z', amount: 12 })
    const metrics = buildAdminBusinessMetrics([], payments, adminCheckoutAttempts(attempts, payments), [], now)
    expect(metrics.arpu30d.revenueBrl).toBe(0)
    expect(metrics.monthlyRevenue.find((row) => row.month === '2026-07')?.totalBrl).toBe(12)
    expect(adminCheckoutAttempts(attempts, payments)[0].status).toBe('approved')
  })

  it('deduplicates exact payment identifiers and preserves provider and account boundaries', () => {
    const common = { userId: 'one', status: 'approved', paymentId: 'payment-id', amount: 10, currency: 'BRL', updatedAt }
    const payments = canonicalAdminPayments([
      { ...common, provider: 'asaas', attemptKey: 'checkout:one' },
      { ...common, provider: 'asaas', attemptKey: 'payment:payment-id', createdAt: paidAt },
      { ...common, provider: 'stripe', attemptKey: 'payment:payment-id', createdAt: paidAt },
      { ...common, provider: 'asaas', userId: 'two', attemptKey: 'payment:payment-id', createdAt: paidAt },
    ])
    expect(payments).toHaveLength(3)
    expect(payments.find((row) => row.provider === 'asaas' && row.userId === 'one')?.paymentAt).toBe(paidAt)
  })

  it('does not treat subscription status, refunds, or mandate approvals as payments', () => {
    expect(sequenceSuccessfulPayments([
      { provider: 'stripe', userId: 'one', attemptKey: 'subscription:sub', status: 'approved', eventType: 'customer.subscription.updated', updatedAt },
      { provider: 'stripe', userId: 'one', attemptKey: 'refund:one', status: 'approved', eventType: 'refund.updated', updatedAt },
      { provider: 'woovi', userId: 'one', attemptKey: 'event:mandate', status: 'approved', eventType: 'PIX_AUTOMATIC_APPROVED', updatedAt },
    ], [{ provider: 'stripe', grantKey: 'event-1', userId: 'one', eventType: 'customer.subscription.updated', createdAt: paidAt }])).toEqual([])
    expect(sequenceSuccessfulPayments([
      { provider: 'asaas', userId: 'one', attemptKey: 'checkout:one', status: 'canceled', providerStatus: 'REFUNDED', updatedAt },
    ], [{ provider: 'asaas', grantKey: 'checkout:one', userId: 'one', createdAt: paidAt }])).toEqual([])
  })

  it('counts distinct checkouts in the funnel and excludes renewals and webhook rows', () => {
    const attempts: AdminPaymentAttempt[] = [
      { provider: 'asaas', userId: 'one', attemptKey: 'checkout:c1', checkoutId: 'c1', status: 'approved', createdAt: paidAt },
      { provider: 'asaas', userId: 'one', attemptKey: 'checkout:alias', checkoutId: 'c1', status: 'approved', createdAt: updatedAt },
      { provider: 'asaas', userId: 'one', attemptKey: 'payment:renewal', status: 'approved', createdAt: paidAt },
      { provider: 'woovi', userId: 'one', attemptKey: 'event:mandate', status: 'started', createdAt: paidAt },
      { provider: 'woovi', userId: 'one', attemptKey: 'attempt:c2', checkoutId: 'c2', status: 'started', createdAt: paidAt },
    ]
    const funnel = buildAdminBusinessMetrics([], [], adminCheckoutAttempts(attempts), [{ createdAt: paidAt }], now).memberFunnel
    expect(funnel).toMatchObject({ billingStarted: 2, approved: 1, startedToApprovedRate: 0.5 })
  })
})

describe('consistent membership metrics', () => {
  it('includes access without expiry in every current-member total and reconciles all method and history buckets', () => {
    const members = [
      { id: 'lifetime', memberStatus: 'active' as const, billingPaid: true, paidUntil: null },
      { id: 'payer', memberStatus: 'active' as const, billingPaid: true, paidUntil: '2026-09-20T12:00:00.000Z', provider: 'woovi' },
      { id: 'expired', memberStatus: 'expired' as const, billingPaid: true, paidUntil: paidAt },
      { id: 'unpaid', memberStatus: 'unpaid' as const, billingPaid: false, paidUntil: '2026-10-20T12:00:00.000Z' },
    ]
    const payments = sequenceSuccessfulPayments([{ provider: 'asaas', userId: 'payer', attemptKey: 'payment:one', status: 'approved', plan: 'card', amount: 10, currency: 'BRL', createdAt: paidAt }])
    const headline = adminAnalyticsHeadline(members, payments, now)
    const business = buildAdminBusinessMetrics(members, payments, [], [], now)
    expect(headline.activeMembers).toBe(2)
    expect(headline.activeByMethod).toEqual({ card: 1, pix: 0, store: 0, unknown: 1 })
    expect(Object.values(headline.activeByMethod).reduce((a, b) => a + b, 0)).toBe(headline.activeMembers)
    expect(business.arpu30d.activeMembers).toBe(headline.activeMembers)
    expect(business.cycleDistribution).toMatchObject({ totalMembers: 2, first: 1, unsequenced: 1 })
    expect(buildRenewalProjection(members, payments, now).reduce((sum, day) => sum + day.totalCount, 0)).toBe(1)
  })

  it('does not classify annual customers as failed renewals after only 35 days', () => {
    const payments = sequenceSuccessfulPayments([
      { provider: 'asaas', userId: 'annual', attemptKey: 'a', status: 'approved', plan: 'pix-annual', updatedAt: '2026-07-01T12:00:00.000Z' },
      { provider: 'asaas', userId: 'monthly', attemptKey: 'b', status: 'approved', plan: 'pix', updatedAt: '2026-07-01T12:00:00.000Z' },
    ])
    expect(calculateRenewalByMethod(payments, now).byMethod.pix.eligibleMembers).toBe(1)
  })

  it('does not count a renewal today as a new member today', () => {
    expect(summarizeAdminRevenue([], [
      { provider: 'asaas', userId: 'returning', paymentId: 'first', status: 'approved', updatedAt: paidAt },
      { provider: 'asaas', userId: 'returning', paymentId: 'renewal', status: 'approved', updatedAt },
    ], now).newMembersPerDay).toBe(0)
  })
})
