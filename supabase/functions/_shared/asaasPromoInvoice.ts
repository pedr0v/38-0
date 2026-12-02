// A Black Friday card plan bills its promo price once and renews on a full-price plan.
//
// Asaas refuses to change the price of a credit-card subscription once one of its invoices is paid
// ("Não é possível alterar o valor de assinaturas via cartão de crédito que já possuam faturas
// pagas", production, 17/11/2026), and its hosted Checkout creates the subscription and charges the
// first invoice in one step. So for these plans the subscription is created here, through the API,
// before any payment:
//
//   1. the subscription is created at the PROMO price, without card data. Asaas generates its first
//      invoice, pending, at that price;
//   2. while no invoice is paid, the subscription moves to the RENEWAL price. Asaas applies a
//      subscription change to the charges it has yet to generate, so the pending invoice keeps the
//      promo price (`updatePendingPayments: false`);
//   3. a MONTHLY plan is born with more than its first invoice: Asaas generates each charge of a
//      subscription 40 days before it is due (the account default; 14 or 7 by setting), so the
//      charge of the second month already exists, at the promo price. Each of those later invoices
//      is moved to the renewal price by itself (`PUT /v3/payments/{id}`). It is not removed: the
//      documentation does not say Asaas generates a removed charge again, and a month without a
//      charge is a Patrono that lapses;
//   4. everything is read back: the subscription must hold the renewal price, the first invoice the
//      promo price, still pending, and every later invoice the renewal price. Only then does the
//      buyer get the page of the first invoice;
//   5. the buyer pays that invoice by card on the Asaas page. Asaas charges the card at once and uses
//      it for the next charges of the subscription.
//
// In this order no failure can charge the buyer more than the promo price now: the invoice due
// today never carries another value. Whatever fails removes the subscription again, with every
// invoice nobody paid, and the caller decides what the buyer gets instead. Nothing here grants access.
//
// The payer's name and CPF/CNPJ go to Asaas only to register the customer of the charge. They are
// never stored here and never logged.
import { listAsaasPayments, type AsaasPayment } from './asaasPayments.ts'
import type { BrCheckoutPlan } from './brPlans.ts'
import { asaasErrorDetail, type RailDeps } from './membershipRails.ts'

const ASAAS_API = 'https://api.asaas.com/v3'
const PROVIDER_TIMEOUT_MS = 20_000
// Asaas generates the first invoice with the subscription. One short wait covers a late one.
const FIRST_INVOICE_READS = 3
const FIRST_INVOICE_WAIT_MS = 600
// A monthly subscription due today has the invoice of next month inside the 40 days Asaas
// generates ahead. Two leaves room for a month Asaas counts differently; more is not a plan of ours.
const MAX_LATER_INVOICES = 2
// The first invoice is due on the day the subscription starts. Should Asaas date it a few days
// off (nothing in its documentation says it does), it is still the first: the invoice of the next
// cycle is due no sooner than 28 days later.
const FIRST_INVOICE_WINDOW_DAYS = 10
// Reads of the invoices after the price change: one finds the later invoices to move, the next
// proves they moved. The third covers an invoice Asaas listed late.
const LATER_INVOICE_READS = 3

/** asaas-checkout answers: the page has to ask who pays, or what it sent cannot be used. */
export const PAYER_REQUIRED = 'billing-payer-required'
export const PAYER_INVALID = 'billing-payer-invalid'

/** An invoice the buyer has not paid: Asaas removes these with their subscription. */
const UNPAID_STATUSES = new Set(['PENDING', 'OVERDUE'])

export interface PromoPayer {
  name: string
  /** Digits only: 11 for a CPF, 14 for a CNPJ. */
  cpfCnpj: string
}

export interface PromoInvoice {
  subscriptionId: string
  paymentId: string
  customerId: string
  /** The Asaas page where the buyer pays the first invoice by card. */
  url: string
}

/** Why the invoice could not be opened. `orphan`: its subscription could not be removed again. */
export class PromoInvoiceError extends Error {
  readonly detail?: string
  /** Asaas refused the payer's name or document: the buyer has to fix it. */
  readonly payer: boolean
  orphan?: string
  constructor(reason: string, options: { detail?: string; payer?: boolean } = {}) {
    super(reason)
    this.detail = options.detail
    this.payer = options.payer === true
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function cents(value: unknown): number | null {
  const amount = typeof value === 'number' ? value : Number.NaN
  return Number.isFinite(amount) ? Math.round(amount * 100) : null
}

function cpfValid(digits: string): boolean {
  if (!/^\d{11}$/.test(digits) || /^(\d)\1{10}$/.test(digits)) return false
  const check = (length: number) => {
    let sum = 0
    for (let index = 0; index < length; index += 1) sum += Number(digits[index]) * (length + 1 - index)
    const rest = (sum * 10) % 11
    return rest === 10 ? 0 : rest
  }
  return check(9) === Number(digits[9]) && check(10) === Number(digits[10])
}

function cnpjValid(digits: string): boolean {
  if (!/^\d{14}$/.test(digits) || /^(\d)\1{13}$/.test(digits)) return false
  const check = (length: number) => {
    const weights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2].slice(13 - length)
    const rest = weights.reduce((sum, weight, index) => sum + Number(digits[index]) * weight, 0) % 11
    return rest < 2 ? 0 : 11 - rest
  }
  return check(12) === Number(digits[12]) && check(13) === Number(digits[13])
}

/** A CPF or CNPJ with valid check digits, punctuation aside. */
export function validCpfCnpj(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const digits = value.replace(/\D/g, '')
  return cpfValid(digits) || cnpjValid(digits) ? digits : null
}

/** The payer a checkout request carries, or null when the name or the document cannot be used. */
export function promoPayerOf(value: unknown): PromoPayer | null {
  const payer = record(value)
  const name = typeof payer.name === 'string' ? payer.name.replace(/\s+/g, ' ').trim() : ''
  const cpfCnpj = validCpfCnpj(payer.cpfCnpj)
  if (name.length < 3 || name.length > 100 || !/\p{L}/u.test(name) || !cpfCnpj) return null
  return { name, cpfCnpj }
}

/** An `https` page of Asaas, or null. Only an Asaas page is ever handed to the browser. */
export function asaasPageUrl(value: unknown): string | null {
  const raw = text(value)
  if (!raw) return null
  try {
    const url = new URL(raw)
    const asaasHost = url.hostname === 'asaas.com' || url.hostname.endsWith('.asaas.com')
    return url.protocol === 'https:' && asaasHost ? url.toString() : null
  } catch {
    return null
  }
}

/** Whether a checkout ID of ours is an invoice opened here (its ID is the subscription's). */
export function isPromoInvoiceId(checkoutId: unknown): checkoutId is string {
  return typeof checkoutId === 'string' && /^sub_\w+$/.test(checkoutId)
}

function access(deps: RailDeps): { key: string; fetchImpl: typeof fetch } {
  if (!deps.asaasApiKey) throw new PromoInvoiceError('asaas-not-configured')
  return { key: deps.asaasApiKey, fetchImpl: deps.fetchImpl ?? fetch }
}

async function send(
  deps: RailDeps,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  const { key, fetchImpl } = access(deps)
  return await fetchImpl(`${ASAAS_API}${path}`, {
    method,
    headers: { access_token: key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  })
}

async function createCustomer(deps: RailDeps, input: { userId: string; email: string; payer: PromoPayer }): Promise<string> {
  const response = await send(deps, 'POST', '/customers', {
    name: input.payer.name,
    cpfCnpj: input.payer.cpfCnpj,
    email: input.email,
    externalReference: input.userId,
  })
  if (!response.ok) {
    const detail = await asaasErrorDetail(response)
    // A 400 about the name or the document is the buyer's to fix; anything else is not.
    const payer = response.status === 400 && /cpf|cnpj|nome|name/i.test(detail ?? '')
    throw new PromoInvoiceError(`asaas-customer-http-${response.status}`, { detail, payer })
  }
  const id = text(record(await response.json().catch(() => ({}))).id)
  if (!id) throw new PromoInvoiceError('asaas-customer-without-id')
  return id
}

async function createSubscription(
  deps: RailDeps,
  input: { userId: string; customerId: string; plan: BrCheckoutPlan; dueDate: string; successUrl: string },
): Promise<string> {
  const base = {
    customer: input.customerId,
    billingType: 'CREDIT_CARD',
    value: input.plan.amount,
    nextDueDate: input.dueDate,
    cycle: input.plan.asaasCycle,
    description: input.plan.itemDescription,
    externalReference: input.userId,
  }
  let response = await send(deps, 'POST', '/subscriptions', {
    ...base,
    callback: { successUrl: input.successUrl, autoRedirect: true },
  })
  if (response.status === 400) {
    const detail = await asaasErrorDetail(response)
    // Asaas accepts a return address only on a domain registered in the account. Without it the
    // buyer still pays and the webhook still grants; only the automatic way back is lost.
    if (!/callback|successurl|dom[ií]nio|domain/i.test(detail ?? '')) {
      throw new PromoInvoiceError('asaas-subscription-http-400', { detail })
    }
    console.warn('[asaas-promo-invoice] return address refused, subscription created without it', JSON.stringify({ detail }))
    response = await send(deps, 'POST', '/subscriptions', base)
  }
  if (!response.ok) throw new PromoInvoiceError(`asaas-subscription-http-${response.status}`, { detail: await asaasErrorDetail(response) })
  const id = text(record(await response.json().catch(() => ({}))).id)
  if (!isPromoInvoiceId(id)) throw new PromoInvoiceError('asaas-subscription-without-id')
  return id
}

async function subscriptionPayments(deps: RailDeps, subscriptionId: string): Promise<AsaasPayment[]> {
  const { key, fetchImpl } = access(deps)
  return (await listAsaasPayments(key, { subscription: subscriptionId }, fetchImpl)).filter((payment) => !payment.deleted)
}

/** The invoices Asaas generated for a new subscription: the one due now, and the ones after it. */
interface GeneratedInvoices {
  first: AsaasPayment
  later: AsaasPayment[]
}

function dueDay(payment: AsaasPayment): string | null {
  const day = text(payment.dueDate)?.slice(0, 10)
  return day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null
}

const pending = (payment: AsaasPayment) => String(payment.status).toUpperCase() === 'PENDING'

/**
 * Tells the first invoice of a new subscription from the ones after it. The first is the one due
 * when the subscription starts, never just the earliest listed: were a later invoice taken for
 * it, the buyer would pay the promo price for next month and the full price today. Null while
 * Asaas has not generated the first invoice. Only a monthly plan has invoices after the first
 * (see the top of the file); any other shape is one this code does not charge on.
 */
function generatedInvoices(payments: AsaasPayment[], rule: { dueDate: string; monthly: boolean }): GeneratedInvoices | null {
  const start = Date.parse(`${rule.dueDate}T00:00:00Z`)
  if (!Number.isFinite(start)) throw new PromoInvoiceError('first-due-date-invalid')
  const firstUntil = new Date(start + FIRST_INVOICE_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10)
  const dated = payments.filter((payment) => dueDay(payment))
  const first = dated.filter((payment) => dueDay(payment)! <= firstUntil)
  const later = dated.filter((payment) => dueDay(payment)! > firstUntil)
  if (first.length > 1 || dated.length !== payments.length || later.length > (rule.monthly ? MAX_LATER_INVOICES : 0)) {
    // Due dates are no personal data, and they are what tells which rule Asaas broke.
    const due = payments.map((payment) => dueDay(payment) ?? 'undated').sort().join(',')
    throw new PromoInvoiceError('asaas-first-invoice-ambiguous', { detail: `invoices ${payments.length}, due ${due}, first day ${rule.dueDate}` })
  }
  return first.length ? { first: first[0], later } : null
}

async function firstInvoices(
  deps: RailDeps,
  subscriptionId: string,
  rule: { dueDate: string; monthly: boolean },
): Promise<GeneratedInvoices> {
  for (let read = 0; read < FIRST_INVOICE_READS; read += 1) {
    if (read) await new Promise((resolve) => setTimeout(resolve, FIRST_INVOICE_WAIT_MS))
    const invoices = generatedInvoices(await subscriptionPayments(deps, subscriptionId), rule)
    if (invoices) return invoices
  }
  throw new PromoInvoiceError('asaas-first-invoice-missing')
}

/** Moves an invoice after the first, still pending, to the renewal price. */
async function moveLaterInvoice(deps: RailDeps, invoice: AsaasPayment, renewal: BrCheckoutPlan): Promise<void> {
  const id = text(invoice.id)
  const dueDate = dueDay(invoice)
  if (!id || !dueDate) throw new PromoInvoiceError('asaas-later-invoice-unexpected', { detail: 'no id or due date' })
  // Asaas requires the payment method, the value and the due date on every update of a charge
  // (reference "Atualizar cobrança existente"): the method and the date go back as they are.
  const response = await send(deps, 'PUT', `/payments/${encodeURIComponent(id)}`, {
    billingType: 'CREDIT_CARD',
    value: renewal.amount,
    dueDate,
    description: renewal.itemDescription,
  })
  if (!response.ok) throw new PromoInvoiceError(`asaas-later-invoice-update-http-${response.status}`, { detail: await asaasErrorDetail(response) })
}

async function readJson(deps: RailDeps, path: string, reason: string): Promise<Record<string, unknown>> {
  const response = await send(deps, 'GET', path)
  if (!response.ok) throw new PromoInvoiceError(`${reason}-http-${response.status}`)
  return record(await response.json().catch(() => ({})))
}

/** Removes a subscription and the invoices nobody paid. True once Asaas no longer has it. */
async function removeSubscription(deps: RailDeps, subscriptionId: string): Promise<boolean> {
  try {
    const response = await send(deps, 'DELETE', `/subscriptions/${encodeURIComponent(subscriptionId)}`)
    return response.ok || response.status === 404
  } catch {
    return false
  }
}

/**
 * Opens the first invoice of a promo card plan with the renewal price already on its
 * subscription (see the top of this file). Throws `PromoInvoiceError`; by then the subscription
 * is removed again, or `orphan` names the one that could not be.
 */
export async function openPromoInvoice(
  input: {
    userId: string
    email: string
    plan: BrCheckoutPlan
    /** The full-price plan the subscription renews on. */
    renewal: BrCheckoutPlan
    /** The account's Asaas customer, when it has paid through Asaas before. */
    customerId?: string
    /** Who pays, for an account without an Asaas customer. */
    payer?: PromoPayer
    /** Today in the Asaas billing calendar (`YYYY-MM-DD`): the first invoice is due now. */
    dueDate: string
    successUrl: string
  },
  deps: RailDeps,
): Promise<PromoInvoice> {
  if (!input.plan.asaasCycle) throw new PromoInvoiceError('plan-without-cycle')
  const rule = { dueDate: input.dueDate, monthly: input.plan.asaasCycle === 'MONTHLY' }
  const promoCents = Math.round(input.plan.amount * 100)
  const renewalCents = Math.round(input.renewal.amount * 100)
  let customerId = input.customerId
  if (!customerId) {
    if (!input.payer) throw new PromoInvoiceError('payer-missing', { payer: true })
    customerId = await createCustomer(deps, { userId: input.userId, email: input.email, payer: input.payer })
  }
  const subscriptionId = await createSubscription(deps, {
    userId: input.userId, customerId, plan: input.plan, dueDate: input.dueDate, successUrl: input.successUrl,
  })
  try {
    const { first: invoice } = await firstInvoices(deps, subscriptionId, rule)
    const paymentId = text(invoice.id)
    const url = asaasPageUrl(invoice.invoiceUrl)
    if (!paymentId || !url) throw new PromoInvoiceError('asaas-first-invoice-without-page')
    if (cents(invoice.value) !== promoCents || !pending(invoice)) {
      throw new PromoInvoiceError('asaas-first-invoice-unexpected', { detail: `status ${String(invoice.status)}` })
    }
    const subscriptionPath = `/subscriptions/${encodeURIComponent(subscriptionId)}`
    const moved = await send(deps, 'PUT', subscriptionPath, {
      value: input.renewal.amount,
      description: input.renewal.itemDescription,
      // The invoice Asaas already generated keeps the promo price; every later one is full price.
      updatePendingPayments: false,
    })
    if (!moved.ok) throw new PromoInvoiceError(`asaas-subscription-update-http-${moved.status}`, { detail: await asaasErrorDetail(moved) })
    // Asaas has changed which update fields it honors before: every price is read back.
    const subscription = await readJson(deps, subscriptionPath, 'asaas-subscription-read')
    if (cents(subscription.value) !== renewalCents) throw new PromoInvoiceError('asaas-subscription-value-unchanged')
    // The invoices are listed again after the price change, not taken from the first read: an
    // invoice Asaas generated in between carries the promo price too. The read that finds the
    // first invoice at the promo price and nothing else below the renewal price is the proof.
    let later: AsaasPayment[] | null = null
    for (let read = 0; read < LATER_INVOICE_READS && !later; read += 1) {
      const now = generatedInvoices(await subscriptionPayments(deps, subscriptionId), rule)
      if (!now || text(now.first.id) !== paymentId || cents(now.first.value) !== promoCents || !pending(now.first)) {
        throw new PromoInvoiceError('asaas-first-invoice-changed', { detail: `status ${String(now?.first.status ?? 'missing')}` })
      }
      const settled = now.later.find((item) => !pending(item))
      if (settled) throw new PromoInvoiceError('asaas-later-invoice-unexpected', { detail: `status ${String(settled.status)}` })
      const promoPriced = now.later.filter((item) => cents(item.value) !== renewalCents)
      if (!promoPriced.length) later = now.later
      else if (read < LATER_INVOICE_READS - 1) for (const item of promoPriced) await moveLaterInvoice(deps, item, input.renewal)
    }
    if (!later) throw new PromoInvoiceError('asaas-later-invoice-value-unchanged')
    // The line to look for after the first real sale of each promo card plan (no sandbox exists for
    // this account): what the buyer pays now, what the subscription holds before that payment and
    // the invoices Asaas had already generated for the months after it.
    console.log('[asaas-promo-invoice] opened', JSON.stringify({
      subscription: subscriptionId,
      plan: input.plan.key,
      renewalPlan: input.renewal.key,
      firstInvoice: promoCents / 100,
      subscriptionValue: renewalCents / 100,
      laterInvoices: later.map((item) => ({ dueDate: dueDay(item), value: item.value })),
      nextDueDate: text(subscription.nextDueDate) ?? null,
    }))
    return { subscriptionId, paymentId, customerId, url }
  } catch (error) {
    const failure = error instanceof PromoInvoiceError
      ? error
      : new PromoInvoiceError(error instanceof Error ? error.message : 'promo-invoice-failed')
    if (!(await removeSubscription(deps, subscriptionId))) failure.orphan = subscriptionId
    throw failure
  }
}

/**
 * Closes an invoice opened here that nobody paid: its subscription is removed, and Asaas removes
 * the pending invoice with it. `paid` when a payment exists or is being processed: the
 * subscription stays, and the webhook grants it. Throws when Asaas cannot be read or refuses.
 */
export async function closePromoInvoice(subscriptionId: string, deps: RailDeps): Promise<'closed' | 'paid'> {
  const settled = (payments: AsaasPayment[]) =>
    payments.some((payment) => !UNPAID_STATUSES.has(String(payment.status).toUpperCase()))
  if (settled(await subscriptionPayments(deps, subscriptionId))) return 'paid'
  const response = await send(deps, 'DELETE', `/subscriptions/${encodeURIComponent(subscriptionId)}`)
  if (!response.ok && response.status !== 404) throw new Error(`asaas-subscription-delete-http-${response.status}`)
  // A card approved in the instant of the removal keeps its invoice: that payment still counts.
  return settled(await subscriptionPayments(deps, subscriptionId)) ? 'paid' : 'closed'
}
