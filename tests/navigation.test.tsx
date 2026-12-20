// @vitest-environment jsdom
import './dom-setup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'

type NativeListener = (payload: { canGoBack?: boolean; url?: string }) => void

const nativeHarness = vi.hoisted(() => ({
  enabled: false,
  listeners: new Map<string, NativeListener>(),
  exitApp: vi.fn(async () => {}),
  getLaunchUrl: vi.fn(async () => null),
  addListener: vi.fn(async (event: string, listener: NativeListener) => {
    nativeHarness.listeners.set(event, listener)
    return {
      remove: async () => {
        if (nativeHarness.listeners.get(event) === listener) nativeHarness.listeners.delete(event)
      },
    }
  }),
}))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: () => nativeHarness.enabled,
  isNativeExperience: () => nativeHarness.enabled,
  // The native runtime whole: a store app names its store (tests/native-runtime.ts says why).
  nativeStoreProvider: () => (nativeHarness.enabled ? 'apple' : null),
}))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: nativeHarness.addListener,
    getLaunchUrl: nativeHarness.getLaunchUrl,
    exitApp: nativeHarness.exitApp,
  },
}))

// The Home's Daily card reads the names of an unscheduled duel, today's and yesterday's, from the
// squad pools: lazy chunks that are hundreds of squad files to the test runner, asked for again by
// every mount and awaited by no test. No test here reads those names, so a duel has the names of its
// plan or none (the card then shows the competition in their place), and no pool is loaded for the
// Home.
vi.mock('../src/dailyDuelNames', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/dailyDuelNames')>()
  return {
    ...original,
    loadDailyDuelNames: async (...args: Parameters<typeof original.loadDailyDuelNames>) => original.scheduledDailyDuelNames(...args),
  }
})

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

afterEach(async () => {
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk; wait for the imports in flight; and only then the
  // reset, which would hide them from the wait.
  cleanup()
  await vi.dynamicImportSettled()
  nativeHarness.enabled = false
  nativeHarness.listeners.clear()
  nativeHarness.exitApp.mockClear()
  nativeHarness.getLaunchUrl.mockClear()
  nativeHarness.addListener.mockClear()
  window.history.replaceState(null, '', '/')
  vi.resetModules()
})

describe('unified native and web navigation', () => {
  it('uses history Back on /ranking and exits only after reaching Home', async () => {
    nativeHarness.enabled = true
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    window.history.replaceState(null, '', '/')
    const [{ default: App }, { AuthCtx }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
    ])

    render(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )
    expect(await screen.findByRole('heading', { level: 2, name: /TODAY'S TOP 3$/i })).toBeTruthy()
    // The ranking moved from a header chip into the ≡ menu.
    fireEvent.click(await screen.findByRole('button', { name: 'Open menu' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Ranking' }))

    expect(await screen.findByRole('heading', { name: /^Ranking$/i })).toBeTruthy()
    expect(window.location.pathname).toBe('/ranking')
    await waitFor(() => expect(nativeHarness.listeners.has('backButton')).toBe(true))

    act(() => { nativeHarness.listeners.get('backButton')?.({ canGoBack: true }) })
    await waitFor(() => expect(window.location.pathname).toBe('/'))
    expect(await screen.findByRole('heading', { level: 2, name: /TODAY'S TOP 3$/i })).toBeTruthy()
    await waitFor(() => expect(nativeHarness.listeners.has('backButton')).toBe(true))

    act(() => { nativeHarness.listeners.get('backButton')?.({ canGoBack: true }) })
    await waitFor(() => expect(nativeHarness.exitApp).toHaveBeenCalledTimes(1))
  })
})

describe('one member call per screen', () => {
  async function openHome() {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'pt')
    setLang('pt')
    window.history.replaceState(null, '', '/')
    const [{ default: App }, { AuthCtx }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
    ])
    render(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )
    // The first paint: the header is up before the Home has mounted its member line.
    const firstPaint = {
      header: !!document.querySelector('.site-header'),
      memberButton: !!document.querySelector('.site-header-member'),
      memberLine: !!document.querySelector('.h1a-member'),
    }
    await waitFor(() => expect(document.querySelector('.h1a-member')).not.toBeNull())
    return firstPaint
  }

  it('leaves the Home of the website to its member line, and shows the header button on the other screens', async () => {
    const firstPaint = await openHome()
    // The button never flashes on the Home while the page loads.
    expect(firstPaint).toEqual({ header: true, memberButton: false, memberLine: false })
    expect(document.querySelector('.site-header-member')).toBeNull()
    expect(screen.getByRole('button', { name: 'Entrar ou criar conta' })).toBeTruthy()

    fireEvent.click(await screen.findByRole('button', { name: 'Abrir menu' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Ranking' }))
    expect(await screen.findByRole('heading', { name: /^Ranking$/i })).toBeTruthy()
    await waitFor(() => expect(document.querySelector('.site-header-member')).not.toBeNull())
    expect(document.querySelector('.h1a-member')).toBeNull()
  })

  it('keeps the header button on the Home of the store apps', async () => {
    nativeHarness.enabled = true
    await openHome()
    expect(document.querySelector('.site-header-member')).not.toBeNull()
  })
})

describe('friends route mapping', () => {
  const userKey = 'a'.repeat(64)

  it.each([
    ['/friends', 'friends'],
    [`/u/${userKey}`, 'profile'],
    ['/u/craque-10', 'profile'],
    ['/ligas', 'leagues'],
    ['/liga/ABCDEFGH', 'league'],
    ['/liga/abcdefgh', 'league'],
    ['/estatisticas', 'careerStats'],
    ['/estatisticas/', 'careerStats'],
    ['/liga/ABCDEFG', 'home'],
    ['/liga/ABCDEFGI', 'home'],
    ['/u/ab', 'home'],
    ['/u/not--a-valid-nick', 'home'],
    [`/u/${'A'.repeat(64)}`, 'home'],
  ] as const)('maps %s to %s', async (path, expectedScreen) => {
    const { screenFromUrl } = await import('../src/appUrls')
    expect(screenFromUrl(new URL(path, 'https://38zero.com.br'))).toBe(expectedScreen)
  })

  it('maps the friends and profile screens back to canonical URLs', async () => {
    window.history.replaceState(null, '', '/')
    const { urlForScreen } = await import('../src/appUrls')

    expect(urlForScreen('friends')).toBe('/friends')
    expect(urlForScreen('profile', null, userKey)).toBe(`/u/${userKey}`)
    expect(urlForScreen('profile', null, 'craque-10')).toBe('/u/craque-10')
    expect(urlForScreen('profile', null, 'not--valid')).toBe('/')
    expect(urlForScreen('leagues')).toBe('/ligas')
    expect(urlForScreen('league', null, null, 'abcdefgh')).toBe('/liga/ABCDEFGH')
    expect(urlForScreen('league', null, null, 'nope')).toBe('/ligas')
    expect(urlForScreen('careerStats')).toBe('/estatisticas')
  })
})

describe('native boot draw loader', () => {
  it.each([
    ['pt', 'Rolando o sorteio', 'preparando seu jogo...', 'carregando a edição...'],
    ['en', 'Rolling the draft', 'preparing your game...', 'loading the edition...'],
    ['es', 'Tirando el sorteo', 'preparando tu juego...', 'cargando la edición...'],
  ] as const)('renders localized boot copy in %s', async (lang, kicker, status, mode) => {
    setLang(lang)
    const { DrawLoading } = await import('../src/App')

    render(<DrawLoading variant="boot" onCycleComplete={() => {}} />)

    expect(screen.getByText(kicker)).toBeTruthy()
    expect(screen.getByText(status)).toBeTruthy()
    expect(screen.getByText(mode)).toBeTruthy()
  })

  it('keeps the ready frame visible until the complete 1,380ms cycle finishes', async () => {
    vi.useFakeTimers()
    try {
      setLang('en')
      const {
        DRAW_LOADING_READY_TICK,
        DRAW_LOADING_TICK_MS,
        DrawLoading,
        NATIVE_BOOT_COMPLETE_TICK,
      } = await import('../src/App')
      const onCycleComplete = vi.fn()
      render(<DrawLoading variant="boot" onCycleComplete={onCycleComplete} />)

      expect(screen.getByLabelText('5 to 33')).toBeTruthy()
      expect(document.querySelectorAll('.draw-loading-bars .filled')).toHaveLength(0)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(DRAW_LOADING_READY_TICK * DRAW_LOADING_TICK_MS)
      })
      expect(screen.getByLabelText('38 to 0')).toBeTruthy()
      expect(screen.getByText('your sheet is ready!')).toBeTruthy()
      expect(onCycleComplete).not.toHaveBeenCalled()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(
          (NATIVE_BOOT_COMPLETE_TICK - DRAW_LOADING_READY_TICK) * DRAW_LOADING_TICK_MS,
        )
      })
      expect(onCycleComplete).toHaveBeenCalledTimes(1)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})
