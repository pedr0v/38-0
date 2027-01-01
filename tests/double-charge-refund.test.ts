// A double charge: the same payer paid twice for the same account and the same period. The owner's
// rule for refunding one (card t_a0c68b1e): only when it is proven, with the provider's own data,
// that the same payer paid both for the same account. "Who is to say it is not for another account?"
//
// These tests hold that rule where the money moves: `_shared/doubleCharge.ts`, reached through
// asaas-admin-reconcile. They start from the cases production has (two card subscriptions paying
// side by side; a Pix Automático mandate still charging after a lifetime purchase) and check what
// the tool reads, what it refuses, what it sends to Asaas and Woovi, what it writes, and that no
// document, name, card number or e-mail ever leaves it.
//
// The shared code and the real entrypoint run here; only the database, Asaas and Woovi are fakes.
import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasCanceledCharges from '../supabase/functions/_shared/asaasCanceledCharges'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'
import * as billing from '../supabase/functions/_shared/billing'
import * as doubleChargeModule from '../supabase/functions/_shared/doubleCharge'
import { doubleCharge, manualRefundKey, manualSubRemovedKey, type DoubleChargeReport } from '../supabase/functions/_shared/doubleCharge'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as trialCheckoutRecovery from '../supabase/functions/_shared/trialCheckoutRecovery'
import * as trialRestart from '../supabase/functions/_shared/trialRestart'
import * as trialCheckoutReport from '../supabase/functions/_shared/trialCheckoutReport'
import * as webhookSecret from '../supabase/functions/_shared/webhookSecret'
import { loadEdgeFunction } from './edge-function'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'

type Row = Record<string, unknown>

const USER = '00000000-0000-4000-8000-0000000a0c68'
const OTHER = '00000000-0000-4000-8000-0000000a0c69'
const EMAIL = 'torcedor@example.com'
const CPF = '123.456.789-09'
const OTHER_CPF = '987.654.321-00'
const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  ASAAS_API_KEY: 'asaas-test-key',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
}
// The shared billing modules read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => ENV[name] } }
// Everything that would name the payer if it leaked into an answer, a row or a log.
const CARD_LAST_FOUR = '4321'
const CARD_TOKEN = 'tok_never_read'
const PERSONAL = ['12345678909', '98765432100', CPF, OTHER_CPF, 'Maria', 'Souza', 'maria', CARD_LAST_FOUR, '9876', EMAIL, 'outra@example.com', CARD_TOKEN]

const PAYER_KEY = new Uint8Array(32)
// This second test key makes the real HMAC of the Visa fixture contain its last four digits.
const COLLISION_KEY = new Uint8Array([0x02, 0x11, ...new Uint8Array(30)])

async function withPayerKey<T>(key: Uint8Array, run: () => Promise<T>): Promise<T> {
  const entropy = vi.spyOn(crypto, 'getRandomValues').mockImplementationOnce((bytes) => {
    if (!(bytes instanceof Uint8Array) || bytes.length !== key.length) throw new Error('expected a 32-byte payer key')
    bytes.set(key)
    return bytes
  })
  try {
    const result = await run()
    expect(entropy).toHaveBeenCalledTimes(1)
    return result
  } finally {
    entropy.mockRestore()
  }
}

function fixtureDigests(key: Uint8Array, hasCard: boolean) {
  const mac = (input: string) => createHmac('sha256', key).update(input).digest('hex').slice(0, 12)
  return {
    cpf: mac('cpf:12345678909'),
    name: mac('name:maria de souza'),
    card: hasCard ? `VISA:${mac(`card:VISA:${CARD_LAST_FOUR}`)}` : null,
  }
}

/** Omit only the independently verified HMACs at their documented paths, not arbitrary hex or keys. */
function withoutPayerDigests(report: DoubleChargeReport, expected: ReturnType<typeof fixtureDigests>) {
  return {
    ...report,
    payments: report.payments.map(({ payer: { cpf, name, card, bank, ...payer }, ...payment }) => {
      expect({ cpf, name, card }).toEqual(expected)
      let safeBank = null
      if (bank !== null) {
        const { cpf: bankCpf, name: bankName, ...rest } = bank
        expect({ cpf: bankCpf, name: bankName }).toEqual({ cpf: expected.cpf, name: expected.name })
        safeBank = rest
      }
      return { ...payment, payer: { ...payer, card: card?.split(':')[0] ?? null, bank: safeBank } }
    }),
  }
}

function expectNoPersonalData(...outputs: unknown[]) {
  const json = JSON.stringify(outputs)
  for (const personal of PERSONAL) expect(json).not.toContain(personal)
}

/** PostgREST as the billing code uses it, over rows kept in memory. Every write is recorded. */
function database(seed: { profile?: Row; attempts?: Row[]; payments?: Row[] }) {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: USER, paid: true, paid_until: '2027-02-17T03:36:18.000Z', patron_until: null, asaas_subscription_id: null, woovi_subscription_id: null, ...seed.profile }],
    billing_attempts: (seed.attempts ?? []).map((row) => ({ ...row })),
    // A view in production (0191): one row per payment.
    billing_payments: (seed.payments ?? []).map((row) => ({ ...row })),
    woovi_reconcile_targets: [],
  }
  const writes: { table: string; op: string; row: Row }[] = []
  const failing = { upsert: false }
  /** Runs once, right after the next write: what another call does in between. */
  const meanwhile: { run?: () => void } = {}
  const cell = (row: Row, column: string) => {
    const [name, key] = column.split('->>')
    return key === undefined ? row[name] : (row[name] as Row | null | undefined)?.[key]
  }
  function from(table: string) {
    const all = tables[table] ??= []
    const filters: ((row: Row) => boolean)[] = []
    let max = Number.POSITIVE_INFINITY
    let patch: Row | undefined
    const run = () => {
      const found = all.filter((row) => filters.every((test) => test(row))).slice(0, max)
      if (!patch) return { data: found.map((row) => ({ ...row })), error: null }
      if (found.length) writes.push({ table, op: 'update', row: patch })
      for (const row of found) Object.assign(row, patch)
      return { data: found, error: null }
    }
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push((row) => cell(row, column) === value); return query },
      in: (column: string, values: readonly unknown[]) => { filters.push((row) => values.includes(cell(row, column))); return query },
      is: (column: string) => { filters.push((row) => (cell(row, column) ?? null) === null); return query },
      order: () => query,
      limit: (count: number) => { max = count; return query },
      maybeSingle: async () => { const result = run(); return { data: result.data[0] ?? null, error: null } },
      update: (row: Row) => { patch = row; return query },
      upsert: async (row: Row, options?: Row) => {
        if (failing.upsert) return { error: { code: 'XX000', message: 'write failed' } }
        writes.push({ table, op: 'upsert', row })
        const keys = String(options?.onConflict ?? 'id').split(',')
        const defined = Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined))
        const existing = all.find((item) => keys.every((key) => item[key] === row[key]))
        if (existing) Object.assign(existing, defined)
        else all.push(defined)
        // The table refuses a `context` that is not a small object (0126).
        if (defined.context) expect(JSON.stringify(defined.context).length).toBeLessThanOrEqual(512)
        const other = meanwhile.run
        meanwhile.run = undefined
        other?.()
        return { error: null }
      },
      then: (done: (value: unknown) => unknown, fail?: (reason: unknown) => unknown) => Promise.resolve(run()).then(done, fail),
    }
    return query
  }
  const rpc = vi.fn(async (name: string, args: Row) => {
    if (name === 'mark_woovi_subscription_canceled') {
      const profile = tables.profiles.find((row) => row.id === args.p_user_id && row.woovi_subscription_id === args.p_subscription_id)
      if (profile) profile.woovi_canceled = true
      return { data: !!profile, error: null }
    }
    return { data: null, error: null }
  })
  const attempt = (provider: string, key: string) => tables.billing_attempts.find((row) => row.provider === provider && row.attempt_key === key)
  return { db: { from, rpc } as never, from, rpc, tables, writes, failing, meanwhile, attempt, profile: () => tables.profiles[0] }
}

/** Asaas and Woovi, with what each holds for the account. Every call is recorded. */
function providers() {
  const asaas = {
    payments: new Map<string, Row>(), customers: new Map<string, Row>(), subscriptions: new Map<string, Row>(), pix: new Map<string, Row>(),
    refuseRefund: null as null | { status: number; body: unknown }, refundAnswerLost: false,
  }
  const woovi = {
    charges: new Map<string, Row>(), subscriptions: new Map<string, { subscription: Row; installments: Row[] }>(),
    transactions: new Map<string, Row>(), refunds: new Map<string, Row>(), refuseRefund: false, refundListDown: false,
    // The list of refunds of a Pix transaction is in the API description Woovi's API serves and
    // not in the older one of its docs site: a number is the HTTP status of an API without it.
    transactionRefundList: 'ok' as 'ok' | number,
  }
  const calls: string[] = []
  const bodies: { call: string; body: Row }[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const method = init?.method ?? 'GET'
    const call = `${method} ${url.pathname}`
    calls.push(call)
    const sent = init?.body ? JSON.parse(String(init.body)) as Row : undefined
    if (sent) bodies.push({ call, body: sent })
    const last = (prefix: string) => decodeURIComponent(url.pathname.slice(prefix.length))
    const missing = () => Response.json({ errors: [{ code: 'not_found' }] }, { status: 404 })
    if (url.origin === 'https://api.asaas.com') {
      expect((init?.headers as Record<string, string>).access_token).toBe('asaas-test-key')
      // A read with a body is refused by Asaas (403).
      if (method === 'GET') expect(init?.body).toBeUndefined()
      if (url.pathname === '/v3/payments') {
        const id = url.searchParams.get('subscription') ?? ''
        const data = [...asaas.payments.values()].filter((payment) => payment.subscription === id && payment.status === 'PENDING')
        return Response.json({ data, hasMore: false })
      }
      if (url.pathname.endsWith('/refund')) {
        const payment = asaas.payments.get(last('/v3/payments/').replace(/\/refund$/, ''))
        if (!payment) return missing()
        if (asaas.refuseRefund) return Response.json(asaas.refuseRefund.body, { status: asaas.refuseRefund.status })
        if (payment.status === 'REFUNDED') return Response.json({ errors: [{ code: 'invalid_action', description: 'Cobrança já estornada.' }] }, { status: 400 })
        Object.assign(payment, { status: 'REFUNDED', refunds: [{ status: 'DONE', value: sent?.value, dateCreated: '2026-11-19 13:00:00' }] })
        if (asaas.refundAnswerLost) throw new TypeError('fetch failed')
        return Response.json(payment)
      }
      if (url.pathname.startsWith('/v3/payments/')) return asaas.payments.has(last('/v3/payments/')) ? Response.json(asaas.payments.get(last('/v3/payments/'))) : missing()
      if (url.pathname.startsWith('/v3/customers/')) return asaas.customers.has(last('/v3/customers/')) ? Response.json(asaas.customers.get(last('/v3/customers/'))) : missing()
      if (url.pathname.startsWith('/v3/pix/transactions/')) return asaas.pix.has(last('/v3/pix/transactions/')) ? Response.json(asaas.pix.get(last('/v3/pix/transactions/'))) : missing()
      if (url.pathname.startsWith('/v3/subscriptions/')) {
        const subscription = asaas.subscriptions.get(last('/v3/subscriptions/'))
        if (!subscription) return missing()
        if (method === 'DELETE') {
          subscription.deleted = true
          for (const [id, payment] of asaas.payments) if (payment.subscription === subscription.id && payment.status === 'PENDING') asaas.payments.delete(id)
          return Response.json({ deleted: true, id: subscription.id })
        }
        return Response.json(subscription)
      }
      throw new Error(`Unexpected Asaas call ${call}`)
    }
    expect(url.origin).toBe('https://api.woovi.com')
    expect((init?.headers as Record<string, string>).Authorization).toBe('woovi-test-app')
    const notFound = () => Response.json({ error: 'Não encontrado' }, { status: 400 })
    // Every refund Woovi holds, by its correlationID: this tool's and the ones made in the panel.
    // `pix` (the endToEndId of the Pix it gives back) and `charge` are this fake's own notes: Woovi
    // does not answer them.
    const shown = (refund: Row) => Object.fromEntries(Object.entries(refund).filter(([key]) => key !== 'pix' && key !== 'charge'))
    const refundsWhere = (key: 'pix' | 'charge', value: string) =>
      Response.json({ refunds: [...woovi.refunds.values()].filter((refund) => refund[key] === value).map(shown) })
    if (url.pathname === '/api/v1/refund' && method === 'POST') {
      if (woovi.refuseRefund) return Response.json({ error: 'Saldo insuficiente' }, { status: 400 })
      woovi.refunds.set(String(sent?.correlationID), { status: 'IN_PROCESSING', value: sent?.value, correlationID: sent?.correlationID, refundId: 'r1', pix: sent?.transactionEndToEndId })
      return Response.json({ refund: shown(woovi.refunds.get(String(sent?.correlationID))!) })
    }
    if (url.pathname.startsWith('/api/v1/refund/')) {
      const refund = woovi.refunds.get(last('/api/v1/refund/'))
      return refund ? Response.json({ pixTransactionRefund: shown(refund) }) : notFound()
    }
    if (url.pathname.startsWith('/api/v1/charge/') && url.pathname.endsWith('/refund') && method === 'POST') {
      woovi.refunds.set(String(sent?.correlationID), { status: 'IN_PROCESSING', value: sent?.value, correlationID: sent?.correlationID, charge: last('/api/v1/charge/').replace(/\/refund$/, '') })
      return Response.json({ refund: shown(woovi.refunds.get(String(sent?.correlationID))!) })
    }
    if (url.pathname.startsWith('/api/v1/charge/') && url.pathname.endsWith('/refund')) {
      if (woovi.refundListDown) return notFound()
      return refundsWhere('charge', last('/api/v1/charge/').replace(/\/refund$/, ''))
    }
    if (url.pathname.startsWith('/api/v1/charge/')) {
      const charge = woovi.charges.get(last('/api/v1/charge/'))
      return charge ? Response.json({ charge }) : notFound()
    }
    if (url.pathname.startsWith('/api/v1/transaction/') && url.pathname.endsWith('/refund')) {
      if (woovi.refundListDown) return notFound()
      if (woovi.transactionRefundList !== 'ok') return Response.json({ error: 'Not Found' }, { status: woovi.transactionRefundList })
      // Woovi answers a Pix it does not know, or one never refunded, with an empty list.
      return refundsWhere('pix', last('/api/v1/transaction/').replace(/\/refund$/, ''))
    }
    if (url.pathname.startsWith('/api/v1/transaction/')) {
      const transaction = woovi.transactions.get(last('/api/v1/transaction/'))
      // Woovi's own example of this answer tells the kind of the transaction and no state.
      return transaction ? Response.json({ transaction: { type: 'PAYMENT', ...transaction } }) : notFound()
    }
    if (url.pathname.startsWith('/api/v1/subscriptions/')) {
      const [id, tail] = last('/api/v1/subscriptions/').split('/')
      const held = woovi.subscriptions.get(id)
      if (!held) return notFound()
      if (tail === 'cancel' && method === 'PUT') held.subscription.status = 'CANCELED'
      if (tail === 'installments') return Response.json({ installments: held.installments, pageInfo: { hasNextPage: false } })
      return Response.json({ subscription: held.subscription })
    }
    throw new Error(`Unexpected Woovi call ${call}`)
  }) as typeof fetch
  const deps = { asaasApiKey: 'asaas-test-key', wooviApiUrl: 'https://api.woovi.com', wooviAppId: 'woovi-test-app', fetchImpl }
  const changes = () => calls.filter((call) => !call.startsWith('GET '))
  return { asaas, woovi, calls, bodies, deps, changes }
}

/**
 * Account 3ade1cec of production: the renewal of 27/08 did not renew the access (fixed on 15/09), so
 * the player subscribed again on 05/09 and both card subscriptions kept charging R$10 a month. The
 * hosted Checkout created one Asaas customer per purchase, with the same CPF typed in a different way.
 */
function twoCardSubscriptions(change: { newCustomer?: Row } = {}) {
  const paid: [string, string, string, string][] = [
    ['pay_old_1', 'sub_old', 'cus_old', '2026-07-27'], ['pay_old_2', 'sub_old', 'cus_old', '2026-08-27'],
    ['pay_new_1', 'sub_new', 'cus_new', '2026-09-05'], ['pay_old_3', 'sub_old', 'cus_old', '2026-09-27'],
    ['pay_new_2', 'sub_new', 'cus_new', '2026-10-05'], ['pay_old_4', 'sub_old', 'cus_old', '2026-10-27'],
    ['pay_new_3', 'sub_new', 'cus_new', '2026-11-05'],
  ]
  const world = database({
    profile: { asaas_subscription_id: 'sub_new' },
    attempts: paid.map(([id, subscription, customer]) => ({
      provider: 'asaas', attempt_key: `payment:${id}`, user_id: USER, payment_id: id, subscription_id: subscription, customer_id: customer,
      checkout_id: `chk_${subscription}`, plan: 'card', status: 'approved', amount: 10,
    })),
    payments: paid.map(([id, subscription, , day]) => ({
      provider: 'asaas', user_id: USER, payment_id: id, subscription_id: subscription, checkout_id: `chk_${subscription}`,
      plan: 'card', amount: 10, paid_at: `${day}T15:00:00+00:00`,
    })),
  })
  const provider = providers()
  for (const [id, subscription, customer, day] of paid) {
    provider.asaas.payments.set(id, {
      id, status: 'CONFIRMED', value: 10, billingType: 'CREDIT_CARD', customer, subscription, externalReference: USER, confirmedDate: day,
      creditCard: { creditCardNumber: CARD_LAST_FOUR, creditCardBrand: 'VISA', creditCardToken: CARD_TOKEN },
    })
  }
  provider.asaas.payments.set('pay_old_next', { id: 'pay_old_next', status: 'PENDING', value: 10, subscription: 'sub_old', dueDate: '2026-11-27' })
  provider.asaas.customers.set('cus_old', { id: 'cus_old', name: 'Maria de Souza', cpfCnpj: CPF, email: EMAIL })
  provider.asaas.customers.set('cus_new', { id: 'cus_new', name: 'MARIA DE SOUZA', cpfCnpj: '12345678909', email: 'Torcedor@Example.com', ...change.newCustomer })
  provider.asaas.subscriptions.set('sub_old', { id: 'sub_old', status: 'ACTIVE', value: 10, nextDueDate: '2026-11-27', externalReference: USER })
  provider.asaas.subscriptions.set('sub_new', { id: 'sub_new', status: 'ACTIVE', value: 10, nextDueDate: '2026-12-05', externalReference: USER })
  const run = (request: { refund?: string[]; removeSubscription?: string[]; apply?: boolean } = {}) =>
    doubleCharge(world.db, provider.deps, { userId: USER, accountEmail: EMAIL, ...request })
  return { world, provider, run }
}

const paymentOf = (report: DoubleChargeReport, id: string) => report.payments.find((payment) => payment.paymentId === id)!

describe('double charge: what a read of the account says', () => {
  it('finds the same payer behind two Asaas customers, and which payments cover the same period', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    const report = await run()
    const [second, cover, first] = [paymentOf(report, 'pay_old_2'), paymentOf(report, 'pay_new_1'), paymentOf(report, 'pay_old_1')]
    // Two customers, one CPF written two ways, one card.
    expect(second.customerId).not.toBe(cover.customerId)
    expect(second.payer).toMatchObject({ source: 'asaas-customer', emailIsAccount: true, bank: null })
    expect(second.payer.cpf).toMatch(/^[0-9a-f]{12}$/)
    expect(second.payer.cpf).toBe(cover.payer.cpf)
    expect(second.payer.name).toBe(cover.payer.name)
    expect(second.payer.card).toMatch(/^VISA:[0-9a-f]{12}$/)
    expect(second.overlaps).toEqual([{ paymentId: 'pay_new_1', samePayer: true, sameCard: true, sameName: true }])
    expect(second).toMatchObject({ paid: true, refunded: false, gift: false, method: 'card', amount: 10, refundable: true, blockers: [], coveredBy: 'pay_new_1' })
    // The first month was paid once.
    expect(first).toMatchObject({ refundable: false, blockers: ['no-overlapping-payment'], overlaps: [] })
    expect(report.payments.filter((payment) => payment.refundable).map((payment) => payment.paymentId).sort())
      .toEqual(['pay_new_1', 'pay_new_2', 'pay_new_3', 'pay_old_2', 'pay_old_3', 'pay_old_4'])
    // The profile's subscription stays; the other one can go.
    expect(report.subscriptions).toMatchObject([
      { subscriptionId: 'sub_new', isProfile: true, removable: false, blockers: ['subscription-of-the-profile'], state: { status: 'ACTIVE', pendingPayments: 0 } },
      { subscriptionId: 'sub_old', isProfile: false, removable: true, blockers: [], state: { status: 'ACTIVE', nextDueDate: '2026-11-27', pendingPayments: 1 } },
    ])
    expect(report).toMatchObject({ apply: false, actions: [], idsInAnotherAccount: 0, access: { unchanged: true } })
    // A read is a read: nothing written, nothing asked of Asaas but reads.
    expect(world.writes).toEqual([])
    expect(provider.changes()).toEqual([])
  })

  it('lets no document, name, card number or e-mail out, and its digests cannot be matched across calls', async () => {
    const { world, run } = twoCardSubscriptions()
    const logs = (['log', 'warn', 'error'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined))
    try {
      const one = await withPayerKey(PAYER_KEY, run)
      const two = await withPayerKey(COLLISION_KEY, () => run({ refund: ['pay_old_2'], removeSubscription: ['sub_old'], apply: true }))
      // Reproduce the false positive deterministically before checking for actual leaks.
      expect(paymentOf(two, 'pay_old_2').payer.card).toContain(CARD_LAST_FOUR)
      expect(logs[0]).toHaveBeenCalledWith('[double-charge] refund', expect.any(String))
      expect(logs[0]).toHaveBeenCalledWith('[double-charge] subscription', expect.any(String))
      expectNoPersonalData(
        withoutPayerDigests(one, fixtureDigests(PAYER_KEY, true)),
        withoutPayerDigests(two, fixtureDigests(COLLISION_KEY, true)),
        logs.map((log) => log.mock.calls),
        world.writes,
      )
      // A plain SHA-256 of a CPF can be undone by trying every CPF. This one is keyed for the call.
      expect(paymentOf(one, 'pay_old_2').payer.cpf).not.toBe(paymentOf(two, 'pay_old_2').payer.cpf)
    } finally {
      for (const log of logs) log.mockRestore()
    }
  })

  it('reads who a Pix came from, next to the CPF given at the checkout', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    world.tables.billing_payments.push({ provider: 'asaas', user_id: USER, payment_id: 'pay_pix', subscription_id: null, checkout_id: 'chk_pix', plan: 'pix', amount: 12, paid_at: '2026-09-09T23:22:00+00:00' })
    world.tables.billing_attempts.push({ provider: 'asaas', attempt_key: 'checkout:chk_pix', user_id: USER, payment_id: 'pay_pix', checkout_id: 'chk_pix', plan: 'pix', status: 'approved' })
    provider.asaas.payments.set('pay_pix', { id: 'pay_pix', status: 'RECEIVED', value: 12, billingType: 'PIX', customer: 'cus_pix', externalReference: USER, clientPaymentDate: '2026-09-09', pixTransaction: 'pix_1' })
    provider.asaas.customers.set('cus_pix', { id: 'cus_pix', name: 'Maria de Souza', cpfCnpj: CPF, email: EMAIL })
    provider.asaas.pix.set('pix_1', { id: 'pix_1', payment: 'pay_pix', externalAccount: { name: 'MARIA DE SOUZA', cpfCnpj: '***.456.789-**' } })
    const pix = paymentOf(await run(), 'pay_pix')
    // The bank masks the document: the name compares, and a name is not the proof the refund needs.
    expect(pix.payer.bank).toEqual({ cpf: null, name: pix.payer.name, sameCpf: null, sameName: true })
    expect(pix).toMatchObject({ method: 'pix', verdict: 'needs-decision', refundable: false, blockers: ['pix-bank-not-read'] })
    // The bank tells the whole document, and it is the payer's: the Pix is the payer's own money.
    provider.asaas.pix.set('pix_1', { id: 'pix_1', qrCode: { payer: { name: 'Maria de Souza', cpfCnpj: '12345678909' } } })
    expect(paymentOf(await run(), 'pay_pix')).toMatchObject({ verdict: 'refundable', refundable: true, coveredBy: 'pay_new_1', payer: { bank: { sameCpf: true } } })
    // The same Pix sent from somebody else's bank account is not the same payer.
    provider.asaas.pix.set('pix_1', { id: 'pix_1', qrCode: { payer: { name: 'Outra Pessoa', cpfCnpj: OTHER_CPF } } })
    expect(paymentOf(await run(), 'pay_pix')).toMatchObject({
      verdict: 'needs-decision', refundable: false, blockers: ['pix-came-from-another-cpf'], payer: { bank: { sameCpf: false, sameName: false } },
    })
  })
})

describe('double charge: a refund is refused unless the same payer paid twice for the same account', () => {
  it.each([
    ['another CPF on the other purchase', (t: ReturnType<typeof twoCardSubscriptions>) => { t.provider.asaas.customers.get('cus_new')!.cpfCnpj = OTHER_CPF }, 'payer-not-the-same'],
    ['no CPF at the provider', (t: ReturnType<typeof twoCardSubscriptions>) => { delete t.provider.asaas.customers.get('cus_old')!.cpfCnpj }, 'payer-not-read'],
    ['a payment Asaas ties to another account', (t: ReturnType<typeof twoCardSubscriptions>) => { t.provider.asaas.payments.get('pay_old_2')!.externalReference = OTHER }, 'provider-names-another-account'],
    ['a payment a row of another account also names', (t: ReturnType<typeof twoCardSubscriptions>) => {
      t.world.tables.billing_attempts.push({ provider: 'asaas', attempt_key: 'event:x', user_id: OTHER, payment_id: 'pay_old_2', status: 'ignored' })
    }, 'id-in-another-account'],
    ['a gift', (t: ReturnType<typeof twoCardSubscriptions>) => {
      t.world.tables.billing_attempts.push({ provider: 'asaas', attempt_key: 'checkout:gift', user_id: USER, payment_id: 'pay_old_2', beneficiary_user_id: OTHER, status: 'approved' })
    }, 'gift'],
    ['a payment Asaas no longer holds as paid', (t: ReturnType<typeof twoCardSubscriptions>) => { t.provider.asaas.payments.get('pay_old_2')!.status = 'OVERDUE' }, 'not-paid-at-provider'],
    ['an amount that is not the one billing recorded', (t: ReturnType<typeof twoCardSubscriptions>) => { t.provider.asaas.payments.get('pay_old_2')!.value = 30 }, 'amount-differs-from-billing'],
    ['a payment Asaas does not have', (t: ReturnType<typeof twoCardSubscriptions>) => { t.provider.asaas.payments.delete('pay_old_2') }, 'provider-read-failed:asaas-payment-not-found'],
  ])('%s', async (_name, arrange, blocker) => {
    const test = twoCardSubscriptions()
    arrange(test)
    const report = await test.run({ refund: ['pay_old_2'], apply: true })
    expect(report.actions).toHaveLength(1)
    expect(report.actions[0]).toMatchObject({ kind: 'refund', id: 'pay_old_2', result: 'refused' })
    expect(report.actions[0].blockers).toContain(blocker)
    expect(test.provider.changes()).toEqual([])
    expect(test.world.writes).toEqual([])
  })

  it('refuses a payment that is not of the account, and one with nothing paid over the same period', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    provider.asaas.payments.set('pay_stranger', { id: 'pay_stranger', status: 'CONFIRMED', value: 10, customer: 'cus_old', externalReference: OTHER })
    const report = await run({ refund: ['pay_stranger', 'pay_old_1'], apply: true })
    expect(report.actions).toEqual([
      { kind: 'refund', id: 'pay_stranger', result: 'refused', blockers: ['not-of-this-account'] },
      { kind: 'refund', id: 'pay_old_1', result: 'refused', blockers: ['no-overlapping-payment'] },
    ])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('never takes payments of the same subscription for a pair', async () => {
    const { provider, run } = twoCardSubscriptions()
    // Asaas billed the same subscription twice in a week: not what this tool refunds.
    provider.asaas.payments.get('pay_old_1')!.confirmedDate = '2026-08-25'
    expect(paymentOf(await run(), 'pay_old_1').overlaps.map((other) => other.paymentId)).toEqual(['pay_new_1'])
  })

  it('never lets a month ground the refund of a year: the other payment must cover the whole period', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    // An annual purchase on the card of the same payer, nine days after the monthly payment of 27/08.
    world.tables.billing_payments.push({ provider: 'asaas', user_id: USER, payment_id: 'pay_year', subscription_id: 'sub_year', checkout_id: 'chk_year', plan: 'card-annual', amount: 100, paid_at: '2026-09-05T15:00:00+00:00' })
    world.tables.billing_attempts.push({ provider: 'asaas', attempt_key: 'payment:pay_year', user_id: USER, payment_id: 'pay_year', subscription_id: 'sub_year', checkout_id: 'chk_year', plan: 'card-annual', status: 'approved', amount: 100 })
    provider.asaas.payments.set('pay_year', {
      id: 'pay_year', status: 'CONFIRMED', value: 100, billingType: 'CREDIT_CARD', customer: 'cus_old', subscription: 'sub_year', externalReference: USER,
      confirmedDate: '2026-09-05', creditCard: { creditCardNumber: '4321', creditCardBrand: 'VISA' },
    })
    provider.asaas.subscriptions.set('sub_year', { id: 'sub_year', status: 'ACTIVE', value: 100, externalReference: USER })
    const report = await run({ refund: ['pay_year'], apply: true })
    const year = paymentOf(report, 'pay_year')
    // The months around it meet its period, and none of them covers a year.
    expect(year).toMatchObject({ verdict: 'refused', refundable: false, overlaps: [], blockers: ['no-overlapping-payment'] })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'pay_year', result: 'refused', blockers: ['no-overlapping-payment'] }])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
    // The other way round holds: a month paid inside the year is covered by it.
    expect(paymentOf(report, 'pay_old_3').overlaps.map((other) => other.paymentId)).toContain('pay_year')
  })
})

describe('double charge: the same payer, proven by the card or the bank account, or a person decides', () => {
  it.each([
    ['another card on the other purchase', (t: ReturnType<typeof twoCardSubscriptions>) => {
      for (const id of ['pay_new_1', 'pay_new_2', 'pay_new_3']) t.provider.asaas.payments.get(id)!.creditCard = { creditCardNumber: '9876', creditCardBrand: 'VISA' }
    }, ['card-not-the-same']],
    ['the same last four digits on another brand', (t: ReturnType<typeof twoCardSubscriptions>) => {
      for (const id of ['pay_new_1', 'pay_new_2', 'pay_new_3']) t.provider.asaas.payments.get(id)!.creditCard = { creditCardNumber: '4321', creditCardBrand: 'MASTERCARD' }
    }, ['card-not-the-same']],
    ['no card read on the other purchase', (t: ReturnType<typeof twoCardSubscriptions>) => {
      for (const id of ['pay_new_1', 'pay_new_2', 'pay_new_3']) delete t.provider.asaas.payments.get(id)!.creditCard
    }, ['card-not-compared']],
    ['no card read on the payment itself', (t: ReturnType<typeof twoCardSubscriptions>) => { delete t.provider.asaas.payments.get('pay_old_2')!.creditCard }, ['card-not-compared']],
    ['a payment neither card nor Pix', (t: ReturnType<typeof twoCardSubscriptions>) => { t.provider.asaas.payments.get('pay_old_2')!.billingType = 'BOLETO' }, ['payment-method-unknown']],
  ])('same CPF, %s: needs-decision, and nothing moves', async (_name, arrange, blockers) => {
    const test = twoCardSubscriptions()
    arrange(test)
    const report = await test.run({ refund: ['pay_old_2'], apply: true })
    expect(paymentOf(report, 'pay_old_2')).toMatchObject({ verdict: 'needs-decision', refundable: false, blockers, overlaps: [{ paymentId: 'pay_new_1', samePayer: true }] })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'pay_old_2', result: 'needs-decision', blockers, amount: 10, coveredBy: 'pay_new_1' }])
    expect(test.provider.changes()).toEqual([])
    expect(test.world.writes).toEqual([])
  })

  it('a Pix next to a payment that is neither card nor Pix needs a decision, and rests on a card payment when there is one', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    world.tables.billing_payments.push({ provider: 'asaas', user_id: USER, payment_id: 'pay_pix', subscription_id: null, checkout_id: 'chk_pix', plan: 'pix', amount: 12, paid_at: '2026-09-09T23:22:00+00:00' })
    world.tables.billing_attempts.push({ provider: 'asaas', attempt_key: 'checkout:chk_pix', user_id: USER, payment_id: 'pay_pix', checkout_id: 'chk_pix', plan: 'pix', status: 'approved' })
    provider.asaas.payments.set('pay_pix', { id: 'pay_pix', status: 'RECEIVED', value: 12, billingType: 'PIX', customer: 'cus_old', externalReference: USER, clientPaymentDate: '2026-09-09', pixTransaction: 'pix_1' })
    provider.asaas.pix.set('pix_1', { id: 'pix_1', qrCode: { payer: { name: 'Maria de Souza', cpfCnpj: '12345678909' } } })
    // The closest payment over the same days was a boleto: the next one, a card, grounds the refund.
    provider.asaas.payments.get('pay_new_1')!.billingType = 'BOLETO'
    const covered = paymentOf(await run(), 'pay_pix')
    expect(covered).toMatchObject({ verdict: 'refundable', payer: { bank: { sameCpf: true } } })
    expect(covered.coveredBy).not.toBe('pay_new_1')
    // No card payment at all over those days: nothing proves whose money the other half was.
    for (const [id, payment] of provider.asaas.payments) if (id !== 'pay_pix') payment.billingType = 'BOLETO'
    const report = await run({ refund: ['pay_pix'], apply: true })
    expect(paymentOf(report, 'pay_pix')).toMatchObject({ verdict: 'needs-decision', refundable: false, blockers: ['cover-payment-method-unknown'] })
    expect(report.actions).toMatchObject([{ kind: 'refund', id: 'pay_pix', result: 'needs-decision', blockers: ['cover-payment-method-unknown'] }])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('a doubt next to a hard reason is a refusal, not a decision', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    provider.asaas.payments.get('pay_old_2')!.creditCard = { creditCardNumber: '9876', creditCardBrand: 'VISA' }
    world.tables.billing_attempts.push({ provider: 'asaas', attempt_key: 'event:x', user_id: OTHER, payment_id: 'pay_old_2', status: 'ignored' })
    const report = await run({ refund: ['pay_old_2'], apply: true })
    expect(paymentOf(report, 'pay_old_2')).toMatchObject({ verdict: 'refused', blockers: ['id-in-another-account', 'card-not-the-same'] })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'pay_old_2', result: 'refused', blockers: ['id-in-another-account', 'card-not-the-same'] }])
    expect(provider.changes()).toEqual([])
  })

  it('rests on a payment of the same card when the closest one was paid with another', async () => {
    const { provider, run } = twoCardSubscriptions()
    provider.asaas.payments.get('pay_new_2')!.creditCard = { creditCardNumber: '9876', creditCardBrand: 'VISA' }
    const report = await run({ refund: ['pay_old_3'] })
    // 27/09 meets 05/10 (closest, another card) and 05/09 (the same card): it rests on 05/09.
    expect(paymentOf(report, 'pay_old_3')).toMatchObject({ verdict: 'refundable', coveredBy: 'pay_new_1' })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'pay_old_3', result: 'would-run', amount: 10, coveredBy: 'pay_new_1' }])
  })
})

describe('double charge: a payment whose plan billing does not know is left to a person', () => {
  // What `billing_payments.plan` holds when nothing says which period the payment bought.
  // `constructor` is a key every object answers to, and no plan of the catalog either.
  const UNKNOWN_PLANS: [string, unknown][] = [
    ['no plan', null], ['an empty plan', ' '], ['a plan that is not in the catalog', 'card-biennial'], ['a plan key every object answers to', 'constructor'],
  ]
  const setPlan = (world: ReturnType<typeof twoCardSubscriptions>['world'], ids: string[], plan: unknown) => {
    for (const row of world.tables.billing_payments) if (ids.includes(String(row.payment_id))) row.plan = plan
  }

  it.each(UNKNOWN_PLANS)('never refunds a payment with %s: it may be a year, and the months around it would ground it', async (_name, plan) => {
    const { world, provider, run } = twoCardSubscriptions()
    // A year on the card of the same payer, R$100, that billing recorded without a plan it knows.
    world.tables.billing_payments.push({ provider: 'asaas', user_id: USER, payment_id: 'pay_year', subscription_id: 'sub_year', checkout_id: 'chk_year', plan, amount: 100, paid_at: '2026-09-05T15:00:00+00:00' })
    world.tables.billing_attempts.push({ provider: 'asaas', attempt_key: 'payment:pay_year', user_id: USER, payment_id: 'pay_year', subscription_id: 'sub_year', checkout_id: 'chk_year', plan, status: 'approved', amount: 100 })
    provider.asaas.payments.set('pay_year', {
      id: 'pay_year', status: 'CONFIRMED', value: 100, billingType: 'CREDIT_CARD', customer: 'cus_old', subscription: 'sub_year', externalReference: USER,
      confirmedDate: '2026-09-05', creditCard: { creditCardNumber: '4321', creditCardBrand: 'VISA' },
    })
    provider.asaas.subscriptions.set('sub_year', { id: 'sub_year', status: 'ACTIVE', value: 100, externalReference: USER })
    const report = await run({ refund: ['pay_year'], apply: true })
    const year = paymentOf(report, 'pay_year')
    // Everything else holds (paid, same CPF, same card, a month of another subscription next to it).
    expect(year).toMatchObject({ verdict: 'needs-decision', refundable: false, blockers: ['plan-unknown'], lifetime: false })
    expect(year.coveredBy).toBeUndefined()
    expect(year.overlaps).toContainEqual({ paymentId: 'pay_new_1', samePayer: true, sameCard: true, sameName: true })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'pay_year', result: 'needs-decision', blockers: ['plan-unknown'], amount: 100, coveredBy: 'pay_new_1' }])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
    // Nor does it ground the refund of the months paid next to it: each one rests on a payment of a known plan.
    const months = report.payments.filter((payment) => payment.paymentId !== 'pay_year')
    expect(months.filter((payment) => payment.refundable).map((payment) => payment.paymentId).sort())
      .toEqual(['pay_new_1', 'pay_new_2', 'pay_new_3', 'pay_old_2', 'pay_old_3', 'pay_old_4'])
    expect(months.map((payment) => payment.coveredBy)).not.toContain('pay_year')
    expect(paymentOf(report, 'pay_new_1').overlaps.map((other) => other.paymentId)).toContain('pay_year')
  })

  it.each(UNKNOWN_PLANS)('never refunds a payment whose only other half has %s', async (_name, plan) => {
    const { world, provider, run } = twoCardSubscriptions()
    setPlan(world, ['pay_new_1', 'pay_new_2', 'pay_new_3'], plan)
    const report = await run({ refund: ['pay_old_2', 'pay_new_1'], apply: true })
    // The payment itself is a month of a known plan; what the other one bought is not known.
    expect(paymentOf(report, 'pay_old_2')).toMatchObject({
      verdict: 'needs-decision', refundable: false, blockers: ['cover-plan-unknown'], overlaps: [{ paymentId: 'pay_new_1', samePayer: true, sameCard: true }],
    })
    // And the other way round: the payment of the unknown plan next to a month of a known one.
    expect(paymentOf(report, 'pay_new_1')).toMatchObject({ verdict: 'needs-decision', refundable: false, blockers: ['plan-unknown'] })
    expect(report.actions).toEqual([
      { kind: 'refund', id: 'pay_old_2', result: 'needs-decision', blockers: ['cover-plan-unknown'], amount: 10, coveredBy: 'pay_new_1' },
      { kind: 'refund', id: 'pay_new_1', result: 'needs-decision', blockers: ['plan-unknown'], amount: 10, coveredBy: 'pay_old_2' },
    ])
    expect(report.payments.filter((payment) => payment.refundable)).toEqual([])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('rests on a payment of a known plan when the closest one has none', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    setPlan(world, ['pay_new_2'], null)
    const report = await run({ refund: ['pay_old_3'], apply: true })
    // 27/09 meets 05/10 (closest, no plan) and 05/09 (a month of a known plan): it rests on 05/09.
    expect(paymentOf(report, 'pay_old_3')).toMatchObject({ verdict: 'refundable', coveredBy: 'pay_new_1' })
    expect(report.actions).toMatchObject([{ kind: 'refund', id: 'pay_old_3', result: 'done', amount: 10, coveredBy: 'pay_new_1' }])
    expect(provider.changes()).toEqual(['POST /v3/payments/pay_old_3/refund'])
    expect(world.attempt('asaas', manualRefundKey('pay_old_3'))).toMatchObject({ context: { covered_by: 'pay_new_1' } })
  })

  it('an unknown plan next to a hard reason is a refusal, not a decision', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    // The first month was paid once: nothing covers it, whatever its plan.
    setPlan(world, ['pay_old_1'], null)
    const report = await run({ refund: ['pay_old_1'], apply: true })
    expect(paymentOf(report, 'pay_old_1')).toMatchObject({ verdict: 'refused', refundable: false, blockers: ['plan-unknown', 'no-overlapping-payment'] })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'pay_old_1', result: 'refused', blockers: ['plan-unknown', 'no-overlapping-payment'] }])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('a Pix installment next to a one-off Pix billing holds no plan for: no refund, and the mandate stays', async () => {
    const { world, provider, run } = mandateAfterLifetime()
    // The lifetime purchase, recorded without its plan: nothing says it bought more than a month.
    setPlan(world, ['charge_life'], null)
    const report = await run({ refund: ['inst_2', 'inst_3'], removeSubscription: ['mandate_1'], apply: true })
    expect(paymentOf(report, 'inst_2')).toMatchObject({ verdict: 'needs-decision', refundable: false, blockers: ['cover-plan-unknown'], overlaps: [{ paymentId: 'charge_life', samePayer: true }] })
    expect(paymentOf(report, 'inst_3')).toMatchObject({ verdict: 'refused', refundable: false, blockers: ['no-overlapping-payment'] })
    expect(paymentOf(report, 'charge_life')).toMatchObject({ lifetime: false, refundable: false })
    expect(report.actions).toEqual([
      { kind: 'remove-subscription', id: 'mandate_1', result: 'refused', blockers: ['no-lifetime-purchase'] },
      { kind: 'refund', id: 'inst_2', result: 'needs-decision', blockers: ['cover-plan-unknown'], amount: 10, coveredBy: 'charge_life' },
      { kind: 'refund', id: 'inst_3', result: 'refused', blockers: ['no-overlapping-payment'] },
    ])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })
})

describe('double charge: the refund', () => {
  it('without apply says what it would do and changes nothing', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    const report = await run({ refund: ['pay_old_2'], removeSubscription: ['sub_old'] })
    expect(report.actions).toEqual([
      { kind: 'remove-subscription', id: 'sub_old', result: 'would-run' },
      { kind: 'refund', id: 'pay_old_2', result: 'would-run', amount: 10, coveredBy: 'pay_new_1' },
    ])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('refunds the whole payment at Asaas, reads it back and leaves one row, with the access untouched', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    const before = { ...world.profile() }
    const report = await run({ refund: ['pay_old_2'], apply: true })
    expect(report.actions).toEqual([{
      kind: 'refund', id: 'pay_old_2', result: 'done', amount: 10, coveredBy: 'pay_new_1', error: undefined,
      after: { status: 'REFUNDED', refunded: true, refunds: [{ status: 'DONE', value: 10, dateCreated: '2026-11-19 13:00:00' }] },
    }])
    expect(provider.changes()).toEqual(['POST /v3/payments/pay_old_2/refund'])
    expect(provider.bodies).toEqual([{ call: 'POST /v3/payments/pay_old_2/refund', body: { value: 10, description: 'Cobrança em dobro (38-0)' } }])
    // `ignored`: not a payment and not a failed checkout, so no dashboard and no e-mail queue counts it.
    // The payment's own columns stay empty: this row must not answer for the plan or owner of a payment.
    expect(world.attempt('asaas', manualRefundKey('pay_old_2'))).toEqual({
      provider: 'asaas', attempt_key: 'manual:refund:pay_old_2', user_id: USER, status: 'ignored', provider_status: 'REFUNDED',
      event_type: 'MANUAL_REFUND', plan: 'card', amount: 10, currency: 'BRL', error: null, updated_at: expect.any(String),
      context: { payment: 'pay_old_2', subscription: 'sub_old', reason: 'double-charge', covered_by: 'pay_new_1', covered_by_provider: 'asaas' },
    })
    expect(world.profile()).toEqual(before)
    expect(report.access).toMatchObject({ unchanged: true, after: { paid: true, paidUntil: '2027-02-17T03:36:18.000Z' } })
    expect(world.writes.every((write) => write.table === 'billing_attempts')).toBe(true)
  })

  it('never refunds both halves of a pair, nor the same payment twice', async () => {
    const { provider, run } = twoCardSubscriptions()
    await run({ refund: ['pay_old_2'], apply: true })
    const again = await run({ refund: ['pay_old_2', 'pay_new_1'], apply: true })
    expect(again.actions).toMatchObject([
      { id: 'pay_old_2', result: 'already', coveredBy: 'pay_new_1' },
      { id: 'pay_new_1', result: 'refused', blockers: ['covers-a-refunded-payment'] },
    ])
    expect(provider.changes()).toEqual(['POST /v3/payments/pay_old_2/refund'])
    expect(paymentOf(again, 'pay_old_2')).toMatchObject({ refunded: true, refundable: false, blockers: ['already-refunded'], manualRefund: { status: 'REFUNDED', coveredBy: 'pay_new_1' } })
  })

  it('gives each refunded month its own paid month: three in one call, and no fourth', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    const report = await run({ refund: ['pay_old_4', 'pay_old_2', 'pay_old_3'], apply: true })
    expect(report.actions.map((action) => [action.id, action.result, action.coveredBy])).toEqual([
      ['pay_old_4', 'done', 'pay_new_3'], ['pay_old_2', 'done', 'pay_new_1'], ['pay_old_3', 'done', 'pay_new_2'],
    ])
    expect(provider.changes()).toHaveLength(3)
    // A one-off Pix of the same days now has nothing left to rest on: every paid month grounds a refund.
    world.tables.billing_payments.push({ provider: 'asaas', user_id: USER, payment_id: 'pay_pix', subscription_id: null, checkout_id: 'chk_pix', plan: 'pix', amount: 12, paid_at: '2026-09-09T23:22:00+00:00' })
    provider.asaas.payments.set('pay_pix', { id: 'pay_pix', status: 'RECEIVED', value: 12, billingType: 'PIX', customer: 'cus_old', externalReference: USER, clientPaymentDate: '2026-09-09' })
    const fourth = await run({ refund: ['pay_pix'], apply: true })
    expect(fourth.actions).toEqual([{ kind: 'refund', id: 'pay_pix', result: 'refused', blockers: ['overlap-already-grounds-a-refund'] }])
    expect(provider.changes()).toHaveLength(3)
  })

  it('a refund Asaas refuses changes nothing, keeps why, and can be asked again', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    provider.asaas.refuseRefund = { status: 400, body: { errors: [{ code: 'invalid_action', description: 'Saldo insuficiente para estornar. Cliente maria@example.com, CPF 123.456.789-09.' }] } }
    const refused = await withPayerKey(PAYER_KEY, () => run({ refund: ['pay_old_2'], apply: true }))
    expect(refused.actions[0]).toMatchObject({ result: 'failed', after: { status: 'CONFIRMED', refunded: false } })
    expect(refused.actions[0].error).toMatch(/^asaas-refund-http-400 \| invalid_action: Saldo insuficiente/)
    expectNoPersonalData(withoutPayerDigests(refused, fixtureDigests(PAYER_KEY, true)), world.tables.billing_attempts)
    expect(world.attempt('asaas', manualRefundKey('pay_old_2'))).toMatchObject({ status: 'ignored', provider_status: 'REFUND_FAILED' })
    // The payment is still a paid one: it shows as refundable, and still grounds nothing.
    provider.asaas.refuseRefund = null
    const retried = await run({ refund: ['pay_old_2'], apply: true })
    expect(paymentOf(refused, 'pay_old_2').refunded).toBe(false)
    expect(retried.actions[0]).toMatchObject({ result: 'done', coveredBy: 'pay_new_1' })
    expect(world.attempt('asaas', manualRefundKey('pay_old_2'))).toMatchObject({ provider_status: 'REFUNDED', error: null })
  })

  it('a refund whose answer was lost is read at Asaas before anything is asked again', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    provider.asaas.refundAnswerLost = true
    const lost = await run({ refund: ['pay_old_2'], apply: true })
    // The read after it still reached Asaas, which had refunded the payment.
    expect(lost.actions[0]).toMatchObject({ result: 'done', error: 'asaas-refund-unanswered', after: { refunded: true } })
    // Had that read failed too, the row would wait as REQUESTED: the next run closes it without a second refund.
    world.attempt('asaas', manualRefundKey('pay_old_2'))!.provider_status = 'REQUESTED'
    const next = await run({ refund: ['pay_old_2'], apply: true })
    expect(next.actions).toEqual([{ kind: 'refund', id: 'pay_old_2', result: 'already', amount: 10, coveredBy: 'pay_new_1', error: undefined }])
    expect(world.attempt('asaas', manualRefundKey('pay_old_2'))).toMatchObject({ provider_status: 'REFUNDED' })
    expect(provider.changes()).toEqual(['POST /v3/payments/pay_old_2/refund'])
  })

  it('an answer that does not say whether Asaas took the refund leaves it waiting, and the next run asks again', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    provider.asaas.refuseRefund = { status: 503, body: {} }
    const unclear = await run({ refund: ['pay_old_2', 'pay_new_1'], apply: true })
    expect(unclear.actions[0]).toMatchObject({ result: 'unconfirmed', after: { status: 'CONFIRMED', refunded: false } })
    // While it waits, its pair cannot go back either.
    expect(unclear.actions[1]).toMatchObject({ result: 'refused', blockers: ['covers-a-refunded-payment'] })
    expect(world.attempt('asaas', manualRefundKey('pay_old_2'))).toMatchObject({ provider_status: 'REQUESTED' })
    expect(paymentOf(await run(), 'pay_old_2')).toMatchObject({ refundable: false, blockers: ['refund-already-requested'] })
    provider.asaas.refuseRefund = null
    expect((await run({ refund: ['pay_old_2'], apply: true })).actions[0]).toMatchObject({ result: 'done', coveredBy: 'pay_new_1' })
    expect(provider.changes()).toEqual(['POST /v3/payments/pay_old_2/refund', 'POST /v3/payments/pay_old_2/refund'])
  })

  it('two calls at the same moment cannot refund both halves of a pair, nor lean on the same paid month', async () => {
    for (const rival of [
      // Another call is refunding the other half, resting on this one.
      { attempt_key: manualRefundKey('pay_new_1'), context: { payment: 'pay_new_1', covered_by: 'pay_old_2' } },
      // Another call is refunding a third payment, resting on the same paid month.
      { attempt_key: manualRefundKey('pay_pix'), context: { payment: 'pay_pix', covered_by: 'pay_new_1' } },
    ]) {
      const { world, provider, run } = twoCardSubscriptions()
      world.meanwhile.run = () => world.tables.billing_attempts.push({
        provider: 'asaas', user_id: USER, status: 'ignored', provider_status: 'REQUESTED', event_type: 'MANUAL_REFUND', ...rival,
      })
      const report = await run({ refund: ['pay_old_2'], apply: true })
      expect(report.actions).toEqual([{
        kind: 'refund', id: 'pay_old_2', result: 'refused', amount: 10, coveredBy: 'pay_new_1',
        blockers: ['another-refund-of-the-pair-in-progress'], error: undefined,
      }])
      expect(provider.changes()).toEqual([])
      // Its own row says nothing was refunded, so the payment can be asked again.
      expect(world.attempt('asaas', manualRefundKey('pay_old_2'))).toMatchObject({ provider_status: 'REFUND_FAILED', error: 'another-refund-of-the-pair-in-progress' })
    }
  })

  it('asks nothing of the provider when its own row cannot be written first', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    world.failing.upsert = true
    const report = await run({ refund: ['pay_old_2'], apply: true })
    expect(report.actions[0]).toMatchObject({ result: 'failed', error: 'audit-write-failed:XX000' })
    expect(provider.changes()).toEqual([])
  })
})

describe('double charge: removing the subscription that charges twice', () => {
  it('removes the one the profile does not point at, reads it back and leaves its rows', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    const before = { ...world.profile() }
    const report = await run({ removeSubscription: ['sub_old'], apply: true })
    expect(report.actions).toEqual([{ kind: 'remove-subscription', id: 'sub_old', result: 'done', after: { value: 10, nextDueDate: '2026-11-27', status: 'DELETED', pendingPayments: 0 } }])
    expect(provider.changes()).toEqual(['DELETE /v3/subscriptions/sub_old'])
    // The charge of 27/11 went with it; the paid ones stay.
    expect(provider.asaas.payments.has('pay_old_next')).toBe(false)
    expect(provider.asaas.payments.get('pay_old_4')).toMatchObject({ status: 'CONFIRMED' })
    expect(world.attempt('asaas', manualSubRemovedKey('sub_old'))).toMatchObject({
      user_id: USER, status: 'ignored', provider_status: 'DELETED', event_type: 'MANUAL_SUB_REMOVED', plan: 'card',
      context: { subscription: 'sub_old', reason: 'double-charge', kept: 'sub_new' },
    })
    // The same row billing writes when a new card subscription takes the place of an old one.
    expect(world.attempt('asaas', 'subscription:sub_old:replaced')).toMatchObject({ status: 'canceled', provider_status: 'DELETED', event_type: 'CARD_REPLACED' })
    expect(world.profile()).toEqual(before)
    // Asked again, there is nothing left to remove.
    expect((await run({ removeSubscription: ['sub_old'], apply: true })).actions).toMatchObject([{ id: 'sub_old', result: 'already' }])
    expect(provider.changes()).toHaveLength(1)
  })

  it('removes it also when a later subscription took the decision the kept one had made', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    world.tables.billing_attempts.push({
      provider: 'asaas', attempt_key: 'subscription:sub_old:replaced', user_id: USER, status: 'ignored', provider_status: 'RAIL_STEP_CLOSED', event_type: 'CARD_REPLACED',
      context: { removed: 'sub_old', replacedBy: 'mandate_later', plan: 'pix-recurring', decidedBefore: ['sub_new'] },
    })
    const report = await run({ removeSubscription: ['sub_old'], apply: true })
    expect(report.actions).toMatchObject([{ id: 'sub_old', result: 'done' }])
    expect(provider.changes()).toEqual(['DELETE /v3/subscriptions/sub_old'])
  })

  it('never removes the subscription of the profile, nor one of another account', async () => {
    const { world, provider, run } = twoCardSubscriptions()
    provider.asaas.subscriptions.set('sub_stranger', { id: 'sub_stranger', status: 'ACTIVE', value: 10 })
    const report = await run({ removeSubscription: ['sub_new', 'sub_stranger'], apply: true })
    expect(report.actions).toEqual([
      { kind: 'remove-subscription', id: 'sub_new', result: 'refused', blockers: ['subscription-of-the-profile'] },
      { kind: 'remove-subscription', id: 'sub_stranger', result: 'refused', blockers: ['not-of-this-account'] },
    ])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })
})

/**
 * Account f696c904 of production: a Pix Automático mandate (R$10 a month) kept charging after the
 * lifetime Membro purchase of 05/10 (R$90). The one-off charge has no customer at Woovi: who paid it
 * is the payer of the Pix. The payer of the mandate is the customer it was authorized for.
 */
function mandateAfterLifetime(change: { lifetimePayer?: Row; installmentPayer?: Row | null } = {}) {
  const installments: [string, string][] = [['inst_1', '2026-09-15'], ['inst_2', '2026-10-15'], ['inst_3', '2026-11-15']]
  const world = database({
    profile: { paid_until: '2999-12-31T00:00:00+00:00', woovi_subscription_id: 'mandate_1', woovi_canceled: false },
    attempts: [
      ...installments.map(([id]) => ({
        provider: 'woovi', attempt_key: `payment:${id}`, user_id: USER, payment_id: id, subscription_id: 'mandate_1', checkout_id: `${USER}:mandate`,
        plan: 'pix-recurring', status: 'approved', amount: 10,
      })),
      { provider: 'woovi', attempt_key: 'payment:charge_life', user_id: USER, payment_id: 'charge_life', checkout_id: `${USER}:life`, plan: 'lifetime-member', status: 'approved', amount: 90 },
    ],
    payments: [
      ...installments.map(([id, day]) => ({
        provider: 'woovi', user_id: USER, payment_id: id, subscription_id: 'mandate_1', checkout_id: `${USER}:mandate`, plan: 'pix-recurring', amount: 10, paid_at: `${day}T14:26:00+00:00`,
      })),
      { provider: 'woovi', user_id: USER, payment_id: 'charge_life', subscription_id: null, checkout_id: `${USER}:life`, plan: 'lifetime-member', amount: 90, paid_at: '2026-10-05T14:26:00+00:00' },
    ],
  })
  const provider = providers()
  provider.woovi.subscriptions.set('mandate_1', {
    subscription: { globalID: 'mandate_1', status: 'ACTIVE', value: 1000, customer: { name: 'Maria de Souza', email: EMAIL, taxID: { taxID: '12345678909', type: 'BR:CPF' } } },
    installments: installments.map(([id, day], index) => ({
      globalID: id, status: 'COMPLETED', value: 1000, installmentNumber: index + 1, dateGenerateCharge: `${day}T14:26:00.000Z`,
      cobr: { status: 'COMPLETED', endToEndId: `E2E${id}`, value: 1000 },
    })),
  })
  provider.woovi.charges.set(`${USER}:life`, { status: 'COMPLETED', value: 9000, correlationID: `${USER}:life`, transactionID: 'tx_life', paidAt: '2026-10-05T14:26:00.000Z' })
  provider.woovi.transactions.set('tx_life', { payer: { name: 'Maria de Souza', taxID: { taxID: '12345678909', type: 'BR:CPF' } }, ...change.lifetimePayer })
  // Each installment is a Pix of its own, from the bank account of whoever paid it.
  if (change.installmentPayer !== null) {
    for (const [id] of installments) {
      provider.woovi.transactions.set(`E2E${id}`, { payer: change.installmentPayer ?? { name: 'MARIA DE SOUZA', taxID: { taxID: '12345678909', type: 'BR:CPF' } } })
    }
  }
  const run = (request: { refund?: string[]; removeSubscription?: string[]; apply?: boolean } = {}) =>
    doubleCharge(world.db, provider.deps, { userId: USER, accountEmail: EMAIL, ...request })
  return { world, provider, run }
}

describe('double charge: a Pix Automático mandate that kept charging after a lifetime purchase', () => {
  it('reads the customer of the mandate and the payer of the lifetime Pix, and which installments came after it', async () => {
    const { world, provider, run } = mandateAfterLifetime()
    const report = await withPayerKey(PAYER_KEY, run)
    const [before, after, lifetime] = [paymentOf(report, 'inst_1'), paymentOf(report, 'inst_2'), paymentOf(report, 'charge_life')]
    expect(after.payer).toMatchObject({ source: 'woovi-mandate-customer', emailIsAccount: true })
    expect(lifetime.payer).toMatchObject({ source: 'woovi-transaction-payer', card: null })
    expect(after.payer.cpf).toBe(lifetime.payer.cpf)
    expect(after).toMatchObject({ method: 'pix', amount: 10, paid: true, refundable: true, coveredBy: 'charge_life', overlaps: [{ paymentId: 'charge_life', samePayer: true }] })
    // The installment of 15/09 was paid before the lifetime purchase: its month was not paid twice.
    expect(before).toMatchObject({ overlaps: [], refundable: false, blockers: ['no-overlapping-payment'] })
    // The lifetime purchase itself is never the half that goes back.
    expect(lifetime).toMatchObject({ lifetime: true, amount: 90, refundable: false })
    expect(lifetime.blockers).toContain('lifetime-purchase')
    expect(report.subscriptions).toMatchObject([{ provider: 'woovi', subscriptionId: 'mandate_1', isProfile: true, removable: true, state: { status: 'ACTIVE' } }])
    expectNoPersonalData(withoutPayerDigests(report, fixtureDigests(PAYER_KEY, false)))
    expect(world.writes).toEqual([])
    expect(provider.changes()).toEqual([])
  })

  it('refuses when the lifetime Pix came from another CPF', async () => {
    const { provider, run } = mandateAfterLifetime({ lifetimePayer: { payer: { name: 'Outra Pessoa', taxID: { taxID: '98765432100', type: 'BR:CPF' } } } })
    const report = await run({ refund: ['inst_2'], apply: true })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'inst_2', result: 'refused', blockers: ['payer-not-the-same'] }])
    expect(provider.changes()).toEqual([])
  })

  it.each([
    ['an installment paid from the bank account of another CPF', { installmentPayer: { name: 'Outra Pessoa', taxID: { taxID: '98765432100', type: 'BR:CPF' } } }, ['pix-came-from-another-cpf']],
    ['an installment whose bank account Woovi does not tell', { installmentPayer: null }, ['pix-bank-not-read']],
  ])('same CPF, %s: needs-decision, and nothing moves', async (_name, change, blockers) => {
    const { world, provider, run } = mandateAfterLifetime(change)
    const report = await run({ refund: ['inst_2'], apply: true })
    expect(paymentOf(report, 'inst_2')).toMatchObject({ verdict: 'needs-decision', refundable: false, blockers, overlaps: [{ paymentId: 'charge_life', samePayer: true }] })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'inst_2', result: 'needs-decision', blockers, amount: 10, coveredBy: 'charge_life' }])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('needs a decision when the lifetime Pix came from the bank account of another CPF than its payer', async () => {
    const { provider, run } = mandateAfterLifetime({ lifetimePayer: { payer: { name: 'Outra Pessoa', taxID: { taxID: '98765432100', type: 'BR:CPF' } } } })
    // The charge names the payer's CPF; the money came from somebody else's account.
    provider.woovi.charges.get(`${USER}:life`)!.payer = { name: 'Maria de Souza', taxID: { taxID: '12345678909', type: 'BR:CPF' } }
    const report = await run({ refund: ['inst_2'], apply: true })
    expect(paymentOf(report, 'charge_life').payer).toMatchObject({ source: 'woovi-charge-payer', bank: { sameCpf: false } })
    expect(report.actions).toEqual([{ kind: 'refund', id: 'inst_2', result: 'needs-decision', blockers: ['cover-pix-came-from-another-cpf'], amount: 10, coveredBy: 'charge_life' }])
    expect(provider.changes()).toEqual([])
  })

  it('sees an installment refunded in the Woovi panel as refunded, and never asks for it again', async () => {
    const { world, provider, run } = mandateAfterLifetime()
    // Somebody gave the installment of 15/10 back by hand: another id, the same Pix.
    provider.woovi.refunds.set('painel-1', { status: 'REFUNDED', value: 1000, correlationID: 'painel-1', refundId: 'r-painel', pix: 'E2Einst_2' })
    const report = await run({ refund: ['inst_2', 'inst_3'], apply: true })
    expect(paymentOf(report, 'inst_2')).toMatchObject({ refunded: true, verdict: 'refused', refundable: false, blockers: ['already-refunded'] })
    expect(report.actions.map((action) => [action.id, action.result])).toEqual([['inst_2', 'already'], ['inst_3', 'done']])
    // Only the other installment was asked for, and no row says this tool refunded the first.
    expect(provider.bodies.map((sent) => sent.body.transactionEndToEndId)).toEqual(['E2Einst_3'])
    expect(world.attempt('woovi', manualRefundKey('inst_2'))).toBeUndefined()
    // A refund the bank did not carry out gave nothing back.
    provider.woovi.refunds.get('painel-1')!.status = 'NOT_ACCOMPLISHED'
    expect(paymentOf(await run(), 'inst_2')).toMatchObject({ refunded: false, verdict: 'refundable' })
  })

  it('sees a one-off Pix refunded in the Woovi panel as refunded', async () => {
    const { world, provider, run } = mandateAfterLifetime()
    // A one-off month by Pix, paid after the lifetime purchase.
    world.tables.billing_payments.push({ provider: 'woovi', user_id: USER, payment_id: 'charge_month', subscription_id: null, checkout_id: `${USER}:month`, plan: 'pix', amount: 12, paid_at: '2026-10-20T14:26:00+00:00' })
    provider.woovi.charges.set(`${USER}:month`, { status: 'COMPLETED', value: 1200, correlationID: `${USER}:month`, transactionID: 'tx_month', paidAt: '2026-10-20T14:26:00.000Z' })
    provider.woovi.transactions.set('tx_month', { payer: { name: 'Maria de Souza', taxID: { taxID: '12345678909', type: 'BR:CPF' } } })
    expect(paymentOf(await run(), 'charge_month')).toMatchObject({ verdict: 'refundable', refundable: true })
    provider.woovi.refunds.set('painel-2', { status: 'CONFIRMED', value: 1200, correlationID: 'painel-2', charge: `${USER}:month` })
    const report = await run({ refund: ['charge_month'], apply: true })
    expect(paymentOf(report, 'charge_month')).toMatchObject({ refunded: true, verdict: 'refused', blockers: ['already-refunded'] })
    expect(report.actions).toMatchObject([{ id: 'charge_month', result: 'already' }])
    expect(provider.changes()).toEqual([])
    // A refund Woovi rejected gave nothing back.
    provider.woovi.refunds.get('painel-2')!.status = 'REJECTED'
    expect(paymentOf(await run(), 'charge_month')).toMatchObject({ refunded: false, verdict: 'refundable' })
    // The Pix itself says it went back, whatever the list holds.
    provider.woovi.transactions.get('tx_month')!.type = 'REFUNDED'
    expect(paymentOf(await run(), 'charge_month')).toMatchObject({ refunded: true, verdict: 'refused', blockers: ['already-refunded'] })
  })

  // Woovi's schema holds the state of a transaction in `type` and its kind in `status`; its own
  // example answers the kind in `type`. The state is read from whichever field carries one.
  describe.each([
    ['the state in `type`', (state: string) => ({ type: state, status: 'PAYMENT' })],
    ['the state in `status`', (state: string) => ({ type: 'PAYMENT', status: state })],
  ])('a Woovi API with no list of the refunds of a Pix transaction, %s', (_name, told) => {
    const without = () => {
      const test = mandateAfterLifetime()
      test.provider.woovi.transactionRefundList = 404
      const state = (id: string, value: string) => Object.assign(test.provider.woovi.transactions.get(`E2E${id}`)!, told(value))
      return { ...test, state }
    }

    it.each(['REFUNDED', 'PARTIAL_REFUND'])('sees an installment the transaction says is %s as refunded, and asks only for the other', async (given) => {
      const { world, provider, run, state } = without()
      state('inst_2', given)
      state('inst_3', 'CONFIRMED')
      const report = await run({ refund: ['inst_2', 'inst_3'], apply: true })
      expect(paymentOf(report, 'inst_2')).toMatchObject({ refunded: true, verdict: 'refused', refundable: false, blockers: ['already-refunded'] })
      expect(paymentOf(report, 'inst_3')).toMatchObject({ refunded: false, readError: undefined, verdict: 'refundable' })
      expect(report.actions.map((action) => [action.id, action.result, action.coveredBy])).toEqual([['inst_2', 'already', undefined], ['inst_3', 'done', 'charge_life']])
      expect(provider.changes()).toEqual(['POST /api/v1/refund'])
      expect(provider.bodies.map((sent) => sent.body.transactionEndToEndId)).toEqual(['E2Einst_3'])
      expect(world.attempt('woovi', manualRefundKey('inst_2'))).toBeUndefined()
      expect(world.attempt('woovi', manualRefundKey('inst_3'))).toMatchObject({ provider_status: 'IN_PROCESSING', context: { covered_by: 'charge_life' } })
    })

    it('reads a confirmed installment as paid and not refunded: the refund goes through', async () => {
      const { provider, run, state } = without()
      state('inst_2', 'CONFIRMED')
      expect(paymentOf(await run(), 'inst_2')).toMatchObject({ paid: true, refunded: false, readError: undefined, verdict: 'refundable', coveredBy: 'charge_life' })
      // The list was asked for and Woovi has none: the transaction is what answered.
      expect(provider.calls).toContain('GET /api/v1/transaction/E2Einst_2/refund')
      expect(provider.changes()).toEqual([])
    })

    it.each(['IN_PROCESSING', 'CREATED', 'REJECTED', 'PAYMENT', ''])('refunds nothing when the transaction tells no more than "%s"', async (given) => {
      const { world, provider, run, state } = without()
      state('inst_2', given)
      const report = await run({ refund: ['inst_2'], apply: true })
      expect(paymentOf(report, 'inst_2')).toMatchObject({ refunded: false, verdict: 'refused', readError: 'woovi-refunds-not-read' })
      // The lifetime Pix is a charge, whose refunds Woovi lists: it is read, and grounds nothing here.
      expect(report.actions).toEqual([{ kind: 'refund', id: 'inst_2', result: 'refused', blockers: ['provider-read-failed:woovi-refunds-not-read'] }])
      expect(provider.changes()).toEqual([])
      expect(world.writes).toEqual([])
    })
  })

  it.each([400, 403, 404, 405])('takes HTTP %d of the list of a Pix transaction for "no list", and reads the transaction instead', async (status) => {
    const { provider, run } = mandateAfterLifetime()
    provider.woovi.transactionRefundList = status
    // No state in the transaction either: nothing says the Pix was not given back.
    expect(paymentOf(await run(), 'inst_2')).toMatchObject({ verdict: 'refused', readError: 'woovi-refunds-not-read' })
    provider.woovi.transactions.get('E2Einst_2')!.status = 'CONFIRMED'
    expect(paymentOf(await run(), 'inst_2')).toMatchObject({ verdict: 'refundable', readError: undefined })
  })

  it.each([429, 500, 503])('does not take HTTP %d of that list for an answer: the installment is not read, whatever the transaction says', async (status) => {
    const { world, provider, run } = mandateAfterLifetime()
    provider.woovi.transactionRefundList = status
    provider.woovi.transactions.get('E2Einst_2')!.status = 'CONFIRMED'
    const report = await run({ refund: ['inst_2'], apply: true })
    expect(paymentOf(report, 'inst_2')).toMatchObject({ paid: false, verdict: 'refused', readError: `woovi-api-error (HTTP ${status}): Not Found` })
    expect(report.actions).toMatchObject([{ id: 'inst_2', result: 'refused' }])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('a refund in the list counts even when the transaction still says confirmed', async () => {
    const { provider, run } = mandateAfterLifetime()
    provider.woovi.transactions.get('E2Einst_2')!.status = 'CONFIRMED'
    provider.woovi.refunds.set('painel-3', { status: 'IN_PROCESSING', value: 1000, correlationID: 'painel-3', refundId: 'r-painel-3', pix: 'E2Einst_2' })
    const report = await run({ refund: ['inst_2'], apply: true })
    expect(report.actions).toMatchObject([{ id: 'inst_2', result: 'already' }])
    expect(provider.changes()).toEqual([])
  })

  it('refunds nothing while the refunds of a paid Pix cannot be listed and its transaction tells no state', async () => {
    const { world, provider, run } = mandateAfterLifetime()
    provider.woovi.refundListDown = true
    const report = await run({ refund: ['inst_2'], apply: true })
    expect(paymentOf(report, 'inst_2')).toMatchObject({ verdict: 'refused', readError: 'woovi-refunds-not-read' })
    // Nor does a payment whose refunds were not listed ground a refund: it may have gone back already.
    expect(report.actions).toEqual([{ kind: 'refund', id: 'inst_2', result: 'refused', blockers: ['provider-read-failed:woovi-refunds-not-read', 'no-overlapping-payment'] }])
    expect(provider.changes()).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('cancels the mandate and refunds the installments paid after the lifetime purchase, one lifetime payment grounding both', async () => {
    const { world, provider, run } = mandateAfterLifetime()
    const report = await run({ refund: ['inst_2', 'inst_3'], removeSubscription: ['mandate_1'], apply: true })
    expect(report.actions.map((action) => [action.kind, action.id, action.result, action.coveredBy])).toEqual([
      ['remove-subscription', 'mandate_1', 'done', undefined],
      ['refund', 'inst_2', 'done', 'charge_life'],
      ['refund', 'inst_3', 'done', 'charge_life'],
    ])
    expect(provider.changes()).toEqual(['PUT /api/v1/subscriptions/mandate_1/cancel', 'POST /api/v1/refund', 'POST /api/v1/refund'])
    // The refund names the Pix it returns, the whole amount in centavos, and an id of its own:
    // asked twice, Woovi sees the same refund.
    const refunds = provider.bodies.filter((sent) => sent.call === 'POST /api/v1/refund').map((sent) => sent.body)
    expect(refunds).toEqual([
      { correlationID: expect.stringMatching(/^refund-[0-9a-f]{32}$/), value: 1000, comment: 'Cobrança em dobro (38-0)', transactionEndToEndId: 'E2Einst_2' },
      { correlationID: expect.stringMatching(/^refund-[0-9a-f]{32}$/), value: 1000, comment: 'Cobrança em dobro (38-0)', transactionEndToEndId: 'E2Einst_3' },
    ])
    expect(refunds[0].correlationID).not.toBe(refunds[1].correlationID)
    expect(report.actions[1].after).toEqual({ status: 'IN_PROCESSING', refunded: true, value: 1000 })
    expect(world.attempt('woovi', manualRefundKey('inst_2'))).toMatchObject({
      status: 'ignored', provider_status: 'IN_PROCESSING', event_type: 'MANUAL_REFUND', amount: 10, plan: 'pix-recurring',
      context: { payment: 'inst_2', covered_by: 'charge_life', covered_by_provider: 'woovi' },
    })
    expect(world.attempt('woovi', manualSubRemovedKey('mandate_1'))).toMatchObject({ status: 'ignored', provider_status: 'CANCELED', event_type: 'MANUAL_SUB_REMOVED' })
    // The lifetime access is what it was; only the mandate is marked as ended.
    expect(world.profile()).toMatchObject({ paid: true, paid_until: '2999-12-31T00:00:00+00:00', woovi_canceled: true })
    expect(report.access.unchanged).toBe(true)
    // A second run finds both refunded and the mandate ended.
    const again = await run({ refund: ['inst_2', 'inst_3'], removeSubscription: ['mandate_1'], apply: true })
    expect(again.actions.map((action) => action.result)).toEqual(['already', 'already', 'already'])
    expect(provider.changes()).toHaveLength(3)
  })

  it('does not cancel a mandate of an account with no lifetime purchase', async () => {
    const { world, provider, run } = mandateAfterLifetime()
    world.tables.billing_payments.pop()
    const report = await run({ removeSubscription: ['mandate_1'], apply: true })
    expect(report.actions).toEqual([{ kind: 'remove-subscription', id: 'mandate_1', result: 'refused', blockers: ['no-lifetime-purchase'] }])
    expect(provider.changes()).toEqual([])
  })

  it('a refund Woovi refuses is a failure in sight, with no row saying it was refunded', async () => {
    const { world, provider, run } = mandateAfterLifetime()
    provider.woovi.refuseRefund = true
    const report = await run({ refund: ['inst_2'], apply: true })
    expect(report.actions[0]).toMatchObject({ result: 'failed', error: 'woovi-api-error (HTTP 400): Saldo insuficiente', after: { refunded: false } })
    expect(world.attempt('woovi', manualRefundKey('inst_2'))).toMatchObject({ provider_status: 'REFUND_FAILED' })
  })
})

describe('asaas-admin-reconcile: doubleCharge', () => {
  function handler(world: ReturnType<typeof database>, getUserById = vi.fn(async () => ({ data: { user: { email: EMAIL } }, error: null }))) {
    const client = {
      from: world.from, rpc: world.rpc,
      auth: { admin: { listUsers: async () => ({ error: { message: 'not allowed' } }), getUserById } },
    }
    const call = loadEdgeFunction('asaas-admin-reconcile', {
      'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => client },
      '../_shared/asaasCanceledCharges.ts': asaasCanceledCharges,
      '../_shared/errorLabel.ts': errorLabel,
      '../_shared/billing.ts': billing,
      '../_shared/asaasPayments.ts': asaasPayments,
      '../_shared/doubleCharge.ts': doubleChargeModule,
      '../_shared/membershipRails.ts': membershipRails,
      '../_shared/railReplacementRetry.ts': railReplacementRetry,
      '../_shared/trialCheckoutRecovery.ts': trialCheckoutRecovery,
      '../_shared/trialRestart.ts': trialRestart,
      '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
      '../_shared/trialCheckoutReport.ts': trialCheckoutReport,
      '../_shared/webhookSecret.ts': webhookSecret,
    }, ENV)
    return {
      getUserById,
      post: (body: Row, token = 'service-test') => call(new Request('https://functions.example.invalid/asaas-admin-reconcile', {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
      })),
    }
  }

  it('is for the service role only', async () => {
    const { world, provider } = twoCardSubscriptions()
    vi.stubGlobal('fetch', provider.deps.fetchImpl)
    const response = await handler(world).post({ doubleCharge: { userId: USER, refund: ['pay_old_2'] }, apply: true }, 'a-player-jwt')
    vi.unstubAllGlobals()
    expect(response.status).toBe(403)
    expect(provider.calls).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('reads the account, and acts only with apply', async () => {
    const { world, provider } = twoCardSubscriptions()
    vi.stubGlobal('fetch', provider.deps.fetchImpl)
    const edge = handler(world)
    const read = await edge.post({ doubleCharge: { userId: USER, refund: ['pay_old_2'], removeSubscription: ['sub_old'] } })
    expect(read.status).toBe(200)
    const dry = await read.json() as DoubleChargeReport
    expect(dry.actions.map((action) => action.result)).toEqual(['would-run', 'would-run'])
    // The account's e-mail was read to compare with the payer's, and is not in the answer.
    expect(edge.getUserById).toHaveBeenCalledWith(USER)
    expect(paymentOf(dry, 'pay_old_2').payer.emailIsAccount).toBe(true)
    expect(JSON.stringify(dry)).not.toContain(EMAIL)
    expect(provider.changes()).toEqual([])
    const applied = await (await edge.post({ doubleCharge: { userId: USER, refund: ['pay_old_2'], removeSubscription: ['sub_old'] }, apply: true })).json() as DoubleChargeReport
    vi.unstubAllGlobals()
    expect(applied.actions.map((action) => action.result)).toEqual(['done', 'done'])
    expect(provider.changes()).toEqual(['DELETE /v3/subscriptions/sub_old', 'POST /v3/payments/pay_old_2/refund'])
  })

  it('answers an account it cannot name with an error, before any provider is asked', async () => {
    const { world, provider } = twoCardSubscriptions()
    vi.stubGlobal('fetch', provider.deps.fetchImpl)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const edge = handler(world)
    const responses = [
      await edge.post({ doubleCharge: { userId: 'not-an-account' }, apply: true }),
      await edge.post({ doubleCharge: { userId: OTHER }, apply: true }),
      await edge.post({ doubleCharge: { userId: USER, refund: 'pay_old_2' }, apply: true }),
    ]
    vi.unstubAllGlobals()
    error.mockRestore()
    expect(await Promise.all(responses.map(async (response) => [response.status, (await response.json() as Row).error]))).toEqual([
      [500, 'Error: invalid-double-charge-account'],
      [500, 'Error: double-charge-account-not-found'],
      [500, 'Error: invalid-double-charge-refund'],
    ])
    expect(provider.calls).toEqual([])
    expect(world.writes).toEqual([])
  })
})
