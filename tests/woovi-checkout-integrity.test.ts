import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as billing from '../supabase/functions/_shared/billing'
import * as billingAudit from '../supabase/functions/_shared/billingAudit'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as sentry from '../supabase/functions/_shared/sentry'
import * as discord from '../supabase/functions/_shared/discord'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as railReplacementRetry from '../supabase/functions/_shared/railReplacementRetry'
import * as patronUpgrade from '../supabase/functions/_shared/patronUpgrade'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'
import * as stripeMemberRail from '../supabase/functions/_shared/stripeMemberRail'
import * as woovi from '../supabase/functions/_shared/woovi'
import * as roomGift from '../supabase/functions/_shared/roomGift'
import * as wooviBilling from '../supabase/functions/_shared/wooviBilling'
import { processWooviPayment } from '../supabase/functions/_shared/wooviBilling'
import * as asaasWebhookQueue from '../supabase/functions/_shared/asaasWebhookQueue'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
const userId = '00000000-0000-4000-8000-000000000001'
const attemptId = '00000000-0000-4000-8000-000000000002'
const correlationID = `${userId}:${attemptId}`
type Row = Record<string, unknown>

// Execute the actual edge entrypoint, injecting only its database and provider I/O.
// This catches a price overwrite in the handler, not just the shared price calculator.
function edgeHandler(entry: string, db: unknown, modules: Record<string, unknown>, env: Record<string, string> = {}) {
  let handler!: (request: Request) => Promise<Response>
  const source = readFileSync(resolve(__dirname, `../supabase/functions/${entry}/index.ts`), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const imports: Record<string, unknown> = { 'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db }, '../_shared/sentry.ts': sentry, ...modules }
  new Function('require', 'exports', 'Deno', compiled)(
    (name: string) => { if (!(name in imports)) throw new Error(`Unexpected dependency ${name}`); return imports[name] },
    {},
    { env: { get: (name: string) => env[name] ?? (name === 'WOOVI_API_URL' ? 'https://api.woovi.com' : 'test-only') },
      serve: (value: typeof handler) => { handler = value } },
  )
  return handler
}

function checkoutHandler(db: unknown, apiRequest: unknown, env: Record<string, string> = {}) {
  return edgeHandler('woovi-checkout', db, {
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
    '../_shared/roomGift.ts': roomGift,
    '../_shared/errorLabel.ts': errorLabel,
    '../_shared/woovi.ts': { ...woovi, wooviApiRequest: apiRequest },
  }, env)
}

/** What the claim RPC answers for a new attempt: the pro-rata price the SQL gave `patron-pix` until 0199, by default. */
interface FakeClaim { amount: number; creditBrl: number; creditDays: number; upgradeFrom: string | null }
const PRO_RATA_CLAIM: FakeClaim = { amount: 22.8, creditBrl: 13.2, creditDays: 33, upgradeFrom: 'pix' }

function database(claim: FakeClaim = PRO_RATA_CLAIM) {
  const rows: Row[] = []
  const grants = new Set<string>()
  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = []
    let mutation: Row | undefined
    let descending = false
    const matches = () => rows.filter(row => filters.every(test => test(row)))
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => { filters.push(row => row[key] === value); return query },
      in: (key: string, values: unknown[]) => { filters.push(row => values.includes(row[key])); return query },
      is: (key: string, value: null) => { filters.push(row => (row[key] ?? null) === value); return query },
      order: () => { descending = true; return query },
      limit: () => query,
      maybeSingle: async () => ({ data: (descending ? matches().reverse() : matches())[0] ?? null, error: null }),
      update: (row: Row) => { mutation = row; return query },
      upsert: async (row: Row) => {
        if (table === 'billing_attempts') {
          const existing = rows.find(item => item.provider === row.provider && item.attempt_key === row.attempt_key)
          if (existing) Object.assign(existing, row)
          else rows.push({ ...row })
        }
        return { error: null }
      },
      // Like PostgREST, an update answers with the rows it changed (as they are after the write).
      then: (done: (value: { data: Row[]; error: null }) => unknown) => {
        const hit = matches()
        if (mutation) hit.forEach(row => Object.assign(row, mutation))
        return Promise.resolve({ data: hit, error: null }).then(done)
      },
    }
    return query
  }
  const rpc = vi.fn(async (name: string, args: Row) => {
    if (name === 'claim_woovi_checkout_attempt') {
      // A retry of an existing claim (0184): the row answers as it was written, and nothing is repriced.
      if (args.p_expected_updated_at != null) {
        const existing = rows.find(row => row.provider === 'woovi' && row.attempt_key === args.p_attempt_key
          && row.updated_at === args.p_expected_updated_at)
        if (!existing) return { data: { claimed: false }, error: null }
        return { data: { claimed: true, amount: existing.amount, creditBrl: existing.credit_brl,
          creditDays: existing.credit_days, upgradeFrom: existing.upgrade_from }, error: null }
      }
      rows.push({ provider: 'woovi', attempt_key: `attempt:${correlationID}`, user_id: userId,
        checkout_id: correlationID, plan: 'patron-pix', status: 'started', amount: claim.amount,
        credit_brl: claim.creditBrl, credit_days: claim.creditDays, upgrade_from: claim.upgradeFrom })
      return { data: { claimed: true, ...claim }, error: null }
    }
    if (name === 'grant_billing_entitlement') {
      const key = String(args.p_grant_key)
      const fresh = !grants.has(key)
      grants.add(key)
      return { data: fresh, error: null }
    }
    return { data: true, error: null }
  })
  return { rows, grants, rpc, from, auth: { getUser: async () => ({ data: { user: { id: userId, email: 'test@example.invalid' } } }) } }
}

describe('PIX checkout to settlement integrity', () => {
  it('persists the exact discounted charge and grants it once despite newer polling audit rows', async () => {
    const db = database()
    const charge = { correlationID, globalID: 'charge-discounted', value: 2280, status: 'ACTIVE', brCode: 'test-bank-code' }
    const provider = vi.fn<(url: string, appId: string, path: string, options: RequestInit) => Promise<{ charge: typeof charge }>>(async () => ({ charge }))
    const response = await checkoutHandler(db, provider)(new Request('https://example.invalid/checkout', {
      method: 'POST', body: JSON.stringify({ plan: 'patron-pix', attemptId }),
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ amountBrl: 22.8, creditBrl: 13.2 })
    expect(JSON.parse(provider.mock.calls[0]![3]!.body as string)).toMatchObject({ value: 2280 })
    expect(db.rows[0].amount).toBe(22.8)
    db.rows.push({ provider: 'woovi', attempt_key: `event:WOOVI:CHARGE_STATUS:${correlationID}`,
      checkout_id: correlationID, user_id: userId, plan: 'patron-pix', amount: null, status: 'started' })
    const paid = { event: 'OPENPIX:CHARGE_COMPLETED', charge: { ...charge, status: 'COMPLETED', paidAt: '2026-09-28T16:00:00Z' } }
    expect(await processWooviPayment(db as never, paid)).toMatchObject({ state: 'paid', tier: 'patron' })
    expect(await processWooviPayment(db as never, paid)).toMatchObject({ state: 'duplicate' })
    expect(db.grants.size).toBe(1)
  })

  it('charges a member the catalog price of the one-off Patrono PIX when the claim gives no credit (0199)', async () => {
    const db = database({ amount: 36, creditBrl: 0, creditDays: 0, upgradeFrom: null })
    const charge = { correlationID, globalID: 'charge-catalog', value: 3600, status: 'ACTIVE', brCode: 'test-bank-code' }
    const provider = vi.fn<(url: string, appId: string, path: string, options: RequestInit) => Promise<unknown>>(async () => ({ charge }))
    const response = await checkoutHandler(db, provider)(new Request('https://example.invalid/checkout', {
      method: 'POST', body: JSON.stringify({ plan: 'patron-pix', attemptId }),
    }))
    expect(response.status).toBe(200)
    const answer = await response.json()
    expect(answer).toMatchObject({ plan: 'patron-pix', amountBrl: 36, creditBrl: 0, creditDays: 0 })
    expect(answer.upgradeFrom).toBeUndefined()
    // The function names the catalog amount to the claim and charges what the claim priced.
    const claim = db.rpc.mock.calls.find((call) => call[0] === 'claim_woovi_checkout_attempt')![1]
    expect(claim).toMatchObject({ p_plan: 'patron-pix', p_amount: brPlans.BR_CHECKOUT_PLANS['patron-pix'].amount, p_expected_updated_at: null })
    expect(brPlans.BR_CHECKOUT_PLANS['patron-pix'].amount).toBe(36)
    expect(JSON.parse(provider.mock.calls[0]![3]!.body as string)).toMatchObject({ value: 3600 })
    expect(db.rows[0].amount).toBe(36)
    // A payment of the old pro-rata amount is not this charge; the catalog amount is, once.
    const paid = (value: number) => ({ event: 'OPENPIX:CHARGE_COMPLETED', charge: { ...charge, value, status: 'COMPLETED', paidAt: '2026-11-19T16:00:00Z' } })
    expect(await processWooviPayment(db as never, paid(2280))).toMatchObject({ state: 'failed', reason: 'invalid-completed-charge' })
    expect(db.grants.size).toBe(0)
    expect(await processWooviPayment(db as never, paid(3600))).toMatchObject({ state: 'paid', tier: 'patron' })
    expect(db.grants.size).toBe(1)
  })

  it('shows again and settles a charge claimed at a pro-rata price before 0199, at that price', async () => {
    const db = database({ amount: 36, creditBrl: 0, creditDays: 0, upgradeFrom: null })
    // The row the claim wrote before 0199, with the charge Woovi created for it then.
    const claimedAt = '2026-11-18T12:00:00.000Z'
    db.rows.push({ provider: 'woovi', attempt_key: `attempt:${correlationID}`, user_id: userId, checkout_id: correlationID,
      plan: 'patron-pix', status: 'started', provider_status: 'ACTIVE', payment_id: 'charge-before', amount: 22.8,
      credit_brl: 13.2, credit_days: 33, upgrade_from: 'pix', tier: 'patron', updated_at: claimedAt })
    const charge = { correlationID, globalID: 'charge-before', value: 2280, status: 'ACTIVE', brCode: 'test-bank-code' }
    const provider = vi.fn<(url: string, appId: string, path: string, options: RequestInit) => Promise<unknown>>(async () => ({ charge }))
    const response = await checkoutHandler(db, provider)(new Request('https://example.invalid/checkout', {
      method: 'POST', body: JSON.stringify({ plan: 'patron-pix', attemptId }),
    }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ amountBrl: 22.8, creditBrl: 13.2, creditDays: 33, upgradeFrom: 'pix' })
    // The retry names the version of the row it read, so the SQL answers from the row and never reprices.
    const claim = db.rpc.mock.calls.find((call) => call[0] === 'claim_woovi_checkout_attempt')![1]
    expect(claim).toMatchObject({ p_expected_updated_at: claimedAt })
    expect(JSON.parse(provider.mock.calls[0]![3]!.body as string)).toMatchObject({ value: 2280 })
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0]).toMatchObject({ amount: 22.8, credit_brl: 13.2, credit_days: 33, upgrade_from: 'pix' })
    const paid = { event: 'OPENPIX:CHARGE_COMPLETED', charge: { ...charge, status: 'COMPLETED', paidAt: '2026-11-19T16:00:00Z' } }
    expect(await processWooviPayment(db as never, paid)).toMatchObject({ state: 'paid', tier: 'patron' })
    expect(await processWooviPayment(db as never, paid)).toMatchObject({ state: 'duplicate' })
    expect(db.grants.size).toBe(1)
  })

  it('keeps gift recipient metadata on the original checkout after a status poll', async () => {
    const db = database()
    const recipient = '00000000-0000-4000-8000-000000000009'
    db.rows.push({ provider: 'woovi', attempt_key: `attempt:${correlationID}`, user_id: userId,
      checkout_id: correlationID, plan: 'gift-pix', amount: 12, beneficiary_user_id: recipient, status: 'started' })
    db.rows.push({ provider: 'woovi', attempt_key: 'event:newer', user_id: userId,
      checkout_id: correlationID, plan: 'gift-pix', amount: null, status: 'started' })
    expect(await processWooviPayment(db as never, { event: 'OPENPIX:CHARGE_COMPLETED', charge: {
      correlationID, globalID: 'charge-gift', status: 'COMPLETED', value: 1200, paidAt: '2026-09-28T16:00:00Z',
    } })).toMatchObject({ state: 'paid', beneficiaryUserId: recipient, gift: true })
    expect(db.rpc.mock.calls.find(([name]) => name === 'grant_billing_entitlement')?.[1].p_user_id).toBe(recipient)
  })
})

describe('PIX Automático: the payer Woovi gets, and a request it refuses', () => {
  const plan = 'pix-recurring'
  const attemptKey = `attempt:${correlationID}`
  const post = (body: Row) => new Request('https://example.invalid/checkout', { method: 'POST', body: JSON.stringify(body) })
  const payer = { name: 'Ana Lima', taxId: '123.456.789-09' }
  const address = { zipcode: '01310-100', street: 'Avenida Paulista', number: '1000', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'sp', country: 'BR' }

  /** The claim as SQL leaves it: a new `started` row, or the same row back in `CREATING`. */
  function recurringDatabase() {
    const db = database()
    const rpc = db.rpc as unknown as { mockImplementation: (fn: (name: string) => Promise<unknown>) => void }
    rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_woovi_checkout_attempt') {
        const existing = db.rows.find((row) => row.attempt_key === attemptKey)
        if (existing) Object.assign(existing, { provider_status: 'CREATING', updated_at: new Date().toISOString() })
        else db.rows.push({ provider: 'woovi', attempt_key: attemptKey, user_id: userId, checkout_id: correlationID,
          plan, status: 'started', provider_status: 'CREATING', amount: 10, updated_at: new Date().toISOString() })
        return { data: { claimed: true, amount: 10 }, error: null }
      }
      return { data: true, error: null }
    })
    return db
  }

  /**
   * Woovi's subscription API through the global fetch, as the real `wooviCreateOrResumeSubscription`
   * calls it: the read of a subscription that does not exist yet, then the create with `answer`.
   */
  function wooviSubscriptions(answer: (body: Row) => Response) {
    const created: Row[] = []
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return Response.json({ error: 'Assinatura não encontrada' }, { status: 400 })
      const body = JSON.parse(String(init.body)) as Row
      created.push(body)
      return answer(body)
    })
    vi.stubGlobal('fetch', fetchMock)
    return { fetchMock, created }
  }
  const accepted = (body: Row) => Response.json({ subscription: {
    correlationID: body.correlationID, globalID: 'subscription-1', value: body.value, status: 'ACTIVE',
    customer: { globalID: 'customer-1' }, pixRecurring: { emv: 'test-recurring-code', status: 'CREATED' },
  } })
  const handler = (db: unknown) => checkoutHandler(db, vi.fn(), { WOOVI_RECURRING_ENABLED: '1' })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('creates the authorization with the name, the CPF and the account e-mail: no address, no phone', async () => {
    const db = recurringDatabase()
    const woovi = wooviSubscriptions(accepted)
    const response = await handler(db)(post({ plan, attemptId, customer: payer }))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, plan, brCode: 'test-recurring-code', amountBrl: 10 })
    expect(woovi.created).toHaveLength(1)
    // Exactly the three keys: Woovi refuses an address that is not complete, so none is sent.
    expect(woovi.created[0].customer).toEqual({ name: 'Ana Lima', taxID: '12345678909', email: 'test@example.invalid' })
    expect(woovi.created[0]).toMatchObject({ type: 'PIX_RECURRING', value: 1000, correlationID })
    expect(db.rows[0]).toMatchObject({ subscription_id: 'subscription-1', provider_status: 'ACTIVE', status: 'started' })
  })

  it('still sends the complete address and the phone of a page loaded before the short form', async () => {
    const db = recurringDatabase()
    const woovi = wooviSubscriptions(accepted)
    const response = await handler(db)(post({ plan, attemptId, customer: { ...payer, phone: '(11) 99999-9999', address } }))

    expect(response.status).toBe(200)
    expect(woovi.created[0].customer).toEqual({
      name: 'Ana Lima', taxID: '12345678909', email: 'test@example.invalid', phone: '11999999999',
      address: { zipcode: '01310100', street: 'Avenida Paulista', number: '1000', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP', complement: '', country: 'BR' },
    })
  })

  it('leaves an incomplete address out instead of refusing the payer', async () => {
    const db = recurringDatabase()
    const woovi = wooviSubscriptions(accepted)
    const response = await handler(db)(post({ plan, attemptId, customer: { ...payer, address: { ...address, number: '' } } }))

    expect(response.status).toBe(200)
    expect(woovi.created[0].customer).toEqual({ name: 'Ana Lima', taxID: '12345678909', email: 'test@example.invalid' })
  })

  it('creates the authorization of a company with a registered name of one word (CNPJ)', async () => {
    const db = recurringDatabase()
    const woovi = wooviSubscriptions(accepted)
    const response = await handler(db)(post({ plan, attemptId, customer: { name: ' Natura ', taxId: '11.222.333/0001-81' } }))

    expect(response.status).toBe(200)
    expect(woovi.created).toHaveLength(1)
    expect(woovi.created[0].customer).toEqual({ name: 'Natura', taxID: '11222333000181', email: 'test@example.invalid' })
  })

  it.each([
    ['name', { ...payer, name: '  ' }],
    // One letter or one word is not the full name the authorization is registered with.
    ['name', { ...payer, name: 'A' }],
    ['name', { ...payer, name: ' Ana ' }],
    // The one word a company may give is not enough beside a CPF, and a company name has 3 characters.
    ['name', { ...payer, name: 'Natura' }],
    ['name', { name: 'AB', taxId: '11.222.333/0001-81' }],
    // Nor is it digits alone: a company name has a letter.
    ['name', { name: '123', taxId: '11.222.333/0001-81' }],
    ['taxId', { ...payer, taxId: '123.456.789' }],
    ['taxId', { name: 'Ana Lima' }],
    ['name', undefined],
  ])('names the field it cannot use (%s) and asks Woovi nothing', async (field, customer) => {
    const db = recurringDatabase()
    const woovi = wooviSubscriptions(accepted)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await handler(db)(post({ plan, attemptId, customer }))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid-recurring-customer', field })
    expect(woovi.fetchMock).not.toHaveBeenCalled()
    expect(db.rows).toEqual([])
    // The log names the field and nothing that was typed.
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/Ana|123/)
  })

  it('asks the form for the address when Woovi refuses a request without one, and the corrected retry goes through at once', async () => {
    const db = recurringDatabase()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const woovi = wooviSubscriptions((body) => (body.customer as Row).address
      ? accepted(body)
      : Response.json({ error: 'Customer address is required for ana@example.com 123.456.789-09' }, { status: 400 }))

    const refused = await handler(db)(post({ plan, attemptId, customer: payer }))
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: 'woovi-recurring-refused', askAddress: true })
    // Evidence on the claim, with the provider's reason and no e-mail or document in it.
    expect(db.rows[0]).toMatchObject({ status: 'started', provider_status: 'CREATE_REFUSED' })
    expect(db.rows[0].error).toBe('woovi-api-error (HTTP 400): Customer address is required for [email] [number]')
    expect(warn).toHaveBeenCalledWith('[woovi-checkout] recurring creation refused',
      JSON.stringify({ plan, address: false, reason: 'Customer address is required for [email] [number]' }))

    // The same attempt, seconds later, with the address: it is not held as "still being created".
    const retried = await handler(db)(post({ plan, attemptId, customer: { ...payer, address } }))
    expect(retried.status).toBe(200)
    expect(await retried.json()).toMatchObject({ ok: true, brCode: 'test-recurring-code' })
    expect((woovi.created[1].customer as Row).address).toMatchObject({ zipcode: '01310100', state: 'SP' })
    expect(db.rows).toHaveLength(1)
    expect(db.rows[0]).toMatchObject({ subscription_id: 'subscription-1', provider_status: 'ACTIVE' })
  })

  it('does not ask for an address that was already sent', async () => {
    const db = recurringDatabase()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    wooviSubscriptions(() => Response.json({ error: 'Invalid customer' }, { status: 400 }))
    const response = await handler(db)(post({ plan, attemptId, customer: { ...payer, address } }))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'woovi-recurring-refused' })
    expect(db.rows[0]).toMatchObject({ provider_status: 'CREATE_REFUSED', error: 'woovi-api-error (HTTP 400): Invalid customer' })
  })

  it('does not take a 400 of the read that comes before the create for a refusal of the payer', async () => {
    const db = recurringDatabase()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ error: 'Invalid correlationID' }, { status: 400 }))
    vi.stubGlobal('fetch', fetchMock)
    const response = await handler(db)(post({ plan, attemptId, customer: payer }))

    expect(response.status).toBe(400)
    // No `woovi-recurring-refused`, no `askAddress`: the form asks for no address and the
    // `provider_asked` reason is not counted.
    expect(await response.json()).toEqual({ error: 'woovi-api-error' })
    // Only the read ran: nothing was created and nothing was refused.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined()
    expect(db.rows[0]).toMatchObject({
      status: 'started', provider_status: 'CREATING', error: 'woovi-api-error (HTTP 400): Invalid correlationID',
    })
    expect(warn.mock.calls.map(([line]) => line)).not.toContain('[woovi-checkout] recurring creation refused')
  })

  it.each([
    [500, 502, 'woovi-api-error'],
    [401, 400, 'woovi-api-error'],
  ])('keeps a failure that is not a refusal (HTTP %s) as it was: no address asked, the create may still be running', async (status, answered, error) => {
    const db = recurringDatabase()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    wooviSubscriptions(() => Response.json({ error: 'Unavailable' }, { status }))
    const response = await handler(db)(post({ plan, attemptId, customer: payer }))

    expect(response.status).toBe(answered)
    expect(await response.json()).toEqual({ error })
    expect(db.rows[0]).toMatchObject({ status: 'started', provider_status: 'CREATING' })
    // A retry inside the 30 s of a create in flight waits, as before.
    const retried = await handler(db)(post({ plan, attemptId, customer: payer }))
    expect(retried.status).toBe(409)
    expect(await retried.json()).toEqual({ error: 'woovi-checkout-in-progress' })
  })

  it('leaves a one-off PIX that Woovi refuses exactly as it was', async () => {
    const db = database()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const provider = vi.fn(async () => { throw new woovi.WooviApiError(400, 'woovi-api-error', 'Invalid value') })
    const response = await checkoutHandler(db, provider)(post({ plan: 'patron-pix', attemptId }))

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'woovi-api-error' })
    expect(db.rows[0].provider_status).toBeUndefined()
    expect(db.rows[0].error).toBe('woovi-api-error (HTTP 400): Invalid value')
  })
})

describe('Black Friday Pix: one open charge per account and offer (0178)', () => {
  const plan = 'black-2026-member-annual-pix'
  const otherAttempt = '00000000-0000-4000-8000-0000000000a1'
  const otherCorrelation = `${userId}:${otherAttempt}`
  const post = (body: Row) => new Request('https://example.invalid/checkout', { method: 'POST', body: JSON.stringify(body) })
  const openRow = { provider: 'woovi', attempt_key: `attempt:${otherCorrelation}`, user_id: userId, checkout_id: otherCorrelation,
    payment_id: 'charge-open', plan, status: 'started', amount: 59 }

  /** The SQL answers woovi-checkout reads: what the account bought, the offer's open charge, the claim. */
  function promoDatabase(answers: { purchased?: boolean; open?: Row | null } = {}) {
    const db = database()
    const rpc = db.rpc as unknown as { mockImplementation: (fn: (name: string) => Promise<unknown>) => void }
    rpc.mockImplementation(async (name: string) => {
      if (name === 'membership_promo_purchased') return { data: answers.purchased === true, error: null }
      if (name === 'membership_promo_open_charge') {
        const open = answers.open
        return { data: open ? { provider: open.provider, attemptKey: open.attempt_key, plan: open.plan, status: open.status,
          checkoutId: open.checkout_id, paymentId: open.payment_id } : null, error: null }
      }
      if (name === 'claim_woovi_checkout_attempt') {
        if (!db.rows.some((row) => row.attempt_key === `attempt:${correlationID}`)) {
          db.rows.push({ provider: 'woovi', attempt_key: `attempt:${correlationID}`, user_id: userId, checkout_id: correlationID,
            plan, status: 'started', amount: 59 })
        }
        return { data: { claimed: true, amount: 59 }, error: null }
      }
      return { data: true, error: null }
    })
    return db
  }

  /** Woovi as promoCharges reads it (GET /api/v1/charge/:correlation), through the global fetch. */
  function wooviCharges(status: string) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input)
      return Response.json({ charge: { correlationID: decodeURIComponent(url.split('/').pop() ?? ''), status, value: 5900 } })
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('refuses an offer the account already bought, before any provider call', async () => {
    const db = promoDatabase({ purchased: true, open: openRow })
    const fetchMock = wooviCharges('ACTIVE')
    const provider = vi.fn()
    const response = await checkoutHandler(db, provider)(post({ plan, attemptId }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-already-used' })
    expect(provider).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['membership_promo_purchased'])
  })

  it('sends a second device back to the open QR of the offer instead of opening another charge', async () => {
    const db = promoDatabase({ open: openRow })
    db.rows.push({ ...openRow })
    const fetchMock = wooviCharges('ACTIVE')
    const provider = vi.fn()
    const response = await checkoutHandler(db, provider)(post({ plan, attemptId }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ ok: false, error: 'woovi-active-checkout', resumeAttemptId: otherAttempt })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(`https://api.woovi.com/api/v1/charge/${encodeURIComponent(otherCorrelation)}`)
    expect(provider).not.toHaveBeenCalled()
    expect(db.rpc.mock.calls.map(([name]) => name)).not.toContain('claim_woovi_checkout_attempt')
    expect(db.rows[0].status).toBe('started')
  })

  it('closes the expired QR of the offer, then opens the next one', async () => {
    const db = promoDatabase({ open: openRow })
    db.rows.push({ ...openRow })
    wooviCharges('EXPIRED')
    const provider = vi.fn(async () => ({ charge: { correlationID, globalID: 'charge-next', value: 5900, status: 'ACTIVE', brCode: 'next-code' } }))
    const response = await checkoutHandler(db, provider)(post({ plan, attemptId }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, brCode: 'next-code', amountBrl: 59 })
    expect(db.rows.find((row) => row.attempt_key === openRow.attempt_key)).toMatchObject({ status: 'canceled', error: 'promo-expired' })
    expect(db.rpc).toHaveBeenCalledWith('upsert_woovi_reconcile_target', expect.objectContaining({
      p_correlation_id: otherCorrelation, p_state: 'canceled', p_error: 'promo-expired',
    }))
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('never shows again a QR of the offer that expired or was replaced: the browser retries once with a fresh attempt', async () => {
    // Its own QR, resumed after it expired at Woovi.
    const db = promoDatabase()
    db.rows.push({ provider: 'woovi', attempt_key: `attempt:${correlationID}`, user_id: userId, checkout_id: correlationID,
      plan, status: 'started', provider_status: 'ACTIVE', amount: 59, updated_at: '2026-11-20T12:00:00Z' })
    const provider = vi.fn(async () => ({ charge: { correlationID, globalID: 'charge-own', value: 5900, status: 'EXPIRED', brCode: 'old-code' } }))
    const expired = await checkoutHandler(db, provider)(post({ plan, attemptId }))
    expect(expired.status).toBe(409)
    const retry = await expired.json() as Row
    expect(retry).toMatchObject({ ok: false, error: 'woovi-active-checkout' })
    expect(retry.resumeAttemptId).toMatch(/^[0-9a-f-]{36}$/)
    expect(retry.resumeAttemptId).not.toBe(attemptId)
    expect(db.rows[0]).toMatchObject({ status: 'canceled', error: 'promo-expired' })

    // Its own QR, closed by a card checkout of the offer: no claim, no provider call.
    const closed = promoDatabase()
    closed.rows.push({ provider: 'woovi', attempt_key: `attempt:${correlationID}`, user_id: userId, checkout_id: correlationID,
      plan, status: 'canceled', error: 'promo-superseded', amount: 59 })
    const untouched = vi.fn()
    const replaced = await checkoutHandler(closed, untouched)(post({ plan, attemptId }))
    expect(replaced.status).toBe(409)
    expect(await replaced.json()).toMatchObject({ ok: false, error: 'woovi-active-checkout' })
    expect(untouched).not.toHaveBeenCalled()
    expect(closed.rpc.mock.calls.map(([name]) => name)).not.toContain('claim_woovi_checkout_attempt')
  })

  // Two tabs (or devices) of one account against one database and one Woovi. The SQL answers follow
  // 0178: the open charge of the offer, and a claim refused while another charge of it is open.
  const tabA = '00000000-0000-4000-8000-0000000000aa'
  const tabB = '00000000-0000-4000-8000-0000000000bb'
  function sharedWorld() {
    const db = database()
    const stamp = () => new Date().toISOString()
    const openCharge = (except: unknown) => db.rows.filter((row) => row.provider === 'woovi'
      && String(row.attempt_key).startsWith('attempt:') && row.plan === plan
      && (row.status === 'started' || row.status === 'error') && row.attempt_key !== except).at(-1) ?? null
    const rpc = db.rpc as unknown as { mockImplementation: (fn: (name: string, args: Row) => Promise<unknown>) => void }
    rpc.mockImplementation(async (name: string, args: Row) => {
      if (name === 'membership_promo_purchased') return { data: false, error: null }
      if (name === 'membership_promo_open_charge') {
        const open = openCharge(args.p_except_attempt)
        return { data: open && { provider: 'woovi', attemptKey: open.attempt_key, plan, status: open.status,
          checkoutId: open.checkout_id, paymentId: open.payment_id ?? null, providerStatus: open.provider_status,
          createdAt: open.created_at, updatedAt: open.updated_at }, error: null }
      }
      if (name === 'claim_woovi_checkout_attempt') {
        if (openCharge(args.p_attempt_key)) return { data: null, error: { code: '22023', message: 'billing-promo-pending' } }
        db.rows.push({ provider: 'woovi', attempt_key: args.p_attempt_key, user_id: args.p_user_id, checkout_id: args.p_correlation_id,
          plan, status: 'started', provider_status: 'CREATING', amount: 59, created_at: stamp(), updated_at: stamp() })
        return { data: { claimed: true, amount: 59 }, error: null }
      }
      return { data: true, error: null }
    })
    // Woovi by correlation ID. `hold()` keeps the next create pending until `release()`.
    const charges = new Map<string, { globalID: string; status: string }>()
    const held: Array<() => void> = []
    let holdNext = false
    const create = vi.fn(async (_url: string, _appId: string, _path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Row
      const correlation = String(body.correlationID)
      const make = () => {
        const globalID = `charge-${correlation.slice(-2)}`
        charges.set(correlation, { globalID, status: 'ACTIVE' })
        return { charge: { correlationID: correlation, globalID, value: body.value, status: 'ACTIVE', brCode: `qr-${globalID}` } }
      }
      if (!holdNext) return make()
      holdNext = false
      return new Promise((done) => { held.push(() => done(make())) })
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      const id = decodeURIComponent(url.pathname.split('/').pop() ?? '')
      const entry = [...charges.entries()].find(([correlation, charge]) => correlation === id || charge.globalID === id)
      if (!entry) return Response.json({ error: 'Cobrança não encontrada' }, { status: 400 })
      if (init?.method === 'DELETE') {
        charges.delete(entry[0])
        return Response.json({ status: 'OK' })
      }
      return Response.json({ charge: { correlationID: entry[0], globalID: entry[1].globalID, status: entry[1].status, value: 5900 } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const tab = (attempt: string) => checkoutHandler(db, create)(post({ plan, attemptId: attempt }))
    const claimOf = (attempt: string) => db.rows.find((row) => row.attempt_key === `attempt:${userId}:${attempt}`)
    return { db, charges, create, fetchMock, tab, claimOf, hold: () => { holdNext = true }, release: () => held.splice(0).forEach((go) => go()) }
  }

  it('makes a second tab wait while the QR of the offer is still being created, instead of closing it on the 404 Woovi gives meanwhile', async () => {
    const world = sharedWorld()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    world.hold()
    const first = world.tab(tabA)
    await vi.waitFor(() => expect(world.create).toHaveBeenCalledTimes(1))
    expect(world.claimOf(tabA)).toMatchObject({ status: 'started', provider_status: 'CREATING' })

    const second = await world.tab(tabB)
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ error: 'billing-promo-pending' })
    // Nothing asked Woovi, nothing claimed: A's claim is untouched.
    expect(world.fetchMock).not.toHaveBeenCalled()
    expect(world.create).toHaveBeenCalledTimes(1)
    expect(world.claimOf(tabB)).toBeUndefined()
    expect(world.claimOf(tabA)?.status).toBe('started')

    world.release()
    const shown = await first
    expect(shown.status).toBe(200)
    expect(await shown.json()).toMatchObject({ ok: true, brCode: 'qr-charge-aa' })
    expect(world.claimOf(tabA)).toMatchObject({ status: 'started', payment_id: 'charge-aa' })
  })

  it('deletes a charge whose claim was closed while Woovi created it: its QR never shows', async () => {
    const world = sharedWorld()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    world.hold()
    const first = world.tab(tabA)
    await vi.waitFor(() => expect(world.create).toHaveBeenCalledTimes(1))
    // Meanwhile another checkout of the offer (here the card) closed the claim.
    Object.assign(world.claimOf(tabA)!, { status: 'canceled', error: 'promo-superseded' })
    world.release()
    const late = await first
    expect(late.status).toBe(409)
    expect(await late.json()).toEqual({ error: 'billing-promo-pending' })
    expect(world.charges.size).toBe(0)
    expect(world.fetchMock.mock.calls.map(([input, init]) => `${init?.method ?? 'GET'} ${String(input)}`)).toEqual([
      'DELETE https://api.woovi.com/api/v1/charge/charge-aa',
      `GET https://api.woovi.com/api/v1/charge/${encodeURIComponent(`${userId}:${tabA}`)}`,
    ])
    expect(world.claimOf(tabA)).toMatchObject({ status: 'canceled', error: 'promo-superseded' })
    expect(world.claimOf(tabA)?.payment_id).toBeUndefined()
    expect(world.db.rpc.mock.calls.map(([name]) => name)).not.toContain('upsert_woovi_reconcile_target')
  })

  it('keeps one payable QR when a create returns after another tab closed its abandoned claim (review, 11/11)', async () => {
    const world = sharedWorld()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    world.hold()
    const first = world.tab(tabA)
    await vi.waitFor(() => expect(world.create).toHaveBeenCalledTimes(1))
    // A's create hangs past the window (Woovi's create call gives up after 15 s): tab B finds no
    // charge for it, closes the abandoned claim and opens its own QR.
    world.claimOf(tabA)!.updated_at = new Date(Date.now() - 60_000).toISOString()
    const second = await world.tab(tabB)
    expect(second.status).toBe(200)
    expect(await second.json()).toMatchObject({ ok: true, brCode: 'qr-charge-bb' })
    expect(world.claimOf(tabA)?.status).toBe('canceled')

    // A's create finally returns: its claim is closed, so its charge is deleted and never shown.
    world.release()
    const late = await first
    expect(late.status).toBe(409)
    expect(await late.json()).toEqual({ error: 'billing-promo-pending' })
    expect([...world.charges.keys()]).toEqual([`${userId}:${tabB}`])
    expect(world.db.rows.filter((row) => row.status === 'started').map((row) => row.attempt_key)).toEqual([`attempt:${userId}:${tabB}`])
    expect(world.db.rpc.mock.calls.filter(([name, args]) => name === 'upsert_woovi_reconcile_target' && args.p_state === 'pending')
      .map(([, args]) => args.p_correlation_id)).toEqual([`${userId}:${tabB}`])
    // The audit row says why A closed: its charge never existed when B looked.
    expect(world.claimOf(tabA)).toMatchObject({ status: 'canceled', error: 'promo-abandoned' })
  })

  it('leaves a claim closed meanwhile closed when Woovi answers its create with an invalid charge', async () => {
    const world = sharedWorld()
    let finish!: (value: unknown) => void
    const create = vi.fn(() => new Promise((done) => { finish = done }))
    const first = checkoutHandler(world.db, create)(post({ plan, attemptId: tabA }))
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    Object.assign(world.claimOf(tabA)!, { status: 'canceled', error: 'promo-superseded' })
    finish({ charge: { correlationID: `${userId}:${tabA}`, globalID: 'charge-aa', value: 9000, status: 'ACTIVE', brCode: 'qr-charge-aa' } })
    expect((await first).status).toBe(502)
    // `error` would count it as the open charge of the offer again.
    expect(world.claimOf(tabA)).toMatchObject({ status: 'canceled', error: 'promo-superseded' })
  })
})

describe('Woovi status poll of a Black Friday claim (0178)', () => {
  const plan = 'black-2026-member-annual-pix'
  afterEach(() => { vi.restoreAllMocks() })
  function statusHandler(db: unknown, apiRequest: unknown) {
    return edgeHandler('woovi-status', db, {
      '../_shared/billing.ts': billing,
      '../_shared/brPlans.ts': brPlans,
      '../_shared/billingAudit.ts': billingAudit,
      '../_shared/promoCharges.ts': promoCharges,
      '../_shared/errorLabel.ts': errorLabel,
      '../_shared/woovi.ts': { ...woovi, wooviApiRequest: apiRequest },
      '../_shared/wooviBilling.ts': { processWooviPayment },
      '../_shared/patronUpgrade.ts': patronUpgrade,
    })
  }
  const poll = () => new Request('https://example.invalid/status', { method: 'POST', body: JSON.stringify({ attemptId }) })
  const closedClaim = (error: string) => ({ provider: 'woovi', attempt_key: `attempt:${correlationID}`, user_id: userId,
    checkout_id: correlationID, payment_id: 'charge-gone', plan, status: 'canceled', error, amount: 59 })

  it('tells the tab of a QR the card checkout deleted that this Pix was canceled, whatever Woovi answers for it (QA, 11/11)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    // What Woovi may answer for a charge it deleted: not found (404, or 400 with a message), or the
    // charge itself in a closed state. Before, the first two came back as an error and the tab kept
    // the QR on screen with "A confirmação está demorando".
    const answers: Record<string, () => Promise<unknown>> = {
      'a 404': async () => { throw new woovi.WooviApiError(404, 'woovi-api-error') },
      'a 400 not found': async () => { throw new woovi.WooviApiError(400, 'woovi-api-error', 'Cobrança não encontrada') },
      'Woovi out of reach': async () => { throw new woovi.WooviApiError(502, 'woovi-api-timeout') },
      'the charge, deleted': async () => ({ charge: { correlationID, globalID: 'charge-gone', status: 'DELETED', value: 5900 } }),
    }
    for (const [label, answer] of Object.entries(answers)) {
      const db = database()
      db.rows.push(closedClaim('promo-superseded'))
      const response = await statusHandler(db, vi.fn(answer))(poll())
      expect(response.status, label).toBe(200)
      expect(await response.json(), label).toMatchObject({ ok: true, plan, status: 'canceled', reason: 'superseded', paid: false })
      expect(db.rows[0], label).toMatchObject({ status: 'canceled', error: 'promo-superseded' })
    }
    // An expired QR the next checkout closed reads as expired; an open claim keeps the old answer.
    const expired = database()
    expired.rows.push(closedClaim('promo-expired'))
    const gone = vi.fn(answers['a 404'])
    expect(await (await statusHandler(expired, gone)(poll())).json()).toMatchObject({ ok: true, status: 'expired', paid: false })
    const open = database()
    open.rows.push({ ...closedClaim('promo-superseded'), status: 'started', error: null })
    expect((await statusHandler(open, gone)(poll())).status).toBe(400)
  })

  it('still reports a payment of a closed claim: the payment wins over the closed QR (fail-open)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const db = database()
    db.rows.push(closedClaim('promo-superseded'))
    const completed = vi.fn(async () => ({ charge: {
      correlationID, globalID: 'charge-gone', status: 'COMPLETED', value: 5900, paidAt: '2026-11-20T12:00:00Z',
    } }))
    const response = await statusHandler(db, completed)(poll())
    expect(response.status).toBe(200)
    const body = await response.json() as Row
    expect(body).toMatchObject({ ok: true, status: 'paid', paid: true })
    expect(body.reason).toBeUndefined()
    expect(db.grants.size).toBe(1)
  })

  it('marks a failed poll on an open claim only: a closed or paid one never counts as open again', async () => {
    // The card checkout deleted this QR at Woovi; the tab that shows it keeps polling and gets a 404.
    const gone = vi.fn(async () => { throw new woovi.WooviApiError(400, 'woovi-api-error', 'Cobrança não encontrada') })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [status, after] of [['canceled', 'canceled'], ['approved', 'approved'], ['started', 'error']] as const) {
      const db = database()
      db.rows.push({ provider: 'woovi', attempt_key: `attempt:${correlationID}`, user_id: userId, checkout_id: correlationID,
        payment_id: 'charge-gone', plan, status, amount: 59 })
      const response = await statusHandler(db, gone)(new Request('https://example.invalid/status', {
        method: 'POST', body: JSON.stringify({ attemptId }),
      }))
      expect(response.status).toBe(400)
      expect(db.rows[0].status, `a ${status} claim`).toBe(after)
    }
  })
})

describe('Woovi reconcile: the renewal guard (0182)', () => {
  afterEach(() => { vi.restoreAllMocks() })
  const repair = {
    userId, grantKey: 'installment:inst_2', tier: 'member', grantedAt: '2026-11-09T08:27:05.129+00:00',
    monthFrom: '2026-11-09T08:27:05.129+00:00',
    paidUntilBefore: '2026-11-12T12:33:22.597+00:00', paidUntilAfter: '2026-12-12T08:27:05.129+00:00',
    patronUntilBefore: null, patronUntilAfter: null,
  }
  const run = () => new Request('https://example.invalid/woovi-reconcile', { method: 'POST', body: '{}' })

  function reconcileHandler(rpc: (name: string, args: Row) => Promise<{ data: unknown; error: unknown }>) {
    // The worker also looks for card steps that failed after a grant (tests/asaas-rail-steps.test.ts).
    // There are none here: that one read of billing_attempts answers empty, any other table access fails.
    const none = { eq: () => none, in: () => none, order: () => none, limit: () => none, then: (done: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done) }
    const from = (table: string) => {
      if (table !== 'billing_attempts') throw new Error('unexpected table access')
      return { select: () => none }
    }
    // The steps that wait for an invoice are read with a filter on the time of their last look too.
    Object.assign(none, { lte: () => none })
    return edgeHandler('woovi-reconcile', { rpc, from }, {
      '../_shared/billing.ts': billing,
      '../_shared/brPlans.ts': brPlans,
      '../_shared/discord.ts': discord,
      '../_shared/membershipRails.ts': membershipRails,
      '../_shared/railReplacementRetry.ts': railReplacementRetry,
      '../_shared/memberTrial.ts': memberTrial,
      '../_shared/promoCharges.ts': promoCharges,
      '../_shared/stripeMemberRail.ts': stripeMemberRail,
      '../_shared/errorLabel.ts': errorLabel,
      '../_shared/woovi.ts': { ...woovi, wooviApiRequest: () => { throw new Error('unexpected Woovi call') } },
      '../_shared/wooviBilling.ts': wooviBilling,
      '../_shared/patronUpgrade.ts': patronUpgrade,
      '../_shared/asaasWebhookQueue.ts': asaasWebhookQueue,
      '../_shared/wooviCron.ts': { isWooviCronAuthorizedRequest: () => true },
    })
  }

  it('runs the guard on every run, before the queue, and logs each repair with its tag', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rpc = vi.fn<(name: string, args?: object) => Promise<{ data: unknown[]; error: null }>>(async (name) => ({
      data: name === 'repair_woovi_renewal_gaps' ? [repair] : [],
      error: null,
    }))
    const response = await reconcileHandler(rpc)(run())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, claimed: 0, renewalGaps: 1 })
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['repair_woovi_renewal_gaps', 'claim_woovi_reconcile_targets'])
    expect(rpc.mock.calls[0][1]).toEqual({ p_limit: 50 })
    const logged = warn.mock.calls.find(([tag]) => tag === '[woovi-renewal-gap] paid installment had not extended the access; repaired')
    expect(JSON.parse(String(logged?.[1]))).toEqual(repair)
  })

  it('never lets the guard stop the reconcile, and still runs it when the queue claim fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failingGuard = vi.fn(async (name: string) => name === 'repair_woovi_renewal_gaps'
      ? { data: null, error: { code: 'PGRST202', message: 'missing function' } }
      : { data: [], error: null })
    const response = await reconcileHandler(failingGuard)(run())
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, claimed: 0, renewalGaps: 0 })
    expect(error).toHaveBeenCalledWith('[woovi-renewal-gap] guard failed', 'PGRST202')

    const failingClaim = vi.fn(async (name: string) => name === 'repair_woovi_renewal_gaps'
      ? { data: [], error: null }
      : { data: null, error: { code: '57014' } })
    const claimFailed = await reconcileHandler(failingClaim)(run())
    expect(claimFailed.status).toBe(500)
    expect(await claimFailed.json()).toMatchObject({ ok: false, error: 'woovi-reconcile-claim-failed', renewalGaps: 0 })
    expect(failingClaim.mock.calls.map(([name]) => name)).toEqual(['repair_woovi_renewal_gaps', 'claim_woovi_reconcile_targets'])
  })
})
