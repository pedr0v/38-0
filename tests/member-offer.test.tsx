// @vitest-environment jsdom
//
// The in-place member offer (design 2E). It must sell the real plans at the real prices, start the
// checkout of the selected plan in one tap, keep the native build on the store purchase only, and
// open by itself only once at the end of a free Daily Challenge run.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetEngineScheduleForTests } from '../src/engineSchedule'
import { closeSeason7, SEASON_7_EVE, setCreateLockClock } from './season7'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { MemberOffer } from '../src/components/MemberOffer'
import type { MemberCallPromise } from '../src/memberCallPrice'
import { claimDailyRetryAutoOffer, claimDailyRetryOffer, noteDailyChallengeFinished, resetDailyRetryOfferForTests } from '../src/memberOffer'
import { REMOTE_FLAGS_OVERRIDE_KEY, resetRemoteFlagsForTests } from '../src/remoteFlags'
import type { SeasonState, UserMatch } from '../src/engine/season'
import type { GameConfig } from '../src/screens/Home'
import { dollarPricePeriodLabel, pricePeriodLabel, type MembershipPromoStatus } from '../src/membershipTiers'
import { toSubscriptionStatus } from '../src/membershipManage'
import nativeStoreProducts from '../src/nativeStoreProducts.json'
import { emptyCareer, writeTrophyRoom } from '../src/records'
import { resetWelcomeBackForTests } from '../src/useWelcomeBack'
import { setLang } from '../src/i18n'
import { contrastRatio, createCssResolver } from './css-computed'
import { declarations, parseRules } from './css-rules'

const billingMocks = vi.hoisted(() => ({
  configured: true,
  annual: true,
  pix: true,
  wooviPix: true,
  pixRecurring: true,
  brazil: true,
  // The card rail that sells the campaign plans: Asaas in Brazil, Stripe elsewhere.
  offerCard: true,
  promos: [] as unknown[],
  promoStatus: vi.fn(),
}))

const nativeBillingMocks = vi.hoisted(() => ({ configured: false }))

// The read of the last plan of an account that was a member (`membership_subscription_status`).
const manageMocks = vi.hoisted(() => ({ status: vi.fn() }))

vi.mock('../src/membershipManage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/membershipManage')>()),
  fetchSubscriptionStatus: manageMocks.status,
}))

// Spread the real module so the pure price helpers stay genuine. Only the market gates change.
vi.mock('../src/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billing')>()),
  billingConfigured: () => billingMocks.configured,
  annualBillingAvailable: () => billingMocks.annual,
  pixAvailable: () => billingMocks.pix,
  wooviPixAvailable: () => billingMocks.wooviPix,
  pixRecurringAvailable: () => billingMocks.pixRecurring,
  isBrazilBillingHost: () => billingMocks.brazil,
  asaasCardOffersAvailable: () => billingMocks.brazil && billingMocks.offerCard,
  stripeCardOffersAvailable: () => !billingMocks.brazil && billingMocks.offerCard,
  fetchMembershipPromoStatus: billingMocks.promoStatus,
  // Like the real one: the currency by country, the period in the language of the player.
  priceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => billingMocks.brazil
    ? `${cycle === 'annual' ? 'R$90' : 'R$10'}${pricePeriodLabel(cycle)}`
    : `${cycle === 'annual' ? 'US$45' : 'US$5'}${dollarPricePeriodLabel(cycle)}`,
}))

vi.mock('../src/nativeBilling', () => ({
  nativeBillingConfigured: () => nativeBillingMocks.configured,
  nativePatronBillingConfigured: () => nativeBillingMocks.configured,
  nativePriceLabel: vi.fn(async (cycle: 'monthly' | 'annual') => cycle === 'annual' ? 'R$ 119,90' : 'R$ 14,90'),
}))

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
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
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    favoriteClub: null,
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
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
    ...overrides,
  }
}

// The app gives the offer both checkouts: by intent and by plan key. `planCheckout: false` is a
// host without the second one.
function renderOffer(
  surface: string,
  extra: { season?: SeasonState; config?: GameConfig; auth?: Partial<AuthValue>; planCheckout?: boolean; promised?: MemberCallPromise } = {},
) {
  const { auth, planCheckout = true, ...run } = extra
  const onCheckout = vi.fn()
  const onCheckoutPlan = vi.fn()
  const onClose = vi.fn()
  const onSeeAllPlans = vi.fn()
  const view = render(
    <AuthCtx.Provider value={authValue(auth)}>
      <MemberOffer
        surface={surface}
        {...run}
        onCheckout={onCheckout}
        onCheckoutPlan={planCheckout ? onCheckoutPlan : undefined}
        onClose={onClose}
        onSeeAllPlans={onSeeAllPlans}
      />
    </AuthCtx.Provider>,
  )
  return { ...view, onCheckout, onCheckoutPlan, onClose, onSeeAllPlans }
}

/**
 * The campaign rows as `fetchMembershipPromoStatus` returns them, in a window open around now.
 * `memberYear` changes the member year row.
 */
function blackFridayRows(memberYear: Partial<MembershipPromoStatus> = {}): MembershipPromoStatus[] {
  const open = {
    remaining: 999_000,
    startsAt: new Date(Date.now() - 3_600_000).toISOString(),
    endsAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    active: true,
  }
  return [
    { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, amountUsd: 29, renewalUsd: 45, ...open, ...memberYear },
    { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, amountUsd: 89, renewalUsd: 180, ...open },
    { key: 'black-2026-patron-upgrade', tier: 'patron', amountBrl: 15, amountUsd: 7, renewalUsd: 15, ...open },
  ]
}

/** Waits until the offer on screen holds the campaign status the server sent. */
async function campaignStatusRead() {
  await waitFor(() => expect(billingMocks.promoStatus).toHaveBeenCalled())
  await act(async () => { await billingMocks.promoStatus.mock.results[0].value })
}

function annualTile(): HTMLElement {
  return plans().querySelector('[data-plan="annual"]') as HTMLElement
}

function pixYearTile(): HTMLElement {
  return plans().querySelector('[data-plan="pix-annual"]') as HTMLElement
}

function ctaClicks(gtag: ReturnType<typeof vi.fn>) {
  return gtag.mock.calls.filter(([, name]) => name === 'membership_cta_clicked').map(([, , payload]) => payload)
}

function plans(): HTMLElement {
  return screen.getByRole('radiogroup', { name: 'Planos de membro' })
}

/** The names on the plan tiles, in order. */
function planNames(): string[] {
  return [...document.querySelectorAll('.member-plan-name strong')].map((node) => node.textContent ?? '')
}

// The advance of the Anton glyphs of the button texts, in font units of 2048 per em
// (public/fonts/anton-latin.woff2). Anton has no ★ and no →: the system font draws them, and each is
// 1em wide in Chrome and in Safari on macOS.
const ANTON_ADVANCE: Record<string, number> = {
  A: 994, B: 980, C: 971, D: 1010, E: 843, F: 817, G: 993, H: 1022, I: 464, J: 955, K: 967, L: 814, M: 1528,
  N: 1020, O: 996, P: 967, Q: 1011, R: 976, S: 945, T: 810, U: 970, V: 961, W: 1458, X: 991, Y: 914, Z: 840,
  0: 1012, 1: 677, 2: 1012, 3: 1012, 4: 1012, 5: 1012, 6: 1012, 7: 1012, 8: 1012, 9: 1012,
  Á: 994, Ã: 994, Ç: 971, É: 843, Í: 464, Ñ: 1020, Ó: 996, Ú: 970, $: 946, '·': 480, ' ': 480,
}

/** The width of an uppercase Anton text, in em. The browser kerns it up to 0.02em tighter. */
function antonWidth(text: string): number {
  return [...text.toUpperCase()].reduce((sum, glyph) => {
    if (glyph === '★' || glyph === '→') return sum + 1
    if (!(glyph in ANTON_ADVANCE)) throw new Error(`No Anton advance for "${glyph}": read it from the font file and add it.`)
    return sum + ANTON_ADVANCE[glyph] / 2048
  }, 0)
}

/** A px length, a vw length, the fit-to-width calc of the offer button or a clamp of them, in px. */
function lengthAt(value: string, viewport: number): number {
  const clamp = value.match(/^clamp\((.+?), (.+), (.+?)\)$/)
  if (clamp) return Math.min(Math.max(lengthAt(clamp[1], viewport), lengthAt(clamp[2], viewport)), lengthAt(clamp[3], viewport))
  const fit = value.match(/^calc\(\(100vw - ([\d.]+)px\) \/ ([\d.]+)\)$/)
  if (fit) return (viewport - Number(fit[1])) / Number(fit[2])
  const simple = value.match(/^([\d.]+)(px|vw)$/)
  if (!simple) throw new Error(`Unsupported length: ${value}`)
  return simple[2] === 'vw' ? Number(simple[1]) * viewport / 100 : Number(simple[1])
}

function match(us: number, them: number): UserMatch {
  return { opponent: 1, home: true, score: { homeGoals: us, awayGoals: them }, scorers: [], oppScorers: [], events: [], label: 'Rodada 1' }
}

// The texts that sell the tiers follow the dates of season 7 (src/membershipCompetitions.ts). This
// file reads them in season 6, whatever the day it runs; the two dates are in
// tests/libertadores-member-cup.test.tsx.
beforeEach(async () => {
  await closeSeason7()
  await setCreateLockClock(SEASON_7_EVE)
})
afterEach(async () => {
  resetEngineScheduleForTests()
  await setCreateLockClock(null)
  // A test that puts this device in an arm of the second-attempt test leaves none behind.
  localStorage.removeItem(REMOTE_FLAGS_OVERRIDE_KEY)
  resetRemoteFlagsForTests()
  resetDailyRetryOfferForTests()
})

beforeEach(() => {
  setLang('pt')
  delete (window as unknown as { gtag?: unknown }).gtag
  billingMocks.configured = true
  billingMocks.annual = true
  billingMocks.pix = true
  billingMocks.wooviPix = true
  billingMocks.pixRecurring = true
  billingMocks.brazil = true
  billingMocks.offerCard = true
  billingMocks.promos = []
  billingMocks.promoStatus.mockReset()
  billingMocks.promoStatus.mockImplementation(async () => billingMocks.promos)
  nativeBillingMocks.configured = false
  manageMocks.status.mockReset()
  manageMocks.status.mockImplementation(async () => null)
  resetWelcomeBackForTests()
})

describe('in-place member offer', () => {
  it('opens with PIX Automático first and selected, then annual, monthly and one-time PIX, at the prices of the code', () => {
    renderOffer('multiplayer_private_room')
    const dialog = screen.getByRole('dialog', { name: 'Sala privada só com quem você chamar.' })
    const radios = within(plans()).getAllByRole('radio')

    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['pix-recurring', 'annual', 'monthly', 'pix'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
    expect(within(radios[0]).getByText('PIX Automático')).toBeTruthy()
    expect(radios[0].querySelector('.member-plan-price')?.textContent).toBe('R$10/mês')
    // No plan left the offer, and the yearly card plan keeps its free-months badge.
    expect(within(radios[1]).getByText('R$90')).toBeTruthy()
    expect(within(radios[1]).getByText('3 meses grátis')).toBeTruthy()
    expect(within(radios[2]).getByText('R$10')).toBeTruthy()
    expect(within(radios[3]).getByText('R$12')).toBeTruthy()
    expect(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' })).toBeTruthy()
    expect(screen.getByText('PIX Automático · renova todo mês · cancela quando quiser')).toBeTruthy()
    // The gains come from the free × member table of the membership page.
    const gains = within(dialog).getAllByRole('definition').map((node) => node.textContent)
    expect(gains).toEqual(['+ Champions, Libertadores…', '2 tentativas', 'zero'])
  })

  it('opens with the one-time PIX first and selected where PIX Automático is not sold', () => {
    billingMocks.pixRecurring = false
    const { onCheckout } = renderOffer('multiplayer_private_room')
    const radios = within(plans()).getAllByRole('radio')

    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['pix', 'annual', 'monthly'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    fireEvent.click(screen.getByRole('button', { name: '★ Pagar R$12 no PIX →' }))
    expect(onCheckout).toHaveBeenLastCalledWith({ method: 'pix', cycle: 'monthly' })
  })

  it('takes the focus on a click, which Safari does not give a button: the purchase sheets hand it back there', () => {
    const { onCheckout } = renderOffer('multiplayer_private_room')
    let focusedAtPurchase: Element | null = null
    onCheckout.mockImplementation(() => { focusedAtPurchase = document.activeElement })
    const cta = document.querySelector<HTMLButtonElement>('.member-offer-cta')!
    ;(document.activeElement as HTMLElement | null)?.blur()
    // A click alone, as Safari sends it: no focus first.
    fireEvent.click(cta)
    expect(onCheckout).toHaveBeenCalledTimes(1)
    // The drawer the purchase opens takes what has the focus then as the control to give it back to.
    expect(focusedAtPurchase).toBe(cta)
    expect(document.activeElement).toBe(cta)
  })

  it('keeps the yearly card plan first and selected on Brazilian billing without PIX', () => {
    billingMocks.pix = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    renderOffer('multiplayer_private_room')
    const radios = within(plans()).getAllByRole('radio')

    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['annual', 'monthly'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(screen.getByRole('button', { name: '★ Assinar anual · R$90 →' })).toBeTruthy()
  })

  // "Mensal R$10/mês" beside "PIX Automático R$10/mês" read as the same plan listed twice, and a
  // tile shows no detail line to tell them apart.
  it.each([
    ['pt', ['PIX Automático', 'Anual (cartão)', 'Mensal (cartão)', 'PIX avulso']],
    ['en', ['PIX Automático', 'Yearly (card)', 'Monthly (card)', 'One-time PIX']],
    ['es', ['PIX Automático', 'Anual (tarjeta)', 'Mensual (tarjeta)', 'PIX por única vez']],
  ] as const)('names the card in the card plans listed beside a PIX plan, in %s', (lang, names) => {
    setLang(lang)
    renderOffer('multiplayer_private_room')

    expect(planNames()).toEqual(names)
    // A phone tile holds a name of up to 17 characters on one line at 320 px (measured in a
    // browser). A longer name needs a new measurement before it ships.
    for (const name of planNames()) expect(name.length).toBeLessThanOrEqual(17)
  })

  it.each([
    ['with the one-time PIX only', { pixRecurring: false }, ['PIX avulso', 'Anual (cartão)', 'Mensal (cartão)']],
    // No PIX plan on the list: every plan is a card plan, and the names stay as they were.
    ['on Brazilian billing without PIX', { pix: false, wooviPix: false, pixRecurring: false }, ['Anual', 'Mensal']],
    ['outside Brazil', { brazil: false, pix: false, wooviPix: false, pixRecurring: false }, ['Anual', 'Mensal']],
  ] as const)('names the card only beside a PIX plan: %s', (_market, gates, names) => {
    Object.assign(billingMocks, gates)
    renderOffer('multiplayer_private_room')

    expect(planNames()).toEqual(names)
  })

  it('starts the checkout of the selected plan in one tap and says if the player kept the plan the offer opened with', () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout } = renderOffer('multiplayer_private_room')
    const clicks = () => gtag.mock.calls.filter(([, name]) => name === 'membership_cta_clicked').map(([, , payload]) => payload)

    fireEvent.click(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }))
    expect(onCheckout).toHaveBeenLastCalledWith({ method: 'pix-recurring', cycle: 'monthly' })
    expect(clicks()).toHaveLength(1)
    expect(clicks()[0]).toEqual(expect.objectContaining({
      surface: 'member_offer',
      offer_surface: 'multiplayer_private_room',
      action: 'subscribe',
      method: 'pix-recurring',
      cycle: 'monthly',
      offer_version: 'in-place-1e',
      preselected: true,
    }))

    fireEvent.click(within(plans()).getByRole('radio', { name: /Anual/ }))
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar anual · R$90 →' }))
    expect(onCheckout).toHaveBeenLastCalledWith({ method: 'card', cycle: 'annual' })
    expect(clicks()[1]).toEqual(expect.objectContaining({ method: 'card', cycle: 'annual', preselected: false }))

    fireEvent.click(within(plans()).getByRole('radio', { name: /PIX avulso/ }))
    fireEvent.click(screen.getByRole('button', { name: '★ Pagar R$12 no PIX →' }))
    expect(onCheckout).toHaveBeenLastCalledWith({ method: 'pix', cycle: 'monthly' })
    expect(screen.getByText('PIX · pagamento único · não renova sozinho')).toBeTruthy()
    expect(clicks()[2]).toEqual(expect.objectContaining({ method: 'pix', preselected: false }))

    // Back on the plan the offer opened with: the purchase is the preselected plan again.
    fireEvent.click(within(plans()).getByRole('radio', { name: /PIX Automático/ }))
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }))
    expect(clicks()[3]).toEqual(expect.objectContaining({ method: 'pix-recurring', preselected: true }))
  })

  it('keeps the plans, the price of the selected plan and the button in the fixed footer on the website', () => {
    renderOffer('multiplayer_private_room')
    const footer = document.querySelector('.overlay-sheet-footer') as HTMLElement
    const scroll = document.querySelector('.overlay-sheet-scroll') as HTMLElement

    expect(within(footer).getByRole('radiogroup', { name: 'Planos de membro' })).toBeTruthy()
    expect(within(footer).getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' })).toBeTruthy()
    expect(within(scroll).queryByRole('radiogroup')).toBeNull()
    // Four plans make two rows of two. Three plans keep one row.
    expect(plans().classList.contains('member-plans--pairs')).toBe(true)
    cleanup()

    billingMocks.pixRecurring = false
    renderOffer('multiplayer_private_room')
    expect(plans().classList.contains('member-plans--pairs')).toBe(false)
  })

  it('shows a close button with a 44px target on a phone too', () => {
    const { onClose } = renderOffer('multiplayer_private_room')
    const rules = parseRules(readFileSync(resolve(process.cwd(), 'src/components/MemberOffer.css'), 'utf8'))
      .filter((rule) => rule.selector === '.member-offer-x')
    const declared = (media: boolean) => rules.filter((rule) => !!rule.media === media).flatMap((rule) => declarations(rule.body))

    // The base rule gives the target; the phone rule must not hide it or shrink it.
    expect(declared(false)).toEqual(expect.arrayContaining([
      { property: 'width', value: '44px' },
      { property: 'height', value: '44px' },
    ]))
    expect(declared(true).filter(({ property }) => ['display', 'visibility', 'width', 'height', 'opacity'].includes(property))).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Fechar oferta' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('draws the focus ring of the close button inside the button, on the strip and on a phone', () => {
    const sheet = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
    const rules = parseRules(sheet('src/components/MemberOffer.css'))
    const value = (selector: string, property: string, phone: boolean) => rules
      .filter((rule) => rule.selector === selector && (rule.media?.includes('max-width: 640px') ?? false) === phone)
      .flatMap((rule) => declarations(rule.body))
      .find((declaration) => declaration.property === property)?.value
    const RING = '.member-offer-x:focus-visible'

    // The strip is as tall as the button: 2px outside it is the paper, or past the edge of the modal.
    expect(value('.member-offer-strip', 'min-height', false)).toBe(value('.member-offer-x', 'height', false))
    expect(value(RING, 'outline', false)).toBe('3px solid currentColor')
    // 3px of ring and 2px of strip around it.
    expect(value(RING, 'outline-offset', false)).toBe('-5px')
    // On a phone the button sits in the top right corner of the sheet, which clips past its edges: a
    // ring around the button lost its top and right sides. It stays inside, as on the strip.
    expect(value(RING, 'outline-offset', true)).toBeUndefined()
    expect(value('.member-offer-x', 'top', true)).toBe('0')

    const sheets = ['src/index.css', 'src/components/memberRoles.css', 'src/components/MemberOffer.css'].map(sheet)
    for (const theme of ['light', 'dark']) for (const daily of ['', ' member-offer--daily']) {
      document.documentElement.dataset.theme = theme
      document.body.innerHTML = `<div class="member-offer${daily}"><header class="member-offer-strip"><button class="member-offer-x">✕</button></header></div>`
      const css = createCssResolver(sheets, { width: 1366 })
      const ring = css.textColor(document.querySelector('.member-offer-x')!)
      const strip = css.background(document.querySelector('.member-offer-strip')!).color
      expect(contrastRatio(ring, strip), `${theme}${daily}`).toBeGreaterThanOrEqual(3)
    }
    delete document.documentElement.dataset.theme
    document.body.innerHTML = ''
  })

  it('keeps the button text of a phone on one line from 320px up, in the three languages', () => {
    const rules = parseRules(readFileSync(resolve(process.cwd(), 'src/components/MemberOffer.css'), 'utf8'))
    const declared = (selector: string, property: string, phone: boolean) => rules
      .filter((rule) => rule.selector === selector && (rule.media?.includes('max-width: 640px') ?? false) === phone)
      .flatMap((rule) => declarations(rule.body))
      .filter((declaration) => declaration.property === property)
      .at(-1)?.value ?? ''
    const buttonText = () => document.querySelector('.member-offer-cta')?.textContent ?? ''

    // Every button text of the Brazilian offer: each plan in each language, and the Daily replay.
    const texts: Array<{ lang: string; text: string }> = []
    for (const lang of ['pt', 'en', 'es'] as const) {
      setLang(lang)
      renderOffer('multiplayer_private_room')
      for (const radio of screen.getAllByRole('radio')) {
        fireEvent.click(radio)
        texts.push({ lang, text: buttonText() })
      }
      cleanup()
      renderOffer('daily_retry_auto')
      texts.push({ lang, text: buttonText() })
      cleanup()
    }
    expect(texts).toHaveLength(15)
    // The longest one is the Spanish text of the plan the offer opens with. Chrome measures it at 17.55em.
    const longest = Math.max(...texts.map(({ text }) => antonWidth(text)))
    expect(antonWidth('★ Suscribirse con PIX Automático · R$10 →')).toBe(longest)
    expect(longest).toBeGreaterThan(17.55)
    expect(longest).toBeLessThan(17.57)

    // The room for the text: the screen without the footer padding, the border and the button padding.
    const side = parseFloat(declared('.member-offer-foot', 'padding', true).split(' ')[1])
      + parseFloat(declared('.member-offer-cta', 'border', false))
      + parseFloat(declared('.member-offer-cta', 'padding', true).split(' ')[1])
    const room = (viewport: number) => viewport - 2 * side
    const fontSize = (viewport: number) => lengthAt(declared('.member-offer-cta', 'font-size', true), viewport)

    const wrapped = [320, 360, 390].flatMap((viewport) => texts
      .filter(({ text }) => antonWidth(text) * fontSize(viewport) > room(viewport))
      .map(({ lang, text }) => `${lang} at ${viewport}px: ${text}`))
    expect(wrapped).toEqual([])
    // On every phone width the longest text leaves 8px for a device that draws the text wider.
    for (let viewport = 320; viewport <= 640; viewport++) {
      expect(room(viewport) - longest * fontSize(viewport), `${viewport}px`).toBeGreaterThanOrEqual(8)
    }
    // Below 320px a text may need two lines: they come out even, never with the arrow alone.
    expect(declared('.member-offer-cta', 'text-wrap', false)).toBe('balance')
  })

  it('logs the offer view once with the surface, the variant and the offer version', () => {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    renderOffer('multiplayer_euro')

    const views = gtag.mock.calls.filter(([, name]) => name === 'membership_offer_viewed')
    expect(views).toHaveLength(1)
    expect(views[0][2]).toEqual(expect.objectContaining({
      surface: 'multiplayer_euro',
      offer_variant: 'multiplayer_competitions',
      offer_version: 'in-place-1e',
    }))
  })

  it('closes on "Agora não" and on Escape, and opens every plan on "Ver todos os planos"', () => {
    const { onClose, onSeeAllPlans } = renderOffer('filled_ad')

    fireEvent.click(screen.getByRole('button', { name: 'Ver todos os planos →' }))
    expect(onSeeAllPlans).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Agora não' }))
    expect(onClose).toHaveBeenCalledOnce()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('sells the monthly card plan only where PIX and the annual plan are not sold', () => {
    billingMocks.brazil = false
    billingMocks.annual = false
    billingMocks.pix = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    const { onCheckout } = renderOffer('ad_slot')

    expect(within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('data-plan'))).toEqual(['monthly'])
    expect(within(plans()).getByRole('radio').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar mensal · US$5 →' }))
    expect(onCheckout).toHaveBeenCalledWith({ method: 'card', cycle: 'monthly' })
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/PIX/)
  })

  it('shows the Daily result and the replay button after a free Daily run', () => {
    const season = { phase: 'eliminated', history: [match(2, 0), match(1, 1), match(0, 1)] } as unknown as SeasonState
    const config = { daily: 412, teamName: 'QA XI', league: 'english', mode: 'roundRobin' } as GameConfig
    renderOffer('daily_retry_auto', { season, config })

    const dialog = screen.getByRole('dialog', { name: 'Segunda tentativa no Desafio do Dia. Hoje.' })
    expect(within(dialog).getByText('Desafio do Dia #412 · fim de campanha')).toBeTruthy()
    expect(within(dialog).getByText('1-1-1')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '★ Virar membro e jogar de novo →' })).toBeTruthy()
  })

  it('keeps the native offer on the store purchase: store prices, no PIX, no card and no Patrono', async () => {
    nativeBillingMocks.configured = true
    billingMocks.pix = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    const { onCheckout } = renderOffer('multiplayer_private_room')

    const buy = screen.getByRole('button', { name: '★ Assinar anual →' })
    expect((buy as HTMLButtonElement).disabled).toBe(true)
    await waitFor(() => expect((buy as HTMLButtonElement).disabled).toBe(false))
    expect(buy.textContent).toBe('★ Assinar anual · R$ 119,90 →')
    expect(within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('data-plan'))).toEqual(['annual', 'monthly'])
    expect(within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(planNames()).toEqual(['Anual', 'Mensal'])
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/pix|cart[aã]o|card|stripe|patrono|patron/i)
    // The store plans stay in the body, above the store terms that name the price "shown above".
    const scroll = document.querySelector('.overlay-sheet-scroll') as HTMLElement
    expect(within(scroll).getByRole('radiogroup', { name: 'Planos de membro' })).toBeTruthy()
    expect(plans().compareDocumentPosition(scroll.querySelector('.subscription-disclosure') as Element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(buy)
    expect(onCheckout).toHaveBeenCalledWith({ method: 'card', cycle: 'annual' })
  })

  it('never lists a PIX plan in the store builds, even with the PIX rails switched on', async () => {
    // billing.ts already answers false for every PIX gate in a store build. This keeps the plan
    // list on the store plans should a gate ever answer true there.
    nativeBillingMocks.configured = true
    renderOffer('multiplayer_private_room')

    await waitFor(() => expect(screen.getByRole('button', { name: '★ Assinar anual · R$ 119,90 →' })).toBeTruthy())
    expect(within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('data-plan'))).toEqual(['annual', 'monthly'])
    // The store sells no card plan either: the names carry no payment method.
    expect(planNames()).toEqual(['Anual', 'Mensal'])
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/pix|cart[aã]o|card/i)
  })

  it('says so when billing is not configured, and still links to the full page', () => {
    billingMocks.configured = false
    const { onSeeAllPlans } = renderOffer('multiplayer_private_room')

    expect(screen.getByText('A assinatura não está disponível neste ambiente.')).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Ver todos os planos →' }))
    expect(onSeeAllPlans).toHaveBeenCalledOnce()
  })
})

describe('in-place member offer with the Black Friday member year open', () => {
  it('puts the campaign year in one PIX on the yearly tile, still opens on PIX Automático and sells the year by its plan key', async () => {
    billingMocks.promos = blackFridayRows()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_private_room')

    await waitFor(() => expect(pixYearTile()?.querySelector('.member-plan-price b')?.textContent).toBe('R$59'))
    expect(pixYearTile().querySelector('.member-plan-was')?.textContent).toBe('R$90')
    expect(pixYearTile().querySelector('.member-plan-tag')?.textContent).toBe('Black Friday')
    // The campaign changes one tile: the yearly card plan gives its place to the year in one PIX
    // (t_98c1393c). The order and the plan the offer opens on stay; the card year is a row of the
    // plans page.
    const radios = within(plans()).getAllByRole('radio')
    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['pix-recurring', 'pix-annual', 'monthly', 'pix'])
    expect(planNames()).toEqual(['PIX Automático', 'Anual no PIX', 'Mensal (cartão)', 'PIX avulso'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
    expect(radios[0].querySelector('.member-plan-price')?.textContent).toBe('R$10/mês')
    expect(document.querySelectorAll('.member-plan-was')).toHaveLength(1)
    expect(annualTile()).toBeNull()
    expect(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' })).toBeTruthy()

    fireEvent.click(pixYearTile())
    expect(screen.getByText('PIX · 1 ano, pagamento único · não renova sozinho')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '★ Pagar R$59 no PIX →' }))

    // The year is sold by its plan key, never by an intent at the full price.
    expect(onCheckoutPlan).toHaveBeenCalledOnce()
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'black-2026-member-annual-pix' })
    expect(onCheckout).not.toHaveBeenCalled()
    expect(ctaClicks(gtag)).toHaveLength(1)
    expect(ctaClicks(gtag)[0]).toEqual(expect.objectContaining({
      surface: 'member_offer',
      action: 'black_friday_cta',
      plan: 'black-2026-member-annual-pix',
      method: 'pix',
      cycle: 'annual',
      preselected: false,
      offer_version: 'in-place-1e',
      offer_surface: 'multiplayer_private_room',
    }))

    // The other plans keep their own price and checkout.
    fireEvent.click(within(plans()).getByRole('radio', { name: /PIX Automático/ }))
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }))
    expect(onCheckout).toHaveBeenCalledWith({ method: 'pix-recurring', cycle: 'monthly' })
    expect(onCheckoutPlan).toHaveBeenCalledOnce()
  })

  // Lead's rule (17/11): the player sees in the picker the price the call promised. A call that
  // printed the campaign price opens the offer with the campaign year selected; a call without a
  // price keeps the opening plan of the market (the test above). The year it opens on is the PIX
  // one: of the players who opened the card year already selected, almost none paid (t_98c1393c).
  it('opens with the campaign year in one PIX selected for a player whose call showed its price, and sells it in one tap', async () => {
    billingMocks.promos = blackFridayRows()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_private_room', { promised: 'black-friday' })

    await waitFor(() => expect(pixYearTile()?.getAttribute('aria-checked')).toBe('true'))
    // The list and its order stay: only the selected tile changes.
    const radios = within(plans()).getAllByRole('radio')
    expect(radios.map((radio) => radio.getAttribute('data-plan'))).toEqual(['pix-recurring', 'pix-annual', 'monthly', 'pix'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false'])
    expect(pixYearTile().querySelector('.member-plan-price b')?.textContent).toBe('R$59')
    expect(screen.queryByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' })).toBeNull()
    expect(screen.getByText('PIX · 1 ano, pagamento único · não renova sozinho')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/Cartão · R\$59/)

    fireEvent.click(screen.getByRole('button', { name: '★ Pagar R$59 no PIX →' }))
    expect(onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-pix' }]])
    expect(onCheckout).not.toHaveBeenCalled()
    // The plan bought is the plan the offer opened with.
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ action: 'black_friday_cta', plan: 'black-2026-member-annual-pix', method: 'pix', preselected: true })])

    // Any other plan stays one tap away, and is no longer the opening one.
    fireEvent.click(within(plans()).getByRole('radio', { name: /PIX Automático/ }))
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }))
    expect(onCheckout.mock.calls).toEqual([[{ method: 'pix-recurring', cycle: 'monthly' }]])
    expect(ctaClicks(gtag)[1]).toEqual(expect.objectContaining({ action: 'subscribe', method: 'pix-recurring', preselected: false }))
  })

  // Without the Woovi PIX the offer has no year in one PIX: the yearly card plan keeps the campaign
  // price, and a call that printed it still opens there, sold through the card checkout (#101).
  it('keeps the campaign year on the card where the PIX rail is off, and opens on it after a call that showed its price', async () => {
    Object.assign(billingMocks, { wooviPix: false, pixRecurring: false })
    billingMocks.promos = blackFridayRows()
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_private_room', { promised: 'black-friday' })

    await waitFor(() => expect(annualTile()?.getAttribute('aria-checked')).toBe('true'))
    expect(pixYearTile()).toBeNull()
    expect(annualTile().querySelector('.member-plan-price b')?.textContent).toBe('R$59')
    expect(annualTile().querySelector('.member-plan-was')?.textContent).toBe('R$90')
    expect(screen.getByText('Cartão · R$59 no 1º ano, depois R$90/ano · cancela quando quiser')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar anual · R$59 →' }))
    expect(onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-card' }]])
    expect(onCheckout).not.toHaveBeenCalled()
  })

  it('opens with the campaign year in dollars selected outside Brazil when the call showed its price', async () => {
    Object.assign(billingMocks, { brazil: false, annual: false, pix: false, wooviPix: false, pixRecurring: false })
    billingMocks.promos = blackFridayRows()
    setLang('en')
    const { onCheckoutPlan } = renderOffer('multiplayer_private_room', { promised: 'black-friday' })
    const tiles = () => within(screen.getByRole('radiogroup', { name: 'Membership plans' })).getAllByRole('radio')

    await waitFor(() => expect(tiles().map((radio) => radio.getAttribute('aria-checked'))).toEqual(['false', 'true']))
    expect(tiles().map((radio) => radio.getAttribute('data-plan'))).toEqual(['monthly', 'annual'])
    fireEvent.click(screen.getByRole('button', { name: '★ Subscribe yearly · US$29 →' }))
    expect(onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-usd' }]])
  })

  it.each([
    ['the campaign is closed', {}, { active: false }, {}],
    ['the account cannot take the offer', { auth: { isRegistered: true, userId: 'free-1', email: 'free@test.local' } }, { eligible: false }, {}],
    ['the card rail of the campaign is off', {}, {}, { offerCard: false }],
    ['the host takes no checkout by plan key', { planCheckout: false }, {}, {}],
  ] as const)('keeps opening on PIX Automático after such a call when %s: the offer lists no campaign year', async (_case, extra, memberYear, gates) => {
    Object.assign(billingMocks, gates)
    billingMocks.promos = blackFridayRows(memberYear)
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_private_room', { ...extra, promised: 'black-friday' })

    await campaignStatusRead()
    expect(document.querySelector('.member-plan.is-campaign')).toBeNull()
    expect(within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }))
    expect(onCheckout.mock.calls).toEqual([[{ method: 'pix-recurring', cycle: 'monthly' }]])
    expect(onCheckoutPlan).not.toHaveBeenCalled()
  })

  it('shows the same yearly price in the offer at the end of a Daily Challenge run', async () => {
    billingMocks.promos = blackFridayRows()
    const season = { phase: 'eliminated', history: [match(2, 0), match(1, 1), match(0, 1)] } as unknown as SeasonState
    const config = { daily: 412, teamName: 'QA XI', league: 'english', mode: 'roundRobin' } as GameConfig
    const { onCheckout, onCheckoutPlan } = renderOffer('daily_retry_auto', { season, config })

    const dialog = screen.getByRole('dialog', { name: 'Segunda tentativa no Desafio do Dia. Hoje.' })
    await waitFor(() => expect(pixYearTile()?.querySelector('.member-plan-price b')?.textContent).toBe('R$59'))
    expect(pixYearTile().querySelector('.member-plan-was')?.textContent).toBe('R$90')
    expect(pixYearTile().querySelector('.member-plan-tag')?.textContent).toBe('Black Friday')
    expect(within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false'])

    // This offer keeps its own button text. The note under it names the price of the selected plan.
    fireEvent.click(pixYearTile())
    expect(within(dialog).getByText('PIX · 1 ano, pagamento único · não renova sozinho')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: '★ Virar membro e jogar de novo →' }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'black-2026-member-annual-pix' })
    expect(onCheckout).not.toHaveBeenCalled()
  })

  it.each([
    ['the host takes no checkout by plan key', { planCheckout: false }, {}, {}],
    ['the campaign is closed', {}, { active: false }, {}],
    // The server answers for the signed-in account: it already bought the year, for example.
    ['the account cannot take the offer', { auth: { isRegistered: true, userId: 'free-1', email: 'free@test.local' } }, { eligible: false }, {}],
    ['the card rail of the campaign is off', {}, {}, { offerCard: false }],
  ] as const)('keeps the yearly plan at R$90 and sells it by its intent when %s', async (_case, extra, memberYear, gates) => {
    Object.assign(billingMocks, gates)
    billingMocks.promos = blackFridayRows(memberYear)
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_private_room', extra)

    await campaignStatusRead()
    expect(annualTile().querySelector('.member-plan-price')?.textContent).toBe('R$90/ano')
    expect(annualTile().querySelector('.member-plan-tag')?.textContent).toBe('3 meses grátis')
    expect(document.querySelector('.member-plan-was')).toBeNull()
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/R\$59|Black Friday/)

    fireEvent.click(annualTile())
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar anual · R$90 →' }))
    expect(onCheckout).toHaveBeenCalledOnce()
    expect(onCheckout).toHaveBeenCalledWith({ method: 'card', cycle: 'annual' })
    expect(onCheckoutPlan).not.toHaveBeenCalled()
  })

  it('adds the yearly plan in dollars outside Brazil, sold by the plan key of the Stripe offer', async () => {
    billingMocks.brazil = false
    billingMocks.annual = false
    billingMocks.pix = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    billingMocks.promos = blackFridayRows()
    setLang('en')
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_private_room')
    const tiles = () => screen.getByRole('radiogroup', { name: 'Membership plans' })

    // The monthly plan is the one this market lists, and the offer still opens on it.
    await waitFor(() => expect(within(tiles()).getAllByRole('radio').map((radio) => radio.getAttribute('data-plan'))).toEqual(['monthly', 'annual']))
    expect(within(tiles()).getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    const yearly = within(tiles()).getByRole('radio', { name: /Yearly/ })
    expect(yearly.querySelector('.member-plan-price b')?.textContent).toBe('US$29')
    expect(yearly.querySelector('.member-plan-was')?.textContent).toBe('US$45')
    expect(yearly.querySelector('.member-plan-tag')?.textContent).toBe('Black Friday')

    fireEvent.click(yearly)
    fireEvent.click(screen.getByRole('button', { name: '★ Subscribe yearly · US$29 →' }))
    expect(onCheckoutPlan).toHaveBeenCalledWith({ plan: 'black-2026-member-annual-usd' })
    expect(onCheckout).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/R\$|PIX/)
  })

  it('keeps the store builds on the store plans and prices, with no campaign tile', async () => {
    // A store build shows no campaign at all. This keeps its plan list on the store prices should
    // the campaign status ever reach it.
    nativeBillingMocks.configured = true
    billingMocks.pix = false
    billingMocks.wooviPix = false
    billingMocks.pixRecurring = false
    billingMocks.promos = blackFridayRows()
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_private_room', { promised: 'black-friday' })

    const buy = await screen.findByRole('button', { name: '★ Assinar anual · R$ 119,90 →' })
    await campaignStatusRead()
    expect(within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('data-plan'))).toEqual(['annual', 'monthly'])
    expect([...plans().querySelectorAll('.member-plan-price')].map((node) => node.textContent)).toEqual(['R$ 119,90/ano', 'R$ 14,90/mês'])
    expect(document.querySelector('.member-plan-was')).toBeNull()
    expect(document.querySelector('.member-plan.is-campaign')).toBeNull()
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/R\$\s?59|R\$\s?90|Black Friday/)
    fireEvent.click(buy)
    expect(onCheckout).toHaveBeenCalledWith({ method: 'card', cycle: 'annual' })
    expect(onCheckoutPlan).not.toHaveBeenCalled()
  })
})

// An account that was a member and whose paid time ended: the headline welcomes it back and the
// picker opens on the plan of its last payment. Nothing else of the offer changes.
describe('in-place member offer for an account that was a member', () => {
  const DAY = 86_400_000
  const LAPSED: Partial<AuthValue> = {
    isRegistered: true,
    userId: 'ex-member',
    email: 'ex@test.local',
    paidUntil: new Date(Date.now() - 5 * DAY).toISOString(),
  }
  const REGULAR_TITLE = 'Sala privada só com quem você chamar.'
  const WELCOME_TITLE = 'Sua borda e suas 12 temporadas te esperam'

  /** The status the server returns for the account: its payments, newest first. */
  function lastPayments(...plans: string[]) {
    manageMocks.status.mockImplementation(async () => toSubscriptionStatus({
      tier: 'free',
      rail: 'none',
      paidUntil: LAPSED.paidUntil,
      payments: plans.map((plan, index) => ({ plan, amount: 10, status: 'approved', createdAt: new Date(Date.now() - (35 + index * 30) * DAY).toISOString() })),
    }))
  }
  const checked = () => within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('aria-checked'))
  const order = () => within(plans()).getAllByRole('radio').map((radio) => radio.getAttribute('data-plan'))
  const events = (gtag: ReturnType<typeof vi.fn>, event: string) => gtag.mock.calls.filter(([, name]) => name === event).map(([, , payload]) => payload)
  /** Lets the status read resolve and the offer take its answer. */
  async function statusRead() {
    await waitFor(() => expect(manageMocks.status).toHaveBeenCalled())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  }

  beforeEach(() => {
    localStorage.clear()
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 12 }, 'ex-member')
  })

  it('welcomes the account back by its frame and its seasons, and opens on the plan of its last payment', async () => {
    lastPayments('card-annual', 'pix')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout } = renderOffer('multiplayer_private_room', { auth: LAPSED })

    // The headline is there on the first render: it needs no request.
    const dialog = screen.getByRole('dialog', { name: WELCOME_TITLE })
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe(WELCOME_TITLE)
    expect(dialog.querySelector('.member-offer-title em')?.textContent).toBe('te esperam')
    expect(dialog.querySelector('.member-offer-strip span')?.textContent).toBe('★ Bem-vindo de volta')
    expect(dialog.textContent).not.toContain('Sala privada')
    // The rest of the offer is the one of the surface: its paragraph, its reasons, its layout.
    expect(within(dialog).getByText('Só quem cria a sala precisa ser membro. Seus amigos entram grátis pelo convite.')).toBeTruthy()
    expect(dialog.querySelector('[data-offer-variant]')?.getAttribute('data-offer-variant')).toBe('private_room')
    expect(within(dialog).getAllByRole('definition').map((node) => node.textContent)).toEqual(['+ Champions, Libertadores…', '2 tentativas', 'zero'])

    // The plan of the last payment opens selected. The list keeps its order and its prices.
    await waitFor(() => expect(annualTile().getAttribute('aria-checked')).toBe('true'))
    expect(order()).toEqual(['pix-recurring', 'annual', 'monthly', 'pix'])
    expect(checked()).toEqual(['false', 'true', 'false', 'false'])
    expect([...plans().querySelectorAll('.member-plan-price')].map((node) => node.textContent)).toEqual(['R$10/mês', 'R$90/ano', 'R$10/mês', 'R$12/30 dias'])
    expect(screen.getByText('Cartão · renova todo ano · cancela quando quiser')).toBeTruthy()
    expect(manageMocks.status).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: '★ Assinar anual · R$90 →' }))
    expect(onCheckout.mock.calls).toEqual([[{ method: 'card', cycle: 'annual' }]])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({
      surface: 'member_offer',
      offer_surface: 'multiplayer_private_room',
      action: 'subscribe',
      method: 'card',
      cycle: 'annual',
      preselected: true,
      offer_variant: 'welcome_back',
      last_plan_preselected: true,
      offer_version: 'in-place-1e',
    })])
    expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({
      surface: 'multiplayer_private_room',
      offer_variant: 'welcome_back',
      offer_version: 'in-place-1e',
    })])

    // Another plan stays one tap away. The offer still opened on the plan of the last payment.
    fireEvent.click(within(plans()).getByRole('radio', { name: /PIX avulso/ }))
    expect(events(gtag, 'membership_plan_selected')).toEqual([expect.objectContaining({ method: 'pix', offer_variant: 'welcome_back', last_plan_preselected: true })])
    fireEvent.click(screen.getByRole('button', { name: '★ Pagar R$12 no PIX →' }))
    expect(onCheckout).toHaveBeenLastCalledWith({ method: 'pix', cycle: 'monthly' })
    expect(ctaClicks(gtag)[1]).toEqual(expect.objectContaining({ method: 'pix', preselected: false, offer_variant: 'welcome_back', last_plan_preselected: true }))
  })

  it.each([
    ['pix', 'pix', '★ Pagar R$12 no PIX →', { method: 'pix', cycle: 'monthly' }],
    ['card', 'monthly', '★ Assinar mensal · R$10 →', { method: 'card', cycle: 'monthly' }],
    ['patron-card', 'monthly', '★ Assinar mensal · R$10 →', { method: 'card', cycle: 'monthly' }],
    ['pix-annual', 'annual', '★ Assinar anual · R$90 →', { method: 'card', cycle: 'annual' }],
    // The plan the offer opens on anyway.
    ['pix-recurring', 'pix-recurring', '★ Assinar com PIX Automático · R$10 →', { method: 'pix-recurring', cycle: 'monthly' }],
  ] as const)('opens on the plan of a last payment by %s', async (lastPlan, planId, button, intent) => {
    lastPayments(lastPlan)
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout } = renderOffer('filled_ad', { auth: LAPSED })

    await waitFor(() => expect(plans().querySelector(`[data-plan="${planId}"]`)?.getAttribute('aria-checked')).toBe('true'))
    await statusRead()
    expect(order()).toEqual(['pix-recurring', 'annual', 'monthly', 'pix'])
    expect(checked().filter((value) => value === 'true')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: button }))
    expect(onCheckout.mock.calls).toEqual([[intent]])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ preselected: true, offer_variant: 'welcome_back', last_plan_preselected: true })])
  })

  it.each([
    ['a plan that is not sold here', () => { billingMocks.pixRecurring = false; lastPayments('pix-recurring') }, 'pix', '★ Pagar R$12 no PIX →'],
    ['a gift bought for a friend and nothing else', () => lastPayments('gift-pix'), 'pix-recurring', '★ Assinar com PIX Automático · R$10 →'],
    ['an App Store payment, on the website', () => lastPayments(nativeStoreProducts.apple.annual), 'pix-recurring', '★ Assinar com PIX Automático · R$10 →'],
    ['a plan the page does not know', () => lastPayments('card-weekly'), 'pix-recurring', '★ Assinar com PIX Automático · R$10 →'],
    ['no payment on record', () => lastPayments(), 'pix-recurring', '★ Assinar com PIX Automático · R$10 →'],
  ] as const)('keeps the headline and the plan the offer opens on after %s', async (_name, arrange, planId, button) => {
    arrange()
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    renderOffer('multiplayer_private_room', { auth: LAPSED })
    await statusRead()

    expect(screen.getByRole('dialog', { name: WELCOME_TITLE })).toBeTruthy()
    expect(plans().querySelector('[aria-checked="true"]')?.getAttribute('data-plan')).toBe(planId)
    expect(within(plans()).getAllByRole('radio')[0].getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: button }))
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ preselected: true, offer_variant: 'welcome_back', last_plan_preselected: false })])
  })

  it.each([
    ['a visitor', {}],
    ['an account that never paid', { isRegistered: true, userId: 'ex-member', email: 'new@test.local' }],
    ['a member', { isRegistered: true, userId: 'ex-member', paid: true, subscriptionActive: true, paidUntil: new Date(Date.now() + 20 * DAY).toISOString() }],
    ['a lifetime member', { isRegistered: true, userId: 'ex-member', paid: true, lifetimeMember: true, paidUntil: '2999-12-31T00:00:00Z' }],
    ['an account whose profile has not answered', { ...LAPSED, paidResolved: false }],
  ] as [string, Partial<AuthValue>][])('keeps the regular offer for %s, and asks the server nothing', async (_name, auth) => {
    lastPayments('card-annual')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout } = renderOffer('multiplayer_private_room', { auth })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

    const dialog = screen.getByRole('dialog', { name: REGULAR_TITLE })
    expect(dialog.querySelector('.member-offer-strip span')?.textContent).toBe('★ Membro 38-0')
    expect(dialog.textContent).not.toMatch(/Bem-vindo de volta|te espera/)
    expect(checked()).toEqual(['true', 'false', 'false', 'false'])
    expect(manageMocks.status).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }))
    expect(onCheckout.mock.calls).toEqual([[{ method: 'pix-recurring', cycle: 'monthly' }]])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ preselected: true, offer_variant: 'default', last_plan_preselected: false, offer_version: 'in-place-1e' })])
    expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({ offer_variant: 'private_room' })])
    fireEvent.click(within(plans()).getByRole('radio', { name: /Anual/ }))
    expect(events(gtag, 'membership_plan_selected')).toEqual([expect.objectContaining({ offer_variant: 'default', last_plan_preselected: false })])
  })

  it('sells at once while the status read has not answered: the headline, the default plan and a live button', () => {
    manageMocks.status.mockImplementation(() => new Promise(() => {}))
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout, onClose, onSeeAllPlans } = renderOffer('multiplayer_private_room', { auth: LAPSED })

    expect(screen.getByRole('dialog', { name: WELCOME_TITLE })).toBeTruthy()
    expect(checked()).toEqual(['true', 'false', 'false', 'false'])
    const buy = screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }) as HTMLButtonElement
    expect(buy.disabled).toBe(false)
    fireEvent.click(buy)
    expect(onCheckout.mock.calls).toEqual([[{ method: 'pix-recurring', cycle: 'monthly' }]])
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ offer_variant: 'welcome_back', last_plan_preselected: false, preselected: true })])
    fireEvent.click(screen.getByRole('button', { name: 'Ver todos os planos →' }))
    fireEvent.click(screen.getByRole('button', { name: 'Agora não' }))
    expect(onSeeAllPlans).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledOnce()
  })

  it.each([
    ['fails', async () => { throw new Error('network') }],
    ['answers nothing', async () => null],
  ])('keeps the default plan when the status read %s', async (_name, answer) => {
    manageMocks.status.mockImplementation(answer)
    const { onCheckout } = renderOffer('multiplayer_private_room', { auth: LAPSED })
    await statusRead()

    expect(screen.getByRole('dialog', { name: WELCOME_TITLE })).toBeTruthy()
    expect(checked()).toEqual(['true', 'false', 'false', 'false'])
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }))
    expect(onCheckout.mock.calls).toEqual([[{ method: 'pix-recurring', cycle: 'monthly' }]])
  })

  it('never moves the plan the player picked when the answer comes after the pick', async () => {
    let answer: (status: unknown) => void = () => {}
    manageMocks.status.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    renderOffer('multiplayer_private_room', { auth: LAPSED })
    fireEvent.click(within(plans()).getByRole('radio', { name: /PIX avulso/ }))

    await act(async () => {
      answer(toSubscriptionStatus({ tier: 'free', rail: 'none', payments: [{ plan: 'card-annual', amount: 90, status: 'approved', createdAt: null }] }))
    })
    expect(checked()).toEqual(['false', 'false', 'false', 'true'])
    expect(screen.getByRole('button', { name: '★ Pagar R$12 no PIX →' })).toBeTruthy()
  })

  it('names the frame only when the device knows no season of the account, and one season in the singular', () => {
    localStorage.clear()
    renderOffer('multiplayer_private_room', { auth: LAPSED })
    expect(screen.getByRole('dialog', { name: 'Sua borda te espera' })).toBeTruthy()
    cleanup()

    writeTrophyRoom([], { ...emptyCareer(), campaigns: 1 }, 'ex-member')
    renderOffer('multiplayer_private_room', { auth: LAPSED })
    expect(screen.getByRole('dialog', { name: 'Sua borda e sua 1 temporada te esperam' })).toBeTruthy()
    cleanup()

    // The seasons of another account on this browser are not this account's.
    localStorage.clear()
    writeTrophyRoom([], { ...emptyCareer(), campaigns: 30 }, 'someone-else')
    renderOffer('multiplayer_private_room', { auth: LAPSED })
    expect(screen.getByRole('dialog', { name: 'Sua borda te espera' })).toBeTruthy()
  })

  it.each([
    ['en', 'Your frame and your 12 seasons are waiting for you', '★ Welcome back'],
    ['es', 'Tu marco y tus 12 temporadas te esperan', '★ Bienvenido de vuelta'],
  ] as const)('welcomes back in %s', (lang, title, kicker) => {
    setLang(lang)
    renderOffer('multiplayer_private_room', { auth: LAPSED })

    const dialog = screen.getByRole('dialog', { name: title })
    expect(dialog.querySelector('.member-offer-strip span')?.textContent).toBe(kicker)
  })

  it('keeps the result and the replay button of a finished Daily run under the welcome-back headline', async () => {
    lastPayments('pix')
    const season = { phase: 'eliminated', history: [match(2, 0), match(1, 1), match(0, 1)] } as unknown as SeasonState
    const config = { daily: 412, teamName: 'QA XI', league: 'english', mode: 'roundRobin' } as GameConfig
    const { onCheckout } = renderOffer('daily_retry_auto', { season, config, auth: LAPSED })

    const dialog = screen.getByRole('dialog', { name: WELCOME_TITLE })
    expect(within(dialog).getByText('Desafio do Dia #412 · fim de campanha')).toBeTruthy()
    expect(within(dialog).getByText('1-1-1')).toBeTruthy()
    await waitFor(() => expect(checked()).toEqual(['false', 'false', 'false', 'true']))
    fireEvent.click(within(dialog).getByRole('button', { name: '★ Virar membro e jogar de novo →' }))
    expect(onCheckout.mock.calls).toEqual([[{ method: 'pix', cycle: 'monthly' }]])
  })

  it('in the v2 arm of the second-attempt test the welcome-back headline stays, over the score and the v2 paragraph', async () => {
    localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ daily_retry_offer_v2: 'v2' }))
    resetRemoteFlagsForTests()
    lastPayments('pix')
    const season = { phase: 'eliminated', history: [match(2, 0), match(1, 1), match(0, 1)] } as unknown as SeasonState
    const config = { daily: 412, teamName: 'QA XI', league: 'english', mode: 'roundRobin' } as GameConfig
    renderOffer('daily_retry_click', { season, config, auth: LAPSED })

    const dialog = screen.getByRole('dialog', { name: WELCOME_TITLE })
    expect(dialog.querySelector('.member-offer-score')?.textContent).toBe('Você fez 4 pontos. Dá pra fazer melhor.')
    expect(dialog.querySelector('.member-offer-sub')?.textContent).toBe('Membro joga o Desafio do Dia 2 vezes por dia, com zero anúncios e sala privada.')
    await waitFor(() => expect(checked()).toEqual(['false', 'false', 'false', 'true']))
  })

  // The campaign price a call printed is a promise: it opens selected, also for a returning member.
  it('still opens on the campaign year after a call that showed its price', async () => {
    billingMocks.promos = blackFridayRows()
    lastPayments('pix')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_league', { auth: LAPSED, promised: 'black-friday' })

    await waitFor(() => expect(pixYearTile()?.getAttribute('aria-checked')).toBe('true'))
    await statusRead()
    expect(screen.getByRole('dialog', { name: WELCOME_TITLE })).toBeTruthy()
    expect(order()).toEqual(['pix-recurring', 'pix-annual', 'monthly', 'pix'])
    expect(checked()).toEqual(['false', 'true', 'false', 'false'])
    fireEvent.click(screen.getByRole('button', { name: '★ Pagar R$59 no PIX →' }))
    expect(onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-pix' }]])
    expect(onCheckout).not.toHaveBeenCalled()
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({
      action: 'black_friday_cta',
      plan: 'black-2026-member-annual-pix',
      preselected: true,
      offer_variant: 'welcome_back',
      last_plan_preselected: false,
    })])
  })

  it('opens on the plan of the last payment while the campaign is open and no call promised its price', async () => {
    billingMocks.promos = blackFridayRows()
    lastPayments('pix')
    const { onCheckout } = renderOffer('multiplayer_private_room', { auth: LAPSED })

    await waitFor(() => expect(pixYearTile()?.querySelector('.member-plan-price b')?.textContent).toBe('R$59'))
    await waitFor(() => expect(checked()).toEqual(['false', 'false', 'false', 'true']))
    fireEvent.click(screen.getByRole('button', { name: '★ Pagar R$12 no PIX →' }))
    expect(onCheckout.mock.calls).toEqual([[{ method: 'pix', cycle: 'monthly' }]])
  })

  it('opens a returning yearly member on the one yearly plan of the offer, at the campaign price while it sells', async () => {
    billingMocks.promos = blackFridayRows()
    lastPayments('card-annual')
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    const { onCheckout, onCheckoutPlan } = renderOffer('multiplayer_private_room', { auth: LAPSED })

    await waitFor(() => expect(pixYearTile()?.getAttribute('aria-checked')).toBe('true'))
    expect(order()).toEqual(['pix-recurring', 'pix-annual', 'monthly', 'pix'])
    fireEvent.click(screen.getByRole('button', { name: '★ Pagar R$59 no PIX →' }))
    expect(onCheckoutPlan.mock.calls).toEqual([[{ plan: 'black-2026-member-annual-pix' }]])
    expect(onCheckout).not.toHaveBeenCalled()
    expect(ctaClicks(gtag)).toEqual([expect.objectContaining({ action: 'black_friday_cta', preselected: true, offer_variant: 'welcome_back', last_plan_preselected: true })])
  })

  it('shows the headline in the store apps with the store plans only, and opens on the cycle of the last store payment', async () => {
    nativeBillingMocks.configured = true
    Object.assign(billingMocks, { pix: false, wooviPix: false, pixRecurring: false })
    lastPayments(nativeStoreProducts.apple.monthly)
    const { onCheckout } = renderOffer('multiplayer_private_room', { auth: LAPSED })

    const dialog = screen.getByRole('dialog', { name: WELCOME_TITLE })
    const buy = await screen.findByRole('button', { name: '★ Assinar mensal · R$ 14,90 →' })
    expect(order()).toEqual(['annual', 'monthly'])
    expect(checked()).toEqual(['false', 'true'])
    expect(planNames()).toEqual(['Anual', 'Mensal'])
    // Nothing of the website reaches the app: no PIX, no card, no price in reais of the site.
    expect(dialog.textContent ?? '').not.toMatch(/pix|cart[aã]o|card|stripe|patrono|patron|R\$\s?(10|12|90)\b/i)
    expect(dialog.querySelector('.subscription-disclosure')).toBeTruthy()
    fireEvent.click(buy)
    expect(onCheckout.mock.calls).toEqual([[{ method: 'card', cycle: 'monthly' }]])
  })

  it('keeps the store default in the apps after a last payment made on the website', async () => {
    nativeBillingMocks.configured = true
    Object.assign(billingMocks, { pix: false, wooviPix: false, pixRecurring: false })
    lastPayments('card')
    renderOffer('multiplayer_private_room', { auth: LAPSED })

    await screen.findByRole('button', { name: '★ Assinar anual · R$ 119,90 →' })
    await statusRead()
    expect(screen.getByRole('dialog', { name: WELCOME_TITLE })).toBeTruthy()
    expect(checked()).toEqual(['true', 'false'])
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/pix|cart[aã]o|card/i)
  })
})

// The A/B test of the second-attempt offer (`daily_retry_offer_v2`, src/memberOffer.ts). The rule
// of the automatic opening is in tests/daily-retry-offer.test.ts, the final paper in
// tests/screens.test.tsx; here, what the offer itself shows and sends in each arm.
describe('the second-attempt offer under test (daily_retry_offer_v2)', () => {
  const season = { phase: 'eliminated', history: [match(2, 0), match(1, 1), match(0, 1)] } as unknown as SeasonState
  const config = { daily: 412, teamName: 'QA XI', league: 'english', mode: 'roundRobin' } as GameConfig
  const RETRY_SURFACES = ['daily_retry', 'daily_retry_auto', 'daily_retry_click', 'daily_retry_home']

  // The arm of this device, as QA sets it. `null`: PostHog did not answer about the flag.
  function setArm(arm: 'control' | 'v2' | null) {
    resetRemoteFlagsForTests()
    if (arm) localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ daily_retry_offer_v2: arm }))
    else localStorage.removeItem(REMOTE_FLAGS_OVERRIDE_KEY)
  }

  function events(gtag: ReturnType<typeof vi.fn>, name: string): Record<string, unknown>[] {
    return gtag.mock.calls.filter(([, event]) => event === name).map(([, , payload]) => payload as Record<string, unknown>)
  }

  function track() {
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    return gtag
  }

  beforeEach(() => {
    localStorage.clear()
    resetDailyRetryOfferForTests()
    setArm(null)
  })
  afterEach(() => {
    localStorage.clear()
    resetDailyRetryOfferForTests()
    resetRemoteFlagsForTests()
  })

  it.each([['no answer', null], ['control', 'control']] as const)('%s: the offer reads as before the test', (_name, arm) => {
    setArm(arm)
    renderOffer('daily_retry_auto', { season, config })
    const dialog = screen.getByRole('dialog', { name: 'Segunda tentativa no Desafio do Dia. Hoje.' })
    expect(within(dialog).getByText('1-1-1')).toBeTruthy()
    expect(dialog.querySelector('.member-offer-result')).toBeTruthy()
    expect(dialog.querySelector('.member-offer-score')).toBeNull()
    expect(dialog.querySelector('.member-offer-sub')?.textContent).toBe(
      'Membro joga o Desafio do Dia 2 vezes. A primeira não encaixou? Monta outro time e tenta de novo. De quebra: zero anúncios, sala privada e +1 sorteio em todo draft.',
    )
    expect(within(dialog).getByRole('button', { name: '★ Virar membro e jogar de novo →' })).toBeTruthy()
  })

  it('no answer: the events of the offer carry no field of the test', () => {
    const gtag = track()
    const { onCheckout } = renderOffer('daily_retry_auto', { season, config })
    fireEvent.click(within(plans()).getByRole('radio', { name: /Anual/ }))
    fireEvent.click(screen.getByRole('button', { name: '★ Virar membro e jogar de novo →' }))
    expect(onCheckout).toHaveBeenCalledWith({ method: 'card', cycle: 'annual' })

    const sent = [...events(gtag, 'membership_offer_viewed'), ...events(gtag, 'membership_plan_selected'), ...events(gtag, 'membership_cta_clicked')]
    expect(sent).toHaveLength(3)
    for (const payload of sent) {
      expect(payload).not.toHaveProperty('retry_offer_variant')
      expect(payload).not.toHaveProperty('exposure_n')
    }
    // The fields of before the test, with the new offer version.
    expect(events(gtag, 'membership_offer_viewed')[0]).toEqual(expect.objectContaining({
      surface: 'daily_retry_auto', offer_variant: 'daily_retry', offer_version: 'in-place-1e', member: false, billing_available: true,
    }))
    expect(events(gtag, 'membership_cta_clicked')[0]).toEqual(expect.objectContaining({
      surface: 'member_offer', offer_surface: 'daily_retry_auto', action: 'subscribe', method: 'card', cycle: 'annual',
      preselected: false, offer_variant: 'default', last_plan_preselected: false, offer_version: 'in-place-1e',
    }))
  })

  it.each(['control', 'v2'] as const)('%s: the view, the plan picked and the click on Assinar carry the arm and the automatic openings seen', (arm) => {
    setArm(arm)
    // The device saw one automatic opening: this one.
    noteDailyChallengeFinished(411)
    noteDailyChallengeFinished(412)
    expect(claimDailyRetryAutoOffer({ key: '412:main:guest', day: 412, slot: 'main' }, arm)).toBe(true)
    const gtag = track()
    const { onCheckout } = renderOffer('daily_retry_auto', { season, config })
    fireEvent.click(within(plans()).getByRole('radio', { name: /Anual/ }))
    fireEvent.click(screen.getByRole('button', { name: '★ Virar membro e jogar de novo →' }))
    expect(onCheckout).toHaveBeenCalledWith({ method: 'card', cycle: 'annual' })

    const fields = { retry_offer_variant: arm, exposure_n: 1 }
    expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({ surface: 'daily_retry_auto', offer_variant: 'daily_retry', offer_version: 'in-place-1e', ...fields })])
    expect(events(gtag, 'membership_plan_selected')).toEqual([expect.objectContaining({ surface: 'member_offer', offer_surface: 'daily_retry_auto', ...fields })])
    expect(events(gtag, 'membership_cta_clicked')).toEqual([expect.objectContaining({ surface: 'member_offer', offer_surface: 'daily_retry_auto', action: 'subscribe', preselected: false, ...fields })])
  })

  it('v2: the campaign plan bought by its key carries the fields too', async () => {
    setArm('v2')
    billingMocks.promos = blackFridayRows()
    const gtag = track()
    const { onCheckoutPlan } = renderOffer('daily_retry_click', { season, config, promised: 'black-friday' })
    await campaignStatusRead()
    fireEvent.click(screen.getByRole('button', { name: '★ Virar membro e jogar de novo →' }))
    expect(onCheckoutPlan).toHaveBeenCalledOnce()
    const plan = (onCheckoutPlan.mock.calls[0][0] as { plan: string }).plan
    expect(plan).toMatch(/^black-2026-member-annual/)
    expect(events(gtag, 'membership_cta_clicked')).toEqual([expect.objectContaining({
      surface: 'member_offer', offer_surface: 'daily_retry_click', action: 'black_friday_cta', plan, retry_offer_variant: 'v2', exposure_n: 0,
    })])
  })

  it('v2: a click that opened the offer before any automatic opening says exposure_n 0', () => {
    setArm('v2')
    const gtag = track()
    renderOffer('daily_retry_click', { season, config })
    expect(events(gtag, 'membership_offer_viewed')).toEqual([expect.objectContaining({ surface: 'daily_retry_click', retry_offer_variant: 'v2', exposure_n: 0 })])
  })

  it.each([
    ['pt', 'Quer tentar o Desafio de hoje de novo?', 'Você fez 4 pontos. Dá pra fazer melhor.', 'Membro joga o Desafio do Dia 2 vezes por dia, com zero anúncios e sala privada.', '★ Virar membro e jogar de novo →'],
    ['en', "Want to try today's Challenge again?", 'You scored 4 points. You can do better.', 'Members play the Daily Challenge twice a day, with zero ads and private rooms.', '★ Become a member and play again →'],
    ['es', '¿Quieres intentar el Desafío de hoy otra vez?', 'Hiciste 4 puntos. Puedes hacerlo mejor.', 'Los miembros juegan el Desafío del Día 2 veces al día, con cero anuncios y sala privada.', '★ Hazte miembro y juega de nuevo →'],
  ] as const)('v2 in %s: the headline asks, the score follows it and the paragraph states the rule', (lang, title, score, sub, button) => {
    setArm('v2')
    setLang(lang)
    renderOffer('daily_retry_click', { season, config })
    const dialog = screen.getByRole('dialog', { name: title })
    // 1 win, 1 draw, 1 loss: 4 points, as the final paper counts them.
    expect(dialog.querySelector('.member-offer-score')?.textContent).toBe(score)
    expect(dialog.querySelector('.member-offer-sub')?.textContent).toBe(sub)
    // The score takes the place of the result card.
    expect(dialog.querySelector('.member-offer-result')).toBeNull()
    expect(within(dialog).getByRole('button', { name: button })).toBeTruthy()
    // The rule as it is: two attempts a day. Never "unlimited".
    expect(dialog.textContent ?? '').not.toMatch(/ilimitad|unlimited|sem limite|sin l[ií]mite|quantas vezes|as many/i)
  })

  it('v2: every second-attempt surface reads the same text; without a finished run there is no score', () => {
    setArm('v2')
    for (const surface of RETRY_SURFACES) {
      renderOffer(surface, { season, config })
      expect(screen.getByRole('dialog', { name: 'Quer tentar o Desafio de hoje de novo?' }), surface).toBeTruthy()
      expect(document.querySelector('.member-offer-score')?.textContent, surface).toBe('Você fez 4 pontos. Dá pra fazer melhor.')
      cleanup()
    }
    // The Home: no campaign on screen.
    renderOffer('daily_retry_home')
    const dialog = screen.getByRole('dialog', { name: 'Quer tentar o Desafio de hoje de novo?' })
    expect(dialog.querySelector('.member-offer-score')).toBeNull()
    expect(dialog.querySelector('.member-offer-result')).toBeNull()
    expect(dialog.querySelector('.member-offer-sub')?.textContent).toBe('Membro joga o Desafio do Dia 2 vezes por dia, com zero anúncios e sala privada.')
    // Its three reasons stay, as in the control arm.
    expect(dialog.querySelectorAll('.member-offer-gains > div')).toHaveLength(3)
  })

  it('v2: a run of one point reads in the singular', () => {
    setArm('v2')
    const onePoint = { phase: 'eliminated', history: [match(1, 1), match(0, 1)] } as unknown as SeasonState
    for (const [lang, text] of [['pt', 'Você fez 1 ponto. Dá pra fazer melhor.'], ['en', 'You scored 1 point. You can do better.'], ['es', 'Hiciste 1 punto. Puedes hacerlo mejor.']] as const) {
      setLang(lang)
      renderOffer('daily_retry_click', { season: onePoint, config })
      expect(document.querySelector('.member-offer-score')?.textContent, lang).toBe(text)
      cleanup()
    }
  })

  it('the plans, the plan selected and the button are the same in both arms', () => {
    const picker = (arm: 'control' | 'v2') => {
      setArm(arm)
      renderOffer(arm === 'v2' ? 'daily_retry_click' : 'daily_retry_auto', { season, config })
      const seen = {
        plans: plans().outerHTML,
        foot: document.querySelector('.member-offer-foot')?.outerHTML,
        checked: within(plans()).getAllByRole('radio').map((radio) => `${radio.getAttribute('data-plan')}:${radio.getAttribute('aria-checked')}`),
      }
      cleanup()
      return seen
    }
    const control = picker('control')
    const v2 = picker('v2')
    expect(control.checked).toEqual(['pix-recurring:true', 'annual:false', 'monthly:false', 'pix:false'])
    expect(v2).toEqual(control)
  })

  it('v2 changes no other offer, and adds no field to its events', () => {
    setArm('v2')
    const gtag = track()
    renderOffer('multiplayer_private_room', { season, config })
    expect(screen.getByRole('dialog', { name: 'Sala privada só com quem você chamar.' })).toBeTruthy()
    expect(document.querySelector('.member-offer-score')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' }))
    for (const payload of [...events(gtag, 'membership_offer_viewed'), ...events(gtag, 'membership_cta_clicked')]) {
      expect(payload).not.toHaveProperty('retry_offer_variant')
      expect(payload).not.toHaveProperty('exposure_n')
    }
  })
})

describe('claimDailyRetryOffer', () => {
  it('lets one Daily run open the offer once, also after a reload', () => {
    localStorage.clear()
    expect(claimDailyRetryOffer('701:main:guest')).toBe(true)
    expect(claimDailyRetryOffer('701:main:guest')).toBe(false)
    expect(claimDailyRetryOffer('701:extra:guest')).toBe(true)
    // A reload loses the memory set, but the stored list still knows the run.
    expect(JSON.parse(localStorage.getItem('38-0:member-offer:daily-end:v1') ?? '[]')).toEqual(['701:main:guest', '701:extra:guest'])
  })
})
