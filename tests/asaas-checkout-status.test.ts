import { describe, expect, it, vi } from 'vitest'
import { canonicalAdminPayments } from '../supabase/functions/_shared/adminPayments'
import { applyAsaasPayment } from '../supabase/functions/_shared/asaasPayments'
import { asBillingDbClient } from '../supabase/functions/_shared/billing'
import { memoryDb, MEMORY_DB_USER } from './billing-memory-db'

const checkout = {
  provider: 'asaas', user_id: MEMORY_DB_USER, attempt_key: 'checkout:chk_a', checkout_id: 'chk_a',
  status: 'started', plan: 'card', created_at: '2026-01-01T00:00:00Z', context: { source: 'fixture' },
}
const payment = { id: 'pay_a', status: 'CONFIRMED', checkoutSession: 'chk_a', billingType: 'CREDIT_CARD', value: 10 }
const options = { userId: MEMORY_DB_USER, eventType: 'PAYMENT_CONFIRMED' }

describe('Asaas checkout approval', () => {
  it('closes only the paid checkout once across repeated deliveries', async () => {
    const other = { ...checkout, attempt_key: 'checkout:chk_b', checkout_id: 'chk_b' }
    const stripe = { ...checkout, provider: 'stripe' }
    const db = memoryDb({ attempts: [checkout, other, stripe] })
    expect(await applyAsaasPayment(asBillingDbClient(db), payment, options)).toBe(true)
    const row = db.attempt('asaas', checkout.attempt_key)
    expect(row).toMatchObject({ ...checkout, status: 'approved', provider_status: 'CONFIRMED' })
    const saved = { ...row }
    const until = db.profile().paid_until
    expect(until).toBeTruthy()
    expect(await applyAsaasPayment(asBillingDbClient(db), { ...payment, status: 'RECEIVED' }, options)).toBe(false)
    expect(row).toEqual(saved)
    expect(db.profile().paid_until).toBe(until)
    expect(db.timeline).toEqual(['grant pay_a'])
    expect(db.attempt('asaas', other.attempt_key)).toEqual(other)
    expect(db.attempt('stripe', stripe.attempt_key)).toEqual(stripe)
  })

  it.each(['result', 'throw'])('keeps access on an update failure (%s) and repairs on retry', async (failure) => {
    const db = memoryDb({ attempts: [checkout] })
    const client = asBillingDbClient({ ...db, from(table: string) {
      const query = db.from(table)
      if (table === 'billing_attempts' && failure === 'throw') {
        query.update = () => { throw new Error('private detail') }
      }
      return query
    } })
    db.failing.table = 'billing_attempts'
    db.failing.op = 'update'
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await applyAsaasPayment(client, payment, options)).toBe(true)
      expect(warn).toHaveBeenCalledWith('[asaas] paid checkout attempt not closed', failure === 'throw' ? 'Error' : 'XX000')
      expect(db.profile().paid).toBe(true)
      expect(db.attempt('asaas', checkout.attempt_key)).toEqual(checkout)
      db.failing.op = undefined
      expect(await applyAsaasPayment(asBillingDbClient(db), payment, options)).toBe(false)
      expect(db.attempt('asaas', checkout.attempt_key)?.status).toBe('approved')
      expect(db.timeline).toEqual(['grant pay_a'])
    } finally {
      warn.mockRestore()
    }
  })

  it.each([{ status: 'canceled' }, { status: 'rejected' }, { user_id: 'another' }, { checkout_id: 'other' }])(
    'preserves terminal and unrelated attempts %o', async (patch) => {
      const row = { ...checkout, ...patch }
      const db = memoryDb({ attempts: [row] })
      await applyAsaasPayment(asBillingDbClient(db), payment, options)
      expect(db.attempt('asaas', checkout.attempt_key)).toEqual(row)
    },
  )

  it('requires a grant and an explicit payment session for a hosted checkout', async () => {
    const db = memoryDb({ attempts: [checkout] })
    db.failing.rpc = 'grant_asaas_payment'
    await expect(applyAsaasPayment(asBillingDbClient(db), payment, options)).rejects.toThrow('rpc failed')
    expect(db.attempt('asaas', checkout.attempt_key)).toEqual(checkout)
    db.failing.rpc = undefined
    await applyAsaasPayment(asBillingDbClient(db), { ...payment, checkoutSession: null }, { ...options, checkoutId: 'chk_a' })
    expect(db.attempt('asaas', checkout.attempt_key)).toEqual(checkout)
  })
})

it('never turns a closed checkout into revenue after a refund', async () => {
  const db = memoryDb({ attempts: [checkout] })
  await applyAsaasPayment(asBillingDbClient(db), payment, options)
  const row = db.attempt('asaas', checkout.attempt_key)!
  const alias = { provider: 'asaas', userId: MEMORY_DB_USER, checkoutId: 'chk_a', attemptKey: checkout.attempt_key,
    status: String(row.status), eventType: String(row.event_type), updatedAt: String(row.updated_at) }
  const charge = { ...alias, attemptKey: 'payment:pay_a', paymentId: 'pay_a', eventType: 'PAYMENT_CONFIRMED' }
  expect(canonicalAdminPayments([alias, charge])).toHaveLength(1)
  expect(canonicalAdminPayments([alias, { ...charge, status: 'canceled', eventType: 'PAYMENT_REFUNDED' }])).toEqual([])
})
