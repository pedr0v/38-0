// @vitest-environment jsdom
import './dom-setup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import { encodeChallenge, makeChallenge } from '../src/engine/challenge'
import { parseChallengeLinkPayload } from '../src/shareMeta'

const shareHarness = vi.hoisted(() => ({ open: vi.fn() }))

vi.mock('../src/share', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/share')>()),
  openShortChallengeLink: shareHarness.open,
}))

function authValue(): AuthValue {
  return {
    ready: true,
    session: null,
    userId: null,
    email: null,
    isRegistered: false,
    paid: false,
    renewsAt: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    cloudEnabled: true,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }),
    verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }),
    signInWithApple: async () => ({ ok: false }),
    signOut: async () => {},
    deleteAccount: async () => ({ ok: false }),
    refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
  } as unknown as AuthValue
}

// App reads the URL at module load, so each test sets the URL first and imports a fresh App.
async function renderApp(path: string) {
  localStorage.setItem('38-0:lang', 'en')
  window.history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
  ])
  render(
    <AuthCtx.Provider value={authValue()}>
      <App />
    </AuthCtx.Provider>,
  )
}

afterEach(() => {
  cleanup()
  shareHarness.open.mockReset()
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.resetModules()
})

describe('short links in the app', () => {
  it('opens /d/<id> on the challenge screen with the same challenge as the long link', async () => {
    const token = encodeChallenge(makeChallenge({
      league: 'selecoes', mode: 'worldcup', seed: 4242, team: 'Brazil 1970',
      pts: 16, w: 5, d: 1, l: 1, gd: 9, pos: 0,
    }))
    const link = parseChallengeLinkPayload({ token, outcome: 'out', stage: 'round16' })!
    let resolveLink: (value: unknown) => void = () => {}
    shareHarness.open.mockReturnValue(new Promise((resolve) => { resolveLink = resolve }))

    await renderApp('/d/BCD1234')

    expect(await screen.findByRole('heading', { name: 'Loading the challenge…' })).toBeTruthy()
    expect(shareHarness.open).toHaveBeenCalledWith('bcd1234', true)

    resolveLink({ id: 'bcd1234', link, authorKey: '0123456789abcdef' })

    expect(await screen.findByRole('heading', { name: 'Beat this run?' })).toBeTruthy()
    expect(screen.getByText('Brazil 1970')).toBeTruthy()
    // The same token as the long link: decodeChallenge() gives the same seed, draft and draw.
    expect(window.location.pathname).toBe('/')
    expect(new URLSearchParams(window.location.search).get('challenge')).toBe(token)
    expect(link.challenge.seed).toBe(4242)
  })

  it.each(['copaamerica', 'clubworldcup'] as const)('opens a %s challenge link on the landing, not the broken-link card', async (mode) => {
    const token = encodeChallenge(makeChallenge({
      league: mode, mode, seed: 4242, team: 'Group XI',
      pts: 10, w: 3, d: 1, l: 1, gd: 4, pos: 0,
    }))

    await renderApp(`/?challenge=${token}`)

    expect(await screen.findByRole('heading', { name: 'Beat this run?' })).toBeTruthy()
    expect(screen.getByText('Group XI')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: /broken|not found/i })).toBeNull()
  })

  it('shows the not-found card when a short link does not resolve', async () => {
    shareHarness.open.mockResolvedValue(null)

    await renderApp('/d/zzzzzzz')

    expect(await screen.findByRole('heading', { name: 'Challenge not found' })).toBeTruthy()
    expect(window.location.pathname).toBe('/d/zzzzzzz')
  })

  // A link edited by hand to carry Stars in a pool that has no Stars draft. Before the decoder
  // refused it, the Brasileirão 2026 one opened the landing and the season could not be built.
  it.each([
    { league: 'brasileirao2026', mode: 'roundRobin' },
    { league: 'wc2026', mode: 'worldcup' },
  ] as const)('shows the not-found card for a $league link with Stars, and the landing for the same link without it', async ({ league, mode }) => {
    const challenge = { league, mode, seed: 4242, team: 'Stars XI', pts: 3, w: 1, d: 0, l: 0, gd: 1, pos: 0 }

    await renderApp(`/?desafio=${encodeChallenge(makeChallenge({ ...challenge, stars: true }))}`)

    expect(await screen.findByRole('heading', { name: 'Challenge not found' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Go to the start/ })).toBeTruthy()
    expect(screen.queryByText('Stars XI')).toBeNull()

    cleanup()
    vi.resetModules()
    await renderApp(`/?desafio=${encodeChallenge(makeChallenge({ ...challenge, stars: false }))}`)

    expect(await screen.findByRole('heading', { name: 'Beat this run?' })).toBeTruthy()
    expect(screen.getByText('Stars XI')).toBeTruthy()
  })

  it('treats /s/<code> as the invite link /multi/<code>?via=invite', async () => {
    window.history.replaceState(null, '', '/s/abc123')
    await import('../src/App')
    const { screenFromUrl } = await import('../src/appUrls')

    expect(window.location.pathname).toBe('/multi/ABC123')
    expect(new URLSearchParams(window.location.search).get('via')).toBe('invite')
    expect(screenFromUrl(new URL('https://38zero.com.br/s/abc123'))).toBe('multiplayer')
    expect(screenFromUrl(new URL('https://38zero.com.br/d/bcd1234'))).toBe('challenge')
    expect(screenFromUrl(new URL('https://38zero.com.br/d/aeiouae'))).toBe('home')
    expect(shareHarness.open).not.toHaveBeenCalled()
  })
})
