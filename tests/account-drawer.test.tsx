// @vitest-environment jsdom
//
// The account drawer ("Sua conta", redesign 1A). These tests pin what the redesign changed and
// what it must keep:
// - the player card draws the equipped frame through the same contract as a room seat;
// - one "Salvar" calls only the back end whose field changed;
// - the membership card lists memberPerks() and states the real plan;
// - a free account opens the member offer, and the native app shows no gift and no PIX;
// - every plan still reaches its checkout step: the drawer has no plan picker any more, so each
//   plan arrives as an intent (openAccountCheckout) or as a plan request (openAccountPlanCheckout).
import './dom-setup'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import type { AccountPlayerSnapshot } from '../src/accountPlayerSnapshot'
import type { CheckoutIntent, CheckoutPlan, MembershipCheckoutRequest } from '../src/billing'
import type { MultiplayerPublicProfile } from '../src/multiplayerProfile'
import { createCssResolver } from './css-computed'

const mocks = vi.hoisted(() => ({
  native: false,
  nativeExperience: false,
  // The store of the native build: the App Store on iOS, Google Play on Android.
  store: 'apple' as 'apple' | 'google',
  wooviPix: true,
  // The website sells Patrono by card (outside Brazil), and the App Store sells Patrono in the iOS app.
  patronCard: false,
  nativePatron: false,
  startCheckout: vi.fn(),
  manageSubscription: vi.fn<() => Promise<{ ok: boolean; error?: string }>>(async () => ({ ok: true })),
  startNativeCheckout: vi.fn(async () => ({ ok: true })),
  syncNativePurchases: vi.fn(async () => ({ ok: true })),
  restoreNativePurchases: vi.fn<() => Promise<{ ok: boolean; error?: string }>>(async () => ({ ok: true })),
  // Our validator (native-store-validate) refused a receipt during the action.
  validationFailed: false,
  nativePriceLabel: vi.fn<(cycle: string) => Promise<string>>(async (cycle) => cycle === 'annual' ? 'R$ 89,90' : 'R$ 9,90'),
  trackEvent: vi.fn(),
  trackPosthogEvent: vi.fn(),
  trackMembershipPurchasedOnce: vi.fn(),
  snapshot: null as AccountPlayerSnapshot | null,
  loadSnapshot: vi.fn(),
  forgetSnapshots: vi.fn(),
  wooviCreate: vi.fn(),
  wooviStatus: vi.fn(),
  startDiscordLink: vi.fn(async () => ({ ok: true })),
  giftStatus: vi.fn(),
  giftSend: vi.fn(),
  // An Asaas checkout left without its return: the drawer polls it while the unpaid account is open.
  pendingRecovery: false,
  syncPendingAsaasCheckout: vi.fn(async (): Promise<{ ok: boolean; paid: boolean }> => ({ ok: true, paid: false })),
}))

vi.mock('../src/billing', () => ({
  PIX_INSTABILITY_NOTICE: false,
  startCheckout: mocks.startCheckout,
  manageSubscription: mocks.manageSubscription,
  reactivateSubscription: vi.fn(async () => ({ ok: true })),
  billingConfigured: () => true,
  priceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => cycle === 'annual' ? 'R$90/ano' : 'R$10/mês',
  pixAvailable: () => !mocks.native && mocks.wooviPix,
  pixPriceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => cycle === 'annual' ? 'R$90' : 'R$12',
  wooviPixAvailable: () => !mocks.native && mocks.wooviPix,
  patronCardAvailable: () => !mocks.native && mocks.patronCard,
  pixRecurringAvailable: () => !mocks.native && mocks.wooviPix,
  pixRecurringPriceLabel: () => 'R$10/mês',
  checkoutIntentLabel: (intent: CheckoutIntent, storePrice?: string | null) => [intent.method, intent.cycle, storePrice].filter(Boolean).join(' · '),
  isBrazilBillingHost: () => !mocks.native,
  // The Brazilian card rail of the website, with no campaign open: the member calls print the plan price.
  asaasCardOffersAvailable: () => !mocks.native,
  stripeCardOffersAvailable: () => false,
  fetchMembershipPromoStatus: vi.fn(async () => []),
  patronPriceLabel: () => 'R$30/mês',
  annualBillingAvailable: () => true,
  // The mapping of src/billing.ts with Woovi on. tests/woovi-billing-client.test.ts pins the real one.
  checkoutPlanFor: (cycle: 'monthly' | 'annual', method: 'card' | 'pix' | 'pix-recurring') =>
    method === 'pix-recurring' ? 'pix-recurring' : method === 'pix' ? 'pix' : cycle === 'annual' ? 'card-annual' : 'card',
  syncPendingAsaasCheckout: mocks.syncPendingAsaasCheckout,
  hasPendingAsaasCheckoutRecovery: () => mocks.pendingRecovery,
  clearPendingAsaasCheckoutRecovery: vi.fn(),
}))
vi.mock('../src/nativeBilling', () => ({
  NATIVE_ALREADY_SUBSCRIBED: 'native-already-subscribed',
  NATIVE_ORDER_TIMEOUT: 'native-order-timeout',
  nativeValidationSettled: async () => {},
  nativeValidationFailedSince: () => mocks.validationFailed,
  nativeBillingConfigured: () => mocks.native,
  nativePatronBillingConfigured: () => mocks.native && mocks.nativePatron,
  nativePriceLabel: mocks.nativePriceLabel,
  restoreNativePurchases: mocks.restoreNativePurchases,
  startNativeCheckout: mocks.startNativeCheckout,
  syncNativePurchases: mocks.syncNativePurchases,
}))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => false,
  isNativeExperience: () => mocks.nativeExperience,
  nativeStoreProvider: () => mocks.native ? mocks.store : null,
}))
vi.mock('../src/turnstile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/turnstile')>(),
  turnstileSiteKey: undefined,
  loadTurnstile: vi.fn(async () => false),
}))
vi.mock('../src/analytics', () => ({
  trackEvent: mocks.trackEvent,
  trackPosthogEvent: mocks.trackPosthogEvent,
  trackMembershipPurchasedOnce: mocks.trackMembershipPurchasedOnce,
}))
vi.mock('../src/nativeFeedback', () => ({
  ImpactStyle: { Light: 'Light', Medium: 'Medium' },
  NotificationType: { Success: 'Success', Warning: 'Warning', Error: 'Error' },
  nativeImpact: vi.fn(),
  nativeNotify: vi.fn(),
}))
vi.mock('../src/discord', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/discord')>(),
  startDiscordLink: mocks.startDiscordLink,
}))
// The Patrono monthly gift talks to two RPCs; the drawer tests answer them here.
vi.mock('../src/patronGift', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/patronGift')>(),
  fetchPatronGiftStatus: mocks.giftStatus,
  sendPatronGift: mocks.giftSend,
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: mocks.loadSnapshot,
  forgetAccountPlayerSnapshots: mocks.forgetSnapshots,
}))
vi.mock('../src/multiplayerProfile', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/multiplayerProfile')>(),
  fetchMyMultiplayerPublicProfile: vi.fn(async () => ({ ok: true, profile: null })),
}))
// The real WooviPixCheckout runs inside the drawer. Only its network client is stubbed.
vi.mock('../src/wooviBilling', () => ({
  createWooviCheckout: mocks.wooviCreate,
  getWooviCheckoutStatus: mocks.wooviStatus,
}))
vi.mock('qrcode', () => ({ toDataURL: vi.fn(async () => 'data:image/png;base64,cXI=') }))

import { AccountModal } from '../src/components/AccountModal'
import { accountPlanStatus } from '../src/components/accountPlanStatus'
import { playerFrameClasses } from '../src/components/playerFrameClasses'
import { setLang } from '../src/i18n'
import { LIFETIME_UNTIL } from '../src/membershipTiers'
import { billingStateFromProfile, liveRecurringRail } from '../src/profileBilling'
import { reactivateSubscription } from '../src/billing'
import { memberPerks, patronPerks } from '../src/membershipPerks'
import { captureReferralLink, pendingReferralCode } from '../src/referrals'

const EMPTY_SNAPSHOT: AccountPlayerSnapshot = { profile: null, series: null, titles: null, passport: null, passLevel: null }
const EULA = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/'

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    session: null,
    userId: 'user-1',
    email: 'craque@test.local',
    isRegistered: true,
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
    discordId: null,
    displayName: 'Craque',
    displayNameChangedAt: null,
    favoriteClub: 'flamengo',
    favoriteClubPrompted: true,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: true, nextDisplayNameChangeAt: null }),
    setFavoriteClub: async () => ({ ok: true }),
    ...overrides,
  }
}

const member = (overrides: Partial<AuthValue> = {}) => authValue({ paid: true, provider: 'stripe', ...overrides })
const patron = (overrides: Partial<AuthValue> = {}) => member({ patron: true, patronUntil: '2031-10-27T12:00:00Z', ...overrides })

function profile(overrides: Partial<MultiplayerPublicProfile> = {}): MultiplayerPublicProfile {
  return {
    slug: 'craque',
    userKey: 'a'.repeat(64),
    displayName: 'Craque',
    bio: null,
    theme: 'classic',
    isOwner: true,
    isMember: false,
    isPatron: false,
    memberSince: null,
    equippedFrameKey: null,
    equippedMedalKey: null,
    medals: [],
    currentSeason: null,
    ...overrides,
  }
}

function renderDrawer(auth: AuthValue, props: Partial<Parameters<typeof AccountModal>[0]> = {}) {
  return render(
    <AuthCtx.Provider value={auth}>
      <AccountModal open onClose={() => {}} {...props} />
    </AuthCtx.Provider>,
  )
}

const drawer = () => screen.getByRole('dialog')
const frameOf = () => document.querySelector('.account-player-frame') as HTMLElement
// The card frame carries exactly the classes that playerFrameClasses() gives a room seat.
const hasSeatFrame = (...args: Parameters<typeof playerFrameClasses>) =>
  playerFrameClasses(...args).split(/\s+/).filter(Boolean).every((name) => frameOf().classList.contains(name))
const saveButton = () => screen.getByRole('button', { name: 'Salvar' }) as HTMLButtonElement

beforeEach(() => {
  setLang('pt')
  mocks.native = false
  mocks.nativeExperience = false
  mocks.store = 'apple'
  mocks.wooviPix = true
  mocks.patronCard = false
  mocks.nativePatron = false
  mocks.validationFailed = false
  mocks.snapshot = null
  mocks.pendingRecovery = false
  mocks.syncPendingAsaasCheckout.mockReset()
  mocks.syncPendingAsaasCheckout.mockImplementation(async () => ({ ok: true, paid: false }))
  for (const mock of [
    mocks.startCheckout, mocks.manageSubscription, mocks.startNativeCheckout, mocks.syncNativePurchases,
    mocks.restoreNativePurchases, mocks.nativePriceLabel, mocks.trackEvent, mocks.trackPosthogEvent, mocks.trackMembershipPurchasedOnce,
    mocks.loadSnapshot, mocks.forgetSnapshots, mocks.wooviCreate, mocks.wooviStatus, mocks.startDiscordLink,
  ]) mock.mockClear()
  mocks.giftStatus.mockReset()
  mocks.giftSend.mockReset()
  mocks.giftStatus.mockResolvedValue({ patron: true, available: true, usedThisMonth: false, nextAt: '2031-11-01T03:00:00Z', lastGift: null })
  mocks.loadSnapshot.mockImplementation(async () => mocks.snapshot ?? EMPTY_SNAPSHOT)
  // Like src/billing.ts: a card plan leaves for the provider page, a PIX plan returns the inline
  // Woovi checkout with the gift recipient and message.
  mocks.startCheckout.mockImplementation(async (plan: CheckoutPlan, options: { recipient?: string; message?: string } = {}) => ({
    ok: true,
    inline: plan === 'card' || plan === 'card-annual' || plan === 'patron-card' || plan.startsWith('native-')
      ? undefined
      : { provider: 'woovi', plan, attemptId: `attempt-${plan}`, ...options },
  }))
  mocks.wooviCreate.mockImplementation(async (input: { plan: string; attemptId: string }) => ({
    ok: true,
    provider: 'woovi',
    plan: input.plan,
    attemptId: input.attemptId,
    status: 'pending',
    brCode: '00020101021226850014br.gov.bcb.pix',
    qrCodeImage: 'data:image/png;base64,cXItY29kZQ==',
  }))
  mocks.wooviStatus.mockResolvedValue({ ok: true, status: 'pending', paid: false })
  mocks.nativePriceLabel.mockImplementation(async (cycle: string) => cycle === 'annual' ? 'R$ 89,90' : 'R$ 9,90')
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('account drawer · player card', () => {
  it('prefills an incoming influencer code and saves edits before email or social sign-in', async () => {
    localStorage.clear()
    captureReferralLink('?ref=creator-22')
    const sendEmail = vi.fn(async () => ({ ok: true }))
    const google = vi.fn(async () => ({ ok: false }))
    renderDrawer(authValue({ userId: null, email: null, isRegistered: false, signInWithEmail: sendEmail, signInWithGoogle: google }))
    const referral = screen.getByRole('textbox', { name: /código de influencer/i }) as HTMLInputElement
    expect(referral.value).toBe('CREATOR-22')
    fireEvent.change(referral, { target: { value: 'new-creator' } })
    expect(pendingReferralCode()).toBe('NEW-CREATOR')
    fireEvent.change(screen.getByPlaceholderText('seu@email.com'), { target: { value: 'new@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar código' }))
    await waitFor(() => expect(sendEmail).toHaveBeenCalledWith('new@example.com', undefined))
    expect(pendingReferralCode()).toBe('NEW-CREATOR')
    fireEvent.click(screen.getByRole('button', { name: '← usar outro e-mail' }))
    fireEvent.click(screen.getByRole('button', { name: 'Entrar com Google' }))
    await waitFor(() => expect(google).toHaveBeenCalledOnce())
  })
  it('draws a Patrono frame and its displayed medal with the room seat classes, and the season stats', async () => {
    mocks.snapshot = {
      profile: profile({ isMember: true, isPatron: true, equippedFrameKey: 'patron_relva', equippedMedalKey: 'v3_champion' }),
      series: { series: 'B', position: 1, size: 30, zone: 'promotion', movement: 'seeded', previousSeries: null, seasonNumber: 4, totalPoints: 0, pointsToPromotion: null },
      titles: 3,
      passport: { stamps: 14, total: 36 },
      passLevel: null,
    }
    renderDrawer(patron({ displayName: 'Craque 10' }), { onPlayerProfile: () => {} })

    await waitFor(() => expect(frameOf().classList.contains('has-equipped-frame')).toBe(true))
    expect(hasSeatFrame('patron_relva', { isMember: true, isPatron: true })).toBe(true)
    expect(frameOf().classList.contains('is-patron-frame-relva')).toBe(true)
    expect(screen.getByRole('img', { name: 'Medalha em exibição: Campeão da Era Clássica' })).toBeTruthy()
    const card = within(screen.getByRole('region', { name: 'Seu jogador' }))
    expect(card.getByText('Craque 10')).toBeTruthy()
    expect(card.getByText('craque@test.local')).toBeTruthy()
    expect(card.getByText('C')).toBeTruthy()
    expect(card.getByText('PATRONO')).toBeTruthy()
    const stats = screen.getByLabelText('Temporada atual')
    // The divisão stat: the mark, the position and the title of the leader.
    expect(within(stats).getByText('Série')).toBeTruthy()
    expect(within(stats).getByText('B · 1º 🏆')).toBeTruthy()
    expect(within(stats).getByText('14/36')).toBeTruthy()
    expect(within(stats).getByText('3')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Molduras e medalhas.*Relva Dourada/ })).toBeTruthy()
    expect(mocks.loadSnapshot).toHaveBeenCalledOnce()
    expect(mocks.loadSnapshot).toHaveBeenCalledWith('user-1:patron', 'user-1', expect.any(Function))
  })

  it('shows the Passport level in a season that counts miles, and the stamps otherwise', async () => {
    const stat = () => document.querySelector('.account-player-stat.is-passport') as HTMLElement
    const stamps = { stamps: 14, total: 36 }

    // A season of the miles: the level takes the place of the stamps, which still exist as data.
    mocks.snapshot = { ...EMPTY_SNAPSHOT, profile: profile({ isMember: true }), titles: 1, passport: stamps, passLevel: 12 }
    let view = renderDrawer(member())
    await waitFor(() => expect(within(stat()).getByText('Nível 12')).toBeTruthy())
    expect(within(stat()).getByText('Passaporte')).toBeTruthy()
    expect(screen.queryByText('14/36')).toBeNull()
    view.unmount()

    // The miles answered without the stamps: the level does not wait for them.
    mocks.snapshot = { ...EMPTY_SNAPSHOT, profile: profile({ isMember: true }), passLevel: 30 }
    view = renderDrawer(member())
    await waitFor(() => expect(within(stat()).getByText('Nível 30')).toBeTruthy())
    view.unmount()

    setLang('en')
    mocks.snapshot = { ...EMPTY_SNAPSHOT, profile: profile({ isMember: true }), passport: stamps, passLevel: 12 }
    view = renderDrawer(member())
    await waitFor(() => expect(within(stat()).getByText('Level 12')).toBeTruthy())
    view.unmount()
    setLang('es')
    view = renderDrawer(member())
    await waitFor(() => expect(within(stat()).getByText('Nivel 12')).toBeTruthy())
    view.unmount()
    setLang('pt')

    // A season of the stamps, a failed read of the miles, or a snapshot from before them.
    mocks.snapshot = { ...EMPTY_SNAPSHOT, profile: profile({ isMember: true }), passport: stamps, passLevel: null }
    view = renderDrawer(member())
    await waitFor(() => expect(within(stat()).getByText('14/36')).toBeTruthy())
    expect(screen.queryByText(/Nível/)).toBeNull()
    view.unmount()

    mocks.snapshot = { profile: profile({ isMember: true }), series: null, titles: null, passport: stamps } as AccountPlayerSnapshot
    renderDrawer(member())
    await waitFor(() => expect(within(stat()).getByText('14/36')).toBeTruthy())
  })

  it('keeps the member frame for a member without a stored frame, and a still medal frame for a free player', async () => {
    mocks.snapshot = { ...EMPTY_SNAPSHOT, profile: profile({ isMember: true }), series: { series: 'D', position: null, size: null, zone: null, movement: null, previousSeries: null, seasonNumber: 4, totalPoints: 0, pointsToPromotion: null }, titles: 0, passport: { stamps: 0, total: 36 } }
    const view = renderDrawer(member())
    await waitFor(() => expect(hasSeatFrame('member', { isMember: true })).toBe(true))
    expect(frameOf().classList.contains('is-member-frame')).toBe(true)
    expect(screen.getByText('★ MEMBRO')).toBeTruthy()
    expect(within(screen.getByLabelText('Temporada atual')).getByText('D')).toBeTruthy()
    view.unmount()

    mocks.snapshot = { ...EMPTY_SNAPSHOT, profile: profile({ equippedFrameKey: 'v3_top_10' }) }
    renderDrawer(authValue())
    await waitFor(() => expect(hasSeatFrame('v3_top_10', { isMember: false })).toBe(true))
    expect(frameOf().classList.contains('is-top-10-frame')).toBe(true)
    expect(frameOf().classList.contains('is-member-tuned')).toBe(false)
    expect(screen.getByText('GRÁTIS')).toBeTruthy()
  })

  it('shows no frame before the read and none for a free player without one', async () => {
    let finish: (value: AccountPlayerSnapshot) => void = () => {}
    mocks.loadSnapshot.mockImplementation(() => new Promise<AccountPlayerSnapshot>((resolve) => { finish = resolve }))
    renderDrawer(authValue(), { onPlayerProfile: () => {} })

    expect(frameOf().classList.contains('has-equipped-frame')).toBe(false)
    expect(within(screen.getByLabelText('Temporada atual')).getAllByText('…')).toHaveLength(3)
    await act(async () => finish({ ...EMPTY_SNAPSHOT, profile: profile() }))
    expect(frameOf().classList.contains('has-equipped-frame')).toBe(false)
    expect(screen.getByRole('button', { name: /Molduras e medalhas.*sem moldura/ })).toBeTruthy()
    // A failed read shows a dash, never a made-up number.
    expect(within(screen.getByLabelText('Temporada atual')).getAllByText('—')).toHaveLength(3)
  })

  it('opens the player page and reads the card again next time', () => {
    const onClose = vi.fn()
    const onPlayerProfile = vi.fn()
    renderDrawer(authValue(), { onClose, onPlayerProfile })

    fireEvent.click(screen.getByRole('button', { name: /Molduras e medalhas/ }))
    expect(mocks.forgetSnapshots).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
    expect(onPlayerProfile).toHaveBeenCalledOnce()
  })
})

describe('account drawer · profile form', () => {
  it('saves only the nick when only the nick changed', async () => {
    const updateDisplayName = vi.fn(async () => ({ ok: true, nextDisplayNameChangeAt: null }))
    const setFavoriteClub = vi.fn(async () => ({ ok: true }))
    renderDrawer(authValue({ updateDisplayName, setFavoriteClub }))

    expect(saveButton().disabled).toBe(true)
    fireEvent.change(screen.getByRole('textbox', { name: 'Nick' }), { target: { value: 'Craque 10' } })
    fireEvent.click(saveButton())

    await screen.findByText('Nick atualizado.')
    expect(updateDisplayName).toHaveBeenCalledWith('Craque 10')
    expect(setFavoriteClub).not.toHaveBeenCalled()
  })

  it('saves only the club when only the club changed', async () => {
    const updateDisplayName = vi.fn(async () => ({ ok: true, nextDisplayNameChangeAt: null }))
    const setFavoriteClub = vi.fn(async () => ({ ok: true }))
    renderDrawer(authValue({ updateDisplayName, setFavoriteClub }))

    // The club field is the club picker of src/data/clubs.ts, not free text.
    const club = screen.getByRole('combobox', { name: 'Time do coração' })
    fireEvent.change(club, { target: { value: 'Palmei' } })
    expect(saveButton().disabled).toBe(true)
    fireEvent.click(screen.getByRole('option', { name: /Palmeiras/ }))
    fireEvent.click(saveButton())

    await screen.findByText('Time salvo: Palmeiras.')
    expect(setFavoriteClub).toHaveBeenCalledWith('palmeiras')
    expect(updateDisplayName).not.toHaveBeenCalled()
  })

  it('saves both fields with one click and reports each result', async () => {
    const updateDisplayName = vi.fn(async () => ({ ok: false, error: 'display-name-taken' }))
    const setFavoriteClub = vi.fn(async () => ({ ok: true }))
    renderDrawer(authValue({ updateDisplayName, setFavoriteClub }))

    fireEvent.change(screen.getByRole('textbox', { name: 'Nick' }), { target: { value: 'Craque 10' } })
    fireEvent.change(screen.getByRole('combobox', { name: 'Time do coração' }), { target: { value: 'Palmei' } })
    fireEvent.click(screen.getByRole('option', { name: /Palmeiras/ }))
    fireEvent.click(saveButton())

    await screen.findByText('Esse nick já está em uso. Time salvo: Palmeiras.')
    expect(updateDisplayName).toHaveBeenCalledOnce()
    expect(setFavoriteClub).toHaveBeenCalledOnce()
  })

  it('shows "Escolha outro nome" when the server refuses the nick', async () => {
    // A name this build lets through and the server refuses (a newer word list on the server).
    const updateDisplayName = vi.fn(async () => ({ ok: false, error: 'name-not-allowed' }))
    renderDrawer(authValue({ updateDisplayName }))

    fireEvent.change(screen.getByRole('textbox', { name: 'Nick' }), { target: { value: 'Craque 10' } })
    fireEvent.click(saveButton())

    await screen.findByText('Escolha outro nome.')
    expect(updateDisplayName).toHaveBeenCalledWith('Craque 10')
  })

  it('keeps Salvar off for a nick with a swear in any spelling, and lets a club or city name through', () => {
    renderDrawer(authValue())
    const nick = screen.getByRole('textbox', { name: 'Nick' })
    for (const value of ['Porra Louca', 'p.o.r.r.a', 'P0RR4', 'Pooorra', 'porra10', 'Cu FC']) {
      fireEvent.change(nick, { target: { value } })
      expect(screen.getByText('Escolha um nick sem ofensas ou termos pesados.'), value).toBeTruthy()
      expect(nick.getAttribute('aria-invalid'), value).toBe('true')
      expect(saveButton().disabled, value).toBe(true)
    }
    for (const value of ['Cuiaba 1907', 'Curitiba', 'Scunthorpe', 'Ponta Pora']) {
      fireEvent.change(nick, { target: { value } })
      expect(screen.queryByText('Escolha um nick sem ofensas ou termos pesados.'), value).toBeNull()
      expect(saveButton().disabled, value).toBe(false)
    }
  })

  it('does not judge the nick the account already has', () => {
    renderDrawer(authValue({ displayName: 'Porra Louca' }))
    expect(screen.queryByText('Escolha um nick sem ofensas ou termos pesados.')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Nick' }).getAttribute('aria-invalid')).toBeNull()
  })

  it('keeps Salvar off for an offensive nick and for a nick in the free cooldown', () => {
    const changedAt = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
    const view = renderDrawer(authValue({ displayNameChangedAt: changedAt }))
    // The real rule of supabase/functions/profile-name: a free account changes once in 30 days.
    expect(screen.getByText('Grátis: 1 troca de nick a cada 30 dias. Próxima troca em 27 dias.')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Nick' }), { target: { value: 'Craque 10' } })
    expect(saveButton().disabled).toBe(true)
    view.unmount()

    renderDrawer(authValue())
    expect(screen.getByText('Grátis: 1 troca de nick a cada 30 dias. Você pode trocar agora.')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Nick' }), { target: { value: 'e5tupr4dor' } })
    expect(screen.getByText('Escolha um nick sem ofensas ou termos pesados.')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Nick' }).getAttribute('aria-invalid')).toBe('true')
    expect(saveButton().disabled).toBe(true)
  })

  it('tells a member that the nick changes at any time', () => {
    renderDrawer(member({ displayNameChangedAt: new Date().toISOString() }))
    expect(screen.getByText('Membro muda de nick à vontade.')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Nick' }), { target: { value: 'Craque 10' } })
    expect(saveButton().disabled).toBe(false)
  })
})

describe('account drawer · membership', () => {
  it('lists the perks of memberPerks(), and the Patrono extras for a Patrono', () => {
    const view = renderDrawer(member({ renewsAt: '2031-10-27T12:00:00Z' }))
    const perks = () => within(screen.getByRole('list', { name: 'Vantagens da sua conta' })).getAllByRole('listitem').map((item) => item.textContent)
    expect(perks()).toEqual(memberPerks().map((perk) => perk.text))
    // The private league is a Patrono benefit: a member's list does not name it.
    expect(perks().join(' ')).not.toMatch(/Ligas?/)
    expect(screen.getByText('Valeu por apoiar o 38-0.')).toBeTruthy()
    view.unmount()

    renderDrawer(patron({ renewsAt: '2031-10-27T12:00:00Z', subscriptionActive: true }))
    expect(perks()).toEqual([
      ...memberPerks().map((perk) => perk.text),
      ...patronPerks().filter((perk) => perk.id !== 'all-member').map((perk) => perk.text),
    ])
    // The Patrono's own list opens with what the tier lets a player wear.
    expect(perks().slice(memberPerks().length, memberPerks().length + 4)).toEqual([
      'Escudo e cores do seu clube na sala, no placar e no perfil',
      'Uniforme do clube: modelo da camisa e cores à sua escolha',
      'Estádio próprio: nome e gramado na transmissão quando você é o mandante',
      'Entrada na sala, 8 à escolha: apito, sinalizador, bandeirão, fogos, papel picado, mosaico, bateria ou refletores',
    ])
    expect(perks()).toContain('Liga privada de 100 vagas: você cria, os amigos entram grátis')
    // The career statistics screen follows the private league.
    const league = perks().indexOf('Liga privada de 100 vagas: você cria, os amigos entram grátis')
    expect(perks()[league + 1]).toBe('Estatísticas de carreira: aproveitamento por competição, melhores drafts, títulos e confrontos')
    // Then the archive of past Daily Challenges, the rematch with a friend and the free draft.
    expect(perks()[league + 2]).toBe('Arquivo de Desafios: jogue qualquer Desafio do Dia antigo, sem ranking')
    expect(perks()[league + 3]).toBe('Revanche com um amigo: desafie um amigo no draft do seu Desafio do Dia, com o resultado só entre vocês')
    expect(perks()[league + 4]).toBe('Draft livre (treino): monte qualquer time, sem sorteio, e simule')
    expect(perks()).toContain('Proteção da sequência: 1 dia por semana sem perder a sequência do Desafio do Dia')
  })

  it('states the real plan and sends Gerenciar to the subscription page', () => {
    const onManageSubscription = vi.fn()
    renderDrawer(member({ renewsAt: '2031-10-27T12:00:00Z' }), { onManageSubscription })

    const plan = screen.getByRole('region', { name: 'Membro' })
    expect(plan.querySelector('.account-plan-state')?.textContent).toBe('Cartão · renova em 27 out 2031')
    fireEvent.click(within(plan).getByRole('button', { name: 'Gerenciar assinatura' }))
    expect(onManageSubscription).toHaveBeenCalledOnce()
    expect(mocks.manageSubscription).not.toHaveBeenCalled()
  })

  it('opens the member offer from the free block with the real prices', () => {
    const onSeeBenefits = vi.fn()
    renderDrawer(authValue(), { onSeeBenefits })

    const offer = screen.getByRole('region', { name: 'Zero anúncios, sala privada e 2× Desafio.' })
    // One price, the plan the picker opens on (PIX Automático). The picker lists the other plans.
    expect(offer.querySelector('.account-offer-line')).toBeNull()
    expect(offer.textContent ?? '').not.toMatch(/R\$90|R\$12/)
    fireEvent.click(within(offer).getByRole('button', { name: 'Assinar · R$10/mês' }))
    expect(onSeeBenefits).toHaveBeenCalledWith('account_modal', undefined)
    expect(mocks.trackEvent).toHaveBeenCalledWith('membership_cta_clicked', { surface: 'account_modal', action: 'see_benefits' })
    expect(mocks.startCheckout).not.toHaveBeenCalled()
  })

  // Owner's decision of 18/11: the Member to Patrono upgrade ended. The drawer sells no Patrono and
  // prints no Patrono price (it used to open the one-off PIX at R$36): its block leads to the Patrono
  // card of the plans page, the one place that sells the tier.
  it('leads a member to the Patrono card of the plans page: no price, no checkout, one event', () => {
    const onSeeBenefits = vi.fn()
    const inTwentyDays = new Date(Date.now() + 20 * 24 * 3_600_000).toISOString()
    renderDrawer(member({ provider: 'woovi', paidUntil: inTwentyDays }), { onSeeBenefits })

    const block = document.querySelector('.account-plan-patron') as HTMLElement
    expect(block.querySelector('strong')?.textContent).toBe('Patrono')
    // One line of what the tier adds. Nothing about the member days: what becomes of them depends on
    // the rail picked on the plans page.
    expect([...block.querySelectorAll('small')].map((line) => line.textContent))
      .toEqual(['Escudo e estádio do seu clube, entrada na sala, molduras animadas e o selo PATRONO.'])
    expect(block.textContent ?? '').not.toMatch(/R\$|\d/)
    expect(screen.queryByRole('button', { name: /Subir para Patrono/ })).toBeNull()

    fireEvent.click(within(block).getByRole('button', { name: 'Ver o Patrono →' }))
    // A `patron_` surface makes the plans page land on its Patrono section.
    expect(onSeeBenefits).toHaveBeenCalledTimes(1)
    expect(onSeeBenefits).toHaveBeenCalledWith('patron_account_drawer')
    expect(mocks.trackEvent.mock.calls.filter(([name]) => name === 'membership_cta_clicked'))
      .toEqual([['membership_cta_clicked', { surface: 'patron_account_drawer', action: 'see_patron' }]])
    expect(mocks.startCheckout).not.toHaveBeenCalled()
    expect(document.querySelector('.woovi-pix')).toBeNull()
  })

  it.each([
    ['pt', 'Patrono', 'Escudo e estádio do seu clube, entrada na sala, molduras animadas e o selo PATRONO.', 'Membro vitalício paga menos no Patrono.', 'Ver o Patrono →'],
    ['en', 'Patron', 'Your club crest and stadium, a room entrance, animated frames and the PATRON badge.', 'A lifetime member pays less for Patron.', 'See Patron →'],
    ['es', 'Patrono', 'Escudo y estadio de tu club, entrada a la sala, marcos animados y el sello PATRONO.', 'Un miembro vitalicio paga menos por el Patrono.', 'Ver el Patrono →'],
  ] as const)('words the Patrono block of a lifetime member, who still pays less, in every language (%s)', (lang, title, line, lifetimeNote, button) => {
    setLang(lang)
    renderDrawer(member({ provider: 'woovi', lifetimeMember: true, paidUntil: '2999-12-31T00:00:00Z' }), { onSeeBenefits: () => {} })

    const block = document.querySelector('.account-plan-patron') as HTMLElement
    expect(block.textContent).toBe(`${title}${line}${lifetimeNote}${button}`)
  })

  it('shows a Patrono no Patrono block, and no button without a way to the plans page', () => {
    const view = renderDrawer(patron({ provider: 'woovi', paidUntil: '2031-10-27T12:00:00Z' }), { onSeeBenefits: () => {} })
    expect(document.querySelector('.account-plan-patron')).toBeNull()
    view.unmount()

    renderDrawer(member({ provider: 'woovi', paidUntil: '2031-10-27T12:00:00Z' }))
    expect(document.querySelector('.account-plan-patron')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /Patrono/ })).toBeNull()
  })

  it('keeps the gift, the Patrono upgrade and every PIX line out of the native app', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    const onSeeBenefits = vi.fn()
    const view = renderDrawer(authValue(), { onSeeBenefits })

    const subscribe = screen.getByRole('button', { name: /Assinar pelo app/ }) as HTMLButtonElement
    expect(subscribe.disabled).toBe(true)
    await waitFor(() => expect(subscribe.disabled).toBe(false))
    expect(subscribe.textContent).toBe('Assinar pelo app · R$ 9,90/mês')
    expect(screen.getByText('ou R$ 89,90/ano')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Presentear/ })).toBeNull()
    expect(document.body.textContent ?? '').not.toMatch(/pix|stripe|asaas|abacate/i)
    // The Discord card offers the member role instead of an outside link.
    fireEvent.click(screen.getByRole('button', { name: /Discord.*Cargo exclusivo de membro/ }))
    expect(onSeeBenefits).toHaveBeenCalledWith('account_modal_discord')
    const external = [...document.body.querySelectorAll('a[href]')]
      .map((node) => node.getAttribute('href') ?? '')
      .filter((href) => /^https?:|^mailto:/i.test(href))
    expect(external).toEqual([EULA, 'https://38zero.com.br/privacidade'])
    view.unmount()

    renderDrawer(member({ provider: 'apple', subscriptionActive: true, renewsAt: '2031-10-27T12:00:00Z', paidUntil: '2031-10-27T12:00:00Z' }))
    expect(document.querySelector('.account-plan-state')?.textContent).toBe('App Store · renova em 27 out 2031')
    expect(screen.queryByRole('button', { name: /Patrono/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Restaurar compras' })).toBeTruthy()
    expect(screen.getByText('Cancele a assinatura da loja antes de apagar a conta se quiser parar próximas cobranças.')).toBeTruthy()
    expect(document.body.textContent ?? '').not.toMatch(/pix/i)
  })

  it('signs out and deletes the account from the footer', async () => {
    const signOut = vi.fn(async () => {})
    const deleteAccount = vi.fn(async () => ({ ok: true }))
    const onClose = vi.fn()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    renderDrawer(authValue({ signOut, deleteAccount }), { onClose })

    const footer = drawer().querySelector('.overlay-sheet-footer') as HTMLElement
    fireEvent.click(within(footer).getByRole('button', { name: 'Sair' }))
    await waitFor(() => expect(signOut).toHaveBeenCalledOnce())
    fireEvent.click(within(footer).getByRole('button', { name: 'Apagar conta' }))
    await waitFor(() => expect(deleteAccount).toHaveBeenCalledOnce())
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Apagar sua conta e sala de troféus do 38-0?'))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
  })

  it('shows the Discord return status', () => {
    renderDrawer(member(), { discordReturn: { status: 'linked' } })
    expect(screen.getByRole('status').textContent).toBe('Discord conectado. Se você já entrou no servidor, o cargo de membro aparece em instantes.')
  })
})

// Inside the apps the plan card named a website plan by its method ("PIX Automático · renova em…",
// "Cartão · …"), and the apps sell through their store only (App Store 3.1.1, Google Play billing).
// It now says only where the plan was made, like Minha assinatura, behind the same gate: a native
// build or a store provider. The dates, the store plans and the website stay as they were.
describe('account drawer · the career statistics row', () => {
  const row = () => screen.getByRole('button', { name: /^Estatísticas de carreira/ })

  it('opens the career statistics of a Patrono, without a lock', () => {
    const onCareerStats = vi.fn()
    const onClose = vi.fn()
    renderDrawer(patron(), { onCareerStats, onClose })
    expect(row().classList.contains('is-locked')).toBe(false)
    expect(row().querySelector('.member-badge')).toBeNull()
    expect(row().textContent).toContain('Aproveitamento, melhores drafts, títulos e confrontos')
    fireEvent.click(row())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onCareerStats).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['member', member()],
    ['free account', authValue()],
  ] as const)('shows the row locked, with the PATRONO badge, to a %s, and still opens the screen', (_, auth) => {
    const onCareerStats = vi.fn()
    renderDrawer(auth, { onCareerStats })
    expect(row().classList.contains('is-locked')).toBe(true)
    expect(row().querySelector('.member-badge.is-patron')?.textContent).toBe('PATRONO')
    expect(row().textContent).toContain('Exclusivo do Patrono')
    fireEvent.click(row())
    expect(onCareerStats).toHaveBeenCalledTimes(1)
  })

  it('has no row without a screen to open, nor for a visitor who is signed out', () => {
    const view = renderDrawer(patron())
    expect(screen.queryByRole('button', { name: /^Estatísticas de carreira/ })).toBeNull()
    view.unmount()
    renderDrawer(authValue({ isRegistered: false, userId: null, email: null }), { onCareerStats: vi.fn() })
    expect(screen.queryByRole('button', { name: /^Estatísticas de carreira/ })).toBeNull()
  })
})

describe('account drawer · Patrono monthly gift', () => {
  const block = () => screen.getByRole('region', { name: 'Presente do mês' })
  const recipient = () => within(block()).getByRole('textbox', { name: 'Link ou apelido do amigo' }) as HTMLInputElement
  const note = () => within(block()).getByRole('textbox', { name: /Recado/ }) as HTMLTextAreaElement
  const giftButton = () => within(block()).getByRole('button', { name: /Presente|Presentear|Enviando/ }) as HTMLButtonElement

  it('gives a friend a month of Membro for free: no checkout opens', async () => {
    mocks.giftSend.mockResolvedValue({ ok: true, recipientName: 'Amigo', sentAt: '2031-11-20T15:00:00Z', nextAt: '2031-12-01T15:00:00Z' })
    renderDrawer(patron({ renewsAt: '2031-10-27T12:00:00Z', subscriptionActive: true }))

    await waitFor(() => expect(mocks.giftStatus).toHaveBeenCalledOnce())
    expect(within(block()).getByText(/Todo mês você dá 1 mês de Membro pra um amigo que ainda não é membro/)).toBeTruthy()
    // The block sits under the Patrono's perk list, in the plan card.
    const plan = screen.getByRole('region', { name: 'Patrono' })
    expect(plan.contains(block())).toBe(true)
    fireEvent.change(recipient(), { target: { value: 'https://38zero.com.br/u/Craque-10?x=1' } })
    fireEvent.change(note(), { target: { value: '  Bom jogo!  ' } })
    fireEvent.click(within(block()).getByRole('button', { name: 'Presentear 1 mês de Membro' }))

    await within(block()).findByText(/Amigo ganhou 1 mês de Membro em 20 nov 2031\./)
    expect(mocks.giftSend).toHaveBeenCalledWith('craque-10', 'Bom jogo!')
    expect(within(block()).getByText('O próximo presente abre em 1 dez 2031.')).toBeTruthy()
    expect((within(block()).getByRole('button', { name: 'Presente do mês enviado' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(block()).queryByRole('textbox')).toBeNull()
    expect(mocks.trackEvent).toHaveBeenCalledWith('patron_gift_sent', { surface: 'account_modal', has_message: true })
    expect(mocks.startCheckout).not.toHaveBeenCalled()
    expect(mocks.wooviCreate).not.toHaveBeenCalled()
  })

  it('shows who got this month\'s gift and when the next one opens, with the button off', async () => {
    mocks.giftStatus.mockResolvedValue({
      patron: true, available: false, usedThisMonth: true, nextAt: '2031-12-01T15:00:00Z',
      lastGift: { recipientName: 'Amiga', sentAt: '2031-11-03T15:00:00Z' },
    })
    renderDrawer(patron())

    await within(block()).findByText(/Amiga ganhou 1 mês de Membro em 3 nov 2031\./)
    expect(within(block()).getByText('O próximo presente abre em 1 dez 2031.')).toBeTruthy()
    expect(giftButton().disabled).toBe(true)
    expect(within(block()).queryByRole('textbox')).toBeNull()
  })

  it('names the refusal the server gives, and checks the field before asking', async () => {
    mocks.giftSend.mockResolvedValue({ ok: false, error: 'patron-gift-recipient-member' })
    renderDrawer(patron())
    await waitFor(() => expect(mocks.giftStatus).toHaveBeenCalled())

    // Nothing readable in the field: no request at all.
    fireEvent.change(recipient(), { target: { value: 'two words' } })
    fireEvent.click(giftButton())
    expect((await within(block()).findByRole('alert')).textContent).toBe('Cola o link do perfil do teu amigo (38zero.com.br/u/…) ou o apelido público dele.')
    expect(mocks.giftSend).not.toHaveBeenCalled()

    fireEvent.change(recipient(), { target: { value: '@gift-member' } })
    fireEvent.click(giftButton())
    await waitFor(() => expect(within(block()).getByRole('alert').textContent).toBe('Esse amigo já é membro. O presente vai pra quem ainda não é.'))
    expect(mocks.giftSend).toHaveBeenCalledWith('gift-member', undefined)
    expect(giftButton().disabled).toBe(false)
    expect(mocks.trackEvent).not.toHaveBeenCalledWith('patron_gift_sent', expect.anything())
  })

  it('reads the status again when another device used the month', async () => {
    mocks.giftSend.mockResolvedValue({ ok: false, error: 'patron-gift-already-used' })
    renderDrawer(patron())
    await waitFor(() => expect(mocks.giftStatus).toHaveBeenCalledOnce())
    mocks.giftStatus.mockResolvedValue({
      patron: true, available: false, usedThisMonth: true, nextAt: '2031-12-01T15:00:00Z',
      lastGift: { recipientName: 'Amiga', sentAt: '2031-11-03T15:00:00Z' },
    })
    fireEvent.change(recipient(), { target: { value: 'gift-friend' } })
    fireEvent.click(giftButton())
    await within(block()).findByText(/Amiga ganhou 1 mês de Membro/)
    expect(mocks.giftStatus).toHaveBeenCalledTimes(2)
  })

  // Two devices with the drawer open: the second one sends after the first. The block turns to who
  // got the gift, and the person who typed a friend still reads that this attempt did not go.
  it.each([
    ['pt', 'Presente do mês', 'Link ou apelido do amigo', /Presentear/, 'O presente deste mês já foi dado.', /Amiga ganhou 1 mês de Membro em 3 nov 2031\./],
    ['en', 'Gift of the month', 'Friend’s link or nickname', /^Gift 1 month/, 'This month’s gift was already given.', /Amiga got 1 month of Member on Nov 3, 2031\./],
    ['es', 'Regalo del mes', 'Enlace o apodo del amigo', /Regalar/, 'El regalo de este mes ya se dio.', /Amiga recibió 1 mes de Miembro el 3 nov 2031\./],
  ] as const)('keeps "this month\'s gift was already given" above the block the status turned to (%s)', async (lang, title, field, send, refusal, done) => {
    setLang(lang)
    mocks.giftSend.mockResolvedValue({ ok: false, error: 'patron-gift-already-used' })
    renderDrawer(patron())
    await waitFor(() => expect(mocks.giftStatus).toHaveBeenCalledOnce())
    const gift = () => screen.getByRole('region', { name: title })
    expect(within(gift()).queryByRole('alert')).toBeNull()
    mocks.giftStatus.mockResolvedValue({
      patron: true, available: false, usedThisMonth: true, nextAt: '2031-12-01T15:00:00Z',
      lastGift: { recipientName: 'Amiga', sentAt: '2031-11-03T15:00:00Z' },
    })
    fireEvent.change(within(gift()).getByRole('textbox', { name: field }), { target: { value: 'gift-friend' } })
    fireEvent.click(within(gift()).getByRole('button', { name: send }))

    const doneLine = await within(gift()).findByText(done)
    // The form is gone and the button is off, and the refusal is still on screen, before the line
    // that says who got the gift.
    expect(within(gift()).queryByRole('textbox')).toBeNull()
    const alert = within(gift()).getByRole('alert')
    expect(alert.textContent).toBe(refusal)
    expect(alert.compareDocumentPosition(doneLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(mocks.trackEvent).not.toHaveBeenCalledWith('patron_gift_sent', expect.anything())
  })

  it('shows no refusal above a gift this device sent, or one the status already had', async () => {
    mocks.giftSend.mockResolvedValue({ ok: true, recipientName: 'Amigo', sentAt: '2031-11-20T15:00:00Z', nextAt: '2031-12-01T15:00:00Z' })
    const view = renderDrawer(patron())
    await waitFor(() => expect(mocks.giftStatus).toHaveBeenCalledOnce())
    // A refusal on screen (a field nobody can read) leaves with the gift that went through.
    fireEvent.change(recipient(), { target: { value: 'two words' } })
    fireEvent.click(giftButton())
    await within(block()).findByRole('alert')
    fireEvent.change(recipient(), { target: { value: 'gift-friend' } })
    fireEvent.click(giftButton())
    await within(block()).findByText(/Amigo ganhou 1 mês de Membro/)
    expect(within(block()).queryByRole('alert')).toBeNull()
    view.unmount()

    mocks.giftStatus.mockResolvedValue({
      patron: true, available: false, usedThisMonth: true, nextAt: '2031-12-01T15:00:00Z',
      lastGift: { recipientName: 'Amiga', sentAt: '2031-11-03T15:00:00Z' },
    })
    renderDrawer(patron())
    await within(block()).findByText(/Amiga ganhou 1 mês de Membro/)
    expect(within(block()).queryByRole('alert')).toBeNull()
  })

  it('forgets the refusal when the drawer is opened again', async () => {
    mocks.giftSend.mockResolvedValue({ ok: false, error: 'patron-gift-already-used' })
    const view = renderDrawer(patron())
    await waitFor(() => expect(mocks.giftStatus).toHaveBeenCalledOnce())
    mocks.giftStatus.mockResolvedValue({
      patron: true, available: false, usedThisMonth: true, nextAt: '2031-12-01T15:00:00Z',
      lastGift: { recipientName: 'Amiga', sentAt: '2031-11-03T15:00:00Z' },
    })
    fireEvent.change(recipient(), { target: { value: 'gift-friend' } })
    fireEvent.click(giftButton())
    await within(block()).findByRole('alert')
    await within(block()).findByText(/Amiga ganhou 1 mês de Membro/)
    view.unmount()

    renderDrawer(patron())
    await within(block()).findByText(/Amiga ganhou 1 mês de Membro/)
    expect(within(block()).queryByRole('alert')).toBeNull()
  })

  it('shows nothing new to a member, a free player, or an account the server no longer reads as Patrono', async () => {
    const view = renderDrawer(member({ renewsAt: '2031-10-27T12:00:00Z' }))
    expect(screen.queryByRole('region', { name: 'Presente do mês' })).toBeNull()
    view.unmount()
    const free = renderDrawer(authValue())
    expect(screen.queryByRole('region', { name: 'Presente do mês' })).toBeNull()
    free.unmount()
    expect(mocks.giftStatus).not.toHaveBeenCalled()

    mocks.giftStatus.mockResolvedValue({ patron: false, available: false, usedThisMonth: false, nextAt: null, lastGift: null })
    renderDrawer(patron())
    await waitFor(() => expect(mocks.giftStatus).toHaveBeenCalledOnce())
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Presente do mês' })).toBeNull())
  })

  it('keeps the gift out of the store apps, like every other gift: no block, no perk line, no request', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    renderDrawer(patron({ provider: 'apple' }))
    const plan = screen.getByRole('region', { name: 'Patrono' })
    expect(within(plan).getByText('Selo PATRONO ao lado do seu nick')).toBeTruthy()
    await act(async () => { await new Promise((done) => setTimeout(done, 0)) })
    expect(screen.queryByRole('region', { name: 'Presente do mês' })).toBeNull()
    expect(drawer().textContent ?? '').not.toMatch(/presente|presentear/i)
    expect(mocks.giftStatus).not.toHaveBeenCalled()
  })
})

describe('account drawer · the apps name a website plan by where it was made', () => {
  const renewsAt = '2031-10-27T12:00:00Z'
  const patronUntil = '2031-09-27T12:00:00Z'
  // A card Patrono clock: the period Stripe charged plus 3 grace days.
  const stripePatronUntil = '2031-10-30T12:00:00Z'
  // Every website plan the profile reports: the account, then its state on the website and inside
  // the apps.
  const websitePlans = [
    ['PIX Automático', { provider: 'woovi', subscriptionActive: true, renewsAt, paidUntil: renewsAt },
      'PIX Automático · renova em 27 out 2031', 'Assinatura feita fora do app · renova em 27 out 2031'],
    ['canceled PIX Automático', { provider: 'woovi', subscriptionCanceled: true, paidUntil: renewsAt },
      'PIX Automático · Cancelada — membro até 27 out 2031', 'Assinatura feita fora do app · Cancelada — membro até 27 out 2031'],
    ['one-off PIX', { provider: 'woovi', paidUntil: renewsAt },
      'PIX avulso · válido até 27 out 2031', 'Pagamento feito fora do app · válido até 27 out 2031'],
    ['one-off PIX Patrono', { provider: 'woovi', patron: true, patronUntil, paidUntil: renewsAt },
      'PIX avulso · até 27 set 2031', 'Pagamento feito fora do app · até 27 set 2031'],
    ['Stripe card', { provider: 'stripe', renewsAt },
      'Cartão · renova em 27 out 2031', 'Assinatura feita fora do app · renova em 27 out 2031'],
    // stripe_canceled (0186): set to end with the period, in the portal or inside the apps.
    ['canceled Stripe card', { provider: 'stripe', subscriptionCanceled: true, renewsAt },
      'Cartão · Cancelada — membro até 27 out 2031', 'Assinatura feita fora do app · Cancelada — membro até 27 out 2031'],
    // It ends with the period Stripe charged, like Minha assinatura, not with the grace days of its clock.
    ['canceled Stripe Patrono', { provider: 'stripe', patron: true, subscriptionCanceled: true, renewsAt, patronUntil: stripePatronUntil },
      'Cartão · até 27 out 2031', 'Assinatura feita fora do app · até 27 out 2031'],
    ['Asaas card', { provider: 'asaas', subscriptionActive: true, renewsAt, paidUntil: renewsAt },
      'Cartão · renova em 27 out 2031', 'Assinatura feita fora do app · renova em 27 out 2031'],
  ] as const
  // One account per rail kind: a renewing PIX, a card and a one-off PIX.
  const pixRecurring = { provider: 'woovi', subscriptionActive: true, renewsAt, paidUntil: renewsAt } as const
  const card = { provider: 'stripe', renewsAt } as const
  const pixOnce = { provider: 'woovi', paidUntil: renewsAt } as const
  const planState = () => document.querySelector('.account-plan-state')?.textContent ?? null
  const planDetail = () => document.querySelector('.account-plan-detail')?.textContent ?? null

  it.each(websitePlans)('still names the %s plan by its method on the website', (_plan, account, website) => {
    renderDrawer(member(account))
    expect(planState()).toBe(website)
  })

  it.each([
    ['pt', 'PIX Automático · renova em 27 out 2031', 'Cartão · renova em 27 out 2031', 'PIX avulso · válido até 27 out 2031'],
    ['en', 'Automatic PIX · renews Oct 27, 2031', 'Card · renews Oct 27, 2031', 'One-time PIX · valid until Oct 27, 2031'],
    ['es', 'PIX Automático · se renueva el 27 oct 2031', 'Tarjeta · se renueva el 27 oct 2031', 'PIX por única vez · válido hasta 27 oct 2031'],
  ] as const)('still words the website labels as before in %s', (lang, recurringState, cardState, onceState) => {
    setLang(lang)
    for (const [account, state] of [[pixRecurring, recurringState], [card, cardState], [pixOnce, onceState]] as const) {
      const view = renderDrawer(member(account))
      expect(planState()).toBe(state)
      view.unmount()
    }
  })

  describe.each(['ios', 'android'] as const)('%s app', (platform) => {
    beforeEach(() => {
      mocks.native = true
      mocks.nativeExperience = true
      mocks.store = platform === 'ios' ? 'apple' : 'google'
    })

    it.each(websitePlans)('names the %s plan by where it was made and keeps its date', (_plan, account, _website, app) => {
      renderDrawer(member(account))
      expect(planState()).toBe(app)
      // Nothing in the drawer names PIX, a card or a website provider.
      expect(drawer().textContent).not.toMatch(/pix|cartão|stripe|asaas|woovi|abacate/i)
    })

    it('keeps the member days that stay after a one-off Patrono period', () => {
      renderDrawer(member({ provider: 'woovi', patron: true, patronUntil, paidUntil: renewsAt }))
      expect(planState()).toBe('Pagamento feito fora do app · até 27 set 2031')
      expect(planDetail()).toBe('Depois, Membro até 27 out 2031.')
    })

    // Word for word as the lead approved them, the same words as Minha assinatura.
    it.each([
      ['pt', 'Assinatura feita fora do app · renova em 27 out 2031', 'Pagamento feito fora do app · válido até 27 out 2031'],
      ['en', 'Subscription made outside the app · renews Oct 27, 2031', 'Payment made outside the app · valid until Oct 27, 2031'],
      ['es', 'Suscripción hecha fuera de la app · se renueva el 27 oct 2031', 'Pago hecho fuera de la app · válido hasta 27 oct 2031'],
    ] as const)('words both labels in %s', (lang, subscription, payment) => {
      setLang(lang)
      for (const [account, state] of [[pixRecurring, subscription], [card, subscription], [pixOnce, payment]] as const) {
        const view = renderDrawer(member(account))
        expect(planState()).toBe(state)
        expect(drawer().textContent).not.toMatch(/pix|cartão|card|tarjeta/i)
        view.unmount()
      }
    })

    it.each([
      ['an App Store plan', { provider: 'apple', subscriptionActive: true, renewsAt, paidUntil: renewsAt }, 'App Store · renova em 27 out 2031'],
      ['a Google Play plan', { provider: 'google', subscriptionActive: true, renewsAt, paidUntil: renewsAt }, 'Google Play · renova em 27 out 2031'],
      ['a canceled Asaas card', { provider: 'asaas', paidUntil: renewsAt }, 'Cancelada — membro até 27 out 2031'],
      ['an AbacatePay payment', { provider: 'abacatepay', paidUntil: renewsAt }, 'Cancelada — membro até 27 out 2031'],
      ['a lifetime membership', { provider: 'woovi', lifetimeMember: true }, 'Pra sempre, sem renovação'],
      ['a lifetime Patrono', { provider: 'woovi', patron: true, lifetimePatron: true, patronUntil: '2999-12-31T00:00:00Z' }, 'Obrigado de verdade'],
    ] as const)('keeps %s as it was', (_plan, account, state) => {
      renderDrawer(member(account))
      expect(planState()).toBe(state)
    })
  })

  // The gate of Minha assinatura: either a native build or a store provider hides the method.
  it.each([
    ['a native build without a store', { nativeExperience: true, native: false }],
    ['a store provider', { nativeExperience: false, native: true }],
  ] as const)('names the plan by where it was made in %s', (_build, flags) => {
    mocks.nativeExperience = flags.nativeExperience
    mocks.native = flags.native
    renderDrawer(member(pixRecurring))
    expect(planState()).toBe('Assinatura feita fora do app · renova em 27 out 2031')
  })
})

// Inside the apps the rail label ("Assinatura feita fora do app") is longer than the website's, so the
// state wraps in the card head, and it wrapped inside the date ("RENOVA EM 12 / DEZ" at 390 px). The
// date phrase closes the state in elements that never wrap: the label may take the line above, the
// date phrase stays whole. A canceled plan's phrase comes in two pieces ("Cancelada —", "membro até
// 12 dez"), so the line may break after the dash but never before it. Same elements on the website
// and in both apps.
describe('account drawer · the plan date never splits across lines', () => {
  const stylesheets = ['../src/index.css', '../src/components/AccountModal.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))
  const renewsAt = '2031-10-27T12:00:00Z'
  const patronUntil = '2031-09-27T12:00:00Z'
  const renews = [['renova em 27 out 2031'], ['renews Oct 27, 2031'], ['se renueva el 27 oct 2031']] as const
  const memberUntil = [['Cancelada —', 'membro até 27 out 2031'], ['Canceled —', 'member until Oct 27, 2031'], ['Cancelada —', 'miembro hasta 27 oct 2031']] as const
  // Every plan state that carries a date: the account, then the pieces of its date phrase in pt, en and es.
  const datedPlans = [
    ['a renewing PIX Automático', { provider: 'woovi', subscriptionActive: true, renewsAt, paidUntil: renewsAt }, renews],
    ['a canceled PIX Automático', { provider: 'woovi', subscriptionCanceled: true, paidUntil: renewsAt }, memberUntil],
    ['a one-off PIX', { provider: 'woovi', paidUntil: renewsAt }, [['válido até 27 out 2031'], ['valid until Oct 27, 2031'], ['válido hasta 27 oct 2031']]],
    ['a one-off PIX Patrono', { provider: 'woovi', patron: true, patronUntil, paidUntil: renewsAt }, [['até 27 set 2031'], ['until Sep 27, 2031'], ['hasta 27 sept 2031']]],
    ['a Stripe card', { provider: 'stripe', renewsAt }, renews],
    ['a canceled Stripe card', { provider: 'stripe', subscriptionCanceled: true, renewsAt }, memberUntil],
    // Its card clock (patron_until) runs 3 grace days past renews_at; the plan ends at renews_at.
    ['a canceled Stripe Patrono', { provider: 'stripe', patron: true, subscriptionCanceled: true, renewsAt, patronUntil: '2031-10-30T12:00:00Z' },
      [['até 27 out 2031'], ['until Oct 27, 2031'], ['hasta 27 oct 2031']]],
    ['an Asaas card', { provider: 'asaas', subscriptionActive: true, renewsAt, paidUntil: renewsAt }, renews],
    ['a canceled Asaas card', { provider: 'asaas', paidUntil: renewsAt }, memberUntil],
    ['an App Store plan', { provider: 'apple', subscriptionActive: true, renewsAt, paidUntil: renewsAt }, renews],
  ] as const
  const builds = [
    ['the website', { native: false, nativeExperience: false, store: 'apple' }],
    ['the iOS app', { native: true, nativeExperience: true, store: 'apple' }],
    ['the Android app', { native: true, nativeExperience: true, store: 'google' }],
  ] as const
  const planState = () => document.querySelector('.account-plan-state') as HTMLElement
  const planDates = () => [...planState().querySelectorAll('.account-plan-date')]

  describe.each(builds)('in %s', (_build, flags) => {
    beforeEach(() => {
      Object.assign(mocks, flags)
    })

    it.each([['pt', 0], ['en', 1], ['es', 2]] as const)('closes every dated state with its date phrase in elements of their own, in %s', (lang, index) => {
      setLang(lang)
      for (const [plan, account, phrases] of datedPlans) {
        const view = renderDrawer(member(account))
        expect(planDates().map((piece) => piece.textContent), plan).toEqual(phrases[index])
        // The phrase is the end of the state, so the label before it stays outside.
        expect(planState().lastChild, plan).toBe(planDates().at(-1))
        expect(planState().textContent?.endsWith(phrases[index].join(' ')), plan).toBe(true)
        view.unmount()
      }
    })

    it.each([
      ['a lifetime membership', { provider: 'woovi', lifetimeMember: true }],
      ['a lifetime Patrono', { provider: 'woovi', patron: true, lifetimePatron: true, patronUntil: '2999-12-31T00:00:00Z' }],
    ] as const)('keeps %s, which has no date, as plain text', (_plan, account) => {
      renderDrawer(member(account))
      expect(planState().textContent).not.toBe('')
      expect(planDates()).toEqual([])
    })
  })

  // The drawer's stylesheets, at both sides of its 640 px breakpoint.
  it.each([320, 360, 390, 640, 641, 768, 1440])('never wraps the date phrase at %d px and lets the label before it wrap', (width) => {
    Object.assign(mocks, builds[1][1])
    renderDrawer(member({ provider: 'woovi', subscriptionCanceled: true, paidUntil: renewsAt }))
    const resolver = createCssResolver(stylesheets, { width, hover: width >= 1024 })
    // white-space inherits: the closest rule up the tree decides.
    const whiteSpace = (element: Element | null) => {
      for (let node = element; node; node = node.parentElement) {
        const declared = resolver.winners(node).get('white-space')?.value
        if (declared && declared !== 'inherit') return declared
      }
      return 'normal'
    }
    expect(planState().textContent).toBe('Assinatura feita fora do app · Cancelada — membro até 27 out 2031')
    const [lead, date] = planDates()
    expect(whiteSpace(lead)).toBe('nowrap')
    expect(whiteSpace(date)).toBe('nowrap')
    expect(whiteSpace(planState())).toBe('normal')
    // The one break inside the phrase: the plain space after the dash, in the state itself.
    expect(lead.nextSibling?.textContent).toBe(' ')
    expect(lead.nextSibling?.nextSibling).toBe(date)
  })
})

// A Patrono period that no rail renews just ends: 12 of the 13 Patronos of November 2026 were in that
// state (prizes, apologies, a one-off PIX) and the drawer told them nothing. The rule of who reads
// the notice is `patronNoticeEnd` (tests/plan-expiry.test.ts); these tests are the drawer around it:
// the 7 days of the notice and their count, its text, its button and where it shows.
describe('account drawer · the Patrono period is about to end', () => {
  const NOW = Date.parse('2031-10-20T15:00:00Z')
  const DAY = 24 * 3600_000
  const at = (days: number) => new Date(NOW + days * DAY).toISOString()
  const TEXT = {
    pt: (days: string) => `Teu Patrono vence em ${days}. Renova pra continuar com escudo, estádio, entrada na sala e molduras 💠`,
    en: (days: string) => `Your Patron period ends in ${days}. Renew to keep your crest, stadium, room entrance and frames 💠`,
    es: (days: string) => `Tu Patrono vence en ${days}. Renueva para seguir con escudo, estadio, entrada a la sala y marcos 💠`,
  }
  // A one-off PIX Patrono month: no rail renews it.
  const ending = (days: number, overrides: Partial<AuthValue> = {}) => authValue({
    paid: true, patron: true, provider: 'woovi', patronUntil: at(days), paidUntil: at(days + 20), renewsAt: at(days + 17), ...overrides,
  })
  const notice = () => document.querySelector<HTMLElement>('[data-notice="patron-ending"]')
  const noticeText = () => notice()?.querySelector('p')?.textContent ?? null
  const noticeButton = () => notice()?.querySelector('button') ?? null
  const ctaClicks = () => mocks.trackEvent.mock.calls.filter(([name]) => name === 'membership_cta_clicked')

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('says so from 7 days before the end, with a way to the Patrono card of the plans page', () => {
    renderDrawer(ending(7), { onSeeBenefits: vi.fn() })

    expect(noticeText()).toBe(TEXT.pt('7 dias'))
    expect(notice()?.className).toBe('account-plan-renewal')
    expect(noticeButton()?.className).toBe('account-plan-button')
    expect(noticeButton()?.textContent).toBe('Ver como renovar →')
    // It sits in the plan card, above the perks, and prints no price.
    const plan = screen.getByRole('region', { name: 'Patrono' })
    const perks = within(plan).getByRole('list', { name: 'Vantagens da sua conta' })
    expect(notice()?.parentElement).toBe(plan)
    expect(notice()?.nextElementSibling).toBe(perks)
    expect(notice()?.textContent ?? '').not.toMatch(/R\$|US\$|pix/i)
  })

  it.each([
    ['one day', 1, '1 dia'],
    ['two days', 2, '2 dias'],
  ])('counts %s left', (_case, days, words) => {
    renderDrawer(ending(days))
    expect(noticeText()).toBe(TEXT.pt(words))
  })

  it.each([
    ['eight days before the end', ending(8)],
    ['a millisecond before the window', ending(7, { patronUntil: new Date(NOW + 7 * DAY + 1).toISOString() })],
    ['after the end', ending(-1)],
    ['a lifetime Patrono by its flag', ending(3, { lifetimePatron: true })],
    ['a lifetime Patrono by its clock', ending(3, { patronUntil: '2999-12-31T00:00:00Z', lifetimePatron: true })],
    ['a member who is not a Patrono', ending(3, { patron: false })],
    // The next charge of each rail moves the Patrono clock: telling them "it ends" would be false.
    ['a Stripe card Patrono', ending(5, { provider: 'stripe', renewsAt: at(2), paidUntil: null })],
    ['an Asaas card Patrono', ending(5, { provider: 'asaas', subscriptionActive: true, renewsAt: at(2), paidUntil: at(5) })],
    ['a PIX Automático Patrono', ending(4, { provider: 'woovi', subscriptionActive: true, renewsAt: at(1), paidUntil: at(4) })],
    ['an App Store Patrono', ending(3, { provider: 'apple', subscriptionActive: true, renewsAt: at(3), paidUntil: at(3) })],
    ['a member who upgraded mid-cycle', ending(5, { provider: 'asaas', subscriptionActive: true, renewsAt: at(25), paidUntil: at(5) })],
  ])('says nothing to %s', (_case, auth) => {
    renderDrawer(auth, { onSeeBenefits: vi.fn() })
    expect(screen.getByRole('region', { name: /Patrono|Membro/ })).toBeTruthy()
    expect(notice()).toBeNull()
    expect(document.body.textContent ?? '').not.toMatch(/Teu Patrono vence/)
    expect(screen.queryByRole('button', { name: 'Ver como renovar →' })).toBeNull()
  })

  // A prize or an apology on top of a subscription that bills Member: the card renews the member
  // month, on the 9th of next month here, and nothing renews the Patrono.
  it.each([
    ['an Asaas card member', { provider: 'asaas', subscriptionActive: true, renewsAt: at(20), paidUntil: at(36) }, 'Cartão · renova em 9 nov'],
    ['a PIX Automático member', { provider: 'woovi', subscriptionActive: true, renewsAt: at(20), paidUntil: at(23) }, 'PIX Automático · renova em 9 nov'],
    ['a Stripe member', { provider: 'stripe', renewsAt: at(20), paidUntil: null }, 'Cartão · renova em 9 nov'],
  ] as const)('tells a prize Patrono on top of %s', (_case, rail, state) => {
    renderDrawer(ending(3, rail), { onSeeBenefits: vi.fn() })
    expect(document.querySelector('.account-plan-state')?.textContent).toBe(state)
    expect(noticeText()).toBe(TEXT.pt('3 dias'))
    expect(noticeButton()?.textContent).toBe('Ver como renovar →')
  })

  it('sends one click event with the days left and asks for the plans page at its Patrono section', () => {
    const onSeeBenefits = vi.fn()
    renderDrawer(ending(3), { onSeeBenefits })
    // Nothing is sent for the view: no event of the catalog fits a notice, and the member funnel
    // event (membership_offer_viewed) must not count it.
    expect(mocks.trackEvent.mock.calls.map(([name]) => name)).toEqual(['account_modal_viewed'])
    expect(mocks.trackPosthogEvent).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Ver como renovar →' }))
    expect(ctaClicks()).toEqual([['membership_cta_clicked', { surface: 'patron_ending_notice', action: 'see_patron', days_left: 3 }]])
    expect(onSeeBenefits.mock.calls).toEqual([['patron_ending_notice']])
    expect(mocks.startCheckout).not.toHaveBeenCalled()
    expect(mocks.startNativeCheckout).not.toHaveBeenCalled()
  })

  it('keeps the text and drops the button when the drawer has no way to the plans page', () => {
    renderDrawer(ending(3))
    expect(noticeText()).toBe(TEXT.pt('3 dias'))
    expect(noticeButton()).toBeNull()
  })

  it('offers the button on a website that sells Patrono by card only, and not where no rail sells it', () => {
    mocks.wooviPix = false
    mocks.patronCard = true
    const card = renderDrawer(ending(3), { onSeeBenefits: vi.fn() })
    expect(noticeButton()?.textContent).toBe('Ver como renovar →')
    card.unmount()

    mocks.patronCard = false
    renderDrawer(ending(3), { onSeeBenefits: vi.fn() })
    expect(noticeText()).toBe(TEXT.pt('3 dias'))
    expect(noticeButton()).toBeNull()
  })

  // Google Play sells no Patrono: the plans page of the Android app has no Patrono card to land on.
  it('shows the text without the button in the Android app, and the button in the iOS app', () => {
    mocks.native = true
    mocks.nativeExperience = true
    mocks.store = 'google'
    const onSeeBenefits = vi.fn()
    const android = renderDrawer(ending(3), { onSeeBenefits })
    expect(noticeText()).toBe(TEXT.pt('3 dias'))
    expect(noticeButton()).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ver como renovar →' })).toBeNull()
    // Inside the store apps: no website price and no PIX, in the notice and around it.
    expect(document.body.textContent ?? '').not.toMatch(/R\$|pix/i)
    android.unmount()

    mocks.store = 'apple'
    mocks.nativePatron = true
    renderDrawer(ending(3), { onSeeBenefits })
    expect(noticeText()).toBe(TEXT.pt('3 dias'))
    expect(document.body.textContent ?? '').not.toMatch(/R\$|pix/i)
    fireEvent.click(screen.getByRole('button', { name: 'Ver como renovar →' }))
    expect(onSeeBenefits.mock.calls).toEqual([['patron_ending_notice']])
    expect(ctaClicks()).toHaveLength(1)
  })

  // The website sells no plan to an account whose store subscription still charges (0184). The
  // Patrono of this account is a prize: the store did not sell it, so the notice is the usual one.
  it('shows the text without the button on the website while a store subscription renews', () => {
    const storeMember = { provider: 'apple', subscriptionActive: true, renewsAt: at(20), paidUntil: at(20) } as const
    const renewing = renderDrawer(ending(3, { ...storeMember, storeSubscriptionRenews: true }), { onSeeBenefits: vi.fn() })
    expect(noticeText()).toBe(TEXT.pt('3 dias'))
    expect(noticeButton()).toBeNull()
    expect(screen.getByText('Sua assinatura é gerenciada pela App Store / Google Play. Para mudar de plano, use o app.')).toBeTruthy()
    renewing.unmount()

    // The store no longer charges: the website sells the Patrono again.
    renderDrawer(ending(3, { ...storeMember, subscriptionActive: false, storeSubscriptionRenews: false }), { onSeeBenefits: vi.fn() })
    expect(noticeText()).toBe(TEXT.pt('3 dias'))
    expect(noticeButton()?.textContent).toBe('Ver como renovar →')
  })

  it('shows the Patrono notice first when the member time ends in the same week', () => {
    renderDrawer(ending(2, { paidUntil: at(5), renewsAt: at(2) }), { onSeeBenefits: vi.fn() })
    const blocks = [...document.querySelectorAll('.account-plan-renewal')]
    expect(blocks.map((block) => block.querySelector('p')?.textContent)).toEqual([
      TEXT.pt('2 dias'),
      'Teu acesso de membro vence em 5 dias. Renova agora — os dias somam, você não perde nada 👑',
    ])
    expect(blocks.map((block) => block.querySelector('button')?.textContent)).toEqual(['Ver como renovar →', 'Renovar com PIX · R$12'])
    // The perks list keeps the two apart.
    expect(blocks[0].nextElementSibling?.className).toBe('account-plan-perks')
  })

  it.each([
    ['en', 3, TEXT.en('3 days'), 'See how to renew →'],
    ['en', 1, TEXT.en('1 day'), 'See how to renew →'],
    ['es', 3, TEXT.es('3 días'), 'Ver cómo renovar →'],
    ['es', 1, TEXT.es('1 día'), 'Ver cómo renovar →'],
    ['pt', 1, TEXT.pt('1 dia'), 'Ver como renovar →'],
  ] as const)('writes the notice in %s with %d day(s) left', (lang, days, text, button) => {
    setLang(lang)
    renderDrawer(ending(days), { onSeeBenefits: vi.fn() })
    expect(noticeText()).toBe(text)
    expect(noticeButton()?.textContent).toBe(button)
  })

  // One date for the plan chip and for the notice (`patronPeriodEnd`): they can never disagree.
  it('counts the days to the date the plan chip prints', () => {
    setLang('pt')
    // A canceled Stripe Patrono ends with the period charged, 3 grace days before its clock.
    const canceled = { paid: true, patron: true, lifetimeMember: false, lifetimePatron: false, provider: 'stripe', subscriptionActive: false, subscriptionCanceled: true, paidUntil: null } as const
    const stripe = renderDrawer(ending(5, { ...canceled, renewsAt: at(2) }), { onSeeBenefits: vi.fn() })
    expect(document.querySelector('.account-plan-state')?.textContent).toBe('Cartão · até 22 out')
    expect(noticeText()).toBe(TEXT.pt('2 dias'))
    stripe.unmount()

    // A prize that ends inside the period already charged ends on its own clock; the member stays.
    expect(accountPlanStatus({ ...canceled, patronUntil: at(2), renewsAt: at(20) }))
      .toEqual({ title: 'Patrono', state: 'Cartão · até 22 out', stateDate: ['até 22 out'], detail: 'Depois, Membro até 9 nov.' })
    renderDrawer(ending(2, { ...canceled, renewsAt: at(20) }), { onSeeBenefits: vi.fn() })
    expect(document.querySelector('.account-plan-state')?.textContent).toBe('Cartão · até 22 out')
    expect(noticeText()).toBe(TEXT.pt('2 dias'))
  })

  // With less than 24 hours left "ends in 1 day" was false: the period ends today.
  describe('in the last 24 hours', () => {
    const inHours = (hours: number) => new Date(NOW + hours * 3600_000).toISOString()
    const endingIn = (patronUntil: string, overrides: Partial<AuthValue> = {}) => ending(0, { patronUntil, ...overrides })
    const TODAY = {
      pt: 'Teu Patrono termina hoje. Renova pra continuar com escudo, estádio, entrada na sala e molduras 💠',
      en: 'Your Patron period ends today. Renew to keep your crest, stadium, room entrance and frames 💠',
      es: 'Tu Patrono termina hoy. Renueva para seguir con escudo, estadio, entrada a la sala y marcos 💠',
    }

    it.each([
      ['pt', TODAY.pt, 'Ver como renovar →'],
      ['en', TODAY.en, 'See how to renew →'],
      ['es', TODAY.es, 'Ver cómo renovar →'],
    ] as const)('says that the period ends today with 20 hours left (%s)', (lang, text, button) => {
      setLang(lang)
      renderDrawer(endingIn(inHours(20)), { onSeeBenefits: vi.fn() })
      expect(noticeText()).toBe(text)
      expect(noticeButton()?.textContent).toBe(button)
    })

    it.each([
      ['the last millisecond', new Date(NOW + 1).toISOString(), TODAY.pt],
      ['a millisecond less than 24 hours', new Date(NOW + DAY - 1).toISOString(), TODAY.pt],
      ['exactly 24 hours', inHours(24), TEXT.pt('1 dia')],
      // From 24 hours on the count is the one of before: every started block of 24 hours is a day.
      ['30 hours', inHours(30), TEXT.pt('2 dias')],
      ['exactly 48 hours', inHours(48), TEXT.pt('2 dias')],
    ])('counts %s left', (_case, patronUntil, text) => {
      renderDrawer(endingIn(patronUntil))
      expect(noticeText()).toBe(text)
    })

    it('sends 0 days left with the click', () => {
      const onSeeBenefits = vi.fn()
      renderDrawer(endingIn(inHours(20)), { onSeeBenefits })
      fireEvent.click(screen.getByRole('button', { name: 'Ver como renovar →' }))
      expect(ctaClicks()).toEqual([['membership_cta_clicked', { surface: 'patron_ending_notice', action: 'see_patron', days_left: 0 }]])
      expect(onSeeBenefits.mock.calls).toEqual([['patron_ending_notice']])
    })
  })

  // "Gerencie a renovação na App Store." is for the Patrono period that the App Store itself sold: the
  // drawer cannot renew that one. A Patrono paid by PIX or by card, or won as a prize, is renewed like
  // any other, also on an account whose Member plan is a store subscription. Google Play sells no
  // Patrono, so the notice never names it.
  describe('the store sentence', () => {
    const storeMember = (provider: 'apple' | 'google') => ({ provider, subscriptionActive: true, renewsAt: at(20), paidUntil: at(20) })
    // An App Store Patrono subscription that the store no longer renews. The store wrote the Patrono
    // clock: it ends with the store period (`storePatronUntil`).
    const appStorePatron = (patronUntil: string) => ending(0, {
      provider: 'apple', patronUntil, renewsAt: patronUntil, paidUntil: patronUntil, storePatronUntil: patronUntil,
    })
    const APP_STORE = { pt: 'Gerencie a renovação na App Store.', en: 'Manage the renewal in the App Store.', es: 'Gestiona la renovación en App Store.' }
    const COUNT = { pt: 'Teu Patrono vence em 3 dias.', en: 'Your Patron period ends in 3 days.', es: 'Tu Patrono vence en 3 días.' }
    const USUAL = { pt: TEXT.pt('3 dias'), en: TEXT.en('3 days'), es: TEXT.es('3 días') }
    const BUTTON = { pt: 'Ver como renovar →', en: 'See how to renew →', es: 'Ver cómo renovar →' }
    const RENEW = /Renova pra continuar|Renew to keep|Renueva para seguir|💠/
    const STORE_NAME = /App Store|Google Play/
    const langs = ['pt', 'en', 'es'] as const
    const iosApp = () => {
      mocks.native = true
      mocks.nativeExperience = true
      mocks.store = 'apple'
      mocks.nativePatron = true
    }
    const androidApp = () => {
      mocks.native = true
      mocks.nativeExperience = true
      mocks.store = 'google'
    }

    it.each(langs)('names the App Store for an App Store Patrono inside the iOS app, next to the button (%s)', (lang) => {
      setLang(lang)
      iosApp()
      renderDrawer(appStorePatron(at(3)), { onSeeBenefits: vi.fn() })
      expect(noticeText()).toBe(`${COUNT[lang]} ${APP_STORE[lang]}`)
      expect(noticeText()).not.toMatch(RENEW)
      // The App Store sells Patrono: the way to its card stays.
      expect(noticeButton()?.textContent).toBe(BUTTON[lang])
    })

    it.each(langs)('names the App Store for an App Store Patrono on the website, with no button while the store period runs (%s)', (lang) => {
      setLang(lang)
      renderDrawer({ ...appStorePatron(at(3)), storeSubscriptionRenews: true }, { onSeeBenefits: vi.fn() })
      expect(noticeText()).toBe(`${COUNT[lang]} ${APP_STORE[lang]}`)
      expect(noticeText()).not.toMatch(RENEW)
      expect(noticeButton()).toBeNull()
    })

    it('says so on the last day too', () => {
      iosApp()
      renderDrawer(appStorePatron(new Date(NOW + 20 * 3600_000).toISOString()))
      expect(noticeText()).toBe('Teu Patrono termina hoje. Gerencie a renovação na App Store.')
    })

    // The account pays Member in a store and its Patrono came from somewhere else. The website sells
    // this account no plan while the store charges (0184), so the notice has no button there.
    describe('on the website, for a Patrono that the store did not sell, next to a store Member subscription that renews', () => {
      it.each([
        ['a one-off PIX Patrono whose account names the App Store', storeMember('apple')],
        ['a one-off PIX Patrono whose account names Google Play', storeMember('google')],
        ['a one-off PIX Patrono whose account names the PIX', {}],
        ['a canceled Asaas card Patrono', { provider: 'asaas', paidUntil: at(3), renewsAt: at(0) }],
        ['a canceled Stripe card Patrono', { provider: 'stripe', subscriptionCanceled: true, renewsAt: at(3), patronUntil: at(6), paidUntil: null }],
      ] as const)('%s reads the usual text', (_case, rail) => {
        for (const lang of langs) {
          setLang(lang)
          const view = renderDrawer(ending(3, { ...rail, storeSubscriptionRenews: true }), { onSeeBenefits: vi.fn() })
          expect(noticeText()).toBe(USUAL[lang])
          expect(noticeText()).not.toMatch(STORE_NAME)
          expect(noticeButton()).toBeNull()
          view.unmount()
        }
      })
    })

    // Google Play has no Patrono product: nothing about a Patrono is managed there.
    describe('in the Android app', () => {
      it.each(langs)('never names Google Play to a Google Play member whose Patrono ends (%s)', (lang) => {
        setLang(lang)
        androidApp()
        renderDrawer(ending(3, storeMember('google')), { onSeeBenefits: vi.fn() })
        expect(noticeText()).toBe(USUAL[lang])
        expect(notice()?.textContent ?? '').not.toMatch(STORE_NAME)
        expect(noticeButton()).toBeNull()
      })

      it('never names it on the last day, nor to a Google Play member whose renewal is off', () => {
        androidApp()
        const lastDay = renderDrawer(ending(0, { ...storeMember('google'), patronUntil: new Date(NOW + 20 * 3600_000).toISOString() }))
        expect(noticeText()).toBe('Teu Patrono termina hoje. Renova pra continuar com escudo, estádio, entrada na sala e molduras 💠')
        lastDay.unmount()

        renderDrawer(ending(3, { ...storeMember('google'), subscriptionActive: false }), { onSeeBenefits: vi.fn() })
        expect(noticeText()).toBe(TEXT.pt('3 dias'))
        expect(noticeButton()).toBeNull()
      })
    })

    it.each(langs)('reads the usual text, with the button, for a prize Patrono on an App Store member inside the iOS app (%s)', (lang) => {
      setLang(lang)
      iosApp()
      renderDrawer(ending(3, storeMember('apple')), { onSeeBenefits: vi.fn() })
      expect(noticeText()).toBe(USUAL[lang])
      expect(noticeText()).not.toMatch(STORE_NAME)
      expect(noticeButton()?.textContent).toBe(BUTTON[lang])
    })

    // A prize month on top of an App Store Patrono that expired: the clock that ends now is the
    // prize, weeks after the store period.
    it('reads the usual text when the Patrono clock runs past the period the App Store sold', () => {
      iosApp()
      renderDrawer(ending(3, { provider: 'apple', renewsAt: at(-27), paidUntil: at(3), storePatronUntil: at(-27) }), { onSeeBenefits: vi.fn() })
      expect(noticeText()).toBe(TEXT.pt('3 dias'))
      expect(noticeButton()?.textContent).toBe('Ver como renovar →')
    })

    it('keeps "Renova pra continuar" for an account without a store subscription, in the apps too', () => {
      // On the website, a store account whose store no longer renews buys its next Patrono there.
      const web = renderDrawer(ending(3, { ...storeMember('google'), subscriptionActive: false, storeSubscriptionRenews: false }), { onSeeBenefits: vi.fn() })
      expect(noticeText()).toBe(TEXT.pt('3 dias'))
      web.unmount()

      // A website plan seen inside the apps is not a store subscription.
      mocks.native = true
      mocks.nativeExperience = true
      for (const store of ['google', 'apple'] as const) {
        mocks.store = store
        const app = renderDrawer(ending(3), { onSeeBenefits: vi.fn() })
        expect(noticeText()).toBe(TEXT.pt('3 dias'))
        app.unmount()
      }
    })
  })
})

// The member notice of the same card shares the count of the Patrono one, and its last day.
describe('account drawer · the member access is about to end', () => {
  const NOW = Date.parse('2031-10-20T15:00:00Z')
  const inHours = (hours: number) => new Date(NOW + hours * 3600_000).toISOString()
  // A one-off PIX month: no rail renews it.
  const ending = (hours: number) => authValue({ paid: true, provider: 'woovi', paidUntil: inHours(hours), renewsAt: inHours(hours) })
  const notice = () => document.querySelector<HTMLElement>('.account-plan-renewal:not([data-notice])')
  const TEXT = {
    pt: (count: string) => `Teu acesso de membro ${count}. Renova agora — os dias somam, você não perde nada 👑`,
    en: (count: string) => `Your membership access ${count}. Renew now — the days stack, so you lose nothing 👑`,
    es: (count: string) => `Tu acceso de miembro ${count}. Renueva ahora — los días se suman, no pierdes nada 👑`,
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['pt', 20, TEXT.pt('termina hoje'), 'Renovar com PIX · R$12'],
    ['en', 20, TEXT.en('ends today'), 'Renew with PIX · R$12'],
    ['es', 20, TEXT.es('termina hoy'), 'Renovar con PIX · R$12'],
    ['pt', 24, TEXT.pt('vence em 1 dia'), 'Renovar com PIX · R$12'],
    ['en', 24, TEXT.en('expires in 1 day'), 'Renew with PIX · R$12'],
    ['es', 24, TEXT.es('vence en 1 día'), 'Renovar con PIX · R$12'],
    ['pt', 30, TEXT.pt('vence em 2 dias'), 'Renovar com PIX · R$12'],
    ['pt', 72, TEXT.pt('vence em 3 dias'), 'Renovar com PIX · R$12'],
    ['en', 72, TEXT.en('expires in 3 days'), 'Renew with PIX · R$12'],
    ['es', 72, TEXT.es('vence en 3 días'), 'Renovar con PIX · R$12'],
  ] as const)('writes the notice in %s with %d hours left', (lang, hours, text, button) => {
    setLang(lang)
    renderDrawer(ending(hours))
    expect(notice()?.className).toBe('account-plan-renewal')
    expect(notice()?.querySelector('p')?.textContent).toBe(text)
    expect(notice()?.querySelector('button')?.textContent).toBe(button)
    expect(document.querySelector('[data-notice="patron-ending"]')).toBeNull()
  })
})

describe('account drawer · every plan reaches its checkout', () => {
  it.each([
    [{ method: 'card', cycle: 'monthly' }, 'card'],
    [{ method: 'card', cycle: 'annual' }, 'card-annual'],
    [{ method: 'pix', cycle: 'monthly' }, 'pix'],
    [{ method: 'pix-recurring', cycle: 'monthly' }, 'pix-recurring'],
  ] as const)('opens the %o intent as the %s plan', async (intent, plan) => {
    renderDrawer(authValue(), { initialCheckoutIntent: intent })
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith(plan, { owner: expect.objectContaining({ userId: expect.any(String) }) }))
    expect(mocks.startCheckout).toHaveBeenCalledOnce()
  })

  it('shows the PIX QR code, polls the payment and refreshes the account inside the drawer', async () => {
    // The paid screen takes the place of the QR code, so the payment waits until the code was seen.
    let pay: (value: { ok: true; status: 'paid'; paid: true }) => void = () => {}
    mocks.wooviStatus.mockReturnValue(new Promise((resolve) => { pay = resolve }))
    const refreshProfile = vi.fn(async () => true)
    renderDrawer(authValue({ refreshProfile }), { initialCheckoutIntent: { method: 'pix', cycle: 'monthly' } })

    expect(await screen.findByRole('dialog', { name: 'Pagamento PIX' })).toBeTruthy()
    expect(await screen.findByRole('img', { name: 'QR Code do pagamento PIX' })).toBeTruthy()
    expect(mocks.wooviCreate).toHaveBeenCalledWith(expect.objectContaining({ plan: 'pix', attemptId: 'attempt-pix' }))
    await waitFor(() => expect(mocks.wooviStatus).toHaveBeenCalledWith('attempt-pix', expect.objectContaining({ userId: expect.any(String) })))
    expect(refreshProfile).not.toHaveBeenCalled()
    await act(async () => pay({ ok: true, status: 'paid', paid: true }))
    await waitFor(() => expect(refreshProfile).toHaveBeenCalledOnce())
    expect(mocks.trackMembershipPurchasedOnce).toHaveBeenCalledOnce()
  })

  it('opens the customer step of PIX Automático inside the drawer', async () => {
    renderDrawer(authValue(), { initialCheckoutIntent: { method: 'pix-recurring', cycle: 'monthly' } })
    expect(await screen.findByText('Dados para o PIX Automático')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Gerar PIX Automático/ })).toBeTruthy()
    expect(mocks.wooviCreate).not.toHaveBeenCalled()
  })

  it.each([
    [{ plan: 'patron-pix' }, {}],
    [{ plan: 'patron-pix-recurring' }, {}],
    [{ plan: 'patron-card' }, {}],
    [{ plan: 'gift-pix', recipient: 'amigo-9', message: 'Boa sorte!' }, { recipient: 'amigo-9', message: 'Boa sorte!' }],
    [{ plan: 'gift-patron-pix', recipient: 'amigo-9' }, { recipient: 'amigo-9' }],
    [{ plan: 'lifetime-member' }, {}],
    [{ plan: 'lifetime-patron' }, {}],
  ] as [MembershipCheckoutRequest, Record<string, string>][])('starts the %o plan request', async (request, options) => {
    renderDrawer(authValue(), { initialCheckoutPlan: request })
    // Every plan request says the drawer can show the card payer step.
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith(request.plan, { ...options, payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) }))
    if (request.plan === 'patron-card') return
    // The PIX plans open the Woovi checkout in the drawer. A recurring plan asks for the customer first.
    expect(await screen.findByRole('dialog', { name: 'Pagamento PIX' })).toBeTruthy()
    if (request.plan === 'patron-pix-recurring') {
      expect(await screen.findByText('Dados para o PIX Automático')).toBeTruthy()
      return
    }
    await waitFor(() => expect(mocks.wooviCreate).toHaveBeenCalledWith(expect.objectContaining({ plan: request.plan, ...options })))
  })

  it('keeps the sign-in of the apps as it was: no purchase step, and no purchase stored for Apple or Google', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    sessionStorage.clear()
    // The apps sign in through an outside browser and stay open: nothing crosses a redirect.
    let storedAtSignIn = -1
    const apple = vi.fn(async () => {
      storedAtSignIn = sessionStorage.length
      return { ok: true }
    })
    renderDrawer(authValue({ userId: null, email: null, isRegistered: false, signInWithApple: apple }), {
      initialCheckoutIntent: { method: 'card', cycle: 'annual' },
    })
    await act(async () => {})

    const dialog = screen.getByRole('dialog', { name: 'Entrar ou criar conta' })
    const text = dialog.textContent ?? ''
    expect(text).toContain('Seus troféus em qualquer aparelho.')
    expect(text).toContain('Entre com seu e-mail para finalizar a assinatura.')
    expect(text).not.toContain('Falta 1 passo')
    // The order the store reviewers saw: Apple first.
    expect(text.indexOf('Entrar com Apple')).toBeLessThan(text.indexOf('Entrar com Google'))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Entrar com Apple' }))
    await waitFor(() => expect(apple).toHaveBeenCalledOnce())
    expect(storedAtSignIn).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(mocks.trackPosthogEvent).toHaveBeenCalledWith('auth_method_clicked', {
      surface: 'account_modal', method: 'apple', intent: 'checkout', checkout_intent: 'card_annual',
    })
  })

  it('waits for the store price, then buys the store plan of the intent', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    let prices: (value: string) => void = () => {}
    mocks.nativePriceLabel.mockImplementation((cycle: string) => new Promise<string>((resolve) => {
      if (cycle === 'annual') prices = resolve
      else resolve('R$ 9,90')
    }))
    const refreshProfile = vi.fn(async () => true)
    renderDrawer(authValue({ refreshProfile }), { initialCheckoutIntent: { method: 'card', cycle: 'annual' } })

    expect(await screen.findByText('Carregando preços da loja…')).toBeTruthy()
    expect(mocks.startNativeCheckout).not.toHaveBeenCalled()
    await act(async () => prices('R$ 89,90'))
    await waitFor(() => expect(mocks.startNativeCheckout).toHaveBeenCalledWith('annual', 'user-1'))
    await screen.findByText('Assinatura ativada — sua membresia já está valendo.')
    expect(mocks.syncNativePurchases).toHaveBeenCalledWith('user-1')
    expect(mocks.startCheckout).not.toHaveBeenCalled()
  })

  it('keeps a store checkout waiting while the store prices fail, and retries them', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    mocks.nativePriceLabel.mockRejectedValueOnce(new Error('store')).mockRejectedValueOnce(new Error('store'))
    renderDrawer(authValue(), { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })

    fireEvent.click(await screen.findByRole('button', { name: 'Tentar carregar preços novamente' }))
    await waitFor(() => expect(mocks.startNativeCheckout).toHaveBeenCalledWith('monthly', 'user-1'))
  })

  // #336 QA on iOS: the restore link read "Restaurando…" while a purchase ran, and the offer led
  // with the monthly price after the yearly plan was picked.
  it('keeps the restore link on its own label during a store purchase, and leads with the plan picked', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    let finish: (value: { ok: boolean }) => void = () => {}
    mocks.startNativeCheckout.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    renderDrawer(authValue({ refreshProfile: vi.fn(async () => false) }), { initialCheckoutIntent: { method: 'card', cycle: 'annual' } })

    await waitFor(() => expect(mocks.startNativeCheckout).toHaveBeenCalledWith('annual', 'user-1'))
    const restore = screen.getByRole('button', { name: 'Restaurar compras' }) as HTMLButtonElement
    expect(restore.disabled).toBe(true)
    expect(screen.queryByText('Restaurando…')).toBeNull()
    expect(screen.getByRole('button', { name: /Assinar pelo app/ }).textContent).toBe('Assinar pelo app · R$ 89,90/ano')
    expect(screen.getByText('ou R$ 9,90/mês')).toBeTruthy()
    await act(async () => finish({ ok: true }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Restaurar compras' }) as HTMLButtonElement).disabled).toBe(false))
  })

  // Same QA: the manage link of a store subscriber read "Abrindo…" while a purchase (the Patrono
  // upgrade) ran. It reads "Abrindo…" only while it opens the store's own page.
  it('keeps the manage link of a store subscriber on its own label during a purchase', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    const manageLink = () => screen.getByRole('button', { name: /Gerenciar \/ cancelar assinatura|Abrindo…/ }) as HTMLButtonElement
    let finish: (value: { ok: boolean }) => void = () => {}
    mocks.startCheckout.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const storeMember = member({ provider: 'apple', subscriptionActive: true, renewsAt: '2031-10-27T12:00:00Z', paidUntil: '2031-10-27T12:00:00Z' })
    const view = renderDrawer(storeMember, { initialCheckoutPlan: { plan: 'native-patron-monthly' } })

    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith('native-patron-monthly', { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) }))
    expect(manageLink().disabled).toBe(true)
    expect(manageLink().textContent).toBe('Gerenciar / cancelar assinatura')
    // No other link reads "Abrindo…" either: the Discord role link of a member did, by `busy`.
    expect(screen.queryByText('Abrindo…')).toBeNull()
    expect(document.getElementById('account-discord-sub')?.textContent).toBe('Pegar cargo de membro')
    expect((screen.getByRole('button', { name: 'Restaurar compras' }) as HTMLButtonElement).textContent).toBe('Restaurar compras')
    await act(async () => finish({ ok: true }))
    await waitFor(() => expect(manageLink().disabled).toBe(false))
    expect(manageLink().textContent).toBe('Gerenciar / cancelar assinatura')
    view.unmount()

    // Opening the store's page is the one action that reads "Abrindo…", and only on this link.
    let opened: (value: { ok: boolean }) => void = () => {}
    mocks.manageSubscription.mockImplementationOnce(() => new Promise((resolve) => { opened = resolve }))
    renderDrawer(storeMember)
    fireEvent.click(manageLink())
    await waitFor(() => expect(manageLink().textContent).toBe('Abrindo…'))
    expect((screen.getByRole('button', { name: 'Restaurar compras' }) as HTMLButtonElement).textContent).toBe('Restaurar compras')
    await act(async () => opened({ ok: true }))
    await waitFor(() => expect(manageLink().textContent).toBe('Gerenciar / cancelar assinatura'))
  })

  it('names the store price of the plan on the sign-in of the apps, and no placeholder', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    renderDrawer(authValue({ userId: null, email: null, isRegistered: false }), {
      initialCheckoutIntent: { method: 'card', cycle: 'annual' },
    })
    await waitFor(() => expect(document.querySelector('.account-checkout-summary strong')?.textContent).toBe('card · annual · R$ 89,90/ano'))
  })

  it.each([
    ['native-already-subscribed', 'Esta conta da loja já tem este plano. Toque em Restaurar compras para vinculá-lo a esta conta do 38-0.'],
    ['native-order-timeout', 'A loja não respondeu à compra. Se você já assina, toque em Restaurar compras; senão, tente de novo em instantes.'],
  ])('links the store plan when the order ends with %s, and says what to do when nothing is linked', async (code, copy) => {
    mocks.native = true
    mocks.nativeExperience = true
    mocks.startNativeCheckout.mockResolvedValueOnce({ ok: false, error: code, code } as never)
    const refreshProfile = vi.fn(async () => false)
    renderDrawer(authValue({ refreshProfile }), { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })

    expect(await screen.findByText(copy)).toBeTruthy()
    expect(mocks.syncNativePurchases).toHaveBeenCalledWith('user-1')
    expect(refreshProfile).toHaveBeenCalled()
    expect(screen.queryByText(/Não consegui abrir o pagamento/)).toBeNull()
    expect(mocks.trackMembershipPurchasedOnce).not.toHaveBeenCalled()
  })

  it('activates the plan when a store order that timed out was linked after all', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    mocks.startNativeCheckout.mockResolvedValueOnce({ ok: false, error: 'native-order-timeout', code: 'native-order-timeout' } as never)
    renderDrawer(authValue({ refreshProfile: vi.fn(async () => true) }), { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })

    expect(await screen.findByText('Assinatura ativada — sua membresia já está valendo.')).toBeTruthy()
    expect(mocks.trackMembershipPurchasedOnce).toHaveBeenCalledOnce()
  })

  it('tells a refused receipt apart from an account without a subscription on restore', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    const view = renderDrawer(authValue({ refreshProfile: vi.fn(async () => false) }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restaurar compras' }))
    expect(await screen.findByText('Nenhuma assinatura ativa encontrada nesta conta da loja.')).toBeTruthy()
    view.unmount()

    mocks.validationFailed = true
    renderDrawer(authValue({ refreshProfile: vi.fn(async () => false) }))
    fireEvent.click(await screen.findByRole('button', { name: 'Restaurar compras' }))
    expect(await screen.findByText('A loja encontrou sua assinatura, mas não conseguimos confirmá-la agora. Tente Restaurar compras de novo em alguns minutos.')).toBeTruthy()
    expect(screen.queryByText('Nenhuma assinatura ativa encontrada nesta conta da loja.')).toBeNull()
  })

  it('says a refused receipt after a store purchase instead of "purchase submitted"', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    mocks.validationFailed = true
    renderDrawer(authValue({ refreshProfile: vi.fn(async () => false) }), { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })

    expect(await screen.findByText(/A loja encontrou sua assinatura, mas não conseguimos confirmá-la agora/)).toBeTruthy()
    expect(screen.queryByText(/Compra enviada/)).toBeNull()
  })

  it('sends the native Patrono plan to the App Store', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    renderDrawer(member({ provider: 'apple', subscriptionActive: true }), { initialCheckoutPlan: { plan: 'native-patron-monthly' } })
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith('native-patron-monthly', { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) }))
    expect(await screen.findByText(/Compra enviada à App Store/)).toBeTruthy()
  })

  it('continues a plan request after the email sign-in', async () => {
    function Harness() {
      const [registered, setRegistered] = useState(false)
      return (
        <AuthCtx.Provider value={authValue({
          isRegistered: registered,
          userId: registered ? 'user-1' : null,
          email: registered ? 'craque@test.local' : null,
          verifyEmailCode: async () => {
            setRegistered(true)
            return { ok: true }
          },
        })}>
          <AccountModal open onClose={() => {}} initialCheckoutPlan={{ plan: 'lifetime-member' }} />
        </AuthCtx.Provider>
      )
    }
    render(<Harness />)

    // The sign-in is a step of that purchase: it names the plan and its price.
    const step = screen.getByRole('dialog', { name: 'Finalizar compra' })
    expect(step.querySelector('.account-signin-title')?.textContent).toBe('Falta 1 passo para assinar.')
    expect(step.querySelector('.account-checkout-summary strong')?.textContent).toBe('Vitalício · Membro · R$90')
    expect(screen.queryByText('Entre com seu e-mail para finalizar a assinatura.')).toBeNull()
    // PostHog reads this view as a purchase too (3rd argument); the GA4 payload keeps its shape.
    expect(mocks.trackEvent).toHaveBeenCalledWith(
      'account_modal_viewed',
      { account_state: 'signed_out', checkout_intent: undefined, intent: undefined },
      { intent: 'checkout', checkout_plan: 'lifetime-member' },
    )
    fireEvent.change(screen.getByPlaceholderText('seu@email.com'), { target: { value: 'craque@test.local' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar código' }))
    fireEvent.change(await screen.findByPlaceholderText('código'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith('lifetime-member', { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) }))
    expect(await screen.findByRole('dialog', { name: 'Pagamento PIX' })).toBeTruthy()
  })
})

// Black Friday card offers on Asaas: when the server needs the payer's name and CPF/CNPJ, the drawer
// asks for them where the inline PIX checkout opens, and the checkout runs again with them.
describe('account drawer · the card payer step', () => {
  const PLAN = 'black-2026-member-annual-card' as const
  const REQUIRED_TEXT = 'Informe nome e CPF ou CNPJ para pagar no cartão.'
  const payerRequired = () => ({ ok: false, code: 'billing-payer-required', error: REQUIRED_TEXT })

  function Harness({ auth = authValue() }: { auth?: AuthValue }) {
    const [open, setOpen] = useState(true)
    const [plan, setPlan] = useState<MembershipCheckoutRequest | undefined>({ plan: PLAN })
    return (
      <AuthCtx.Provider value={auth}>
        <button type="button" onClick={() => setOpen(true)}>reabrir</button>
        <AccountModal open={open} onClose={() => { setOpen(false); setPlan(undefined) }} initialCheckoutPlan={plan} />
      </AuthCtx.Provider>
    )
  }

  it('shows the payer form instead of an error, then retries with the payer', async () => {
    mocks.startCheckout.mockResolvedValueOnce(payerRequired()).mockResolvedValueOnce({ ok: true })
    render(<Harness />)
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledWith(PLAN, { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) }))

    const dialog = await screen.findByRole('dialog', { name: 'Pagamento no cartão' })
    expect(within(dialog).getByText('Dados para pagar no cartão')).toBeTruthy()
    expect(screen.queryByText(REQUIRED_TEXT)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    // The form replaces the account view and its footer, like the inline PIX checkout.
    expect(screen.queryByRole('region', { name: 'Seu jogador' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sair' })).toBeNull()
    expect((within(dialog).getByLabelText('Nome completo') as HTMLInputElement).value).toBe('Craque')

    fireEvent.change(within(dialog).getByLabelText('Nome completo'), { target: { value: ' Maria da Silva ' } })
    fireEvent.change(within(dialog).getByLabelText('CPF ou CNPJ'), { target: { value: '123.456.789-09' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continuar para o cartão →' }))
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledTimes(2))
    expect(mocks.startCheckout).toHaveBeenLastCalledWith(PLAN, {
      payerStep: true,
      payer: { name: 'Maria da Silva', cpfCnpj: '12345678909' },
      owner: expect.objectContaining({ userId: expect.any(String) }),
    })
  })

  it('goes back to the account from Voltar', async () => {
    mocks.startCheckout.mockResolvedValueOnce(payerRequired())
    render(<Harness />)
    fireEvent.click(await screen.findByRole('button', { name: 'Voltar' }))
    expect(await screen.findByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
    expect(screen.queryByText('Dados para pagar no cartão')).toBeNull()
  })

  it('clears the payer form when the drawer closes', async () => {
    mocks.startCheckout.mockResolvedValueOnce(payerRequired())
    render(<Harness />)
    await screen.findByText('Dados para pagar no cartão')
    fireEvent.click(screen.getByRole('button', { name: 'fechar' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'reabrir' }))
    expect(await screen.findByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
    expect(screen.queryByText('Dados para pagar no cartão')).toBeNull()
    expect(mocks.startCheckout).toHaveBeenCalledOnce()
  })

  it('never shows the payer form of one account to another', async () => {
    mocks.startCheckout.mockResolvedValueOnce(payerRequired())
    const view = render(<Harness />)
    await screen.findByText('Dados para pagar no cartão')
    view.rerender(<Harness auth={authValue({ userId: 'user-2', email: 'outro@test.local' })} />)
    expect(await screen.findByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
    expect(screen.queryByText('Dados para pagar no cartão')).toBeNull()
    // Back on the first account the step is gone too: the account change cleared it.
    view.rerender(<Harness />)
    await act(async () => {})
    expect(screen.queryByText('Dados para pagar no cartão')).toBeNull()
  })

  it('keeps any other refusal as the error line', async () => {
    mocks.startCheckout.mockResolvedValueOnce({ ok: false, error: 'A Black Friday terminou. Essa oferta não está mais disponível.' })
    render(<Harness />)
    expect(await screen.findByText('A Black Friday terminou. Essa oferta não está mais disponível.')).toBeTruthy()
    expect(screen.queryByText('Dados para pagar no cartão')).toBeNull()
  })
})

describe('accountPlanStatus', () => {
  const date = '2031-10-27T12:00:00Z'
  const base = {
    paid: true, patron: false, lifetimeMember: false, lifetimePatron: false, patronUntil: null,
    renewsAt: date, paidUntil: date, provider: null, subscriptionActive: false, subscriptionCanceled: false,
  } as const

  it('names each plan and its state from the profile', () => {
    setLang('pt')
    expect(accountPlanStatus({ ...base, provider: 'stripe' })).toEqual({ title: 'Membro', state: 'Cartão · renova em 27 out 2031', stateDate: ['renova em 27 out 2031'], detail: null })
    expect(accountPlanStatus({ ...base, provider: 'woovi', subscriptionActive: true }).state).toBe('PIX Automático · renova em 27 out 2031')
    expect(accountPlanStatus({ ...base, provider: 'woovi', subscriptionCanceled: true }).state).toBe('PIX Automático · Cancelada — membro até 27 out 2031')
    expect(accountPlanStatus({ ...base, provider: 'woovi', subscriptionCanceled: true }).stateDate).toEqual(['Cancelada —', 'membro até 27 out 2031'])
    expect(accountPlanStatus({ ...base, provider: 'woovi' }).state).toBe('PIX avulso · válido até 27 out 2031')
    expect(accountPlanStatus({ ...base, provider: 'asaas' }).state).toBe('Cancelada — membro até 27 out 2031')
    expect(accountPlanStatus({ ...base, provider: 'google', subscriptionActive: true }).state).toBe('Google Play · renova em 27 out 2031')
    expect(accountPlanStatus({ ...base, provider: null }).state).toBe('válido até 27 out 2031')
    expect(accountPlanStatus({ ...base, lifetimeMember: true })).toEqual({ title: 'Membro vitalício', state: 'Pra sempre, sem renovação', stateDate: [], detail: null })
    expect(accountPlanStatus({ ...base, patron: true, lifetimePatron: true, patronUntil: '2999-12-31T00:00:00Z' }))
      .toEqual({ title: 'Patrono vitalício', state: 'Obrigado de verdade', stateDate: [], detail: null })
  })

  it('keeps the member days that stay after a one-off Patrono period', () => {
    setLang('pt')
    const status = accountPlanStatus({ ...base, provider: 'woovi', patron: true, patronUntil: '2031-09-27T12:00:00Z' })
    expect(status).toEqual({ title: 'Patrono', state: 'PIX avulso · até 27 set 2031', stateDate: ['até 27 set 2031'], detail: 'Depois, Membro até 27 out 2031.' })
    expect(accountPlanStatus({ ...base, provider: 'woovi', patron: true, lifetimeMember: true, patronUntil: '2031-09-27T12:00:00Z' }).detail)
      .toBe('Depois, Membro vitalício.')
  })

  it('writes the state in English and Spanish', () => {
    setLang('en')
    expect(accountPlanStatus({ ...base, provider: 'stripe' }).state).toBe('Card · renews Oct 27, 2031')
    setLang('es')
    expect(accountPlanStatus({ ...base, provider: 'stripe' }).state).toBe('Tarjeta · se renueva el 27 oct 2031')
    setLang('pt')
  })

  // stripe-cancel (apps) and stripe-webhook (portal) write profiles.stripe_canceled (0186). A Stripe
  // member carries no paid_until: the access runs to renews_at, the end of the period already paid.
  it('reads a Stripe renewal set to end from the profile and shows it ending with the paid period', () => {
    const profile = { stripe_customer_id: 'cus_1', renews_at: date, paid_until: null }
    expect(billingStateFromProfile({ ...profile, stripe_canceled: false }, true)).toEqual({ provider: 'stripe', subscriptionActive: false, subscriptionCanceled: false, subscriptionReactivatable: false })
    expect(billingStateFromProfile({ ...profile, stripe_canceled: true }, true)).toEqual({ provider: 'stripe', subscriptionActive: false, subscriptionCanceled: true, subscriptionReactivatable: false })
    // A row read before the column exists renews, as before.
    expect(billingStateFromProfile(profile, true).subscriptionCanceled).toBe(false)
    // The flag speaks for Stripe only: an account whose plan is another provider's keeps its state.
    expect(billingStateFromProfile({ ...profile, stripe_canceled: true, asaas_customer_id: 'cus_a', asaas_subscription_id: 'sub_a' }, true))
      .toEqual({ provider: 'asaas', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false })

    const stripeEnding = { ...base, paidUntil: null, provider: 'stripe', subscriptionCanceled: true } as const
    setLang('pt')
    expect(accountPlanStatus(stripeEnding)).toEqual({ title: 'Membro', state: 'Cartão · Cancelada — membro até 27 out 2031', stateDate: ['Cancelada —', 'membro até 27 out 2031'], detail: null })
    setLang('en')
    expect(accountPlanStatus(stripeEnding).state).toBe('Card · Canceled — member until Oct 27, 2031')
    setLang('es')
    expect(accountPlanStatus(stripeEnding).state).toBe('Tarjeta · Cancelada — miembro hasta 27 oct 2031')
    setLang('pt')
  })

  // A card Patrono clock (patron_until) runs 3 grace days past the period Stripe charged (renews_at). A
  // canceled renewal ends the plan at renews_at: customer.subscription.deleted then writes paid = false,
  // and an account without paid is free whatever its Patrono clock says. Minha assinatura dates it there.
  it('ends a canceled Stripe Patrono with the period Stripe charged, not with the grace days of its clock', () => {
    const patronUntil = new Date(Date.parse(date) + 3 * 24 * 3600_000).toISOString()
    const patronEnding = { ...base, patron: true, patronUntil, paidUntil: null, provider: 'stripe', subscriptionCanceled: true } as const
    setLang('pt')
    expect(accountPlanStatus(patronEnding)).toEqual({ title: 'Patrono', state: 'Cartão · até 27 out 2031', stateDate: ['até 27 out 2031'], detail: null })
    setLang('en')
    expect(accountPlanStatus(patronEnding)).toEqual({ title: 'Patron', state: 'Card · until Oct 27, 2031', stateDate: ['until Oct 27, 2031'], detail: null })
    setLang('es')
    expect(accountPlanStatus(patronEnding)).toEqual({ title: 'Patrono', state: 'Tarjeta · hasta 27 oct 2031', stateDate: ['hasta 27 oct 2031'], detail: null })
    setLang('pt')
    // While it renews, the date is the next charge, as before.
    expect(accountPlanStatus({ ...patronEnding, subscriptionCanceled: false }).state).toBe('Cartão · renova em 27 out 2031')
    // Other Patrono clocks still end on their own date: a one-off PIX period and a canceled PIX Automático.
    expect(accountPlanStatus({ ...patronEnding, provider: 'woovi', subscriptionCanceled: false, paidUntil: date }).state).toBe('PIX avulso · até 30 out 2031')
    expect(accountPlanStatus({ ...patronEnding, provider: 'woovi', paidUntil: date }).state).toBe('PIX Automático · até 30 out 2031')
  })
})

// Card t_fbb18d73: the drawer reads the rail of an account as SQL membership_subscription_rail (0118)
// does for "Minha assinatura": a live PIX Automático authorization first, then a live card
// subscription. A card -> PIX Automático switch (#140) removes the card subscription and leaves
// asaas_canceled = true; "Reativar assinatura" then called asaas-reactivate on a subscription that no
// longer exists ("Não consegui reativar agora"). In production, 19/11 (t_012b46cd): 36 accounts carry
// asaas_customer_id and a Woovi id, 5 of them a live authorization, all read as Asaas before.
describe('the rail of an account that paid by card and by PIX Automático', () => {
  const renewsAt = '2031-10-27T12:00:00Z'
  const asaasLive = { asaas_customer_id: 'cus_a', asaas_subscription_id: 'sub_a', asaas_canceled: false }
  const asaasPaused = { ...asaasLive, asaas_canceled: true, paid_until: renewsAt }
  const wooviLive = { woovi_customer_id: 'cus_w', woovi_subscription_id: 'sub_w', woovi_canceled: false }
  const wooviCanceled = { ...wooviLive, woovi_canceled: true }
  const fromProfile = (row: Record<string, unknown>) =>
    member({ renewsAt, paidUntil: renewsAt, ...billingStateFromProfile(row, true) })
  const planState = () => document.querySelector('.account-plan-state')?.textContent ?? null
  const reactivateButton = () => screen.queryByRole('button', { name: 'Reativar assinatura' })
  const manageButton = () => screen.queryByRole('button', { name: 'Gerenciar assinatura' })

  it.each([
    ['only a live card', asaasLive, { provider: 'asaas', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false }],
    ['only a live PIX Automático', wooviLive, { provider: 'woovi', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false }],
    ['both ids, a live PIX Automático and the card ended by the switch', { ...asaasPaused, ...wooviLive },
      { provider: 'woovi', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false }],
    ['both ids, a live PIX Automático and a card not canceled yet', { ...asaasLive, ...wooviLive },
      { provider: 'woovi', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false }],
    // The production shape of the 5 accounts above: no card subscription id left, the flag false.
    ['an Asaas customer whose PIX Automático is live', { asaas_customer_id: 'cus_a', asaas_canceled: false, ...wooviLive },
      { provider: 'woovi', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false }],
    ['a paused card and no PIX Automático', asaasPaused, { provider: 'asaas', subscriptionActive: false, subscriptionCanceled: false, subscriptionReactivatable: true }],
    // The switch above after the player cancels the PIX Automático: no rail charges, and the card
    // subscription on the profile is the one the switch removed. woovi-checkout replaces the card it
    // finds, so a mandate id on the profile means the card cannot be resumed.
    ['a card ended by the switch next to a canceled PIX Automático', { ...asaasPaused, ...wooviCanceled },
      { provider: 'asaas', subscriptionActive: false, subscriptionCanceled: false, subscriptionReactivatable: false }],
    ['an Asaas customer with no card subscription', { asaas_customer_id: 'cus_a' },
      { provider: 'asaas', subscriptionActive: false, subscriptionCanceled: false, subscriptionReactivatable: false }],
    // A store purchase still comes first, like native_store_platform in SQL.
    ['an App Store purchase next to a live PIX Automático', { apple_original_transaction_id: 'tx', ...wooviLive },
      { provider: 'apple', subscriptionActive: true, subscriptionCanceled: false, subscriptionReactivatable: false }],
  ] as const)('reads %s', (_case, row, state) => {
    expect(billingStateFromProfile(row, true)).toEqual(state)
  })

  it('picks the live rail in the order of membership_subscription_rail', () => {
    const files = readdirSync(resolve(__dirname, '../supabase/migrations')).sort()
    const latest = files.filter((file) => /function public\.membership_subscription_rail\(/
      .test(readFileSync(resolve(__dirname, '../supabase/migrations', file), 'utf8'))).at(-1)!
    const sql = readFileSync(resolve(__dirname, '../supabase/migrations', latest), 'utf8')
    const body = sql.slice(sql.indexOf('function public.membership_subscription_rail('))
    const order = ['woovi', 'asaas', 'abacatepay'].map((p) => body.indexOf(`p.${p}_subscription_id is not null and p.${p}_canceled is not true`))
    expect(order.every((at) => at > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(liveRecurringRail({ ...asaasLive, ...wooviLive, abacatepay_subscription_id: 'ab' })).toBe('woovi')
    expect(liveRecurringRail({ ...asaasLive, abacatepay_subscription_id: 'ab' })).toBe('asaas')
    expect(liveRecurringRail({ abacatepay_subscription_id: 'ab', abacatepay_canceled: null })).toBe('abacatepay')
    expect(liveRecurringRail({ ...asaasPaused, ...wooviCanceled })).toBeNull()
  })

  it('shows the PIX Automático authorization and no Reativar after a card -> PIX Automático switch', () => {
    renderDrawer(fromProfile({ ...asaasPaused, ...wooviLive }), { onManageSubscription: vi.fn() })
    expect(planState()).toBe('PIX Automático · renova em 27 out 2031')
    expect(reactivateButton()).toBeNull()
    expect(manageButton()).not.toBeNull()
  })

  it('shows PIX Automático while the card subscription is not canceled yet', () => {
    renderDrawer(fromProfile({ ...asaasLive, ...wooviLive }), { onManageSubscription: vi.fn() })
    expect(planState()).toBe('PIX Automático · renova em 27 out 2031')
    expect(reactivateButton()).toBeNull()
  })

  it('keeps a live card as it was', () => {
    renderDrawer(fromProfile(asaasLive), { onManageSubscription: vi.fn() })
    expect(planState()).toBe('Cartão · renova em 27 out 2031')
    expect(reactivateButton()).toBeNull()
    expect(manageButton()).not.toBeNull()
  })

  it('still offers Reativar for a paused card with no other rail, and it resumes the card', async () => {
    vi.mocked(reactivateSubscription).mockClear()
    renderDrawer(fromProfile(asaasPaused), { onManageSubscription: vi.fn() })
    expect(planState()).toBe('Cancelada — membro até 27 out 2031')
    fireEvent.click(reactivateButton()!)
    await waitFor(() => expect(reactivateSubscription).toHaveBeenCalledOnce())
  })

  // QA of #201: cancelling the PIX Automático of a card -> PIX Automático switch on "Minha assinatura"
  // (woovi-cancel) left no live rail, and the drawer offered Reativar again on the card subscription
  // the switch had removed: asaas-reactivate answered "Assinatura removida".
  it('offers no Reativar after the player cancels the PIX Automático that replaced the card', () => {
    vi.mocked(reactivateSubscription).mockClear()
    const onManageSubscription = vi.fn()
    renderDrawer(fromProfile({ ...asaasPaused, ...wooviCanceled }), { onManageSubscription })
    expect(planState()).toBe('Cancelada — membro até 27 out 2031')
    expect(reactivateButton()).toBeNull()
    fireEvent.click(manageButton()!)
    expect(onManageSubscription).toHaveBeenCalledOnce()
    expect(reactivateSubscription).not.toHaveBeenCalled()
  })

  it('offers no Reativar to an Asaas customer with no card subscription', () => {
    renderDrawer(fromProfile({ asaas_customer_id: 'cus_a' }), { onManageSubscription: vi.fn() })
    expect(reactivateButton()).toBeNull()
    expect(manageButton()).not.toBeNull()
  })

  // Card #3700: asaas-reactivate answers 409 `access-lapsed` or `access-lifetime` to these, every time.
  // Its calendar is Brasília's (UTC-3): at 23:30 of the 10th there, UTC is already on the 11th.
  describe('a paused card and the end of the access', () => {
    const LATE_ON_THE_10TH = Date.parse('2027-03-11T02:30:00Z')
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(LATE_ON_THE_10TH)
    })
    afterEach(() => { vi.useRealTimers() })
    const reactivatable = (row: Record<string, unknown>, isPaid = true) =>
      billingStateFromProfile({ ...asaasPaused, ...row }, isPaid).subscriptionReactivatable

    it.each([
      ['the access is over', { paid_until: '2027-03-01T12:00:00Z' }, false],
      ['the account is not paid, whatever its date', { paid_until: '2027-04-10T12:00:00Z' }, false],
      ['the access ends later today, on the next day in UTC', { paid_until: '2027-03-11T02:45:00Z' }, true],
      ['the access is for life', { paid_until: LIFETIME_UNTIL }, true],
      ['the Membro and the Patrono are both for life', { paid_until: LIFETIME_UNTIL, patron_until: LIFETIME_UNTIL }, true],
      ['the profile has no end date', { paid_until: null }, true],
      ['the end date does not parse', { paid_until: 'soon' }, true],
    ])('is not resumable when %s', (_case, row, isPaid) => {
      expect(reactivatable(row, isPaid)).toBe(false)
    })

    it.each([
      ['tomorrow, minutes away', { paid_until: '2027-03-11T03:05:00Z' }],
      ['next month', { paid_until: '2027-04-10T12:00:00Z' }],
      ['with the Patrono of a lifetime member', { paid_until: LIFETIME_UNTIL, patron_until: '2027-04-10T12:00:00Z' }],
      ['after a Patrono that is over', { paid_until: '2027-04-10T12:00:00Z', patron_until: '2027-03-01T12:00:00Z' }],
    ])('stays resumable while the access ends %s', (_case, row) => {
      expect(reactivatable(row)).toBe(true)
    })

    it('gives an account without access the offer and the way to its subscription page', () => {
      const row = { ...asaasPaused, paid_until: '2027-03-01T12:00:00Z' }
      const onSeeBenefits = vi.fn()
      const onManageSubscription = vi.fn()
      renderDrawer(authValue({ paidUntil: row.paid_until, ...billingStateFromProfile(row, false) }), { onManageSubscription, onSeeBenefits })
      expect(reactivateButton()).toBeNull()
      fireEvent.click(manageButton()!)
      expect(onManageSubscription).toHaveBeenCalledOnce()
      fireEvent.click(screen.getByRole('button', { name: /^Assinar · / }))
      expect(onSeeBenefits).toHaveBeenCalledOnce()
    })

    it('gives a member whose access ends today the PIX renewal, and a lifetime member the subscription page', () => {
      const today = { ...asaasPaused, paid_until: '2027-03-11T02:45:00Z' }
      const view = renderDrawer(member({ paidUntil: today.paid_until, ...billingStateFromProfile(today, true) }), { onManageSubscription: vi.fn() })
      expect(reactivateButton()).toBeNull()
      expect(screen.getByRole('button', { name: /^Renovar com PIX/ })).toBeTruthy()
      view.unmount()

      const forLife = { ...asaasPaused, paid_until: LIFETIME_UNTIL }
      renderDrawer(member({ paidUntil: LIFETIME_UNTIL, lifetimeMember: true, ...billingStateFromProfile(forLife, true) }), { onManageSubscription: vi.fn() })
      expect(reactivateButton()).toBeNull()
      expect(manageButton()).not.toBeNull()
    })
  })

  // App Store 3.1.1 / Google Play billing (t_1a891cc5): inside the apps a website rail keeps no action
  // of its own and is named by where it was made.
  describe.each(['ios', 'android'] as const)('%s app', (platform) => {
    beforeEach(() => {
      mocks.native = true
      mocks.nativeExperience = true
      mocks.store = platform === 'ios' ? 'apple' : 'google'
    })

    it.each([
      ['a card -> PIX Automático switch', { ...asaasPaused, ...wooviLive }, 'Assinatura feita fora do app · renova em 27 out 2031'],
      ['a paused card', asaasPaused, 'Cancelada — membro até 27 out 2031'],
      ['a live card', asaasLive, 'Assinatura feita fora do app · renova em 27 out 2031'],
    ] as const)('links no website action for %s', (_case, row, state) => {
      renderDrawer(fromProfile(row), { onManageSubscription: vi.fn() })
      expect(planState()).toBe(state)
      expect(reactivateButton()).toBeNull()
      expect(manageButton()).toBeNull()
      expect(screen.queryByRole('button', { name: /cancelar assinatura/i })).toBeNull()
      expect(drawer().textContent).not.toMatch(/pix|cartão|stripe|asaas|woovi|abacate/i)
    })
  })
})

// #842 (follow-up of #817): the actions of the drawer built "base (cause)" by hand, and a call refused
// while the server is down read "(Failed to fetch: backend unavailable)" in every language. They go
// through failureMessage() now, like the sign-in; any other cause keeps its text in parentheses.
describe('an action refused while the server is down', () => {
  const DOWN = 'Failed to fetch: backend unavailable'
  const SENTENCE = 'O servidor está indisponível no momento. Tente de novo daqui a pouco.'
  const storeMember = () => member({ provider: 'apple', subscriptionActive: true, renewsAt: '2031-10-27T12:00:00Z', paidUntil: '2031-10-27T12:00:00Z' })
  const pausedCard = () => member({
    renewsAt: '2031-10-27T12:00:00Z',
    paidUntil: '2031-10-27T12:00:00Z',
    ...billingStateFromProfile({ asaas_customer_id: 'cus_a', asaas_subscription_id: 'sub_a', asaas_canceled: true, paid_until: '2031-10-27T12:00:00Z' }, true),
  })

  it('Reativar says the server is unavailable; another refusal keeps its cause', async () => {
    vi.mocked(reactivateSubscription).mockResolvedValueOnce({ ok: false, error: DOWN })
    const view = renderDrawer(pausedCard(), { onManageSubscription: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: 'Reativar assinatura' }))
    expect(await screen.findByText(`Não consegui reativar agora. ${SENTENCE}`)).toBeTruthy()
    expect(drawer().textContent).not.toContain('Failed to fetch')
    view.unmount()

    vi.mocked(reactivateSubscription).mockResolvedValueOnce({ ok: false, error: 'rate-limited' })
    renderDrawer(pausedCard(), { onManageSubscription: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: 'Reativar assinatura' }))
    expect(await screen.findByText('Não consegui reativar agora. (rate-limited)')).toBeTruthy()
  })

  it('the manage link of a store subscriber says the server is unavailable', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    mocks.manageSubscription.mockResolvedValueOnce({ ok: false, error: DOWN })
    renderDrawer(storeMember())
    fireEvent.click(screen.getByRole('button', { name: 'Gerenciar / cancelar assinatura' }))
    expect(await screen.findByText(`Não consegui abrir o gerenciamento agora. ${SENTENCE}`)).toBeTruthy()
  })

  it('Restaurar compras says the server is unavailable', async () => {
    mocks.native = true
    mocks.nativeExperience = true
    mocks.restoreNativePurchases.mockResolvedValueOnce({ ok: false, error: DOWN })
    renderDrawer(storeMember())
    fireEvent.click(await screen.findByRole('button', { name: 'Restaurar compras' }))
    expect(await screen.findByText(`Não consegui restaurar compras agora. ${SENTENCE}`)).toBeTruthy()
  })

  it('a checkout says the server is unavailable; another refusal keeps its cause, and its own refusals their sentence', async () => {
    mocks.startCheckout.mockResolvedValueOnce({ ok: false, error: DOWN })
    let view = renderDrawer(authValue(), { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })
    expect(await screen.findByText(`Não consegui abrir o pagamento agora. ${SENTENCE}`)).toBeTruthy()
    expect(drawer().textContent).not.toContain('Failed to fetch')
    view.unmount()

    mocks.startCheckout.mockResolvedValueOnce({ ok: false, error: 'rate-limited' })
    view = renderDrawer(authValue(), { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })
    expect(await screen.findByText('Não consegui abrir o pagamento agora. (rate-limited)')).toBeTruthy()
    view.unmount()

    mocks.startCheckout.mockResolvedValueOnce({ ok: false, code: 'billing-store-subscription-active', error: 'Assinatura da loja ativa: mude o plano na loja.' })
    renderDrawer(authValue(), { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } })
    expect(await screen.findByText('Assinatura da loja ativa: mude o plano na loja.')).toBeTruthy()
  })
})

// In the apps the Terms and the Privacy policy open over the drawer. The controls they cover were
// still Tab stops: Shift+Tab out of the document put the focus on a button nobody could see.
describe('account drawer · the legal document holds the focus', () => {
  const closeDocument = () => screen.getByRole('button', { name: 'fechar documento' })
  const legalFrame = () => document.querySelector('.account-legal-frame') as HTMLIFrameElement
  // What a Tab can reach, as a browser counts it: nothing inside an inert box, nothing at -1.
  const tabStops = () => [...drawer().querySelectorAll<HTMLElement>('a[href], button, input, textarea, select, iframe, [tabindex]')]
    .filter((node) => !node.closest('[inert]') && !(node as HTMLButtonElement).disabled && node.tabIndex >= 0)

  async function openTerms(auth: AuthValue) {
    mocks.native = true
    mocks.nativeExperience = true
    renderDrawer(auth)
    await act(async () => {})
    const link = within(drawer()).getAllByRole('link', { name: /Termos/ })[0]
    act(() => link.focus())
    fireEvent.click(link)
    await waitFor(() => expect(document.activeElement).toBe(closeDocument()))
    return link
  }
  const signedOut = () => authValue({ userId: null, email: null, isRegistered: false })

  it('leaves two Tab stops, the close button and the document, and a catch that starts the cycle again', async () => {
    await openTerms(signedOut())
    const stops = tabStops()
    expect(stops.slice(0, 2)).toEqual([closeDocument(), legalFrame()])
    expect(stops).toHaveLength(3)

    // A Tab that leaves the document lands on the last element of the panel, never on the page.
    act(() => stops[2].focus())
    expect(document.activeElement).toBe(closeDocument())
    // Shift+Tab from the close button starts from the catch, right after the document, and the browser
    // itself steps back into it: nothing cancels the key. Firefox traps the next Shift+Tab inside the
    // document when a script puts the focus there.
    const notCancelled = fireEvent.keyDown(closeDocument(), { key: 'Tab', shiftKey: true })
    expect(notCancelled).toBe(true)
    expect(document.activeElement).toBe(stops[2])
    // Once there, a Tab forward out of the document still starts the cycle again.
    act(() => legalFrame().focus())
    act(() => stops[2].focus())
    expect(document.activeElement).toBe(closeDocument())
  })

  it('gives a Shift+Tab out of the document a stop of its own that hands the focus to the close button', async () => {
    // WebKit, and iOS with a keyboard, leave buttons out of the Tab order: a Shift+Tab out of the
    // document skipped the close button and went to the page body, and the next one came back into the
    // document. While the document holds the focus, the stop right before it has a tabindex of its own.
    await openTerms(signedOut())
    act(() => legalFrame().focus())
    const stops = tabStops()
    const frameAt = stops.indexOf(legalFrame())
    const before = stops[frameAt - 1]
    expect(before).toBeTruthy()
    expect(before).not.toBe(closeDocument())
    expect(before.tagName).not.toBe('BUTTON')
    expect(before.getAttribute('tabindex')).toBe('0')

    act(() => before.focus())
    expect(document.activeElement).toBe(closeDocument())
    // Away from the document it leaves the Tab order again, so a Tab from the close button still goes
    // straight into the document.
    expect(tabStops().slice(0, 2)).toEqual([closeDocument(), legalFrame()])
    expect(tabStops()).toHaveLength(3)
  })

  it('makes the sheet and its foot inert only while the document is open, and gives the focus back to the link', async () => {
    const link = await openTerms(signedOut())
    const covered = () => [...drawer().querySelectorAll('.account-sheet, .account-sheet-foot')].map((node) => node.hasAttribute('inert'))
    expect(covered().length).toBeGreaterThan(0)
    expect(new Set(covered())).toEqual(new Set([true]))

    fireEvent.click(closeDocument())
    expect(new Set(covered())).toEqual(new Set([false]))
    await waitFor(() => expect(document.activeElement).toBe(link))
  })

  it('marks the document when a Tab reaches it, and not when a click does', async () => {
    await openTerms(signedOut())
    act(() => legalFrame().focus())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    expect(legalFrame().classList.contains('is-tabbed')).toBe(false)

    act(() => closeDocument().focus())
    fireEvent.keyDown(closeDocument(), { key: 'Tab' })
    // jsdom does not move the focus on a Tab.
    act(() => legalFrame().focus())
    await waitFor(() => expect(legalFrame().classList.contains('is-tabbed')).toBe(true))
    act(() => closeDocument().focus())
    await waitFor(() => expect(legalFrame().classList.contains('is-tabbed')).toBe(false))
  })

  it('lays the document over the panel, after the foot and outside the scroll area', async () => {
    // iOS kept the document inside the touch scroll area, and the member line of the foot painted over
    // the bottom of its ring.
    await openTerms(signedOut())
    const legal = drawer().querySelector('.account-legal-panel')!
    expect(legal.parentElement).toBe(drawer())
    expect(legal.closest('.overlay-sheet-scroll')).toBeNull()
    const foot = drawer().querySelector('.overlay-sheet-footer')!
    expect(foot.compareDocumentPosition(legal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('takes the Tab stop of the scroll area away, where Firefox drew a clipped outline', async () => {
    renderDrawer(authValue())
    await act(async () => {})
    expect(drawer().querySelector('.overlay-sheet-scroll')?.getAttribute('tabindex')).toBe('-1')
  })
})

// The drawer's effects that touch billing run on the transitions of the drawer, the account and the
// purchase, never because the auth provider or App rendered again with new objects or callbacks.
describe('account drawer · billing effects run on their own transitions', () => {
  function drawerFor(auth: AuthValue, props: Partial<Parameters<typeof AccountModal>[0]> = {}) {
    return (
      <AuthCtx.Provider value={auth}>
        <AccountModal open onClose={() => {}} {...props} />
      </AuthCtx.Provider>
    )
  }
  const viewed = () => mocks.trackEvent.mock.calls.filter(([name]) => name === 'account_modal_viewed')
  const deferred = <T,>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((done) => { resolve = done })
    return { promise, resolve }
  }

  it('counts one view per opening, whatever renders happen while it is open', async () => {
    const view = render(drawerFor(authValue()))
    await act(async () => {})
    expect(viewed()).toHaveLength(1)

    view.rerender(drawerFor(authValue({ displayName: 'Outro' }), { onClose: vi.fn() }))
    view.rerender(drawerFor(authValue({ paid: true, provider: 'stripe' }), { onClose: vi.fn() }))
    await act(async () => {})
    expect(viewed()).toHaveLength(1)

    view.rerender(drawerFor(authValue(), { open: false }))
    await act(async () => {})
    expect(viewed()).toHaveLength(1)
    view.rerender(drawerFor(authValue({ paid: true, provider: 'stripe' })))
    await act(async () => {})
    expect(viewed()).toHaveLength(2)
    expect(viewed()[1][1]).toMatchObject({ account_state: 'member' })
  })

  it('keeps one recovery poll across new account objects, with the account that started it', async () => {
    mocks.pendingRecovery = true
    const answer = deferred<{ ok: boolean; paid: boolean }>()
    mocks.syncPendingAsaasCheckout.mockImplementation(() => answer.promise)
    const firstRefresh = vi.fn(async () => true)
    const laterRefresh = vi.fn(async () => true)
    const view = render(drawerFor(authValue({ refreshProfile: firstRefresh })))
    await act(async () => {})
    expect(mocks.syncPendingAsaasCheckout).toHaveBeenCalledTimes(1)

    view.rerender(drawerFor(authValue({ displayName: 'Outro', refreshProfile: laterRefresh })))
    view.rerender(drawerFor(authValue({ displayName: 'Mais um', refreshProfile: laterRefresh })))
    await act(async () => {})
    expect(mocks.syncPendingAsaasCheckout).toHaveBeenCalledTimes(1)

    await act(async () => { answer.resolve({ ok: true, paid: true }) })
    await waitFor(() => expect(mocks.trackMembershipPurchasedOnce).toHaveBeenCalledTimes(1))
    expect(firstRefresh).toHaveBeenCalledTimes(1)
    expect(laterRefresh).not.toHaveBeenCalled()
  })

  it('starts the recovery poll again when the drawer opens again or the account changes', async () => {
    mocks.pendingRecovery = true
    mocks.syncPendingAsaasCheckout.mockImplementation(() => new Promise(() => {}))
    const view = render(drawerFor(authValue()))
    await act(async () => {})
    expect(mocks.syncPendingAsaasCheckout).toHaveBeenCalledTimes(1)

    view.rerender(drawerFor(authValue(), { open: false }))
    view.rerender(drawerFor(authValue()))
    await act(async () => {})
    expect(mocks.syncPendingAsaasCheckout).toHaveBeenCalledTimes(2)

    view.rerender(drawerFor(authValue({ userId: 'user-2' })))
    await act(async () => {})
    expect(mocks.syncPendingAsaasCheckout).toHaveBeenCalledTimes(3)

    // A paid account polls nothing; a signed-out one neither.
    view.rerender(drawerFor(authValue({ userId: 'user-2', paid: true, provider: 'stripe' })))
    view.rerender(drawerFor(authValue({ userId: null, isRegistered: false })))
    await act(async () => {})
    expect(mocks.syncPendingAsaasCheckout).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['plan', { initialCheckoutPlan: { plan: 'lifetime-member' } }],
    ['intent', { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } }],
  ] as const)('opens the %s picked signed out once, when the account arrives with its profile', async (_kind, purchase) => {
    // The guest session already has its id: the sign-in keeps it and only makes the account registered.
    const signedOut = authValue({ email: null, isRegistered: false })
    const view = render(drawerFor(signedOut, purchase))
    await act(async () => {})
    view.rerender(drawerFor({ ...signedOut }, purchase))
    await act(async () => {})
    expect(mocks.startCheckout).not.toHaveBeenCalled()

    // The account arrives with its profile already read: the purchase opens now.
    view.rerender(drawerFor(authValue(), purchase))
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledTimes(1))
    view.rerender(drawerFor(authValue({ displayName: 'Outro' }), { ...purchase, onClose: vi.fn() }))
    await act(async () => {})
    expect(mocks.startCheckout).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['plan', { initialCheckoutPlan: { plan: 'lifetime-member' } }],
    ['intent', { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } }],
  ] as const)('waits for the profile before it opens the %s, then opens it once', async (_kind, purchase) => {
    const view = render(drawerFor(authValue({ userId: null, email: null, isRegistered: false }), purchase))
    await act(async () => {})

    view.rerender(drawerFor(authValue({ paidResolved: false }), purchase))
    view.rerender(drawerFor(authValue({ paidResolved: false, displayName: 'Outro' }), purchase))
    await act(async () => {})
    expect(mocks.startCheckout).not.toHaveBeenCalled()

    view.rerender(drawerFor(authValue(), purchase))
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledTimes(1))
    view.rerender(drawerFor(authValue({ displayName: 'Outro' }), purchase))
    await act(async () => {})
    expect(mocks.startCheckout).toHaveBeenCalledTimes(1)
  })

  it('opens the purchase of a signed-in account once, however often the drawer renders', async () => {
    const purchase = { initialCheckoutIntent: { method: 'pix', cycle: 'monthly' } } as const
    const view = render(drawerFor(authValue(), purchase))
    await waitFor(() => expect(mocks.startCheckout).toHaveBeenCalledTimes(1))
    for (const displayName of ['Outro', 'Mais um']) {
      view.rerender(drawerFor(authValue({ displayName }), { ...purchase, onClose: vi.fn() }))
      await act(async () => {})
    }
    expect(mocks.startCheckout).toHaveBeenCalledTimes(1)
  })
})
