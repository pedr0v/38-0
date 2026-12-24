// A member who pays on Stripe (the card rail outside Brazil) and subscribes to Patrono on a Brazilian
// rail used to pay both. Now the checkout of a Patrono plan that ends rails records the Stripe
// customer the account pays on, and the first payment of that plan ends the Stripe subscription
// (`_shared/stripeMemberRail.ts`): marked as replaced, cancelled at once, and the member clock,
// which Stripe kept open, gets its end with the days Stripe was paid for kept after the Patrono
// (`settle_replaced_stripe_clock`, 0274; its SQL runs in supabase/tests/stripe-clock-settlement.sql
// and stripe-replaced-pix-period.sql).
//
// The real entrypoints and payment code run here: asaas-checkout, woovi-checkout, asaas-webhook,
// stripe-webhook, woovi-reconcile, applyAsaasPayment and processWooviPayment. Only the database
// (tests/billing-memory-db.ts) and the provider HTTP are fakes (tests/stripe-rail-fake.ts for Stripe).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasPromoInvoice from '../supabase/functions/_shared/asaasPromoInvoice'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as cardCheckouts from '../supabase/functions/_shared/cardCheckouts'
import * as checkoutEligibility from '../supabase/functions/_shared/checkoutEligibility'
import * as discord from '../supabase/functions/_shared/discord'
import * as membership from '../supabase/functions/_shared/membership'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as patronUpgrade from '../supabase/functions/_shared/patronUpgrade'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as roomGift from '../supabase/functions/_shared/roomGift'
import * as stripeMemberRail from '../supabase/functions/_shared/stripeMemberRail'
import * as stripeCheckoutTerms from '../supabase/functions/_shared/stripeCheckoutTerms'
import * as stripeOffers from '../supabase/functions/_shared/stripeOffers'
import * as stripeRenewal from '../supabase/functions/_shared/stripeRenewal'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import * as wooviCron from '../supabase/functions/_shared/wooviCron'
import { MEMORY_DB_USER as userId, memoryDb, type MemoryDb, type Row } from './billing-memory-db'
import { doubleChargeProviders } from './double-charge-providers'
import { loadEdgeFunction } from './edge-function'
import { fakeStripe, STRIPE_REFUSAL } from './stripe-rail-fake'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

const { applyAsaasPayment } = asaasPayments
const { BR_CHECKOUT_PLANS, brAccessPeriodMs, brPlanEndsStripeRail } = brPlans
const {
  MANDATE_REPLACED_EVENT, mandateReplacementKey, RAIL_RETRY_LIMIT, RAIL_STEP_CLOSED, RAIL_STEP_DONE, RAIL_STEP_FAILED, RAIL_STEP_GAVE_UP, railRetryDueAt,
} = membershipRails
const { replaceStripeRail, retryStripeRails, stripeRailKey, STRIPE_REPLACED_EVENT } = stripeMemberRail
const { processWooviPayment } = wooviBilling

const env: Record<string, string> = {
  ASAAS_API_KEY: 'asaas-test-key',
  ASAAS_WEBHOOK_TOKEN: 'webhook-test-token',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
  WOOVI_CRON_SECRET: 'cron-test-secret',
  WOOVI_RECURRING_ENABLED: '1',
  STRIPE_SECRET_KEY: 'stripe-test-key',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}
// The shared rail helpers read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => env[name] } }

const otherUser = '00000000-0000-4000-8000-000000021402'
const DAY_MS = 86_400_000
const MINUTE = 60_000
const T0 = Date.parse('2026-11-20T15:00:00.000Z')
/** Stripe charged the member 10 days ago: 20 days of the month are left. */
const PERIOD_END = T0 + 20 * DAY_MS
const CUSTOMER = 'cus_member'
const at = (ms: number) => new Date(ms).toISOString()
const planOf = (key: string) => BR_CHECKOUT_PLANS[key as keyof typeof BR_CHECKOUT_PLANS]

/** A member who pays on Stripe: `paid` with no `paid_until`, kept so by the subscription. */
const stripeMember = (fields: Row = {}): Row => ({
  paid: true, paid_until: null, patron_until: null, renews_at: at(PERIOD_END), stripe_customer_id: CUSTOMER, stripe_canceled: false, ...fields,
})

/** Asaas and Woovi of the double-charge tests, with Stripe in front and every call on the database timeline. */
function providers(db: MemoryDb) {
  const provider = doubleChargeProviders((call) => db.timeline.push(call))
  const stripe = fakeStripe(env.STRIPE_SECRET_KEY)
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    if (new URL(request.url).origin !== 'https://api.stripe.com') return provider.fetchImpl(request)
    db.timeline.push(`${request.method} ${new URL(request.url).pathname}`)
    return (await stripe.handle(request))!
  }) as typeof fetch
  const deps = {
    asaasApiKey: env.ASAAS_API_KEY, wooviAppId: env.WOOVI_APP_ID, wooviApiUrl: env.WOOVI_API_URL, stripeApiKey: env.STRIPE_SECRET_KEY, fetchImpl,
  }
  /** The member subscription of the account at Stripe. */
  const memberSubscription = (id = 'sub_stripe', fields: Parameters<typeof stripe.subscription>[3] = {}) =>
    stripe.subscription(id, CUSTOMER, PERIOD_END, { ...fields, metadata: { user_id: userId, tier: 'member', ...fields.metadata } })
  return { ...provider, stripe, fetchImpl, deps, memberSubscription }
}

function quiet() {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
}

/** Every line the step logged, as one text per call. */
const logged = (level: 'log' | 'warn' | 'error') =>
  vi.mocked(console[level]).mock.calls.map((call) => call.map(String).join(' ')).filter((line) => line.includes('[stripe-member-rail]'))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const step = (db: MemoryDb, current: string) => db.attempt('stripe', stripeRailKey(CUSTOMER, current))
const stripeWrites = (calls: string[]) => calls.filter((call) => !call.startsWith('GET'))

// ─── 1. The rule ───

describe('which plans end the Stripe subscription of the account', () => {
  it('ends it for a Patrono plan that ends the Brazilian rails, and for no other plan', () => {
    const ending = Object.values(BR_CHECKOUT_PLANS).filter(brPlanEndsStripeRail).map((plan) => plan.key).sort()
    expect(ending).toEqual([
      // A year, or for good: the plans that replace the rails.
      'black-2026-patron-annual-card', 'black-2026-patron-annual-pix', 'black-2026-patron-upgrade-card',
      'lifetime-patron', 'patron-card-annual', 'patron-pix-annual',
      // The ones that bill again by themselves: the card subscription and Pix Automático.
      'patron-card', 'patron-card-lifetime-member', 'patron-pix-recurring', 'patron-pix-recurring-lifetime-member',
    ].sort())
    for (const plan of Object.values(BR_CHECKOUT_PLANS)) {
      if (!brPlanEndsStripeRail(plan)) continue
      expect(plan.tier, plan.key).toBe('patron')
      expect(plan.gift, plan.key).toBe(false)
    }
    // 30 days by one Pix change no rail, here as on the Brazilian rails; a gift pays for someone else.
    for (const key of ['patron-pix', 'patron-pix-lifetime-member', 'patron-upgrade-pix', 'black-2026-patron-upgrade-pix', 'gift-patron-pix']) {
      expect(brPlanEndsStripeRail(planOf(key)), key).toBe(false)
    }
    // A member plan adds nothing to the open clock of a Stripe member, so it must not end what keeps it open.
    for (const key of ['card', 'card-annual', 'pix-recurring', 'pix', 'lifetime-member', 'black-2026-member-annual-card', 'black-2026-member-annual-pix']) {
      expect(brPlanEndsStripeRail(planOf(key)), key).toBe(false)
    }
  })
})

// ─── 2. The checkouts record the Stripe customer ───

function checkoutHandler(db: MemoryDb) {
  return loadEdgeFunction('asaas-checkout', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasPromoInvoice.ts': asaasPromoInvoice,
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/cardCheckouts.ts': cardCheckouts,
    '../_shared/checkoutEligibility.ts': checkoutEligibility,
    '../_shared/membership.ts': membership,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
  }, env)
}

const openCardCheckout = (db: MemoryDb, plan: string, extra: Row = {}) => checkoutHandler(db)(new Request('https://example.invalid/asaas-checkout', {
  method: 'POST', body: JSON.stringify({ plan, origin: 'https://38zero.com.br', ...extra }),
}))

function pixCheckoutHandler(db: MemoryDb) {
  return loadEdgeFunction('woovi-checkout', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
    '../_shared/roomGift.ts': roomGift,
    '../_shared/woovi.ts': woovi,
  }, env)
}

const pixAttempt = '00000000-0000-4000-8000-0000000000a1'
const pixCorrelation = `${userId}:${pixAttempt}`
const claimKey = `attempt:${pixCorrelation}`
const payer = {
  name: 'Ana Lima', taxID: '123.456.789-09', phone: '11999990000',
  address: { zipcode: '01310-100', street: 'Avenida Paulista', number: '1000', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' },
}
const openPixCheckout = (db: MemoryDb, plan: string, extra: Row = {}) =>
  pixCheckoutHandler(db)(new Request('https://example.invalid/woovi-checkout', {
    method: 'POST', body: JSON.stringify({ plan, attemptId: pixAttempt, customer: payer, ...extra }),
  }))

describe('asaas-checkout records the Stripe customer the account pays on', () => {
  it('names it on the attempt of a Patrono card plan, next to the other rails, and asks Stripe nothing', async () => {
    quiet()
    // The second plan is the Patrono of an account that holds the lifetime membership.
    for (const [plan, clock] of [['patron-card', null], ['patron-card-lifetime-member', brPlans.LIFETIME_UNTIL]] as const) {
      const db = memoryDb({ profile: stripeMember({ paid_until: clock, asaas_subscription_id: 'sub_old', woovi_subscription_id: 'mandate_old', woovi_canceled: false }) })
      const provider = providers(db)
      provider.memberSubscription()
      vi.stubGlobal('fetch', provider.fetchImpl)
      const response = await openCardCheckout(db, plan)
      expect(response.status, plan).toBe(200)
      expect(db.attempt('asaas', 'checkout:chk_1'), plan).toMatchObject({
        plan, status: 'started', context: { replaces: { asaas: 'sub_old', woovi: 'mandate_old', stripe: CUSTOMER } },
      })
      // Opening the checkout changes nothing at Stripe: only a paid plan does.
      expect(provider.stripe.calls, plan).toEqual([])
      expect(provider.stripe.subscriptions.get('sub_stripe'), plan).toMatchObject({ status: 'active', metadata: { user_id: userId } })
    }
  })

  it('names only the Stripe customer for a member who pays on no Brazilian rail', async () => {
    quiet()
    const db = memoryDb({ profile: stripeMember() })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    expect((await openCardCheckout(db, 'patron-card')).status).toBe(200)
    expect(db.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { stripe: CUSTOMER } })
  })

  it('names no Stripe customer for a member plan, nor for an account that has none', async () => {
    quiet()
    for (const plan of ['card', 'card-annual']) {
      const db = memoryDb({ profile: stripeMember({ paid: false }) })
      vi.stubGlobal('fetch', providers(db).fetchImpl)
      expect((await openCardCheckout(db, plan)).status, plan).toBe(200)
      expect(db.attempt('asaas', 'checkout:chk_1')?.context, plan).toBeUndefined()
    }
    const noStripe = memoryDb({ profile: { asaas_subscription_id: 'sub_old' } })
    vi.stubGlobal('fetch', providers(noStripe).fetchImpl)
    expect((await openCardCheckout(noStripe, 'patron-card')).status).toBe(200)
    expect(noStripe.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { asaas: 'sub_old' } })
  })

  it('never reads the customer from the request, and keeps the sale when the profile cannot be read for it', async () => {
    quiet()
    const db = memoryDb({ profile: stripeMember() })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    const forged = await openCardCheckout(db, 'patron-card', { replaces: { stripe: 'cus_of_someone_else' }, stripe: 'cus_of_someone_else' })
    expect(forged.status).toBe(200)
    expect(db.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { stripe: CUSTOMER } })

    const unread = memoryDb({ profile: stripeMember() })
    vi.stubGlobal('fetch', providers(unread).fetchImpl)
    Object.assign(unread.failing, { table: 'profiles', op: 'select' })
    expect((await openCardCheckout(unread, 'patron-card')).status).toBe(200)
    expect(unread.attempt('asaas', 'checkout:chk_1')).toMatchObject({ plan: 'patron-card', status: 'started' })
    expect(unread.attempt('asaas', 'checkout:chk_1')?.context).toBeUndefined()
  })
})

describe('woovi-checkout records the Stripe customer the account pays on', () => {
  it('names it on the attempt of a Patrono Pix Automático plan, next to the card subscription when there is one', async () => {
    quiet()
    for (const [plan, held, replaces] of [
      ['patron-pix-recurring', {}, { stripe: CUSTOMER }],
      ['patron-pix-recurring', { asaas_subscription_id: 'sub_card' }, { asaas: 'sub_card', stripe: CUSTOMER }],
      ['patron-pix-recurring-lifetime-member', {}, { stripe: CUSTOMER }],
    ] as const) {
      const db = memoryDb({ profile: stripeMember(held) })
      const provider = providers(db)
      provider.memberSubscription()
      vi.stubGlobal('fetch', provider.fetchImpl)
      const response = await openPixCheckout(db, plan)
      expect(response.status, plan).toBe(200)
      expect(db.attempt('woovi', claimKey), plan).toMatchObject({ plan, status: 'started', subscription_id: 'mandate_1' })
      expect(db.attempt('woovi', claimKey)?.context, plan).toEqual({ replaces })
      expect(provider.stripe.calls, plan).toEqual([])
    }
  })

  it('names it on the one charge of the lifetime Patrono, next to the rails the claim recorded', async () => {
    quiet()
    const db = memoryDb({ profile: stripeMember() })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    // The claim (SQL) writes the Brazilian rails of a plan that replaces them. The fake claim writes
    // none, so the row gets what SQL would have put there before the function reads it.
    db.rpc.mockImplementationOnce(async (_name: string, args: Row = {}) => {
      db.attempts().push({
        provider: 'woovi', attempt_key: args.p_attempt_key, user_id: userId, checkout_id: args.p_correlation_id, plan: 'lifetime-patron',
        tier: 'patron', lifetime: true, amount: args.p_amount, status: 'started', provider_status: 'CREATING',
        context: { replaces: { asaas: 'sub_card' }, room: 'ROOM1' }, created_at: at(T0), updated_at: at(T0),
      })
      return { data: { claimed: true, amount: args.p_amount }, error: null }
    })
    expect((await openPixCheckout(db, 'lifetime-patron')).status).toBe(200)
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { asaas: 'sub_card', stripe: CUSTOMER }, room: 'ROOM1' })

    // The same attempt again, after the account stopped naming a Stripe customer: only that key
    // goes. No other rule of this checkout rewrites the context of a plan paid once.
    db.profile().stripe_customer_id = null
    await openPixCheckout(db, 'lifetime-patron')
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { asaas: 'sub_card' }, room: 'ROOM1' })
  })

  it('writes nothing for a plan that ends no Stripe subscription, nor for an account with no Stripe customer', async () => {
    quiet()
    // 30 days of Patrono by one Pix, a member mandate, a gift: the context stays as each rule left it.
    for (const [plan, context] of [['patron-pix', undefined], ['pix-recurring', { replaces: null }], ['pix', undefined]] as const) {
      const db = memoryDb({ profile: stripeMember({ paid: false }) })
      vi.stubGlobal('fetch', providers(db).fetchImpl)
      expect((await openPixCheckout(db, plan)).status, plan).toBe(200)
      expect(db.attempt('woovi', claimKey)?.context, plan).toEqual(context)
    }
    const noStripe = memoryDb()
    vi.stubGlobal('fetch', providers(noStripe).fetchImpl)
    expect((await openPixCheckout(noStripe, 'patron-pix-recurring')).status).toBe(200)
    expect(noStripe.attempt('woovi', claimKey)?.context).toEqual({ replaces: null })
  })

  it('follows the account while the attempt is unpaid, and never changes what a paid one replaced', async () => {
    quiet()
    const db = memoryDb({ profile: stripeMember() })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    expect((await openPixCheckout(db, 'patron-pix-recurring')).status).toBe(200)
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { stripe: CUSTOMER } })

    // The same attempt again, after the account stopped naming a Stripe customer: the key goes.
    db.profile().stripe_customer_id = null
    await openPixCheckout(db, 'patron-pix-recurring')
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: null })

    // Once paid, a later request of the attempt (a replay, a reopened tab) rewrites nothing.
    db.profile().stripe_customer_id = CUSTOMER
    await openPixCheckout(db, 'patron-pix-recurring')
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { stripe: CUSTOMER } })
    Object.assign(db.attempt('woovi', claimKey)!, { status: 'approved' })
    db.profile().stripe_customer_id = 'cus_newer'
    await openPixCheckout(db, 'patron-pix-recurring')
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { stripe: CUSTOMER } })
  })

  it('never reads the customer from the request', async () => {
    quiet()
    const db = memoryDb({ profile: stripeMember() })
    vi.stubGlobal('fetch', providers(db).fetchImpl)
    await openPixCheckout(db, 'patron-pix-recurring', { replaces: { stripe: 'cus_of_someone_else' }, context: { replaces: { stripe: 'cus_of_someone_else' } } })
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { stripe: CUSTOMER } })
  })
})

// ─── 3. The first payment of the Patrono ends the Stripe subscription ───

/** What Asaas sends in `payment` once a card charge is confirmed. */
function cardPayment(id: string, subscription: string, checkoutSession: string, value: number): Row {
  const today = new Date().toISOString().slice(0, 10)
  return {
    id, value, subscription, checkoutSession, customer: 'cus_asaas', status: 'CONFIRMED', billingType: 'CREDIT_CARD', dueDate: today, confirmedDate: today,
  }
}

/** The checkout attempt as asaas-checkout leaves it, naming the Stripe customer the account paid on. */
function cardCheckoutRow(plan: string, replaces: Row | null = { stripe: CUSTOMER }, checkoutId = 'chk_patron'): Row {
  return {
    provider: 'asaas', attempt_key: `checkout:${checkoutId}`, user_id: userId, checkout_id: checkoutId, plan, status: 'started',
    created_at: at(T0 - 5 * MINUTE), updated_at: at(T0 - 5 * MINUTE), ...(replaces ? { context: { replaces } } : {}),
  }
}

/** A Stripe member whose Patrono card checkout is open, and the payment of its first charge. */
function patronByCard(options: { plan?: string; replaces?: Row | null; profile?: Row } = {}) {
  const plan = planOf(options.plan ?? 'patron-card')
  const db = memoryDb({ profile: stripeMember(options.profile), attempts: [cardCheckoutRow(plan.key, options.replaces)] })
  const provider = providers(db)
  const pay = (paymentId = 'pay_patron_1', initial = 'pay_patron_1', eventType = 'PAYMENT_CONFIRMED') =>
    applyAsaasPayment(db as never, cardPayment(paymentId, 'sub_patron', 'chk_patron', plan.amount), {
      userId, initialPaymentId: initial, eventType, railDeps: provider.deps,
    })
  return { db, provider, pay, plan }
}

describe('the first payment of a Patrono card subscription ends the Stripe subscription of the member', () => {
  it('marks it as replaced and cancels it at once, after the grant, and gives the member clock its end', async () => {
    quiet()
    const { db, provider, pay, plan } = patronByCard()
    provider.memberSubscription()

    await expect(pay()).resolves.toBe(true)

    // The grant first: nothing is asked of Stripe before the Patrono is on the profile.
    const granted = db.timeline.indexOf('grant pay_patron_1')
    expect(granted).toBeGreaterThanOrEqual(0)
    expect(db.timeline.findIndex((entry) => entry.includes('/v1/'))).toBeGreaterThan(granted)
    expect(provider.stripe.calls).toEqual(['GET /v1/subscriptions', 'POST /v1/subscriptions/sub_stripe', 'DELETE /v1/subscriptions/sub_stripe'])
    // Cancelled now, with the mark stripe-webhook reads, and the period Stripe charged still on it.
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({
      status: 'canceled', current_period_end: PERIOD_END / 1000, metadata: { user_id: userId, tier: 'member', replaced_by: 'sub_patron' },
    })

    // The Patrono clock is what the payment bought. The member clock, open until now, ends after it
    // by the 20 days Stripe had been paid for: no day paid is lost and no money goes back.
    const patronUntil = T0 + brAccessPeriodMs(plan)
    expect(db.profile()).toMatchObject({
      paid: true, patron_until: at(patronUntil), paid_until: at(patronUntil + 20 * DAY_MS), stripe_canceled: true,
      stripe_customer_id: CUSTOMER, asaas_subscription_id: 'sub_patron',
    })
    expect(step(db, 'sub_patron')).toMatchObject({
      provider: 'stripe', user_id: userId, status: 'ignored', provider_status: RAIL_STEP_DONE, event_type: STRIPE_REPLACED_EVENT, error: null,
      context: { removed: CUSTOMER, replacedBy: 'sub_patron', plan: 'patron-card', ended: ['sub_stripe'], paidUntil: at(patronUntil + 20 * DAY_MS) },
    })
    // The row is no payment of any subscription: it names none in the columns billing reads a plan from.
    expect(step(db, 'sub_patron')).not.toHaveProperty('subscription_id')
    expect(step(db, 'sub_patron')).not.toHaveProperty('plan')
    expect(logged('log').find((line) => line.includes('done'))).toContain('"ended":["sub_stripe"]')
  })

  it('keeps the Pix month paid before it as well', async () => {
    quiet()
    const { db, provider, pay, plan } = patronByCard()
    provider.memberSubscription()
    await db.rpc('grant_billing_entitlement', {
      p_provider: 'woovi', p_grant_key: 'pix_month', p_event_id: 'pix_month', p_event_type: 'OPENPIX:CHARGE_COMPLETED', p_user_id: userId,
      p_access_seconds: 33 * DAY_MS / 1000, p_renews_at: at(T0 + 30 * DAY_MS), p_profile_patch: { woovi_charge_id: 'pix_month' },
      p_tier: 'member', p_lifetime: false,
    })
    expect(db.profile().paid_until).toBeNull()

    await expect(pay()).resolves.toBe(true)
    const patronUntil = T0 + brAccessPeriodMs(plan)
    expect(db.profile()).toMatchObject({ patron_until: at(patronUntil), paid_until: at(patronUntil + 53 * DAY_MS), stripe_canceled: true })
  })

  it('runs once: a later event of the same payment and every renewal ask Stripe nothing', async () => {
    quiet()
    const { db, provider, pay } = patronByCard()
    provider.memberSubscription()
    await pay()
    const calls = provider.stripe.calls.length
    const profile = { ...db.profile() }

    // Asaas confirms a card payment and receives it some 30 days later: the same first payment again.
    vi.setSystemTime(T0 + 30 * DAY_MS)
    await pay('pay_patron_1', 'pay_patron_1', 'PAYMENT_RECEIVED')
    expect(provider.stripe.calls.length).toBe(calls)
    expect(db.profile()).toEqual(profile)

    // The member came back to Stripe since. The renewal of the Patrono, and a replay, leave it alone.
    provider.stripe.subscription('sub_stripe_later', CUSTOMER, T0 + 60 * DAY_MS, { metadata: { user_id: userId, tier: 'member' } })
    await pay('pay_patron_2', 'pay_patron_1')
    await pay('pay_patron_1', 'pay_patron_1', 'PAYMENT_RECEIVED')
    expect(provider.stripe.calls.length).toBe(calls)
    expect(provider.stripe.subscriptions.get('sub_stripe_later')).toMatchObject({ status: 'active' })
  })

  it('never runs on a renewal, even before the first payment was ever seen', async () => {
    quiet()
    const { db, provider, pay } = patronByCard()
    provider.memberSubscription()
    await pay('pay_patron_2', 'pay_patron_1')
    expect(provider.stripe.calls).toEqual([])
    expect(step(db, 'sub_patron')).toBeUndefined()
    expect(db.profile().paid_until).toBeNull()
  })

  it('ends nothing when the checkout named no Stripe customer (opened before this shipped, or no Stripe customer)', async () => {
    quiet()
    const { db, provider, pay } = patronByCard({ replaces: null })
    provider.memberSubscription()
    await expect(pay()).resolves.toBe(true)
    expect(provider.stripe.calls).toEqual([])
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'active' })
    expect(db.attempts().filter((row) => row.provider === 'stripe')).toEqual([])
  })

  it('ends nothing for a member plan, even on an attempt that names a Stripe customer', async () => {
    quiet()
    for (const plan of ['card', 'card-annual']) {
      const { db, provider, pay } = patronByCard({ plan })
      provider.memberSubscription()
      await expect(pay()).resolves.toBe(true)
      expect(provider.stripe.calls, plan).toEqual([])
      // The member clock stays open, as the grant left it: the Stripe subscription still carries it.
      expect(db.profile(), plan).toMatchObject({ paid: true, paid_until: null })
    }
  })

  it('does the same for the Patrono plans that replace the rails, next to the Brazilian rails they stop', async () => {
    quiet()
    const { db, provider, pay, plan } = patronByCard({
      plan: 'patron-card-annual', replaces: { woovi: 'mandate_member', stripe: CUSTOMER },
      profile: { woovi_subscription_id: 'mandate_member', woovi_canceled: false },
    })
    db.attempts().push({
      provider: 'woovi', attempt_key: 'payment:inst_member_1', user_id: userId, payment_id: 'inst_member_1', subscription_id: 'mandate_member',
      plan: 'pix-recurring', tier: 'member', status: 'approved', created_at: at(T0 - 40 * DAY_MS), updated_at: at(T0 - 40 * DAY_MS),
    })
    provider.subscription('sub_patron', { pay_patron_1: 'CONFIRMED' }, { value: plan.amount })
    provider.memberSubscription()
    await expect(pay()).resolves.toBe(true)
    expect(provider.mandates.get('mandate_member')).toBe('CANCELED')
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'sub_patron' } })
    expect(step(db, 'sub_patron')).toMatchObject({ provider_status: RAIL_STEP_DONE, context: { plan: 'patron-card-annual' } })
  })
})

// The Pix side: the first installment of a mandate, and the one charge of a plan paid once.
const correlation = `${userId}:00000000-0000-4000-8000-0000000000d1`

/** What Woovi sends once an installment of a mandate is paid. */
function installmentPaid(mandate: string, cents: number, number = 1): Row {
  const now = new Date().toISOString()
  return {
    event: 'PIX_AUTOMATIC_COBR_COMPLETED', status: 'COMPLETED', correlationID: correlation, globalID: `inst_${mandate}_${number}`,
    paymentSubscriptionGlobalID: mandate, value: cents, installmentNumber: number, createdAt: now, dateGenerateCharge: now,
    cobr: { status: 'COMPLETED', value: cents },
  }
}

/** What Woovi sends once a one-off charge is paid. */
const chargePaid = (cents: number, globalID = 'charge_once'): Row => ({
  event: 'OPENPIX:CHARGE_COMPLETED',
  charge: { status: 'COMPLETED', value: cents, correlationID: correlation, globalID, paidAt: new Date().toISOString() },
})

/** A Stripe member with the Pix attempt of a plan, as woovi-checkout left it. */
function patronByPix(planKey: string, replaces: Row | null = { stripe: CUSTOMER }, profile: Row = {}) {
  const plan = planOf(planKey)
  const db = memoryDb({
    profile: stripeMember(profile),
    attempts: [{
      provider: 'woovi', attempt_key: `attempt:${correlation}`, user_id: userId, email: 'member@example.invalid', checkout_id: correlation,
      plan: plan.key, tier: plan.tier, lifetime: plan.lifetime, amount: plan.amount, status: 'started',
      ...(plan.recurring ? { subscription_id: 'mandate_patron' } : {}), ...(replaces ? { context: { replaces } } : {}),
    }],
  })
  const provider = providers(db)
  const pay = (number = 1) => processWooviPayment(
    db as never, plan.recurring ? installmentPaid('mandate_patron', plan.amount * 100, number) : chargePaid(plan.amount * 100), { railDeps: provider.deps },
  )
  return { db, provider, pay, plan }
}

describe('a Patrono paid by Pix ends the Stripe subscription of the member', () => {
  it('on the first installment of a Pix Automático mandate, after the grant, with the days Stripe was paid for kept', async () => {
    quiet()
    const { db, provider, pay } = patronByPix('patron-pix-recurring')
    provider.memberSubscription()
    await pay()

    const granted = db.timeline.findIndex((entry) => entry.startsWith('grant '))
    expect(granted).toBeGreaterThanOrEqual(0)
    expect(db.timeline.findIndex((entry) => entry.includes('/v1/'))).toBeGreaterThan(granted)
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'mandate_patron' } })
    const patronUntil = Date.parse(String(db.profile().patron_until))
    expect(patronUntil).toBeGreaterThan(T0 + 28 * DAY_MS)
    expect(db.profile()).toMatchObject({ paid: true, paid_until: at(patronUntil + 20 * DAY_MS), stripe_canceled: true })
    expect(step(db, 'mandate_patron')).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_DONE, context: { removed: CUSTOMER, replacedBy: 'mandate_patron', plan: 'patron-pix-recurring' },
    })
  })

  it('never on a later installment, even one that arrives before the first, and never twice', async () => {
    quiet()
    const { db, provider, pay } = patronByPix('patron-pix-recurring')
    provider.memberSubscription()
    await pay(2)
    expect(provider.stripe.calls).toEqual([])
    expect(db.profile().paid_until).toBeNull()

    await pay(1)
    const calls = provider.stripe.calls.length
    expect(stripeWrites(provider.stripe.calls)).toEqual(['POST /v1/subscriptions/sub_stripe', 'DELETE /v1/subscriptions/sub_stripe'])
    // woovi-reconcile reads every paid installment of a living mandate again, every few hours.
    provider.stripe.subscription('sub_stripe_later', CUSTOMER, T0 + 60 * DAY_MS, { metadata: { user_id: userId, tier: 'member' } })
    await pay(1)
    await pay(3)
    expect(provider.stripe.calls.length).toBe(calls)
    expect(provider.stripe.subscriptions.get('sub_stripe_later')).toMatchObject({ status: 'active' })
  })

  it('on the one charge of the lifetime Patrono, whose clocks are already for good', async () => {
    quiet()
    const { db, provider, pay } = patronByPix('lifetime-patron')
    provider.memberSubscription()
    await pay()
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'charge_once' } })
    expect(db.profile()).toMatchObject({ paid: true, paid_until: brPlans.LIFETIME_UNTIL, patron_until: brPlans.LIFETIME_UNTIL, stripe_canceled: true })
    expect(step(db, 'charge_once')).toMatchObject({ provider_status: RAIL_STEP_DONE, context: { plan: 'lifetime-patron' } })
  })

  it('leaves the Stripe subscription charging for 30 days of Patrono by one Pix, as the Patrono card says', async () => {
    quiet()
    // Even on an attempt that names a customer (it cannot: woovi-checkout names none for this plan).
    const { db, provider, pay } = patronByPix('patron-pix')
    provider.memberSubscription()
    await pay()
    expect(provider.stripe.calls).toEqual([])
    expect(db.profile()).toMatchObject({ paid: true, paid_until: null })
    expect(db.attempts().filter((row) => row.provider === 'stripe')).toEqual([])
  })

  it('ends nothing when the attempt named no Stripe customer', async () => {
    quiet()
    const { provider, pay } = patronByPix('patron-pix-recurring', null)
    provider.memberSubscription()
    await pay()
    expect(provider.stripe.calls).toEqual([])
  })
})

// ─── 4. What ends, what is left alone, and the member clock ───

/** The step by itself, on a Stripe member who just paid a Patrono month by card. */
function paidPatron(profile: Row = {}, attempts: Row[] = []) {
  const db = memoryDb({ profile: stripeMember({ patron_until: at(T0 + 33 * DAY_MS), ...profile }), attempts })
  const provider = providers(db)
  const input = { userId, plan: planOf('patron-card'), previous: CUSTOMER, current: 'sub_patron' }
  const run = (retried?: { retries: number }, deps: Row = {}) =>
    replaceStripeRail(db as never, input, { ...provider.deps, ...deps }, retried)
  return { db, provider, run, input }
}

describe('which Stripe subscriptions end, and what the member keeps', () => {
  it('ends every subscription of the customer that is not over, also one already set to end with its period', async () => {
    quiet()
    const { db, provider, run } = paidPatron()
    provider.memberSubscription('sub_a')
    // The member had asked for the cancel in the portal: its end would still write `paid = false`.
    provider.memberSubscription('sub_ending', { cancel_at_period_end: true, current_period_end: (T0 + 5 * DAY_MS) / 1000 })
    provider.memberSubscription('sub_over', { status: 'canceled' })
    provider.memberSubscription('sub_expired', { status: 'incomplete_expired' })
    await expect(run()).resolves.toBe('done')
    expect(stripeWrites(provider.stripe.calls)).toEqual([
      'POST /v1/subscriptions/sub_a', 'DELETE /v1/subscriptions/sub_a', 'POST /v1/subscriptions/sub_ending', 'DELETE /v1/subscriptions/sub_ending',
    ])
    // One that was over before is not marked: it is not this step's.
    expect(provider.stripe.subscriptions.get('sub_over')?.metadata).not.toHaveProperty('replaced_by')
    // The days kept are the ones of the subscription paid for longest.
    expect(db.profile().paid_until).toBe(at(T0 + 53 * DAY_MS))
    expect(step(db, 'sub_patron')?.context).toMatchObject({ ended: ['sub_a', 'sub_ending'] })
  })

  it('never touches a subscription of another account, nor one of another customer', async () => {
    quiet()
    const { db, provider, run } = paidPatron()
    provider.stripe.subscription('sub_of_other_account', CUSTOMER, PERIOD_END, { metadata: { user_id: otherUser, tier: 'member' } })
    provider.stripe.subscription('sub_unstamped', CUSTOMER, PERIOD_END)
    provider.stripe.subscription('sub_other_customer', 'cus_other', PERIOD_END, { metadata: { user_id: userId, tier: 'member' } })
    await expect(run()).resolves.toBe('closed')
    expect(stripeWrites(provider.stripe.calls)).toEqual([])
    for (const id of ['sub_of_other_account', 'sub_unstamped', 'sub_other_customer']) {
      expect(provider.stripe.subscriptions.get(id), id).toMatchObject({ status: 'active' })
    }
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'stripe-no-subscription' })
    expect(logged('error').some((line) => line.includes('belongs to another account'))).toBe(true)
    // Nothing ended, so the clock is left as it was: the subscription that keeps it open still runs.
    expect(db.profile()).toMatchObject({ paid: true, paid_until: null, stripe_canceled: false })
  })

  it('trusts the customer on each subscription, not the filter of the list', async () => {
    quiet()
    const { provider, run } = paidPatron()
    // A subscription stamped with this account under a customer the account does not name.
    provider.stripe.subscription('sub_other_customer', 'cus_other', PERIOD_END, { metadata: { user_id: userId, tier: 'member' } })
    provider.stripe.refuse.customerFilter = true
    await expect(run()).resolves.toBe('closed')
    expect(stripeWrites(provider.stripe.calls)).toEqual([])
    expect(provider.stripe.subscriptions.get('sub_other_customer')).toMatchObject({ status: 'active' })
  })

  it('closes with nothing to end for an account that paid on Stripe once and no longer does', async () => {
    quiet()
    const { db, provider, run } = paidPatron({ paid_until: at(T0 + 33 * DAY_MS) })
    provider.memberSubscription('sub_long_gone', { status: 'canceled' })
    await expect(run()).resolves.toBe('closed')
    expect(provider.stripe.calls).toEqual(['GET /v1/subscriptions'])
    expect(step(db, 'sub_patron')).toMatchObject({ provider_status: RAIL_STEP_CLOSED, error: 'stripe-no-subscription' })
    // And the next event of the payment asks Stripe nothing.
    await expect(run()).resolves.toBe('closed')
    expect(provider.stripe.calls).toEqual(['GET /v1/subscriptions'])
  })

  it.each([
    ['a member subscription Stripe was paid for', { status: 'active' }, 20],
    ['a member subscription in its trial', { status: 'trialing' }, 20],
    ['a member subscription Stripe could not charge', { status: 'past_due', latest_invoice: { id: 'in_due', status: 'open' } }, 0],
    ['a member subscription whose payment never completed', { status: 'incomplete', latest_invoice: { id: 'in_first', status: 'open' } }, 0],
    // Stripe moves the period about an hour before it charges: still active, and the new period is not paid.
    ['a member subscription whose new period is not charged yet', { status: 'active', latest_invoice: { id: 'in_next', status: 'draft' } }, 0],
    ['a member subscription whose renewal was declined and is still being tried', { status: 'active', latest_invoice: { id: 'in_next', status: 'open' } }, 0],
    // No invoice on the answer: the status decides, and a paid period is never lost for it.
    ['a member subscription Stripe sent no invoice of', { status: 'active', latest_invoice: null }, 20],
    ['a subscription with no invoice that Stripe could not charge', { status: 'past_due', latest_invoice: null }, 0],
    // Its period is on the Patrono clock already, and the new payment was added after it.
    ['a Patrono subscription', { status: 'active', metadata: { tier: 'patron' } }, 0],
  ] as const)('keeps the days Stripe was paid for and did not deliver: %s', async (_what, fields, days) => {
    quiet()
    const { db, provider, run } = paidPatron()
    provider.memberSubscription('sub_stripe', fields)
    await expect(run()).resolves.toBe('done')
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'sub_patron' } })
    expect(db.profile()).toMatchObject({ paid: true, paid_until: at(T0 + (33 + days) * DAY_MS), patron_until: at(T0 + 33 * DAY_MS) })
  })

  it('moves no clock of an account whose member clock already has an end', async () => {
    quiet()
    const { db, provider, run } = paidPatron({ paid_until: at(T0 + 90 * DAY_MS) })
    provider.memberSubscription()
    await expect(run()).resolves.toBe('done')
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled' })
    expect(db.profile()).toMatchObject({ paid_until: at(T0 + 90 * DAY_MS), patron_until: at(T0 + 33 * DAY_MS), stripe_canceled: true })
  })

  it('does not mark again a subscription that already carries the mark', async () => {
    quiet()
    const { provider, run } = paidPatron()
    provider.memberSubscription('sub_stripe', { metadata: { replaced_by: 'sub_patron' } })
    await expect(run()).resolves.toBe('done')
    expect(stripeWrites(provider.stripe.calls)).toEqual(['DELETE /v1/subscriptions/sub_stripe'])
  })

  it.each([
    ['the profile names another Stripe customer', { stripe_customer_id: 'cus_newer' }, 'stripe-customer-not-of-account'],
    ['the profile names no Stripe customer', { stripe_customer_id: null }, 'stripe-customer-not-of-account'],
    // A step that runs late: the Patrono it ran for is over, so Stripe is the only rail left paying.
    ['the Patrono it ran for is over', { patron_until: at(T0 - DAY_MS) }, 'patron-period-over'],
    ['the account has no Patrono clock', { patron_until: null }, 'patron-period-over'],
  ] as const)('asks Stripe nothing and closes when %s', async (_why, profile, reason) => {
    quiet()
    const { db, provider, run } = paidPatron(profile)
    provider.memberSubscription()
    await expect(run()).resolves.toBe('closed')
    expect(provider.stripe.calls).toEqual([])
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'active' })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: reason })
    expect(db.profile().paid_until).toBeNull()
  })

  it('is not this step for a plan that ends no Stripe subscription: no read, no row', async () => {
    quiet()
    const { db, provider } = paidPatron()
    provider.memberSubscription()
    for (const key of ['card', 'pix-recurring', 'patron-pix', 'gift-patron-pix', 'lifetime-member']) {
      await expect(replaceStripeRail(db as never, { userId, plan: planOf(key), previous: CUSTOMER, current: 'sub_x' }, provider.deps), key).resolves.toBe('skipped')
    }
    expect(provider.stripe.calls).toEqual([])
    expect(db.attempts()).toEqual([])
    expect(db.rpc).not.toHaveBeenCalled()
  })
})

// ─── 5. Failure: the payment and its access stay, and the step runs again ───

describe('a Stripe subscription that could not be ended', () => {
  it('keeps the payment and its access, leaves a pending row with the reason and no word of what Stripe wrote', async () => {
    quiet()
    const { db, provider, pay, plan } = patronByCard()
    provider.memberSubscription()
    provider.stripe.refuse.cancel = true
    await expect(pay()).resolves.toBe(true)

    expect(db.profile()).toMatchObject({ paid: true, patron_until: at(T0 + brAccessPeriodMs(plan)), paid_until: null, stripe_canceled: false })
    expect(db.attempt('asaas', 'payment:pay_patron_1')).toMatchObject({ status: 'approved', plan: 'patron-card' })
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'active', metadata: { replaced_by: 'sub_patron' } })
    expect(step(db, 'sub_patron')).toMatchObject({
      provider: 'stripe', user_id: userId, status: 'error', provider_status: RAIL_STEP_FAILED, event_type: STRIPE_REPLACED_EVENT,
      error: 'stripe-subscription-not-ended:sub_stripe',
      context: { removed: CUSTOMER, replacedBy: 'sub_patron', plan: 'patron-card', retries: 0 }, created_at: at(T0), updated_at: at(T0),
    })
    expect(logged('error').find((line) => line.includes('NOT ended'))).toContain('"step":"cancel","reason":"stripe-cancel-http-500:lock_timeout"')
    // Stripe's message quotes the request: neither the row nor a log line carries it.
    const stored = JSON.stringify(db.attempts()) + [...logged('log'), ...logged('warn'), ...logged('error')].join('\n')
    expect(stored).not.toContain(STRIPE_REFUSAL.error.message)
    expect(stored).not.toMatch(/member@example\.invalid|cus_secret|stripe-test-key/)

    // A later event of the same payment finishes it: the mark is there, only the cancel is asked.
    provider.stripe.refuse.cancel = false
    const calls = provider.stripe.calls.length
    await pay('pay_patron_1', 'pay_patron_1', 'PAYMENT_RECEIVED')
    expect(provider.stripe.calls.slice(calls)).toEqual(['GET /v1/subscriptions', 'DELETE /v1/subscriptions/sub_stripe'])
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled' })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
    expect(db.profile()).toMatchObject({ paid_until: at(T0 + brAccessPeriodMs(plan) + 20 * DAY_MS), stripe_canceled: true })
  })

  it('tries every subscription: one Stripe refuses never keeps the others alive', async () => {
    quiet()
    const { db, provider, run } = paidPatron()
    provider.memberSubscription('sub_a')
    provider.memberSubscription('sub_b')
    provider.stripe.refuse.mark = 'sub_a'
    await expect(run()).resolves.toBe('failed')
    expect(provider.stripe.subscriptions.get('sub_a')).toMatchObject({ status: 'active' })
    expect(provider.stripe.subscriptions.get('sub_a')?.metadata).not.toHaveProperty('replaced_by')
    expect(provider.stripe.subscriptions.get('sub_b')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'sub_patron' } })
    expect(step(db, 'sub_patron')).toMatchObject({ provider_status: RAIL_STEP_FAILED, error: 'stripe-subscription-not-ended:sub_a' })
    // The clock waits for the subscription that still keeps it open.
    expect(db.profile().paid_until).toBeNull()
  })

  it.each([
    ['Stripe cannot list the subscriptions', (provider: ReturnType<typeof providers>) => { provider.stripe.refuse.list = true }, {}, 'stripe-list-http-500:lock_timeout'],
    ['Stripe does not answer', (provider: ReturnType<typeof providers>) => { provider.stripe.refuse.down = true }, {}, 'stripe-rail-failed:TimeoutError'],
    ['the function has no Stripe key', () => {}, { stripeApiKey: undefined }, 'stripe-not-configured'],
  ] as const)('stays pending when %s', async (_why, arrange, deps, reason) => {
    quiet()
    const { db, provider, run } = paidPatron()
    provider.memberSubscription()
    arrange(provider)
    await expect(run(undefined, deps)).resolves.toBe('failed')
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'active' })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, error: reason })
    expect(db.profile().paid_until).toBeNull()
  })

  it('stays pending while the member clock cannot be settled, and the next run settles it without a second cancel', async () => {
    quiet()
    const { db, provider, run } = paidPatron()
    provider.memberSubscription()
    db.failing.rpc = 'settle_replaced_stripe_clock'
    await expect(run()).resolves.toBe('failed')
    // Ended and marked at Stripe, so no event of it will ever close the open clock: the row must wait.
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'sub_patron' } })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED, error: 'stripe-clock-not-settled:XX000' })
    expect(db.profile()).toMatchObject({ paid: true, paid_until: null })

    db.failing.rpc = undefined
    const calls = provider.stripe.calls.length
    vi.setSystemTime(T0 + 2 * DAY_MS)
    await expect(run()).resolves.toBe('done')
    expect(provider.stripe.calls.slice(calls)).toEqual(['GET /v1/subscriptions'])
    // What Stripe was paid for still counts, from the day the clock is settled.
    expect(db.profile()).toMatchObject({ paid_until: at(T0 + 33 * DAY_MS + 18 * DAY_MS), stripe_canceled: true })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
  })

  it('counts no day for a subscription an earlier run ended whose period was never paid', async () => {
    quiet()
    const { db, provider, run } = paidPatron()
    // Past due when the first run cancelled it: cancelled now, with the period Stripe never charged.
    provider.memberSubscription('sub_stripe', { status: 'past_due', latest_invoice: { id: 'in_due', status: 'open' } })
    db.failing.rpc = 'settle_replaced_stripe_clock'
    await expect(run()).resolves.toBe('failed')
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled' })
    db.failing.rpc = undefined
    await expect(run()).resolves.toBe('done')
    expect(db.profile()).toMatchObject({ paid_until: at(T0 + 33 * DAY_MS), stripe_canceled: true })
  })

  it('never throws: a database that cannot be read or written leaves the grant alone', async () => {
    quiet()
    const unread = paidPatron()
    unread.provider.memberSubscription()
    Object.assign(unread.db.failing, { table: 'billing_attempts', op: 'select' })
    await expect(unread.run()).resolves.toBe('failed')
    expect(unread.provider.stripe.calls).toEqual([])

    const unreadProfile = paidPatron()
    unreadProfile.provider.memberSubscription()
    Object.assign(unreadProfile.db.failing, { table: 'profiles', op: 'select' })
    await expect(unreadProfile.run()).resolves.toBe('failed')
    expect(unreadProfile.provider.stripe.calls).toEqual([])
    expect(step(unreadProfile.db, 'sub_patron')).toMatchObject({ provider_status: RAIL_STEP_FAILED, error: 'profile-read-failed:XX000' })

    // The row cannot be saved: Stripe and the clock are done all the same, and the next run only reads.
    const unsaved = paidPatron()
    unsaved.provider.memberSubscription()
    Object.assign(unsaved.db.failing, { table: 'billing_attempts', op: 'upsert' })
    await expect(unsaved.run()).resolves.toBe('done')
    expect(unsaved.db.profile().paid_until).toBe(at(T0 + 53 * DAY_MS))
    expect(step(unsaved.db, 'sub_patron')).toBeUndefined()
    Object.assign(unsaved.db.failing, { table: undefined, op: undefined })
    await expect(unsaved.run()).resolves.toBe('done')
    expect(stripeWrites(unsaved.provider.stripe.calls)).toHaveLength(2)
    expect(unsaved.db.profile().paid_until).toBe(at(T0 + 53 * DAY_MS))
  })
})

// ─── 6. The scheduled billing worker runs a pending step again ───

describe('a pending step is run again by the scheduled billing worker', () => {
  /** The cancel Stripe refused on the first payment: the row waits. */
  async function refused() {
    const world = patronByCard()
    world.provider.memberSubscription()
    world.provider.stripe.refuse.cancel = true
    await world.pay()
    expect(step(world.db, 'sub_patron')).toMatchObject({ status: 'error', provider_status: RAIL_STEP_FAILED })
    const round = (options: { limit?: number; budgetMs?: number } = {}) => retryStripeRails(world.db as never, world.provider.deps, options)
    return { ...world, round }
  }

  it('ends the subscription once Stripe accepts, with no new grant, settles the clock and then asks nothing more', async () => {
    quiet()
    const { db, provider, round, plan } = await refused()
    const grants = db.rpc.mock.calls.filter(([name]) => String(name).startsWith('grant')).length
    provider.stripe.refuse.cancel = false
    vi.setSystemTime(T0 + 6 * MINUTE)
    await expect(round()).resolves.toEqual({ ran: 1, ended: 1, left: 0 })
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled' })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, error: null })
    expect(db.profile().paid_until).toBe(at(T0 + brAccessPeriodMs(plan) + 20 * DAY_MS - 6 * MINUTE))
    expect(db.rpc.mock.calls.filter(([name]) => String(name).startsWith('grant')).length).toBe(grants)
    const calls = provider.stripe.calls.length
    vi.setSystemTime(T0 + DAY_MS)
    await expect(round()).resolves.toEqual({ ran: 0, ended: 0, left: 0 })
    expect(provider.stripe.calls.length).toBe(calls)
  })

  it(`waits longer after each failed retry and stops retrying after ${RAIL_RETRY_LIMIT} of them`, async () => {
    quiet()
    const { db, provider, round } = await refused()
    for (let retry = 1; retry <= RAIL_RETRY_LIMIT; retry++) {
      const dueAt = railRetryDueAt(step(db, 'sub_patron')!)
      // A minute before it is due nothing is asked of Stripe.
      const calls = provider.stripe.calls.length
      vi.setSystemTime(dueAt - MINUTE)
      await expect(round()).resolves.toEqual({ ran: 0, ended: 0, left: 0 })
      expect(provider.stripe.calls.length).toBe(calls)
      vi.setSystemTime(dueAt)
      await expect(round()).resolves.toEqual({ ran: 1, ended: 0, left: 0 })
      expect(step(db, 'sub_patron')).toMatchObject({
        status: 'error', provider_status: retry < RAIL_RETRY_LIMIT ? RAIL_STEP_FAILED : RAIL_STEP_GAVE_UP,
        context: { removed: CUSTOMER, replacedBy: 'sub_patron', plan: 'patron-card', retries: retry },
        // The wait grows with the time since the first failure, which a failed retry never moves.
        created_at: at(T0), updated_at: at(dueAt),
      })
    }
    expect(Date.now() - T0).toBeGreaterThan(DAY_MS)
    expect(Date.now() - T0).toBeLessThan(2 * DAY_MS)
    expect(logged('error').some((line) => line.includes('GAVE UP'))).toBe(true)

    // Given up: no scheduled round takes it again, and the row still reads as an error.
    const calls = provider.stripe.calls.length
    vi.setSystemTime(T0 + 20 * DAY_MS)
    await expect(round()).resolves.toEqual({ ran: 0, ended: 0, left: 0 })
    expect(provider.stripe.calls.length).toBe(calls)
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'error', provider_status: RAIL_STEP_GAVE_UP })
  })

  it('leaves the wait and the count to the retry when a later event of the payment fails again, and lets that event finish a step given up', async () => {
    quiet()
    const { db, provider, round, pay } = await refused()
    vi.setSystemTime(T0 + 6 * MINUTE)
    await round()
    const pending = { ...step(db, 'sub_patron')! }
    expect(pending).toMatchObject({ context: { retries: 1 }, created_at: at(T0), updated_at: at(T0 + 6 * MINUTE) })
    vi.setSystemTime(T0 + 8 * MINUTE)
    await pay('pay_patron_1', 'pay_patron_1', 'PAYMENT_RECEIVED')
    expect(step(db, 'sub_patron')).toEqual(pending)

    Object.assign(step(db, 'sub_patron')!, { provider_status: RAIL_STEP_GAVE_UP })
    provider.stripe.refuse.cancel = false
    await pay('pay_patron_1', 'pay_patron_1', 'PAYMENT_RECEIVED')
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled' })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
  })

  it('ends nothing once the Patrono it ran for is over, and closes the row', async () => {
    quiet()
    const { db, provider, round } = await refused()
    provider.stripe.refuse.cancel = false
    // The player gave the Patrono up and kept paying on Stripe, while the step was still pending.
    db.profile().patron_until = at(T0 + 3 * MINUTE)
    vi.setSystemTime(T0 + 6 * MINUTE)
    await expect(round()).resolves.toEqual({ ran: 1, ended: 0, left: 0 })
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'active' })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'patron-period-over' })
  })

  it('takes a bounded number of steps per round, closes a row it cannot run, and takes only its own rows', async () => {
    quiet()
    const { db, provider, round } = await refused()
    provider.stripe.refuse.cancel = false
    const stamp = (minutes: number) => ({ created_at: at(T0 + minutes * MINUTE), updated_at: at(T0 + minutes * MINUTE) })
    const pending = (current: string, minutes: number, fields: Row = {}): Row => ({
      provider: 'stripe', attempt_key: stripeRailKey(CUSTOMER, current), user_id: userId, status: 'error', provider_status: RAIL_STEP_FAILED,
      event_type: STRIPE_REPLACED_EVENT, context: { removed: CUSTOMER, replacedBy: current, plan: 'patron-card', retries: 0 }, ...stamp(minutes), ...fields,
    })
    db.attempts().push(
      // A deleted account (billing rows keep no user then), and a row that names no plan.
      pending('sub_gone', -2, { user_id: null }),
      pending('sub_no_plan', -1, { context: { removed: CUSTOMER, replacedBy: 'sub_no_plan', retries: 0 } }),
      // The Black Friday USD offer has a step of its own under the same provider (stripeOffers.ts).
      { provider: 'stripe', attempt_key: `rail:replace-stripe:${userId}:black-2026-member-annual-usd`, user_id: userId, status: 'error', provider_status: RAIL_STEP_FAILED, event_type: 'replace-stripe', ...stamp(-3) },
      // And the Brazilian rails theirs.
      { provider: 'asaas', attempt_key: 'subscription:sub_x:replaced', user_id: userId, status: 'error', provider_status: RAIL_STEP_FAILED, event_type: 'CARD_REPLACED', context: { removed: 'sub_x', replacedBy: 'sub_patron', plan: 'patron-card' }, ...stamp(-3) },
    )
    const others = db.attempts().filter((row) => row.event_type !== STRIPE_REPLACED_EVENT).map((row) => ({ ...row }))

    vi.setSystemTime(T0 + 10 * MINUTE)
    await expect(round({ limit: 2 })).resolves.toEqual({ ran: 2, ended: 0, left: 1 })
    expect(step(db, 'sub_gone')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'stripe-rail-account-gone' })
    expect(step(db, 'sub_no_plan')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'stripe-rail-row-incomplete' })
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'active' })
    await expect(round({ limit: 2 })).resolves.toEqual({ ran: 1, ended: 1, left: 0 })
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled' })
    expect(db.attempts().filter((row) => row.event_type !== STRIPE_REPLACED_EVENT)).toEqual(others)
  })

  it('starts no step once its time has ended, and never throws when the rows cannot be read', async () => {
    quiet()
    const { db, provider, round } = await refused()
    provider.stripe.refuse.cancel = false
    vi.setSystemTime(T0 + 6 * MINUTE)
    const calls = provider.stripe.calls.length
    await expect(round({ budgetMs: 0 })).resolves.toEqual({ ran: 0, ended: 0, left: 1 })
    expect(provider.stripe.calls.length).toBe(calls)
    Object.assign(db.failing, { table: 'billing_attempts', op: 'select' })
    await expect(round()).resolves.toEqual({ ran: 0, ended: 0, left: 0 })
    expect(provider.stripe.calls.length).toBe(calls)
  })

  it('rides on woovi-reconcile, which answers the same whether Stripe accepts or is down', async () => {
    quiet()
    const { db, provider } = await refused()
    db.rpc.mockImplementation(async (name: string, args: Row = {}) => {
      if (name !== 'settle_replaced_stripe_clock') return { data: [], error: null }
      Object.assign(db.profile(), { paid_until: args.p_paid_through, stripe_canceled: true })
      return { data: args.p_paid_through, error: null }
    })
    vi.stubGlobal('fetch', provider.fetchImpl)
    const worker = loadEdgeFunction('woovi-reconcile', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
      '../_shared/billing.ts': billing,
      '../_shared/brPlans.ts': brPlans,
      '../_shared/discord.ts': discord,
      '../_shared/membershipRails.ts': membershipRails,
      '../_shared/memberTrial.ts': memberTrial,
      '../_shared/railReplacementRetry.ts': railReplacementRetry,
      '../_shared/promoCharges.ts': promoCharges,
      '../_shared/stripeMemberRail.ts': stripeMemberRail,
      '../_shared/woovi.ts': { ...woovi, wooviApiRequest: () => { throw new Error('unexpected Woovi call') } },
      '../_shared/wooviBilling.ts': wooviBilling,
      '../_shared/patronUpgrade.ts': patronUpgrade,
      '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
      '../_shared/wooviCron.ts': wooviCron,
    }, env)
    const tick = () => worker(new Request('https://functions.example.invalid/woovi-reconcile', {
      method: 'POST', headers: { 'x-cron-secret': env.WOOVI_CRON_SECRET }, body: '{"limit":12}',
    }))

    vi.setSystemTime(T0 + 6 * MINUTE)
    const down = await tick()
    expect(down.status).toBe(200)
    expect(await down.json()).toMatchObject({ ok: true, stripeSubscriptionsEnded: 0, stripeRailsLeft: 0, cardSubscriptionsRemoved: 0, pixMandatesCanceled: 0 })
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'active' })

    provider.stripe.refuse.cancel = false
    vi.setSystemTime(T0 + 20 * MINUTE)
    const up = await tick()
    expect(up.status).toBe(200)
    expect(await up.json()).toMatchObject({ ok: true, claimed: 0, stripeSubscriptionsEnded: 1, stripeRailsLeft: 0 })
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled' })
    // No grant but the one of the card payment.
    expect(db.rpc.mock.calls.map(([name]) => name).filter((name) => String(name).startsWith('grant'))).toEqual(['grant_asaas_payment'])
  })
})

// ─── 7. From the checkout to the last event of Stripe ───

function asaasWebhookHandler(db: MemoryDb) {
  return loadEdgeFunction('asaas-webhook', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/billing.ts': billing,
    '../_shared/billingAudit.ts': billingAudit,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/membership.ts': membership,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/webhookSecret.ts': webhookSecret,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/referralBilling.ts': referralBilling,
  }, env)
}

/** stripe-webhook with the SDK's three reads answered from the Stripe fake. */
function stripeWebhookHandler(db: MemoryDb, stripe: ReturnType<typeof fakeStripe>) {
  class FakeStripeSdk {
    webhooks = { constructEventAsync: async (body: string) => JSON.parse(body) }
    subscriptions = {
      retrieve: async (id: string) => {
        const sub = stripe.subscriptions.get(id)
        if (!sub) throw Object.assign(new Error('No such subscription'), { statusCode: 404 })
        return structuredClone(sub)
      },
    }
    invoices = { retrieve: async () => ({ payment_intent: null }) }
    charges = { retrieve: async () => null }
  }
  return loadEdgeFunction('stripe-webhook', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/stripe@14.25.0?target=deno': { __esModule: true, default: FakeStripeSdk },
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/billing.ts': billing,
    '../_shared/billingAudit.ts': billingAudit,
    '../_shared/membership.ts': membership,
    '../_shared/referralBilling.ts': referralBilling,
    '../_shared/stripeRenewal.ts': stripeRenewal,
    '../_shared/stripeCheckoutTerms.ts': stripeCheckoutTerms,
    '../_shared/stripeOffers.ts': stripeOffers,
  }, env)
}

describe('from the checkout to the payment: a Stripe member who subscribes to Patrono by card stops paying on Stripe', () => {
  it('opens the checkout, takes the paid webhook, ends the Stripe subscription, and its last events change nothing', async () => {
    quiet()
    const db = memoryDb({ profile: stripeMember() })
    const provider = providers(db)
    provider.memberSubscription()
    vi.stubGlobal('fetch', provider.fetchImpl)

    const opened = await openCardCheckout(db, 'patron-card')
    expect(await opened.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_1' })
    expect(db.attempt('asaas', 'checkout:chk_1')?.context).toEqual({ replaces: { stripe: CUSTOMER } })
    // Opening the checkout stops nothing: only a paid Patrono takes the place of the subscription.
    expect(provider.stripe.calls).toEqual([])

    provider.subscription('sub_patron', { pay_patron_1: 'CONFIRMED' }, { value: 30 })
    const confirmed = await asaasWebhookHandler(db)(new Request('https://example.invalid/asaas-webhook', {
      method: 'POST', headers: { 'asaas-access-token': env.ASAAS_WEBHOOK_TOKEN },
      body: JSON.stringify({ id: 'evt_confirmed', event: 'PAYMENT_CONFIRMED', payment: cardPayment('pay_patron_1', 'sub_patron', 'chk_1', 30) }),
    }))
    expect(confirmed.status).toBe(200)
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'sub_patron' } })
    expect(step(db, 'sub_patron')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
    const settled = { ...db.profile() }
    expect(settled).toMatchObject({ paid: true, asaas_subscription_id: 'sub_patron', stripe_canceled: true })
    expect(Date.parse(String(settled.paid_until))).toBe(Date.parse(String(settled.patron_until)) + 20 * DAY_MS)

    // Stripe tells its webhook about the mark and about the end. Both are recorded, and neither
    // reaches the membership: no `paid = false`, no charge date written over the Patrono's.
    const grants = db.rpc.mock.calls.length
    const webhook = stripeWebhookHandler(db, provider.stripe)
    const ended = provider.stripe.subscriptions.get('sub_stripe')!
    for (const [type, object] of [
      ['customer.subscription.updated', { ...ended, status: 'active' }],
      ['customer.subscription.deleted', ended],
    ] as const) {
      const told = await webhook(new Request('https://example.invalid/stripe-webhook', {
        method: 'POST', headers: { 'stripe-signature': 'sig-ok' },
        body: JSON.stringify({ id: `evt_${type}`, type, created: Math.round(T0 / 1000) + 5, data: { object } }),
      }))
      expect(told.status, type).toBe(200)
    }
    expect(db.profile()).toEqual(settled)
    expect(db.rpc.mock.calls.length).toBe(grants)
    expect(db.attempt('stripe', 'subscription:sub_stripe')).toMatchObject({ provider_status: 'canceled', event_type: 'customer.subscription.deleted' })
  })
})

// ─── 7. Both rails on one attempt: the member mandate and the Stripe customer ───

describe('a member on Pix Automático whose account names a Stripe customer subscribes to Patrono by Pix Automático', () => {
  const MEMBER_MANDATE = 'mandate_member'
  /** What billing recorded for the member mandate: a paid installment of the plan it bills. */
  const memberInstallment = (): Row => ({
    provider: 'woovi', attempt_key: `payment:inst_${MEMBER_MANDATE}_1`, user_id: userId, payment_id: `inst_${MEMBER_MANDATE}_1`,
    subscription_id: MEMBER_MANDATE, plan: 'pix-recurring', tier: 'member', status: 'approved', amount: planOf('pix-recurring').amount,
    created_at: at(T0 - 30 * DAY_MS), updated_at: at(T0 - 30 * DAY_MS),
  })
  const seed = (profile: Row = {}) => {
    const db = memoryDb({ profile: stripeMember({ woovi_subscription_id: MEMBER_MANDATE, woovi_canceled: false, ...profile }), attempts: [memberInstallment()] })
    const provider = providers(db)
    provider.mandates.set(MEMBER_MANDATE, 'ACTIVE')
    vi.stubGlobal('fetch', provider.fetchImpl)
    const firstInstallment = () => processWooviPayment(db as never, {
      ...installmentPaid('mandate_1', 3000), correlationID: pixCorrelation,
    }, { railDeps: provider.deps })
    return { db, provider, firstInstallment }
  }

  it('names both on the attempt, and the first installment ends both: the member mandate at Woovi and the subscription at Stripe', async () => {
    quiet()
    const { db, provider, firstInstallment } = seed()
    provider.memberSubscription()

    expect((await openPixCheckout(db, 'patron-pix-recurring')).status).toBe(200)
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { woovi: MEMBER_MANDATE, stripe: CUSTOMER } })
    // Opening the checkout stops nothing, on either side.
    expect(provider.mandates.get(MEMBER_MANDATE)).toBe('ACTIVE')
    expect(provider.stripe.calls).toEqual([])

    await expect(firstInstallment()).resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    const grant = db.rpc.mock.calls.find(([name]) => name === 'grant_billing_entitlement')
    expect((grant?.[1] as Row).p_profile_patch).toMatchObject({ woovi_subscription_id: 'mandate_1', _woovi_replaces: MEMBER_MANDATE })
    expect(provider.mandates.get(MEMBER_MANDATE)).toBe('CANCELED')
    expect(db.attempt('woovi', mandateReplacementKey(MEMBER_MANDATE))).toMatchObject({
      status: 'ignored', provider_status: RAIL_STEP_DONE, event_type: MANDATE_REPLACED_EVENT,
      context: { removed: MEMBER_MANDATE, replacedBy: 'mandate_1', plan: 'patron-pix-recurring' },
    })
    expect(provider.stripe.subscriptions.get('sub_stripe')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'mandate_1' } })
    expect(step(db, 'mandate_1')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE, context: { removed: CUSTOMER, replacedBy: 'mandate_1' } })
    expect(db.profile()).toMatchObject({ paid: true, woovi_subscription_id: 'mandate_1', woovi_canceled: false, stripe_canceled: true })
  })

  it('still takes the place of the member mandate when the Stripe customer has no subscription left to end', async () => {
    quiet()
    // The account paid on Stripe once: the customer stays on the profile, the member clock is the mandate's.
    const memberUntil = at(T0 + 12 * DAY_MS)
    const { db, provider, firstInstallment } = seed({ paid_until: memberUntil, renews_at: null, stripe_canceled: true })
    provider.memberSubscription('sub_long_gone', { status: 'canceled' })
    expect((await openPixCheckout(db, 'patron-pix-recurring')).status).toBe(200)
    expect(db.attempt('woovi', claimKey)?.context).toEqual({ replaces: { woovi: MEMBER_MANDATE, stripe: CUSTOMER } })
    await expect(firstInstallment()).resolves.toMatchObject({ state: 'paid', tier: 'patron' })
    expect(provider.mandates.get(MEMBER_MANDATE)).toBe('CANCELED')
    expect(db.attempt('woovi', mandateReplacementKey(MEMBER_MANDATE))).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_DONE })
    expect(stripeWrites(provider.stripe.calls)).toEqual([])
    expect(step(db, 'mandate_1')).toMatchObject({ status: 'ignored', provider_status: RAIL_STEP_CLOSED, error: 'stripe-no-subscription' })
    expect(db.profile()).toMatchObject({ woovi_subscription_id: 'mandate_1', woovi_canceled: false })
    expect(Date.parse(String(db.profile().paid_until))).toBeGreaterThanOrEqual(Date.parse(memberUntil))
  })

  it('keeps the refusals of the mandate rule for an account that names a Stripe customer', async () => {
    quiet()
    // A member mandate over the member mandate: refused, and nothing is written or asked.
    const { db, provider } = seed()
    provider.memberSubscription()
    const refused = await openPixCheckout(db, 'pix-recurring')
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'woovi-active-subscription' })
    expect(db.attempt('woovi', claimKey)).toBeUndefined()
    expect(provider.calls).toEqual([])
    expect(provider.stripe.calls).toEqual([])
  })
})
