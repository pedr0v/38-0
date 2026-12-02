// @vitest-environment jsdom
//
// `checkout_returned` reads `?paid` from the URL the provider sent the buyer back to, and the app
// drops that parameter once the account is restored (the billing-return effect of App.tsx). The
// event names the provider link only because src/main.tsx installs analytics in its module body,
// before React renders. This test boots the real entry module with the real App on `/?paid=1`: if
// the install ever moves behind the first render, every return through the success link would be
// counted as a plain `back`.
import './dom-setup'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { Root } from 'react-dom/client'
import type { AuthValue } from '../src/authContext'

const boot = vi.hoisted(() => ({
  capture: vi.fn(),
  roots: [] as Root[],
}))

vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom/client')>()
  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      const root = actual.createRoot(...args)
      boot.roots.push(root)
      return root
    },
  }
})

vi.mock('../src/posthog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/posthog')>()),
  capturePosthog: boot.capture,
}))

// The account the session restores after the provider's redirect.
vi.mock('../src/auth', async () => {
  const { createElement } = await import('react')
  const { AuthCtx } = await import('../src/authContext')
  const account: AuthValue = {
    ready: true,
    paidResolved: true,
    membershipReady: true,
    session: null,
    userId: 'user-checkout-return',
    email: 'craque@test.local',
    isRegistered: true,
    paid: true,
    renewsAt: null,
    paidUntil: null,
    patron: false,
    patronUntil: null,
    lifetimeMember: false,
    lifetimePatron: false,
    provider: 'asaas',
    subscriptionActive: true,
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
    refreshProfile: async () => true,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: false }),
  }
  return {
    AuthProvider: ({ children }: { children: ReactNode }) => createElement(AuthCtx.Provider, { value: account }, children),
  }
})

// No request leaves: the entry module asks the country, and the account card reads two RPCs.
vi.mock('../src/billingRegion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billingRegion')>()),
  initializeBillingRegion: async () => {},
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: vi.fn(async () => ({ profile: null, division: null, titles: null, passport: null })),
  forgetAccountPlayerSnapshots: vi.fn(),
}))
// Same stubs as tests/paper-insert-navigation.test.tsx: this test never opens the ads, the squads,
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

type ActEnvironment = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
let actEnvironment: boolean | undefined
let rootElement: HTMLElement

function returns() {
  return boot.capture.mock.calls.filter(([name]) => name === 'checkout_returned').map(([, properties]) => properties)
}

beforeEach(() => {
  boot.capture.mockReset()
  boot.roots.length = 0
  sessionStorage.clear()
  localStorage.clear()
  rootElement = document.createElement('div')
  rootElement.id = 'root'
  document.body.append(rootElement)
  // The entry module renders with its own root, as in a browser: no `act` around it.
  actEnvironment = (globalThis as ActEnvironment).IS_REACT_ACT_ENVIRONMENT
  ;(globalThis as ActEnvironment).IS_REACT_ACT_ENVIRONMENT = false
})

afterEach(async () => {
  for (const root of boot.roots) root.unmount()
  rootElement.remove()
  ;(globalThis as ActEnvironment).IS_REACT_ACT_ENVIRONMENT = actEnvironment
  vi.restoreAllMocks()
  history.replaceState(null, '', '/')
  // The real App asks for lazy chunks in its first render (the Home, the account panel, the plan
  // page). An import still in flight when this file ends makes vitest exit 1 with every test green
  // (EnvironmentTeardownError). The test waits for them itself; this wait covers a test that failed
  // before getting there. It comes after the unmount, when nothing can ask for another chunk, and
  // before the reset, which hides the imports in flight from it.
  await vi.dynamicImportSettled()
  vi.resetModules()
})

it('names the success link of a buyer the provider sent back, before the app drops ?paid', async () => {
  // The tab leaves for the Asaas page...
  const before = await import('../src/analytics')
  before.rememberPendingMembershipPurchase({ provider: 'asaas', cycle: 'annual', method: 'card' })
  expect(sessionStorage.getItem('38-0:checkout-away')).not.toBeNull()

  // ...and the provider sends it back: a new load of the site on the success link.
  vi.resetModules()
  history.replaceState(null, '', '/?paid=1')
  const replaceState = history.replaceState.bind(history)
  let sentWhenParamDropped: unknown[] | null = null
  vi.spyOn(history, 'replaceState').mockImplementation((...args: Parameters<History['replaceState']>) => {
    const had = new URLSearchParams(location.search).has('paid')
    replaceState(...args)
    if (had && !new URLSearchParams(location.search).has('paid')) {
      sentWhenParamDropped = returns().map((properties) => properties.return_via)
    }
  })

  await import('../src/main')

  // The mounted app ran its billing-return effect: `?paid` is gone from the URL.
  await vi.waitFor(() => expect(new URLSearchParams(location.search).has('paid')).toBe(false), { timeout: 15_000 })
  expect(rootElement.childElementCount).toBeGreaterThan(0)

  await vi.waitFor(() => expect(returns()).toHaveLength(1), { timeout: 5_000 })
  expect(returns()[0]).toMatchObject({ provider: 'asaas', cycle: 'annual', method: 'card', return_via: 'success_url' })
  // The event was out by the time the parameter left the URL.
  expect(sentWhenParamDropped).toEqual(['success_url'])

  // The boot ends on the screen: the lazy chunks the first render asked for are in, and the Home
  // is up with the account panel a return opens. Everything above is true at the first commit.
  // `.home-dashboard-screen` is the Home itself: the placeholder shown while its chunk loads is a
  // `.home-screen` too, so that class alone would not tell the two apart.
  await vi.dynamicImportSettled()
  await vi.waitFor(() => {
    expect(document.querySelector('.home-dashboard-screen')).not.toBeNull()
    expect(document.querySelector('.account-drawer')).not.toBeNull()
  }, { timeout: 15_000 })
})
