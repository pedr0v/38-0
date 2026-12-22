// @vitest-environment jsdom
//
// A signed-out visitor who clicks "Assinar" signs in first (PostHog, 06/11 to 17/11: only 4% of them
// got through the old drawer). The drawer now shows that sign-in as a step of the purchase, and the
// payment of the chosen plan opens by itself after the sign-in, by e-mail code, Google or Apple.
//
// These tests mount the real App: the plans page, the account drawer and the wiring between them,
// with the payment call stubbed. Google and Apple leave the page on the website, so their tests
// drop the whole page and load a new one, as the redirect does.
import './dom-setup'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { AuthValue } from '../src/authContext'
import { createCssResolver } from './css-computed'

const harness = vi.hoisted(() => ({
  startCheckout: vi.fn(),
  trackPosthogEvent: vi.fn(),
  promos: [] as unknown[],
}))

vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => true,
  wooviPixAvailable: () => true,
  pixRecurringAvailable: () => true,
  asaasCardOffersAvailable: () => true,
  annualBillingAvailable: () => true,
  billingConfigured: () => true,
  fetchMembershipPromoStatus: async () => harness.promos,
  startCheckout: harness.startCheckout,
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackPosthogEvent: harness.trackPosthogEvent,
}))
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
// The PIX payment screen (QR code, status poll) has its own tests: here it only has to be on screen.
vi.mock('../src/components/WooviPixCheckout', () => ({
  WooviPixCheckout: ({ plan }: { plan: string }) => <div data-testid="pix-payment" data-plan={plan} />,
}))

const STORAGE_KEY = '38-0:checkout-after-oauth:v1'
const HOUR = 3_600_000

function blackFridayRows() {
  const startsAt = new Date(Date.now() - HOUR).toISOString()
  const endsAt = new Date(Date.now() + 48 * HOUR).toISOString()
  return [
    { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, remaining: 999_000, startsAt, endsAt, active: true, eligible: true },
    { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, remaining: 999_000, startsAt, endsAt, active: true, eligible: true },
  ]
}

function visitor(overrides: Partial<AuthValue> = {}): AuthValue {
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

const SIGNED_IN: Partial<AuthValue> = { isRegistered: true, userId: 'user-new', email: 'craque@test.local', displayName: 'Craque' }
const DAY = 24 * HOUR
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString()
/** A member who pays the card every month, a member who paid a year, and a Patrono. */
const MONTHLY_MEMBER: Partial<AuthValue> = { ...SIGNED_IN, paid: true, paidUntil: inDays(20), provider: 'asaas', subscriptionActive: true }
const YEARLY_MEMBER: Partial<AuthValue> = { ...SIGNED_IN, paid: true, paidUntil: inDays(200), provider: 'asaas', subscriptionActive: true }
const PATRON: Partial<AuthValue> = { ...SIGNED_IN, paid: true, patron: true, paidUntil: inDays(200), patronUntil: inDays(200), provider: 'woovi' }
const ALREADY_MEMBER = 'Você já é membro. Não abrimos outro pagamento.'
const ALREADY_PATRON = 'Você já é Patrono. Não abrimos outro pagamento.'

/** The page's own handle on the account: a test signs the visitor in through it. */
let setAccount: (patch: Partial<AuthValue>) => void = () => {}
/** The account the e-mail code signs in. */
let emailAccount: Partial<AuthValue> = SIGNED_IN

/**
 * Lets the chunks the page just asked for (the plans page, the drawer) arrive inside `act`. React
 * shows a chunk that arrives outside it only 300 ms after the loading line it replaces, and every
 * test here opens the page and the drawer.
 */
const chunksLoaded = () => act(async () => { await vi.dynamicImportSettled() })

/** One page load of the website at `path`. Every load imports a fresh App, as a browser does. */
async function loadPage(path: string, account: Partial<AuthValue> = {}, lang = 'pt') {
  vi.resetModules()
  localStorage.setItem('38-0:lang', lang)
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])
  function Page() {
    const [patch, setPatch] = useState<Partial<AuthValue>>({})
    setAccount = (next) => setPatch((current) => ({ ...current, ...next }))
    const base = visitor(account)
    return (
      <AuthCtx.Provider value={{
        ...base,
        ...patch,
        // The e-mail code signs the visitor in on this page.
        verifyEmailCode: async (email, code) => {
          const result = await base.verifyEmailCode(email, code)
          if (result.ok) setPatch((current) => ({ ...current, ...emailAccount }))
          return result
        },
      }}>
        <App />
      </AuthCtx.Provider>
    )
  }
  const page = render(<Page />)
  await chunksLoaded()
  return page
}

/**
 * The Apple / Google redirect: the page goes away without React unmounting anything, the tab keeps
 * its sessionStorage, and the provider sends the browser back to the site root with `?code=`.
 */
async function comeBackFromProvider(account: Partial<AuthValue>, path = '/?code=oauth-answer') {
  const kept = sessionStorage.getItem(STORAGE_KEY)
  cleanup()
  if (kept === null) sessionStorage.removeItem(STORAGE_KEY)
  else sessionStorage.setItem(STORAGE_KEY, kept)
  return loadPage(path, account)
}

/** The main button of the plan card, once the plan matching `selector` is picked in the picker. */
const planCta = async (selector: string, what: string) => {
  const plan = await waitFor(() => {
    const radio = document.querySelector<HTMLButtonElement>(`.benefits-page .member-plan${selector}`)
    if (!radio) throw new Error(`The plans page lists no ${what}`)
    return radio
  })
  fireEvent.click(plan)
  return waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>('.benefits-plan-cta .benefits-cta')
    if (!button) throw new Error('The plans page shows no member plan button')
    return button
  })
}
/**
 * The member plan button, with the yearly card plan picked. The page opens on PIX Automático; these
 * tests buy the yearly card plan, whose payment leaves for the provider's page and whose button
 * sells the Black Friday year while the campaign is open.
 */
const memberCta = () => planCta('[data-plan="annual"]', 'yearly card plan')
/**
 * The same button with a Black Friday member year picked. While the campaign is open the picker
 * lists that year twice: on the yearly card plan and as one PIX.
 */
const blackFridayYearCta = (rail: 'Cartão' | 'Pix') =>
  planCta(`.is-campaign[data-plan="${rail === 'Pix' ? 'pix-annual' : 'annual'}"]`, `Black Friday year by ${rail}`)
const step = async (name = 'Finalizar compra') => {
  await chunksLoaded()
  return screen.findByRole('dialog', { name })
}
const planLine = (dialog: HTMLElement) => dialog.querySelector('.account-checkout-summary strong')?.textContent
/**
 * The offer cards of the plans page sell by card and by Pix: the Patrono offers in the Patrono
 * section, and the member year of a paying member, who has no picker, in the card of the account.
 */
const blackFridayButton = async (offer: string, rail: 'Cartão' | 'Pix') => waitFor(() => {
  const button = [...document.querySelectorAll<HTMLButtonElement>(`.benefits-page .black-friday-offer[data-offer="${offer}"] .black-friday-actions button`)]
    .find((candidate) => candidate.textContent === rail)
  if (!button) throw new Error(`The plans page shows no ${rail} button for ${offer}`)
  return button
})
/** Types the address and the 6-digit code in the sign-in: "Confirmar" is what signs the visitor in. */
async function typeEmailCode(dialog: HTMLElement) {
  fireEvent.change(within(dialog).getByPlaceholderText('seu@email.com'), { target: { value: 'craque@test.local' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar código' }))
  fireEvent.change(await screen.findByPlaceholderText('código'), { target: { value: '123456' } })
}
/** The e-mail sign-in, on the same page. */
async function signInByEmail(dialog: HTMLElement) {
  await typeEmailCode(dialog)
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
}
/** A purchase a Google sign-in left in the tab, as the drawer stores it right before the redirect. */
const leftForGoogle = (waiting: object) => sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ at: Date.now(), ...waiting }))
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  harness.promos = []
  emailAccount = SIGNED_IN
  // The Brazilian card rail, as in production: the real price labels of src/billing.ts print R$.
  vi.stubEnv('VITE_ASAAS_ENABLED', '1')
  harness.trackPosthogEvent.mockClear()
  // A card plan leaves for the provider page: the drawer has nothing else to draw.
  harness.startCheckout.mockReset().mockResolvedValue({ ok: true })
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  history.replaceState(null, '', '/')
})

describe('signed out, "Assinar" opens the sign-in as a step of the purchase', () => {
  it('names the plan and its price and puts Google, Apple and the e-mail first, with no way back to the plans', async () => {
    await loadPage('/benefits')
    fireEvent.click(await memberCta())
    const dialog = await step()

    expect(dialog.querySelector('.account-signin-title')?.textContent).toBe('Falta 1 passo para assinar.')
    expect(planLine(dialog)).toBe('Cartão · Anual · R$90/ano')
    const text = dialog.textContent ?? ''
    const order = [
      'Falta 1 passo para assinar.', 'Cartão · Anual · R$90/ano', 'Entre na conta e o pagamento abre em seguida.',
      'Entrar com Google', 'Entrar com Apple', 'ou por e-mail', 'Enviar código', 'Tem código de influencer?',
    ].map((piece) => text.indexOf(piece))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))

    // The influencer code is behind its link, and the free-account pitch is gone.
    expect(within(dialog).queryByRole('textbox', { name: /código de influencer/i })).toBeNull()
    expect(text).not.toContain('Seus troféus em qualquer aparelho.')
    expect(text).not.toContain('A conta é grátis')
    expect(dialog.querySelector('.account-reasons')).toBeNull()
    // No yellow member line: it led back to the plans page (surface account_modal_signed_out_ad).
    expect(dialog.querySelector('.account-member-line')).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /Membro · R\$10\/mês/ })).toBeNull()
    expect(harness.startCheckout).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Tem código de influencer?' }))
    expect(document.activeElement).toBe(within(dialog).getByRole('textbox', { name: /código de influencer/i }))
  })

  it('names a plan the page picked by its key: the Black Friday member year', async () => {
    harness.promos = blackFridayRows()
    await loadPage('/benefits')
    await waitFor(() => expect(document.querySelector('.benefits-page .member-plan.is-campaign')).toBeTruthy())
    fireEvent.click(await memberCta())
    const dialog = await step()
    expect(planLine(dialog)).toBe('Black Friday · Membro anual · Cartão · R$59')
    expect(dialog.querySelector('.account-member-line')).toBeNull()
  })

  // The offer costs the same by card and by Pix, and its name says neither: the step must.
  it.each([
    ['Cartão', 'Black Friday · Membro anual · Cartão · R$59'],
    ['Pix', 'Black Friday · Membro anual · Pix · R$59'],
  ] as const)('says how the Black Friday offer is paid: %s', async (rail, line) => {
    harness.promos = blackFridayRows()
    await loadPage('/benefits')
    fireEvent.click(await blackFridayYearCta(rail))
    expect(planLine(await step())).toBe(line)
  })

  it.each([
    ['en', 'Finish checkout', '1 step left to subscribe.', 'Sign in and the payment opens next.', 'Have an influencer code?'],
    ['es', 'Finalizar compra', 'Falta 1 paso para suscribirte.', 'Entra en tu cuenta y el pago se abre enseguida.', '¿Tienes un código de influencer?'],
  ])('writes the step in %s', async (lang, head, title, lead, referral) => {
    await loadPage('/benefits', {}, lang)
    fireEvent.click(await memberCta())
    const dialog = await step(head)
    expect(dialog.querySelector('.account-signin-title')?.textContent).toBe(title)
    expect(within(dialog).getByText(lead)).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: referral })).toBeTruthy()
  })

  it('keeps the plain sign-in for a visitor who is not buying, with the member line', async () => {
    await loadPage('/?discord=verify')
    const dialog = await step('Entrar ou criar conta')
    expect(dialog.textContent).toContain('Seus troféus em qualquer aparelho.')
    expect(dialog.querySelector('.account-checkout-summary')).toBeNull()
    expect(dialog.querySelector('.account-member-line')).toBeTruthy()
  })
})

describe('after the sign-in, the payment of the chosen plan opens by itself', () => {
  it('by e-mail code, on the same page', async () => {
    await loadPage('/benefits')
    fireEvent.click(await memberCta())
    const dialog = await step()

    fireEvent.change(within(dialog).getByPlaceholderText('seu@email.com'), { target: { value: 'craque@test.local' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar código' }))
    fireEvent.change(await screen.findByPlaceholderText('código'), { target: { value: '123456' } })
    // The step still names the purchase while the code is typed.
    expect(planLine(dialog)).toBe('Cartão · Anual · R$90/ano')
    expect(harness.startCheckout).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(harness.startCheckout).toHaveBeenCalledTimes(1))
    expect(harness.startCheckout).toHaveBeenCalledWith('card-annual', { owner: expect.objectContaining({ userId: expect.any(String) }) })
    // The e-mail code never left the page, so nothing waits for a redirect.
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  // The plan the page opens with: a visitor who changes nothing buys PIX Automático.
  it('of the plan the page opened with, PIX Automático, when the visitor kept it', async () => {
    harness.startCheckout.mockResolvedValue({ ok: true, inline: { plan: 'pix-recurring', attemptId: 'attempt-1' } })
    await loadPage('/benefits')
    const button = await waitFor(() => {
      const cta = document.querySelector<HTMLButtonElement>('.benefits-plan-cta .benefits-cta')
      if (!cta) throw new Error('The plans page shows no member plan button')
      return cta
    })
    expect(button.textContent).toBe('Assinar com PIX Automático · R$10 →')
    fireEvent.click(button)
    const dialog = await step()
    expect(planLine(dialog)).toBe('PIX Automático · R$10/mês')
    expect(harness.startCheckout).not.toHaveBeenCalled()

    await signInByEmail(dialog)
    await waitFor(() => expect(harness.startCheckout).toHaveBeenCalledTimes(1))
    expect(harness.startCheckout).toHaveBeenCalledWith('pix-recurring', { owner: expect.objectContaining({ userId: expect.any(String) }) })
    // The bank authorization opens in the drawer, as it does for a signed-in player.
    expect((await screen.findByTestId('pix-payment')).dataset.plan).toBe('pix-recurring')
  })

  it.each([
    ['Google', 'signInWithGoogle', 'google'],
    ['Apple', 'signInWithApple', 'apple'],
  ] as const)('by %s, across the redirect that drops the page', async (label, method, provider) => {
    // What the tab holds at the moment the provider takes the page. (The drawer catches whatever
    // the sign-in throws, so the check runs out here.)
    let storedAtSignIn: string | null = null
    const signIn = vi.fn(async () => {
      storedAtSignIn = sessionStorage.getItem(STORAGE_KEY)
      return { ok: true }
    })
    await loadPage('/benefits', { [method]: signIn })
    fireEvent.click(await memberCta())
    fireEvent.click(within(await step()).getByRole('button', { name: `Entrar com ${label}` }))
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1))
    expect(JSON.parse(storedAtSignIn ?? 'null')).toMatchObject({
      kind: 'intent', intent: { method: 'card', cycle: 'annual' },
    })
    expect(harness.startCheckout).not.toHaveBeenCalled()
    expect(harness.trackPosthogEvent).toHaveBeenCalledWith('auth_method_clicked', {
      surface: 'account_modal', method: provider, intent: 'checkout', checkout_intent: 'card_annual',
    })

    // The provider sends the browser to the site root. The session is still being read.
    await comeBackFromProvider({ ready: false })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(harness.startCheckout).not.toHaveBeenCalled()

    // The session arrives: the drawer opens with the purchase and starts its payment.
    act(() => setAccount({ ready: true, ...SIGNED_IN }))
    await waitFor(() => expect(harness.startCheckout).toHaveBeenCalledTimes(1))
    expect(harness.startCheckout).toHaveBeenCalledWith('card-annual', { owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(await screen.findByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
    // Used once: a reload of this tab opens no second payment.
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('by Google, for a plan the page picked by its key (Black Friday)', async () => {
    harness.promos = blackFridayRows()
    const signIn = vi.fn(async () => ({ ok: true }))
    await loadPage('/benefits', { signInWithGoogle: signIn })
    await waitFor(() => expect(document.querySelector('.benefits-page .member-plan.is-campaign')).toBeTruthy())
    fireEvent.click(await memberCta())
    fireEvent.click(within(await step()).getByRole('button', { name: 'Entrar com Google' }))
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1))
    expect(harness.trackPosthogEvent).toHaveBeenCalledWith('auth_method_clicked', {
      surface: 'account_modal', method: 'google', intent: 'checkout', checkout_plan: 'black-2026-member-annual-card',
    })

    await comeBackFromProvider({ ready: true, ...SIGNED_IN })
    await waitFor(() => expect(harness.startCheckout).toHaveBeenCalledTimes(1))
    expect(harness.startCheckout).toHaveBeenCalledWith('black-2026-member-annual-card', { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) })
  })

  it('opens no payment when the provider sends the visitor back without an account', async () => {
    const signIn = vi.fn(async () => ({ ok: true }))
    await loadPage('/benefits', { signInWithGoogle: signIn })
    fireEvent.click(await memberCta())
    fireEvent.click(within(await step()).getByRole('button', { name: 'Entrar com Google' }))
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1))

    // A code that could not become a session: the visitor is still signed out.
    await comeBackFromProvider({ ready: true })
    await act(async () => {})
    expect(harness.startCheckout).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('opens no payment on a page load that carries no sign-in answer, even for a signed-in account', async () => {
    const signIn = vi.fn(async () => ({ ok: true }))
    await loadPage('/benefits', { signInWithGoogle: signIn })
    fireEvent.click(await memberCta())
    fireEvent.click(within(await step()).getByRole('button', { name: 'Entrar com Google' }))
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1))

    // The visitor gave up at Google and typed the address again (no `?code=`).
    await comeBackFromProvider({ ready: true, ...SIGNED_IN }, '/')
    await act(async () => {})
    expect(harness.startCheckout).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('forgets the purchase when the provider refuses to start, and when the drawer closes', async () => {
    const signIn = vi.fn(async (): Promise<{ ok: boolean; error?: string }> => ({ ok: false, error: 'popup-blocked' }))
    await loadPage('/benefits', { signInWithGoogle: signIn })
    fireEvent.click(await memberCta())
    const dialog = await step()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Entrar com Google' }))
    expect(await within(dialog).findByText('Não consegui entrar com o Google. (popup-blocked)')).toBeTruthy()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()

    // The step survives the failure: the e-mail code still leads to the payment.
    signIn.mockResolvedValueOnce({ ok: true })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Entrar com Google' }))
    await waitFor(() => expect(sessionStorage.getItem(STORAGE_KEY)).not.toBeNull())
    fireEvent.click(within(dialog).getByRole('button', { name: 'fechar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('stores nothing for a sign-in that is not a purchase', async () => {
    let storedAtSignIn: string | null = 'not read'
    const signIn = vi.fn(async () => {
      storedAtSignIn = sessionStorage.getItem(STORAGE_KEY)
      return { ok: true }
    })
    await loadPage('/?discord=verify', { signInWithGoogle: signIn })
    const dialog = await step('Entrar ou criar conta')
    // A purchase left in the tab (a page restored from the back/forward cache keeps it) must not
    // ride a sign-in that is not a purchase.
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ at: Date.now(), kind: 'intent', intent: { method: 'card', cycle: 'annual' } }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Entrar com Google' }))
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1))
    expect(storedAtSignIn).toBeNull()
    expect(harness.trackPosthogEvent).toHaveBeenCalledWith('auth_method_clicked', { surface: 'account_modal', method: 'google' })
  })

  it('sends auth_method_clicked for the e-mail button too, with the method name of auth_completed', async () => {
    await loadPage('/benefits')
    fireEvent.click(await memberCta())
    const dialog = await step()
    // No address yet: the button is off and nothing is sent.
    expect(harness.trackPosthogEvent).not.toHaveBeenCalled()
    fireEvent.change(within(dialog).getByPlaceholderText('seu@email.com'), { target: { value: 'craque@test.local' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enviar código' }))
    await screen.findByPlaceholderText('código')
    expect(harness.trackPosthogEvent.mock.calls).toEqual([
      ['auth_method_clicked', { surface: 'account_modal', method: 'email_code', intent: 'checkout', checkout_intent: 'card_annual' }],
    ])
  })
})

// A member who is signed out clicks "Assinar" like any visitor. The account that signs in already
// holds the plan, so the payment that used to open right after the sign-in is a second charge.
describe('an account that already holds the plan gets no second payment after the sign-in', () => {
  it('by e-mail code: the step closes, the account says so and nothing opens', async () => {
    emailAccount = YEARLY_MEMBER
    await loadPage('/benefits')
    fireEvent.click(await memberCta())
    await signInByEmail(await step())

    const account = await screen.findByRole('dialog', { name: 'Sua conta' })
    expect(await within(account).findByText(ALREADY_MEMBER)).toBeTruthy()
    await settle()
    expect(harness.startCheckout).not.toHaveBeenCalled()
    expect(screen.queryByTestId('pix-payment')).toBeNull()
  })

  it.each([
    ['Google', 'signInWithGoogle'],
    ['Apple', 'signInWithApple'],
  ] as const)('by %s, across the redirect', async (label, method) => {
    const signIn = vi.fn(async () => ({ ok: true }))
    await loadPage('/benefits', { [method]: signIn })
    fireEvent.click(await memberCta())
    fireEvent.click(within(await step()).getByRole('button', { name: `Entrar com ${label}` }))
    await waitFor(() => expect(signIn).toHaveBeenCalledTimes(1))

    await comeBackFromProvider({ ready: true, ...YEARLY_MEMBER })
    const account = await screen.findByRole('dialog', { name: 'Sua conta' })
    expect(await within(account).findByText(ALREADY_MEMBER)).toBeTruthy()
    await settle()
    expect(harness.startCheckout).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('waits for the profile of the account that signed in before it decides', async () => {
    // The session arrives first; whether the account is a member comes with its profile.
    emailAccount = { ...SIGNED_IN, paidResolved: false }
    await loadPage('/benefits')
    fireEvent.click(await memberCta())
    await signInByEmail(await step())
    const account = await screen.findByRole('dialog', { name: 'Sua conta' })
    await settle()
    expect(harness.startCheckout).not.toHaveBeenCalled()
    expect(within(account).queryByText(ALREADY_MEMBER)).toBeNull()

    act(() => setAccount({ ...YEARLY_MEMBER, paidResolved: true }))
    expect(await within(account).findByText(ALREADY_MEMBER)).toBeTruthy()
    await settle()
    expect(harness.startCheckout).not.toHaveBeenCalled()
  })

  it('opens the payment of a free account once its profile says so', async () => {
    emailAccount = { ...SIGNED_IN, paidResolved: false }
    await loadPage('/benefits')
    fireEvent.click(await memberCta())
    await signInByEmail(await step())
    await screen.findByRole('dialog', { name: 'Sua conta' })
    await settle()
    expect(harness.startCheckout).not.toHaveBeenCalled()

    act(() => setAccount({ paidResolved: true }))
    await waitFor(() => expect(harness.startCheckout).toHaveBeenCalledTimes(1))
    expect(harness.startCheckout).toHaveBeenCalledWith('card-annual', { owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(screen.queryByText(ALREADY_MEMBER)).toBeNull()
  })

  it('opens the payment anyway when the profile does not answer: a slow read never costs a sale', async () => {
    emailAccount = { ...SIGNED_IN, paidResolved: false }
    await loadPage('/benefits')
    fireEvent.click(await memberCta())
    await typeEmailCode(await step())
    // The wait for the profile runs on this clock from the sign-in on.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(screen.getByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
      await act(async () => { await vi.advanceTimersByTimeAsync(4_999) })
      expect(harness.startCheckout).not.toHaveBeenCalled()

      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(harness.startCheckout).toHaveBeenCalledTimes(1)
      expect(harness.startCheckout).toHaveBeenCalledWith('card-annual', { owner: expect.objectContaining({ userId: expect.any(String) }) })
    } finally {
      vi.useRealTimers()
    }
  })

  // The purchase a Google sign-in carried back, for each account: what the website still sells to
  // it opens (the server decides the sale), and only a plan it already holds does not.
  it.each([
    ['a member moving up to Patrono', MONTHLY_MEMBER, { kind: 'plan', request: { plan: 'patron-card' } }, ['patron-card', { payerStep: true }]],
    ['a monthly member taking the Black Friday year', MONTHLY_MEMBER, { kind: 'plan', request: { plan: 'black-2026-member-annual-card' } }, ['black-2026-member-annual-card', { payerStep: true }]],
    ['a member sending a gift', YEARLY_MEMBER, { kind: 'plan', request: { plan: 'gift-pix', recipient: 'craque-10' } }, ['gift-pix', { recipient: 'craque-10', payerStep: true }]],
    ['a member buying the lifetime plan', YEARLY_MEMBER, { kind: 'plan', request: { plan: 'lifetime-member' } }, ['lifetime-member', { payerStep: true }]],
    ['a one-off PIX member in the last week', { ...SIGNED_IN, paid: true, paidUntil: inDays(3), provider: 'woovi' }, { kind: 'intent', intent: { method: 'pix', cycle: 'monthly' } }, ['pix']],
  ] as const)('still opens the payment for %s', async (_case, account, waiting, [plan, options]) => {
    leftForGoogle(waiting)
    await loadPage('/?code=oauth-answer', { ready: true, ...account })
    await waitFor(() => expect(harness.startCheckout).toHaveBeenCalledTimes(1))
    expect(harness.startCheckout).toHaveBeenCalledWith(plan, { ...options, owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(screen.queryByText(ALREADY_MEMBER)).toBeNull()
  })

  it.each([
    ['a yearly member and the Black Friday year', YEARLY_MEMBER, { kind: 'plan', request: { plan: 'black-2026-member-annual-pix' } }, ALREADY_MEMBER],
    ['a Patrono and a Patrono plan', PATRON, { kind: 'plan', request: { plan: 'patron-pix' } }, ALREADY_PATRON],
    ['a Patrono and a member plan', PATRON, { kind: 'intent', intent: { method: 'card', cycle: 'annual' } }, ALREADY_PATRON],
    ['a Patrono and the Black Friday upgrade', PATRON, { kind: 'plan', request: { plan: 'black-2026-patron-upgrade-card' } }, ALREADY_PATRON],
  ] as const)('opens none for %s', async (_case, account, waiting, message) => {
    leftForGoogle(waiting)
    await loadPage('/?code=oauth-answer', { ready: true, ...account })
    const drawer = await screen.findByRole('dialog', { name: 'Sua conta' })
    expect(await within(drawer).findByText(message)).toBeTruthy()
    await settle()
    expect(harness.startCheckout).not.toHaveBeenCalled()
  })

  it('never holds back a plan the signed-in account picked on the page', async () => {
    // The server says this member may take the offer, so the page shows it. The rule above reads
    // the page's own mirror, which would say no: it must not judge a signed-in click.
    harness.promos = blackFridayRows()
    await loadPage('/benefits', { ...YEARLY_MEMBER })
    fireEvent.click(await blackFridayButton('member-annual', 'Cartão'))
    await waitFor(() => expect(harness.startCheckout).toHaveBeenCalledTimes(1))
    expect(harness.startCheckout).toHaveBeenCalledWith('black-2026-member-annual-card', { payerStep: true, owner: expect.objectContaining({ userId: expect.any(String) }) })
    expect(screen.queryByText(ALREADY_MEMBER)).toBeNull()
  })

  it.each([
    ['en', 'You are already a member. We opened no other payment.'],
    ['es', 'Ya eres miembro. No abrimos otro pago.'],
  ])('says it in %s', async (lang, message) => {
    leftForGoogle({ kind: 'intent', intent: { method: 'card', cycle: 'annual' } })
    await loadPage('/?code=oauth-answer', { ready: true, ...YEARLY_MEMBER }, lang)
    expect(await screen.findByText(message)).toBeTruthy()
    expect(harness.startCheckout).not.toHaveBeenCalled()
  })
})

// "Qual é o seu time do coração?" has no way out but an answer, and App draws it above the drawer.
// A new account that signed in to buy got it on top of the PIX QR code.
describe('the favorite club question waits for the payment screen to close', () => {
  const NEW_ACCOUNT: Partial<AuthValue> = { ...SIGNED_IN, favoriteClubPrompted: false }
  const pixPayment = { ok: true, inline: { plan: 'black-2026-member-annual-pix', attemptId: 'attempt-1' } }
  // The question is a lazy chunk, and React holds a chunk that just loaded for up to 300 ms before
  // it shows it. Past both, "not on screen" is a question App held, not a slow one.
  const questionLoaded = async () => {
    await import('../src/components/FavoriteClubModal')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)) })
  }

  it('a new account that signed in to pay by Pix sees the QR code, and the question when the drawer closes', async () => {
    harness.promos = blackFridayRows()
    harness.startCheckout.mockResolvedValue(pixPayment)
    emailAccount = NEW_ACCOUNT
    await loadPage('/benefits')
    fireEvent.click(await blackFridayYearCta('Pix'))
    await signInByEmail(await step())

    const payment = await screen.findByRole('dialog', { name: 'Pagamento PIX' })
    expect(within(payment).getByTestId('pix-payment').dataset.plan).toBe('black-2026-member-annual-pix')
    await questionLoaded()
    expect(screen.queryByTestId('favorite-club-overlay')).toBeNull()

    fireEvent.click(within(payment).getByRole('button', { name: 'fechar' }))
    expect(await screen.findByTestId('favorite-club-overlay', undefined, { timeout: 5000 })).toBeTruthy()
    expect(screen.queryByTestId('pix-payment')).toBeNull()
  })

  it('the same on the way back from Google', async () => {
    harness.startCheckout.mockResolvedValue(pixPayment)
    leftForGoogle({ kind: 'plan', request: { plan: 'black-2026-member-annual-pix' } })
    await loadPage('/?code=oauth-answer', { ready: true, ...NEW_ACCOUNT })

    const payment = await screen.findByRole('dialog', { name: 'Pagamento PIX' })
    await questionLoaded()
    expect(screen.queryByTestId('favorite-club-overlay')).toBeNull()

    fireEvent.click(within(payment).getByRole('button', { name: 'fechar' }))
    expect(await screen.findByTestId('favorite-club-overlay', undefined, { timeout: 5000 })).toBeTruthy()
  })

  it('holds it from the first frame of that return, before the drawer is back', async () => {
    leftForGoogle({ kind: 'plan', request: { plan: 'black-2026-member-annual-pix' } })
    // The session is still being read: the purchase waits, and so does the question.
    await loadPage('/?code=oauth-answer', { ready: false, ...NEW_ACCOUNT })
    await questionLoaded()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('favorite-club-overlay')).toBeNull()
  })

  it('still asks at once after a sign-in that is not a purchase', async () => {
    emailAccount = NEW_ACCOUNT
    await loadPage('/?discord=verify')
    await signInByEmail(await step('Entrar ou criar conta'))
    expect(await screen.findByTestId('favorite-club-overlay', undefined, { timeout: 5000 })).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Sua conta' })).toBeTruthy()
    expect(harness.startCheckout).not.toHaveBeenCalled()
  })
})

// A 360 × 640 phone shows about 560 px with the browser bar. Stacked, the e-mail field and its
// button left the anti-robot check under that fold; the measures are in the PR, this pins the rules.
describe('the sign-in fits a phone screen with the anti-robot check', () => {
  const stylesheets = ['../src/index.css', '../src/components/AccountModal.css'].map((path) => readFileSync(resolve(__dirname, path), 'utf8'))

  it.each([320, 360, 390])('keeps the e-mail field and "Enviar código" on one row at %d px', async (width) => {
    await loadPage('/benefits')
    fireEvent.click(await memberCta())
    const dialog = await step()
    const resolver = createCssResolver(stylesheets, { width, hover: false })
    const declared = (selector: string, property: string) => resolver.winners(dialog.querySelector(selector)!).get(property)?.value
    expect(declared('.account-email-row', 'display')).toBe('flex')
    expect(declared('.account-email-row', 'flex-direction') ?? 'row').toBe('row')
    expect(declared('.account-email-row', 'height')).toBe('50px')
    // The title of the step is one line at 360 px in pt, en and es.
    expect(declared('.account-signin-title', 'font-size')).toBe('min(32px, 6.9vw)')
  })
})

describe('the stored purchase (src/checkoutSignIn.ts)', () => {
  const NOW = Date.parse('2026-11-17T12:00:00Z')
  // A fresh module in Portuguese: the page loads of the tests above each brought their own language.
  const load = () => {
    vi.resetModules()
    localStorage.setItem('38-0:lang', 'pt')
    return import('../src/checkoutSignIn')
  }
  const store = (value: unknown) => sessionStorage.setItem(STORAGE_KEY, typeof value === 'string' ? value : JSON.stringify(value))

  it('comes back only with the sign-in answer, within 30 minutes', async () => {
    const { rememberCheckoutForOAuth, checkoutAfterOAuth } = await load()
    const waiting = { kind: 'plan', request: { plan: 'gift-pix', recipient: 'craque-10', message: 'Parabéns!' } } as const
    rememberCheckoutForOAuth(waiting, NOW)
    expect(checkoutAfterOAuth(NOW + 60_000, '?code=abc')).toEqual(waiting)
    expect(checkoutAfterOAuth(NOW + 30 * 60_000, '?code=abc')).toEqual(waiting)
    expect(checkoutAfterOAuth(NOW + 30 * 60_000 + 1, '?code=abc')).toBeNull()
    // A clock set back is not an answer either.
    expect(checkoutAfterOAuth(NOW - 1, '?code=abc')).toBeNull()
    expect(checkoutAfterOAuth(NOW + 60_000, '')).toBeNull()
    expect(checkoutAfterOAuth(NOW + 60_000, '?error=access_denied')).toBeNull()
  })

  it('never turns a tampered or unknown entry into a payment', async () => {
    const { checkoutAfterOAuth } = await load()
    const read = () => checkoutAfterOAuth(NOW, '?code=abc')
    for (const entry of [
      'not json',
      'null',
      { at: NOW, kind: 'intent', intent: { method: 'boleto', cycle: 'annual' } },
      { at: NOW, kind: 'intent', intent: { method: 'card', cycle: 'weekly' } },
      { at: NOW, kind: 'intent' },
      { at: NOW, kind: 'plan', request: { plan: 'free-forever' } },
      { at: NOW, kind: 'plan', request: { plan: 'native-patron-monthly' } },
      { at: NOW, kind: 'plan', request: { plan: 42 } },
      { at: NOW, kind: 'plan', request: { plan: 'gift-pix', recipient: 'x'.repeat(129) } },
      { at: NOW, kind: 'plan', request: { plan: 'gift-pix', message: { html: '<b>' } } },
      { at: 'now', kind: 'intent', intent: { method: 'card', cycle: 'annual' } },
      { kind: 'intent', intent: { method: 'card', cycle: 'annual' } },
      { at: NOW, kind: 'other', intent: { method: 'card', cycle: 'annual' } },
    ]) {
      store(entry)
      expect(read(), JSON.stringify(entry)).toBeNull()
    }
    // What the website does sell comes back as written, and nothing else rides along.
    store({ at: NOW, kind: 'intent', intent: { method: 'pix-recurring', cycle: 'monthly', price: 1 }, extra: true })
    expect(read()).toEqual({ kind: 'intent', intent: { method: 'pix-recurring', cycle: 'monthly' } })
    store({ at: NOW, kind: 'plan', request: { plan: 'black-2026-patron-annual-usd', price: 1 } })
    expect(read()).toEqual({ kind: 'plan', request: { plan: 'black-2026-patron-annual-usd' } })
  })

  it('tells a plan the account already holds from one the website still sells to it', async () => {
    const { checkoutAlreadyOwned } = await load()
    const day = 86_400_000
    const until = (days: number) => new Date(NOW + days * day).toISOString()
    const free = {
      isRegistered: true, paid: false, patron: false, lifetimeMember: false, lifetimePatron: false,
      subscriptionActive: false, provider: null, paidUntil: null, patronUntil: null,
    }
    const monthly = { ...free, paid: true, provider: 'asaas', subscriptionActive: true, paidUntil: until(20) }
    const yearly = { ...monthly, paidUntil: until(200) }
    const pixMonth = { ...free, paid: true, provider: 'woovi', paidUntil: until(20) }
    const pixLastWeek = { ...pixMonth, paidUntil: until(7) }
    const stripe = { ...free, paid: true, provider: 'stripe' }
    const lifetime = { ...free, paid: true, lifetimeMember: true, paidUntil: '2999-12-31T00:00:00Z' }
    const patron = { ...yearly, patron: true, provider: 'woovi', subscriptionActive: false, patronUntil: until(200) }
    const patronLastWeek = { ...patron, patronUntil: until(5), paidUntil: until(5) }
    const lifetimePatron = { ...patron, lifetimeMember: true, lifetimePatron: true, patronUntil: '2999-12-31T00:00:00Z' }
    const intent = (method: 'card' | 'pix' | 'pix-recurring', cycle: 'monthly' | 'annual' = 'monthly') =>
      ({ kind: 'intent', intent: { method, cycle } }) as const
    const plan = (key: string) => ({ kind: 'plan', request: { plan: key as never } }) as const
    const owned = (waiting: Parameters<typeof checkoutAlreadyOwned>[0], account: Parameters<typeof checkoutAlreadyOwned>[1]) => checkoutAlreadyOwned(waiting, account, NOW)

    // A free account buys anything.
    for (const waiting of [intent('card'), intent('pix', 'annual'), plan('patron-card'), plan('lifetime-member'), plan('black-2026-member-annual-pix')]) {
      expect(owned(waiting, free), JSON.stringify(waiting)).toBeNull()
    }
    // A member plan, for an account that is a member already: on any rail, any cycle.
    for (const account of [monthly, yearly, pixMonth, stripe, lifetime]) {
      expect(owned(intent('card', 'annual'), account)).toBe('member')
      expect(owned(intent('pix-recurring'), account)).toBe('member')
      expect(owned(plan('pix-annual'), account)).toBe('member')
    }
    expect(owned(intent('card'), patron)).toBe('patron')
    // The renewal the website sells: the last week of a period with no renewal of its own.
    expect(owned(intent('pix'), pixLastWeek)).toBeNull()
    expect(owned(intent('pix'), { ...pixLastWeek, paidUntil: until(7.01) })).toBe('member')
    expect(owned(intent('pix'), { ...pixLastWeek, subscriptionActive: true })).toBe('member')
    // Moving up to Patrono is a sale, with any Patrono plan.
    for (const key of ['patron-card', 'patron-pix', 'patron-card-annual', 'patron-upgrade-pix', 'black-2026-patron-upgrade-card', 'black-2026-patron-annual-pix', 'lifetime-patron']) {
      expect(owned(plan(key), yearly), key).toBeNull()
      expect(owned(plan(key), lifetime), key).toBeNull()
    }
    // A Patrono holds every Patrono plan, but for its own last week.
    for (const key of ['patron-card', 'patron-pix', 'patron-card-annual', 'patron-upgrade-pix', 'black-2026-patron-upgrade-pix', 'black-2026-patron-annual-card', 'black-2026-patron-annual-usd']) {
      expect(owned(plan(key), patron), key).toBe('patron')
    }
    expect(owned(plan('patron-pix'), patronLastWeek)).toBeNull()
    // Black Friday follows the mirror of the offer rules: the year sells to a member within 45 days
    // of the end, and to a Patrono whose period ends within 45 days.
    expect(owned(plan('black-2026-member-annual-card'), monthly)).toBeNull()
    expect(owned(plan('black-2026-member-annual-card'), yearly)).toBe('member')
    expect(owned(plan('black-2026-member-annual-pix'), lifetime)).toBe('member')
    expect(owned(plan('black-2026-member-annual-usd'), stripe)).toBeNull()
    expect(owned(plan('black-2026-patron-annual-card'), patronLastWeek)).toBeNull()
    // A gift is for someone else, and the lifetime plan sells to whoever pays by period.
    for (const account of [monthly, yearly, lifetime, patron, lifetimePatron]) {
      expect(owned(plan('gift-pix'), account)).toBeNull()
      expect(owned(plan('gift-patron-pix'), account)).toBeNull()
    }
    expect(owned(plan('lifetime-member'), yearly)).toBeNull()
    expect(owned(plan('lifetime-member'), patron)).toBeNull()
    expect(owned(plan('lifetime-member'), lifetime)).toBe('member')
    expect(owned(plan('lifetime-patron'), patron)).toBeNull()
    expect(owned(plan('lifetime-patron'), lifetimePatron)).toBe('patron')
    expect(owned(plan('lifetime-member'), lifetimePatron)).toBe('patron')
    // A plan this page cannot name is the server's to judge.
    expect(owned(plan('some-plan-of-tomorrow'), yearly)).toBeNull()
  })

  it('labels a plan with the price this page knows, and with no price otherwise', async () => {
    const { waitingCheckoutLabel, checkoutStepTitle } = await load()
    const plan = (key: string) => waitingCheckoutLabel({ kind: 'plan', request: { plan: key as never } })
    expect(plan('patron-pix')).toBe('Patrono · PIX avulso · R$36')
    expect(plan('patron-card-annual')).toBe('Patrono · Cartão anual · R$360/ano')
    expect(plan('lifetime-patron')).toBe('Vitalício · Patrono · R$270')
    // A Black Friday price holds for the first period only: no "/ano" after it.
    // A Black Friday offer costs the same on each rail, so the line names the rail.
    expect(plan('black-2026-patron-annual-card')).toBe('Black Friday · Patrono anual · Cartão · R$179')
    expect(plan('black-2026-patron-annual-pix')).toBe('Black Friday · Patrono anual · Pix · R$179')
    expect(plan('black-2026-patron-upgrade-pix')).toBe('Black Friday · Upgrade Patrono · Pix · R$15')
    // The US dollar offers sell by card only and are priced by the promo rows, not by the catalog.
    expect(plan('black-2026-member-annual-usd')).toBe('Black Friday · Membro anual · Cartão')
    expect(plan('gift-patron-pix')).toBe('Presente · Patrono · R$36')
    expect(checkoutStepTitle({ kind: 'plan', request: { plan: 'gift-pix' } })).toEqual({ lead: 'Falta 1 passo ', accent: 'para presentear.' })
    expect(checkoutStepTitle({ kind: 'plan', request: { plan: 'patron-pix' } })).toEqual({ lead: 'Falta 1 passo ', accent: 'para assinar.' })
  })
})
