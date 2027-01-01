// The 7-day free trial on the Asaas card rail (docs/member-trial.md, "Card rail (Asaas)").
//
// The real entrypoints run here: asaas-checkout opens the hosted Checkout with the first charge on
// day 7 and puts `context.trial` on its attempt; the PAYMENT_CREATED webhook and asaas-reconcile
// start the trial from the first charge of its subscription (`startCardTrial`); asaas-cancel removes
// the subscription of a trial still running instead of pausing it. Only the database (an in-memory
// PostgREST whose trial RPCs do what the doc says the SQL of 0259 does) and Asaas are fakes.
import { createHash, createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as asaasPause from '../supabase/functions/_shared/asaasPause'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasPromoInvoice from '../supabase/functions/_shared/asaasPromoInvoice'
import * as asaasCanceledCharges from '../supabase/functions/_shared/asaasCanceledCharges'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as cardCheckouts from '../supabase/functions/_shared/cardCheckouts'
import * as checkoutEligibility from '../supabase/functions/_shared/checkoutEligibility'
import * as doubleCharge from '../supabase/functions/_shared/doubleCharge'
import * as trialCheckoutRecovery from '../supabase/functions/_shared/trialCheckoutRecovery'
import * as trialRestart from '../supabase/functions/_shared/trialRestart'
import * as trialCheckoutReport from '../supabase/functions/_shared/trialCheckoutReport'
import * as discord from '../supabase/functions/_shared/discord'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membership from '../supabase/functions/_shared/membership'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as patronUpgrade from '../supabase/functions/_shared/patronUpgrade'
import { posthogEventUuid } from '../supabase/functions/_shared/posthog'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as stripeMemberRail from '../supabase/functions/_shared/stripeMemberRail'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import { doubleChargeProviders } from './double-charge-providers'
import { loadEdgeFunction } from './edge-function'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

const { trialOf, trialPayerHash } = memberTrial

type Row = Record<string, unknown>

const env: Record<string, string> = {
  ASAAS_API_KEY: 'asaas-test-key',
  ASAAS_WEBHOOK_TOKEN: 'webhook-test-token',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
}
// The shared helpers read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => env[name] } }

const userId = '00000000-0000-4000-8000-000000021601'
const otherUser = '00000000-0000-4000-8000-000000021602'
const email = 'trial@example.invalid'
const DAY_MS = 86_400_000
// The payer the hosted Checkout collects. Neither may end up in a row or a log line.
const CPF = '123.456.789-09'
const CPF_DIGITS = '12345678909'
const CARD_TOKEN = 'tok-card-7f3a9c21-secret'
const PAYER_EMAIL = 'payer-of-trial@example.invalid'
const CUSTOMER = 'cus_trial_000001'
const ORIGIN = 'https://38zero.com.br'
// The codes of the doc's table "Who gets the offer", written out here so a code missing from
// TRIAL_REFUSAL_CODES fails a test.
const REFUSAL_CODES = [
  'billing-trial-closed',
  'billing-trial-not-offered',
  'billing-trial-used',
  'billing-trial-not-new',
  'billing-store-subscription-active',
  'billing-trial-payer-used',
  'billing-trial-plan',
]

const CONFLICT_KEYS: Record<string, string[]> = {
  billing_attempts: ['provider', 'attempt_key'],
  profiles: ['id'],
  asaas_checkout_sessions: ['checkout_id'],
}

/** The day in Brasília, `YYYY-MM-DD`. */
const brasiliaDay = (ms: number) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(ms))
const noonPlus = (day: string, days: number) => new Date(Date.parse(`${day}T12:00:00-03:00`) + days * DAY_MS).toISOString()
const later = (iso: string, days: number) => new Date(Date.parse(iso) + days * DAY_MS).toISOString()

/**
 * PostgREST over tables in memory (filters, order, limit, upsert by conflict key), plus the trial
 * RPCs as docs/member-trial.md defines them: one trial per account, per subscription, per payer
 * hash and per card hash; `start` writes the trial and the profile; `cancel` ends it at the first
 * charge. `writes` keeps every upsert payload as it was sent.
 */
function memoryDb(seed: { profile?: Row; trials?: Row[] } = {}) {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: userId, paid: false, paid_until: null, patron_until: null, ...seed.profile }],
    billing_attempts: [],
    asaas_checkout_sessions: [],
    membership_trials: (seed.trials ?? []).map((row) => ({ ...row })),
  }
  const writes: { table: string; row: string }[] = []
  /** What the trial RPCs answer instead of their rule. */
  const answers: {
    checkout?: () => { data: unknown; error: unknown }
    start?: () => { data: unknown; error: unknown }
    cancelError?: boolean
    /** The first charge lands while the cancel runs. */
    convertOnCancel?: boolean
  } = {}
  const rowsOf = (table: string) => (tables[table] ??= [])
  const cell = (row: Row, column: string) => {
    if (column === 'context->trial->>days') return String(trialOf(row.context)?.days)
    const [name, key] = column.split('->>')
    if (key === undefined) return row[name]
    const value = (row[name] as Row | null | undefined)?.[key]
    return value === undefined || value === null ? null : typeof value === 'string' ? value : JSON.stringify(value)
  }

  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = []
    let sort: { column: string; ascending: boolean } | undefined
    let start = 0
    let max = Number.POSITIVE_INFINITY
    let patch: Row | undefined
    const matching = () => {
      const found = rowsOf(table).filter((row) => filters.every((test) => test(row)))
      if (sort) {
        const { column, ascending } = sort
        found.sort((a, b) => String(a[column] ?? '').localeCompare(String(b[column] ?? '')) * (ascending ? 1 : -1))
      }
      return found.slice(start, max)
    }
    const run = () => {
      if (patch) {
        const hit = matching()
        hit.forEach((row) => Object.assign(row, patch))
        return { data: hit, error: null }
      }
      return { data: matching(), error: null }
    }
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push((row) => cell(row, column) === value); return query },
      in: (column: string, values: readonly unknown[]) => { filters.push((row) => values.includes(row[column])); return query },
      is: (column: string, value: null) => { filters.push((row) => (cell(row, column) ?? null) === value); return query },
      lte: (column: string, value: unknown) => { filters.push((row) => typeof row[column] === 'string' && String(row[column]) <= String(value)); return query },
      order: (column: string, options?: { ascending?: boolean }) => { sort = { column, ascending: options?.ascending !== false }; return query },
      range: (from: number, to: number) => { start = from; max = to + 1; return query },
      limit: (count: number) => { max = count; return query },
      maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
      update: (row: Row) => { patch = row; return query },
      upsert: async (row: Row, options?: { ignoreDuplicates?: boolean }) => {
        writes.push({ table, row: JSON.stringify(row) })
        const keys = CONFLICT_KEYS[table] ?? ['id']
        const defined = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
        const existing = rowsOf(table).find((item) => keys.every((key) => item[key] === defined[key]))
        const now = new Date().toISOString()
        if (existing && options?.ignoreDuplicates) return { error: null }
        if (existing) Object.assign(existing, defined)
        else rowsOf(table).push({ created_at: now, updated_at: now, ...defined })
        // The 0259 trigger: the approved row of a paid charge converts the trial of its subscription.
        if (table === 'billing_attempts' && String(defined.status).toLowerCase() === 'approved' && String(defined.attempt_key).startsWith('payment:')
          && defined.payment_id && defined.subscription_id && Number(defined.amount ?? 0) > 0) {
          for (const trial of rowsOf('membership_trials')) {
            if (trial.provider === defined.provider && trial.subscription_id === defined.subscription_id && !trial.converted_at) trial.converted_at = now
          }
        }
        return { error: null }
      },
      insert: async (row: Row) => { rowsOf(table).push({ ...row }); return { error: null } },
      then: (done: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => Promise.resolve(run()).then(done, fail),
    }
    return query
  }

  const grantKeys = new Set<string>()
  const refused = (reason: string) => ({ data: { status: 'refused', reason }, error: null })
  const rpc = vi.fn(async (name: string, args: Row = {}) => {
    if (name === 'membership_trial_checkout') {
      if (answers.checkout) return answers.checkout()
      const firstChargeAt = noonPlus(brasiliaDay(Date.now()), 7)
      return { data: { days: 7, firstChargeAt, accessUntil: later(firstChargeAt, 3) }, error: null }
    }
    if (name === 'start_membership_trial') {
      if (answers.start) return answers.start()
      const trials = rowsOf('membership_trials')
      const same = trials.find((row) => row.provider === args.p_provider && row.subscription_id === args.p_subscription_id)
      if (same) {
        return same.user_id === args.p_user_id
          ? { data: { status: 'already', firstChargeAt: same.first_charge_at, accessUntil: same.access_until }, error: null }
          : refused('billing-trial-used')
      }
      if (trials.some((row) => row.user_id === args.p_user_id)) return refused('billing-trial-used')
      if (args.p_payer_hash && trials.some((row) => row.payer_hash === args.p_payer_hash)) return refused('billing-trial-payer-used')
      if (args.p_card_hash && trials.some((row) => row.card_hash === args.p_card_hash)) return refused('billing-trial-payer-used')
      const firstChargeAt = new Date(String(args.p_first_charge_at)).toISOString()
      const accessUntil = later(firstChargeAt, 3)
      trials.push({
        id: trials.length + 1, user_id: args.p_user_id, provider: args.p_provider, plan: args.p_plan,
        subscription_id: args.p_subscription_id, payer_hash: args.p_payer_hash, card_hash: args.p_card_hash,
        started_at: new Date().toISOString(), first_charge_at: firstChargeAt, access_until: accessUntil,
        canceled_at: null, converted_at: null,
      })
      const account = rowsOf('profiles').find((row) => row.id === args.p_user_id)
      // The 0087 trigger stamps member_since at the first paid transition: the trial's.
      if (account) Object.assign(account, { paid: true, paid_until: accessUntil, renews_at: firstChargeAt, member_since: account.member_since ?? new Date().toISOString(), ...(args.p_profile_patch as Row) })
      return { data: { status: 'started', firstChargeAt, accessUntil }, error: null }
    }
    if (name === 'cancel_membership_trial') {
      if (answers.cancelError) return { data: null, error: { code: 'XX000', message: 'cancel failed' } }
      const trial = rowsOf('membership_trials').find((row) => row.user_id === args.p_user_id && !row.canceled_at)
      if (!trial) return { data: { status: 'none' }, error: null }
      if (answers.convertOnCancel) trial.converted_at = new Date().toISOString()
      if (trial.converted_at) return { data: { status: 'converted' }, error: null }
      Object.assign(trial, { canceled_at: new Date().toISOString(), access_until: trial.first_charge_at })
      return { data: { status: 'canceled', accessUntil: trial.access_until }, error: null }
    }
    // The grants land (one per key); what they do to the profile is tests/double-charge-rails.test.ts's.
    if (name === 'grant_asaas_payment' || name === 'grant_billing_entitlement') {
      const key = `${name}:${args.p_payment_id ?? args.p_grant_key}`
      if (grantKeys.has(key)) return { data: false, error: null }
      grantKeys.add(key)
      // 0113: a granted payment leaves its key, with the account it was granted to.
      if (args.p_payment_id) rowsOf('billing_webhook_events').push({ provider: 'asaas', grant_key: `payment:${args.p_payment_id}`, user_id: args.p_user_id })
      return { data: true, error: null }
    }
    return { data: null, error: null }
  })
  const auth = { getUser: async () => ({ data: { user: { id: userId, email } } }) }
  const attempt = (key: string) => rowsOf('billing_attempts').find((row) => row.provider === 'asaas' && row.attempt_key === key)
  const rpcCalls = (name: string) => rpc.mock.calls.filter(([called]) => called === name).map(([, args]) => args)
  const profile = () => rowsOf('profiles').find((row) => row.id === userId)!
  return { from, rpc, auth, tables, writes, answers, attempt, rpcCalls, profile }
}

type MemoryDb = ReturnType<typeof memoryDb>

/**
 * Asaas as tests/double-charge-providers.ts has it (hosted checkouts, subscriptions and their
 * charges, removal), plus the customer read and the bodies sent. `down`: the customer or the
 * subscription read answers 500, or (`network`) both reads never reach Asaas.
 */
function asaasFake() {
  const provider = doubleChargeProviders()
  const calls: string[] = []
  const sent: { call: string; body: string }[] = []
  const customers = new Map<string, Row>()
  const down: {
    checkoutFilter?: boolean | 'reject'
    /** true: the list answers 503. 'hang': it answers only when its signal aborts. */
    subscriptions?: boolean | 'hang'
    customer?: boolean
    subscriptionRead?: boolean
    network?: boolean
  } = {}
  /** Runs after each page of the subscription list is built, before the next one: a list that changes mid-read. */
  const listHooks: { afterPage?: (offset: number) => void } = {}
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url)
    const call = `${request.method} ${url.pathname}`
    calls.push(call)
    if (request.method === 'POST' || request.method === 'PUT') sent.push({ call, body: await request.clone().text() })
    if (call === 'GET /v3/subscriptions') {
      if (down.subscriptions === 'hang') {
        return await new Promise<Response>((_, fail) => request.signal.addEventListener('abort', () => fail(request.signal.reason)))
      }
      if (down.subscriptions) return reply({}, 503)
      const offset = Number(url.searchParams.get('offset'))
      const rows = [...provider.asaas.subscriptions.values()]
      const page = { data: rows.slice(offset, offset + 100), hasMore: rows.length > offset + 100, totalCount: rows.length }
      listHooks.afterPage?.(offset)
      return reply(page)
    }
    if (down.checkoutFilter && call === 'GET /v3/payments' && url.searchParams.has('checkoutSession')) {
      return down.checkoutFilter === 'reject' ? reply({}, 400) : reply({ data: [], hasMore: false })
    }
    const customer = url.pathname.match(/^\/v3\/customers\/([^/]+)$/)
    const read = request.method === 'GET' && (customer || /^\/v3\/subscriptions\/[^/]+$/.test(url.pathname))
    if (url.origin === 'https://api.asaas.com' && read && down.network) throw new TypeError('fetch failed')
    if (url.origin === 'https://api.asaas.com' && customer && request.method === 'GET') {
      if (down.customer) return reply({ errors: [{ code: 'internal_error' }] }, 500)
      const found = customers.get(decodeURIComponent(customer[1]))
      return found ? reply({ object: 'customer', ...found }) : reply({ errors: [{ code: 'not_found' }] }, 404)
    }
    if (url.origin === 'https://api.asaas.com' && /^\/v3\/subscriptions\/[^/]+$/.test(url.pathname) && request.method === 'GET' && down.subscriptionRead) {
      return reply({ errors: [{ code: 'internal_error' }] }, 500)
    }
    return provider.fetchImpl(request)
  }) as typeof fetch

  /**
   * The payer completes the trial's hosted Checkout: Asaas validates the card, creates the
   * subscription and its first charge, pending and due on `firstDue`. Answers the charge as the
   * PAYMENT_CREATED webhook sends it.
   */
  function acceptCard(checkoutId: string, subscriptionId: string, paymentId: string, firstDue: string,
    payer: { cpf?: string; token?: string } = { cpf: CPF, token: CARD_TOKEN }): Row {
    provider.checkouts.set(checkoutId, 'PAID')
    customers.set(CUSTOMER, { id: CUSTOMER, name: 'Pagador Teste', email: PAYER_EMAIL, ...(payer.cpf ? { cpfCnpj: payer.cpf } : {}) })
    provider.subscription(subscriptionId, { [paymentId]: 'PENDING' }, {
      checkoutSession: checkoutId, customer: CUSTOMER, nextDueDate: firstDue,
      ...(payer.token ? { creditCard: { creditCardNumber: '4242', creditCardBrand: 'VISA', creditCardToken: payer.token } } : {}),
    })
    const charge = provider.asaas.payments.get(paymentId)!
    Object.assign(charge, { customer: CUSTOMER, checkoutSession: checkoutId, dueDate: firstDue })
    return { ...charge }
  }
  return { ...provider, calls, sent, customers, down, listHooks, fetchImpl, acceptCard }
}

type AsaasFake = ReturnType<typeof asaasFake>

function quiet() {
  return {
    log: vi.spyOn(console, 'log').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  }
}

afterEach(() => {
  for (const name of ['GA4_MP_MEASUREMENT_ID', 'GA4_MP_API_SECRET', 'POSTHOG_KEY']) delete env[name]
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const supabaseModule = (db: MemoryDb) => ({ createClient: () => db })

function checkoutHandler(db: MemoryDb) {
  return loadEdgeFunction('asaas-checkout', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule(db),
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasPromoInvoice.ts': asaasPromoInvoice,
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/cardCheckouts.ts': cardCheckouts,
    '../_shared/checkoutEligibility.ts': checkoutEligibility,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/membership.ts': membership,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
  }, env)
}

function webhookHandler(db: MemoryDb) {
  return loadEdgeFunction('asaas-webhook', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule(db),
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/billing.ts': billing,
    '../_shared/billingAudit.ts': billingAudit,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/membership.ts': membership,
    '../_shared/webhookSecret.ts': webhookSecret,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/referralBilling.ts': referralBilling,
  }, env)
}

/** asaas-reconcile as the buyer's browser calls it on `/?paid=1`, waiting for what it left running. */
async function reconcile(db: MemoryDb): Promise<Response> {
  const background: Promise<unknown>[] = []
  vi.stubGlobal('EdgeRuntime', { waitUntil: (task: Promise<unknown>) => { background.push(task) } })
  const handler = loadEdgeFunction('asaas-reconcile', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule(db),
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasPromoInvoice.ts': asaasPromoInvoice,
    '../_shared/billing.ts': billing,
    '../_shared/billingAudit.ts': billingAudit,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/membership.ts': membership,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/railReplacementRetry.ts': railReplacementRetry,
  }, env)
  const response = await handler(new Request('https://functions.example.invalid/asaas-reconcile', { method: 'POST', body: '{}' }))
  await Promise.all(background)
  return response
}

function cancel(db: MemoryDb): Promise<Response> {
  const handler = loadEdgeFunction('asaas-cancel', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule(db),
    '../_shared/asaasPause.ts': asaasPause,
    '../_shared/memberTrial.ts': memberTrial,
  }, env)
  return handler(new Request('https://functions.example.invalid/asaas-cancel', { method: 'POST', body: '{}' }))
}

const openCheckout = (db: MemoryDb, body: Row) => checkoutHandler(db)(new Request('https://functions.example.invalid/asaas-checkout', {
  method: 'POST', body: JSON.stringify({ origin: ORIGIN, ...body }),
}))

const webhook = (db: MemoryDb, event: string, payment: Row, id = `evt_${event}_${payment.id}`) =>
  webhookHandler(db)(new Request('https://functions.example.invalid/asaas-webhook', {
    method: 'POST', headers: { 'asaas-access-token': env.ASAAS_WEBHOOK_TOKEN }, body: JSON.stringify({ id, event, payment }),
  }))

const checkoutBody = (asaas: AsaasFake) => JSON.parse(asaas.sent.find((entry) => entry.call === 'POST /v3/checkouts')!.body) as Row
const trialRows = (db: MemoryDb) => db.tables.billing_attempts.filter((row) => String(row.attempt_key).startsWith('trial:'))
const providerWrites = (asaas: AsaasFake) => asaas.calls.filter((call) => !call.startsWith('GET'))
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const checkoutEvent = (db: MemoryDb, event: string, checkout: Row, id = `evt_${event}_${checkout.id}`) =>
  webhookHandler(db)(new Request('https://functions.example.invalid/asaas-webhook', {
    method: 'POST', headers: { 'asaas-access-token': env.ASAAS_WEBHOOK_TOKEN }, body: JSON.stringify({ id, event, checkout }),
  }))

/** woovi-reconcile as the cron calls it, with an empty Woovi queue. */
function reconcileWorker(db: MemoryDb) {
  const worker = loadEdgeFunction('woovi-reconcile', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule(db),
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/discord.ts': discord,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/railReplacementRetry.ts': railReplacementRetry,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/promoCharges.ts': promoCharges,
    '../_shared/stripeMemberRail.ts': stripeMemberRail,
    '../_shared/woovi.ts': { ...woovi, wooviApiRequest: () => { throw new Error('unexpected Woovi call') } },
    '../_shared/wooviBilling.ts': wooviBilling,
    '../_shared/patronUpgrade.ts': patronUpgrade,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/wooviCron.ts': { isWooviCronAuthorizedRequest: () => true },
  }, env)
  return async () => {
    const response = await worker(new Request('https://functions.example.invalid/woovi-reconcile', { method: 'POST', body: '{"limit":12}' }))
    expect(response.status).toBe(200)
    return await response.json() as Row
  }
}

/** The sweep as woovi-reconcile runs it (two rows, 10 s), or with other bounds. */
const sweep = (db: MemoryDb, options: { limit?: number; budgetMs?: number } = { limit: 2, budgetMs: 10_000 }) =>
  memberTrial.sweepTrialCheckouts(billing.asBillingDbClient(db), memberTrial.memberTrialDepsFromEnv(), options)

/**
 * The analytics the grants send (GA4 purchase, PostHog), answered here; every other call goes to
 * the Asaas fake. Installs itself as the global fetch.
 */
function analyticsCalls(asaas: AsaasFake) {
  const ga4: string[] = []
  const posthog: Row[] = []
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.includes('google-analytics.com')) { ga4.push(url); return new Response(null, { status: 204 }) }
    if (url.includes('posthog.com')) { posthog.push(JSON.parse(String(init?.body ?? '{}')) as Row); return new Response('{}', { status: 200 }) }
    return asaas.fetchImpl(input, init)
  }) as typeof fetch)
  return { ga4, posthog }
}

/** A trial checkout opened and its card accepted at Asaas: the state the first charge's webhook finds. */
async function trialSale(options: { payer?: { cpf?: string; token?: string }; trials?: Row[]; profile?: Row } = {}) {
  const db = memoryDb({ trials: options.trials, profile: options.profile })
  const asaas = asaasFake()
  vi.stubGlobal('fetch', asaas.fetchImpl)
  const response = await openCheckout(db, { plan: 'card', trial: true })
  expect(response.status).toBe(200)
  const opened = await response.json() as { url: string; trial: { firstChargeAt: string } }
  const checkoutId = 'chk_1'
  const firstDue = (db.attempt(`checkout:${checkoutId}`)!.context as { trial: { firstDue: string } }).trial.firstDue
  const payment = asaas.acceptCard(checkoutId, 'sub_trial', 'pay_trial', firstDue, options.payer)
  return { db, asaas, opened, checkoutId, firstDue, payment }
}

describe('asaas-checkout opens a trial checkout whose first charge is on day 7', () => {
  it.each([
    // 23:30 in Brasília, already the next day in UTC.
    ['2026-11-21T02:30:00.000Z', '2026-11-27', '27/11/2026'],
    // 00:30 in Brasília: the day has turned in both.
    ['2026-11-21T03:30:00.000Z', '2026-11-28', '28/11/2026'],
  ])('at %s the subscription is first charged on %s (Brasília)', async (now, firstDue, printed) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(now))
    quiet()
    const db = memoryDb()
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await openCheckout(db, { plan: 'card', trial: true })
    expect(response.status).toBe(200)
    const firstChargeAt = new Date(`${firstDue}T12:00:00-03:00`).toISOString()
    expect(await response.json()).toEqual({
      url: 'https://www.asaas.com/checkoutSession/show?id=chk_1',
      trial: { days: 7, firstChargeAt },
    })
    expect(db.rpcCalls('membership_trial_checkout')).toEqual([{ p_user_id: userId, p_plan: 'card' }])
    const body = checkoutBody(asaas)
    expect(body.subscription).toEqual({ cycle: 'MONTHLY', nextDueDate: firstDue })
    // The Asaas page shows the full price and "Pagar": its item says the trial first.
    const item = (body.items as Row[])[0]
    expect(item).toEqual({
      name: 'Membro 38-0 · 7 dias grátis',
      description: `7 dias grátis, 1ª cobrança em ${printed}. Membro 38-0 · assinatura mensal`,
      quantity: 1,
      value: 10,
    })
    // The limits of the Asaas API.
    expect(String(item.name).length).toBeLessThanOrEqual(30)
    expect(String(item.description).length).toBeLessThanOrEqual(150)
    expect(db.attempt('checkout:chk_1')).toMatchObject({
      status: 'started', user_id: userId, plan: 'card', checkout_id: 'chk_1',
      context: { trial: { days: 7, firstDue }, trialSweep: 'pending' },
    })
    expect(Object.keys(db.attempt('checkout:chk_1')!.context as Row)).toEqual(['trial', 'trialSweep'])
  })

  it('keeps the card subscription the account holds on the attempt, next to the trial', async () => {
    quiet()
    const db = memoryDb({ profile: { asaas_subscription_id: 'sub_old' } })
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await openCheckout(db, { plan: 'card', trial: true })
    expect(response.status).toBe(200)
    const context = db.attempt('checkout:chk_1')!.context as Row
    expect(context).toEqual({
      replaces: { asaas: 'sub_old' }, trial: { days: 7, firstDue: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }, trialSweep: 'pending',
    })
  })

  it.each(REFUSAL_CODES)('answers 409 %s from the database and opens nothing at Asaas', async (code) => {
    const logs = quiet()
    const db = memoryDb()
    db.answers.checkout = () => ({ data: null, error: { code: 'P0001', message: code } })
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await openCheckout(db, { plan: 'card', trial: true })
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: code })
    expect(asaas.calls).toEqual([])
    expect(db.tables.billing_attempts).toEqual([])
    expect(logs.warn).toHaveBeenCalledWith('[asaas-checkout] trial refused', code)
  })

  it('answers 503 when the trial check fails, and opens nothing at Asaas (never charge today, never an unchecked trial)', async () => {
    const logs = quiet()
    const db = memoryDb()
    db.answers.checkout = () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } })
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await openCheckout(db, { plan: 'card', trial: true })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'billing-trial-check-failed' })
    expect(asaas.calls).toEqual([])
    expect(db.tables.billing_attempts).toEqual([])
    expect(logs.error).toHaveBeenCalledWith('[asaas-checkout] trial check failed', '57014', expect.any(String))
  })

  it.each([
    ['no first charge', {}],
    ['a first charge today', { firstChargeAt: 'today' }],
    ['a first charge that is no date', { firstChargeAt: 'soon' }],
  ] as [string, Row][])('answers 503 when the database gives %s: a checkout charged now is never a trial', async (_name, answer) => {
    quiet()
    const db = memoryDb()
    const today = new Date().toISOString()
    db.answers.checkout = () => ({ data: { days: 7, ...answer, ...(answer.firstChargeAt === 'today' ? { firstChargeAt: today } : {}) }, error: null })
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await openCheckout(db, { plan: 'card', trial: true })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'billing-trial-check-failed' })
    expect(asaas.calls).toEqual([])
  })

  it.each(['card-annual', 'pix', 'pix-annual', 'patron-card', ...brPlans.BR_OFFER_CARD_PLAN_KEYS])(
    'answers 409 billing-trial-plan for a trial of %s, before any check or provider call', async (plan) => {
      quiet()
      const db = memoryDb()
      const asaas = asaasFake()
      vi.stubGlobal('fetch', asaas.fetchImpl)
      const response = await openCheckout(db, { plan, trial: true })
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ error: 'billing-trial-plan' })
      expect(db.rpc).not.toHaveBeenCalled()
      expect(asaas.calls).toEqual([])
    })

  // A page loaded before the rollout sends no `trial`: Asaas gets the request it always got and the
  // attempt is written as it always was. Pinned byte for byte (the code before the trial produced
  // exactly these strings).
  it.each([
    ['no trial', {}],
    ['trial: false', { trial: false }],
    ['trial: "true" (not the boolean)', { trial: 'true' }],
  ])('with %s, the request to Asaas and the stored attempt are the ones of before the trial', async (_name, extra) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-21T02:30:00.000Z'))
    quiet()
    const db = memoryDb()
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await openCheckout(db, { plan: 'card', ...extra })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('{"url":"https://www.asaas.com/checkoutSession/show?id=chk_1"}')
    expect(asaas.sent.find((entry) => entry.call === 'POST /v3/checkouts')!.body).toBe(
      '{"billingTypes":["CREDIT_CARD"],"chargeTypes":["RECURRENT"],"minutesToExpire":60,'
      + '"callback":{"successUrl":"https://38zero.com.br/?paid=1","cancelUrl":"https://38zero.com.br/?paid=0"},'
      + '"items":[{"name":"Membro 38-0","description":"Membro 38-0 · assinatura mensal","quantity":1,"value":10}],'
      + `"externalReference":"${userId}","subscription":{"cycle":"MONTHLY","nextDueDate":"2026-11-20"}}`,
    )
    expect(db.writes.filter((write) => write.table === 'billing_attempts').map((write) => write.row)).toEqual([
      `{"attempt_key":"checkout:chk_1","status":"started","user_id":"${userId}","email":"${email}","checkout_id":"chk_1",`
      + '"plan":"card","tier":"member","provider_status":"CHECKOUT_CREATED","amount":10,"provider":"asaas","currency":"BRL",'
      + '"updated_at":"2026-11-21T02:30:00.000Z"}',
    ])
    expect(db.rpcCalls('membership_trial_checkout')).toEqual([])
  })
})

describe('the first charge of a trial checkout starts the trial (PAYMENT_CREATED, asaas-reconcile)', () => {
  it('starts it once: the webhook starts it, a second event and the reconcile find it already started', async () => {
    const logs = quiet()
    const { db, asaas, payment, firstDue, opened } = await trialSale()
    const response = await webhook(db, 'PAYMENT_CREATED', payment)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('ignored')

    const firstChargeAt = new Date(`${firstDue}T12:00:00-03:00`).toISOString()
    expect(opened.trial.firstChargeAt).toBe(firstChargeAt)
    expect(db.rpcCalls('start_membership_trial')).toEqual([{
      p_user_id: userId,
      p_provider: 'asaas',
      p_plan: 'card',
      p_subscription_id: 'sub_trial',
      p_first_charge_at: firstChargeAt,
      p_payer_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF_DIGITS),
      p_card_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'card', CARD_TOKEN),
      p_profile_patch: { asaas_customer_id: CUSTOMER, asaas_subscription_id: 'sub_trial', asaas_canceled: false },
    }])
    expect(asaas.calls).toEqual(expect.arrayContaining([`GET /v3/customers/${CUSTOMER}`, 'GET /v3/subscriptions/sub_trial']))
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_trial', asaas_customer_id: CUSTOMER })
    expect(trialRows(db)).toEqual([{
      provider: 'asaas',
      attempt_key: 'trial:sub_trial',
      status: 'ignored',
      user_id: userId,
      checkout_id: 'chk_1',
      provider_status: 'TRIAL',
      event_type: 'TRIAL_STARTED',
      error: null,
      context: { subscription: 'sub_trial', payment: 'pay_trial', customer: CUSTOMER, firstDue },
      currency: 'BRL',
      created_at: expect.any(String),
      updated_at: expect.any(String),
    }])
    // Bookkeeping only: nothing the plan or user lookups of a subscription read.
    for (const column of ['subscription_id', 'plan', 'payment_id', 'customer_id']) expect(trialRows(db)[0]).not.toHaveProperty(column)
    expect(new TextEncoder().encode(JSON.stringify(trialRows(db)[0].context)).length).toBeLessThan(512)

    // Asaas delivers the event again.
    const again = await webhook(db, 'PAYMENT_CREATED', payment, 'evt_redelivered')
    expect(await again.text()).toBe('ignored')
    // The buyer's browser comes back.
    const back = await reconcile(db)
    expect(await back.json()).toEqual({
      paid: false,
      trial: { state: 'started', firstChargeAt, accessUntil: later(firstChargeAt, 3) },
    })
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(3)
    expect(db.tables.membership_trials).toHaveLength(1)
    expect(trialRows(db)).toHaveLength(1)
    expect(trialRows(db)[0]).toMatchObject({ event_type: 'TRIAL_STARTED', error: null })
    // The reconcile re-records the checkout attempt and keeps what the checkout wrote in context.
    expect(db.attempt('checkout:chk_1')).toMatchObject({ event_type: 'RECONCILE', context: { trial: { days: 7, firstDue } } })
    // Nothing was removed, paused or charged at Asaas.
    expect(providerWrites(asaas)).toEqual(['POST /v3/checkouts'])
    expect(asaas.asaas.payments.get('pay_trial')).toMatchObject({ status: 'PENDING', deleted: false })
    expect(logs.log).toHaveBeenCalledWith('[member-trial] started', expect.any(String))
  })

  it('starts it from asaas-reconcile when the browser comes back before the webhook', async () => {
    quiet()
    const { db, firstDue } = await trialSale()
    const back = await reconcile(db)
    const firstChargeAt = new Date(`${firstDue}T12:00:00-03:00`).toISOString()
    expect(await back.json()).toEqual({ paid: false, trial: { state: 'started', firstChargeAt, accessUntil: later(firstChargeAt, 3) } })
    expect(db.tables.membership_trials).toEqual([expect.objectContaining({ user_id: userId, subscription_id: 'sub_trial' })])
    expect(trialRows(db)).toHaveLength(1)
  })

  it('takes the account from the checkout attempt the server wrote, never from the payload', async () => {
    quiet()
    const { db, payment } = await trialSale()
    const forged = { ...payment, externalReference: otherUser }
    await webhook(db, 'PAYMENT_CREATED', forged)
    expect(db.rpcCalls('start_membership_trial')).toEqual([expect.objectContaining({ p_user_id: userId })])
    expect(db.tables.membership_trials).toEqual([expect.objectContaining({ user_id: userId })])
    expect(trialRows(db)[0]).toMatchObject({ user_id: userId })
  })

  it('starts nothing for the charge of a checkout opened without a trial', async () => {
    quiet()
    const db = memoryDb()
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    expect((await openCheckout(db, { plan: 'card' })).status).toBe(200)
    const payment = asaas.acceptCard('chk_1', 'sub_plain', 'pay_plain', brasiliaDay(Date.now()))
    expect(await (await webhook(db, 'PAYMENT_CREATED', payment)).text()).toBe('ignored')
    const back = await reconcile(db)
    expect(await back.json()).toMatchObject({ paid: false, reason: 'not-paid-yet' })
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
    expect(trialRows(db)).toEqual([])
    expect(asaas.calls.filter((call) => call.startsWith('GET /v3/customers') || call === 'GET /v3/subscriptions/sub_plain')).toEqual([])
    expect(db.profile()).toMatchObject({ paid: false })
  })

  it.each([
    ['a Pix charge', { billingType: 'PIX' }],
    ['a removed charge', { deleted: true }],
    ['a charge of another checkout', { checkoutSession: 'chk_other' }],
  ])('starts nothing for %s', async (_name, change) => {
    quiet()
    const { db, payment } = await trialSale()
    const started = await memberTrial.startCardTrial(billing.asBillingDbClient(db), { payment: { ...payment, ...change }, checkoutId: 'chk_1' }, memberTrial.memberTrialDepsFromEnv())
    expect(started).toBeNull()
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
  })

  it('a charge with no subscription never reaches the trial from the webhook', async () => {
    quiet()
    const { db, payment } = await trialSale()
    const single = { ...payment }
    delete single.subscription
    await webhook(db, 'PAYMENT_CREATED', single)
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
  })

  it.each(['PAYMENT_UPDATED', 'PAYMENT_OVERDUE'])('starts nothing on %s: only the creation of the first charge starts it', async (event) => {
    quiet()
    const { db, payment } = await trialSale()
    await webhook(db, event, payment)
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
  })

  it('removes the subscription of a refused trial at Asaas and keeps the reason; a later event removes it again without error', async () => {
    const logs = quiet()
    const payerHash = await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF_DIGITS)
    const { db, asaas, payment } = await trialSale({
      trials: [{ id: 1, user_id: otherUser, provider: 'asaas', plan: 'card', subscription_id: 'sub_earlier', payer_hash: payerHash }],
    })
    const response = await webhook(db, 'PAYMENT_CREATED', payment)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('ignored')
    expect(asaas.calls).toContain('DELETE /v3/subscriptions/sub_trial')
    // The pending first charge went with the subscription: nobody is charged on day 7.
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: true })
    expect(asaas.asaas.payments.get('pay_trial')).toMatchObject({ deleted: true })
    expect(trialRows(db)).toEqual([expect.objectContaining({
      attempt_key: 'trial:sub_trial', status: 'ignored', event_type: 'TRIAL_REFUSED', provider_status: 'TRIAL',
      user_id: userId, checkout_id: 'chk_1', error: 'billing-trial-payer-used',
      context: { subscription: 'sub_trial', payment: 'pay_trial', customer: CUSTOMER, removed: true },
    })])
    expect(db.profile()).toMatchObject({ paid: false })
    expect(db.tables.membership_trials).toHaveLength(1)
    // The log no longer shows the removed charge as pending.
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'canceled', provider_status: 'DELETED', event_type: 'PAYMENT_CREATED' })

    // The next event asks Asaas again: 404 counts as removed.
    const deletes = () => asaas.calls.filter((call) => call === 'DELETE /v3/subscriptions/sub_trial').length
    await webhook(db, 'PAYMENT_CREATED', payment, 'evt_again')
    expect(deletes()).toBe(2)
    expect(trialRows(db)).toEqual([expect.objectContaining({ error: 'billing-trial-payer-used', context: expect.objectContaining({ removed: true }) })])
    expect(logs.error).not.toHaveBeenCalled()
  })

  it('answers the refusal to the browser when asaas-reconcile is the first to see the charge', async () => {
    quiet()
    const { db, asaas } = await trialSale({
      trials: [{ id: 1, user_id: otherUser, provider: 'asaas', plan: 'card', subscription_id: 'sub_earlier',
        card_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'card', CARD_TOKEN) }],
    })
    const back = await reconcile(db)
    expect(await back.json()).toEqual({ paid: false, trial: { state: 'refused', reason: 'billing-trial-payer-used' } })
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: true })
  })

  it('answers the stored refusal to the browser when the webhook refused and removed the subscription first', async () => {
    quiet()
    const { db, asaas, payment } = await trialSale({
      trials: [{ id: 1, user_id: otherUser, provider: 'asaas', plan: 'card', subscription_id: 'sub_earlier',
        payer_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF_DIGITS) }],
    })
    await webhook(db, 'PAYMENT_CREATED', payment)
    expect(asaas.asaas.payments.get('pay_trial')).toMatchObject({ deleted: true })
    const back = await reconcile(db)
    expect(await back.json()).toEqual({ paid: false, trial: { state: 'refused', reason: 'billing-trial-payer-used' } })
    expect(db.profile()).toMatchObject({ paid: false })
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
    // The deleted charge stays closed in the log after the reconcile read it again.
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'canceled', provider_status: 'DELETED' })
  })

  it('answers not-paid-yet, not an older refusal, for a newer checkout Asaas has not shown as paid', async () => {
    quiet()
    const { db, asaas, payment } = await trialSale({
      trials: [{ id: 1, user_id: otherUser, provider: 'asaas', plan: 'card', subscription_id: 'sub_earlier',
        payer_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF_DIGITS) }],
    })
    await webhook(db, 'PAYMENT_CREATED', payment)
    expect(trialRows(db)).toEqual([expect.objectContaining({ checkout_id: 'chk_1', error: 'billing-trial-payer-used' })])
    // The player then buys the plan without a trial and comes back before its charge shows as paid.
    expect((await openCheckout(db, { plan: 'card' })).status).toBe(200)
    const sessions = db.tables.asaas_checkout_sessions
    expect(sessions.map((row) => row.checkout_id)).toEqual(['chk_1', 'chk_2'])
    Object.assign(sessions[0], { created_at: '2026-12-01T10:00:00.000Z' })
    Object.assign(sessions[1], { created_at: '2026-12-01T10:05:00.000Z' })
    const back = await reconcile(db)
    expect(await back.json()).toMatchObject({ paid: false, reason: 'not-paid-yet' })
    expect(asaas.calls).toContain('GET /v3/payments')
    expect(db.profile()).toMatchObject({ paid: false })
  })

  it('stores a deleted charge as DELETED, not as the PENDING status Asaas still reports', async () => {
    quiet()
    const { db, payment } = await trialSale()
    await webhook(db, 'PAYMENT_DELETED', { ...payment, status: 'PENDING', deleted: true })
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'canceled', provider_status: 'DELETED', event_type: 'PAYMENT_DELETED' })
  })

  it('treats a refusal the database raises like one it answers: the subscription is removed', async () => {
    quiet()
    const { db, asaas, payment } = await trialSale()
    db.answers.start = () => ({ data: null, error: { code: 'P0001', message: 'billing-trial-used' } })
    await webhook(db, 'PAYMENT_CREATED', payment)
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: true })
    expect(trialRows(db)).toEqual([expect.objectContaining({ event_type: 'TRIAL_REFUSED', error: 'billing-trial-used' })])
  })

  it('removes nothing and records nothing when the start fails for another reason, and the webhook still answers 200', async () => {
    const logs = quiet()
    const { db, asaas, payment } = await trialSale()
    db.answers.start = () => ({ data: null, error: { code: 'XX000', message: 'connection lost' } })
    const response = await webhook(db, 'PAYMENT_CREATED', payment)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('ignored')
    expect(asaas.calls).not.toContain('DELETE /v3/subscriptions/sub_trial')
    expect(trialRows(db)).toEqual([])
    expect(logs.error).toHaveBeenCalledWith('[member-trial] trial not started', expect.stringContaining('start-trial-failed:XX000'))
  })

  it('keeps a failed removal on the row, and the next event removes it', async () => {
    const logs = quiet()
    const { db, asaas, payment } = await trialSale({
      trials: [{ id: 1, user_id: otherUser, provider: 'asaas', plan: 'card', subscription_id: 'sub_earlier',
        payer_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF_DIGITS) }],
    })
    asaas.asaas.refuse.remove = true
    await webhook(db, 'PAYMENT_CREATED', payment)
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: false })
    expect(trialRows(db)).toEqual([expect.objectContaining({
      event_type: 'TRIAL_REFUSED',
      error: 'billing-trial-payer-used | asaas-subscription-delete-http-500 | internal_error: Erro interno.',
      context: expect.objectContaining({ removed: false }),
    })])
    expect(logs.error).toHaveBeenCalledWith('[member-trial] refused trial: subscription NOT removed', expect.any(String))
    // The charge still exists at Asaas, so the log keeps it pending.
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'started', provider_status: 'PENDING' })

    asaas.asaas.refuse.remove = false
    await webhook(db, 'PAYMENT_CREATED', payment, 'evt_again')
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: true })
    expect(trialRows(db)).toEqual([expect.objectContaining({ error: 'billing-trial-payer-used', context: expect.objectContaining({ removed: true }) })])
  })

  it.each([
    ['Asaas answers 500 to the reads', { down: { customer: true, subscriptionRead: true } }],
    ['the reads never reach Asaas', { down: { network: true } }],
    ['the customer has no document', { payer: { token: CARD_TOKEN } }],
  ])('starts the trial without the payer check when %s, and the record says so', async (_name, setup) => {
    quiet()
    const { db, asaas, payment } = await trialSale({ payer: 'payer' in setup ? setup.payer : undefined })
    if ('down' in setup) Object.assign(asaas.down, setup.down)
    await webhook(db, 'PAYMENT_CREATED', payment)
    const [args] = db.rpcCalls('start_membership_trial')
    expect(args).toMatchObject({ p_user_id: userId, p_payer_hash: null })
    if ('down' in setup) expect(args).toMatchObject({ p_card_hash: null })
    expect(db.tables.membership_trials).toHaveLength(1)
    expect(db.profile()).toMatchObject({ paid: true })
    expect(trialRows(db)).toEqual([expect.objectContaining({ event_type: 'TRIAL_STARTED', error: 'payer-unchecked' })])
  })

  it('never stores or logs the document, the card token or the payer\'s e-mail, nor the customer id in its own log lines', async () => {
    const logs = quiet()
    const { db, payment } = await trialSale()
    await webhook(db, 'PAYMENT_CREATED', payment)
    await webhook(db, 'PAYMENT_CREATED', payment, 'evt_again')
    await reconcile(db)
    // And the refusal path.
    const refused = await trialSale({
      trials: [{ id: 1, user_id: otherUser, provider: 'asaas', plan: 'card', subscription_id: 'sub_earlier',
        payer_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF_DIGITS) }],
    })
    refused.asaas.asaas.refuse.remove = true
    await webhook(refused.db, 'PAYMENT_CREATED', refused.payment)
    const stored = JSON.stringify([db.tables, db.rpc.mock.calls, refused.db.tables, refused.db.rpc.mock.calls])
    const logged = [logs.log, logs.warn, logs.error].flatMap((spy) => spy.mock.calls).map((call) => JSON.stringify(call))
    for (const secret of [CPF, CPF_DIGITS, CARD_TOKEN, PAYER_EMAIL]) {
      expect(stored).not.toContain(secret)
      expect(logged.join('\n')).not.toContain(secret)
    }
    const trialLines = logged.filter((line) => line.includes('[member-trial]'))
    expect(trialLines.length).toBeGreaterThan(0)
    expect(trialLines.join('\n')).not.toContain(CUSTOMER)
  })
})

describe('the payer hash', () => {
  const secret = env.SUPABASE_SERVICE_ROLE_KEY

  it('is HMAC-SHA256 of trial-payer:v1:<kind>:<value> under a key derived from the service-role key', async () => {
    const key = createHmac('sha256', secret).update('member-trial-payer-v1').digest()
    expect(await trialPayerHash(secret, 'doc', CPF)).toBe(createHmac('sha256', key).update(`trial-payer:v1:doc:${CPF_DIGITS}`).digest('hex'))
    expect(await trialPayerHash(secret, 'card', CARD_TOKEN)).toBe(createHmac('sha256', key).update(`trial-payer:v1:card:${CARD_TOKEN}`).digest('hex'))
  })

  it('is stable, ignores the punctuation of the CPF/CNPJ and differs by kind and by key', async () => {
    const doc = await trialPayerHash(secret, 'doc', CPF)
    expect(doc).toMatch(/^[0-9a-f]{64}$/)
    expect(await trialPayerHash(secret, 'doc', CPF)).toBe(doc)
    expect(await trialPayerHash(secret, 'doc', CPF_DIGITS)).toBe(doc)
    expect(await trialPayerHash(secret, 'doc', ` ${CPF_DIGITS.slice(0, 3)} ${CPF_DIGITS.slice(3)} `)).toBe(doc)
    expect(await trialPayerHash(secret, 'card', CPF_DIGITS)).not.toBe(doc)
    expect(await trialPayerHash('another-project-key', 'doc', CPF)).not.toBe(doc)
    expect(await trialPayerHash(secret, 'doc', '12.345.678/0001-95')).toMatch(/^[0-9a-f]{64}$/)
    expect(await trialPayerHash(secret, 'doc', '12.345.678/0001-95')).toBe(await trialPayerHash(secret, 'doc', '12345678000195'))
  })

  it.each([
    ['a document of 10 digits', 'doc', '1234567890'],
    ['a document of 12 digits', 'doc', '123456789012'],
    ['no document', 'doc', undefined],
    ['a number instead of text', 'doc', 12345678909],
    ['no card token', 'card', ''],
  ] as const)('is null for %s', async (_name, kind, value) => {
    expect(await trialPayerHash(secret, kind, value)).toBeNull()
  })

  it('is null without a key', async () => {
    expect(await trialPayerHash(undefined, 'doc', CPF)).toBeNull()
  })
})

describe('trialOf reads the trial of a checkout attempt', () => {
  it('reads days and firstDue', () => {
    expect(trialOf({ replaces: { asaas: 'sub_old' }, trial: { days: 7, firstDue: '2026-11-27' } })).toEqual({ days: 7, firstDue: '2026-11-27' })
  })

  it.each([
    ['no context', null],
    ['no trial', { replaces: { asaas: 'sub_old' } }],
    ['a trial that is no object', { trial: 'yes' }],
    ['no days', { trial: { firstDue: '2026-11-27' } }],
    ['days as text', { trial: { days: '7', firstDue: '2026-11-27' } }],
    ['no first charge day', { trial: { days: 7 } }],
    ['a first charge day that is no date', { trial: { days: 7, firstDue: 'next week' } }],
    ['a timestamp instead of a day', { trial: { days: 7, firstDue: '2026-11-27T15:00:00Z' } }],
  ])('is null with %s', (_name, context) => {
    expect(trialOf(context)).toBeNull()
  })
})

describe('asaas-cancel during the trial removes the subscription instead of pausing it', () => {
  async function startedTrial() {
    const sale = await trialSale()
    await webhook(sale.db, 'PAYMENT_CREATED', sale.payment)
    expect(sale.db.tables.membership_trials).toHaveLength(1)
    return sale
  }

  it('removes the subscription (its pending first charge with it) and ends the trial at the first charge', async () => {
    quiet()
    const { db, asaas, firstDue } = await startedTrial()
    const response = await cancel(db)
    expect(response.status).toBe(200)
    const firstChargeAt = new Date(`${firstDue}T12:00:00-03:00`).toISOString()
    expect(await response.json()).toEqual({ ok: true, trial: true, accessUntil: firstChargeAt })
    expect(asaas.calls).toContain('DELETE /v3/subscriptions/sub_trial')
    expect(asaas.calls.filter((call) => call.startsWith('PUT'))).toEqual([])
    expect(asaas.asaas.payments.get('pay_trial')).toMatchObject({ deleted: true })
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'canceled', provider_status: 'DELETED' })
    expect(db.rpcCalls('cancel_membership_trial')).toEqual([{ p_user_id: userId }])
    expect(db.tables.membership_trials[0]).toMatchObject({ canceled_at: expect.any(String), access_until: firstChargeAt })
  })

  it('changes nothing when Asaas refuses the removal, and says why', async () => {
    const logs = quiet()
    const { db, asaas } = await startedTrial()
    asaas.asaas.refuse.remove = true
    const before = JSON.stringify(db.tables)
    const response = await cancel(db)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Erro interno.' })
    expect(db.rpcCalls('cancel_membership_trial')).toEqual([])
    expect(asaas.calls.filter((call) => call.startsWith('PUT'))).toEqual([])
    expect(asaas.asaas.payments.get('pay_trial')).toMatchObject({ deleted: false })
    expect(JSON.stringify(db.tables)).toBe(before)
    expect(logs.error).toHaveBeenCalledWith('[asaas-cancel] trial subscription not removed', 'asaas-subscription-delete-http-500', expect.any(String))
  })

  it('counts a subscription Asaas no longer has as removed, and saves the cancel', async () => {
    quiet()
    const { db, asaas } = await startedTrial()
    asaas.asaas.subscriptions.delete('sub_trial')
    const response = await cancel(db)
    expect(await response.json()).toMatchObject({ ok: true, trial: true })
    expect(db.rpcCalls('cancel_membership_trial')).toHaveLength(1)
  })

  it('when the first charge landed meanwhile, keeps the paid time and the profile stops naming the removed subscription', async () => {
    quiet()
    const { db, asaas } = await startedTrial()
    db.answers.convertOnCancel = true
    const response = await cancel(db)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(asaas.calls).toContain('DELETE /v3/subscriptions/sub_trial')
    expect(db.profile()).toMatchObject({ asaas_subscription_id: null, paid: true })
  })

  it('pauses as before once the trial converted (the first charge was paid)', async () => {
    quiet()
    const { db, asaas } = await startedTrial()
    db.tables.membership_trials[0].converted_at = new Date().toISOString()
    const response = await cancel(db)
    expect(await response.json()).toEqual({ ok: true })
    expect(asaas.sent.filter((entry) => entry.call === 'PUT /v3/subscriptions/sub_trial').map((entry) => entry.body)).toEqual(['{"status":"INACTIVE"}', '{"status":"INACTIVE"}'])
    expect(asaas.calls).not.toContain('DELETE /v3/subscriptions/sub_trial')
    expect(db.rpcCalls('cancel_membership_trial')).toEqual([])
    expect(db.profile()).toMatchObject({ asaas_canceled: true, asaas_subscription_id: 'sub_trial' })
  })

  it('pauses as before for a member with no trial', async () => {
    quiet()
    const db = memoryDb({ profile: { paid: true, asaas_subscription_id: 'sub_member' } })
    const asaas = asaasFake()
    asaas.subscription('sub_member', { pay_paid: 'RECEIVED' })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await cancel(db)
    expect(await response.json()).toEqual({ ok: true })
    expect(asaas.calls).toEqual(['PUT /v3/subscriptions/sub_member', 'GET /v3/payments', 'PUT /v3/subscriptions/sub_member', 'GET /v3/payments'])
    expect(asaas.sent.map((entry) => entry.body)).toEqual(['{"status":"INACTIVE"}', '{"status":"INACTIVE"}'])
    expect(db.rpcCalls('cancel_membership_trial')).toEqual([])
    expect(db.profile()).toMatchObject({ asaas_canceled: true })
  })

  it('pauses as before when the account\'s trial was of another subscription', async () => {
    quiet()
    const db = memoryDb({
      profile: { paid: true, asaas_subscription_id: 'sub_member' },
      trials: [{ id: 1, user_id: userId, provider: 'asaas', plan: 'card', subscription_id: 'sub_old_trial', canceled_at: null, converted_at: null }],
    })
    const asaas = asaasFake()
    asaas.subscription('sub_member', { pay_paid: 'RECEIVED' })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    await cancel(db)
    expect(asaas.calls).toEqual(['PUT /v3/subscriptions/sub_member', 'GET /v3/payments', 'PUT /v3/subscriptions/sub_member', 'GET /v3/payments'])
  })

  it('answers 503 and changes nothing when the trial cancel is not saved; trying again saves it', async () => {
    quiet()
    const { db, asaas } = await startedTrial()
    db.answers.cancelError = true
    const failed = await cancel(db)
    expect(failed.status).toBe(503)
    expect(await failed.json()).toEqual({ error: 'billing-trial-cancel-failed' })
    db.answers.cancelError = false
    const retried = await cancel(db)
    expect(await retried.json()).toMatchObject({ ok: true, trial: true })
    expect(asaas.calls.filter((call) => call === 'DELETE /v3/subscriptions/sub_trial')).toHaveLength(2)
  })
})

describe('after a member cancels the card subscription', () => {
  const paidUntil = () => new Date(Date.now() + 20 * DAY_MS).toISOString()

  it('keeps the paid access and the earlier payment when the webhook reports the removed charge', async () => {
    quiet()
    const until = paidUntil()
    const db = memoryDb({ profile: { paid: true, paid_until: until, asaas_subscription_id: 'sub_member' } })
    const paid = {
      provider: 'asaas', attempt_key: 'payment:pay_paid', user_id: userId, payment_id: 'pay_paid', subscription_id: 'sub_member',
      status: 'approved', provider_status: 'CONFIRMED', plan: 'card', tier: 'member', amount: 10, updated_at: '2026-11-05T12:00:00.000Z',
    }
    db.tables.billing_attempts.push({ ...paid })
    const asaas = asaasFake()
    asaas.subscription('sub_member', { pay_paid: 'CONFIRMED', pay_next: 'PENDING' })
    vi.stubGlobal('fetch', asaas.fetchImpl)

    expect(await (await cancel(db)).json()).toEqual({ ok: true })
    const removed = asaas.asaas.payments.get('pay_next')!
    expect(removed).toMatchObject({ deleted: true })
    const profile = { ...db.profile() }
    expect(profile).toMatchObject({ paid: true, paid_until: until, asaas_canceled: true })

    const response = await webhook(db, 'PAYMENT_DELETED', { ...removed })
    expect(response.status).toBe(200)
    expect(db.profile()).toEqual(profile)
    expect(db.attempt('payment:pay_paid')).toEqual(paid)
    expect(db.attempt('payment:pay_next')).toMatchObject({ status: 'canceled' })
    expect(db.rpcCalls('grant_asaas_payment')).toEqual([])
    // The reversal names the removed charge alone; that it leaves a paid first purchase as it is runs in smoke.sql.
    expect(db.rpcCalls('referral_reverse_payment')).toEqual([
      { p_provider: 'asaas', p_payment_key: 'pay_next', p_reason: 'PAYMENT_DELETED' },
    ])
  })

  it('can subscribe again once the access lapsed: a new checkout, charged from today', async () => {
    quiet()
    const db = memoryDb({ profile: {
      paid: true, paid_until: new Date(Date.now() - 5 * DAY_MS).toISOString(), asaas_subscription_id: 'sub_member', asaas_canceled: true,
    } })
    const asaas = asaasFake()
    asaas.subscription('sub_member', { pay_paid: 'RECEIVED' }, { status: 'INACTIVE' })
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const response = await openCheckout(db, { plan: 'card' })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ url: expect.stringContaining('chk_1') })
    expect(String((checkoutBody(asaas).subscription as Row).nextDueDate).slice(0, 10)).toBe(brasiliaDay(Date.now()))
    expect(db.attempt('checkout:chk_1')).toMatchObject({ context: { replaces: { asaas: 'sub_member' } } })
  })
})

describe('the first charge must be the pending charge of day 7 (startCardTrial)', () => {
  it.each([
    ['already charged (Asaas charged today)', (today: string) => ({ status: 'CONFIRMED', dueDate: today }), 'CONFIRMED'],
    ['pending on another day', (_today: string, firstDue: string) => ({ dueDate: noonPlus(firstDue, 1).slice(0, 10) }), 'PENDING'],
    ['awaiting risk analysis', () => ({ status: 'AWAITING_RISK_ANALYSIS' }), 'AWAITING_RISK_ANALYSIS'],
  ] as [string, (today: string, firstDue: string) => Row, string][])('starts no trial for a first charge %s: no Asaas call, the subscription stays, the row says why', async (_name, change, status) => {
    const logs = quiet()
    const { db, asaas, payment, firstDue } = await trialSale()
    const charge = { ...payment, ...change(brasiliaDay(Date.now()), firstDue) }
    const calls = asaas.calls.length
    const response = await webhook(db, 'PAYMENT_CREATED', charge)
    expect(response.status).toBe(200)
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
    // Not a read of the payer, not a removal, not a pause.
    expect(asaas.calls.slice(calls)).toEqual([])
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: false })
    expect(db.profile()).toMatchObject({ paid: false })
    expect(trialRows(db)).toEqual([expect.objectContaining({
      attempt_key: 'trial:sub_trial', status: 'ignored', event_type: 'TRIAL_UNEXPECTED', provider_status: 'TRIAL',
      user_id: userId, checkout_id: 'chk_1',
      error: `unexpected-first-charge:${status}:${charge.dueDate}`,
      context: expect.objectContaining({ subscription: 'sub_trial', firstDue, dueDate: charge.dueDate, status }),
    })])
    const line = logs.warn.mock.calls.find(([tag]) => tag === '[member-trial] unexpected first charge')
    expect(JSON.parse(String(line?.[1]))).toEqual({ status, dueDate: charge.dueDate, firstDue })
    for (const id of [userId, CUSTOMER, 'sub_trial', 'pay_trial', 'chk_1']) expect(String(line?.[1])).not.toContain(id)
  })

  it('keeps the row of a trial that started when its first charge shows up overdue (the browser comes back after day 7)', async () => {
    quiet()
    const { db, payment } = await trialSale()
    await webhook(db, 'PAYMENT_CREATED', payment)
    const started = JSON.stringify(trialRows(db))
    const result = await memberTrial.startCardTrial(billing.asBillingDbClient(db), { payment: { ...payment, status: 'OVERDUE' }, checkoutId: 'chk_1' }, memberTrial.memberTrialDepsFromEnv())
    expect(result).toBeNull()
    expect(JSON.stringify(trialRows(db))).toBe(started)
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
  })

  it('asks Asaas nothing and records nothing for a later invoice of the subscription (PAYMENT_CREATED of month 2)', async () => {
    const logs = quiet()
    const { db, asaas, payment, firstDue } = await trialSale()
    await webhook(db, 'PAYMENT_CREATED', payment)
    const calls = asaas.calls.length
    const rows = JSON.stringify(trialRows(db))
    const nextMonth = noonPlus(firstDue, 30).slice(0, 10)
    const response = await webhook(db, 'PAYMENT_CREATED', { ...payment, id: 'pay_month_2', dueDate: nextMonth })
    expect(await response.text()).toBe('ignored')
    expect(asaas.calls.slice(calls)).toEqual([])
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
    expect(JSON.stringify(trialRows(db))).toBe(rows)
    expect(logs.warn.mock.calls.filter(([tag]) => tag === '[member-trial] unexpected first charge')).toEqual([])
  })
})

describe('CHECKOUT_PAID of a trial checkout grants nothing (asaas-webhook)', () => {
  it('starts the trial once and grants no month, sends no purchase and records no referral', async () => {
    quiet()
    const { db, asaas, payment, firstDue } = await trialSale({ profile: { analytics_opt_out: false } })
    Object.assign(env, { GA4_MP_MEASUREMENT_ID: 'G-TEST', GA4_MP_API_SECRET: 'ga4-secret' })
    const sent = analyticsCalls(asaas)
    for (const id of ['evt_checkout_1', 'evt_checkout_2']) {
      const response = await checkoutEvent(db, 'CHECKOUT_PAID', { id: 'chk_1', status: 'PAID', customer: CUSTOMER }, id)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('ignored')
    }
    // The charge's own event comes too.
    await webhook(db, 'PAYMENT_CREATED', payment)
    expect(db.tables.membership_trials).toEqual([expect.objectContaining({ user_id: userId, subscription_id: 'sub_trial' })])
    expect(db.rpcCalls('start_membership_trial').map((args) => args?.p_subscription_id)).toEqual(['sub_trial', 'sub_trial', 'sub_trial'])
    expect(db.rpcCalls('grant_billing_entitlement')).toEqual([])
    expect(db.rpcCalls('grant_asaas_payment')).toEqual([])
    expect(db.rpcCalls('referral_record_payment')).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sent.ga4).toEqual([])
    // The trial's clock, not a paid month on top of it.
    const firstChargeAt = new Date(`${firstDue}T12:00:00-03:00`).toISOString()
    expect(db.profile()).toMatchObject({ paid: true, paid_until: later(firstChargeAt, 3) })
    // Nothing reads as a payment: no approved row at all.
    expect(db.tables.billing_attempts.filter((row) => row.status === 'approved')).toEqual([])
    expect(trialRows(db)).toEqual([expect.objectContaining({ event_type: 'TRIAL_STARTED' })])
  })

  it('answers 200 and grants nothing when Asaas does not list the charge: the sweep starts the trial', async () => {
    quiet()
    const { db, asaas } = await trialSale()
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if (url.pathname === '/v3/payments') return new Response('{}', { status: 503 })
      return asaas.fetchImpl(input, init)
    }) as typeof fetch)
    const response = await checkoutEvent(db, 'CHECKOUT_PAID', { id: 'chk_1', status: 'PAID' })
    expect(response.status).toBe(200)
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
    expect(db.rpcCalls('grant_billing_entitlement')).toEqual([])
    expect(db.tables.billing_attempts.filter((row) => row.status === 'approved')).toEqual([])
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'pending' })
  })

  it('grants a checkout without a trial as before (the checkout counts as paid)', async () => {
    quiet()
    const db = memoryDb({ profile: { analytics_opt_out: false } })
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    expect((await openCheckout(db, { plan: 'card' })).status).toBe(200)
    asaas.acceptCard('chk_1', 'sub_plain', 'pay_plain', brasiliaDay(Date.now()))
    Object.assign(env, { GA4_MP_MEASUREMENT_ID: 'G-TEST', GA4_MP_API_SECRET: 'ga4-secret' })
    const sent = analyticsCalls(asaas)
    const response = await checkoutEvent(db, 'CHECKOUT_PAID', { id: 'chk_1', status: 'PAID', customer: CUSTOMER })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('ok')
    expect(db.rpcCalls('grant_billing_entitlement')).toEqual([expect.objectContaining({ p_provider: 'asaas', p_grant_key: 'checkout:chk_1', p_user_id: userId })])
    expect(db.attempt('checkout:chk_1')).toMatchObject({ status: 'approved', event_type: 'CHECKOUT_PAID' })
    await vi.waitFor(() => expect(sent.ga4).toHaveLength(1))
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
  })
})

describe('the scheduled sweep starts the trials no event started and removes the refused ones (woovi-reconcile)', () => {
  const T0 = Date.parse('2026-11-21T15:00:00.000Z')

  function clock() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    return (ms: number) => vi.setSystemTime(T0 + ms)
  }

  /** A trial checkout of another account, completed at Asaas, its webhook lost. */
  function seedCheckout(db: MemoryDb, asaas: AsaasFake, n: number, firstDue: string, updatedAt: number) {
    const checkoutId = `chk_seed_${n}`
    db.tables.billing_attempts.push({
      provider: 'asaas', attempt_key: `checkout:${checkoutId}`, status: 'started', user_id: `00000000-0000-4000-8000-00000002170${n}`,
      checkout_id: checkoutId, plan: 'card', provider_status: 'CHECKOUT_CREATED',
      context: { trial: { days: 7, firstDue }, trialSweep: 'pending' },
      created_at: new Date(T0).toISOString(), updated_at: new Date(updatedAt).toISOString(),
    })
    asaas.acceptCard(checkoutId, `sub_seed_${n}`, `pay_seed_${n}`, firstDue, {})
    return checkoutId
  }
  const lists = (asaas: AsaasFake) => asaas.calls.filter((call) => call === 'GET /v3/payments')

  it.each(['browser', 'sweep'])('finds a charge through a later subscription page in the %s when the checkout filter misses', async path => {
    quiet()
    const at = clock()
    const { db, asaas } = await trialSale()
    asaas.down.checkoutFilter = true
    const subscriptions = asaas.asaas.subscriptions
    const own = subscriptions.get('sub_trial')!
    subscriptions.clear()
    for (let i = 0; i < 100; i++) asaas.subscription(`sub_other_${i}`, {}, { checkoutSession: 'another' })
    subscriptions.set('sub_trial', own)
    asaas.asaas.payments.get('pay_trial')!.billingType = 'UNDEFINED'
    at(3 * HOUR)
    if (path === 'browser') expect(await (await reconcile(db)).json()).toMatchObject({ trial: { state: 'started' } })
    else expect(await sweep(db)).toMatchObject({ started: 1, closed: 0 })
    expect(db.profile().asaas_subscription_id).toBe('sub_trial')
  })

  /** A newer trial checkout of the same account that Asaas never completed. */
  function abandonedCheckout(db: MemoryDb, firstDue: string) {
    const row = db.attempt('checkout:chk_1')!
    db.tables.billing_attempts.push({
      ...row, attempt_key: 'checkout:chk_2', checkout_id: 'chk_2', status: 'started', provider_status: 'CHECKOUT_CREATED',
      context: { trial: { days: 7, firstDue }, trialSweep: 'pending' }, created_at: later(String(row.created_at), 1),
    })
    db.tables.asaas_checkout_sessions.push({ checkout_id: 'chk_2', user_id: userId, created_at: later(String(row.created_at), 1) })
  }

  it('reads an older paid checkout when the lookup of a newer abandoned one fails', async () => {
    const logs = quiet()
    const at = clock()
    const { db, asaas, firstDue } = await trialSale()
    Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(Date.now()) })
    abandonedCheckout(db, firstDue)
    asaas.down.subscriptions = true
    at(HOUR)
    const response = await reconcile(db)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ paid: true })
    expect(db.rpcCalls('grant_asaas_payment')).toMatchObject([{ p_user_id: userId, p_payment_id: 'pay_trial' }])
    expect(db.attempt('checkout:chk_2')!.provider_status).not.toBe('NO_PAYMENT')
    const logged = JSON.stringify([logs.warn.mock.calls, logs.error.mock.calls])
    for (const id of ['chk_2', 'chk_1', userId]) expect(logged).not.toContain(id)
  })

  it.each([false, true])('answers a refusal of a newer checkout it could not read only once Asaas removed its subscription (removed: %s)', async (removed) => {
    quiet()
    const at = clock()
    const { db, asaas, firstDue } = await trialSale()
    Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(Date.now()) })
    abandonedCheckout(db, firstDue)
    db.tables.billing_attempts.push({
      provider: 'asaas', attempt_key: 'trial:sub_refused', status: 'ignored', event_type: 'TRIAL_REFUSED', provider_status: 'TRIAL',
      user_id: userId, checkout_id: 'chk_2', error: 'billing-trial-payer-used',
      context: { subscription: 'sub_refused', payment: 'pay_refused', customer: CUSTOMER, removed },
    })
    asaas.down.subscriptions = true
    at(HOUR)
    const response = await reconcile(db)
    expect(response.status).toBe(200)
    if (removed) {
      expect(await response.json()).toEqual({ paid: false, trial: { state: 'refused', reason: 'billing-trial-payer-used' } })
      expect(db.rpcCalls('grant_asaas_payment')).toEqual([])
    } else {
      // Asaas can still charge a subscription it did not remove: the older paid checkout answers.
      expect(await response.json()).toEqual({ paid: true })
      expect(db.rpcCalls('grant_asaas_payment')).toMatchObject([{ p_user_id: userId, p_payment_id: 'pay_trial' }])
    }
  })

  it('does not answer "not paid" or write NO_PAYMENT when a trial checkout was not read', async () => {
    quiet()
    const at = clock()
    const { db, asaas, firstDue } = await trialSale()
    abandonedCheckout(db, firstDue)
    db.tables.billing_attempts = db.tables.billing_attempts.filter(row => row.attempt_key !== 'checkout:chk_1')
    db.tables.asaas_checkout_sessions = db.tables.asaas_checkout_sessions.filter(row => row.checkout_id !== 'chk_1')
    db.tables.profiles[0].asaas_checkout_id = null
    asaas.down.subscriptions = true
    at(HOUR)
    const response = await reconcile(db)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ paid: false, error: 'trial-checkout-unread' })
    expect(db.attempt('checkout:chk_2')!.provider_status).toBe('CHECKOUT_CREATED')
  })

  it('moves a row that ran out of time to the back, still pending', async () => {
    quiet()
    const at = clock()
    const { db, asaas } = await trialSale()
    asaas.down.checkoutFilter = true
    asaas.down.subscriptions = 'hang'
    at(3 * HOUR)
    const before = String(db.attempt('checkout:chk_1')!.updated_at)
    expect(await sweep(db, { limit: 2, budgetMs: 50 })).toMatchObject({ started: 0, closed: 0 })
    const row = db.attempt('checkout:chk_1')!
    expect(row.context).toMatchObject({ trialSweep: 'pending' })
    expect(String(row.updated_at) > before).toBe(true)
  })

  it('never reads a list that changed mid-read as "no subscription"', async () => {
    quiet()
    const at = clock()
    const { db, asaas } = await trialSale()
    asaas.down.checkoutFilter = true
    const subscriptions = asaas.asaas.subscriptions
    const own = subscriptions.get('sub_trial')!
    subscriptions.clear()
    for (let i = 0; i < 100; i++) asaas.subscription(`sub_other_${i}`, {}, { checkoutSession: 'another' })
    subscriptions.set('sub_trial', own)
    for (let i = 100; i < 150; i++) asaas.subscription(`sub_other_${i}`, {}, { checkoutSession: 'another' })
    // One subscription of the first page goes away after it was read: the second page starts one
    // row later and skips the checkout's subscription.
    asaas.listHooks.afterPage = (offset) => { if (offset === 0) subscriptions.delete('sub_other_0') }
    at(3 * HOUR)
    expect(await sweep(db)).toMatchObject({ started: 0, closed: 0 })
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'pending' })
  })

  it('never reads a list that shifted with the same total as "no subscription"', async () => {
    quiet()
    const at = clock()
    const { db, asaas } = await trialSale()
    asaas.down.checkoutFilter = true
    const subscriptions = asaas.asaas.subscriptions
    const own = subscriptions.get('sub_trial')!
    subscriptions.clear()
    for (let i = 0; i < 100; i++) asaas.subscription(`sub_other_${i}`, {}, { checkoutSession: 'another' })
    subscriptions.set('sub_trial', own)
    asaas.subscription('sub_other_100', {}, { checkoutSession: 'another' })
    // One goes away and another comes in: 102 before and after, no id twice, and the checkout's
    // subscription moved into the page already read.
    asaas.listHooks.afterPage = (offset) => {
      if (offset !== 0) return
      subscriptions.delete('sub_other_0')
      asaas.subscription('sub_other_101', {}, { checkoutSession: 'another' })
    }
    at(3 * HOUR)
    expect(await sweep(db)).toMatchObject({ started: 0, closed: 0 })
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'pending' })
    // The next run reads a list that holds still.
    delete asaas.listHooks.afterPage
    expect(await sweep(db)).toMatchObject({ started: 1 })
  })

  it('reads every page of a long list that holds still, and closes a checkout none of them carries', async () => {
    quiet()
    const at = clock()
    const { db, asaas } = await trialSale()
    asaas.down.checkoutFilter = true
    asaas.asaas.subscriptions.clear()
    for (let i = 0; i < 250; i++) asaas.subscription(`sub_other_${i}`, {}, { checkoutSession: 'another' })
    const offsets: number[] = []
    asaas.listHooks.afterPage = (offset) => { offsets.push(offset) }
    at(3 * HOUR)
    expect(await sweep(db)).toMatchObject({ started: 0, closed: 1 })
    expect(offsets).toEqual([0, 99, 198])
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'no-payment' })
  })

  it('uses the subscription when Asaas rejects the checkout filter', async () => {
    quiet()
    const at = clock()
    const { db, asaas } = await trialSale()
    asaas.down.checkoutFilter = 'reject'
    at(3 * HOUR)
    expect(await sweep(db)).toMatchObject({ started: 1 })
    expect(db.profile().asaas_subscription_id).toBe('sub_trial')
  })

  it('recovers a completed canceled checkout', async () => {
    quiet()
    const at = clock()
    const { db } = await trialSale()
    db.attempt('checkout:chk_1')!.status = 'canceled'
    at(3 * HOUR)
    expect(await sweep(db)).toMatchObject({ started: 1 })
    expect(db.profile().paid).toBe(true)
  })

  it.each([false, true])('retries after two hours with no charge and a linked or unread subscription (down=%s)', async down => {
    quiet()
    const at = clock()
    const { db, asaas, payment } = await trialSale()
    asaas.asaas.payments.clear()
    asaas.down.subscriptions = down
    at(3 * HOUR)
    expect(await sweep(db)).toMatchObject({ closed: 0 })
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'pending' })
    asaas.down.subscriptions = false
    asaas.asaas.payments.set('pay_trial', payment)
    expect(await sweep(db)).toMatchObject({ started: 1 })
  })

  it('starts a trial whose webhook never arrived, once, and the checkout leaves the queue', async () => {
    const logs = quiet()
    const at = clock()
    const { db, asaas, firstDue } = await trialSale()
    at(15 * MINUTE)
    const run = reconcileWorker(db)
    expect(await run()).toMatchObject({ ok: true, trialsStarted: 1, trialRemovals: 0, trialSweepLeft: 0 })
    expect(db.rpcCalls('start_membership_trial')).toEqual([expect.objectContaining({ p_user_id: userId, p_subscription_id: 'sub_trial' })])
    expect(db.tables.membership_trials).toHaveLength(1)
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_trial' })
    expect(trialRows(db)).toEqual([expect.objectContaining({ event_type: 'TRIAL_STARTED', checkout_id: 'chk_1' })])
    expect(db.attempt('checkout:chk_1')!.context).toEqual({ trial: { days: 7, firstDue }, trialSweep: 'done' })
    expect(asaas.calls).toEqual(expect.arrayContaining(['GET /v3/payments', `GET /v3/customers/${CUSTOMER}`, 'GET /v3/subscriptions/sub_trial']))
    expect(providerWrites(asaas)).toEqual(['POST /v3/checkouts'])
    // The next runs find nothing to do and ask Asaas nothing but the webhook queue check.
    const calls = asaas.calls.length
    at(20 * MINUTE)
    expect(await run()).toMatchObject({ ok: true, trialsStarted: 0, trialSweepLeft: 0 })
    expect(asaas.calls.slice(calls)).toEqual(['GET /v3/webhooks'])
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
    expect(logs.error).not.toHaveBeenCalled()
  })

  it('starts it when the webhook came but the start failed for another reason (the webhook still answered 200)', async () => {
    quiet()
    const at = clock()
    const { db, payment } = await trialSale()
    db.answers.start = () => ({ data: null, error: { code: 'XX000', message: 'connection lost' } })
    expect((await webhook(db, 'PAYMENT_CREATED', payment)).status).toBe(200)
    expect(trialRows(db)).toEqual([])
    delete db.answers.start
    at(15 * MINUTE)
    expect(await sweep(db)).toEqual({ started: 1, removed: 0, closed: 0, left: 0 })
    expect(db.tables.membership_trials).toEqual([expect.objectContaining({ user_id: userId, subscription_id: 'sub_trial' })])
  })

  it('closes the checkout of a trial its webhook started without asking Asaas', async () => {
    quiet()
    const at = clock()
    const { db, asaas, payment } = await trialSale()
    await webhook(db, 'PAYMENT_CREATED', payment)
    const calls = asaas.calls.length
    at(15 * MINUTE)
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(asaas.calls.length).toBe(calls)
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'done' })
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
  })

  it('leaves a checkout younger than 10 minutes to its webhook and to the browser', async () => {
    quiet()
    const at = clock()
    const { db, asaas } = await trialSale()
    at(9 * MINUTE)
    const calls = asaas.calls.length
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(asaas.calls.length).toBe(calls)
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'pending' })
  })

  it('waits for the card while the checkout can be completed, and closes it after 2 h without a charge', async () => {
    quiet()
    const at = clock()
    const db = memoryDb()
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    expect((await openCheckout(db, { plan: 'card', trial: true })).status).toBe(200)
    at(15 * MINUTE)
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(lists(asaas)).toHaveLength(1)
    // Kept, and moved to the back of the queue.
    expect(db.attempt('checkout:chk_1')).toMatchObject({ context: { trialSweep: 'pending' }, updated_at: new Date(T0 + 15 * MINUTE).toISOString() })
    at(2 * HOUR + MINUTE)
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 1, left: 0 })
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'no-payment' })
    at(3 * HOUR)
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(lists(asaas)).toHaveLength(2)
  })

  it.each([
    ['the account was deleted', (db: MemoryDb) => { db.attempt('checkout:chk_1')!.user_id = null }, 15 * MINUTE, 'no-account'],
    ['the first charge is past', () => {}, 8 * 24 * HOUR, 'too-late'],
  ] as [string, (db: MemoryDb) => void, number, string][])('closes a checkout it cannot run when %s, without asking Asaas, and says so', async (_name, setup, wait, outcome) => {
    const logs = quiet()
    const at = clock()
    const { db, asaas } = await trialSale()
    setup(db)
    at(wait)
    const calls = asaas.calls.length
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 1, left: 0 })
    expect(asaas.calls.length).toBe(calls)
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: outcome })
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
    expect(logs.error).toHaveBeenCalledWith('[member-trial] sweep: trial checkout closed without a trial', JSON.stringify({ checkoutId: 'chk_1', outcome }))
  })

  it('removes the subscription of a refused trial whose removal Asaas refused, and stops asking once removed', async () => {
    const logs = quiet()
    const at = clock()
    const { db, asaas, payment } = await trialSale({
      trials: [{ id: 1, user_id: otherUser, provider: 'asaas', plan: 'card', subscription_id: 'sub_earlier',
        payer_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF_DIGITS) }],
    })
    asaas.asaas.refuse.remove = true
    await webhook(db, 'PAYMENT_CREATED', payment)
    expect(trialRows(db)).toEqual([expect.objectContaining({ event_type: 'TRIAL_REFUSED', context: expect.objectContaining({ removed: false }) })])
    const deletes = () => asaas.calls.filter((call) => call === 'DELETE /v3/subscriptions/sub_trial').length

    // Asaas does not answer this time: the row keeps waiting, with the latest answer, at the back of the queue.
    at(15 * MINUTE)
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (request.method === 'DELETE') { asaas.calls.push(`DELETE ${new URL(request.url).pathname}`); throw new TypeError('fetch failed') }
      return asaas.fetchImpl(request)
    }) as typeof fetch)
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(deletes()).toBe(2)
    expect(trialRows(db)).toEqual([expect.objectContaining({
      context: expect.objectContaining({ removed: false }),
      error: 'billing-trial-payer-used | asaas-subscription-delete-failed',
      updated_at: new Date(T0 + 15 * MINUTE).toISOString(),
    })])
    expect(logs.error).toHaveBeenCalledWith('[member-trial] sweep: refused trial still NOT removed', expect.any(String))

    vi.stubGlobal('fetch', asaas.fetchImpl)
    asaas.asaas.refuse.remove = false
    at(20 * MINUTE)
    expect(await reconcileWorker(db)()).toMatchObject({ ok: true, trialsStarted: 0, trialRemovals: 1, trialSweepLeft: 0 })
    expect(deletes()).toBe(3)
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: true })
    expect(asaas.asaas.payments.get('pay_trial')).toMatchObject({ deleted: true })
    expect(trialRows(db)).toEqual([expect.objectContaining({
      event_type: 'TRIAL_REFUSED', error: 'billing-trial-payer-used',
      context: { subscription: 'sub_trial', payment: 'pay_trial', customer: CUSTOMER, removed: true },
    })])
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'canceled', provider_status: 'DELETED' })
    // The checkout of the refused trial left the queue on the first run, without Asaas. The only
    // charge lists are the paid check before each of the three removals.
    expect(db.attempt('checkout:chk_1')!.context).toMatchObject({ trialSweep: 'done' })
    expect(lists(asaas)).toHaveLength(3)

    at(25 * MINUTE)
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(deletes()).toBe(3)
    expect(db.profile()).toMatchObject({ paid: false })
  })

  it('keeps the subscription of a refused trial once its charge is paid, and stops asking', async () => {
    quiet()
    const at = clock()
    const { db, asaas, payment } = await trialSale()
    db.answers.start = () => ({ data: { status: 'refused', reason: 'billing-trial-not-new' }, error: null })
    asaas.asaas.refuse.remove = true
    await webhook(db, 'PAYMENT_CREATED', payment)
    expect(trialRows(db)).toEqual([expect.objectContaining({ event_type: 'TRIAL_REFUSED', context: expect.objectContaining({ removed: false }) })])
    asaas.asaas.refuse.remove = false
    Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(T0) })
    const deletes = asaas.calls.filter((call) => call.startsWith('DELETE')).length
    at(15 * MINUTE)
    expect(await sweep(db)).toMatchObject({ removed: 0 })
    expect(asaas.asaas.subscriptions.get('sub_trial')).not.toMatchObject({ deleted: true })
    expect(trialRows(db)).toEqual([expect.objectContaining({ event_type: 'TRIAL_UNEXPECTED', error: 'already-paid | billing-trial-not-new' })])
    const calls = asaas.calls.length
    at(20 * MINUTE)
    await sweep(db)
    expect(asaas.calls.length).toBe(calls)
    expect(asaas.calls.filter((call) => call.startsWith('DELETE'))).toHaveLength(deletes)
  })

  it.each(['grant', 'charges'])('removes nothing while the paid check fails (%s), and the sweep removes the unpaid one later', async part => {
    const logs = quiet()
    const at = clock()
    const { db, asaas, payment } = await trialSale()
    db.answers.start = () => ({ data: { status: 'refused', reason: 'billing-trial-not-new' }, error: null })
    let failing = true
    const from = db.from
    db.from = ((table: string) => {
      if (failing && part === 'grant' && table === 'billing_webhook_events') throw new Error('read failed')
      return from(table)
    }) as typeof db.from
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input)
      if (failing && part === 'charges' && url.includes('/v3/payments')) return new Response('{}', { status: 503 })
      return asaas.fetchImpl(input, init)
    }) as typeof fetch)
    expect((await webhook(db, 'PAYMENT_CREATED', payment)).status).toBe(200)
    at(15 * MINUTE)
    expect(await sweep(db)).toMatchObject({ removed: 0 })
    expect(providerWrites(asaas)).toEqual(['POST /v3/checkouts'])
    expect(trialRows(db)).toEqual([expect.objectContaining({
      event_type: 'TRIAL_REFUSED', error: expect.stringContaining('billing-trial-not-new | paid-check-failed'), context: expect.objectContaining({ removed: false }),
    })])
    expect(logs.error).toHaveBeenCalledWith('[member-trial] refused trial: subscription NOT removed', expect.stringContaining('paid-check-failed'))
    failing = false
    at(20 * MINUTE)
    expect(await sweep(db)).toMatchObject({ removed: 1 })
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: true })
  })

  it('takes two rows that need Asaas per run, the longest waiting first, and leaves the rest to the next run', async () => {
    quiet()
    const at = clock()
    const db = memoryDb()
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    const firstDue = brasiliaDay(T0 + 7 * 24 * HOUR)
    const late = seedCheckout(db, asaas, 3, firstDue, T0 + 3)
    seedCheckout(db, asaas, 1, firstDue, T0 + 1)
    seedCheckout(db, asaas, 2, firstDue, T0 + 2)
    at(15 * MINUTE)
    expect(await sweep(db)).toEqual({ started: 2, removed: 0, closed: 0, left: 1 })
    expect(db.rpcCalls('start_membership_trial').map((args) => args?.p_subscription_id)).toEqual(['sub_seed_1', 'sub_seed_2'])
    expect(db.attempt(`checkout:${late}`)!.context).toMatchObject({ trialSweep: 'pending' })
    at(20 * MINUTE)
    expect(await sweep(db)).toEqual({ started: 1, removed: 0, closed: 0, left: 0 })
    expect(db.tables.membership_trials.map((row) => row.subscription_id)).toEqual(['sub_seed_1', 'sub_seed_2', 'sub_seed_3'])
  })

  it('starts no row after its time is spent: with a slow Asaas the second row waits for the next run', async () => {
    quiet()
    const at = clock()
    const db = memoryDb()
    const asaas = asaasFake()
    const firstDue = brasiliaDay(T0 + 7 * 24 * HOUR)
    seedCheckout(db, asaas, 1, firstDue, T0 + 1)
    seedCheckout(db, asaas, 2, firstDue, T0 + 2)
    at(15 * MINUTE)
    // Each Asaas call takes 6 s.
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      vi.setSystemTime(Date.now() + 6_000)
      return asaas.fetchImpl(input, init)
    }) as typeof fetch)
    expect(await sweep(db, { limit: 2, budgetMs: 10_000 })).toEqual({ started: 1, removed: 0, closed: 0, left: 1 })
    expect(lists(asaas)).toHaveLength(1)
    expect(db.attempt('checkout:chk_seed_2')!.context).toMatchObject({ trialSweep: 'pending' })
  })

  it('stops waiting for an Asaas that never answers when its time is spent, and keeps the row', async () => {
    quiet()
    const db = memoryDb()
    const asaas = asaasFake()
    seedCheckout(db, asaas, 1, brasiliaDay(Date.now() + 7 * 24 * HOUR), Date.now())
    db.attempt('checkout:chk_seed_1')!.created_at = new Date(Date.now() - 15 * MINUTE).toISOString()
    vi.stubGlobal('fetch', (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal as AbortSignal
      return await new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    }) as typeof fetch)
    const started = Date.now()
    expect(await sweep(db, { limit: 2, budgetMs: 150 })).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(db.attempt('checkout:chk_seed_1')!.context).toMatchObject({ trialSweep: 'pending' })
  })

  it('moves a refused trial whose removal ran out of time to the back, so the next run reaches the others', async () => {
    quiet()
    const db = memoryDb()
    const asaas = asaasFake()
    for (const n of [1, 2]) {
      asaas.subscription(`sub_refused_${n}`, { [`pay_refused_${n}`]: 'PENDING' })
      db.tables.billing_attempts.push({
        provider: 'asaas', attempt_key: `trial:sub_refused_${n}`, user_id: `00000000-0000-4000-8000-00000003170${n}`,
        event_type: 'TRIAL_REFUSED', error: 'billing-trial-payer-used', status: 'canceled',
        context: { subscription: `sub_refused_${n}`, payment: `pay_refused_${n}`, removed: false },
        created_at: new Date(Date.now() - 3 * MINUTE).toISOString(), updated_at: new Date(Date.now() - (3 - n) * MINUTE).toISOString(),
      })
    }
    const row = (n: number) => db.attempt(`trial:sub_refused_${n}`)!
    vi.stubGlobal('fetch', asaas.fetchImpl)
    // The paid check of the first one waits on a database read that never ends: no Asaas signal stops it.
    const from = db.from
    let hang = true
    db.from = ((table: string) => {
      if (!hang || table !== 'billing_webhook_events') return from(table)
      const stuck: Record<string, unknown> = { then: () => new Promise(() => {}) }
      for (const method of ['select', 'eq', 'limit']) stuck[method] = () => stuck
      return stuck
    }) as typeof db.from
    expect(await sweep(db, { limit: 2, budgetMs: 500 })).toMatchObject({ removed: 0 })
    expect(row(1).context).toMatchObject({ removed: false })
    expect(String(row(1).updated_at) > String(row(2).updated_at)).toBe(true)

    // The next run takes one row: the one that did not run out of time.
    hang = false
    expect(await sweep(db, { limit: 1, budgetMs: 10_000 })).toEqual({ started: 0, removed: 1, closed: 0, left: 1 })
    expect(asaas.asaas.subscriptions.get('sub_refused_2')).toMatchObject({ deleted: true })
    expect(asaas.asaas.subscriptions.get('sub_refused_1')).not.toMatchObject({ deleted: true })
    expect(row(1).context).toMatchObject({ removed: false })
  })

  it('makes no Asaas call when there is nothing to do, besides the webhook queue check', async () => {
    quiet()
    const db = memoryDb()
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(await reconcileWorker(db)()).toMatchObject({ ok: true, claimed: 0, trialsStarted: 0, trialRemovals: 0, trialSweepLeft: 0 })
    expect(fetchSpy.mock.calls.map(([input, init]) => `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`)).toEqual(['GET /v3/webhooks'])
  })

  it('never throws and never holds the worker: a database that fails the read leaves the rest of the run alone', async () => {
    const logs = quiet()
    const db = memoryDb()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
    vi.spyOn(db, 'from').mockImplementation(() => { throw new Error('boom') })
    expect(await sweep(db)).toEqual({ started: 0, removed: 0, closed: 0, left: 0 })
    expect(logs.error).toHaveBeenCalledWith('[member-trial] sweep stopped', 'boom')
    // The Woovi queue and the other guests of the run go on.
    expect(await reconcileWorker(db)()).toMatchObject({ ok: true, claimed: 0, trialsStarted: 0, trialSweepLeft: 0 })
    expect(db.rpcCalls('claim_woovi_reconcile_targets')).toHaveLength(1)
  })
})

describe('PostHog: the first payment after the trial is the activation', () => {
  /** A trial that started, then its day-7 charge paid: PAYMENT_CONFIRMED of the first charge. */
  async function paidTrial() {
    quiet()
    env.POSTHOG_KEY = 'phc_test'
    const sale = await trialSale({ profile: { analytics_opt_out: false } })
    await webhook(sale.db, 'PAYMENT_CREATED', sale.payment)
    expect(sale.db.profile().member_since).toEqual(expect.any(String))
    const sent = analyticsCalls(sale.asaas)
    const charge = sale.asaas.asaas.payments.get('pay_trial')!
    Object.assign(charge, { status: 'CONFIRMED', confirmedDate: sale.firstDue, value: 10 })
    return { ...sale, sent, charge }
  }

  it('reports membership_activated (not renewed) for the day-7 payment, stamped with the payment time', async () => {
    const { db, sent, charge, firstDue } = await paidTrial()
    expect((await webhook(db, 'PAYMENT_CONFIRMED', { ...charge })).status).toBe(200)
    expect(db.rpcCalls('grant_asaas_payment')).toEqual([expect.objectContaining({ p_payment_id: 'pay_trial', p_initial_payment_id: 'pay_trial' })])
    await vi.waitFor(() => expect(sent.posthog).toHaveLength(1))
    expect(sent.posthog[0]).toMatchObject({
      event: 'membership_activated',
      uuid: await posthogEventUuid(`membership_activated:${userId}`),
      timestamp: `${firstDue}T15:00:00.000Z`,
      properties: { provider: 'asaas', product: 'card', amount_brl: 10 },
    })
  })

  it('reports the next month\'s payment of the same subscription as membership_renewed', async () => {
    const { db, asaas, sent, charge, firstDue } = await paidTrial()
    await webhook(db, 'PAYMENT_CONFIRMED', { ...charge })
    await vi.waitFor(() => expect(sent.posthog).toHaveLength(1))
    const nextMonth = noonPlus(firstDue, 30).slice(0, 10)
    const second = { ...charge, id: 'pay_month_2', dueDate: nextMonth, confirmedDate: nextMonth }
    asaas.asaas.payments.set('pay_month_2', second)
    await webhook(db, 'PAYMENT_CONFIRMED', { ...second })
    await vi.waitFor(() => expect(sent.posthog).toHaveLength(2))
    expect(sent.posthog[1]).toMatchObject({ event: 'membership_renewed', uuid: await posthogEventUuid('membership_renewed:asaas:pay_month_2') })
  })

  it('keeps membership_renewed for the first payment of a returning member who had no trial', async () => {
    quiet()
    env.POSTHOG_KEY = 'phc_test'
    const db = memoryDb({ profile: { analytics_opt_out: false, member_since: '2025-01-01T00:00:00.000Z' } })
    const asaas = asaasFake()
    vi.stubGlobal('fetch', asaas.fetchImpl)
    expect((await openCheckout(db, { plan: 'card' })).status).toBe(200)
    const payment = asaas.acceptCard('chk_1', 'sub_plain', 'pay_plain', brasiliaDay(Date.now()))
    const sent = analyticsCalls(asaas)
    Object.assign(asaas.asaas.payments.get('pay_plain')!, { status: 'CONFIRMED', confirmedDate: payment.dueDate })
    await webhook(db, 'PAYMENT_CONFIRMED', { ...asaas.asaas.payments.get('pay_plain')! })
    await vi.waitFor(() => expect(sent.posthog).toHaveLength(1))
    expect(sent.posthog[0]).toMatchObject({ event: 'membership_renewed' })
  })

  /** Asaas does not answer the list of the subscription's payments: the first payment is unknown. */
  function subscriptionListDown(asaas: AsaasFake, sent: { ga4: string[]; posthog: Row[] }) {
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if (url.pathname === '/v3/payments' && url.searchParams.has('subscription')) return new Response('{}', { status: 503 })
      if (url.hostname.endsWith('posthog.com')) { sent.posthog.push(JSON.parse(String(init?.body ?? '{}')) as Row); return new Response('{}') }
      return asaas.fetchImpl(input, init)
    }) as typeof fetch)
  }

  it('activates when the first payment is unknown (the list failed) and the trial converts in this run', async () => {
    const { db, asaas, sent, charge } = await paidTrial()
    subscriptionListDown(asaas, sent)
    await webhook(db, 'PAYMENT_CONFIRMED', { ...charge })
    expect(db.rpcCalls('grant_asaas_payment')).toEqual([expect.objectContaining({ p_payment_id: 'pay_trial', p_initial_payment_id: null })])
    expect(db.tables.membership_trials[0].converted_at).toEqual(expect.any(String))
    await vi.waitFor(() => expect(sent.posthog).toHaveLength(1))
    expect(sent.posthog[0]).toMatchObject({ event: 'membership_activated' })
  })

  it('renews when the first payment is unknown and the trial converted long before (a later month)', async () => {
    const { db, asaas, sent, charge, firstDue } = await paidTrial()
    db.tables.membership_trials[0].converted_at = new Date(Date.now() - 30 * 24 * HOUR).toISOString()
    subscriptionListDown(asaas, sent)
    const nextMonth = noonPlus(firstDue, 30).slice(0, 10)
    await webhook(db, 'PAYMENT_CONFIRMED', { ...charge, id: 'pay_month_2', dueDate: nextMonth, confirmedDate: nextMonth })
    await vi.waitFor(() => expect(sent.posthog).toHaveLength(1))
    expect(sent.posthog[0]).toMatchObject({ event: 'membership_renewed' })
  })

  it('still grants, and reports a renewal, when the trial read fails', async () => {
    const { db, sent, charge } = await paidTrial()
    const from = db.from
    vi.spyOn(db, 'from').mockImplementation((table: string) => {
      if (table === 'membership_trials') throw new Error('read failed')
      return from(table)
    })
    expect((await webhook(db, 'PAYMENT_CONFIRMED', { ...charge })).status).toBe(200)
    expect(db.rpcCalls('grant_asaas_payment')).toHaveLength(1)
    await vi.waitFor(() => expect(sent.posthog).toHaveLength(1))
    expect(sent.posthog[0]).toMatchObject({ event: 'membership_renewed' })
  })
})

async function askAdmin(db: MemoryDb, body: Row): Promise<Response> {
  const handler = loadEdgeFunction('asaas-admin-reconcile', {
    'https://esm.sh/@supabase/supabase-js@2.108.2': supabaseModule(db),
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasCanceledCharges.ts': asaasCanceledCharges,
    '../_shared/errorLabel.ts': errorLabel,
    '../_shared/billing.ts': billing,
    '../_shared/doubleCharge.ts': doubleCharge,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/railReplacementRetry.ts': railReplacementRetry,
    '../_shared/trialCheckoutReport.ts': trialCheckoutReport,
    '../_shared/trialCheckoutRecovery.ts': trialCheckoutRecovery,
    '../_shared/trialRestart.ts': trialRestart,
    '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
    '../_shared/webhookSecret.ts': webhookSecret,
  }, env)
  return await handler(new Request('https://functions.example.invalid', {
    method: 'POST', headers: { Authorization: 'Bearer service-test' }, body: JSON.stringify(body),
  }))
}

describe('admin trial recovery', () => {
  async function recover(db: MemoryDb, apply?: boolean) {
    const response = await askAdmin(db, { recoverTrialCheckouts: true, apply })
    expect(response.status).toBe(200)
    const body = await response.json()
    for (const secret of [userId, 'sub_trial', 'pay_trial', 'chk_1', CUSTOMER, email, CPF, CARD_TOKEN]) {
      expect(JSON.stringify(body)).not.toContain(secret)
    }
    return body
  }

  async function sale(pair = false) {
    quiet()
    const fixture = await trialSale()
    const { db, asaas, firstDue } = fixture
    const row = db.attempt('checkout:chk_1')!
    Object.assign(row, { status: 'canceled', context: { trial: { days: 7, firstDue }, trialSweep: 'no-payment' } })
    if (pair) {
      db.tables.billing_attempts.push({ ...row, attempt_key: 'checkout:chk_2', checkout_id: 'chk_2', created_at: later(String(row.created_at), 1) })
      asaas.acceptCard('chk_2', 'sub_new', 'pay_new', firstDue)
    }
    db.rpc.mockClear()
    db.writes.length = 0
    asaas.calls.length = 0
    return fixture
  }

  it('previews a future trial without writes, activates once and preserves the existing trial', async () => {
    const { db, asaas } = await sale()
    const before = structuredClone(db.tables)
    expect(await recover(db)).toMatchObject({ apply: false, activate: 1 })
    expect(db.tables).toEqual(before)
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
    expect(await recover(db, true)).toMatchObject({ activate: 1 })
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_trial' })
    expect(await recover(db, true)).toMatchObject({ already: 1 })
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
  })

  it('keeps the paid subscription, grants through the recovery RPC and deletes only the unpaid duplicate', async () => {
    const { db, asaas } = await sale(true)
    Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(Date.now()) })
    expect(await recover(db, false)).toMatchObject({ grant: 1, removeDuplicate: 1 })
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
    expect(await recover(db, true)).toMatchObject({ grant: 1, removeDuplicate: 1 })
    expect(db.rpcCalls('grant_asaas_payment')).toMatchObject([{ p_user_id: userId, p_payment_id: 'pay_trial', p_recovery: true }])
    expect(providerWrites(asaas)).toEqual(['DELETE /v3/subscriptions/sub_new'])
  })

  it('keeps the newer unpaid subscription and removes the superseded one after access lands', async () => {
    const { db, asaas } = await sale(true)
    expect(await recover(db, true)).toMatchObject({ activate: 1, removeDuplicate: 1 })
    expect(db.profile().asaas_subscription_id).toBe('sub_new')
    expect(providerWrites(asaas)).toEqual(['DELETE /v3/subscriptions/sub_trial'])
  })

  it('keeps a running trial even when the second subscription is newer', async () => {
    const { db, asaas } = await sale(true)
    db.tables.membership_trials.push({ provider: 'asaas', user_id: userId, subscription_id: 'sub_trial' })
    Object.assign(db.profile(), { paid: true, asaas_subscription_id: 'sub_trial' })
    expect(await recover(db, true)).toMatchObject({ already: 1, removeDuplicate: 1 })
    expect(db.rpc.mock.calls).toEqual([])
    expect(providerWrites(asaas)).toEqual(['DELETE /v3/subscriptions/sub_new'])
  })

  it('calls paid-duplicate a paid subscription to remove, even when the running trial it would keep is unpaid', async () => {
    const { db, asaas } = await sale(true)
    db.tables.membership_trials.push({ provider: 'asaas', user_id: userId, subscription_id: 'sub_trial' })
    Object.assign(db.profile(), { paid: true, asaas_subscription_id: 'sub_trial' })
    Object.assign(asaas.asaas.payments.get('pay_new')!, { status: 'RECEIVED', paymentDate: brasiliaDay(Date.now()) })
    expect(asaas.asaas.payments.get('pay_trial')).toMatchObject({ status: 'PENDING' })
    const before = structuredClone(db.tables)
    for (const apply of [false, true]) {
      const body = await recover(db, apply)
      expect(body).toMatchObject({ already: 0, removeDuplicate: 0, 'needs-decision': 1, needsDecisionReasons: { 'paid-duplicate': 1 } })
    }
    expect(db.tables).toEqual(before)
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
  })

  it('refuses the webhook queue mode and the recovery together, before anything is read', async () => {
    const { db, asaas } = await sale()
    for (const extra of [{}, { apply: true }]) {
      const response = await askAdmin(db, { webhookQueue: true, recoverTrialCheckouts: true, ...extra })
      expect([response.status, await response.json()]).toEqual([400, { error: 'invalid-webhook-queue-request' }])
    }
    expect([asaas.calls, db.writes, db.rpc.mock.calls]).toEqual([[], [], []])
  })

  it('refuses to act on a list that shifted with the same total', async () => {
    const { db, asaas } = await sale()
    const subscriptions = asaas.asaas.subscriptions
    for (let i = 0; i < 101; i++) asaas.subscription(`sub_other_${i}`, {}, { checkoutSession: 'another' })
    asaas.listHooks.afterPage = (offset) => {
      if (offset !== 0) return
      subscriptions.delete('sub_trial')
      asaas.subscription('sub_other_101', {}, { checkoutSession: 'another' })
    }
    const before = structuredClone(db.tables)
    const response = await askAdmin(db, { recoverTrialCheckouts: true, apply: true })
    expect([response.status, await response.json()]).toEqual([500, { error: 'trial-recovery-failed' }])
    expect(db.tables).toEqual(before)
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
  })

  /** Runs `change` right before Asaas answers the `nth` direct read of the subscription. */
  function beforeRead(asaas: AsaasFake, id: string, nth: number, change: () => Response | void) {
    let reads = 0
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      if (request.method === 'GET' && request.url.endsWith(`/v3/subscriptions/${id}`) && ++reads === nth) {
        const answer = change()
        if (answer) return answer
      }
      return asaas.fetchImpl(request)
    }) as typeof fetch)
  }

  it.each([
    ['is gone', (asaas: AsaasFake) => { asaas.asaas.subscriptions.delete('sub_trial') }],
    ['was removed', (asaas: AsaasFake) => { asaas.asaas.subscriptions.get('sub_trial')!.deleted = true }],
    ['was stopped', (asaas: AsaasFake) => { asaas.asaas.subscriptions.get('sub_trial')!.status = 'INACTIVE' }],
    ['names another checkout', (asaas: AsaasFake) => { asaas.asaas.subscriptions.get('sub_trial')!.checkoutSession = 'other' }],
    ['cannot be read', () => new Response('{}', { status: 500 })],
    ['has its charge removed', (asaas: AsaasFake) => { asaas.asaas.payments.get('pay_trial')!.deleted = true }],
    ['has its charge paid meanwhile', (asaas: AsaasFake) => {
      Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(Date.now()) })
    }],
  ] as [string, (asaas: AsaasFake) => Response | void][])('with apply, leaves the account when the listed subscription %s', async (_name, change) => {
    const { db, asaas } = await sale()
    beforeRead(asaas, 'sub_trial', 1, () => change(asaas))
    const before = structuredClone(db.tables)
    expect(await recover(db, true)).toMatchObject({ activate: 0, grant: 0, failed: 1 })
    expect(db.tables).toEqual(before)
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
  })

  it('keeps the duplicate when the subscription that stays is gone by the time of the removal', async () => {
    const { db, asaas } = await sale(true)
    db.tables.membership_trials.push({ provider: 'asaas', user_id: userId, subscription_id: 'sub_trial' })
    Object.assign(db.profile(), { paid: true, asaas_subscription_id: 'sub_trial' })
    beforeRead(asaas, 'sub_trial', 2, () => { asaas.asaas.subscriptions.delete('sub_trial') })
    expect(await recover(db, true)).toMatchObject({ already: 0, removeDuplicate: 0, failed: 1 })
    expect(providerWrites(asaas)).toEqual([])
  })

  it.each([
    ['the grant of the charge', (asaas: AsaasFake) => { asaas.asaas.payments.get('pay_trial')!.status = 'PENDING' }],
    ['the charge at Asaas', (_asaas: AsaasFake, db: MemoryDb) => { db.tables.billing_webhook_events = [] }],
  ] as [string, (asaas: AsaasFake, db: MemoryDb) => void][])('keeps the paid subscription when the old PAYMENT_CREATED comes after the grant, by %s alone', async (_name, hide) => {
    const { db, asaas, payment, firstDue } = await sale()
    const dueDay = Date.parse(`${firstDue}T12:00:00-03:00`)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(dueDay)
    Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(dueDay) })
    expect(await recover(db, true)).toMatchObject({ grant: 1 })
    const access = { paid: true, paid_until: later(new Date(dueDay).toISOString(), 33), asaas_subscription_id: 'sub_trial' }
    Object.assign(db.profile(), access)
    const approved = { ...db.attempt('payment:pay_trial') }
    expect(approved).toMatchObject({ status: 'approved' })
    hide(asaas, db)

    db.answers.start = () => ({ data: { status: 'refused', reason: 'billing-trial-not-new' }, error: null })
    const late = await webhook(db, 'PAYMENT_CREATED', { ...payment, status: 'PENDING' })
    expect([late.status, await late.text()]).toEqual([200, 'ignored'])
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
    expect(providerWrites(asaas)).toEqual([])
    expect(asaas.asaas.subscriptions.get('sub_trial')).not.toMatchObject({ deleted: true })
    // billing_payments counts this row: it stays as the grant wrote it.
    expect(db.attempt('payment:pay_trial')).toEqual(approved)
    expect(trialRows(db)).toEqual([expect.objectContaining({ event_type: 'TRIAL_UNEXPECTED', error: 'already-paid | billing-trial-not-new' })])

    asaas.asaas.payments.get('pay_trial')!.status = 'CONFIRMED'
    const paid = { ...asaas.asaas.payments.get('pay_trial')! }
    for (const id of ['evt_paid_1', 'evt_paid_2']) expect((await webhook(db, 'PAYMENT_CONFIRMED', paid, id)).status).toBe(200)
    expect(db.profile()).toMatchObject(access)
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'approved' })
    expect(providerWrites(asaas)).toEqual([])
    vi.setSystemTime(dueDay + HOUR)
    await sweep(db)
    expect(providerWrites(asaas)).toEqual([])
  })

  it('still takes the money back on a refund of a charge that was approved', async () => {
    const { db, asaas } = await sale()
    Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(Date.now()) })
    const charge = { ...asaas.asaas.payments.get('pay_trial')! }
    await webhook(db, 'PAYMENT_CONFIRMED', charge)
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'approved' })
    await webhook(db, 'PAYMENT_REFUNDED', { ...charge, status: 'REFUNDED' })
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status: 'canceled' })
  })

  it('does not remove either subscription if the trial RPC refuses the start', async () => {
    const { db, asaas } = await sale(true)
    db.answers.start = () => ({ data: { status: 'refused', reason: 'billing-trial-used' }, error: null })
    expect(await recover(db, true)).toMatchObject({ 'needs-decision': 1 })
    expect([db.writes, providerWrites(asaas)]).toEqual([[], []])
  })

  it('logs no subscription id when the removed charges cannot be closed', async () => {
    const { db, asaas } = await sale(true)
    const logs = quiet()
    const from = db.from
    db.from = ((table: string) => {
      const query = from(table)
      if (table !== 'billing_attempts') return query
      const eq = query.eq
      query.eq = (column: string, value: unknown) => {
        if (column === 'subscription_id') {
          query.then = (done, fail) => Promise.resolve({ data: null, error: { code: 'XX000' } }).then(done, fail)
        }
        return eq(column, value)
      }
      return query
    }) as typeof db.from
    expect(await recover(db, true)).toMatchObject({ activate: 1, removeDuplicate: 1 })
    expect(providerWrites(asaas)).toEqual(['DELETE /v3/subscriptions/sub_trial'])
    const logged = JSON.stringify([logs.log.mock.calls, logs.warn.mock.calls, logs.error.mock.calls])
    expect(logged).toContain('removed charges not closed')
    for (const id of ['sub_trial', 'sub_new', 'pay_trial', 'chk_1', userId]) expect(logged).not.toContain(id)
  })

  it.each(['missing', 'overdue', 'owner', 'two paid', 'session'])('leaves the entire ambiguous account untouched for %s', async kind => {
    const { db, asaas } = await sale(true)
    const charge = asaas.asaas.payments.get('pay_trial')!
    if (kind === 'missing') asaas.asaas.payments.delete('pay_trial')
    if (kind === 'overdue') charge.status = 'OVERDUE'
    if (kind === 'owner') charge.externalReference = otherUser
    if (kind === 'session') charge.checkoutSession = 'other'
    if (kind === 'two paid') for (const p of asaas.asaas.payments.values()) Object.assign(p, { status: 'RECEIVED', paymentDate: brasiliaDay(Date.now()) })
    const before = structuredClone(db.tables)
    expect(await recover(db, true)).toMatchObject({ 'needs-decision': 1 })
    expect(db.tables).toEqual(before)
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
  })

  // Every way `recover` leaves an account to a person carries its own fixed reason, the account as the
  // first 8 characters of the md5 of its id (as scripts/reconcile-asaas.mjs --verify-double-charge
  // names it) and its subscriptions as the first 6: never an id. Preview and apply say the same,
  // except `trial-not-started`, which only the start of the trial (apply) can find.
  const md5 = (value: string, length: number) => createHash('md5').update(value).digest('hex').slice(0, length)
  type Setup = (fixture: Awaited<ReturnType<typeof sale>>) => void
  const charge = (asaas: AsaasFake) => asaas.asaas.payments.get('pay_trial')!
  const subscription = (asaas: AsaasFake) => asaas.asaas.subscriptions.get('sub_trial')!
  const cases: [reason: string, pair: boolean, setup: Setup, account?: string | null][] = [
    ['no-user', false, ({ db }) => { db.attempt('checkout:chk_1')!.user_id = null }, null],
    ['too-many-subscriptions', true, ({ db, asaas, firstDue }) => {
      const row = db.attempt('checkout:chk_1')!
      db.tables.billing_attempts.push({ ...row, attempt_key: 'checkout:chk_3', checkout_id: 'chk_3', created_at: later(String(row.created_at), 2) })
      asaas.acceptCard('chk_3', 'sub_third', 'pay_third', firstDue)
    }],
    ['no-profile', false, ({ db }) => { db.tables.profiles = [] }],
    ['other-trial', false, ({ db }) => { db.tables.membership_trials.push({ provider: 'woovi', user_id: userId, subscription_id: 'mandate_other' }) }],
    ['trial-canceled', false, ({ db }) => {
      db.tables.membership_trials.push({ provider: 'asaas', user_id: userId, subscription_id: 'sub_trial', canceled_at: new Date().toISOString() })
    }],
    ['owned-by-another-user', false, ({ db }) => { db.tables.profiles.push({ id: otherUser, asaas_subscription_id: 'sub_trial' }) }],
    ['not-a-trial-checkout', false, ({ db }) => { db.attempt('checkout:chk_1')!.plan = 'annual' }],
    ['subscription-not-active', false, ({ asaas }) => { subscription(asaas).status = 'INACTIVE' }],
    ['subscription-mismatch', false, ({ asaas }) => { subscription(asaas).externalReference = otherUser }],
    ['charge-mismatch', false, ({ asaas }) => { charge(asaas).checkoutSession = 'other' }],
    ['no-charge', false, ({ asaas }) => { asaas.asaas.payments.delete('pay_trial') }],
    ['charge-unreadable', false, ({ asaas }) => { Object.assign(charge(asaas), { status: 'RECEIVED', confirmedDate: undefined, clientPaymentDate: undefined, paymentDate: undefined }) }],
    ['charge-not-card', false, ({ asaas }) => { charge(asaas).billingType = 'PIX' }],
    ['trial-date-mismatch', false, ({ asaas, firstDue }) => { charge(asaas).dueDate = brasiliaDay(Date.parse(`${firstDue}T12:00:00-03:00`) + DAY_MS) }],
    ['trial-due-passed', false, ({ firstDue }) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse(`${firstDue}T12:00:00-03:00`) + DAY_MS)
    }],
    ['trial-due-too-far', false, () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.now() - 3 * DAY_MS)
    }],
    ['charge-not-pending', false, ({ asaas }) => { charge(asaas).status = 'OVERDUE' }],
    ['paid-duplicate', true, ({ asaas }) => {
      for (const p of asaas.asaas.payments.values()) Object.assign(p, { status: 'RECEIVED', paymentDate: brasiliaDay(Date.now()) })
    }],
    ['linked-not-an-option', false, ({ db }) => { db.profile().asaas_subscription_id = 'sub_unlisted' }],
  ]

  it.each(cases)('leaves the account to a person with the reason %s, in preview and with apply', async (reason, pair, setup, account = md5(userId, 8)) => {
    const fixture = await sale(pair)
    setup(fixture)
    const { db, asaas } = fixture
    const subscriptions = [...asaas.asaas.subscriptions.keys()].filter(id => id !== 'sub_unlisted').map(id => md5(id, 6)).sort()
    const before = structuredClone(db.tables)
    for (const apply of [false, true]) {
      const body = await recover(db, apply)
      expect(body).toMatchObject({ apply, activate: 0, grant: 0, already: 0, removeDuplicate: 0, failed: 0, 'needs-decision': 1, needsDecisionReasons: { [reason]: 1 } })
      expect(body.needsDecision).toHaveLength(1)
      expect({ ...body.needsDecision[0], subscriptions: [...body.needsDecision[0].subscriptions].sort() }).toEqual({ account, subscriptions, reason })
    }
    expect(trialCheckoutRecovery.NEEDS_DECISION_REASONS).toContain(reason)
    expect(db.tables).toEqual(before)
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
  })

  it('leaves the account to a person when the trial RPC does not start the trial, which only apply can find', async () => {
    const { db, asaas } = await sale()
    db.answers.start = () => ({ data: { status: 'refused', reason: 'billing-trial-used' }, error: null })
    expect(await recover(db, false)).toMatchObject({ activate: 1, 'needs-decision': 0, needsDecisionReasons: {}, needsDecision: [] })
    const body = await recover(db, true)
    expect(body).toMatchObject({ activate: 0, 'needs-decision': 1, needsDecisionReasons: { 'trial-not-started': 1 } })
    expect(body.needsDecision).toEqual([{ account: md5(userId, 8), subscriptions: [md5('sub_trial', 6)], reason: 'trial-not-started' }])
    expect(providerWrites(asaas)).toEqual([])
  })

  it('gives every reason a test, and counts each account once', async () => {
    const tested = [...cases.map(([reason]) => reason), 'trial-not-started'].sort()
    expect(tested).toEqual([...trialCheckoutRecovery.NEEDS_DECISION_REASONS].sort())
    // Two accounts with the same reason add up; the list keeps one line per account.
    const { db, asaas, firstDue } = await sale()
    charge(asaas).status = 'OVERDUE'
    db.tables.profiles.push({ id: otherUser, paid: false })
    db.tables.billing_attempts.push({ ...db.attempt('checkout:chk_1')!, attempt_key: 'checkout:chk_9', checkout_id: 'chk_9', user_id: otherUser })
    asaas.acceptCard('chk_9', 'sub_other_user', 'pay_other_user', firstDue)
    asaas.asaas.payments.get('pay_other_user')!.status = 'OVERDUE'
    const body = await recover(db)
    expect(body).toMatchObject({ 'needs-decision': 2, needsDecisionReasons: { 'charge-not-pending': 2 } })
    expect(body.needsDecision.map((entry: Row) => entry.account).sort()).toEqual([md5(userId, 8), md5(otherUser, 8)].sort())
  })

  it.each(['paid', 'other-id', 'grant-error'])('late PAYMENT_CREATED, charge missing from the list, direct read %s', async (kind) => {
    quiet()
    const { db, asaas, payment, firstDue } = await sale()
    const dueDay = Date.parse(`${firstDue}T12:00:00-03:00`)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(dueDay)
    Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(dueDay) })
    expect(await recover(db, true)).toMatchObject({ grant: 1 })
    Object.assign(db.profile(), { paid: true, asaas_subscription_id: 'sub_trial' })
    if (kind !== 'grant-error') db.tables.billing_webhook_events = []
    if (kind === 'grant-error') {
      asaas.asaas.payments.get('pay_trial')!.status = 'PENDING'
      const from = db.from
      db.from = ((table: string) => {
        const q = from(table)
        if (table === 'billing_webhook_events') q.then = (done, fail) => Promise.resolve({ data: null, error: { code: 'XX000' } }).then(done, fail)
        return q
      }) as typeof db.from
    }
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input)
      if (kind !== 'grant-error' && url.includes('/v3/payments?') && url.includes('subscription=')) {
        return new Response(JSON.stringify({ data: [], hasMore: false, totalCount: 0 }), { status: 200 })
      }
      if (kind === 'other-id' && url.endsWith('/v3/payments/pay_trial')) {
        return new Response(JSON.stringify({ id: 'pay_other', status: 'PENDING' }), { status: 200 })
      }
      return asaas.fetchImpl(input, init)
    }) as typeof fetch)
    db.answers.start = () => ({ data: { status: 'refused', reason: 'billing-trial-not-new' }, error: null })
    await webhook(db, 'PAYMENT_CREATED', { ...payment, status: 'PENDING' })
    expect(providerWrites(asaas)).toEqual([])
    expect(asaas.asaas.subscriptions.get('sub_trial')).not.toMatchObject({ deleted: true })
  })

  it.each(['canceled', 'rejected'])('keeps a %s charge row as it is when the old PAYMENT_CREATED comes late', async (status) => {
    const { db, payment } = await sale()
    const at = new Date(Date.now() - HOUR).toISOString()
    db.tables.billing_attempts = db.tables.billing_attempts.filter(row => row.attempt_key !== 'payment:pay_trial')
    db.tables.billing_attempts.push({
      provider: 'asaas', attempt_key: 'payment:pay_trial', status, provider_status: status === 'canceled' ? 'REFUNDED' : 'REFUSED',
      user_id: userId, payment_id: 'pay_trial', subscription_id: 'sub_trial', event_type: 'PAYMENT_REFUNDED', updated_at: at,
    })
    await webhook(db, 'PAYMENT_CREATED', { ...payment, status: 'PENDING' })
    expect(db.attempt('payment:pay_trial')).toMatchObject({ status })
  })
})

describe('admin trial restart', () => {
  const account = createHash('md5').update(userId).digest('hex')
  const sub = (id: string) => createHash('md5').update(id).digest('hex').slice(0, 6)
  const NEW_DUE = '2026-12-22'
  const day = (date: string) => new Date(`${date}T12:00:00-03:00`)

  /** A trial checkout of 21 November whose first charge (28 November) is still unpaid on 15 December. */
  async function pastDue(pair = false) {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(day('2026-11-21'))
    const logs = quiet()
    const fixture = await trialSale()
    const { db, asaas, firstDue } = fixture
    const row = db.attempt('checkout:chk_1')!
    if (pair) {
      db.tables.billing_attempts.push({ ...row, attempt_key: 'checkout:chk_2', checkout_id: 'chk_2', created_at: later(String(row.created_at), 1) })
      asaas.acceptCard('chk_2', 'sub_new', 'pay_new', firstDue)
      asaas.asaas.payments.get('pay_new')!.status = 'OVERDUE'
    }
    asaas.asaas.payments.get('pay_trial')!.status = 'OVERDUE'
    asaas.asaas.payments.set('pay_second', { ...asaas.asaas.payments.get('pay_trial')!, id: 'pay_second', status: 'PENDING', dueDate: '2026-12-28' })
    vi.setSystemTime(day('2026-12-15'))
    db.tables.billing_webhook_events ??= []
    db.rpc.mockClear()
    db.writes.length = 0
    asaas.calls.length = 0
    return { ...fixture, logs }
  }

  /** Runs `change` after Asaas answered `call`, each time; what it answers replaces the answer. */
  function afterCall(call: string, change: () => Response | void) {
    const inner = globalThis.fetch
    vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const answer = await inner(request)
      return `${request.method} ${new URL(request.url).pathname}` === call ? change() ?? answer : answer
    }) as typeof fetch)
  }

  async function restart(db: MemoryDb, body: Row = { accounts: [account.slice(0, 8)], apply: true }) {
    const response = await askAdmin(db, { restartTrials: true, offset: -1, ...body })
    expect(response.status).toBe(200)
    const answer = await response.json()
    for (const secret of [userId, 'sub_trial', 'sub_new', 'pay_trial', 'chk_1', CUSTOMER, email, CPF, CARD_TOKEN]) {
      expect(JSON.stringify(answer)).not.toContain(secret)
    }
    return answer.accounts as trialRestart.TrialRestartEntry[]
  }

  const openCharges = (asaas: AsaasFake, subscription: string) => [...asaas.asaas.payments.values()]
    .filter(charge => charge.subscription === subscription && !charge.deleted && ['PENDING', 'OVERDUE'].includes(String(charge.status)))
  const pay = (asaas: AsaasFake, id: string) => Object.assign(asaas.asaas.payments.get(id)!, { status: 'CONFIRMED', confirmedDate: '2026-12-15' })
  const newCharge = (asaas: AsaasFake, dueDate: string, id = 'pay_restart') => asaas.asaas.payments.set(id, {
    id, subscription: 'sub_trial', customer: CUSTOMER, checkoutSession: 'chk_1', externalReference: userId,
    billingType: 'CREDIT_CARD', status: 'PENDING', dueDate, value: 9.9, deleted: false,
  })

  it('only reads without apply, for the accounts named or for all of them', async () => {
    const { db, asaas } = await pastDue()
    const before = structuredClone(db.tables)
    const planned = [{
      account: account.slice(0, 8), action: 'restart', reason: null, subscription: sub('sub_trial'), duplicate: null,
      openCharges: 2, nextCharge: NEW_DUE, paused: null,
    }]
    expect(await restart(db, {})).toEqual(planned)
    expect(await restart(db, { accounts: [account] })).toEqual(planned)
    expect(db.tables).toEqual(before)
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
  })

  it('removes the old charges, moves the next one 7 days ahead and then starts the trial', async () => {
    const { db, asaas, logs } = await pastDue()
    expect(await restart(db)).toMatchObject([{ action: 'restart', reason: null, nextCharge: NEW_DUE }])
    expect(providerWrites(asaas)).toEqual(['DELETE /v3/payments/pay_trial', 'DELETE /v3/payments/pay_second', 'PUT /v3/subscriptions/sub_trial'])
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ status: 'ACTIVE', nextDueDate: NEW_DUE })
    expect(db.tables.membership_trials).toMatchObject([{ user_id: userId, subscription_id: 'sub_trial', first_charge_at: day(NEW_DUE).toISOString() }])
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_trial', asaas_customer_id: CUSTOMER, asaas_canceled: false })
    expect(db.attempt('trial:sub_trial')).toMatchObject({
      event_type: 'TRIAL_STARTED', status: 'ignored', provider_status: 'TRIAL', error: null, context: { firstDue: NEW_DUE },
    })
    const printed = JSON.stringify([logs.log, logs.warn, logs.error].map(spy => spy.mock.calls))
    for (const id of [userId, 'sub_trial', 'pay_trial', CUSTOMER]) expect(printed).not.toContain(id)
  })

  it('gives no second trial and keeps the new charge when run again', async () => {
    const { db, asaas } = await pastDue()
    await restart(db)
    newCharge(asaas, NEW_DUE)
    asaas.calls.length = 0
    expect(await restart(db)).toMatchObject([{ action: 'already', reason: null }])
    expect(providerWrites(asaas)).toEqual([])
    expect(openCharges(asaas, 'sub_trial').map(charge => charge.id)).toEqual(['pay_restart'])
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
  })

  it('accepts the charge Asaas generates at once, and its webhook does not undo the record', async () => {
    const { db, asaas } = await pastDue()
    afterCall('PUT /v3/subscriptions/sub_trial', () => { newCharge(asaas, NEW_DUE) })
    expect(await restart(db)).toMatchObject([{ action: 'restart', reason: null }])
    await webhook(db, 'PAYMENT_CREATED', asaas.asaas.payments.get('pay_restart')!)
    expect(db.attempt('trial:sub_trial')).toMatchObject({ event_type: 'TRIAL_STARTED', context: { payment: 'pay_restart', firstDue: NEW_DUE } })
    expect(openCharges(asaas, 'sub_trial').map(charge => charge.id)).toEqual(['pay_restart'])
  })

  it.each([['pay_restart', 'pay_later'], ['pay_later', 'pay_restart']])('accepts the next month\'s invoice generated with the new charge, listed as %s, %s, and keeps both on a second run', async (...order) => {
    const { db, asaas } = await pastDue()
    const due: Row = { pay_restart: NEW_DUE, pay_later: '2027-01-22' }
    afterCall('PUT /v3/subscriptions/sub_trial', () => { for (const id of order) newCharge(asaas, String(due[id]), id) })
    expect(await restart(db)).toMatchObject([{ action: 'restart', reason: null, nextCharge: NEW_DUE }])
    for (const id of order) await webhook(db, 'PAYMENT_CREATED', asaas.asaas.payments.get(id)!, `evt_${id}`)
    const started = { event_type: 'TRIAL_STARTED', error: null, context: { payment: 'pay_restart', firstDue: NEW_DUE } }
    expect(db.attempt('trial:sub_trial')).toMatchObject(started)

    asaas.calls.length = 0
    expect(await restart(db)).toMatchObject([{ action: 'already', reason: null }])
    expect(providerWrites(asaas)).toEqual([])
    expect(openCharges(asaas, 'sub_trial').map(charge => charge.id)).toEqual(order)
    expect(db.attempt('trial:sub_trial')).toMatchObject(started)
    expect(db.rpcCalls('start_membership_trial')).toHaveLength(1)
  })

  it.each([
    ['two charges on the new date', [NEW_DUE, NEW_DUE]],
    ['two invoices on one later day', [NEW_DUE, '2027-01-22', '2027-01-22']],
    ['a second charge in the same month', [NEW_DUE, '2026-12-28']],
    ['only a later invoice', ['2027-01-22']],
  ])('starts no trial and pauses on %s', async (_what, dates) => {
    const { db, asaas } = await pastDue()
    afterCall('PUT /v3/subscriptions/sub_trial', () => {
      if (asaas.asaas.subscriptions.get('sub_trial')!.status === 'ACTIVE') dates.forEach((date, i) => newCharge(asaas, date, `pay_new_${i}`))
    })
    expect(await restart(db)).toMatchObject([{ action: 'failed', reason: 'new-charge-mismatch', paused: true }])
    expect(openCharges(asaas, 'sub_trial')).toEqual([])
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
  })

  it('keeps the subscription of the newest checkout, whichever the profile links, and removes the other with its charges', async () => {
    const { db, asaas } = await pastDue(true)
    db.profile().asaas_subscription_id = 'sub_trial'
    expect(await restart(db)).toMatchObject([{ action: 'restart', subscription: sub('sub_new'), duplicate: sub('sub_trial'), openCharges: 3 }])
    expect(openCharges(asaas, 'sub_trial')).toEqual([])
    expect(asaas.calls).toContain('DELETE /v3/subscriptions/sub_trial')
    expect(asaas.asaas.subscriptions.get('sub_new')).toMatchObject({ status: 'ACTIVE', nextDueDate: NEW_DUE })
    expect(db.profile()).toMatchObject({ paid: true, asaas_subscription_id: 'sub_new' })
  })

  const overdueOther = (db: MemoryDb, asaas: AsaasFake) => {
    db.tables.billing_attempts.push({ ...db.attempt('checkout:chk_1')!, attempt_key: 'checkout:chk_3', checkout_id: 'chk_3' })
    asaas.acceptCard('chk_3', 'sub_third', 'pay_third', '2026-11-28')
  }
  it.each([
    ['active-access', db => { db.profile().paid = true }],
    ['was-member', db => { db.profile().paid_until = '2026-01-01T00:00:00Z' }],
    ['was-member', db => { db.tables.billing_webhook_events = [{ user_id: userId, grant_key: 'payment:old' }] }],
    ['store-subscription', db => { Object.assign(db.profile(), { paid: true, native_subscription_expires_at: '2027-01-01T00:00:00Z' }) }],
    ['trial-used', db => { db.tables.membership_trials.push({ provider: 'woovi', user_id: userId, subscription_id: 'other' }) }],
    ['trial-on-paused-subscription', (db, asaas) => {
      db.tables.membership_trials.push({ provider: 'asaas', user_id: userId, subscription_id: 'sub_trial' })
      asaas.asaas.subscriptions.get('sub_trial')!.status = 'INACTIVE'
    }],
    ['canceled-by-player', db => { db.profile().asaas_canceled = true }],
    ['linked-elsewhere', db => { db.profile().asaas_subscription_id = 'sub_elsewhere' }],
    ['owned-by-another-user', db => { db.tables.profiles.push({ id: otherUser, asaas_subscription_id: 'sub_trial' }) }],
    ['no-profile', db => { db.tables.profiles.length = 0 }],
    ['trial-refused-before', db => { db.tables.billing_attempts.push({ provider: 'asaas', attempt_key: 'trial:sub_trial', event_type: 'TRIAL_REFUSED' }) }],
    ['too-many-subscriptions', (db, asaas) => { overdueOther(db, asaas) }, true],
    ['subscription-not-active', (_db, asaas) => { asaas.asaas.subscriptions.get('sub_trial')!.status = 'INACTIVE' }],
    ['subscription-mismatch', (_db, asaas) => { asaas.asaas.subscriptions.get('sub_trial')!.externalReference = otherUser }],
    ['charge-mismatch', (_db, asaas) => { asaas.asaas.payments.get('pay_trial')!.externalReference = otherUser }],
    ['paid-charge', (_db, asaas) => { pay(asaas, 'pay_second') }],
    ['paid-charge', (_db, asaas) => { pay(asaas, 'pay_trial') }, true],
    ['charge-not-open', (_db, asaas) => { asaas.asaas.payments.get('pay_trial')!.status = 'REFUNDED' }],
    ['no-charge', (_db, asaas) => { for (const id of ['pay_trial', 'pay_second']) asaas.asaas.payments.get(id)!.deleted = true }],
    ['charge-not-card', (_db, asaas) => { asaas.asaas.payments.get('pay_trial')!.billingType = 'PIX' }],
    ['trial-date-mismatch', (_db, asaas) => { asaas.asaas.payments.get('pay_trial')!.dueDate = '2026-11-27' }],
    ['not-past-due', () => { vi.setSystemTime(day('2026-11-28')) }],
  ] as [trialRestart.TrialRestartReason, (db: MemoryDb, asaas: AsaasFake) => void, boolean?][])('refuses %s and changes nothing (%#)', async (reason, change, pair) => {
    const { db, asaas } = await pastDue(pair)
    change(db, asaas)
    const before = structuredClone(db.tables)
    expect(await restart(db)).toMatchObject([{ action: 'refused', reason, paused: null }])
    expect(db.tables).toEqual(before)
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
  })

  it('refuses a payer who already had a trial on another account before touching Asaas', async () => {
    const { db, asaas } = await pastDue()
    db.tables.membership_trials.push({
      provider: 'asaas', user_id: otherUser, subscription_id: 'sub_else', payer_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF),
    })
    expect(await restart(db)).toMatchObject([{ action: 'refused', reason: 'payer-used-trial' }])
    expect(providerWrites(asaas)).toEqual([])
  })

  it.each([
    ['before the old charges go', 'GET /v3/customers/cus_trial_000001', 'pay_trial', false],
    ['after the new date was sent', 'PUT /v3/subscriptions/sub_trial', 'pay_restart', true],
  ])('starts no trial when a payment lands %s', async (_when, call, paid, paused) => {
    const { db, asaas } = await pastDue()
    afterCall(call, () => {
      if (paid === 'pay_restart' && !asaas.asaas.payments.has(paid)) newCharge(asaas, NEW_DUE)
      pay(asaas, paid)
    })
    expect(await restart(db)).toMatchObject([{ action: 'failed', reason: 'paid-meanwhile', paused }])
    expect(asaas.asaas.payments.get(paid)).toMatchObject({ status: 'CONFIRMED' })
    expect(asaas.asaas.payments.get(paid)!.deleted).not.toBe(true)
    expect(asaas.asaas.subscriptions.get('sub_trial')!.status).toBe(paused ? 'INACTIVE' : 'ACTIVE')
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
    expect(db.attempt('trial:sub_trial')).toMatchObject({ event_type: 'TRIAL_UNEXPECTED', error: 'trial-restart | paid-meanwhile' })
  })

  it('does not remove a duplicate that was paid meanwhile, and pauses the other so nobody pays twice', async () => {
    const { db, asaas } = await pastDue(true)
    afterCall('GET /v3/customers/cus_trial_000001', () => { pay(asaas, 'pay_trial') })
    expect(await restart(db)).toMatchObject([{ action: 'failed', reason: 'paid-meanwhile', paused: true }])
    expect(asaas.calls).not.toContain('DELETE /v3/subscriptions/sub_trial')
    expect(asaas.asaas.subscriptions.get('sub_trial')!.status).toBe('ACTIVE')
    expect(asaas.asaas.subscriptions.get('sub_new')!.status).toBe('INACTIVE')
  })

  const refusal = () => new Response('{}', { status: 500 })
  it.each([
    ['date-not-held', asaas => { asaas.asaas.quirks.dueDateIgnored = true }],
    ['new-charge-mismatch', asaas => { afterCall('PUT /v3/subscriptions/sub_trial', () => { newCharge(asaas, '2026-12-28') }) }],
    ['charges-not-removed', () => { afterCall('DELETE /v3/payments/pay_second', refusal) }],
    ['date-not-set', () => {
      let first = true
      afterCall('PUT /v3/subscriptions/sub_trial', () => { if (first) { first = false; return refusal() } })
    }],
    ['trial-refused', (_asaas, db) => { db.answers.start = () => ({ data: { status: 'refused', reason: 'billing-trial-not-new' }, error: null }) }],
    ['trial-not-started', (_asaas, db) => { db.answers.start = () => ({ data: null, error: { code: 'XX000', message: 'down' } }) }],
  ] as [trialRestart.TrialRestartReason, (asaas: AsaasFake, db: MemoryDb) => void][])('on %s starts no trial, leaves the card paused with the reason recorded, and a later run finishes it', async (reason, breakIt) => {
    const { db, asaas } = await pastDue()
    breakIt(asaas, db)
    expect(await restart(db)).toMatchObject([{ action: 'failed', reason, paused: true }])
    expect(db.tables.membership_trials).toEqual([])
    expect(db.profile().paid).toBe(false)
    expect(asaas.asaas.subscriptions.get('sub_trial')!.status).toBe('INACTIVE')
    expect(openCharges(asaas, 'sub_trial')).toEqual([])
    expect(String(db.attempt('trial:sub_trial')!.error)).toMatch(new RegExp(`^trial-restart \\| ${reason}`))

    vi.stubGlobal('fetch', asaas.fetchImpl)
    asaas.asaas.quirks.dueDateIgnored = false
    db.answers.start = undefined
    expect(await restart(db)).toMatchObject([{ action: 'restart', reason: null }])
    expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ status: 'ACTIVE', nextDueDate: NEW_DUE })
    expect(db.attempt('trial:sub_trial')).toMatchObject({ event_type: 'TRIAL_STARTED', error: null })
  })

  it('says the card may still charge when it could not be paused', async () => {
    const { db } = await pastDue()
    afterCall('PUT /v3/subscriptions/sub_trial', refusal)
    expect(await restart(db)).toMatchObject([{ action: 'failed', reason: 'date-not-set', paused: false }])
    expect(db.rpcCalls('start_membership_trial')).toEqual([])
  })

  it('stops when the other subscription is not removed, and a later run finishes it', async () => {
    const { db, asaas } = await pastDue(true)
    afterCall('DELETE /v3/payments/pay_second', refusal)
    expect(await restart(db)).toMatchObject([{ action: 'failed', reason: 'duplicate-not-removed', paused: true }])
    expect(asaas.calls).not.toContain('DELETE /v3/subscriptions/sub_trial')
    vi.stubGlobal('fetch', asaas.fetchImpl)
    expect(await restart(db)).toMatchObject([{ action: 'restart', subscription: sub('sub_new'), duplicate: sub('sub_trial') }])
    expect(db.profile().asaas_subscription_id).toBe('sub_new')
  })

  it('takes a trial whose answer was lost as started', async () => {
    const { db, asaas } = await pastDue()
    const rpc = db.rpc.getMockImplementation()!
    db.rpc.mockImplementationOnce(async (name, args) => {
      await rpc(name, args)
      return { data: null, error: { code: '', message: 'TypeError: fetch failed' } }
    })
    expect(await restart(db)).toMatchObject([{ action: 'restart', reason: null }])
    expect(db.tables.membership_trials).toHaveLength(1)
    expect(asaas.asaas.subscriptions.get('sub_trial')!.status).toBe('ACTIVE')
  })

  it('changes nothing when the start of the work cannot be recorded', async () => {
    const { db, asaas } = await pastDue()
    const from = db.from
    db.from = (table: string) => Object.assign(from(table), table === 'billing_attempts' ? { upsert: async () => ({ error: { code: 'XX000' } }) } : {}) as never
    expect(await restart(db)).toMatchObject([{ action: 'refused', reason: 'not-recorded', paused: null }])
    expect(providerWrites(asaas)).toEqual([])
  })

  it('never acts on an account that was not named', async () => {
    const { db, asaas } = await pastDue()
    expect(await restart(db, { accounts: ['0123abcd'], apply: true })).toMatchObject([{ account: '0123abcd', action: 'refused', reason: 'not-found' }])
    expect([db.rpc.mock.calls, db.writes, providerWrites(asaas)]).toEqual([[], [], []])
  })

  it.each([
    { apply: true }, { apply: true, accounts: [] }, { accounts: [userId] }, { accounts: 'all' }, { apply: 'yes', accounts: ['0123abcd'] },
    { accounts: ['0123abcd'], recoverTrialCheckouts: true }, { accounts: ['0123abcd'], offset: 0 }, { restartTrials: 'yes' },
  ])('refuses the request %j before anything is read', async body => {
    const { db, asaas } = await pastDue()
    const response = await askAdmin(db, { restartTrials: true, ...body })
    expect([response.status, await response.json()]).toEqual([400, { error: 'invalid-trial-restart-request' }])
    expect([asaas.calls, db.writes, db.rpc.mock.calls]).toEqual([[], [], []])
  })
})

describe('checkout selection model', () => {
  const start = Date.parse('2027-01-01T15:00:00Z')
  const refusal = 'billing-trial-payer-used'
  const steps = ['open', 'refuse', 'read'] as const
  type Step = typeof steps[number]

  function schedules(left: readonly Step[]): Step[][] {
    if (!left.length) return [[]]
    return left.flatMap(step => schedules(left.filter(other => other !== step)).map(rest => [step, ...rest]))
  }

  it.each(['removed', 'paid'] as const)('keeps polling the newer checkout while an old refusal is retried then %s', async outcome => {
    quiet()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start)
    const { db, asaas, payment } = await trialSale({
      trials: [{ id: 1, user_id: otherUser, provider: 'asaas', plan: 'card', subscription_id: 'sub_earlier',
        payer_hash: await trialPayerHash(env.SUPABASE_SERVICE_ROLE_KEY, 'doc', CPF_DIGITS) }],
    })
    asaas.asaas.refuse.remove = true
    expect((await webhook(db, 'PAYMENT_CREATED', payment)).status).toBe(200)
    expect(trialRows(db)).toMatchObject([{ event_type: 'TRIAL_REFUSED', context: { removed: false } }])
    expect(await (await reconcile(db)).json()).toEqual({ paid: false, trial: { state: 'refused', reason: refusal } })

    vi.setSystemTime(start + 66 * MINUTE)
    expect((await openCheckout(db, { plan: 'card' })).status).toBe(200)
    const pending = async () => {
      const response = await reconcile(db)
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body).toMatchObject({ paid: false, reason: 'not-paid-yet' })
      expect(body).not.toHaveProperty('trial')
      expect(db.attempt('checkout:chk_2')).toMatchObject({ status: 'started' })
      expect(db.rpcCalls('grant_asaas_payment')).toHaveLength(0)
    }
    await pending()
    asaas.asaas.refuse.remove = false
    if (outcome === 'removed') {
      await pending()
      expect(asaas.asaas.subscriptions.get('sub_trial')).toMatchObject({ deleted: true })
      expect(trialRows(db)).toMatchObject([{ context: { removed: true } }])
      asaas.payCheckout('chk_2', 'sub_current', 'pay_current')
    } else {
      Object.assign(asaas.asaas.payments.get('pay_trial')!, { status: 'CONFIRMED', confirmedDate: brasiliaDay(Date.now()) })
    }
    expect(await (await reconcile(db)).json()).toEqual({ paid: true })
    expect(db.rpcCalls('grant_asaas_payment')).toMatchObject([{
      p_user_id: userId, p_payment_id: outcome === 'paid' ? 'pay_trial' : 'pay_current',
    }])
  })

  it.each(schedules(steps).map(order => ({ order })))('selects the latest checkout for $order', async ({ order }) => {
    quiet()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start)
    const db = memoryDb()
    const provider = asaasFake()
    vi.stubGlobal('fetch', provider.fetchImpl)
    expect((await openCheckout(db, { plan: 'card', trial: true })).status).toBe(200)
    const history = ['chk_1']
    const refused = new Set<string>()
    const trace: Step[] = []
    for (const step of [...order, 'read', 'read'] as const) {
      trace.push(step)
      vi.setSystemTime(start + trace.length * MINUTE)
      if (step === 'open') {
        expect((await openCheckout(db, { plan: 'card' })).status).toBe(200)
        history.push('chk_2')
      } else if (step === 'refuse') {
        refused.add('chk_1')
        db.tables.billing_attempts.push({
          provider: 'asaas', attempt_key: 'trial:sub_old', status: 'ignored', event_type: 'TRIAL_REFUSED',
          user_id: userId, checkout_id: 'chk_1', error: refusal, context: { removed: true },
        })
      } else {
        const active = history[history.length - 1]
        const response = await reconcile(db)
        const body = await response.json()
        const label = `checkout trace ${trace.join(' -> ')}`
        expect(response.status, label).toBe(200)
        if (refused.has(active)) expect(body, label).toEqual({ paid: false, trial: { state: 'refused', reason: refusal } })
        else {
          expect(body, label).toMatchObject({ paid: false, reason: 'not-paid-yet' })
          expect(body, label).not.toHaveProperty('trial')
        }
        expect(db.attempt(`checkout:${active}`), label).toMatchObject({ user_id: userId, status: 'started', checkout_id: active })
        expect(db.rpcCalls('grant_asaas_payment'), label).toEqual([])
      }
    }
  })

  it.each(['webhook', 'reconcile', 'both'] as const)('keeps the approved payment after late creation with %s first', async first => {
    quiet()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(start)
    const db = memoryDb()
    const provider = asaasFake()
    vi.stubGlobal('fetch', provider.fetchImpl)
    expect((await openCheckout(db, { plan: 'card' })).status).toBe(200)
    const payment = provider.payCheckout('chk_1', 'sub_current', 'pay_current')
    const confirm = async () => expect(await (await webhook(db, 'PAYMENT_CONFIRMED', payment)).text()).toBe('ok')
    const read = async () => expect(await (await reconcile(db)).json()).toEqual({ paid: true })
    const approved = () => expect(db.attempt('payment:pay_current')).toMatchObject({
      user_id: userId, checkout_id: 'chk_1', status: 'approved', payment_id: 'pay_current',
    })
    if (first === 'both') await Promise.all([confirm(), read()])
    else await (first === 'webhook' ? confirm() : read())
    approved()
    vi.setSystemTime(start + HOUR)
    for (const replay of [first === 'webhook' ? read : confirm, read]) {
      expect((await webhook(db, 'PAYMENT_CREATED', { ...payment, status: 'PENDING' })).status).toBe(200)
      approved()
      await replay()
      approved()
    }
    expect(db.rpcCalls('grant_asaas_payment').map(call => call?.p_event_type)).toEqual(expect.arrayContaining(['PAYMENT_CONFIRMED', 'RECONCILE']))
  })
})
