// What Asaas holds for the trial checkouts, next to what the site recorded (the trial itself is in
// `_shared/memberTrial.ts`).
//
// Maintenance only (asaas-admin-reconcile, service role), and it only reads: GETs at Asaas and
// selects in the database. A trial starts when the server finds the first charge of the checkout by
// its `checkoutSession`. Asaas documents that field on the charge AND on the subscription
// (GET /v3/payments, GET /v3/subscriptions) but not which of the two it fills when a recurring
// checkout is first charged days later, nor whether the charge exists by then. This read answers it:
// it takes every subscription created since a day and says which field, if any, leads back to the
// checkout that opened it, whether it has a charge, and whether a trial came of it. The checkouts
// with no trial (`otherCheckout`) are the control group: they show what Asaas fills on a checkout
// that charges at once.
//
// Nothing that names anyone leaves this module: counts, and keyed digests (`callDigest`) that only
// compare inside one answer. No id, name, document, e-mail, card or address is returned, and the
// webhooks come out as their state and their event names.
//
// What could not be read is `null` or is named in `notRead`, never a zero.
import { asaasText, type AsaasPayment } from './asaasPayments.ts'
import type { BillingDbClient, BillingDbResult } from './billing.ts'
import { asaasGet, callDigest } from './doubleCharge.ts'
import {
  TRIAL_DAYS,
  TRIAL_REFUSED_EVENT,
  TRIAL_STARTED_EVENT,
  TRIAL_SWEEP_KEY,
  TRIAL_UNEXPECTED_EVENT,
  trialOf,
} from './memberTrial.ts'
import type { RailDeps } from './membershipRails.ts'

type Row = Record<string, unknown>

const DAY_MS = 86_400_000
const PAGE = 100
const DB_PAGE = 1000
/** The longest list of subscriptions one answer carries; the counts always cover all of them. */
const LISTED_MAX = 200
const OPEN_STATUSES = new Set(['PENDING', 'OVERDUE'])
/** The status values Asaas documents for a subscription. Any other comes out as `other`. */
const SUBSCRIPTION_STATUSES = new Set(['ACTIVE', 'EXPIRED', 'INACTIVE'])
/**
 * The site's webhook, as its URL ends. The host is not compared: the address registered at Asaas may
 * be a domain of its own, not `SUPABASE_URL`, and the live webhook would then read as missing.
 */
const WEBHOOK_PATH = '/functions/v1/asaas-webhook'
/** The events that can tell the site a trial checkout was completed. */
type TrialEvent = 'CHECKOUT_PAID' | 'SUBSCRIPTION_CREATED' | 'PAYMENT_CREATED'

/** The selects this read needs beyond `BillingDbSelect`: since a day, page by page. */
export interface PagedSelect extends PromiseLike<BillingDbResult<Row[]>> {
  eq: (column: string, value: unknown) => PagedSelect
  gte: (column: string, value: unknown) => PagedSelect
  order: (column: string, options?: Record<string, unknown>) => PagedSelect
  range: (from: number, to: number) => PagedSelect
}

type Link = 'subscriptionCheckout' | 'chargeCheckout' | 'externalReference'
type GroupName = 'trialCheckout' | 'otherCheckout' | 'noCheckout'
type TrialState = 'started' | 'refused' | 'unexpected' | 'none'

export interface TrialCheckoutGroup {
  subscriptions: number
  /** Removed at Asaas. They stay in every other count but the two of an open charge and no trial. */
  deleted: number
  withCheckoutSession: number
  withExternalReference: number
  /** Which field leads to a recorded checkout or its account. One subscription may count in several. */
  linkedBy: { subscriptionCheckout: number; chargeCheckout: number | null; externalReference: number }
  withCharge: number | null
  withOpenCharge: number | null
  withCheckoutSessionOnCharge: number | null
  /** First charged `TRIAL_DAYS` days after it was created (or the day before, around midnight). */
  firstChargedLikeATrial: number | null
  trial: Record<TrialState, number>
  /** Still there, with an open charge, and the site recorded nothing for it: the card will be charged. */
  openChargeWithoutTrial: number | null
  /** The same, for a trial the site refused: the subscription stayed and the card can still be charged. */
  openChargeWithTrialRefused: number | null
}

export interface TrialCheckoutReport {
  trialCheckouts: true
  since: string
  /** False when a list was cut short: its reason is in `notRead` and the counts are a floor. */
  complete: boolean
  notRead: Partial<Record<'webhooks' | 'subscriptions' | 'charges', string>>
  recorded: {
    trialCheckouts: number
    trialCheckoutAccounts: number
    byStatus: Record<string, number>
    /** What the scheduled sweep wrote on each one (`none`: a checkout it never had to look at). */
    bySweep: Record<string, number>
    otherCheckouts: number
    trialsStarted: number
  }
  /** Rows excluded because their creation day is unknown. */
  missingDateCreated: { subscriptions: number | null; charges: number | null }
  /** Null unless every page was read. */
  subscriptions: {
    trialCheckout: TrialCheckoutGroup
    otherCheckout: TrialCheckoutGroup
    /** No field leads to a checkout recorded since that day. */
    noCheckout: TrialCheckoutGroup
  } | null
  charges: {
    created: number
    withCheckoutSession: number
    ofTrialCheckouts: number
    /** Of a trial checkout and of no subscription: the site looks for a subscription's charge only. */
    ofTrialCheckoutsWithoutSubscription: number
  } | null
  /** One line per subscription of a trial checkout, or with no checkout and first charged like a trial. */
  listed: {
    subscription: string | null
    checkout: string | null
    account: string | null
    linkedBy: Link[]
    status: string
    deleted: boolean
    checkoutStatus: string | null
    sweep: string | null
    charges: number | null
    openCharges: number | null
    firstChargeInDays: number | null
    trial: TrialState
  }[]
  notListed: number | null
  webhooks: {
    /** Its address ends as asaas-webhook's does, on any host. The address itself is not returned. */
    isAsaasWebhook: boolean
    enabled: boolean | null
    interrupted: boolean | null
    penalizedRequests: number | null
    events: string[]
  }[] | null
  /** Whether a live webhook of this project gets each event that can start a trial. */
  trialEvents: Record<TrialEvent, boolean> | null
}

/** The day, or an error before anything is read. */
export function sinceDay(value: unknown): string | null {
  const day = asaasText(value)
  const start = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN
  if (!day || !Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== day || start > Date.now()) {
    return null
  }
  return day
}

/** A code of ours or a fixed word: the text of any other error may carry an address or an id. */
function readFailure(error: unknown): string {
  if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) return 'asaas-read-timeout'
  const message = error instanceof Error ? error.message : ''
  return /^(asaas-read-http-\d{3}|asaas-not-configured|not-read-out-of-time|invalid-asaas-list|incomplete-asaas-list)$/.test(message)
    ? message : 'asaas-read-failed'
}

/**
 * Every page of an Asaas list, each id once. A list that stops early keeps what it had, with the
 * reason. Pages go by offset, so a row created or removed during the read can shift the ones after
 * it: a repeated id is dropped here (the last read stays), and a row created during the read may be
 * missing.
 */
async function asaasList(deps: RailDeps, path: string, filter: Record<string, string>): Promise<{ rows: Row[]; failure?: string }> {
  const found = new Map<string, Row>()
  try {
    for (let offset = 0; ; offset += PAGE) {
      const query = new URLSearchParams({ ...filter, limit: String(PAGE), offset: String(offset) })
      const body = await asaasGet({ deps }, `${path}?${query}`)
      if (!body || !Array.isArray(body.data)) throw new Error('invalid-asaas-list')
      for (const row of body.data as Row[]) found.set(asaasText(row.id) ?? `no-id:${found.size}`, row)
      if (!body.hasMore) return { rows: [...found.values()] }
      if (!body.data.length) throw new Error('incomplete-asaas-list')
    }
  } catch (error) {
    return { rows: [...found.values()], failure: readFailure(error) }
  }
}

/**
 * The subscriptions, oldest first, so one created during the read lands after the pages already read.
 * Asaas documents `sort` and `order` for this list (not for charges or webhooks) but not the fields
 * `sort` takes: if it refuses this one, the list is read in the order Asaas gives.
 */
async function asaasSubscriptions(deps: RailDeps): Promise<{ rows: Row[]; failure?: string }> {
  const sorted = await asaasList(deps, '/subscriptions', { includeDeleted: 'true', sort: 'dateCreated', order: 'asc' })
  const refused = !sorted.rows.length && /^asaas-read-http-(400|5\d\d)$/.test(sorted.failure ?? '')
  return refused ? await asaasList(deps, '/subscriptions', { includeDeleted: 'true' }) : sorted
}

export async function dbRows(select: () => PagedSelect, order: string, what: string): Promise<Row[]> {
  const found: Row[] = []
  for (let from = 0; ; from += DB_PAGE) {
    const { data, error } = await select().order(order, { ascending: true }).range(from, from + DB_PAGE - 1)
    if (error) throw new Error(`trial-${what}-read-failed:${error.code ?? 'unknown'}`)
    found.push(...data ?? [])
    if ((data?.length ?? 0) < DB_PAGE) return found
  }
}

function tally(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const value of [...values].sort()) counts[value] = (counts[value] ?? 0) + 1
  return counts
}

function daysBetween(from: unknown, to: unknown): number | null {
  const [start, end] = [from, to].map((value) => Date.parse(`${String(value ?? '').slice(0, 10)}T00:00:00Z`))
  return Number.isFinite(start) && Number.isFinite(end) ? Math.round((end - start) / DAY_MS) : null
}

export async function trialCheckoutReport(db: BillingDbClient, deps: RailDeps, request: { since: unknown }): Promise<TrialCheckoutReport> {
  const since = sinceDay(request.since)
  if (!since) throw new Error('invalid-trial-checkouts-since')
  const sinceAt = new Date(`${since}T00:00:00-03:00`).toISOString()
  const table = (name: string, columns: string) => db.from(name).select(columns) as unknown as PagedSelect

  // What the site recorded.
  const attempts = await dbRows(() => table('billing_attempts', 'attempt_key,user_id,checkout_id,status,event_type,context')
    .eq('provider', 'asaas').gte('created_at', sinceAt), 'attempt_key', 'checkouts')
  const trials = await dbRows(() => table('membership_trials', 'subscription_id')
    .eq('provider', 'asaas').gte('started_at', sinceAt), 'subscription_id', 'starts')
  const checkouts = new Map<string, { userId?: string; trial: boolean; status: string; sweep: string | null }>()
  const trialStates = new Map<string, TrialState>()
  for (const row of attempts) {
    const key = asaasText(row.attempt_key)
    const checkoutId = asaasText(row.checkout_id)
    if (checkoutId && key === `checkout:${checkoutId}`) {
      const context = row.context && typeof row.context === 'object' ? row.context as Row : {}
      checkouts.set(checkoutId, {
        userId: asaasText(row.user_id), trial: !!trialOf(context),
        status: asaasText(row.status) ?? 'unknown', sweep: asaasText(context[TRIAL_SWEEP_KEY]) ?? null,
      })
    } else if (key?.startsWith('trial:')) {
      const state = row.event_type === TRIAL_STARTED_EVENT ? 'started'
        : row.event_type === TRIAL_REFUSED_EVENT ? 'refused'
          : row.event_type === TRIAL_UNEXPECTED_EVENT ? 'unexpected' : undefined
      if (state) trialStates.set(key.slice('trial:'.length), state)
    }
  }
  for (const row of trials) trialStates.set(String(row.subscription_id), 'started')
  const trialAccounts = new Set<string>()
  const otherAccounts = new Set<string>()
  for (const checkout of checkouts.values()) {
    if (checkout.userId) (checkout.trial ? trialAccounts : otherAccounts).add(checkout.userId)
  }

  // What Asaas holds. Its subscription list has no filter by date: every page is read and the older
  // ones are dropped here.
  const hooks = await asaasList(deps, '/webhooks', {})
  const listedSubscriptions = await asaasSubscriptions(deps)
  const listedCharges = await asaasList(deps, '/payments', { 'dateCreated[ge]': since })
  const recent = (row: Row) => String(row.dateCreated ?? '').slice(0, 10) >= since
  const charges = listedCharges.rows.filter(recent) as AsaasPayment[]
  // Part of the charges says nothing of a subscription that has none among them.
  const chargesKnown = !listedCharges.failure
  const chargesOf = new Map<string, AsaasPayment[]>()
  for (const charge of charges) {
    const id = asaasText(charge.subscription)
    if (id) chargesOf.set(id, [...chargesOf.get(id) ?? [], charge])
  }

  const digest = await callDigest()
  const subscriptions = listedSubscriptions.rows.filter(recent).map((row) => {
    const id = asaasText(row.id) ?? ''
    const own = chargesOf.get(id) ?? []
    const kept = own.filter((charge) => !charge.deleted)
    const session = asaasText(row.checkoutSession)
    const chargeSession = own.map((charge) => asaasText(charge.checkoutSession)).find((value) => value)
    const reference = asaasText(row.externalReference)
    const status = asaasText(row.status)
    const linkedBy: Link[] = []
    if (session && checkouts.has(session)) linkedBy.push('subscriptionCheckout')
    if (chargeSession && checkouts.has(chargeSession)) linkedBy.push('chargeCheckout')
    if (reference && (trialAccounts.has(reference) || otherAccounts.has(reference))) linkedBy.push('externalReference')
    const checkoutId = linkedBy.includes('subscriptionCheckout') ? session : linkedBy.includes('chargeCheckout') ? chargeSession : undefined
    const checkout = checkoutId ? checkouts.get(checkoutId) : undefined
    const firstDue = kept.map((charge) => String(charge.dueDate ?? '')).filter(Boolean).sort()[0] ?? row.nextDueDate
    const firstChargeInDays = chargesKnown ? daysBetween(row.dateCreated, firstDue) : null
    const likeATrial = firstChargeInDays === TRIAL_DAYS || firstChargeInDays === TRIAL_DAYS - 1
    // An account may have opened both kinds of checkout: with only the account to go by, the day of
    // the first charge tells which one this is.
    const group: GroupName = checkout
      ? checkout.trial ? 'trialCheckout' : 'otherCheckout'
      : !linkedBy.length ? 'noCheckout'
        : trialAccounts.has(reference!) && (likeATrial || !otherAccounts.has(reference!)) ? 'trialCheckout' : 'otherCheckout'
    return {
      id, group, linkedBy, likeATrial, firstChargeInDays, checkout, checkoutId,
      account: checkout?.userId ?? (linkedBy.length ? reference : undefined),
      status: !status ? 'unknown' : SUBSCRIPTION_STATUSES.has(status) ? status : 'other', deleted: row.deleted === true,
      session: !!session, reference: !!reference, chargeSession: !!chargeSession,
      charges: kept.length, openCharges: kept.filter((charge) => OPEN_STATUSES.has(String(charge.status))).length,
      trial: trialStates.get(id) ?? 'none' as TrialState,
    }
  })
  type Subscription = typeof subscriptions[number]

  const group = (name: GroupName): TrialCheckoutGroup => {
    const rows = subscriptions.filter((row) => row.group === name)
    const count = (test: (row: Subscription) => boolean) => rows.filter(test).length
    const fromCharges = (test: (row: Subscription) => boolean) => chargesKnown ? count(test) : null
    return {
      subscriptions: rows.length,
      deleted: count((row) => row.deleted),
      withCheckoutSession: count((row) => row.session),
      withExternalReference: count((row) => row.reference),
      linkedBy: {
        subscriptionCheckout: count((row) => row.linkedBy.includes('subscriptionCheckout')),
        chargeCheckout: fromCharges((row) => row.linkedBy.includes('chargeCheckout')),
        externalReference: count((row) => row.linkedBy.includes('externalReference')),
      },
      withCharge: fromCharges((row) => row.charges > 0),
      withOpenCharge: fromCharges((row) => row.openCharges > 0),
      withCheckoutSessionOnCharge: fromCharges((row) => row.chargeSession),
      firstChargedLikeATrial: fromCharges((row) => row.likeATrial),
      trial: {
        started: count((row) => row.trial === 'started'), refused: count((row) => row.trial === 'refused'),
        unexpected: count((row) => row.trial === 'unexpected'), none: count((row) => row.trial === 'none'),
      },
      openChargeWithoutTrial: fromCharges((row) => !row.deleted && row.openCharges > 0 && row.trial === 'none'),
      openChargeWithTrialRefused: fromCharges((row) => !row.deleted && row.openCharges > 0 && row.trial === 'refused'),
    }
  }

  const worthALine = subscriptions.filter((row) => row.group === 'trialCheckout' || (row.group === 'noCheckout' && row.likeATrial))
  const listed: TrialCheckoutReport['listed'] = []
  for (const row of worthALine.slice(0, LISTED_MAX)) {
    listed.push({
      subscription: await digest('subscription', row.id), checkout: await digest('checkout', row.checkoutId),
      account: await digest('account', row.account), linkedBy: row.linkedBy, status: row.status, deleted: row.deleted,
      checkoutStatus: row.checkout?.status ?? null, sweep: row.checkout?.sweep ?? null,
      charges: chargesKnown ? row.charges : null, openCharges: chargesKnown ? row.openCharges : null,
      firstChargeInDays: row.firstChargeInDays, trial: row.trial,
    })
  }

  const webhooks = hooks.failure ? null : hooks.rows.map((hook) => ({
    isAsaasWebhook: (asaasText(hook.url) ?? '').split('?')[0].endsWith(WEBHOOK_PATH),
    enabled: typeof hook.enabled === 'boolean' ? hook.enabled : null,
    interrupted: typeof hook.interrupted === 'boolean' ? hook.interrupted : null,
    penalizedRequests: typeof hook.penalizedRequestsCount === 'number' ? hook.penalizedRequestsCount : null,
    // Event names only: anything else in the list would be text nobody reviewed.
    events: (Array.isArray(hook.events) ? hook.events : []).filter((event): event is string => typeof event === 'string' && /^[A-Z_]+$/.test(event)).sort(),
  }))
  const live = webhooks?.filter((hook) => hook.isAsaasWebhook && hook.enabled !== false && hook.interrupted !== true)
  const trialCheckouts = [...checkouts.values()].filter((checkout) => checkout.trial)
  const ofTrialCheckouts = charges.filter((charge) => checkouts.get(asaasText(charge.checkoutSession) ?? '')?.trial)
  const notRead: TrialCheckoutReport['notRead'] = {
    ...(hooks.failure ? { webhooks: hooks.failure } : {}),
    ...(listedSubscriptions.failure ? { subscriptions: listedSubscriptions.failure } : {}),
    ...(listedCharges.failure ? { charges: listedCharges.failure } : {}),
  }
  return {
    trialCheckouts: true, since, complete: !Object.keys(notRead).length, notRead,
    recorded: {
      trialCheckouts: trialCheckouts.length, trialCheckoutAccounts: trialAccounts.size,
      byStatus: tally(trialCheckouts.map((checkout) => checkout.status)),
      bySweep: tally(trialCheckouts.map((checkout) => checkout.sweep ?? 'none')),
      otherCheckouts: checkouts.size - trialCheckouts.length, trialsStarted: trials.length,
    },
    missingDateCreated: {
      subscriptions: listedSubscriptions.failure ? null : listedSubscriptions.rows.filter(row => !asaasText(row.dateCreated)).length,
      charges: listedCharges.failure ? null : listedCharges.rows.filter(row => !asaasText(row.dateCreated)).length,
    },
    subscriptions: listedSubscriptions.failure ? null : {
      trialCheckout: group('trialCheckout'), otherCheckout: group('otherCheckout'), noCheckout: group('noCheckout'),
    },
    charges: chargesKnown ? {
      created: charges.length,
      withCheckoutSession: charges.filter((charge) => asaasText(charge.checkoutSession)).length,
      ofTrialCheckouts: ofTrialCheckouts.length,
      ofTrialCheckoutsWithoutSubscription: ofTrialCheckouts.filter((charge) => !asaasText(charge.subscription)).length,
    } : null,
    listed, notListed: listedSubscriptions.failure ? null : worthALine.length - listed.length,
    webhooks,
    trialEvents: live ? {
      CHECKOUT_PAID: live.some((hook) => hook.events.includes('CHECKOUT_PAID')),
      SUBSCRIPTION_CREATED: live.some((hook) => hook.events.includes('SUBSCRIPTION_CREATED')),
      PAYMENT_CREATED: live.some((hook) => hook.events.includes('PAYMENT_CREATED')),
    } : null,
  }
}
