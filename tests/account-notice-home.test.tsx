// @vitest-environment jsdom
//
// The apology of 0183 on the real Home (QA of PR #65): the claim marks the notice as shown on the
// server, so it must wait until the notice can open. An account that still has to answer the
// favorite-club question learns it with the profile, and the question then covers the Home: the
// claim waits for the profile (as the Black Friday notice does) and for the answer.
//
// And the league owner's notice of November 2026 on the real App: its "Ver o Patrono" button
// closes the notice and opens the plans page by the `patron_league_notice` surface.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { ACCOUNT_NOTICE_NO_TTL_MS, LEAGUE_PATRON_MEMBER_NOTICE, LEAGUE_PATRON_OWNER_NOTICE, PIX_RENEWAL_NOTICE } from '../src/accountNotices'
import { setLang } from '../src/i18n'

const harness = vi.hoisted(() => ({ claim: vi.fn(), listed: [] as string[], track: vi.fn() }))

// Every club notice claims through here: the account notices this account is listed under say yes,
// the campaign notices no.
vi.mock('../src/campaignNotice', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/campaignNotice')>(),
  claimCampaignNotice: harness.claim,
  markCampaignNoticeShown: () => {},
}))
// The Brazilian website with the PIX rails on: the Patrono tier sells, so a call for it may show.
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  isBrazilBillingHost: () => true,
  billingConfigured: () => true,
  pixAvailable: () => true,
  wooviPixAvailable: () => true,
  pixRecurringAvailable: () => true,
  fetchMembershipPromoStatus: async () => [],
}))
vi.mock('../src/analytics', async (importOriginal) => {
  const analytics = await importOriginal<typeof import('../src/analytics')>()
  return { ...analytics, trackEvent: (...args: Parameters<typeof analytics.trackEvent>) => { harness.track(...args); analytics.trackEvent(...args) } }
})
// Same stubs as tests/black-friday-back-to-plans.test.tsx: these tests only open the Home.
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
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
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

const USER = 'user-on-the-list'

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: USER,
    email: 'membro@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    paidUntil: null,
    patron: true,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: 'woovi',
    subscriptionActive: true,
    subscriptionCanceled: false,
    discordId: null,
    displayName: 'Membro',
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
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: true }),
    ...overrides,
  }
}

async function renderHome(auth: AuthValue) {
  history.replaceState(null, '', '/')
  const [{ default: App }, { AuthCtx }] = await Promise.all([import('../src/App'), import('../src/authContext')])
  const ui = (value: AuthValue) => <AuthCtx.Provider value={value}><App /></AuthCtx.Provider>
  const view = render(ui(auth))
  return { rerender: (value: AuthValue) => view.rerender(ui(value)) }
}

const accountClaims = () => harness.claim.mock.calls.filter((call) => call[2] === 'claim_account_notice')
// Lets the effects and a claim run before checking that nothing was asked.
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)) })

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  // A day while the client asks for the notice (until 2027-01-01).
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
  vi.setSystemTime(new Date('2026-11-17T10:00:00-03:00'))
  harness.listed = [PIX_RENEWAL_NOTICE.key]
  harness.track.mockReset()
  harness.claim.mockReset().mockImplementation((campaign: string, userId: string | null, rpc: string) => ({
    key: `${campaign}:${userId ?? 'guest'}`,
    result: Promise.resolve(rpc === 'claim_account_notice' && harness.listed.includes(campaign)),
  }))
})

afterEach(() => {
  vi.useRealTimers()
  history.replaceState(null, '', '/')
})

it('claims the apology only when it can open: with the profile in and the favorite-club question answered', async () => {
  // Signed in, the profile still on its way: auth.tsx counts the question as answered until then.
  const home = await renderHome(account({ paidResolved: false, membershipReady: false }))
  await settle()
  expect(accountClaims()).toEqual([])

  // The profile is in, and the question is still to answer: it covers the Home.
  home.rerender(account({ favoriteClubPrompted: false }))
  expect(await screen.findByRole('dialog', { name: 'Qual é o seu time do coração?' })).toBeTruthy()
  await settle()
  expect(accountClaims()).toEqual([])
  expect(screen.queryByRole('dialog', { name: PIX_RENEWAL_NOTICE.text.pt.title })).toBeNull()

  // Answered (or skipped): the Home is free, and only now the notice is claimed and opens.
  home.rerender(account({ favoriteClubPrompted: true }))
  expect(await screen.findByRole('dialog', { name: PIX_RENEWAL_NOTICE.text.pt.title })).toBeTruthy()
  expect(screen.queryByRole('dialog', { name: 'Qual é o seu time do coração?' })).toBeNull()
  // The league notices are asked first (this account is on neither list), then the apology.
  const day = { keepNoFor: ACCOUNT_NOTICE_NO_TTL_MS }
  expect(accountClaims()).toEqual([
    [LEAGUE_PATRON_OWNER_NOTICE.key, USER, 'claim_account_notice', day],
    [LEAGUE_PATRON_MEMBER_NOTICE.key, USER, 'claim_account_notice', day],
    [PIX_RENEWAL_NOTICE.key, USER, 'claim_account_notice', day],
  ])
})

const OWNER_TITLE = LEAGUE_PATRON_OWNER_NOTICE.text.pt.title
const freeOwner = () => account({ paid: false, patron: false, provider: null, subscriptionActive: false })

it('leads a league owner from the notice to the plans page by the patron_league_notice surface', async () => {
  harness.listed = [LEAGUE_PATRON_OWNER_NOTICE.key, PIX_RENEWAL_NOTICE.key]
  await renderHome(freeOwner())
  const dialog = await screen.findByRole('dialog', { name: OWNER_TITLE })
  expect(dialog.querySelector('#account-notice-body')?.textContent).toBe(LEAGUE_PATRON_OWNER_NOTICE.text.pt.body)
  // One notice at a time: nothing else was claimed behind it.
  await settle()
  expect(accountClaims().map((call) => call[0])).toEqual([LEAGUE_PATRON_OWNER_NOTICE.key])

  fireEvent.click(screen.getByRole('button', { name: 'Ver o Patrono →' }))

  await waitFor(() => expect(location.pathname).toBe('/benefits'))
  expect(screen.queryByRole('dialog', { name: OWNER_TITLE })).toBeNull()
  expect(harness.track.mock.calls.filter(([name]) => name === 'membership_cta_clicked')).toEqual([
    ['membership_cta_clicked', { surface: 'patron_league_notice', action: 'see_patron' }],
  ])
  // The plans page itself, opened by that surface: not the in-place member offer of a free account.
  await waitFor(() => expect(harness.track.mock.calls.filter(([name]) => name === 'membership_offer_viewed').at(-1)?.[1])
    .toMatchObject({ surface: 'patron_league_notice', member: false, patron: false }), { timeout: 4000 })
  expect(document.querySelector('.member-offer')).toBeNull()
  // Away from the Home nothing is claimed: the apology is not marked as shown behind the plans page.
  await settle()
  expect(accountClaims().map((call) => call[0])).toEqual([LEAGUE_PATRON_OWNER_NOTICE.key])
})

it('shows a league owner who is a Patrono the notice without the button', async () => {
  harness.listed = [LEAGUE_PATRON_OWNER_NOTICE.key]
  await renderHome(account({ paid: true, patron: true }))
  const dialog = await screen.findByRole('dialog', { name: OWNER_TITLE })
  expect([...dialog.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['×', 'Fechar'])
  fireEvent.click(screen.getByRole('button', { name: 'Fechar' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: OWNER_TITLE })).toBeNull())
  expect(location.pathname).toBe('/')
  expect(harness.track.mock.calls.filter(([name]) => name === 'membership_cta_clicked')).toEqual([])
})
