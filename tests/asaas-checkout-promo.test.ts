// The real asaas-checkout entrypoint for the Black Friday card plans: one open charge per account
// and offer (0178). A hosted checkout with time left is reused, any other open charge of the offer
// is closed at its provider first, and a checkout the database refuses is cancelled at Asaas again.
// Only the database and the provider HTTP are fakes (the SQL side: supabase/tests/black-friday.sql).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as asaasPayments from '../supabase/functions/_shared/asaasPayments'
import * as asaasPromoInvoice from '../supabase/functions/_shared/asaasPromoInvoice'
import * as billing from '../supabase/functions/_shared/billing'
import * as brPlans from '../supabase/functions/_shared/brPlans'
import * as sentry from '../supabase/functions/_shared/sentry'
import * as cardCheckouts from '../supabase/functions/_shared/cardCheckouts'
import * as checkoutEligibility from '../supabase/functions/_shared/checkoutEligibility'
import * as membership from '../supabase/functions/_shared/membership'
import * as memberTrial from '../supabase/functions/_shared/memberTrial'
import * as membershipRails from '../supabase/functions/_shared/membershipRails'
import * as promoCharges from '../supabase/functions/_shared/promoCharges'

type Row = Record<string, unknown>

const env: Record<string, string> = {
  ASAAS_API_KEY: 'asaas-test-key',
  WOOVI_APP_ID: 'woovi-test-app',
  WOOVI_API_URL: 'https://api.woovi.com',
  SUPABASE_URL: 'https://db.example.invalid',
  SUPABASE_ANON_KEY: 'anon-test',
  SUPABASE_SERVICE_ROLE_KEY: 'service-test',
}
// The shared rail helpers read the function secrets from the global Deno, like on the edge.
;(globalThis as { Deno?: unknown }).Deno = { env: { get: (name: string) => env[name] } }

const userId = '00000000-0000-4000-8000-000000000001'
const plan = 'black-2026-member-annual-card'
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

function checkoutHandler(db: unknown) {
  let handler!: (request: Request) => Promise<Response>
  const source = readFileSync(resolve(__dirname, '../supabase/functions/asaas-checkout/index.ts'), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const modules: Record<string, unknown> = {
    'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => db },
    '../_shared/sentry.ts': sentry,
    '../_shared/asaasPayments.ts': asaasPayments,
    '../_shared/asaasPromoInvoice.ts': asaasPromoInvoice,
    '../_shared/billing.ts': billing,
    '../_shared/brPlans.ts': brPlans,
    '../_shared/cardCheckouts.ts': cardCheckouts,
    '../_shared/checkoutEligibility.ts': checkoutEligibility,
    '../_shared/membership.ts': membership,
    '../_shared/memberTrial.ts': memberTrial,
    '../_shared/membershipRails.ts': membershipRails,
    '../_shared/promoCharges.ts': promoCharges,
  }
  new Function('require', 'exports', 'Deno', compiled)(
    (name: string) => { if (!(name in modules)) throw new Error(`Unexpected dependency ${name}`); return modules[name] },
    {},
    { env: { get: (name: string) => env[name] }, serve: (value: typeof handler) => { handler = value } },
  )
  return handler
}

/** The database as asaas-checkout sees it: the offer answer, the record RPC and billing_attempts. */
function database(answers: { open?: Row | null; offerError?: string; recordError?: string } = {}) {
  const rows: Row[] = []
  const rpc = vi.fn(async (name: string) => {
    if (name === 'membership_card_offer') {
      if (answers.offerError) return { data: null, error: { code: '22023', message: answers.offerError } }
      return { data: { plan, amount: 59, tier: 'member', promoKey: 'black-2026-member-annual', replaces: {}, open: answers.open ?? null }, error: null }
    }
    if (name === 'record_card_offer_checkout') {
      return answers.recordError ? { data: null, error: { code: '22023', message: answers.recordError } } : { data: true, error: null }
    }
    return { data: true, error: null }
  })
  function from(table: string) {
    const filters: ((row: Row) => boolean)[] = []
    let mutation: Row | undefined
    const matches = () => rows.filter((row) => filters.every((test) => test(row)))
    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => { filters.push((row) => row[key] === value); return query },
      in: (key: string, values: unknown[]) => { filters.push((row) => values.includes(row[key])); return query },
      is: (key: string, value: null) => { filters.push((row) => (row[key] ?? null) === value); return query },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => ({ data: table === 'profiles' ? { paid_until: null, patron_until: null } : matches()[0] ?? null, error: null }),
      update: (row: Row) => { mutation = row; return query },
      upsert: async () => ({ error: null }),
      // Like PostgREST, an update answers with the rows it changed.
      then: (done: (value: { data: Row[]; error: null }) => unknown) => {
        const hit = matches()
        if (mutation) hit.forEach((row) => Object.assign(row, mutation))
        return Promise.resolve({ data: hit, error: null }).then(done)
      },
    }
    return query
  }
  const auth = { getUser: async () => ({ data: { user: { id: userId, email: 'bf@example.invalid' } } }) }
  return { rows, rpc, from, auth }
}

/**
 * Asaas and Woovi over the global fetch. `paid` lists the checkouts that already have a payment;
 * `onWooviRead` runs when Woovi is asked about a charge (a create that lands at that moment).
 */
function providers(options: { paid?: string[]; onWooviRead?: () => void } = {}) {
  const calls: string[] = []
  const checkouts = new Map<string, string>([['chk_old', 'ACTIVE'], ['chk_new', 'ACTIVE']])
  for (const id of options.paid ?? []) checkouts.set(id, 'PAID')
  const charges = new Map<string, string>([['charge-open', 'ACTIVE']])
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${url.origin}${url.pathname}`)
    if (url.origin === 'https://api.asaas.com' && url.pathname === '/v3/checkouts' && method === 'POST') {
      return Response.json({ id: 'chk_new', link: 'https://www.asaas.com/checkoutSession/show?id=chk_new' })
    }
    const cancel = url.pathname.match(/^\/v3\/checkouts\/([^/]+)\/cancel$/)
    if (url.origin === 'https://api.asaas.com' && cancel && method === 'POST') {
      if (checkouts.get(cancel[1]) !== 'ACTIVE') return Response.json({ errors: [{ code: 'invalid_action' }] }, { status: 400 })
      checkouts.set(cancel[1], 'CANCELED')
      return Response.json({ id: cancel[1], status: 'CANCELED' })
    }
    if (url.origin === 'https://api.asaas.com' && url.pathname === '/v3/payments') {
      const session = url.searchParams.get('checkoutSession') ?? ''
      const data = checkouts.get(session) === 'PAID' ? [{ id: 'pay_1', checkoutSession: session, status: 'CONFIRMED' }] : []
      return Response.json({ data, hasMore: false })
    }
    const charge = url.pathname.match(/^\/api\/v1\/charge\/([^/]+)$/)
    if (url.origin === 'https://api.woovi.com' && charge) {
      const id = decodeURIComponent(charge[1])
      if (method === 'DELETE') {
        charges.delete(id)
        return Response.json({ status: 'OK' })
      }
      options.onWooviRead?.()
      return charges.has(id) ? Response.json({ charge: { correlationID: id, status: charges.get(id) } })
        : Response.json({ error: 'Cobrança não encontrada' }, { status: 400 })
    }
    return Response.json({ error: 'unexpected call' }, { status: 599 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, checkouts, charges }
}

const post = () => new Request('https://example.invalid/asaas-checkout', {
  method: 'POST', body: JSON.stringify({ plan, origin: 'https://38zero.com.br' }),
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Black Friday card checkout: one open charge per account and offer (0178)', () => {
  it('sends the player back to the hosted checkout of the offer while it has time left', async () => {
    const db = database({ open: { provider: 'asaas', attemptKey: 'checkout:chk_old', plan, checkoutId: 'chk_old',
      createdAt: minutesAgo(10), checkoutUrl: 'https://www.asaas.com/checkoutSession/show?id=chk_old' } })
    const asaas = providers()
    const response = await checkoutHandler(db)(post())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_old' })
    expect(asaas.calls).toEqual([])
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['membership_card_offer'])
  })

  it('deletes the open Pix QR of the offer at Woovi before it opens the card checkout', async () => {
    const correlation = `${userId}:00000000-0000-4000-8000-0000000000a1`
    const db = database({ open: { provider: 'woovi', attemptKey: `attempt:${correlation}`, plan: 'black-2026-member-annual-pix',
      checkoutId: correlation, paymentId: 'charge-open', status: 'started' } })
    db.rows.push({ provider: 'woovi', attempt_key: `attempt:${correlation}`, user_id: userId, status: 'started', payment_id: 'charge-open' })
    const asaas = providers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const response = await checkoutHandler(db)(post())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://www.asaas.com/checkoutSession/show?id=chk_new' })
    expect(asaas.calls.indexOf('DELETE https://api.woovi.com/api/v1/charge/charge-open'))
      .toBeLessThan(asaas.calls.indexOf('POST https://api.asaas.com/v3/checkouts'))
    expect(asaas.charges.has('charge-open')).toBe(false)
    expect(db.rows[0]).toMatchObject({ status: 'canceled', error: 'promo-superseded' })
    expect(db.rpc).toHaveBeenCalledWith('record_card_offer_checkout', {
      p_user_id: userId, p_plan: plan, p_checkout_id: 'chk_new', p_email: 'bf@example.invalid',
      p_checkout_url: 'https://www.asaas.com/checkoutSession/show?id=chk_new', p_replaces: null,
    })
  })

  it('opens no new checkout while the open charge of the offer is already paid or cannot be closed', async () => {
    const db = database({ open: { provider: 'asaas', attemptKey: 'checkout:chk_old', plan, checkoutId: 'chk_old',
      createdAt: minutesAgo(50), checkoutUrl: 'https://www.asaas.com/checkoutSession/show?id=chk_old' } })
    const asaas = providers({ paid: ['chk_old'] })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await checkoutHandler(db)(post())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-pending' })
    expect(asaas.calls).toEqual([
      'POST https://api.asaas.com/v3/checkouts/chk_old/cancel',
      'GET https://api.asaas.com/v3/payments',
    ])
  })

  it('cancels the checkout it just created when the database finds another charge of the offer open', async () => {
    const db = database({ recordError: 'billing-promo-pending' })
    const asaas = providers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const response = await checkoutHandler(db)(post())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-pending' })
    expect(asaas.calls).toEqual([
      'POST https://api.asaas.com/v3/checkouts',
      'POST https://api.asaas.com/v3/checkouts/chk_new/cancel',
    ])
    expect(asaas.checkouts.get('chk_new')).toBe('CANCELED')
  })

  it('refuses an offer the account already bought, before any provider call', async () => {
    const db = database({ offerError: 'billing-promo-already-used' })
    const asaas = providers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await checkoutHandler(db)(post())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-already-used' })
    expect(asaas.calls).toEqual([])
  })

  // A Pix claim of the offer whose QR Woovi is still creating (review, 11/11): no charge ID yet, so
  // Woovi answers 404 for it until the create returns. That proves nothing about the QR to come.
  const correlation = `${userId}:00000000-0000-4000-8000-0000000000a1`
  const creating = (secondsAgo: number) => ({ provider: 'woovi', attemptKey: `attempt:${correlation}`, plan: 'black-2026-member-annual-pix',
    checkoutId: correlation, status: 'started', providerStatus: 'CREATING', updatedAt: minutesAgo(secondsAgo / 60) })

  it('waits for a Pix QR of the offer that is still being created, instead of opening the card beside it', async () => {
    const db = database({ open: creating(5) })
    db.rows.push({ provider: 'woovi', attempt_key: `attempt:${correlation}`, user_id: userId, status: 'started', provider_status: 'CREATING' })
    const asaas = providers()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await checkoutHandler(db)(post())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-pending' })
    expect(asaas.calls).toEqual([])
    expect(db.rows[0].status).toBe('started')
  })

  it('closes an abandoned Pix claim only while it still has no charge: a create that lands meanwhile keeps it, and no card opens', async () => {
    const db = database({ open: creating(60) })
    const claim: Row = { provider: 'woovi', attempt_key: `attempt:${correlation}`, user_id: userId, status: 'started', provider_status: 'CREATING' }
    db.rows.push(claim)
    // Woovi had no charge when asked; right then the late create saves its charge on the claim.
    const asaas = providers({ onWooviRead: () => Object.assign(claim, { payment_id: 'charge-late', provider_status: 'ACTIVE' }) })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const response = await checkoutHandler(db)(post())
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error: 'billing-promo-pending' })
    expect(asaas.calls).not.toContain('POST https://api.asaas.com/v3/checkouts')
    expect(claim).toMatchObject({ status: 'started', payment_id: 'charge-late' })
  })
})
