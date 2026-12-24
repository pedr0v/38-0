// A paid Stripe checkout whose subscription cannot be read when the event arrives. The real
// stripe-webhook entrypoint runs with the real shared modules: the first delivery gives the access
// and the tier that was paid, and the event Stripe resends brings the exact dates without granting
// twice or passing over anything newer. Only Stripe, the database and the analytics senders are
// fakes; the grant fake follows the Stripe branch of grant_billing_entitlement (0274).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'
import * as membership from '../supabase/functions/_shared/membership'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as stripeCheckoutTerms from '../supabase/functions/_shared/stripeCheckoutTerms'
import * as stripeOffers from '../supabase/functions/_shared/stripeOffers'
import * as stripeRenewal from '../supabase/functions/_shared/stripeRenewal'
import { loadEdgeFunction } from './edge-function'

const senders = vi.hoisted(() => ({ ga4: vi.fn(), posthog: vi.fn() }))
vi.mock('../supabase/functions/_shared/ga4', async (original) => ({
  ...await original<typeof import('../supabase/functions/_shared/ga4')>(),
  sendGa4Purchase: async (...args: unknown[]) => { senders.ga4(...args) },
}))
vi.mock('../supabase/functions/_shared/membershipAnalytics', async (original) => ({
  ...await original<typeof import('../supabase/functions/_shared/membershipAnalytics')>(),
  reportMembershipChange: async (...args: unknown[]) => { senders.posthog(...args) },
}))

type Row = Record<string, unknown>

const USER = '00000000-0000-4000-8000-000000003401'
const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  STRIPE_SECRET_KEY: 'stripe-test-key',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
  POSTHOG_KEY: 'posthog-test',
}
// The shared billing modules read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => ENV[name] } }

const seconds = (iso: string) => Date.parse(iso) / 1000
const DAY = 86_400
const GRACE = 3 * DAY
/** The session opens, the player pays ten minutes later, and Stripe sends the event. */
const OPENED = seconds('2027-01-31T12:00:00Z')
const PAID_AT = OPENED + 600
const MONTH_END = seconds('2027-02-28T12:10:00Z')
const YEAR_END = seconds('2028-01-31T12:10:00Z')
const iso = (value: number) => new Date(value * 1000).toISOString()

const OK = { status: 200, text: 'ok' }
const RESEND = { status: 503, text: 'subscription not read yet; resend' }

const world = {
  profile: {} as Row,
  attempts: [] as Row[],
  subscriptions: new Map<string, Row>(),
  /** What subscriptions.retrieve throws, while set. */
  unread: null as Error | null,
  retrieves: [] as unknown[][],
  grantKeys: new Set<string>(),
  grants: [] as Row[],
  /** What the newest Pix paid on an open clock saved on its ledger row (0273). */
  saved: null as { until: string; renewsAt: string } | null,
  /** The second of the event that closed the clock at the saved end, until it opens again (0274). */
  closedAt: null as number | null,
  referrals: [] as unknown[],
  /** The account's row of referral_first_purchases, and how many commissions were written to it. */
  purchase: null as Row | null,
  commissions: 0,
  /** What invoices.retrieve throws, while set. */
  invoiceUnread: null as Error | null,
  attemptsUnreadable: false,
  profileUnreadable: false,
  /** The column whose write fails. */
  failingWrite: null as string | null,
  /** Another payment that lands while a Stripe event is being handled, at this moment. */
  landing: null as { at: Moment; pay: () => void } | null,
  patronWrites: 0,
}

type Moment = 'before the grant' | 'before the takeback' | 'after the grant' | 'after write 1' | 'after write 2'

function reach(moment: Moment | `after write ${number}`) {
  if (world.landing?.at !== moment) return
  const { pay } = world.landing
  world.landing = null
  pay()
}

function stripeError(message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { statusCode, code: statusCode === 404 ? 'resource_missing' : 'api_error' })
}

class FakeStripe {
  webhooks = { constructEventAsync: async (body: string) => JSON.parse(body) }
  subscriptions = {
    retrieve: async (...args: unknown[]) => {
      world.retrieves.push(args)
      if (world.unread) throw world.unread
      const sub = world.subscriptions.get(String(args[0]))
      if (!sub) throw stripeError('No such subscription', 404)
      return structuredClone(sub)
    },
    list: async () => ({ data: [] }),
  }
  invoices = {
    retrieve: async () => {
      if (world.invoiceUnread) throw world.invoiceUnread
      return { payment_intent: 'pi_new' }
    },
  }
}

const time = (value: unknown) => Date.parse(String(value))

/** An open clock, or one Stripe closed at the end a Pix saved. */
const standsOnSaved = ({ paid, paid_until: until }: Row) => paid === true && (!until || until === world.saved?.until)

/** The Stripe branch of grant_billing_entitlement (0274): claim the key, keep the event order. */
function grant(params: Row): boolean {
  const { profile } = world
  const patch = params.p_profile_patch as Row
  const created = Number(patch._stripe_event_created_at)
  const paid = patch._membership_paid === true
  if (world.grantKeys.has(String(params.p_grant_key))) return false
  world.grantKeys.add(String(params.p_grant_key))
  const last = profile.stripe_event_created_at as number | null
  if (last !== null && created < last) return false
  const reopens = standsOnSaved(profile) && world.closedAt === created
  if (last === created && (paid ? profile.paid === true && !reopens : profile.paid !== true)) return false
  const saved = !paid && standsOnSaved(profile) && time(world.saved?.until) > Date.now() ? world.saved : null
  if (!paid && !saved && patch._stripe_unless_renewing === true && profile.renews_at) return false
  const timed = !paid && !!profile.paid_until && time(profile.paid_until) > Date.now()
  const patronUntil = patch._membership_patron_until
  if (paid && params.p_tier === 'patron' && patronUntil && !(time(profile.patron_until) > time(patronUntil))) {
    profile.patron_until = patronUntil
  }
  if (saved) profile.paid_until = saved.until
  else if (paid && (standsOnSaved(profile) || time(profile.paid_until) <= Date.now())) profile.paid_until = null
  Object.assign(profile, {
    paid: timed || saved ? profile.paid : paid,
    renews_at: saved ? saved.renewsAt : params.p_renews_at ?? null,
    stripe_customer_id: patch.stripe_customer_id ?? profile.stripe_customer_id,
    stripe_event_created_at: created,
  })
  if (saved) world.closedAt = created
  else if (paid) world.closedAt = null
  world.grants.push(params)
  return true
}

const PIX_ACCESS = 33 * DAY * 1000
const PIX_VISIBLE = 30 * DAY * 1000
/** Every one-off Pix sends its renewal date, and the grant saves it. */
const pixRenewsAt = () => new Date(Date.now() + PIX_VISIBLE).toISOString()
/** The Pix branch of the same function: it adds to the clocks the row has at that moment, and saves
 *  the end of an open one. */
const pix = {
  month() {
    const { profile } = world
    const extended = (value: unknown) => new Date(Math.max(Date.now(), value ? time(value) : 0) + PIX_ACCESS).toISOString()
    const openEnded = profile.paid === true && !profile.paid_until
    const until = extended(openEnded ? world.saved?.until : profile.paid_until)
    if (standsOnSaved(profile)) world.saved = { until, renewsAt: pixRenewsAt() }
    Object.assign(profile, {
      paid: true,
      paid_until: openEnded ? null : until,
      patron_until: extended(profile.patron_until),
      renews_at: pixRenewsAt(),
    })
  },
  /** The upgrade of a Pix member: Patrono for the rest of the days already paid. */
  upgrade() {
    const { profile } = world
    const patron = profile.patron_until ?? profile.paid_until
    profile.patron_until = time(patron) > time(profile.paid_until) ? patron : profile.paid_until
    profile.renews_at = pixRenewsAt()
  },
}

/** referral_record_payment (0136): one first purchase per account, the earliest by date and key. */
function recordReferral(params: Row): string {
  world.referrals.push(params.p_payment_key)
  const { purchase } = world
  if (purchase?.payment_key === params.p_payment_key) return 'duplicate'
  const order = (at: unknown, key: unknown) => `${new Date(time(at)).toISOString()} ${String(key)}`
  if (purchase && order(purchase.purchased_at, purchase.payment_key) <= order(params.p_purchased_at, params.p_payment_key)) return 'later-purchase'
  if (!purchase) world.commissions += 1
  world.purchase = {
    payment_key: params.p_payment_key, checkout_id: params.p_checkout_id, invoice_id: params.p_invoice_id,
    amount: params.p_amount, purchased_at: params.p_purchased_at,
  }
  return 'commission-recorded'
}

const db = {
  rpc: async (name: string, params: Row) => {
    if (name === 'grant_billing_entitlement') {
      reach('before the grant')
      if (String(params.p_grant_key).endsWith(':ended')) reach('before the takeback')
      const data = grant(params)
      reach('after the grant')
      return { data, error: null }
    }
    if (name === 'referral_record_payment') return { data: recordReferral(params), error: null }
    return { data: null, error: null }
  },
  from: (table: string) => {
    const filters: ((row: Row) => boolean)[] = []
    let update: Row | null = null
    const matched = () => (table === 'profiles' ? [world.profile] : table === 'billing_attempts' ? world.attempts : [])
      .filter((row) => filters.every((test) => test(row)))
    const settle = () => {
      if (update && world.failingWrite && world.failingWrite in update) return { data: null, error: { code: '57014' } }
      const rows = matched()
      if (update) for (const row of rows) Object.assign(row, update)
      if (update && 'patron_until' in update) reach(`after write ${++world.patronWrites}`)
      return { data: rows, error: null }
    }
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return query },
      is: (column: string, value: null) => { filters.push((row) => (row[column] ?? null) === value); return query },
      // SQL: null is never less than anything.
      lt: (column: string, value: unknown) => { filters.push((row) => !!row[column] && time(row[column]) < time(value)); return query },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => table === 'billing_attempts' && world.attemptsUnreadable
        || table === 'profiles' && world.profileUnreadable
        ? { data: null, error: { code: '57014' } }
        : { data: matched()[0] ?? null, error: null },
      update: (values: Row) => { update = values; return query },
      upsert: async (row: Row) => {
        const existing = world.attempts.find((entry) => entry.attempt_key === row.attempt_key)
        if (existing) Object.assign(existing, row)
        // The column default of billing_attempts.tier.
        else world.attempts.push({ tier: 'member', ...row })
        return { error: null }
      },
      then: (done: (value: unknown) => unknown) => Promise.resolve().then(settle).then(done),
    }
    return query
  },
}

const handler = loadEdgeFunction('stripe-webhook', {
  'https://esm.sh/stripe@14.25.0?target=deno': { __esModule: true, default: FakeStripe },
  'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
  '../_shared/billing.ts': billing,
  '../_shared/billingAudit.ts': billingAudit,
  '../_shared/errorLabel.ts': errorLabel,
  '../_shared/membership.ts': membership,
  '../_shared/referralBilling.ts': referralBilling,
  '../_shared/stripeCheckoutTerms.ts': stripeCheckoutTerms,
  '../_shared/stripeOffers.ts': stripeOffers,
  '../_shared/stripeRenewal.ts': stripeRenewal,
}, ENV)

async function deliver(type: string, created: number, object: Row) {
  const response = await handler(new Request('https://functions.example.invalid/stripe-webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 'sig-ok' },
    body: JSON.stringify({ id: `evt_${type}_${created}`, type, created, data: { object } }),
  }))
  return { status: response.status, text: await response.text() }
}

function session(overrides: Row = {}): Row {
  return {
    id: 'cs_new', object: 'checkout.session', created: OPENED, client_reference_id: USER, customer: 'cus_new',
    subscription: 'sub_new', invoice: 'in_new', payment_status: 'paid', status: 'complete', amount_total: 1500, currency: 'usd',
    metadata: { user_id: USER, tier: 'patron' },
    ...overrides,
  }
}

function subscription(overrides: Row = {}): Row {
  return {
    id: 'sub_new', object: 'subscription', customer: 'cus_new', status: 'active', cancel_at_period_end: false,
    current_period_start: PAID_AT, current_period_end: MONTH_END, currency: 'usd',
    metadata: { user_id: USER, tier: 'patron' },
    items: { data: [{ price: { unit_amount: 1500, currency: 'usd', recurring: { interval: 'month' } } }] },
    ...overrides,
  }
}

const YEARLY = { current_period_end: YEAR_END, items: { data: [{ price: { unit_amount: 18000, currency: 'usd', recurring: { interval: 'year' } } }] } }

const completed = (overrides: Row = {}) => deliver('checkout.session.completed', PAID_AT, session(overrides))
const asPatron = () => world.profile.paid === true && time(world.profile.patron_until) > Date.now()

/** The first delivery with Stripe down, then Stripe back with this subscription. */
async function grantedUnread(sub: Row = subscription(), overrides: Row = {}) {
  world.unread = stripeError('Stripe is down', 500)
  expect(await completed(overrides)).toEqual(RESEND)
  world.unread = null
  world.subscriptions.set('sub_new', sub)
}

let errors: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: (PAID_AT + 5) * 1000 })
  world.profile = {
    id: USER, paid: false, paid_until: null, renews_at: null, patron_until: null,
    stripe_customer_id: null, stripe_event_created_at: null, stripe_canceled: false,
  }
  world.attempts = []
  world.subscriptions = new Map()
  world.unread = null
  world.retrieves = []
  world.grantKeys = new Set()
  world.grants = []
  world.saved = null
  world.closedAt = null
  world.referrals = []
  world.purchase = null
  world.commissions = 0
  world.invoiceUnread = null
  world.attemptsUnreadable = false
  world.profileUnreadable = false
  world.failingWrite = null
  world.landing = null
  world.patronWrites = 0
  senders.ga4.mockClear()
  senders.posthog.mockClear()
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the first delivery gives what was paid even when the subscription cannot be read', () => {
  it('grants monthly Patrono from the tier create-checkout stamps on the session', async () => {
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed()).toEqual(RESEND)
    expect(asPatron()).toBe(true)
    // A month from January 31 ends on February 28, never in March; the renewal date is not guessed.
    expect(world.profile).toMatchObject({ renews_at: null, patron_until: iso(seconds('2027-02-28T12:00:00Z') + GRACE) })
  })

  it('grants it from the saved checkout row when the session was opened without a tier', async () => {
    world.attempts = [{ provider: 'stripe', attempt_key: 'checkout:cs_new', tier: 'patron', plan: 'patron-card' }]
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed({ metadata: {} })).toEqual(RESEND)
    expect(asPatron()).toBe(true)
  })

  it('grants the yearly Patrono offer in dollars for its year', async () => {
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed({ metadata: { user_id: USER, plan: 'black-2026-patron-annual-usd' }, amount_total: 8900 })).toEqual(RESEND)
    expect(asPatron()).toBe(true)
    expect(world.profile.patron_until).toBe(iso(seconds('2028-01-31T12:00:00Z') + GRACE))
  })

  it('grants the upgrade offer for one month', async () => {
    world.unread = stripeError('Stripe is down', 500)
    await completed({ metadata: { user_id: USER, plan: 'black-2026-patron-upgrade-usd' }, amount_total: 700 })
    expect(world.profile.patron_until).toBe(iso(seconds('2027-02-28T12:00:00Z') + GRACE))
  })

  it.each([
    ['a stamped session', { user_id: USER, tier: 'member' }],
    ['the yearly member offer', { user_id: USER, plan: 'black-2026-member-annual-usd' }],
  ])('never gives Patrono to a member purchase: %s', async (_name, metadata) => {
    world.unread = stripeError('Stripe is down', 500)
    await completed({ metadata })
    expect(world.profile).toMatchObject({ paid: true, patron_until: null })
  })

  it('still gives the membership when nothing says the tier, and logs it', async () => {
    world.attemptsUnreadable = true
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed({ metadata: {} })).toEqual(RESEND)
    expect(world.profile).toMatchObject({ paid: true, patron_until: null })
    expect(errors).toHaveBeenCalledWith('[stripe-webhook] tier of the checkout unknown; granting member', 'cs_new', '57014')
  })

  it('answers an error when the date cannot be saved, and an unread resend saves it', async () => {
    world.unread = stripeError('Stripe is down', 500)
    world.failingWrite = 'patron_until'
    expect(await completed()).toMatchObject({ status: 500 })
    expect(world.profile).toMatchObject({ paid: true, patron_until: null })
    world.failingWrite = null
    expect(await completed()).toEqual(RESEND)
    expect(world.profile.patron_until).toBe(iso(seconds('2027-02-28T12:00:00Z') + GRACE))
    expect(world.grants).toHaveLength(1)
  })

  it('completes the exact dates when the date could not be saved and the resend reads the subscription', async () => {
    world.unread = stripeError('Stripe is down', 500)
    world.failingWrite = 'patron_until'
    expect(await completed()).toMatchObject({ status: 500 })
    world.failingWrite = null
    world.unread = null
    world.subscriptions.set('sub_new', subscription())
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: true, renews_at: iso(MONTH_END), patron_until: iso(MONTH_END + GRACE) })
  })

  it('replaces a Patrono date that is already over, and still takes its own back', async () => {
    world.profile.patron_until = iso(PAID_AT - 10 * DAY)
    await grantedUnread(subscription({ status: 'canceled' }))
    expect(asPatron()).toBe(true)
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: false, patron_until: null })
  })

  // The report runs in the background and may read the account before the date is saved.
  it.each([
    ['saved', null, RESEND],
    ['not saved', 'patron_until', { status: 500 }],
  ])('reports a Patrono activation to PostHog, date %s', async (_name, failingWrite, answer) => {
    const { membershipLifecycleEvent } = await vi.importActual<typeof import('../supabase/functions/_shared/membershipAnalytics')>('../supabase/functions/_shared/membershipAnalytics')
    world.unread = stripeError('Stripe is down', 500)
    world.failingWrite = failingWrite
    expect(await completed()).toMatchObject(answer)
    world.failingWrite = null
    expect(await completed()).toEqual(RESEND)
    await vi.waitFor(() => expect(senders.posthog).toHaveBeenCalledTimes(2))
    const events = senders.posthog.mock.calls.map(([, change]) => membershipLifecycleEvent(change)).filter((event) => event !== null)
    expect(events).toEqual([expect.objectContaining({ event: 'membership_activated', properties: expect.objectContaining({ tier: 'patron', amount: 15 }) })])
  })

  it('bounds the read, so a hung Stripe never holds the access back', async () => {
    await grantedUnread()
    expect(world.retrieves[0]).toEqual(['sub_new', { timeout: 3000, maxNetworkRetries: 1 }])
  })

  it('reports the yearly member offer as a yearly purchase', async () => {
    world.unread = stripeError('Stripe is down', 500)
    await completed({ metadata: { user_id: USER, plan: 'black-2026-member-annual-usd' }, amount_total: 2900 })
    expect(senders.ga4.mock.calls[0][1]).toMatchObject({ cycle: 'annual', value: 29 })
  })
})

describe('the resent event completes the dates by itself', () => {
  it('saves the renewal date and the exact Patrono date of the month', async () => {
    await grantedUnread()
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: true, renews_at: iso(MONTH_END), patron_until: iso(MONTH_END + GRACE) })
  })

  it('saves them for the yearly offer', async () => {
    const metadata = { user_id: USER, plan: 'black-2026-patron-annual-usd' }
    await grantedUnread(subscription(YEARLY), { metadata })
    expect(await completed({ metadata })).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: true, renews_at: iso(YEAR_END), patron_until: iso(YEAR_END + GRACE) })
  })

  it('gives Patrono on the resend when the tier was unknown at first', async () => {
    world.attemptsUnreadable = true
    await grantedUnread(subscription(), { metadata: {} })
    expect(asPatron()).toBe(false)
    expect(await completed({ metadata: {} })).toEqual(OK)
    expect(world.profile.patron_until).toBe(iso(MONTH_END + GRACE))
  })

  it('asks again while Stripe is down, and takes nothing away meanwhile', async () => {
    await grantedUnread()
    const before = { ...world.profile }
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed()).toEqual(RESEND)
    expect(world.profile).toEqual(before)
  })

  it.each(['renews_at', 'patron_until'])('answers an error when %s cannot be saved, and the next resend saves it', async (column) => {
    await grantedUnread()
    world.failingWrite = column
    expect(await completed()).toMatchObject({ status: 500 })
    world.failingWrite = null
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ renews_at: iso(MONTH_END), patron_until: iso(MONTH_END + GRACE) })
  })

  it('saves a cancellation at period end read on the resend', async () => {
    await grantedUnread(subscription({ cancel_at_period_end: true }))
    await completed()
    expect(world.profile).toMatchObject({ paid: true, stripe_canceled: true, renews_at: iso(MONTH_END) })
  })
})

describe('a resend repeats nothing and passes over nothing newer', () => {
  it('grants, counts and reports the purchase once', async () => {
    await grantedUnread()
    await completed()
    await completed()
    expect(world.grants).toHaveLength(1)
    expect(senders.ga4).toHaveBeenCalledTimes(1)
    // SQL records one referral payment per key: every delivery must name the same one.
    expect(world.referrals.length).toBeGreaterThan(0)
    expect(new Set(world.referrals).size).toBe(1)
    await vi.waitFor(() => expect(senders.posthog).toHaveBeenCalledTimes(3))
    expect(senders.posthog.mock.calls.map(([, change]) => (change as Row).applied)).toEqual([true, false, false])
  })

  it('reports the purchase of a checkout read at once only once', async () => {
    world.subscriptions.set('sub_new', subscription())
    expect(await completed()).toEqual(OK)
    expect(await completed()).toEqual(OK)
    expect(senders.ga4).toHaveBeenCalledTimes(1)
    expect(senders.ga4.mock.calls[0][1]).toMatchObject({ value: 15, currency: 'USD', transactionId: 'sub_new' })
  })

  // Without the invoice there is no payment id, and the referral is keyed by the session instead.
  it.each([
    ['first', ['cs_new', 'pi_new']],
    ['second', ['pi_new', 'cs_new']],
  ])('keeps one referral and one commission when only the %s delivery cannot read the invoice', async (which, keys) => {
    const down = stripeError('Stripe is down', 500)
    world.invoiceUnread = which === 'first' ? down : null
    await grantedUnread()
    world.invoiceUnread = which === 'second' ? down : null
    expect(await completed()).toEqual(OK)
    expect(world.referrals).toEqual(keys)
    expect(world.commissions).toBe(1)
    // The session and the invoice are on the row whatever its key, so a refund still finds it.
    expect(world.purchase).toMatchObject({ amount: 15, checkout_id: 'cs_new', invoice_id: 'in_new' })
    expect(senders.ga4).toHaveBeenCalledTimes(1)
  })

  it('leaves a cancellation that arrived in between', async () => {
    await grantedUnread()
    await deliver('customer.subscription.deleted', PAID_AT + 60, subscription({ status: 'canceled' }))
    const before = { ...world.profile }
    // Even if Stripe still answered the old state.
    expect(await completed()).toEqual(OK)
    expect(world.profile).toEqual(before)
    expect(world.profile).toMatchObject({ paid: false, renews_at: null, stripe_canceled: true })
  })

  it('leaves the dates of a newer event', async () => {
    await grantedUnread()
    const renewed = subscription({ current_period_end: MONTH_END + 31 * DAY })
    world.subscriptions.set('sub_new', renewed)
    await deliver('customer.subscription.updated', PAID_AT + 60, renewed)
    world.subscriptions.set('sub_new', subscription())
    const before = { ...world.profile }
    await completed()
    expect(world.profile).toEqual(before)
    expect(world.profile.renews_at).toBe(iso(MONTH_END + 31 * DAY))
  })

  it('gives no Patrono date on an unread resend after a newer event', async () => {
    world.failingWrite = 'patron_until'
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed()).toMatchObject({ status: 500 })
    world.failingWrite = null
    world.unread = null
    const member = subscription({ metadata: { user_id: USER, tier: 'member' } })
    world.subscriptions.set('sub_new', member)
    await deliver('customer.subscription.updated', PAID_AT + 60, member)
    const before = { ...world.profile }
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed()).toEqual(RESEND)
    expect(world.profile).toEqual(before)
    expect(world.profile).toMatchObject({ paid: true, patron_until: null })
  })

  it('leaves a plan bought in between', async () => {
    await grantedUnread(subscription({ metadata: { user_id: USER, tier: 'member' } }), { metadata: { user_id: USER, tier: 'member' } })
    world.subscriptions.set('sub_year', subscription({ id: 'sub_year', ...YEARLY }))
    await deliver('checkout.session.completed', PAID_AT + 3600, session({ id: 'cs_year', subscription: 'sub_year', metadata: { user_id: USER, plan: 'black-2026-patron-annual-usd' } }))
    const before = { ...world.profile }
    expect(await completed({ metadata: { user_id: USER, tier: 'member' } })).toEqual(OK)
    expect(world.profile).toEqual(before)
    expect(world.profile).toMatchObject({ renews_at: iso(YEAR_END), patron_until: iso(YEAR_END + GRACE) })
  })

  it('never shortens a longer Patrono clock', async () => {
    const longer = iso(YEAR_END + 100 * DAY)
    world.profile.patron_until = longer
    await grantedUnread()
    await completed()
    expect(world.profile).toMatchObject({ patron_until: longer, renews_at: iso(MONTH_END) })
  })

  it('leaves alone a subscription another offer replaced', async () => {
    await grantedUnread(subscription({ status: 'canceled', metadata: { user_id: USER, tier: 'patron', replaced_by: 'sub_other' } }))
    const before = { ...world.profile }
    await completed()
    expect(world.profile).toMatchObject({ paid: true, patron_until: before.patron_until, renews_at: null })
    expect(world.grants).toHaveLength(1)
  })
})

describe('a subscription that is over gives no access', () => {
  it.each(['canceled', 'incomplete_expired', 'unpaid'])('refuses %s on the first delivery', async (status) => {
    world.subscriptions.set('sub_new', subscription({ status }))
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: false, patron_until: null })
    expect(await completed()).toEqual(OK)
    expect(senders.ga4).not.toHaveBeenCalled()
    // PostHog still gets what was sold.
    await vi.waitFor(() => expect(senders.posthog).toHaveBeenCalledTimes(2))
    expect(senders.posthog.mock.calls[0][1]).toMatchObject({ paid: false, applied: true, details: { cycle: 'monthly', method: 'card', amount: 15 } })
  })

  it.each(['canceled', 'incomplete_expired', 'unpaid'])('takes back the first delivery when the resend reads %s', async (status) => {
    await grantedUnread(subscription({ status }))
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: false, renews_at: null, patron_until: null })
    await completed()
    expect(world.grants).toHaveLength(2)
    expect(senders.ga4).toHaveBeenCalledTimes(1)
  })

  it('reports the end of a Patrono, though its date is cleared', async () => {
    await grantedUnread(subscription({ status: 'canceled' }))
    await completed()
    await vi.waitFor(() => expect(senders.posthog).toHaveBeenCalledTimes(3))
    const ended = senders.posthog.mock.calls.map(([, change]) => change as Row).filter((change) => !change.paid && change.applied)
    expect(ended).toEqual([expect.objectContaining({ before: expect.objectContaining({ active: true, tier: 'patron' }) })])
  })

  it('clears the date after any number of unread deliveries', async () => {
    await grantedUnread(subscription({ status: 'canceled' }))
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed()).toEqual(RESEND)
    world.unread = null
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: false, patron_until: null })
  })

  it('answers an error when the date cannot be cleared, and the next resend clears it', async () => {
    await grantedUnread(subscription({ status: 'canceled' }))
    world.failingWrite = 'patron_until'
    expect(await completed()).toMatchObject({ status: 500 })
    expect(world.profile.paid).toBe(false)
    world.failingWrite = null
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: false, patron_until: null })
    expect(world.grants).toHaveLength(2)
  })

  it.each([
    ['longer than the provisional one', iso(YEAR_END)],
    ['bought after the first delivery', iso(MONTH_END + 40 * DAY)],
  ])('keeps a Patrono date %s', async (name, patronUntil) => {
    const before = name.startsWith('longer')
    if (before) world.profile.patron_until = patronUntil
    await grantedUnread(subscription({ status: 'canceled' }))
    if (!before) world.profile.patron_until = patronUntil
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: false, patron_until: patronUntil })
  })

  it.each([
    ['read', false],
    ['unread', true],
  ])('keeps the Patrono days paid in Brazil that the provisional date covered: profile %s', async (_name, profileUnreadable) => {
    const paidUntil = iso(PAID_AT + 20 * DAY)
    world.profile = { ...world.profile, paid: true, paid_until: paidUntil, patron_until: paidUntil }
    world.profileUnreadable = profileUnreadable
    world.unread = stripeError('Stripe is down', 500)
    expect(await completed()).toEqual(RESEND)
    world.profileUnreadable = false
    expect(await completed()).toEqual(RESEND)
    // The card gives its own month too, not only the days already paid.
    expect(time(world.profile.patron_until)).toBeGreaterThanOrEqual((seconds('2027-02-28T12:00:00Z') + GRACE) * 1000)
    world.unread = null
    world.subscriptions.set('sub_new', subscription({ status: 'canceled' }))
    expect(await completed()).toEqual(OK)
    expect(world.profile).toMatchObject({ paid: true, paid_until: paidUntil })
    expect(time(world.profile.patron_until)).toBeGreaterThanOrEqual(time(paidUntil))
  })

  describe('Patrono paid by Pix before the resend finds the subscription over', () => {
    // From March 1 one month and its grace is 34 days, so the provisional date covers the 33 Pix days.
    const opened = seconds('2027-03-01T12:00:00Z')
    const patronAnnual = { user_id: USER, plan: 'black-2026-patron-annual-usd' }
    const purchases: [string, Row][] = [['monthly', {}], ['yearly', { metadata: patronAnnual }]]
    const moments: Moment[] = ['before the grant', 'after the grant', 'after write 1', 'after write 2']
    const payments: { name: string; pay: () => void; profile: Row }[] = [
      { name: 'a Pix month', pay: pix.month, profile: {} },
      { name: 'a Pix upgrade', pay: pix.upgrade, profile: { paid: true, paid_until: iso(opened + 20 * DAY) } },
    ]

    it.each(payments.flatMap((payment) => moments.flatMap((at) => purchases.map(
      ([cycle, overrides]) => ({ ...payment, at, cycle, overrides }),
    ))))('keeps $name paid $at of a $cycle purchase whose subscription ended', async ({ at, overrides, pay, profile }) => {
      vi.setSystemTime((opened + 605) * 1000)
      Object.assign(world.profile, profile)
      const deliverIt = () => deliver('checkout.session.completed', opened + 600, session({ created: opened, ...overrides }))
      let paidPatron: unknown
      world.landing = { at, pay: () => { pay(); paidPatron = world.profile.patron_until } }
      world.unread = stripeError('Stripe is down', 500)
      expect(await deliverIt()).toEqual(RESEND)
      expect(await deliverIt()).toEqual(RESEND)
      expect(asPatron()).toBe(true)
      world.unread = null
      world.subscriptions.set('sub_new', subscription({ status: 'canceled' }))
      expect(await deliverIt()).toEqual(OK)
      expect(time(paidPatron)).toBeGreaterThan(Date.now())
      expect(time(world.profile.patron_until)).toBeGreaterThanOrEqual(time(paidPatron))
    })

    // The upgrade adds no day, so the clock keeps the exact provisional value the takeback looks for:
    // only the renewal date tells that a payment stands behind it.
    it.each(purchases)('keeps a Pix upgrade paid between a %s purchase and the resend that finds its subscription over', async (_cycle, overrides) => {
      const paidUntil = iso(opened + 20 * DAY)
      vi.setSystemTime((opened + 605) * 1000)
      Object.assign(world.profile, { paid: true, paid_until: paidUntil })
      const deliverIt = () => deliver('checkout.session.completed', opened + 600, session({ created: opened, ...overrides }))
      world.unread = stripeError('Stripe is down', 500)
      expect(await deliverIt()).toEqual(RESEND)
      const provisional = world.profile.patron_until
      expect(time(provisional)).toBeGreaterThan(time(paidUntil))
      vi.setSystemTime((opened + 1800) * 1000)
      pix.upgrade()
      const { renews_at: renewsAt } = world.profile
      expect(world.profile.patron_until).toBe(provisional)
      world.unread = null
      world.subscriptions.set('sub_new', subscription({ status: 'canceled' }))
      expect(await deliverIt()).toEqual(OK)
      expect(world.profile).toMatchObject({ paid: true, paid_until: paidUntil, renews_at: renewsAt })
      expect(time(world.profile.patron_until)).toBeGreaterThanOrEqual(time(paidUntil))
    })

    // The webhook has read the profile and is about to take the access back: only the grant, which
    // holds the row, can see this payment.
    it.each(payments.flatMap((payment) => purchases.map(([cycle, overrides]) => ({ ...payment, cycle, overrides }))))(
      'keeps $name paid while the access of a $cycle purchase is being taken back', async ({ overrides, pay, profile }) => {
        vi.setSystemTime((opened + 605) * 1000)
        Object.assign(world.profile, profile)
        const deliverIt = () => deliver('checkout.session.completed', opened + 600, session({ created: opened, ...overrides }))
        world.unread = stripeError('Stripe is down', 500)
        expect(await deliverIt()).toEqual(RESEND)
        world.unread = null
        world.subscriptions.set('sub_new', subscription({ status: 'canceled' }))
        vi.setSystemTime((opened + 1800) * 1000)
        let paid: Row = {}
        world.landing = { at: 'before the takeback', pay: () => { pay(); paid = { ...world.profile } } }
        expect(await deliverIt()).toEqual(OK)
        expect(paid).toMatchObject({ paid: true, renews_at: pixRenewsAt() })
        expect(world.profile).toMatchObject({ paid: true, renews_at: paid.renews_at, patron_until: paid.patron_until })
        expect(asPatron()).toBe(true)
        // Nothing is left for a later resend to take.
        expect(await deliverIt()).toEqual(OK)
        expect(world.profile).toMatchObject({ paid: true, renews_at: paid.renews_at, patron_until: paid.patron_until })
      })
  })

  describe('a Pix month paid while Stripe holds the member clock open', () => {
    const paidAt = PAID_AT + 1800
    const ends = iso(paidAt + 33 * DAY)
    const renews = iso(paidAt + 30 * DAY)
    const payPix = () => { vi.setSystemTime(paidAt * 1000); pix.month() }
    const over = subscription({ status: 'canceled' })

    it.each<[string, () => void]>([
      ['before the resend', payPix],
      ['while the access is being taken back', () => { world.landing = { at: 'before the takeback', pay: payPix } }],
    ])('ends with its period when the checkout was already over: paid %s', async (_name, pay) => {
      await grantedUnread(over)
      pay()
      expect(await completed()).toEqual(OK)
      expect(world.profile).toMatchObject({ paid: true, paid_until: ends, renews_at: renews })
      expect(asPatron()).toBe(true)
      const before = { ...world.profile }
      expect(await completed()).toEqual(OK)
      expect(world.profile).toEqual(before)
    })

    it.each([
      ['a cancellation', ['customer.subscription.deleted'], 'canceled'],
      ['a payment Stripe gave up on', ['customer.subscription.updated'], 'unpaid'],
      ['a late payment and then the cancellation', ['customer.subscription.updated', 'customer.subscription.deleted'], 'canceled'],
    ])('lasts its whole period after %s', async (_name, types, status) => {
      world.subscriptions.set('sub_new', subscription())
      await completed()
      payPix()
      expect(world.profile.paid_until).toBe(null)
      for (const [index, type] of types.entries()) {
        const ended = subscription({ status: index < types.length - 1 ? 'past_due' : status })
        world.subscriptions.set('sub_new', ended)
        expect(await deliver(type, paidAt + 60 * (index + 1), ended)).toEqual(OK)
        expect(world.profile).toMatchObject({ paid: true, paid_until: ends, renews_at: renews })
      }
    })

    it('goes back to the open clock when Stripe charges the late payment', async () => {
      world.subscriptions.set('sub_new', subscription())
      await completed()
      payPix()
      const late = subscription({ status: 'past_due' })
      world.subscriptions.set('sub_new', late)
      await deliver('customer.subscription.updated', paidAt + 60, late)
      world.subscriptions.set('sub_new', subscription())
      await deliver('customer.subscription.updated', paidAt + 120, subscription())
      expect(world.profile).toMatchObject({ paid: true, paid_until: null, renews_at: iso(MONTH_END) })
    })

    it('goes back to the open clock when the active event has the second of the event that closed it', async () => {
      await grantedUnread(over)
      payPix()
      expect(await completed()).toEqual(OK)
      expect(world.profile).toMatchObject({ paid: true, paid_until: ends })
      world.subscriptions.set('sub_new', subscription())
      const charged = () => deliver('customer.subscription.updated', PAID_AT, subscription())
      expect(await charged()).toEqual(OK)
      expect(world.profile).toMatchObject({ paid: true, paid_until: null, renews_at: iso(MONTH_END) })

      // Neither its repeat nor an older event says anything more.
      const before = { ...world.profile }
      expect(await charged()).toEqual(OK)
      expect(await deliver('customer.subscription.updated', PAID_AT - 60, subscription())).toEqual(OK)
      expect(world.profile).toEqual(before)
    })

    it('changes nothing while the subscription runs', async () => {
      await grantedUnread()
      payPix()
      expect(await completed()).toEqual(OK)
      expect(world.profile).toMatchObject({ paid: true, paid_until: null, renews_at: renews })
      expect(world.grants).toHaveLength(1)
    })

    it('leaves the access and logs it when only a renewal date from elsewhere is there', async () => {
      await grantedUnread(over)
      world.profile.renews_at = renews
      expect(await completed()).toEqual(OK)
      expect(world.profile).toMatchObject({ paid: true, paid_until: null, renews_at: renews })
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('the access it finds was kept'), 'cs_new')
    })
  })

  it('keeps the time a Brazilian payment still gives when it takes the card access back', async () => {
    const paidUntil = iso(YEAR_END)
    world.profile = { ...world.profile, paid: true, paid_until: paidUntil }
    await grantedUnread(subscription({ status: 'canceled' }))
    expect(asPatron()).toBe(true)
    await completed()
    expect(world.profile).toMatchObject({ paid: true, paid_until: paidUntil })
    expect(membership.membershipOf(world.profile).tier).toBe('member')
  })

  it('takes nothing back from an event that was applied with its subscription', async () => {
    world.subscriptions.set('sub_new', subscription())
    expect(await completed()).toEqual(OK)
    const before = { ...world.profile }
    world.subscriptions.set('sub_new', subscription({ status: 'canceled' }))
    await completed()
    expect(world.profile).toMatchObject({ paid: true, renews_at: before.renews_at })
    expect(world.grants).toHaveLength(1)
  })
})

describe('a subscription that will never be found', () => {
  it('keeps the access, logs it for a person and asks for no resend', async () => {
    expect(await completed()).toEqual(OK)
    expect(asPatron()).toBe(true)
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('does not exist'), `evt_checkout.session.completed_${PAID_AT}`, 'sub_new')
  })

  it('does the same for a session without a subscription id', async () => {
    expect(await completed({ subscription: null })).toEqual(OK)
    expect(asPatron()).toBe(true)
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('without a subscription id'), `evt_checkout.session.completed_${PAID_AT}`, 'cs_new')
  })
})
