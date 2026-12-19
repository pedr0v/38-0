// @vitest-environment jsdom
//
// The app shell on the real App (mobile rework, phase 1): the tab bar, the app header, one stack
// per tab and the immersive screens, behind its remote flags. jsdom has no layout and no view
// transitions, so the pixels (360/390/430) and the slides are checked in a browser in the PR; here
// the page scroll is a number the tests read and move.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { SEASON_7_EVE } from './season7'

type NativeListener = (payload: { canGoBack?: boolean; url?: string }) => void

const harness = vi.hoisted(() => ({
  native: false,
  listeners: new Map<string, NativeListener>(),
  exitApp: vi.fn(async () => {}),
  addListener: vi.fn(async (event: string, listener: NativeListener) => {
    harness.listeners.set(event, listener)
    return {
      remove: async () => {
        if (harness.listeners.get(event) === listener) harness.listeners.delete(event)
      },
    }
  }),
  adHolds: 0,
  tabSwitches: [] as [string, string][],
}))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: () => harness.native,
  isNativeExperience: () => harness.native,
  // The native runtime whole: a store app names its store (tests/native-runtime.ts says why).
  nativeStoreProvider: () => (harness.native ? 'apple' : null),
}))

vi.mock('@capacitor/app', () => ({
  App: { addListener: harness.addListener, getLaunchUrl: vi.fn(async () => null), exitApp: harness.exitApp },
}))

vi.mock('../src/components/PaperInsert', async () => {
  const React = await import('react')
  return {
    PaperInsert: ({ className }: { className?: string }) => React.createElement('div', { className: `ad-slot ${className ?? ''}` }),
  }
})

// The floating AdSense formats: the test counts the holds that are on.
vi.mock('../src/ads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ads')>()),
  holdFloatingAds: () => {
    harness.adHolds += 1
    return () => { harness.adHolds -= 1 }
  },
}))

vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackTabSwitch: (from: string, to: string) => { harness.tabSwitches.push([from, to]) },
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

function guest(): AuthValue {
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

/** A page whose scroll the test reads and moves, as the player's finger would. */
const page = {
  y: 0,
  scrollTo: vi.fn((...args: unknown[]) => {
    const first = args[0]
    page.y = typeof first === 'object' && first !== null ? Number((first as ScrollToOptions).top ?? page.y) : Number(args[1] ?? page.y)
  }),
}

// The width of the window: `phone` answers the 640px query of usePhoneLayout and of the flags.
let phone = false
// The player who asked the system for reduced motion.
let reducedMotion = false

const FLAGS_OVERRIDE = '38-0:flags:override:v1'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  setLang('en')
  page.y = 0
  page.scrollTo.mockClear()
  phone = false
  reducedMotion = false
  harness.native = false
  harness.adHolds = 0
  harness.tabSwitches = []
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => page.y })
  Object.defineProperty(history, 'scrollRestoration', { configurable: true, writable: true, value: 'auto' })
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: page.scrollTo })
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: (phone && query === '(max-width: 640px)') || (reducedMotion && query === '(prefers-reduced-motion: reduce)'),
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
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk; wait for the imports in flight; and only then the
  // reset, which would hide them from the wait.
  cleanup()
  await vi.dynamicImportSettled()
  delete (window as { scrollY?: unknown }).scrollY
  delete (history as { scrollRestoration?: unknown }).scrollRestoration
  harness.listeners.clear()
  harness.exitApp.mockClear()
  harness.addListener.mockClear()
  history.replaceState(null, '', '/')
  document.documentElement.className = ''
  vi.restoreAllMocks()
  vi.resetModules()
})

/** Mounts the real App at `path`, as main.tsx does: the flags are asked for before the first render. */
async function renderApp(path: string, flags?: Record<string, boolean>) {
  if (flags) localStorage.setItem(FLAGS_OVERRIDE, JSON.stringify(flags))
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }, { setPassNowForTests }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/remoteFlags'),
    import('../src/multiplayerPassLive'),
  ])
  // From the day season 7 starts, the notice of the Passport miles counts as one unread
  // notification of the header. The tests run on the eve, so that day changes nothing here.
  setPassNowForTests(Date.parse(SEASON_7_EVE))
  await refreshRemoteFlags()
  return render(
    <AuthCtx.Provider value={guest()}>
      <App />
    </AuthCtx.Provider>,
  )
}

// The Daily card of the Home: the Jogar tab in the phone shell (its top 3 waits behind a row), the
// page of the site elsewhere. The first-paint frame has no such id.
const homeIsUp = () => waitFor(() => {
  const daily = document.getElementById('home-daily')
  if (!daily) throw new Error('The Home is not up')
  return daily
})
const tabBar = () => screen.findByRole('navigation', { name: 'Main navigation' })
const tab = async (name: string) => within(await tabBar()).getByRole('button', { name })
const currentTab = () => document.querySelector('.app-tab[aria-current="page"]')?.getAttribute('data-tab') ?? null
const headerBack = () => document.querySelector<HTMLButtonElement>('.app-header-back')
// The bell of the header by the start of its name: with something unread it is "Notifications, 1 new".
const headerBell = () => screen.queryByRole('button', { name: /^Notifications/ })
const hardwareBack = () => act(() => { harness.listeners.get('backButton')?.({ canGoBack: true }) })

describe('with the flag off nothing changes', () => {
  it('keeps the site header, the menu and the footer in the store app', async () => {
    harness.native = true
    await renderApp('/ranking', { app_shell: false })
    expect(await screen.findByRole('heading', { name: /^Ranking$/i })).toBeTruthy()
    // The QA override holds the shell off, so this is the legacy layout.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(document.querySelector('.site-header')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Open menu' })).toBeTruthy()
    expect(document.querySelector('.footer-links')).not.toBeNull()
    expect(screen.getByRole('button', { name: '← back' })).toBeTruthy()
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.querySelector('.app-header')).toBeNull()
    expect(document.querySelector('.app')?.className).toBe('app')
    expect(document.documentElement.classList.contains('app-shell')).toBe(false)
    expect(harness.adHolds).toBe(0)
  })

  it('keeps the site on a phone as it was, and holds no ad', async () => {
    phone = true
    // The flag is on by default (24/11): off is an answer.
    await renderApp('/', { mobile_web_shell: false })
    await homeIsUp()
    expect(document.querySelector('.site-header')).not.toBeNull()
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.querySelector('.app')?.className).toBe('app')
    expect(harness.adHolds).toBe(0)
  })

  it('never turns the app flag on for the site, nor the site flag on for the app', async () => {
    phone = true
    await renderApp('/', { app_shell: true, mobile_web_shell: false })
    await homeIsUp()
    expect(document.querySelector('.app-tabbar')).toBeNull()
  })
})

describe('the site on a phone with no answer about mobile_web_shell (a first visit)', () => {
  it('draws the shell: the flag is on by default since 24/11', async () => {
    phone = true
    await renderApp('/')
    await homeIsUp()
    expect(await tabBar()).toBeTruthy()
    expect(document.querySelector('.site-header')).toBeNull()
    expect(document.documentElement.classList.contains('app-shell')).toBe(true)
  })

  // index.html sets the class before the first paint, from the same flag (its boot script), and
  // draws the header and the tab bar under it (tests/mobile-shell-first-paint.test.tsx).
  it('keeps the class index.html set before the first paint, without taking it off and putting it back', async () => {
    phone = true
    const root = document.documentElement
    root.classList.add('app-shell')
    const changes: (string | null)[] = []
    const watch = new MutationObserver((records) => { for (const record of records) changes.push(record.oldValue) })
    watch.observe(root, { attributes: true, attributeFilter: ['class'], attributeOldValue: true })
    try {
      await renderApp('/')
      await homeIsUp()
      expect(await tabBar()).toBeTruthy()
      for (const record of watch.takeRecords()) changes.push(record.oldValue)
      expect(changes).toEqual([])
      expect(root.className).toBe('app-shell')
    } finally {
      watch.disconnect()
    }
  })

  it('takes the class off when the window left the phone width before the bundle ran', async () => {
    // The boot script saw a phone; the app mounts on a window between the two shells.
    document.documentElement.classList.add('app-shell')
    await renderApp('/')
    await homeIsUp()
    expect(document.querySelector('.site-header')).not.toBeNull()
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.documentElement.classList.contains('app-shell')).toBe(false)
  })

  it('takes the class off with the flag off: the app decides the shell, not the class of the first paint', async () => {
    // The two read the same keys, so this is a class left by anything else; the kill switch holds.
    phone = true
    document.documentElement.classList.add('app-shell')
    await renderApp('/', { mobile_web_shell: false })
    await homeIsUp()
    expect(document.querySelector('.site-header')).not.toBeNull()
    expect(document.documentElement.classList.contains('app-shell')).toBe(false)
  })
})

describe('the store app with app_shell', () => {
  beforeEach(() => {
    harness.native = true
  })

  it('shows the tab bar and the app header in place of the site header, the menu and the footer', async () => {
    await renderApp('/', { app_shell: true })
    await homeIsUp()
    const bar = await tabBar()
    expect(within(bar).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(['Play', 'Multi', 'Passport', 'Profile'])
    expect(currentTab()).toBe('play')
    expect(document.querySelector('.site-header')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open menu' })).toBeNull()
    expect(document.querySelector('.site-header-member')).toBeNull()
    expect(document.querySelector('.footer-links')).toBeNull()
    // The first screen of a tab: no Back, the bell, and the masthead of Jogar with the 38-0 wordmark.
    expect(headerBack()).toBeNull()
    expect(headerBell()).not.toBeNull()
    expect(document.querySelector('.jogar-masthead h1 .app-shell-logo')).not.toBeNull()
    expect(document.querySelector('.app')?.className).toBe('app app-shell-on has-app-tabbar')
    expect(document.documentElement.classList.contains('app-shell')).toBe(true)
    // The store app has no AdSense: nothing to hold.
    expect(harness.adHolds).toBe(0)
  })

  it('keeps one stack per tab with its scroll, names Back after the screen under it, and takes the tab on view to its top', async () => {
    await renderApp('/', { app_shell: true })
    await homeIsUp()

    // Down the Home, then the Perfil tab: the hub holds what left the header, the menu and the footer.
    page.y = 900
    fireEvent.click(await tab('Profile'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
    expect(location.pathname).toBe('/multi/profile')
    expect(currentTab()).toBe('profile')
    expect(page.y).toBe(0)
    expect(screen.getByRole('button', { name: 'Sign in or create account' })).toBeTruthy()
    // The hub is a lazy screen, so it mounts outside `act`, and the member call wins its slot in
    // an effect: the offer lands one commit after the title.
    expect(await screen.findByRole('button', { name: /Become a 38-0 member/ })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Language' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Theme' })).toBeTruthy()
    // In the store app a help page opens in a sheet over the tab (tests/app-shell-perfil.test.tsx).
    for (const name of ['About', 'Privacy', 'Terms']) expect(screen.getByRole('button', { name })).toBeTruthy()

    // A push stays in the tab on view. Back is in the header, with the name of the screen under it.
    page.y = 240
    fireEvent.click(screen.getByRole('button', { name: /^Trophies/ }))
    expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
    expect(location.pathname).toBe('/trophies')
    expect(currentTab()).toBe('profile')
    expect(page.y).toBe(0)
    expect(screen.queryByRole('button', { name: '← back' })).toBeNull()
    expect(headerBell()).toBeNull()
    const back = await screen.findByRole('button', { name: 'Back to Profile' })
    expect(back.textContent).toBe('Profile')

    // Back: the hub, where it was left.
    page.y = 60
    fireEvent.click(back)
    await waitFor(() => expect(location.pathname).toBe('/multi/profile'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
    await waitFor(() => expect(page.y).toBe(240))

    // The Jogar tab comes back where it was left too.
    fireEvent.click(await tab('Play'))
    await homeIsUp()
    expect(currentTab()).toBe('play')
    await waitFor(() => expect(page.y).toBe(900))

    // The tab on view, on its first screen: the page goes to its top.
    page.scrollTo.mockClear()
    fireEvent.click(await tab('Play'))
    expect(page.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'smooth' })
    expect(page.y).toBe(0)

    // The tab on view, on a pushed screen: back to its first screen.
    fireEvent.click(await tab('Profile'))
    fireEvent.click(await screen.findByRole('button', { name: /^Trophies/ }))
    expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
    fireEvent.click(await tab('Profile'))
    await waitFor(() => expect(location.pathname).toBe('/multi/profile'))
    expect(headerBack()).toBeNull()

    expect(harness.tabSwitches).toEqual([
      ['play', 'profile'], ['profile', 'play'], ['play', 'play'], ['play', 'profile'], ['profile', 'profile'],
    ])
  }, 30_000)

  it('opens the first screen of another tab as a tab switch, from a button of a screen', async () => {
    await renderApp('/ranking', { app_shell: true })
    expect(await screen.findByRole('heading', { name: /^Ranking$/i })).toBeTruthy()
    // A cold link lands in the tab that owns its screen, above the first screen of that tab.
    await tabBar()
    expect(currentTab()).toBe('passport')
    const back = await screen.findByRole('button', { name: 'Back to Passport' })
    fireEvent.click(back)
    await waitFor(() => expect(location.pathname).toBe('/passaporte'))
    await waitFor(() => expect(headerBack()).toBeNull())
    expect(currentTab()).toBe('passport')
  }, 30_000)

  it('follows the Back and Forward of the history through tabs and stacks', async () => {
    await renderApp('/', { app_shell: true })
    await homeIsUp()
    fireEvent.click(await tab('Profile'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Trophies/ }))
    expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()

    act(() => history.back())
    await waitFor(() => expect(location.pathname).toBe('/multi/profile'))
    await waitFor(() => expect(headerBack()).toBeNull())
    expect(currentTab()).toBe('profile')

    act(() => history.back())
    await homeIsUp()
    expect(currentTab()).toBe('play')

    act(() => history.forward())
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
    expect(currentTab()).toBe('profile')
    act(() => history.forward())
    expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Back to Profile' })).toBeTruthy()
    expect(currentTab()).toBe('profile')
  }, 30_000)

  it('brings a screen in with the transition of its move, and never with its loading line', async () => {
    // The browser of the test runs the update of a view transition at once, and looks at the page
    // it would animate in.
    const seen: { move: string | undefined; loading: boolean }[] = []
    Object.defineProperty(document, 'startViewTransition', {
      configurable: true,
      writable: true,
      value: (update: () => void) => {
        update()
        seen.push({ move: document.documentElement.dataset.shellTransition, loading: document.querySelector('.loading') !== null })
        return { finished: Promise.resolve() }
      },
    })
    try {
      await renderApp('/', { app_shell: true })
      await homeIsUp()
      // The code of both screens is on the device, as in the store app, but neither was shown yet.
      await Promise.all([import('../src/components/appShell/ProfileHub'), import('../src/screens/Trophies')])

      fireEvent.click(await tab('Profile'))
      expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /^Trophies/ }))
      expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
      fireEvent.click(await screen.findByRole('button', { name: 'Back to Profile' }))
      await waitFor(() => expect(location.pathname).toBe('/multi/profile'))
      expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()

      expect(seen).toEqual([
        { move: 'tab', loading: false },
        { move: 'push', loading: false },
        { move: 'pop', loading: false },
      ])
    } finally {
      delete (document as { startViewTransition?: unknown }).startViewTransition
      delete document.documentElement.dataset.shellTransition
    }
  }, 30_000)

  it('takes the Android Back down the stack, then to Jogar, then out of the app', async () => {
    await renderApp('/', { app_shell: true })
    await homeIsUp()
    fireEvent.click(await tab('Profile'))
    fireEvent.click(await screen.findByRole('button', { name: /^Trophies/ }))
    expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
    await waitFor(() => expect(harness.listeners.has('backButton')).toBe(true))

    hardwareBack()
    await waitFor(() => expect(location.pathname).toBe('/multi/profile'))
    expect(harness.exitApp).not.toHaveBeenCalled()

    await waitFor(() => expect(headerBack()).toBeNull())
    hardwareBack()
    await homeIsUp()
    expect(currentTab()).toBe('play')
    expect(harness.exitApp).not.toHaveBeenCalled()

    hardwareBack()
    await waitFor(() => expect(harness.exitApp).toHaveBeenCalledTimes(1))
  }, 30_000)

  it('takes the tab on view to its top without the smooth scroll for a player who asked for reduced motion', async () => {
    reducedMotion = true
    await renderApp('/', { app_shell: true })
    await homeIsUp()
    page.y = 900
    page.scrollTo.mockClear()
    fireEvent.click(await tab('Play'))
    expect(page.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: 'auto' })
    expect(page.y).toBe(0)
  }, 30_000)

  it('shows the plans page without the tab bar, with the way back in the header', async () => {
    await renderApp('/benefits', { app_shell: true })
    expect(await screen.findByRole('button', { name: 'Back to Profile' })).toBeTruthy()
    await waitFor(() => expect(document.querySelector('.benefits-page')).not.toBeNull())
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.querySelector('.app')?.className).toBe('app app-shell-on')
  }, 30_000)
})

// Home → Brasileirão Clássico › Pontos Corridos, as tests/screen-scroll.test.tsx starts it.
const solo: GameConfig = {
  league: 'brasileirao',
  mode: 'roundRobin',
  formationId: '4-3-3',
  style: 'balanced',
  teamName: 'Meu Esquadrão',
  encyclopedia: false,
  manager: false,
  stars: false,
  seed: 20261117,
}

describe('immersive screens', () => {
  it('shows a draft without the tab bar, and leaves the campaign from the header', async () => {
    harness.native = true
    const { startDraftFlow } = await import('../src/gameFlow')
    const { saveDraftSnapshot } = await import('../src/persistence')
    const started = await startDraftFlow(solo, false)
    expect(saveDraftSnapshot({ config: solo, draft: started.draft, rosterDraft: started.rosterDraft }, null)).toBe(true)

    await renderApp('/play', { app_shell: true })
    await waitFor(() => expect(document.querySelector('.draft-screen .album-page')).toBeTruthy())
    const close = await screen.findByRole('button', { name: 'Leave the campaign' })
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.querySelector('.app-header')?.classList.contains('is-compact')).toBe(true)
    expect(document.querySelector('.app-header-title')?.textContent).toBeTruthy()

    // The question is the confirmation sheet of the shell, never the browser's confirm()
    // (tests/app-shell-sheets-app.test.tsx reads the sheet itself). The player keeps the campaign:
    // nothing moves.
    const confirm = vi.spyOn(window, 'confirm')
    fireEvent.click(close)
    let sheet = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.confirm-sheet')
      expect(node).not.toBeNull()
      return node!
    })
    fireEvent.click(sheet.querySelector<HTMLElement>('.btn.ghost')!)
    await waitFor(() => expect(document.querySelector('.confirm-sheet')).toBeNull())
    expect(document.querySelector('.draft-screen')).not.toBeNull()

    fireEvent.click(close)
    sheet = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.confirm-sheet')
      expect(node).not.toBeNull()
      return node!
    })
    fireEvent.click(sheet.querySelector<HTMLElement>('.btn.red')!)
    expect(confirm).not.toHaveBeenCalled()
    await homeIsUp()
    await tabBar()
    expect(currentTab()).toBe('play')
    expect(location.pathname).toBe('/')
    expect(headerBack()).toBeNull()
  }, 60_000)

  it('shows a multiplayer room without the tab bar, with the way back to Jogar in the header', async () => {
    harness.native = true
    // The room itself is the business of tests/multiplayer-screen.test.tsx. Here the screen only
    // tells the App that a room is on view, as the real one does, and that it left on unmount.
    vi.doMock('../src/screens/Multiplayer', async () => {
      const React = await import('react')
      return {
        Multiplayer: ({ onRoomViewActiveChange }: { onRoomViewActiveChange?: (active: boolean) => void }) => {
          React.useEffect(() => () => onRoomViewActiveChange?.(false), [onRoomViewActiveChange])
          return React.createElement(
            'div',
            { 'data-testid': 'multiplayer-screen-stub' },
            React.createElement('button', { onClick: () => onRoomViewActiveChange?.(true) }, 'Enter test room'),
            React.createElement('button', { onClick: () => onRoomViewActiveChange?.(false) }, 'Leave test room'),
          )
        },
      }
    })
    try {
      await renderApp('/', { app_shell: true })
      await homeIsUp()

      // The lobby is the first screen of Multi: the tab bar, the large title, no Back.
      fireEvent.click(await tab('Multi'))
      const enter = await screen.findByRole('button', { name: 'Enter test room' })
      expect(location.pathname).toBe('/multi')
      expect(currentTab()).toBe('multi')
      expect(document.querySelector('.app-tabbar')).not.toBeNull()
      expect(document.querySelector('.app-large-title')?.textContent).toBe('Multi')
      expect(headerBack()).toBeNull()
      expect(document.querySelector('.app-header')?.classList.contains('is-compact')).toBe(false)

      // The room: no tab bar and no large title, the compact title and the way back to Jogar.
      fireEvent.click(enter)
      await waitFor(() => expect(document.querySelector('.app-tabbar')).toBeNull())
      expect(document.querySelector('.app')?.className).toBe('app app-shell-on')
      expect(document.querySelector('.app-large-title')).toBeNull()
      expect(document.querySelector('.app-header')?.classList.contains('is-compact')).toBe(true)
      expect(document.querySelector('.app-header-title')?.textContent).toBe('Multi')
      expect(headerBell()).toBeNull()
      const back = screen.getByRole('button', { name: 'Back to Play' })
      expect(back.textContent).toBe('Play')
      expect(back.classList.contains('is-close')).toBe(false)

      // The room closes on its own (the player left it): the lobby gets its tab bar back.
      fireEvent.click(screen.getByRole('button', { name: 'Leave test room' }))
      await tabBar()
      expect(currentTab()).toBe('multi')
      expect(headerBack()).toBeNull()
      expect(document.querySelector('.app')?.className).toBe('app app-shell-on has-app-tabbar')

      // Back in the header of a room: Jogar, with its tab bar.
      fireEvent.click(screen.getByRole('button', { name: 'Enter test room' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Back to Play' }))
      await homeIsUp()
      await tabBar()
      expect(currentTab()).toBe('play')
      expect(location.pathname).toBe('/')
      expect(headerBack()).toBeNull()
      expect(screen.queryByTestId('multiplayer-screen-stub')).toBeNull()
    } finally {
      vi.doUnmock('../src/screens/Multiplayer')
    }
  }, 30_000)
})

describe('the site on a phone with mobile_web_shell', () => {
  it('shows the shell up to 640px, and holds the floating AdSense formats while it is on', async () => {
    phone = true
    const view = await renderApp('/', { mobile_web_shell: true })
    await homeIsUp()
    await tabBar()
    expect(document.querySelector('.site-header')).toBeNull()
    expect(document.querySelector('.footer-links')).toBeNull()
    expect(harness.adHolds).toBe(1)
    // The links of the footer are in Perfil, with the site's own addresses.
    fireEvent.click(await tab('Profile'))
    const about = await screen.findByRole('link', { name: 'About' })
    expect(about.getAttribute('href')).toBe('/about')
    expect(screen.getByRole('link', { name: 'Discord' })).toBeTruthy()
    // A link the visitor presses carries AdSense's own switch: no vignette before the next page.
    expect(about.hasAttribute('data-google-vignette')).toBe(false)
    fireEvent.pointerDown(about)
    expect(about.getAttribute('data-google-vignette')).toBe('false')

    view.unmount()
    expect(harness.adHolds).toBe(0)
    expect(about.hasAttribute('data-google-vignette')).toBe(false)
    expect(document.documentElement.classList.contains('app-shell')).toBe(false)
  }, 30_000)

  it('keeps the site header on a wide screen, whatever the flag says', async () => {
    await renderApp('/', { mobile_web_shell: true })
    await homeIsUp()
    expect(document.querySelector('.site-header')).not.toBeNull()
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(harness.adHolds).toBe(0)
  })
})
