// The Black Friday card plans bill a promo price once and renew on a full-price plan. Asaas refuses
// to change the price of a card subscription once one of its invoices is paid (production,
// 17/11/2026), so asaas-checkout no longer sells them through the hosted Checkout: it creates the
// subscription itself, puts the renewal price on it while its first invoice is unpaid, and sends the
// buyer to that invoice, which keeps the promo price (supabase/functions/_shared/asaasPromoInvoice.ts).
//
// The real asaas-checkout and asaas-reconcile entrypoints and the shared code run here; only the
// database and the provider HTTP are fakes. The SQL side and the grant of the paid invoice run
// against the db:verify database in tests/deno/blackFridayBillingDb.ts.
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
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import { closePromoInvoice, promoPayerOf, validCpfCnpj } from '../supabase/functions/_shared/asaasPromoInvoice'
import { moveToRenewalPrice } from '../supabase/functions/_shared/membershipRails'
import { PROMO_INVOICE_TTL_MS, sweepPromoInvoices } from '../supabase/functions/_shared/promoCharges'
import { fakeAsaasInvoices, PAID_INVOICE_REFUSAL } from './asaas-invoice-fake'
import { loadEdgeFunction } from './edge-function'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

type Row = Record<string, unknown>
type FakeDb = { attempt: (key: string) => Row | undefined }
type FakeProvider = { subscriptions: Map<string, Row>; payments: Map<string, Row> }

const ENV: Record<string, string | undefined> = {
  ASAAS_API_KEY: 'asaas-test-key',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}
// The shared helpers read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => ENV[name] } }

const USER = '00000000-0000-4000-8000-000000000094'
const EMAIL = 'bf@example.invalid'
// Documents with valid check digits that belong to nobody.
const CPF = '52998224725'
const CNPJ = '11222333000181'
const PAYER = { name: 'Maria Souza Lima', cpfCnpj: CPF }
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

/** The three promo card plans: what the buyer pays now, and what the subscription renews on. */
const PLANS = [
  { plan: 'black-2026-member-annual-card', promo: 59, renewal: 90, renewalPlan: 'card-annual', cycle: 'YEARLY', tier: 'member' },
  { plan: 'black-2026-patron-annual-card', promo: 179, renewal: 360, renewalPlan: 'patron-card-annual', cycle: 'YEARLY', tier: 'patron' },
  { plan: 'black-2026-patron-upgrade-card', promo: 15, renewal: 30, renewalPlan: 'patron-card', cycle: 'MONTHLY', tier: 'patron' },
] as const
const MEMBER = PLANS[0]
const UPGRADE = PLANS[2]

/** The database as the checkout, the reconcile and the shared code see it. */
function database(options: { customerId?: string; open?: Row | null; recordError?: string; linkFails?: boolean } = {}) {
  const attempts: Row[] = []
  const sessions: Row[] = []
  const grants: Row[] = []
  const upsertAttempt = (row: Row) => {
    const existing = attempts.find((item) => item.provider === row.provider && item.attempt_key === row.attempt_key)
    const now = new Date().toISOString()
    if (existing) Object.assign(existing, row)
    else attempts.push({ created_at: now, updated_at: now, ...row })
  }
  const rpc = vi.fn(async (name: string, args: Row = {}): Promise<{ data: unknown; error: { code: string; message: string } | null }> => {
    if (name === 'membership_card_offer') {
      const plan = PLANS.find((item) => item.plan === args.p_plan) ?? MEMBER
      return { data: { plan: plan.plan, amount: plan.promo, tier: plan.tier, replaces: {}, open: options.open ?? null }, error: null }
    }
    if (name === 'record_card_offer_checkout') {
      if (options.recordError) return { data: null, error: { code: '22023', message: options.recordError } }
      const plan = PLANS.find((item) => item.plan === args.p_plan) ?? MEMBER
      upsertAttempt({
        provider: 'asaas', attempt_key: `checkout:${args.p_checkout_id}`, user_id: args.p_user_id, email: args.p_email,
        checkout_id: args.p_checkout_id, plan: args.p_plan, status: 'started', provider_status: 'CHECKOUT_CREATED',
        amount: plan.promo, context: { checkoutUrl: args.p_checkout_url },
      })
      return { data: true, error: null }
    }
    if (name === 'grant_asaas_payment') {
      const fresh = !grants.some((grant) => grant.p_payment_id === args.p_payment_id)
      if (fresh) grants.push(args)
      return { data: fresh, error: null }
    }
    return { data: null, error: null }
  })
  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = []
    let mutation: Row | undefined
    let ordered: [string, boolean] | undefined
    let max: number | undefined
    const source = table === 'billing_attempts' ? attempts : table === 'asaas_checkout_sessions' ? sessions : []
    const matches = () => {
      const hit = source.filter((row) => filters.every((test) => test(row)))
      if (ordered) hit.sort((a, b) => String(a[ordered![0]] ?? '').localeCompare(String(b[ordered![0]] ?? '')) * (ordered![1] ? 1 : -1))
      return max === undefined ? hit : hit.slice(0, max)
    }
    const profile = { id: USER, paid_until: null, patron_until: null, asaas_customer_id: options.customerId ?? null, pending_plan_change: null }
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query },
      in: (key: string, values: unknown[]) => { filters.push((row) => values.includes(row[key])); return query },
      is: (key: string, value: null) => { filters.push((row) => (row[key] ?? null) === value); return query },
      order: (key: string, order: { ascending?: boolean } = {}) => { ordered = [key, order.ascending !== false]; return query },
      limit: (count: number) => { max = count; return query },
      maybeSingle: async () => ({ data: table === 'profiles' ? profile : matches()[0] ?? null, error: null }),
      update: (row: Row) => { mutation = row; return query },
      upsert: async (row: Row) => {
        if (table === 'billing_attempts') upsertAttempt(row)
        if (table === 'asaas_checkout_sessions') sessions.push(row)
        return { error: null }
      },
      // Like PostgREST, an update answers with the rows it changed.
      then: (done: (value: { data: Row[] | null; error: { code: string } | null }) => unknown) => {
        if (mutation && table === 'billing_attempts' && options.linkFails && 'payment_id' in mutation) {
          return Promise.resolve({ data: null, error: { code: '57014' } }).then(done)
        }
        const hit = matches()
        if (mutation) hit.forEach((row) => Object.assign(row, mutation))
        return Promise.resolve({ data: hit, error: null }).then(done)
      },
    }
    return query
  }
  const auth = { getUser: async () => ({ data: { user: { id: USER, email: EMAIL } } }) }
  const attempt = (key: string) => attempts.find((row) => row.attempt_key === key)
  return { attempts, sessions, grants, rpc, from, auth, attempt, client: { rpc, from } as unknown as billing.BillingDbClient }
}

/** Asaas over the global fetch: the invoice endpoints, the hosted Checkout and nothing else. */
function asaas() {
  const invoices = fakeAsaasInvoices()
  const hosted: string[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const answered = await invoices.handle(input, init)
    if (answered) return answered
    const url = new URL(String(input instanceof Request ? input.url : input))
    const method = init?.method ?? 'GET'
    hosted.push(`${method} ${url.pathname}`)
    if (url.pathname === '/v3/checkouts' && method === 'POST') {
      return Response.json({ id: 'chk_hosted', link: 'https://www.asaas.com/checkoutSession/show?id=chk_hosted' })
    }
    const cancel = url.pathname.match(/^\/v3\/checkouts\/([^/]+)\/cancel$/)
    if (cancel && method === 'POST') return Response.json({ id: cancel[1], status: 'CANCELED' })
    return Response.json({ error: 'unexpected call' }, { status: 599 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { ...invoices, hosted, deps: { asaasApiKey: 'asaas-test-key', fetchImpl: fetchMock as unknown as typeof fetch } }
}

function checkoutHandler(db: unknown, env: Record<string, string | undefined> = {}) {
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
  }, { ...ENV, ...env })
}

const post = (body: Row = {}) => new Request('https://functions.example.invalid/asaas-checkout', {
  method: 'POST', body: JSON.stringify({ plan: MEMBER.plan, origin: 'https://38zero.com.br', ...body }),
})

/** Everything the code logged, as text, so a test can prove what never reaches a log. */
function logged(): () => string {
  const spies = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
  return () => spies.flatMap((spy) => spy.mock.calls).map((args) => args.map(String).join(' ')).join('\n')
}

let printed: () => string
beforeEach(() => { printed = logged() })

/** The reason a failed attempt leaves on record and in the log. */
function expectFailureOnRecord(db: FakeDb, reason: string, plan: string = MEMBER.plan) {
  const evidence = db.attempt(`promo-invoice:${USER}:${plan}`)
  expect(evidence).toMatchObject({ status: 'ignored', provider_status: 'PROMO_INVOICE_FAILED', plan, user_id: USER })
  expect(String(evidence?.error)).toContain(reason)
  expect(printed()).toContain('[asaas-checkout] promo invoice not opened')
}

/** What a failed attempt must leave: no subscription, no payable invoice, and the reason on record. */
function expectRemoved(provider: FakeProvider, db: FakeDb, reason: string, plan: string = MEMBER.plan) {
  expect(provider.subscriptions.size).toBeGreaterThan(0)
  expect([...provider.subscriptions.values()].every((subscription) => subscription.deleted === true)).toBe(true)
  expect([...provider.payments.values()].every((payment) => payment.deleted === true)).toBe(true)
  expectFailureOnRecord(db, reason, plan)
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('asaas-checkout sells a promo card plan as an invoice whose subscription already renews at full price', () => {
  it.each(PLANS)('$plan: the buyer is sent to a pending invoice of R$ $promo while the subscription holds R$ $renewal', async (offer) => {
    const db = database()
    const provider = asaas()
    const response = await checkoutHandler(db)(post({ plan: offer.plan, payerForm: true, payer: PAYER }))
    expect(response.status).toBe(200)
    const [subscription] = [...provider.subscriptions.values()]
    const [invoice, ...later] = [...provider.payments.values()]
    expect(await response.json()).toEqual({ url: invoice.invoiceUrl })
    // Read at Asaas before any payment: the invoice is the promo price, the subscription the renewal one.
    expect(invoice).toMatchObject({ subscription: subscription.id, value: offer.promo, status: 'PENDING', deleted: false })
    expect(subscription).toMatchObject({ value: offer.renewal, cycle: offer.cycle, billingType: 'CREDIT_CARD', deleted: false })
    expect(subscription.description).toBe(brPlans.BR_CHECKOUT_PLANS[offer.renewalPlan].itemDescription)
    expect(invoice.description).toBe(brPlans.BR_CHECKOUT_PLANS[offer.plan].itemDescription)
    // A yearly plan has that one invoice. The monthly one is born with next month's too, and that
    // one already carries the renewal price.
    expect(later.map((item) => [item.value, item.status])).toEqual(offer.cycle === 'MONTHLY' ? [[offer.renewal, 'PENDING']] : [])
    expect(provider.calls).toEqual([
      'POST /v3/customers',
      'POST /v3/subscriptions',
      'GET /v3/payments',
      `PUT /v3/subscriptions/${subscription.id}`,
      `GET /v3/subscriptions/${subscription.id}`,
      'GET /v3/payments',
      ...later.flatMap((item) => [`PUT /v3/payments/${item.id}`, 'GET /v3/payments']),
    ])
    // The hosted Checkout, which charges in the same step it creates the subscription, is not used.
    expect(provider.hosted).toEqual([])
    // The subscription is created at the promo price, so no invoice above it ever exists, and the
    // price change leaves the invoice Asaas already generated alone.
    expect(provider.sent[1].body).toMatchObject({ value: offer.promo, cycle: offer.cycle, externalReference: USER,
      callback: { successUrl: 'https://38zero.com.br/?paid=1', autoRedirect: true } })
    expect(provider.sent[2].body).toEqual({
      value: offer.renewal, description: brPlans.BR_CHECKOUT_PLANS[offer.renewalPlan].itemDescription, updatePendingPayments: false,
    })
  })

  it('records the invoice under the lock of the offer, with what the webhook needs to map its payment', async () => {
    const db = database()
    const provider = asaas()
    await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    const [subscription] = [...provider.subscriptions.values()]
    const [invoice] = [...provider.payments.values()]
    expect(db.rpc).toHaveBeenCalledWith('record_card_offer_checkout', {
      p_user_id: USER, p_plan: MEMBER.plan, p_checkout_id: subscription.id, p_email: EMAIL,
      p_checkout_url: invoice.invoiceUrl, p_replaces: null,
    })
    expect(db.attempt(`checkout:${subscription.id}`)).toMatchObject({
      user_id: USER, plan: MEMBER.plan, status: 'started', checkout_id: subscription.id, subscription_id: subscription.id,
      payment_id: invoice.id, customer_id: subscription.customer, event_type: 'PROMO_INVOICE', amount: 59,
    })
    expect(db.sessions).toEqual([{ checkout_id: subscription.id, user_id: USER }])
    // The payment of an invoice carries no checkout: the account and the plan come from these rows.
    const ids = { paymentId: String(invoice.id), subscriptionId: String(subscription.id) }
    expect(await membership.resolveBillingUser(db.client, 'asaas', ids)).toBe(USER)
    expect((await membership.resolveBillingPlan(db.client, 'asaas', { ...ids, amount: 59, method: 'card' })).key).toBe(MEMBER.plan)
  })

  it('registers the payer at Asaas and keeps the name and the document out of the database and the logs', async () => {
    const db = database()
    const provider = asaas()
    await checkoutHandler(db)(post({ payerForm: true, payer: { name: '  Maria   Souza Lima ', cpfCnpj: '529.982.247-25' } }))
    expect(provider.sent[0]).toEqual({ call: 'POST /v3/customers', body: { name: PAYER.name, cpfCnpj: CPF, email: EMAIL, externalReference: USER } })
    const stored = JSON.stringify([db.attempts, db.sessions, db.rpc.mock.calls])
    for (const secret of [CPF, '529.982.247-25', 'Maria', 'Souza']) {
      expect(stored).not.toContain(secret)
      expect(printed()).not.toContain(secret)
    }
    expect(printed()).toContain('[asaas-promo-invoice] opened')
  })

  it('uses the Asaas customer the account already has, and asks for no payer', async () => {
    const db = database({ customerId: 'cus_known' })
    const provider = asaas()
    provider.customers.set('cus_known', { id: 'cus_known' })
    const response = await checkoutHandler(db)(post({ payerForm: true }))
    expect(response.status).toBe(200)
    expect(provider.calls[0]).toBe('POST /v3/subscriptions')
    expect(provider.sent[0].body.customer).toBe('cus_known')
    expect([...provider.subscriptions.values()][0].value).toBe(90)
  })

  it('asks who pays before it touches anything, when the account has no Asaas customer and the page can ask', async () => {
    const correlation = `${USER}:00000000-0000-4000-8000-0000000000a1`
    const db = database({ open: { provider: 'woovi', attemptKey: `attempt:${correlation}`, plan: 'black-2026-member-annual-pix',
      checkoutId: correlation, paymentId: 'charge-open', status: 'started' } })
    const provider = asaas()
    const response = await checkoutHandler(db)(post({ payerForm: true }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-payer-required' })
    // The Pix QR of the offer the buyer still has open is not closed for a form that may be abandoned.
    expect(provider.calls).toEqual([])
    expect(provider.hosted).toEqual([])
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['membership_card_offer'])
  })

  it('keeps the hosted checkout for a page loaded before this shipped, which cannot ask who pays', async () => {
    const db = database()
    const provider = asaas()
    const response = await checkoutHandler(db)(post())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_hosted' })
    expect(provider.calls).toEqual([])
    expect(provider.hosted).toEqual(['POST /v3/checkouts'])
    expect(printed()).toContain('promo card plan on the hosted checkout: the page cannot ask for the payer')
  })

  it.each([
    ['a CPF with wrong check digits', { name: PAYER.name, cpfCnpj: '52998224724' }],
    ['a document that is neither a CPF nor a CNPJ', { name: PAYER.name, cpfCnpj: '1234567' }],
    ['a repeated digit', { name: PAYER.name, cpfCnpj: '11111111111' }],
    ['no name', { name: '  ', cpfCnpj: CPF }],
    ['a name without a letter', { name: '12345', cpfCnpj: CPF }],
    ['something that is not a payer', 'Maria'],
  ])('refuses %s before any provider call', async (_label, payer) => {
    const db = database()
    const provider = asaas()
    const response = await checkoutHandler(db)(post({ payerForm: true, payer }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'billing-payer-invalid' })
    expect(provider.calls).toEqual([])
    expect(provider.hosted).toEqual([])
  })

  it('tells the buyer to check the document when Asaas refuses the customer, and opens nothing', async () => {
    const db = database()
    const provider = asaas()
    provider.refuse.customer = true
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'billing-payer-invalid' })
    expect(provider.calls).toEqual(['POST /v3/customers'])
    expect(provider.hosted).toEqual([])
    expect(provider.subscriptions.size).toBe(0)
  })

  it('still opens the invoice when Asaas refuses the return address, without it', async () => {
    const db = database()
    const provider = asaas()
    provider.refuse.callback = true
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(200)
    expect(provider.calls.slice(0, 3)).toEqual(['POST /v3/customers', 'POST /v3/subscriptions', 'POST /v3/subscriptions'])
    expect(provider.sent[2].body).not.toHaveProperty('callback')
    expect([...provider.subscriptions.values()]).toHaveLength(1)
    expect([...provider.subscriptions.values()][0].value).toBe(90)
    expect(printed()).toContain('return address refused')
  })
})

describe('asaas-checkout when Asaas refuses a step of the invoice (unproven on the production account)', () => {
  it('removes the subscription and keeps the sale on the hosted checkout when the renewal price is refused', async () => {
    const db = database()
    const provider = asaas()
    provider.refuse.priceChange = true
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_hosted' })
    const subscriptionId = [...provider.subscriptions.keys()][0]
    expect(provider.calls.at(-1)).toBe(`DELETE /v3/subscriptions/${subscriptionId}`)
    expect(provider.hosted).toEqual(['POST /v3/checkouts'])
    // The reason Asaas gave stays on the record, so the first real sale tells whether the path works.
    expectRemoved(provider, db, `asaas-subscription-update-http-400 | ${PAID_INVOICE_REFUSAL.code}: ${PAID_INVOICE_REFUSAL.description}`)
    // The hosted checkout is recorded as before; its renewal price is the pending step of membershipRails.
    expect(db.rpc).toHaveBeenCalledWith('record_card_offer_checkout', expect.objectContaining({ p_checkout_id: 'chk_hosted' }))
    expect(printed()).toContain('promo card plan on the hosted checkout: the invoice path failed')
  })

  it('sells nothing at all in strict mode when the renewal price is refused', async () => {
    const db = database()
    const provider = asaas()
    provider.refuse.priceChange = true
    const response = await checkoutHandler(db, { ASAAS_PROMO_INVOICE: 'strict' })(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'billing-offer-check-failed' })
    expect(provider.hosted).toEqual([])
    expectRemoved(provider, db, 'asaas-subscription-update-http-400')
  })

  it.each([
    ['accepts the price change and keeps the old price', 'priceChangeIgnored', 'asaas-subscription-value-unchanged'],
    ['moves the pending invoice to the renewal price too', 'priceChangeReachesInvoice', 'asaas-first-invoice-changed'],
    ['generates no first invoice', 'noFirstInvoice', 'asaas-first-invoice-missing'],
  ] as const)('never hands out an invoice when Asaas %s', async (_label, quirk, reason) => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const db = database()
    const provider = asaas()
    provider.quirks[quirk] = true
    const pending = checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    await vi.runAllTimersAsync()
    const response = await pending
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_hosted' })
    expectRemoved(provider, db, reason)
  })

  it('opens nothing else while a subscription it could not remove is still at Asaas, and leaves it for the sweep', async () => {
    const db = database()
    const provider = asaas()
    provider.refuse.priceChange = true
    provider.refuse.remove = true
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-pending' })
    expect(provider.hosted).toEqual([])
    const subscriptionId = [...provider.subscriptions.keys()][0]
    expect(db.attempt(`checkout:${subscriptionId}`)).toMatchObject({
      status: 'started', user_id: USER, plan: MEMBER.plan, checkout_id: subscriptionId, subscription_id: subscriptionId,
      event_type: 'PROMO_INVOICE', provider_status: 'INVOICE_ORPHAN',
    })
  })

  it('keeps the sale on the hosted checkout when Asaas refuses the subscription itself', async () => {
    const db = database()
    const provider = asaas()
    provider.refuse.subscription = true
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_hosted' })
    expect(provider.subscriptions.size).toBe(0)
    expect(String(db.attempt(`promo-invoice:${USER}:${MEMBER.plan}`)?.error)).toContain('asaas-subscription-http-400')
  })

  it('removes the invoice again when the database finds another charge of the offer open', async () => {
    const db = database({ recordError: 'billing-promo-pending' })
    const provider = asaas()
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-pending' })
    expect([...provider.subscriptions.values()][0].deleted).toBe(true)
    expect([...provider.payments.values()][0].deleted).toBe(true)
    expect(provider.hosted).toEqual([])
  })

  it('removes the invoice again when its link to the account cannot be saved', async () => {
    const db = database({ linkFails: true })
    const provider = asaas()
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'checkout-link-not-saved' })
    expect([...provider.subscriptions.values()][0].deleted).toBe(true)
    expect(db.sessions).toEqual([])
  })

  it('goes straight to the hosted checkout with the switch off', async () => {
    const db = database()
    const provider = asaas()
    const response = await checkoutHandler(db, { ASAAS_PROMO_INVOICE: 'off' })(post({ payerForm: true, payer: PAYER }))
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_hosted' })
    expect(provider.calls).toEqual([])
  })

  it('leaves the annual Patrono plan, which has one price, on the hosted checkout', async () => {
    const db = database()
    const answer = db.rpc.getMockImplementation()!
    db.rpc.mockImplementation(async (name: string, args: Row = {}) => name === 'membership_card_offer'
      ? { data: { plan: 'patron-card-annual', amount: 360, tier: 'patron', replaces: {}, open: null }, error: null }
      : answer(name, args))
    const provider = asaas()
    const response = await checkoutHandler(db)(post({ plan: 'patron-card-annual', payerForm: true }))
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_hosted' })
    expect(provider.calls).toEqual([])
  })
})

// Asaas generates each charge of a subscription 40 days before it is due (FAQ de Assinaturas; the
// account can set 14 or 7). The Patrono upgrade is monthly and due today, so its subscription is
// born with the charge of the second month as well, at the promo price it was created with.
describe('the monthly upgrade is born with the invoice of the second month too', () => {
  const HOSTED = { url: 'https://www.asaas.com/checkoutSession/show?id=chk_hosted' }
  const upgrade = (body: Row = {}) => post({ plan: UPGRADE.plan, payerForm: true, payer: PAYER, ...body })
  const renewalText = brPlans.BR_CHECKOUT_PLANS[UPGRADE.renewalPlan].itemDescription
  /** The invoices of the only subscription, the one due first ahead. */
  const invoicesOf = (provider: ReturnType<typeof asaas>) =>
    [...provider.payments.values()].sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))

  it('charges R$15 today and R$30 from the second month on, all read back before the buyer gets the page', async () => {
    const db = database()
    const provider = asaas()
    const response = await checkoutHandler(db)(upgrade())
    expect(response.status).toBe(200)
    const [subscription] = [...provider.subscriptions.values()]
    const [first, second, ...more] = invoicesOf(provider)
    expect(more).toEqual([])
    expect(await response.json()).toEqual({ url: first.invoiceUrl })
    expect(first).toMatchObject({ value: 15, status: 'PENDING', dueDate: subscription.nextDueDate, deleted: false })
    expect(second).toMatchObject({ value: 30, status: 'PENDING', description: renewalText, deleted: false })
    expect(String(second.dueDate) > String(first.dueDate)).toBe(true)
    expect(subscription).toMatchObject({ value: 30, cycle: 'MONTHLY', deleted: false })
    // The second invoice is moved by itself, with the three fields Asaas requires on a charge
    // update; its method and its due date go back as they were.
    const moved = provider.sent.filter((item) => item.call === `PUT /v3/payments/${second.id}`)
    expect(moved.map((item) => item.body)).toEqual([{ billingType: 'CREDIT_CARD', value: 30, dueDate: second.dueDate, description: renewalText }])
    expect(provider.calls.filter((call) => call === `PUT /v3/payments/${first.id}`)).toEqual([])
    // The last call is the read that proves it: nothing is sent to Asaas after it.
    expect(provider.calls.at(-1)).toBe('GET /v3/payments')
    expect(provider.hosted).toEqual([])
    expect(printed()).toContain(`"firstInvoice":15,"subscriptionValue":30,"laterInvoices":[{"dueDate":"${second.dueDate}","value":30}]`)
    // The charge on record is the first invoice: the one the buyer pays now.
    expect(db.attempt(`checkout:${subscription.id}`)).toMatchObject({ plan: UPGRADE.plan, payment_id: first.id, amount: 15, status: 'started' })
  })

  it('moves a second invoice Asaas lists only after the price change', async () => {
    const db = database()
    const provider = asaas()
    provider.quirks.laterInvoiceListedLate = true
    const response = await checkoutHandler(db)(upgrade())
    const [first, second] = invoicesOf(provider)
    expect(await response.json()).toEqual({ url: first.invoiceUrl })
    expect([first.value, second.value]).toEqual([15, 30])
    expect(provider.subscriptions.size).toBe(1)
  })

  it('needs no change on an account that generates its charges 14 days ahead: one invoice, like a yearly plan', async () => {
    const db = database()
    const provider = asaas()
    provider.settings.generationDays = 14
    const response = await checkoutHandler(db)(upgrade())
    const invoices = invoicesOf(provider)
    expect(await response.json()).toEqual({ url: invoices[0].invoiceUrl })
    expect(invoices.map((invoice) => invoice.value)).toEqual([15])
    expect([...provider.subscriptions.values()][0].value).toBe(30)
    expect(provider.calls.filter((call) => call.startsWith('PUT /v3/payments/'))).toEqual([])
  })

  it('removes the subscription and keeps the sale on the hosted checkout when Asaas refuses the second invoice', async () => {
    const db = database()
    const provider = asaas()
    provider.refuse.invoiceChange = true
    const response = await checkoutHandler(db)(upgrade())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(HOSTED)
    expect(provider.calls.at(-1)).toBe(`DELETE /v3/subscriptions/${[...provider.subscriptions.keys()][0]}`)
    expect(provider.payments.size).toBe(2)
    expectRemoved(provider, db, 'asaas-later-invoice-update-http-400 | invalid_action: Não é possível alterar esta cobrança.', UPGRADE.plan)
    expect(provider.hosted).toEqual(['POST /v3/checkouts'])
  })

  it('sells nothing at all in strict mode when Asaas refuses the second invoice', async () => {
    const db = database()
    const provider = asaas()
    provider.refuse.invoiceChange = true
    const response = await checkoutHandler(db, { ASAAS_PROMO_INVOICE: 'strict' })(upgrade())
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'billing-offer-check-failed' })
    expect(provider.hosted).toEqual([])
    expectRemoved(provider, db, 'asaas-later-invoice-update-http-400', UPGRADE.plan)
  })

  it('never hands out the invoice when Asaas accepts the change of the second invoice and keeps R$15 on it', async () => {
    const db = database()
    const provider = asaas()
    provider.quirks.invoiceChangeIgnored = true
    const response = await checkoutHandler(db)(upgrade())
    expect(await response.json()).toEqual(HOSTED)
    // It was asked twice and read three times before giving up.
    expect(provider.calls.filter((call) => call.startsWith('PUT /v3/payments/'))).toHaveLength(2)
    expectRemoved(provider, db, 'asaas-later-invoice-value-unchanged', UPGRADE.plan)
  })

  // No invoice of the second month should be paid before the first one is: it has no card yet.
  // Should Asaas ever show one that way, nothing is sold on that subscription and that invoice is
  // not touched. The two moments it can show up differ in which rule stops the sale.
  const PAID_LATER = (['CONFIRMED', 'RECEIVED'] as const).flatMap((paid) => [
    { paid, mode: 'default', env: {}, http: 200, answer: HOSTED, hosted: ['POST /v3/checkouts'] },
    { paid, mode: 'strict', env: { ASAAS_PROMO_INVOICE: 'strict' }, http: 503, answer: { error: 'billing-offer-check-failed' }, hosted: [] as string[] },
  ])

  /** What is left when the invoice of the second month shows as paid: no subscription, and that invoice as Asaas had it. */
  function expectPaidInvoiceLeftAlone(provider: ReturnType<typeof asaas>, db: ReturnType<typeof database>, paid: string, value: number) {
    const [subscription, ...others] = [...provider.subscriptions.values()]
    const [first, second, ...more] = invoicesOf(provider)
    expect([others, more]).toEqual([[], []])
    expect(subscription.deleted).toBe(true)
    expect(provider.calls.at(-1)).toBe(`DELETE /v3/subscriptions/${subscription.id}`)
    // Asaas removes the unpaid invoice with the subscription; a paid one is not this code's to remove.
    expect([first.deleted, first.status, first.value]).toEqual([true, 'PENDING', 15])
    expect([second.deleted, second.status, second.value]).toEqual([false, paid, value])
    // No invoice was changed by itself, and the buyer never got the page of one.
    expect(provider.calls.filter((call) => call.startsWith('PUT /v3/payments/'))).toEqual([])
    expect(db.attempt(`checkout:${subscription.id}`)).toBeUndefined()
    expect(printed()).not.toContain('[asaas-promo-invoice] opened')
    return subscription
  }

  it.each(PAID_LATER)(
    'second invoice $paid by the time the price has changed, $mode mode: nothing is sold on that subscription',
    async ({ paid, env, http, answer, hosted }) => {
      const db = database()
      const provider = asaas()
      provider.quirks.laterInvoicePaid = { status: paid, when: 'priceChanged' }
      const response = await checkoutHandler(db, env)(upgrade())
      expect(response.status).toBe(http)
      expect(await response.json()).toEqual(answer)
      const subscription = expectPaidInvoiceLeftAlone(provider, db, paid, 15)
      // The price change itself went through: it is the list read after it that stops the sale.
      expect(subscription.value).toBe(30)
      expect(provider.calls.filter((call) => call === `PUT /v3/subscriptions/${subscription.id}`)).toHaveLength(1)
      expectFailureOnRecord(db, `asaas-later-invoice-unexpected | status ${paid}`, UPGRADE.plan)
      expect(provider.hosted).toEqual(hosted)
    },
  )

  it.each(PAID_LATER)(
    'second invoice $paid and already at the renewal price, $mode mode: nothing is left to change on it, and it is still no sale',
    async ({ paid, env, http, answer, hosted }) => {
      const db = database()
      const provider = asaas()
      provider.quirks.laterInvoicePaid = { status: paid, when: 'priceChanged', value: 30 }
      const response = await checkoutHandler(db, env)(upgrade())
      expect(response.status).toBe(http)
      expect(await response.json()).toEqual(answer)
      expectPaidInvoiceLeftAlone(provider, db, paid, 30)
      expectFailureOnRecord(db, `asaas-later-invoice-unexpected | status ${paid}`, UPGRADE.plan)
      expect(provider.hosted).toEqual(hosted)
    },
  )

  it.each(PAID_LATER)(
    'second invoice born $paid, $mode mode: Asaas refuses the renewal price before any invoice is read again',
    async ({ paid, env, http, answer, hosted }) => {
      const db = database()
      const provider = asaas()
      provider.quirks.laterInvoicePaid = { status: paid, when: 'created' }
      const response = await checkoutHandler(db, env)(upgrade())
      expect(response.status).toBe(http)
      expect(await response.json()).toEqual(answer)
      const subscription = expectPaidInvoiceLeftAlone(provider, db, paid, 15)
      // A subscription with a paid invoice keeps its price: the answer production gave on 17/11/2026.
      expect(subscription.value).toBe(15)
      expect(provider.calls.filter((call) => call === 'GET /v3/payments')).toHaveLength(1)
      expectFailureOnRecord(db, `asaas-subscription-update-http-400 | ${PAID_INVOICE_REFUSAL.code}: ${PAID_INVOICE_REFUSAL.description}`, UPGRADE.plan)
      expect(provider.hosted).toEqual(hosted)
    },
  )

  it('never takes the invoice of next month for the first one: the buyer would pay R$15 for it and full price today', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const db = database()
    const provider = asaas()
    provider.quirks.noFirstInvoice = true
    const pending = checkoutHandler(db)(upgrade())
    await vi.runAllTimersAsync()
    const response = await pending
    expect(await response.json()).toEqual(HOSTED)
    expect(provider.payments.size).toBe(1)
    expect(provider.calls.filter((call) => call.startsWith('PUT'))).toEqual([])
    expectRemoved(provider, db, 'asaas-first-invoice-missing', UPGRADE.plan)
  })

  it('still treats a second invoice on a yearly plan as a subscription it does not charge on', async () => {
    const db = database()
    const provider = asaas()
    provider.settings.generationDays = 400
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(await response.json()).toEqual(HOSTED)
    expect(provider.payments.size).toBe(2)
    // Nothing was changed at Asaas before it gave up.
    expect(provider.calls.filter((call) => call.startsWith('PUT'))).toEqual([])
    const due = [...provider.payments.values()].map((invoice) => String(invoice.dueDate))
    expectRemoved(provider, db, `asaas-first-invoice-ambiguous | invoices 2, due ${due[0]},${due[1]}, first day ${due[0]}`)
  })

  it.each([MEMBER, UPGRADE])('$plan: still knows the first invoice when Asaas dates it a few days after the start', async (offer) => {
    const db = database()
    const provider = asaas()
    provider.quirks.firstDueShiftDays = 3
    const response = await checkoutHandler(db)(post({ plan: offer.plan, payerForm: true, payer: PAYER }))
    const [first, ...later] = invoicesOf(provider)
    expect(await response.json()).toEqual({ url: first.invoiceUrl })
    expect(first.value).toBe(offer.promo)
    expect(later.map((invoice) => invoice.value)).toEqual(offer.cycle === 'MONTHLY' ? [offer.renewal] : [])
    expect([...provider.subscriptions.values()][0].value).toBe(offer.renewal)
  })

  it('grants the R$15 invoice alone when it is paid, and leaves the invoice of next month waiting', async () => {
    const db = database()
    const provider = asaas()
    await checkoutHandler(db)(upgrade())
    const subscriptionId = String([...provider.subscriptions.keys()][0])
    const [first, second] = invoicesOf(provider)
    provider.pay(String(first.id))
    const reconcile = loadEdgeFunction('asaas-reconcile', {
      '../_shared/errorLabel.ts': errorLabel,
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
      '../_shared/asaasPayments.ts': asaasPayments,
      '../_shared/asaasPromoInvoice.ts': asaasPromoInvoice,
      '../_shared/billing.ts': billing,
      '../_shared/billingAudit.ts': billingAudit,
      '../_shared/membership.ts': membership,
      '../_shared/memberTrial.ts': memberTrial,
      '../_shared/membershipRails.ts': membershipRails,
      '../_shared/railReplacementRetry.ts': railReplacementRetry,
    }, ENV)
    const paid = await reconcile(new Request('https://functions.example.invalid/asaas-reconcile', { method: 'POST', body: '{}' }))
    expect(await paid.json()).toEqual({ paid: true })
    expect(db.grants).toHaveLength(1)
    expect(db.grants[0]).toMatchObject({ p_payment_id: first.id, p_initial_payment_id: first.id, p_tier: 'patron' })
    expect(db.attempt(`payment:${first.id}`)).toMatchObject({ status: 'approved', plan: UPGRADE.plan, amount: 15 })
    expect(db.attempt(`payment:${second.id}`)).toBeUndefined()
    expect(db.attempt(`plan-switch:${subscriptionId}`)).toMatchObject({ plan: 'patron-card', amount: 30 })
    // Next month's invoice maps to the full-price plan once it is paid.
    const next = { paymentId: String(second.id), subscriptionId, amount: 30, method: 'card' as const }
    expect((await membership.resolveBillingPlan(db.client, 'asaas', next)).key).toBe('patron-card')
    // The subscription has a paid invoice now: closing the charge of the offer removes nothing.
    expect(await closePromoInvoice(subscriptionId, provider.deps)).toBe('paid')
    expect([second.deleted, second.status, second.value]).toEqual([false, 'PENDING', 30])
  })

  /** Sold and paid, with the second invoice on record the way the webhook leaves it when its first event arrives. */
  async function secondInvoiceOnRecord(recordedAs: string) {
    const db = database()
    const provider = asaas()
    await checkoutHandler(db)(upgrade())
    const subscriptionId = String([...provider.subscriptions.keys()][0])
    const [first, second] = invoicesOf(provider)
    await asaasPayments.applyAsaasPayment(db.client, provider.pay(String(first.id)), {
      userId: USER, initialPaymentId: String(first.id), eventType: 'PAYMENT_CONFIRMED', railDeps: provider.deps,
    })
    // PAYMENT_CREATED of the second invoice reached the webhook before any plan switch was on
    // record, so its own row carries the promo plan, and a payment's own row wins from then on.
    await membership.recordBillingAttempt(db.client, 'asaas', {
      attempt_key: `payment:${second.id}`, user_id: USER, payment_id: String(second.id), subscription_id: subscriptionId,
      plan: recordedAs, status: 'started', provider_status: 'PENDING', event_type: 'PAYMENT_CREATED', amount: 15,
    })
    const ids = { paymentId: String(second.id), subscriptionId, amount: 30, method: 'card' as const }
    expect((await membership.resolveBillingPlan(db.client, 'asaas', ids)).key).toBe(recordedAs)
    return { db, provider, first, second }
  }

  it('grants the R$30 invoice of the second month as the full-price plan, whatever its first events recorded', async () => {
    const { db, provider, first, second } = await secondInvoiceOnRecord(UPGRADE.plan)
    const granted = await asaasPayments.applyAsaasPayment(db.client, provider.pay(String(second.id)), {
      userId: USER, initialPaymentId: String(first.id), eventType: 'PAYMENT_CONFIRMED', railDeps: provider.deps,
    })
    expect(granted).toBe(true)
    const row = db.attempt(`payment:${second.id}`)
    expect(row).toMatchObject({ status: 'approved', plan: 'patron-card', amount: 30, tier: 'patron' })
    expect(row?.error).toBeUndefined()
    expect(printed()).not.toContain('promo payment amount differs from the plan')
    // The payment of the first month keeps the plan it was sold as.
    expect(db.attempt(`payment:${first.id}`)).toMatchObject({ plan: UPGRADE.plan, amount: 15 })
  })

  it('leaves a later invoice charged the promo price on the plan it resolved to, and one whose first payment is unknown too', async () => {
    // A subscription that never reached its renewal price (a sale through the hosted Checkout).
    const stuck = await secondInvoiceOnRecord(UPGRADE.plan)
    stuck.second.value = 15
    await asaasPayments.applyAsaasPayment(stuck.db.client, stuck.provider.pay(String(stuck.second.id)), {
      userId: USER, initialPaymentId: String(stuck.first.id), eventType: 'PAYMENT_CONFIRMED', railDeps: stuck.provider.deps,
    })
    expect(stuck.db.attempt(`payment:${stuck.second.id}`)).toMatchObject({ status: 'approved', plan: UPGRADE.plan, amount: 15 })
    // The lookup of the first payment failed (the webhook then grants without it): nothing is
    // assumed. The payment is granted under the rule that already holds for an unknown first
    // payment, which counts it as the first one, and both doubts stay on its row.
    const unknown = await secondInvoiceOnRecord(UPGRADE.plan)
    const granted = await asaasPayments.applyAsaasPayment(unknown.db.client, unknown.provider.pay(String(unknown.second.id)), {
      userId: USER, eventType: 'PAYMENT_CONFIRMED', railDeps: unknown.provider.deps,
    })
    expect(granted).toBe(true)
    expect(unknown.db.attempt(`payment:${unknown.second.id}`)).toMatchObject({
      status: 'approved', plan: UPGRADE.plan, amount: 30, error: 'promo-amount-mismatch,promo-repeat',
    })
  })

  it('removes both invoices when the buyer never pays', async () => {
    const db = database()
    const provider = asaas()
    await checkoutHandler(db)(upgrade())
    const subscriptionId = String([...provider.subscriptions.keys()][0])
    db.attempt(`checkout:${subscriptionId}`)!.created_at = minutesAgo(61)
    expect(await sweepPromoInvoices(db.client, provider.deps)).toEqual({ closed: 1, kept: 0, left: 0 })
    expect(provider.subscriptions.get(subscriptionId)?.deleted).toBe(true)
    expect(invoicesOf(provider).map((invoice) => invoice.deleted)).toEqual([true, true])
  })
})

describe('one open charge per account and offer still holds for an invoice', () => {
  const openInvoice = (provider: ReturnType<typeof asaas>, minutes: number): Row => {
    provider.customers.set('cus_open', { id: 'cus_open' })
    provider.subscriptions.set('sub_fake_open', { id: 'sub_fake_open', customer: 'cus_open', value: 90, status: 'ACTIVE', deleted: false })
    provider.payments.set('pay_fake_open', { id: 'pay_fake_open', subscription: 'sub_fake_open', value: 59, status: 'PENDING',
      invoiceUrl: 'https://www.asaas.com/i/pay_fake_open', deleted: false })
    return { provider: 'asaas', attemptKey: 'checkout:sub_fake_open', plan: MEMBER.plan, checkoutId: 'sub_fake_open',
      createdAt: minutesAgo(minutes), checkoutUrl: 'https://www.asaas.com/i/pay_fake_open' }
  }

  it('sends the buyer back to the invoice of the offer while it has time left, without asking who pays again', async () => {
    const provider = asaas()
    const db = database({ open: openInvoice(provider, 10) })
    const response = await checkoutHandler(db)(post({ payerForm: true }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/i/pay_fake_open' })
    expect(provider.calls).toEqual([])
  })

  it('removes an older invoice of the offer at Asaas before it opens the next one', async () => {
    const provider = asaas()
    const db = database({ open: openInvoice(provider, 50) })
    db.attempts.push({ provider: 'asaas', attempt_key: 'checkout:sub_fake_open', user_id: USER, status: 'started', plan: MEMBER.plan })
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(200)
    expect(provider.subscriptions.get('sub_fake_open')?.deleted).toBe(true)
    expect(provider.payments.get('pay_fake_open')?.deleted).toBe(true)
    expect(db.attempt('checkout:sub_fake_open')).toMatchObject({ status: 'canceled', error: 'promo-superseded' })
    expect(provider.calls.indexOf('DELETE /v3/subscriptions/sub_fake_open')).toBeLessThan(provider.calls.indexOf('POST /v3/subscriptions'))
    expect([...provider.subscriptions.values()].filter((subscription) => subscription.deleted !== true)).toHaveLength(1)
  })

  it.each(['CONFIRMED', 'AWAITING_RISK_ANALYSIS'])('opens nothing and removes nothing while the older invoice is %s', async (status) => {
    const provider = asaas()
    const db = database({ open: openInvoice(provider, 50) })
    provider.payments.get('pay_fake_open')!.status = status
    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-pending' })
    expect(provider.subscriptions.get('sub_fake_open')?.deleted).toBe(false)
    expect(provider.calls).toEqual(['GET /v3/payments'])
  })
})

describe('the payment of the invoice (webhook, reconcile) and the renewal price step', () => {
  /** A sale through the invoice path, up to the page the buyer pays on. */
  async function sold() {
    const db = database()
    const provider = asaas()
    await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))
    const subscriptionId = String([...provider.subscriptions.keys()][0])
    const paymentId = String([...provider.payments.keys()][0])
    return { db, provider, subscriptionId, paymentId }
  }

  it('finds the renewal price already in place after the payment: nothing to change, the switch is recorded', async () => {
    const { db, provider, subscriptionId, paymentId } = await sold()
    provider.pay(paymentId)
    const before = provider.calls.length
    const result = await moveToRenewalPrice(db.client, {
      userId: USER, plan: brPlans.BR_CHECKOUT_PLANS[MEMBER.plan], subscriptionId,
    }, provider.deps)
    expect(result).toBe('already')
    expect(provider.calls.slice(before)).toEqual([`GET /v3/subscriptions/${subscriptionId}`])
    expect(db.attempt(`plan-switch:${subscriptionId}`)).toMatchObject({ plan: 'card-annual', amount: 90, status: 'ignored' })
    expect(db.attempt(`rail:renewal-price:${USER}:${MEMBER.plan}`)).toBeUndefined()
    // The renewal of next year maps to the full-price plan.
    expect((await membership.resolveBillingPlan(db.client, 'asaas', { paymentId: 'pay_next_year', subscriptionId, amount: 90, method: 'card' })).key)
      .toBe('card-annual')
  })

  it('is the order that matters: the same price change after the payment is what Asaas refuses', async () => {
    const { provider, subscriptionId, paymentId } = await sold()
    // Before the payment the change went through (the sale above). After it, this Asaas answers as
    // production did on 17/11/2026.
    provider.pay(paymentId)
    const response = await provider.deps.fetchImpl(`https://api.asaas.com/v3/subscriptions/${subscriptionId}`, {
      method: 'PUT', body: JSON.stringify({ value: 120, updatePendingPayments: false }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ errors: [PAID_INVOICE_REFUSAL] })
    expect(provider.subscriptions.get(subscriptionId)?.value).toBe(90)
  })

  it('grants a paid invoice from asaas-reconcile, by the subscription, and closes its attempt', async () => {
    const { db, provider, subscriptionId, paymentId } = await sold()
    const reconcile = loadEdgeFunction('asaas-reconcile', {
      '../_shared/errorLabel.ts': errorLabel,
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
      '../_shared/asaasPayments.ts': asaasPayments,
      '../_shared/asaasPromoInvoice.ts': asaasPromoInvoice,
      '../_shared/billing.ts': billing,
      '../_shared/billingAudit.ts': billingAudit,
      '../_shared/membership.ts': membership,
      '../_shared/memberTrial.ts': memberTrial,
      '../_shared/membershipRails.ts': membershipRails,
      '../_shared/railReplacementRetry.ts': railReplacementRetry,
    }, ENV)
    const back = () => new Request('https://functions.example.invalid/asaas-reconcile', { method: 'POST', body: '{}' })

    // The buyer comes back without paying: nothing is granted and the attempt stays as recorded.
    const unpaid = await reconcile(back())
    expect(await unpaid.json()).toMatchObject({ paid: false, reason: 'not-paid-yet', status: 'PENDING' })
    expect(db.grants).toEqual([])
    expect(db.attempt(`checkout:${subscriptionId}`)).toMatchObject({ status: 'started', event_type: 'PROMO_INVOICE' })

    provider.pay(paymentId)
    const paid = await reconcile(back())
    expect(await paid.json()).toEqual({ paid: true })
    expect(db.grants).toHaveLength(1)
    expect(db.grants[0]).toMatchObject({ p_user_id: USER, p_payment_id: paymentId, p_checkout_id: null, p_initial_payment_id: paymentId, p_tier: 'member' })
    expect(db.attempt(`payment:${paymentId}`)).toMatchObject({ status: 'approved', plan: MEMBER.plan, amount: 59, subscription_id: subscriptionId })
    expect(db.attempt(`checkout:${subscriptionId}`)).toMatchObject({ status: 'approved', provider_status: 'CONFIRMED' })
    expect(db.attempt(`plan-switch:${subscriptionId}`)).toMatchObject({ plan: 'card-annual' })
    // No price change was needed, and none was tried.
    expect(provider.calls.filter((call) => call.startsWith('PUT')).length).toBe(1)
  })
})

describe('closePromoInvoice and the sweep of invoices nobody paid', () => {
  /** An invoice opened `minutes` ago, on record the way asaas-checkout leaves it. */
  function invoiceOnRecord(db: ReturnType<typeof database>, provider: ReturnType<typeof asaas>, name: string, minutes: number, row: Row = {}) {
    const subscriptionId = `sub_fake_${name}`
    provider.subscriptions.set(subscriptionId, { id: subscriptionId, value: 90, status: 'ACTIVE', deleted: false })
    provider.payments.set(`pay_fake_${name}`, { id: `pay_fake_${name}`, subscription: subscriptionId, value: 59, status: 'PENDING', deleted: false })
    db.attempts.push({
      provider: 'asaas', attempt_key: `checkout:${subscriptionId}`, user_id: USER, plan: MEMBER.plan, status: 'started',
      checkout_id: subscriptionId, subscription_id: subscriptionId, event_type: 'PROMO_INVOICE',
      created_at: minutesAgo(minutes), updated_at: minutesAgo(minutes), ...row,
    })
    return subscriptionId
  }

  it('removes an unpaid invoice with its subscription', async () => {
    const provider = asaas()
    const subscriptionId = invoiceOnRecord(database(), provider, 'a', 5)
    expect(await closePromoInvoice(subscriptionId, provider.deps)).toBe('closed')
    expect(provider.subscriptions.get(subscriptionId)?.deleted).toBe(true)
    // Already gone: closing it again is still closed.
    expect(await closePromoInvoice(subscriptionId, provider.deps)).toBe('closed')
  })

  it.each(['CONFIRMED', 'RECEIVED', 'AWAITING_RISK_ANALYSIS', 'REFUNDED'])('never removes a subscription whose invoice is %s', async (status) => {
    const provider = asaas()
    const subscriptionId = invoiceOnRecord(database(), provider, 'a', 5)
    provider.payments.get('pay_fake_a')!.status = status
    expect(await closePromoInvoice(subscriptionId, provider.deps)).toBe('paid')
    expect(provider.subscriptions.get(subscriptionId)?.deleted).toBe(false)
    expect(provider.calls).toEqual(['GET /v3/payments'])
  })

  it('removes the invoices older than an hour and leaves the newer ones payable', async () => {
    const db = database()
    const provider = asaas()
    const old = invoiceOnRecord(db, provider, 'old', 61)
    const fresh = invoiceOnRecord(db, provider, 'fresh', 59)
    expect(PROMO_INVOICE_TTL_MS).toBe(60 * 60_000)
    expect(await sweepPromoInvoices(db.client, provider.deps)).toEqual({ closed: 1, kept: 0, left: 0 })
    expect(provider.subscriptions.get(old)?.deleted).toBe(true)
    expect(db.attempt(`checkout:${old}`)).toMatchObject({ status: 'canceled', error: 'promo-expired' })
    expect(provider.subscriptions.get(fresh)?.deleted).toBe(false)
    expect(db.attempt(`checkout:${fresh}`)?.status).toBe('started')
    // Nothing left to do on the next run.
    const calls = provider.calls.length
    expect(await sweepPromoInvoices(db.client, provider.deps)).toEqual({ closed: 0, kept: 0, left: 0 })
    expect(provider.calls.length).toBe(calls)
  })

  it('keeps an old invoice that was paid, and moves it behind the ones still to check', async () => {
    const db = database()
    const provider = asaas()
    const paid = invoiceOnRecord(db, provider, 'paid', 90)
    const abandoned = invoiceOnRecord(db, provider, 'abandoned', 80)
    provider.pay('pay_fake_paid')
    expect(await sweepPromoInvoices(db.client, provider.deps, { limit: 1 })).toEqual({ closed: 0, kept: 1, left: 1 })
    expect(provider.subscriptions.get(paid)?.deleted).toBe(false)
    expect(db.attempt(`checkout:${paid}`)?.status).toBe('started')
    expect(await sweepPromoInvoices(db.client, provider.deps, { limit: 1 })).toEqual({ closed: 1, kept: 0, left: 1 })
    expect(provider.subscriptions.get(abandoned)?.deleted).toBe(true)
  })

  it('touches only attempts asaas-checkout marked as its own invoice of a promo plan', async () => {
    const db = database()
    const provider = asaas()
    // A hosted checkout whose first charge is still to come (a reactivation) carries a subscription too.
    const hosted = invoiceOnRecord(db, provider, 'hosted', 300, { attempt_key: 'checkout:chk_uuid', checkout_id: 'chk_uuid', event_type: 'RECONCILE' })
    const unmarked = invoiceOnRecord(db, provider, 'unmarked', 300, { event_type: 'RECONCILE' })
    const otherCheckout = invoiceOnRecord(db, provider, 'other', 300, { checkout_id: 'chk_uuid_2' })
    const regularPlan = invoiceOnRecord(db, provider, 'regular', 300, { plan: 'card-annual' })
    const paidAttempt = invoiceOnRecord(db, provider, 'approved', 300, { status: 'approved' })
    expect(await sweepPromoInvoices(db.client, provider.deps, { limit: 10 })).toEqual({ closed: 0, kept: 0, left: 0 })
    expect(provider.calls).toEqual([])
    for (const id of [hosted, unmarked, otherCheckout, regularPlan, paidAttempt]) {
      expect(provider.subscriptions.get(id)?.deleted).toBe(false)
    }
  })

  it('never throws, and reports nothing closed, when Asaas is down', async () => {
    const db = database()
    const provider = asaas()
    const subscriptionId = invoiceOnRecord(db, provider, 'down', 120)
    provider.refuse.remove = true
    expect(await sweepPromoInvoices(db.client, provider.deps)).toEqual({ closed: 0, kept: 1, left: 0 })
    expect(db.attempt(`checkout:${subscriptionId}`)?.status).toBe('started')
    expect(printed()).toContain('[promo-charge] close failed')
  })
})

describe('one open card checkout per account, on the invoice path too', () => {
  /** The hosted checkout of a plain card plan the account opened minutes ago and did not pay. */
  const plainCheckout = (id: string): Row => ({
    provider: 'asaas', attempt_key: `checkout:${id}`, user_id: USER, checkout_id: id, plan: 'card', status: 'started',
    created_at: minutesAgo(5), updated_at: minutesAgo(5),
  })

  it('cancels the plain card checkout the account has open before it opens the invoice', async () => {
    const db = database()
    const provider = asaas()
    db.attempts.push(plainCheckout('chk_plain'))

    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))

    expect(response.status).toBe(200)
    const [invoice] = [...provider.payments.values()]
    expect(await response.json()).toEqual({ url: invoice.invoiceUrl })
    // Cancelled at Asaas before anything of the offer exists there.
    expect(provider.hosted).toEqual(['POST /v3/checkouts/chk_plain/cancel'])
    expect(db.attempt('checkout:chk_plain')).toMatchObject({ status: 'canceled', error: cardCheckouts.CARD_SUPERSEDED })
    expect(db.attempts.filter((row) => row.status === 'started').map((row) => row.plan)).toEqual([MEMBER.plan])
  })

  it('removes the invoice again when another card checkout of the account opened at the same moment', async () => {
    const db = database()
    const provider = asaas()
    // The other request records its checkout while this one is recording its invoice.
    const record = db.rpc.getMockImplementation()!
    db.rpc.mockImplementation(async (name: string, args?: Row) => {
      const result = await record(name, args)
      if (name === 'record_card_offer_checkout') db.attempts.push({ ...plainCheckout('chk_other'), created_at: minutesAgo(0), updated_at: minutesAgo(0) })
      return result
    })

    const response = await checkoutHandler(db)(post({ payerForm: true, payer: PAYER }))

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: cardCheckouts.CARD_CHECKOUT_PENDING })
    // Nothing of this request is left to pay: its subscription and its invoice are gone at Asaas.
    const [subscription] = [...provider.subscriptions.values()]
    expect(subscription.deleted).toBe(true)
    expect([...provider.payments.values()].every((payment) => payment.deleted === true)).toBe(true)
    expect(db.attempt(`checkout:${subscription.id}`)).toMatchObject({ status: 'canceled', error: cardCheckouts.CARD_DUPLICATE })
    // The other checkout is not this request's to close.
    expect(db.attempt('checkout:chk_other')).toMatchObject({ status: 'started' })
    expect(provider.hosted).toEqual([])
  })
})

describe('the payer a checkout request carries', () => {
  it('accepts a CPF or a CNPJ with valid check digits, punctuated or not', () => {
    expect(validCpfCnpj('529.982.247-25')).toBe(CPF)
    expect(validCpfCnpj(CPF)).toBe(CPF)
    expect(validCpfCnpj('11.222.333/0001-81')).toBe(CNPJ)
    expect(promoPayerOf({ name: ' Ana  de Souza ', cpfCnpj: '11.222.333/0001-81' })).toEqual({ name: 'Ana de Souza', cpfCnpj: CNPJ })
  })

  it.each(['52998224724', '52998224735', '11222333000180', '00000000000', '99999999999999', '5299822472', '', '529982247251'])(
    'refuses %s', (value) => { expect(validCpfCnpj(value)).toBeNull() })

  it('refuses anything that is not text, and a name too short or too long', () => {
    expect(validCpfCnpj(52998224725)).toBeNull()
    expect(promoPayerOf(null)).toBeNull()
    expect(promoPayerOf({ name: 'Al', cpfCnpj: CPF })).toBeNull()
    expect(promoPayerOf({ name: 'A'.repeat(101), cpfCnpj: CPF })).toBeNull()
  })
})
