// @vitest-environment jsdom
//
// Where the page scroll goes when the app changes screen (src/screenScroll.ts), and what a draft
// does when its last pick completes the XI.
//
// The app is one document. Before, a new screen inherited the scroll of the screen it replaced: on
// a 360 × 640 phone the season opened scrolled to the end of the draft (scrollY ≈ 836), with "Jogar
// rodada 1" 102px above the screen, and a complete XI left the page on the ad and the footer
// (QA audit t_c6423669, item 3).
//
// jsdom has no layout, so the page scroll here is a number the tests read and move; the pixels are
// measured in a real browser in the PR. The App cases mount the real App with the real Draft and
// the real Season, through a real draft played on the screen.
import './dom-setup'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { useScreenScroll } from '../src/screenScroll'

// The units themselves are covered in tests/screens.test.tsx; here only their place matters.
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
    renewsAt: null,
    paidUntil: null,
    provider: null,
    subscriptionActive: false,
    discordId: null,
    displayName: null,
    displayNameChangedAt: null,
    cloudEnabled: false,
    wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }),
    verifyEmailCode: async () => ({ ok: false }),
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
let broughtIntoView: Element[] = []

beforeEach(() => {
  localStorage.clear()
  setLang('en')
  page.y = 0
  page.scrollTo.mockClear()
  broughtIntoView = []
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => page.y })
  // jsdom has no scroll restoration mode; a browser starts every entry on 'auto'.
  Object.defineProperty(history, 'scrollRestoration', { configurable: true, writable: true, value: 'auto' })
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: page.scrollTo })
  Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: function (this: Element) { broughtIntoView.push(this) },
  })
})

afterEach(async () => {
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk, and wait for the imports in flight.
  cleanup()
  await vi.dynamicImportSettled()
  delete (window.HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
  delete (window as { scrollY?: unknown }).scrollY
  delete (history as { scrollRestoration?: unknown }).scrollRestoration
  history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

async function renderApp(path: string) {
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }] = await Promise.all([import('../src/App'), import('../src/authContext')])
  return render(
    <AuthCtx.Provider value={guest()}>
      <App />
    </AuthCtx.Provider>,
  )
}

describe('the page scroll of each screen (useScreenScroll)', () => {
  it('opens a new screen at its top and returns to where an entry was left on Back', () => {
    const { result, rerender } = renderHook(({ view }) => useScreenScroll(view), { initialProps: { view: 'home' } })
    // The browser restores against the page it is leaving: the app keeps the positions instead.
    expect(history.scrollRestoration).toBe('manual')

    page.y = 1800
    act(() => result.current.leave(0))
    rerender({ view: 'ranking' })
    expect(page.y).toBe(0)

    // A history step and the screen it lands on are one update, as in App's popstate handler.
    page.y = 420
    act(() => { result.current.leave(1); result.current.traverse(0); rerender({ view: 'home' }) })
    expect(page.y).toBe(1800)

    // Forward again: the ranking entry returns to where it was left too.
    act(() => { result.current.leave(0); result.current.traverse(1); rerender({ view: 'ranking' }) })
    expect(page.y).toBe(420)
  })

  it('opens the Home at its top when "go home" steps back through the history', () => {
    const { result, rerender } = renderHook(({ view }) => useScreenScroll(view), { initialProps: { view: 'home' } })
    page.y = 1800
    act(() => result.current.leave(0))
    rerender({ view: 'season:7' })
    page.y = 900
    act(() => { result.current.leave(1); result.current.restart(); rerender({ view: 'home' }) })
    expect(page.y).toBe(0)
  })

  it('restores a history step that stays on the same screen, and leaves the page alone otherwise', () => {
    const { result, rerender } = renderHook(({ view }) => useScreenScroll(view), { initialProps: { view: 'multiplayer' } })
    page.y = 640
    act(() => result.current.leave(1))
    // A room opens inside the same screen: the screen itself decides its scroll.
    rerender({ view: 'multiplayer' })
    expect(page.y).toBe(640)
    expect(page.scrollTo).not.toHaveBeenCalled()

    page.y = 2100
    act(() => { result.current.leave(2); result.current.traverse(1) })
    expect(page.y).toBe(640)
  })

  it('opens a rematch at its top: a season is one view per campaign', () => {
    const { rerender } = renderHook(({ view }) => useScreenScroll(view), { initialProps: { view: 'season:7' } })
    page.y = 432
    rerender({ view: 'season:8' })
    expect(page.y).toBe(0)
  })
})

// Home → Brasileirão Clássico › Pontos Corridos, as tests/draft-album-reload.test.tsx starts it.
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

/** Signs one player on the draft screen: a sticker, then the position when the game asks for it. */
async function signOne(): Promise<void> {
  const count = () => document.querySelector('.draft-count')?.textContent
  const before = count()
  const sticker = document.querySelector<HTMLButtonElement>('.album-page button.sticker:not([disabled])')
  if (!sticker) throw new Error('The drawn squad has no player this XI can sign')
  fireEvent.click(sticker)
  const slot = document.querySelector<HTMLButtonElement>('.choice-box .slots button')
  if (slot) fireEvent.click(slot)
  await waitFor(() => expect(count()).not.toBe(before))
}

describe('draft → season on a phone', () => {
  beforeEach(() => {
    // One column: the layout the between-rounds rectangle reads at mount.
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query === '(max-width: 940px)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
  })

  it('shows the line-up when the XI is complete, then opens the season with the play button in view', async () => {
    const { startDraftFlow } = await import('../src/gameFlow')
    const { saveDraftSnapshot } = await import('../src/persistence')
    const started = await startDraftFlow(solo, false)
    expect(saveDraftSnapshot({ config: solo, draft: started.draft, rosterDraft: started.rosterDraft }, null)).toBe(true)

    await renderApp('/play')
    await waitFor(() => expect(document.querySelector('.draft-screen .album-page')).toBeTruthy())
    expect(page.y).toBe(0)

    // The player scrolls down the album to pick, as on a 360px phone.
    for (let pick = 1; pick <= 10; pick += 1) {
      page.y = 836
      await signOne()
    }
    // Ten picks in: nothing has moved the page under the player's finger.
    expect(page.y).toBe(836)
    expect(broughtIntoView).toHaveLength(0)

    await signOne()
    // The last pick: the album leaves the page, and the screen comes back into view with the XI.
    const draftScreen = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.draft-screen.is-done')
      if (!node) throw new Error('The XI is not complete yet')
      return node
    })
    expect(broughtIntoView).toEqual([draftScreen])
    expect(draftScreen.querySelector('.album-page')).toBeNull()
    expect(draftScreen.querySelectorAll('.lineup-panel .slot-row')).toHaveLength(11)
    expect(draftScreen.querySelector('.lineup-panel .slot-name.empty')).toBeNull()

    // The acceptance case: the draft scrolled to its end, then "Start the season".
    page.y = 836
    page.scrollTo.mockClear()
    fireEvent.click(within(draftScreen).getByRole('button', { name: 'Start the season →' }))

    const play = await waitFor(() => {
      const node = document.querySelector<HTMLButtonElement>('.season-layout .play-primary')
      if (!node) throw new Error('The season is not on screen yet')
      return node
    }, { timeout: 20_000 })
    // The season opens at the top of the page, not where the draft was left.
    expect(page.y).toBe(0)
    expect(page.scrollTo).toHaveBeenLastCalledWith(0, 0)
    // Above the play button there is only the match column: no ad between the header and the button.
    const main = play.closest('.season-main')!
    expect(main.querySelector('.ad-slot')).toBeNull()
    expect([...main.children].map((node) => node.className)).toEqual(['match-card', 'match-card', 'season-actions play-stack'])
    const ad = document.querySelector('.season-layout .insert-season-pause')!
    expect(ad.parentElement?.classList.contains('season-side')).toBe(true)
    expect(play.compareDocumentPosition(ad) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }, 60_000)

  it('leaves a resumed complete XI where the page is: only the last pick moves it', async () => {
    const { startDraftFlow } = await import('../src/gameFlow')
    const { isDraftDone, eligibleSlotsFor, pickPlayer } = await import('../src/engine/draft')
    const { saveDraftSnapshot } = await import('../src/persistence')
    let draft = (await startDraftFlow(solo, false)).draft!
    while (!isDraftDone(draft)) {
      const player = draft.current.players.find((candidate) => eligibleSlotsFor(candidate, draft).length > 0)
      if (!player) throw new Error('The drawn squad has no player this XI can sign')
      draft = pickPlayer(draft, player, eligibleSlotsFor(player, draft)[0])
    }
    expect(saveDraftSnapshot({ config: solo, draft, rosterDraft: null }, null)).toBe(true)

    await renderApp('/play')
    await waitFor(() => expect(document.querySelector('.draft-screen.is-done')).toBeTruthy())
    expect(broughtIntoView).toHaveLength(0)
    expect(page.scrollTo).not.toHaveBeenCalled()
  }, 60_000)
})

describe('the App wiring', () => {
  it('opens a screen at its top, returns to the place on Back, and opens the Home at its top on "go home"', async () => {
    await renderApp('/')
    const openMenu = await screen.findByRole('button', { name: 'Open menu' })

    // Down the Home, then into the trophy room: it opens at its top.
    page.y = 1800
    fireEvent.click(openMenu)
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Trophies' }))
    await waitFor(() => expect(location.pathname).toBe('/trophies'))
    expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
    expect(page.y).toBe(0)

    // Back: the Home returns to where it was left.
    page.y = 250
    fireEvent.click(await screen.findByRole('button', { name: '← back' }))
    await waitFor(() => expect(location.pathname).toBe('/'))
    await waitFor(() => expect(page.y).toBe(1800))

    // Into the trophy room again, then "go home" from the header: a fresh start, at the top.
    fireEvent.click(await screen.findByRole('button', { name: 'Open menu' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Trophies' }))
    await waitFor(() => expect(location.pathname).toBe('/trophies'))
    expect(page.y).toBe(0)
    page.y = 300
    fireEvent.click(await screen.findByRole('button', { name: 'Back to home' }))
    await waitFor(() => expect(location.pathname).toBe('/'))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Trophy Room' })).toBeNull())
    expect(page.y).toBe(0)
  }, 30_000)
})
