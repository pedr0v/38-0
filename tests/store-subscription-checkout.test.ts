// A store subscription blocks the website plans at the checkouts (0184). The real create-checkout,
// asaas-checkout and woovi-checkout entrypoints run here; only the database, Stripe and the provider
// HTTP are fakes. The SQL rule itself (membership_store_subscription_renews, the Pix claim, the card
// offer) is covered by supabase/tests/store-subscription.sql.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasPromoInvoice from '../supabase/functions/_shared/asaasPromoInvoice'
import * as billing from '../supabase/functions/_shared/billing'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as sentry from '../supabase/functions/_shared/sentry'
import * as cardCheckouts from '../supabase/functions/_shared/cardCheckouts'
import * as checkoutEligibility from '../supabase/functions/_shared/checkoutEligibility'
import * as membership from '../supabase/functions/_shared/membership'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as roomGift from '../supabase/functions/_shared/roomGift'
import * as stripeOffers from '../supabase/functions/_shared/stripeOffers'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

type Row = Record<string, unknown>
type RpcAnswer = { data: unknown; error: { code: string; message: string } | null }

const env: Record<string, string> = {
  ASAAS_API_KEY: 'asaas-test-key',
  STRIPE_SECRET_KEY: 'stripe-test-key',
  STRIPE_PATRON_PRICE_BRL: 'price_patron_brl',
  STRIPE_PATRON_PRICE_USD: 'price_patron_usd',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}
// The shared helpers read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => env[name] } }

const userId = '00000000-0000-4000-8000-000000000184'
const STORE = 'billing-store-subscription-active'

function edgeHandler(entry: string, db: unknown, modules: Record<string, unknown>) {
  let handler!: (request: Request) => Promise<Response>
  const source = readFileSync(resolve(__dirname, `../supabase/functions/${entry}/index.ts`), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const imports: Record<string, unknown> = { 'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db }, '../_shared/sentry.ts': sentry, ...modules }
  new Function('require', 'exports', 'Deno', compiled)(
    (name: string) => { if (!(name in imports)) throw new Error(`Unexpected dependency ${name}`); return imports[name] },
    {},
    { env: { get: (name: string) => env[name] }, serve: (value: typeof handler) => { handler = value } },
  )
  return handler
}

/**
 * The database as the checkouts see it. `refusal` is what membership_checkout_ineligibility answers
 * for the account (or `{ error }` when the call fails); `claimError` is what the Pix claim raises.
 */
function database(answers: { refusal?: string | null | { error: string }; claimError?: string } = {}) {
  const rows: Row[] = []
  const writes: string[] = []
  const rpc = vi.fn<(name: string, args?: Row) => Promise<RpcAnswer>>(async (name) => {
    if (name === 'membership_checkout_ineligibility') {
      const refusal = answers.refusal ?? null
      if (refusal && typeof refusal === 'object') return { data: null, error: { code: '42883', message: refusal.error } }
      return { data: refusal, error: null }
    }
    if (name === 'claim_woovi_checkout_attempt' && answers.claimError) {
      return { data: null, error: { code: 'P0001', message: answers.claimError } }
    }
    return { data: true, error: null }
  })
  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = []
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query },
      in: (key: string, values: unknown[]) => { filters.push((row) => values.includes(row[key])); return query },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => ({
        data: table === 'profiles' ? { paid_until: null, patron_until: null } : rows.find((row) => filters.every((test) => test(row))) ?? null,
        error: null,
      }),
      update: () => query,
      upsert: async (row: Row) => { writes.push(table); if (table === 'billing_attempts') rows.push(row); return { error: null } },
      then: (done: (value: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: [], error: null }).then(done),
    }
    return query
  }
  const auth = { getUser: async () => ({ data: { user: { id: userId, email: 'store@example.invalid' } } }) }
  return { rows, writes, rpc, from, auth }
}

/** Asaas and Woovi over the global fetch. Every call is recorded; a checkout always opens. */
function providers() {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    calls.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`)
    if (url.origin === 'https://api.asaas.com' && url.pathname === '/v3/checkouts') {
      return Response.json({ id: 'chk_new', link: 'https://www.asaas.com/checkoutSession/show?id=chk_new' })
    }
    return Response.json({ error: 'unexpected call' }, { status: 599 })
  }))
  return calls
}

/** Stripe as create-checkout uses it: a price read and a Checkout session. */
function stripe() {
  const calls: string[] = []
  class FakeStripe {
    prices = {
      retrieve: async (id: string) => {
        calls.push(`prices.retrieve ${id}`)
        return id === 'price_patron_usd'
          ? { id, active: true, currency: 'usd', unit_amount: 1500, recurring: { interval: 'month' } }
          : { id, active: true, currency: 'usd', unit_amount: 500, recurring: { interval: 'month' } }
      },
    }
    checkout = {
      sessions: {
        create: async () => {
          calls.push('checkout.sessions.create')
          return { id: 'cs_test_184', url: 'https://checkout.stripe.com/c/pay/cs_test_184', status: 'open' }
        },
      },
    }
  }
  return { calls, module: { __esModule: true, default: FakeStripe } }
}

function asaasCheckout(db: unknown) {
  return edgeHandler('asaas-checkout', db, {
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
  })
}

function stripeCheckout(db: unknown, stripeModule: unknown) {
  return edgeHandler('create-checkout', db, {
    'https://esm.sh/stripe@14.25.0?target=deno': stripeModule,
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/checkoutEligibility.ts': checkoutEligibility,
    '../_shared/membership.ts': membership,
    '../_shared/stripeOffers.ts': stripeOffers,
  })
}

function pixCheckout(db: unknown, apiRequest: unknown) {
  return edgeHandler('woovi-checkout', db, {
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
    '../_shared/roomGift.ts': roomGift,
    '../_shared/errorLabel.ts': errorLabel,
    '../_shared/woovi.ts': { ...woovi, wooviApiRequest: apiRequest },
  })
}

const post = (url: string, body: Row) => new Request(url, { method: 'POST', body: JSON.stringify(body) })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('asaas-checkout asks the database before it opens a card checkout', () => {
  it.each(['patron-card', 'card', 'card-annual'])('refuses %s to an account whose store subscription renews, with no Asaas call', async (plan) => {
    const db = database({ refusal: STORE })
    const calls = providers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await asaasCheckout(db)(post('https://example.invalid/asaas-checkout', { plan, origin: 'https://38zero.com.br' }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: STORE })
    expect(db.rpc).toHaveBeenCalledWith('membership_checkout_ineligibility', { p_user_id: userId, p_plan: plan })
    expect(calls).toEqual([])
    expect(db.writes).toEqual([])
    expect(warn).toHaveBeenCalledWith('[asaas-checkout] plan refused', STORE)
  })

  it('opens the checkout when the database has nothing against the plan', async () => {
    const db = database({ refusal: null })
    const calls = providers()
    const response = await asaasCheckout(db)(post('https://example.invalid/asaas-checkout', { plan: 'patron-card', origin: 'https://38zero.com.br' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_new' })
    expect(calls).toEqual(['POST https://api.asaas.com/v3/checkouts'])
    expect(db.rows[0]).toMatchObject({ attempt_key: 'checkout:chk_new', plan: 'patron-card', tier: 'patron', status: 'started' })
  })

  it('never lets a failed check block the sale, and leaves a log line', async () => {
    const db = database({ refusal: { error: 'function public.membership_checkout_ineligibility does not exist' } })
    const calls = providers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await asaasCheckout(db)(post('https://example.invalid/asaas-checkout', { plan: 'card', origin: 'https://38zero.com.br' }))
    expect(response.status).toBe(200)
    expect(calls).toEqual(['POST https://api.asaas.com/v3/checkouts'])
    expect(warn).toHaveBeenCalledWith('[asaas-checkout] checkout eligibility check failed', '42883')
  })

  it('leaves the offer plans to membership_card_offer, which already runs the same rules', async () => {
    const db = database({ refusal: STORE })
    db.rpc.mockImplementation(async (name: string) => name === 'membership_card_offer'
      ? { data: null, error: { code: '22023', message: 'billing-plan-not-eligible' } }
      : { data: STORE, error: null })
    const calls = providers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await asaasCheckout(db)(post('https://example.invalid/asaas-checkout', {
      plan: 'black-2026-member-annual-card', origin: 'https://38zero.com.br',
    }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-plan-not-eligible' })
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['membership_card_offer'])
    expect(calls).toEqual([])
  })

  // membership_card_offer answers with the store before the offer rules, which would refuse a store
  // account by its rail without saying why. The player must read where the plan changes, not that the
  // offer price could not be confirmed.
  it.each(['black-2026-member-annual-card', 'black-2026-patron-annual-card', 'black-2026-patron-upgrade-card', 'patron-card-annual'])(
    'passes the store answer of the card offer %s on as 409, with no Asaas call',
    async (plan) => {
      const db = database()
      db.rpc.mockImplementation(async (name: string) => name === 'membership_card_offer'
        ? { data: null, error: { code: '22023', message: STORE } }
        : { data: null, error: null })
      const calls = providers()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      const response = await asaasCheckout(db)(post('https://example.invalid/asaas-checkout', { plan, origin: 'https://38zero.com.br' }))
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ error: STORE })
      expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['membership_card_offer'])
      expect(calls).toEqual([])
      expect(db.writes).toEqual([])
      expect(warn).toHaveBeenCalledWith('[asaas-checkout] offer refused', STORE)
      expect(error).not.toHaveBeenCalled()
    },
  )
})

describe('create-checkout asks the database before it opens a Stripe checkout', () => {
  const request = (plan: string, price: string) => post('https://example.invalid/create-checkout', {
    plan, price, origin: 'https://38nil.fun', billingCountry: 'US',
  })

  it.each([['patron-card', 'price_patron_usd'], ['card', 'price_1TmjB87fuZAQBdw8BtAbiRTJ']])(
    'refuses %s to an account whose store subscription renews, before any Stripe call',
    async (plan, price) => {
      const db = database({ refusal: STORE })
      const fake = stripe()
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const response = await stripeCheckout(db, fake.module)(request(plan, price))
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ error: STORE })
      expect(db.rpc).toHaveBeenCalledWith('membership_checkout_ineligibility', { p_user_id: userId, p_plan: plan })
      expect(fake.calls).toEqual([])
      expect(db.writes).toEqual([])
    },
  )

  it('opens the session when the database has nothing against the plan', async () => {
    const db = database({ refusal: null })
    const fake = stripe()
    const response = await stripeCheckout(db, fake.module)(request('patron-card', 'price_patron_usd'))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://checkout.stripe.com/c/pay/cs_test_184' })
    expect(fake.calls).toEqual(['prices.retrieve price_patron_usd', 'checkout.sessions.create'])
    expect(db.rows[0]).toMatchObject({ attempt_key: 'checkout:cs_test_184', plan: 'patron-card', tier: 'patron' })
  })

  it('never lets a failed check block the sale, and leaves a log line', async () => {
    const db = database({ refusal: { error: 'timeout' } })
    const fake = stripe()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await stripeCheckout(db, fake.module)(request('patron-card', 'price_patron_usd'))
    expect(response.status).toBe(200)
    expect(fake.calls).toEqual(['prices.retrieve price_patron_usd', 'checkout.sessions.create'])
    expect(warn).toHaveBeenCalledWith('[create-checkout] checkout eligibility check failed', '42883')
  })
})

describe('woovi-checkout passes the claim refusal on to the player', () => {
  it('answers 409 with the reason, and never calls Woovi', async () => {
    const db = database({ claimError: STORE })
    const provider = vi.fn()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await pixCheckout(db, provider)(post('https://example.invalid/woovi-checkout', {
      plan: 'patron-pix', attemptId: '00000000-0000-4000-8000-0000000001a4',
    }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: STORE })
    expect(provider).not.toHaveBeenCalled()
  })
})
