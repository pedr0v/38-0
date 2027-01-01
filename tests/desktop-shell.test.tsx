// @vitest-environment jsdom
//
// The desktop shell on the real App (desktop rework, D1): the side rail in place of the site
// header, from 1024px, behind `desktop_shell`. jsdom has no layout, so the grid, the sticky rail,
// the widths (1024, 1280, 1440) and the layout shift of the first paint are measured in a browser
// in the PR; here the window width is a number the tests set.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { SEASON_7_DAY, SEASON_7_EVE } from './season7'

const harness = vi.hoisted(() => ({
  native: false,
  adHolds: 0,
  flagReads: [] as string[],
}))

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

// The site shows ads on this host, and the test counts the holds of the floating formats.
vi.mock('../src/ads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ads')>()),
  adsAllowedOnHost: () => true,
  holdFloatingAds: () => {
    harness.adHolds += 1
    return () => { harness.adHolds -= 1 }
  },
}))

// Which flags the page read: a read is what PostHog counts as an exposure.
vi.mock('../src/remoteFlags', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/remoteFlags')>()
  return {
    ...original,
    remoteFlag: (key: Parameters<typeof original.remoteFlag>[0]) => {
      harness.flagReads.push(key)
      return original.remoteFlag(key)
    },
  }
})

// The Home's Daily card reads the names of an unscheduled duel, today's and yesterday's, from the
// squad pools: lazy chunks that are hundreds of squad files to the test runner, asked for again by
// every mount and awaited by no test. No test here reads those names, so a duel has the names of its
// plan or none (the card then shows the competition in their place), and no pool is loaded for the
// Home. The draft of the campaign test loads its own pool and waits for it.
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

// The window: its width answers the two queries of usePhoneLayout, and a resize tells who listens.
let width = 1440
const mediaListeners = new Map<string, Set<() => void>>()
const mediaMatches = (query: string) => {
  const bound = /^\((max|min)-width: (\d+)px\)$/.exec(query)
  if (!bound) return false
  return bound[1] === 'max' ? width <= Number(bound[2]) : width >= Number(bound[2])
}
function resizeTo(next: number) {
  act(() => {
    width = next
    for (const listeners of mediaListeners.values()) for (const listener of [...listeners]) listener()
  })
}

const FLAGS_OVERRIDE = '38-0:flags:override:v1'

// From the day season 7 starts, the notice of the Passport miles counts as one unread alert of the
// rail. The tests run on the eve, so that day changes nothing here; the test of the notice says its
// own moment before it mounts the App.
let passMoment = SEASON_7_EVE

beforeEach(() => {
  passMoment = SEASON_7_EVE
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  setLang('en')
  width = 1440
  mediaListeners.clear()
  harness.native = false
  harness.adHolds = 0
  harness.flagReads = []
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    get matches() { return mediaMatches(query) },
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (!mediaListeners.has(query)) mediaListeners.set(query, new Set())
      mediaListeners.get(query)!.add(listener as () => void)
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      mediaListeners.get(query)?.delete(listener as () => void)
    },
    dispatchEvent: () => false,
  }))
})

afterEach(async () => {
  // The real App asks for lazy chunks as it renders (the Home, the squad pool of the Daily card).
  // One still in flight when the file ends makes vitest exit 1 with every test green
  // (EnvironmentTeardownError). So: unmount, when nothing can ask for another chunk; wait for the
  // imports in flight; and only then the reset, which would hide them from the wait.
  cleanup()
  await vi.dynamicImportSettled()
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
  setPassNowForTests(Date.parse(passMoment))
  await refreshRemoteFlags()
  return render(
    <AuthCtx.Provider value={guest()}>
      <App />
    </AuthCtx.Provider>,
  )
}

// The Daily card of the Home: the hero of the Jogar tab beside the rail (D3), the card of the site off it.
const homeIsUp = () => waitFor(() => expect(document.getElementById('home-daily')).not.toBeNull(), { timeout: 10_000 })
const rail = () => screen.findByRole('navigation', { name: 'Main navigation' })
const railLink = async (name: string) => within(await rail()).getByRole('link', { name })
const currentTab = () => document.querySelector('.app-rail-item[aria-current="page"]')?.getAttribute('data-tab') ?? null
const htmlClasses = () => [...document.documentElement.classList].sort().join(' ')
const pageBack = () => document.querySelector<HTMLButtonElement>('.app-page-back')

describe('with desktop_shell off nothing changes', () => {
  it('draws the rail with no answer about the flag (a first visit): on by default since 24/11', async () => {
    await renderApp('/')
    expect(await rail()).toBeTruthy()
    expect(document.querySelector('.site-header')).toBeNull()
    expect(htmlClasses()).toContain('app-shell-rail')
  })

  it('keeps the site header, the footer and the four ad units of the Home on a desktop', async () => {
    // The flag is on by default (24/11): off is an answer.
    await renderApp('/', { desktop_shell: false })
    await homeIsUp()
    expect(document.querySelector('.site-header')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Open menu' })).toBeTruthy()
    expect(document.querySelector('.app-rail')).toBeNull()
    expect(document.querySelector('.app-page-head')).toBeNull()
    expect(document.querySelector('.app')?.className).toBe('app')
    expect(document.querySelector('.app')?.hasAttribute('tabindex')).toBe(false)
    expect(htmlClasses()).toBe('')
    for (const unit of ['band', 'billboard', 'rail', 'leaderboard']) {
      expect(document.querySelector(`.insert-home-${unit}`), unit).not.toBeNull()
    }
    expect(harness.adHolds).toBe(0)
  })

  it('keeps the site from 641 to 1023px as it is, whatever the flags say, and never reads them there', async () => {
    width = 1023
    await renderApp('/ranking', { desktop_shell: true, mobile_web_shell: true })
    expect(await screen.findByRole('heading', { name: /^Ranking$/i })).toBeTruthy()
    expect(document.querySelector('.site-header')).not.toBeNull()
    expect(document.querySelector('.footer-links')).not.toBeNull()
    expect(screen.getByRole('button', { name: '← back' })).toBeTruthy()
    expect(document.querySelector('.app-rail')).toBeNull()
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.querySelector('.app')?.className).toBe('app')
    expect(htmlClasses()).toBe('')
    // No read, no exposure: PostHog counts only the visitors who could get the rail.
    expect(harness.flagReads).toEqual([])
  })

  it('never gives the rail to the store app, on a tablet as wide as a desktop', async () => {
    harness.native = true
    await renderApp('/ranking', { desktop_shell: true })
    expect(await screen.findByRole('heading', { name: /^Ranking$/i })).toBeTruthy()
    await waitFor(() => expect(document.querySelector('.app-header')).not.toBeNull())
    expect(document.querySelector('.app-rail')).toBeNull()
    expect(htmlClasses()).toBe('app-shell')
    // At 1180x820 the club editor's tabs don't stick, and the header is what stays over the page:
    // focus clearance counts it as a cover, so Shift+Tab leaves no focus ring under it (tests/focus-clearance.test.ts).
    expect(document.querySelector('.app-header')?.hasAttribute('data-focus-cover')).toBe(true)
  })
})

describe('the site from 1024px with desktop_shell', () => {
  it('shows the side rail in place of the site header and the menu, and keeps the footer', async () => {
    width = 1024
    await renderApp('/', { desktop_shell: true })
    await homeIsUp()
    const nav = await rail()
    // The same four tabs as the tab bar, as links with the addresses of their first screens.
    expect(within(nav).getAllByRole('link').map((link) => [link.getAttribute('aria-label'), link.getAttribute('href')])).toEqual([
      ['38-0, home', '/'],
      ['Play', '/'],
      ['Multi', '/multi'],
      ['Passport', '/passaporte'],
      ['Profile', '/multi/profile'],
    ])
    expect(currentTab()).toBe('play')
    expect(within(nav).getByRole('button', { name: 'Alerts' }).getAttribute('aria-expanded')).toBe('false')
    expect(within(nav).getByRole('button', { name: 'Sign in or create account' })).toBeTruthy()
    // The order of the keyboard: past the rail first, then the logo, the tabs, the alerts, the account.
    expect([...nav.querySelectorAll('a, button')].map((el) => el.className.split(' ')[0])).toEqual([
      'app-rail-skip', 'app-rail-logo', 'app-rail-item', 'app-rail-item', 'app-rail-item', 'app-rail-item', 'app-rail-item', 'app-rail-signin',
    ])

    expect(document.querySelector('.site-header')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open menu' })).toBeNull()
    expect(document.querySelector('.site-header-member')).toBeNull()
    expect(document.querySelector('.app-header')).toBeNull()
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.querySelector('.app-large-title')).toBeNull()
    expect(pageBack()).toBeNull()
    expect(document.querySelector('.app')?.className).toBe('app app-shell-on app-shell-rail')
    expect(htmlClasses()).toBe('app-shell app-shell-rail')
    // The rail is a sibling of the page, before it: the grid of the shell places the two.
    expect(nav.nextElementSibling).toBe(document.querySelector('.app'))

    // The links of the site stay at the end of the page.
    expect(document.querySelector('.h1a-footer-site')).not.toBeNull()
    expect(screen.getByRole('link', { name: 'About' })).toBeTruthy()

    // The desktop keeps every format of AdSense: nothing is held. The rail ends above the strip of
    // the anchor ad on a page that may show it.
    expect(harness.adHolds).toBe(0)
    expect(nav.classList.contains('has-anchor-zone')).toBe(true)
  }, 30_000)

  it('has no strip for the anchor ad with paper_insert_estalo on: the page loads no AdSense', async () => {
    await renderApp('/', { desktop_shell: true, paper_insert_estalo: true })
    await homeIsUp()
    expect(document.querySelector('.app-rail')!.classList.contains('has-anchor-zone')).toBe(false)
  }, 30_000)

  it('shows three ad units on the Home: the band, the half page and the band again at the end', async () => {
    // The half page shows from 1024px beside the rail (the site starts it at 1100px); the leaderboard
    // and the billboard leave (desktop rework, D3).
    width = 1024
    await renderApp('/', { desktop_shell: true })
    await homeIsUp()
    expect([...document.querySelectorAll('.home-dashboard-screen .h1a-insert')].map((slot) => slot.className))
      .toEqual(['h1a-insert is-railBand', 'h1a-insert is-rail', 'h1a-insert is-railBand is-end'])
    expect(document.querySelectorAll('.insert-home-band')).toHaveLength(2)
    expect(document.querySelectorAll('.insert-home-rail')).toHaveLength(1)
    expect(document.querySelector('.insert-home-leaderboard, .insert-home-billboard')).toBeNull()
    expect(document.querySelectorAll('.home-dashboard-screen .ad-slot')).toHaveLength(3)
  }, 30_000)

  it('keeps one stack per tab, with the way back at the head of the page, and the footer on every page', async () => {
    await renderApp('/', { desktop_shell: true })
    await homeIsUp()

    fireEvent.click(await railLink('Profile'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
    expect(location.pathname).toBe('/multi/profile')
    expect(currentTab()).toBe('profile')
    expect(pageBack()).toBeNull()
    // The tab keeps its help links in its right column, and the footer under it says the fan game
    // note once.
    expect(document.querySelector('.perfil-desk-aside [aria-labelledby="perfil-help-title"] a')).not.toBeNull()
    expect(document.querySelector('.app-hub-note')).toBeNull()
    expect(document.querySelectorAll('.footer-note')).toHaveLength(1)
    expect(document.querySelector('.footer-links')).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^Trophies/ }))
    expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
    expect(location.pathname).toBe('/trophies')
    expect(currentTab()).toBe('profile')
    // The screen's own back link gave way to the one of the shell, with the name of where it goes.
    expect(screen.queryByRole('button', { name: '← back' })).toBeNull()
    const back = await screen.findByRole('button', { name: 'Back to Profile' })
    expect(back.className).toBe('app-page-back')
    expect(back.textContent).toBe('Profile')
    expect(document.querySelector('.footer-links')).not.toBeNull()

    fireEvent.click(back)
    await waitFor(() => expect(location.pathname).toBe('/multi/profile'))
    await waitFor(() => expect(pageBack()).toBeNull())

    // The history of the browser walks the same tabs.
    act(() => history.back())
    await homeIsUp()
    expect(currentTab()).toBe('play')
  }, 30_000)

  it('leaves a click with a modifier key to the browser, so a tab opens in a new window', async () => {
    await renderApp('/', { desktop_shell: true })
    await homeIsUp()
    const link = await railLink('Passport')
    // dispatchEvent answers false when the click was cancelled.
    expect(fireEvent.click(link, { metaKey: true })).toBe(true)
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true)
    expect(fireEvent.click(link, { button: 1 })).toBe(true)
    expect(location.pathname).toBe('/')
    expect(currentTab()).toBe('play')
    expect(fireEvent.click(link)).toBe(false)
    await waitFor(() => expect(location.pathname).toBe('/passaporte'))
    expect(currentTab()).toBe('passport')
  }, 30_000)

  it('opens the alerts as a popover beside the rail, and gives the focus back on Escape', async () => {
    await renderApp('/', { desktop_shell: true })
    await homeIsUp()
    const alerts = within(await rail()).getByRole('button', { name: 'Alerts' })
    alerts.focus()
    fireEvent.click(alerts)
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' })
    expect(dialog.closest('.overlay-sheet')?.classList.contains('overlay-sheet--popover')).toBe(true)
    expect(alerts.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull())
    expect(alerts.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(alerts)
  }, 30_000)

  it('switches the tab with one click on the rail while the alerts are open, and closes them with their own button', async () => {
    await renderApp('/', { desktop_shell: true })
    await homeIsUp()
    const alerts = within(await rail()).getByRole('button', { name: 'Alerts' })
    const dialog = () => screen.queryByRole('dialog', { name: 'Notifications' })

    fireEvent.click(alerts)
    await screen.findByRole('dialog', { name: 'Notifications' })
    fireEvent.click(alerts)
    await waitFor(() => expect(dialog()).toBeNull())
    expect(alerts.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(alerts)
    await screen.findByRole('dialog', { name: 'Notifications' })
    fireEvent.click(await railLink('Multi'))
    await waitFor(() => expect(location.pathname).toBe('/multi'))
    await waitFor(() => expect(currentTab()).toBe('multi'))
    expect(dialog()).toBeNull()
    expect(alerts.getAttribute('aria-expanded')).toBe('false')
  }, 30_000)

  it('counts the notice of the Passport miles in the alerts, and opens the Passport tab from the popover', async () => {
    passMoment = SEASON_7_DAY
    await renderApp('/', { desktop_shell: true })
    await homeIsUp()
    // A screen above the root of another tab: Profile › Trophies.
    fireEvent.click(await railLink('Profile'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Profile' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Trophies/ }))
    expect(await screen.findByRole('heading', { name: 'Trophy Room' })).toBeTruthy()
    expect(pageBack()?.textContent).toBe('Profile')

    // The notice is the one unread alert of a visitor.
    const alerts = within(await rail()).getByRole('button', { name: 'Alerts, 1 new' })
    expect(alerts.querySelector('.app-shell-badge')?.textContent).toBe('1')
    fireEvent.click(alerts)
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' })
    expect(dialog.closest('.overlay-sheet')?.classList.contains('overlay-sheet--popover')).toBe(true)
    const notice = within(dialog).getByText('The Passport now has miles').closest('article') as HTMLElement
    expect(notice.classList.contains('is-unread')).toBe(true)

    // Its button closes the popover and switches to the Passport tab, at its root: nothing is piled
    // on the tab that was on view.
    fireEvent.click(within(notice).getByRole('button', { name: 'See my Passport →' }))
    await waitFor(() => expect(location.pathname).toBe('/passaporte'))
    await waitFor(() => expect(currentTab()).toBe('passport'))
    expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull()
    expect(pageBack()).toBeNull()
    // The center opened with the notice in it: the alert is read.
    await waitFor(() => expect(within(document.querySelector<HTMLElement>('.app-rail')!).getByRole('button', { name: 'Alerts' })).toBeTruthy())
    expect(document.querySelector('.app-rail-notices .app-shell-badge')).toBeNull()

    // Back of the browser returns to the tab the notice was opened on, with its stack as it was.
    act(() => history.back())
    await waitFor(() => expect(location.pathname).toBe('/trophies'))
    await waitFor(() => expect(currentTab()).toBe('profile'))
    expect(pageBack()?.textContent).toBe('Profile')
  }, 30_000)

  it('takes the keyboard past the rail to the page', async () => {
    await renderApp('/', { desktop_shell: true })
    await homeIsUp()
    const skip = within(await rail()).getByRole('button', { name: 'Skip to content' })
    fireEvent.click(skip)
    const page = document.querySelector<HTMLElement>('.app')
    expect(page?.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(page)
  }, 30_000)

  it('trades the rail for the site header below 1024px and for the tab bar on a phone, on the same screen', async () => {
    await renderApp('/ranking', { desktop_shell: true, mobile_web_shell: true })
    const heading = await screen.findByRole('heading', { name: /^Ranking$/i })
    await rail()
    expect(currentTab()).toBe('passport')
    expect(pageBack()?.textContent).toBe('Passport')

    resizeTo(1023)
    expect(document.querySelector('.app-rail')).toBeNull()
    expect(document.querySelector('.site-header')).not.toBeNull()
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.querySelector('.app')?.className).toBe('app')
    expect(htmlClasses()).toBe('')
    expect(screen.getByRole('button', { name: '← back' })).toBeTruthy()

    resizeTo(390)
    expect(document.querySelector('.app-tabbar')).not.toBeNull()
    expect(document.querySelector('.app-header')).not.toBeNull()
    expect(document.querySelector('.app-rail')).toBeNull()
    expect(document.querySelector('.site-header')).toBeNull()
    expect(htmlClasses()).toBe('app-shell')
    // The tab bar holds the floating formats of AdSense; the rail does not.
    expect(harness.adHolds).toBe(1)

    resizeTo(1024)
    await rail()
    expect(document.querySelector('.app-tabbar')).toBeNull()
    expect(document.querySelector('.app-header')).toBeNull()
    expect(htmlClasses()).toBe('app-shell app-shell-rail')
    expect(currentTab()).toBe('passport')
    expect(pageBack()?.textContent).toBe('Passport')
    expect(harness.adHolds).toBe(0)
    // The screen was never taken down: the same heading is on the page.
    expect(heading.isConnected).toBe(true)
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

describe('immersive screens beside the rail', () => {
  it('folds the rail to its icons in a campaign, and prints the way out at the head of the page', async () => {
    const { startDraftFlow } = await import('../src/gameFlow')
    const { saveDraftSnapshot } = await import('../src/persistence')
    const started = await startDraftFlow(solo, false)
    expect(saveDraftSnapshot({ config: solo, draft: started.draft, rosterDraft: started.rosterDraft }, null)).toBe(true)

    await renderApp('/play', { desktop_shell: true })
    await waitFor(() => expect(document.querySelector('.draft-screen .album-page')).toBeTruthy())
    // The rail never leaves on a desktop.
    await rail()
    expect(currentTab()).toBe('play')
    expect(htmlClasses()).toBe('app-shell app-shell-rail app-shell-rail-compact')
    const leave = await screen.findByRole('button', { name: 'Leave the campaign' })
    expect(leave.className).toBe('app-page-back')
    expect(leave.textContent).toBe('Leave the campaign')

    // In the shell the question is the confirmation sheet (src/confirm.ts), not the browser's confirm().
    const confirm = vi.spyOn(window, 'confirm')
    fireEvent.click(leave)
    let sheet = await screen.findByRole('dialog', { name: 'Abandon the campaign and go back to the start?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep playing' }))
    await waitFor(() => expect(document.querySelector('.confirm-sheet')).toBeNull())
    expect(document.querySelector('.draft-screen')).not.toBeNull()

    fireEvent.click(leave)
    sheet = await screen.findByRole('dialog', { name: 'Abandon the campaign and go back to the start?' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Abandon the campaign' }))
    await homeIsUp()
    expect(confirm).not.toHaveBeenCalled()
    expect(location.pathname).toBe('/')
    expect(htmlClasses()).toBe('app-shell app-shell-rail')
    expect(pageBack()).toBeNull()
  }, 60_000)
})

describe('the ad units of the Home', () => {
  it('beside the rail: the band in the first screen, the half page and the band at the end; no leaderboard', async () => {
    const { homeAdLayoutAtMount, homeAdPlacements } = await import('../src/components/home/homeAdLayout')
    // The band is 728px wide below a 1240px window and 970px from there (desktop rework, D3).
    width = 1024
    expect(homeAdLayoutAtMount(true)).toBe('rail')
    width = 1239
    expect(homeAdLayoutAtMount(true)).toBe('rail')
    width = 1240
    expect(homeAdLayoutAtMount(true)).toBe('rail-wide')
    expect(homeAdPlacements('rail')).toEqual({ band: 'railBand', lead: null, rail: true, lower: 'railBand' })
    expect(homeAdPlacements('rail-wide')).toEqual({ band: 'railBandWide', lead: null, rail: true, lower: 'railBandWide' })
    // Without the rail the layouts of the site are the ones it had.
    expect(homeAdPlacements('desktop')).toEqual({ band: 'band', lead: 'billboard', rail: true, lower: 'leaderboard' })
    expect(homeAdPlacements('tablet')).toEqual({ band: 'band', lead: 'billboard', rail: false, lower: 'leaderboard' })
    expect(homeAdPlacements('mobile')).toEqual({ band: 'band', lead: 'rectangle', rail: false, lower: 'rectangleLower' })
  })
})
