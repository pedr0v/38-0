// @vitest-environment jsdom
//
// The OFFER side of the 7-day free trial of the membership (docs/member-trial.md): the A/B arm of
// the device and of the account, who is offered the trial, the "7 dias grátis" member calls, the
// plan picker that opens on the trial plan, the terms under its button, and the checkout request.
// The server side (window, arm claim, eligibility, `asaas-checkout`) is mocked at the Supabase
// client: the site's own `startCheckout`, promo status store and drawer run for real.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect, type ReactNode } from 'react'

import { AD_SLOTS } from '../src/ads'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { startCheckout } from '../src/billing'
import { checkoutAfterOAuth, rememberCheckoutForOAuth, waitingCheckoutLabel } from '../src/checkoutSignIn'
import { AccountModal } from '../src/components/AccountModal'
import { DraftMemberPerk } from '../src/components/DraftAlbum'
import { MemberBand } from '../src/components/home/MemberBand'
import { MemberOffer } from '../src/components/MemberOffer'
import { PaperInsert } from '../src/components/PaperInsert'
import { SiteHeader, type SiteHeaderProps } from '../src/components/SiteHeader'
import { setLang, type Lang } from '../src/i18n'
import { memberCallPromise, type MemberCallPrice } from '../src/memberCallPrice'
import { useMemberPlanChoice } from '../src/memberPlanChoice'
import {
  claimMemberTrialArm, drawDeviceArm, memberTrialTerms, readAccountArm, readDeviceArm, startMemberTrialCheckout, useMemberTrial,
  TRIAL_CLAIM_WAIT_MS, TRIAL_DAYS, TRIAL_PROMO_KEY,
} from '../src/memberTrial'
import { dollarPricePeriodLabel, pricePeriodLabel, type MembershipPromoStatus } from '../src/membershipTiers'
import { Benefits } from '../src/screens/Benefits'

const supabaseMocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  invoke: vi.fn(),
  rpc: vi.fn(),
  // What `claim_membership_trial_arm` answers: the arm, null (window closed) or an error.
  claim: vi.fn(),
}))

const billingMocks = vi.hoisted(() => ({
  brazil: true,
  asaasCard: true,
  wooviPix: true,
  pixRecurring: true,
  pix: true,
  annual: true,
  promos: [] as unknown[],
  promoStatus: vi.fn(),
}))

const nativeMocks = vi.hoisted(() => ({ native: false }))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: vi.fn(async () => ({
    auth: { getSession: supabaseMocks.getSession },
    functions: { invoke: supabaseMocks.invoke },
    rpc: supabaseMocks.rpc,
  })),
}))

// The market gates only: `startCheckout` and the price helpers stay the real ones.
vi.mock('../src/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billing')>()),
  billingConfigured: () => true,
  annualBillingAvailable: () => billingMocks.annual,
  pixAvailable: () => billingMocks.pix,
  wooviPixAvailable: () => billingMocks.wooviPix,
  pixRecurringAvailable: () => billingMocks.pixRecurring,
  isBrazilBillingHost: () => billingMocks.brazil,
  asaasCardOffersAvailable: () => billingMocks.brazil && billingMocks.asaasCard,
  stripeCardOffersAvailable: () => false,
  fetchMembershipPromoStatus: billingMocks.promoStatus,
  priceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => billingMocks.brazil
    ? `${cycle === 'annual' ? 'R$90' : 'R$10'}${pricePeriodLabel(cycle)}`
    : `${cycle === 'annual' ? 'US$45' : 'US$5'}${dollarPricePeriodLabel(cycle)}`,
}))

// A store build: the native experience, its store provider and its store prices.
vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeExperience: () => nativeMocks.native,
  isNativeApp: () => nativeMocks.native,
  nativeStoreProvider: () => (nativeMocks.native ? 'apple' : null),
}))
vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/nativeBilling')>()),
  nativeBillingConfigured: () => nativeMocks.native,
  nativePatronBillingConfigured: () => false,
  nativePriceLabel: vi.fn(async (cycle: 'monthly' | 'annual') => (cycle === 'annual' ? 'R$ 119,90' : 'R$ 14,90')),
}))

vi.mock('../src/ads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ads')>()),
  adsAllowedOnHost: () => true,
  loadAdSense: async () => 'blocked',
}))
vi.mock('../src/multiplayerProfile', () => ({ fetchMyMultiplayerPublicProfile: async () => ({ ok: false }) }))
vi.mock('../src/publicMemberCount', () => ({ cachedPublicMemberCount: () => null, loadPublicMemberCount: async () => null }))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/turnstile', () => ({ loadTurnstile: vi.fn(async () => false), turnstileSiteKey: undefined }))
vi.mock('../src/components/WooviPixCheckout', () => ({ WooviPixCheckout: () => null }))

// The clock of every test: 20/11/2026 at noon in Brasília. 15:00Z keeps the day the same from UTC-12
// to UTC+8, so `dd/mm` does not depend on the machine.
const NOW = '2026-11-20T15:00:00.000Z'
const OPENED = '2026-11-18T15:00:00.000Z'
const FIRST_CHARGE_DAY = '27/11'
const DEVICE_KEY = '38-0:trial-7d'

function trialRow(overrides: Partial<MembershipPromoStatus> = {}): MembershipPromoStatus {
  return { key: TRIAL_PROMO_KEY, tier: 'member', amountBrl: 0, remaining: 0, startsAt: OPENED, endsAt: null, active: true, eligible: null, ...overrides }
}

function blackFridayRows(): MembershipPromoStatus[] {
  const open = { remaining: 999_000, startsAt: OPENED, endsAt: '2026-11-30T03:00:00.000Z', active: true }
  return [
    { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, ...open },
    { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, ...open },
  ]
}

function storeArm(key: string, variant: 'trial' | 'control', cohort: 'new' | 'existing' = 'new') {
  localStorage.setItem(key, JSON.stringify({ variant, cohort, at: OPENED }))
}

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: null,
    subscriptionActive: false,
    subscriptionCanceled: false,
    storeSubscriptionRenews: false,
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    favoriteClub: null,
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
    ...overrides,
  }
}

let accountCount = 0
/** A signed-in free account with an id of its own: the claims of the page are kept per account. */
function freeAccount(overrides: Partial<AuthValue> = {}): AuthValue {
  accountCount += 1
  const userId = `trial-user-${accountCount}`
  supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: userId } } } })
  return authValue({ userId, email: 'craque@example.com', isRegistered: true, displayName: 'Craque', ...overrides })
}

function renderWith(auth: AuthValue, children: ReactNode) {
  return render(<AuthCtx.Provider value={auth}>{children}</AuthCtx.Provider>)
}

/** Lets the promo status read (and a claim) answer and the readers render again. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function TrialProbe() {
  const trial = useMemberTrial()
  return <output data-offered={String(trial.offered)} data-variant={trial.variant ?? ''} data-cohort={trial.cohort ?? ''} data-first-charge={trial.firstChargeAt.toISOString()} />
}
const probe = () => document.querySelector('output')!
const offered = () => probe().dataset.offered

function headerProps(overrides: Partial<SiteHeaderProps> = {}): SiteHeaderProps {
  return {
    crumb: 'Ranking',
    current: 'ranking',
    onHome: vi.fn(),
    onUpsell: vi.fn(),
    onAccount: vi.fn(),
    actions: { home: vi.fn(), daily: vi.fn(), multiplayer: vi.fn(), solo: vi.fn(), ranking: vi.fn(), trophies: vi.fn(), friends: vi.fn() },
    lang: 'pt',
    onLang: vi.fn(),
    theme: 'light',
    onToggleTheme: vi.fn(),
    friendsUnread: 0,
    ...overrides,
  }
}

const gtagEvents = (gtag: ReturnType<typeof vi.fn>, name: string) =>
  gtag.mock.calls.filter(([kind, event]) => kind === 'event' && event === name).map(([, , payload]) => payload as Record<string, unknown>)

/** The sheet before the Asaas page: the visitor goes on (tests/member-trial-intro.test.tsx covers it). */
async function continueToAsaas() {
  fireEvent.click(screen.getByRole('button', { name: /Asaas/ }))
  await settle()
}

const refusedWith = (code: string, status: number) => ({
  data: null,
  error: { message: 'Edge Function returned a non-2xx status code', context: new Response(JSON.stringify({ error: code }), { status }) },
})

let gtag: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  setLang('pt')
  localStorage.clear()
  sessionStorage.clear()
  gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
  vi.stubEnv('VITE_ASAAS_ENABLED', '1')
  vi.stubEnv('VITE_ABACATEPAY_ENABLED', '')
  vi.stubEnv('VITE_WOOVI_ENABLED', '')
  vi.stubGlobal('IntersectionObserver', undefined)
  Object.assign(billingMocks, { brazil: true, asaasCard: true, wooviPix: true, pixRecurring: true, pix: true, annual: true, promos: [trialRow()] })
  billingMocks.promoStatus.mockReset()
  billingMocks.promoStatus.mockImplementation(async () => billingMocks.promos)
  nativeMocks.native = false
  supabaseMocks.getSession.mockReset()
  supabaseMocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'buyer' } } } })
  supabaseMocks.invoke.mockReset()
  supabaseMocks.claim.mockReset()
  supabaseMocks.claim.mockImplementation(async (args: { p_variant: string; p_cohort: string }) => ({ data: { variant: args.p_variant, cohort: args.p_cohort }, error: null }))
  supabaseMocks.rpc.mockReset()
  supabaseMocks.rpc.mockImplementation(async (name: string, args: unknown) => (name === 'claim_membership_trial_arm'
    ? supabaseMocks.claim(args)
    : { data: null, error: null }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (window as unknown as { gtag?: unknown }).gtag
})

const claimCalls = () => supabaseMocks.rpc.mock.calls.filter(([name]) => name === 'claim_membership_trial_arm')

describe('the arm of the device', () => {
  it('is drawn once, 50/50 from the random source, while the window is open', () => {
    const row = trialRow()
    const first = drawDeviceArm(row, { random: () => 0.49, firstSeen: '2026-11-19T10:00:00.000Z' })
    expect(first).toEqual({ variant: 'trial', cohort: 'new', at: NOW })
    expect(JSON.parse(localStorage.getItem(DEVICE_KEY)!)).toEqual(first)
    // Drawn once: a later draw returns the stored arm, whatever the random source says.
    const random = vi.fn(() => 0.99)
    expect(drawDeviceArm(row, { random, firstSeen: '2026-11-19T10:00:00.000Z' })).toEqual(first)
    expect(random).not.toHaveBeenCalled()

    localStorage.clear()
    expect(drawDeviceArm(row, { random: () => 0.5, firstSeen: '2026-11-19T10:00:00.000Z' })).toMatchObject({ variant: 'control', cohort: 'new' })
  })

  it('always gives the trial to a device seen before the window opened, without drawing', () => {
    const random = vi.fn(() => 0.99)
    expect(drawDeviceArm(trialRow(), { random, firstSeen: '2026-10-01T10:00:00.000Z' })).toMatchObject({ variant: 'trial', cohort: 'existing' })
    expect(random).not.toHaveBeenCalled()
  })

  it('reads the first visit of the device from the boot marker', () => {
    localStorage.setItem('38-0:first-seen', '2026-09-01T10:00:00.000Z')
    expect(drawDeviceArm(trialRow(), { random: () => 0.99 })).toMatchObject({ variant: 'trial', cohort: 'existing' })
    localStorage.clear()
    localStorage.setItem('38-0:first-seen', '2026-11-19T10:00:00.000Z')
    expect(drawDeviceArm(trialRow(), { random: () => 0.99 })).toMatchObject({ variant: 'control', cohort: 'new' })
  })

  it('draws nothing while the window is closed, on the page either', async () => {
    expect(drawDeviceArm(trialRow({ active: false }), { random: () => 0 })).toBeNull()
    expect(drawDeviceArm(null, { random: () => 0 })).toBeNull()
    expect(localStorage.getItem(DEVICE_KEY)).toBeNull()

    billingMocks.promos = [trialRow({ active: false })]
    renderWith(authValue(), <TrialProbe />)
    await settle()
    expect(billingMocks.promoStatus).toHaveBeenCalled()
    expect(localStorage.getItem(DEVICE_KEY)).toBeNull()
    expect(probe().dataset.variant).toBe('')

    // Control: the open window draws on the same page.
    cleanup()
    billingMocks.promos = [trialRow()]
    renderWith(authValue(), <TrialProbe />)
    await settle()
    expect(readDeviceArm()).not.toBeNull()
  })
  it('draws once on the page, and a new account object does not draw it again', async () => {
    // Storage refuses the arm, so the page keeps no arm and the device stays drawable: only the
    // effect's own boundary (the window opening) decides how often it draws.
    const setItem = localStorage.setItem.bind(localStorage)
    vi.spyOn(localStorage, 'setItem').mockImplementation((key: string, value: string) => {
      if (key === DEVICE_KEY) throw new Error('quota')
      setItem(key, value)
    })
    localStorage.setItem('38-0:first-seen', '2026-11-19T10:00:00.000Z')
    const random = vi.spyOn(globalThis.crypto, 'getRandomValues')
    const view = renderWith(authValue(), <TrialProbe />)
    await settle()
    expect(readDeviceArm()).toBeNull()
    expect(random).toHaveBeenCalledTimes(1)

    for (const displayName of ['Outro', 'Mais um']) {
      view.rerender(<AuthCtx.Provider value={authValue({ displayName })}><TrialProbe /></AuthCtx.Provider>)
      await settle()
    }
    expect(random).toHaveBeenCalledTimes(1)
  })
})

describe('the arm of the account', () => {
  it('is claimed once per account, and the server answer wins over the device and is stored', async () => {
    storeArm(DEVICE_KEY, 'trial', 'new')
    supabaseMocks.claim.mockImplementation(async () => ({ data: { variant: 'control', cohort: 'existing' }, error: null }))
    const auth = freeAccount()
    renderWith(auth, <><TrialProbe /><MemberBand onSubscribe={() => {}} /></>)
    await settle()
    expect(claimCalls()).toEqual([['claim_membership_trial_arm', { p_variant: 'trial', p_cohort: 'new' }]])
    expect(readAccountArm(auth.userId!)).toMatchObject({ variant: 'control', cohort: 'existing' })
    // The device follows the account, so it keeps the arm after a sign-out.
    expect(readDeviceArm()).toMatchObject({ variant: 'control', cohort: 'existing' })
    expect(probe().dataset.variant).toBe('control')
    expect(offered()).toBe('false')

    // Another visit of the same account asks nothing: the stored answer is the arm.
    cleanup()
    renderWith(auth, <TrialProbe />)
    await settle()
    expect(claimCalls()).toHaveLength(1)
  })

  it('offers nothing after a failed claim, keeps nothing, and asks again on the next visit', async () => {
    storeArm(DEVICE_KEY, 'trial', 'new')
    billingMocks.promos = [trialRow({ eligible: true })]
    supabaseMocks.claim.mockImplementation(async () => ({ data: null, error: { message: 'boom' } }))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const auth = freeAccount()
    renderWith(auth, <TrialProbe />)
    await settle()
    expect(claimCalls()).toHaveLength(1)
    expect(readAccountArm(auth.userId!)).toBeNull()
    expect(offered()).toBe('false')
    // The same page does not ask again.
    cleanup()
    renderWith(auth, <TrialProbe />)
    await settle()
    expect(claimCalls()).toHaveLength(1)

    // The next visit (a new page: a fresh module) asks again; this time the server answers.
    supabaseMocks.claim.mockImplementation(async () => ({ data: { variant: 'trial', cohort: 'new' }, error: null }))
    vi.resetModules()
    const fresh = await import('../src/memberTrial')
    await expect(fresh.claimMemberTrialArm(auth.userId!, { variant: 'trial', cohort: 'new' })).resolves.toMatchObject({ variant: 'trial' })
    expect(claimCalls()).toHaveLength(2)
    expect(readAccountArm(auth.userId!)).toMatchObject({ variant: 'trial', cohort: 'new' })
  })

  it('claims when the account changes, and not when the same account comes in a new object', async () => {
    storeArm(DEVICE_KEY, 'trial', 'new')
    // The answers wait, so both accounts are still claimable when the page switches between them.
    const answers: Array<() => void> = []
    supabaseMocks.claim.mockImplementation((args: { p_variant: string; p_cohort: string }) => new Promise((resolve) => {
      answers.push(() => resolve({ data: { variant: args.p_variant, cohort: args.p_cohort }, error: null }))
    }))
    const first = freeAccount()
    const view = renderWith(first, <TrialProbe />)
    await settle()
    expect(claimCalls()).toHaveLength(1)

    view.rerender(<AuthCtx.Provider value={{ ...first, displayName: 'Outro' }}><TrialProbe /></AuthCtx.Provider>)
    await settle()
    expect(claimCalls()).toHaveLength(1)

    const second = freeAccount()
    view.rerender(<AuthCtx.Provider value={second}><TrialProbe /></AuthCtx.Provider>)
    await settle()
    expect(claimCalls()).toHaveLength(2)
    view.rerender(<AuthCtx.Provider value={{ ...second, displayName: 'Outro' }}><TrialProbe /></AuthCtx.Provider>)
    await settle()
    expect(claimCalls()).toHaveLength(2)

    for (const answer of answers) answer()
    await settle()
    expect(readAccountArm(first.userId!)).toMatchObject({ variant: 'trial' })
    expect(readAccountArm(second.userId!)).toMatchObject({ variant: 'trial' })
    expect(claimCalls()).toHaveLength(2)
  })

  it('claims once the account is known to be free, whatever renders came before', async () => {
    storeArm(DEVICE_KEY, 'trial', 'new')
    const account = freeAccount({ paidResolved: false })
    const view = renderWith(account, <TrialProbe />)
    await settle()
    view.rerender(<AuthCtx.Provider value={{ ...account, displayName: 'Outro' }}><TrialProbe /></AuthCtx.Provider>)
    await settle()
    expect(claimCalls()).toHaveLength(0)

    view.rerender(<AuthCtx.Provider value={{ ...account, paidResolved: true }}><TrialProbe /></AuthCtx.Provider>)
    await settle()
    expect(claimCalls()).toHaveLength(1)
  })

  it('keeps nothing from an empty answer (the window closed on the server)', async () => {
    supabaseMocks.claim.mockImplementation(async () => ({ data: null, error: null }))
    const userId = freeAccount().userId!
    await expect(claimMemberTrialArm(userId, { variant: 'trial', cohort: 'new' })).resolves.toBeNull()
    expect(readAccountArm(userId)).toBeNull()
  })
})

describe('who is offered the trial', () => {
  async function offeredTo(auth: AuthValue) {
    renderWith(auth, <TrialProbe />)
    await settle()
    // The store apps and the hosts outside Brazil read no promo status at all.
    if (!nativeMocks.native && billingMocks.brazil) expect(billingMocks.promoStatus).toHaveBeenCalled()
    return offered()
  }

  it('offers it to a signed-out visitor in the trial arm and to an eligible signed-in account in it', async () => {
    storeArm(DEVICE_KEY, 'trial')
    expect(await offeredTo(authValue())).toBe('true')
    expect(probe().dataset.firstCharge).toBe('2026-11-27T15:00:00.000Z')
    cleanup()

    billingMocks.promos = [trialRow({ eligible: true })]
    const auth = freeAccount()
    storeArm(`${DEVICE_KEY}:${auth.userId}`, 'trial')
    expect(await offeredTo(auth)).toBe('true')
    cleanup()

    // An account without a stored arm claims one and is offered with the server's answer.
    const claimed = freeAccount()
    expect(await offeredTo(claimed)).toBe('true')
    expect(claimCalls()).toEqual([['claim_membership_trial_arm', { p_variant: 'trial', p_cohort: 'new' }]])
  })

  it.each([
    ['the store app', () => { nativeMocks.native = true }],
    ['a host outside Brazilian billing', () => { billingMocks.brazil = false }],
    ['the Asaas card rail off', () => { billingMocks.asaasCard = false }],
    ['the window closed', () => { billingMocks.promos = [trialRow({ active: false })] }],
    ['the window not started', () => { billingMocks.promos = [trialRow({ startsAt: '2026-11-21T15:00:00.000Z' })] }],
    ['the window ended', () => { billingMocks.promos = [trialRow({ endsAt: '2026-11-20T14:00:00.000Z' })] }],
    ['the control arm', () => { storeArm(DEVICE_KEY, 'control') }],
    ['the Black Friday year open', () => { billingMocks.promos = [trialRow(), ...blackFridayRows()] }],
  ])('offers nothing to a signed-out visitor with %s', async (_case, arrange) => {
    storeArm(DEVICE_KEY, 'trial')
    arrange()
    expect(await offeredTo(authValue())).toBe('false')
  })

  it.each([
    ['the server says not eligible', { eligible: false }, {}],
    ['the server says nothing (null)', { eligible: null }, {}],
    ['a member', { eligible: true }, { paid: true, paidUntil: '2026-12-20T15:00:00.000Z' }],
    ['a profile still loading', { eligible: true }, { paidResolved: false }],
  ] as const)('offers nothing to a signed-in account when %s', async (_case, row, account) => {
    billingMocks.promos = [trialRow(row)]
    const auth = freeAccount(account)
    storeArm(`${DEVICE_KEY}:${auth.userId}`, 'trial')
    expect(await offeredTo(auth)).toBe('false')
  })

  /** The account changes with every read after the first one failing: `offers` lists what each render offers. */
  async function changeAccount(before: AuthValue, after: AuthValue) {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const offers: (string | undefined)[] = []
    const Recorded = () => {
      const { offered: now } = useMemberTrial()
      useEffect(() => { offers.push(String(now)) })
      return <TrialProbe />
    }
    const page = (auth: AuthValue) => <AuthCtx.Provider value={auth}><Recorded /></AuthCtx.Provider>
    const view = render(page(before))
    await settle()
    expect(offered()).toBe('true')
    billingMocks.promoStatus.mockRejectedValue(new Error('statement timeout'))
    offers.length = 0
    view.rerender(page(after))
    await settle()
    expect(billingMocks.promoStatus).toHaveBeenCalledTimes(2)
    return { view, page, offers }
  }

  it('keeps offering it to an account that changed without buying while the reads fail', async () => {
    billingMocks.promos = [trialRow({ eligible: true })]
    const auth = freeAccount()
    storeArm(`${DEVICE_KEY}:${auth.userId}`, 'trial')
    // A checkout opened and not paid writes only the customer of the rail.
    const { offers } = await changeAccount(auth, { ...auth, provider: 'abacatepay' })
    expect(new Set(offers)).toEqual(new Set(['true']))
  })

  it('stops offering it on the render where the account becomes a member, also while the reads fail', async () => {
    billingMocks.promos = [trialRow({ eligible: true })]
    const auth = freeAccount()
    storeArm(`${DEVICE_KEY}:${auth.userId}`, 'trial')
    const { offers } = await changeAccount(auth, { ...auth, paid: true, paidUntil: '2026-11-27T15:00:00.000Z', provider: 'asaas', subscriptionActive: true })
    expect(new Set(offers)).toEqual(new Set(['false']))
  })

  it('never takes the approval of one account to another, and offers it once the server answers', async () => {
    billingMocks.promos = [trialRow({ eligible: true })]
    const first = freeAccount()
    const second = freeAccount()
    for (const { userId } of [first, second]) storeArm(`${DEVICE_KEY}:${userId}`, 'trial')
    const { view, page, offers } = await changeAccount(first, second)
    expect(new Set(offers)).toEqual(new Set(['false']))

    // Only the approval was missing: the server's answer for the second account brings the offer.
    billingMocks.promoStatus.mockImplementation(async () => billingMocks.promos)
    view.rerender(page({ ...second, provider: 'abacatepay' }))
    await settle()
    expect(offered()).toBe('true')
  })

  it('offers nothing to a signed-in account in the control arm, even if the device drew the trial', async () => {
    billingMocks.promos = [trialRow({ eligible: true })]
    storeArm(DEVICE_KEY, 'trial')
    const auth = freeAccount()
    storeArm(`${DEVICE_KEY}:${auth.userId}`, 'control')
    expect(await offeredTo(auth)).toBe('false')
  })

  it('claims nothing for a member', async () => {
    storeArm(DEVICE_KEY, 'trial')
    await offeredTo(freeAccount({ paid: true }))
    expect(claimCalls()).toHaveLength(0)
  })

  it('reports the exposure once and puts the arm on the membership funnel events', async () => {
    storeArm(DEVICE_KEY, 'control', 'new')
    // A fresh page: the exposure is reported once per session, and earlier tests of this file
    // already reported both arms in this module graph.
    vi.resetModules()
    const fresh = await import('../src/memberTrial')
    const { AuthCtx: FreshAuth } = await import('../src/authContext')
    function FreshProbe() {
      fresh.useMemberTrial()
      return null
    }
    render(<FreshAuth.Provider value={authValue()}><FreshProbe /><FreshProbe /></FreshAuth.Provider>)
    await settle()
    expect(gtagEvents(gtag, 'experiment_exposed')).toEqual([expect.objectContaining({ experiment_id: 'trial_7d', variant: 'control', eligibility: 'guest' })])
    const { trackEvent } = await import('../src/analytics')
    trackEvent('membership_cta_clicked', { surface: 'header' })
    trackEvent('draft_started', {})
    expect(gtagEvents(gtag, 'membership_cta_clicked')[0]).toMatchObject({ trial_7d: 'control', trial_cohort: 'new' })
    // Only the membership funnel carries it.
    expect(gtagEvents(gtag, 'draft_started')[0]).not.toHaveProperty('trial_7d')
  })
})

describe('every member call prints the trial while it is offered', () => {
  async function callTexts(auth: AuthValue) {
    const texts: Record<string, string> = {}
    const header = renderWith(auth, <SiteHeader {...headerProps()} />)
    await settle()
    texts.header = document.querySelector('.site-header-member')?.textContent ?? ''
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    texts.menu = document.querySelector('.site-menu-offer')?.textContent ?? ''
    header.unmount()

    const band = renderWith(auth, <MemberBand onSubscribe={() => {}} />)
    await settle()
    texts.band = document.querySelector('.h1a-member')?.textContent ?? ''
    band.unmount()

    const perk = renderWith(auth, <DraftMemberPerk onUpsell={() => {}} />)
    await settle()
    texts.draft = document.querySelector('.draft-perk')?.textContent ?? ''
    perk.unmount()

    const house = renderWith(auth, <PaperInsert slot={AD_SLOTS.footer} format="horizontal" />)
    await settle()
    await waitFor(() => expect(document.querySelector('.ad-slot.ad-support')).toBeTruthy())
    texts.house = document.querySelector('.ad-slot.ad-support')?.textContent ?? ''
    house.unmount()

    const drawer = renderWith(auth, <AccountModal open onClose={() => {}} onSeeBenefits={() => {}} />)
    await settle()
    texts.drawer = document.querySelector('.account-member-line, .account-offer')?.textContent ?? ''
    drawer.unmount()
    return texts
  }

  it('signed out: the header, the menu, the Home line, the draft perk, the house ad and the sign-in sheet', async () => {
    storeArm(DEVICE_KEY, 'trial')
    const texts = await callTexts(authValue())
    expect(texts.header).toContain('Seja membro · 7 dias grátis')
    expect(texts.menu).toContain('7 dias grátis →')
    expect(texts.band).toContain('★ Membro 38-0: 7 dias grátis')
    expect(texts.band).toContain('depois R$10/mês · cancele quando quiser')
    expect(texts.band).toContain('Começar grátis →')
    expect(texts.draft).toContain('+1 sorteio · 7 dias grátis')
    expect(texts.house).toContain('Membro: 7 dias grátis · zero anúncios')
    expect(texts.drawer).toContain('Membro · 7 dias grátis')
    // No call reads "R$10/mês" as its price while the trial is the offer, except the line that
    // says what follows the trial.
    for (const [call, text] of Object.entries(texts)) {
      if (call !== 'band') expect(text, call).not.toMatch(/R\$\d/)
    }
  })

  it('signed in: the account drawer says it to an eligible account in the trial arm', async () => {
    billingMocks.promos = [trialRow({ eligible: true })]
    const auth = freeAccount()
    storeArm(`${DEVICE_KEY}:${auth.userId}`, 'trial')
    const texts = await callTexts(auth)
    expect(texts.drawer).toContain('Assinar · 7 dias grátis')
    expect(texts.header).toContain('Seja membro · 7 dias grátis')
  })

  it('prints the price of the opening plan on the same calls when the trial is not offered', async () => {
    storeArm(DEVICE_KEY, 'control')
    const texts = await callTexts(authValue())
    expect(texts.header).toContain('Seja membro · R$10/mês')
    expect(texts.menu).toContain('R$10/mês →')
    expect(texts.band).toContain('mais jogo, zero anúncios')
    expect(texts.band).toContain('R$10/mês')
    expect(texts.band).toContain('Assinar →')
    expect(texts.draft).toContain('+1 sorteio · R$10/mês')
    expect(texts.house).toContain('Membro R$10/mês · zero anúncios')
    expect(texts.drawer).toContain('Membro · R$10/mês')
    for (const text of Object.values(texts)) expect(text).not.toContain('grátis →')
  })

  it('reads the trial in English and Spanish', async () => {
    storeArm(DEVICE_KEY, 'trial')
    for (const [lang, chip, band] of [['en', 'Become a member · 7 days free', 'then R$10/month · cancel anytime'], ['es', 'Hazte miembro · 7 días gratis', 'después R$10/mes · cancela cuando quieras']] as const) {
      setLang(lang)
      const header = renderWith(authValue(), <SiteHeader {...headerProps({ lang })} />)
      await settle()
      expect(document.querySelector('.site-header-member')?.textContent).toContain(chip)
      header.unmount()
      const line = renderWith(authValue(), <MemberBand onSubscribe={() => {}} />)
      await settle()
      expect(document.querySelector('.h1a-member')?.textContent).toContain(band)
      line.unmount()
    }
  })
})

describe('a call that printed the trial hands it to the picker', () => {
  const trialPrice: MemberCallPrice = { source: 'trial', amount: '7 dias grátis', period: '', label: '7 dias grátis', was: null }

  it('promises the trial, unless the element that printed it is hidden', () => {
    expect(memberCallPromise(trialPrice)).toBe('trial')
    const call = document.createElement('button')
    const price = document.createElement('span')
    call.append(price)
    document.body.append(call)
    try {
      expect(memberCallPromise(trialPrice, price)).toBe('trial')
      call.style.display = 'none'
      expect(memberCallPromise(trialPrice, price)).toBeUndefined()
      expect(memberCallPromise(trialPrice, null)).toBeUndefined()
    } finally {
      call.remove()
    }
  })

  it('hands it from the Home line and from the header button, and nothing from a hidden header price', async () => {
    storeArm(DEVICE_KEY, 'trial')
    const onSubscribe = vi.fn()
    const band = renderWith(authValue(), <MemberBand onSubscribe={onSubscribe} />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Começar grátis →' }))
    expect(onSubscribe).toHaveBeenCalledWith('trial')
    band.unmount()

    const onUpsell = vi.fn()
    renderWith(authValue(), <SiteHeader {...headerProps({ onUpsell })} />)
    await settle()
    fireEvent.click(document.querySelector('.site-header-member')!)
    document.querySelector<HTMLElement>('.site-header-member-price')!.style.display = 'none'
    fireEvent.click(document.querySelector('.site-header-member')!)
    expect(onUpsell.mock.calls).toEqual([['header', 'trial'], ['header', undefined]])
  })

  it('opens the picker on the trial plan without reordering it, unless a Black Friday promise is in play', async () => {
    storeArm(DEVICE_KEY, 'trial')
    const seen: { order: string; selected: string | undefined }[] = []
    function Picker({ promised }: { promised?: 'trial' | 'black-friday' }) {
      const choice = useMemberPlanChoice({ scope: 'offer', surface: 'probe', offerVersion: 'probe', promised })
      seen.push({ order: choice.plans.map((plan) => plan.id).join(','), selected: choice.selected?.id })
      return null
    }
    renderWith(authValue(), <Picker />)
    await settle()
    expect(seen.at(-1)).toEqual({ order: 'pix-recurring,annual,monthly,pix', selected: 'monthly' })
    cleanup()
    renderWith(authValue(), <Picker promised="trial" />)
    await settle()
    expect(seen.at(-1)?.selected).toBe('monthly')
    cleanup()

    // The Black Friday year in play: no trial, and the promise of the campaign wins.
    billingMocks.promos = [trialRow(), ...blackFridayRows()]
    renderWith(authValue(), <Picker promised="black-friday" />)
    await settle()
    expect(seen.at(-1)?.selected).toBe('pix-annual')
  })
})

const TERMS: Record<Lang, string> = {
  pt: `Hoje você não paga nada. Em ${FIRST_CHARGE_DAY} cobramos R$10 no cartão e depois todo mês. Avisamos 2 dias antes e você cancela com um toque em Minha assinatura.`,
  en: `You pay nothing today. On ${FIRST_CHARGE_DAY} we charge R$10 to your card, then every month. We remind you 2 days before, and you cancel with one tap in My subscription.`,
  es: `Hoy no pagas nada. El ${FIRST_CHARGE_DAY} cobramos R$10 en tu tarjeta y luego cada mes. Te avisamos 2 días antes y cancelas con un toque en Mi suscripción.`,
}
const TRIAL_CTA: Record<Lang, string> = { pt: 'Começar 7 dias grátis →', en: 'Start 7 days free →', es: 'Empezar 7 días gratis →' }
const TRIAL_TAG: Record<Lang, string> = { pt: '7 dias grátis', en: '7 days free', es: '7 días gratis' }

describe('the in-place offer with the trial plan', () => {
  function renderOffer(onCheckout = vi.fn()) {
    renderWith(authValue(), <MemberOffer surface="header" onClose={() => {}} onCheckout={onCheckout} onCheckoutPlan={() => {}} onSeeAllPlans={() => {}} />)
    return onCheckout
  }

  it.each(['pt', 'en', 'es'] as const)('sells the trial with its button and its terms, in %s', async (lang) => {
    setLang(lang)
    storeArm(DEVICE_KEY, 'trial')
    const onCheckout = renderOffer()
    await settle()
    const offer = screen.getByRole('dialog')
    const selected = offer.querySelector('[role="radio"][aria-checked="true"]')!
    expect(selected.getAttribute('data-plan')).toBe('monthly')
    expect(selected.querySelector('.member-plan-tag')?.textContent).toBe(TRIAL_TAG[lang])
    expect(offer.querySelector('.member-offer-cta')?.textContent).toBe(`★ ${TRIAL_CTA[lang]}`)
    // The terms sit right under the button, in place of the note.
    const terms = offer.querySelector('.member-offer-cta + .member-offer-note')!
    expect(terms.classList.contains('member-trial-terms')).toBe(true)
    expect(terms.textContent).toBe(TERMS[lang])

    fireEvent.click(offer.querySelector('.member-offer-cta')!)
    expect(onCheckout).toHaveBeenCalledWith({ method: 'card', cycle: 'monthly', trial: true })
    expect(gtagEvents(gtag, 'membership_cta_clicked').at(-1)).toMatchObject({
      surface: 'member_offer', action: 'subscribe', method: 'card', cycle: 'monthly', trial: true, preselected: true, trial_7d: 'trial', trial_cohort: 'new',
    })
  })

  it('reads as today with another plan selected, and sells that plan without the trial', async () => {
    storeArm(DEVICE_KEY, 'trial')
    const onCheckout = renderOffer()
    await settle()
    const offer = screen.getByRole('dialog')
    fireEvent.click(offer.querySelector('[data-plan="pix-recurring"]')!)
    expect(offer.querySelector('.member-offer-cta')?.textContent).toBe('★ Assinar com PIX Automático · R$10 →')
    expect(offer.querySelector('.member-offer-note')?.textContent).toBe('PIX Automático · renova todo mês · cancela quando quiser')
    expect(offer.querySelector('.member-trial-terms')).toBeNull()
    fireEvent.click(offer.querySelector('.member-offer-cta')!)
    expect(onCheckout).toHaveBeenLastCalledWith({ method: 'pix-recurring', cycle: 'monthly' })
    expect(gtagEvents(gtag, 'membership_cta_clicked').at(-1)).not.toHaveProperty('trial')
  })

  it('shows no trial at all to the control arm', async () => {
    storeArm(DEVICE_KEY, 'control')
    renderOffer()
    await settle()
    const offer = screen.getByRole('dialog')
    expect(offer.textContent).not.toMatch(/7 dias grátis|Hoje você não paga/)
    expect(offer.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('data-plan')).toBe('pix-recurring')
  })
})

describe('the plans page with the trial plan', () => {
  function renderPage(onSubscribe = vi.fn()) {
    renderWith(authValue(), <Benefits onBack={() => {}} onSubscribe={onSubscribe} onCheckoutPlan={() => {}} />)
    return onSubscribe
  }

  it.each(['pt', 'en', 'es'] as const)('opens on the trial plan with its button and terms, in %s', async (lang) => {
    setLang(lang)
    storeArm(DEVICE_KEY, 'trial')
    const onSubscribe = renderPage()
    await settle()
    const card = document.querySelector('.benefits-plan-card')!
    expect(card.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute('data-plan')).toBe('monthly')
    expect(card.querySelector('.benefits-cta')?.textContent).toBe(TRIAL_CTA[lang])
    const terms = card.querySelector('.benefits-cta + .benefits-payment-note')!
    expect(terms.classList.contains('member-trial-terms')).toBe(true)
    expect(terms.textContent).toBe(TERMS[lang])
    fireEvent.click(card.querySelector('.benefits-cta')!)
    expect(onSubscribe).toHaveBeenCalledWith({ method: 'card', cycle: 'monthly', trial: true })
    expect(gtagEvents(gtag, 'membership_cta_clicked').at(-1)).toMatchObject({ surface: 'benefits', trial: true })
  })

  it('reads as today with the yearly plan selected', async () => {
    storeArm(DEVICE_KEY, 'trial')
    const onSubscribe = renderPage()
    await settle()
    const card = document.querySelector('.benefits-plan-card')!
    fireEvent.click(card.querySelector('[data-plan="annual"]')!)
    expect(card.querySelector('.benefits-cta')?.textContent).toBe('Assinar anual · R$90 →')
    expect(card.querySelector('.benefits-payment-note')?.textContent).toBe('Cartão · renova todo ano · cancela quando quiser')
    fireEvent.click(card.querySelector('.benefits-cta')!)
    expect(onSubscribe).toHaveBeenLastCalledWith({ method: 'card', cycle: 'annual' })
  })

  it('says the day of the first charge from the clock of the visit', () => {
    expect(memberTrialTerms({ amount: 'R$10' }, new Date('2026-12-31T15:00:00.000Z'))).toContain('Em 31/12 cobramos R$10')
    expect(TRIAL_DAYS).toBe(7)
  })
})

describe('the checkout request', () => {
  const answered = (body: Record<string, unknown>) => ({ data: { url: location.href, ...body }, error: null })
  const asaasBodies = () => supabaseMocks.invoke.mock.calls.filter(([name]) => name === 'asaas-checkout').map(([, options]) => options.body)

  it('asks asaas-checkout for the trial only for the trial intent', async () => {
    supabaseMocks.invoke.mockResolvedValue(answered({ trial: { days: 7, firstChargeAt: '2026-11-27T15:00:00.000Z' } }))
    await expect(startCheckout('card', { trial: true })).resolves.toEqual({ ok: true, trial: { days: 7, firstChargeAt: '2026-11-27T15:00:00.000Z' } })
    supabaseMocks.invoke.mockResolvedValue(answered({}))
    await expect(startCheckout('card')).resolves.toEqual({ ok: true })
    await expect(startCheckout('card-annual')).resolves.toEqual({ ok: true })
    const bodies = asaasBodies()
    expect(bodies[0]).toMatchObject({ plan: 'card', trial: true })
    expect(bodies[1]).toMatchObject({ plan: 'card' })
    expect(bodies[1]).not.toHaveProperty('trial')
    expect(bodies[2]).not.toHaveProperty('trial')
    expect(gtagEvents(gtag, 'checkout_started').map((event) => event.trial)).toEqual([true, undefined, undefined])
  })

  it('never opens a checkout that charges today for a trial: another plan, or a server that ignored it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const before = location.href
    await expect(startCheckout('card-annual', { trial: true })).resolves.toMatchObject({ ok: false, code: 'billing-trial-plan' })
    expect(supabaseMocks.invoke).not.toHaveBeenCalled()
    supabaseMocks.invoke.mockResolvedValue(answered({}))
    await expect(startCheckout('card', { trial: true })).resolves.toMatchObject({ ok: false, code: 'billing-trial-not-offered' })
    expect(gtagEvents(gtag, 'checkout_started')).toEqual([])
    expect(location.href).toBe(before)
  })

  it.each([
    ['billing-trial-not-new', 409, 'O teste grátis não vale para esta conta. Você pode assinar normalmente.'],
    ['billing-trial-used', 409, 'O teste grátis não vale para esta conta. Você pode assinar normalmente.'],
    ['billing-trial-not-offered', 409, 'O teste grátis não vale para esta conta. Você pode assinar normalmente.'],
    ['billing-trial-closed', 409, 'O teste grátis terminou. Você pode assinar normalmente.'],
    ['billing-trial-payer-used', 409, 'Esse CPF ou CNPJ já usou o teste grátis. Você pode assinar normalmente.'],
    ['billing-trial-plan', 409, 'O teste grátis vale só para o plano mensal no cartão. Os outros planos você assina normalmente.'],
    ['billing-trial-check-failed', 503, 'Não consegui confirmar o teste grátis agora. Tente de novo em alguns minutos ou assine normalmente.'],
  ])('turns %s into a sentence', async (code, status, text) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    supabaseMocks.invoke.mockResolvedValue(refusedWith(code, status))
    await expect(startCheckout('card', { trial: true })).resolves.toEqual({ ok: false, error: text, code })
  })

  it.each([
    ['pt', 'O teste grátis não vale para esta conta. Você pode assinar normalmente.'],
    ['en', 'The free trial is not available for this account. You can still subscribe as usual.'],
    ['es', 'La prueba gratis no está disponible para esta cuenta. Puedes suscribirte normalmente.'],
  ] as const)('shows the refusal in the drawer, redirects nowhere and stops promising the trial (%s)', async (lang, text) => {
    setLang(lang)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    billingMocks.promos = [trialRow({ eligible: true })]
    const auth = freeAccount()
    storeArm(`${DEVICE_KEY}:${auth.userId}`, 'trial')
    supabaseMocks.invoke.mockImplementation(async (name: string) => (name === 'asaas-checkout' ? refusedWith('billing-trial-not-new', 409) : { data: null, error: null }))
    const before = location.href
    renderWith(auth, <><TrialProbe /><AccountModal open onClose={() => {}} initialCheckoutIntent={{ method: 'card', cycle: 'monthly', trial: true }} /></>)
    await settle()
    await continueToAsaas()
    expect(offered()).toBe('false')
    await waitFor(() => expect(screen.getByText(text)).toBeTruthy())
    expect(asaasBodies()).toEqual([expect.objectContaining({ plan: 'card', trial: true })])
    expect(location.href).toBe(before)
    // The cached arm is gone and the status is read again.
    expect(readAccountArm(auth.userId!)).toBeNull()
    expect(billingMocks.promoStatus.mock.calls.length).toBeGreaterThan(1)
  })

  it('keeps the trial of a signed-out purchase across the Apple / Google redirect', () => {
    rememberCheckoutForOAuth({ kind: 'intent', intent: { method: 'card', cycle: 'monthly', trial: true } })
    expect(checkoutAfterOAuth(Date.now(), '?code=abc')).toEqual({ kind: 'intent', intent: { method: 'card', cycle: 'monthly', trial: true } })
    // A trial on any other plan is not read back.
    rememberCheckoutForOAuth({ kind: 'intent', intent: { method: 'pix-recurring', cycle: 'monthly', trial: true } })
    expect(checkoutAfterOAuth(Date.now(), '?code=abc')).toEqual({ kind: 'intent', intent: { method: 'pix-recurring', cycle: 'monthly' } })
    rememberCheckoutForOAuth({ kind: 'intent', intent: { method: 'card', cycle: 'monthly' } })
    expect(checkoutAfterOAuth(Date.now(), '?code=abc')).toEqual({ kind: 'intent', intent: { method: 'card', cycle: 'monthly' } })
  })

  it('names the trial in the purchase step of the sign-in', () => {
    expect(waitingCheckoutLabel({ kind: 'intent', intent: { method: 'card', cycle: 'monthly', trial: true } })).toBe('Cartão · Mensal · 7 dias grátis, depois R$10/mês')
    expect(waitingCheckoutLabel({ kind: 'intent', intent: { method: 'card', cycle: 'monthly' } })).not.toContain('grátis')
  })
})

describe('the arm claim before the offer and before a trial checkout', () => {
  const TRIAL_INTENT = { method: 'card', cycle: 'monthly', trial: true } as const
  const NOT_OFFERED = 'O teste grátis não vale para esta conta. Você pode assinar normalmente.'
  const asaasBodies = () => supabaseMocks.invoke.mock.calls.filter(([name]) => name === 'asaas-checkout').map(([, options]) => options.body)
  // The server: `eligible` of the trial row comes from the arm the claim stored, never before it.
  let serverArm: { variant: string; cohort: string } | null

  beforeEach(() => {
    serverArm = null
    supabaseMocks.claim.mockImplementation(async (args: { p_variant: string; p_cohort: string }) => {
      serverArm = { variant: args.p_variant, cohort: args.p_cohort }
      return { data: serverArm, error: null }
    })
    billingMocks.promoStatus.mockImplementation(async () => [trialRow({ eligible: serverArm?.variant === 'trial' })])
    supabaseMocks.invoke.mockImplementation(async (name: string) => (name === 'asaas-checkout'
      ? { data: { url: location.href, trial: { days: 7, firstChargeAt: '2026-11-27T15:00:00.000Z' } }, error: null }
      : { data: null, error: null }))
  })

  /** The claim answers `answer` (default: the device's arm) when the test releases it. */
  function heldClaim(answer?: { variant: string; cohort: string }) {
    let release = () => {}
    supabaseMocks.claim.mockImplementation((args: { p_variant: string; p_cohort: string }) => new Promise((resolve) => {
      release = () => {
        serverArm = answer ?? { variant: args.p_variant, cohort: args.p_cohort }
        resolve({ data: serverArm, error: null })
      }
    }))
    return () => release()
  }

  function drawer(auth: AuthValue) {
    return <AuthCtx.Provider value={auth}><TrialProbe /><AccountModal open onClose={() => {}} initialCheckoutIntent={TRIAL_INTENT} /></AuthCtx.Provider>
  }

  /** A visitor picks the trial signed out, signs in, and the profile of the free account loads. */
  async function signInForTrial() {
    storeArm(DEVICE_KEY, 'trial')
    const view = render(drawer(authValue()))
    await settle()
    const auth = freeAccount()
    view.rerender(drawer({ ...auth, paidResolved: false }))
    await settle()
    view.rerender(drawer(auth))
    await settle()
    return auth
  }

  it('offers the trial right after the claim, without waiting for the next poll', async () => {
    storeArm(DEVICE_KEY, 'trial')
    renderWith(freeAccount(), <TrialProbe />)
    await settle()
    expect(claimCalls()).toHaveLength(1)
    // The first read answered before the arm existed; the claim read it again at once.
    await expect(billingMocks.promoStatus.mock.results[0].value).resolves.toEqual([expect.objectContaining({ eligible: false })])
    expect(billingMocks.promoStatus).toHaveBeenCalledTimes(2)
    expect(offered()).toBe('true')
  })

  it('a trial picked signed out waits for the claim of the account that signed in, then asks for the trial', async () => {
    const release = heldClaim()
    const auth = await signInForTrial()
    // The profile loaded and the purchase resumed, but the account has no arm yet: nothing is asked.
    expect(claimCalls()).toEqual([['claim_membership_trial_arm', { p_variant: 'trial', p_cohort: 'new' }]])
    expect(asaasBodies()).toEqual([])
    expect(offered()).toBe('false')

    await act(async () => release())
    await settle()
    await continueToAsaas()
    expect(asaasBodies()).toEqual([expect.objectContaining({ plan: 'card', trial: true })])
    expect(readAccountArm(auth.userId!)).toMatchObject({ variant: 'trial' })
    expect(screen.queryByText(NOT_OFFERED)).toBeNull()
    expect(offered()).toBe('true')
  })

  it('a claim that answers control opens no checkout, says so and keeps the plans for sale', async () => {
    const release = heldClaim({ variant: 'control', cohort: 'new' })
    const auth = await signInForTrial()
    await act(async () => release())
    await settle()
    expect(screen.getByText(NOT_OFFERED)).toBeTruthy()
    expect(supabaseMocks.invoke.mock.calls.filter(([name]) => String(name).endsWith('-checkout'))).toEqual([])
    expect(offered()).toBe('false')
    // Not a refusal for good: the account simply has no trial, and the plan sells at its price.
    expect(localStorage.getItem(`${DEVICE_KEY}:refused:${auth.userId}`)).toBeNull()
    expect(document.querySelector('.account-member-line, .account-offer')?.textContent).toContain('R$10/mês')
  })

  it('gives up on a claim that does not answer within the wait, without opening anything', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(new Date(NOW))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    storeArm(DEVICE_KEY, 'trial')
    heldClaim()
    const start = vi.fn(async () => ({ ok: true }))
    let answer: unknown
    void startMemberTrialCheckout(freeAccount().userId, start).then((result) => { answer = result })
    await vi.advanceTimersByTimeAsync(TRIAL_CLAIM_WAIT_MS - 1)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toMatchObject({ ok: false, code: 'billing-trial-check-failed' })
    expect(start).not.toHaveBeenCalled()
    expect(TRIAL_CLAIM_WAIT_MS).toBe(4_000)
  })

  it.each([
    ['billing-trial-not-offered', false],
    ['billing-trial-closed', false],
    ['billing-trial-plan', false],
    ['billing-trial-check-failed', false],
    ['billing-trial-used', true],
    ['billing-trial-not-new', true],
    ['billing-trial-payer-used', true],
    ['billing-store-subscription-active', true],
  ] as const)('keeps the refusal %s on the device: %s', async (code, lasting) => {
    const userId = freeAccount().userId!
    storeArm(DEVICE_KEY, 'trial')
    storeArm(`${DEVICE_KEY}:${userId}`, 'trial')
    const result = await startMemberTrialCheckout(userId, async () => ({ ok: false, error: 'x', code }))
    expect(result).toMatchObject({ ok: false, code })
    expect(localStorage.getItem(`${DEVICE_KEY}:refused:${userId}`)).toBe(lasting ? code : null)
    expect(readAccountArm(userId) === null).toBe(lasting)
    // A lasting refusal answers the next trial checkout of the account without asking the server,
    // even with the trial arm of the device to claim from.
    const again = vi.fn(async () => ({ ok: true }))
    await expect(startMemberTrialCheckout(userId, again)).resolves.toMatchObject(lasting ? { ok: false, code } : { ok: true })
    expect(again).toHaveBeenCalledTimes(lasting ? 0 : 1)
  })
})

describe('the day of the first charge before the checkout', () => {
  it.each([
    // 23:30 in Brasília on 20/11 is already 21/11 in UTC: the first charge is still on 27/11.
    ['2026-11-21T02:30:00.000Z', '2026-11-27T15:00:00.000Z', '27/11'],
    // 00:30 in Brasília on 21/11.
    ['2026-11-21T03:30:00.000Z', '2026-11-28T15:00:00.000Z', '28/11'],
  ])('at %s the offer names the Brasília day', async (now, firstCharge, day) => {
    vi.setSystemTime(new Date(now))
    storeArm(DEVICE_KEY, 'trial')
    renderWith(authValue(), <TrialProbe />)
    await settle()
    expect(probe().dataset.firstCharge).toBe(firstCharge)
    expect(memberTrialTerms({ amount: 'R$10' }, new Date(probe().dataset.firstCharge!))).toContain(`Em ${day} cobramos R$10`)
  })
})

describe('the store apps', () => {
  it('print no trial anywhere and claim no arm', async () => {
    nativeMocks.native = true
    billingMocks.promos = [trialRow({ eligible: true })]
    storeArm(DEVICE_KEY, 'trial')
    const auth = freeAccount()
    renderWith(auth, <>
      <TrialProbe />
      <SiteHeader {...headerProps()} />
      <MemberOffer surface="header" onClose={() => {}} onCheckout={() => {}} onSeeAllPlans={() => {}} />
    </>)
    await settle()
    expect(offered()).toBe('false')
    expect(document.body.textContent).not.toMatch(/7 dias grátis|dias grátis|Hoje você não paga|Começar/)
    expect(claimCalls()).toHaveLength(0)
    expect(gtagEvents(gtag, 'experiment_exposed')).toEqual([])
    cleanup()
    renderWith(auth, <Benefits onBack={() => {}} onSubscribe={() => {}} />)
    await settle()
    expect(document.body.textContent).not.toMatch(/7 dias grátis|Hoje você não paga|Começar 7/)
    expect(claimCalls()).toHaveLength(0)
  })
})
