// @vitest-environment jsdom
//
// The Jogar tab on the real App: the ranking its done Daily Challenge leads to, and the ad slot of
// the tab in the store app, which mounts the Home before it knows if the shell is on.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import { SEASON_7_EVE } from './season7'

const harness = vi.hoisted(() => ({
  native: false,
  // The answer about the flags the store app waits for at boot: held by a test, or there at once.
  flagsAnswer: null as Promise<void> | null,
}))

vi.mock('../src/remoteFlags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/remoteFlags')>()
  return { ...actual, remoteFlagsReady: (timeoutMs?: number) => harness.flagsAnswer ?? actual.remoteFlagsReady(timeoutMs) }
})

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
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false,
    renewsAt: null, provider: null, subscriptionActive: false, discordId: null, displayName: null,
    displayNameChangedAt: null, cloudEnabled: false, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: true }), verifyEmailCode: async () => ({ ok: true }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }),
  } as unknown as AuthValue
}

const FLAGS_OVERRIDE = '38-0:flags:override:v1'
// What the ranking screen keeps of the last visit of a visitor.
const RANKING_SELECTION = '38-0:ranking-selection'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  setLang('en')
  harness.native = false
  harness.flagsAnswer = null
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
  // A phone: the 640px query of the shell and of the flags.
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
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk; wait for the imports in flight; and only then the
  // reset, which would hide them from the wait.
  cleanup()
  await vi.dynamicImportSettled()
  history.replaceState(null, '', '/')
  document.documentElement.className = ''
  vi.restoreAllMocks()
  vi.resetModules()
})

/** Mounts the real App at `path` on a phone, as main.tsx does: the flags are asked for before the first render. */
async function renderApp(path: string, flags: Record<string, boolean> = { mobile_web_shell: true }) {
  localStorage.setItem(FLAGS_OVERRIDE, JSON.stringify(flags))
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }, { setPassNowForTests }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/remoteFlags'),
    import('../src/multiplayerPassLive'),
  ])
  setPassNowForTests(Date.parse(SEASON_7_EVE))
  await refreshRemoteFlags()
  return render(
    <AuthCtx.Provider value={guest()}>
      <App />
    </AuthCtx.Provider>,
  )
}

const jogarHero = () => waitFor(() => {
  const card = document.querySelector<HTMLElement>('#home-daily.jogar-hero')
  if (!card) throw new Error('The Jogar tab is not up')
  return card
})

const selectedMode = async () => {
  const modes = await screen.findByRole('tablist', { name: 'Ranking mode' })
  return within(modes).getAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true')?.querySelector('.ranking-mode-name')?.textContent
}

describe('the ranking the done Daily Challenge leads to', () => {
  it('is the one of the Daily for a player who saw the multiplayer ranking last', async () => {
    localStorage.setItem(RANKING_SELECTION, JSON.stringify({ mode: 'multiplayer' }))
    const [{ recordDailyPlay }, { groupForDaily, todaysChallenge }] = await Promise.all([
      import('../src/persistence'),
      import('../src/engine/daily'),
    ])
    const challenge = todaysChallenge(groupForDaily('selecoes', 'worldcup'), Date.now())
    recordDailyPlay(challenge.group, challenge.dayIndex, null)
    await renderApp('/')
    fireEvent.click(within(await jogarHero()).getByRole('button', { name: /see the ranking/ }))
    expect(await selectedMode()).toBe('Daily Challenge')
  })

  it('while the ranking opened by its address still starts where that player left it', async () => {
    localStorage.setItem(RANKING_SELECTION, JSON.stringify({ mode: 'multiplayer' }))
    await renderApp('/ranking')
    expect(await selectedMode()).toBe('Multiplayer')
  })
})

describe('the ad slot of the Jogar tab', () => {
  it('is there in the store app when the Home mounted before the answer about the flags', async () => {
    harness.native = true
    let answer: () => void = () => {}
    harness.flagsAnswer = new Promise((resolve) => { answer = resolve })
    await renderApp('/', { app_shell: true })
    // Under the boot loader of the store build: the Home is up, and the shell is not decided yet.
    await waitFor(() => expect(document.querySelector('main.h1a-page #home-daily')).not.toBeNull())
    expect(document.querySelector('.app-tabbar')).toBeNull()
    await act(async () => { answer() })
    await jogarHero()
    expect([...document.querySelectorAll('.jogar-page .h1a-insert')].map((ad) => ad.className)).toEqual(['h1a-insert is-rectangleLower'])
  })

  it('is there on the site, on a phone that opens the Home upright', async () => {
    await renderApp('/')
    await jogarHero()
    expect([...document.querySelectorAll('.jogar-page .h1a-insert')].map((ad) => ad.className)).toEqual(['h1a-insert is-rectangleLower'])
  })
})
