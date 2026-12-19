// @vitest-environment jsdom
//
// A refused deletion that also takes the account off this device, on the real App: the login
// client drops a session that ended, or adopts the one another tab stored, before
// auth.deleteAccount answers. The App then mounts the whole Perfil tab again for the next owner of
// the storage, so a line held by the tab is never read. The account drawer is not mounted again.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { SEASON_7_EVE } from './season7'

vi.mock('../src/lib/supabase', () => ({ cloudEnabled: true, getSupabase: vi.fn(async () => null) }))

const SESSION_ENDED = 'Sua sessão terminou. Nada foi apagado. Entre de novo para apagar a conta.'
const ACCOUNT_CHANGED = 'Você entrou em outra conta. Nada foi apagado.'
const QUESTION = 'Apagar sua conta e sala de troféus do 38-0?'

function authOf(userId: string | null, deleteAccount: AuthValue['deleteAccount']): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId, email: userId && `${userId}@test.invalid`,
    isRegistered: userId !== null, paid: false, patron: false, lifetimeMember: false, lifetimePatron: false, renewsAt: null, provider: null,
    subscriptionActive: false, discordId: null, displayName: userId, displayNameChangedAt: null,
    favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount,
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
    setFavoriteClub: async () => ({ ok: true }),
  } as AuthValue
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'pt')
  localStorage.setItem('38-0:flags:override:v1', JSON.stringify({ mobile_web_shell: true }))
  setLang('pt')
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: query === '(max-width: 640px)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
})

afterEach(async () => {
  // The order of tests/app-shell.test.tsx: unmount, wait for the lazy chunks, then the reset.
  cleanup()
  await vi.dynamicImportSettled()
  history.replaceState(null, '', '/')
  document.documentElement.className = ''
  vi.restoreAllMocks()
  vi.resetModules()
})

/** The Perfil tab of `user-a`. A deletion answers `code` after the session became `next`'s. */
async function openPerfil(code: string, next: string | null) {
  history.replaceState(null, '', '/multi/profile')
  const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }, { setPassNowForTests }, { setActiveStorageUser }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/remoteFlags'),
    import('../src/multiplayerPassLive'),
    import('../src/storageScope'),
  ])
  setPassNowForTests(Date.parse(SEASON_7_EVE))
  await refreshRemoteFlags()
  setActiveStorageUser('user-a')
  function Session() {
    const [userId, setUserId] = useState<string | null>('user-a')
    return (
      <AuthCtx.Provider value={authOf(userId, async () => {
        setActiveStorageUser(next)
        setUserId(next)
        // The answer lands after the App drew the change.
        await new Promise((done) => setTimeout(done, 20))
        return { ok: false, error: code }
      })}>
        <App />
      </AuthCtx.Provider>
    )
  }
  render(<Session />)
  await screen.findByRole('heading', { level: 1, name: 'Perfil' })
}

const sayYes = async () => fireEvent.click(within(await screen.findByRole('dialog', { name: QUESTION })).getByRole('button', { name: 'Apagar conta' }))

const REFUSALS = [
  ['session-ended', null, SESSION_ENDED],
  ['account-changed', 'user-b', ACCOUNT_CHANGED],
] as const

describe('a refused deletion whose account left this device', () => {
  it.each(REFUSALS)('the Perfil tab tells %s after the App mounted it again', async (code, next, text) => {
    await openPerfil(code, next)
    fireEvent.click(await screen.findByRole('button', { name: 'Apagar conta' }))
    await sayYes()
    await waitFor(() => expect(document.body.textContent?.includes(text)).toBe(true))
    const notice = await screen.findByRole('dialog', { name: text })
    if (next === null) expect(document.querySelector('.perfil-signin')).not.toBeNull()
    expect(document.body.textContent).not.toContain(code)
    // It stays until the player closes it, and leaves the tab as it is.
    fireEvent.click(within(notice).getByRole('button'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole('heading', { level: 1, name: 'Perfil' })).toBeTruthy()
  })

  it.each(REFUSALS)('the account drawer tells %s in its own line', async (code, next, text) => {
    await openPerfil(code, next)
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir conta' }))
    const drawer = await screen.findByRole('dialog')
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Apagar conta' }))
    await sayYes()
    await act(async () => { await new Promise((done) => setTimeout(done, 60)) })
    expect(screen.getAllByRole('status').map((line) => line.textContent)).toContain(text)
    expect(document.body.textContent).not.toContain(code)
  })
})
