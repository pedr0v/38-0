import { BR_CHECKOUT_PLANS, brPlanList, type BrCheckoutPlan } from './brPlans.ts'
import { payerNameComplete } from './payerName.ts'
import { NOT_AN_ERROR, errorMessage } from './errorLabel.ts'

/** Every plan Woovi charges. PIX is the only method Woovi handles. */
export type WooviPlanKey =
  | 'pix'
  | 'pix-recurring'
  | 'patron-upgrade-pix'
  | 'patron-pix'
  | 'patron-pix-recurring'
  | 'patron-pix-lifetime-member'
  | 'patron-pix-recurring-lifetime-member'
  | 'gift-pix'
  | 'gift-patron-pix'
  | 'lifetime-member'
  | 'lifetime-patron'
  | 'patron-pix-annual'
  | 'black-2026-member-annual-pix'
  | 'black-2026-patron-annual-pix'
  | 'black-2026-patron-upgrade-pix'

export type WooviPlan = BrCheckoutPlan & { key: WooviPlanKey }
export type WooviRecord = Record<string, unknown>

export const WOOVI_PLAN_KEYS: readonly WooviPlanKey[] = [
  'pix',
  'pix-recurring',
  'patron-upgrade-pix',
  'patron-pix',
  'patron-pix-recurring',
  'patron-pix-lifetime-member',
  'patron-pix-recurring-lifetime-member',
  'gift-pix',
  'gift-patron-pix',
  'lifetime-member',
  'lifetime-patron',
  'patron-pix-annual',
  'black-2026-member-annual-pix',
  'black-2026-patron-annual-pix',
  'black-2026-patron-upgrade-pix',
]

export function wooviPlanList(): WooviPlan[] {
  return brPlanList().filter((plan): plan is WooviPlan =>
    WOOVI_PLAN_KEYS.includes(plan.key as WooviPlanKey))
}

/** Centavos the provider must report for a paid charge of the given kind. */
function wooviAmountsInCents(recurring: boolean): Set<number> {
  return new Set(wooviPlanList().filter((plan) => plan.recurring === recurring)
    .map((plan) => Math.round(plan.amount * 100)))
}

/** Fail-open plan inference. The stored checkout attempt stays authoritative. */
export function wooviPlanFromAmount(amount: number, recurring: boolean): WooviPlan | null {
  const cents = Math.round(amount * 100)
  return wooviPlanList().find((plan) => plan.recurring === recurring
    && Math.round(plan.amount * 100) === cents) ?? null
}

export interface WooviAddress {
  zipcode: string
  street: string
  number: string
  neighborhood: string
  city: string
  state: string
  complement: string
  country: 'BR'
}

export interface WooviCustomer {
  name: string
  taxID: string
  email: string
  phone?: string
  /** Woovi creates a PIX Automático payer without an address. One that is sent must be complete. */
  address?: WooviAddress
}

/** The customer field that stops a PIX Automático request, for the form to mark. */
export type WooviCustomerField = 'name' | 'taxId' | 'phone' | 'email'

export interface WooviPaidProof {
  kind: 'one-off' | 'recurring'
  eventType: 'OPENPIX:CHARGE_COMPLETED' | 'PIX_AUTOMATIC_COBR_COMPLETED'
  correlationId: string
  chargeId: string
  subscriptionId?: string
  customerId?: string
  transactionId?: string
  mandateId?: string
  grantKey: string
  amount: number
  paidAt?: string
  installmentNumber?: number
  warnings?: string[]
}

export type WooviPaymentResult =
  | { kind: 'ignored'; eventType: string; providerStatus?: string }
  | { kind: 'invalid'; eventType: string; reason: string; providerStatus?: string }
  | { kind: 'paid'; proof: WooviPaidProof; providerStatus: string }

const PROD_API = 'https://api.woovi.com'
const SANDBOX_API = 'https://api.woovi-sandbox.com'
const OFFICIAL_API_ORIGINS = new Set([PROD_API, SANDBOX_API])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PUBLIC_KEY_TTL_MS = 60 * 60_000
/** How long a Woovi call waits for its answer, at most. */
const WOOVI_API_TIMEOUT_MS = 15_000

function record(value: unknown): WooviRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as WooviRecord : {}
}

export function wooviText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function digits(value: unknown): string | undefined {
  const raw = wooviText(value)
  if (!raw) return undefined
  return raw.replace(/\D/g, '')
}

export function wooviPlan(value: unknown): WooviPlan | null {
  if (typeof value !== 'string') return null
  if (!WOOVI_PLAN_KEYS.includes(value as WooviPlanKey)) return null
  return BR_CHECKOUT_PLANS[value as WooviPlanKey] as WooviPlan
}

export function wooviAttemptId(value: unknown): string | null {
  const id = wooviText(value)
  return id && UUID_RE.test(id) ? id.toLowerCase() : null
}

export function wooviAttemptIdFromKey(value: unknown, userId: string): string | null {
  const parts = wooviText(value)?.split(':') ?? []
  if (parts.length !== 3 || parts[0] !== 'attempt' || parts[1].toLowerCase() !== userId.toLowerCase()) return null
  return wooviAttemptId(parts[2])
}

export function wooviCorrelationId(userId: string, attemptId: string): string {
  if (!UUID_RE.test(userId) || !UUID_RE.test(attemptId)) throw new Error('invalid-correlation-id')
  return `${userId.toLowerCase()}:${attemptId.toLowerCase()}`
}

export function wooviApiBaseUrl(raw: unknown): string | null {
  const value = wooviText(raw) ?? PROD_API
  try {
    const url = new URL(value)
    if (url.pathname !== '/' || url.search || url.hash || !OFFICIAL_API_ORIGINS.has(url.origin)) return null
    return url.origin
  } catch {
    return null
  }
}

function required(value: unknown, max = 160): string | null {
  const result = wooviText(value)
  return result && result.length <= max ? result : null
}

/**
 * The payer's address, only when every part Woovi wants is there: an incomplete address makes Woovi
 * refuse the subscription, and it creates one without any (help center, "Campos obrigatórios para
 * criar um Pix Automático"). So an address with a missing or malformed part is left out, not refused.
 */
function wooviCustomerAddress(value: unknown): WooviAddress | undefined {
  const address = record(value)
  const zipcode = digits(address.zipcode)
  const street = required(address.street, 160)
  const number = required(address.number, 30)
  const neighborhood = required(address.neighborhood, 120)
  const city = required(address.city, 120)
  const state = required(address.state, 2)?.toUpperCase()
  const complementValue = typeof address.complement === 'string' ? address.complement.trim() : ''
  if (!zipcode || zipcode.length !== 8 || !street || !number || !neighborhood || !city || !state) return undefined
  return { zipcode, street, number, neighborhood, city, state, complement: complementValue.slice(0, 160), country: 'BR' }
}

/**
 * The first field that keeps `normalizeWooviCustomer` from building a payer, or null. The name is
 * judged by the document, as the form does (`payerNameComplete`): a full name with a CPF, the
 * registered name of the company with a CNPJ.
 */
export function wooviCustomerProblem(value: unknown, authenticatedEmail: string): WooviCustomerField | null {
  const customer = record(value)
  const name = required(customer.name, 160)
  const taxID = digits(customer.taxID) ?? digits(customer.taxId)
  if (!name || !payerNameComplete(name, taxID)) return 'name'
  if (!taxID || ![11, 14].includes(taxID.length)) return 'taxId'
  const phone = digits(customer.phone)
  if (phone && (phone.length < 10 || phone.length > 15)) return 'phone'
  if (!required(authenticatedEmail, 320)) return 'email'
  return null
}

/**
 * The payer of a PIX Automático: name and CPF/CNPJ from the form, the e-mail of the signed-in
 * account. Phone and address are optional; pages loaded before the short form still send both.
 */
export function normalizeWooviCustomer(value: unknown, authenticatedEmail: string): WooviCustomer | null {
  if (wooviCustomerProblem(value, authenticatedEmail)) return null
  const customer = record(value)
  const phone = digits(customer.phone)
  const address = wooviCustomerAddress(customer.address)
  return {
    name: required(customer.name, 160)!,
    taxID: (digits(customer.taxID) ?? digits(customer.taxId))!,
    email: required(authenticatedEmail, 320)!.toLowerCase(),
    ...(phone ? { phone } : {}),
    ...(address ? { address } : {}),
  }
}

/**
 * `amountBrl` overrides the catalog price. An upgrade is priced per account by SQL, so the charge
 * must carry the amount the claim stored on the attempt, never the catalog literal.
 */
export function wooviChargeBody(
  correlationID: string,
  plan: WooviPlan = BR_CHECKOUT_PLANS.pix as WooviPlan,
  amountBrl?: number,
): WooviRecord {
  const value = Math.round((typeof amountBrl === 'number' && Number.isFinite(amountBrl) ? amountBrl : plan.amount) * 100)
  return { correlationID, value, type: 'DYNAMIC', comment: '38-0' }
}

/**
 * When the first charge of a PIX Automático happens, decided by the server when the checkout opens
 * and kept on its attempt (`billing_attempts.context.recurringStart`).
 *
 * `deferred`: the account still has time it already paid for (a one-off PIX), so the mandate is
 * opened in Woovi's journey 2 (`ONLY_RECURRENCY`): the bank app authorizes it, nothing is charged,
 * and the first charge is generated on `firstChargeAt`, the day that paid period ends.
 *
 * `now`: journey 3, the first charge is paid on approval. With `append` the account had paid time
 * running when the checkout opened, and the payment adds a month after it instead of restarting the
 * clock from the day of the payment (which would charge the remaining days twice).
 */
export type WooviRecurringStart =
  | { mode: 'deferred'; firstChargeAt: string }
  | { mode: 'now'; append: boolean; deferredRefused?: string }

/** A deferred mandate needs its first charge this many days ahead (Woovi wants 3; one day of margin). */
export const WOOVI_DEFERRED_MIN_LEAD_DAYS = 4
/** Under this lead a mandate nobody authorized yet can no longer start on its date: it is closed. */
export const WOOVI_DEFERRED_STALE_LEAD_DAYS = 3
/** A clock this far ahead is the lifetime one (2999-12-31), which never moves. */
const LIFETIME_HORIZON_MS = 20 * 365 * 24 * 3600_000
const DAY_MS = 24 * 3600_000

/**
 * The first charge of a mandate that starts after the paid period: the end of that period, which
 * is the clock minus its grace days. Null when the clock is unknown, is the lifetime one, or that
 * day is less than WOOVI_DEFERRED_MIN_LEAD_DAYS ahead. Mirrored by `pixAutoFirstChargeAt` in
 * src/pixAutoRenewal.ts (tests/woovi-deferred-mandate.test.ts compares the two).
 */
export function wooviDeferredFirstCharge(clockEnd: unknown, now = new Date()): string | null {
  const end = typeof clockEnd === 'string' ? Date.parse(clockEnd) : NaN
  if (!Number.isFinite(end) || end - now.getTime() > LIFETIME_HORIZON_MS) return null
  const firstCharge = end - WOOVI_RECURRING_GRACE_DAYS * DAY_MS
  return firstCharge >= now.getTime() + WOOVI_DEFERRED_MIN_LEAD_DAYS * DAY_MS
    ? new Date(firstCharge).toISOString()
    : null
}

/**
 * Whether the store subscription of an account may still charge. Mirrors the SQL
 * `membership_store_subscription_renews` (0184), which the grant asks by the same account:
 * `native_store_platform` alone says nothing, because it stays set after the subscription ended.
 * tests/deno/pixAutomaticFirstPaymentDb.ts compares the two.
 */
export function wooviStoreRenews(profile: WooviRecord | null | undefined, now = new Date()): boolean {
  const row = record(profile)
  const ahead = (value: unknown) => Date.parse(wooviText(value) ?? '') > now.getTime()
  const member = row.paid === true && (!wooviText(row.paid_until) || ahead(row.paid_until))
  if (!member || !ahead(row.native_subscription_expires_at)) return false
  if (row.native_store_platform === 'apple') return row.native_subscription_status !== 'revoked'
  return row.native_store_platform === 'google' && row.native_subscription_renews !== false
}

/** What `wooviRecurringStartFor` reads of the profile. */
export const WOOVI_START_COLUMNS = 'paid,paid_until,patron_until,asaas_subscription_id,asaas_canceled,abacatepay_subscription_id,abacatepay_canceled,native_store_platform,native_subscription_status,native_subscription_renews,native_subscription_expires_at'

/**
 * How a new PIX Automático of `plan` starts for this account.
 *
 * The clock is the one of the plan's tier (`patron_until` for Patrono, `paid_until` for Membro). It
 * counts only while it runs, is not the lifetime clock, and no other rail renews it: a card
 * subscription or a store subscription keeps paying for that time, so nothing is appended to it.
 * When this mandate ends that card subscription, its first installment tells the grant so, and the
 * days already paid on the card stay (`cardEndsWithMandate`, 0278).
 * `requested` is the page asking for the start after the paid period; a page loaded before this
 * rule never asks, and gets the charge on approval it knows how to show (with the month appended).
 */
export function wooviRecurringStartFor(
  profile: WooviRecord | null | undefined,
  plan: WooviPlan,
  options: { requested: boolean; deferralEnabled: boolean; now?: Date },
): WooviRecurringStart {
  const now = options.now ?? new Date()
  const row = record(profile)
  const clockEnd = wooviText(plan.tier === 'patron' ? row.patron_until : row.paid_until)
  const end = clockEnd ? Date.parse(clockEnd) : NaN
  const running = Number.isFinite(end) && end > now.getTime() && end - now.getTime() <= LIFETIME_HORIZON_MS
  const otherRail = (!!wooviText(row.asaas_subscription_id) && row.asaas_canceled !== true)
    || (!!wooviText(row.abacatepay_subscription_id) && row.abacatepay_canceled !== true)
    || wooviStoreRenews(row, now)
  if (!running || otherRail) return { mode: 'now', append: false }
  const firstChargeAt = options.requested && options.deferralEnabled ? wooviDeferredFirstCharge(clockEnd, now) : null
  return firstChargeAt ? { mode: 'deferred', firstChargeAt } : { mode: 'now', append: true }
}

/** The start the checkout stored on its attempt, or null (an attempt from before the rule). */
export function wooviRecurringStartOf(context: unknown): WooviRecurringStart | null {
  const start = record(record(context).recurringStart)
  if (start.mode === 'deferred') {
    const firstChargeAt = wooviText(start.firstChargeAt)
    return firstChargeAt && Number.isFinite(Date.parse(firstChargeAt)) ? { mode: 'deferred', firstChargeAt } : null
  }
  if (start.mode === 'now') {
    const refused = wooviText(start.deferredRefused)
    return { mode: 'now', append: start.append === true, ...(refused ? { deferredRefused: refused } : {}) }
  }
  return null
}

/**
 * The payment date of a PIX Automático installment. The grant records it and the tax invoice proves
 * it again from Woovi's API, so both read it here.
 *
 * Woovi creates the next installment with the subscription (installment 2) or when the previous one
 * is paid (3 onward), so only the first one, paid on approval, is paid about when it is created. A
 * renewal, or an installment without a number, is dated by its charge date; its access never comes
 * from a payload date (0182). A mandate that starts after the paid period (`start`) also creates its
 * first installment weeks before charging it, so that one goes by the charge date too.
 */
export function wooviInstallmentPaidAt(value: unknown, start: WooviRecurringStart | null = null): string | undefined {
  const installment = record(value)
  const chargeDate = wooviText(installment.dateGenerateCharge)
  return finiteNumber(installment.installmentNumber) === 1 && start?.mode !== 'deferred'
    ? wooviText(installment.createdAt) ?? chargeDate
    : chargeDate
}

/** True when a payment of this checkout adds its month after the running period. */
export function wooviStartAppends(start: WooviRecurringStart | null): boolean {
  return start?.mode === 'deferred' || (start?.mode === 'now' && start.append)
}

/** A deferred mandate nobody authorized whose first charge is too close to still start on its date. */
export function wooviDeferredStartStale(start: WooviRecurringStart | null, now = new Date()): boolean {
  return start?.mode === 'deferred'
    && Date.parse(start.firstChargeAt) - now.getTime() < WOOVI_DEFERRED_STALE_LEAD_DAYS * DAY_MS
}

/** What the page is told about the start. Never the reason of a refusal. */
export function wooviPublicStart(start: WooviRecurringStart): WooviRecord {
  return start.mode === 'deferred'
    ? { mode: 'deferred', firstChargeAt: start.firstChargeAt }
    : { mode: 'now', append: start.append }
}

export function wooviSubscriptionBody(
  correlationID: string,
  customer: WooviCustomer,
  now = new Date(),
  plan: WooviPlan = BR_CHECKOUT_PLANS['pix-recurring'] as WooviPlan,
  /** The day of the first charge of a mandate that starts after the paid period (journey 2). */
  firstChargeAt?: string,
): WooviRecord {
  return {
    name: '38-0 mensal',
    value: Math.round(plan.amount * 100),
    customer,
    correlationID,
    comment: '38-0 mensal',
    frequency: 'MONTHLY',
    type: 'PIX_RECURRING',
    pixRecurringOptions: {
      // Journey 2 registers the mandate and charges nothing at the authorization; journey 3 pays
      // the first installment on approval (Woovi docs, "Início no mês seguinte").
      journey: firstChargeAt ? 'ONLY_RECURRENCY' : 'PAYMENT_ON_APPROVAL',
      retryPolicy: 'THREE_RETRIES_7_DAYS',
    },
    // Journey 3 accepts the current ISO instant. This avoids guessing which calendar timezone the
    // provider applies at the UTC/Brazil boundary; the sandbox still needs to verify that boundary.
    // Journey 2 takes the full ISO date of the first charge, which becomes the day of the next ones.
    dayGenerateCharge: firstChargeAt ?? now.toISOString(),
    dayDue: 3,
  }
}

export class WooviApiError extends Error {
  constructor(public status: number, message: string, public providerError?: string) {
    super(message)
  }

  get diagnostic(): string {
    return `${this.message} (HTTP ${this.status})${this.providerError ? `: ${this.providerError}` : ''}`
  }
}

function providerErrorSummary(payload: WooviRecord): string | undefined {
  const value = wooviText(payload.error) ?? wooviText(payload.message) ?? wooviText(record(payload.error).message)
  return value?.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, '[id]')
    .replace(/\b\d[\d.()/ -]{6,}\d\b/g, '[number]')
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, '[redacted]')
    .slice(0, 400)
}

/**
 * Woovi answered the request that creates a subscription (the POST) with HTTP 400: it refused what
 * was sent and created nothing. A 400 of the read that comes before the create says nothing about
 * the payer, so it stays a plain `WooviApiError`.
 */
export class WooviCreateRefusedError extends WooviApiError {}

export function isWooviSubscriptionNotFound(error: unknown): boolean {
  if (!(error instanceof WooviApiError)) return false
  if (error.status === 404) return true
  if (error.status !== 400) return false
  const reason = error.providerError?.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
  return reason === 'assinatura nao encontrada' || reason === 'subscription not found'
}

export async function wooviCreateOrResumeSubscription(
  apiUrl: string,
  appId: string,
  body: WooviRecord,
  fetchImpl: typeof fetch = fetch,
): Promise<WooviRecord> {
  const correlationID = wooviText(body.correlationID)
  if (!correlationID) throw new WooviApiError(400, 'invalid-woovi-correlation-id')
  try {
    return await wooviApiRequest(apiUrl, appId, `/api/v1/subscriptions/${encodeURIComponent(correlationID)}`, {}, fetchImpl)
  } catch (error) {
    // Production Woovi returns HTTP 400 for this specific absence. Other errors must
    // keep the attempt resumable without risking a second subscription.
    if (!isWooviSubscriptionNotFound(error)) throw error
    try {
      return await wooviApiRequest(apiUrl, appId, '/api/v1/subscriptions', {
        method: 'POST', body: JSON.stringify(body),
      }, fetchImpl)
    } catch (createError) {
      if (!(createError instanceof WooviApiError) || createError.status !== 400) throw createError
      throw new WooviCreateRefusedError(400, createError.message, createError.providerError)
    }
  }
}

/** The little of a Supabase client the mandate write needs. */
type WooviRpcDb = {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data?: unknown; error?: { code?: string; message?: string } | null }>
}

export type DeferredMandateOutcome = 'bound' | 'not-deferred' | 'not-approved' | 'kept' | 'failed'

/**
 * A mandate that starts after the paid period was approved in the bank: no payment exists yet, so
 * no grant will carry it onto the profile. This records it there (`bind_woovi_mandate`, 0222),
 * moving no clock. The webhook, the status poll and the reconcile all call it; the SQL keeps the
 * write idempotent, never takes the place of another running mandate and never puts back one the
 * account canceled (`kept`). It never throws: a failed write is logged and the next caller repeats it.
 */
export async function bindDeferredWooviMandate(
  db: WooviRpcDb,
  input: {
    attempt: WooviRecord | null
    subscriptionId: string | undefined
    customerId?: string
    /** `pixRecurring.status` of the subscription: only `APPROVED` is an authorized mandate. */
    mandateStatus: string | undefined
  },
): Promise<DeferredMandateOutcome> {
  const start = wooviRecurringStartOf(input.attempt?.context)
  if (start?.mode !== 'deferred') return 'not-deferred'
  if (input.mandateStatus?.toUpperCase() !== 'APPROVED') return 'not-approved'
  const userId = wooviText(input.attempt?.user_id)
  const subscriptionId = input.subscriptionId ?? wooviText(input.attempt?.subscription_id)
  if (!userId || !subscriptionId) return 'failed'
  try {
    const { data, error } = await db.rpc('bind_woovi_mandate', {
      p_user_id: userId,
      p_subscription_id: subscriptionId,
      p_customer_id: input.customerId ?? wooviText(input.attempt?.customer_id) ?? null,
      p_first_charge_at: start.firstChargeAt,
    })
    if (error) {
      console.error('[woovi-deferred-mandate] bind failed', error.code ?? 'unknown')
      return 'failed'
    }
    if (data !== true) {
      console.warn('[woovi-deferred-mandate] approved mandate not bound: the account has another one or canceled this one')
      return 'kept'
    }
    return 'bound'
  } catch (error) {
    console.error('[woovi-deferred-mandate] bind failed', errorMessage(error))
    return 'failed'
  }
}

/** A filtered update, awaited for its error. */
interface WooviFilteredUpdate extends PromiseLike<{ error: { code?: string } | null }> {
  eq(column: string, value: string): WooviFilteredUpdate
  in(column: string, values: string[]): WooviFilteredUpdate
}

/** The little of a Supabase client the close of an unauthorized mandate needs. */
interface WooviAttemptDb extends WooviRpcDb {
  from(table: string): { update(values: Record<string, unknown>): WooviFilteredUpdate }
}

/**
 * Records on the profile that this mandate ended, when it is the one the profile holds: the next one
 * paid then takes its place. It moves no clock and never touches another mandate. A failed write is
 * only logged: the last read queued for a mandate closed for another plan repeats it.
 */
export async function markWooviMandateCanceled(db: WooviRpcDb, userId: string, subscriptionId: string): Promise<void> {
  const { error } = await db.rpc('mark_woovi_subscription_canceled', {
    p_user_id: userId, p_subscription_id: subscriptionId,
  })
  if (error) console.error('[woovi-mandate] ended mandate not marked on the profile', error.code ?? 'unknown')
}

/**
 * Why a mandate nobody authorized is closed; the attempt keeps it in `error`.
 * - `deferred-start-stale`: it was to start after the paid period and ran out of time (see
 *   `wooviDeferredStartStale`). Woovi could no longer charge it on its date, and an authorization now
 *   might put the first charge a month later, leaving the member without access in between.
 * - `plan-switched`: the account asked for a PIX Automático of another plan.
 */
export type WooviMandateCloseReason = 'deferred-start-stale' | 'plan-switched'

const MANDATE_CLOSED_LOG: Record<WooviMandateCloseReason, string> = {
  'deferred-start-stale': '[woovi-deferred-mandate] closed a mandate nobody authorized before its start',
  'plan-switched': '[woovi-mandate] closed a mandate nobody authorized: another plan was asked for',
}

const MANDATE_CANCELED = ['CANCELED', 'CANCELLED']
const MANDATE_ENDED = [...MANDATE_CANCELED, 'REJECTED']

/** Whether an attempt holds a mandate that was canceled at Woovi: its code can never be authorized. */
export function wooviMandateClosed(
  attempt: { status?: unknown; provider_status?: unknown } | null | undefined,
): boolean {
  return attempt?.status === 'canceled'
    && MANDATE_CANCELED.includes(wooviText(attempt.provider_status)?.toUpperCase() ?? '')
}

/**
 * Whether a checkout ended the mandate of an attempt (`closeStaleWooviMandate`). `wooviMandateClosed`
 * is not enough to say so about a mandate that was just paid: the event of one canceled installment
 * leaves the same two statuses on the attempt while the mandate goes on charging.
 */
export function wooviMandateClosedByCheckout(
  attempt: { status?: unknown; provider_status?: unknown; error?: unknown } | null | undefined,
): boolean {
  return wooviMandateClosed(attempt) && Object.keys(MANDATE_CLOSED_LOG).includes(wooviText(attempt?.error) ?? '')
}

// `EXPIRED` is not an end: it only says that one installment expired.
export function wooviMandateEnded(subscription: WooviRecord): boolean {
  return [...MANDATE_ENDED, 'INACTIVE'].includes(wooviText(subscription.status)?.toUpperCase() ?? '')
    || MANDATE_ENDED.includes(wooviText(record(subscription.pixRecurring).status)?.toUpperCase() ?? '')
}

/**
 * Ends a mandate nobody authorized (`reason` says why). Woovi is asked first: a mandate approved
 * meanwhile is kept (`approved`, the caller records it). Otherwise it is canceled there and its
 * attempt closes, so the account can open a new checkout.
 * `failed`: Woovi did not answer; no second mandate may be opened.
 */
export async function closeStaleWooviMandate(
  db: WooviAttemptDb,
  apiUrl: string,
  appId: string,
  input: { userId: string; attemptKey: string; correlationId: string; reason: WooviMandateCloseReason },
  fetchImpl: typeof fetch = fetch,
): Promise<{ outcome: 'closed' | 'failed' } | { outcome: 'approved'; subscription: WooviRecord }> {
  const { reason } = input
  const switched = reason === 'plan-switched'
  const path = `/api/v1/subscriptions/${encodeURIComponent(input.correlationId)}`
  const saveTarget = async (values: Record<string, unknown>) => {
    const { error } = await db.from('woovi_reconcile_targets')
      .update({ ...values, updated_at: new Date().toISOString() })
      .eq('correlation_id', input.correlationId).eq('user_id', input.userId)
    if (error) console.warn('[woovi-mandate] reconcile target not saved', reason, error.code ?? 'unknown')
  }
  // A code replaced by another plan's could be paid until this moment, so the reconciler reads it
  // once more: a payment that crossed the close still becomes access.
  const queueRead = () => saveTarget({ state: 'active', next_reconcile_at: new Date().toISOString(), last_error: null })
  let subscriptionId: string | undefined
  try {
    let open = true
    try {
      const payload = await wooviApiRequest(apiUrl, appId, path, {}, fetchImpl)
      const subscription = record(payload.subscription)
      subscriptionId = wooviText(subscription.globalID)
      open = !wooviMandateEnded(subscription)
      if (open) {
        let approved = wooviText(record(subscription.pixRecurring).status)?.toUpperCase() === 'APPROVED'
        if (!approved && switched && subscriptionId) {
          const installments = await wooviApiRequest(
            apiUrl, appId, `/api/v1/subscriptions/${encodeURIComponent(subscriptionId)}/installments`, {}, fetchImpl,
          )
          approved = wooviInstallments(installments).some(wooviInstallmentPaid)
        }
        if (approved) {
          if (switched) await queueRead()
          return { outcome: 'approved', subscription }
        }
      }
    } catch (error) {
      if (!isWooviSubscriptionNotFound(error)) throw error
      open = false
    }
    if (open) await wooviApiRequest(apiUrl, appId, `${path}/cancel`, { method: 'PUT' }, fetchImpl)
  } catch (error) {
    console.error('[woovi-mandate] mandate not closed', reason,
      error instanceof WooviApiError ? error.diagnostic : NOT_AN_ERROR)
    return { outcome: 'failed' }
  }
  // An event may have moved the attempt to `canceled` or `rejected` since it was read. The reason is
  // stored over those too: a payment that crossed the close is told apart by it.
  const { error: attemptError } = await db.from('billing_attempts').update({
    status: 'canceled', provider_status: 'CANCELED', error: reason, updated_at: new Date().toISOString(),
  }).eq('provider', 'woovi').eq('attempt_key', input.attemptKey).eq('user_id', input.userId)
    .in('status', ['started', 'error', 'canceled', 'rejected'])
  if (attemptError) {
    console.error('[woovi-mandate] attempt not closed', reason, attemptError.code ?? 'unknown')
    return { outcome: 'failed' }
  }
  // A payment granted before the reason was stored left the profile on this mandate as running.
  if (subscriptionId) await markWooviMandateCanceled(db, input.userId, subscriptionId)
  await (switched ? queueRead() : saveTarget({ state: 'canceled', next_reconcile_at: null }))
  console.log(MANDATE_CLOSED_LOG[reason])
  return { outcome: 'closed' }
}

export async function wooviApiRequest(
  apiUrl: string,
  appId: string,
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
  // A caller with less time than this left gives what it has (a bounded round of a worker).
  timeoutMs = WOOVI_API_TIMEOUT_MS,
): Promise<WooviRecord> {
  const base = wooviApiBaseUrl(apiUrl)
  if (!base || !wooviText(appId)) throw new WooviApiError(500, 'woovi-not-configured')
  if (!path.startsWith('/api/v1/')) throw new WooviApiError(500, 'woovi-invalid-api-path')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(1, Math.min(WOOVI_API_TIMEOUT_MS, timeoutMs)))
  try {
    const response = await fetchImpl(`${base}${path}`, {
      ...init,
      headers: { Authorization: appId, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      signal: controller.signal,
    })
    const payload = record(await response.json().catch(() => ({})))
    if (!response.ok) {
      throw new WooviApiError(response.status, 'woovi-api-error', providerErrorSummary(payload))
    }
    return payload
  } catch (error) {
    if (error instanceof WooviApiError) throw error
    throw new WooviApiError(502, error instanceof Error && error.name === 'AbortError' ? 'woovi-api-timeout' : 'woovi-api-unavailable')
  } finally {
    clearTimeout(timeout)
  }
}

export function wooviCheckoutDetails(plan: WooviPlan, payload: unknown): {
  providerId: string
  customerId?: string
  brCode: string
  qrCodeImage?: string
  providerStatus: string
  expiresAt?: string
} | null {
  const root = record(payload)
  const entity = !plan.recurring ? record(root.charge) : record(root.subscription)
  const recurring = record(entity.pixRecurring)
  const customer = record(entity.customer)
  const providerId = wooviText(entity.globalID)
  const brCode = !plan.recurring ? wooviText(entity.brCode) : wooviText(recurring.emv)
  if (!providerId || !brCode) return null
  return {
    providerId,
    customerId: wooviText(customer.globalID) ?? wooviText(customer.id),
    brCode,
    qrCodeImage: !plan.recurring ? wooviText(entity.qrCodeImage) : undefined,
    providerStatus: wooviText(entity.status) ?? (!plan.recurring ? 'ACTIVE' : 'CREATED'),
    expiresAt: !plan.recurring ? wooviText(entity.expiresDate) : undefined,
  }
}

function stableOneOffId(root: WooviRecord, charge: WooviRecord): string | undefined {
  const pix = record(root.pix)
  const paymentPix = record(record(charge.paymentMethods).pix)
  return wooviText(charge.globalID) ?? wooviText(charge.transactionID) ?? wooviText(pix.globalID)
    ?? wooviText(pix.transactionID) ?? wooviText(paymentPix.transactionID) ?? wooviText(paymentPix.txId)
}

/**
 * `expectedOneOffCents` adds the amount stored on the checkout attempt to the accepted set. A
 * pro-rata upgrade is priced per account, so its amount is not a catalog literal.
 */
export function wooviPaymentResult(value: unknown, expectedOneOffCents?: number): WooviPaymentResult {
  const root = record(value)
  const eventType = wooviText(root.event) ?? ''
  if (eventType === 'OPENPIX:CHARGE_COMPLETED') {
    const charge = record(root.charge)
    const status = wooviText(charge.status)?.toUpperCase()
    const correlationId = wooviText(charge.correlationID)
    const chargeId = stableOneOffId(root, charge)
    const value = finiteNumber(charge.value)
    const oneOffAmounts = wooviAmountsInCents(false)
    if (typeof expectedOneOffCents === 'number' && Number.isInteger(expectedOneOffCents) && expectedOneOffCents > 0) {
      oneOffAmounts.add(expectedOneOffCents)
    }
    // Journey 3 is documented to emit its own COBR_COMPLETED event. If the provider also emits a
    // generic recurring-price charge event, acknowledge it without granting or forcing retries.
    if (value !== undefined && !oneOffAmounts.has(value) && wooviAmountsInCents(true).has(value)
      && status === 'COMPLETED' && correlationId && chargeId) {
      return { kind: 'ignored', eventType, providerStatus: status }
    }
    if (status !== 'COMPLETED' || value === undefined || !oneOffAmounts.has(value) || !correlationId || !chargeId) {
      return { kind: 'invalid', eventType, reason: 'invalid-completed-charge', providerStatus: status }
    }
    return {
      kind: 'paid',
      providerStatus: status,
      proof: {
        kind: 'one-off', eventType, correlationId, chargeId, grantKey: `charge:${chargeId}`,
        amount: value / 100, paidAt: wooviText(charge.paidAt), transactionId: wooviText(charge.transactionID),
        customerId: wooviText(record(charge.customer).globalID) ?? wooviText(record(charge.customer).id),
      },
    }
  }
  if (eventType === 'PIX_AUTOMATIC_COBR_COMPLETED') {
    const cobr = record(root.cobr)
    const status = wooviText(root.status)?.toUpperCase()
    const cobrStatus = wooviText(cobr.status)?.toUpperCase()
    const correlationId = wooviText(root.correlationID)
    const chargeId = wooviText(root.globalID)
    const subscriptionId = wooviText(root.paymentSubscriptionGlobalID)
    const value = finiteNumber(root.value)
    if (value === undefined || !wooviAmountsInCents(true).has(value) || !correlationId || !chargeId || !subscriptionId) {
      return { kind: 'invalid', eventType, reason: 'invalid-completed-installment', providerStatus: status }
    }
    const warnings = [
      status && status !== 'COMPLETED' ? 'status-mismatch' : undefined,
      cobrStatus && cobrStatus !== 'COMPLETED' ? 'cobr-status-mismatch' : undefined,
      finiteNumber(cobr.value) !== undefined && finiteNumber(cobr.value) !== value ? 'cobr-value-mismatch' : undefined,
    ].filter((warning): warning is string => !!warning)
    return {
      kind: 'paid',
      providerStatus: status ?? cobrStatus ?? 'COMPLETED',
      proof: {
        kind: 'recurring', eventType, correlationId, chargeId, subscriptionId,
        transactionId: wooviText(cobr.endToEndId) ?? wooviText(cobr.identifierId),
        mandateId: wooviText(cobr.recurrencyId), grantKey: `installment:${chargeId}`, amount: value / 100,
        paidAt: wooviInstallmentPaidAt(root),
        installmentNumber: finiteNumber(root.installmentNumber),
        warnings,
      },
    }
  }
  return {
    kind: 'ignored',
    eventType,
    providerStatus: wooviText(root.status) ?? wooviText(record(root.charge).status) ?? wooviText(record(root.pixRecurring).status),
  }
}

function validDate(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? parsed : fallback
}

function addUtcMonth(date: Date): Date {
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  const day = date.getUTCDate()
  const lastDay = new Date(Date.UTC(year, month + 2, 0)).getUTCDate()
  return new Date(Date.UTC(year, month + 1, Math.min(day, lastDay), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds()))
}

/** Days of access a Pix Automático month keeps after its next charge date. Mirrored in SQL (0182). */
export const WOOVI_RECURRING_GRACE_DAYS = 3

export function wooviRecurringPeriod(paidAt: string | undefined, now = new Date()): { renewsAt: string; paidUntil: string } {
  const paid = validDate(paidAt, now)
  const renews = addUtcMonth(paid)
  return {
    renewsAt: renews.toISOString(),
    paidUntil: new Date(renews.getTime() + WOOVI_RECURRING_GRACE_DAYS * 24 * 3600_000).toISOString(),
  }
}

export function wooviInstallments(payload: unknown): WooviRecord[] {
  const root = record(payload)
  const data = record(root.data)
  const values = Array.isArray(root.installments) ? root.installments
    : Array.isArray(data.installments) ? data.installments
      : Array.isArray(root.charges) ? root.charges
        : []
  return values.map(record)
}

/** Whether an installment of a mandate was paid. */
export function wooviInstallmentPaid(installment: WooviRecord): boolean {
  return wooviText(installment.status)?.toUpperCase() === 'COMPLETED'
    || wooviText(record(installment.cobr).status)?.toUpperCase() === 'COMPLETED'
}

function decodeBase64(value: string): Uint8Array | null {
  try {
    const binary = atob(value.replace(/\s/g, ''))
    return Uint8Array.from(binary, (char) => char.charCodeAt(0))
  } catch {
    return null
  }
}

function pemDer(pem: string): Uint8Array | null {
  return decodeBase64(pem.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----/g, ''))
}

function ownedBuffer(value: Uint8Array): ArrayBuffer {
  return Uint8Array.from(value).buffer
}

async function verifyRsa(rawBody: Uint8Array, signature: string, pem: string): Promise<boolean> {
  const der = pemDer(pem)
  const decodedSignature = decodeBase64(signature)
  if (!der || !decodedSignature) return false
  try {
    const key = await crypto.subtle.importKey('spki', ownedBuffer(der), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, ownedBuffer(decodedSignature), ownedBuffer(rawBody))
  } catch {
    return false
  }
}

async function verifyLegacyHmac(rawBody: Uint8Array, signature: string, secret: string): Promise<boolean> {
  const decoded = decodeBase64(signature)
  if (!decoded) return false
  try {
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
    const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, ownedBuffer(rawBody)))
    if (expected.length !== decoded.length) return false
    let diff = 0
    for (let index = 0; index < expected.length; index++) diff |= expected[index] ^ decoded[index]
    return diff === 0
  } catch {
    return false
  }
}

interface PublicKeyCache { keys: string[]; expiresAt: number }
const keyCache = new Map<string, PublicKeyCache>()

async function publicKeys(apiUrl: string, fetchImpl: typeof fetch): Promise<string[]> {
  const cached = keyCache.get(apiUrl)
  if (cached && cached.expiresAt > Date.now()) return cached.keys
  try {
    const response = await fetchImpl(`${apiUrl}/api/v1/webhook/public-keys`)
    const payload = record(await response.json().catch(() => ({})))
    if (!response.ok || !Array.isArray(payload.public_keys)) throw new Error('public-keys-unavailable')
    const keys = payload.public_keys.map((entry) => wooviText(record(entry).key)).filter((key): key is string => !!key)
    if (!keys.length) throw new Error('public-keys-empty')
    keyCache.set(apiUrl, { keys, expiresAt: Date.now() + PUBLIC_KEY_TTL_MS })
    return keys
  } catch {
    if (cached?.keys.length) return cached.keys
    return []
  }
}

export async function verifyWooviWebhook(
  rawBody: Uint8Array,
  headers: Headers,
  options: { apiUrl: string; webhookSecret?: string; fetchImpl?: typeof fetch },
): Promise<boolean> {
  const rsaSignature = wooviText(headers.get('x-webhook-signature'))
  if (rsaSignature) {
    const keys = await publicKeys(options.apiUrl, options.fetchImpl ?? fetch)
    for (const key of keys) if (await verifyRsa(rawBody, rsaSignature, key)) return true
    return false
  }
  const legacySignature = wooviText(headers.get('x-openpix-signature'))
  return !!legacySignature && !!wooviText(options.webhookSecret)
    && await verifyLegacyHmac(rawBody, legacySignature, options.webhookSecret!)
}
