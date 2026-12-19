// @vitest-environment jsdom
// The Multiplayer lobby tabs across routes: Salas and Arena live on /multi, Minhas ligas is /ligas,
// The legacy /medals route opens the unified profile. App preserves the last lobby tab.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'

// No Supabase client: every lobby request answers "cloud-disabled" and nothing leaves the test.
vi.mock('../src/lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/supabase')>()),
  getSupabase: vi.fn(async () => null),
}))

vi.mock('../src/multiplayerProfile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerProfile')>()),
  fetchMyMultiplayerPublicProfile: vi.fn(async () => ({ok:true, profile: {
    displayName:'Host',slug:null,bio:null,theme:'classic',isOwner:true,isMember:false,isPatron:false,
    equippedFrameKey:null,equippedMedalKey:null,medals:[],currentSeason:null,
  }})),
}))
vi.mock('../src/clubProfile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/clubProfile')>()),
  fetchClubProfile: vi.fn(async () => ({
    displayName:'Host',slug:null,bio:null,theme:'classic',isOwner:true,isMember:false,isPatron:false,
    equippedFrameKey:null,equippedMedalKey:null,medals:[],currentSeason:null,identity:{},earnedTitles:[],
  })),
}))

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: false,
    renewsAt: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: 'Host',
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    ...overrides,
  } as AuthValue
}

async function renderAppAt(path: string) {
  localStorage.clear()
  setLang('en')
  window.history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])
  return render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )
}

function selectedTab(): string | null {
  return screen.queryAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true')?.getAttribute('aria-label') ?? null
}

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('Multiplayer lobby tabs', () => {
  it('opens /ligas on the Minhas ligas tab and moves between the lobby routes', async () => {
    const view = await renderAppAt('/ligas')

    expect(await screen.findByRole('heading', { level: 1, name: 'Your leagues' })).toBeTruthy()
    expect(selectedTab()).toBe('My leagues · new')

    // Arena lives on /multi. The Multiplayer screen opens on that tab.
    fireEvent.click(screen.getByRole('tab', { name: 'Arena' }))
    await waitFor(() => expect(window.location.pathname).toBe('/multi'))
    await waitFor(() => expect(view.container.querySelector('.mpl-arena')).toBeTruthy())
    expect(selectedTab()).toBe('Arena')

    // Minhas ligas goes back to /ligas.
    fireEvent.click(screen.getByRole('tab', { name: 'My leagues · new' }))
    await waitFor(() => expect(window.location.pathname).toBe('/ligas'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Your leagues' })).toBeTruthy()

    // Browser Back returns to the tab the player left.
    act(() => { window.history.back() })
    await waitFor(() => expect(window.location.pathname).toBe('/multi'))
    await waitFor(() => expect(view.container.querySelector('.mpl-arena')).toBeTruthy())
    expect(selectedTab()).toBe('Arena')

    fireEvent.click(screen.getByRole('tab', { name: 'Rooms' }))
    expect(selectedTab()).toBe('Rooms')
    expect(view.container.querySelector('.mpl-create')).toBeTruthy()
    expect(window.location.pathname).toBe('/multi')
  })

  it('opens /multi on the rooms tab and sends the leagues card to /ligas', async () => {
    const view = await renderAppAt('/multi')

    await waitFor(() => expect(view.container.querySelector('.mpl-create')).toBeTruthy())
    expect(selectedTab()).toBe('Rooms')

    fireEvent.click(screen.getByRole('button', { name: /See my leagues/i }))
    await waitFor(() => expect(window.location.pathname).toBe('/ligas'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Your leagues' })).toBeTruthy()
    expect(selectedTab()).toBe('My leagues · new')
  })

  it('opens the player page from Meu perfil on both tab hosts', async () => {
    await renderAppAt('/multi')

    fireEvent.click(await screen.findByRole('tab', { name: 'My profile' }))
    await waitFor(() => expect(window.location.pathname).toBe('/medals'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Customize' })).toBeTruthy()

    act(() => { window.history.back() })
    await waitFor(() => expect(window.location.pathname).toBe('/multi'))
    fireEvent.click(await screen.findByRole('tab', { name: 'My leagues · new' }))
    await waitFor(() => expect(window.location.pathname).toBe('/ligas'))
    fireEvent.click(await screen.findByRole('tab', { name: 'My profile' }))
    await waitFor(() => expect(window.location.pathname).toBe('/medals'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Customize' })).toBeTruthy()
  })
})
