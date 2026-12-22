// @vitest-environment jsdom
//
// A purchase and a restore in the store app, from the button to the store: both belong to the session
// on screen. The store, the accounts and the network are fake.
import './dom-setup'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { AuthCtx, type AuthValue } from '../src/authContext'
import { AccountModal } from '../src/components/AccountModal'
import { setLang } from '../src/i18n'
import { setNativeStoreUserId } from '../src/nativeBilling'
import { nativeRuntimeOf } from './native-runtime'

const fake = vi.hoisted(() => {
  const callbacks = { approved: vi.fn(), verified: vi.fn() }
  const order = vi.fn(async (): Promise<unknown> => undefined)
  return {
    stored: { id: 'buyer-a', token: 'token-a' },
    invoke: vi.fn(),
    callbacks,
    order,
    store: {
      get: vi.fn(() => ({ owned: false, pricing: { price: 'R$ 9,90' }, getOffer: () => ({ order, canPurchase: true }) })),
      initialize: vi.fn(async (): Promise<unknown[]> => []),
      register: vi.fn(),
      restorePurchases: vi.fn(async () => undefined),
      update: vi.fn(async () => undefined),
      when: () => callbacks,
    },
  }
})

vi.mock('capacitor-plugin-cdv-purchase', () => ({
  Platform: { APPLE_APPSTORE: 'ios-appstore', GOOGLE_PLAY: 'android-playstore' },
  ProductType: { PAID_SUBSCRIPTION: 'paid subscription' },
  store: fake.store,
}))
vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: true,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: fake.stored.id }, access_token: fake.stored.token } } }) },
    functions: { invoke: fake.invoke },
    rpc: async () => ({ data: null, error: { message: 'not in this test' } }),
  }),
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, series: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))

const CHANGED = 'Sua conta mudou em outra aba. Confira a conta na tela e tente de novo.'
const A = { id: 'buyer-a', token: 'token-a' }
const B = { id: 'player-b', token: 'token-b' }
// supabase-js sends the stored session's token when the call names none.
const synced: string[] = []
const drained = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

function account(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, membershipReady: true, session: null, userId: A.id, email: 'buyer@test.local',
    isRegistered: true, paid: false, renewsAt: null, paidUntil: null, patron: false, patronUntil: null,
    lifetimeMember: false, lifetimePatron: false, provider: null, subscriptionActive: false, subscriptionCanceled: false,
    discordId: null, displayName: 'Jogador', displayNameChangedAt: null, favoriteClub: 'flamengo', favoriteClubPrompted: true,
    cloudEnabled: true, wakeAuth: () => {}, refreshProfile: async () => false, isSessionCurrent: () => true, ...overrides,
  } as AuthValue
}
const purchase = { initialCheckoutIntent: { method: 'card', cycle: 'monthly' } } as const
const drawer = (auth: AuthValue, props: Partial<Parameters<typeof AccountModal>[0]> = {}) => (
  <AuthCtx.Provider value={auth}><AccountModal open onClose={() => {}} {...props} /></AuthCtx.Provider>
)
const button = (name: string) => screen.findByRole<HTMLButtonElement>('button', { name })

let restoreRuntime: () => void
beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  synced.length = 0
  fake.stored = A
  restoreRuntime = nativeRuntimeOf({ store: 'apple' })
  fake.callbacks.approved.mockReturnValue(fake.callbacks)
  fake.callbacks.verified.mockReturnValue(fake.callbacks)
  fake.invoke.mockImplementation(async (name: string, options?: { headers?: { Authorization: string } }) => {
    if (name === 'native-store-sync') synced.push(options?.headers?.Authorization.replace('Bearer ', '') ?? fake.stored.token)
    return { data: {}, error: null }
  })
})
afterEach(() => restoreRuntime())

it('buys and restores with the session on screen', async () => {
  render(drawer(account({ refreshProfile: async () => true }), purchase))
  expect(await screen.findByText('Assinatura ativada — sua membresia já está valendo.')).toBeTruthy()
  expect(fake.order).toHaveBeenCalledOnce()
  fireEvent.click(await button('Restaurar compras'))
  expect(await screen.findByText('Compra restaurada — sua assinatura de membro está ativa.')).toBeTruthy()
  expect(new Set(synced)).toEqual(new Set(['token-a']))
})

it('places no order while another account is the stored session', async () => {
  fake.stored = B
  render(drawer(account(), purchase))
  expect(await screen.findByText(CHANGED)).toBeTruthy()
  expect(fake.order).not.toHaveBeenCalled()
  expect(synced).toEqual([])
})

it('links a restored purchase to no other stored account, and to the buyer on the next try', async () => {
  let paid = false
  render(drawer(account({ refreshProfile: async () => paid })))
  fake.stored = B
  fireEvent.click(await button('Restaurar compras'))
  expect(await screen.findByText(CHANGED)).toBeTruthy()
  expect(synced).toEqual([])

  fake.stored = A
  paid = true
  fireEvent.click(await button('Restaurar compras'))
  expect(await screen.findByText('Compra restaurada — sua assinatura de membro está ativa.')).toBeTruthy()
  expect(synced).toEqual(['token-a'])
})

it.each([
  ['a purchase', purchase, fake.order],
  ['a restore', {}, fake.store.restorePurchases],
] as const)('%s of A that ends with B on screen neither shows up for B nor syncs again', async (_name, props, storeCall) => {
  const ended = Promise.withResolvers<undefined>()
  storeCall.mockReturnValueOnce(ended.promise as never)
  let current = true
  const refreshA = vi.fn(async () => true)
  const view = render(drawer(account({ isSessionCurrent: () => current, refreshProfile: refreshA }), props))
  if (props !== purchase) fireEvent.click(await button('Restaurar compras'))
  await waitFor(() => expect(storeCall).toHaveBeenCalledOnce())
  synced.length = 0

  current = false
  fake.stored = B
  setNativeStoreUserId(B.id)
  view.rerender(drawer(account({ userId: B.id }), props))
  expect((await button('Sair')).disabled).toBe(false)
  expect((await button('Restaurar compras')).disabled).toBe(false)
  await act(async () => { ended.resolve(undefined) })
  await drained()
  expect(synced).toEqual([])
  expect(refreshA).not.toHaveBeenCalled()
  expect(document.body.textContent).not.toMatch(/Assinatura ativada|Compra enviada|Compra restaurada|Nenhuma assinatura|Não consegui|mudou em outra aba/)
})

it('leaves the store to B when a restore of A ends with B on screen', async () => {
  const ended = Promise.withResolvers<undefined>()
  fake.store.restorePurchases.mockReturnValueOnce(ended.promise)
  let current = true
  const view = render(drawer(account({ isSessionCurrent: () => current })))
  fireEvent.click(await button('Restaurar compras'))
  await waitFor(() => expect(fake.store.restorePurchases).toHaveBeenCalledOnce())
  // The account the store puts on an order.
  const { applicationUsername } = fake.store as unknown as { applicationUsername: () => string | undefined }
  expect(applicationUsername()).toBe(A.id)

  current = false
  fake.stored = B
  setNativeStoreUserId(B.id)
  view.rerender(drawer(account({ userId: B.id })))
  await act(async () => { ended.resolve(undefined) })
  await drained()
  expect(applicationUsername()).toBe(B.id)
  expect(fake.store.update).not.toHaveBeenCalled()
})
