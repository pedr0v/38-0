// @vitest-environment jsdom
//
// "Voltar aos planos" of a Black Friday PIX that the card checkout of the same offer canceled (QA of
// PR #54, 11/11): it must lead to the plans page at that offer, with the account sheet closed. Before,
// it took the drawer back to "Sua conta", which on a phone covered the offers. These tests mount the
// real App: Benefits, the account drawer and the real PIX checkout, with the payment calls stubbed.
//
// On the plans page the member year of the campaign is a plan of the picker, bought with the main
// button of the plan card. The Patrono offers are cards with their own Cartão/Pix buttons inside the
// Patrono section, which is folded for a free account.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'

const harness = vi.hoisted(() => ({
  startCheckout: vi.fn(),
  createWooviCheckout: vi.fn(),
  getWooviCheckoutStatus: vi.fn(),
  refreshProfile: vi.fn(async () => false),
  promos: [] as unknown[],
  // The website outside Brazil: Stripe sells the offers in US dollars and no Brazilian rail exists.
  usd: false,
}))

vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => !harness.usd,
  wooviPixAvailable: () => !harness.usd,
  asaasCardOffersAvailable: () => !harness.usd,
  stripeCardOffersAvailable: () => harness.usd,
  billingConfigured: () => true,
  fetchMembershipPromoStatus: async () => harness.promos,
  startCheckout: harness.startCheckout,
}))
vi.mock('../src/wooviBilling', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/wooviBilling')>(),
  createWooviCheckout: harness.createWooviCheckout,
  getWooviCheckoutStatus: harness.getWooviCheckoutStatus,
}))
// Only the Black Friday notice claims its one-time slot, so no other club notice covers Home.
vi.mock('../src/campaignNotice', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/campaignNotice')>(),
  claimCampaignNotice: (campaign: string, userId: string | null) => ({
    key: `${campaign}:${userId ?? 'guest'}`,
    result: Promise.resolve(campaign === 'black-friday-2026'),
  }),
  markCampaignNoticeShown: () => {},
}))
// The player card reads two per-user RPCs. The tests stub that read, so no request leaves.
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
// Same stubs as tests/paper-insert-navigation.test.tsx: these tests never open the ads, the squads,
// the Season or a multiplayer room.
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
    userId: 'user-black-friday',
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
    refreshProfile: harness.refreshProfile,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
}

let scrolled: Element[] = []

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  // The notice opens only after a first finished campaign: this account has one on its wall.
  localStorage.setItem('38-0:campanhas:user:user-black-friday', JSON.stringify([
    { teamName: 'Craque XI', mode: 'roundRobin', w: 20, d: 10, l: 8, outcome: 'CAMPEÃO', date: '2026-11-01' },
  ]))
  scrolled = []
  harness.usd = false
  harness.promos = blackFridayRows()
  harness.refreshProfile.mockClear()
  harness.startCheckout.mockReset().mockImplementation(async (plan: string) => ({
    ok: true,
    inline: { provider: 'woovi', plan, attemptId: `attempt-${plan}` },
  }))
  harness.createWooviCheckout.mockReset().mockImplementation(async ({ plan, attemptId }: { plan: string; attemptId: string }) => ({
    ok: true,
    provider: 'woovi',
    plan,
    attemptId,
    status: 'pending',
    brCode: '00020101021226850014br.gov.bcb.pix',
    qrCodeImage: 'data:image/png;base64,cXItY29kZQ==',
  }))
  // The other tab opened the card checkout of the same offer: asaas-checkout deleted this QR.
  harness.getWooviCheckoutStatus.mockReset().mockResolvedValue({ ok: true, status: 'canceled', paid: false, reason: 'superseded' })
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: function (this: Element) { scrolled.push(this) },
  })
})

afterEach(() => {
  delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  history.replaceState(null, '', '/')
})

async function renderApp(path: string, account: AuthValue = freeAccount()) {
  history.replaceState(null, '', path)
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

function offerCard(offer: string): HTMLElement {
  const node = document.querySelector<HTMLElement>(`.benefits-page [data-offer="${offer}"]`)
  if (!node) throw new Error(`The plans page shows no ${offer} offer card`)
  return node
}

/** The button in the title of the Patrono section of the plans page. */
function patronSection(): HTMLElement {
  return screen.getByRole('button', { name: /^Patrono: banca o jogo/ })
}

/**
 * A plan of the picker that sells the Black Friday member year: `annual` by card, `pix-annual` in
 * one PIX. Without a plan, the first of them: the one "Voltar aos planos" brings into view.
 */
function campaignPlan(plan?: 'annual' | 'pix-annual'): HTMLElement {
  const node = document.querySelector<HTMLElement>(`.benefits-page .member-plan.is-campaign${plan ? `[data-plan="${plan}"]` : ''}`)
  if (!node) throw new Error(`The plan picker lists no Black Friday plan${plan ? ` ${plan}` : ''}`)
  return node
}

/** Buys the member year on the plans page: its plan in the picker, then the main button. */
async function buyMemberYear(plan: 'annual' | 'pix-annual') {
  fireEvent.click(await waitFor(() => campaignPlan(plan)))
  fireEvent.click(document.querySelector<HTMLElement>('.benefits-page .benefits-plan-cta .benefits-cta')!)
}

/** The PIX of the offer opens in the account sheet, then the card checkout of the other tab cancels it. */
async function supersededPix(): Promise<HTMLElement> {
  const sheet = await screen.findByRole('dialog', { name: 'Pagamento PIX' })
  expect(await within(sheet).findByText('PIX cancelado')).toBeTruthy()
  expect(within(sheet).getByText('Este PIX foi cancelado porque você escolheu outro pagamento.')).toBeTruthy()
  return within(sheet).getByRole('button', { name: 'Voltar aos planos' })
}

it('goes back from a PIX the card checkout canceled to the offer on the plans page, with the sheet closed', async () => {
  await renderApp('/benefits')
  const patronOffer = await waitFor(() => offerCard('patron-annual'))
  fireEvent.click(patronSection())
  fireEvent.click(within(patronOffer).getByRole('button', { name: 'Pix' }))
  await waitFor(() => expect(harness.startCheckout.mock.calls[0]?.[0]).toBe('black-2026-patron-annual-pix'))

  fireEvent.click(await supersededPix())

  // The drawer no longer covers the page: no "Sua conta" with the R$10 plan instead of the offers.
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sua conta' })).toBeNull())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(location.pathname).toBe('/benefits')
  // The card of the offer whose PIX was canceled is brought into view.
  await waitFor(() => expect(scrolled).toContain(offerCard('patron-annual')))
  expect(document.activeElement).toBe(offerCard('patron-annual'))
  // The card may already be paid in the other tab: the account is read again.
  expect(harness.refreshProfile).toHaveBeenCalled()
})

it('opens the plans page at the offer when the PIX came from the Black Friday notice on Home', async () => {
  await renderApp('/')
  const notice = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
  fireEvent.click(within(notice.querySelector<HTMLElement>('[data-offer="member-annual"]')!).getByRole('button', { name: 'Pix' }))
  await waitFor(() => expect(harness.startCheckout.mock.calls[0]?.[0]).toBe('black-2026-member-annual-pix'))

  fireEvent.click(await supersededPix())

  await waitFor(() => expect(location.pathname).toBe('/benefits'))
  expect(screen.queryByRole('dialog')).toBeNull()
  // The member year is a plan of the picker: the first one that sells it comes into view.
  await waitFor(() => expect(scrolled).toContain(campaignPlan()))
  expect(document.activeElement).toBe(campaignPlan())
  // Back from the plans page returns to Home, where the player was.
  await act(async () => { history.back() })
  await waitFor(() => expect(location.pathname).toBe('/'))
})

it('opens the folded Patrono section at the offer when the PIX of a Patrono offer came from the notice', async () => {
  await renderApp('/')
  const notice = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
  fireEvent.click(within(notice.querySelector<HTMLElement>('[data-offer="patron-annual"]')!).getByRole('button', { name: 'Pix' }))
  await waitFor(() => expect(harness.startCheckout.mock.calls[0]?.[0]).toBe('black-2026-patron-annual-pix'))

  fireEvent.click(await supersededPix())

  await waitFor(() => expect(location.pathname).toBe('/benefits'))
  // A free account finds the section closed: the page opens it before it looks for the offer.
  await waitFor(() => expect(patronSection().getAttribute('aria-expanded')).toBe('true'))
  await waitFor(() => expect(scrolled).toContain(offerCard('patron-annual')))
  expect(document.activeElement).toBe(offerCard('patron-annual'))
  expect(scrolled).not.toContain(campaignPlan())
})

it('still sends a PIX that merely ended back to the account, beside the way to another code', async () => {
  harness.getWooviCheckoutStatus.mockResolvedValue({ ok: true, status: 'expired', paid: false })
  await renderApp('/benefits')
  await buyMemberYear('pix-annual')
  const sheet = await screen.findByRole('dialog', { name: 'Pagamento PIX' })
  // An ended code is replaced on the spot; leaving it goes to the account, never to the plans.
  await within(sheet).findByText('Este código expirou sem confirmação.')
  expect(within(sheet).getByRole('button', { name: 'Gerar outro código' })).toBeTruthy()
  fireEvent.click(within(sheet).getByRole('button', { name: 'voltar às formas de pagamento' }))
  expect(await screen.findByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
  expect(scrolled).toEqual([])
})

it('brings the plan card into view when the card paid in the other tab took that offer off the page', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    await renderApp('/benefits')
    await buyMemberYear('pix-annual')
    await waitFor(() => expect(harness.startCheckout.mock.calls[0]?.[0]).toBe('black-2026-member-annual-pix'))
    const back = await supersededPix()
    // The member year was paid by card in the other tab. Back here, the status no longer sells it.
    harness.promos = blackFridayRows().map((row) => (row.key === 'black-2026-member-annual' ? { ...row, eligible: false } : row))
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      vi.advanceTimersByTime(1_000)
    })
    await waitFor(() => expect(document.querySelector('.benefits-page .member-plan.is-campaign')).toBeNull())

    fireEvent.click(back)

    // No plan sells that year any more: the card of the plans takes the focus, not the Patrono offer.
    const planCard = document.querySelector<HTMLElement>('.benefits-page .benefits-plan-card')
    expect(planCard).not.toBeNull()
    await waitFor(() => expect(scrolled).toContain(planCard))
    expect(document.activeElement).toBe(planCard)
    expect(scrolled).not.toContain(offerCard('patron-annual'))
    expect(patronSection().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('dialog')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

// Black Friday in US dollars (the website outside Brazil): the yearly plan of the picker, or the one
// card button of an offer in the notice, goes through the account drawer to the Stripe checkout by
// its `-usd` plan. Nothing on that way may name a BRL price or the Pix.
describe('a USD offer on its way to the Stripe checkout', () => {
  function usdRows() {
    return blackFridayRows().map((row) => row.key === 'black-2026-member-annual'
      ? { ...row, amountUsd: 29, renewalUsd: 45, eligibleUsd: true }
      : { ...row, amountUsd: 89, renewalUsd: 180, eligibleUsd: true })
  }
  const noBrazilianRail = (node: HTMLElement) => {
    expect(node.textContent).not.toContain('R$')
    expect(node.textContent).not.toMatch(/pix/i)
  }

  beforeEach(() => {
    harness.usd = true
    harness.promos = usdRows()
    // Stripe answers with a hosted page: startCheckout redirects and reports no inline checkout.
    harness.startCheckout.mockReset().mockResolvedValue({ ok: true })
  })

  it('opens the checkout of the chosen offer from the plans page, with no Pix sheet and no BRL price', async () => {
    await renderApp('/benefits')
    await waitFor(() => campaignPlan('annual'))
    // The year sells by card only: no plan of the picker pays it in one PIX.
    expect(document.querySelectorAll('.benefits-page .member-plan.is-campaign')).toHaveLength(1)
    noBrazilianRail(document.querySelector<HTMLElement>('.benefits-page .benefits-plan-card')!)
    await buyMemberYear('annual')
    await waitFor(() => expect(harness.startCheckout).toHaveBeenCalledTimes(1))
    expect(harness.startCheckout.mock.calls[0]).toEqual(['black-2026-member-annual-usd', { payerStep: true, owner: expect.objectContaining({ userId: 'user-black-friday' }) }])
    const drawer = await screen.findByRole('dialog', { name: 'Sua conta' })
    expect(screen.queryByRole('dialog', { name: 'Pagamento PIX' })).toBeNull()
    noBrazilianRail(drawer)
    expect(harness.createWooviCheckout).not.toHaveBeenCalled()
  })

  it('opens it from the Black Friday notice on Home too', async () => {
    await renderApp('/')
    const notice = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    noBrazilianRail(notice)
    fireEvent.click(within(notice.querySelector<HTMLElement>('[data-offer="patron-annual"]')!).getByRole('button', { name: 'Cartão' }))
    await waitFor(() => expect(harness.startCheckout.mock.calls[0]).toEqual(['black-2026-patron-annual-usd', { payerStep: true, owner: expect.objectContaining({ userId: 'user-black-friday' }) }]))
    expect(screen.queryByRole('dialog', { name: 'Pagamento PIX' })).toBeNull()
  })

  it('shows the refusal of the server in the drawer, in the player language', async () => {
    const { offerErrorMessage } = await import('../src/offerErrors')
    harness.startCheckout.mockResolvedValue({ ok: false, error: offerErrorMessage('billing-promo-already-used') })
    await renderApp('/benefits')
    await buyMemberYear('annual')
    const drawer = await screen.findByRole('dialog', { name: 'Sua conta' })
    expect(await within(drawer).findByText('Você já aproveitou essa oferta da Black Friday nesta conta. Ela vale uma vez por conta.')).toBeTruthy()
    noBrazilianRail(drawer)
  })

  it('asks a visitor to sign in first, without a BRL price or the Pix, and starts no checkout yet', async () => {
    await renderApp('/benefits', { ...freeAccount(), userId: null, email: null, isRegistered: false })
    fireEvent.click(within(await waitFor(() => offerCard('patron-annual'))).getByRole('button', { name: 'Cartão' }))
    // The sign-in is a step of that purchase. It names the offer and prints no price: the catalog
    // holds the Brazilian prices only, and the US dollar price comes from the promo rows.
    const drawer = await screen.findByRole('dialog', { name: 'Finalizar compra' })
    expect(drawer.querySelector('.account-signin-title')?.textContent).toBe('Falta 1 passo para assinar.')
    expect(drawer.querySelector('.account-checkout-summary strong')?.textContent).toBe('Black Friday · Patrono anual · Cartão')
    noBrazilianRail(drawer)
    expect(harness.startCheckout).not.toHaveBeenCalled()
  })
})
