// @vitest-environment jsdom
//
// A tab of the app shell comes back where it was left (src/screenScroll.ts, `land`), on a screen
// that is not finished when it lands.
//
// The screen a tab returns to mounts again and loads again. The Passaporte renders its pages, then
// drops to one loading line until its data answers; the Multi lobby grows when its rooms arrive.
// Measured at 390px before this: the Passaporte left at 600 came back at 0 (Chromium and WebKit),
// because the page reached 600 on the first render and nothing looked again when the loading line
// made the page shorter than that; the Multi left at 600 came back at 560 on WebKit (672 for 500
// in the iOS app), moved by the browser's scroll anchoring when the late content arrived.
//
// A slow answer is the same case, later. With the three requests of the Passaporte held for 1.5 s
// or more it stayed one screen tall until after the page had stopped being looked at, and came
// back at 0; the Multi came back at 560 on WebKit when its rooms took that long. So after
// SCROLL_SETTLE_MS the page is still put back when its height changes, until SCROLL_LAND_LIMIT_MS,
// and left alone from the first scroll that comes with no change of height.
//
// jsdom has no layout: the first block gives the hook a page with a height, a clamp, frames, a
// ResizeObserver and scroll events, as a browser has. The second block is the real App in the
// shell. The pixels are measured in Chromium and WebKit in the PR.
import './dom-setup'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { SCROLL_LAND_LIMIT_MS, SCROLL_SETTLE_MS, useScreenScroll } from '../src/screenScroll'

const VIEWPORT = 844

/**
 * The page as a browser keeps it. A page shorter than the position clamps the scroll. A frame
 * sends the scroll event of a position that changed, then tells the ResizeObservers of the body
 * about a height that is not the one they saw last: a height that went and came back inside one
 * frame is never reported.
 */
const page = {
  y: 0,
  height: VIEWPORT,
  moved: false,
  observers: new Map<object, { callback: () => void; seen: number | null }>(),
  scrollTo: vi.fn((...args: unknown[]) => {
    const first = args[0]
    page.move(typeof first === 'object' && first !== null ? Number((first as ScrollToOptions).top ?? page.y) : Number(args[1] ?? page.y))
  }),
  move(top: number) {
    const next = Math.max(0, Math.min(top, page.height - VIEWPORT))
    if (next === page.y) return
    page.y = next
    page.moved = true
  },
  /** The content changed: the page is `height` tall now. */
  resize(height: number) {
    page.height = height
    page.move(page.y)
  },
  /** Content arrived above the screen and the browser's scroll anchoring followed it by `by`. */
  growAnchored(height: number, by: number) {
    page.height = height
    page.move(page.y + by)
  },
  frame() {
    act(() => {
      if (page.moved) {
        page.moved = false
        window.dispatchEvent(new Event('scroll'))
      }
      for (const observer of [...page.observers.values()]) {
        if (observer.seen === page.height) continue
        observer.seen = page.height
        observer.callback()
      }
    })
  },
}

class BodyResizeObserver {
  private readonly callback: () => void
  constructor(callback: () => void) { this.callback = callback }
  // Only the page itself is modelled: the observers of other nodes never hear anything, as in jsdom.
  observe(target: Element) { if (target === document.body) page.observers.set(this, { callback: this.callback, seen: null }) }
  unobserve() { page.observers.delete(this) }
  disconnect() { page.observers.delete(this) }
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  setLang('en')
  page.y = 0
  page.height = VIEWPORT
  page.moved = false
  page.observers.clear()
  page.scrollTo.mockClear()
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => page.y })
  Object.defineProperty(history, 'scrollRestoration', { configurable: true, writable: true, value: 'auto' })
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: page.scrollTo })
  // A page shorter than the screen still measures one screen.
  Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, get: () => Math.max(page.height, VIEWPORT) })
  vi.stubGlobal('ResizeObserver', BodyResizeObserver)
})

afterEach(async () => {
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk, and wait for the imports in flight.
  cleanup()
  await vi.dynamicImportSettled()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  delete (window as { scrollY?: unknown }).scrollY
  delete (document.documentElement as { scrollHeight?: unknown }).scrollHeight
  delete (history as { scrollRestoration?: unknown }).scrollRestoration
  history.replaceState(null, '', '/')
  document.documentElement.className = ''
  vi.restoreAllMocks()
})

/** A tab left at `top` on a page `height` tall, with another tab (a short page) on view. */
function tabLeftAt(view: string, top: number, height: number) {
  const hook = renderHook(({ view: shown }) => useScreenScroll(shown), { initialProps: { view } })
  page.resize(height)
  page.move(top)
  page.frame()
  expect(page.y).toBe(top)
  act(() => { hook.result.current.leave(0); hook.rerender({ view: 'profile' }) })
  page.resize(1077)
  page.frame()
  expect(page.y).toBe(0)
  return {
    ...hook,
    /** The tab comes back: the shell lands on its position, on a page `landingHeight` tall. */
    comeBack(landingHeight: number) {
      page.resize(landingHeight)
      act(() => { hook.result.current.leave(1); hook.result.current.land(top); hook.rerender({ view }) })
    },
  }
}

describe('a tab that comes back to where it was left (useScreenScroll.land)', () => {
  it('returns to the position on a screen that is whole when it lands', () => {
    const tab = tabLeftAt('home', 700, 2171)
    tab.comeBack(2171)
    expect(page.y).toBe(700)
    page.frame()
    expect(page.y).toBe(700)
  })

  it('returns to the position on a screen that drops to its loading line after it lands (data: the Passaporte)', () => {
    const tab = tabLeftAt('passport', 600, 1978)
    // The first render is the screen without its data: tall enough, the position is reached.
    tab.comeBack(1957)
    expect(page.y).toBe(600)
    // Its effect asks for the data: one loading line, a page shorter than the position.
    page.resize(900)
    page.frame()
    expect(page.y).toBe(56)
    // The data answers.
    page.resize(1978)
    page.frame()
    expect(page.y).toBe(600)
  })

  it('returns to the position when the loading line came and went inside one frame, at the same height as before', () => {
    const tab = tabLeftAt('passport', 600, 1978)
    tab.comeBack(1978)
    page.frame()
    expect(page.y).toBe(600)
    // The browser laid the page out on the loading line (the picture of a view transition), and
    // the data was there before the frame: the height the observer sees did not change.
    page.resize(900)
    page.resize(1978)
    expect(page.y).toBe(56)
    page.frame()
    expect(page.y).toBe(600)
  })

  it('returns to the position on a screen that grows after it lands, whatever scroll anchoring adds (data: the Multi lobby)', () => {
    const tab = tabLeftAt('multiplayer', 500, 2146)
    tab.comeBack(1536)
    expect(page.y).toBe(500)
    page.frame()
    // The rooms arrive above the fold and the browser keeps what was on screen in place.
    page.growAnchored(2146, 172)
    expect(page.y).toBe(672)
    page.frame()
    expect(page.y).toBe(500)
    // WebKit moved the other way at 390px.
    page.growAnchored(2146, -40)
    page.frame()
    expect(page.y).toBe(500)
  })

  it('returns to the position on a screen whose code is still loading when it lands (lazy)', () => {
    const tab = tabLeftAt('passport', 600, 1978)
    // The loading line of the lazy screen: nowhere to scroll to yet.
    tab.comeBack(VIEWPORT)
    expect(page.y).toBe(0)
    page.frame()
    expect(page.y).toBe(0)
    page.resize(1200)
    page.frame()
    expect(page.y).toBe(356)
    page.resize(1978)
    page.frame()
    expect(page.y).toBe(600)
    // The screen keeps changing after the position was reached: it stays.
    page.growAnchored(2100, 122)
    page.frame()
    expect(page.y).toBe(600)
  })

  it.each(['touchstart', 'wheel', 'keydown', 'mousedown'] as const)('leaves the page to the player from the first %s on', (input) => {
    const tab = tabLeftAt('multiplayer', 500, 2146)
    tab.comeBack(1536)
    page.frame()
    fireEvent(document.body, new Event(input, { bubbles: true }))
    expect(page.observers.size).toBe(0)
    // The player scrolls, and the late content moves the page: both stay as they are.
    page.move(120)
    page.frame()
    expect(page.y).toBe(120)
    page.growAnchored(2146, 172)
    page.frame()
    expect(page.y).toBe(292)
  })

  it('puts back a scroll that comes with no change of height only until SCROLL_SETTLE_MS', () => {
    vi.useFakeTimers()
    const tab = tabLeftAt('multiplayer', 500, 2146)
    tab.comeBack(2146)
    page.frame()
    // The loading line that came and went inside one frame leaves no other trace than this.
    act(() => { vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1) })
    page.move(56)
    page.frame()
    expect(page.y).toBe(500)
    // After it, a scroll on a page that did not change is not the screen settling: a screen
    // reader, the scroll bar, the screen itself. The page is theirs from there on.
    act(() => { vi.advanceTimersByTime(1) })
    expect(page.observers.size).toBe(1)
    page.move(120)
    page.frame()
    expect(page.y).toBe(120)
    expect(page.observers.size).toBe(0)
    page.growAnchored(2400, 254)
    page.frame()
    expect(page.y).toBe(374)
  })

  it('returns to the position when the data answers after SCROLL_SETTLE_MS (the Passaporte on a slow network)', () => {
    vi.useFakeTimers()
    const tab = tabLeftAt('passport', 600, 1978)
    tab.comeBack(1957)
    expect(page.y).toBe(600)
    // One loading line, one screen tall, for as long as the three requests take.
    page.resize(VIEWPORT)
    page.frame()
    expect(page.y).toBe(0)
    act(() => { vi.advanceTimersByTime(SCROLL_SETTLE_MS + 1000) })
    page.frame()
    expect(page.y).toBe(0)
    // The first answer: the pages, not yet as far down as the position.
    page.resize(1200)
    page.frame()
    expect(page.y).toBe(356)
    // The rest, some of it above the fold.
    act(() => { vi.advanceTimersByTime(600) })
    page.growAnchored(1978, 150)
    expect(page.y).toBe(506)
    page.frame()
    expect(page.y).toBe(600)
    // Nothing left to come: the page stays, and the scroll event of the last move stops nothing.
    page.frame()
    expect(page.y).toBe(600)
    expect(page.observers.size).toBe(1)
  })

  it('returns to the position when the late content moves a page that was tall enough all along (the Multi lobby on a slow network)', () => {
    vi.useFakeTimers()
    const tab = tabLeftAt('multiplayer', 600, 2146)
    tab.comeBack(1513)
    expect(page.y).toBe(600)
    page.frame()
    act(() => { vi.advanceTimersByTime(SCROLL_SETTLE_MS + 1000) })
    page.frame()
    expect(page.y).toBe(600)
    // Measured on WebKit at 390px: the rooms arrived and the page was at 560.
    page.growAnchored(2146, -40)
    expect(page.y).toBe(560)
    page.frame()
    expect(page.y).toBe(600)
    // Chromium moves the other way, and the next answer is a frame later.
    page.growAnchored(2318, 172)
    page.frame()
    expect(page.y).toBe(600)
  })

  it('returns to the position when the height changed in the task that ends the first wait', () => {
    vi.useFakeTimers()
    const tab = tabLeftAt('multiplayer', 500, 2146)
    tab.comeBack(1536)
    page.frame()
    // The answer landed, and no frame ran between it and the timer: what the page looks like
    // then must not be taken for where it was put.
    act(() => { vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1) })
    page.growAnchored(2146, 172)
    act(() => { vi.advanceTimersByTime(1) })
    page.frame()
    expect(page.y).toBe(500)
  })

  it.each(['touchstart', 'wheel', 'keydown', 'mousedown'] as const)('leaves the page to the player from the first %s on, while the data is still awaited', (input) => {
    vi.useFakeTimers()
    const tab = tabLeftAt('passport', 600, 1978)
    tab.comeBack(1957)
    page.resize(VIEWPORT)
    page.frame()
    act(() => { vi.advanceTimersByTime(SCROLL_SETTLE_MS + 500) })
    expect(page.observers.size).toBe(1)
    fireEvent(document.body, new Event(input, { bubbles: true }))
    expect(page.observers.size).toBe(0)
    // The data answers: the page grows under the player and stays where it is.
    page.resize(1978)
    page.frame()
    expect(page.y).toBe(0)
  })

  it('stops looking after SCROLL_LAND_LIMIT_MS', () => {
    vi.useFakeTimers()
    const tab = tabLeftAt('multiplayer', 500, 2146)
    tab.comeBack(1536)
    page.frame()
    act(() => { vi.advanceTimersByTime(SCROLL_LAND_LIMIT_MS - 1) })
    page.growAnchored(1800, 90)
    page.frame()
    expect(page.y).toBe(500)
    act(() => { vi.advanceTimersByTime(1) })
    expect(page.observers.size).toBe(0)
    // A room that opens a minute later is followed by the browser alone.
    page.growAnchored(2146, 172)
    page.frame()
    expect(page.y).toBe(672)
  })

  it('stops looking for late content too when another screen opens', () => {
    vi.useFakeTimers()
    const tab = tabLeftAt('passport', 600, 1978)
    tab.comeBack(1957)
    page.resize(VIEWPORT)
    page.frame()
    act(() => { vi.advanceTimersByTime(SCROLL_SETTLE_MS + 500) })
    act(() => { tab.result.current.leave(2); tab.rerender({ view: 'ranking' }) })
    expect(page.observers.size).toBe(0)
    page.resize(3000)
    page.frame()
    expect(page.y).toBe(0)
    act(() => { vi.advanceTimersByTime(SCROLL_LAND_LIMIT_MS) })
    expect(page.y).toBe(0)
  })

  it('stops looking when another screen opens, and when the app goes away', () => {
    const tab = tabLeftAt('multiplayer', 500, 2146)
    tab.comeBack(1536)
    page.frame()
    expect(page.observers.size).toBe(1)
    // A push from the lobby: the new screen opens at its top and stays there.
    act(() => { tab.result.current.leave(2); tab.rerender({ view: 'ranking' }) })
    expect(page.y).toBe(0)
    expect(page.observers.size).toBe(0)
    page.resize(3000)
    page.move(40)
    page.frame()
    expect(page.y).toBe(40)

    act(() => { tab.result.current.leave(3); tab.result.current.land(500); tab.rerender({ view: 'multiplayer' }) })
    expect(page.observers.size).toBe(1)
    tab.unmount()
    expect(page.observers.size).toBe(0)
    page.move(900)
    page.frame()
    expect(page.y).toBe(900)
  })

  it('holds nothing for a tab left at its top', () => {
    const tab = tabLeftAt('multiplayer', 0, 2146)
    tab.comeBack(1536)
    expect(page.y).toBe(0)
    expect(page.observers.size).toBe(0)
    page.resize(2146)
    page.move(300)
    page.frame()
    expect(page.y).toBe(300)
  })

  it('keeps Back and Forward outside the shell as they were: one restoration, nothing held', () => {
    const { result, rerender } = renderHook(({ view }) => useScreenScroll(view), { initialProps: { view: 'home' } })
    page.resize(2171)
    page.move(700)
    page.frame()
    act(() => { result.current.leave(0); rerender({ view: 'ranking' }) })
    expect(page.y).toBe(0)
    act(() => { result.current.leave(1); result.current.traverse(0); rerender({ view: 'home' }) })
    expect(page.y).toBe(700)
    expect(page.observers.size).toBe(0)
    page.growAnchored(2400, 229)
    page.frame()
    expect(page.y).toBe(929)

    act(() => { result.current.leave(0); result.current.restart(); rerender({ view: 'season:1' }) })
    expect(page.y).toBe(0)
    expect(page.observers.size).toBe(0)
  })
})

// ---------------------------------------------------------------------------------------------
// The real App.

const harness = vi.hoisted(() => ({ native: false }))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: () => harness.native,
  isNativeExperience: () => harness.native,
}))

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: async () => {} })), getLaunchUrl: vi.fn(async () => null), exitApp: vi.fn(async () => {}) },
}))

vi.mock('../src/components/PaperInsert', async () => {
  const React = await import('react')
  return {
    PaperInsert: ({ className }: { className?: string }) => React.createElement('div', { className: `ad-slot ${className ?? ''}` }),
  }
})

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
    paidResolved: true,
    renewsAt: null,
    paidUntil: null,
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

async function renderApp(path: string, flags?: Record<string, boolean>) {
  if (flags) localStorage.setItem('38-0:flags:override:v1', JSON.stringify(flags))
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/remoteFlags'),
  ])
  await refreshRemoteFlags()
  return render(
    <AuthCtx.Provider value={guest()}>
      <App />
    </AuthCtx.Provider>,
  )
}

// The Daily card of the Home: the Jogar tab in the phone shell (its top 3 waits behind a row).
const homeIsUp = () => waitFor(() => {
  const daily = document.getElementById('home-daily')
  if (!daily) throw new Error('The Home is not up')
  return daily
})
const tab = async (name: string) => within(await screen.findByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name })

describe('the tabs of the app shell on the real App', () => {
  beforeEach(() => {
    harness.native = false
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
  })

  afterEach(() => {
    vi.resetModules()
  })

  it('brings the Passaporte and the Multi back where they were left, through the late content, until the player touches the page', async () => {
    harness.native = true
    page.resize(2171)
    await renderApp('/', { app_shell: true })
    await homeIsUp()

    for (const [name, heading, top] of [['Passport', /Passport/i, 600], ['Multi', /Multi/i, 500]] as const) {
      fireEvent.click(await tab(name))
      await waitFor(() => expect(document.querySelector('.app-tab[aria-current="page"]')?.getAttribute('aria-label')).toBe(name))
      expect((await screen.findAllByRole('heading', { name: heading })).length).toBeGreaterThan(0)
      page.resize(2146)
      page.move(top)
      page.frame()

      fireEvent.click(await tab('Profile'))
      expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
      page.resize(1077)
      page.frame()
      expect(page.y).toBe(0)

      // Back on the tab: the screen mounts again, shorter than it will be.
      page.resize(1536)
      fireEvent.click(await tab(name))
      await waitFor(() => expect(page.y).toBe(top))
      page.frame()
      // Its loading line, then its content, which the browser anchors 172px further down.
      page.resize(900)
      page.frame()
      expect(page.y).toBe(56)
      page.growAnchored(2146, 172)
      page.frame()
      expect(page.y).toBe(top)

      // From the first touch on the page is the player's.
      fireEvent.touchStart(document.body)
      page.move(top + 300)
      page.frame()
      expect(page.y).toBe(top + 300)
    }
  }, 30_000)

  it('brings the Passaporte back where it was left when its data answers after SCROLL_SETTLE_MS', async () => {
    harness.native = true
    page.resize(2171)
    await renderApp('/', { app_shell: true })
    await homeIsUp()

    fireEvent.click(await tab('Passport'))
    await waitFor(() => expect(document.querySelector('.app-tab[aria-current="page"]')?.getAttribute('aria-label')).toBe('Passport'))
    expect((await screen.findAllByRole('heading', { name: /Passport/i })).length).toBeGreaterThan(0)
    page.resize(1978)
    page.move(600)
    page.frame()

    fireEvent.click(await tab('Profile'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
    page.resize(1077)
    page.frame()
    expect(page.y).toBe(0)

    // Back on the tab, on its loading line: one screen tall until the requests answer.
    page.resize(VIEWPORT)
    fireEvent.click(await tab('Passport'))
    await waitFor(() => expect(document.querySelector('.app-tab[aria-current="page"]')?.getAttribute('aria-label')).toBe('Passport'))
    page.frame()
    expect(page.y).toBe(0)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, SCROLL_SETTLE_MS + 200)) })
    page.frame()
    expect(page.y).toBe(0)
    page.resize(1978)
    page.frame()
    expect(page.y).toBe(600)

    // From the first touch on the page is the player's.
    fireEvent.touchStart(document.body)
    page.move(900)
    page.frame()
    expect(page.y).toBe(900)
    page.growAnchored(2100, 122)
    page.frame()
    expect(page.y).toBe(1022)
  }, 30_000)

  it('with the flag off, Back restores the position once and holds nothing', async () => {
    page.resize(2171)
    await renderApp('/')
    await homeIsUp()
    page.move(700)
    page.frame()
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Ranking$/i }))
    expect(await screen.findByRole('heading', { name: /^Ranking$/i })).toBeTruthy()
    expect(page.y).toBe(0)

    await act(async () => { history.back(); await new Promise((resolve) => setTimeout(resolve, 30)) })
    await homeIsUp()
    await waitFor(() => expect(page.y).toBe(700))
    expect(page.observers.size).toBe(0)
    page.growAnchored(2400, 229)
    page.frame()
    expect(page.y).toBe(929)
  }, 30_000)
})
