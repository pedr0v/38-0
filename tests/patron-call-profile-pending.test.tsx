// @vitest-environment jsdom
//
// The room card of a Patrono under the real account provider, in the window a reload opens: the
// saved session is back and the profile read, which carries the tier, has not answered yet (a slow
// network keeps it open for seconds). In that window every account reads as a free one, so the call
// for the Patrono tier must wait for the profile, or a Patrono sees "See how to get it" until the
// read lands.
import './dom-setup'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({ getSupabase: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: mocks.getSupabase }))
vi.mock('../src/cloud', () => ({ syncTrophyRoom: vi.fn(async () => ({ ok: true })), pushTrophyRoom: vi.fn(async () => {}) }))
vi.mock('../src/native', () => ({
  isNativeApp: () => false,
  isNativeExperience: () => false,
  nativeStoreProvider: () => null,
  NATIVE_APP_BUILD: false,
  NATIVE_AUTH_REDIRECT: 'zero38://auth/callback',
}))
vi.mock('../src/nativeBilling', () => ({
  NATIVE_PURCHASE_SYNCED: 'native-purchase-synced',
  nativeBillingConfigured: () => false,
  nativePatronBillingConfigured: () => false,
  setNativeStoreUserId: vi.fn(),
  syncNativePurchases: vi.fn(async () => {}),
}))
// The website with the PIX rails: the plans page has a Patrono section.
vi.mock('../src/billing', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/billing')>(),
  billingConfigured: () => true,
  wooviPixAvailable: () => true,
}))
vi.mock('../src/friends', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/friends')>(),
  fetchPublicProfile: vi.fn(async () => ({ ok: false, error: 'network' })),
}))
vi.mock('../src/chatModerationAccess', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/chatModerationAccess')>(),
  loadChatModerationAccess: vi.fn(async () => null),
}))

import { AuthProvider } from '../src/auth'
import { useAuth } from '../src/authContext'
import { PlayerActionsSheet } from '../src/components/PlayerActionsSheet'
import { setLang } from '../src/i18n'
import type { MultiplayerPlayer } from '../src/multiplayer'

const LINE = '💠 Lia é Patrono: escudo, estádio, entrada na sala e molduras animadas.'
const CALL = 'Ver como ter'

const lia = {
  id: 'p2', room_id: 'room-1', user_key: null, slot_number: 2, display_name: 'Lia', is_host: false, is_cpu: false,
  is_paid: true, is_patron: true, connected: true, picks: [], formation: null, confirmed_at: null, live_ready_at: null,
  equipped_medal_key: null, equipped_frame_key: null, medals: [],
} as unknown as MultiplayerPlayer

/** The card of Lia, a Patrono, opened by the account the provider resolves. */
function Card() {
  const auth = useAuth()
  return (
    <>
      <span data-testid="account">{`${auth.ready}|${auth.userId ?? 'none'}|${auth.paidResolved}|${auth.patron}`}</span>
      <PlayerActionsSheet
        userId={auth.userId}
        session={null}
        roomCode="ABC123"
        target={lia}
        header={<strong>Lia</strong>}
        canAdmin={false}
        viewerPlayerId="p1"
        onPatronOffer={() => {}}
        onClose={() => {}}
        onSnapshot={() => {}}
        onMuteChange={() => {}}
      />
    </>
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

type ProfileAnswer = { data: Record<string, unknown> | null; error: { code: string } | null }

/** A saved session whose profile read stays open until the test answers it. */
function savedSession(userId: string) {
  const profile = deferred<ProfileAnswer>()
  const maybeSingle = vi.fn(() => profile.promise)
  mocks.getSupabase.mockResolvedValue({
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { user: { id: userId, email: `${userId}@test.local` } } as Session } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
    from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle }) }) })),
  })
  return { answer: (row: ProfileAnswer) => act(async () => { profile.resolve(row) }), maybeSingle }
}

/** Every state of the card from the first render on: was the Patrono line or the call ever in the page? */
function watchCard() {
  const seen = { line: false, call: false }
  const read = () => {
    const text = document.body.textContent ?? ''
    if (text.includes(LINE)) seen.line = true
    if (text.includes(CALL)) seen.call = true
  }
  const observer = new MutationObserver(read)
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  return { seen, stop: () => { read(); observer.disconnect() } }
}

const account = () => screen.getByTestId('account').textContent
const YEAR_AHEAD = () => new Date(Date.now() + 365 * 86_400_000).toISOString()

beforeEach(() => {
  localStorage.clear()
  // A saved session: the provider boots the account on the first render, as on a reload.
  localStorage.setItem('sb-test-auth-token', '{}')
  vi.clearAllMocks()
  setLang('pt')
})

afterEach(() => {
  setLang('en')
})

it('never shows the call to a Patrono while the profile is still on its way', async () => {
  const profile = savedSession('patron-viewer')
  const card = watchCard()
  render(<AuthProvider><Card /></AuthProvider>)

  // The session is resolved and the profile read is open: the account reads as "not a Patrono".
  await waitFor(() => expect(profile.maybeSingle).toHaveBeenCalledOnce())
  await waitFor(() => expect(account()).toBe('true|patron-viewer|false|false'))
  // The card is on screen, without the line and without the button.
  expect(screen.getByRole('heading', { name: 'Medalhas' })).toBeTruthy()
  expect(screen.queryByText(LINE)).toBeNull()
  expect(screen.queryByRole('button', { name: CALL })).toBeNull()

  await profile.answer({ data: { paid: true, paid_until: YEAR_AHEAD(), patron_until: YEAR_AHEAD() }, error: null })
  expect(account()).toBe('true|patron-viewer|true|true')
  expect(screen.queryByText(LINE)).toBeNull()
  expect(screen.queryByRole('button', { name: CALL })).toBeNull()
  card.stop()
  // Not for an instant, in any state the card went through.
  expect(card.seen).toEqual({ line: false, call: false })
})

it.each([
  ['a free account', { paid: false }],
  ['a member', { paid: true, paid_until: YEAR_AHEAD() }],
])('shows the call to %s when the profile answers, not before', async (_who, row) => {
  const profile = savedSession('other-viewer')
  const card = watchCard()
  render(<AuthProvider><Card /></AuthProvider>)

  await waitFor(() => expect(account()).toBe('true|other-viewer|false|false'))
  expect(screen.queryByRole('button', { name: CALL })).toBeNull()
  expect(card.seen).toEqual({ line: false, call: false })

  await profile.answer({ data: row, error: null })
  expect(screen.getByText(LINE)).toBeTruthy()
  expect(screen.getByRole('button', { name: CALL })).toBeTruthy()
  card.stop()
  // The same watch that stays empty for a Patrono sees the line and the button here.
  expect(card.seen).toEqual({ line: true, call: true })
})

it('shows the call to a visitor without an account, who has no profile to wait for', async () => {
  localStorage.clear()
  mocks.getSupabase.mockResolvedValue(null)
  render(<AuthProvider><Card /></AuthProvider>)

  await waitFor(() => expect(account()).toBe('true|none|true|false'))
  expect(screen.getByText(LINE)).toBeTruthy()
  expect(screen.getByRole('button', { name: CALL })).toBeTruthy()
})
