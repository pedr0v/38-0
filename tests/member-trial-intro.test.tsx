// @vitest-environment jsdom
//
// The sheet between a free trial intent and the Asaas page (src/components/MemberTrialIntro.tsx):
// which checkouts pass through it, the day it prints against the one the server gave Asaas, its
// words, its keyboard and focus, and what going back leaves behind. The account drawer and the
// site's own `startCheckout` run for real; only the functions of the server answer from here.
import './dom-setup'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import type { CheckoutIntent } from '../src/billing'
import { AccountModal } from '../src/components/AccountModal'
import { MemberTrialIntro } from '../src/components/MemberTrialIntro'
import { setLang } from '../src/i18n'
import { NATIVE_BACK_REQUEST } from '../src/native'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), trackEvent: vi.fn(), funnel: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: vi.fn(async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'intro-user' } } } }) },
    functions: { invoke: mocks.invoke },
    rpc: async () => ({ data: null, error: null }),
  })),
}))
vi.mock('../src/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billing')>()),
  billingConfigured: () => true,
  isBrazilBillingHost: () => true,
  asaasCardOffersAvailable: () => true,
  fetchMembershipPromoStatus: async () => [],
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackEvent: mocks.trackEvent,
}))
// Simulate a slow email visit before the checkout starts.
vi.mock('../src/emailAttribution', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/emailAttribution')>()),
  recordEmailFunnelEvent: mocks.funnel,
}))
vi.mock('../src/multiplayerProfile', () => ({ fetchMyMultiplayerPublicProfile: async () => ({ ok: false }) }))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/turnstile', () => ({ loadTurnstile: vi.fn(async () => false), turnstileSiteKey: undefined }))
vi.mock('../src/components/WooviPixCheckout', () => ({ WooviPixCheckout: () => null }))

const USER = 'intro-user'
const TRIAL: CheckoutIntent = { method: 'card', cycle: 'monthly', trial: true }
// A hash, so jsdom can follow the redirect: the test reads it as "the page left for Asaas".
const ASAAS_URL = '#asaas-checkout'

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: USER, email: 'craque@example.com',
    isRegistered: true, paid: false, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false, subscriptionCanceled: false,
    storeSubscriptionRenews: false, discordId: null, displayName: 'Craque', displayNameChangedAt: null, favoriteClub: null,
    favoriteClubPrompted: true, cloudEnabled: true, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }), setFavoriteClub: async () => ({ ok: false }),
    ...overrides,
  }
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

/** The plans page in short: the button that starts a purchase, and the drawer App opens for it. */
function Page({ intent }: { intent: CheckoutIntent }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Assinar</button>
      {open && <AccountModal open onClose={() => setOpen(false)} initialCheckoutIntent={intent} />}
    </>
  )
}

async function startFrom(intent: CheckoutIntent = TRIAL, auth = account()) {
  const tree = (value: AuthValue) => <AuthCtx.Provider value={value}><Page intent={intent} /></AuthCtx.Provider>
  const view = render(tree(auth))
  const button = screen.getByRole('button', { name: 'Assinar' })
  button.focus()
  fireEvent.click(button)
  await settle()
  return { button, change: (value: AuthValue) => view.rerender(tree(value)) }
}

const intro = () => document.getElementById('member-trial-intro-title')?.closest<HTMLElement>('[role="dialog"]') ?? null
const text = () => intro()!.textContent!.replaceAll(' ', ' ')
const goBack = () => within(intro()!).getByRole<HTMLButtonElement>('button', { name: 'Voltar' })
const backdrop = () => intro()!.closest<HTMLElement>('[data-testid="overlay-sheet-backdrop"]')!
const goOn = () => within(intro()!).getByRole<HTMLButtonElement>('button', { name: /Asaas/ })
const checkouts = () => mocks.invoke.mock.calls.filter(([name]) => name === 'asaas-checkout').map(([, options]) => options.body)
const started = () => mocks.trackEvent.mock.calls.filter(([name]) => name === 'checkout_started')
const left = () => location.hash === ASAAS_URL
// What the tab keeps of a checkout it left for: the return from Asaas and the drawer's reconcile.
const pendingMarks = () => ['38-0:asaas-pending-checkout', '38-0:pending-checkout-provider', '38-0:checkout-away'].filter((key) => sessionStorage.getItem(key) !== null)
const serverSays = (firstChargeAt: string, url = ASAAS_URL) => mocks.invoke.mockImplementation(async (name: string) => (name === 'asaas-checkout'
  ? { data: { url, trial: { days: 7, firstChargeAt } }, error: null }
  : { data: null, error: null }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T15:00:00.000Z'))
  vi.stubEnv('VITE_ASAAS_ENABLED', '1')
  setLang('pt')
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', location.pathname)
  localStorage.setItem(`38-0:trial-7d:${USER}`, JSON.stringify({ variant: 'trial', cohort: 'new', at: '2026-11-18T15:00:00.000Z' }))
  mocks.invoke.mockReset()
  mocks.trackEvent.mockReset()
  mocks.funnel.mockReset()
  mocks.funnel.mockResolvedValue(undefined)
  serverSays('2026-11-27T15:00:00.000Z')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('which checkouts pass through the sheet', () => {
  it('a trial asks first: no checkout exists until the visitor goes on', async () => {
    await startFrom()
    expect(intro()).not.toBeNull()
    expect(checkouts()).toEqual([])
    expect(started()).toEqual([])
    expect(left()).toBe(false)

    fireEvent.click(goOn())
    await settle()
    expect(checkouts()).toEqual([expect.objectContaining({ plan: 'card', trial: true })])
    expect(started()).toHaveLength(1)
    expect(left()).toBe(true)
  })

  it.each([
    [{ method: 'card', cycle: 'monthly' }, 'card'],
    [{ method: 'card', cycle: 'annual' }, 'card-annual'],
  ] as const)('%o opens at once, as before', async (intent, plan) => {
    mocks.invoke.mockImplementation(async () => ({ data: { url: ASAAS_URL }, error: null }))
    await startFrom(intent)
    expect(intro()).toBeNull()
    expect(checkouts()).toEqual([expect.objectContaining({ plan })])
    expect(left()).toBe(true)
  })

  it('an account without the trial arm gets the refusal, never the promise', async () => {
    localStorage.setItem(`38-0:trial-7d:${USER}`, JSON.stringify({ variant: 'control', cohort: 'new', at: '2026-11-18T15:00:00.000Z' }))
    await startFrom()
    expect(intro()).toBeNull()
    expect(checkouts()).toEqual([])
    expect(screen.getByText(/O teste grátis não vale para esta conta/)).toBeTruthy()
  })
})

describe('the day of the first charge', () => {
  it.each([
    // 23:59 in Brasília on 20/11, already 21/11 in UTC.
    ['2026-11-21T02:59:00.000Z', '2026-11-27T15:00:00.000Z', '27/11'],
    // 00:01 in Brasília on 21/11.
    ['2026-11-21T03:01:00.000Z', '2026-11-28T15:00:00.000Z', '28/11'],
  ])('at %s is the day of the server, and one yes is enough', async (now, firstChargeAt, day) => {
    vi.setSystemTime(new Date(now))
    serverSays(firstChargeAt)
    await startFrom()
    expect(text()).toContain(`A 1ª cobrança é em ${day}`)
    expect(text()).toContain(`cancelar antes de ${day}`)
    fireEvent.click(goOn())
    await settle()
    expect(left()).toBe(true)
  })

  it('a sheet that stayed open past midnight asks again with the day Asaas got', async () => {
    vi.setSystemTime(new Date('2026-11-21T02:59:00.000Z'))
    serverSays('2026-11-28T15:00:00.000Z')
    await startFrom()
    expect(text()).toContain('27/11')
    vi.setSystemTime(new Date('2026-11-21T03:01:00.000Z'))
    fireEvent.click(goOn())
    await settle()
    expect(left()).toBe(false)
    expect(started()).toEqual([])
    expect(text()).toContain('A data mudou. A 1ª cobrança é em 28/11')
    expect(text()).not.toContain('27/11')
    expect(document.activeElement).toBe(goOn())

    fireEvent.click(goOn())
    await settle()
    expect(checkouts()).toHaveLength(1)
    expect(left()).toBe(true)
  })

  it('going back on the second question does not leave the page', async () => {
    serverSays('2026-11-28T15:00:00.000Z')
    await startFrom()
    fireEvent.click(goOn())
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    await settle()
    expect(left()).toBe(false)
    expect(started()).toEqual([])
  })
})

describe('the words', () => {
  it.each([
    ['pt', ['Hoje você não paga nada', 'A 1ª cobrança é em 27/11: R$10', 'do Asaas', '“Pagar R$ 10,00”', 'CPF, endereço e cartão', 'hoje nada é cobrado', 'Minha assinatura', 'Voltar']],
    ['en', ['You pay nothing today', 'The first charge is on 27/11: R$10', 'belongs to Asaas', '“Pagar R$ 10,00”', 'CPF, address and card', 'nothing is charged today', 'My subscription', 'Back']],
    ['es', ['Hoy no pagas nada', 'El primer cobro es el 27/11: R$10', 'es de Asaas', '“Pagar R$ 10,00”', 'CPF, dirección y tarjeta', 'hoy no se cobra nada', 'Mi suscripción', 'Volver']],
  ] as const)('%s', async (lang, pieces) => {
    setLang(lang)
    await startFrom()
    for (const piece of pieces) expect(text()).toContain(piece)
  })
})

describe('the ways out', () => {
  it('takes the focus and names itself with the promise and the day', async () => {
    await startFrom()
    expect(document.activeElement).toBe(goOn())
    expect(screen.getByRole('dialog', { name: /Hoje você não paga nada A 1ª cobrança é em 27\/11/ })).toBe(intro())
  })

  it.each([
    ['Escape', () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
    ['"Voltar"', () => fireEvent.click(screen.getByRole('button', { name: 'Voltar' }))],
    ['the back of the browser', () => fireEvent.popState(window)],
    ['the back of the app', () => fireEvent(window, new Event(NATIVE_BACK_REQUEST, { cancelable: true }))],
    ['the backdrop', () => { fireEvent.mouseDown(backdrop()); fireEvent.click(backdrop()) }],
  ])('%s returns to the button that started the purchase, with nothing opened', async (_way, leave) => {
    const { button } = await startFrom()
    leave()
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(button)
    expect(checkouts()).toEqual([])
    // The same purchase can start again.
    fireEvent.click(button)
    await settle()
    expect(intro()).not.toBeNull()
  })

  it('a checkout that answers after the visitor went back goes nowhere', async () => {
    let answer: (value: unknown) => void = () => {}
    mocks.invoke.mockImplementation((name: string) => (name === 'asaas-checkout'
      ? new Promise((resolve) => { answer = resolve })
      : Promise.resolve({ data: null, error: null })))
    await startFrom()
    fireEvent.click(goOn())
    await settle()
    expect(goOn().disabled).toBe(true)
    expect(goOn().textContent).toBe('Abrindo o Asaas…')
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    await act(async () => answer({ data: { url: ASAAS_URL, trial: { days: 7, firstChargeAt: '2026-11-27T15:00:00.000Z' } }, error: null }))
    await settle()
    expect(left()).toBe(false)
    expect(started()).toEqual([])
  })

  it('closes when the account changes under it', async () => {
    const { change } = await startFrom()
    change(account({ userId: 'someone-else' }))
    await settle()
    expect(intro()).toBeNull()
    expect(checkouts()).toEqual([])
  })

  it('a refusal of the server closes it and says why in the drawer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.invoke.mockImplementation(async (name: string) => (name === 'asaas-checkout'
      ? { data: null, error: { message: 'non-2xx', context: new Response(JSON.stringify({ error: 'billing-trial-used' }), { status: 409 }) } }
      : { data: null, error: null }))
    await startFrom()
    fireEvent.click(goOn())
    await settle()
    expect(intro()).toBeNull()
    expect(screen.getByText(/O teste grátis não vale para esta conta/)).toBeTruthy()
    expect(left()).toBe(false)
  })

  it('hears the browser back when the app redraws in the same event', () => {
    const view = { id: 1, firstChargeAt: new Date('2026-11-27T15:00:00.000Z'), moved: false, opening: false }
    const onBack = vi.fn()
    const sheet = () => <MemberTrialIntro view={view} onContinue={() => {}} onBack={() => onBack()} />
    // The router of the app listens first, and its redraw hands the sheet a new `onBack`.
    const redraw = () => { rerender(sheet()) }
    window.addEventListener('popstate', redraw)
    const { rerender } = render(sheet())
    window.dispatchEvent(new PopStateEvent('popstate'))
    window.removeEventListener('popstate', redraw)
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('does not say it is opening on a page the browser kept while the visitor was on Asaas', async () => {
    // The same address: a jump to a hash fires `popstate` here, which a real redirect does not.
    serverSays('2026-11-27T15:00:00.000Z', location.href)
    const { button } = await startFrom()
    fireEvent.click(goOn())
    await settle()
    expect(intro()).not.toBeNull()
    const shown = new Event('pageshow')
    Object.defineProperty(shown, 'persisted', { value: true })
    fireEvent(window, shown)
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('the repeats of a held Enter do not answer it, a new press does', async () => {
    await startFrom()
    // A key held on the button that opened the sheet goes on repeating on the button that took the
    // focus. A prevented keydown is what keeps the browser from clicking it.
    expect(fireEvent.keyDown(goOn(), { key: 'Enter', repeat: true })).toBe(false)
    expect(fireEvent.keyDown(goBack(), { key: 'Enter', repeat: true })).toBe(false)
    expect(fireEvent.keyDown(goOn(), { key: 'Enter' })).toBe(true)
  })

  it('a double tap on "Continuar" opens one checkout', async () => {
    await startFrom()
    fireEvent.click(goOn())
    fireEvent.click(goOn())
    await settle()
    expect(checkouts()).toHaveLength(1)
    expect(mocks.funnel.mock.calls.filter(([stage]) => stage === 'checkout_started')).toEqual([['checkout_started', 'card', 'monthly']])
    expect(started()).toHaveLength(1)
    expect(left()).toBe(true)
  })

  it.each([
    ['"Voltar"', () => fireEvent.click(goBack())],
    ['the backdrop', () => { fireEvent.mouseDown(backdrop()); fireEvent.click(backdrop()) }],
    ['the back of the browser', () => fireEvent.popState(window)],
  ])('%s after the answer of the server, while the page waits to leave, stays on the page', async (_way, leave) => {
    const stop = vi.spyOn(window, 'stop').mockImplementation(() => {})
    let measured: () => void = () => {}
    mocks.funnel.mockImplementation(() => new Promise<void>((resolve) => { measured = resolve }))
    const { button } = await startFrom()
    fireEvent.click(goOn())
    await settle()
    expect(checkouts()).toHaveLength(1)
    expect(mocks.funnel).toHaveBeenCalledTimes(1)
    leave()
    await settle()
    expect(intro()).toBeNull()
    await act(async () => measured())
    await settle()
    expect(left()).toBe(false)
    expect(started()).toEqual([])
    expect(mocks.funnel.mock.calls.map(([stage]) => stage)).toEqual(['visited'])
    expect(sessionStorage.length).toBe(0)
    expect(stop).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(button)
  })

  it('"Voltar" once the page is leaving for Asaas stops it there', async () => {
    const stop = vi.spyOn(window, 'stop').mockImplementation(() => {})
    // The same address, so jsdom stays put: the sheet is still up while "the Asaas page loads".
    serverSays('2026-11-27T15:00:00.000Z', location.href)
    const { button } = await startFrom()
    fireEvent.click(goOn())
    await settle()
    expect(started()).toHaveLength(1)
    expect(goOn().textContent).toBe('Abrindo o Asaas…')
    expect(stop).not.toHaveBeenCalled()
    fireEvent.click(goBack())
    await settle()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(intro()).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('a try after "Voltar" stopped the page counts nothing again and leaves no checkout to come back from', async () => {
    vi.spyOn(window, 'stop').mockImplementation(() => {})
    serverSays('2026-11-27T15:00:00.000Z', location.href)
    const funnelStarts = () => mocks.funnel.mock.calls.filter(([stage]) => stage === 'checkout_started')
    const { button } = await startFrom()
    fireEvent.click(goOn())
    await settle()
    expect(started()).toHaveLength(1)
    expect(funnelStarts()).toHaveLength(1)
    expect(pendingMarks()).toHaveLength(3)
    fireEvent.click(goBack())
    await settle()
    // In the game: no return from Asaas to wait for, and nothing for the drawer to reconcile.
    expect(pendingMarks()).toEqual([])

    fireEvent.click(button)
    await settle()
    fireEvent.click(goOn())
    await settle()
    expect(checkouts()).toHaveLength(2)
    expect(started()).toHaveLength(1)
    expect(funnelStarts()).toHaveLength(1)
    expect(pendingMarks()).toHaveLength(3)
  })

  // Back stops the page after the trial checkout was counted; the tab remembers that stop.
  async function stopAfterCounting() {
    vi.spyOn(window, 'stop').mockImplementation(() => {})
    serverSays('2026-11-27T15:00:00.000Z', location.href)
    const { button } = await startFrom()
    fireEvent.click(goOn())
    await settle()
    expect(started()).toHaveLength(1)
    fireEvent.click(goBack())
    await settle()
    return button
  }

  it('a try more than an hour after "Voltar" stopped the page counts as a new one', async () => {
    const button = await stopAfterCounting()
    // The checkout that page opened may be gone by now: this is another attempt.
    vi.setSystemTime(Date.now() + 60 * 60 * 1000 + 1)

    fireEvent.click(button)
    await settle()
    fireEvent.click(goOn())
    await settle()
    expect(checkouts()).toHaveLength(2)
    expect(started()).toHaveLength(2)
  })

  it('a try one millisecond short of an hour after "Voltar" stopped the page is still the same one', async () => {
    const button = await stopAfterCounting()
    vi.setSystemTime(Date.now() + 60 * 60 * 1000 - 1)

    fireEvent.click(button)
    await settle()
    fireEvent.click(goOn())
    await settle()
    expect(checkouts()).toHaveLength(2)
    expect(started()).toHaveLength(1)
  })

  it('a try exactly an hour after "Voltar" stopped the page counts as a new one', async () => {
    const button = await stopAfterCounting()
    vi.setSystemTime(Date.now() + 60 * 60 * 1000)

    fireEvent.click(button)
    await settle()
    fireEvent.click(goOn())
    await settle()
    expect(checkouts()).toHaveLength(2)
    expect(started()).toHaveLength(2)
  })

  it('a try for another plan after "Voltar" stopped the page counts as a new one', async () => {
    await stopAfterCounting()

    const { startCheckout } = await import('../src/billing')
    let result: Awaited<ReturnType<typeof startCheckout>> | undefined
    await act(async () => { result = await startCheckout('patron-card', { stillLeaving: () => true }) })
    expect(result).toEqual({ ok: true })
    expect(checkouts().at(-1)).toMatchObject({ plan: 'patron-card' })
    expect(started()).toHaveLength(2)
    expect(started()[1][1]).toMatchObject({ plan: 'patron-card' })
  })

  it('a page that really left for Asaas counts the next trip as a new one', async () => {
    vi.spyOn(window, 'stop').mockImplementation(() => {})
    serverSays('2026-11-27T15:00:00.000Z', location.href)
    const { button } = await startFrom()
    fireEvent.click(goOn())
    await settle()
    // The page went to Asaas and the browser showed it again on Back.
    for (const type of ['pagehide', 'pageshow']) {
      const event = new Event(type)
      Object.defineProperty(event, 'persisted', { value: true })
      fireEvent(window, event)
    }
    await settle()
    expect(intro()).toBeNull()
    expect(pendingMarks()).toHaveLength(3)

    fireEvent.click(button)
    await settle()
    fireEvent.click(goOn())
    await settle()
    expect(started()).toHaveLength(2)
  })
})
