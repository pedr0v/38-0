// @vitest-environment jsdom
//
// The 7-day free trial after its checkout (docs/member-trial.md, src/memberTrialStatus.ts): its
// phase on the clock, the one shared status read, the return from the card checkout, the block of
// Minha assinatura with its one cancel, the line of the account drawer and the notice before the
// first charge. The server is faked at the Supabase client: `membership_trial_status` answers
// `harness.trial`, `asaas-cancel` answers `harness.cancel`; every other call answers an error.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang, type Lang } from '../src/i18n'
import { loseFocus } from './lostFocus'
import type { SubscriptionStatus } from '../src/membershipTiers'

const USER = 'user-trial'

const harness = vi.hoisted(() => ({
  stored: 'user-trial',
  trial: null as unknown,
  trialError: null as unknown,
  cancel: { data: null as unknown, error: null as unknown },
  rpc: vi.fn(),
  invoke: vi.fn(),
  posthog: vi.fn(),
  track: vi.fn(),
  purchased: vi.fn(),
  sync: vi.fn(),
  pendingRecovery: false,
  clearRecovery: vi.fn(),
  subscription: null as unknown,
  platform: 'web' as 'web' | 'ios' | 'unknown' | 'ios-without-bridge',
  startCheckout: vi.fn(async () => ({ ok: true })),
  startMemberTrialCheckout: vi.fn(async () => ({ ok: true })),
  claim: vi.fn(),
  listed: [] as string[],
}))

// A client whose every other call resolves to an error answer, so the screens around the trial
// take their usual "nothing came" paths.
vi.mock('../src/lib/supabase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/supabase')>()
  const inert = (): unknown => new Proxy(function inertCall() {}, {
    get: (_target, prop) => prop === 'then'
      ? (resolve: (value: unknown) => void) => resolve({ data: null, error: { message: 'not in this test' } })
      : inert(),
    apply: () => inert(),
  })
  const auth = {
    getSession: async () => ({ data: { session: { user: { id: harness.stored }, access_token: 'trial-token' } }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  }
  const client = new Proxy({}, {
    get: (_target, prop) => {
      if (prop === 'then') return undefined
      if (prop === 'rpc') return harness.rpc
      if (prop === 'functions') return { invoke: harness.invoke }
      if (prop === 'auth') return auth
      return inert()
    },
  })
  return { ...actual, getSupabase: async () => client }
})
vi.mock('../src/analytics', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/analytics')>()
  return {
    ...actual,
    trackEvent: harness.track,
    trackPosthogEvent: harness.posthog,
    trackMembershipPurchasedOnce: () => { harness.purchased(); actual.trackMembershipPurchasedOnce() },
  }
})
// The Brazilian website; the return from the hosted checkout is driven by `harness.sync`.
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => true,
  billingConfigured: () => true,
  patronCardAvailable: () => true,
  startCheckout: harness.startCheckout,
  fetchMembershipPromoStatus: async () => [],
  hasPendingAsaasCheckoutRecovery: () => harness.pendingRecovery,
  syncPendingAsaasCheckout: harness.sync,
  clearPendingAsaasCheckoutRecovery: harness.clearRecovery,
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => harness.platform !== 'web',
  nativeStoreProvider: () => harness.platform.startsWith('ios') ? 'apple' : null,
}))
vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/nativeBilling')>(),
  nativeBillingConfigured: () => harness.platform === 'ios',
  nativePatronBillingConfigured: () => false,
}))
vi.mock('../src/memberTrial', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/memberTrial')>(),
  startMemberTrialCheckout: harness.startMemberTrialCheckout,
}))
vi.mock('../src/membershipManage', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/membershipManage')>(),
  fetchSubscriptionStatus: async () => harness.subscription,
}))
vi.mock('../src/campaignNotice', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/campaignNotice')>(),
  claimCampaignNotice: harness.claim,
  markCampaignNoticeShown: () => {},
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/data/squads', () => ({
  loadPool: async () => [],
  loadChampionsPool: async () => [],
  getPool: () => [],
  getChampionsPool: () => [],
}))
vi.mock('../src/screens/Season', () => ({ Season: () => null }))
// The Home screen mirrors its competition into the address (`?play=`) in an effect, which runs
// before App's. On a real first load its lazy chunk arrives after App read `?paid=1`; a cached
// module would render at once and drop the parameter first. App alone decides every notice here.
vi.mock('../src/screens/Home', () => ({ Home: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

const { AuthCtx } = await import('../src/authContext')
const trialModule = await import('../src/memberTrialStatus')
const { resetMemberTrialStatusForTests, trialPhase, useMemberTrialStatus, refreshMemberTrialStatus } = trialModule
const { Subscription } = await import('../src/screens/Subscription')
const { Benefits } = await import('../src/screens/Benefits')
const { AccountModal } = await import('../src/components/AccountModal')
const { MemberTrialNotice } = await import('../src/components/MemberTrialNotice')
const { rememberPendingMembershipPurchase } = await import('../src/analytics')
const { PIX_RENEWAL_NOTICE } = await import('../src/accountNotices')

// ─── Fixtures: a trial that started on 20/11 at noon in Brasília, first charge on 27/11 ───

const STARTED = '2026-11-20T15:00:00.000Z'
const FIRST_CHARGE = '2026-11-27T15:00:00.000Z'
const GRACE_END = '2026-11-30T15:00:00.000Z'
const CANCELED_AT = '2026-11-23T15:00:00.000Z'

function trialRow(overrides: Record<string, unknown> = {}) {
  return {
    provider: 'asaas', plan: 'card', startedAt: STARTED, firstChargeAt: FIRST_CHARGE, accessUntil: GRACE_END,
    canceledAt: null, convertedAt: null, amountBrl: 10, ...overrides,
  }
}
const canceledRow = () => trialRow({ canceledAt: CANCELED_AT, accessUntil: FIRST_CHARGE })

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: USER,
    email: 'teste@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: FIRST_CHARGE,
    paidUntil: GRACE_END,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: 'asaas',
    subscriptionActive: true,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Teste',
    displayNameChangedAt: null,
    favoriteClub: 'flamengo',
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: true }),
    ...overrides,
  }
}

function subscriptionStatus(overrides: Partial<SubscriptionStatus> = {}): SubscriptionStatus {
  return {
    tier: 'member', rail: 'asaas-card', lifetimeMember: false, lifetimePatron: false,
    renewsAt: FIRST_CHARGE, paidUntil: GRACE_END, patronUntil: null, memberSince: null,
    subscriptionActive: true, subscriptionCanceled: false, currentPlanKey: 'card', savedMemberDays: 0,
    pendingChange: null, payments: [], gifts: [], ...overrides,
  }
}

const statusReads = () => harness.rpc.mock.calls.filter(([name]) => name === 'membership_trial_status').length
const posthogCalls = (name: string) => harness.posthog.mock.calls.filter(([event]) => event === name).map(([, params]) => params)
const settle = (ms = 20) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const at = (iso: string) => vi.setSystemTime(new Date(iso))

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  sessionStorage.clear()
  harness.stored = USER
  resetMemberTrialStatusForTests()
  vi.useFakeTimers({ toFake: ['Date'] })
  at('2026-11-22T15:00:00.000Z')
  harness.trial = trialRow()
  harness.trialError = null
  harness.cancel = { data: { ok: true, trial: true, accessUntil: FIRST_CHARGE }, error: null }
  harness.subscription = subscriptionStatus()
  harness.platform = 'web'
  harness.pendingRecovery = false
  harness.listed = []
  for (const mock of [harness.posthog, harness.track, harness.purchased, harness.clearRecovery]) mock.mockReset()
  harness.rpc.mockReset().mockImplementation(async (name: string) => name === 'membership_trial_status'
    ? harness.trialError ? { data: null, error: harness.trialError } : { data: harness.trial, error: null }
    : { data: null, error: { message: 'not in this test' } })
  harness.invoke.mockReset().mockImplementation(async (name: string) => name === 'asaas-cancel'
    ? harness.cancel
    : { data: null, error: { message: 'not in this test' } })
  harness.sync.mockReset().mockResolvedValue({ ok: true, paid: false })
  harness.startCheckout.mockClear()
  harness.startMemberTrialCheckout.mockClear()
  harness.claim.mockReset().mockImplementation((campaign: string, userId: string | null, rpc: string) => ({
    key: `${campaign}:${userId ?? 'guest'}`,
    result: Promise.resolve(rpc === 'claim_account_notice' && harness.listed.includes(campaign)),
  }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  history.replaceState(null, '', '/')
})

// ─── The phase on the clock ───

describe('trialPhase', () => {
  const parsed = (row: Record<string, unknown>) => trialModule.parseMemberTrialStatus(row)
  it.each([
    ['2026-11-20T15:00:00.000Z', trialRow(), 'running'],
    ['2026-11-25T14:59:00.000Z', trialRow(), 'running'],
    ['2026-11-25T15:00:00.000Z', trialRow(), 'ending'],
    ['2026-11-27T14:59:00.000Z', trialRow(), 'ending'],
    ['2026-11-27T15:00:00.000Z', trialRow(), 'over'],
    ['2026-11-24T15:00:00.000Z', canceledRow(), 'canceled'],
    ['2026-11-26T15:00:00.000Z', canceledRow(), 'canceled'],
    ['2026-11-27T15:00:00.000Z', canceledRow(), 'over'],
    ['2026-11-28T15:00:00.000Z', trialRow({ convertedAt: '2026-11-27T15:05:00.000Z' }), 'converted'],
  ])('at %s the phase is the right one', (now, row, phase) => {
    at(now)
    expect(trialPhase(parsed(row), Date.now())).toBe(phase)
  })

  it('reads no phase without a trial or from a row it cannot read', () => {
    expect(trialPhase(null, Date.now())).toBeNull()
    expect(parsed({ provider: 'asaas', startedAt: STARTED })).toBeNull()
    expect(trialModule.parseMemberTrialStatus(null)).toBeNull()
  })
})

// ─── The shared read ───

function Probe({ id }: { id: string }) {
  const status = useMemberTrialStatus()
  return <p data-testid={id}>{status ? status.firstChargeAt : 'none'}</p>
}

function renderProbes(auth: AuthValue, count = 1) {
  return render(<AuthCtx.Provider value={auth}>{Array.from({ length: count }, (_, index) => <Probe key={index} id={`probe-${index}`} />)}</AuthCtx.Provider>)
}

describe('the status read', () => {
  it.each([
    ['a signed-out visitor', account({ userId: null, isRegistered: false, paid: false, paidUntil: null, provider: null })],
    ['a free account', account({ paid: false, paidUntil: null, renewsAt: null, provider: null, subscriptionActive: false })],
    ['a lifetime member', account({ lifetimeMember: true, paidUntil: '2026-11-24T15:00:00.000Z' })],
    ['a member with 200 days left', account({ paidUntil: '2027-06-10T15:00:00.000Z' })],
    ['a member whose profile is still on its way', account({ paidResolved: false })],
    // Now 22/11 15:00Z. A monthly member with 10 days left, on clocks that are not a trial's.
    ['a Stripe member with 10 days left', account({ provider: 'stripe', renewsAt: '2026-12-02T09:41:27.000Z', paidUntil: '2026-12-02T09:41:27.000Z' })],
    ['a card member with 10 days left whose dates are not noon in Brasília', account({ renewsAt: '2026-11-29T09:41:27.000Z', paidUntil: '2026-12-02T09:41:27.000Z' })],
    ['a PIX member with 10 days left (no renewal)', account({ provider: 'woovi', renewsAt: null, paidUntil: '2026-12-02T09:41:27.000Z' })],
    ['a noon clock without a renewal that ends in 10 days', account({ renewsAt: '2026-12-02T15:00:00.000Z', paidUntil: '2026-12-02T15:00:00.000Z' })],
    ['a noon clock whose renewal is 2 days before its end', account({ renewsAt: '2026-11-28T15:00:00.000Z', paidUntil: '2026-11-30T15:00:00.000Z' })],
  ])('never asks for %s', async (_who, auth) => {
    renderProbes(auth)
    await settle()
    expect(statusReads()).toBe(0)
    expect(screen.getByTestId('probe-0').textContent).toBe('none')
  })

  it('asks once for every reader of a member whose clock may be a trial, and again after a change', async () => {
    renderProbes(account(), 3)
    await waitFor(() => expect(screen.getByTestId('probe-2').textContent).toBe(FIRST_CHARGE))
    expect(screen.getByTestId('probe-0').textContent).toBe(FIRST_CHARGE)
    expect(statusReads()).toBe(1)
    // A reader that mounts later in the visit reuses the read.
    renderProbes(account())
    await settle()
    expect(statusReads()).toBe(1)
    // After a cancel: one more read, and every reader shows it.
    harness.trial = canceledRow()
    await act(async () => { await refreshMemberTrialStatus(USER) })
    expect(statusReads()).toBe(2)
  })

  it.each([
    ['a running trial (renewal = first charge, end 3 days later, noon in Brasília)', account()],
    ['a cancelled trial (no renewal, end at the first charge)', account({ subscriptionActive: false, renewsAt: null, paidUntil: FIRST_CHARGE })],
    ['a cancelled trial as the profile read gives it (renewal = end)', account({ subscriptionActive: false, renewsAt: FIRST_CHARGE, paidUntil: FIRST_CHARGE })],
  ])('asks for %s', async (_who, auth) => {
    renderProbes(auth)
    await waitFor(() => expect(statusReads()).toBe(1))
  })

  it('asks after a trial started on this device, before the profile looks like one', async () => {
    trialModule.noteMemberTrialStarted(USER)
    renderProbes(account({ paid: false, paidUntil: null, renewsAt: null, subscriptionActive: false }))
    await waitFor(() => expect(screen.getByTestId('probe-0').textContent).toBe(FIRST_CHARGE))
    expect(statusReads()).toBe(1)
  })

  it('shows nothing when the read fails, and does not keep the failure', async () => {
    harness.trialError = { message: 'timeout', code: '57014' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    renderProbes(account())
    await settle()
    expect(statusReads()).toBe(1)
    expect(screen.getByTestId('probe-0').textContent).toBe('none')
    expect(warn).toHaveBeenCalled()
    // The next reader asks again, and the answer reaches it.
    harness.trialError = null
    cleanup()
    renderProbes(account())
    await waitFor(() => expect(screen.getByTestId('probe-0').textContent).toBe(FIRST_CHARGE))
    expect(statusReads()).toBe(2)
    warn.mockRestore()
  })
})

// ─── Minha assinatura ───

function subscriptionPage(auth: AuthValue) {
  return (
    <AuthCtx.Provider value={auth}>
      <Subscription onBack={() => {}} onSignIn={() => {}} onBenefits={() => {}} onCheckoutPlan={() => {}} />
    </AuthCtx.Provider>
  )
}

function renderSubscription(auth: AuthValue = account()) {
  return render(subscriptionPage(auth))
}

const trialBlock = () => document.querySelector('.subscription-trial') as HTMLElement | null
const railText = () => document.querySelector('.subscription-rail')?.textContent ?? null

describe('Minha assinatura during a trial', () => {
  it.each([
    ['pt', 'Teste grátis até 27/11', 'Em 27/11 cobramos R$10 no cartão e depois todo mês. Para não pagar, cancele até lá.', 'Cancelar teste grátis'],
    ['en', 'Free trial until 27/11', 'On 27/11 we charge R$10 to your card, then every month. To pay nothing, cancel before then.', 'Cancel free trial'],
    ['es', 'Prueba gratis hasta el 27/11', 'El 27/11 cobramos R$10 en tu tarjeta y luego cada mes. Para no pagar, cancela antes.', 'Cancelar prueba gratis'],
  ])('shows the block at the top in %s, with the one cancel and no renewal line', async (lang, title, text, button) => {
    setLang(lang as Lang)
    renderSubscription()
    await waitFor(() => expect(trialBlock()).not.toBeNull())
    const block = trialBlock()!
    expect(within(block).getByRole('heading').textContent).toBe(title)
    expect(block.querySelector('.subscription-trial-text')?.textContent).toBe(text)
    expect(within(block).getAllByRole('button').map((node) => node.textContent)).toEqual([button])
    // Above the plan card, and the page says no other date and opens no other cancel.
    expect(block.compareDocumentPosition(document.querySelector('.subscription-card')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector('.subscription-when')).toBeNull()
    expect(document.querySelector('.subscription-cancel-link')).toBeNull()
  })

  it('cancels with one tap and a confirm in the same block, then shows the end the server answered', async () => {
    const refreshProfile = vi.fn(async () => true)
    renderSubscription(account({ refreshProfile }))
    await waitFor(() => expect(trialBlock()).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar teste grátis' }))
    // A stray tap cancels nothing: the question takes the focus.
    expect(harness.invoke).not.toHaveBeenCalled()
    expect(document.activeElement?.textContent).toBe('Cancelar teste?')
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    expect(document.activeElement?.textContent).toBe('Cancelar teste grátis')
    expect(harness.invoke).not.toHaveBeenCalled()

    // The server cancels the trial and keeps the 7 days; its status changes with it.
    harness.trial = canceledRow()
    harness.subscription = subscriptionStatus({ rail: 'pix-once', subscriptionActive: false, renewsAt: null, paidUntil: FIRST_CHARGE })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar teste grátis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }))
    await waitFor(() => expect(trialBlock()?.textContent).toBe('Teste cancelado. Você continua membro até 27/11 e nada será cobrado.'))
    await waitFor(() => expect(railText()).toBe('Teste grátis · sem cobrança'))
    expect(harness.invoke.mock.calls.filter(([name]) => name === 'asaas-cancel')).toHaveLength(1)
    expect(posthogCalls('trial_canceled')).toEqual([{ surface: 'subscription', days_left: 5 }])
    await waitFor(() => expect(statusReads()).toBe(2))
    expect(refreshProfile).toHaveBeenCalled()
    expect(document.body.textContent).not.toMatch(/Reativar|Renova em|Cancelar assinatura/)
    expect(screen.queryByRole('button', { name: 'Cancelar teste grátis' })).toBeNull()
    // The usual cancel never ran: no alternatives step, no membership_cta_clicked cancel.
    expect(harness.track.mock.calls.filter(([name, params]) => name === 'membership_cta_clicked' && params?.action === 'cancel')).toEqual([])
  })

  it('keeps the block and shows the usual error when the cancel fails', async () => {
    harness.cancel = { data: null, error: { message: 'asaas-error' } }
    renderSubscription()
    await waitFor(() => expect(trialBlock()).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar teste grátis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Não consegui abrir o cancelamento agora.'))
    expect(trialBlock()?.getAttribute('data-trial')).toBe('running')
    expect(posthogCalls('trial_canceled')).toEqual([])
    expect(statusReads()).toBe(1)
  })

  it('shows the cancelled words for a trial cancelled before, and nothing to cancel', async () => {
    harness.trial = canceledRow()
    renderSubscription(account({ subscriptionActive: false, paidUntil: FIRST_CHARGE }))
    await waitFor(() => expect(trialBlock()?.textContent).toBe('Teste cancelado. Você continua membro até 27/11 e nada será cobrado.'))
    expect(document.querySelector('.subscription-cancel-link')).toBeNull()
  })

  // The server reads the clock a cancelled trial leaves (no rail) as a one-off payment. Nothing was paid.
  it.each([
    ['pt', 'Teste grátis · sem cobrança'],
    ['en', 'Free trial · no charge'],
    ['es', 'Prueba gratis · sin cobro'],
  ])('names the plan of a cancelled trial as the trial in %s, never as a one-off PIX', async (lang, label) => {
    setLang(lang as Lang)
    harness.trial = canceledRow()
    harness.subscription = subscriptionStatus({ rail: 'pix-once', subscriptionActive: false, renewsAt: null, paidUntil: FIRST_CHARGE })
    renderSubscription(account({ subscriptionActive: false, paidUntil: FIRST_CHARGE }))
    await waitFor(() => expect(trialBlock()?.getAttribute('data-trial')).toBe('canceled'))
    expect(railText()).toBe(label)
    expect(document.body.textContent).not.toMatch(/PIX/)
  })

  it('keeps the words of the rail once the clock runs past the cancelled trial: that time was paid for', async () => {
    // Two days past the trial's end (a longer clock is not shaped like a trial, and the page asks nothing).
    const paidUntil = '2026-11-29T15:00:00.000Z'
    harness.trial = canceledRow()
    harness.subscription = subscriptionStatus({ rail: 'pix-once', subscriptionActive: false, renewsAt: null, paidUntil })
    renderSubscription(account({ subscriptionActive: false, renewsAt: null, paidUntil }))
    await waitFor(() => expect(trialBlock()?.getAttribute('data-trial')).toBe('canceled'))
    expect(railText()).toBe('PIX avulso · sem renovação')
  })

  it('keeps the card rail on the plan of a running trial and of a cancelled Patrono clock', async () => {
    const running = renderSubscription()
    await waitFor(() => expect(trialBlock()?.getAttribute('data-trial')).toBe('running'))
    expect(railText()).toBe('Cartão · renovação automática')
    running.unmount()

    resetMemberTrialStatusForTests()
    harness.trial = canceledRow()
    harness.subscription = subscriptionStatus({
      tier: 'patron', rail: 'pix-once', subscriptionActive: false, renewsAt: null, paidUntil: FIRST_CHARGE, patronUntil: FIRST_CHARGE,
    })
    renderSubscription(account({ subscriptionActive: false, paidUntil: FIRST_CHARGE, patron: true, patronUntil: FIRST_CHARGE }))
    await waitFor(() => expect(trialBlock()?.getAttribute('data-trial')).toBe('canceled'))
    expect(railText()).toBe('PIX avulso · sem renovação')
  })

  it('shows a converted trial as the page always did', async () => {
    harness.trial = trialRow({ convertedAt: '2026-11-21T15:00:00.000Z' })
    renderSubscription()
    await waitFor(() => expect(statusReads()).toBe(1))
    await waitFor(() => expect(document.querySelector('.subscription-when')?.textContent).toMatch(/^Renova em/))
    expect(trialBlock()).toBeNull()
    expect(screen.getByRole('button', { name: 'Cancelar assinatura' })).toBeTruthy()
  })

  it.each(['ios', 'unknown', 'ios-without-bridge'] as const)('lets %s cancel the existing trial without a price or a payment method', async (platform) => {
    harness.platform = platform
    renderSubscription()
    await waitFor(() => expect(trialBlock()).not.toBeNull())
    expect(trialBlock()!.textContent).toBe('Teste grátis até 27/11Em 27/11 cobramos a mensalidade e depois todo mês. Para não pagar, cancele até lá.Cancelar teste grátis')
    expect(trialBlock()!.textContent).not.toMatch(/R\$|cartão/)
    harness.trial = canceledRow()
    harness.subscription = subscriptionStatus({ rail: 'pix-once', subscriptionActive: false, renewsAt: null, paidUntil: FIRST_CHARGE })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar teste grátis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }))
    await waitFor(() => expect(trialBlock()?.getAttribute('data-trial')).toBe('canceled'))
    // The cancelled trial is named there too, with no word of a payment made outside the app.
    await waitFor(() => expect(railText()).toBe('Teste grátis · sem cobrança'))
  })
})

// ─── The account drawer ───

function renderDrawer(auth: AuthValue, onManageSubscription = vi.fn()) {
  render(<AuthCtx.Provider value={auth}><AccountModal open onClose={() => {}} onManageSubscription={onManageSubscription} /></AuthCtx.Provider>)
  return onManageSubscription
}

const trialLine = () => document.querySelector('[data-notice="member-trial"]') as HTMLElement | null
const memberExpiryNotice = () => [...document.querySelectorAll('.account-plan-renewal')].find((node) => /Teu acesso de membro/.test(node.textContent ?? '')) ?? null

describe('the account drawer during a trial', () => {
  it('shows the trial line with a way to Minha assinatura', async () => {
    const onManage = renderDrawer(account())
    await waitFor(() => expect(trialLine()).not.toBeNull())
    expect(trialLine()!.querySelector('p')?.textContent).toBe('Teste grátis até 27/11 · 1ª cobrança de R$10 nesse dia')
    fireEvent.click(within(trialLine()!).getByRole('button', { name: /Minha assinatura/ }))
    expect(onManage).toHaveBeenCalledTimes(1)
  })

  it('never says the plan expires while the trial runs, even on a profile without the subscription', async () => {
    at('2026-11-25T15:00:00.000Z')
    renderDrawer(account({ subscriptionActive: false }))
    await waitFor(() => expect(trialLine()).not.toBeNull())
    expect(memberExpiryNotice()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reativar assinatura' })).toBeNull()
  })

  it('treats a cancelled trial as a plan that does not renew: the expiry notice, no line and nothing to reactivate', async () => {
    harness.trial = canceledRow()
    at('2026-11-25T15:00:00.000Z')
    renderDrawer(account({ subscriptionActive: false, paidUntil: FIRST_CHARGE, renewsAt: FIRST_CHARGE }))
    await waitFor(() => expect(statusReads()).toBe(1))
    await waitFor(() => expect(memberExpiryNotice()?.textContent).toMatch(/^Teu acesso de membro vence em 2 dias\./))
    await settle()
    expect(trialLine()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reativar assinatura' })).toBeNull()
  })
})

// ─── Benefícios ───

function renderBenefits(auth: AuthValue = account()) {
  return render(
    <AuthCtx.Provider value={auth}>
      <Benefits onBack={() => {}} onSubscribe={() => {}} onCheckoutPlan={() => {}} />
    </AuthCtx.Provider>,
  )
}

describe('Benefícios during a trial', () => {
  // 22/11 at noon: 5 days to the first charge of 27/11, 8 to the end of the grace on 30/11.
  // The Patrono note of the same count is in tests/benefits-screen.test.tsx, on the PIX rails.
  it.each([
    ['pt', 'Membro por mais 5 dias'],
    ['en', 'Member for 5 more days'],
    ['es', 'Miembro por 5 días más'],
  ])('counts the days of a running trial to its first charge in %s, the date Minha assinatura shows', async (lang, label) => {
    setLang(lang as Lang)
    const { container } = renderBenefits()
    await waitFor(() => expect(container.textContent).toContain(label))
    expect(statusReads()).toBe(1)
    expect(container.textContent).not.toMatch(/\b8\b.{0,12}(dias|days|días)/)
  })

  it('names no count while the trial read is on its way, never the clock with the grace', async () => {
    let answer: (value: unknown) => void = () => {}
    harness.rpc.mockImplementation((name: string) => name === 'membership_trial_status'
      ? new Promise((done) => { answer = done })
      : Promise.resolve({ data: null, error: { message: 'not in this test' } }))
    const { container } = renderBenefits()
    await settle()
    expect(container.textContent).toContain('Membro ativo')
    expect(container.textContent).not.toMatch(/Membro por mais/)
    await act(async () => { answer({ data: harness.trial, error: null }) })
    await waitFor(() => expect(container.textContent).toContain('Membro por mais 5 dias'))
  })

  it('counts the clock of the profile once the trial is cancelled, converted or not a trial at all', async () => {
    harness.trial = canceledRow()
    const canceled = renderBenefits(account({ subscriptionActive: false, renewsAt: null, paidUntil: FIRST_CHARGE }))
    await waitFor(() => expect(canceled.container.textContent).toContain('Membro por mais 5 dias'))
    canceled.unmount()

    resetMemberTrialStatusForTests()
    harness.trial = trialRow({ convertedAt: '2026-11-21T15:00:00.000Z' })
    const converted = renderBenefits()
    await waitFor(() => expect(statusReads()).toBe(2))
    await waitFor(() => expect(converted.container.textContent).toContain('Membro por mais 8 dias'))
    converted.unmount()

    // A paid month: its clock is not shaped like a trial, and the page asks nothing.
    resetMemberTrialStatusForTests()
    const paid = renderBenefits(account({ renewsAt: '2026-12-20T15:00:00.000Z', paidUntil: '2026-12-20T15:00:00.000Z' }))
    expect(paid.container.textContent).toContain('Membro por mais 28 dias')
    expect(statusReads()).toBe(2)
  })
})

describe.each(['unknown', 'ios-without-bridge'] as const)('native billing without a usable store (%s)', (platform) => {
  beforeEach(() => {
    harness.platform = platform
    harness.trial = null
  })

  const free = () => account({ paid: false, subscriptionActive: false, provider: null, renewsAt: null, paidUntil: null })

  it('does not resume a web trial or its Asaas recovery when the account signs in', async () => {
    harness.pendingRecovery = true
    const intent = { method: 'card', cycle: 'monthly', trial: true } as const
    const drawer = (auth: AuthValue) => <AuthCtx.Provider value={auth}>
      <AccountModal open onClose={() => {}} initialCheckoutIntent={intent} />
    </AuthCtx.Provider>
    const view = render(drawer(account({ isRegistered: false, userId: null, paid: false })))
    const signedOutCopy = document.body.textContent
    view.rerender(drawer(free()))
    await settle()
    expect(harness.startMemberTrialCheckout).not.toHaveBeenCalled()
    expect(harness.sync).not.toHaveBeenCalled()
    expect(signedOutCopy).not.toMatch(/R\$|cartão|finalizar a assinatura/i)
  })

  it('does not open a stale plan-key checkout', async () => {
    render(<AuthCtx.Provider value={free()}>
      <AccountModal open onClose={() => {}} initialCheckoutPlan={{ plan: 'patron-card' }} />
    </AuthCtx.Provider>)
    await settle()
    expect(harness.startCheckout).not.toHaveBeenCalled()
  })

  it('does not show website offers on Benefits', () => {
    const checkout = vi.fn()
    const { container } = render(<AuthCtx.Provider value={free()}>
      <Benefits onBack={() => {}} onSubscribe={checkout} onCheckoutPlan={checkout} />
    </AuthCtx.Provider>)
    expect(screen.getByText('A assinatura não está disponível neste ambiente.')).toBeTruthy()
    expect(container.querySelector('#patrono')).toBeNull()
    expect(container.textContent).not.toMatch(/R\$|pagamento no cartão/i)
  })

  it('does not fall back to the profile’s billing portal for an unsupported trial provider', async () => {
    harness.trial = trialRow({ provider: 'unknown' })
    renderSubscription(account({ provider: 'stripe' }))
    await waitFor(() => expect(trialBlock()).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar teste grátis' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }))
    expect(await screen.findByText('Não consegui abrir o cancelamento agora.')).toBeTruthy()
    expect(harness.invoke).not.toHaveBeenCalled()
  })

  it('discards a web OAuth checkout without reopening the drawer', async () => {
    const key = '38-0:checkout-after-oauth:v1'
    sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), kind: 'intent', intent: { method: 'card', cycle: 'monthly' } }))
    const view = await renderApp(account({ ready: false, isRegistered: false, userId: null, paid: false }), '/?code=oauth-answer')
    expect(sessionStorage.getItem(key)).toBeNull()
    view.rerender(free())
    await act(async () => { await vi.dynamicImportSettled() })
    expect(screen.queryByRole('dialog', { name: 'Sua conta' })).toBeNull()
    expect(harness.startCheckout).not.toHaveBeenCalled()
  })

  it('ignores a web payment return and does not check Asaas for recovery', async () => {
    harness.pendingRecovery = true
    await renderApp(free(), '/?paid=1')
    await settle()
    expect(harness.sync).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: 'Sua conta' })).toBeNull()
  })
})

// ─── The real App: the return from the checkout and the notice before the first charge ───

async function renderApp(auth: AuthValue, path = '/') {
  history.replaceState(null, '', path)
  const { default: App } = await import('../src/App')
  const ui = (value: AuthValue) => <AuthCtx.Provider value={value}><App /></AuthCtx.Provider>
  const view = render(ui(auth))
  return { ...view, rerender: (value: AuthValue) => view.rerender(ui(value)) }
}

const STARTED_ANSWER = { ok: true, paid: false, trial: { state: 'started', firstChargeAt: FIRST_CHARGE, accessUntil: GRACE_END } }

describe('the return from a trial checkout', () => {
  beforeEach(() => {
    at('2026-11-20T15:10:00.000Z')
    harness.pendingRecovery = true
    rememberPendingMembershipPurchase({ provider: 'asaas', cycle: 'monthly', method: 'card' })
  })

  it('confirms a started trial with the server\'s date, sends trial_started once and counts no purchase', async () => {
    harness.sync.mockResolvedValue(STARTED_ANSWER)
    // The profile before the return: not a member yet.
    const view = await renderApp(account({ paid: false, paidUntil: null, renewsAt: null, subscriptionActive: false }), '/?paid=1')
    const dialog = await screen.findByRole('dialog', { name: 'Teste grátis ativado' })
    expect(dialog.querySelector('#member-trial-checkout-text')?.textContent).toBe(
      'Você já é membro. Em 27/11 cobramos R$10 no cartão e depois todo mês. Avisamos 2 dias antes e você cancela com um toque em Minha assinatura.',
    )
    expect(posthogCalls('trial_started')).toEqual([{ provider: 'asaas', plan: 'card' }])
    expect(harness.purchased).not.toHaveBeenCalled()
    expect(localStorage.getItem('38-0:membership-purchase-pending')).toBeNull()
    expect(harness.clearRecovery).toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Entendi' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Teste grátis ativado' })).toBeNull())

    // The same answer on a later poll or a new load: nothing more.
    view.unmount()
    const syncsBefore = harness.sync.mock.calls.length
    await renderApp(account(), '/?paid=1')
    await waitFor(() => expect(harness.sync.mock.calls.length).toBeGreaterThan(syncsBefore))
    await settle(50)
    expect(screen.queryByRole('dialog', { name: 'Teste grátis ativado' })).toBeNull()
    expect(posthogCalls('trial_started')).toHaveLength(1)
    expect(harness.purchased).not.toHaveBeenCalled()
  })

  it('tells a refused trial once and sends trial_refused', async () => {
    harness.sync.mockResolvedValue({ ok: true, paid: false, trial: { state: 'refused', reason: 'billing-trial-payer-used' } })
    await renderApp(account({ paid: false, paidUntil: null, renewsAt: null, subscriptionActive: false, refreshProfile: async () => false }), '/?paid=1')
    const dialog = await screen.findByRole('dialog', { name: 'Teste grátis não disponível' })
    expect(dialog.querySelector('#member-trial-checkout-text')?.textContent).toBe(
      'O teste grátis não vale para este pagador (CPF ou cartão já usado em outro teste). Nada foi cobrado. Você pode assinar normalmente.',
    )
    expect(posthogCalls('trial_refused')).toEqual([{ reason: 'billing-trial-payer-used' }])
    expect(posthogCalls('trial_started')).toEqual([])
    expect(harness.purchased).not.toHaveBeenCalled()
    expect(harness.clearRecovery).toHaveBeenCalled()
    // Another read of the same answer (the account drawer that the return opened polls too) tells
    // nothing more.
    await waitFor(() => expect(harness.sync.mock.calls.length).toBeGreaterThanOrEqual(2))
    await settle(50)
    expect(screen.getAllByRole('dialog', { name: 'Teste grátis não disponível' })).toHaveLength(1)
    expect(posthogCalls('trial_refused')).toHaveLength(1)
    // The payer had a trial: the refusal the offer and the trial checkout read is kept on this
    // device, so "7 days free" stops at once, and the promo status is read again.
    expect(localStorage.getItem(`38-0:trial-7d:refused:${USER}`)).toBe('billing-trial-payer-used')
  })

  it('stops the open drawer retry when the page clears recovery after a current refusal', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const profile = Promise.withResolvers<boolean>()
    harness.clearRecovery.mockImplementation(() => { harness.pendingRecovery = false })
    harness.sync.mockResolvedValue({ ok: true, paid: false, trial: { state: 'refused', reason: 'billing-trial-payer-used' } })
    await renderApp(account({
      paid: false, paidUntil: null, renewsAt: null, subscriptionActive: false, refreshProfile: () => profile.promise,
    }), '/?paid=1')
    // Hold the page response until the drawer has scheduled its own retry.
    await act(async () => { await vi.dynamicImportSettled() })
    expect(harness.sync).toHaveBeenCalledTimes(2)
    expect(harness.pendingRecovery).toBe(true)
    await act(async () => {
      profile.resolve(false)
      await vi.dynamicImportSettled()
    })
    const notice = screen.getByRole('dialog', { name: 'Teste grátis não disponível' })
    expect(harness.pendingRecovery).toBe(false)
    fireEvent.click(within(notice).getByRole('button', { name: 'Entendi' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(6_600) })
    expect(screen.getByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Teste grátis não disponível' })).toBeNull()
    expect(harness.sync).toHaveBeenCalledTimes(2)
    expect(harness.purchased).not.toHaveBeenCalled()
  })

  it('recovers a late payment in the drawer despite an older trial refusal', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    localStorage.setItem(`38-0:trial-7d:refused:${USER}`, 'billing-trial-payer-used')
    const refreshProfile = vi.fn(async () => true)
    renderDrawer(account({ paid: false, paidUntil: null, renewsAt: null, subscriptionActive: false, refreshProfile }))
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
    expect(harness.sync).toHaveBeenCalledTimes(2)
    expect(harness.clearRecovery).not.toHaveBeenCalled()
    expect(refreshProfile).not.toHaveBeenCalled()
    harness.sync.mockResolvedValue({ ok: true, paid: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000) })
    expect(harness.sync).toHaveBeenCalledTimes(3)
    expect(refreshProfile).toHaveBeenCalledTimes(1)
    expect(harness.clearRecovery).toHaveBeenCalledTimes(1)
    expect(harness.purchased).toHaveBeenCalledTimes(1)
  })

  it('keeps offering the trial after a refusal that says nothing of the payer for good', async () => {
    harness.sync.mockResolvedValue({ ok: true, paid: false, trial: { state: 'refused', reason: 'billing-trial-check-failed' } })
    await renderApp(account({ paid: false, paidUntil: null, renewsAt: null, subscriptionActive: false, refreshProfile: async () => false }), '/?paid=1')
    await screen.findByRole('dialog', { name: 'Teste grátis não disponível' })
    expect(localStorage.getItem(`38-0:trial-7d:refused:${USER}`)).toBeNull()
  })

  it.each([
    ['pt', 'Teste grátis não disponível', 'O teste grátis não vale para este pagador (CPF ou cartão já usado em outro teste). Nada foi cobrado. Você pode assinar normalmente.'],
    ['en', 'Free trial not available', 'The free trial does not apply to this payer (the CPF or card was already used in another trial). Nothing was charged. You can subscribe as usual.'],
    ['es', 'Prueba gratis no disponible', 'La prueba gratis no vale para este pagador (CPF o tarjeta ya usados en otra prueba). No se cobró nada. Puedes suscribirte normalmente.'],
  ] as const)('names the used payer in %s', (lang, title, text) => {
    setLang(lang)
    expect(trialModule.checkoutTrialWords({ kind: 'refused', reason: 'billing-trial-payer-used' }, true)).toEqual({ title, text })
  })

  it('names another refusal in general words', () => {
    const words = trialModule.checkoutTrialWords({ kind: 'refused', reason: 'billing-trial-used' }, true)
    expect(words.text).toBe('O teste grátis não vale para esta conta. Nada foi cobrado.')
  })

  it('counts a paid return as a purchase, as before', async () => {
    harness.trial = null
    harness.sync.mockResolvedValue({ ok: true, paid: true })
    await renderApp(account({ paidUntil: '2026-12-20T15:00:00.000Z' }), '/?paid=1')
    await waitFor(() => expect(harness.purchased).toHaveBeenCalledTimes(1))
    await settle()
    expect(screen.queryByRole('dialog', { name: /Teste grátis/ })).toBeNull()
    expect(harness.posthog.mock.calls.filter(([name]) => String(name).startsWith('trial_'))).toEqual([])
  })
})

const reminderDialog = () => screen.queryByRole('dialog', { name: 'Seu teste grátis termina em 27/11' })

describe('the notice before the first charge', () => {
  it('shows only in the last 2 days', async () => {
    at('2026-11-24T15:00:00.000Z')
    await renderApp(account())
    await waitFor(() => expect(statusReads()).toBe(1))
    await settle(50)
    expect(reminderDialog()).toBeNull()
    expect(posthogCalls('trial_reminder_viewed')).toEqual([])
  })

  it('shows once per trial and device, and "Continuar membro" closes it', async () => {
    at('2026-11-25T15:00:00.000Z')
    const view = await renderApp(account())
    const dialog = await screen.findByRole('dialog', { name: 'Seu teste grátis termina em 27/11' })
    expect(dialog.querySelector('#member-trial-reminder-text')?.textContent).toBe(
      'Nesse dia cobramos R$10 no cartão e a assinatura segue todo mês. Se não quiser pagar, cancele até lá: é um toque e nada é cobrado.',
    )
    expect(posthogCalls('trial_reminder_viewed')).toEqual([{ days_left: 2 }])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continuar membro' }))
    await waitFor(() => expect(reminderDialog()).toBeNull())
    expect(posthogCalls('trial_reminder_clicked')).toEqual([{ action: 'keep' }])
    expect(location.pathname).toBe('/')

    // A new visit on the same device: the trial was already warned here.
    view.unmount()
    resetMemberTrialStatusForTests()
    await renderApp(account())
    await waitFor(() => expect(statusReads()).toBe(2))
    await settle(50)
    expect(reminderDialog()).toBeNull()
    expect(posthogCalls('trial_reminder_viewed')).toHaveLength(1)
  })

  it('waits for a listed account notice, and opens after it', async () => {
    at('2026-11-25T15:00:00.000Z')
    harness.listed = [PIX_RENEWAL_NOTICE.key]
    await renderApp(account())
    const notice = await screen.findByRole('dialog', { name: PIX_RENEWAL_NOTICE.text.pt.title })
    await settle(50)
    expect(reminderDialog()).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: 'Fechar' }))
    expect(await screen.findByRole('dialog', { name: 'Seu teste grátis termina em 27/11' })).toBeTruthy()
  })

  it('"Cancelar teste" opens Minha assinatura with the confirm open, and the cancel names the notice', async () => {
    at('2026-11-25T15:00:00.000Z')
    await renderApp(account())
    const dialog = await screen.findByRole('dialog', { name: 'Seu teste grátis termina em 27/11' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar teste' }))
    await waitFor(() => expect(location.pathname).toBe('/assinatura'))
    expect(reminderDialog()).toBeNull()
    expect(posthogCalls('trial_reminder_clicked')).toEqual([{ action: 'cancel' }])
    const yes = await screen.findByRole('button', { name: 'Sim, cancelar' })
    expect(screen.getByText('Cancelar teste?')).toBeTruthy()
    fireEvent.click(yes)
    await waitFor(() => expect(posthogCalls('trial_canceled')).toEqual([{ surface: 'trial_reminder', days_left: 2 }]))
  })

  it('names no price and no payment method inside the store apps', () => {
    harness.platform = 'ios'
    const status = trialModule.parseMemberTrialStatus(trialRow())
    render(<MemberTrialNotice status={status} open onDismiss={() => {}} onCancelTrial={() => {}} />)
    const text = screen.getByRole('dialog').textContent ?? ''
    expect(text).toContain('Nesse dia cobramos a mensalidade e a assinatura segue todo mês.')
    expect(text).not.toMatch(/R\$|cartão|card|tarjeta/i)
    for (const lang of ['en', 'es'] as const) {
      setLang(lang)
      const words = trialModule.trialReminderWords(status!, false)
      expect(`${words.title} ${words.text}`).not.toMatch(/R\$|cartão|card|tarjeta/i)
    }
    // The plan line of the drawer inside the apps: the day, no price.
    setLang('pt')
    expect(trialModule.trialPlanLine(status!, false)).toBe('Teste grátis até 27/11 · 1ª cobrança nesse dia')
  })
})

it('checks the stored account before the trial cancellation', async () => {
  renderSubscription()
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste grátis' }))
  harness.stored = 'other'
  fireEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }))
  await screen.findByRole('status')
  expect(harness.invoke).not.toHaveBeenCalled()
  expect(posthogCalls('trial_canceled')).toEqual([])
})

it('keeps an old trial reply out of another account', async () => {
  const refreshProfile = vi.fn(async () => true)
  const reply = Promise.withResolvers<unknown>()
  harness.invoke.mockReturnValueOnce(reply.promise)
  const view = renderSubscription(account({ refreshProfile }))
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste grátis' }))
  const confirm = screen.getByRole('button', { name: 'Sim, cancelar' })
  act(() => { confirm.click(); confirm.click() })
  await waitFor(() => expect(harness.invoke).toHaveBeenCalledExactlyOnceWith('asaas-cancel', {
    body: {}, headers: { Authorization: 'Bearer trial-token' },
  }))
  harness.stored = 'other'
  view.rerender(subscriptionPage(account({ userId: harness.stored })))
  await screen.findByRole('button', { name: 'Cancelar teste grátis' })
  const reads = statusReads()
  await act(async () => { reply.resolve(harness.cancel) })
  expect(refreshProfile).not.toHaveBeenCalled()
  expect(statusReads()).toBe(reads)
  expect(posthogCalls('trial_canceled')).toEqual([])
  expect(screen.getByRole('button', { name: 'Cancelar teste grátis' })).toBeTruthy()
})

it('does not open the trial reminder for the next session', async () => {
  let current = true
  const first = account({ isSessionCurrent: () => current })
  const notice = render(<AuthCtx.Provider value={first}>
    <MemberTrialNotice status={trialModule.parseMemberTrialStatus(trialRow())} open onDismiss={() => {}} onCancelTrial={() => {}} />
  </AuthCtx.Provider>)
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar teste' }))
  notice.unmount()
  current = false
  renderSubscription(account({ isSessionCurrent: () => true }))
  await waitFor(() => expect(trialBlock()).not.toBeNull())
  expect(screen.queryByRole('button', { name: 'Sim, cancelar' })).toBeNull()
})

it('does not replace the next trial with an old status read after cancellation', async () => {
  const view = renderSubscription()
  fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste grátis' }))
  const reply = Promise.withResolvers<unknown>()
  harness.rpc.mockReturnValueOnce(reply.promise)
  fireEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }))
  await waitFor(() => expect(statusReads()).toBe(2))
  harness.stored = 'other'
  view.rerender(subscriptionPage(account({ userId: harness.stored })))
  await screen.findByRole('button', { name: 'Cancelar teste grátis' })
  await act(async () => { reply.resolve({ data: canceledRow(), error: null }) })
  expect(screen.queryByRole('button', { name: 'Cancelar teste grátis' })).toBeTruthy()
})

describe('an account that comes back in another session', () => {
  const session = (overrides: Partial<AuthValue> = {}) => {
    const state = { live: true }
    return { state, auth: account({ isSessionCurrent: () => state.live, ...overrides }) }
  }
  const cancelOnServer = () => {
    harness.trial = canceledRow()
    harness.subscription = subscriptionStatus({ rail: 'pix-once', subscriptionActive: false, renewsAt: null, paidUntil: FIRST_CHARGE })
  }
  const signedOut: Partial<AuthValue> = { userId: null, isRegistered: false, paid: false, paidUntil: null, renewsAt: null }
  const freeOther: Partial<AuthValue> = { userId: 'other', paid: false, paidUntil: null, renewsAt: null, provider: null, subscriptionActive: false }
  const cancelLink = () => screen.queryByRole('button', { name: 'Cancelar teste grátis' })
  const expectCanceled = () => {
    expect(cancelLink()).toBeNull()
    expect(trialBlock()!.textContent).toContain('Teste cancelado. Você continua membro até 27/11 e nada será cobrado.')
    expect(screen.getByText('Teste grátis · sem cobrança')).toBeTruthy()
  }

  describe.each([
    ['signing out', signedOut],
    ['another account', freeOther],
    ['another account on a trial', { userId: 'other' }],
    ['no session between them', null],
  ] as const)('after %s', (_between, between) => {
    it.each(['before', 'after'] as const)('shows the cancelled trial when the cancel answers %s the return', async (when) => {
      const reply = Promise.withResolvers<unknown>()
      harness.invoke.mockReturnValueOnce(reply.promise)
      const refreshProfile = vi.fn(async () => true)
      let shown = session({ refreshProfile })
      const view = renderSubscription(shown.auth)
      const show = async (next: ReturnType<typeof session>) => {
        shown.state.live = false
        shown = next
        harness.stored = next.auth.userId ?? ''
        view.rerender(subscriptionPage(next.auth))
        await settle()
      }
      const answer = async () => {
        cancelOnServer()
        await act(async () => { reply.resolve(harness.cancel) })
        await settle()
      }
      fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste grátis' }))
      fireEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }))
      await waitFor(() => expect(harness.invoke).toHaveBeenCalledOnce())

      if (between) await show(session(between))
      if (when === 'before') {
        const reads = statusReads()
        await answer()
        if (between) {
          expect(statusReads()).toBe(reads)
          expect(refreshProfile).not.toHaveBeenCalled()
        }
      }
      await show(session())
      if (when === 'after') {
        expect(cancelLink()).toBeTruthy()
        await answer()
        expect(refreshProfile).toHaveBeenCalledOnce()
      }

      expectCanceled()
      expect(harness.invoke).toHaveBeenCalledOnce()
      // Without a session in between, the answer before the return is still the first session's own.
      expect(posthogCalls('trial_canceled')).toHaveLength(between || when === 'after' ? 0 : 1)
    })
  })

  it('reads again on the return, whatever the read of the old session answers', async () => {
    const first = session()
    const view = renderSubscription(first.auth)
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste grátis' }))
    const old = Promise.withResolvers<unknown>()
    harness.rpc.mockReturnValueOnce(old.promise)
    cancelOnServer()
    fireEvent.click(screen.getByRole('button', { name: 'Sim, cancelar' }))
    await waitFor(() => expect(statusReads()).toBe(2))
    first.state.live = false
    const out = session(signedOut)
    view.rerender(subscriptionPage(out.auth))
    await settle()
    out.state.live = false
    view.rerender(subscriptionPage(session().auth))
    await settle()
    expect(statusReads()).toBe(3)
    expectCanceled()
    await act(async () => { old.resolve({ data: trialRow(), error: null }) })
    await settle()
    expectCanceled()
  })

  it('shows nothing of the old session while the read of the return is on its way', async () => {
    const first = session()
    const view = renderSubscription(first.auth)
    await screen.findByRole('button', { name: 'Cancelar teste grátis' })
    const next = Promise.withResolvers<unknown>()
    harness.rpc.mockReturnValueOnce(next.promise)
    first.state.live = false
    view.rerender(subscriptionPage(session().auth))
    await settle()
    expect(cancelLink()).toBeNull()
    await act(async () => { next.resolve({ data: trialRow(), error: null }) })
    expect(cancelLink()).toBeTruthy()
  })

  it.each([
    ['answer', { data: trialRow({ firstChargeAt: '2026-11-28T15:00:00.000Z' }), error: null }],
    ['failure', { data: null, error: { message: 'offline' } }],
  ])('drops the %s of a read whose session ended before the screen changed', async (_kind, late) => {
    const { state, auth } = session()
    renderProbes(auth)
    await waitFor(() => expect(screen.getByTestId('probe-0').textContent).toBe(FIRST_CHARGE))
    const reply = Promise.withResolvers<unknown>()
    harness.rpc.mockReturnValueOnce(reply.promise)
    const refreshed = refreshMemberTrialStatus(USER, auth.isSessionCurrent)
    state.live = false
    await act(async () => { reply.resolve(late) })
    await expect(refreshed).resolves.toBeUndefined()
    expect(screen.getByTestId('probe-0').textContent).toBe(FIRST_CHARGE)
  })
})

describe('the answer to the trial cancellation', () => {
  const refused = { data: null, error: { message: 'refused' } }
  const confirmButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Sim, cancelar' })

  /** Confirms the cancellation and answers it once the browser dropped the focus of the disabled button. */
  async function confirmAndAnswer(answer: unknown) {
    const reply = Promise.withResolvers<unknown>()
    harness.invoke.mockReturnValueOnce(reply.promise)
    const button = confirmButton()
    fireEvent.click(button)
    expect(button.disabled).toBe(true)
    loseFocus()
    await act(async () => { reply.resolve(answer) })
    await settle()
  }

  it('clears the error of the first try when the second one cancels', async () => {
    renderSubscription()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste grátis' }))
    await confirmAndAnswer(refused)
    expect(screen.getByText('Não consegui abrir o cancelamento agora.')).toBeTruthy()
    await confirmAndAnswer(harness.cancel)
    expect(trialBlock()!.textContent).toContain('Teste cancelado.')
    expect(screen.queryByText('Não consegui abrir o cancelamento agora.')).toBeNull()
  })

  it('returns the focus to the button after an error, and gives it to the result after the cancel', async () => {
    renderSubscription()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste grátis' }))
    await confirmAndAnswer(refused)
    expect(document.activeElement).toBe(confirmButton())
    await confirmAndAnswer(harness.cancel)
    expect(trialBlock()!.dataset.trial).toBe('canceled')
    expect(document.activeElement).toBe(trialBlock())
  })

  it('gives the focus to the result before the account is read again', async () => {
    const read = Promise.withResolvers<boolean>()
    const refreshProfile = vi.fn(() => read.promise)
    renderSubscription(account({ refreshProfile }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancelar teste grátis' }))
    await confirmAndAnswer(harness.cancel)
    expect(refreshProfile).toHaveBeenCalledOnce()
    expect(trialBlock()!.dataset.trial).toBe('canceled')
    expect(document.activeElement).toBe(trialBlock())
    await act(async () => { read.resolve(true) })
    await settle()
    expect(document.activeElement).toBe(trialBlock())
  })
})
