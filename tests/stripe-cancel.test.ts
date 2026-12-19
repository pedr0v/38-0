// The real stripe-cancel Edge Function: the store apps end a Stripe renewal with it instead of opening
// the Customer Portal (App Store 3.1.1, Google Play payments). It must touch only the subscriptions of
// the caller's own Stripe customer, set them to end with the paid period, be safe to call again, and
// leave the profile untouched when Stripe refuses. Only Stripe and the database are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as stripeRenewal from '../supabase/functions/_shared/stripeRenewal'
import { loadEdgeFunction } from './edge-function'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

type Row = Record<string, unknown>
interface Subscription { id: string; customer: string; status: string; cancel_at_period_end: boolean }

const MEMBER = '00000000-0000-4000-8000-0000000000a1'
const OTHER = '00000000-0000-4000-8000-0000000000b2'
const ENV = {
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  STRIPE_SECRET_KEY: 'sk_test_cancel',
}
/** The fake answers at most this many subscriptions per list call, so the paging runs. */
const PAGE = 2

const world = {
  /** Who the caller's JWT belongs to; null for a missing or expired token. */
  user: { id: MEMBER, email: 'member@example.invalid' } as { id: string; email: string } | null,
  profiles: new Map<string, Row>(),
  subscriptions: [] as Subscription[],
  /** Every Stripe call, in order. */
  stripeCalls: [] as string[],
  /** Every profile write: the values and the filters it ran with. */
  writes: [] as { values: Row; filters: [string, unknown][] }[],
  authorization: [] as string[],
  failList: null as Error | null,
  failUpdate: null as { id: string; error: Error } | null,
  /** Runs inside a Stripe update, before it answers: the account changes meanwhile. */
  duringUpdate: null as (() => void) | null,
  profileReadError: null as Row | null,
  profileWriteError: null as Row | null,
}

class FakeStripe {
  subscriptions = {
    list: async (params: { customer: string; status: string; limit: number; starting_after?: string }) => {
      world.stripeCalls.push(`list ${params.customer} status=${params.status}${params.starting_after ? ` after=${params.starting_after}` : ''}`)
      if (world.failList) throw world.failList
      const mine = world.subscriptions.filter((sub) => sub.customer === params.customer)
      const start = params.starting_after ? mine.findIndex((sub) => sub.id === params.starting_after) + 1 : 0
      const data = mine.slice(start, start + Math.min(PAGE, params.limit)).map((sub) => ({ ...sub }))
      return { object: 'list', data, has_more: start + data.length < mine.length }
    },
    update: async (id: string, params: Row) => {
      world.stripeCalls.push(`update ${id} ${JSON.stringify(params)}`)
      if (world.failUpdate?.id === id) throw world.failUpdate.error
      world.duringUpdate?.()
      const sub = world.subscriptions.find((entry) => entry.id === id)
      if (!sub) throw stripeError(404, `No such subscription: '${id}'`)
      Object.assign(sub, params)
      return { ...sub }
    },
  }
}

function stripeError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { type: 'StripeInvalidRequestError', statusCode })
}

/** profiles over PostgREST: select(...).eq(...).maybeSingle() and update(...).eq(...).eq(...). */
function profilesTable() {
  return {
    select: (columns: string) => {
      const filters: [string, unknown][] = []
      const query = {
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
        maybeSingle: async () => {
          if (world.profileReadError) return { data: null, error: world.profileReadError }
          const row = [...world.profiles.values()].find((entry) => filters.every(([column, value]) => entry[column] === value))
          // Only the columns asked for, like PostgREST.
          return { data: row ? Object.fromEntries(columns.split(',').map((column) => [column.trim(), row[column.trim()]])) : null, error: null }
        },
      }
      return query
    },
    update: (values: Row) => {
      const filters: [string, unknown][] = []
      const query = {
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
        then: (done: (value: { data: null; error: Row | null }) => unknown) => {
          world.writes.push({ values, filters: [...filters] })
          if (!world.profileWriteError) {
            for (const row of world.profiles.values()) {
              if (filters.every(([column, value]) => row[column] === value)) Object.assign(row, values)
            }
          }
          return Promise.resolve({ data: null, error: world.profileWriteError }).then(done)
        },
      }
      return query
    },
  }
}

function createClient(_url: string, key: string, options?: { global?: { headers?: Record<string, string> } }) {
  if (key === ENV.SUPABASE_ANON_KEY) {
    return {
      auth: {
        getUser: async () => {
          world.authorization.push(options?.global?.headers?.Authorization ?? '')
          return { data: { user: world.user } }
        },
      },
      from: () => { throw new Error('the caller-scoped client reads nothing here') },
    }
  }
  if (key !== ENV.SUPABASE_SERVICE_ROLE_KEY) throw new Error(`unexpected key ${key}`)
  return {
    from: (table: string) => {
      if (table !== 'profiles') throw new Error(`unexpected table ${table}`)
      return profilesTable()
    },
  }
}

function stripeCancel(env: Record<string, string | undefined> = ENV) {
  return loadEdgeFunction('stripe-cancel', {
    '../_shared/errorLabel.ts': errorLabel,
    'https://esm.sh/stripe@14.25.0?target=deno': { __esModule: true, default: FakeStripe },
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient },
    '../_shared/stripeRenewal.ts': stripeRenewal,
  }, env)
}

const handler = stripeCancel()

async function call(body: unknown = {}, init: RequestInit = {}) {
  const response = await handler(new Request('https://functions.example.invalid/stripe-cancel', {
    method: 'POST',
    headers: { Authorization: 'Bearer member-jwt', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...init,
  }))
  return { status: response.status, body: await response.json().catch(() => null) as Row | null }
}

const flag = (id: string) => world.profiles.get(id)?.stripe_canceled
const sub = (id: string, status: string, cancelAtPeriodEnd = false, customer = 'cus_member'): Subscription =>
  ({ id, customer, status, cancel_at_period_end: cancelAtPeriodEnd })

let errors: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  world.user = { id: MEMBER, email: 'member@example.invalid' }
  world.profiles = new Map([
    [MEMBER, { id: MEMBER, stripe_customer_id: 'cus_member', stripe_canceled: false }],
    [OTHER, { id: OTHER, stripe_customer_id: 'cus_other', stripe_canceled: false }],
  ])
  world.subscriptions = [sub('sub_member', 'active'), sub('sub_other', 'active', false, 'cus_other')]
  world.stripeCalls = []
  world.writes = []
  world.authorization = []
  world.failList = null
  world.failUpdate = null
  world.duringUpdate = null
  world.profileReadError = null
  world.profileWriteError = null
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  errors.mockRestore()
})

describe('stripe-cancel', () => {
  it("sets the caller's own renewal to end with the paid period and says so", async () => {
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    expect(world.authorization).toEqual(['Bearer member-jwt'])
    expect(world.stripeCalls).toEqual([
      'list cus_member status=all',
      'update sub_member {"cancel_at_period_end":true}',
    ])
    expect(world.subscriptions.find((entry) => entry.id === 'sub_member')).toMatchObject({ status: 'active', cancel_at_period_end: true })
    expect(world.writes).toEqual([{ values: { stripe_canceled: true }, filters: [['id', MEMBER], ['stripe_customer_id', 'cus_member']] }])
    expect(flag(MEMBER)).toBe(true)
    expect(errors).not.toHaveBeenCalled()
  })

  it('never takes the account or the customer from the request', async () => {
    const answer = await call({ customer: 'cus_other', userId: OTHER, user_id: OTHER, subscription: 'sub_other' })
    expect(answer).toEqual({ status: 200, body: { ok: true, canceled: true } })
    expect(world.stripeCalls.join('\n')).not.toContain('cus_other')
    expect(world.stripeCalls.join('\n')).not.toContain('sub_other')
    expect(world.subscriptions.find((entry) => entry.id === 'sub_other')?.cancel_at_period_end).toBe(false)
    expect(flag(OTHER)).toBe(false)
    expect(world.profiles.get(OTHER)).toEqual({ id: OTHER, stripe_customer_id: 'cus_other', stripe_canceled: false })
  })

  it('cancels every subscription of the customer that can still charge, and nothing else', async () => {
    world.subscriptions = [
      sub('sub_active', 'active'),
      sub('sub_trial', 'trialing'),
      sub('sub_past_due', 'past_due'),
      sub('sub_unpaid', 'unpaid'),
      sub('sub_ending', 'active', true),
      sub('sub_canceled', 'canceled'),
      sub('sub_expired', 'incomplete_expired'),
      sub('sub_incomplete', 'incomplete'),
    ]
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    // Eight subscriptions at two per page: the function follows has_more to the last page.
    expect(world.stripeCalls.filter((entry) => entry.startsWith('list'))).toEqual([
      'list cus_member status=all',
      'list cus_member status=all after=sub_trial',
      'list cus_member status=all after=sub_unpaid',
      'list cus_member status=all after=sub_canceled',
    ])
    expect(world.stripeCalls.filter((entry) => entry.startsWith('update'))).toEqual([
      'update sub_active {"cancel_at_period_end":true}',
      'update sub_trial {"cancel_at_period_end":true}',
      'update sub_past_due {"cancel_at_period_end":true}',
      'update sub_unpaid {"cancel_at_period_end":true}',
    ])
  })

  it('is safe to call again: Stripe is asked, nothing is changed twice, and the answer is the same', async () => {
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    world.stripeCalls = []
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    expect(world.stripeCalls).toEqual(['list cus_member status=all'])
    expect(flag(MEMBER)).toBe(true)
  })

  it('goes by Stripe, not by the saved flag: a renewal resumed in the portal is canceled again', async () => {
    world.profiles.get(MEMBER)!.stripe_canceled = true
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    expect(world.stripeCalls).toEqual(['list cus_member status=all', 'update sub_member {"cancel_at_period_end":true}'])
  })

  it('marks a customer with nothing left to renew as canceled', async () => {
    world.subscriptions = [sub('sub_old', 'canceled')]
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    expect(world.stripeCalls).toEqual(['list cus_member status=all'])
    expect(flag(MEMBER)).toBe(true)
  })

  it.each([null, '', '   '])('answers no-subscription without asking Stripe when the profile has no Stripe customer (%j)', async (customer) => {
    world.profiles.get(MEMBER)!.stripe_customer_id = customer
    expect(await call()).toEqual({ status: 400, body: { error: 'no-subscription' } })
    expect(world.stripeCalls).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('answers no-subscription when the account has no profile row', async () => {
    world.profiles.delete(MEMBER)
    expect(await call()).toEqual({ status: 400, body: { error: 'no-subscription' } })
    expect(world.stripeCalls).toEqual([])
  })

  it('refuses a caller without a valid session before reading anything', async () => {
    world.user = null
    expect(await call()).toEqual({ status: 401, body: { error: 'unauthorized' } })
    expect(world.stripeCalls).toEqual([])
    expect(world.writes).toEqual([])
  })

  it('answers only POST, and the CORS preflight', async () => {
    const get = await handler(new Request('https://functions.example.invalid/stripe-cancel', { headers: { Authorization: 'Bearer member-jwt' } }))
    expect([get.status, await get.json()]).toEqual([405, { error: 'method-not-allowed' }])
    const preflight = await handler(new Request('https://functions.example.invalid/stripe-cancel', { method: 'OPTIONS' }))
    expect(preflight.status).toBe(200)
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('authorization')
    expect(world.authorization).toEqual([])
    expect(world.stripeCalls).toEqual([])
  })

  it('keeps the profile as it was and logs the reason when Stripe refuses the list', async () => {
    world.failList = stripeError(404, "No such customer: 'cus_member'")
    expect(await call()).toEqual({ status: 502, body: { error: 'stripe-cancel-failed' } })
    expect(world.writes).toEqual([])
    expect(flag(MEMBER)).toBe(false)
    expect(errors).toHaveBeenCalledWith('[stripe-cancel] failed', "404 No such customer: 'cus_member'")
  })

  it('keeps the profile as it was when Stripe refuses an update, so another try cancels the rest', async () => {
    world.subscriptions = [sub('sub_first', 'active'), sub('sub_second', 'active')]
    world.failUpdate = { id: 'sub_second', error: stripeError(500, 'An error occurred with our connection to Stripe.') }
    expect(await call()).toEqual({ status: 502, body: { error: 'stripe-cancel-failed' } })
    expect(world.writes).toEqual([])
    expect(flag(MEMBER)).toBe(false)

    world.failUpdate = null
    world.stripeCalls = []
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    expect(world.stripeCalls).toEqual(['list cus_member status=all', 'update sub_second {"cancel_at_period_end":true}'])
    expect(flag(MEMBER)).toBe(true)
  })

  it('answers canceled when only the saved flag fails, and logs it: Stripe already ends the renewal', async () => {
    world.profileWriteError = { code: '57014', message: 'canceling statement due to statement timeout' }
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    expect(world.subscriptions.find((entry) => entry.id === 'sub_member')?.cancel_at_period_end).toBe(true)
    expect(errors).toHaveBeenCalledWith('[stripe-cancel] renewal state not saved', '57014')
  })

  it('saves the flag only while the profile still names the customer it canceled', async () => {
    world.duringUpdate = () => { world.profiles.get(MEMBER)!.stripe_customer_id = 'cus_new_checkout' }
    expect(await call()).toEqual({ status: 200, body: { ok: true, canceled: true } })
    expect(world.writes).toEqual([{ values: { stripe_canceled: true }, filters: [['id', MEMBER], ['stripe_customer_id', 'cus_member']] }])
    expect(flag(MEMBER)).toBe(false)
  })

  it('answers 500 without asking Stripe when the profile cannot be read', async () => {
    world.profileReadError = { code: '08006', message: 'connection failure' }
    expect(await call()).toEqual({ status: 500, body: { error: 'stripe-profile-read-failed' } })
    expect(world.stripeCalls).toEqual([])
    expect(errors).toHaveBeenCalledWith('[stripe-cancel] profile read failed', '08006')
  })

  it('answers 503 when the Stripe secret is missing', async () => {
    const unconfigured = stripeCancel({ ...ENV, STRIPE_SECRET_KEY: undefined })
    const response = await unconfigured(new Request('https://functions.example.invalid/stripe-cancel', {
      method: 'POST', headers: { Authorization: 'Bearer member-jwt' }, body: '{}',
    }))
    expect([response.status, await response.json()]).toEqual([503, { error: 'stripe-not-configured' }])
    expect(world.stripeCalls).toEqual([])
  })
})
