// @vitest-environment jsdom
import './dom-setup'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { MultiplayerSession } from '../src/multiplayer'
import { Multiplayer } from '../src/screens/Multiplayer'

// The nick editor of the Multi lobby and the name filter: the form reads the nick as it was typed,
// before it cleans it, and answers "Escolha outro nome." with no request.

const multiplayerMocks = vi.hoisted(() => ({
  request: vi.fn(),
  sessions: new Map<string, MultiplayerSession>(),
}))

vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))

vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  clearMultiplayerSessions: vi.fn(() => multiplayerMocks.sessions.clear()),
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
  loadMultiplayerSessions: vi.fn(() => Array.from(multiplayerMocks.sessions.values())),
  loadMultiplayerSession: vi.fn((code: string) => multiplayerMocks.sessions.get(code.toUpperCase()) ?? null),
  multiplayerRequest: multiplayerMocks.request,
  removeMultiplayerSession: vi.fn((code: string) => multiplayerMocks.sessions.delete(code.toUpperCase())),
  saveMultiplayerSession: vi.fn((session: MultiplayerSession) => multiplayerMocks.sessions.set(session.roomCode.toUpperCase(), session)),
  connectMultiplayerRoom: vi.fn(),
  watchMultiplayerRoom: vi.fn(async () => () => {}),
}))

vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
  watchDmInvalidations: vi.fn(() => () => {}),
}))

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => null) }))

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true,
    session: null,
    userId: 'user-1',
    email: 'player@test.local',
    isRegistered: true,
    paid: true,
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

function renderLobby(auth: AuthValue) {
  return render(
    <AuthCtx.Provider value={auth}>
      <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
    </AuthCtx.Provider>,
  )
}

function openNickEditor(): HTMLInputElement {
  fireEvent.click(screen.getByRole('button', { name: 'trocar nick' }))
  return screen.getByLabelText('Seu nick') as HTMLInputElement
}

const checkButton = () => screen.queryByRole('button', { name: 'Verificar nick →' })

// The four spellings of the review. "p0rr" is what the lobby used to make of "p0rr@".
const REFUSED = ['p0rr@', 'p0rr', 'p.0.r.r.a', 'porr4']

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  multiplayerMocks.sessions.clear()
  multiplayerMocks.request.mockReset().mockImplementation(async (action: string) => {
    if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
    return { ok: false, error: 'test-stop' }
  })
})

afterEach(() => {
  cleanup()
  setLang('en')
})

describe('Multi lobby: the nick editor and the name filter', () => {
  it.each(REFUSED)('answers "Escolha outro nome." for %s as it was typed, keeps the text and sends nothing', (typed) => {
    const updateDisplayName = vi.fn(async () => ({ ok: true, nextDisplayNameChangeAt: null }))
    renderLobby(authValue({ updateDisplayName }))
    const input = openNickEditor()

    fireEvent.change(input, { target: { value: typed } })
    const status = screen.getByText('Escolha outro nome.')
    expect(status.className).toContain('is-refused')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.getAttribute('aria-describedby')).toBe(status.id)
    expect(checkButton()).toBeNull()

    // Leaving the field cleans a nick. A refused one stays as the player wrote it: cleaned,
    // "p0rr@" would read "p0rr" with no reason on the screen.
    fireEvent.blur(input)
    expect(input.value).toBe(typed)
    expect(screen.getByText('Escolha outro nome.')).toBeTruthy()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(updateDisplayName).not.toHaveBeenCalled()
    expect(input.value).toBe(typed)
  })

  it('cleans and sends a nick the filter lets pass, with the same symbols in it', async () => {
    const updateDisplayName = vi.fn(async () => ({ ok: true, nextDisplayNameChangeAt: null }))
    renderLobby(authValue({ updateDisplayName }))
    const input = openNickEditor()

    fireEvent.change(input, { target: { value: 'Cr@que do $ul' } })
    expect(screen.queryByText('Escolha outro nome.')).toBeNull()
    expect(input.getAttribute('aria-invalid')).toBeNull()
    fireEvent.blur(input)
    expect(input.value).toBe('Crque do ul')

    // Maric (Marić), Bost and Put are names and words: no clipped term.
    for (const name of ['Enver Marić', 'Bost FC', 'Put It In']) {
      fireEvent.change(input, { target: { value: name } })
      expect(screen.queryByText('Escolha outro nome.'), name).toBeNull()
      expect(checkButton(), name).toBeTruthy()
    }
    fireEvent.click(checkButton()!)
    await waitFor(() => expect(updateDisplayName).toHaveBeenCalledWith('Put It In'))
  })

  it('says the same when only the server refuses the nick (a newer word list)', async () => {
    const updateDisplayName = vi.fn(async () => ({ ok: false, error: 'name-not-allowed' }))
    renderLobby(authValue({ updateDisplayName }))
    const input = openNickEditor()

    fireEvent.change(input, { target: { value: 'Craque 10' } })
    fireEvent.click(checkButton()!)
    await screen.findByText('Escolha outro nome.')
    expect(updateDisplayName).toHaveBeenCalledWith('Craque 10')
  })

  it('does not judge the nick the account already has', () => {
    renderLobby(authValue({ displayName: 'Porra Louca' }))
    const input = openNickEditor()
    expect(input.value).toBe('Porra Louca')
    expect(screen.getByText('Nick livre ✓')).toBeTruthy()
    expect(screen.queryByText('Escolha outro nome.')).toBeNull()
  })

  it('never sends a refused nick with a room request, as the first nick of an account that has none', async () => {
    renderLobby(authValue({ displayName: null }))
    const input = screen.getByLabelText('Seu nick') as HTMLInputElement
    const join = async () => {
      multiplayerMocks.request.mockClear()
      fireEvent.change(screen.getByLabelText(/Código da sala/i), { target: { value: 'ABC123' } })
      fireEvent.click(screen.getByRole('button', { name: /Entrar na sala/i }))
      await waitFor(() => expect(multiplayerMocks.request.mock.calls.some(([action]) => action === 'join_room')).toBe(true))
      const call = multiplayerMocks.request.mock.calls.find(([action]) => action === 'join_room')!
      return (call[1] as { displayName?: string }).displayName
    }

    for (const typed of REFUSED) {
      fireEvent.change(input, { target: { value: typed } })
      expect(screen.getByText('Escolha outro nome.'), typed).toBeTruthy()
      expect(await join(), typed).toBeUndefined()
    }
    fireEvent.change(input, { target: { value: 'Craque Novo' } })
    expect(await join()).toBe('Craque Novo')
  })
})
