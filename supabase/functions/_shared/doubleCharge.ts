// Double charges: the same payer paid twice for the same account and the same period.
//
// Maintenance only (asaas-admin-reconcile, service role). One call reads one account: every payment
// billing knows for it (public.billing_payments), what the provider holds for each one, and who paid.
// The same call can refund a payment and remove a subscription, and only those it was asked to.
//
// Who paid is only at the provider. The Asaas hosted Checkout creates one customer per purchase, so
// two customer ids say nothing about the payer: the proof is the CPF/CNPJ of each customer, and the
// card (brand + last four digits) of each charge. Woovi: the customer of the Pix Automático mandate
// and the payer of the Pix. None of that leaves this module. A document, a name and the last four
// digits come out as a keyed digest (HMAC-SHA-256) whose key is drawn for the call and thrown away:
// two values of one answer can be compared, and no digest can be turned back into a CPF by trying
// every CPF, which a plain SHA-256 of eleven digits allows.
//
// A refund is refused unless all of this holds, read again in the call that refunds:
//   - the payment is paid at the provider, is not refunded (by this tool or by anyone else, in the
//     provider's panel too), and is not a gift. A paid Woovi Pix is read as not refunded only when
//     Woovi says so: its list of refunds answers, or its transaction is CONFIRMED;
//   - billing ties it to this account, no row of another account names it, and the reference the
//     provider keeps for it is this account;
//   - another paid payment of the account, on another subscription, covers the same period, and
//     bought at least as long a period: a month never grounds the refund of a year;
//   - both were paid by the same CPF/CNPJ;
//   - the same payer, proven by the money itself: a card payment goes back only when the other one
//     was paid with the same card, and every Pix of the two came from a bank account of that same
//     CPF/CNPJ. Anything less (another card, a Pix from another CPF, a card or a bank holder the
//     provider does not tell) is `needs-decision`: nothing is refunded, a person decides;
//   - billing knows the plan of both, so the period each one bought is known. A payment with no
//     plan, or with one that is not in the catalog, is never refunded and grounds no refund: it is
//     `needs-decision` too (`plan-unknown`, `cover-plan-unknown`);
//   - that other payment is not the ground of an earlier refund (a lifetime purchase may ground
//     several), and this payment is not the ground of one.
// So a pair of payments can lose one side, never both, and nothing is refunded on a guess.
//
// A refund and a removal do not touch access: nothing here writes profiles.paid or paid_until. The
// Asaas webhook then records the refund on the payment's own row (asaas-webhook).
import { asaasPaid, asaasPaymentAt, asaasText, type AsaasPayment } from './asaasPayments.ts'
import type { BillingDbClient } from './billing.ts'
import { BR_CHECKOUT_PLANS, brPlanFromKey, brVisiblePeriodMs, DAY_MS, type BrCheckoutPlan } from './brPlans.ts'
import {
  asaasErrorDetail,
  asaasSubscriptionState,
  outOfTime,
  providerTimeLeft,
  replaceCardSubscription,
  replaceRail,
  type RailDeps,
} from './membershipRails.ts'
import { wooviApiBaseUrl, WooviApiError, wooviApiRequest, wooviInstallments, wooviText } from './woovi.ts'
import { NOT_AN_ERROR, errorMessage } from './errorLabel.ts'

type Row = Record<string, unknown>
type Provider = 'asaas' | 'woovi'

export const MANUAL_REFUND_EVENT = 'MANUAL_REFUND'
export const MANUAL_SUB_REMOVED_EVENT = 'MANUAL_SUB_REMOVED'
/** What the refund says to the payer's bank and on the provider's record. */
const REFUND_REASON = 'Cobrança em dobro (38-0)'
/** `provider_status` of a refund row: asked and not confirmed yet, and refused by the provider. */
const REFUND_REQUESTED = 'REQUESTED'
const REFUND_FAILED = 'REFUND_FAILED'
const ASAAS_API = 'https://api.asaas.com/v3'
const ASAAS_REFUNDED = new Set(['REFUNDED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS'])
/** What a provider says of a subscription or mandate that no longer charges for good. */
const STOPPED = new Set(['DELETED', 'CANCELED', 'CANCELLED', 'REJECTED', 'EXPIRED'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
/** One call acts on a handful of payments: a longer list is a mistake, not a batch. */
const MAX_ACTIONS = 10

export function manualRefundKey(paymentId: string): string {
  return `manual:refund:${paymentId}`
}

export function manualSubRemovedKey(subscriptionId: string): string {
  return `manual:sub-removed:${subscriptionId}`
}

export interface DoubleChargePayer {
  /** Where the document was read, or null when the provider gave none. */
  source: string | null
  cpf: string | null
  name: string | null
  /** `BRAND:digest of the last four digits`, for a card charge. */
  card: string | null
  /** The e-mail the provider holds for the payer is the e-mail of the account. */
  emailIsAccount: boolean | null
  /** A Pix: the holder of the bank account it came from, against the payer above. */
  bank: { cpf: string | null; name: string | null; sameCpf: boolean | null; sameName: boolean | null } | null
}

export interface DoubleChargePayment {
  provider: Provider
  paymentId: string
  subscriptionId?: string
  checkoutId?: string
  customerId?: string
  plan?: string
  gift: boolean
  lifetime: boolean
  method: 'card' | 'pix' | null
  amount: number | null
  paidAt: string
  providerStatus?: string
  paid: boolean
  refunded: boolean
  readError?: string
  payer: DoubleChargePayer
  /** The paid payments of the account, on another subscription, whose period meets this one's. */
  overlaps: { paymentId: string; samePayer: boolean; sameCard: boolean | null; sameName: boolean | null }[]
  /** The payment a refund of this one rests on. */
  coveredBy?: string
  /** The row of a refund this tool already asked for. */
  manualRefund?: { status?: string; coveredBy?: string }
  /**
   * `refundable`: every condition holds. `needs-decision`: all of them but the proof that the same
   * payer paid with the same card or from a bank account of the same CPF/CNPJ, or the plan of one
   * of the two payments (`blockers` says which); the tool refunds none of these. `refused`:
   * anything else.
   */
  verdict: DoubleChargeVerdict
  refundable: boolean
  blockers: string[]
}

export type DoubleChargeVerdict = 'refundable' | 'needs-decision' | 'refused'

export interface DoubleChargeSubscription {
  provider: Provider
  subscriptionId: string
  plan?: string
  /** The one the profile points at: the site's own cancel and resume act on it. */
  isProfile: boolean
  state: Row
  removable: boolean
  blockers: string[]
}

export interface DoubleChargeAction {
  kind: 'refund' | 'remove-subscription'
  id: string
  /**
   * `would-run`: asked without `apply`. `refused`: the conditions do not hold, see `blockers`.
   * `needs-decision`: only the proof of the same card or the same bank holder, or the plan of one of
   * the two payments, is missing (`blockers`).
   */
  result: 'would-run' | 'refused' | 'needs-decision' | 'done' | 'already' | 'unconfirmed' | 'failed' | 'skipped' | 'closed' | 'waiting'
  blockers?: string[]
  error?: string
  amount?: number | null
  coveredBy?: string
  /** What the provider holds after the action, read again. */
  after?: Row
}

export interface DoubleChargeAccess {
  paid: unknown
  paidUntil: unknown
  patronUntil: unknown
}

export interface DoubleChargeReport {
  doubleCharge: true
  apply: boolean
  userId: string
  access: { before: DoubleChargeAccess; after: DoubleChargeAccess; unchanged: boolean }
  /** Provider ids of this account that a billing row of another account also names. */
  idsInAnotherAccount: number
  payments: DoubleChargePayment[]
  subscriptions: DoubleChargeSubscription[]
  actions: DoubleChargeAction[]
}

export interface DoubleChargeRequest {
  userId: string
  /** The e-mail of the account. Compared with what the provider holds, never returned. */
  accountEmail?: string
  refund?: string[]
  removeSubscription?: string[]
  apply?: boolean
}

interface Facts {
  status?: string
  paid: boolean
  refunded: boolean
  amount: number | null
  paidAt?: string
  method: 'card' | 'pix' | null
  /** The account the provider's own record names (Asaas `externalReference`). */
  owner?: string
  customerId?: string
  payer: DoubleChargePayer
  readError?: string
  /** Woovi: what a refund of this payment is addressed to. */
  woovi?: { correlationId?: string; endToEndId?: string; refundId: string }
}

interface Entry {
  provider: Provider
  paymentId: string
  subscriptionId?: string
  checkoutId?: string
  planKey?: string
  plan: BrCheckoutPlan | null
  amount: number | null
  paidAt: string
  gift: boolean
  facts: Facts
  manual?: { status?: string; coveredBy?: string }
}

interface Context {
  db: BillingDbClient
  deps: RailDeps
  userId: string
  accountEmail?: string
  digest: (kind: string, value: string | undefined) => Promise<string | null>
  customers: Map<string, Row | null>
}

function record(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function cents(value: unknown): number | null {
  const amount = Number(value)
  return value !== null && value !== undefined && Number.isFinite(amount) ? Math.round(amount * 100) : null
}

/** A CPF or CNPJ as its digits. A masked or incomplete one is no document at all. */
function taxDigits(value: unknown): string | undefined {
  const raw = asaasText(value)
  if (!raw || raw.includes('*')) return undefined
  const digits = raw.replace(/\D/g, '')
  return digits.length === 11 || digits.length === 14 ? digits : undefined
}

function personName(value: unknown): string | undefined {
  return asaasText(value)?.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim() || undefined
}

function sameEmail(left: unknown, right: unknown): boolean | null {
  const [a, b] = [asaasText(left)?.toLowerCase(), asaasText(right)?.toLowerCase()]
  return a && b ? a === b : null
}

const same = (left: string | null, right: string | null): boolean | null => left && right ? left === right : null

/** A digest keyed for this call only (see the top of the file). */
export async function callDigest(): Promise<Context['digest']> {
  const key = await crypto.subtle.importKey(
    'raw', crypto.getRandomValues(new Uint8Array(32)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  )
  return async (kind, value) => {
    if (!value) return null
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${kind}:${value}`)))
    return Array.from(mac.slice(0, 6), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
}

const NO_PAYER: DoubleChargePayer = { source: null, cpf: null, name: null, card: null, emailIsAccount: null, bank: null }

async function bankPayer(ctx: Context, holder: Row, payer: { cpf: string | null; name: string | null }): Promise<DoubleChargePayer['bank']> {
  const cpf = await ctx.digest('cpf', taxDigits(record(holder.taxID).taxID ?? holder.cpfCnpj))
  const name = await ctx.digest('name', personName(holder.name))
  return cpf || name ? { cpf, name, sameCpf: same(cpf, payer.cpf), sameName: same(name, payer.name) } : null
}

// ---------------------------------------------------------------------------------------------
// Asaas
// ---------------------------------------------------------------------------------------------

/** A read at Asaas. `null`: Asaas does not have it. */
export async function asaasGet(ctx: Pick<Context, 'deps'>, path: string): Promise<Row | null> {
  if (!ctx.deps.asaasApiKey) throw new Error('asaas-not-configured')
  if (outOfTime(ctx.deps)) throw new Error('not-read-out-of-time')
  const signal = AbortSignal.timeout(providerTimeLeft(ctx.deps))
  const response = await (ctx.deps.fetchImpl ?? fetch)(`${ASAAS_API}${path}`, {
    headers: { access_token: ctx.deps.asaasApiKey },
    signal,
  })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`asaas-read-http-${response.status}`)
  return record(await response.json().catch((error) => {
    // A timeout while streaming the body is still a provider timeout.
    signal.throwIfAborted()
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw error
    return {}
  }))
}

function asaasRefunded(payment: AsaasPayment): boolean {
  const refunds = Array.isArray(payment.refunds) ? payment.refunds.map(record) : []
  return ASAAS_REFUNDED.has(String(payment.status)) || refunds.some((refund) => String(refund.status) !== 'CANCELLED')
}

function asaasStatus(payment: AsaasPayment): string | undefined {
  return payment.deleted === true ? 'DELETED' : asaasText(payment.status)
}

async function readAsaasPayment(ctx: Context, paymentId: string): Promise<Facts> {
  const payment = await asaasGet(ctx, `/payments/${encodeURIComponent(paymentId)}`)
  if (!payment) return { paid: false, refunded: false, amount: null, method: null, payer: NO_PAYER, readError: 'asaas-payment-not-found' }
  const customerId = asaasText(payment.customer)
  if (customerId && !ctx.customers.has(customerId)) {
    ctx.customers.set(customerId, await asaasGet(ctx, `/customers/${encodeURIComponent(customerId)}`))
  }
  const customer = record(customerId ? ctx.customers.get(customerId) : null)
  const card = record(payment.creditCard)
  const lastFour = asaasText(card.creditCardNumber)?.replace(/\D/g, '').slice(-4)
  const brand = asaasText(card.creditCardBrand)
  const payer: DoubleChargePayer = {
    source: taxDigits(customer.cpfCnpj) ? 'asaas-customer' : null,
    cpf: await ctx.digest('cpf', taxDigits(customer.cpfCnpj)),
    name: await ctx.digest('name', personName(customer.name)),
    card: lastFour?.length === 4 ? `${brand ?? 'UNKNOWN'}:${await ctx.digest('card', `${brand ?? ''}:${lastFour}`)}` : null,
    emailIsAccount: sameEmail(customer.email, ctx.accountEmail),
    bank: null,
  }
  const pixTransaction = asaasText(payment.pixTransaction)
  if (pixTransaction) {
    // Who the Pix came from. Without it the payer is still the CPF given at the checkout.
    try {
      const transaction = record(await asaasGet(ctx, `/pix/transactions/${encodeURIComponent(pixTransaction)}`))
      const qrPayer = record(record(transaction.qrCode).payer)
      const holder = taxDigits(qrPayer.cpfCnpj) || asaasText(qrPayer.name) ? qrPayer : record(transaction.externalAccount)
      payer.bank = await bankPayer(ctx, holder, payer)
    } catch (error) {
      console.warn('[double-charge] pix payer not read', errorMessage(error))
    }
  }
  const amount = cents(payment.value)
  return {
    status: asaasStatus(payment),
    paid: asaasPaid(payment),
    refunded: asaasRefunded(payment),
    amount: amount === null ? null : amount / 100,
    paidAt: asaasPaymentAt(payment),
    method: payment.billingType === 'PIX' ? 'pix' : payment.billingType === 'CREDIT_CARD' ? 'card' : null,
    owner: asaasText(payment.externalReference),
    customerId,
    payer,
  }
}

/**
 * What a refund request came to. `unanswered`: the provider gave no answer, or one that does not
 * say whether it took the request (a timeout, a 5xx), so only a later read can tell.
 */
interface RefundOutcome {
  error?: string
  unanswered?: boolean
  after: Row
}

async function refundAsaasPayment(ctx: Context, entry: Entry): Promise<RefundOutcome> {
  if (!ctx.deps.asaasApiKey) throw new Error('asaas-not-configured')
  let error: string | undefined
  let unanswered = false
  try {
    const response = await (ctx.deps.fetchImpl ?? fetch)(`${ASAAS_API}/payments/${encodeURIComponent(entry.paymentId)}/refund`, {
      method: 'POST',
      headers: { access_token: ctx.deps.asaasApiKey, 'Content-Type': 'application/json' },
      // The whole payment, said in full: a call without a value also refunds it all.
      body: JSON.stringify({ value: entry.facts.amount, description: REFUND_REASON }),
      signal: AbortSignal.timeout(providerTimeLeft(ctx.deps)),
    })
    if (!response.ok) {
      error = [`asaas-refund-http-${response.status}`, await asaasErrorDetail(response)].filter(Boolean).join(' | ')
      unanswered = response.status >= 500
    }
  } catch {
    error = 'asaas-refund-unanswered'
    unanswered = true
  }
  // The answer alone is not trusted: the payment is read again.
  const payment = record(await asaasGet(ctx, `/payments/${encodeURIComponent(entry.paymentId)}`))
  const refunds = (Array.isArray(payment.refunds) ? payment.refunds.map(record) : [])
    .map((refund) => ({ status: asaasText(refund.status), value: refund.value, dateCreated: asaasText(refund.dateCreated) }))
  return { error, unanswered, after: { status: asaasStatus(payment), refunded: asaasRefunded(payment), refunds } }
}

// ---------------------------------------------------------------------------------------------
// Woovi
// ---------------------------------------------------------------------------------------------

function wooviAccess(ctx: Context): { apiUrl: string; appId: string } {
  const apiUrl = wooviApiBaseUrl(ctx.deps.wooviApiUrl)
  const appId = wooviText(ctx.deps.wooviAppId)
  if (!apiUrl || !appId) throw new Error('woovi-not-configured')
  return { apiUrl, appId }
}

async function wooviCall(ctx: Context, path: string, init: RequestInit = {}): Promise<Row> {
  if (outOfTime(ctx.deps)) throw new Error('not-read-out-of-time')
  const { apiUrl, appId } = wooviAccess(ctx)
  return await wooviApiRequest(apiUrl, appId, path, init, ctx.deps.fetchImpl ?? fetch, providerTimeLeft(ctx.deps))
}

/** A read that may find nothing: Woovi answers an id it does not have with HTTP 400 or 404. */
async function wooviFind(ctx: Context, path: string): Promise<Row | null> {
  try {
    return await wooviCall(ctx, path)
  } catch (error) {
    if (error instanceof WooviApiError && (error.status === 400 || error.status === 404)) return null
    throw error
  }
}

/** The id a refund of a payment carries at Woovi: the same payment always asks with the same id. */
async function wooviRefundId(paymentId: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`38-0:double-charge:${paymentId}`)))
  return `refund-${Array.from(hash.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

function wooviRefundOf(payload: Row | null): Row | null {
  const refund = record(payload?.pixTransactionRefund ?? payload?.refund)
  return wooviText(refund.status) || wooviText(refund.refundId) || wooviText(refund.correlationID) ? refund : null
}

/** Woovi holds every amount in centavos. */
function wooviAmount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value / 100 : null
}

const wooviRefundLives = (refund: Row | null): boolean =>
  !!refund && !['REJECTED', 'NOT_ACCOMPLISHED'].includes(String(refund.status).toUpperCase())

async function wooviPayerOf(ctx: Context, source: string, person: Row): Promise<DoubleChargePayer> {
  const document = taxDigits(record(person.taxID).taxID ?? person.taxID)
  return {
    source: document ? source : null,
    cpf: await ctx.digest('cpf', document),
    name: await ctx.digest('name', personName(person.name)),
    card: null,
    emailIsAccount: sameEmail(person.email, ctx.accountEmail),
    bank: null,
  }
}

/** Woovi has no such list, or none for this id or this key: an answer, and not a list. */
const WOOVI_NO_LIST = new Set([400, 403, 404, 405])

/**
 * Every refund Woovi holds for one Pix, whoever asked for it: this tool, someone in the panel,
 * another integration. `null`: Woovi answered no list, so the list says nothing of the Pix. The
 * list of a charge is in every published version of the API; the list of a Pix transaction is in
 * the one the API itself serves (/api/openapi.json) and not in the older one of the docs site. A
 * failure to answer (5xx, a timeout, too many requests) is not an answer: it stops the read.
 */
async function wooviRefundsListed(ctx: Context, path: string): Promise<Row[] | null> {
  try {
    const listed = await wooviCall(ctx, path)
    return Array.isArray(listed.refunds) ? listed.refunds.map(record) : null
  } catch (error) {
    if (!(error instanceof WooviApiError) || !WOOVI_NO_LIST.has(error.status)) throw error
    console.warn('[double-charge] woovi refunds not listed', error.diagnostic)
    return null
  }
}

/**
 * What the Pix transaction itself tells of a refund: `true` given back (whole or in part), `false`
 * confirmed and not given back, `null` nothing (not read, or no state in the answer). The state of
 * a transaction (CONFIRMED, REFUNDED, PARTIAL_REFUND) is `type` in Woovi's schema and its kind
 * (PAYMENT, REFUND) is `status`, while Woovi's own example answers `type: PAYMENT`: both fields
 * are read, and only a state says anything.
 */
function wooviTransactionRefunded(transaction: Row | null): boolean | null {
  const told = [transaction?.type, transaction?.status].map((value) => (wooviText(value) ?? '').toUpperCase())
  if (told.some((value) => value === 'REFUNDED' || value === 'PARTIAL_REFUND')) return true
  return told.includes('CONFIRMED') ? false : null
}

async function readWooviPayment(ctx: Context, entry: Pick<Entry, 'paymentId' | 'subscriptionId' | 'checkoutId'>): Promise<Facts> {
  const refundId = await wooviRefundId(entry.paymentId)
  // The refund this tool asks for, read by its own id: seen at once, before any list shows it.
  const ours = wooviRefundLives(wooviRefundOf(await wooviFind(ctx, `/api/v1/refund/${encodeURIComponent(refundId)}`)))
  const none = { paid: false, refunded: ours, amount: null, method: 'pix' as const, payer: NO_PAYER, woovi: { refundId } }
  /**
   * Refunded by anyone, from the two places Woovi tells it: the refunds listed for the Pix and the
   * state of the Pix transaction. Either one saying so is enough. A paid Pix that neither of them
   * answers for is not read: nothing says it was not given back.
   */
  const refundState = async (path: string | undefined, transaction: Row | null, paid: boolean): Promise<{ refunded: boolean; readError?: string }> => {
    const listed = path ? await wooviRefundsListed(ctx, path) : null
    const told = wooviTransactionRefunded(transaction)
    const refunded = ours || told === true || !!listed?.some(wooviRefundLives)
    return { refunded, readError: paid && !refunded && !listed && told === null ? 'woovi-refunds-not-read' : undefined }
  }
  if (entry.subscriptionId) {
    // A Pix Automático installment: the payer is the customer the mandate was authorized for.
    const subscription = record((await wooviFind(ctx, `/api/v1/subscriptions/${encodeURIComponent(entry.subscriptionId)}`))?.subscription)
    const listed = await wooviFind(ctx, `/api/v1/subscriptions/${encodeURIComponent(entry.subscriptionId)}/installments`)
    const installment = wooviInstallments(listed).find((item) => wooviText(item.globalID) === entry.paymentId)
    if (!installment) return { ...none, readError: 'woovi-installment-not-found' }
    const cobr = record(installment.cobr)
    const status = (wooviText(installment.status) ?? wooviText(cobr.status))?.toUpperCase()
    const endToEndId = wooviText(cobr.endToEndId)
    const paid = status === 'COMPLETED' || wooviText(cobr.status)?.toUpperCase() === 'COMPLETED'
    const payer = await wooviPayerOf(ctx, 'woovi-mandate-customer', record(subscription.customer))
    // An installment is a Pix of its own: the transaction is read by its endToEndId.
    const transaction = endToEndId ? await readWooviTransaction(ctx, endToEndId) : null
    if (transaction) await wooviBank(ctx, transaction, payer)
    // It is refunded through that Pix: its refunds, and what the transaction says of itself.
    const refund = await refundState(endToEndId && `/api/v1/transaction/${encodeURIComponent(endToEndId)}/refund`, transaction, paid)
    return {
      status, paid, ...refund,
      amount: wooviAmount(installment.value), method: 'pix', payer,
      paidAt: wooviText(cobr.paymentDate) ?? wooviText(installment.dateGenerateCharge),
      woovi: { endToEndId, refundId },
    }
  }
  if (!entry.checkoutId) return { ...none, readError: 'woovi-charge-without-correlation' }
  const charge = record((await wooviFind(ctx, `/api/v1/charge/${encodeURIComponent(entry.checkoutId)}`))?.charge)
  const status = wooviText(charge.status)?.toUpperCase()
  if (!status) return { ...none, readError: 'woovi-charge-not-found' }
  // A one-off charge is created without a customer: who paid is the payer of the Pix itself.
  const payer = await wooviPayerOf(ctx, 'woovi-charge-payer', record(charge.payer))
  const transactionId = wooviText(charge.transactionID) ?? wooviText(record(record(charge.paymentMethods).pix).transactionID)
  const transaction = transactionId ? await readWooviTransaction(ctx, transactionId) : null
  if (transaction) await wooviBank(ctx, transaction, payer)
  const refund = await refundState(`/api/v1/charge/${encodeURIComponent(entry.checkoutId)}/refund`, transaction, status === 'COMPLETED')
  return {
    status, paid: status === 'COMPLETED', ...refund, amount: wooviAmount(charge.value), method: 'pix', payer,
    paidAt: wooviText(charge.paidAt),
    woovi: { correlationId: entry.checkoutId, refundId },
  }
}

/** The Pix transaction, by Woovi's id or by its endToEndId. Empty: Woovi has none. `null`: not read. */
async function readWooviTransaction(ctx: Context, transactionId: string): Promise<Row | null> {
  try {
    return record((await wooviFind(ctx, `/api/v1/transaction/${encodeURIComponent(transactionId)}`))?.transaction)
  } catch (error) {
    console.warn('[double-charge] woovi transaction not read', error instanceof WooviApiError ? error.diagnostic : NOT_AN_ERROR)
    return null
  }
}

/** The payer of the Pix transaction is the document when the charge named none, and the bank holder. */
async function wooviBank(ctx: Context, transaction: Row, payer: DoubleChargePayer): Promise<void> {
  const paidBy = record(transaction.payer)
  if (!payer.cpf) {
    // The payer is the holder of the bank account the Pix came from: that is the bank, too.
    Object.assign(payer, await wooviPayerOf(ctx, 'woovi-transaction-payer', paidBy))
    if (payer.cpf) payer.bank = { cpf: payer.cpf, name: payer.name, sameCpf: true, sameName: payer.name ? true : null }
  } else payer.bank = await bankPayer(ctx, paidBy, payer)
}

async function refundWooviPayment(ctx: Context, entry: Entry): Promise<RefundOutcome> {
  const target = entry.facts.woovi
  const value = cents(entry.facts.amount)
  if (!target || value === null) throw new Error('woovi-refund-target-missing')
  const body = { correlationID: target.refundId, value, comment: REFUND_REASON }
  let error: string | undefined
  let unanswered = false
  try {
    if (target.endToEndId) {
      await wooviCall(ctx, '/api/v1/refund', { method: 'POST', body: JSON.stringify({ ...body, transactionEndToEndId: target.endToEndId }) })
    } else if (target.correlationId) {
      await wooviCall(ctx, `/api/v1/charge/${encodeURIComponent(target.correlationId)}/refund`, { method: 'POST', body: JSON.stringify(body) })
    } else {
      throw new Error('woovi-refund-target-missing')
    }
  } catch (failure) {
    error = failure instanceof WooviApiError ? failure.diagnostic : failure instanceof Error ? failure.message : 'woovi-refund-failed'
    unanswered = failure instanceof WooviApiError && failure.status >= 500
  }
  const refund = wooviRefundOf(await wooviFind(ctx, `/api/v1/refund/${encodeURIComponent(target.refundId)}`))
  return { error, unanswered, after: { status: wooviText(refund?.status), refunded: wooviRefundLives(refund), value: refund?.value } }
}

// ---------------------------------------------------------------------------------------------
// The account
// ---------------------------------------------------------------------------------------------

async function rows(query: PromiseLike<{ data?: Row[] | null; error?: { code?: string; message?: string } | null }>, what: string): Promise<Row[]> {
  const { data, error } = await query
  if (error) throw new Error(`double-charge-${what}-read-failed:${error.code ?? error.message ?? 'unknown'}`)
  return data ?? []
}

async function readAccess(ctx: Context): Promise<{ access: DoubleChargeAccess; profile: Row }> {
  const { data, error } = await ctx.db.from('profiles')
    .select('paid,paid_until,patron_until,asaas_subscription_id,woovi_subscription_id')
    .eq('id', ctx.userId).maybeSingle()
  if (error) throw new Error(`double-charge-profile-read-failed:${error.code ?? 'unknown'}`)
  if (!data) throw new Error('double-charge-account-not-found')
  return { access: { paid: data.paid ?? null, paidUntil: data.paid_until ?? null, patronUntil: data.patron_until ?? null }, profile: data }
}

/**
 * When the period a payment bought ends. A lifetime purchase never ends. A payment whose plan
 * billing does not know is placed as a month, the shortest period sold, and only to find the
 * payments next to it: what it bought is not known, so it is never refunded and grounds no refund
 * (`plan-unknown`, `cover-plan-unknown`).
 */
function periodEnd(entry: Entry, start: number): number {
  if (entry.plan?.lifetime) return Number.POSITIVE_INFINITY
  return start + (entry.plan ? brVisiblePeriodMs(entry.plan) : 30 * DAY_MS)
}

/** When the payment was made: what the provider says, or the date billing recorded for it. */
function startOf(entry: Entry): number {
  const read = Date.parse(entry.facts.paidAt ?? '')
  return Number.isFinite(read) ? read : Date.parse(entry.paidAt)
}

function periodsMeet(left: Entry, right: Entry): boolean {
  const [a, b] = [startOf(left), startOf(right)]
  return Number.isFinite(a) && Number.isFinite(b) && a < periodEnd(right, b) && b < periodEnd(left, a)
}

/**
 * `other` covers the period `entry` paid for: the two periods meet, and `other` bought at least as
 * long a period, so taking `entry` back leaves the account with all the time it paid for once. A
 * month never grounds the refund of a year. Two payments of about the same length are a pair
 * whichever came first. A much longer one (a lifetime or annual purchase) covers only what was paid
 * after it: the month paid before it was bought is not a double charge.
 */
function covers(other: Entry, entry: Entry): boolean {
  if (!periodsMeet(entry, other)) return false
  const [mine, theirs] = [periodEnd(entry, 0), periodEnd(other, 0)]
  if (theirs < mine) return false
  return theirs <= 2 * mine || startOf(entry) >= startOf(other)
}

const sameRail = (left: Entry, right: Entry): boolean =>
  !!left.subscriptionId && left.provider === right.provider && left.subscriptionId === right.subscriptionId

const samePayer = (left: Entry, right: Entry): boolean => same(left.facts.payer.cpf, right.facts.payer.cpf) === true

/** Paid and not given back, as far as the provider told: a payment not fully read grounds nothing. */
const standing = (entry: Entry): boolean => entry.facts.paid && !entry.facts.refunded && !entry.facts.readError && !entry.manual

/**
 * Blockers that only say the payer is not proven beyond the CPF/CNPJ, or that the period one of the
 * two payments bought is not known. A payment that has these and nothing else is `needs-decision`:
 * the tool refunds none of them, a person decides.
 */
const DOUBTS = new Set([
  'card-not-the-same', 'card-not-compared', 'payment-method-unknown', 'cover-payment-method-unknown',
  'pix-came-from-another-cpf', 'pix-bank-not-read', 'cover-pix-came-from-another-cpf', 'cover-pix-bank-not-read',
  'plan-unknown', 'cover-plan-unknown',
])

/**
 * What is missing to say the same person paid `entry` and `cover` with the same money, past the
 * CPF/CNPJ of the two: a card payment goes back only next to a payment of the same card (brand and
 * last four digits), and each Pix of the two came from a bank account of the payer's CPF/CNPJ. A
 * payment that is neither a card nor a Pix proves nothing on either side. And a `cover` whose plan
 * billing does not know grounds nothing: its period was only guessed (`periodEnd`).
 * Empty: proven.
 */
function pairDoubts(entry: Entry, cover: Entry): string[] {
  const doubts: string[] = cover.plan ? [] : ['cover-plan-unknown']
  if (entry.facts.method === 'card') {
    const card = same(entry.facts.payer.card, cover.facts.payer.card)
    if (card === false) doubts.push('card-not-the-same')
    // No card on one side: the provider did not tell it, or the other payment was not a card.
    else if (card !== true) doubts.push('card-not-compared')
  } else if (entry.facts.method !== 'pix') doubts.push('payment-method-unknown')
  if (cover.facts.method !== 'card' && cover.facts.method !== 'pix') doubts.push('cover-payment-method-unknown')
  for (const [side, prefix] of [[entry, ''], [cover, 'cover-']] as const) {
    if (side.facts.method !== 'pix') continue
    const sameCpf = side.facts.payer.bank?.sameCpf
    if (sameCpf === false) doubts.push(`${prefix}pix-came-from-another-cpf`)
    else if (sameCpf !== true) doubts.push(`${prefix}pix-bank-not-read`)
  }
  return doubts
}

function doubleChargeVerdict(blockers: string[]): DoubleChargeVerdict {
  if (!blockers.length) return 'refundable'
  return blockers.every((blocker) => DOUBTS.has(blocker)) ? 'needs-decision' : 'refused'
}

/**
 * Why a payment cannot be refunded as the second half of a double charge, and what it would rest
 * on. `cover` is also given when only the payer proof or a plan is missing (`needs-decision`).
 */
function refundability(ctx: Context, entry: Entry, all: Entry[], foreign: Set<string>): { blockers: string[]; cover?: Entry; overlaps: Entry[] } {
  const blockers: string[] = []
  const { facts } = entry
  const overlaps = all.filter((other) => other !== entry && standing(other) && !sameRail(entry, other) && covers(other, entry))
  if (facts.readError) blockers.push(`provider-read-failed:${facts.readError}`)
  else {
    if (facts.refunded) blockers.push('already-refunded')
    // Asked for by an earlier call whose answer was lost: only a refund request reads it again.
    else if (entry.manual) blockers.push('refund-already-requested')
    else if (!facts.paid) blockers.push('not-paid-at-provider')
    if (facts.owner && facts.owner !== ctx.userId) blockers.push('provider-names-another-account')
    if (facts.amount === null || cents(facts.amount) !== cents(entry.amount)) blockers.push('amount-differs-from-billing')
  }
  if (entry.gift) blockers.push('gift')
  if (entry.plan?.lifetime) blockers.push('lifetime-purchase')
  // No plan billing knows: the payment may be a year, or a lifetime, that a month would ground.
  if (!entry.plan) blockers.push('plan-unknown')
  if (foreign.has(entry.paymentId) || (entry.subscriptionId && foreign.has(entry.subscriptionId))) blockers.push('id-in-another-account')
  // The other half of a refund that was already asked for stays paid.
  if (all.some((other) => other.manual?.coveredBy === entry.paymentId)) blockers.push('covers-a-refunded-payment')
  const used = new Set(all.filter((other) => other !== entry).map((other) => other.manual?.coveredBy).filter(Boolean))
  const sameCpf = overlaps.filter((other) => !other.gift && samePayer(entry, other))
  const free = sameCpf.filter((other) => other.plan?.lifetime || !used.has(other.paymentId))
    .sort((a, b) => Math.abs(startOf(a) - startOf(entry)) - Math.abs(startOf(b) - startOf(entry)))
  const proven = free.filter((other) => !pairDoubts(entry, other).length)
  if (!overlaps.length) blockers.push('no-overlapping-payment')
  else if (!facts.payer.cpf) blockers.push('payer-not-read')
  else if (!sameCpf.length) blockers.push('payer-not-the-same')
  else if (!free.length) blockers.push('overlap-already-grounds-a-refund')
  else if (!proven.length) blockers.push(...pairDoubts(entry, free[0]))
  return { blockers, cover: proven[0] ?? free[0], overlaps }
}

async function manualRow(ctx: Context, provider: Provider, row: Row): Promise<string | undefined> {
  const { error } = await ctx.db.from('billing_attempts').upsert({
    provider, user_id: ctx.userId, currency: 'BRL', updated_at: new Date().toISOString(),
    // `ignored`: not a payment, not a failed checkout. The dashboard and the e-mail queue leave it.
    status: 'ignored', ...row,
  }, { onConflict: 'provider,attempt_key' })
  return error ? `audit-write-failed:${error.code ?? error.message ?? 'unknown'}` : undefined
}

/** Another refund of this account, asked for or done, that this one cannot stand next to. */
async function contestedBy(ctx: Context, entry: Entry, cover: Entry): Promise<string | undefined> {
  const others = (await rows(ctx.db.from('billing_attempts')
    .select('attempt_key,provider_status,context')
    .eq('user_id', ctx.userId).eq('event_type', MANUAL_REFUND_EVENT).limit(500), 'refunds'))
    .filter((row) => row.attempt_key !== manualRefundKey(entry.paymentId) && row.provider_status !== REFUND_FAILED)
  const clash = others.some((row) => {
    const grounds = asaasText(record(row.context).covered_by)
    return row.attempt_key === manualRefundKey(cover.paymentId) || grounds === entry.paymentId
      || (grounds === cover.paymentId && !cover.plan?.lifetime)
  })
  return clash ? 'another-refund-of-the-pair-in-progress' : undefined
}

async function refund(ctx: Context, entry: Entry, cover: Entry): Promise<DoubleChargeAction> {
  const action: DoubleChargeAction = { kind: 'refund', id: entry.paymentId, result: 'failed', amount: entry.facts.amount, coveredBy: cover.paymentId }
  // The ids live in the key and in `context`, not in `payment_id`: that column says which rows
  // tell the plan and the owner of a payment, and this row is neither.
  const row = {
    attempt_key: manualRefundKey(entry.paymentId), event_type: MANUAL_REFUND_EVENT, plan: entry.planKey, amount: entry.facts.amount,
    context: {
      payment: entry.paymentId, subscription: entry.subscriptionId ?? null, reason: 'double-charge',
      covered_by: cover.paymentId, covered_by_provider: cover.provider,
    },
  }
  // The row comes first: a refund never leaves the provider without its evidence here.
  const unsaved = await manualRow(ctx, entry.provider, { ...row, provider_status: REFUND_REQUESTED })
  if (unsaved) return { ...action, error: unsaved }
  // Two calls at the same moment could each judge one half of the same pair, or lean on the same
  // paid month. Each wrote its row before this read, so each sees the other and neither refunds.
  const contested = await contestedBy(ctx, entry, cover).catch(() => 'refund-rows-not-read')
  if (contested) {
    const saved = await manualRow(ctx, entry.provider, { ...row, provider_status: REFUND_FAILED, error: contested })
    return { ...action, result: 'refused', blockers: [contested], error: saved }
  }
  try {
    const { error, unanswered, after } = entry.provider === 'asaas' ? await refundAsaasPayment(ctx, entry) : await refundWooviPayment(ctx, entry)
    action.after = after
    action.error = error
    // Refused in so many words is a failure. Anything less clear waits for the next read.
    action.result = after.refunded === true ? 'done' : error && !unanswered ? 'failed' : 'unconfirmed'
  } catch (error) {
    // The request may have reached the provider and the read after it did not answer: the next
    // run reads the payment before anything else.
    action.error = error instanceof WooviApiError ? error.diagnostic : error instanceof Error ? error.message : 'refund-failed'
    action.result = 'unconfirmed'
  }
  const saved = await manualRow(ctx, entry.provider, {
    ...row,
    provider_status: action.result === 'done' ? asaasText(action.after?.status) ?? 'REFUNDED' : action.result === 'failed' ? REFUND_FAILED : REFUND_REQUESTED,
    error: action.error?.slice(0, 300) ?? null,
  })
  if (saved) action.error = [action.error, saved].filter(Boolean).join(' | ')
  console.log('[double-charge] refund', JSON.stringify({ provider: entry.provider, result: action.result, amount: action.amount, error: action.error }))
  return action
}

async function removeSubscription(ctx: Context, subscription: DoubleChargeSubscription, current: string | undefined, lifetime: BrCheckoutPlan | undefined): Promise<DoubleChargeAction> {
  const action: DoubleChargeAction = { kind: 'remove-subscription', id: subscription.subscriptionId, result: 'failed' }
  const plan = brPlanFromKey(subscription.plan) ?? BR_CHECKOUT_PLANS.card
  // The same steps billing runs by itself: a card subscription another one took the place of is
  // removed at Asaas, and a Pix mandate a lifetime purchase covers is cancelled at Woovi.
  action.result = subscription.provider === 'asaas'
    ? await replaceCardSubscription(ctx.db, { userId: ctx.userId, plan, previous: subscription.subscriptionId, current: current!, byHand: true }, ctx.deps)
    : await replaceRail(ctx.db, 'woovi', { userId: ctx.userId, plan: lifetime!, subscriptionId: subscription.subscriptionId }, ctx.deps)
  action.after = await subscriptionState(ctx, subscription.provider, subscription.subscriptionId)
  if (action.result === 'done') {
    const unsaved = await manualRow(ctx, subscription.provider, {
      attempt_key: manualSubRemovedKey(subscription.subscriptionId), event_type: MANUAL_SUB_REMOVED_EVENT, plan: subscription.plan,
      provider_status: subscription.provider === 'asaas' ? 'DELETED' : 'CANCELED',
      context: { subscription: subscription.subscriptionId, reason: 'double-charge', kept: current ?? null },
    })
    if (unsaved) action.error = unsaved
  }
  console.log('[double-charge] subscription', JSON.stringify({ provider: subscription.provider, result: action.result, error: action.error }))
  return action
}

async function subscriptionState(ctx: Context, provider: Provider, subscriptionId: string): Promise<Row> {
  if (provider === 'asaas') return { ...await asaasSubscriptionState(subscriptionId, ctx.deps) }
  try {
    const subscription = record((await wooviFind(ctx, `/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}`))?.subscription)
    const status = wooviText(record(subscription.pixRecurringOptions).status) ?? wooviText(subscription.status)
    return status ? { status: status.toUpperCase() } : { readError: 'woovi-subscription-not-found' }
  } catch (error) {
    return { readError: error instanceof WooviApiError ? error.diagnostic : error instanceof Error ? error.message : 'woovi-read-failed' }
  }
}

function idList(value: unknown, what: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_ACTIONS || value.some((id) => typeof id !== 'string' || !id.trim() || id.length > 200)) {
    throw new Error(`invalid-double-charge-${what}`)
  }
  return [...new Set(value.map((id: string) => id.trim()))]
}

/**
 * Reads one account and, with `apply`, runs the refunds and removals it was asked for. Without
 * `apply` it changes nothing anywhere and says what it would do (`would-run`) or why not (`refused`).
 */
export async function doubleCharge(db: BillingDbClient, deps: RailDeps, request: DoubleChargeRequest): Promise<DoubleChargeReport> {
  const userId = asaasText(request.userId)
  if (!userId || !UUID.test(userId)) throw new Error('invalid-double-charge-account')
  const toRefund = idList(request.refund, 'refund')
  const toRemove = idList(request.removeSubscription, 'subscription')
  const apply = request.apply === true
  const ctx: Context = { db, deps, userId, accountEmail: request.accountEmail, digest: await callDigest(), customers: new Map() }

  const before = await readAccess(ctx)
  const profileSubscription: Record<Provider, string | undefined> = {
    asaas: asaasText(before.profile.asaas_subscription_id), woovi: asaasText(before.profile.woovi_subscription_id),
  }
  const attempts = await rows(db.from('billing_attempts')
    .select('provider,attempt_key,payment_id,checkout_id,subscription_id,plan,status,provider_status,event_type,beneficiary_user_id,context')
    .eq('user_id', userId).in('provider', ['asaas', 'woovi']).limit(2000), 'attempts')
  const paid = (await rows(db.from('billing_payments')
    .select('provider,payment_id,checkout_id,subscription_id,plan,amount,paid_at')
    .eq('user_id', userId).in('provider', ['asaas', 'woovi']).limit(500), 'payments'))
    .filter((row) => asaasText(row.payment_id))

  const giftRows = attempts.filter((row) => brPlanFromKey(row.plan)?.gift || (asaasText(row.beneficiary_user_id) && row.beneficiary_user_id !== userId))
  const isGift = (row: Row) => brPlanFromKey(row.plan)?.gift === true || giftRows.some((gift) =>
    (asaasText(gift.payment_id) && gift.payment_id === row.payment_id) || (asaasText(gift.checkout_id) && gift.checkout_id === row.checkout_id))
  const manualOf = (provider: unknown, paymentId: string) => {
    const row = attempts.find((item) => item.provider === provider && item.attempt_key === manualRefundKey(paymentId))
    // A refund the provider refused changed nothing: its row is evidence, not a state.
    return row && row.provider_status !== REFUND_FAILED
      ? { status: asaasText(row.provider_status), coveredBy: asaasText(record(row.context).covered_by) } : undefined
  }

  // The same provider id under another account would mean the payment is not this account's alone.
  const foreign = new Set<string>()
  for (const provider of ['asaas', 'woovi'] as const) {
    for (const column of ['payment_id', 'subscription_id'] as const) {
      const ids = [...new Set(attempts.filter((row) => row.provider === provider).map((row) => asaasText(row[column])).filter((id): id is string => !!id))]
      if (!ids.length) continue
      for (const row of await rows(db.from('billing_attempts').select(`user_id,${column}`).eq('provider', provider).in(column, ids).limit(5000), 'owners')) {
        if (asaasText(row.user_id) && row.user_id !== userId) foreign.add(String(row[column]))
      }
    }
  }

  const entries: Entry[] = []
  for (const row of paid.sort((a, b) => String(a.paid_at).localeCompare(String(b.paid_at)))) {
    const provider = row.provider as Provider
    const base = {
      provider, paymentId: asaasText(row.payment_id)!, subscriptionId: asaasText(row.subscription_id), checkoutId: asaasText(row.checkout_id),
    }
    let facts: Facts
    try {
      facts = provider === 'asaas' ? await readAsaasPayment(ctx, base.paymentId) : await readWooviPayment(ctx, base)
    } catch (error) {
      const reason = error instanceof WooviApiError ? error.diagnostic : error instanceof Error ? error.message : 'provider-read-failed'
      facts = { paid: false, refunded: false, amount: null, method: null, payer: NO_PAYER, readError: reason }
    }
    const amount = cents(row.amount)
    entries.push({
      ...base, planKey: asaasText(row.plan), plan: brPlanFromKey(row.plan), amount: amount === null ? null : amount / 100,
      paidAt: String(row.paid_at), gift: isGift(row), facts, manual: manualOf(provider, base.paymentId),
    })
  }

  const judged = new Map(entries.map((entry) => [entry, refundability(ctx, entry, entries, foreign)]))
  const payments: DoubleChargePayment[] = entries.map((entry) => {
    const { blockers, cover, overlaps } = judged.get(entry)!
    return {
      provider: entry.provider, paymentId: entry.paymentId, subscriptionId: entry.subscriptionId, checkoutId: entry.checkoutId,
      customerId: entry.facts.customerId, plan: entry.planKey, gift: entry.gift, lifetime: entry.plan?.lifetime === true,
      method: entry.facts.method, amount: entry.amount, paidAt: entry.facts.paidAt ?? entry.paidAt,
      providerStatus: entry.facts.status, paid: entry.facts.paid, refunded: entry.facts.refunded, readError: entry.facts.readError,
      payer: entry.facts.payer,
      overlaps: overlaps.map((other) => ({
        paymentId: other.paymentId, samePayer: samePayer(entry, other),
        sameCard: same(entry.facts.payer.card, other.facts.payer.card), sameName: same(entry.facts.payer.name, other.facts.payer.name),
      })),
      coveredBy: entry.manual?.coveredBy ?? (blockers.length ? undefined : cover?.paymentId),
      manualRefund: entry.manual, verdict: doubleChargeVerdict(blockers), refundable: !blockers.length, blockers,
    }
  })

  const lifetime = entries.find((entry) => entry.plan?.lifetime && standing(entry) && !entry.gift)?.plan ?? undefined
  const subscriptions: DoubleChargeSubscription[] = []
  for (const provider of ['asaas', 'woovi'] as const) {
    const owned = attempts.filter((row) => row.provider === provider && asaasText(row.subscription_id))
    for (const subscriptionId of [...new Set(owned.map((row) => String(row.subscription_id)))].sort()) {
      const state = await subscriptionState(ctx, provider, subscriptionId)
      const isProfile = profileSubscription[provider] === subscriptionId
      const blockers: string[] = []
      if (state.readError) blockers.push(`provider-read-failed:${state.readError}`)
      if (foreign.has(subscriptionId)) blockers.push('id-in-another-account')
      if (provider === 'asaas') {
        // The profile's subscription is the one the account keeps, and the site acts on it.
        if (isProfile) blockers.push('subscription-of-the-profile')
        else if (!profileSubscription.asaas) blockers.push('account-keeps-no-subscription')
      } else if (!lifetime) blockers.push('no-lifetime-purchase')
      subscriptions.push({
        provider, subscriptionId, isProfile, state, removable: !blockers.length, blockers,
        plan: owned.filter((row) => row.subscription_id === subscriptionId).map((row) => asaasText(row.plan)).find(Boolean),
      })
    }
  }

  const actions: DoubleChargeAction[] = []
  // Removals first: what stops the next charge does not wait for a refund.
  for (const id of toRemove) {
    const subscription = subscriptions.find((item) => item.subscriptionId === id)
    if (!subscription) actions.push({ kind: 'remove-subscription', id, result: 'refused', blockers: ['not-of-this-account'] })
    else if (!subscription.removable) actions.push({ kind: 'remove-subscription', id, result: 'refused', blockers: subscription.blockers })
    else if (STOPPED.has(String(subscription.state.status))) actions.push({ kind: 'remove-subscription', id, result: 'already', after: subscription.state })
    else if (!apply) actions.push({ kind: 'remove-subscription', id, result: 'would-run' })
    else if (outOfTime(deps)) actions.push({ kind: 'remove-subscription', id, result: 'refused', blockers: ['out-of-time'] })
    else actions.push(await removeSubscription(ctx, subscription, profileSubscription.asaas, lifetime))
  }
  for (const id of toRefund) {
    const entry = entries.find((item) => item.paymentId === id)
    if (!entry) {
      actions.push({ kind: 'refund', id, result: 'refused', blockers: ['not-of-this-account'] })
      continue
    }
    if (entry.facts.refunded && !entry.facts.readError) {
      // An earlier call asked and lost the answer, and the provider says it went through: its row closes.
      const saved = entry.manual?.status === REFUND_REQUESTED
        ? await manualRow(ctx, entry.provider, { attempt_key: manualRefundKey(id), provider_status: entry.facts.status ?? 'REFUNDED', error: null })
        : undefined
      actions.push({ kind: 'refund', id, result: 'already', amount: entry.facts.amount, coveredBy: entry.manual?.coveredBy, error: saved })
      continue
    }
    // Asked before, and the provider still holds the payment as paid: the request is judged as new.
    const again = entry.manual?.status === REFUND_REQUESTED
    const subject = again ? { ...entry, manual: undefined } : entry
    // Judged in this order, one at a time: a refund of this call may have taken the ground of the next.
    const { blockers, cover } = refundability(ctx, subject, again ? entries.map((item) => item === entry ? subject : item) : entries, foreign)
    if (blockers.length || !cover) {
      // Only the payer proof or a plan is missing: said apart, with the payment it would rest on, for a person to decide.
      actions.push(doubleChargeVerdict(blockers) === 'needs-decision'
        ? { kind: 'refund', id, result: 'needs-decision', blockers, amount: entry.facts.amount, coveredBy: cover?.paymentId }
        : { kind: 'refund', id, result: 'refused', blockers })
    } else if (!apply) {
      actions.push({ kind: 'refund', id, result: 'would-run', amount: entry.facts.amount, coveredBy: cover.paymentId })
    } else if (outOfTime(deps)) {
      actions.push({ kind: 'refund', id, result: 'refused', blockers: ['out-of-time'] })
    } else {
      const action = await refund(ctx, entry, cover)
      // What the next refund of this call sees.
      const nothingAsked = action.result === 'failed' || action.result === 'refused'
      entry.manual = nothingAsked ? undefined : { status: action.result === 'done' ? 'REFUNDED' : REFUND_REQUESTED, coveredBy: cover.paymentId }
      if (action.result === 'done') entry.facts.refunded = true
      actions.push(action)
    }
  }

  const after = await readAccess(ctx)
  return {
    doubleCharge: true, apply, userId,
    access: { before: before.access, after: after.access, unchanged: JSON.stringify(before.access) === JSON.stringify(after.access) },
    idsInAnotherAccount: foreign.size, payments, subscriptions, actions,
  }
}
