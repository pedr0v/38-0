// The card subscription a member cancels and resumes, through the real asaas-cancel and
// asaas-reactivate. A paused subscription still bills the charges Asaas had already generated, so a
// cancel is done only once they are gone; a resume sets the next charge to the day the paid access
// ends and never leaves a second charge, or one on another date. Only Asaas and the database are fakes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as asaasPause from '../supabase/functions/_shared/asaasPause'
import * as billing from '../supabase/functions/_shared/billing'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membership from '../supabase/functions/_shared/membership'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import { doubleChargeProviders } from './double-charge-providers'
import { loadEdgeFunction } from './edge-function'

type Row = Record<string, unknown>

const USER = '00000000-0000-4000-8000-000000036841'
const SUB = 'sub_member'
const PUT = `PUT /v3/subscriptions/${SUB}`
const LIST = 'GET /v3/payments'
const ENV = {
  ASAAS_API_KEY: 'asaas-test-key',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}
const NOW = '2026-12-10T15:00:00.000Z'
const MEMBER_END = '2026-12-31T15:00:00.000Z'
const PATRON_END = '2026-12-24T15:00:00.000Z'

/** The tables both functions read, with errors to give on a read or a profile write. */
function database(profile: Row, attempts: Row[] = []) {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: USER, paid: true, paid_until: MEMBER_END, patron_until: null, asaas_subscription_id: SUB, asaas_plan: null, ...profile }],
    billing_attempts: attempts,
    membership_trials: [],
  }
  // `lostAnswers`: how many profile writes are made and still answer an error. `beforeWrite`: runs
  // before a profile write reaches the table, to let another request go first.
  const fail: { profileWrite?: boolean; lostAnswers?: number; accessRead?: boolean; tierRead?: boolean; afterLost?: () => void; beforeWrite?: (patch: Row) => Promise<void> } = {}
  const writes: string[] = []
  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = []
    let patch: Row | undefined
    let columns = ''
    const run = () => {
      const broken = patch
        ? table === 'profiles' && fail.profileWrite
        : (columns.includes('patron_until') && fail.accessRead) || (table === 'billing_attempts' && fail.tierRead)
      const error = broken ? { code: '57014' } : null
      if (error) return { data: null, error }
      const rows = tables[table].filter((row) => filters.every((test) => test(row)))
      if (patch) for (const row of rows) Object.assign(row, patch)
      if (patch && table === 'profiles' && fail.lostAnswers) {
        fail.lostAnswers -= 1
        fail.afterLost?.()
        return { data: null, error: { code: '08006' } }
      }
      return { data: rows, error: null }
    }
    const query = {
      select: (list = '') => { columns = list; return query },
      eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return query },
      is: (column: string, value: null) => { filters.push((row) => (row[column] ?? null) === value); return query },
      order: () => query,
      limit: () => query,
      update: (row: Row) => { patch = row; writes.push(table); return query },
      maybeSingle: async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error } },
      then: async (done: (value: unknown) => unknown) => { if (patch && table === 'profiles') await fail.beforeWrite?.(patch); return done(run()) },
    }
    return query
  }
  return { client: { from, auth: { getUser: async () => ({ data: { user: { id: USER } } }) } }, fail, writes, profile: tables.profiles[0] }
}

/** Asaas with one subscription. `answer` takes the place of its answer to a call when it gives one. */
function provider(charges: Record<string, string>, status = 'ACTIVE') {
  const fake = doubleChargeProviders()
  fake.subscription(SUB, charges, { status })
  const state: { answer?: (call: string, body: Row) => Response | undefined } = {}
  const puts: Row[] = []
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const call = `${request.method} ${new URL(request.url).pathname}`
    const body = request.method === 'PUT' ? await request.clone().json() as Row : {}
    if (request.method === 'PUT') puts.push(body)
    const answer = state.answer?.(call, body)
    if (answer) { fake.calls.push(call); return answer }
    return fake.fetchImpl(request)
  }) as typeof fetch)
  const open = () => [...fake.asaas.payments.values()]
    .filter((row) => row.deleted !== true && (row.status === 'PENDING' || row.status === 'OVERDUE')).map((row) => row.id)
  return { calls: fake.calls, asaas: fake.asaas, puts, state, open, status: () => fake.asaas.subscriptions.get(SUB)?.status }
}

const down = () => Response.json({ errors: [{ code: 'internal_error' }] }, { status: 500 })
const post = async (handler: (request: Request) => Promise<Response>) => {
  const response = await handler(new Request('https://functions.example.invalid/', { method: 'POST', body: '{}' }))
  return [response.status, await response.json()]
}
type Database = ReturnType<typeof database>
const cancelFunction = (db: () => Database) => loadEdgeFunction('asaas-cancel', {
  'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db().client },
  '../_shared/asaasPause.ts': asaasPause,
  '../_shared/memberTrial.ts': memberTrial,
}, ENV)
const reactivateFunction = (db: () => Database) => loadEdgeFunction('asaas-reactivate', {
  'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db().client },
  '../_shared/asaasPause.ts': asaasPause,
  '../_shared/billing.ts': billing,
  '../_shared/brPlans.ts': brPlans,
  '../_shared/membership.ts': membership,
  '../_shared/membershipRails.ts': membershipRails,
}, ENV)
const cancel = (db: Database) => post(cancelFunction(() => db))
const reactivate = (db: Database) => post(reactivateFunction(() => db))
const paidAs = (plan: string): Row => ({
  provider: 'asaas', attempt_key: 'payment:pay_paid', user_id: USER, subscription_id: SUB, plan, status: 'approved',
})

let logged: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse(NOW))
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('asaas-cancel', () => {
  it('pauses the subscription and removes its open charges, never a paid one', async () => {
    const db = database({})
    const asaas = provider({ pay_paid: 'RECEIVED', pay_late: 'OVERDUE', pay_next: 'PENDING' })
    expect(await cancel(db)).toEqual([200, { ok: true }])
    expect(asaas.calls).toEqual([PUT, LIST, 'DELETE /v3/payments/pay_late', 'DELETE /v3/payments/pay_next', PUT, LIST])
    expect(asaas.puts).toEqual([{ status: 'INACTIVE' }, { status: 'INACTIVE' }])
    expect(asaas.open()).toEqual([])
    expect(asaas.asaas.payments.get('pay_paid')).toMatchObject({ deleted: false })
    expect(db.profile).toMatchObject({ asaas_canceled: true, paid: true, paid_until: MEMBER_END })
  })

  it('leaves alone a charge Asaas lists as already removed', async () => {
    const asaas = provider({ pay_gone: 'PENDING' })
    asaas.asaas.payments.get('pay_gone')!.deleted = true
    asaas.state.answer = (call) => call === LIST
      ? Response.json({ data: [...asaas.asaas.payments.values()], hasMore: false }) : undefined
    expect(await cancel(database({}))).toEqual([200, { ok: true }])
    expect(asaas.calls).toEqual([PUT, LIST, PUT, LIST])
  })

  it('does not mark as canceled a subscription that took its place meanwhile', async () => {
    const db = database({})
    const asaas = provider({})
    asaas.state.answer = (call) => { if (call === LIST) db.profile.asaas_subscription_id = 'sub_new'; return undefined }
    expect(await cancel(db)).toEqual([200, { ok: true }])
    expect(db.profile.asaas_canceled).toBeUndefined()
  })

  it('logs only the name of a network error, whose message can carry the address called', async () => {
    const asaas = provider({})
    asaas.state.answer = (call) => {
      if (call === PUT) throw new TypeError(`error sending request for url (https://api.example.invalid/${SUB})`)
      return undefined
    }
    expect(await cancel(database({}))).toEqual([400, { error: 'asaas-error' }])
    expect(logged.mock.calls).toEqual([['[asaas-cancel] subscription not paused', 'TypeError']])
  })

  it('counts a charge Asaas no longer has as removed', async () => {
    const db = database({})
    const asaas = provider({ pay_gone: 'PENDING', pay_next: 'PENDING' })
    asaas.state.answer = (call) => call === 'DELETE /v3/payments/pay_gone' ? Response.json({}, { status: 404 }) : undefined
    expect(await cancel(db)).toEqual([200, { ok: true }])
    expect(asaas.asaas.payments.get('pay_next')).toMatchObject({ deleted: true })
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it.each([
    ['list', LIST],
    ['removal', 'DELETE /v3/payments/pay_next'],
  ])('does not say it canceled when the %s of the charges fails; trying again finishes it', async (_name, broken) => {
    const db = database({})
    const asaas = provider({ pay_late: 'OVERDUE', pay_next: 'PENDING' })
    asaas.state.answer = (call) => call === broken ? down() : undefined
    expect(await cancel(db)).toEqual([503, { error: 'asaas-error' }])
    expect(db.profile.asaas_canceled).toBeUndefined()
    asaas.state.answer = undefined
    expect(await cancel(db)).toEqual([200, { ok: true }])
    expect(asaas.open()).toEqual([])
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it('does not say it canceled when the profile is not saved; trying again saves it', async () => {
    const db = database({})
    const asaas = provider({ pay_next: 'PENDING' })
    db.fail.profileWrite = true
    expect(await cancel(db)).toEqual([503, { error: 'cancel-not-saved' }])
    db.fail.profileWrite = false
    expect(await cancel(db)).toEqual([200, { ok: true }])
    expect(asaas.open()).toEqual([])
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it('counts a charge as removed when Asaas no longer has it after the cancel is saved', async () => {
    const db = database({})
    const asaas = provider({})
    asaas.state.answer = (call) => {
      if (call === LIST && db.profile.asaas_canceled) return Response.json({ data: [{ id: 'pay_gone', subscription: SUB, status: 'PENDING' }], hasMore: false })
      return call === 'DELETE /v3/payments/pay_gone' ? Response.json({}, { status: 404 }) : undefined
    }
    expect(await cancel(db)).toEqual([200, { ok: true }])
    expect(asaas.calls).toEqual([PUT, LIST, PUT, LIST, 'DELETE /v3/payments/pay_gone'])
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it('leaves alone a subscription that took its place when the last pause fails', async () => {
    const db = database({})
    const asaas = provider({})
    asaas.state.answer = (call) => {
      if (call !== PUT || !db.profile.asaas_canceled) return undefined
      db.profile.asaas_subscription_id = 'sub_new'
      return down()
    }
    expect(await cancel(db)).toEqual([503, { error: 'asaas-error' }])
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it('logs that the profile may say canceled when the last pause and the write after it both fail', async () => {
    const db = database({})
    const asaas = provider({})
    asaas.state.answer = (call) => {
      if (call !== PUT || !db.profile.asaas_canceled) return undefined
      db.fail.profileWrite = true
      return down()
    }
    expect(await cancel(db)).toEqual([503, { error: 'asaas-error' }])
    expect(logged.mock.calls).toContainEqual(['[asaas-cancel] subscription may still charge: profile may say canceled', '57014'])
    for (const id of [USER, SUB]) expect(JSON.stringify(logged.mock.calls)).not.toContain(id)

    db.fail.profileWrite = false
    asaas.state.answer = undefined
    expect(await cancel(db)).toEqual([200, { ok: true }])
    expect(asaas.status()).toBe('INACTIVE')
  })

  it('touches no charge and saves nothing when Asaas refuses the pause, and logs no personal data', async () => {
    const db = database({})
    const asaas = provider({ pay_next: 'PENDING' })
    const description = 'Cliente fulano@example.invalid sem permissão.'
    asaas.state.answer = (call) => call === PUT ? Response.json({ errors: [{ code: 'invalid_action', description }] }, { status: 400 }) : undefined
    expect(await cancel(db)).toEqual([400, { error: description }])
    expect(asaas.calls).toEqual([PUT])
    expect(db.profile.asaas_canceled).toBeUndefined()
    expect(JSON.stringify(logged.mock.calls)).toContain('asaas-subscription-update-http-400')
    expect(JSON.stringify(logged.mock.calls)).not.toContain('fulano@example.invalid')
  })
})

describe('asaas-reactivate', () => {
  const paused = (profile: Row = {}, attempts: Row[] = [paidAs('card')]) => database({ asaas_canceled: true, ...profile }, attempts)

  it('removes the open charges left from before, then resumes with one update on the day the access ends', async () => {
    const db = paused()
    const asaas = provider({ pay_paid: 'RECEIVED', pay_late: 'OVERDUE', pay_next: 'PENDING' }, 'INACTIVE')
    expect(await reactivate(db)).toEqual([200, { ok: true }])
    expect(asaas.calls).toEqual([LIST, 'DELETE /v3/payments/pay_late', 'DELETE /v3/payments/pay_next', PUT])
    expect(asaas.puts).toEqual([{ status: 'ACTIVE', nextDueDate: '2026-12-31' }])
    expect(asaas.status()).toBe('ACTIVE')
    expect(db.profile.asaas_canceled).toBe(false)
  })

  it.each([
    ['list', LIST],
    ['removal', 'DELETE /v3/payments/pay_next'],
  ])('stays paused when the %s of the charges fails', async (_name, broken) => {
    const db = paused()
    const asaas = provider({ pay_next: 'PENDING' }, 'INACTIVE')
    asaas.state.answer = (call) => call === broken ? down() : undefined
    expect(await reactivate(db)).toEqual([503, { error: 'asaas-error' }])
    expect(asaas.puts).toEqual([])
    expect(asaas.status()).toBe('INACTIVE')
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it.each([
    ['Membro, from the plan billed', { patron_until: PATRON_END }, ['card'], '2026-12-31'],
    ['Patrono, from the plan billed', { patron_until: PATRON_END }, ['patron-card'], '2026-12-24'],
    ['Patrono, from the plan on the profile', { patron_until: PATRON_END, asaas_plan: 'patron-card' }, [], '2026-12-24'],
    ['a Patrono subscription moved to Membro', { patron_until: PATRON_END, asaas_plan: 'card' }, ['patron-card'], '2026-12-31'],
    ['a Membro subscription after an older Patrono one', { patron_until: PATRON_END, asaas_plan: 'patron-card' }, ['card'], '2026-12-31'],
    ['no plan on record', { patron_until: PATRON_END }, [], '2026-12-31'],
    // 01:30 UTC is still the day before in Brazil.
    ['an access that ends late at night in Brazil', { paid_until: '2027-01-01T01:30:00.000Z' }, ['card'], '2026-12-31'],
  ] as [string, Row, string[], string][])('charges next on the day the access ends: %s', async (_name, profile, plans, day) => {
    const asaas = provider({}, 'INACTIVE')
    expect(await reactivate(paused(profile, plans.map(paidAs)))).toEqual([200, { ok: true }])
    expect(asaas.puts).toEqual([{ status: 'ACTIVE', nextDueDate: day }])
  })

  it.each([
    ['ended', { paid_until: '2026-12-01T15:00:00.000Z' }, 'card', 'access-lapsed'],
    ['ends later today', { paid_until: '2026-12-10T23:00:00.000Z' }, 'card', 'access-lapsed'],
    ['ends today in Brazil, tomorrow in UTC', { paid_until: '2026-12-11T02:00:00.000Z' }, 'card', 'access-lapsed'],
    ['was never recorded', { paid_until: null }, 'card', 'access-lapsed'],
    ['ended for Patrono while Membro runs', { patron_until: '2026-12-01T15:00:00.000Z' }, 'patron-card', 'access-lapsed'],
    ['is for life', { paid_until: brPlans.LIFETIME_UNTIL }, 'card', 'access-lifetime'],
    ['is for life, Patrono', { patron_until: brPlans.LIFETIME_UNTIL }, 'patron-card', 'access-lifetime'],
    ['was taken away and left a Patrono date', { paid: false, patron_until: PATRON_END }, 'patron-card', 'access-lapsed'],
    ['was taken away and left a Membro date', { paid: false }, 'card', 'access-lapsed'],
    ['was taken away and left a date for life', { paid: false, paid_until: brPlans.LIFETIME_UNTIL }, 'card', 'access-lapsed'],
    ['was taken away and left a Patrono date for life', { paid: false, patron_until: brPlans.LIFETIME_UNTIL }, 'patron-card', 'access-lapsed'],
    ['has no paid flag', { paid: null }, 'card', 'access-lapsed'],
  ] as [string, Row, string, string][])('refuses without calling Asaas or saving anything when the access %s', async (_name, profile, plan, error) => {
    const db = paused(profile, [paidAs(plan)])
    const asaas = provider({ pay_next: 'PENDING' }, 'INACTIVE')
    const before = { ...db.profile }
    expect(await reactivate(db)).toEqual([409, { error }])
    expect(asaas.calls).toEqual([])
    expect(db.writes).toEqual([])
    expect(db.profile).toEqual(before)
  })

  it.each([
    ['access', 'accessRead'],
    ['plan of the subscription', 'tierRead'],
  ] as const)('does not call Asaas when the %s cannot be read', async (_name, read) => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    db.fail[read] = true
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-check-failed' }])
    expect(asaas.calls).toEqual([])
  })

  it('pauses again, with no charge left, when Asaas keeps another date', async () => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    asaas.asaas.quirks.dueDateIgnored = true
    asaas.state.answer = (_call, body) => {
      // Asaas generates the charge of the date it kept as soon as the subscription is active.
      if (body.status === 'ACTIVE') asaas.asaas.payments.set('pay_wrong', { id: 'pay_wrong', subscription: SUB, status: 'PENDING', deleted: false })
      return undefined
    }
    expect(await reactivate(db)).toEqual([400, { error: 'asaas-error' }])
    expect(asaas.puts).toEqual([{ status: 'ACTIVE', nextDueDate: '2026-12-31' }, { status: 'INACTIVE' }])
    expect(asaas.status()).toBe('INACTIVE')
    expect(asaas.open()).toEqual([])
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it.each([
    ['refuses', () => Response.json({ errors: [{ code: 'invalid_action', description: 'Cartão recusado.' }] }, { status: 400 }), 'Cartão recusado.'],
    ['does not answer', () => { throw new TypeError('fetch failed') }, 'asaas-error'],
  ] as [string, () => Response, string][])('leaves the subscription paused when Asaas %s', async (_name, answer, error) => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    asaas.state.answer = (_call, body) => body.status === 'ACTIVE' ? answer() : undefined
    expect(await reactivate(db)).toEqual([400, { error }])
    expect(asaas.puts.at(-1)).toEqual({ status: 'INACTIVE' })
    expect(asaas.status()).toBe('INACTIVE')
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it('logs that it could not pause again, naming no account, subscription or charge', async () => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    asaas.asaas.quirks.dueDateIgnored = true
    asaas.state.answer = (_call, body) => body.status === 'INACTIVE' ? down() : undefined
    expect(await reactivate(db)).toEqual([400, { error: 'asaas-error' }])
    expect(db.profile.asaas_canceled).toBe(true)
    const lines = JSON.stringify(logged.mock.calls)
    expect(lines).toContain('subscription may still charge: not paused again')
    for (const id of [USER, SUB]) expect(lines).not.toContain(id)
  })

  it('does not mark as resumed a subscription that took its place meanwhile', async () => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    asaas.state.answer = (call) => { if (call === PUT) db.profile.asaas_subscription_id = 'sub_new'; return undefined }
    expect(await reactivate(db)).toEqual([200, { ok: true }])
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it('is an error when the profile is not saved, and pauses again with no charge left; trying again finishes on the same date', async () => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    asaas.state.answer = (_call, body) => {
      if (body.status === 'ACTIVE') asaas.asaas.payments.set('pay_new', { id: 'pay_new', subscription: SUB, status: 'PENDING', deleted: false })
      return undefined
    }
    db.fail.profileWrite = true
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    expect(asaas.status()).toBe('INACTIVE')
    expect(asaas.open()).toEqual([])
    expect(db.profile.asaas_canceled).toBe(true)
    db.fail.profileWrite = false
    expect(await reactivate(db)).toEqual([200, { ok: true }])
    const resume = { status: 'ACTIVE', nextDueDate: '2026-12-31' }
    expect(asaas.puts).toEqual([resume, { status: 'INACTIVE' }, { status: 'INACTIVE' }, resume])
    expect(asaas.status()).toBe('ACTIVE')
    expect(asaas.open()).toEqual(['pay_new'])
    expect(db.profile.asaas_canceled).toBe(false)
  })

  it('marks the card canceled again when the resume was saved but its answer was lost', async () => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    asaas.state.answer = (_call, body) => {
      if (body.status === 'ACTIVE') asaas.asaas.payments.set('pay_new', { id: 'pay_new', subscription: SUB, status: 'PENDING', deleted: false })
      return undefined
    }
    const saved: unknown[] = []
    db.fail.lostAnswers = 1
    db.fail.afterLost = () => { saved.push(db.profile.asaas_canceled) }
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    expect(saved).toEqual([false])
    expect(asaas.status()).toBe('INACTIVE')
    expect(asaas.open()).toEqual([])
    expect(db.profile.asaas_canceled).toBe(true)
  })

  it('logs that the card could not be marked canceled again, naming no account or subscription', async () => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    db.fail.lostAnswers = 1
    db.fail.afterLost = () => { db.fail.profileWrite = true }
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    expect(asaas.status()).toBe('INACTIVE')
    expect(logged.mock.calls).toContainEqual(['[asaas-reactivate] paused again, not saved as canceled', '57014'])
    for (const id of [USER, SUB]) expect(JSON.stringify(logged.mock.calls)).not.toContain(id)
  })

  it.each([
    ['list', LIST],
    ['removal', 'DELETE /v3/payments/pay_new'],
  ])('keeps the cancel button when the card is paused again and the %s of its new charge fails; canceling removes it', async (_name, broken) => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    let resumed = false
    asaas.state.answer = (call, body) => {
      if (body.status === 'ACTIVE') {
        resumed = true
        asaas.asaas.payments.set('pay_new', { id: 'pay_new', subscription: SUB, status: 'PENDING', deleted: false })
      }
      return resumed && call === broken ? down() : undefined
    }
    db.fail.lostAnswers = 1
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    expect(asaas.status()).toBe('INACTIVE')
    expect(asaas.open()).toEqual(['pay_new'])
    expect(db.profile.asaas_canceled).toBe(false)
    const lines = JSON.stringify(logged.mock.calls)
    expect(lines).toContain('subscription may still charge: paused again, open charges not removed')
    expect(lines).not.toContain('not paused again')
    for (const id of [USER, SUB, 'pay_new']) expect(lines).not.toContain(id)

    asaas.state.answer = undefined
    expect(await cancel(db)).toEqual([200, { ok: true }])
    expect(asaas.open()).toEqual([])
    expect(db.profile.asaas_canceled).toBe(true)
  })

  /** One request undoes a resume whose answer was lost; right before it saves "canceled", another one resumes the card. */
  function crossedRequests() {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    const other: unknown[] = []
    asaas.state.answer = (_call, body) => {
      if (body.status === 'ACTIVE') asaas.asaas.payments.set('pay_new', { id: 'pay_new', subscription: SUB, status: 'PENDING', deleted: false })
      return undefined
    }
    db.fail.lostAnswers = 1
    db.fail.beforeWrite = async (patch) => {
      if (patch.asaas_canceled !== true) return
      db.fail.beforeWrite = undefined
      other.push(await reactivate(db), asaas.status(), db.profile.asaas_canceled)
    }
    return { db, asaas, other }
  }

  it('never leaves the card active on a profile that says canceled when another request resumes it during the undo', async () => {
    const { db, asaas, other } = crossedRequests()
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    expect(other).toEqual([[200, { ok: true }], 'ACTIVE', false])
    expect(db.profile.asaas_canceled).toBe(true)
    expect(asaas.status()).toBe('INACTIVE')
    expect(asaas.open()).toEqual([])
  })

  it('logs, naming no account or subscription, when the card another request resumed cannot be paused', async () => {
    const { db, asaas, other } = crossedRequests()
    const answer = asaas.state.answer
    asaas.state.answer = (call, body) => other.length && body.status === 'INACTIVE' ? down() : answer?.(call, body)
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    const lines = JSON.stringify(logged.mock.calls)
    expect(lines).toContain('subscription may still charge: not paused again')
    for (const id of [USER, SUB, 'pay_new']) expect(lines).not.toContain(id)
  })

  it('does not say canceled of a card it could not pause again', async () => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    asaas.state.answer = (_call, body) => body.status === 'INACTIVE' ? down() : undefined
    db.fail.lostAnswers = 1
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    expect(asaas.status()).toBe('ACTIVE')
    expect(db.profile.asaas_canceled).toBe(false)
  })

  it('leaves alone a subscription that took its place before the card is marked canceled again', async () => {
    const db = paused()
    provider({}, 'INACTIVE')
    db.fail.lostAnswers = 1
    db.fail.afterLost = () => { db.profile.asaas_subscription_id = 'sub_new' }
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    expect(db.profile.asaas_canceled).toBe(false)
  })

  it('logs that it could not pause again after a profile not saved, naming no account, subscription or charge', async () => {
    const db = paused()
    const asaas = provider({}, 'INACTIVE')
    asaas.state.answer = (_call, body) => body.status === 'INACTIVE' ? down() : undefined
    db.fail.profileWrite = true
    expect(await reactivate(db)).toEqual([503, { error: 'reactivate-not-saved' }])
    const lines = JSON.stringify(logged.mock.calls)
    expect(lines).toContain('subscription may still charge: not paused again')
    for (const id of [USER, SUB]) expect(lines).not.toContain(id)
  })
})

describe('a cancel and a resume at the same time', () => {
  type Name = 'cancel' | 'resume'
  type End = { db: Database; asaas: ReturnType<typeof provider>; answers: Record<Name, unknown>; order: string }
  /** What the cancel meets: an error on its profile write, made or not, or on a call after that write. */
  type Trouble = 'lost' | 'unsaved' | 'pause' | 'list' | 'removal'

  let db: Database
  const handlers = { cancel: cancelFunction(() => db), resume: reactivateFunction(() => db) }

  /**
   * Runs both requests one call at a time. Each stops before every call to Asaas and every profile
   * write, and `choices` says which one goes on at each point where both could (0 when it runs out).
   */
  async function run(canceled: boolean, choices: number[], trouble?: Trouble): Promise<End & { taken: number[] }> {
    db = database({ asaas_canceled: canceled }, [paidAs('card')])
    const asaas = provider({ pay_next: 'PENDING' }, canceled ? 'INACTIVE' : 'ACTIVE')
    const answers: Record<Name, unknown> = { cancel: undefined, resume: undefined }
    const parked = new Map<Name, () => void>()
    const steps: string[] = []
    const taken: number[] = []
    let current: Name = 'cancel'
    let saved = false
    let stopped = () => {}
    const turn = (name: Name, go: () => void) => new Promise<void>((resolve) => { current = name; stopped = resolve; go() })
    const park = () => new Promise<void>((go) => { parked.set(current, go); stopped() })

    const breaks = (method: string, body: Row) => (trouble === 'pause' && body.status === 'INACTIVE')
      || (trouble === 'list' && method === 'GET') || (trouble === 'removal' && method === 'DELETE')
    asaas.state.answer = (call, body) => {
      steps.push(`${current} ${call} ${body.status ?? ''}`)
      if (current === 'cancel' && saved && breaks(call.split(' ')[0], body)) return down()
      if (body.status === 'ACTIVE') asaas.asaas.payments.set('pay_new', { id: 'pay_new', subscription: SUB, status: 'PENDING', deleted: false })
      return undefined
    }
    const send = globalThis.fetch
    vi.stubGlobal('fetch', (async (...call: Parameters<typeof fetch>) => { await park(); return send(...call) }) as typeof fetch)
    db.fail.beforeWrite = async (patch) => {
      await park()
      steps.push(`${current} saves ${String(patch.asaas_canceled)}`)
      const first = current === 'cancel' && !saved
      if (current === 'cancel') saved = true
      db.fail.lostAnswers = first && trouble === 'lost' ? 1 : 0
      db.fail.profileWrite = first && trouble === 'unsaved'
    }

    for (const name of ['cancel', 'resume'] as const) {
      await turn(name, () => { void post(handlers[name]).then((answer) => { answers[name] = answer; stopped() }) })
    }
    while (parked.size) {
      const waiting = [...parked.keys()].sort()
      const choice = waiting.length > 1 ? choices[taken.length] ?? 0 : 0
      if (waiting.length > 1) taken.push(choice)
      const go = parked.get(waiting[choice])!
      parked.delete(waiting[choice])
      await turn(waiting[choice], go)
    }
    // The next request finds nothing broken and nobody to wait for.
    vi.stubGlobal('fetch', send)
    asaas.state.answer = undefined
    db.fail.beforeWrite = undefined
    return { db, asaas, answers, order: steps.join('\n'), taken }
  }

  /** Every order in which the two can cross, from a card that renews and from a paused one. */
  async function everyOrder(check: (end: End) => void | Promise<void>, trouble?: Trouble): Promise<number> {
    let orders = 0
    for (const canceled of [false, true]) {
      let choices: number[] | undefined = []
      while (choices) {
        const end = await run(canceled, choices, trouble)
        orders += 1
        await check(end)
        const last = end.taken.lastIndexOf(0)
        choices = last < 0 ? undefined : [...end.taken.slice(0, last), 1]
      }
    }
    return orders
  }
  const state = ({ db: { profile }, asaas }: End) => ({ card: asaas.status(), canceled: profile.asaas_canceled, open: asaas.open() })

  it.each([
    ['both are saved', undefined, [200, { ok: true }]],
    ['the answer to the write of the cancel is lost', 'lost', [503, { error: 'cancel-not-saved' }]],
    ['the write of the cancel is not made', 'unsaved', [503, { error: 'cancel-not-saved' }]],
  ] as [string, Trouble | undefined, unknown][])('never leaves the card active, or a charge open, on a profile that says canceled, in any order: %s', async (_name, trouble, answer) => {
    const wrong: string[] = []
    const cards = new Set<unknown>()
    const orders = await everyOrder((end) => {
      const { card, canceled, open } = state(end)
      cards.add(card)
      expect(end.answers).toEqual({ cancel: answer, resume: [200, { ok: true }] })
      if (canceled === true && (card !== 'INACTIVE' || open.length)) wrong.push(end.order)
    }, trouble)
    expect(orders).toBeGreaterThan(100)
    expect(cards).toEqual(new Set(['ACTIVE', 'INACTIVE']))
    expect(wrong).toEqual([])
  })

  it.each([
    ['pause', 'not paused again'],
    ['list', 'paused again, open charges not removed'],
    ['removal', 'paused again, open charges not removed'],
  ] as [Trouble, string][])('keeps the cancel button when the last %s fails, in any order; canceling again finishes it', async (trouble, line) => {
    let failed = 0
    await everyOrder(async (end) => {
      const lines = JSON.stringify(logged.mock.calls)
      logged.mockClear()
      // With no new charge there is no removal to fail.
      if (JSON.stringify(end.answers.cancel) === JSON.stringify([200, { ok: true }])) {
        expect(trouble).toBe('removal')
        return
      }
      failed += 1
      expect(end.answers.cancel).toEqual([503, { error: 'asaas-error' }])
      expect(end.db.profile.asaas_canceled).toBe(false)
      expect(lines).toContain(`[asaas-cancel] subscription may still charge: ${line}`)
      for (const id of [USER, SUB, 'pay_new']) expect(lines).not.toContain(id)

      expect(await post(handlers.cancel)).toEqual([200, { ok: true }])
      expect(state(end)).toEqual({ card: 'INACTIVE', canceled: true, open: [] })
    }, trouble)
    expect(failed).toBeGreaterThan(0)
  })
})
