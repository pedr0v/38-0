// @vitest-environment jsdom
//
// One member call per screen, with one price (owner decision of 17/11). Every invitation to the
// membership prints the same price: the plan the picker opens on, or the Black Friday year while
// the campaign sells it to the account. A page shows one call at a time: its member line, else the
// header button, else one house ad. On a phone a signed-out visitor gets "Entrar" in the header,
// and the menu opens with the account and ends with the offer.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'

import { AD_SLOTS } from '../src/ads'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { blackFridayMemberYearIn, openBlackFridayOffers, withBlackFridayMemberYear } from '../src/blackFriday'
import { CampaignMembershipOffer } from '../src/components/CampaignMembershipOffer'
import { DraftMemberPerk } from '../src/components/DraftAlbum'
import { MemberBand } from '../src/components/home/MemberBand'
import { MemberOffer } from '../src/components/MemberOffer'
import { PaperInsert } from '../src/components/PaperInsert'
import { SiteHeader, type SiteHeaderProps } from '../src/components/SiteHeader'
import { setLang } from '../src/i18n'
import { memberCallPrice, memberCallPromise, useMemberCallPrice } from '../src/memberCallPrice'
import { memberCallClaims, useMemberCallSlot, type MemberCallKind } from '../src/memberCallSlot'
import { memberPlanOptions, useMemberPlans } from '../src/memberPlans'
import { transformNativeIndexHtml } from '../vite.native-competition-branding'
import { dollarPricePeriodLabel, pricePeriodLabel, type MembershipPromoStatus } from '../src/membershipTiers'
import { createCssResolver } from './css-computed'
import { declarations, parseRules } from './css-rules'

const billingMocks = vi.hoisted(() => ({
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
const nativeMocks = vi.hoisted(() => ({ native: false }))
const adMocks = vi.hoisted(() => ({ state: 'blocked' as 'blocked' | 'ready' }))

// Spread the real module so the pure price helpers stay genuine. Only the market gates change.
vi.mock('../src/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billing')>()),
  billingConfigured: () => true,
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

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeExperience: () => nativeMocks.native,
  isNativeApp: () => nativeMocks.native,
  nativeStoreProvider: () => (nativeMocks.native ? 'apple' : null),
}))

vi.mock('../src/ads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ads')>()),
  adsAllowedOnHost: () => true,
  loadAdSense: async () => adMocks.state,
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

const freeAccount = (): AuthValue => authValue({ userId: 'user-1', email: 'craque@example.com', isRegistered: true, displayName: 'Craque' })

/** The campaign rows as `fetchMembershipPromoStatus` returns them, in a window open around now. */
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

/** Waits until the calls on screen hold the campaign status the server sent. */
async function campaignStatusRead() {
  await waitFor(() => expect(billingMocks.promoStatus).toHaveBeenCalled())
  await act(async () => { await billingMocks.promoStatus.mock.results[0].value })
}

function headerProps(overrides: Partial<SiteHeaderProps> = {}): SiteHeaderProps {
  return {
    crumb: null,
    current: 'home',
    onHome: vi.fn(),
    onUpsell: vi.fn(),
    onAccount: vi.fn(),
    actions: {
      home: vi.fn(), daily: vi.fn(), multiplayer: vi.fn(), solo: vi.fn(), ranking: vi.fn(), trophies: vi.fn(), friends: vi.fn(),
    },
    lang: 'pt',
    onLang: vi.fn(),
    theme: 'light',
    onToggleTheme: vi.fn(),
    friendsUnread: 0,
    ...overrides,
  }
}

function renderWith(auth: AuthValue, children: ReactNode) {
  return render(<AuthCtx.Provider value={auth}>{children}</AuthCtx.Provider>)
}

/** A phone or a wide screen for `usePhoneLayout` and the ad sizes. */
function screenWidth(phone: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: phone && query.includes('max-width: 640px'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

/**
 * Gives jsdom the `display` rules of the app stylesheets as a browser of that width applies them:
 * `getComputedStyle` then answers which price a narrow layout drops. Returns the undo.
 */
function applyDisplayRules(width: number, files: string[]): () => void {
  const applies = (media: string | null) => !media || media.replace(/^@media\s*/, '').split(/\s+and\s+/).every((condition) => {
    const bound = /^\((max|min)-width:\s*(\d+)px\)$/.exec(condition.trim())
    // A hover or motion query sets no `display` this test reads.
    if (!bound) return false
    return bound[1] === 'max' ? width <= Number(bound[2]) : width >= Number(bound[2])
  })
  const style = document.createElement('style')
  style.textContent = files
    .flatMap((file) => parseRules(readFileSync(resolve(__dirname, '..', file), 'utf8')))
    .filter((rule) => !rule.keyframes && applies(rule.media))
    .flatMap((rule) => declarations(rule.body).filter((entry) => entry.property === 'display').map((entry) => `${rule.selector} { display: ${entry.value}; }`))
    .join('\n')
  document.head.append(style)
  return () => style.remove()
}

const houseAds = () => [...document.querySelectorAll<HTMLElement>('.ad-slot.ad-support')]
const memberButton = () => document.querySelector<HTMLElement>('.site-header-member')
/** Every price printed inside a node: `R$10/mês`, `R$59`, `US$5/mo`. */
const pricesIn = (node: Element) => node.textContent?.match(/(?:R\$|US\$)\s?\d+(?:[.,]\d+)?/g) ?? []

beforeEach(() => {
  setLang('pt')
  delete (window as unknown as { gtag?: unknown }).gtag
  localStorage.clear()
  billingMocks.annual = true
  billingMocks.pix = true
  billingMocks.wooviPix = true
  billingMocks.pixRecurring = true
  billingMocks.brazil = true
  billingMocks.offerCard = true
  billingMocks.promos = []
  billingMocks.promoStatus.mockReset()
  billingMocks.promoStatus.mockImplementation(async () => billingMocks.promos)
  nativeMocks.native = false
  adMocks.state = 'blocked'
  vi.stubGlobal('IntersectionObserver', undefined)
  screenWidth(false)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the one price of the membership', () => {
  const offerPlans = () => memberPlanOptions({ scope: 'offer', native: false })
  const memberYear = (currency: 'BRL' | 'USD' = 'BRL') =>
    openBlackFridayOffers(blackFridayRows(), Date.now(), currency).find((offer) => offer.key === 'member-annual') ?? null

  it.each([
    { market: 'Brazil with PIX Automático', gates: {}, label: 'R$10/mês' },
    { market: 'Brazil with the one-time PIX only', gates: { pixRecurring: false }, label: 'R$12/30 dias' },
    { market: 'Brazil without PIX', gates: { pixRecurring: false, pix: false, wooviPix: false }, label: 'R$90/ano' },
    { market: 'outside Brazil', gates: { brazil: false, annual: false, pixRecurring: false, pix: false, wooviPix: false }, label: 'US$5/mês' },
  ])('is the price of the plan the picker opens on: $market', ({ gates, label }) => {
    Object.assign(billingMocks, gates)
    const plans = offerPlans()
    const price = memberCallPrice(plans, null)
    expect(price).toMatchObject({ source: 'plan', label, was: null })
    // The very plan a surface opens with selected, so a call never names a price the picker hides.
    expect(`${plans[0].amount}${plans[0].period}`).toBe(label)
  })

  it('says the period of a card plan in the language of the player', () => {
    const prices = (lang: 'pt' | 'en' | 'es') => {
      setLang(lang)
      const plans = memberPlanOptions({ scope: 'page', native: false })
      // The yearly card plan at the campaign price is a row of the plans page (the offer sells the
      // year in one PIX where Woovi is on).
      const year = withBlackFridayMemberYear(plans, memberYear(), 'page').find((plan) => plan.id === 'annual')
      return { ...Object.fromEntries(plans.map((plan) => [plan.id, `${plan.amount}${plan.period}`])), campaign: `${year?.amount}${year?.period}` }
    }
    expect(prices('pt')).toEqual({ 'pix-recurring': 'R$10/mês', annual: 'R$90/ano', monthly: 'R$10/mês', pix: 'R$12/30 dias', campaign: 'R$59/ano' })
    expect(prices('en')).toEqual({ 'pix-recurring': 'R$10/month', annual: 'R$90/year', monthly: 'R$10/month', pix: 'R$12/30 days', campaign: 'R$59/year' })
    expect(prices('es')).toEqual({ 'pix-recurring': 'R$10/mes', annual: 'R$90/año', monthly: 'R$10/mes', pix: 'R$12/30 días', campaign: 'R$59/año' })
    // A market that opens on a card plan prints that period on its calls.
    Object.assign(billingMocks, { pixRecurring: false, pix: false, wooviPix: false })
    expect(memberCallPrice(offerPlans(), null)?.label).toBe('R$90/año')
    // A dollar price follows the same rule: the currency by country, the period by language.
    // English keeps the short "/mo" its dollar prices always had (`dollarPricePeriodLabel`).
    Object.assign(billingMocks, { brazil: false })
    expect(prices('pt')).toMatchObject({ annual: 'US$45/ano', monthly: 'US$5/mês' })
    expect(prices('en')).toMatchObject({ annual: 'US$45/year', monthly: 'US$5/mo' })
    expect(prices('es')).toMatchObject({ annual: 'US$45/año', monthly: 'US$5/mes' })
  })

  it('is the Black Friday year while the campaign sells it, in reais and in dollars', () => {
    expect(memberCallPrice(offerPlans(), memberYear())).toEqual({
      source: 'black-friday', amount: 'R$59', period: ' no 1º ano', label: 'R$59 no 1º ano', was: 'R$90',
    })
    setLang('es')
    expect(memberCallPrice(offerPlans(), memberYear())?.label).toBe('R$59 el 1.er año')

    Object.assign(billingMocks, { brazil: false, annual: false, pixRecurring: false, pix: false, wooviPix: false })
    setLang('en')
    expect(memberCallPrice(offerPlans(), memberYear('USD'))).toMatchObject({
      source: 'black-friday', label: 'US$29 for the first year', was: 'US$45',
    })
  })

  it('keeps the plan price when no rail sells the campaign year here, and for any other offer', () => {
    const year = memberYear()
    const patronYear = openBlackFridayOffers(blackFridayRows(), Date.now(), 'BRL').find((offer) => offer.key === 'patron-annual') ?? null
    expect(memberCallPrice(offerPlans(), patronYear)?.label).toBe('R$10/mês')
    Object.assign(billingMocks, { offerCard: false, wooviPix: false, pixRecurring: false })
    expect(memberCallPrice(offerPlans(), year)).toMatchObject({ source: 'plan', label: 'R$12/30 dias' })
  })

  // The card rail (Asaas) off and the PIX rail (Woovi) on: the campaign sells the year in one PIX,
  // a row of the plans page only. The in-place offer lists no campaign year, so no call names one.
  it('keeps the plan price where only the PIX rail sells the campaign year, as the in-place offer does', () => {
    billingMocks.offerCard = false
    const year = memberYear()
    expect(memberCallPrice(offerPlans(), year)).toEqual({ source: 'plan', amount: 'R$10', period: '/mês', label: 'R$10/mês', was: null })
    expect(blackFridayMemberYearIn(withBlackFridayMemberYear(offerPlans(), year, 'offer'))).toBeNull()
    // The plans page keeps selling that year, in one PIX.
    const page = withBlackFridayMemberYear(memberPlanOptions({ scope: 'page', native: false }), year, 'page')
    expect(blackFridayMemberYearIn(page)).toMatchObject({ id: 'pix-annual', amount: 'R$59', planKey: 'black-2026-member-annual-pix' })
  })

  it.each([
    { market: 'card and PIX', gates: {}, campaign: true },
    { market: 'the card rail off, PIX on', gates: { offerCard: false }, campaign: false },
    { market: 'the card rail on, no PIX', gates: { pix: false, wooviPix: false, pixRecurring: false }, campaign: true },
    { market: 'no rail of the campaign', gates: { offerCard: false, wooviPix: false, pixRecurring: false }, campaign: false },
    { market: 'no yearly plan to carry it', gates: { annual: false }, campaign: false },
    { market: 'outside Brazil, card on Stripe', gates: { brazil: false, annual: false, pix: false, wooviPix: false, pixRecurring: false }, campaign: true },
    { market: 'outside Brazil, no campaign card', gates: { brazil: false, annual: false, pix: false, wooviPix: false, pixRecurring: false, offerCard: false }, campaign: false },
  ])('is always a price the in-place offer lists, from the same list: $market', ({ gates, campaign }) => {
    Object.assign(billingMocks, gates)
    const year = memberYear(billingMocks.brazil ? 'BRL' : 'USD')
    const listed = withBlackFridayMemberYear(offerPlans(), year, 'offer')
    const price = memberCallPrice(offerPlans(), year)!
    expect(price.source).toBe(campaign ? 'black-friday' : 'plan')
    // The campaign price on a call means a campaign plan in the offer, at that price, and the reverse.
    const campaignPlan = blackFridayMemberYearIn(listed)
    expect(campaignPlan?.amount ?? null).toBe(campaign ? price.amount : null)
    expect(listed.map((plan) => plan.amount)).toContain(price.amount)
    if (!campaign) expect(`${listed[0].amount}${listed[0].period}`).toBe(price.label)
  })

  it('gives the store apps no website price, and reads no campaign there', async () => {
    nativeMocks.native = true
    billingMocks.promos = blackFridayRows()
    const seen: unknown[] = []
    function Probe() {
      seen.push(useMemberCallPrice())
      return null
    }
    renderWith(authValue(), <Probe />)
    await act(async () => {})
    expect(seen.every((price) => price === null)).toBe(true)
    expect(billingMocks.promoStatus).not.toHaveBeenCalled()
  })
})

describe('a plan with a campaign price', () => {
  it('is never sent to the checkout by its intent, which would charge the full price', () => {
    const onCheckout = vi.fn()
    function Probe() {
      const choice = useMemberPlans({
        scope: 'page',
        surface: 'probe',
        offerVersion: 'probe',
        adjust: (plans) => plans.map((plan) => (plan.id === 'annual' ? { ...plan, planKey: 'black-2026-member-annual-card' as const } : plan)),
      })
      return <>
        <button type="button" onClick={() => choice.select('annual')}>pick the year</button>
        <button type="button" onClick={() => choice.checkout(onCheckout)}>buy</button>
        <output>{choice.selected?.id}</output>
      </>
    }
    renderWith(authValue(), <Probe />)
    // A regular plan goes by its intent.
    fireEvent.click(screen.getByRole('button', { name: 'buy' }))
    expect(onCheckout).toHaveBeenCalledTimes(1)
    expect(onCheckout).toHaveBeenLastCalledWith({ method: 'pix-recurring', cycle: 'monthly' })

    fireEvent.click(screen.getByRole('button', { name: 'pick the year' }))
    expect(screen.getByRole('status').textContent).toBe('annual')
    fireEvent.click(screen.getByRole('button', { name: 'buy' }))
    expect(onCheckout).toHaveBeenCalledTimes(1)
  })
})

describe('every member call prints that one price', () => {
  /** Each call on a screen of its own, as a signed-out visitor on a wide screen meets it. */
  function renderCalls() {
    const header = renderWith(authValue(), <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking' })} />)
    const chip = memberButton()?.textContent ?? ''
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    const menu = document.querySelector('.site-menu-offer')?.textContent ?? ''
    header.unmount()

    const band = renderWith(authValue(), <MemberBand onSubscribe={() => {}} />)
    const line = document.querySelector('.h1a-member')?.textContent ?? ''
    band.unmount()

    const perk = renderWith(authValue(), <DraftMemberPerk onUpsell={() => {}} />)
    const draft = document.querySelector('.draft-perk')?.textContent ?? ''
    perk.unmount()
    return { chip, menu, line, draft }
  }

  async function houseAdText() {
    const view = renderWith(authValue(), <PaperInsert slot={AD_SLOTS.footer} format="horizontal" />)
    await waitFor(() => expect(houseAds()).toHaveLength(1))
    const text = houseAds()[0].textContent ?? ''
    view.unmount()
    return text
  }

  it('prints the price of the opening plan while no campaign is open', async () => {
    const calls = { ...renderCalls(), house: await houseAdText() }
    for (const [call, text] of Object.entries(calls)) {
      expect(text, call).toContain('R$10')
      expect(text.match(/(?:R\$|US\$)\s?\d+/g), call).toEqual(['R$10'])
    }
    expect(calls.chip).toContain('Seja membro · R$10/mês')
    expect(calls.line).toContain('R$10/mês')
    expect(calls.house).toContain('Membro R$10/mês · zero anúncios')
    // The Patrono price and the yearly price left the calls: one product, one price.
    expect(calls.house).not.toContain('Patrono')
    expect(calls.line).not.toContain('R$90')
  })

  it('prints the Black Friday year on every call while the campaign sells it', async () => {
    billingMocks.promos = blackFridayRows()
    // The first reader takes the status from the server; the others share that read.
    const first = renderWith(authValue(), <MemberBand onSubscribe={() => {}} />)
    await campaignStatusRead()
    await waitFor(() => expect(document.querySelector('.h1a-member')?.textContent).toContain('R$59 no 1º ano'))

    const header = renderWith(authValue(), <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking', hideMemberOffer: false })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    const menu = document.querySelector('.site-menu-offer')
    expect(menu?.textContent).toContain('R$59 no 1º ano')
    expect(pricesIn(menu!)).toEqual(['R$59'])
    header.unmount()

    renderWith(authValue(), <DraftMemberPerk onUpsell={() => {}} />)
    expect(document.querySelector('.draft-perk')?.textContent).toContain('R$59 no 1º ano')
    expect(pricesIn(document.querySelector('.h1a-member')!)).toEqual(['R$59'])
    first.unmount()

    // With the member line gone the header button is the call of the screen, at the same price.
    renderWith(authValue(), <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking' })} />)
    await waitFor(() => expect(memberButton()?.textContent).toContain('Seja membro · R$59 no 1º ano'))
    expect(pricesIn(memberButton()!)).toEqual(['R$59'])
  })

  it('prints the Black Friday year on the house ad too', async () => {
    billingMocks.promos = blackFridayRows()
    renderWith(authValue(), <PaperInsert slot={AD_SLOTS.footer} format="horizontal" />)
    await campaignStatusRead()
    await waitFor(() => expect(houseAds()[0]?.textContent).toContain('Membro R$59 no 1º ano · zero anúncios'))
    expect(pricesIn(houseAds()[0])).toEqual(['R$59'])
  })

  it('goes back to the plan price for an account the server refuses the year to', async () => {
    billingMocks.promos = blackFridayRows({ eligible: false })
    renderWith(freeAccount(), <MemberBand onSubscribe={() => {}} />)
    await campaignStatusRead()
    expect(document.querySelector('.h1a-member')?.textContent).toContain('R$10/mês')
    expect(pricesIn(document.querySelector('.h1a-member')!)).toEqual(['R$10'])
  })
})

describe('the card rail of the campaign off and the PIX rail on', () => {
  it('prints the plan price on the header and the Home line, the price the in-place offer shows', async () => {
    billingMocks.offerCard = false
    billingMocks.promos = blackFridayRows()
    const header = renderWith(authValue(), <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking' })} />)
    await campaignStatusRead()
    expect(memberButton()?.textContent).toContain('Seja membro · R$10/mês')
    expect(pricesIn(memberButton()!)).toEqual(['R$10'])
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    expect(pricesIn(document.querySelector('.site-menu-offer')!)).toEqual(['R$10'])
    header.unmount()

    renderWith(authValue(), <>
      <MemberBand onSubscribe={() => {}} />
      <MemberOffer surface="multiplayer_private_room" onClose={() => {}} onCheckout={() => {}} onCheckoutPlan={() => {}} onSeeAllPlans={() => {}} />
    </>)
    expect(pricesIn(document.querySelector('.h1a-member')!)).toEqual(['R$10'])
    // The offer those calls open: no campaign year, no R$59, and the selected plan at the price of the calls.
    const offer = screen.getByRole('dialog')
    expect(offer.querySelector('.member-plan.is-campaign')).toBeNull()
    expect(pricesIn(offer)).not.toContain('R$59')
    expect(offer.querySelector('[role="radio"][aria-checked="true"] .member-plan-price')?.textContent).toBe('R$10/mês')
  })
})

// Lead's rule (17/11): the player sees in the picker the price the call promised. A call that
// printed the campaign price hands that to the picker it opens (`promised`), which then opens with
// the campaign year selected. A call without a price, or outside the campaign, hands over nothing,
// and the picker keeps opening on PIX Automático.
describe('a call hands the price it printed to the picker it opens', () => {
  const year = () => openBlackFridayOffers(blackFridayRows(), Date.now(), 'BRL').find((offer) => offer.key === 'member-annual') ?? null
  const callPrice = (campaign: boolean) => memberCallPrice(memberPlanOptions({ scope: 'offer', native: false }), campaign ? year() : null)

  it('promises the campaign year only for the campaign price, and only while the call draws it', () => {
    expect(memberCallPromise(callPrice(true))).toBe('black-friday')
    expect(memberCallPromise(callPrice(false))).toBeUndefined()
    expect(memberCallPromise(null)).toBeUndefined()

    const call = document.createElement('button')
    const price = document.createElement('span')
    call.append(price)
    document.body.append(call)
    try {
      expect(memberCallPromise(callPrice(true), price)).toBe('black-friday')
      // The plan price promises nothing, drawn or not: the picker opens on that plan anyway.
      expect(memberCallPromise(callPrice(false), price)).toBeUndefined()
      price.style.display = 'none'
      expect(memberCallPromise(callPrice(true), price)).toBeUndefined()
      price.style.display = ''
      call.style.display = 'none'
      expect(memberCallPromise(callPrice(true), price)).toBeUndefined()
      // A call that never rendered its price element promised nothing.
      expect(memberCallPromise(callPrice(true), null)).toBeUndefined()
    } finally {
      call.remove()
    }
  })

  /** Clicks every call of a signed-out visitor and returns what each one handed to its opener. */
  async function clickCalls(campaign: boolean) {
    billingMocks.promos = campaign ? blackFridayRows() : []
    const price = campaign ? 'R$59 no 1º ano' : 'R$10/mês'
    const handed: Record<string, unknown[]> = {}

    const onSubscribe = vi.fn()
    const band = renderWith(authValue(), <MemberBand onSubscribe={onSubscribe} />)
    await campaignStatusRead()
    await waitFor(() => expect(document.querySelector('.h1a-member')?.textContent).toContain(price))
    fireEvent.click(screen.getByRole('button', { name: 'Assinar →' }))
    handed.band = onSubscribe.mock.calls[0]
    band.unmount()

    const props = headerProps({ current: 'ranking', crumb: 'Ranking' })
    const header = renderWith(authValue(), <SiteHeader {...props} />)
    await waitFor(() => expect(memberButton()?.textContent).toContain(price))
    fireEvent.click(memberButton()!)
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    fireEvent.click(document.querySelector<HTMLElement>('.site-menu-offer')!)
    handed.header = vi.mocked(props.onUpsell).mock.calls[0]
    handed.menu = vi.mocked(props.onUpsell).mock.calls[1]
    header.unmount()

    const onUpsell = vi.fn()
    const perk = renderWith(authValue(), <DraftMemberPerk onUpsell={onUpsell} />)
    await waitFor(() => expect(document.querySelector('.draft-perk')?.textContent).toContain(price))
    fireEvent.click(document.querySelector<HTMLElement>('.draft-perk')!)
    handed.draft = onUpsell.mock.calls[0]
    perk.unmount()

    // The house ad of a screen that routes it to the member offer (the multiplayer lobby).
    const onRemoveAds = vi.fn()
    const ad = renderWith(authValue(), <PaperInsert slot={AD_SLOTS.footer} format="horizontal" onRemoveAds={onRemoveAds} />)
    await waitFor(() => expect(houseAds()[0]?.textContent).toContain(price))
    fireEvent.click(houseAds()[0])
    handed.house = onRemoveAds.mock.calls[0]
    ad.unmount()
    return handed
  }

  it('hands the campaign year over from every call that prints its price', async () => {
    expect(await clickCalls(true)).toEqual({
      band: ['black-friday'],
      header: ['header', 'black-friday'],
      menu: ['menu', 'black-friday'],
      draft: ['draft', 'black-friday'],
      house: ['black-friday'],
    })
  })

  it('hands nothing over outside the campaign: the picker opens on the plan those calls price', async () => {
    expect(await clickCalls(false)).toEqual({
      band: [undefined],
      header: ['header', undefined],
      menu: ['menu', undefined],
      draft: ['draft', undefined],
      house: [undefined],
    })
  })

  it('hands nothing over from a call whose narrow layout dropped the price', async () => {
    billingMocks.promos = blackFridayRows()
    // A tablet header keeps "Seja membro" and drops the campaign price; the menu still prints it.
    const tablet = applyDisplayRules(900, ['src/components/SiteHeader.css'])
    const props = headerProps({ current: 'ranking', crumb: 'Ranking' })
    const header = renderWith(authValue(), <SiteHeader {...props} />)
    await campaignStatusRead()
    await waitFor(() => expect(memberButton()?.textContent).toContain('R$59 no 1º ano'))
    expect(getComputedStyle(memberButton()!.querySelector('.site-header-member-price')!).display).toBe('none')
    fireEvent.click(memberButton()!)
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    fireEvent.click(document.querySelector<HTMLElement>('.site-menu-offer')!)
    expect(vi.mocked(props.onUpsell).mock.calls).toEqual([['header', undefined], ['menu', 'black-friday']])
    header.unmount()
    tablet()

    // One pixel wider, the header prints the price and promises it.
    const desktop = applyDisplayRules(901, ['src/components/SiteHeader.css'])
    const wide = headerProps({ current: 'ranking', crumb: 'Ranking' })
    const wideHeader = renderWith(authValue(), <SiteHeader {...wide} />)
    await waitFor(() => expect(memberButton()?.textContent).toContain('R$59 no 1º ano'))
    fireEvent.click(memberButton()!)
    expect(vi.mocked(wide.onUpsell).mock.calls).toEqual([['header', 'black-friday']])
    wideHeader.unmount()
    desktop()

    // The draft button of a phone reads "★ +1 sorteio", without the price.
    for (const [width, promised] of [[640, undefined], [641, 'black-friday']] as const) {
      const undo = applyDisplayRules(width, ['src/components/DraftAlbum.css'])
      const onUpsell = vi.fn()
      const perk = renderWith(authValue(), <div className="draft-screen"><DraftMemberPerk onUpsell={onUpsell} /></div>)
      await waitFor(() => expect(document.querySelector('.draft-perk')?.textContent).toContain('R$59 no 1º ano'))
      fireEvent.click(document.querySelector<HTMLElement>('.draft-perk')!)
      expect(onUpsell.mock.calls, `draft perk at ${width}px`).toEqual([['draft', promised]])
      perk.unmount()
      undo()
    }
  })
})

describe('one member call per screen', () => {
  function Call({ kind, wanted = true, name }: { kind: MemberCallKind; wanted?: boolean; name: string }) {
    const shown = useMemberCallSlot(kind, wanted)
    return shown ? <span data-call={name} /> : null
  }
  const shown = () => [...document.querySelectorAll('[data-call]')].map((node) => node.getAttribute('data-call'))

  it('shows the page line before the header button, and the header button before a house ad', () => {
    const view = render(<>
      <Call kind="house" name="house-1" />
      <Call kind="header" name="header" />
      <Call kind="page" name="page" />
    </>)
    expect(shown()).toEqual(['page'])
    view.rerender(<>
      <Call kind="house" name="house-1" />
      <Call kind="header" name="header" />
    </>)
    expect(shown()).toEqual(['header'])
    view.rerender(<Call kind="house" name="house-1" />)
    expect(shown()).toEqual(['house-1'])
    view.unmount()
    expect(memberCallClaims()).toEqual([])
  })

  it('shows one house ad of several, and a call with nothing to show leaves the slot to the next', () => {
    const view = render(<>
      <Call kind="header" wanted={false} name="header" />
      <Call kind="house" name="house-1" />
      <Call kind="house" name="house-2" />
      <Call kind="house" name="house-3" />
    </>)
    expect(shown()).toEqual(['house-1'])
    expect(memberCallClaims()).toEqual(['house', 'house', 'house'])
    // The first slot got its ad after all: the next empty slot takes the call.
    view.rerender(<>
      <Call kind="header" wanted={false} name="header" />
      <Call kind="house" wanted={false} name="house-1" />
      <Call kind="house" name="house-2" />
      <Call kind="house" name="house-3" />
    </>)
    expect(shown()).toEqual(['house-2'])
  })

  const threeSlots = <>
    <PaperInsert slot={AD_SLOTS.homeBand} slotKey="homeBand" format="horizontal" />
    <PaperInsert slot={AD_SLOTS.homeSide} slotKey="homeSide" format="rectangle" />
    <PaperInsert slot={AD_SLOTS.footer} slotKey="footer" format="horizontal" />
  </>

  /** Every blocked slot has reported its outcome, so each one would show its fallback if it could. */
  async function slotsSettled(gtag: ReturnType<typeof vi.fn>, count: number) {
    await waitFor(() => expect(gtag.mock.calls.filter(([, name, payload]) => name === 'ad_slot_outcome' && payload.outcome === 'blocked')).toHaveLength(count))
  }

  function trackAnalytics() {
    const gtag = vi.fn()
    ;(window as unknown as { gtag: typeof gtag }).gtag = gtag
    return gtag
  }

  it('shows one house ad on a screen whose three ad slots got no ad', async () => {
    const gtag = trackAnalytics()
    renderWith(authValue(), threeSlots)
    await slotsSettled(gtag, 3)
    expect(houseAds()).toHaveLength(1)
    expect(document.querySelectorAll('.ad-slot')).toHaveLength(1)
  })

  it('shows no house ad on the Home, whose member line is the call of the screen', async () => {
    const gtag = trackAnalytics()
    renderWith(authValue(), <>
      {threeSlots}
      <MemberBand onSubscribe={() => {}} />
    </>)
    await slotsSettled(gtag, 3)
    expect(houseAds()).toHaveLength(0)
    expect(document.querySelectorAll('.h1a-member')).toHaveLength(1)
  })

  it('shows no house ad on a screen with the header button, and one where the header shows "Entrar"', async () => {
    const gtag = trackAnalytics()
    const wide = renderWith(authValue(), <>
      <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking' })} />
      {threeSlots}
    </>)
    await slotsSettled(gtag, 3)
    expect(memberButton()).not.toBeNull()
    expect(houseAds()).toHaveLength(0)
    wide.unmount()

    gtag.mockClear()
    screenWidth(true)
    renderWith(authValue(), <>
      <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking' })} />
      {threeSlots}
    </>)
    await slotsSettled(gtag, 3)
    expect(memberButton()).toBeNull()
    expect(houseAds()).toHaveLength(1)
  })

  it('leaves the screen a campaign ends on to its invitation: no header button, no house ad', async () => {
    const gtag = trackAnalytics()
    renderWith(authValue(), <>
      <SiteHeader {...headerProps({ current: 'daily', crumb: 'Desafio do Dia' })} />
      <CampaignMembershipOffer kicker="Segunda tentativa" headline="Não termina o dia assim." onClick={() => {}} />
      {threeSlots}
    </>)
    await slotsSettled(gtag, 3)
    expect(document.querySelectorAll('.title-win-upsell')).toHaveLength(1)
    expect(memberButton()).toBeNull()
    expect(houseAds()).toHaveLength(0)
  })

  it('keeps the header button of the store apps next to the invitation at the end of a campaign', () => {
    nativeMocks.native = true
    renderWith(authValue(), <>
      <SiteHeader {...headerProps({ current: 'daily', crumb: 'Desafio do Dia' })} />
      <CampaignMembershipOffer kicker="Segunda tentativa" headline="Não termina o dia assim." onClick={() => {}} />
    </>)
    expect(document.querySelectorAll('.title-win-upsell')).toHaveLength(1)
    expect(memberButton()).not.toBeNull()
  })

  it('keeps one card per slot in the store apps', async () => {
    nativeMocks.native = true
    renderWith(authValue(), threeSlots)
    await waitFor(() => expect(houseAds()).toHaveLength(3))
  })
})

describe('the header on a phone', () => {
  it('gives a signed-out visitor "Entrar" in place of the member button', () => {
    screenWidth(true)
    const props = headerProps()
    renderWith(authValue(), <SiteHeader {...props} />)
    expect(memberButton()).toBeNull()
    const signIn = screen.getByRole('button', { name: 'Entrar ou criar conta' })
    expect(signIn.textContent).toBe('Entrar')
    fireEvent.click(signIn)
    expect(props.onAccount).toHaveBeenCalledTimes(1)
  })

  it('changes nothing for a signed-in free account: the member button and the avatar', () => {
    screenWidth(true)
    renderWith(freeAccount(), <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking' })} />)
    expect(memberButton()?.textContent).toContain('Membro')
    expect(screen.queryByRole('button', { name: 'Entrar ou criar conta' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Abrir conta' })).toBeTruthy()
  })

  it('keeps both the member button and "Entrar" on a wide screen', () => {
    renderWith(authValue(), <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking' })} />)
    expect(memberButton()).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Entrar ou criar conta' })).toBeTruthy()
  })

  it('hides the member button on a screen that has its own member call, at any width', () => {
    renderWith(authValue(), <SiteHeader {...headerProps({ hideMemberOffer: true })} />)
    expect(memberButton()).toBeNull()
    expect(screen.getByRole('button', { name: 'Entrar ou criar conta' })).toBeTruthy()
    // The menu keeps its offer: it is a screen of its own.
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    expect(document.querySelector('.site-menu-offer')).not.toBeNull()
  })

  it('keeps the member button of the store apps for a signed-out player', () => {
    screenWidth(true)
    nativeMocks.native = true
    renderWith(authValue(), <SiteHeader {...headerProps()} />)
    expect(memberButton()).not.toBeNull()
  })

  it('shows "Entrar" on a phone in the stylesheet of the header and in the first-paint shell', () => {
    const phoneRules = (css: string) => css.slice(css.indexOf('@media (max-width: 640px)'))
    const hidden = /\.site-header-signin\s*,[^{}]*\{\s*display:\s*none|\.site-header-signin\s*\{[^}]*display:\s*none/
    const header = readFileSync(resolve(__dirname, '../src/components/SiteHeader.css'), 'utf8')
    const shell = readFileSync(resolve(__dirname, '../index.html'), 'utf8')
    expect(header.replace(/:root\.native-app \.site-header-signin \{ display: none; \}/, '')).not.toMatch(hidden)
    expect(phoneRules(shell)).not.toMatch(hidden)
    // The store apps keep "Entrar" in the menu.
    expect(header).toContain(':root.native-app .site-header-signin { display: none; }')
    expect(shell).toContain('class="site-header-signin"')
  })

  it('paints the Home of the website without the member button, and the store apps with it', () => {
    const source = readFileSync(resolve(__dirname, '../index.html'), 'utf8')
    const shellHeader = (html: string) => {
      const dom = new JSDOM(html)
      const display = (selector: string) => {
        const node = dom.window.document.querySelector(selector)
        return node ? dom.window.getComputedStyle(node).display : null
      }
      return { marked: dom.window.document.documentElement.classList.contains('native-shell'), member: display('[data-shell-member]'), signIn: display('[data-shell-signin]') }
    }
    // The website: the member line of the Home is the call of the screen, so the shell shows "Entrar" only.
    expect(shellHeader(source)).toEqual({ marked: false, member: 'none', signIn: 'inline-block' })
    // The store build marks the document and keeps the header the apps had.
    expect(shellHeader(transformNativeIndexHtml(source))).toMatchObject({ marked: true, member: 'inline-flex' })
    // Only the shell button is hidden: the rule never reaches the button React renders on other screens.
    const rule = source.match(/[^{}]*\{\s*display:\s*none;\s*\}/g)?.filter((css) => css.includes('data-shell-member')) ?? []
    expect(rule.map((css) => css.replace(/\/\*[\s\S]*?\*\//g, '').trim())).toEqual(['html:not(.native-shell) .site-header [data-shell-member] { display: none; }'])
    // On a phone the apps show no "Entrar" at the first paint either.
    const phone = source.slice(source.indexOf('@media (max-width: 640px)'))
    expect(phone).toContain('.native-shell [data-shell-signin] { display: none; }')
  })
})

// From 641px up the header prints the path of an inner page ("← Início / Ranking"). Up to 900px
// the buttons give way so that the path is never the text that gets cut: the member button drops
// its price, then the account beside it becomes its avatar, then the button says "★ Membro". The
// test adds up the row as Chromium draws it and asks that it fit at every width. The store apps
// take the same steps on a tablet; they print no website price at any width.
describe('the header between a phone and a desktop', () => {
  const headerCss = readFileSync(resolve(__dirname, '../src/components/SiteHeader.css'), 'utf8')
  const LANGS = ['pt', 'en', 'es'] as const
  type HeaderLang = typeof LANGS[number]
  const WIDTHS = Array.from({ length: 900 - 641 + 1 }, (_, i) => 641 + i)
  /** The room a classic scrollbar takes from the page (Windows, Linux). */
  const SCROLLBAR = 17

  /**
   * Every page name the header prints beside the member button, per language: the `headerCrumb` of
   * App.tsx, without the two pages that hide the button (`hideMemberOffer`).
   */
  const pageNames = (() => {
    const app = readFileSync(resolve(__dirname, '../src/App.tsx'), 'utf8')
    const body = app.slice(app.indexOf('function headerCrumb('), app.indexOf('function menuItemFor('))
    const names = [...body.matchAll(/case '(\w+)': return L\('([^']+)', '([^']+)', '([^']+)'\)/g)]
    const beside = names.filter((match) => match[1] !== 'benefits' && match[1] !== 'subscription')
    if (beside.length !== names.length - 2 || beside.length < 10) throw new Error('headerCrumb of App.tsx changed its shape: read the page names again.')
    return Object.fromEntries(LANGS.map((lang, at) => [lang, beside.map((match) => match[at + 2])])) as Record<HeaderLang, string[]>
  })()
  const HOME: Record<HeaderLang, string> = { pt: '← Início', en: '← Home', es: '← Inicio' }

  // The advance of the Anton glyphs of the button, in font units of 2048 per em
  // (public/fonts/anton-latin.woff2). Anton has no ★: the system font draws it, 1em wide.
  const ANTON_ADVANCE: Record<string, number> = {
    A: 994, B: 980, C: 971, D: 1010, E: 843, F: 817, G: 993, H: 1022, I: 464, J: 955, K: 967, L: 814, M: 1528,
    N: 1020, O: 996, P: 967, R: 976, S: 945, T: 810, U: 970, Y: 914, Z: 840, Ê: 843,
    0: 1012, 1: 677, $: 946, '/': 830, '·': 480, ' ': 480,
  }
  /** The member button: 17px Anton in capitals, 0.02em between letters, 16px of padding and a 3px border. */
  function buttonWidth(text: string): number {
    const em = [...text.toUpperCase()].reduce((sum, glyph) => {
      if (glyph === '★') return sum + 1
      if (!(glyph in ANTON_ADVANCE)) throw new Error(`No Anton advance for "${glyph}": read it from the font file and add it.`)
      return sum + ANTON_ADVANCE[glyph] / 2048
    }, 0)
    return 17 * (em + 0.02 * [...text].length) + 2 * 16 + 2 * 3
  }
  /** The path: 13px Courier Prime (every glyph 1228/2048 em) with 0.08em between letters, and 2px between its three parts. */
  const crumbWidth = (lang: HeaderLang, page: string) => [...`${HOME[lang]}/${page}`].length * 13 * (1228 / 2048 + 0.08) + 2 * 2
  /** "Entrar" in 16px Archivo Narrow bold, with 16px of padding and a 2px border, as Chromium draws it. */
  const SIGN_IN: Record<string, number> = { Entrar: 74.6, 'Sign in': 79.8 }
  // The rest of the row: the page margins, the logo "38–0" (40px Anton), the gap after it, the gap
  // before the buttons, the gaps between them and the menu button.
  const PAGE_MARGIN = 20
  const LOGO = 73.4
  const [BRAND_GAP, HEADER_GAP, ACTIONS_GAP, MENU] = [18, 20, 12, 46]

  const find = (selector: string) => document.querySelector(selector)
  /** A header at `width`: what the stylesheet draws of it, and the room it takes with the longest page name. */
  function headerAt(width: number, lang: HeaderLang) {
    const resolver = createCssResolver([headerCss], { width })
    const declared = (node: Element, property: string) => resolver.winners(node).get(property)?.value ?? null
    const drawn = (node: Element | null): node is Element => {
      for (let at = node; at; at = at.parentElement) if (declared(at, 'display') === 'none') return false
      return node !== null
    }
    /** The text of a node as the stylesheet leaves it: without the parts it hides. */
    const text = (node: Node): string => (node instanceof Element
      ? drawn(node) ? [...node.childNodes].map(text).join('') : ''
      : node.textContent ?? '')
    const px = (value: string | null): number | null => {
      if (value === null) return null
      const fixed = /^([\d.]+)px$/.exec(value)
      if (fixed) return Number(fixed[1])
      const capped = /^min\(([\d.]+)px, calc\(100vw - ([\d.]+)px\)\)$/.exec(value)
      if (!capped) throw new Error(`Unsupported length: ${value}`)
      return Math.min(Number(capped[1]), width - Number(capped[2]))
    }

    const button = find('.site-header-member')
    const account = find('.site-header-account')
    const signIn = find('.site-header-signin')
    const name = find('.site-header-account-text')
    const buttonText = button ? text(button) : null
    const accountWidth = account
      // With its name the account takes up to its `max-width`; without it, the `width` of the avatar button.
      ? px(declared(account, drawn(name) ? 'max-width' : 'width'))
      : null
    if (account && accountWidth === null) throw new Error(`The account has no ${drawn(name) ? 'max-width' : 'width'} at ${width}px.`)
    const right = account ? accountWidth! : drawn(signIn) ? SIGN_IN[text(signIn)] : 0
    if (Number.isNaN(right) || right === undefined) throw new Error(`No width for "${signIn ? text(signIn) : ''}": measure it and add it.`)
    const crumb = Math.max(...pageNames[lang].map((page) => crumbWidth(lang, page)))
    return {
      crumb: drawn(find('.site-header-crumb')),
      button: buttonText,
      name: drawn(name),
      accountWidth,
      price: drawn(find('.site-header-member-price')),
      /** The width of the row with the longest page name of the language. */
      taken: () => 2 * PAGE_MARGIN + LOGO + BRAND_GAP + crumb + HEADER_GAP
        + (buttonText ? buttonWidth(buttonText) + ACTIONS_GAP : 0) + (right ? right + ACTIONS_GAP : 0) + MENU,
    }
  }

  const VIEWERS = [
    { who: 'a visitor', auth: () => authValue() },
    // The longest nickname an account can have: the account button is as wide as the stylesheet lets it.
    { who: 'a free account', auth: () => ({ ...freeAccount(), displayName: 'Um Apelido Bem Comprido!' }) },
  ]
  const CAMPAIGN = [
    { campaign: 'outside the campaign', black: false, app: false },
    { campaign: 'in the Black Friday', black: true, app: false },
    // A store app reads no campaign: its button never has a price.
    { campaign: 'in a store app', black: false, app: true },
  ]
  const cases = VIEWERS.flatMap((viewer) => CAMPAIGN.flatMap((time) => LANGS.map((lang) => ({ ...viewer, ...time, lang }))))

  async function renderInnerHeader(auth: AuthValue, lang: HeaderLang, black: boolean, app = false) {
    setLang(lang)
    billingMocks.promos = black ? blackFridayRows() : []
    nativeMocks.native = app
    document.documentElement.classList.toggle('native-app', app)
    const view = renderWith(auth, <SiteHeader {...headerProps({ current: 'ranking', crumb: pageNames[lang][0] })} />)
    if (app) {
      expect(find('.site-header-member-price')).toBeNull()
      return view
    }
    await campaignStatusRead()
    await waitFor(() => expect(find('.site-header-member-price')?.textContent).toContain(black ? 'R$59' : 'R$10'))
    return view
  }

  /** `641-680` for a run of widths, so a failure names the range and not 40 numbers. */
  function ranges(widths: number[]): string {
    const runs: [number, number][] = []
    for (const width of widths) {
      const last = runs.at(-1)
      if (last && last[1] === width - 1) last[1] = width
      else runs.push([width, width])
    }
    return runs.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(', ')
  }

  afterEach(() => document.documentElement.classList.remove('native-app'))

  it('adds the row up as Chromium draws it', () => {
    // The widths the browser measured on /ranking, and with the longest page name of each language.
    const paths = { pt: { Ranking: 145.4, 'Meu jogador': 180.8 }, en: { Ranking: 127.8, Multiplayer: 163.1 }, es: { Ranking: 145.4, Multijugador: 189.6 } }
    for (const lang of LANGS) {
      for (const [page, width] of Object.entries(paths[lang])) expect(Math.abs(crumbWidth(lang, page) - width), `${lang} ${page}`).toBeLessThan(0.2)
      // The second page of each row is the longest name of its language.
      expect(Math.max(...pageNames[lang].map((page) => crumbWidth(lang, page))), lang).toBe(crumbWidth(lang, Object.keys(paths[lang])[1]))
    }
    // The browser kerns the button up to 1px tighter or wider than the sum of its glyphs.
    const measured = {
      '★ Seja membro': 156, '★ Become a member': 188.4, '★ Hazte miembro': 166.9,
      '★ Membro': 119.3, '★ Member': 118, '★ Miembro': 123.5,
      '★ Seja membro · R$10/mês': 236.1, '★ Become a member · R$10/month': 286.3, '★ Hazte miembro · R$10/mes': 247,
    }
    for (const [text, width] of Object.entries(measured)) expect(Math.abs(buttonWidth(text) - width), text).toBeLessThan(1)
  })

  it.each(cases)('never cuts the path of the page for $who $campaign, in $lang', async ({ auth, lang, black, app }) => {
    await renderInnerHeader(auth(), lang, black, app)
    const tight = WIDTHS.filter((width) => {
      const header = headerAt(width, lang)
      expect(header.crumb, `the path at ${width}px`).toBe(true)
      return header.taken() > width - SCROLLBAR
    })
    expect(ranges(tight), 'widths where the row is wider than the page').toBe('')
  })

  it.each(cases)('lets the buttons give way step by step for $who $campaign, in $lang', async ({ auth, lang, black, app }) => {
    const signedIn = auth().isRegistered
    await renderInnerHeader(auth(), lang, black, app)
    const long = { pt: '★ Seja membro', en: '★ Become a member', es: '★ Hazte miembro' }[lang]
    const short = { pt: '★ Membro', en: '★ Member', es: '★ Miembro' }[lang]
    const price = black ? { pt: 'R$59 no 1º ano', en: 'R$59 for the first year', es: 'R$59 el 1.er año' }[lang] : { pt: 'R$10/mês', en: 'R$10/month', es: 'R$10/mes' }[lang]
    const steps = (width: number) => { const { button, name, price: priced } = headerAt(width, lang); return { button, name, priced } }
    // A phone: no path, the short button, the avatar.
    expect(headerAt(640, lang)).toMatchObject({ crumb: false, button: short, name: false })
    for (const width of [641, 680]) expect(steps(width), `${width}px`).toEqual({ button: short, name: false, priced: false })
    for (const width of [681, 760]) expect(steps(width), `${width}px`).toEqual({ button: long, name: false, priced: false })
    for (const width of [761, 900]) expect(steps(width), `${width}px`).toEqual({ button: long, name: signedIn, priced: false })
    // A desktop prints the price, and the name has its 240px again. A store app has no price to print.
    expect(steps(901)).toEqual(app ? { button: long, name: signedIn, priced: false } : { button: `${long} · ${price}`, name: signedIn, priced: true })
    if (!signedIn) return
    // The avatar button is the 44px of a touch target. Beside the full button the name grows with the page.
    expect([641, 760].map((width) => headerAt(width, lang).accountWidth)).toEqual([44, 44])
    expect([761, 800, 835, 900, 901].map((width) => headerAt(width, lang).accountWidth)).toEqual([166, 205, 240, 240, 240])
  })

  it('keeps the name of an account that has no member button beside it', async () => {
    // A member, and a free account on the plans page: the row has room for the name from 641px.
    for (const view of [
      () => renderWith({ ...freeAccount(), paid: true }, <SiteHeader {...headerProps({ current: 'ranking', crumb: 'Ranking' })} />),
      () => renderWith(freeAccount(), <SiteHeader {...headerProps({ current: null, crumb: 'Membro', hideMemberOffer: true })} />),
    ]) {
      const header = view()
      expect(memberButton()).toBeNull()
      for (const width of [641, 700, 761, 900]) expect(headerAt(width, 'pt'), `${width}px`).toMatchObject({ crumb: true, name: true, accountWidth: 240 })
      header.unmount()
    }
  })

  it('gives the store apps the header of the website at every width up to 900px, and no price above', async () => {
    for (const lang of LANGS) {
      for (const auth of [authValue, freeAccount]) {
        const drawnAt = (width: number) => { const { crumb, button, name, accountWidth } = headerAt(width, lang); return { width, crumb, button, name, accountWidth } }
        const site = await renderInnerHeader(auth(), lang, false)
        const website = WIDTHS.map(drawnAt)
        site.unmount()
        const view = await renderInnerHeader(auth(), lang, false, true)
        expect(WIDTHS.map(drawnAt), `${lang}, ${auth().isRegistered ? 'a free account' : 'a visitor'}`).toEqual(website)
        // Above 900px the website adds its price; the app keeps the full button and the name.
        const long = { pt: '★ Seja membro', en: '★ Become a member', es: '★ Hazte miembro' }[lang]
        for (const width of [901, 1024]) {
          expect(headerAt(width, lang), `${lang} at ${width}px`).toMatchObject({ crumb: true, button: long, price: false, name: auth().isRegistered, accountWidth: auth().isRegistered ? 240 : null })
        }
        view.unmount()
      }
    }
  })
})

describe('the menu', () => {
  function menuControls(auth: AuthValue) {
    renderWith(auth, <SiteHeader {...headerProps()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menu' }))
    const menu = screen.getByRole('dialog', { name: 'Menu' })
    const content = menu.querySelector('.site-menu-content') as HTMLElement
    const footer = menu.querySelector('.site-menu-footer') as HTMLElement
    return {
      menu,
      footer,
      // The controls of the scrolling list, top to bottom.
      list: [...content.children].map((node) => node.className.split(' ')[0]),
      offer: content.querySelector<HTMLElement>('.site-menu-offer'),
    }
  }

  it('opens with "Entrar / criar conta" and ends with the member offer for a signed-out visitor', () => {
    const { list, footer, offer, menu } = menuControls(authValue())
    expect(list[0]).toBe('site-menu-account')
    expect(list.at(-1)).toBe('site-menu-offer')
    expect(list.filter((name) => name === 'site-menu-offer' || name === 'site-menu-account')).toHaveLength(2)
    expect(within(menu).getByRole('button', { name: 'Entrar ou criar conta' }).textContent).toBe('Entrar / criar conta')
    // The footer keeps the links only: the account is not listed twice.
    expect(footer.querySelector('.site-menu-account')).toBeNull()
    expect(offer?.textContent).toContain('Seja membro')
  })

  it('changes nothing for a signed-in free account: the offer on top, "Minha conta" in the footer', () => {
    const { list, footer } = menuControls(freeAccount())
    expect(list[0]).toBe('site-menu-offer')
    expect(list).not.toContain('site-menu-account')
    expect(footer.querySelector('.site-menu-account')?.textContent).toBe('Minha conta')
  })

  it('shows a member no offer', () => {
    const { list, offer } = menuControls({ ...freeAccount(), paid: true })
    expect(offer).toBeNull()
    expect(list).not.toContain('site-menu-offer')
  })

  it('keeps the menu of the store apps as it was for a signed-out player', () => {
    nativeMocks.native = true
    const { list, footer } = menuControls(authValue())
    expect(list[0]).toBe('site-menu-offer')
    expect(footer.querySelector('.site-menu-account')?.textContent).toBe('Entrar / criar conta')
  })
})
