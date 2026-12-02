// @vitest-environment jsdom
//
// The player sees in the picker the price the call promised (lead's rule, 17/11). These tests mount
// the real App and take both paths from a member call to a plan picker:
//
// - a call that printed the Black Friday price (the member line of the Home, the button of the
//   account drawer, a house ad): the picker it opens, the plans page or the in-place offer, opens
//   with the campaign year selected, at that price;
// - a call without a price (a ★ lock of the Home), or any call outside the campaign: the picker
//   opens on PIX Automático, as the owner decided on 17/11.
//
// A promise belongs to one click: the next call without a price opens on PIX Automático again.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openBenefits } from '../src/adblock'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'

const harness = vi.hoisted(() => ({ promos: [] as unknown[] }))

// The Brazilian website with every rail on: card (Asaas), PIX Automático and the one-time PIX (Woovi).
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => true,
  billingConfigured: () => true,
  annualBillingAvailable: () => true,
  pixAvailable: () => true,
  wooviPixAvailable: () => true,
  pixRecurringAvailable: () => true,
  asaasCardOffersAvailable: () => true,
  stripeCardOffersAvailable: () => false,
  priceLabel: (cycle: 'monthly' | 'annual' = 'monthly') => (cycle === 'annual' ? 'R$90/ano' : 'R$10/mês'),
  fetchMembershipPromoStatus: async () => harness.promos,
}))
// No one-time notice covers the Home: these tests are about the calls of the page.
vi.mock('../src/campaignNotice', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/campaignNotice')>(),
  claimCampaignNotice: (campaign: string, userId: string | null) => ({
    key: `${campaign}:${userId ?? 'guest'}`,
    result: Promise.resolve(false),
  }),
  markCampaignNoticeShown: () => {},
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
// Same stubs as tests/black-friday-back-to-plans.test.tsx: no ads, squads, Season or room here.
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/data/squads', () => ({
  loadPool: async () => [],
  loadChampionsPool: async () => [],
  getPool: () => [],
  getChampionsPool: () => [],
}))
vi.mock('../src/screens/Season', () => ({ Season: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

const HOUR = 3_600_000

function blackFridayRows() {
  const startsAt = new Date(Date.now() - HOUR).toISOString()
  const endsAt = new Date(Date.now() + 48 * HOUR).toISOString()
  return [
    { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, remaining: 999_000, startsAt, endsAt, active: true, eligible: true },
    { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, remaining: 999_000, startsAt, endsAt, active: true, eligible: true },
  ]
}

function freeAccount(): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: 'user-member-call',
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
  }
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  harness.promos = blackFridayRows()
})

afterEach(() => {
  history.replaceState(null, '', '/')
})

async function renderHome(account: AuthValue = freeAccount()) {
  history.replaceState(null, '', '/')
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])
  return render(
    <AuthCtx.Provider value={account}>
      <App />
    </AuthCtx.Provider>,
  )
}

/** The member line of the Home, once it prints `price`. */
async function memberLine(price: string): Promise<HTMLElement> {
  return waitFor(() => {
    const line = document.querySelector<HTMLElement>('.h1a-member')
    expect(line?.textContent).toContain(price)
    return line!
  })
}

/** The plans of a picker as `plan:selected`, in order. */
function picked(scope: HTMLElement): string[] {
  return within(scope).getAllByRole('radio').map((radio) => `${radio.getAttribute('data-plan')}:${radio.getAttribute('aria-checked')}`)
}

async function plansPage(): Promise<HTMLElement> {
  await waitFor(() => expect(location.pathname).toBe('/benefits'))
  return waitFor(() => {
    const page = document.querySelector<HTMLElement>('.benefits-page')
    expect(page?.querySelector('[role="radiogroup"]')).toBeTruthy()
    return page!
  })
}

/** Back to the Home, as the back button of the browser does. */
async function backHome() {
  await act(async () => { history.back() })
  await waitFor(() => expect(location.pathname).toBe('/'))
}

// A call that printed R$59 opens on the year in one PIX: the rail marked on the website, where the
// card year opened by default was almost never paid (t_98c1393c). The in-place offer lists that year
// in place of the card one.
const YEAR_SELECTED = ['pix-recurring:false', 'annual:false', 'pix-annual:true', 'monthly:false', 'pix:false']
const OFFER_YEAR_SELECTED = ['pix-recurring:false', 'pix-annual:true', 'monthly:false', 'pix:false']
const OFFER_PIX_SELECTED = ['pix-recurring:true', 'pix-annual:false', 'monthly:false', 'pix:false']

it('opens the plans page with the Black Friday year selected after a call that printed R$59', async () => {
  await renderHome()
  const line = await memberLine('R$59 no 1º ano')
  fireEvent.click(within(line).getByRole('button', { name: 'Assinar →' }))

  const page = await plansPage()
  await waitFor(() => expect(picked(page)).toEqual(YEAR_SELECTED))
  // The selected plan and the main button carry the price of the call.
  const year = page.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')!
  expect(year.classList.contains('is-campaign')).toBe(true)
  expect(year.querySelector('.member-plan-price b')?.textContent).toBe('R$59')
  expect(within(page).getByRole('button', { name: 'Pagar R$59 no PIX →' })).toBeTruthy()
  expect(within(page).queryByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeNull()

  // The promise belonged to that click. A lock of the Home prints no price: its offer, and the page
  // behind "Ver todos os planos", open on PIX Automático.
  await backHome()
  fireEvent.click(await waitFor(() => document.querySelector<HTMLElement>('[data-multiplayer-chip="private"]')!))
  const offer = await screen.findByRole('dialog', { name: /Sala privada/ })
  expect(picked(offer)).toEqual(OFFER_PIX_SELECTED)
  expect(within(offer).getByRole('button', { name: '★ Assinar com PIX Automático · R$10 →' })).toBeTruthy()
  // The campaign year is one tap away in the offer, at the campaign price.
  expect(offer.querySelector('[data-plan="pix-annual"] .member-plan-price b')?.textContent).toBe('R$59')
  fireEvent.click(within(offer).getByRole('button', { name: 'Ver todos os planos →' }))
  const pageAgain = await plansPage()
  expect(picked(pageAgain)).toEqual(['pix-recurring:true', 'annual:false', 'pix-annual:false', 'monthly:false', 'pix:false'])
  expect(within(pageAgain).getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeTruthy()
})

it('opens the plans page on PIX Automático after the same call outside the campaign', async () => {
  harness.promos = []
  await renderHome()
  const line = await memberLine('R$10/mês')
  fireEvent.click(within(line).getByRole('button', { name: 'Assinar →' }))

  const page = await plansPage()
  expect(picked(page)).toEqual(['pix-recurring:true', 'annual:false', 'monthly:false', 'pix:false'])
  expect(page.querySelector('.member-plan.is-campaign')).toBeNull()
  // The price of the call is the price of the selected plan.
  expect(page.querySelector('[role="radio"][aria-checked="true"] .member-plan-price')?.textContent).toBe('R$10/mês')
  expect(within(page).getByRole('button', { name: 'Assinar com PIX Automático · R$10 →' })).toBeTruthy()
})

it('opens the in-place offer with the Black Friday year selected after a house ad that printed R$59, and keeps it on the plans page', async () => {
  await renderHome()
  await memberLine('R$59 no 1º ano')
  // What the house ad of the multiplayer lobby sends on a click (`PaperInsert`, `onRemoveAds`).
  act(() => openBenefits('ad_slot', 'black-friday'))

  const offer = await screen.findByRole('dialog')
  await waitFor(() => expect(picked(offer)).toEqual(OFFER_YEAR_SELECTED))
  expect(within(offer).getByRole('button', { name: '★ Pagar R$59 no PIX →' })).toBeTruthy()
  fireEvent.click(within(offer).getByRole('button', { name: 'Ver todos os planos →' }))
  const page = await plansPage()
  await waitFor(() => expect(picked(page)).toEqual(YEAR_SELECTED))

  // The same event from a link without a price ("Não quer ver anúncios? Vire membro").
  await backHome()
  act(() => openBenefits('filled_ad'))
  const plain = await screen.findByRole('dialog')
  expect(picked(plain)).toEqual(OFFER_PIX_SELECTED)
})

it('opens the plans page with the Black Friday year selected from the button of the account drawer that printed R$59', async () => {
  await renderHome()
  await memberLine('R$59 no 1º ano')
  fireEvent.click(screen.getByRole('button', { name: 'Abrir conta' }))
  const drawer = await screen.findByRole('dialog', { name: 'Sua conta' })
  fireEvent.click(await within(drawer).findByRole('button', { name: 'Assinar · R$59 no 1º ano' }))

  const page = await plansPage()
  await waitFor(() => expect(picked(page)).toEqual(YEAR_SELECTED))
  expect(screen.queryByRole('dialog', { name: 'Sua conta' })).toBeNull()
})

it('opens the plans page with the Black Friday year selected from the member line of the sign-in sheet that printed R$59', async () => {
  await renderHome({ ...freeAccount(), userId: null, email: null, isRegistered: false, displayName: null })
  await memberLine('R$59 no 1º ano')
  fireEvent.click(screen.getByRole('button', { name: 'Entrar ou criar conta' }))
  const sheet = await screen.findByRole('dialog', { name: 'Entrar ou criar conta' })
  fireEvent.click(await within(sheet).findByRole('button', { name: /Membro · R\$59 no 1º ano/ }))

  const page = await plansPage()
  await waitFor(() => expect(picked(page)).toEqual(YEAR_SELECTED))
})
