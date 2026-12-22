// @vitest-environment jsdom
//
// "Cancelar mesmo assim" on Minha assinatura for a card renewal bought on the website through Stripe,
// through the real billing code (billing.ts, membershipManage.ts) and the real Edge Functions:
// stripe-cancel inside the apps, create-portal on the website. Only Stripe, the database, the platform
// and the page's address are fake. membership_subscription_status() is read from the fake profile row
// the functions write, as migration 0186 reads it.
//
// The apps never open the Stripe Customer Portal: the portal can offer a plan change, and its way back
// leads to the site's plans and checkout, a purchase outside the store (App Store 3.1.1, Google Play
// payments policy). Inside the apps the renewal ends through the API and the page says so; the website
// keeps the portal.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import * as sharedBilling from '../supabase/functions/_shared/billing'
import * as stripeRenewal from '../supabase/functions/_shared/stripeRenewal'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { Subscription } from '../src/screens/Subscription'
import { setLang, type Lang } from '../src/i18n'
import { loadEdgeFunction } from './edge-function'
import * as errorLabel from '../supabase/functions/_shared/errorLabel'

type Platform = 'web' | 'ios' | 'android'
type Row = Record<string, unknown>

const server = vi.hoisted(() => ({
  /** The member's profile row, as the Edge Functions read and write it. */
  profile: {} as Record<string, unknown>,
  /** Patrono by card: Stripe's patron clock runs three days past the period it charged. */
  patron: false,
  /** The member's subscriptions at Stripe. */
  subscriptions: [] as { id: string; customer: string; status: string; cancel_at_period_end: boolean }[],
  /** Every portal session create-portal opened at Stripe. */
  sessions: [] as Record<string, unknown>[],
  /** Set to make Stripe refuse to list the customer's subscriptions. */
  stripeDown: false,
  invoke: vi.fn(),
  rpc: vi.fn(),
}))

// `ios` and `android` are the store builds inside the app shell (Capacitor on a device): isNativeApp()
// and isNativeExperience() are true and nativeStoreProvider() names the store.
const platformMocks = vi.hoisted(() => ({ platform: 'web' as Platform }))

vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => platformMocks.platform !== 'web',
  isNativeExperience: () => platformMocks.platform !== 'web',
  nativeStoreProvider: () => platformMocks.platform === 'ios' ? 'apple' : platformMocks.platform === 'android' ? 'google' : null,
}))

vi.mock('../src/nativeBilling', () => ({
  manageNativeSubscription: vi.fn(async () => ({ ok: true })),
  nativeBillingConfigured: () => platformMocks.platform !== 'web',
  nativePatronBillingConfigured: () => platformMocks.platform === 'ios',
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
}))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'member-1' }, access_token: 'member-1' } } }) },
    functions: { invoke: server.invoke },
    rpc: server.rpc,
  }),
}))

const headers = { Authorization: 'Bearer member-1' }
const PORTAL_URL = 'https://billing.stripe.com/p/session/test_member1'
/** The end of the period Stripe already charged: renews_at. */
const PERIOD_END = '2026-12-04T03:00:00.000Z'
const PATRON_UNTIL = '2026-12-07T03:00:00.000Z'
const PORTAL_OPENED = 'Abrimos o portal da assinatura. Conclua o cancelamento por lá.'
const RENEWAL_CANCELED = 'Renovação cancelada. Seu acesso continua até a data já paga.'
const COULD_NOT = 'Não consegui abrir o cancelamento agora.'

class FakeStripe {
  billingPortal = {
    sessions: {
      create: async (params: Row) => {
        server.sessions.push(params)
        return { url: PORTAL_URL }
      },
    },
  }

  subscriptions = {
    list: async (params: { customer: string }) => {
      if (server.stripeDown) throw Object.assign(new Error('An error occurred with our connection to Stripe.'), { statusCode: 500 })
      return { data: server.subscriptions.filter((sub) => sub.customer === params.customer).map((sub) => ({ ...sub })), has_more: false }
    },
    update: async (id: string, params: Row) => {
      const sub = server.subscriptions.find((entry) => entry.id === id)!
      Object.assign(sub, params)
      return { ...sub }
    },
  }
}

/** The member's profile row over PostgREST, for the caller-scoped and the service-role clients. */
function profiles() {
  return {
    select: () => {
      const query = {
        eq: () => query,
        maybeSingle: async () => ({ data: { stripe_customer_id: server.profile.stripe_customer_id ?? null }, error: null }),
      }
      return query
    },
    update: (values: Row) => {
      const filters: [string, unknown][] = []
      const query = {
        eq: (column: string, value: unknown) => { filters.push([column, value]); return query },
        then: (done: (value: { data: null; error: null }) => unknown) => {
          if (filters.every(([column, value]) => server.profile[column] === value)) Object.assign(server.profile, values)
          return Promise.resolve({ data: null, error: null }).then(done)
        },
      }
      return query
    },
  }
}

const database = {
  auth: { getUser: async () => ({ data: { user: { id: 'member-1', email: 'member@test.local' } } }) },
  from: (table: string) => {
    if (table !== 'profiles') throw new Error(`unexpected table ${table}`)
    return profiles()
  },
}

const modules = {
  'https://esm.sh/stripe@14.25.0?target=deno': { __esModule: true, default: FakeStripe },
  'https://esm.sh/@supabase/supabase-js@2.108.2': { createClient: () => database },
  '../_shared/billing.ts': sharedBilling,
  '../_shared/stripeRenewal.ts': stripeRenewal,
  '../_shared/errorLabel.ts': errorLabel,
}
const env = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service', STRIPE_SECRET_KEY: 'sk_test' }
const functions: Record<string, (request: Request) => Promise<Response>> = {
  'stripe-cancel': loadEdgeFunction('stripe-cancel', modules, env),
  'create-portal': loadEdgeFunction('create-portal', modules, env),
}

/** supabase-js: a non-2xx answer comes back as an error whose context is the Response. */
async function invokeFunction(name: string, body: unknown) {
  const response = await functions[name](new Request(`https://functions.test/${name}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer member-1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))
  return response.ok
    ? { data: await response.json(), error: null }
    : { data: null, error: { message: 'Edge Function returned a non-2xx status code', context: response } }
}

/**
 * Where Minha assinatura runs. The iOS shell (WKWebView) serves the app from capacitor://localhost and
 * the Android one from https://localhost. (The URL parser calls a capacitor: origin opaque, so it is
 * written out.) Setting location.href records a page the app would open outside itself.
 */
const PAGES: Record<Platform, string> = {
  web: 'https://38zero.com.br/assinatura',
  ios: 'capacitor://localhost/assinatura',
  android: 'https://localhost/assinatura',
}

function openPageAt(href: string) {
  const url = new URL(href)
  const page = {
    href,
    origin: url.protocol === 'capacitor:' ? `capacitor://${url.host}` : url.origin,
    protocol: url.protocol,
    host: url.host,
    hostname: url.hostname,
    port: url.port,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    assign: vi.fn(),
    replace: vi.fn(),
    reload: vi.fn(),
    toString: () => page.href,
  }
  vi.stubGlobal('location', page)
  return page
}

function on(platform: Platform) {
  platformMocks.platform = platform
  return openPageAt(PAGES[platform])
}

/**
 * membership_subscription_status() for this member. A Stripe member carries no paid_until: the access
 * runs to renews_at. Once asaas-cancel stopped an Asaas renewal the profile has no recurring rail left
 * (0118); a Stripe renewal set to end keeps its rail and reads canceled (0186).
 */
function statusRow() {
  const profile = server.profile
  const asaas = typeof profile.asaas_subscription_id === 'string'
  const asaasEnded = asaas && profile.asaas_canceled === true
  const rail = asaas ? (asaasEnded ? 'pix-once' : 'asaas-card') : 'stripe-card'
  const canceled = rail === 'stripe-card' && profile.stripe_canceled === true
  return {
    tier: server.patron ? 'patron' : 'member',
    rail,
    lifetimeMember: false,
    lifetimePatron: false,
    renewsAt: PERIOD_END,
    paidUntil: asaas ? PERIOD_END : null,
    patronUntil: server.patron ? PATRON_UNTIL : null,
    memberSince: null,
    subscriptionActive: rail !== 'pix-once' && !canceled,
    subscriptionCanceled: canceled,
    currentPlanKey: rail === 'pix-once' ? null : server.patron ? 'patron-card' : 'card',
    savedMemberDays: 0,
    pendingChange: null,
    payments: [],
    gifts: [],
  }
}

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  const asaas = typeof server.profile.asaas_subscription_id === 'string'
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'member-1',
    email: 'member@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: PERIOD_END,
    paidUntil: asaas ? PERIOD_END : null,
    patron: server.patron,
    patronUntil: server.patron ? PATRON_UNTIL : null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: asaas ? 'asaas' : 'stripe',
    subscriptionActive: asaas,
    subscriptionCanceled: server.profile.stripe_canceled === true,
    discordId: null,
    displayName: 'Jogador',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

function renderPage(auth: Partial<AuthValue> = {}) {
  return render(
    <AuthCtx.Provider value={authValue(auth)}>
      <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={() => {}} />
    </AuthCtx.Provider>,
  )
}

/** Opens the step before cancelling and confirms it, in whatever language the page speaks. */
async function cancelAnyway(container: HTMLElement) {
  await waitFor(() => expect(container.querySelector('.subscription-cancel-link')).not.toBeNull())
  fireEvent.click(container.querySelector('.subscription-cancel-link')!)
  fireEvent.click(container.querySelector('.subscription-cancel-confirm')!)
}

const statusReads = () => server.rpc.mock.calls.filter(([name]) => name === 'membership_subscription_status').length
const railText = (container: HTMLElement) => container.querySelector('.subscription-rail')?.textContent
const whenText = (container: HTMLElement) => container.querySelector('.subscription-when')?.textContent

const PLATFORMS = [['the website', 'web'], ['the iOS app', 'ios'], ['the Android app', 'android']] as const
const APPS = PLATFORMS.filter(([, platform]) => platform !== 'web')

beforeEach(() => {
  setLang('pt')
  vi.clearAllMocks()
  platformMocks.platform = 'web'
  server.profile = { id: 'member-1', stripe_customer_id: 'cus_member1', stripe_canceled: false }
  server.patron = false
  server.subscriptions = [{ id: 'sub_member1', customer: 'cus_member1', status: 'active', cancel_at_period_end: false }]
  server.sessions = []
  server.stripeDown = false
  server.rpc.mockImplementation(async (name: string) => name === 'membership_subscription_status'
    ? { data: statusRow(), error: null }
    : { data: null, error: { message: `${name} is not part of this test` } })
  server.invoke.mockImplementation(async (name: string, options?: { body?: unknown }) => {
    if (name in functions) return invokeFunction(name, options?.body)
    if (name === 'asaas-cancel') {
      server.profile.asaas_canceled = true
      return { data: { ok: true }, error: null }
    }
    return { data: null, error: { message: `${name} is not part of this test` } }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('cancelling a Stripe card renewal inside the apps', () => {
  // QA of PR #70: the iOS app could not reach the cancellation (create-portal refused its origin), and
  // the Android app opened the portal in Chrome while saying, behind it, that the renewal was canceled.
  it.each(APPS)('ends the renewal at the period end through stripe-cancel, without the portal, in %s', async (_where, platform) => {
    const page = on(platform)
    const { container } = renderPage()
    expect(await screen.findByText(/^Renova em /)).toBeTruthy()

    await cancelAnyway(container)
    expect((await screen.findByRole('status')).textContent).toBe(RENEWAL_CANCELED)
    expect(server.invoke.mock.calls).toEqual([['stripe-cancel', { headers, body: {} }]])
    expect(server.subscriptions).toEqual([{ id: 'sub_member1', customer: 'cus_member1', status: 'active', cancel_at_period_end: true }])
    expect(server.profile.stripe_canceled).toBe(true)
    // No portal session, and nothing opened outside the app.
    expect(server.sessions).toEqual([])
    expect(page.href).toBe(PAGES[platform])
  })

  it.each(APPS)('shows the renewal as canceled when the page reads the account again, in %s', async (_where, platform) => {
    on(platform)
    const refreshProfile = vi.fn(async () => true)
    const { container } = renderPage({ refreshProfile })
    await cancelAnyway(container)
    await waitFor(() => expect(statusReads()).toBe(2))
    expect(refreshProfile).toHaveBeenCalledOnce()

    await waitFor(() => expect(railText(container)).toBe('Assinatura feita fora do app · renovação cancelada'))
    expect(whenText(container)).toBe('Vence em 04 de dezembro de 2026')
    expect(document.body.textContent).not.toContain('Renova em')
    // Nothing is left to cancel, and the app offers nothing to buy and names no Pix or price.
    expect(container.querySelector('.subscription-cancel-link')).toBeNull()
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['← voltar'])
    expect(document.body.textContent).not.toMatch(/pix|R\$/i)
  })

  it.each([
    ['pt', RENEWAL_CANCELED, 'Assinatura feita fora do app · renovação cancelada', 'Vence em 04 de dezembro de 2026'],
    ['en', 'Renewal canceled. Your access continues until the date you already paid for.', 'Subscription made outside the app · renewal canceled', 'Ends on December 04, 2026'],
    ['es', 'Renovación cancelada. Tu acceso continúa hasta la fecha ya pagada.', 'Suscripción hecha fuera de la app · renovación cancelada', 'Vence el 04 de diciembre de 2026'],
  ] as const)('words it in %s', async (lang, message, rail, when) => {
    for (const platform of ['ios', 'android'] as const) {
      setLang(lang as Lang)
      on(platform)
      server.profile.stripe_canceled = false
      server.subscriptions[0].cancel_at_period_end = false
      server.rpc.mockClear()
      const view = renderPage()
      await cancelAnyway(view.container)

      expect((await screen.findByRole('status')).textContent).toBe(message)
      await waitFor(() => expect(statusReads()).toBe(2))
      await waitFor(() => expect(railText(view.container)).toBe(rail))
      expect(whenText(view.container)).toBe(when)
      view.unmount()
    }
  })

  // The period Stripe charged ends the subscription and the access with it: the card Patrono clock
  // runs three days longer only to absorb a late renewal.
  it.each(APPS)('dates a canceled card Patrono by the end of the period Stripe charged, in %s', async (_where, platform) => {
    on(platform)
    server.patron = true
    server.profile.stripe_canceled = true
    const { container } = renderPage()
    await waitFor(() => expect(whenText(container)).toBe('Vence em 04 de dezembro de 2026'))
    expect(railText(container)).toBe('Assinatura feita fora do app · renovação cancelada')
  })

  it.each(APPS)('shows a renewal canceled elsewhere as ending, with nothing to cancel, in %s', async (_where, platform) => {
    on(platform)
    server.profile.stripe_canceled = true
    const { container } = renderPage()
    await waitFor(() => expect(railText(container)).toBe('Assinatura feita fora do app · renovação cancelada'))
    expect(whenText(container)).toBe('Vence em 04 de dezembro de 2026')
    expect(container.querySelector('.subscription-cancel-link')).toBeNull()
  })

  it.each(APPS)('keeps the cancel step open with the usual error when Stripe fails, in %s', async (_where, platform) => {
    const page = on(platform)
    server.stripeDown = true
    const { container } = renderPage()
    await cancelAnyway(container)

    expect(await screen.findByText(COULD_NOT)).toBeTruthy()
    expect(server.invoke.mock.calls.map(([name]) => name)).toEqual(['stripe-cancel'])
    expect(server.profile.stripe_canceled).toBe(false)
    expect(server.subscriptions[0].cancel_at_period_end).toBe(false)
    expect(page.href).toBe(PAGES[platform])
    expect(container.querySelector('.subscription-cancel-confirm')).not.toBeNull()
    expect(statusReads()).toBe(1)
  })

  it.each(APPS)('keeps the cancel step open with the usual error when the account has no Stripe customer, in %s', async (_where, platform) => {
    on(platform)
    server.profile.stripe_customer_id = null
    const { container } = renderPage()
    await cancelAnyway(container)

    expect(await screen.findByText(COULD_NOT)).toBeTruthy()
    expect(server.invoke.mock.calls.map(([name]) => name)).toEqual(['stripe-cancel'])
    expect(server.sessions).toEqual([])
  })
})

describe('cancelling a Stripe card renewal on the website', () => {
  it('opens the portal from the page, with its own origin as the way back, and says only that it opened', async () => {
    const page = on('web')
    const { container } = renderPage()
    expect(await screen.findByText(/^Renova em /)).toBeTruthy()

    await cancelAnyway(container)
    await waitFor(() => expect(page.href).toBe(PORTAL_URL))
    expect(server.invoke.mock.calls).toEqual([['create-portal', { headers, body: { origin: 'https://38zero.com.br' } }]])
    expect(server.sessions).toEqual([{ customer: 'cus_member1', return_url: 'https://38zero.com.br/?account=1' }])
    expect((await screen.findByRole('status')).textContent).toBe(PORTAL_OPENED)
    // Nothing ends until the member confirms it in the portal.
    expect(server.subscriptions[0].cancel_at_period_end).toBe(false)
    expect(server.profile.stripe_canceled).toBe(false)
  })

  it.each([
    'https://www.38zero.com.br',
    'https://38nil.fun',
    'https://8nil.fun',
    'https://003dbb04.38nil.pages.dev',
    'http://localhost:5173',
  ])('keeps the website on its own origin, %s', async (origin) => {
    platformMocks.platform = 'web'
    const page = openPageAt(`${origin}/assinatura`)
    const { container } = renderPage()
    await cancelAnyway(container)

    await waitFor(() => expect(page.href).toBe(PORTAL_URL))
    expect(server.invoke.mock.calls).toEqual([['create-portal', { headers, body: { origin } }]])
    expect(server.sessions).toEqual([{ customer: 'cus_member1', return_url: `${origin}/?account=1` }])
  })

  // stripe-webhook records a cancel made in the portal. The page stops promising a renewal and keeps
  // its way to the portal, where the member can also resume it.
  it.each([
    ['pt', 'Cartão · renovação cancelada', 'Vence em 04 de dezembro de 2026'],
    ['en', 'Card · renewal canceled', 'Ends on December 04, 2026'],
    ['es', 'Tarjeta · renovación cancelada', 'Vence el 04 de diciembre de 2026'],
  ] as const)('shows a renewal canceled in the portal as ending, in %s, and still reaches the portal', async (lang, rail, when) => {
    setLang(lang as Lang)
    const page = on('web')
    server.profile.stripe_canceled = true
    const { container } = renderPage()
    await waitFor(() => expect(railText(container)).toBe(rail))
    expect(whenText(container)).toBe(when)

    await cancelAnyway(container)
    await waitFor(() => expect(page.href).toBe(PORTAL_URL))
    expect(server.invoke.mock.calls.map(([name]) => name)).toEqual(['create-portal'])
  })
})

describe('cancelling an Asaas card renewal on Minha assinatura', () => {
  it.each(PLATFORMS)('still cancels it in place from %s and says so', async (_where, platform) => {
    server.profile = { id: 'member-1', asaas_subscription_id: 'sub_asaas', asaas_canceled: false }
    const page = on(platform)
    const { container } = renderPage()
    expect(await screen.findByText(/^Renova em /)).toBeTruthy()

    await cancelAnyway(container)
    expect(await screen.findByText(RENEWAL_CANCELED)).toBeTruthy()
    expect(server.invoke.mock.calls).toEqual([['asaas-cancel', { headers, body: {} }]])
    expect(page.href).toBe(PAGES[platform])
    expect(await screen.findByText(/^Vence em /)).toBeTruthy()
  })
})

it('ignores a portal link that arrives after the session changes', async () => {
  const page = on('web')
  const reply = Promise.withResolvers<unknown>()
  server.invoke.mockReturnValueOnce(reply.promise)
  let current = true
  const refreshProfile = vi.fn(async () => true)
  const { container } = renderPage({ isSessionCurrent: () => current, refreshProfile })
  await cancelAnyway(container)
  await waitFor(() => expect(server.invoke).toHaveBeenCalledOnce())
  current = false
  await act(async () => { reply.resolve({ data: { url: PORTAL_URL }, error: null }) })
  expect(page.href).toBe(PAGES.web)
  expect(refreshProfile).not.toHaveBeenCalled()
  expect(screen.queryByRole('status')).toBeNull()
})
