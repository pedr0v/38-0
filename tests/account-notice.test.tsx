// @vitest-environment jsdom
// Account notices (0183): the apology to the members whose Pix Automático renewal was charged while
// an error of ours did not renew their membership. The server lists the accounts and claims the
// notice once per account (supabase/tests/smoke.sql); here: who sees it, once, in which language,
// that the campaign notices wait for it, that a device asks once a day for an account with nothing
// to show, and that the email says the same thing to the same list.
//
// And the two league notices of November 2026 (private leagues become a Patrono benefit): the
// client asks for the notices one at a time, in order, shows one at a time, stops asking for the
// league ones when the season turns, and shows the owner's "Ver o Patrono" button only where the
// Patrono tier sells.
import './dom-setup'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement, StrictMode, useState } from 'react'
import { act, cleanup as cleanupView, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLang } from '../src/i18n'
import { leaguePatronCallLabel } from '../src/multiplayerLeagues'

const state = vi.hoisted(() => ({
  native: false,
  // The store build that runs: null on the website (where the PIX rails sell the Patrono tier).
  store: null as 'apple' | 'google' | null,
  rpc: vi.fn(),
  track: vi.fn(),
  auth: {} as Record<string, unknown>,
}))

vi.mock('../src/authContext', () => ({ useAuth: () => state.auth }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: async () => ({ rpc: state.rpc }) }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeExperience: () => state.native,
}))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/analytics')>(),
  trackEvent: state.track,
}))
// The platform under the real gate of src/patronOffer.ts. The real functions answer false for the
// web rails inside a store build; the mock keeps that.
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  billingConfigured: () => true,
  wooviPixAvailable: () => !state.store,
  patronCardAvailable: () => false,
}))
vi.mock('../src/nativeBilling', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/nativeBilling')>(),
  nativeBillingConfigured: () => state.store !== null,
  nativePatronBillingConfigured: () => state.store === 'apple',
}))

const {
  ACCOUNT_NOTICE_NO_TTL_MS, LEAGUE_PATRON_MEMBER_NOTICE, LEAGUE_PATRON_OWNER_NOTICE, PATRON_LEAGUE_NOTICE_SURFACE, PIX_RENEWAL_NOTICE,
  activeAccountNotices, useAccountNotice,
} = await import('../src/accountNotices')
const { AccountNoticeDialog } = await import('../src/components/AccountNoticeDialog')
const { addUtmToBroadcastPayload } = await import('../supabase/functions/_shared/emailLinks')
const { parseEmailBroadcastPayload, renderEmailBroadcast } = await import('../supabase/functions/_shared/emailBroadcast')

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8')
const PT = PIX_RENEWAL_NOTICE.text.pt
// The apology tests run on a fixed day while the client asks for that notice alone: after the
// league notices stopped (2026-11-30) and before its own end (2027-01-01).
const VISIT = Date.parse('2026-12-01T10:00:00-03:00')
// The league tests run on a day while the client asks for the three notices.
const LEAGUE_VISIT = Date.parse('2026-11-19T10:00:00-03:00')
const SEASON_TURN = Date.parse('2026-11-30T03:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const OWNER_KEY = 'league-patron-owner-2026-11'
const MEMBER_KEY = 'league-patron-member-2026-11'
const PIX_KEY = 'pix-renewal-2026-11'

// What App.tsx hands the dialog: the way to the Patrono section of the plans page.
const seePatron = vi.fn()

let accounts = 0
function signedIn(overrides: Record<string, unknown> = {}) {
  accounts += 1
  return { ready: true, paidResolved: true, isRegistered: true, userId: `u-notice-${accounts}`, ...overrides }
}

// What App.tsx does: the apology opens on the Home, and the campaign notices wait until it settles.
function homeOf(notices: { useAccountNotice: typeof useAccountNotice, AccountNoticeDialog: typeof AccountNoticeDialog }) {
  return function Home({ eligible = true, onSeePatron = seePatron }: { eligible?: boolean, onSeePatron?: () => void }) {
    const account = notices.useAccountNotice(eligible)
    return createElement('div', null,
      createElement(notices.AccountNoticeDialog, { notice: eligible ? account.notice : null, onDismiss: account.dismiss, onSeePatron }),
      eligible && account.settled ? createElement('p', { 'data-testid': 'campaign-notice' }, 'campaign') : null,
    )
  }
}
const Home = homeOf({ useAccountNotice, AccountNoticeDialog })

// A new visit (page load or app start) on this device: fresh modules, so the session cache of the
// claims (src/campaignNotice.ts) starts empty, and the same localStorage.
async function newVisit() {
  vi.resetModules()
  const [notices, dialog, i18n] = await Promise.all([
    import('../src/accountNotices'),
    import('../src/components/AccountNoticeDialog'),
    import('../src/i18n'),
  ])
  i18n.setLang('pt')
  return homeOf({ useAccountNotice: notices.useAccountNotice, AccountNoticeDialog: dialog.AccountNoticeDialog })
}

const campaignNotice = () => screen.queryByTestId('campaign-notice')
// Lets a claim run to the end (getSupabase, then the RPC) before checking that nothing was asked.
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 0)) })

beforeEach(() => {
  setLang('pt')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(VISIT)
  state.native = false
  state.store = null
  state.auth = signedIn()
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null })
  state.track.mockReset()
  seePatron.mockReset()
  localStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the apology to the Pix Automático members', () => {
  it('claims once per account on the server, opens first and gives way to the campaign notices when closed', async () => {
    const first = render(createElement(StrictMode, null, createElement(Home)))
    const dialog = await screen.findByRole('dialog', { name: PT.title })
    expect(state.rpc).toHaveBeenCalledTimes(1)
    expect(state.rpc).toHaveBeenCalledWith('claim_account_notice', { p_campaign: 'pix-renewal-2026-11' })
    expect(dialog.querySelector('.app-launch-masthead')?.textContent).toContain('38-0 · AVISO DO CLUBE')
    expect(dialog.querySelector('#account-notice-body')?.textContent).toBe(PT.body)
    expect(dialog.textContent).toContain('— Pedro, 38-0')
    expect(dialog.getAttribute('data-notice')).toBe('pix-renewal-2026-11')
    expect(dialog.hasAttribute('open')).toBe(true)
    // While the apology is open, no sales notice opens over or under it.
    expect(campaignNotice()).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(campaignNotice()).not.toBeNull()

    // The next visit on this device does not ask again: the receipt of the yes stays for good.
    first.unmount()
    render(createElement(await newVisit()))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(campaignNotice()).not.toBeNull()
    expect(state.rpc).toHaveBeenCalledTimes(1)
  })

  it('closes with the × of the masthead and with Escape', async () => {
    const view = render(createElement(Home))
    await screen.findByRole('dialog', { name: PT.title })
    fireEvent.click(screen.getByRole('button', { name: 'Fechar aviso' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    view.unmount()

    state.auth = signedIn()
    render(createElement(Home))
    const dialog = await screen.findByRole('dialog', { name: PT.title })
    fireEvent(dialog, new Event('cancel'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(campaignNotice()).not.toBeNull()
  })

  it('shows nothing to an account off the list, or once another device showed it', async () => {
    state.rpc.mockResolvedValue({ data: false, error: null })
    render(createElement(Home))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(state.rpc).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('never holds the campaign notices back when the claim fails', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { message: 'function public.claim_account_notice(text) does not exist' } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      render(createElement(Home))
      await waitFor(() => expect(campaignNotice()).not.toBeNull())
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      warn.mockRestore()
    }
  })

  it('never asks for a visitor or a guest session', async () => {
    state.auth = { ready: true, paidResolved: true, isRegistered: false, userId: null }
    const visitor = render(createElement(Home))
    expect(campaignNotice()).not.toBeNull()
    visitor.unmount()
    state.auth = { ready: true, paidResolved: true, isRegistered: false, userId: 'anonymous-session' }
    render(createElement(Home))
    await act(async () => { await Promise.resolve() })
    expect(campaignNotice()).not.toBeNull()
    expect(state.rpc).not.toHaveBeenCalled()
  })

  it('waits for the session and for the Home before asking', async () => {
    state.auth = { ...signedIn(), ready: false }
    const view = render(createElement(Home))
    await act(async () => { await Promise.resolve() })
    expect(state.rpc).not.toHaveBeenCalled()
    state.auth = { ...state.auth, ready: true }
    view.rerender(createElement(Home, { eligible: false }))
    await act(async () => { await Promise.resolve() })
    expect(state.rpc).not.toHaveBeenCalled()
    view.rerender(createElement(Home))
    await screen.findByRole('dialog', { name: PT.title })
    expect(state.rpc).toHaveBeenCalledTimes(1)
  })

  it('claims only with the profile in, so a favorite-club question never hides a notice already marked as shown', async () => {
    // The session is in, the profile is not: it may still bring the favorite-club question, which
    // covers the Home (auth.tsx counts the question as answered until the profile says otherwise).
    state.auth = { ...signedIn(), paidResolved: false }
    const view = render(createElement(Home))
    await settle()
    expect(state.rpc).not.toHaveBeenCalled()
    expect(campaignNotice()).toBeNull()
    // The profile brought the question: App.tsx takes the Home from the notices while it is open.
    state.auth = { ...state.auth, paidResolved: true }
    view.rerender(createElement(Home, { eligible: false }))
    await settle()
    expect(state.rpc).not.toHaveBeenCalled()
    // Answered: now the notice can open, and only now the server marks it as shown.
    view.rerender(createElement(Home))
    await screen.findByRole('dialog', { name: PT.title })
    expect(state.rpc).toHaveBeenCalledTimes(1)
  })

  it('asks again for the next account that signs in on the tab', async () => {
    state.rpc.mockResolvedValue({ data: false, error: null })
    const view = render(createElement(Home))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    state.rpc.mockResolvedValue({ data: true, error: null })
    state.auth = signedIn()
    view.rerender(createElement(Home))
    // The campaign notices wait for the new account's answer, then the apology opens.
    expect(campaignNotice()).toBeNull()
    await screen.findByRole('dialog', { name: PT.title })
    expect(state.rpc).toHaveBeenCalledTimes(2)
    expect(state.rpc.mock.calls[1]).toEqual(['claim_account_notice', { p_campaign: 'pix-renewal-2026-11' }])
  })

  it('opens in the native apps too: it sells nothing', async () => {
    state.native = true
    render(createElement(Home))
    await screen.findByRole('dialog', { name: PT.title })
  })

  it('stops asking at the turn of the year, when the period it speaks of is over', async () => {
    vi.setSystemTime(new Date('2026-12-31T23:59:00-03:00'))
    const december = render(createElement(Home))
    await screen.findByRole('dialog', { name: PT.title })
    december.unmount()
    vi.setSystemTime(new Date('2027-01-01T00:00:00-03:00'))
    state.auth = signedIn()
    render(createElement(Home))
    await act(async () => { await Promise.resolve() })
    expect(state.rpc).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(campaignNotice()).not.toBeNull()
  })

  it('speaks English and Spanish', async () => {
    setLang('en')
    const english = render(createElement(Home))
    const dialog = await screen.findByRole('dialog', { name: 'Sorry about the problem with your membership' })
    expect(dialog.textContent).toContain('CLUB ANNOUNCEMENT')
    expect(dialog.textContent).toContain('as an apology you are a Patron until the end of this period')
    english.unmount()
    setLang('es')
    state.auth = signedIn()
    render(createElement(Home))
    const spanish = await screen.findByRole('dialog', { name: 'Disculpa por la falla en tu membresía' })
    expect(spanish.textContent).toContain('AVISO DEL CLUB')
    expect(spanish.textContent).toContain('eres Patrono hasta el final de este período')
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeTruthy()
  })

  it('keeps the text Pedro approved', () => {
    expect(PT.title).toBe('Desculpa pela falha no seu membro')
    expect(`${PT.body} ${PT.signature}`).toBe('A renovação automática do seu Pix foi cobrada, mas um erro nosso não renovou o seu membro. Já corrigimos: seu membro está ativo, e como pedido de desculpas você é Patrono até o fim deste período. Obrigado pela paciência. — Pedro, 38-0')
  })
})

describe('one claim a day per device for an account with nothing to show', () => {
  it('keeps the server no for 24 h: the visits of that day neither ask nor hold the campaign notices back', async () => {
    state.rpc.mockResolvedValue({ data: false, error: null })
    let view = render(createElement(await newVisit()))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(state.rpc).toHaveBeenCalledTimes(1)
    view.unmount()

    // A minute short of a day later, even before the profile is in: settled at once, no claim.
    vi.setSystemTime(VISIT + DAY - 60_000)
    state.auth = { ...state.auth, paidResolved: false }
    const later = await newVisit()
    view = render(createElement(later))
    expect(campaignNotice()).not.toBeNull()
    state.auth = { ...state.auth, paidResolved: true }
    view.rerender(createElement(later))
    await settle()
    expect(state.rpc).toHaveBeenCalledTimes(1)
    view.unmount()

    // A day after the no, the device asks again.
    vi.setSystemTime(VISIT + DAY)
    render(createElement(await newVisit()))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(state.rpc).toHaveBeenCalledTimes(2)
  })

  it('keeps it per account: another account on the device asks for itself', async () => {
    state.rpc.mockResolvedValue({ data: false, error: null })
    const offTheList = state.auth
    let view = render(createElement(await newVisit()))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    view.unmount()
    // An account on the list signs in on this device the same day: it asks, and its notice opens.
    state.rpc.mockResolvedValue({ data: true, error: null })
    state.auth = signedIn()
    view = render(createElement(await newVisit()))
    await screen.findByRole('dialog', { name: PT.title })
    expect(state.rpc).toHaveBeenCalledTimes(2)
    view.unmount()
    // The first account comes back: still nothing to ask.
    state.auth = offTheList
    render(createElement(await newVisit()))
    expect(campaignNotice()).not.toBeNull()
    await settle()
    expect(state.rpc).toHaveBeenCalledTimes(2)
  })

  it('never keeps a failed claim: the next visit asks again', async () => {
    state.rpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const view = render(createElement(await newVisit()))
      await waitFor(() => expect(campaignNotice()).not.toBeNull())
      view.unmount()
      state.rpc.mockResolvedValue({ data: true, error: null })
      render(createElement(await newVisit()))
      await screen.findByRole('dialog', { name: PT.title })
      expect(state.rpc).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })

  it('keeps a no only for the claims that ask for it, under their notice and account', async () => {
    state.rpc.mockResolvedValue({ data: false, error: null })
    async function claimOnNewVisit(campaign: string, userId: string, rpc: string, options?: { keepNoFor?: number }) {
      vi.resetModules()
      const { claimCampaignNotice } = await import('../src/campaignNotice')
      return claimCampaignNotice(campaign, userId, rpc, options).result
    }
    // The campaign notices (Black Friday, League, Patron news) keep nothing: every visit asks.
    await claimOnNewVisit('black-friday-2026', 'u-a', 'claim_black_friday_notice')
    await claimOnNewVisit('black-friday-2026', 'u-a', 'claim_black_friday_notice')
    expect(state.rpc).toHaveBeenCalledTimes(2)
    // The account notice keeps it for its key and account; another notice or account still asks.
    const day = { keepNoFor: ACCOUNT_NOTICE_NO_TTL_MS }
    await claimOnNewVisit('pix-renewal-2026-11', 'u-a', 'claim_account_notice', day)
    await claimOnNewVisit('pix-renewal-2026-11', 'u-a', 'claim_account_notice', day)
    expect(state.rpc).toHaveBeenCalledTimes(3)
    await claimOnNewVisit('next-notice', 'u-a', 'claim_account_notice', day)
    await claimOnNewVisit('pix-renewal-2026-11', 'u-b', 'claim_account_notice', day)
    expect(state.rpc).toHaveBeenCalledTimes(5)
    expect(localStorage.getItem('pix-renewal-2026-11:u-a:no')).toBe(String(VISIT))
  })
})

// November 2026: private leagues become a Patrono benefit from the season that starts on 30/11.
// The server lists the league owners under one key and the other members under another.
describe('the league notices: one at a time, in order', () => {
  const OWNER_PT = LEAGUE_PATRON_OWNER_NOTICE.text.pt
  const MEMBER_PT = LEAGUE_PATRON_MEMBER_NOTICE.text.pt
  // The server: the keys this account is listed under answer true, once is the server's business.
  const listed = (...keys: string[]) => state.rpc.mockImplementation(async (_rpc: string, args: { p_campaign: string }) => ({ data: keys.includes(args.p_campaign), error: null }))
  const asked = () => state.rpc.mock.calls.map(([rpc, args]) => {
    expect(rpc).toBe('claim_account_notice')
    return (args as { p_campaign: string }).p_campaign
  })
  // An account that may get a call for the Patrono tier: its session is in and it is not a Patrono.
  const notPatron = (overrides: Record<string, unknown> = {}) => signedIn({
    paid: false, patron: false, lifetimeMember: false, lifetimePatron: false, provider: null,
    subscriptionActive: false, subscriptionCanceled: false, storeSubscriptionRenews: false, ...overrides,
  })

  beforeEach(() => {
    vi.setSystemTime(LEAGUE_VISIT)
    state.auth = notPatron()
    listed()
  })

  it('asks for the notices in order: league owner, league member, the Pix apology', async () => {
    expect(activeAccountNotices(LEAGUE_VISIT).map((notice) => notice.key)).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    render(createElement(StrictMode, null, createElement(Home)))
    // On no list: the campaign notices wait until the last key was answered.
    expect(campaignNotice()).toBeNull()
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks for the next key only after the answer to the one before', async () => {
    const answers: ((data: boolean) => void)[] = []
    state.rpc.mockImplementation(() => new Promise((resolve) => { answers.push((data) => resolve({ data, error: null })) }))
    render(createElement(Home))
    await waitFor(() => expect(asked()).toEqual([OWNER_KEY]))
    await settle()
    expect(asked()).toEqual([OWNER_KEY])
    expect(campaignNotice()).toBeNull()
    await act(async () => { answers[0](false) })
    await waitFor(() => expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY]))
    await settle()
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY])
    expect(campaignNotice()).toBeNull()
    await act(async () => { answers[1](false) })
    await waitFor(() => expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY]))
    expect(campaignNotice()).toBeNull()
    await act(async () => { answers[2](false) })
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
  })

  it('opens one notice at a time: the next key is asked, and opens, only after the player closes the first', async () => {
    listed(OWNER_KEY, PIX_KEY)
    render(createElement(StrictMode, null, createElement(Home)))
    const owner = await screen.findByRole('dialog', { name: OWNER_PT.title })
    expect(owner.getAttribute('data-notice')).toBe(OWNER_KEY)
    // While it is open nothing else is claimed: no notice is marked as shown behind another.
    await settle()
    expect(asked()).toEqual([OWNER_KEY])
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(campaignNotice()).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    // The rest is asked now; the campaign notices keep waiting, and the apology opens next.
    expect(campaignNotice()).toBeNull()
    const apology = await screen.findByRole('dialog', { name: PT.title })
    expect(apology.getAttribute('data-notice')).toBe(PIX_KEY)
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(campaignNotice()).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(campaignNotice()).not.toBeNull()
    await settle()
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
  })

  it('shows a league member their notice, with no way to the plans page', async () => {
    listed(MEMBER_KEY)
    render(createElement(Home))
    const dialog = await screen.findByRole('dialog', { name: MEMBER_PT.title })
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY])
    expect(dialog.querySelector('#account-notice-body')?.textContent).toBe(MEMBER_PT.body)
    expect(dialog.textContent).toContain('— Equipe 38-0')
    // The Patrono tier sells here, and still the member's notice has only the close buttons.
    expect([...dialog.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['×', 'Fechar'])
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    expect(seePatron).not.toHaveBeenCalled()
    expect(state.track).not.toHaveBeenCalled()
  })

  it('does not ask on a later visit for a notice this device showed, and still asks for the others', async () => {
    listed(OWNER_KEY)
    const first = render(createElement(await newVisit()))
    await screen.findByRole('dialog', { name: OWNER_PT.title })
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    first.unmount()

    // Two days later (the kept "no" of the other two is over): the receipt of the yes stays.
    vi.setSystemTime(LEAGUE_VISIT + 2 * DAY)
    state.rpc.mockClear()
    render(createElement(await newVisit()))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(asked()).toEqual([MEMBER_KEY, PIX_KEY])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the server no for 24 h per notice: a visit with every no kept settles at once and asks nothing', async () => {
    let view = render(createElement(await newVisit()))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    const userId = state.auth.userId as string
    for (const key of [OWNER_KEY, MEMBER_KEY, PIX_KEY]) expect(localStorage.getItem(`${key}:${userId}:no`)).toBe(String(LEAGUE_VISIT))
    view.unmount()

    // A minute short of a day later, even before the profile is in: settled at once, no claim.
    vi.setSystemTime(LEAGUE_VISIT + DAY - 60_000)
    state.auth = { ...state.auth, paidResolved: false }
    const later = await newVisit()
    view = render(createElement(later))
    expect(campaignNotice()).not.toBeNull()
    state.auth = { ...state.auth, paidResolved: true }
    view.rerender(createElement(later))
    await settle()
    expect(state.rpc).toHaveBeenCalledTimes(3)
    view.unmount()

    // A day after the no, the device asks for the three again.
    vi.setSystemTime(LEAGUE_VISIT + DAY)
    render(createElement(await newVisit()))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY, OWNER_KEY, MEMBER_KEY, PIX_KEY])
  })

  it('keeps the no under its own notice: a kept no for one key does not silence another', async () => {
    // The owner key fails (never kept); the server says no to the other two (kept for a day).
    state.rpc.mockImplementation(async (_rpc: string, args: { p_campaign: string }) => (args.p_campaign === OWNER_KEY
      ? { data: null, error: { message: 'Failed to fetch' } }
      : { data: false, error: null }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const view = render(createElement(await newVisit()))
      // A failed claim holds nothing back: the other keys are asked and the campaign notices open.
      await waitFor(() => expect(campaignNotice()).not.toBeNull())
      expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
      view.unmount()
    } finally {
      warn.mockRestore()
    }
    const userId = state.auth.userId as string
    expect(localStorage.getItem(`${OWNER_KEY}:${userId}:no`)).toBeNull()
    expect(localStorage.getItem(`${MEMBER_KEY}:${userId}:no`)).toBe(String(LEAGUE_VISIT))

    // An hour later the server answers: only the key without a kept no is asked, and it opens.
    vi.setSystemTime(LEAGUE_VISIT + 60 * 60 * 1000)
    state.rpc.mockClear()
    listed(OWNER_KEY)
    render(createElement(await newVisit()))
    await screen.findByRole('dialog', { name: OWNER_PT.title })
    expect(campaignNotice()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
    // Nothing is left to ask in this visit, so closing it settles at once.
    expect(campaignNotice()).not.toBeNull()
    await settle()
    expect(asked()).toEqual([OWNER_KEY])
  })

  it('stops asking for the league notices when the season turns (30/11 00:00 Brasília), and keeps the apology', async () => {
    expect(SEASON_TURN).toBe(Date.parse('2026-11-30T00:00:00-03:00'))
    expect(LEAGUE_PATRON_OWNER_NOTICE.until).toBe(SEASON_TURN)
    expect(LEAGUE_PATRON_MEMBER_NOTICE.until).toBe(SEASON_TURN)
    expect(activeAccountNotices(SEASON_TURN - 1).map((notice) => notice.key)).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    expect(activeAccountNotices(SEASON_TURN).map((notice) => notice.key)).toEqual([PIX_KEY])
    expect(activeAccountNotices(PIX_RENEWAL_NOTICE.until - 1).map((notice) => notice.key)).toEqual([PIX_KEY])
    expect(activeAccountNotices(PIX_RENEWAL_NOTICE.until)).toEqual([])

    // The last minute of the season: the owner's notice still opens.
    listed(OWNER_KEY, MEMBER_KEY)
    vi.setSystemTime(SEASON_TURN - 60_000)
    const before = render(createElement(await newVisit()))
    await screen.findByRole('dialog', { name: OWNER_PT.title })
    expect(asked()).toEqual([OWNER_KEY])
    before.unmount()

    // From the turn on, an account on the lists is asked only for the apology: the text would be stale.
    vi.setSystemTime(SEASON_TURN)
    state.auth = notPatron()
    state.rpc.mockClear()
    render(createElement(await newVisit()))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(asked()).toEqual([PIX_KEY])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('never asks for a visitor or a guest session, whatever the lists say', async () => {
    listed(OWNER_KEY, MEMBER_KEY, PIX_KEY)
    state.auth = { ready: true, paidResolved: true, isRegistered: false, userId: null }
    const visitor = render(createElement(Home))
    expect(campaignNotice()).not.toBeNull()
    visitor.unmount()
    state.auth = { ready: true, paidResolved: true, isRegistered: false, userId: 'anonymous-session' }
    render(createElement(Home))
    await settle()
    expect(campaignNotice()).not.toBeNull()
    expect(state.rpc).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('claims nothing until the notice can open, and stays unsettled meanwhile', async () => {
    listed(OWNER_KEY)
    state.auth = notPatron({ paidResolved: false })
    const view = render(createElement(Home))
    await settle()
    expect(state.rpc).not.toHaveBeenCalled()
    expect(campaignNotice()).toBeNull()
    state.auth = { ...state.auth, paidResolved: true }
    view.rerender(createElement(Home, { eligible: false }))
    await settle()
    expect(state.rpc).not.toHaveBeenCalled()
    view.rerender(createElement(Home))
    await screen.findByRole('dialog', { name: OWNER_PT.title })
    expect(asked()).toEqual([OWNER_KEY])
    // Something covers the Home while the notice is open (App hides it): it comes back after, still unclaimed twice.
    view.rerender(createElement(Home, { eligible: false }))
    expect(screen.queryByRole('dialog')).toBeNull()
    view.rerender(createElement(Home))
    await screen.findByRole('dialog', { name: OWNER_PT.title })
    await settle()
    expect(asked()).toEqual([OWNER_KEY])
  })

  it('asks again from the first key for the next account that signs in on the tab', async () => {
    render(createElement(Home))
    await waitFor(() => expect(campaignNotice()).not.toBeNull())
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    cleanupView()
    state.rpc.mockClear()
    listed(MEMBER_KEY)
    state.auth = notPatron()
    const view = render(createElement(Home))
    expect(campaignNotice()).toBeNull()
    await screen.findByRole('dialog', { name: MEMBER_PT.title })
    expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY])
    view.unmount()
  })

  it('opens in the store apps too, in English and Spanish', async () => {
    state.native = true
    state.store = 'google'
    listed(OWNER_KEY)
    setLang('en')
    const english = render(createElement(Home))
    const dialog = await screen.findByRole('dialog', { name: 'Your league changes next season' })
    expect(dialog.textContent).toContain('From November 30, a league only scores if its owner is a Patron, and it holds up to 100 players.')
    expect(dialog.textContent).toContain('— The 38-0 team')
    english.unmount()
    setLang('es')
    state.auth = notPatron()
    listed(MEMBER_KEY)
    render(createElement(Home))
    const spanish = await screen.findByRole('dialog', { name: 'La liga cambia la próxima temporada' })
    expect(spanish.textContent).toContain('Entrar a una liga sigue siendo gratis, y solo un Patrono crea una liga nueva.')
    expect(spanish.textContent).toContain('— Equipo 38-0')
  })

  it('keeps the texts of the card, in three languages', () => {
    expect(LEAGUE_PATRON_OWNER_NOTICE.text).toEqual({
      pt: {
        title: 'Sua liga muda na próxima temporada',
        body: 'A temporada da sua liga encerra em 29/11, com a tabela final e o campeão gravados. A partir de 30/11, a liga só pontua se o dono for Patrono, e passa a caber até 100 participantes. Se você virar Patrono, ela continua. Se não, ela fica congelada: todos ainda veem a liga, e ela volta quando você virar Patrono.',
        signature: '— Equipe 38-0',
      },
      en: {
        title: 'Your league changes next season',
        body: "Your league's season ends on November 29, and the final table and the champion are saved. From November 30, a league only scores if its owner is a Patron, and it holds up to 100 players. If you become a Patron, it carries on. If not, it is frozen: everyone still sees the league, and it comes back when you become a Patron.",
        signature: '— The 38-0 team',
      },
      es: {
        title: 'Tu liga cambia la próxima temporada',
        body: 'La temporada de tu liga termina el 29/11, con la tabla final y el campeón guardados. Desde el 30/11, la liga solo puntúa si su dueño es Patrono, y admite hasta 100 participantes. Si te haces Patrono, sigue. Si no, queda congelada: todos siguen viendo la liga, y vuelve cuando te hagas Patrono.',
        signature: '— Equipo 38-0',
      },
    })
    expect(LEAGUE_PATRON_MEMBER_NOTICE.text).toEqual({
      pt: {
        title: 'A liga muda na próxima temporada',
        body: 'A temporada da liga em que você joga encerra em 29/11, com a tabela final e o campeão gravados. A partir de 30/11, a liga só pontua se o dono for Patrono. Se o dono não for Patrono, ela fica congelada até ele virar. Entrar numa liga continua grátis, e só o Patrono cria liga nova.',
        signature: '— Equipe 38-0',
      },
      en: {
        title: 'The league changes next season',
        body: 'The season of the league you play in ends on November 29, and the final table and the champion are saved. From November 30, a league only scores if its owner is a Patron. If the owner is not a Patron, it is frozen until they become one. Joining a league stays free, and only a Patron creates a new league.',
        signature: '— The 38-0 team',
      },
      es: {
        title: 'La liga cambia la próxima temporada',
        body: 'La temporada de la liga en la que juegas termina el 29/11, con la tabla final y el campeón guardados. Desde el 30/11, la liga solo puntúa si su dueño es Patrono. Si el dueño no es Patrono, queda congelada hasta que lo sea. Entrar a una liga sigue siendo gratis, y solo un Patrono crea una liga nueva.',
        signature: '— Equipo 38-0',
      },
    })
    // Only the owner can act on it; the apology and the member's notice carry no action.
    expect(LEAGUE_PATRON_OWNER_NOTICE.action).toBe('see_patron')
    expect(LEAGUE_PATRON_MEMBER_NOTICE.action).toBeUndefined()
    expect(PIX_RENEWAL_NOTICE.action).toBeUndefined()
  })

  describe('the "Ver o Patrono" button of the owner', () => {
    const SEE = { pt: 'Ver o Patrono →', en: 'See Patron →', es: 'Ver el Patrono →' }
    const seeButton = () => screen.queryByRole('button', { name: /Patrono →|Patron →/ })

    beforeEach(() => { listed(OWNER_KEY) })

    it('shows where the Patrono tier sells, tracks the click, closes the notice and opens the plans page', async () => {
      render(createElement(Home))
      const dialog = await screen.findByRole('dialog', { name: OWNER_PT.title })
      expect([...dialog.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['×', SEE.pt, 'Fechar'])
      expect(state.track).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: SEE.pt }))
      expect(state.track.mock.calls).toEqual([['membership_cta_clicked', { surface: 'patron_league_notice', action: 'see_patron' }]])
      expect(seePatron).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('dialog', { name: OWNER_PT.title })).toBeNull()
    })

    it('claims nothing behind the plans page: the rest is asked when the player is back on the Home', async () => {
      // As App.tsx: the button closes the notice and leaves the Home in the same click.
      function Visit() {
        const [home, setHome] = useState(true)
        return createElement('div', null,
          createElement(Home, { eligible: home, onSeePatron: () => setHome(false) }),
          createElement('button', { type: 'button', onClick: () => setHome(true) }, 'back to the Home'))
      }
      listed(OWNER_KEY, PIX_KEY)
      render(createElement(Visit))
      await screen.findByRole('dialog', { name: OWNER_PT.title })
      fireEvent.click(screen.getByRole('button', { name: SEE.pt }))
      await settle()
      // On the plans page: the apology was not claimed (it would be marked as shown, unseen).
      expect(asked()).toEqual([OWNER_KEY])
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(campaignNotice()).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'back to the Home' }))
      await screen.findByRole('dialog', { name: PT.title })
      expect(asked()).toEqual([OWNER_KEY, MEMBER_KEY, PIX_KEY])
    })

    it('speaks English and Spanish', async () => {
      setLang('en')
      const english = render(createElement(Home))
      await screen.findByRole('dialog', { name: 'Your league changes next season' })
      expect(screen.getByRole('button', { name: SEE.en })).toBeTruthy()
      english.unmount()
      setLang('es')
      state.auth = notPatron()
      render(createElement(Home))
      await screen.findByRole('dialog', { name: 'Tu liga cambia la próxima temporada' })
      expect(screen.getByRole('button', { name: SEE.es })).toBeTruthy()
    })

    it('says the same as the call of the league screens, in every language', () => {
      for (const lang of ['pt', 'en', 'es'] as const) {
        setLang(lang)
        expect(leaguePatronCallLabel(), lang).toBe(SEE[lang])
      }
    })

    it('keeps the plain close button, which opens no plans page', async () => {
      render(createElement(Home))
      await screen.findByRole('dialog', { name: OWNER_PT.title })
      fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
      expect(screen.queryByRole('dialog', { name: OWNER_PT.title })).toBeNull()
      expect(seePatron).not.toHaveBeenCalled()
      expect(state.track).not.toHaveBeenCalled()
    })

    it.each([
      ['the Android app, which sells no Patrono', () => { state.native = true; state.store = 'google' }, () => notPatron()],
      ['an owner who is a Patrono already', () => {}, () => notPatron({ paid: true, patron: true })],
      ['a session still loading', () => {}, () => notPatron({ ready: false })],
      ['the website for an account whose store subscription still renews', () => {}, () => notPatron({ paid: true, storeSubscriptionRenews: true })],
      ['the App Store app for a member who renews on the website', () => { state.native = true; state.store = 'apple' }, () => notPatron({ paid: true, provider: 'woovi', subscriptionActive: true })],
    ])('shows the text and no button: %s', async (_name, platform, account) => {
      platform()
      // The dialog itself, as App renders it once the hook hands a claimed notice over.
      state.auth = account()
      render(createElement(AccountNoticeDialog, { notice: LEAGUE_PATRON_OWNER_NOTICE, onDismiss: () => {}, onSeePatron: seePatron }))
      const dialog = screen.getByRole('dialog', { name: OWNER_PT.title })
      expect(dialog.querySelector('#account-notice-body')?.textContent).toBe(OWNER_PT.body)
      expect(seeButton()).toBeNull()
      expect([...dialog.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['×', 'Fechar'])
    })

    it('shows in the App Store app, which sells the Patrono tier', () => {
      state.native = true
      state.store = 'apple'
      render(createElement(AccountNoticeDialog, { notice: LEAGUE_PATRON_OWNER_NOTICE, onDismiss: () => {}, onSeePatron: seePatron }))
      expect(screen.getByRole('button', { name: SEE.pt })).toBeTruthy()
    })

    it('needs the way to the plans page and a notice with the action', () => {
      const withoutWay = render(createElement(AccountNoticeDialog, { notice: LEAGUE_PATRON_OWNER_NOTICE, onDismiss: () => {} }))
      expect(seeButton()).toBeNull()
      withoutWay.unmount()
      for (const notice of [LEAGUE_PATRON_MEMBER_NOTICE, PIX_RENEWAL_NOTICE]) {
        const view = render(createElement(AccountNoticeDialog, { notice, onDismiss: () => {}, onSeePatron: seePatron }))
        expect(screen.getByRole('dialog')).toBeTruthy()
        expect(seeButton()).toBeNull()
        view.unmount()
      }
    })
  })
})

describe('the Home wiring', () => {
  it('opens the account notice first and makes every campaign notice wait for it', () => {
    const app = read('src/App.tsx')
    expect(app).toContain('const accountNotice = useAccountNotice(clubNoticeEligible)')
    expect(app).toContain('const campaignNoticeEligible = clubNoticeEligible && accountNotice.settled')
    expect(app).toContain('<AccountNoticeDialog notice={clubNoticeEligible ? accountNotice.notice : null} onDismiss={accountNotice.dismiss} onSeePatron={openPatronLeagueNotice} />')
    // "Ver o Patrono" opens the plans page by a `patron_` surface, as every call for the Patrono tier.
    expect(app).toContain('const openPatronLeagueNotice = useCallback(() => openBenefitsScreen(PATRON_LEAGUE_NOTICE_SURFACE), [openBenefitsScreen])')
    expect(PATRON_LEAGUE_NOTICE_SURFACE).toBe('patron_league_notice')
    const noticeLine = (notice: string) => app.split('\n').find((row) => row.trimStart().startsWith(`<${notice} `))
    for (const notice of ['WeekendLeagueNotice', 'PatronNewsNotice']) {
      expect(noticeLine(notice), notice).toMatch(/eligible=\{[^}]*\bcampaignNoticeEligible\}/)
    }
    // The Black Friday notice waits through its own constant, which ends in `campaignNoticeEligible`.
    expect(app).toContain('const blackFridayNoticeEligible = weekendLeague.loaded && !weekendLeague.open && campaignNoticeEligible\n')
    expect(noticeLine('BlackFridayNotice')).toContain('eligible={blackFridayNoticeEligible}')
  })
})

describe('the same apology by email, to the same accounts', () => {
  const payload = JSON.parse(read('campaigns/desculpas-pix-2026-11/payload.json'))
  const migration = read('supabase/migrations/0183_account_notices.sql')

  it('mails the accounts of the notice, never a segment', () => {
    expect(payload.audience).toBe(`account-notice:${PIX_RENEWAL_NOTICE.key}`)
    expect(payload.dryRun).toBe(true)
    expect(migration).toContain(`select auth_user.id, '${PIX_RENEWAL_NOTICE.key}'`)
  })

  it('lists exactly the 8 accounts of the card', () => {
    const section = migration.slice(migration.indexOf('insert into public.account_notices (user_id, notice_key)'))
    const ids = [...section.slice(0, section.indexOf('on conflict do nothing')).matchAll(/'([0-9a-f-]{36})'/g)].map((match) => match[1])
    expect(ids.sort()).toEqual([
      '00000000-0000-4000-8000-000000990101',
      '00000000-0000-4000-8000-000000990102',
      '00000000-0000-4000-8000-000000990103',
      '00000000-0000-4000-8000-000000990104',
      '00000000-0000-4000-8000-000000990105',
      '00000000-0000-4000-8000-000000990106',
      '00000000-0000-4000-8000-000000990107',
      '00000000-0000-4000-8000-000000990108',
    ])
    // Pedro already answered the ninth account himself.
    expect(migration).not.toContain('99010900')
  })

  it('says what the notice says, in the club template, with the link to the site and a working unsubscribe', () => {
    const parsed = addUtmToBroadcastPayload(parseEmailBroadcastPayload(payload)).payload
    expect(parsed.subject).toBe(PT.title)
    const email = renderEmailBroadcast(parsed, 'https://example.com/functions/v1/email-unsubscribe?token=one&lang=pt')
    for (const rendered of [email.html, email.text]) {
      expect(rendered).toContain(PT.title)
      expect(rendered).toContain(PT.body)
      expect(rendered).toContain(PT.signature)
      expect(rendered).not.toContain('{{')
    }
    expect(email.html).toContain('AVISO DO CLUBE')
    expect(email.html).toContain('href="https://38zero.com.br/?utm_source=email&amp;utm_medium=broadcast&amp;utm_campaign=desculpas-pix-2026-11&amp;utm_content=link-1"')
    expect(email.html).toContain('href="https://example.com/functions/v1/email-unsubscribe?token=one&amp;lang=pt"')
    expect(email.text).toContain('https://38zero.com.br/')
    expect(email.text).toContain('Cancelar emails: https://example.com/functions/v1/email-unsubscribe?token=one&lang=pt')
  })
})
