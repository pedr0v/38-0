// The real stripe-webhook entrypoint records whether the member's Stripe subscription still renews
// (profiles.stripe_canceled, 0186) from the three lifecycle events it applies, so Minha assinatura
// and the account drawer stop saying "Renova em" once the renewal is off (Customer Portal on the site,
// stripe-cancel in the apps) and say it again when the member resumes it in the portal. Only Stripe
// and the database are fakes; the grant RPC fake keeps the event-order rule of
// grant_billing_entitlement (an older Stripe event never applies).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as membership from '../supabase/functions/_shared/membership'
import * as referralBilling from '../supabase/functions/_shared/referralBilling'
import * as stripeCheckoutTerms from '../supabase/functions/_shared/stripeCheckoutTerms'
import * as stripeOffers from '../supabase/functions/_shared/stripeOffers'
import * as stripeRenewal from '../supabase/functions/_shared/stripeRenewal'
import { loadEdgeFunction } from './edge-function'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

type Row = Record<string, unknown>

const MEMBER = '00000000-0000-4000-8000-0000000000c3'
const ENV: Record<string, string> = {
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  STRIPE_SECRET_KEY: 'sk_test_webhook',
  STRIPE_WEBHOOK_SECRET: 'whsec_test',
}
// The shared billing modules read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => ENV[name] } }

const PERIOD_END = 1_797_000_000

const world = {
  profile: {} as Row,
  /** The subscriptions as Stripe answers them now (subscriptions.retrieve). */
  subscriptions: new Map<string, Row>(),
  retrieveFails: false,
  grantKeys: new Set<string>(),
  profileWrites: [] as { values: Row; filters: [string, unknown][] }[],
  profileWriteError: null as Row | null,
}

class FakeStripe {
  webhooks = {
    constructEventAsync: async (body: string, signature: string, secret: string) => {
      if (signature !== 'sig-ok' || secret !== ENV.STRIPE_WEBHOOK_SECRET) throw new Error('No signatures found matching the expected signature')
      return JSON.parse(body)
    },
  }
  subscriptions = {
    retrieve: async (id: string) => {
      const sub = world.subscriptions.get(id)
      if (world.retrieveFails || !sub) throw Object.assign(new Error(`No such subscription: '${id}'`), { statusCode: 404 })
      return structuredClone(sub)
    },
  }
  invoices = { retrieve: async () => ({ payment_intent: null }) }
  charges = { retrieve: async () => null }
}

/** grant_billing_entitlement's Stripe branch: claim the grant key, then apply only a newer event. */
function grantStripeEvent(params: Row): boolean {
  const patch = params.p_profile_patch as Row
  const created = Number(patch._stripe_event_created_at)
  const paid = patch._membership_paid === true
  if (world.grantKeys.has(String(params.p_grant_key))) return false
  world.grantKeys.add(String(params.p_grant_key))
  const last = world.profile.stripe_event_created_at as number | null
  if (last !== null && created < last) return false
  if (last === created && (paid ? world.profile.paid === true : world.profile.paid !== true)) return false
  Object.assign(world.profile, {
    paid,
    renews_at: params.p_renews_at ?? null,
    stripe_customer_id: patch.stripe_customer_id ?? world.profile.stripe_customer_id,
    stripe_event_created_at: created,
  })
  return true
}

const db = {
  rpc: async (name: string, params: Row) => name === 'grant_billing_entitlement'
    ? { data: grantStripeEvent(params), error: null }
    : { data: null, error: null },
  from: (table: string) => {
    if (table === 'billing_attempts') return { upsert: async () => ({ error: null }) }
    if (table !== 'profiles') throw new Error(`unexpected table ${table}`)
    return {
      update: (values: Row) => {
        const filters: [string, unknown][] = []
        const query = {
          eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
          then: (done: (value: { data: null; error: Row | null }) => unknown) => {
            world.profileWrites.push({ values, filters: [...filters] })
            if (!world.profileWriteError && filters.every(([column, value]) => world.profile[column] === value)) {
              Object.assign(world.profile, values)
            }
            return Promise.resolve({ data: null, error: world.profileWriteError }).then(done)
          },
        }
        return query
      },
    }
  },
}

const handler = loadEdgeFunction('stripe-webhook', {
  '../_shared/errorLabel.ts': errorLabel,
  'https://esm.sh/stripe@14.25.0?target=deno': { __esModule: true, default: FakeStripe },
  'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
  '../_shared/billing.ts': billing,
  '../_shared/billingAudit.ts': billingAudit,
  '../_shared/membership.ts': membership,
  '../_shared/referralBilling.ts': referralBilling,
  '../_shared/stripeRenewal.ts': stripeRenewal,
  '../_shared/stripeCheckoutTerms.ts': stripeCheckoutTerms,
  '../_shared/stripeOffers.ts': stripeOffers,
}, ENV)

function subscription(overrides: Row = {}): Row {
  return {
    id: 'sub_member',
    object: 'subscription',
    customer: 'cus_member',
    status: 'active',
    cancel_at_period_end: false,
    current_period_start: PERIOD_END - 30 * 86_400,
    current_period_end: PERIOD_END,
    currency: 'usd',
    metadata: { user_id: MEMBER, tier: 'member' },
    items: { data: [{ price: { unit_amount: 500, currency: 'usd', recurring: { interval: 'month' } } }] },
    ...overrides,
  }
}

async function deliver(type: string, created: number, object: Row, id = `evt_${type}_${created}`) {
  const response = await handler(new Request('https://functions.example.invalid/stripe-webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 'sig-ok' },
    body: JSON.stringify({ id, type, created, data: { object } }),
  }))
  return { status: response.status, text: await response.text() }
}

/** Stripe's state right now, and the update event it sends about it. */
function updated(created: number, current: Row, payload: Row = current) {
  world.subscriptions.set(String(current.id), current)
  return deliver('customer.subscription.updated', created, payload)
}

let errors: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  world.profile = {
    id: MEMBER, paid: true, renews_at: new Date(PERIOD_END * 1000).toISOString(),
    stripe_customer_id: 'cus_member', stripe_event_created_at: 100, stripe_canceled: false,
  }
  world.subscriptions = new Map()
  world.retrieveFails = false
  world.grantKeys = new Set()
  world.profileWrites = []
  world.profileWriteError = null
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  errors.mockRestore()
})

describe('stripe-webhook records whether the Stripe renewal is off', () => {
  it('turns it on for a renewal set to end with the period, and keeps the access until then', async () => {
    expect(await updated(200, subscription({ cancel_at_period_end: true }))).toEqual({ status: 200, text: 'ok' })
    expect(world.profile).toMatchObject({ paid: true, stripe_canceled: true, stripe_event_created_at: 200, renews_at: new Date(PERIOD_END * 1000).toISOString() })
    expect(world.profileWrites).toEqual([{ values: { stripe_canceled: true }, filters: [['id', MEMBER], ['stripe_event_created_at', 200]] }])
  })

  it('turns it off again when the member resumes the renewal in the portal', async () => {
    world.profile.stripe_canceled = true
    await updated(300, subscription({ cancel_at_period_end: false }))
    expect(world.profile.stripe_canceled).toBe(false)
  })

  it("goes by Stripe's current state, not by a delayed payload", async () => {
    await updated(200, subscription({ cancel_at_period_end: true }), subscription({ cancel_at_period_end: false }))
    expect(world.profile.stripe_canceled).toBe(true)
  })

  it('never lets an older event undo a newer state', async () => {
    world.profile.stripe_event_created_at = 500
    world.profile.stripe_canceled = true
    await updated(400, subscription({ cancel_at_period_end: false }))
    expect(world.profile).toMatchObject({ stripe_event_created_at: 500, stripe_canceled: true })
    expect(world.profileWrites).toEqual([{ values: { stripe_canceled: false }, filters: [['id', MEMBER], ['stripe_event_created_at', 400]] }])
  })

  it('writes the same state again when Stripe delivers an event twice', async () => {
    await updated(200, subscription({ cancel_at_period_end: true }))
    await updated(200, subscription({ cancel_at_period_end: true }))
    expect(world.profile.stripe_canceled).toBe(true)
    expect(world.profileWrites).toHaveLength(2)
  })

  it('starts a new checkout renewing', async () => {
    world.profile.stripe_canceled = true
    world.subscriptions.set('sub_new', subscription({ id: 'sub_new' }))
    const answer = await deliver('checkout.session.completed', 600, {
      id: 'cs_new', object: 'checkout.session', client_reference_id: MEMBER, customer: 'cus_member',
      subscription: 'sub_new', payment_intent: 'pi_new', payment_status: 'paid', status: 'complete',
      amount_total: 500, currency: 'usd', customer_details: { email: 'member@example.invalid' }, metadata: {},
    })
    expect(answer).toEqual({ status: 200, text: 'ok' })
    expect(world.profile).toMatchObject({ paid: true, stripe_canceled: false, stripe_event_created_at: 600 })
  })

  it('counts a checkout whose subscription could not be read as renewing', async () => {
    world.profile.stripe_canceled = true
    world.retrieveFails = true
    await deliver('checkout.session.completed', 600, {
      id: 'cs_new', object: 'checkout.session', client_reference_id: MEMBER, customer: 'cus_member',
      subscription: 'sub_new', payment_intent: 'pi_new', payment_status: 'paid', status: 'complete',
      amount_total: 500, currency: 'usd', metadata: {},
    })
    expect(world.profile).toMatchObject({ paid: true, stripe_canceled: false })
  })

  it('turns it on when the subscription ends, together with the access', async () => {
    await deliver('customer.subscription.deleted', 700, subscription({ status: 'canceled', cancel_at_period_end: false }))
    expect(world.profile).toMatchObject({ paid: false, stripe_canceled: true, stripe_event_created_at: 700 })
  })

  it('logs a failed write and still answers ok: the grant is done and the next event writes again', async () => {
    world.profileWriteError = { code: '57014', message: 'canceling statement due to statement timeout' }
    expect(await updated(200, subscription({ cancel_at_period_end: true }))).toEqual({ status: 200, text: 'ok' })
    expect(world.profile).toMatchObject({ paid: true, stripe_canceled: false, stripe_event_created_at: 200 })
    expect(errors).toHaveBeenCalledWith('[stripe-webhook] renewal state not saved', '57014')
  })

  it('leaves it alone for events it does not apply', async () => {
    await deliver('invoice.paid', 800, { id: 'in_1', object: 'invoice', customer: 'cus_member', subscription: 'sub_member', status: 'paid', amount_due: 500, currency: 'usd' })
    await updated(900, subscription({ cancel_at_period_end: true, metadata: {} }))
    expect(world.profileWrites).toEqual([])
    expect(world.profile.stripe_canceled).toBe(false)
  })

  it('refuses a delivery without a valid signature before anything else', async () => {
    const response = await handler(new Request('https://functions.example.invalid/stripe-webhook', {
      method: 'POST', headers: { 'stripe-signature': 'forged' }, body: JSON.stringify({ id: 'evt_x', type: 'customer.subscription.updated', created: 999, data: { object: subscription({ cancel_at_period_end: true }) } }),
    }))
    expect(response.status).toBe(400)
    expect(world.profileWrites).toEqual([])
    expect(world.profile.stripe_canceled).toBe(false)
  })
})
