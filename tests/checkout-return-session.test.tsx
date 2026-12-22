// @vitest-environment jsdom
//
// The way back from a hosted checkout (`/?paid=1`) in the real App, with the real billing code: the
// recovery belongs to the account that bought. Only the account and the network are fake.
import './dom-setup'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import App from '../src/App'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { startCheckout } from '../src/billing'

const server = vi.hoisted(() => ({ stored: { id: 'buyer-a', token: 'token-a' }, invoke: vi.fn() }))

vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: server.stored.id }, access_token: server.stored.token } } }) },
    functions: { invoke: server.invoke },
    rpc: async () => ({ data: null, error: { message: 'not in this test' } }),
  }),
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
vi.mock('../src/components/PaperInsert', () => ({ PaperInsert: () => null }))
vi.mock('../src/data/squads', () => ({
  loadPool: async () => [], loadChampionsPool: async () => [], getPool: () => [], getChampionsPool: () => [],
}))
// A second render finds Home's chunk loaded, and Home rewrites the URL before App reads the return.
vi.mock('../src/screens/Home', () => ({ Home: () => null }))
vi.mock('../src/screens/Season', () => ({ Season: () => null }))
vi.mock('../src/screens/Multiplayer', () => ({ Multiplayer: () => null }))

const PENDING_PROVIDER = '38-0:pending-checkout-provider'
const PENDING_PURCHASE = '38-0:membership-purchase-pending'
const A = { id: 'buyer-a', token: 'token-a' }
const B = { id: 'player-b', token: 'token-b' }
// A recovery answered less than 2.5 s ago is not asked again for the same account.
const C = { id: 'player-c', token: 'token-c' }
const sent: string[] = []

function account(userId: string, refreshProfile: () => Promise<boolean>): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId, email: 'buyer@test.local',
    isRegistered: true, paid: true, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: 'asaas', subscriptionActive: true, subscriptionCanceled: false,
    discordId: null, displayName: 'Jogador', displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true,
    cloudEnabled: true, wakeAuth: () => {}, refreshProfile, isSessionCurrent: () => true,
  } as AuthValue
}

/** A buys by card in this tab; the provider sends the tab back with `onScreen` signed in. */
async function comeBack(onScreen: string, stored: typeof A) {
  await expect(startCheckout('card')).resolves.toMatchObject({ ok: true })
  expect(sessionStorage.getItem(PENDING_PROVIDER)).toBe('asaas')
  expect(localStorage.getItem(PENDING_PURCHASE)).not.toBeNull()
  server.stored = stored
  history.replaceState(null, '', '/?paid=1')
  const refreshProfile = vi.fn(async () => true)
  render(<AuthCtx.Provider value={account(onScreen, refreshProfile)}><App /></AuthCtx.Provider>)
  await waitFor(() => expect(refreshProfile).toHaveBeenCalled(), { timeout: 15_000 })
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
  return refreshProfile
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.stubEnv('VITE_ASAAS_ENABLED', '1')
  sent.length = 0
  server.stored = A
  // supabase-js sends the stored session's token when the call names none.
  server.invoke.mockReset().mockImplementation(async (name: string, options?: { headers?: { Authorization: string } }) => {
    if (name === 'asaas-checkout') return { data: { url: `${location.origin}/#hosted-checkout` }, error: null }
    if (name !== 'asaas-reconcile') return { data: null, error: null }
    sent.push(options?.headers?.Authorization.replace('Bearer ', '') ?? server.stored.token)
    return { data: { ok: true, paid: true }, error: null }
  })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  history.replaceState(null, '', '/')
  await vi.dynamicImportSettled()
})

it('recovers the checkout with the session of the account that bought', async () => {
  await comeBack(A.id, A)
  expect(sent).toEqual(['token-a'])
  expect(sessionStorage.getItem(PENDING_PROVIDER)).toBeNull()
  expect(localStorage.getItem(PENDING_PURCHASE)).toBeNull()
})

it('does not ask with another stored session, and still reads the access of the account on screen', async () => {
  expect(await comeBack(A.id, B)).toHaveBeenCalled()
  expect(sent).toEqual([])
  expect(localStorage.getItem(PENDING_PURCHASE)).toBeNull()
})

it('leaves the checkout of the buyer alone when another member is on screen', async () => {
  await comeBack(C.id, C)
  expect(sent).toEqual([])
  expect(sessionStorage.getItem(PENDING_PROVIDER)).toBe('asaas')
  expect(localStorage.getItem(PENDING_PURCHASE)).not.toBeNull()
})
