import { describe, expect, it, vi } from 'vitest'
import { applyAsaasPayment, asaasPaid, asaasPaymentAt, firstAsaasPayment, listAsaasPayments } from '../supabase/functions/_shared/asaasPayments'

const paid = {
  id: 'pay_august', subscription: 'sub_1', checkoutSession: 'checkout_original', customer: 'cus_1',
  status: 'CONFIRMED', billingType: 'CREDIT_CARD', value: 10, dueDate: '2026-08-22',
  dateCreated: '2026-07-14', confirmedDate: '2026-08-22', paymentDate: '2026-09-23',
}

function database(attemptPlan = 'card') {
  const upsert = vi.fn(async () => ({ error: null }))
  const query = { eq: () => query, is: () => query, order: () => query, limit: () => query, maybeSingle: async () => ({ data: { plan: attemptPlan }, error: null }) }
  const rpc = vi.fn<(name: string, args?: object) => Promise<{ data: boolean; error: null }>>(async () => ({ data: true, error: null }))
  return { db: { from: () => ({ select: () => query, update: () => query, upsert }), rpc } as never, upsert, rpc }
}

describe('Asaas payment identity and dates', () => {
  it('preserves additive access for checkout reconciliation and grants an undated approval', async () => {
    const { db, rpc } = database()
    await applyAsaasPayment(db, { ...paid, confirmedDate: undefined, paymentDate: undefined }, {
      userId: 'user_1', eventType: 'RECONCILE', initialPaymentId: 'pay_initial',
    })
    expect(rpc).toHaveBeenCalledWith('grant_asaas_payment', expect.objectContaining({ p_recovery: false, p_access_seconds: 33 * 86400 }))
  })

  it('uses distinct payment IDs for renewals that share one checkout', async () => {
    const { db, rpc, upsert } = database()
    for (const id of ['pay_june', 'pay_july', 'pay_august']) {
      await applyAsaasPayment(db, { ...paid, id }, { userId: 'user_1', initialPaymentId: 'pay_june', eventType: 'ADMIN_RECONCILE', recovery: true })
    }
    expect(rpc.mock.calls.filter((call) => call[0] === 'grant_asaas_payment').map((call) => (call as unknown[])[1])).toEqual(['pay_june', 'pay_july', 'pay_august'].map((id) => expect.objectContaining({
      p_payment_id: id, p_checkout_id: 'checkout_original', p_initial_payment_id: 'pay_june', p_recovery: true,
    })))
    expect(rpc.mock.calls.filter((call) => call[0] === 'referral_record_payment').map((call) => (call as unknown[])[1])).toEqual(['pay_june', 'pay_july', 'pay_august'].map((id) => expect.objectContaining({
      p_payment_key: id, p_amount: 10, p_currency: 'BRL',
    })))
    expect(upsert.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['pay_june', 'pay_july', 'pay_august'].map((id) => expect.objectContaining({ attempt_key: `payment:${id}` })))
  })

  it('uses card confirmation instead of merchant settlement or invoice creation', () => {
    expect(asaasPaymentAt(paid)).toBe('2026-08-22T15:00:00.000Z')
    expect(asaasPaymentAt({ clientPaymentDate: '2026-08-22', paymentDate: '2026-09-23' })).toBe('2026-08-22T15:00:00.000Z')
    expect(asaasPaymentAt({ dateCreated: '2026-08-22' })).toBeUndefined()
  })

  it('finds the initial payment across unordered future and paid invoices', () => {
    expect(firstAsaasPayment([paid, { ...paid, id: 'pay_future', dueDate: '2026-10-22', status: 'PENDING' },
      { ...paid, id: 'pay_june', dueDate: '2026-06-22' }])?.id).toBe('pay_june')
  })

  it('does not recover an unpaid, refunded, deleted, or undated payment', async () => {
    for (const status of ['PENDING', 'OVERDUE', 'REFUNDED', 'CHARGEBACK_REQUESTED']) expect(asaasPaid({ ...paid, status })).toBe(false)
    expect(asaasPaid({ ...paid, deleted: true })).toBe(false)
    const { db, rpc } = database()
    await expect(applyAsaasPayment(db, { ...paid, confirmedDate: null, paymentDate: null }, {
      userId: 'user_1', eventType: 'ADMIN_RECONCILE', recovery: true,
    })).rejects.toThrow('asaas-payment-date-missing')
    expect(rpc).not.toHaveBeenCalled()
  })

  it('keeps cancellation unchanged during recovery and propagates grant failures', async () => {
    const { db, rpc } = database()
    await applyAsaasPayment(db, paid, { userId: 'user_1', eventType: 'ADMIN_RECONCILE', recovery: true })
    expect(rpc).toHaveBeenCalledWith('grant_asaas_payment', expect.objectContaining({
      p_payment_at: '2026-08-22T15:00:00.000Z', p_access_seconds: 33 * 86400,
      p_profile_patch: expect.objectContaining({ asaas_canceled: undefined }),
    }))
    rpc.mockResolvedValueOnce({ data: false, error: null })
    await expect(applyAsaasPayment(db, paid, { userId: 'user_1', eventType: 'ADMIN_RECONCILE', recovery: true })).resolves.toBe(false)
    rpc.mockRejectedValueOnce(new Error('transient-grant-failure'))
    await expect(applyAsaasPayment(db, paid, { userId: 'user_1', eventType: 'ADMIN_RECONCILE', recovery: true })).rejects.toThrow('transient-grant-failure')
  })
})

describe('Asaas is the Brazilian card rail for Patrono', () => {
  it('grants the patron tier from the stored checkout plan', async () => {
    const { db, rpc, upsert } = database('patron-card')
    await applyAsaasPayment(db, { ...paid, value: 30 }, { userId: 'user_1', eventType: 'PAYMENT_CONFIRMED' })
    expect(rpc).toHaveBeenCalledWith('grant_asaas_payment', expect.objectContaining({
      p_tier: 'patron', p_lifetime: false, p_access_seconds: 33 * 86400,
    }))
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ plan: 'patron-card', tier: 'patron' }),
      expect.anything(),
    )
  })

  it('grants the reduced patron price on its own plan key', async () => {
    const { db, rpc } = database('patron-card-lifetime-member')
    await applyAsaasPayment(db, { ...paid, value: 20 }, { userId: 'user_1', eventType: 'PAYMENT_CONFIRMED' })
    expect(rpc).toHaveBeenCalledWith('grant_asaas_payment', expect.objectContaining({ p_tier: 'patron' }))
  })

  it('keeps granting the member tier for the existing card prices', async () => {
    for (const [plan, value] of [['card', 10], ['card-annual', 90]] as const) {
      const { db, rpc } = database(plan)
      await applyAsaasPayment(db, { ...paid, value }, { userId: 'user_1', eventType: 'PAYMENT_CONFIRMED' })
      expect(rpc).toHaveBeenCalledWith('grant_asaas_payment', expect.objectContaining({ p_tier: 'member' }))
    }
  })

  it('falls back to the amount when no attempt plan is stored', async () => {
    const { db, rpc } = database('')
    await applyAsaasPayment(db, { ...paid, value: 30 }, { userId: 'user_1', eventType: 'PAYMENT_CONFIRMED' })
    expect(rpc).toHaveBeenCalledWith('grant_asaas_payment', expect.objectContaining({ p_tier: 'patron' }))
  })
})

describe('Asaas payment pagination', () => {
  it('reads every page before identifying the first payment', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ data: [paid], hasMore: true }))
      .mockResolvedValueOnce(Response.json({ data: [{ ...paid, id: 'pay_june', dueDate: '2026-06-22' }], hasMore: false }))
    const payments = await listAsaasPayments('test-key', { subscription: 'sub_1' }, request)
    expect(payments).toHaveLength(2)
    expect(firstAsaasPayment(payments)?.id).toBe('pay_june')
    expect(new URL(request.mock.calls[1][0]).searchParams.get('offset')).toBe('100')
  })

  it('rejects a failed, incomplete, or mismatched provider response', async () => {
    for (const response of [new Response('', { status: 429 }), Response.json({ data: [], hasMore: true }),
      Response.json({ data: [{ ...paid, subscription: 'another_subscription' }], hasMore: false })]) {
      await expect(listAsaasPayments('test-key', { subscription: 'sub_1' }, vi.fn().mockResolvedValue(response))).rejects.toThrow()
    }
  })
})
