// A card charge Asaas generated before the member canceled can still be paid, and its event can come
// after the cancel. The payment always becomes access, and the account stays canceled: the
// subscription is paused at Asaas, whatever a payment of it says. The real asaas-cancel,
// asaas-reactivate, asaas-webhook and applyAsaasPayment run here; only the database (an in-memory
// PostgREST) and the provider HTTP are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPause from '../supabase/functions/_shared/asaasPause'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'
import * as membership from '../supabase/functions/_shared/membership'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import { memoryDb, MEMORY_DB_USER, type MemoryDb, type Row } from './billing-memory-db'
import { doubleChargeProviders } from './double-charge-providers'
import { loadEdgeFunction } from './edge-function'

const SUB = 'sub_card'
const PAID_UNTIL = '2027-03-20T15:00:00.000Z'
const ENV = {
  ASAAS_API_KEY: 'asaas-test-key',
  ASAAS_WEBHOOK_TOKEN: 'webhook-test-token',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}

let provider: ReturnType<typeof doubleChargeProviders>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse('2027-03-10T15:00:00.000Z'))
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  provider = doubleChargeProviders()
  provider.subscription(SUB, { pay_1: 'RECEIVED', pay_2: 'PENDING' })
  vi.stubGlobal('fetch', provider.fetchImpl)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const member = (profile: Row = {}) => memoryDb({
  profile: { paid: true, paid_until: PAID_UNTIL, asaas_customer_id: 'cus_1', asaas_subscription_id: SUB, asaas_canceled: false, ...profile },
})
const supabase = (db: MemoryDb) => ({ 'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db } })
const post = (body: unknown = {}, headers: Record<string, string> = {}) =>
  new Request('https://functions.example.invalid/', { method: 'POST', headers, body: JSON.stringify(body) })

const cancel = (db: MemoryDb) => loadEdgeFunction('asaas-cancel', {
  ...supabase(db),
  '../_shared/asaasPause.ts': asaasPause,
  '../_shared/memberTrial.ts': memberTrial,
}, ENV)(post())

const reactivate = (db: MemoryDb) => loadEdgeFunction('asaas-reactivate', {
  ...supabase(db),
  '../_shared/asaasPause.ts': asaasPause,
  '../_shared/billing.ts': billing,
  '../_shared/brPlans.ts': brPlans,
  '../_shared/membership.ts': membership,
  '../_shared/membershipRails.ts': membershipRails,
}, ENV)(post())

const webhook = (db: MemoryDb, body: Row) => loadEdgeFunction('asaas-webhook', {
  ...supabase(db),
  '../_shared/asaasPayments.ts': asaasPayments,
  '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
  '../_shared/billing.ts': billing,
  '../_shared/billingAudit.ts': billingAudit,
  '../_shared/brPlans.ts': brPlans,
  '../_shared/errorLabel.ts': errorLabel,
  '../_shared/membership.ts': membership,
  '../_shared/memberTrial.ts': memberTrial,
  '../_shared/referralBilling.ts': referralBilling,
  '../_shared/webhookSecret.ts': webhookSecret,
}, ENV)(post(body, { 'asaas-access-token': ENV.ASAAS_WEBHOOK_TOKEN }))

const charge = (id: string, fields: Row = {}): Row => ({
  id, subscription: SUB, customer: 'cus_1', externalReference: MEMORY_DB_USER, billingType: 'CREDIT_CARD',
  value: 10, dueDate: '2027-03-10', confirmedDate: '2027-03-10', ...fields,
})
const paid = (db: MemoryDb, event: 'PAYMENT_CONFIRMED' | 'PAYMENT_RECEIVED', payment: Row) =>
  webhook(db, { id: `evt_${event}_${payment.id}`, event, payment: { status: event.slice('PAYMENT_'.length), ...payment } })
const days = (db: MemoryDb) => Math.round((Date.parse(String(db.profile().paid_until)) - Date.parse(PAID_UNTIL)) / 86_400_000)

describe('a payment of the canceled card subscription', () => {
  it.each(['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'] as const)('gives access and leaves the account canceled (%s)', async (event) => {
    const db = member()
    expect((await cancel(db)).status).toBe(200)
    expect(db.profile().asaas_canceled).toBe(true)

    expect((await paid(db, event, charge('pay_2'))).status).toBe(200)
    expect(db.timeline).toEqual(['grant pay_2'])
    expect(days(db)).toBe(33)
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: SUB, asaas_canceled: true })
    expect(provider.asaas.subscriptions.get(SUB)?.status).toBe('INACTIVE')
  })

  it('stays canceled when the settlement of a payment granted before the cancel arrives', async () => {
    const db = member()
    await paid(db, 'PAYMENT_CONFIRMED', charge('pay_2'))
    expect(db.profile().asaas_canceled).toBe(false)
    await cancel(db)

    expect((await paid(db, 'PAYMENT_RECEIVED', charge('pay_2'))).status).toBe(200)
    expect(db.timeline).toEqual(['grant pay_2'])
    expect(days(db)).toBe(33)
    expect(db.profile().asaas_canceled).toBe(true)
  })

  it('stays canceled when the cancel is saved while the payment is being granted', async () => {
    const db = member()
    const grant = db.rpc.getMockImplementation()!
    db.rpc.mockImplementation(async (name, args) => {
      if (name === 'grant_asaas_payment') db.profile().asaas_canceled = true
      return grant(name, args)
    })
    await paid(db, 'PAYMENT_CONFIRMED', charge('pay_2'))
    expect(db.timeline).toEqual(['grant pay_2'])
    expect(db.profile().asaas_canceled).toBe(true)
  })

  it('stays canceled after a one-off payment, which starts no subscription', async () => {
    const db = member({ asaas_canceled: true })
    await paid(db, 'PAYMENT_CONFIRMED', charge('pay_once', { subscription: undefined }))
    expect(db.timeline).toEqual(['grant pay_once'])
    expect(db.profile()).toMatchObject({ asaas_subscription_id: SUB, asaas_canceled: true })
  })
})

describe('what clears the mark', () => {
  it('the first payment of a new subscription', async () => {
    const db = member()
    await cancel(db)
    provider.subscription('sub_new', { pay_new: 'CONFIRMED' })

    await paid(db, 'PAYMENT_CONFIRMED', charge('pay_new', { subscription: 'sub_new' }))
    expect(db.timeline).toEqual(['grant pay_new'])
    expect(db.profile()).toMatchObject({ asaas_subscription_id: 'sub_new', asaas_canceled: false })
  })

  it('the member resuming the card, and the next payment keeps it cleared', async () => {
    const db = member()
    await cancel(db)
    await paid(db, 'PAYMENT_CONFIRMED', charge('pay_2'))
    expect(db.profile().asaas_canceled).toBe(true)

    expect((await reactivate(db)).status).toBe(200)
    expect(db.profile().asaas_canceled).toBe(false)
    await paid(db, 'PAYMENT_CONFIRMED', charge('pay_3'))
    expect(db.timeline).toEqual(['grant pay_2', 'grant pay_3'])
    expect(db.profile().asaas_canceled).toBe(false)
  })
})

describe('a profile that cannot be read before the grant', () => {
  // A new card shown as canceled would keep charging with no cancel button, so the first payment of
  // a subscription clears the mark.
  it.each([
    ['a renewal leaves the mark', SUB, 'pay_2', true],
    ['the first payment of a subscription clears it', 'sub_new', 'pay_new', false],
  ])('still gives access: %s', async (_name, subscription, id, canceled) => {
    const db = member({ asaas_canceled: true })
    provider.subscription('sub_new', { pay_new: 'CONFIRMED' })
    db.failing.table = 'profiles'
    db.failing.op = 'select'
    expect((await paid(db, 'PAYMENT_CONFIRMED', charge(id, { subscription }))).status).toBe(200)
    expect(db.timeline).toEqual([`grant ${id}`])
    expect(days(db)).toBe(33)
    expect(db.profile()).toMatchObject({ asaas_subscription_id: subscription, asaas_canceled: canceled })
  })
})

// asaas-admin-reconcile grants a payment whose event was lost with `recovery: true`.
describe('a payment granted by the recovery', () => {
  const recovered = (db: MemoryDb, payment: Row) => asaasPayments.applyAsaasPayment(db as never, { status: 'CONFIRMED', ...payment }, {
    userId: MEMORY_DB_USER, initialPaymentId: String(payment.id), eventType: 'ADMIN_RECONCILE', recovery: true,
  })
  const bought = charge('pay_bought', { subscription: 'sub_bought' })

  /** The card trial, the switch to Pix Automático during it and the cancel of the trial. */
  async function trialSwitchedAndCanceled() {
    const db = member({ asaas_subscription_id: 'sub_trial' })
    provider.subscription('sub_trial', { pay_trial: 'PENDING' })
    provider.subscription('sub_bought', { pay_bought: 'CONFIRMED' })
    db.tables.billing_attempts.push({
      provider: 'asaas', attempt_key: 'checkout:chk_trial', user_id: MEMORY_DB_USER, subscription_id: 'sub_trial', plan: 'card', tier: 'member',
    })
    db.tables.membership_trials = [{
      id: 1, user_id: MEMORY_DB_USER, provider: 'asaas', subscription_id: 'sub_trial', canceled_at: null, converted_at: null,
    }]
    const rpc = db.rpc.getMockImplementation()!
    db.rpc.mockImplementation(async (name, args) => {
      if (name !== 'cancel_membership_trial') return rpc(name, args)
      db.profile().asaas_subscription_id = null
      return { data: { status: 'canceled', accessUntil: PAID_UNTIL }, error: null } as never
    })
    expect(await membershipRails.replaceCardSubscription(db as never, {
      userId: MEMORY_DB_USER, plan: brPlans.BR_CHECKOUT_PLANS['pix-recurring'], previous: 'sub_trial', current: 'mandate_1',
    }, { asaasApiKey: ENV.ASAAS_API_KEY })).toBe('done')
    expect((await cancel(db)).status).toBe(200)
    expect(db.profile()).toMatchObject({ asaas_subscription_id: null, asaas_canceled: true })
    return db
  }

  it('clears the mark an earlier subscription left, and the next payment keeps it cleared', async () => {
    const db = await trialSwitchedAndCanceled()
    expect(await recovered(db, bought)).toBe(true)
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_bought', asaas_canceled: false })
    expect(db.profile().renews_at).toEqual(expect.any(String))

    await paid(db, 'PAYMENT_CONFIRMED', charge('pay_next', { subscription: 'sub_bought' }))
    expect(db.timeline).toEqual(['grant pay_bought', 'grant pay_next'])
    expect(db.profile()).toMatchObject({ asaas_subscription_id: 'sub_bought', asaas_canceled: false })
  })

  it.each([
    ['of the canceled subscription', 'pay_2', SUB],
    ['of another subscription, which the recovery does not link', 'pay_bought', 'sub_bought'],
  ])('leaves the mark on a profile that names a canceled subscription: %s', async (_name, id, subscription) => {
    const db = member()
    await cancel(db)
    expect(await recovered(db, charge(id, { subscription }))).toBe(true)
    expect(db.timeline).toEqual([`grant ${id}`])
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: SUB, asaas_canceled: true })
  })

  it('leaves the mark for a one-off payment, which links no subscription', async () => {
    const db = member({ asaas_subscription_id: null, asaas_canceled: true })
    expect(await recovered(db, charge('pay_once', { subscription: undefined }))).toBe(true)
    expect(db.profile()).toMatchObject({ asaas_subscription_id: null, asaas_canceled: true })
  })

  it.each(['answers an error', 'throws'])('still gives access when the write of the mark %s', async (how) => {
    const db = member({ asaas_subscription_id: null, asaas_canceled: true, paid: false, paid_until: null })
    if (how === 'throws') {
      const from = db.from
      vi.spyOn(db, 'from').mockImplementation((table) => {
        const query = from(table)
        if (table === 'profiles') query.update = () => { throw new Error('connection lost') }
        return query
      })
    } else Object.assign(db.failing, { table: 'profiles', op: 'update' })
    expect(await recovered(db, bought)).toBe(true)
    expect(db.timeline).toEqual(['grant pay_bought'])
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_bought' })
    expect(console.error).toHaveBeenCalledWith('[asaas] canceled mark not cleared before the recovery', how === 'throws' ? 'Error' : 'XX000')
  })
})

// The payment list of the checkout failed, so the checkout itself is granted.
describe('the checkout granted without its payment', () => {
  const checkoutPaid = (db: MemoryDb, subscription: string) => {
    vi.stubGlobal('fetch', async () => Response.json({ errors: [] }, { status: 500 }))
    return webhook(db, {
      id: 'evt_checkout', event: 'CHECKOUT_PAID',
      checkout: { id: 'chk_1', status: 'PAID', subscription, customer: 'cus_1', externalReference: MEMORY_DB_USER },
    })
  }

  it.each([
    ['of the canceled subscription leaves the mark', SUB, true],
    ['of a new subscription clears it', 'sub_new', false],
  ])('%s', async (_name, subscription, canceled) => {
    const db = member({ asaas_canceled: true })
    expect((await checkoutPaid(db, subscription)).status).toBe(200)
    expect(db.timeline).toEqual(['grant checkout:chk_1'])
    expect(days(db)).toBeGreaterThan(30)
    expect(db.profile()).toMatchObject({ asaas_subscription_id: subscription, asaas_canceled: canceled })
  })
})
