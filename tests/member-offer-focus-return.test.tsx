// @vitest-environment jsdom
//
// Where the focus goes once the in-place offer and the purchase drawer it opened are closed. jsdom
// does not focus a button on a click, as Safari: the sheets had no opener to give the focus back to,
// and it stayed on the page. A visitor who signs in on the way redraws the Home under the drawer, so
// the button that opened the offer is a new node by then. Both get the focus back on that button.
import './dom-setup'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'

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
  fetchMembershipPromoStatus: async () => [],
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
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/data/squads', () => ({
  loadPool: async () => [],
  loadChampionsPool: async () => [],
  getPool: () => [],
  getChampionsPool: () => [],
}))
vi.mock('../src/screens/Season', () => ({ Season: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: 'user-offer-focus',
    email: 'craque@test.local', isRegistered: true, paid: false, renewsAt: null, paidUntil: null, patron: false,
    patronUntil: null, lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false,
    subscriptionCanceled: false, discordId: null, displayName: 'Craque', displayNameChangedAt: null, favoriteClub: null,
    favoriteClubPrompted: true, cloudEnabled: true, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }), setFavoriteClub: async () => ({ ok: false }),
    ...overrides,
  }
}

const SIGNED_OUT = { userId: null, email: null, isRegistered: false, displayName: null }

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
})

afterEach(() => {
  history.replaceState(null, '', '/')
})

async function renderHome(auth: AuthValue) {
  const [{ default: App }, { AuthCtx }] = await Promise.all([import('../src/App'), import('../src/authContext')])
  const tree = (value: AuthValue) => <AuthCtx.Provider value={value}><App /></AuthCtx.Provider>
  const view = render(tree(auth))
  return { change: (value: AuthValue) => view.rerender(tree(value)) }
}

const chip = () => waitFor(() => {
  const node = document.querySelector<HTMLElement>('[data-multiplayer-chip="private"]')
  expect(node).not.toBeNull()
  return node!
})

/** A mouse click on the lock of the private room, the offer in place, and its main button. */
async function buyFromOffer() {
  const opener = await chip()
  fireEvent.click(opener)
  expect(document.activeElement).not.toBe(opener)
  const offer = await screen.findByRole('dialog', { name: /Sala privada/ })
  fireEvent.click(within(offer).getByRole('button', { name: /^★ Assinar/ }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /Sala privada/ })).toBeNull())
  return opener
}

const closeDrawer = async () => {
  const drawer = await screen.findByRole('dialog', {}, { timeout: 4000 })
  await act(async () => { fireEvent.keyDown(drawer, { key: 'Escape' }) })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

it('gives the focus back to the button of the offer after a click, once the purchase drawer closes', async () => {
  await renderHome(account())
  const opener = await buyFromOffer()
  await closeDrawer()
  expect(document.activeElement).toBe(opener)
})

it('closing the offer itself after a click gives the focus back to its button too', async () => {
  await renderHome(account())
  const opener = await chip()
  fireEvent.click(opener)
  const offer = await screen.findByRole('dialog', { name: /Sala privada/ })
  await act(async () => { fireEvent.keyDown(offer, { key: 'Escape' }) })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(opener)
})

it('finds the button again on the Home a sign-in redrew', async () => {
  const { change } = await renderHome(account(SIGNED_OUT))
  const opener = await buyFromOffer()
  // The visitor signs in in the drawer: the Home is drawn again for the account.
  await act(async () => change(account()))
  await waitFor(() => expect(opener.isConnected).toBe(false))
  await closeDrawer()
  const again = await chip()
  expect(again).not.toBe(opener)
  expect(document.activeElement).toBe(again)
})

it('a click on a member-only competition gives the focus back to its card, not to the section around it', async () => {
  await renderHome(account())
  const card = await waitFor(() => {
    const node = document.querySelector<HTMLElement>('#campeonatos .h1a-solo-card.is-member-competition')
    expect(node).not.toBeNull()
    return node!
  })
  // Safari does not focus a button on a click: the focus lands on the section the card sits in.
  const section = card.closest<HTMLElement>('#campeonatos')!
  section.focus()
  fireEvent.click(card)
  const offer = await screen.findByRole('dialog')
  await act(async () => { fireEvent.keyDown(offer, { key: 'Escape' }) })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(document.activeElement).toBe(card)
})
