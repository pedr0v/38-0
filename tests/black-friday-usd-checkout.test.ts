// Black Friday in US dollars on Stripe (0188). The real create-checkout and stripe-webhook entrypoints
// run here with the real shared modules; only Stripe and the database are fakes. The fake database
// answers `membership_usd_offer` the way the SQL does (supabase/tests/black-friday-usd.sql covers the
// SQL itself: who may buy, the window, one purchase per account, one open charge).
//
// What these tests hold: the client names a plan and nothing else; the amount charged is the one the
// database answered, proven against the Stripe price, the coupon and the session total; the discount
// is once only, so the renewal bills the full price; a Brazilian visitor never gets a USD price and a
// visitor outside Brazil never gets a BRL one; the subscription the account paid before ends
// without taking the new membership with it; and while it cannot be ended the webhook answers 503,
// so Stripe resends the event, which grants nothing twice and never touches the new subscription.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasPromoInvoice from '../supabase/functions/_shared/asaasPromoInvoice'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as cardCheckouts from '../supabase/functions/_shared/cardCheckouts'
import * as checkoutEligibility from '../supabase/functions/_shared/checkoutEligibility'
import * as membership from '../supabase/functions/_shared/membership'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as stripeCheckoutTerms from '../supabase/functions/_shared/stripeCheckoutTerms'
import * as stripeOffers from '../supabase/functions/_shared/stripeOffers'
import * as stripeRenewal from '../supabase/functions/_shared/stripeRenewal'
import { loadEdgeFunction } from './edge-function'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

type Row = Record<string, unknown>

const USER = '00000000-0000-4000-8000-000000018801'
const OTHER = '00000000-0000-4000-8000-000000018899'
const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  STRIPE_SECRET_KEY: 'stripe-test-key',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  STRIPE_PATRON_PRICE_BRL: 'price_patron_brl',
  STRIPE_PATRON_PRICE_USD: 'price_patron_usd',
  ASAAS_API_KEY: 'asaas-test-key',
}
// The shared billing modules read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => ENV[name] } }

const MEMBER_YEAR = 'black-2026-member-annual-usd'
const PATRON_YEAR = 'black-2026-patron-annual-usd'
const UPGRADE = 'black-2026-patron-upgrade-usd'
const MEMBER_YEAR_KEY = '38-0_member_year_usd_4500'
const PATRON_YEAR_KEY = '38-0_patron_year_usd_18000'

/** What `membership_usd_offer` answers for each plan with the owner's prices. */
function quote(plan: string, overrides: Row = {}): Row {
  const base: Record<string, Row> = {
    [MEMBER_YEAR]: { offer: 'member-annual', tier: 'member', amountUsd: 29, renewalUsd: 45, interval: 'year', promoKey: 'black-2026-member-annual' },
    [PATRON_YEAR]: { offer: 'patron-annual', tier: 'patron', amountUsd: 89, renewalUsd: 180, interval: 'year', promoKey: 'black-2026-patron-annual' },
    [UPGRADE]: { offer: 'patron-upgrade', tier: 'patron', amountUsd: 7, renewalUsd: 15, interval: 'month', promoKey: 'black-2026-patron-upgrade' },
  }
  return { plan, ...base[plan], replaces: {}, open: null, ...overrides }
}

const world = {
  /** The answer of membership_usd_offer per plan, or the message it raises. */
  offers: {} as Record<string, Row | { raises: string } | { fails: string }>,
  /** The message record_usd_offer_checkout raises, if any. */
  recordRaises: null as string | null,
  rpc: [] as [string, Row][],
  attempts: [] as Row[],
  profile: {} as Row,
  /** The grants that applied. A grant key is claimed once, as in SQL (billing_webhook_events). */
  grants: [] as Row[],
  grantKeys: new Set<string>(),
  /** Stripe's objects. */
  prices: new Map<string, Row>(),
  coupons: new Map<string, Row>(),
  sessions: new Map<string, Row>(),
  subscriptions: new Map<string, Row>(),
  /** Every Stripe call, in order: `resource.method` and its arguments. */
  stripe: [] as [string, ...unknown[]][],
  /** Overrides the total Stripe reports for the next session. */
  sessionTotal: undefined as number | null | undefined,
  /** Stripe methods that throw while they are listed here. */
  stripeFails: new Set<string>(),
  /** The same for one object only: `resource.method:id`. */
  stripeFailsOn: new Set<string>(),
  /** What a failing Stripe call throws. */
  stripeFailure: (): Error => stripeError('api_error', 500),
  /** The database is unreachable for the failure evidence of a rail step. */
  evidenceUnreachable: false,
  nextSession: 1,
}

function stripeError(code: string, statusCode: number): Error {
  return Object.assign(new Error(code), { code, statusCode })
}

function called(name: string): unknown[][] {
  return world.stripe.filter(([method]) => method === name).map(([, ...args]) => args)
}

class FakeStripe {
  private run<T>(name: string, args: unknown[], action: () => T): T {
    world.stripe.push([name, ...args])
    if (world.stripeFails.has(name) || world.stripeFailsOn.has(`${name}:${String(args[0])}`)) throw world.stripeFailure()
    return action()
  }
  webhooks = {
    constructEventAsync: async (body: string, signature: string, secret: string) => {
      if (signature !== 'sig-ok' || secret !== ENV.STRIPE_WEBHOOK_SECRET) throw new Error('No signatures found matching the expected signature')
      return JSON.parse(body)
    },
  }
  prices = {
    retrieve: async (id: string) => this.run('prices.retrieve', [id], () => {
      const price = world.prices.get(id)
      if (!price) throw stripeError('resource_missing', 404)
      return structuredClone(price)
    }),
    list: async (params: Row) => this.run('prices.list', [params], () => ({
      data: [...world.prices.values()]
        .filter((price) => (params.lookup_keys as string[]).includes(String(price.lookup_key)) && price.active === params.active)
        .slice(0, Number(params.limit))
        .map((price) => structuredClone(price)),
    })),
    create: async (params: Row) => this.run('prices.create', [params], () => {
      // A lookup key belongs to one price, archived or not: Stripe refuses a second one unless told to move it.
      const holders = [...world.prices.values()].filter((price) => price.lookup_key === params.lookup_key)
      if (holders.length && params.transfer_lookup_key !== true) throw stripeError('resource_already_exists', 400)
      for (const holder of holders) delete holder.lookup_key
      const price = { id: `price_created_${world.prices.size + 1}`, active: true, currency: params.currency, unit_amount: params.unit_amount, recurring: params.recurring, lookup_key: params.lookup_key }
      world.prices.set(price.id, price)
      return structuredClone(price)
    }),
  }
  coupons = {
    retrieve: async (id: string) => this.run('coupons.retrieve', [id], () => {
      const coupon = world.coupons.get(id)
      if (!coupon) throw stripeError('resource_missing', 404)
      return structuredClone(coupon)
    }),
    create: async (params: Row) => this.run('coupons.create', [params], () => {
      if (world.coupons.has(String(params.id))) throw stripeError('resource_already_exists', 400)
      const coupon = { id: params.id, valid: true, amount_off: params.amount_off, percent_off: null, currency: params.currency, duration: params.duration, name: params.name }
      world.coupons.set(String(coupon.id), coupon)
      return structuredClone(coupon)
    }),
  }
  checkout = {
    sessions: {
      create: async (params: Row) => this.run('checkout.sessions.create', [params], () => {
        const id = `cs_new_${world.nextSession++}`
        const price = world.prices.get(String((params.line_items as Row[])[0].price))
        const coupon = world.coupons.get(String((params.discounts as Row[] | undefined)?.[0]?.coupon))
        // Stripe totals the first invoice: the price minus a coupon's amount.
        const total = Number(price?.unit_amount ?? 0) - Number(coupon?.amount_off ?? 0)
        const session = {
          id, url: `https://checkout.stripe.com/c/pay/${id}`, status: 'open',
          amount_total: world.sessionTotal === undefined ? total : world.sessionTotal,
        }
        world.sessions.set(id, session)
        return structuredClone(session)
      }),
      retrieve: async (id: string) => this.run('checkout.sessions.retrieve', [id], () => {
        const session = world.sessions.get(id)
        if (!session) throw stripeError('resource_missing', 404)
        return structuredClone(session)
      }),
      expire: async (id: string) => this.run('checkout.sessions.expire', [id], () => {
        const session = world.sessions.get(id)
        if (!session) throw stripeError('resource_missing', 404)
        // Stripe only expires an open session.
        if (session.status !== 'open') throw stripeError('checkout_session_not_open', 400)
        session.status = 'expired'
        return structuredClone(session)
      }),
    },
  }
  subscriptions = {
    retrieve: async (id: string) => this.run('subscriptions.retrieve', [id], () => {
      const sub = world.subscriptions.get(id)
      if (!sub) throw stripeError('resource_missing', 404)
      return structuredClone(sub)
    }),
    list: async (params: Row) => this.run('subscriptions.list', [params], () => ({
      data: [...world.subscriptions.values()].filter((sub) => sub.customer === params.customer).map((sub) => structuredClone(sub)),
    })),
    update: async (id: string, params: Row) => this.run('subscriptions.update', [id, params], () => {
      const sub = world.subscriptions.get(id)!
      sub.metadata = { ...(sub.metadata as Row), ...(params.metadata as Row) }
      return structuredClone(sub)
    }),
    cancel: async (id: string) => this.run('subscriptions.cancel', [id], () => {
      const sub = world.subscriptions.get(id)!
      sub.status = 'canceled'
      return structuredClone(sub)
    }),
  }
  invoices = { retrieve: async () => ({ payment_intent: null }) }
  charges = { retrieve: async () => null }
}

/** The database as the two functions see it: the offer RPCs, the grant, and billing_attempts in memory. */
function database() {
  const rpc = async (name: string, params: Row = {}) => {
    world.rpc.push([name, params])
    if (name === 'membership_usd_offer') {
      const answer = world.offers[String(params.p_plan)]
      if (!answer) return { data: null, error: { code: '22023', message: 'billing-plan-unknown' } }
      if ('raises' in answer) return { data: null, error: { code: '22023', message: String(answer.raises) } }
      if ('fails' in answer) return { data: null, error: { code: '57014', message: String(answer.fails) } }
      return { data: answer, error: null }
    }
    if (name === 'record_usd_offer_checkout') {
      if (world.recordRaises) return { data: null, error: { code: '22023', message: world.recordRaises } }
      const offer = world.offers[String(params.p_plan)] as Row
      world.attempts.push({
        provider: 'stripe', attempt_key: `checkout:${params.p_checkout_id}`, user_id: params.p_user_id, checkout_id: params.p_checkout_id,
        plan: params.p_plan, status: 'started', provider_status: 'open', amount: offer.amountUsd, currency: 'USD', tier: offer.tier,
        context: { ...(params.p_replaces ? { replaces: params.p_replaces } : {}), checkoutUrl: params.p_checkout_url },
      })
      return { data: true, error: null }
    }
    if (name === 'grant_billing_entitlement') {
      // The event id is the grant key: SQL claims it once and a resent event applies nothing.
      const key = `${params.p_provider}:${params.p_grant_key}`
      if (world.grantKeys.has(key)) return { data: false, error: null }
      world.grantKeys.add(key)
      const patch = params.p_profile_patch as Row
      // 0272: a renewal date on the profile stops the takeback of a checkout.
      if (patch._stripe_unless_renewing === true && world.profile.renews_at) return { data: false, error: null }
      world.grants.push(params)
      Object.assign(world.profile, {
        paid: patch._membership_paid === true,
        renews_at: params.p_renews_at ?? null,
        stripe_customer_id: patch.stripe_customer_id ?? world.profile.stripe_customer_id,
        stripe_event_created_at: Number(patch._stripe_event_created_at),
        tier: params.p_tier,
      })
      return { data: true, error: null }
    }
    return { data: null, error: null }
  }
  const from = (table: string) => {
    const rows = (): Row[] => table === 'billing_attempts' ? world.attempts : table === 'profiles' ? [world.profile] : []
    const filters: ((row: Row) => boolean)[] = []
    let update: Row | null = null
    const matched = () => rows().filter((row) => filters.every((test) => test(row)))
    const settle = () => {
      const hit = matched()
      if (update) for (const row of hit) Object.assign(row, update)
      return { data: hit, error: null }
    }
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return query },
      is: (column: string, value: null) => { filters.push((row) => (row[column] ?? null) === value); return query },
      lt: (column: string, value: string) => { filters.push((row) => !!row[column] && String(row[column]) < value); return query },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => ({ data: matched()[0] ?? null, error: null }),
      update: (values: Row) => { update = values; return query },
      insert: async () => ({ error: null }),
      upsert: async (row: Row) => {
        if (table !== 'billing_attempts') return { error: null }
        if (world.evidenceUnreachable && row.provider_status === 'RAIL_STEP_FAILED') throw new TypeError('fetch failed')
        const existing = world.attempts.find((entry) => entry.provider === row.provider && entry.attempt_key === row.attempt_key)
        if (existing) Object.assign(existing, row)
        else world.attempts.push({ ...row })
        return { error: null }
      },
      then: (done: (value: { data: Row[]; error: null }) => unknown, fail?: (reason: unknown) => unknown) =>
        Promise.resolve().then(settle).then(done, fail),
    }
    return query
  }
  const auth = { getUser: async () => ({ data: { user: { id: USER, email: 'player@example.invalid' } } }) }
  return { rpc, from, auth }
}

const db = database()
const stripeModule = { __esModule: true, default: FakeStripe }
const supabaseModule = { createClient: () => db }

const createCheckout = loadEdgeFunction('create-checkout', {
  'https://esm.sh/stripe@14.25.0?target=deno': stripeModule,
  'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule,
  '../_shared/billing.ts': billing,
  '../_shared/brPlans.ts': brPlans,
  '../_shared/checkoutEligibility.ts': checkoutEligibility,
  '../_shared/membership.ts': membership,
  '../_shared/stripeOffers.ts': stripeOffers,
}, ENV)

const stripeWebhook = loadEdgeFunction('stripe-webhook', {
  '../_shared/errorLabel.ts': errorLabel,
  'https://esm.sh/stripe@14.25.0?target=deno': stripeModule,
  'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule,
  '../_shared/billing.ts': billing,
  '../_shared/billingAudit.ts': billingAudit,
  '../_shared/membership.ts': membership,
  '../_shared/referralBilling.ts': referralBilling,
  '../_shared/stripeRenewal.ts': stripeRenewal,
  '../_shared/stripeCheckoutTerms.ts': stripeCheckoutTerms,
  '../_shared/stripeOffers.ts': stripeOffers,
}, ENV)

const asaasCheckout = loadEdgeFunction('asaas-checkout', {
  'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule,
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
}, ENV)

async function checkout(body: Row): Promise<{ status: number; body: Row }> {
  const response = await createCheckout(new Request('https://functions.example.invalid/create-checkout', {
    method: 'POST', body: JSON.stringify(body),
  }))
  return { status: response.status, body: await response.json() as Row }
}

/** A visitor outside Brazil asking for an offer, the way src/billing.ts sends it: no price. */
const buy = (plan: string, extra: Row = {}) => checkout({ plan, origin: 'https://38nil.fun', billingCountry: 'US', ...extra })

async function deliver(type: string, created: number, object: Row, id = `evt_${type}_${created}`) {
  const response = await stripeWebhook(new Request('https://functions.example.invalid/stripe-webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 'sig-ok' },
    body: JSON.stringify({ id, type, created, data: { object } }),
  }))
  return { status: response.status, text: await response.text() }
}

const PERIOD_END = 1_830_000_000

function subscription(id: string, overrides: Row = {}): Row {
  return {
    id, object: 'subscription', customer: 'cus_new', status: 'active', cancel_at_period_end: false,
    current_period_start: PERIOD_END - 365 * 86_400, current_period_end: PERIOD_END, currency: 'usd',
    metadata: { user_id: USER, tier: 'member', plan: MEMBER_YEAR },
    items: { data: [{ price: { unit_amount: 4500, currency: 'usd', recurring: { interval: 'year' } } }] },
    ...overrides,
  }
}

function completedSession(id: string, plan: string | undefined, overrides: Row = {}): Row {
  return {
    id, object: 'checkout.session', client_reference_id: USER, customer: 'cus_new', subscription: 'sub_new',
    payment_status: 'paid', status: 'complete', amount_total: 2900, currency: 'usd',
    metadata: plan ? { user_id: USER, plan } : {},
    ...overrides,
  }
}

let logs: Record<'log' | 'warn' | 'error', ReturnType<typeof vi.spyOn>>

beforeEach(() => {
  world.offers = { [MEMBER_YEAR]: quote(MEMBER_YEAR), [PATRON_YEAR]: quote(PATRON_YEAR), [UPGRADE]: quote(UPGRADE, { replaces: { stripe: 'cus_old' } }) }
  world.recordRaises = null
  world.rpc = []
  world.attempts = []
  world.profile = { id: USER, paid: false, stripe_customer_id: null, stripe_event_created_at: null, stripe_canceled: false }
  world.grants = []
  world.grantKeys = new Set()
  // Stripe as it stands once the offers have sold before: the yearly prices and the three coupons.
  world.prices = new Map<string, Row>([
    ['price_member_month', { id: 'price_member_month', active: true, currency: 'usd', unit_amount: 500, recurring: { interval: 'month' } }],
    ['price_patron_usd', { id: 'price_patron_usd', active: true, currency: 'usd', unit_amount: 1500, recurring: { interval: 'month' } }],
    ['price_member_year', { id: 'price_member_year', active: true, currency: 'usd', unit_amount: 4500, recurring: { interval: 'year' }, lookup_key: MEMBER_YEAR_KEY }],
    ['price_patron_year', { id: 'price_patron_year', active: true, currency: 'usd', unit_amount: 18000, recurring: { interval: 'year' }, lookup_key: PATRON_YEAR_KEY }],
  ])
  world.coupons = new Map<string, Row>([
    [`${MEMBER_YEAR}-1600`, { id: `${MEMBER_YEAR}-1600`, valid: true, amount_off: 1600, percent_off: null, currency: 'usd', duration: 'once' }],
    [`${PATRON_YEAR}-9100`, { id: `${PATRON_YEAR}-9100`, valid: true, amount_off: 9100, percent_off: null, currency: 'usd', duration: 'once' }],
    [`${UPGRADE}-800`, { id: `${UPGRADE}-800`, valid: true, amount_off: 800, percent_off: null, currency: 'usd', duration: 'once' }],
  ])
  world.sessions = new Map()
  world.subscriptions = new Map()
  world.stripe = []
  world.sessionTotal = undefined
  world.stripeFails = new Set()
  world.stripeFailsOn = new Set()
  world.stripeFailure = () => stripeError('api_error', 500)
  world.evidenceUnreachable = false
  world.nextSession = 1
  logs = {
    log: vi.spyOn(console, 'log').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('create-checkout sells a USD offer at the price the database answered', () => {
  it.each([
    [MEMBER_YEAR, 'price_member_year', `${MEMBER_YEAR}-1600`, 'member', 2900],
    [PATRON_YEAR, 'price_patron_year', `${PATRON_YEAR}-9100`, 'patron', 8900],
    [UPGRADE, 'price_patron_usd', `${UPGRADE}-800`, 'patron', 700],
  ])('opens %s on the full renewal price with the once-only coupon', async (plan, priceId, couponId, tier, firstCharge) => {
    vi.useFakeTimers({ now: Date.parse('2026-11-20T12:00:00Z'), toFake: ['Date'] })
    const answer = await buy(plan)
    expect(answer).toEqual({ status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_new_1' } })
    // The database priced it for this account: nothing the client sent chose the amount.
    expect(world.rpc[0]).toEqual(['membership_usd_offer', { p_user_id: USER, p_plan: plan }])
    const [[session]] = called('checkout.sessions.create') as [[Row]]
    expect(session).toEqual({
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      discounts: [{ coupon: couponId }],
      expires_at: Date.parse('2026-11-20T13:00:00Z') / 1000,
      success_url: 'https://38nil.fun/?paid=1',
      cancel_url: 'https://38nil.fun/?paid=0',
      client_reference_id: USER,
      metadata: { user_id: USER, plan },
      subscription_data: { metadata: { user_id: USER, tier, plan } },
    })
    // A session with a discount takes no promotion code: nothing stacks on the offer.
    expect(session).not.toHaveProperty('allow_promotion_codes')
    // The first charge is the offer price, and the row the webhook and the next checkout read says so.
    expect(world.sessions.get('cs_new_1')?.amount_total).toBe(firstCharge)
    expect(world.attempts).toEqual([expect.objectContaining({
      provider: 'stripe', attempt_key: 'checkout:cs_new_1', user_id: USER, plan, status: 'started', currency: 'USD', amount: firstCharge / 100,
    })])
  })

  it('renews at the full price: the subscription is on the renewal price and the coupon discounts one invoice', async () => {
    await buy(MEMBER_YEAR)
    const [[session]] = called('checkout.sessions.create') as [[Row]]
    const price = world.prices.get(String((session.line_items as Row[])[0].price))!
    const coupon = world.coupons.get(String((session.discounts as Row[])[0].coupon))!
    expect(price).toMatchObject({ unit_amount: 4500, currency: 'usd', recurring: { interval: 'year' } })
    expect(coupon).toMatchObject({ duration: 'once', amount_off: 1600, percent_off: null })
  })

  it.each(['forever', 'repeating'])('refuses a coupon that would also discount the renewals (%s)', async (duration) => {
    world.coupons.get(`${MEMBER_YEAR}-1600`)!.duration = duration
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    expect(called('checkout.sessions.create')).toEqual([])
    expect(logs.error).toHaveBeenCalledWith('[create-checkout] usd offer price not confirmed', MEMBER_YEAR, 'coupon-differs-from-offer')
  })

  it('creates the yearly price and the coupon from the database amounts the first time, then reuses them', async () => {
    world.prices.delete('price_member_year')
    world.coupons.delete(`${MEMBER_YEAR}-1600`)
    expect((await buy(MEMBER_YEAR)).status).toBe(200)
    expect(called('prices.create')).toEqual([[{
      currency: 'usd', unit_amount: 4500, recurring: { interval: 'year' }, lookup_key: MEMBER_YEAR_KEY,
      transfer_lookup_key: true, product_data: { name: '38-0 Member · yearly' },
    }]])
    expect(called('coupons.create')).toEqual([[{
      id: `${MEMBER_YEAR}-1600`, amount_off: 1600, currency: 'usd', duration: 'once', name: 'Black Friday 38-0',
    }]])
    const [[session]] = called('checkout.sessions.create') as [[Row]]
    expect(session.line_items).toEqual([{ price: 'price_created_4', quantity: 1 }])
    expect(session.discounts).toEqual([{ coupon: `${MEMBER_YEAR}-1600` }])
    // The next checkout finds both: nothing is created twice.
    world.attempts = []
    world.stripe = []
    expect((await buy(MEMBER_YEAR)).status).toBe(200)
    expect(called('prices.create')).toEqual([])
    expect(called('coupons.create')).toEqual([])
  })

  it('follows a price changed on the promo row with a new coupon, and never the old one', async () => {
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, { amountUsd: 25 })
    expect((await buy(MEMBER_YEAR)).status).toBe(200)
    expect(called('coupons.create')).toEqual([[expect.objectContaining({ id: `${MEMBER_YEAR}-2000`, amount_off: 2000 })]])
    const [[session]] = called('checkout.sessions.create') as [[Row]]
    expect(session.discounts).toEqual([{ coupon: `${MEMBER_YEAR}-2000` }])
    expect(world.sessions.get('cs_new_1')?.amount_total).toBe(2500)
  })
})

describe('create-checkout refuses a tampered price', () => {
  it.each([
    ['another amount', { unit_amount: 2900 }],
    ['another currency', { currency: 'brl' }],
    ['a monthly cycle', { recurring: { interval: 'month' } }],
    ['an archived price', { active: false }],
  ])('never opens a session on a yearly price with %s', async (_label, change) => {
    Object.assign(world.prices.get('price_member_year')!, change)
    const answer = await buy(MEMBER_YEAR)
    // An archived price is not found by its lookup key: create-checkout makes the right one, takes the
    // key over, and never sells on the archived price.
    if ('active' in change) {
      expect(answer.status).toBe(200)
      expect((called('checkout.sessions.create')[0][0] as Row).line_items).toEqual([{ price: 'price_created_5', quantity: 1 }])
      expect(world.prices.get('price_created_5')).toMatchObject({ unit_amount: 4500, lookup_key: MEMBER_YEAR_KEY, active: true })
      expect(world.prices.get('price_member_year')).not.toHaveProperty('lookup_key')
      return
    }
    expect(answer).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    expect(called('checkout.sessions.create')).toEqual([])
    expect(world.attempts).toEqual([])
    expect(logs.error).toHaveBeenCalledWith('[create-checkout] usd offer price not confirmed', MEMBER_YEAR, 'price-differs-from-offer')
  })

  it.each([
    ['a larger discount', { amount_off: 4400 }],
    ['a percentage', { amount_off: null, percent_off: 100 }],
    ['a percentage next to the amount', { percent_off: 50 }],
    ['another currency', { currency: 'brl' }],
    ['a coupon Stripe no longer accepts', { valid: false }],
  ])('never opens a session with %s on the coupon', async (_label, change) => {
    Object.assign(world.coupons.get(`${PATRON_YEAR}-9100`)!, change)
    expect(await buy(PATRON_YEAR)).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    expect(called('checkout.sessions.create')).toEqual([])
    expect(world.attempts).toEqual([])
  })

  it('refuses the upgrade when the monthly Patrono price is not US$15 a month, or is not configured', async () => {
    world.prices.get('price_patron_usd')!.unit_amount = 700
    expect(await buy(UPGRADE)).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    world.prices.get('price_patron_usd')!.unit_amount = 1500
    const saved = ENV.STRIPE_PATRON_PRICE_USD
    delete ENV.STRIPE_PATRON_PRICE_USD
    try {
      expect(await buy(UPGRADE)).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    } finally {
      ENV.STRIPE_PATRON_PRICE_USD = saved
    }
    expect(called('checkout.sessions.create')).toEqual([])
    // A monthly price is never created here: it is the one the regular Patrono plan sells.
    expect(called('prices.create')).toEqual([])
  })

  it('expires the session again when the total Stripe will charge is not the offer price', async () => {
    world.sessionTotal = 500
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    expect(called('checkout.sessions.expire')).toEqual([['cs_new_1']])
    expect(world.sessions.get('cs_new_1')?.status).toBe('expired')
    expect(world.attempts).toEqual([])
    expect(world.rpc.map(([name]) => name)).toEqual(['membership_usd_offer'])
  })

  it.each([
    ['the US$5 monthly price', 'price_member_month'],
    ['the other offer\'s yearly price', 'price_patron_year'],
    ['a price that does not exist', 'price_forged'],
  ])('refuses a client that names %s for the member year', async (_label, price) => {
    expect(await buy(MEMBER_YEAR, { price })).toEqual({ status: 400, body: { error: 'invalid-price' } })
    expect(called('checkout.sessions.create')).toEqual([])
    expect(world.attempts).toEqual([])
  })

  it('accepts a client that names the very price of the offer, and still charges the database amount', async () => {
    expect((await buy(MEMBER_YEAR, { price: 'price_member_year' })).status).toBe(200)
    expect(world.sessions.get('cs_new_1')?.amount_total).toBe(2900)
  })

  it.each([
    ['a first period that is not cheaper than the renewal', { amountUsd: 45 }],
    ['a first period above the renewal', { amountUsd: 60 }],
    ['a price of zero', { amountUsd: 0 }],
    ['cents', { amountUsd: 29.5 }],
    ['an absurd renewal', { renewalUsd: 100000 }],
    ['another plan', { plan: PATRON_YEAR }],
    ['another tier', { tier: 'patron' }],
    ['another cycle', { interval: 'month' }],
    ['another promo row', { promoKey: 'black-2026-patron-annual' }],
  ])('treats a database answer with %s as a fault, never a sale', async (_label, change) => {
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, change)
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    expect(world.stripe).toEqual([])
    expect(world.attempts).toEqual([])
  })
})

describe('create-checkout keeps each currency in its market', () => {
  it.each([
    ['a Brazilian visitor', { billingCountry: 'BR' }],
    ['a client that does not know its country', { billingCountry: undefined }],
    ['a Brazilian visitor on the international host', { billingCountry: 'BR', origin: 'https://38nil.fun' }],
    ['a client without a country on the Brazilian host', { billingCountry: undefined, origin: 'https://38zero.com.br' }],
    ['a client without a country on the international host', { billingCountry: undefined, origin: 'https://38nil.fun' }],
  ])('never gives %s a USD price', async (_label, request) => {
    for (const plan of [MEMBER_YEAR, PATRON_YEAR, UPGRADE]) {
      expect(await checkout({ plan, origin: 'https://38zero.com.br', ...request })).toEqual({ status: 409, body: { error: 'billing-plan-not-eligible' } })
    }
    // Refused before the database and Stripe hear about it.
    expect(world.rpc).toEqual([])
    expect(world.stripe).toEqual([])
    expect(logs.warn).toHaveBeenCalledWith('[create-checkout] usd offer refused outside its market')
  })

  it('sells the USD offer to a visitor outside Brazil on the Brazilian host too: the country decides, not the address', async () => {
    expect((await checkout({ plan: MEMBER_YEAR, origin: 'https://38zero.com.br', billingCountry: 'PT' })).status).toBe(200)
    expect((called('checkout.sessions.create')[0][0] as Row).success_url).toBe('https://38zero.com.br/?paid=1')
  })

  it.each(['xx', 'XX', 'Brazil', '', 5])('answers 400 for a country that is not one (%s)', async (billingCountry) => {
    const answer = await checkout({ plan: MEMBER_YEAR, origin: 'https://38nil.fun', billingCountry })
    expect(answer.status).toBe(400)
    expect(world.stripe).toEqual([])
  })

  it('refuses an origin that is not the site', async () => {
    expect(await buy(MEMBER_YEAR, { origin: 'https://evil.example' })).toEqual({ status: 400, body: { error: 'invalid-origin' } })
    expect(world.rpc).toEqual([])
    expect(world.stripe).toEqual([])
  })

  it.each([...brPlans.BR_BLACK_FRIDAY_PLAN_KEYS])('never gives a visitor outside Brazil the BRL plan %s on Stripe', async (plan) => {
    expect(await checkout({ plan, origin: 'https://38nil.fun', billingCountry: 'US', price: 'price_member_month' }))
      .toEqual({ status: 409, body: { error: 'billing-plan-not-eligible' } })
    expect(world.stripe).toEqual([])
    expect(world.rpc).toEqual([])
  })

  it.each(['black-2026-member-annual-card', 'black-2026-patron-annual-card', 'black-2026-patron-upgrade-card'])(
    'never gives a visitor outside Brazil the BRL price of %s on Asaas either',
    async (plan) => {
      const fetchSpy = vi.fn(async () => Response.json({ id: 'chk_never' }))
      vi.stubGlobal('fetch', fetchSpy)
      const response = await asaasCheckout(new Request('https://functions.example.invalid/asaas-checkout', {
        method: 'POST', body: JSON.stringify({ plan, origin: 'https://38zero.com.br', billingCountry: 'US' }),
      }))
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ error: 'billing-country-changed' })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(world.rpc).toEqual([])
    },
  )

  it('never lets a USD plan into the Asaas checkout, whatever the country', async () => {
    const fetchSpy = vi.fn(async () => Response.json({ id: 'chk_never' }))
    vi.stubGlobal('fetch', fetchSpy)
    for (const billingCountry of ['BR', undefined]) {
      const response = await asaasCheckout(new Request('https://functions.example.invalid/asaas-checkout', {
        method: 'POST', body: JSON.stringify({ plan: MEMBER_YEAR, origin: 'https://38zero.com.br', billingCountry }),
      }))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid-plan' })
    }
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(brPlans.brPlanFromKey(MEMBER_YEAR)).toBeNull()
    expect(brPlans.brPlanOffer(MEMBER_YEAR)).toBeNull()
  })
})

describe('create-checkout follows the window and the account rules of the database', () => {
  it.each([
    'billing-promo-closed',
    'billing-promo-sold-out',
    'billing-promo-already-used',
    'billing-plan-not-eligible',
    'billing-store-subscription-active',
    'billing-plan-unknown',
  ])('answers 409 %s with no Stripe call', async (reason) => {
    world.offers[MEMBER_YEAR] = { raises: reason }
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 409, body: { error: reason } })
    expect(world.stripe).toEqual([])
    expect(world.attempts).toEqual([])
    expect(logs.warn).toHaveBeenCalledWith('[create-checkout] usd offer refused', reason)
  })

  it('sells nothing when the database cannot answer: no price without it', async () => {
    world.offers[MEMBER_YEAR] = { fails: 'canceling statement due to statement timeout' }
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 503, body: { error: 'billing-offer-check-failed' } })
    expect(world.stripe).toEqual([])
    expect(logs.error).toHaveBeenCalledWith('[create-checkout] usd offer check failed', '57014', expect.any(String))
  })

  it('expires the session it created when the database refuses to record it', async () => {
    world.recordRaises = 'billing-promo-pending'
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 409, body: { error: 'billing-promo-pending' } })
    expect(called('checkout.sessions.expire')).toEqual([['cs_new_1']])
    expect(world.sessions.get('cs_new_1')?.status).toBe('expired')
    world.recordRaises = 'billing-promo-already-used'
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 409, body: { error: 'billing-promo-already-used' } })
    expect(world.sessions.get('cs_new_2')?.status).toBe('expired')
    world.recordRaises = 'deadlock detected'
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 500, body: { error: 'checkout-link-not-saved' } })
    expect(world.sessions.get('cs_new_3')?.status).toBe('expired')
  })

  it('passes the Stripe customer the database read on to the record, for the webhook to end', async () => {
    expect((await buy(UPGRADE)).status).toBe(200)
    expect(world.rpc.at(-1)).toEqual(['record_usd_offer_checkout', {
      p_user_id: USER, p_plan: UPGRADE, p_checkout_id: 'cs_new_1', p_email: 'player@example.invalid',
      p_checkout_url: 'https://checkout.stripe.com/c/pay/cs_new_1', p_replaces: { stripe: 'cus_old' },
    }])
    await buy(MEMBER_YEAR)
    expect((world.rpc.at(-1)![1] as Row).p_replaces).toBeNull()
  })
})

describe('create-checkout keeps one open charge per account and offer', () => {
  const open = (overrides: Row = {}) => ({
    provider: 'stripe', attemptKey: 'checkout:cs_open', plan: MEMBER_YEAR, status: 'started', checkoutId: 'cs_open',
    createdAt: new Date(Date.now() - 10 * 60_000).toISOString(), checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_open',
    ...overrides,
  })
  const openAttempt = () => ({ provider: 'stripe', attempt_key: 'checkout:cs_open', user_id: USER, plan: MEMBER_YEAR, status: 'started' })

  it('sends the player back to the session of the same plan that still has time', async () => {
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, { open: open() })
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_open' } })
    expect(world.stripe).toEqual([])
  })

  it('never sends the player to a page that is not Stripe Checkout', async () => {
    world.sessions.set('cs_open', { id: 'cs_open', status: 'open', url: 'https://evil.example/pay' })
    world.attempts = [openAttempt()]
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, { open: open({ checkoutUrl: 'https://evil.example/pay' }) })
    const answer = await buy(MEMBER_YEAR)
    expect(answer.body.url).toBe('https://checkout.stripe.com/c/pay/cs_new_1')
    expect(called('checkout.sessions.expire')).toEqual([['cs_open']])
  })

  it('expires a session with under 15 minutes left before it opens a new one', async () => {
    world.sessions.set('cs_open', { id: 'cs_open', status: 'open' })
    world.attempts = [openAttempt()]
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, { open: open({ createdAt: new Date(Date.now() - 50 * 60_000).toISOString() }) })
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 200, body: { url: 'https://checkout.stripe.com/c/pay/cs_new_1' } })
    expect(world.sessions.get('cs_open')?.status).toBe('expired')
    expect(world.attempts[0]).toMatchObject({ attempt_key: 'checkout:cs_open', status: 'canceled', error: 'promo-superseded' })
    // The old one is closed before the new one exists.
    const order = world.stripe.map(([name]) => name)
    expect(order.indexOf('checkout.sessions.expire')).toBeLessThan(order.indexOf('checkout.sessions.create'))
  })

  it('waits when the open session was just paid: Stripe refuses to expire it', async () => {
    world.sessions.set('cs_open', { id: 'cs_open', status: 'complete' })
    world.attempts = [openAttempt()]
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, { open: open({ createdAt: new Date(Date.now() - 50 * 60_000).toISOString() }) })
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 409, body: { error: 'billing-promo-pending' } })
    expect(called('checkout.sessions.create')).toEqual([])
    expect(world.attempts[0].status).toBe('started')
  })

  it('opens a new session once Stripe already expired the old one', async () => {
    world.sessions.set('cs_open', { id: 'cs_open', status: 'expired' })
    world.attempts = [openAttempt()]
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, { open: open({ createdAt: new Date(Date.now() - 58 * 60_000).toISOString() }) })
    expect((await buy(MEMBER_YEAR)).status).toBe(200)
    expect(world.attempts[0].status).toBe('canceled')
  })

  it('waits when Stripe cannot say what became of the open session', async () => {
    world.attempts = [openAttempt()]
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, { open: open({ createdAt: new Date(Date.now() - 50 * 60_000).toISOString() }) })
    // Stripe does not know the session at all.
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 409, body: { error: 'billing-promo-pending' } })
    expect(called('checkout.sessions.create')).toEqual([])
  })

  it('waits when the database row of the open session changed meanwhile', async () => {
    world.sessions.set('cs_open', { id: 'cs_open', status: 'open' })
    world.attempts = [{ ...openAttempt(), status: 'approved' }]
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, { open: open({ createdAt: new Date(Date.now() - 50 * 60_000).toISOString() }) })
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 409, body: { error: 'billing-promo-pending' } })
    expect(called('checkout.sessions.create')).toEqual([])
    expect(world.attempts[0].status).toBe('approved')
  })

  it.each(['woovi', 'asaas'])('waits for a %s charge of the offer opened from Brazil, and closes nothing', async (provider) => {
    world.offers[MEMBER_YEAR] = quote(MEMBER_YEAR, {
      open: { provider, attemptKey: 'attempt:x', plan: 'black-2026-member-annual-pix', checkoutId: 'corr', createdAt: new Date().toISOString() },
    })
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 409, body: { error: 'billing-promo-pending' } })
    expect(world.stripe).toEqual([])
  })
})

describe('create-checkout still sells the monthly plans as before', () => {
  it('opens the monthly member plan with the promotion code field and no discount', async () => {
    const answer = await checkout({ plan: 'card', price: 'price_1TmjB87fuZAQBdw8BtAbiRTJ', origin: 'https://38nil.fun', billingCountry: 'US' })
    // The fake Stripe does not hold the production price id, so the read fails: the point is the path.
    expect(answer.status).toBe(400)
    expect(world.rpc.map(([name]) => name)).toEqual(['membership_checkout_ineligibility'])
    expect(called('prices.retrieve')).toEqual([['price_1TmjB87fuZAQBdw8BtAbiRTJ']])
  })

  it('opens Patrono by card on the configured price', async () => {
    const answer = await checkout({ plan: 'patron-card', price: 'price_patron_usd', origin: 'https://38nil.fun', billingCountry: 'US' })
    expect(answer.status).toBe(200)
    const [[session]] = called('checkout.sessions.create') as [[Row]]
    expect(session).toMatchObject({ allow_promotion_codes: true, line_items: [{ price: 'price_patron_usd', quantity: 1 }] })
    // stripe-webhook reads the tier here when it cannot read the subscription.
    expect(session.metadata).toEqual({ user_id: USER, tier: 'patron' })
    expect(session).not.toHaveProperty('discounts')
    expect(session).not.toHaveProperty('expires_at')
    expect(world.rpc.map(([name]) => name)).toEqual(['membership_checkout_ineligibility'])
    expect(world.attempts[0]).toMatchObject({ plan: 'patron-card', tier: 'patron', amount: 15 })
  })
})

describe('stripe-webhook grants a paid USD offer', () => {
  it('records the purchase under the offer plan, approved, with what was charged', async () => {
    await buy(MEMBER_YEAR)
    world.subscriptions.set('sub_new', subscription('sub_new'))
    expect(await deliver('checkout.session.completed', 1000, completedSession('cs_new_1', MEMBER_YEAR))).toEqual({ status: 200, text: 'ok' })
    // One purchase per account, the open charge and the Black 26 frame read this row (0178, 0179).
    expect(world.attempts).toHaveLength(1)
    expect(world.attempts[0]).toMatchObject({
      provider: 'stripe', attempt_key: 'checkout:cs_new_1', user_id: USER, plan: MEMBER_YEAR, status: 'approved',
      provider_status: 'paid', event_type: 'checkout.session.completed', amount: 29, currency: 'USD', subscription_id: 'sub_new',
    })
    expect(world.attempts[0].error).toBeUndefined()
    expect(world.grants).toHaveLength(1)
    expect(world.grants[0]).toMatchObject({ p_provider: 'stripe', p_user_id: USER, p_tier: 'member', p_renews_at: new Date(PERIOD_END * 1000).toISOString() })
    expect(world.profile).toMatchObject({ paid: true, stripe_customer_id: 'cus_new' })
  })

  it('grants the Patrono year with its clock: the period end plus the grace days', async () => {
    await buy(PATRON_YEAR)
    world.subscriptions.set('sub_new', subscription('sub_new', { metadata: { user_id: USER, tier: 'patron', plan: PATRON_YEAR } }))
    await deliver('checkout.session.completed', 1000, completedSession('cs_new_1', PATRON_YEAR, { amount_total: 8900 }))
    expect(world.grants[0]).toMatchObject({ p_tier: 'patron' })
    expect((world.grants[0].p_profile_patch as Row)._membership_patron_until).toBe(new Date((PERIOD_END + 3 * 86_400) * 1000).toISOString())
    expect(world.attempts[0]).toMatchObject({ plan: PATRON_YEAR, status: 'approved', amount: 89 })
  })

  it.each([
    ['no plan', undefined],
    ['a plan the offers do not know', 'lifetime-patron'],
    ['a BRL plan', 'black-2026-member-annual-card'],
  ])('keeps recording a session with %s as the monthly card plan', async (_label, plan) => {
    world.subscriptions.set('sub_new', subscription('sub_new', { metadata: { user_id: USER, tier: 'member' } }))
    await deliver('checkout.session.completed', 1000, completedSession('cs_month', plan, { amount_total: 500 }))
    expect(world.attempts[0]).toMatchObject({ attempt_key: 'checkout:cs_month', plan: 'card', status: 'approved' })
    expect(called('subscriptions.list')).toEqual([])
  })

  it('keeps the offer plan on the row when Stripe reports the session expired', async () => {
    await buy(MEMBER_YEAR)
    await deliver('checkout.session.expired', 1000, { id: 'cs_new_1', object: 'checkout.session', client_reference_id: USER, status: 'expired', payment_status: 'unpaid', metadata: { user_id: USER, plan: MEMBER_YEAR } })
    // Closed for the open-charge rule, and still the offer's row.
    expect(world.attempts[0]).toMatchObject({ attempt_key: 'checkout:cs_new_1', plan: MEMBER_YEAR, status: 'canceled' })
    expect(world.grants).toEqual([])
  })

  it('still grants a second paid charge of one offer, and marks it to be refunded by hand', async () => {
    world.attempts = [{ provider: 'woovi', attempt_key: 'payment:earlier', user_id: USER, plan: 'black-2026-member-annual-pix', status: 'approved', checkout_id: 'corr-earlier' }]
    world.subscriptions.set('sub_new', subscription('sub_new'))
    await deliver('checkout.session.completed', 1000, completedSession('cs_second', MEMBER_YEAR))
    expect(world.grants).toHaveLength(1)
    expect(world.attempts.find((row) => row.attempt_key === 'checkout:cs_second')).toMatchObject({ status: 'approved', error: 'promo-repeat' })
    expect(logs.error).toHaveBeenCalledWith(expect.stringContaining('promo-repeat'), expect.stringContaining('payment:earlier'))
    // The same event again finds only its own row: no repeat.
    world.attempts = world.attempts.filter((row) => row.attempt_key !== 'payment:earlier')
    logs.error.mockClear()
    await deliver('checkout.session.completed', 1000, completedSession('cs_second', MEMBER_YEAR))
    expect(logs.error).not.toHaveBeenCalled()
  })
})

const oldSubscription = (id = 'sub_old', overrides: Row = {}) =>
  subscription(id, { customer: 'cus_old', metadata: { user_id: USER, tier: 'member' }, ...overrides })

/** The paid checkout of the upgrade, as Stripe sends it and sends it again: the same event id. */
const upgradeEvent = (overrides: Row = {}) =>
  deliver('checkout.session.completed', 1000, completedSession('cs_new_1', UPGRADE, { amount_total: 700, ...overrides }))

/** A member who pays US$5 a month takes the upgrade: one old subscription on the old customer. */
async function upgradePaid(old: Row[] = [oldSubscription()]) {
  world.profile = { id: USER, paid: true, stripe_customer_id: 'cus_old', stripe_event_created_at: 500, stripe_canceled: false }
  await buy(UPGRADE)
  for (const sub of old) world.subscriptions.set(String(sub.id), sub)
  world.subscriptions.set('sub_new', subscription('sub_new', { metadata: { user_id: USER, tier: 'patron', plan: UPGRADE } }))
  world.stripe = []
  return upgradeEvent()
}

describe('stripe-webhook ends the subscription the offer replaces', () => {
  it('marks the old subscription replaced, then cancels it, after the grant', async () => {
    expect(await upgradePaid()).toEqual({ status: 200, text: 'ok' })
    expect(world.grants).toHaveLength(1)
    expect(called('subscriptions.list')).toEqual([[{ customer: 'cus_old', status: 'all', limit: 20 }]])
    expect(called('subscriptions.update')).toEqual([['sub_old', { metadata: { replaced_by: 'sub_new' } }]])
    expect(called('subscriptions.cancel')).toEqual([['sub_old']])
    const order = world.stripe.map(([name]) => name)
    expect(order.indexOf('subscriptions.update')).toBeLessThan(order.indexOf('subscriptions.cancel'))
    expect(world.subscriptions.get('sub_old')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'sub_new' } })
    expect(world.subscriptions.get('sub_new')).toMatchObject({ status: 'active' })
    expect(world.profile).toMatchObject({ paid: true, tier: 'patron', stripe_customer_id: 'cus_new' })
  })

  it('never lets the end of the replaced subscription take the new membership away', async () => {
    await upgradePaid()
    const ended = world.subscriptions.get('sub_old')!
    // Stripe reports the metadata change and then the cancel, both created after the checkout.
    expect(await deliver('customer.subscription.updated', 1001, { ...ended, status: 'active' })).toEqual({ status: 200, text: 'ok' })
    expect(await deliver('customer.subscription.deleted', 1002, ended)).toEqual({ status: 200, text: 'ok' })
    expect(world.grants).toHaveLength(1)
    expect(world.profile).toMatchObject({ paid: true, tier: 'patron', stripe_customer_id: 'cus_new', stripe_event_created_at: 1000 })
    // Both events still leave their audit row.
    expect(world.attempts.find((row) => row.attempt_key === 'subscription:sub_old')).toMatchObject({ event_type: 'customer.subscription.deleted' })
  })

  it('ignores an event of the replaced subscription that Stripe created before the mark', async () => {
    await upgradePaid()
    // A renewal event in flight: its payload predates the mark, Stripe's current state carries it.
    const stale = subscription('sub_old', { customer: 'cus_old', status: 'active', metadata: { user_id: USER, tier: 'member' } })
    await deliver('customer.subscription.updated', 1003, stale)
    expect(world.grants).toHaveLength(1)
    expect(world.profile).toMatchObject({ tier: 'patron', stripe_customer_id: 'cus_new' })
  })

  it('still ends a membership when a subscription nobody replaced is deleted', async () => {
    world.profile = { id: USER, paid: true, stripe_customer_id: 'cus_new', stripe_event_created_at: 500 }
    await deliver('customer.subscription.deleted', 2000, subscription('sub_new', { status: 'canceled' }))
    expect(world.grants).toHaveLength(1)
    expect(world.profile.paid).toBe(false)
  })

  it('ends a subscription already set to end with its period too: its end would arrive later', async () => {
    await upgradePaid([subscription('sub_old', { customer: 'cus_old', cancel_at_period_end: true, metadata: { user_id: USER, tier: 'member' } })])
    expect(called('subscriptions.cancel')).toEqual([['sub_old']])
  })

  it('touches only this account\'s live subscriptions of the previous customer, never the new one', async () => {
    await upgradePaid([
      subscription('sub_old', { customer: 'cus_old', metadata: { user_id: USER, tier: 'member' } }),
      subscription('sub_over', { customer: 'cus_old', status: 'canceled', metadata: { user_id: USER, tier: 'member' } }),
      subscription('sub_never_paid', { customer: 'cus_old', status: 'incomplete_expired', metadata: { user_id: USER, tier: 'member' } }),
      subscription('sub_stranger', { customer: 'cus_old', metadata: { user_id: OTHER, tier: 'member' } }),
      subscription('sub_unstamped', { customer: 'cus_old', metadata: {} }),
      subscription('sub_elsewhere', { customer: 'cus_unrelated', metadata: { user_id: USER, tier: 'member' } }),
    ])
    expect(called('subscriptions.cancel')).toEqual([['sub_old']])
    expect(called('subscriptions.update')).toEqual([['sub_old', { metadata: { replaced_by: 'sub_new' } }]])
    expect(logs.error).toHaveBeenCalledWith(expect.stringContaining('belongs to another account'), 'sub_stranger')
    expect(logs.error).toHaveBeenCalledWith(expect.stringContaining('belongs to another account'), 'sub_unstamped')
  })

  it('keeps the new subscription when the checkout reused the same customer', async () => {
    world.profile = { id: USER, paid: true, stripe_customer_id: 'cus_old', stripe_event_created_at: 500 }
    await buy(UPGRADE)
    world.subscriptions.set('sub_old', subscription('sub_old', { customer: 'cus_old', metadata: { user_id: USER, tier: 'member' } }))
    world.subscriptions.set('sub_new', subscription('sub_new', { customer: 'cus_old', metadata: { user_id: USER, tier: 'patron', plan: UPGRADE } }))
    await deliver('checkout.session.completed', 1000, completedSession('cs_new_1', UPGRADE, { customer: 'cus_old', amount_total: 700 }))
    expect(called('subscriptions.cancel')).toEqual([['sub_old']])
    expect(world.subscriptions.get('sub_new')?.status).toBe('active')
  })

  it('does nothing for an account that paid no Stripe subscription before', async () => {
    await buy(MEMBER_YEAR)
    world.subscriptions.set('sub_new', subscription('sub_new'))
    world.stripe = []
    await deliver('checkout.session.completed', 1000, completedSession('cs_new_1', MEMBER_YEAR))
    expect(called('subscriptions.list')).toEqual([])
    expect(called('subscriptions.cancel')).toEqual([])
  })

  it('runs again on a resent event without cancelling twice', async () => {
    await upgradePaid()
    world.stripe = []
    await deliver('checkout.session.completed', 1000, completedSession('cs_new_1', UPGRADE, { amount_total: 700 }))
    expect(called('subscriptions.list')).toHaveLength(1)
    expect(called('subscriptions.cancel')).toEqual([])
    expect(world.attempts.some((row) => row.provider_status === 'RAIL_STEP_FAILED')).toBe(false)
  })

  it('ends nothing when the payment was not confirmed', async () => {
    world.profile = { id: USER, paid: true, stripe_customer_id: 'cus_old', stripe_event_created_at: 500 }
    await buy(UPGRADE)
    world.subscriptions.set('sub_old', subscription('sub_old', { customer: 'cus_old', metadata: { user_id: USER, tier: 'member' } }))
    world.subscriptions.set('sub_new', subscription('sub_new', { status: 'incomplete_expired', metadata: { user_id: USER, tier: 'patron', plan: UPGRADE } }))
    world.stripe = []
    await deliver('checkout.session.completed', 1000, completedSession('cs_new_1', UPGRADE, { amount_total: 700 }))
    expect(called('subscriptions.cancel')).toEqual([])
    expect(world.subscriptions.get('sub_old')?.status).toBe('active')
  })
})

describe('stripe-webhook has Stripe resend the event while the previous subscription is alive', () => {
  const RESEND = { status: 503, text: 'previous subscription not ended yet; resend' }
  const OK = { status: 200, text: 'ok' }
  const TAG = '[stripe-black-usd-cancel-old]'
  const stepRows = () => world.attempts.filter((row) => row.attempt_key === `rail:replace-stripe:${USER}:${UPGRADE}`)
  const grantCalls = () => world.rpc.filter(([name]) => name === 'grant_billing_entitlement')
  /** Every subscription a delivery tried to mark or cancel, failed calls included. */
  const touched = () => [...called('subscriptions.update'), ...called('subscriptions.cancel')].map(([id]) => id)
  /** The log lines of the step, each joined into one text. */
  const stepLogs = () => (['log', 'warn', 'error'] as const)
    .flatMap((level) => logs[level].mock.calls)
    .filter(([first]) => String(first).startsWith(TAG))
    .map((line) => line.map(String).join(' '))

  it.each(['subscriptions.list', 'subscriptions.update', 'subscriptions.cancel'])(
    'answers 503 when %s fails, with the grant applied and the step pending; the resent event ends it',
    async (method) => {
      world.stripeFails.add(method)
      expect(await upgradePaid()).toEqual(RESEND)
      // The payment is access already, whatever happens to the old subscription.
      expect(world.grants).toHaveLength(1)
      expect(world.profile).toMatchObject({ paid: true, tier: 'patron', stripe_customer_id: 'cus_new' })
      expect(world.subscriptions.get('sub_old')?.status).toBe('active')
      expect(stepRows()).toEqual([expect.objectContaining({
        provider: 'stripe', user_id: USER, plan: UPGRADE, status: 'error', provider_status: 'RAIL_STEP_FAILED',
        event_type: 'replace-stripe', checkout_id: 'cs_new_1',
      })])
      // The pending row never counts as a purchase or an open charge of the offer.
      expect(world.attempts.filter((row) => row.status === 'approved')).toHaveLength(1)
      expect(logs.error).toHaveBeenCalledWith(`${TAG} answering 503 so Stripe resends the event`, 'evt_checkout.session.completed_1000')

      // Stripe answers again and resends the very same event.
      world.stripeFails.clear()
      expect(await upgradeEvent()).toEqual(OK)
      expect(world.subscriptions.get('sub_old')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'sub_new' } })
      expect(world.subscriptions.get('sub_new')).toMatchObject({ status: 'active', metadata: { plan: UPGRADE } })
      expect(new Set(touched())).toEqual(new Set(['sub_old']))
      // Granted once: the second grant call found its key claimed.
      expect(grantCalls()).toHaveLength(2)
      expect(world.grants).toHaveLength(1)
      expect(world.profile).toMatchObject({ paid: true, tier: 'patron', stripe_customer_id: 'cus_new', stripe_event_created_at: 1000 })
      // The pending row is closed, and it is still no purchase.
      expect(stepRows()).toEqual([expect.objectContaining({ status: 'ignored', provider_status: 'RAIL_STEP_DONE', checkout_id: 'cs_new_1' })])
      expect(world.attempts.filter((row) => row.status === 'approved')).toHaveLength(1)
      expect(world.attempts).toHaveLength(2)
    },
  )

  it('changes nothing when the event arrives again after the step is done', async () => {
    world.stripeFails.add('subscriptions.cancel')
    expect(await upgradePaid()).toEqual(RESEND)
    world.stripeFails.clear()
    expect(await upgradeEvent()).toEqual(OK)
    const before = structuredClone({ attempts: world.attempts, profile: world.profile, subscriptions: [...world.subscriptions] })
    world.stripe = []
    for (let again = 0; again < 3; again++) expect(await upgradeEvent()).toEqual(OK)
    expect(touched()).toEqual([])
    expect(world.grants).toHaveLength(1)
    expect(structuredClone({ attempts: world.attempts, profile: world.profile, subscriptions: [...world.subscriptions] })).toEqual(before)
  })

  it('keeps answering 503 while Stripe keeps failing: one grant, one pending row, the new subscription untouched', async () => {
    world.stripeFails.add('subscriptions.cancel')
    expect(await upgradePaid()).toEqual(RESEND)
    for (let again = 0; again < 4; again++) expect(await upgradeEvent()).toEqual(RESEND)
    expect(grantCalls()).toHaveLength(5)
    expect(world.grants).toHaveLength(1)
    expect(stepRows()).toHaveLength(1)
    expect(new Set(touched())).toEqual(new Set(['sub_old']))
    // Marked on the first delivery, and never marked again.
    expect(called('subscriptions.update')).toEqual([['sub_old', { metadata: { replaced_by: 'sub_new' } }]])
    expect(world.subscriptions.get('sub_new')).toMatchObject({ status: 'active' })
    expect(world.profile).toMatchObject({ paid: true, tier: 'patron' })
  })

  it('leaves the membership alone when the marked old subscription reports in before the resent event cancels it', async () => {
    world.stripeFails.add('subscriptions.cancel')
    expect(await upgradePaid()).toEqual(RESEND)
    // Marked, still alive: its own renewal and its end arrive before Stripe resends the checkout.
    const marked = world.subscriptions.get('sub_old')!
    expect(marked).toMatchObject({ status: 'active', metadata: { replaced_by: 'sub_new' } })
    expect(await deliver('customer.subscription.updated', 1001, structuredClone(marked))).toEqual(OK)
    expect(await deliver('customer.subscription.deleted', 1002, { ...structuredClone(marked), status: 'canceled' })).toEqual(OK)
    expect(world.grants).toHaveLength(1)
    expect(world.profile).toMatchObject({ paid: true, tier: 'patron', stripe_customer_id: 'cus_new', stripe_event_created_at: 1000 })
    world.stripeFails.clear()
    expect(await upgradeEvent()).toEqual(OK)
    expect(called('subscriptions.update')).toHaveLength(1)
    expect(called('subscriptions.cancel')).toEqual([['sub_old'], ['sub_old']])
    expect(world.subscriptions.get('sub_old')?.status).toBe('canceled')
  })

  it('ends the other subscriptions when one fails, and only the one left on the resent event', async () => {
    world.stripeFailsOn.add('subscriptions.cancel:sub_old_a')
    expect(await upgradePaid([oldSubscription('sub_old_a'), oldSubscription('sub_old_b')])).toEqual(RESEND)
    expect(world.subscriptions.get('sub_old_a')?.status).toBe('active')
    expect(world.subscriptions.get('sub_old_b')?.status).toBe('canceled')
    expect(stepRows()[0]).toMatchObject({ provider_status: 'RAIL_STEP_FAILED', error: 'subscription-not-ended:sub_old_a' })
    world.stripeFailsOn.clear()
    world.stripe = []
    expect(await upgradeEvent()).toEqual(OK)
    expect(touched()).toEqual(['sub_old_a'])
    expect(world.subscriptions.get('sub_old_a')).toMatchObject({ status: 'canceled', metadata: { replaced_by: 'sub_new' } })
    expect(world.subscriptions.get('sub_new')?.status).toBe('active')
    expect(stepRows()[0]).toMatchObject({ provider_status: 'RAIL_STEP_DONE' })
  })

  it('never touches the subscription of the offer, even on the customer it shares with the old one', async () => {
    world.profile = { id: USER, paid: true, stripe_customer_id: 'cus_old', stripe_event_created_at: 500 }
    await buy(UPGRADE)
    world.subscriptions.set('sub_old', oldSubscription())
    world.subscriptions.set('sub_new', subscription('sub_new', { customer: 'cus_old', metadata: { user_id: USER, tier: 'patron', plan: UPGRADE } }))
    world.stripe = []
    world.stripeFails.add('subscriptions.update')
    expect(await upgradeEvent({ customer: 'cus_old' })).toEqual(RESEND)
    expect(await upgradeEvent({ customer: 'cus_old' })).toEqual(RESEND)
    world.stripeFails.clear()
    expect(await upgradeEvent({ customer: 'cus_old' })).toEqual(OK)
    // With the old one over, the offer's subscription is the only live one of the customer.
    expect(await upgradeEvent({ customer: 'cus_old' })).toEqual(OK)
    expect(new Set(touched())).toEqual(new Set(['sub_old']))
    expect(world.subscriptions.get('sub_old')?.status).toBe('canceled')
    expect(world.subscriptions.get('sub_new')).toMatchObject({ status: 'active', metadata: { user_id: USER, tier: 'patron', plan: UPGRADE } })
    expect(world.grants).toHaveLength(1)
  })

  it('cancels nothing and takes nothing back when the resent event finds the offer\'s own subscription over', async () => {
    world.stripeFails.add('subscriptions.list')
    expect(await upgradePaid()).toEqual(RESEND)
    world.stripeFails.clear()
    world.subscriptions.get('sub_new')!.status = 'canceled'
    world.stripe = []
    expect(await upgradeEvent()).toEqual(OK)
    // No positive proof of the new subscription: the old one is not ended, and the row stays for a person.
    expect(touched()).toEqual([])
    expect(world.subscriptions.get('sub_old')?.status).toBe('active')
    expect(stepRows()[0]).toMatchObject({ provider_status: 'RAIL_STEP_FAILED' })
    // The event was applied the first time: the same key never turns the membership off.
    expect(world.grants).toHaveLength(1)
    expect(world.profile).toMatchObject({ paid: true, tier: 'patron' })
  })

  it('answers 503 even when the pending row cannot be saved: the resent event is what runs the step again', async () => {
    world.stripeFails.add('subscriptions.cancel')
    world.evidenceUnreachable = true
    expect(await upgradePaid()).toEqual(RESEND)
    expect(world.grants).toHaveLength(1)
    expect(stepRows()).toEqual([])
    expect(logs.warn).toHaveBeenCalledWith(`${TAG} pending row not saved`, 'fetch failed')
    world.stripeFails.clear()
    world.evidenceUnreachable = false
    expect(await upgradeEvent()).toEqual(OK)
    expect(world.subscriptions.get('sub_old')?.status).toBe('canceled')
    expect(stepRows()).toEqual([])
  })

  it('logs every step under one tag with the subscription ids, and nothing personal', async () => {
    const email = 'player@example.invalid'
    // Stripe's own message can quote the request. Only its code and status may be kept.
    world.stripeFailure = () => Object.assign(new Error(`Too many requests for ${email} (cus_old)`), { type: 'StripeRateLimitError', code: 'rate_limit', statusCode: 429 })
    world.stripeFails.add('subscriptions.cancel')
    const failed = await upgradePaid()
    expect(failed).toEqual(RESEND)
    world.stripeFails.clear()
    world.stripeFails.add('subscriptions.list')
    expect(await upgradeEvent()).toEqual(RESEND)
    expect(stepRows()[0].error).toBe('stripe-rate_limit-429')
    world.stripeFails.clear()
    expect(await upgradeEvent()).toEqual(OK)

    const lines = stepLogs()
    expect(lines.find((line) => line.includes('previous subscription NOT ended'))).toContain('"subscription":"sub_old","replacedBy":"sub_new","step":"cancel","reason":"stripe-rate_limit-429"')
    expect(lines.find((line) => line.includes('step pending'))).toContain('"checkout":"cs_new_1","newSubscription":"sub_new","reason":"subscription-not-ended:sub_old"')
    expect(lines.find((line) => line.includes('previous subscription ended'))).toContain('"subscription":"sub_old","replacedBy":"sub_new"')
    expect(lines.find((line) => line.includes('pending step done on a resent event'))).toContain('"newSubscription":"sub_new"')
    expect(lines.filter((line) => line.includes('answering 503'))).toHaveLength(2)
    // Nothing the step logged or answered names the player, the account or the customer.
    const written = [...lines, String(stepRows()[0].error), failed.text].join('\n')
    for (const personal of [email, USER, 'cus_old', 'cus_new', 'Too many requests']) expect(written).not.toContain(personal)
  })

  it('answers 200 for a paid offer that replaces nothing, and for the monthly plan', async () => {
    await buy(MEMBER_YEAR)
    world.subscriptions.set('sub_new', subscription('sub_new'))
    world.stripeFails = new Set(['subscriptions.list', 'subscriptions.update', 'subscriptions.cancel'])
    expect(await deliver('checkout.session.completed', 1000, completedSession('cs_new_1', MEMBER_YEAR))).toEqual(OK)
    expect(await deliver('checkout.session.completed', 1001, completedSession('cs_month', undefined, { amount_total: 500 }))).toEqual(OK)
    expect(stepLogs()).toEqual([])
    expect(world.attempts.some((row) => String(row.attempt_key).startsWith('rail:'))).toBe(false)
  })
})

describe('the Stripe objects of an offer are named by what they charge', () => {
  it('names the yearly price by tier, cycle and amount, and the coupon by plan and discount', () => {
    expect(stripeOffers.stripeOfferPriceLookupKey({ tier: 'member', interval: 'year', renewalCents: 4500 })).toBe(MEMBER_YEAR_KEY)
    expect(stripeOffers.stripeOfferPriceLookupKey({ tier: 'patron', interval: 'year', renewalCents: 18000 })).toBe(PATRON_YEAR_KEY)
    expect(stripeOffers.stripeOfferCouponId({ plan: MEMBER_YEAR, amountCents: 2900, renewalCents: 4500 })).toBe(`${MEMBER_YEAR}-1600`)
    expect(stripeOffers.stripeOfferCouponId({ plan: UPGRADE, amountCents: 700, renewalCents: 1500 })).toBe(`${UPGRADE}-800`)
  })

  it('knows the three USD plans and maps each one to the promo row of its offer', () => {
    expect(stripeOffers.STRIPE_OFFER_PLAN_KEYS).toEqual([MEMBER_YEAR, PATRON_YEAR, UPGRADE])
    expect(stripeOffers.STRIPE_OFFER_PLAN_KEYS.map(stripeOffers.stripeOfferPromoKey))
      .toEqual(['black-2026-member-annual', 'black-2026-patron-annual', 'black-2026-patron-upgrade'])
    for (const value of ['card', 'black-2026-member-annual-card', 'BLACK-2026-MEMBER-ANNUAL-USD', '', null, 5, {}]) {
      expect(stripeOffers.stripeOfferPlanFromRequest(value)).toBeNull()
    }
    // One purchase of an offer in any currency: the three plans of the promo row.
    expect(stripeOffers.promoOfferPlanKeys('black-2026-member-annual')).toEqual([
      'black-2026-member-annual-card', 'black-2026-member-annual-pix', MEMBER_YEAR,
    ])
  })

  it('survives two first checkouts at once: both end on a price and a coupon of the offer', async () => {
    world.prices.delete('price_member_year')
    world.coupons.delete(`${MEMBER_YEAR}-1600`)
    const stripe = new FakeStripe()
    // The other checkout creates both between this one's read and its create.
    const realList = stripe.prices.list
    let listed = 0
    stripe.prices.list = async (params: Row) => {
      const result = await realList(params)
      if (listed++ === 0) world.prices.set('price_winner', { id: 'price_winner', active: true, currency: 'usd', unit_amount: 4500, recurring: { interval: 'year' }, lookup_key: MEMBER_YEAR_KEY })
      return result
    }
    const realRetrieve = stripe.coupons.retrieve
    let read = 0
    stripe.coupons.retrieve = async (id: string) => {
      try { return await realRetrieve(id) } finally {
        if (read++ === 0) world.coupons.set(id, { id, valid: true, amount_off: 1600, percent_off: null, currency: 'usd', duration: 'once' })
      }
    }
    const offer = stripeOffers.stripeOfferQuoteOf(quote(MEMBER_YEAR), MEMBER_YEAR)!
    const price = await stripeOffers.resolveStripeOfferPrice(stripe as unknown as stripeOffers.StripeOfferApi, offer, {})
    const coupon = await stripeOffers.resolveStripeOfferCoupon(stripe as unknown as stripeOffers.StripeOfferApi, offer)
    // The price: a second one at the same amount, which now holds the key. The winner's session keeps its own.
    expect(price).toMatchObject({ unit_amount: 4500, currency: 'usd', recurring: { interval: 'year' }, lookup_key: MEMBER_YEAR_KEY })
    expect(world.prices.get('price_winner')).toMatchObject({ unit_amount: 4500, active: true })
    // The coupon: its id is taken, so the create is refused and the winner's coupon is read.
    expect(coupon.id).toBe(`${MEMBER_YEAR}-1600`)
    expect(called('coupons.create')).toHaveLength(1)
    expect(world.coupons.size).toBe(3)
  })

  it('answers that the price could not be confirmed when Stripe cannot be asked, without its error text', async () => {
    world.stripeFails.add('prices.list')
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    expect(called('checkout.sessions.create')).toEqual([])
    expect(logs.error).toHaveBeenCalledWith('[create-checkout] usd offer price not confirmed', MEMBER_YEAR, 'stripe-api_error')
    world.stripeFails = new Set(['coupons.retrieve'])
    expect(await buy(MEMBER_YEAR)).toEqual({ status: 503, body: { error: 'billing-promo-misconfigured' } })
    expect(called('checkout.sessions.create')).toEqual([])
  })
})
