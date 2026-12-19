// @vitest-environment jsdom
// App-level regression guards: storage-full feedback when a Daily cannot start, and the
// engine-version notice on challenge links minted by an older engine.
import './dom-setup'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import type { DailyClientGateResult } from '../src/dailyClientGate'
import { encodeChallenge, makeChallenge } from '../src/engine/challenge'
import { setLang } from '../src/i18n'
import { closeSeason7 } from './season7'

const appMocks = vi.hoisted(() => ({
  checkDailyClientCurrent: vi.fn<() => Promise<DailyClientGateResult>>(async () => ({ status: 'current' })),
  reloadForCurrentClientBuild: vi.fn(async () => {}),
  startDraftFlow: vi.fn(async () => {
    throw new Error('daily-attempt-persistence-failed')
  }),
  fetchMultiplayerPublicProfile: vi.fn(),
  fetchMyMultiplayerPublicProfile: vi.fn(),
  updateMyMultiplayerPublicProfile: vi.fn(),
  applyStreakShieldBeforeDaily: vi.fn<(...args: unknown[]) => Promise<string>>(async () => 'skipped'),
}))

vi.mock('../src/streakShield', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/streakShield')>(),
  applyStreakShieldBeforeDaily: appMocks.applyStreakShieldBeforeDaily,
}))

vi.mock('../src/dailyClientGate', () => ({
  checkDailyClientCurrent: appMocks.checkDailyClientCurrent,
}))

vi.mock('../src/clientBuildReload', () => ({
  reloadForCurrentClientBuild: appMocks.reloadForCurrentClientBuild,
}))

vi.mock('../src/multiplayerProfile', () => ({
  MULTIPLAYER_PROFILE_THEMES: ['classic', 'stadium', 'midnight'],
  fetchMultiplayerPublicProfile: appMocks.fetchMultiplayerPublicProfile,
  fetchMyMultiplayerPublicProfile: appMocks.fetchMyMultiplayerPublicProfile,
  updateMyMultiplayerPublicProfile: appMocks.updateMyMultiplayerPublicProfile,
}))

vi.mock('../src/gameFlow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/gameFlow')>()
  return {
    ...actual,
    // Simulates commitDailyDraftStart failing to persist (storage quota / private mode).
    startDraftFlow: appMocks.startDraftFlow,
  }
})

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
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
    ...overrides,
  } as AuthValue
}

async function renderApp(authOverrides: Partial<AuthValue> = {}) {
  const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/remoteFlags'),
  ])
  await refreshRemoteFlags()
  render(
    <AuthCtx.Provider value={authValue(authOverrides)}>
      <App />
    </AuthCtx.Provider>,
  )
}

const b64url = (fields: (string | number)[]) =>
  btoa(fields.join('|')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

beforeEach(() => {
  vi.clearAllMocks()
  appMocks.applyStreakShieldBeforeDaily.mockImplementation(async () => 'skipped')
  appMocks.checkDailyClientCurrent.mockResolvedValue({ status: 'current' })
  const profile = {
    slug: 'villas',
    displayName: 'Villas',
    bio: 'Campeão de todas as eras.',
    theme: 'classic' as const,
    isOwner: false,
    isMember: true,
    memberSince: '2026-07-01T12:00:00Z',
    equippedFrameKey: 'v3_champion',
    medals: [],
    currentSeason: {
      rank: 4,
      displayName: 'Villas',
      isMember: true,
      totalPoints: 321,
      titles: 2,
      roomsPlayed: 8,
      familiesPlayed: 5,
      passportComplete: false,
      seasonKey: '2026-08-06',
      seasonEndsAt: '2026-08-21T03:00:00Z',
    },
  }
  appMocks.fetchMultiplayerPublicProfile.mockResolvedValue({ ok: true, profile })
  appMocks.fetchMyMultiplayerPublicProfile.mockResolvedValue({ ok: true, profile: { ...profile, isOwner: true } })
})

afterEach(() => {
  window.history.pushState(null, '', '/')
  vi.resetModules()
})

describe('stale chunk recovery', () => {
  it('keeps the reload already spent on this page version after a screen renders fine', async () => {
    // Clearing it here re-armed the reload on every load while another chunk kept failing: a loop.
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    const { chunkReloadPageVersion } = await import('../src/lazyScreen')
    sessionStorage.setItem('38-0:chunk-reload', chunkReloadPageVersion())

    await renderApp()

    expect(await screen.findByRole('button', { name: /Play the challenge/i })).toBeTruthy()
    expect(sessionStorage.getItem('38-0:chunk-reload')).toBe(chunkReloadPageVersion())
    sessionStorage.removeItem('38-0:chunk-reload')
  })
})

describe('Daily start persistence failure feedback', () => {
  it('shows a clear storage message instead of silently dropping the spinner', async () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    window.history.pushState(null, '', '/')
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})

    await renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /Play the challenge/i }))

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1))
    expect(String(alertSpy.mock.calls[0][0])).toMatch(/storage is full or blocked/i)
    // The loading overlay is gone and the Daily card is still there for a retry — no attempt burnt.
    await waitFor(() => expect(document.querySelector('.draw-loading')).toBeNull())
    expect(screen.getByRole('button', { name: /Play the challenge/i })).toBeTruthy()
    alertSpy.mockRestore()
  })

  it('reloads a known stale web client before draft flow or attempt persistence can start', async () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    window.history.pushState(null, '', '/')
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    appMocks.checkDailyClientCurrent.mockResolvedValueOnce({
      status: 'stale',
      mismatches: ['client-build'],
      serverClientBuildId: '2026-08-08.2',
      serverEngineVersion: 7,
      serverEngineFingerprint: 'a'.repeat(64),
    })

    await renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /Play the challenge/i }))

    await waitFor(() => expect(appMocks.reloadForCurrentClientBuild).toHaveBeenCalledWith('2026-08-08.2'))
    expect(String(alertSpy.mock.calls[0][0])).toMatch(/page will reload/i)
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    expect(document.querySelector('.draw-loading')).toBeNull()
    alertSpy.mockRestore()
  })
})

describe('the streak shield before a Daily starts', () => {
  it('asks for a Patrono\'s shield with the tier read at the start, and starts the draft only after it', async () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    window.history.pushState(null, '', '/')
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    const order: string[] = []
    let release: (value: string) => void = () => {}
    appMocks.applyStreakShieldBeforeDaily.mockImplementation(() => {
      order.push('shield asked')
      return new Promise<string>((resolve) => { release = (value) => { order.push('shield answered'); resolve(value) } })
    })
    appMocks.startDraftFlow.mockImplementationOnce(async () => {
      order.push('draft started')
      throw new Error('daily-attempt-persistence-failed')
    })

    // The auth provider scopes the saves to the signed-in account; this test mounts App without it.
    const { setActiveStorageUser } = await import('../src/storageScope')
    setActiveStorageUser('patron-1')
    await renderApp({ userId: 'patron-1', isRegistered: true, paid: true, patron: true, paidResolved: true })
    fireEvent.click(await screen.findByRole('button', { name: /Play the challenge/i }))

    await waitFor(() => expect(appMocks.applyStreakShieldBeforeDaily).toHaveBeenCalledTimes(1))
    const [account, dailyNumber] = appMocks.applyStreakShieldBeforeDaily.mock.calls[0] as [AuthValue, number]
    expect(account).toMatchObject({ userId: 'patron-1', patron: true, ready: true, paidResolved: true })
    expect(Number.isInteger(dailyNumber)).toBe(true)
    // The draft waits for the shield (which bounds its own wait, src/streakShield.ts).
    await new Promise((resolve) => setTimeout(resolve, 1400))
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    release('covered')
    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1))
    expect(order).toEqual(['shield asked', 'shield answered', 'draft started'])
    alertSpy.mockRestore()
    setActiveStorageUser(null)
  }, 15_000)
})

describe('challenge links across engine versions', () => {
  it('warns when the link was minted by an older engine', async () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    // A pre-engine-stamp (13-field) link — decodes as engine 1 while the game runs a newer engine.
    const legacyToken = b64url([1, 4, 4, 123456, 7, 0, 7, 0, 1, 11, 0, 'Brazil', 'Garrincha'])
    window.history.pushState(null, '', `/?challenge=${legacyToken}`)

    await renderApp()

    expect(await screen.findByRole('heading', { name: /Beat this run/i })).toBeTruthy()
    expect(screen.getByText(/earlier version of the game/i)).toBeTruthy()
  })

  it('shows no engine warning for a link minted by the current engine', async () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    const token = encodeChallenge(makeChallenge({
      league: 'wc2026', mode: 'worldcup', seed: 123456, daily: 7, stars: false,
      team: 'Brazil', pts: 21, w: 7, d: 0, l: 1, gd: 11, pos: 0,
    }))
    window.history.pushState(null, '', `/?challenge=${token}`)

    await renderApp()

    expect(await screen.findByRole('heading', { name: /Beat this run/i })).toBeTruthy()
    expect(screen.queryByText(/earlier version of the game/i)).toBeNull()
  })
})

/** The site on a phone with the app shell: a 640px window and mobile_web_shell on. */
function phoneShell() {
  localStorage.setItem('38-0:flags:override:v1', JSON.stringify({ mobile_web_shell: true }))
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
}

const notice = (text: RegExp) => screen.findByRole('dialog', { name: text })

describe('the notices of a start in the app shell', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    window.history.pushState(null, '', '/')
    phoneShell()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('says the storage is full in the sheet, with the loading gone and no second start behind it', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    await renderApp()
    const play = await screen.findByRole('button', { name: /Play the challenge/i })
    fireEvent.click(play)

    const dialog = await notice(/storage is full or blocked/i)
    expect(within(dialog).getAllByRole('button').map((button) => button.textContent)).toEqual(['Got it'])
    expect(document.querySelector('.draw-loading')).toBeNull()
    // The start stays taken while the notice is up: a second tap behind it starts nothing.
    fireEvent.click(play)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(alertSpy).not.toHaveBeenCalled()

    // Closed, the Daily can be tried again.
    fireEvent.click(screen.getByRole('button', { name: /Play the challenge/i }))
    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(2))
    expect(await notice(/storage is full or blocked/i)).toBeTruthy()
  })

  it('reloads a stale web client only after the player closed the notice', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    appMocks.checkDailyClientCurrent.mockResolvedValueOnce({
      status: 'stale',
      mismatches: ['client-build'],
      serverClientBuildId: '2026-08-08.2',
      serverEngineVersion: 7,
      serverEngineFingerprint: 'a'.repeat(64),
    })
    await renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /Play the challenge/i }))

    const dialog = await notice(/page will reload/i)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(appMocks.reloadForCurrentClientBuild).not.toHaveBeenCalled()
    expect(document.querySelector('.draw-loading')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Got it' }))
    await waitFor(() => expect(appMocks.reloadForCurrentClientBuild).toHaveBeenCalledWith('2026-08-08.2'))
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    expect(alertSpy).not.toHaveBeenCalled()
  })
})

describe('a challenge link of a competition that has not opened', () => {
  const link = () => encodeChallenge(makeChallenge({
    league: 'bundesliga', mode: 'roundRobin', seed: 123456, stars: false,
    team: 'Bayern', pts: 80, w: 25, d: 5, l: 4, gd: 60, pos: 1,
  }))

  beforeEach(async () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    await closeSeason7()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('says so in the browser alert on the site, and starts nothing', async () => {
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    window.history.pushState(null, '', `/?challenge=${link()}`)
    await renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /Try to beat this run/i }))
    await waitFor(() => expect(alertSpy.mock.calls).toEqual([['This competition has not opened yet.']]))
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
  })

  it('says so in the sheet in the app shell, and starts nothing', async () => {
    phoneShell()
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    window.history.pushState(null, '', `/?challenge=${link()}`)
    await renderApp()
    fireEvent.click(await screen.findByRole('button', { name: /Try to beat this run/i }))
    const dialog = await notice(/has not opened yet/)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Got it' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(alertSpy).not.toHaveBeenCalled()
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
  })
})

describe('public multiplayer profile routing', () => {
  it('opens /multi/user/:slug as a profile instead of treating user as a room code', async () => {
    setLang('pt')
    window.history.pushState(null, '', '/multi/user/villas')

    await renderApp()

    expect(await screen.findByRole('heading', { name: 'Villas' })).toBeTruthy()
    expect(appMocks.fetchMultiplayerPublicProfile).toHaveBeenCalledWith('villas')
    expect(document.querySelector('.multiplayer-profile-screen')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'EDITAR PÁGINA' })).toBeNull()
  })

  it('canonicalizes the private /multi/profile entry to the owner slug', async () => {
    setLang('pt')
    window.history.pushState(null, '', '/multi/profile')

    await renderApp({ userId: 'owner', isRegistered: true, displayName: 'Villas' })

    expect(await screen.findByRole('button', { name: 'EDITAR PÁGINA' })).toBeTruthy()
    await waitFor(() => expect(location.pathname).toBe('/multi/user/villas'))
    expect(appMocks.fetchMyMultiplayerPublicProfile).toHaveBeenCalledOnce()
  })
})
