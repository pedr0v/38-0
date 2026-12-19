// @vitest-environment jsdom
//
// Mobile rework, phase 2, on the real App: the "leave the campaign" question and the club notices
// on the Home, with the app shell on and off. The pieces are in tests/app-shell-sheets.test.tsx
// (the confirmation sheet) and tests/app-shell-notices.test.tsx (Notificações). The harness is the
// one of tests/app-shell.test.tsx: the flags are forced through their localStorage override.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { RecordEntry } from '../src/records'
import type { GameConfig } from '../src/screens/Home'
import { SEASON_7_DAY, SEASON_7_EVE } from './season7'

type NativeListener = (payload: { canGoBack?: boolean; url?: string }) => void

const HOUR = 3_600_000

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
  sheets: [] as [string, string | undefined][],
  weekend: { event: null as unknown, rows: [], error: false, loaded: true, watchCode: null, rotation: null, open: false },
  promos: [] as unknown[],
}))

vi.mock('../src/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/native')>()),
  isNativeApp: () => harness.native,
  isNativeExperience: () => harness.native,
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

vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackSheetOpen: (sheet: string, surface?: string) => { harness.sheets.push([sheet, surface]) },
}))

// The Weekend League as the server reports it: the tests say if an edition is open.
vi.mock('../src/weekendLeague', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/weekendLeague')>()),
  useWeekendLeague: () => harness.weekend,
}))

// The Brazilian website with its rails on, where the Black Friday sells. Never in the store apps.
vi.mock('../src/billing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/billing')>()),
  isBrazilBillingHost: () => true,
  asaasCardOffersAvailable: () => true,
  wooviPixAvailable: () => true,
  fetchMembershipPromoStatus: async () => harness.promos,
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
    paidResolved: true,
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

// The width of the window: `phone` answers the 640px query of usePhoneLayout and of the flags.
let phone = false
const FLAGS_OVERRIDE = '38-0:flags:override:v1'

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  setLang('en')
  phone = false
  passMoment = SEASON_7_EVE
  harness.native = false
  harness.sheets = []
  harness.weekend = { event: null, rows: [], error: false, loaded: true, watchCode: null, rotation: null, open: false }
  harness.promos = []
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: phone && query === '(max-width: 640px)',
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
  harness.listeners.clear()
  harness.exitApp.mockClear()
  harness.addListener.mockClear()
  history.replaceState(null, '', '/')
  document.documentElement.className = ''
  vi.restoreAllMocks()
  vi.resetModules()
})

// The moment the notice of the Passport miles reads (src/passMilesNotice.ts). From the first day of
// season 7 until season 8 it is one more unread notification of the bell, on the site and in the
// store apps. The tests about the other notices run on the eve, so they count only their own; the
// ones about the bell of season 7 say so.
let passMoment = SEASON_7_EVE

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
  // Module state of the graph the App comes from, which afterEach resets.
  setPassNowForTests(Date.parse(passMoment))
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
const hardwareBack = () => act(() => { harness.listeners.get('backButton')?.({ canGoBack: true }) })
/** Lets the effects, a claim and what follows them settle. */
const settle = (ms = 60) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })

// Home → Brasileirão Clássico › Pontos Corridos, as tests/app-shell.test.tsx starts it.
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

/** A draft in progress, saved as the game saves it: the App resumes it at /play. */
async function draftInProgress() {
  const { startDraftFlow } = await import('../src/gameFlow')
  const { saveDraftSnapshot } = await import('../src/persistence')
  const started = await startDraftFlow(solo, false)
  expect(saveDraftSnapshot({ config: solo, draft: started.draft, rosterDraft: started.rosterDraft }, null)).toBe(true)
}
const savedDraft = async () => (await import('../src/persistence')).loadDraftSnapshot(null)
const draftIsUp = () => waitFor(() => expect(document.querySelector('.draft-screen .album-page')).toBeTruthy())

const QUESTION = 'Abandon the campaign and go back to the start?'

describe('leaving a campaign with the shell off', () => {
  it('asks the browser, with the same text, from the header and from the menu', async () => {
    await draftInProgress()
    await renderApp('/play')
    await draftIsUp()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)

    // The logo of the site header: the player keeps the campaign, nothing moves.
    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }))
    expect(confirm.mock.calls).toEqual([[QUESTION]])
    expect(document.querySelector('.draft-screen')).not.toBeNull()
    expect(document.querySelector('.confirm-sheet')).toBeNull()

    // A Home section of the ≡ menu goes through the same question.
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    fireEvent.click(await screen.findByRole('button', { name: /^Daily Challenge/ }))
    expect(confirm.mock.calls).toEqual([[QUESTION], [QUESTION]])
    expect(document.querySelector('.draft-screen')).not.toBeNull()
    expect(await savedDraft()).not.toBeNull()

    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }))
    await homeIsUp()
    expect(confirm).toHaveBeenCalledTimes(3)
    expect(location.pathname).toBe('/')
    expect(await savedDraft()).toBeNull()
    expect(harness.sheets).toEqual([])
  }, 60_000)

  it('asks the browser in the store app with the flag off too', async () => {
    harness.native = true
    await draftInProgress()
    await renderApp('/play', { app_shell: false })
    await draftIsUp()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    fireEvent.click(screen.getByRole('button', { name: 'Back to home' }))
    expect(confirm.mock.calls).toEqual([[QUESTION]])
    expect(document.querySelector('.confirm-sheet')).toBeNull()
    expect(document.querySelector('.draft-screen')).not.toBeNull()
  }, 60_000)
})

describe('leaving a campaign in the app shell', () => {
  beforeEach(() => {
    harness.native = true
  })

  it('asks in a sheet: keeping the campaign changes nothing, abandoning it opens the Home', async () => {
    await draftInProgress()
    await renderApp('/play', { app_shell: true })
    await draftIsUp()
    const confirm = vi.spyOn(window, 'confirm')
    const close = await screen.findByRole('button', { name: 'Leave the campaign' })

    fireEvent.click(close)
    let sheet = await screen.findByRole('dialog', { name: QUESTION })
    expect(sheet.classList.contains('confirm-sheet')).toBe(true)
    expect(within(sheet).getAllByRole('button').map((button) => [button.textContent, button.className])).toEqual([
      ['Abandon the campaign', 'btn red'],
      ['Keep playing', 'btn ghost'],
    ])
    expect(harness.sheets).toEqual([['confirm', 'draft']])
    // The question is on screen and the campaign is untouched under it.
    expect(document.querySelector('.draft-screen')).not.toBeNull()
    expect(await savedDraft()).not.toBeNull()

    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep playing' }))
    await waitFor(() => expect(document.querySelector('.confirm-sheet')).toBeNull())
    expect(document.querySelector('.draft-screen')).not.toBeNull()
    expect(location.pathname).toBe('/play')
    expect(await savedDraft()).not.toBeNull()

    fireEvent.click(close)
    sheet = await screen.findByRole('dialog', { name: QUESTION })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Abandon the campaign' }))
    await homeIsUp()
    expect(await screen.findByRole('navigation', { name: 'Main navigation' })).toBeTruthy()
    expect(location.pathname).toBe('/')
    expect(document.querySelector('.confirm-sheet')).toBeNull()
    expect(await savedDraft()).toBeNull()
    expect(confirm).not.toHaveBeenCalled()
  }, 60_000)

  it('closes the question alone on the Android back button, and on Back of the browser', async () => {
    await draftInProgress()
    await renderApp('/play', { app_shell: true })
    await draftIsUp()
    const close = await screen.findByRole('button', { name: 'Leave the campaign' })

    fireEvent.click(close)
    await screen.findByRole('dialog', { name: QUESTION })
    await hardwareBack()
    await waitFor(() => expect(document.querySelector('.confirm-sheet')).toBeNull())
    // The button was the answer "no": the campaign stays and the app does not close.
    expect(document.querySelector('.draft-screen')).not.toBeNull()
    expect(harness.exitApp).not.toHaveBeenCalled()
    expect(await savedDraft()).not.toBeNull()

    fireEvent.click(close)
    await screen.findByRole('dialog', { name: QUESTION })
    act(() => { window.dispatchEvent(new PopStateEvent('popstate', { state: history.state })) })
    await waitFor(() => expect(document.querySelector('.confirm-sheet')).toBeNull())
    expect(await savedDraft()).not.toBeNull()
  }, 60_000)
})

// ───────────── the club notices on the Home ─────────────

/** An edition open now. */
function openWeekend() {
  const now = Date.now()
  harness.weekend = {
    event: {
      id: 'weekend-20261120', starts_at: new Date(now - HOUR).toISOString(), ends_at: new Date(now + 24 * HOUR).toISOString(),
      patron_cutoff_at: new Date(now - HOUR).toISOString(), points_multiplier: 1, multiplier_starts_at: null, settled_at: null,
      champion_pix_brl: null, edition_theme: null,
    },
    rows: [], error: false, loaded: true, watchCode: null, rotation: null, open: true,
  }
}

function openBlackFriday() {
  const window48h = { startsAt: new Date(Date.now() - HOUR).toISOString(), endsAt: new Date(Date.now() + 48 * HOUR).toISOString() }
  harness.promos = [
    { key: 'black-2026-member-annual', tier: 'member', amountBrl: 59, remaining: 999_000, active: true, ...window48h },
    { key: 'black-2026-patron-annual', tier: 'patron', amountBrl: 179, remaining: 999_000, active: true, ...window48h },
  ]
}

/** The player has finished a campaign on this device: the Black Friday notice waits for that. */
async function finishedCampaign() {
  const entry: RecordEntry = {
    teamName: 'Meu Esquadrão', mode: 'worldcup', league: 'worldcup', w: 5, d: 1, l: 1, outcome: 'ELIMINADO',
    date: '2026-11-17', streak: 3, games: 7,
  }
  ;(await import('../src/records')).saveRecord(entry, null)
}

const bell = () => document.querySelector<HTMLButtonElement>('.app-header-icon')

describe('the club notices with the shell off', () => {
  it('opens the Weekend League notice by itself on the Home of the site', async () => {
    openWeekend()
    await renderApp('/')
    await homeIsUp()
    const dialog = await screen.findByRole('dialog', { name: /Weekend\s+League/ })
    expect(dialog.classList.contains('weekend-notice')).toBe(true)
    expect(localStorage.getItem('weekend-20261120:guest')).toBe('seen')
  }, 60_000)

  it('opens it by itself in the store app with the flag off too', async () => {
    harness.native = true
    openWeekend()
    await renderApp('/', { app_shell: false })
    await homeIsUp()
    expect(await screen.findByRole('dialog', { name: /Weekend\s+League/ })).toBeTruthy()
    expect(localStorage.getItem('weekend-20261120:guest')).toBe('seen')
  }, 60_000)

  it('opens the Black Friday notice by itself on the site, on a phone too', async () => {
    phone = true
    openBlackFriday()
    await finishedCampaign()
    // The shell of the phone is on by default (24/11): off is an answer.
    await renderApp('/', { mobile_web_shell: false })
    await homeIsUp()
    expect(await screen.findByRole('dialog', { name: 'Black Friday 38-0' })).toBeTruthy()
    expect(localStorage.getItem('black-friday-2026:guest')).toBe('seen')
  }, 60_000)
})

describe('the club notices in the app shell', () => {
  it('opens no notice on the Home of the store app: the bell counts it, and Notificações shows it', async () => {
    harness.native = true
    openWeekend()
    await renderApp('/', { app_shell: true })
    await homeIsUp()
    await waitFor(() => expect(bell()?.getAttribute('aria-label')).toBe('Notifications, 1 new'))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('dialog')).toBeNull()
    expect(localStorage.getItem('weekend-20261120:guest')).toBeNull()
    expect(bell()?.querySelector('.app-shell-badge')?.textContent).toBe('1')

    // The item, unread, in Notificações.
    fireEvent.click(bell() as HTMLButtonElement)
    const center = await screen.findByRole('dialog', { name: 'Notifications' })
    const unread = center.querySelector('article.is-unread') as HTMLElement
    expect(unread.querySelector('h4')?.textContent).toBe('Weekend League')
    expect(unread.querySelector('.club-notice-new')?.textContent).toBe('NEW')

    // Opened there: the notice, its receipt, and the bell goes down.
    fireEvent.click(within(unread).getByRole('button', { name: 'Open League announcement →' }))
    const notice = await screen.findByRole('dialog', { name: /Weekend\s+League/ })
    expect(localStorage.getItem('weekend-20261120:guest')).toBe('seen')
    fireEvent.click(within(notice).getByRole('button', { name: 'Not now, let’s play' }))
    const back = await screen.findByRole('dialog', { name: 'Notifications' })
    expect(back.querySelector('article.is-unread')).toBeNull()
    fireEvent.click(within(back).getByRole('button', { name: 'Close notifications' }))
    await waitFor(() => expect(bell()?.getAttribute('aria-label')).toBe('Notifications'))
    // Back on the Home with the centre closed: still nothing opens by itself.
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
  }, 60_000)

  it('counts the notice of the Passport miles beside a club notice during season 7, in the store app too', async () => {
    passMoment = SEASON_7_DAY
    harness.native = true
    openWeekend()
    await renderApp('/', { app_shell: true })
    await homeIsUp()
    await waitFor(() => expect(bell()?.getAttribute('aria-label')).toBe('Notifications, 2 new'))
    await settle()
    // The miles are a line of Notificações, never a dialog: nothing opens by itself.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('dialog')).toBeNull()
    expect(bell()?.querySelector('.app-shell-badge')?.textContent).toBe('2')
    expect(localStorage.getItem('pass-miles-2026-11:guest')).toBeNull()

    // Both unread in Notificações. Opening it is the showing of the miles: the device keeps the receipt.
    fireEvent.click(bell() as HTMLButtonElement)
    const center = await screen.findByRole('dialog', { name: 'Notifications' })
    expect(Array.from(center.querySelectorAll('article.is-unread h4')).map((title) => title.textContent)).toEqual([
      'The Passport now has miles',
      'Weekend League',
    ])
    expect(localStorage.getItem('pass-miles-2026-11:guest')).toBe('seen')
    expect(localStorage.getItem('weekend-20261120:guest')).toBeNull()

    // Closed: the miles are read, and the League, not opened, still counts.
    fireEvent.click(within(center).getByRole('button', { name: 'Close notifications' }))
    await waitFor(() => expect(bell()?.getAttribute('aria-label')).toBe('Notifications, 1 new'))
  }, 60_000)

  it('opens no Black Friday notice on the site with the shell: the item is in Notificações', async () => {
    phone = true
    openBlackFriday()
    await finishedCampaign()
    await renderApp('/', { mobile_web_shell: true })
    await homeIsUp()
    expect(document.querySelector('.app-tabbar')).not.toBeNull()
    await waitFor(() => expect(bell()?.getAttribute('aria-label')).toBe('Notifications, 1 new'))
    await settle()
    expect(screen.queryByRole('dialog', { name: 'Black Friday 38-0' })).toBeNull()
    expect(localStorage.getItem('black-friday-2026:guest')).toBeNull()

    fireEvent.click(bell() as HTMLButtonElement)
    const center = await screen.findByRole('dialog', { name: 'Notifications' })
    const unread = center.querySelector('article.is-unread') as HTMLElement
    expect(unread.querySelector('h4')?.textContent).toBe('Black Friday 38-0')
    fireEvent.click(within(unread).getByRole('button', { name: 'Open announcement →' }))
    const notice = await screen.findByRole('dialog', { name: 'Black Friday 38-0' })
    expect(localStorage.getItem('black-friday-2026:guest')).toBe('seen')
    fireEvent.click(within(notice).getByRole('button', { name: 'Not now, let’s play' }))
    expect(await screen.findByRole('dialog', { name: 'Notifications' })).toBeTruthy()
    await waitFor(() => expect(bell()?.getAttribute('aria-label')).toBe('Notifications'))
  }, 60_000)

  it('never lists the Black Friday in the store app', async () => {
    harness.native = true
    openBlackFriday()
    await finishedCampaign()
    await renderApp('/', { app_shell: true })
    await homeIsUp()
    await settle()
    expect(bell()?.getAttribute('aria-label')).toBe('Notifications')
    fireEvent.click(bell() as HTMLButtonElement)
    const center = await screen.findByRole('dialog', { name: 'Notifications' })
    expect(within(center).queryByRole('heading', { name: 'Black Friday 38-0' })).toBeNull()
    expect(center.querySelector('article.is-unread')).toBeNull()
  }, 60_000)
})
