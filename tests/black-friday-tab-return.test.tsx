// @vitest-environment jsdom
//
// QA of PR #54 (11/11): the card of a Black Friday offer was paid in another tab, and this tab, never
// reloaded, still showed the account as GRÁTIS while the top bar and the plans page kept selling the
// member year. When the tab comes back to the foreground it reads the profile and the offer status
// again (src/tabReturn.ts): once per return, after a short debounce, never on a timer.
//
// Real AuthProvider, real Black Friday status store, real top bar, plans page and account drawer;
// only Supabase is in memory. On the plans page the member year is a campaign plan of the picker,
// and the Patrono year an offer card of the Patrono section. The same holds outside Brazil, where
// the offers are in US dollars and the card is Stripe's: the status rows carry both currencies and
// each visitor reads its own.
import './dom-setup'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'
import { setLang } from '../src/i18n'

const DAY = 86_400_000

const db = vi.hoisted(() => ({
  profile: {} as Record<string, unknown>,
  memberYearBought: false,
  profileReads: 0,
  statusReads: 0,
  // The website outside Brazil: Stripe sells the offers in US dollars.
  usd: false,
}))

function blackFridayRows() {
  const startsAt = new Date(Date.now() - DAY).toISOString()
  const endsAt = new Date(Date.now() + 2 * DAY).toISOString()
  return [
    // The account answers of the two currencies are separate: the one that is not this visitor's
    // says the opposite, so a surface reading the wrong column fails the test.
    {
      key: 'black-2026-member-annual', tier: 'member', amount_brl: 59, remaining: 999_000, starts_at: startsAt, ends_at: endsAt, active: true,
      eligible: db.usd ? db.memberYearBought : !db.memberYearBought,
      amount_usd: 29, renewal_usd: 45, eligible_usd: db.usd ? !db.memberYearBought : db.memberYearBought,
    },
    {
      key: 'black-2026-patron-annual', tier: 'patron', amount_brl: 179, remaining: 999_000, starts_at: startsAt, ends_at: endsAt, active: true,
      eligible: !db.usd, amount_usd: 89, renewal_usd: 180, eligible_usd: db.usd,
    },
  ]
}

const supabase = vi.hoisted(() => ({
  client: null as unknown,
}))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: async () => supabase.client }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => false,
  isNativeExperience: () => false,
  nativeStoreProvider: () => null,
  NATIVE_APP_BUILD: false,
}))
vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/nativeBilling')>(),
  nativeBillingConfigured: () => false,
  nativePatronBillingConfigured: () => false,
  setNativeStoreUserId: vi.fn(),
  syncNativePurchases: vi.fn(async () => {}),
}))
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => !db.usd,
  wooviPixAvailable: () => !db.usd,
  asaasCardOffersAvailable: () => !db.usd,
  stripeCardOffersAvailable: () => db.usd,
  billingConfigured: () => true,
}))
vi.mock('../src/components/announceLogic', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/components/announceLogic')>(),
  showAnnouncementForHost: () => true,
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/publicMemberCount', () => ({ cachedPublicMemberCount: () => null, loadPublicMemberCount: async () => null }))

const { AuthProvider } = await import('../src/auth')
const { AnnounceBar } = await import('../src/components/AnnounceBar')
const { AccountModal } = await import('../src/components/AccountModal')
const { Benefits } = await import('../src/screens/Benefits')

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  // A stored session boots Auth at once, like a returning player.
  localStorage.setItem('sb-test-auth-token', '{}')
  Object.assign(db, { profile: { paid: false, display_name: 'Craque' }, memberYearBought: false, profileReads: 0, statusReads: 0, usd: false })
  const session = { user: { id: 'user-black-friday', email: 'craque@test.local' } } as Session
  supabase.client = {
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            db.profileReads += 1
            return { data: { ...db.profile }, error: null }
          },
        }),
      }),
    }),
    // supabase-js answers a call with a builder: awaited as it is, or after abortSignal().
    rpc: (name: string) => {
      const promoStatus = name === 'membership_promo_status'
      if (promoStatus) db.statusReads += 1
      const answer = Promise.resolve({ data: promoStatus ? blackFridayRows() : null, error: null })
      return Object.assign(answer, { abortSignal: () => answer })
    },
  }
})

afterEach(() => {
  vi.useRealTimers()
  delete (document as { visibilityState?: unknown }).visibilityState
  delete (document as { hidden?: unknown }).hidden
})

it.each([
  ['in Brazil, on the Asaas card', false, 'Membro anual R$59', 'Patrono anual R$179', {
    paid_until: new Date(Date.now() + 370 * DAY).toISOString(),
    billing_provider: 'asaas',
    asaas_customer_id: 'cus_1',
    asaas_subscription_id: 'sub_1',
  }],
  // A Stripe member has no paid_until: the profile only says it pays on Stripe.
  ['outside Brazil, in US dollars on Stripe', true, 'Membro anual US$29', 'Patrono anual US$89', {
    billing_provider: 'stripe',
    stripe_customer_id: 'cus_1',
  }],
] as const)('shows the account as a member and stops selling the bought offer once the tab comes back (%s)', async (_where, usd, memberYear, patronYear, paidProfile) => {
  db.usd = usd
  vi.useFakeTimers({ shouldAdvanceTime: true })
  render(
    <AuthProvider>
      <AnnounceBar onBlackFriday={() => {}} />
      <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={() => {}} />
      <AccountModal open onClose={() => {}} />
    </AuthProvider>,
  )
  const drawer = await screen.findByRole('dialog', { name: 'Sua conta' })
  await waitFor(() => expect(within(drawer).getByText('GRÁTIS')).toBeTruthy())
  const bar = await screen.findByRole('button', { name: /BLACK FRIDAY 38-0/ })
  expect(bar.textContent).toContain(`${memberYear} · ${patronYear}`)
  expect(bar.textContent).not.toContain(usd ? 'R$' : 'US$')
  const campaignPlan = () => document.querySelector('.benefits-page .member-plan.is-campaign')
  await waitFor(() => expect(campaignPlan()).toBeTruthy())
  expect(campaignPlan()?.querySelector('.member-plan-price b')?.textContent).toBe(memberYear.replace('Membro anual ', ''))
  expect(document.querySelector('.benefits-page [data-offer="patron-annual"]')).toBeTruthy()
  const reads = { profile: db.profileReads, status: db.statusReads }

  // Nothing polls the profile while the tab stays put.
  await act(async () => { vi.advanceTimersByTime(3 * 60_000) })
  expect(db.profileReads).toBe(reads.profile)

  // The player leaves for another tab and pays the member year by card there.
  setVisibility('hidden')
  db.profile = { paid: true, display_name: 'Craque', ...paidProfile }
  db.memberYearBought = true
  const statusBefore = db.statusReads

  // Back to this tab: the visibilitychange and the focus of the return make one profile read.
  setVisibility('visible')
  window.dispatchEvent(new Event('focus'))
  await act(async () => { vi.advanceTimersByTime(1_000) })

  await waitFor(() => expect(within(drawer).getByText('★ MEMBRO')).toBeTruthy())
  expect(within(drawer).queryByText('GRÁTIS')).toBeNull()
  await waitFor(() => expect(screen.getByRole('button', { name: /BLACK FRIDAY 38-0/ }).textContent).not.toContain('Membro anual'))
  expect(screen.getByRole('button', { name: /BLACK FRIDAY 38-0/ }).textContent).toContain(patronYear)
  // The page of a member has no picker, and its card does not offer the year the account just bought.
  expect(campaignPlan()).toBeNull()
  expect(document.querySelector('.benefits-page [data-offer="member-annual"]')).toBeNull()
  expect(document.querySelector('.benefits-page [data-offer="patron-annual"]')).toBeTruthy()
  expect(screen.getByText('Você já é do clube.')).toBeTruthy()
  expect(db.profileReads).toBe(reads.profile + 1)
  expect(db.statusReads).toBeGreaterThan(statusBefore)
})
