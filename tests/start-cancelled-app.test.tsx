// @vitest-environment jsdom
//
// Back while the loading screen of a start is up: the person stays on the page they went back to and
// the game does not open by itself. A ranked Daily that already used its attempt keeps its saved
// draft, and the Home offers it. The game Back went to at /play stays there, and what it saves never
// takes the place of that Daily.
// The Home offers the draft that is saved when it opens, also after Back from a Daily already open.
// Only a ranked Daily goes before a season in progress: a replay waits until that season is over.
// A start that would take the place of a ranked Daily in progress, draft or season, asks first.
// A page load follows the same order, except for a replay that was on screen.
// The loading screen shows at the tap, while the ranked Daily still asks the server about this build.
import './dom-setup'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import type { DailyClientGateResult } from '../src/dailyClientGate'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import type { SeasonState } from '../src/engine/season'
import { POOLS, runSeason } from './harness'
import { widthMedia } from './shell-boot'

type NativeListener = (payload: { canGoBack?: boolean }) => void

const native = vi.hoisted(() => ({ enabled: false, listeners: new Map<string, NativeListener>() }))
vi.mock('../src/native', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/native')>(),
  isNativeApp: () => native.enabled,
  isNativeExperience: () => native.enabled,
  nativeStoreProvider: () => (native.enabled ? 'google' : null),
}))
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (event: string, listener: NativeListener) => {
      native.listeners.set(event, listener)
      return { remove: async () => { if (native.listeners.get(event) === listener) native.listeners.delete(event) } }
    },
    getLaunchUrl: async () => null,
    exitApp: async () => {},
  },
}))

const gate = vi.hoisted(() => ({
  check: vi.fn<() => Promise<DailyClientGateResult>>(),
  update: vi.fn<() => Promise<boolean>>(),
  reload: vi.fn(async () => {}),
}))
vi.mock('../src/dailyClientGate', () => ({ checkDailyClientCurrent: gate.check }))
vi.mock('../src/ota', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/ota')>(),
  applyLatestOtaUpdateNow: gate.update,
}))
vi.mock('../src/clientBuildReload', () => ({ reloadForCurrentClientBuild: gate.reload }))
vi.mock('../src/streakShield', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/streakShield')>(),
  applyStreakShieldBeforeDaily: async () => 'skipped',
}))

// The real starts, counted: `settled` grows when one has done all it does before the wait ends.
const starts = vi.hoisted(() => ({ settled: 0 }))
const gameFlowStub = async (importOriginal: <T>() => Promise<T>) => {
  const original = await importOriginal<typeof import('../src/gameFlow')>()
  return {
    ...original,
    startDraftFlow: async (...args: Parameters<typeof original.startDraftFlow>) => {
      const started = await original.startDraftFlow(...args)
      starts.settled += 1
      return started
    },
    startFreeDraftFlow: async (...args: Parameters<typeof original.startFreeDraftFlow>) => {
      const started = await original.startFreeDraftFlow(...args)
      starts.settled += 1
      return started
    },
  }
}

/** The configs the stubs of the two screens start. */
const configs = vi.hoisted(() => ({ home: null as unknown, archive: null as unknown, rematch: null as unknown }))
/** What the last start from the Home returned. */
const homeStart = vi.hoisted(() => ({ result: undefined as unknown }))
// Like the real Home, the draft it is given goes before the saved season. A test that needs the
// history writes of the real one unmocks it.
const homeStub = async () => {
  const { saveSummary } = await import('../src/persistence')
  type Props = Parameters<typeof import('../src/screens/Home')['Home']>[0]
  return {
    Home: ({ onStart, onContinue, resumeDraft }: Props) => {
      const season = saveSummary(USER)
      return (
        <div>
          <button type="button" onClick={() => { homeStart.result = onStart(configs.home as GameConfig) }}>start from the Home</button>
          {resumeDraft
            ? <button type="button" onClick={onContinue}>continue {resumeDraft.teamName}</button>
            : season && <button type="button" onClick={onContinue}>continue the season of {season.teamName}</button>}
        </div>
      )
    },
  }
}
vi.mock('../src/screens/DailyArchive', () => ({
  DailyArchive: ({ onStart }: { onStart: (config: GameConfig) => void }) => (
    <button type="button" onClick={() => onStart(configs.archive as GameConfig)}>start from the archive</button>
  ),
}))
vi.mock('../src/screens/DailyRematch', () => ({
  DailyRematch: ({ onStart }: { onStart: (config: GameConfig) => void }) => (
    <button type="button" onClick={() => onStart(configs.rematch as GameConfig)}>start the rematch</button>
  ),
}))
// The season with the real autosave, which writes the campaign and clears the draft it came from.
vi.mock('../src/screens/Season', async () => {
  const { useSeasonAutosave } = await import('../src/seasonAutosave')
  type Props = Parameters<typeof import('../src/screens/Season')['Season']>[0]
  return {
    Season: ({ season, config, picks, rng, dailyTrace, storageScope, onDailyRematches }: Props) => {
      useSeasonAutosave({
        season, config, formationId: config.formationId, lineup: [], picks, rng, dailyTrace, storageScope,
        broadcasting: false, isOver: season.phase !== 'league' && season.phase !== 'playoffs',
      })
      return <button type="button" onClick={onDailyRematches}>rematches of {config.teamName}</button>
    },
  }
})
vi.mock('../src/screens/Draft', async () => {
  const { eligibleSlotsFor, isDraftDone, pickPlayer } = await import('../src/engine/draft')
  type Props = Parameters<typeof import('../src/screens/Draft')['Draft']>[0]
  const filled = (draft: Props['draft']) => {
    let state = draft
    while (!isDraftDone(state)) {
      const player = state.current.players.find((candidate) => eligibleSlotsFor(candidate, state).length > 0)!
      state = pickPlayer(state, player, eligibleSlotsFor(player, state)[0])
    }
    return state
  }
  return {
    Draft: ({ draft, onChange, onDone }: Props) => (
      <div data-testid="draft-screen">
        {isDraftDone(draft)
          ? <button type="button" onClick={() => onDone()}>finish the draft</button>
          : <button type="button" onClick={() => onChange(filled(draft))}>pick the XI</button>}
      </div>
    ),
  }
})

const USER = 'patron-1'
const auth = {
  ready: true, paidResolved: true, session: null, userId: USER, email: 'patron-1@test.local', isRegistered: true,
  paid: true, patron: true, renewsAt: null, provider: null, subscriptionActive: false, discordId: null,
  displayName: USER, displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: false,
  wakeAuth: () => {},
  signInWithEmail: async () => ({ ok: true }),
  verifyEmailCode: async () => ({ ok: true }),
  signInWithGoogle: async () => ({ ok: false }),
  signInWithApple: async () => ({ ok: false }),
  signOut: async () => {},
  deleteAccount: async () => ({ ok: false }),
  refreshProfile: async () => false,
  updateDisplayName: async () => ({ ok: false }),
  setFavoriteClub: async () => ({ ok: false }),
} as unknown as AuthValue

const ordinary: GameConfig = {
  league: 'brasileirao', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced',
  teamName: 'Ordinary FC', encyclopedia: false, manager: false, stars: false, seed: 11,
}
const practice: GameConfig = { ...ordinary, teamName: 'Practice FC', practice: true }

async function rankedDaily(): Promise<GameConfig> {
  const { challengeDayIndex, challengeNumber, dailyChallengeFor } = await import('../src/engine/daily')
  const today = dailyChallengeFor('br', challengeDayIndex(Date.now()))
  return {
    ...ordinary, teamName: 'Daily FC', league: today.league, mode: today.mode, formationId: today.formationId,
    style: today.style, stars: today.stars, seed: today.seed, daily: challengeNumber(today.dayIndex), dailyAttempt: 1,
  }
}
async function archiveReplay(): Promise<GameConfig> {
  const [{ dailyArchiveConfig }, { dailyChallengeFor }, { dailyDuelDayIndexForDate }] = await Promise.all([
    import('../src/dailyArchive'),
    import('../src/engine/daily'),
    import('../src/data/dailyDuels'),
  ])
  return dailyArchiveConfig(dailyChallengeFor('br', dailyDuelDayIndexForDate('2026-11-19')), 'Replay FC')
}
async function rematch(): Promise<GameConfig> {
  const [{ dailyRematchConfig }, { dailyChallengeFor }, { dailyDuelDayIndexForDate }] = await Promise.all([
    import('../src/dailyRematch'),
    import('../src/engine/daily'),
    import('../src/data/dailyDuels'),
  ])
  const answered = { id: 'rematch-1', rival: { userKey: 'ab'.repeat(32), displayName: 'Rival' } }
  return dailyRematchConfig(answered, dailyChallengeFor('br', dailyDuelDayIndexForDate('2026-11-19')), 'Rematch FC')
}
/** Saves a campaign of Ordinary FC, which the app opens at /play. */
async function savedSeason(phase: SeasonState['phase']) {
  const { saveGame } = await import('../src/persistence')
  const { season } = runSeason('roundRobin', 'brasileirao', POOLS.brasileirao(), 5, 0)!
  const saved = { ...season, phase, ...(phase === 'league' ? { round: 0, history: [] } : {}) }
  expect(saveGame({
    config: ordinary, season: saved, picks: [], userXI: season.xiByTeam[season.userIndex],
    userTeam: season.teams[season.userIndex], savedAt: 'now',
  }, USER)).toBe(true)
}
async function savedDraftTeam() {
  const { loadDraftSnapshot } = await import('../src/persistence')
  return loadDraftSnapshot(USER)?.config.teamName
}
async function attemptsUsed(owner = USER): Promise<number> {
  const [{ groupForDaily, todaysChallenge }, { dailyAttemptsToday }] = await Promise.all([
    import('../src/engine/daily'),
    import('../src/persistence'),
  ])
  const today = todaysChallenge('br', Date.now())
  return dailyAttemptsToday(groupForDaily(today.league, today.mode), today.dayIndex, owner)
}

/**
 * `lateAuth`: the account is known only after the first screen, as when a signed-in player loads the page.
 * `'held'` leaves it unknown until `signIn`.
 */
async function loadApp({ lateAuth = false }: { lateAuth?: boolean | 'held' } = {}) {
  const [{ default: App }, { AuthCtx }, { setActiveStorageUser }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/storageScope'),
  ])
  setActiveStorageUser(USER)
  const as = (value: AuthValue) => <AuthCtx.Provider value={value}><App /></AuthCtx.Provider>
  const app = render(as(lateAuth ? { ...auth, ready: false, userId: null, isRegistered: false } : auth))
  if (lateAuth === true) app.rerender(as(auth))
  return {
    switchAccount: (userId: string) => {
      setActiveStorageUser(userId)
      app.rerender(as({ ...auth, userId }))
    },
    signOut: () => {
      setActiveStorageUser(null)
      app.rerender(as({ ...auth, userId: null, email: null, isRegistered: false, paid: false, patron: false }))
    },
    signIn: () => {
      setActiveStorageUser(USER)
      app.rerender(as(auth))
    },
    endPatronTier: () => app.rerender(as({ ...auth, patron: false })),
  }
}
/** Opens the app on `path`, with `before` as the page Back goes to. */
async function openApp(path: string, before: string) {
  window.history.replaceState(null, '', before)
  window.history.pushState(null, '', path)
  return loadApp()
}
async function closeApp() {
  cleanup()
  await vi.dynamicImportSettled()
  vi.resetModules()
}
/** Loads the page again on the history entry on view, which keeps its state. */
async function reload(options?: Parameters<typeof loadApp>[0]) {
  await closeApp()
  return loadApp(options)
}
/** Loads the app on an entry it did not write, as the return from a checkout does. */
async function openAgain(path: string, options?: Parameters<typeof loadApp>[0]) {
  await closeApp()
  window.history.pushState(null, '', path)
  await loadApp(options)
}
/** What the Home offers to continue. */
const homeOffer = async () => {
  await screen.findByRole('button', { name: 'start from the Home' })
  return screen.queryByRole('button', { name: /^continue/ })?.textContent ?? null
}
/** Finishes the open draft, which opens the season of `team`. */
async function finishDraft(team: string) {
  await press('pick the XI')
  await press('finish the draft')
  await screen.findByRole('button', { name: `rematches of ${team}` }, { timeout: 10_000 })
}
/** Goes to another page of the open app. */
const openPage = (path: string) => act(async () => {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
})
const press = async (name: string) => { fireEvent.click(await screen.findByRole('button', { name })) }
const loadingScreen = () => document.querySelector('.draw-loading')
/** The minimum time of the loading screen in App. Its timers do not run here: each test ends them. */
const MINIMUM_LOADING_MS = 1_250
let minimumWaits: (() => void)[] = []
/** The loading screen is up and the start, the `count`th of the test, only waits for its minimum time. */
async function startHeld(count: number) {
  await waitFor(() => expect(starts.settled).toBe(count), { timeout: 10_000 })
  expect(minimumWaits).toHaveLength(count)
  expect(loadingScreen()).toBeTruthy()
}
/** Ends the minimum time of the `count`th start and lets everything that waited for it run. */
const endMinimumWait = (count: number) => act(async () => {
  minimumWaits[count - 1]()
  await new Promise((done) => setTimeout(done, 0))
  await vi.dynamicImportSettled()
})
/** The strip over the draft names the game that opened. */
async function openedGame() {
  await screen.findByTestId('draft-screen', {}, { timeout: 5_000 })
  return document.querySelector('.edition-strip')?.textContent
}
const traverse = (step: 'back' | 'forward') => act(async () => {
  const gone = new Promise((done) => window.addEventListener('popstate', done, { once: true }))
  window.history[step]()
  await gone
})
const browserBack = () => traverse('back')
const eventNames = () => gtag.mock.calls.filter((call) => call[0] === 'event').map((call) => call[1] as string)
const START_EVENTS = ['draft_started', 'daily_started', 'daily_archive_started', 'practice_started']
const startEvents = () => eventNames().filter((name) => START_EVENTS.includes(name))

let gtag: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.doMock('../src/screens/Home', homeStub)
  vi.doMock('../src/gameFlow', gameFlowStub)
  localStorage.clear()
  setLang('en')
  starts.settled = 0
  gate.check.mockReset().mockResolvedValue({ status: 'current' })
  gate.update.mockReset().mockResolvedValue(false)
  gate.reload.mockClear()
  configs.home = ordinary
  gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
  minimumWaits = []
  const realSetTimeout = globalThis.setTimeout
  vi.stubGlobal('setTimeout', (callback: () => void, ms?: number, ...args: []) => {
    if (ms !== MINIMUM_LOADING_MS) return realSetTimeout(callback, ms, ...args)
    minimumWaits.push(callback)
    return 0
  })
})

afterEach(async () => {
  cleanup()
  await vi.dynamicImportSettled()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  native.enabled = false
  native.listeners.clear()
  delete (window as unknown as { gtag?: unknown }).gtag
  window.history.replaceState(null, '', '/')
  localStorage.clear()
  vi.resetModules()
})

it.each([
  ['an ordinary game', '/', '/arquivo', 'start from the Home', async () => { configs.home = ordinary }],
  ['a practice run', '/', '/arquivo', 'start from the Home', async () => { configs.home = practice }],
  ['the ranked Daily', '/', '/arquivo', 'start from the Home', async () => { configs.home = await rankedDaily() }],
  ['an archive replay', '/arquivo', '/', 'start from the archive', async () => { configs.archive = await archiveReplay() }],
])('stays on the page Back went to when %s was loading', async (_what, path, before, button, configure) => {
  await configure()
  await openApp(path, before)
  await press(button)
  await startHeld(1)

  await browserBack()
  expect(location.pathname).toBe(before)
  expect(loadingScreen()).toBeNull()

  await endMinimumWait(1)
  expect(location.pathname).toBe(before)
  expect(screen.queryByTestId('draft-screen')).toBeNull()
  expect(startEvents()).toEqual([])
}, 20_000)

it('does the same for the native Back', async () => {
  native.enabled = true
  configs.archive = await archiveReplay()
  await openApp('/', '/')
  // Reached inside the app, so that native Back has a page to go to.
  await screen.findByRole('button', { name: 'start from the Home' })
  await openPage('/arquivo')
  await press('start from the archive')
  await startHeld(1)
  await waitFor(() => expect(native.listeners.has('backButton')).toBe(true))

  act(() => { native.listeners.get('backButton')?.({ canGoBack: true }) })
  await waitFor(() => expect(location.pathname).toBe('/'))
  expect(loadingScreen()).toBeNull()

  await endMinimumWait(1)
  expect(location.pathname).toBe('/')
  expect(screen.queryByTestId('draft-screen')).toBeNull()
}, 20_000)

it('keeps the used attempt and the draft of a ranked Daily, resumable from the Home', async () => {
  configs.home = await rankedDaily()
  await openApp('/', '/arquivo')
  await press('start from the Home')
  await startHeld(1)
  expect(await attemptsUsed()).toBe(1)

  await browserBack()
  await endMinimumWait(1)
  await act(async () => { window.history.forward() })

  // Another start, left the same way after a yes to the question, does not take the offer away.
  await screen.findByRole('button', { name: 'continue Daily FC' })
  configs.home = ordinary
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await press('start from the Home')
  await startHeld(2)
  await browserBack()
  await endMinimumWait(2)
  await act(async () => { window.history.forward() })

  await press('continue Daily FC')
  expect(await openedGame()).toContain('Daily FC')
  expect(location.pathname).toBe('/play')
  expect(await attemptsUsed()).toBe(1)
  const { loadDraftSnapshot } = await import('../src/persistence')
  expect(loadDraftSnapshot(USER)?.config).toMatchObject({ teamName: 'Daily FC', dailyAttempt: 1 })
}, 20_000)

it('starts again right after a start that was left, and opens only the second game', async () => {
  configs.archive = await archiveReplay()
  await openApp('/', '/arquivo')
  await press('start from the Home')
  await startHeld(1)
  await browserBack()

  await press('start from the archive')
  await startHeld(2)
  await endMinimumWait(1)
  expect(location.pathname).toBe('/arquivo')
  expect(loadingScreen()).toBeTruthy()

  await endMinimumWait(2)
  expect(await openedGame()).toContain('Replay FC')
  expect(location.pathname).toBe('/play')
  expect(loadingScreen()).toBeNull()
  expect(startEvents().sort()).toEqual(['daily_archive_started', 'draft_started'])
}, 20_000)

it('opens the game after the loading screen when nobody goes back', async () => {
  await openApp('/', '/arquivo')
  await press('start from the Home')
  await startHeld(1)
  expect(screen.queryByTestId('draft-screen')).toBeNull()

  await endMinimumWait(1)
  expect(await openedGame()).toContain('Ordinary FC')
  expect(location.pathname).toBe('/play')
  expect(loadingScreen()).toBeNull()
  expect(startEvents()).toEqual(['draft_started'])
}, 20_000)

it.each([
  ['champion', 'continue Rematch FC'],
  ['league', 'continue the season of Ordinary FC'],
] as const)('keeps the season Back went to (phase %s) when a rematch was loading', async (phase, offer) => {
  await savedSeason(phase)
  configs.rematch = await rematch()
  await openApp('/play', '/')
  await press('rematches of Ordinary FC')
  await press('start the rematch')
  await startHeld(1)

  await browserBack()
  await endMinimumWait(1)
  expect(location.pathname).toBe('/play')
  expect(loadingScreen()).toBeNull()
  expect(screen.getByRole('button', { name: 'rematches of Ordinary FC' })).toBeTruthy()
  expect(document.querySelector('.edition-strip')?.textContent).toContain('Ordinary FC')
  expect(startEvents()).toEqual([])

  await browserBack()
  expect(await homeOffer()).toBe(offer)
  await press(offer)
  if (phase === 'league') await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  else expect(await openedGame()).toContain('Rematch FC')
}, 20_000)

it('keeps the draft of a ranked Daily behind the unfinished season the person went to', async () => {
  await savedSeason('league')
  configs.home = await rankedDaily()
  await openApp('/play', '/')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  await browserBack()
  await press('start from the Home')
  await startHeld(1)

  await traverse('forward')
  await endMinimumWait(1)
  expect(await screen.findByRole('button', { name: 'rematches of Ordinary FC' })).toBeTruthy()
  expect(await savedDraftTeam()).toBe('Daily FC')

  await browserBack()
  await press('continue Daily FC')
  expect(await openedGame()).toContain('Daily FC')
  expect(await attemptsUsed()).toBe(1)
}, 20_000)

/** An ordinary draft open at /play, with the Home under it. */
async function openOrdinaryDraft() {
  await openApp('/', '/arquivo')
  await press('start from the Home')
  await startHeld(1)
  await endMinimumWait(1)
  expect(await openedGame()).toContain('Ordinary FC')
}

it('opens the ranked Daily, not the older draft, when the person goes to the draft at /play', async () => {
  await openOrdinaryDraft()
  await browserBack()
  configs.home = await rankedDaily()
  await press('start from the Home')
  await startHeld(2)
  expect(await attemptsUsed()).toBe(1)

  await traverse('forward')
  await endMinimumWait(2)
  expect(location.pathname).toBe('/play')
  expect(await openedGame()).toContain('Daily FC')
  expect(await savedDraftTeam()).toBe('Daily FC')
  expect(await attemptsUsed()).toBe(1)
}, 20_000)

it('keeps the ordinary draft Back went to when an archive replay was loading', async () => {
  configs.archive = await archiveReplay()
  await openOrdinaryDraft()
  await openPage('/arquivo')
  await press('start from the archive')
  await startHeld(2)

  await browserBack()
  await endMinimumWait(2)
  expect(location.pathname).toBe('/play')
  expect(await openedGame()).toContain('Ordinary FC')
  expect(await savedDraftTeam()).toBe('Ordinary FC')

  // The replay used no attempt and its draft is gone: the Home does not offer it.
  await browserBack()
  await screen.findByRole('button', { name: 'start from the Home' })
  expect(screen.queryByRole('button', { name: /^continue/ })).toBeNull()
}, 20_000)

it.each([
  {
    what: 'day of the archive', team: 'Replay FC', button: 'start from the archive', configure: archiveReplay,
    open: () => openApp('/arquivo', '/'),
    openAgain: () => openPage('/arquivo'),
  },
  {
    what: 'rematch', team: 'Rematch FC', button: 'start the rematch', configure: rematch,
    open: async () => {
      await savedSeason('league')
      await openApp('/play', '/')
      await press('rematches of Ordinary FC')
    },
    openAgain: () => press('rematches of Rematch FC'),
  },
])('offers the season, not the draft it cleared, when the same $what was started again and left', async ({ team, button, configure, open, openAgain }) => {
  configs.archive = configs.rematch = await configure()
  await open()
  await press(button)
  await startHeld(1)
  await endMinimumWait(1)
  await finishDraft(team)

  await openAgain()
  await press(button)
  await startHeld(2)
  expect(await savedDraftTeam()).toBe(team)
  await browserBack()
  await endMinimumWait(2)
  await screen.findByRole('button', { name: `rematches of ${team}` })
  expect(await savedDraftTeam()).toBeUndefined()

  while (location.pathname !== '/') await browserBack()
  expect(await homeOffer()).toBe(`continue the season of ${team}`)
  await press(`continue the season of ${team}`)
  await screen.findByRole('button', { name: `rematches of ${team}` })
  expect(location.pathname).toBe('/play')
}, 20_000)

/** The ranked Daily open at /play, with the Home under it. */
async function openRankedDaily() {
  configs.home = await rankedDaily()
  const app = await openApp('/', '/arquivo')
  await press('start from the Home')
  await startHeld(1)
  await endMinimumWait(1)
  expect(await openedGame()).toContain('Daily FC')
  return app
}

it('offers the ranked Daily that was open when Back went to the Home, as many times as it is left', async () => {
  await openRankedDaily()
  await browserBack()
  expect(location.pathname).toBe('/')
  expect(await homeOffer()).toBe('continue Daily FC')

  await traverse('forward')
  expect(await openedGame()).toContain('Daily FC')
  await browserBack()
  await press('continue Daily FC')
  expect(await openedGame()).toContain('Daily FC')
  expect(await savedDraftTeam()).toBe('Daily FC')
  expect(await attemptsUsed()).toBe(1)
}, 20_000)

it('offers the ranked Daily on the Home after a reload on another page', async () => {
  await openRankedDaily()
  cleanup()
  await openApp('/arquivo', '/')
  await screen.findByRole('button', { name: 'start from the archive' })
  await browserBack()
  await press('continue Daily FC')
  expect(await openedGame()).toContain('Daily FC')
  expect(await attemptsUsed()).toBe(1)
}, 20_000)

it('offers nothing after the person abandons the ranked Daily', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await openRankedDaily()
  await press('Back to home')
  expect(await homeOffer()).toBeNull()
  expect(await savedDraftTeam()).toBeUndefined()
  expect(await attemptsUsed()).toBe(1)
}, 20_000)

it('offers the season, not the draft, once the draft of the ranked Daily is finished', async () => {
  await openRankedDaily()
  await finishDraft('Daily FC')
  await browserBack()
  expect(await homeOffer()).toBe('continue the season of Daily FC')
  expect(await savedDraftTeam()).toBeUndefined()
}, 20_000)

/** The saved campaign, without the marks each autosave writes again. */
async function savedGame() {
  const { config, season, userXI } = (await import('../src/persistence')).loadGame(USER)!
  return { config, season, userXI }
}

/** The two replays, opened over the season in progress of Ordinary FC. */
const replays = [
  {
    what: 'archive replay', team: 'Replay FC',
    openReplay: async () => {
      configs.archive = await archiveReplay()
      await openApp('/arquivo', '/')
      await press('start from the archive')
    },
  },
  {
    what: 'rematch', team: 'Rematch FC',
    openReplay: async () => {
      configs.rematch = await rematch()
      await openApp('/play', '/')
      await press('rematches of Ordinary FC')
      await press('start the rematch')
    },
  },
]
async function openReplayOverSeason({ team, openReplay }: typeof replays[number]) {
  await savedSeason('league')
  const before = await savedGame()
  await openReplay()
  await startHeld(1)
  await endMinimumWait(1)
  expect(await openedGame()).toContain(team)
  return before
}

it.each(replays)('offers the season in progress, not the $what that was open when Back went to the Home', async (replay) => {
  const before = await openReplayOverSeason(replay)

  while (location.pathname !== '/') await browserBack()
  expect(await homeOffer()).toBe('continue the season of Ordinary FC')
  expect(await savedGame()).toEqual(before)
  await press('continue the season of Ordinary FC')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  expect(location.pathname).toBe('/play')
  expect(await savedGame()).toEqual(before)
}, 20_000)

// A season that ends leaves its slot, so a finished one is there only when it was not opened again.
it.each(['champion', 'eliminated', 'failed'] as const)('offers the archive replay that was open over a finished season still saved (phase %s)', async (phase) => {
  await savedSeason(phase)
  configs.archive = await archiveReplay()
  await openApp('/arquivo', '/')
  await press('start from the archive')
  await startHeld(1)
  await endMinimumWait(1)
  expect(await openedGame()).toContain('Replay FC')

  while (location.pathname !== '/') await browserBack()
  expect((await savedGame()).season.phase).toBe(phase)
  expect(await homeOffer()).toBe('continue Replay FC')
}, 20_000)

it('offers the ranked Daily that was open before the season in progress', async () => {
  await savedSeason('league')
  await openRankedDaily()
  await browserBack()
  expect(await homeOffer()).toBe('continue Daily FC')
  await press('continue Daily FC')
  expect(await openedGame()).toContain('Daily FC')
  expect(await attemptsUsed()).toBe(1)
}, 20_000)

it('stops offering the ranked Daily when a Career draft took its place', async () => {
  await openRankedDaily()
  await browserBack()
  expect(await homeOffer()).toBe('continue Daily FC')

  await openPage('/arquivo')
  const { loadDraftSnapshot, saveDraftSnapshot } = await import('../src/persistence')
  const saved = loadDraftSnapshot(USER)!
  saveDraftSnapshot({ ...saved, config: { ...ordinary, mode: 'season', teamName: 'Career FC', careerId: 'career-1' }, dailyTrace: undefined }, USER)
  expect(await savedDraftTeam()).toBe('Career FC')
  await browserBack()
  expect(await homeOffer()).toBeNull()
}, 20_000)

/** The other ranked Daily of the day: the extra challenge, with an attempt of its own. */
async function extraDaily(): Promise<GameConfig> {
  const { challengeNumber, dailyExtraChallengeFor, extraChallengeDayIndex } = await import('../src/engine/daily')
  const extra = dailyExtraChallengeFor(extraChallengeDayIndex(Date.now()))!
  return {
    ...ordinary, teamName: 'Extra FC', league: extra.league, mode: extra.mode, formationId: extra.formationId,
    style: extra.style, stars: extra.stars, seed: extra.seed, daily: challengeNumber(extra.dayIndex), dailyAttempt: 1, dailySlot: 'x',
  }
}
const friendChallenge: GameConfig = { ...ordinary, teamName: 'Challenge FC', seed: 42, challenge: true }
const managerGame: GameConfig = { ...ordinary, teamName: 'Manager FC', manager: true }

const STARTS_OVER_THE_DAILY = [
  ['an ordinary game', 'Ordinary FC', async () => ordinary],
  ['a manager game', 'Manager FC', async () => managerGame],
  ['a friend challenge', 'Challenge FC', async () => friendChallenge],
  ['the extra ranked Daily', 'Extra FC', extraDaily],
  ['a second attempt at the same Daily', 'Second FC', async () => ({ ...await rankedDaily(), teamName: 'Second FC', dailyAttempt: 2 })],
  ['a practice run', 'Practice FC', async () => practice],
] as const

it.each(STARTS_OVER_THE_DAILY)('keeps the pending ranked Daily when the person says no to %s', async (_what, _team, configure) => {
  await openRankedDaily()
  await browserBack()
  const asked = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const { loadDraftSnapshot } = await import('../src/persistence')
  const before = loadDraftSnapshot(USER)
  configs.home = await configure()
  await press('start from the Home')
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
  await act(async () => { await vi.dynamicImportSettled() })

  expect(asked.mock.calls[0][0]).toMatch(/Daily FC.*attempt.*already used/)
  expect(starts.settled).toBe(1)
  expect(loadingScreen()).toBeNull()
  expect(location.pathname).toBe('/')
  expect(loadDraftSnapshot(USER)).toEqual(before)
  expect(await attemptsUsed()).toBe(1)
  await press('continue Daily FC')
  expect(await openedGame()).toContain('Daily FC')
}, 20_000)

it.each(STARTS_OVER_THE_DAILY)('starts %s over the pending ranked Daily after a yes', async (_what, team, configure) => {
  await openRankedDaily()
  await browserBack()
  const asked = vi.spyOn(window, 'confirm').mockReturnValue(true)
  configs.home = await configure()
  await press('start from the Home')
  await startHeld(2)
  expect(asked).toHaveBeenCalledTimes(1)
  await endMinimumWait(2)
  await waitFor(() => expect(location.pathname).toBe('/play'))
  await waitFor(async () => expect(await savedDraftTeam()).toBe(team))
}, 20_000)

/** The season of the ranked Daily in progress, left with Back: only its campaign is saved. */
async function leaveRankedSeason() {
  const app = await openRankedDaily()
  await finishDraft('Daily FC')
  await browserBack()
  expect(await homeOffer()).toBe('continue the season of Daily FC')
  expect(await savedDraftTeam()).toBeUndefined()
  return app
}

it.each(STARTS_OVER_THE_DAILY)('keeps the season of the ranked Daily when the person says no to %s', async (_what, _team, configure) => {
  await leaveRankedSeason()
  const asked = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const before = await savedGame()
  configs.home = await configure()
  await press('start from the Home')
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
  await act(async () => { await vi.dynamicImportSettled() })

  expect(asked.mock.calls[0][0]).toMatch(/Daily FC.*attempt.*already used/)
  expect(starts.settled).toBe(1)
  expect(loadingScreen()).toBeNull()
  expect(location.pathname).toBe('/')
  expect(await savedGame()).toEqual(before)
  expect(await savedDraftTeam()).toBeUndefined()
  expect(await attemptsUsed()).toBe(1)
  await press('continue the season of Daily FC')
  await screen.findByRole('button', { name: 'rematches of Daily FC' })
}, 20_000)

it('erases the season of the ranked Daily only when the draft that got a yes is finished', async () => {
  await leaveRankedSeason()
  configs.home = ordinary
  const asked = vi.spyOn(window, 'confirm').mockReturnValue(true)
  await press('start from the Home')
  await startHeld(2)
  await endMinimumWait(2)
  expect(await openedGame()).toContain('Ordinary FC')
  expect((await savedGame()).config.teamName).toBe('Daily FC')

  await finishDraft('Ordinary FC')
  expect((await savedGame()).config.teamName).toBe('Ordinary FC')
  expect(asked).toHaveBeenCalledTimes(1)
}, 20_000)

it.each(['champion', 'eliminated', 'failed'] as const)('asks nothing when the saved season of the ranked Daily is over (phase %s)', async (phase) => {
  await leaveRankedSeason()
  configs.home = ordinary
  const { loadGame, saveGame } = await import('../src/persistence')
  const saved = loadGame(USER)!
  expect(saveGame({ ...saved, season: { ...saved.season, phase } }, USER)).toBe(true)
  expect(loadGame(USER)).toMatchObject({ config: { daily: saved.config.daily }, season: { phase } })
  const asked = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await press('start from the Home')
  await startHeld(2)
  expect(asked).not.toHaveBeenCalled()
}, 20_000)

it.each([
  ['nothing is saved', async () => {}],
  ['a season is in progress', () => savedSeason('league')],
  ['an ordinary draft is saved', async () => {
    const [{ saveDraftSnapshot }, { startDraftFlow }] = await Promise.all([import('../src/persistence'), import('../src/gameFlow')])
    const saved = { ...ordinary, teamName: 'Older FC' }
    const { draft } = await startDraftFlow(saved, true, null, USER)
    expect(saveDraftSnapshot({ config: saved, draft, rosterDraft: null }, USER)).toBe(true)
    starts.settled = 0
  }],
])('asks nothing before an ordinary game, a friend challenge or a ranked Daily when %s', async (_what, prepare) => {
  const asked = vi.spyOn(window, 'confirm').mockReturnValue(false)
  await prepare()
  await openApp('/arquivo', '/')
  await browserBack()
  const before = await savedDraftTeam()
  let count = 0
  for (const config of [ordinary, friendChallenge, await rankedDaily()]) {
    configs.home = config
    await press('start from the Home')
    await startHeld(count += 1)
    await traverse('forward')
    await browserBack()
    if (config.daily === undefined) expect(await savedDraftTeam()).toBe(before)
  }
  expect(asked).not.toHaveBeenCalled()
}, 20_000)

const pendingDailies = [
  {
    what: 'draft',
    leaveDaily: async () => {
      const app = await openRankedDaily()
      await browserBack()
      return app
    },
  },
  { what: 'season', leaveDaily: leaveRankedSeason },
]
/** All that a start could take from the account: both saves and the attempts of the day. */
async function progressOf(owner: string) {
  const { loadDraftSnapshot, loadGame } = await import('../src/persistence')
  return { draft: loadDraftSnapshot(owner), game: loadGame(owner), attempts: await attemptsUsed(owner) }
}

it.each(pendingDailies)('starts nothing on a yes given after the account changed, with the $what of the ranked Daily pending', async ({ leaveDaily }) => {
  const { switchAccount } = await leaveDaily()
  const before = await progressOf(USER)
  const answers: ((yes: boolean) => void)[] = []
  const { setConfirmHost } = await import('../src/confirm')
  const removeHost = setConfirmHost(() => new Promise((resolve) => { answers.push(resolve) }))
  try {
    // A start that goes on would use the second attempt.
    configs.home = { ...await rankedDaily(), teamName: 'Second FC', dailyAttempt: 2 }
    await press('start from the Home')
    await waitFor(() => expect(answers).toHaveLength(1))
    await act(async () => { switchAccount('patron-2') })
    await act(async () => {
      answers[0](true)
      await new Promise((done) => setTimeout(done, 0))
      await vi.dynamicImportSettled()
    })
  } finally {
    removeHost()
  }

  // Only the start of the Daily itself ever reached the loading screen.
  expect(minimumWaits).toHaveLength(1)
  expect(starts.settled).toBe(1)
  expect(loadingScreen()).toBeNull()
  expect(location.pathname).toBe('/')
  expect(screen.queryByTestId('draft-screen')).toBeNull()
  expect(await progressOf(USER)).toEqual(before)
  expect(await progressOf('patron-2')).toEqual({ draft: null, game: null, attempts: 0 })
}, 20_000)

it.each(pendingDailies)('opens the member offer and asks nothing when a practice run needs the Patrono tier, with the $what of the ranked Daily pending', async ({ leaveDaily }) => {
  const { endPatronTier } = await leaveDaily()
  const before = await progressOf(USER)
  const asked = vi.spyOn(window, 'confirm').mockReturnValue(true)
  await act(async () => { endPatronTier() })
  configs.home = practice
  await press('start from the Home')

  await waitFor(() => expect(location.pathname).toBe('/benefits'))
  expect(asked).not.toHaveBeenCalled()
  expect(minimumWaits).toHaveLength(1)
  expect(starts.settled).toBe(1)
  expect(await progressOf(USER)).toEqual(before)
}, 20_000)

const loads = [{ load: 'the account known at once', lateAuth: false }, { load: 'the account known late', lateAuth: true }]
const replayLoads = replays.flatMap((replay) => loads.map((load) => ({ ...replay, ...load })))

it.each(replayLoads)('opens the season the person continued, not the $what left before it, after a reload ($load)', async ({ lateAuth, ...replay }) => {
  const before = await openReplayOverSeason(replay)
  while (location.pathname !== '/') await browserBack()
  await press('continue the season of Ordinary FC')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })

  await reload({ lateAuth })
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  expect(location.pathname).toBe('/play')
  expect(screen.queryByTestId('draft-screen')).toBeNull()
  expect(await savedGame()).toEqual(before)
  expect(await savedDraftTeam()).toBe(replay.team)
}, 20_000)

it.each(replayLoads)('stays in the $what that is on screen after each reload ($load)', async ({ lateAuth, ...replay }) => {
  const before = await openReplayOverSeason(replay)
  for (let count = 0; count < 2; count++) {
    await reload({ lateAuth })
    expect(await openedGame()).toContain(replay.team)
    expect(location.pathname).toBe('/play')
  }
  expect(await savedGame()).toEqual(before)
}, 20_000)

it.each(replayLoads)('stays on the Home, with the season on offer, after each reload there, not in the $what left before it ($load)', async ({ lateAuth, ...replay }) => {
  vi.doUnmock('../src/screens/Home')
  const before = await openReplayOverSeason(replay)
  while (location.pathname !== '/') await browserBack()
  const offer = { name: /^Continue: Ordinary FC/ }
  await screen.findByRole('button', offer, { timeout: 10_000 })

  for (let count = 0; count < 2; count++) {
    await reload({ lateAuth })
    await screen.findByRole('button', offer, { timeout: 10_000 })
    expect(location.pathname).toBe('/')
    expect(screen.queryByTestId('draft-screen')).toBeNull()
  }
  expect(await savedGame()).toEqual(before)
  expect(await savedDraftTeam()).toBe(replay.team)
}, 30_000)

const layouts = [
  { layout: 'the app layout off', width: 800, shell: null },
  { layout: 'the phone layout', width: 390, shell: 'phone' },
  { layout: 'the desktop layout', width: 1440, shell: 'rail' },
]
const draftsLeft = [
  { what: 'ordinary draft', team: 'Ordinary FC', open: openOrdinaryDraft },
  { what: 'ranked Daily', team: 'Daily FC', open: openRankedDaily },
  {
    what: 'archive replay with no season', team: 'Replay FC',
    open: async () => {
      await replays[0].openReplay()
      await startHeld(1)
      await endMinimumWait(1)
      await screen.findByTestId('draft-screen')
    },
  },
]
it.each(draftsLeft.flatMap((draft) => layouts.map((layout) => ({ ...draft, ...layout }))))('opens the $what above the Home after each reload there, and Back returns to the Home ($layout)', async ({ team, open, width, shell }) => {
  await open()
  const used = await attemptsUsed()
  vi.doUnmock('../src/screens/Home')
  const media = vi.spyOn(window, 'matchMedia').mockImplementation(widthMedia(() => width))
  const entry = () => (window.history.state as { __38zeroNavigation?: unknown } | null)?.__38zeroNavigation
  const draftOnTop = async () => {
    await screen.findByTestId('draft-screen', {}, { timeout: 10_000 })
    expect(await savedDraftTeam()).toBe(team)
    expect(location.pathname).toBe('/play')
  }
  try {
    await reload()
    await draftOnTop()
    const app = document.querySelector('.app')!
    expect(app.classList.contains('app-shell-on')).toBe(shell !== null)
    expect(app.classList.contains('app-shell-rail')).toBe(shell === 'rail')

    // The page of the archive is between its replay and the Home.
    while (location.pathname !== '/') await browserBack()
    for (let count = 0; count < 2; count++) {
      await waitFor(() => expect(document.getElementById('home-daily')).toBeTruthy(), { timeout: 10_000 })
      expect(screen.queryByTestId('draft-screen')).toBeNull()
      expect(location.pathname).toBe('/')
      expect(entry()).toEqual({ index: 0, screen: 'home' })

      await reload()
      await draftOnTop()
      expect(entry()).toEqual({ index: 1, screen: 'draft' })
      await browserBack()
    }
    await waitFor(() => expect(document.getElementById('home-daily')).toBeTruthy(), { timeout: 10_000 })
    expect(location.pathname).toBe('/')
    expect(await attemptsUsed()).toBe(used)
  } finally {
    media.mockRestore()
  }
}, 30_000)

it.each(loads)('opens what was on screen last when the app is opened again ($load)', async ({ lateAuth }) => {
  await openReplayOverSeason(replays[0])
  await openAgain('/', { lateAuth })
  expect(await openedGame()).toContain('Replay FC')
  await openAgain('/play', { lateAuth })
  expect(await openedGame()).toContain('Replay FC')
  await reload({ lateAuth })
  expect(await openedGame()).toContain('Replay FC')

  await browserBack()
  await press('continue the season of Ordinary FC')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  await openAgain('/play', { lateAuth })
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  expect(screen.queryByTestId('draft-screen')).toBeNull()
}, 20_000)

const returns = ['/?paid=1', '/?paid=0', '/?account=1'].flatMap((path) => loads.map((load) => ({ path, ...load })))
it.each(returns)('stays in the replay that is on screen after the return at $path and each reload ($load)', async ({ path, lateAuth }) => {
  const before = await openReplayOverSeason(replays[0])
  await openAgain(path, { lateAuth })
  expect(await openedGame()).toContain('Replay FC')
  for (let count = 0; count < 2; count++) {
    await reload({ lateAuth })
    expect(await openedGame()).toContain('Replay FC')
    expect(location.pathname + location.search).toBe('/play')
  }
  expect(await savedGame()).toEqual(before)
}, 20_000)

it.each([
  { stamps: 'the same time', savedAtMs: 1_000 },
  { stamps: 'no time', savedAtMs: undefined },
])('opens the season when the app is opened again and both saves carry $stamps', async ({ savedAtMs }) => {
  await openReplayOverSeason(replays[0])
  await closeApp()
  const stamped = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
    .filter((key) => localStorage.getItem(key)!.includes('"savedAtMs"'))
  expect(stamped).toHaveLength(2)
  for (const key of stamped) localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), savedAtMs }))

  await openAgain('/play')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  expect(screen.queryByTestId('draft-screen')).toBeNull()
}, 20_000)

it('leaves the older replay of the other account closed when the account changes with a replay on screen', async () => {
  await openReplayOverSeason(replays[0])
  const { switchAccount } = await reload()
  expect(await openedGame()).toContain('Replay FC')
  const { loadDraftSnapshot, loadGame, saveDraftSnapshot, saveGame } = await import('../src/persistence')
  saveDraftSnapshot({ ...loadDraftSnapshot(USER)!, savedAtMs: 1_000 }, 'patron-2')
  saveGame({ ...loadGame(USER)!, savedAtMs: 2_000 }, 'patron-2')

  switchAccount('patron-2')
  await screen.findByRole('button', { name: 'start from the archive' })
  expect(screen.queryByTestId('draft-screen')).toBeNull()
  expect(loadDraftSnapshot('patron-2')?.config.teamName).toBe('Replay FC')
}, 20_000)

it.each(loads)('resumes the ranked Daily left for the season in progress after a reload, with the same attempt ($load)', async ({ lateAuth }) => {
  await savedSeason('league')
  configs.home = await rankedDaily()
  await openApp('/play', '/')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  await browserBack()
  await press('start from the Home')
  await startHeld(1)
  await traverse('forward')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })

  await reload({ lateAuth })
  expect(await openedGame()).toContain('Daily FC')
  expect(await savedDraftTeam()).toBe('Daily FC')
  expect(await attemptsUsed()).toBe(1)
}, 20_000)

// The account can also leave from another tab, which reaches this one the same way: as a change of the auth.
const openGames = [
  {
    what: 'draft',
    open: async (homeAddress: string) => {
      const app = await openApp('/', '/arquivo')
      await screen.findByRole('button', { name: 'start from the Home' })
      window.history.replaceState(window.history.state, '', homeAddress)
      await press('start from the Home')
      await startHeld(1)
      await endMinimumWait(1)
      expect(await openedGame()).toContain('Ordinary FC')
      return app
    },
    // The app opens the draft of an account that signs in on the Home.
    resumed: async () => expect(await openedGame()).toContain('Ordinary FC'),
  },
  {
    what: 'season',
    open: async (homeAddress: string) => {
      await savedSeason('league')
      const app = await openApp('/', '/arquivo')
      await screen.findByRole('button', { name: 'start from the Home' })
      window.history.replaceState(window.history.state, '', homeAddress)
      await press('continue the season of Ordinary FC')
      await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
      // The season is on screen before its first autosave, which takes the place of the save made here.
      await waitFor(async () => expect((await progressOf(USER)).game?.savedAt).not.toBe('now'))
      return app
    },
    resumed: async () => {
      await press('continue the season of Ordinary FC')
      await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
    },
  },
]
const ways = [
  // The real Home writes the chosen mode in its address, so a sign-out adds a Home over /play.
  { step: 'back', homeAddress: '/?play=world-cup' },
  { step: 'forward', homeAddress: '/' },
] as const
const signOuts = openGames.flatMap((game) => ways.flatMap((way) =>
  [{ shell: 'phone', width: 390 }, { shell: 'desktop', width: 1440 }].map((shell) => ({ ...game, ...way, ...shell }))))

it.each(signOuts)('shows the Home, never an empty page, when $step goes to the $what of an account that signed out ($shell)', async ({ open, resumed, step, homeAddress, width }) => {
  vi.stubGlobal('matchMedia', widthMedia(() => width))
  const { signOut, signIn } = await open(homeAddress)
  expect(location.pathname).toBe('/play')
  const before = await progressOf(USER)

  await act(async () => { signOut() })
  await homeOffer()
  await traverse(step)
  await homeOffer()
  expect(location.pathname).toBe('/')
  expect(await progressOf(USER)).toEqual(before)

  await act(async () => { signIn() })
  await resumed()
  expect(location.pathname).toBe('/play')
}, 20_000)

const navigationEntry = () => (window.history.state as { __38zeroNavigation?: unknown } | null)?.__38zeroNavigation
/** The code a saved season waits for does not arrive until the return value is called. */
function holdSeasonCode() {
  let loaded = () => {}
  const held = new Promise<void>((resolve) => { loaded = resolve })
  vi.doMock('../src/gameFlow', async (importOriginal: <T>() => Promise<T>) => {
    await held
    return gameFlowStub(importOriginal)
  })
  return () => loaded()
}
const shells = [{ shell: 'phone', width: 390 }, { shell: 'desktop', width: 1440 }]
const accountTimes = [
  { when: 'before Back', accountAfter: 0 },
  { when: 'between Back and Forward', accountAfter: 1 },
  { when: 'after Forward', accountAfter: 2 },
]
it.each(accountTimes.flatMap((time) => shells.map((shell) => ({ ...time, ...shell }))))('opens the saved season after Back and Forward on a reloaded page while it loads, with the account known $when ($shell)', async ({ accountAfter, width }) => {
  vi.stubGlobal('matchMedia', widthMedia(() => width))
  await savedSeason('league')
  await openApp('/play', '/')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  const before = await savedGame()

  await closeApp()
  const loaded = holdSeasonCode()
  const { signIn } = await loadApp({ lateAuth: 'held' })
  const steps = [() => traverse('back'), () => traverse('forward')]
  steps.splice(accountAfter, 0, () => act(async () => { signIn() }))
  for (const step of steps) await step()
  expect(location.pathname).toBe('/play')
  expect(screen.queryByRole('button', { name: 'rematches of Ordinary FC' })).toBeNull()

  await act(async () => { loaded() })
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  expect(location.pathname).toBe('/play')
  expect(navigationEntry()).toMatchObject({ index: 1, screen: 'season' })
  expect(await savedGame()).toEqual(before)
}, 20_000)

// Without the app shell, a reload leaves the entry on view as it was.
const shellWidths = [{ shell: 'none', width: undefined }, ...shells]
/** Leaves a history of `before`, the Home, the season of Ordinary FC, the Home and a newer draft of Second FC, which is on view. */
async function draftAfterSeason(before: string) {
  await savedSeason('league')
  await openApp('/play', before)
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  await openPage('/')
  configs.home = { ...ordinary, teamName: 'Second FC', seed: 77 }
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await press('start from the Home')
  await startHeld(1)
  await endMinimumWait(1)
  expect(await openedGame()).toContain('Second FC')
}
const goFarther = async (step: 'back' | 'forward', count: number) => {
  for (let gone = 0; gone < count; gone++) await traverse(step)
}
async function landSeason(loaded: () => void) {
  await act(async () => { loaded() })
  await vi.dynamicImportSettled()
  await act(async () => {})
}
/** Reloads that draft over a challenge link and goes Back to the link, where the account becomes known. */
async function accountKnownOnChallengeLink() {
  const { encodeChallenge, makeChallenge } = await import('../src/engine/challenge')
  await draftAfterSeason(`/?challenge=${encodeChallenge(makeChallenge({
    league: 'brasileirao', mode: 'roundRobin', seed: 99, team: 'Friend FC', w: 21, d: 7, l: 10, gd: 30, pos: 1, pts: 70,
  }))}`)
  await closeApp()
  const loaded = holdSeasonCode()
  const { signIn } = await loadApp({ lateAuth: 'held' })
  await goFarther('back', 4)
  expect(location.search).toContain('challenge=')
  await act(async () => { signIn() })
  return loaded
}
it.each(shellWidths)('opens the draft, not the older saved season, when the account becomes known on a challenge link under it ($shell)', async ({ width }) => {
  if (width) vi.stubGlobal('matchMedia', widthMedia(() => width))
  const loaded = await accountKnownOnChallengeLink()
  const before = await savedGame()
  await goFarther('forward', 4)
  expect(await openedGame()).toContain('Second FC')

  await landSeason(loaded)
  expect(await openedGame()).toContain('Second FC')
  expect(location.pathname).toBe('/play')
  expect(await savedDraftTeam()).toBe('Second FC')
  expect(await savedGame()).toEqual(before)
}, 20_000)

it.each(shellWidths)('keeps the newer saved draft when Forward from a challenge link goes to the older season ($shell)', async ({ width }) => {
  if (width) vi.stubGlobal('matchMedia', widthMedia(() => width))
  const loaded = await accountKnownOnChallengeLink()
  await landSeason(loaded)
  await goFarther('forward', 2)
  await homeOffer()
  expect(location.pathname).toBe('/')
  expect(await savedDraftTeam()).toBe('Second FC')
}, 20_000)

/** Loads the page on the season of Ordinary FC, then goes Forward to the archive replay above it while the season loads. */
async function replayWhileSeasonLoads() {
  await savedSeason('league')
  configs.archive = await archiveReplay()
  await openApp('/play', '/')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  await openPage('/arquivo')
  await press('start from the archive')
  await startHeld(1)
  await endMinimumWait(1)
  expect(await openedGame()).toContain('Replay FC')
  // Until the account is known, Back leaves the entry of the season as it is.
  await reload({ lateAuth: 'held' })
  await goFarther('back', 2)
  expect(navigationEntry()).toMatchObject({ screen: 'season' })
  await closeApp()
  const loaded = holdSeasonCode()
  await loadApp({ lateAuth: true })
  await goFarther('forward', 2)
  expect(await openedGame()).toContain('Replay FC')
  return loaded
}
it.each(shellWidths)('keeps a replay opened with Forward when the saved season finishes loading ($shell)', async ({ width }) => {
  if (width) vi.stubGlobal('matchMedia', widthMedia(() => width))
  const loaded = await replayWhileSeasonLoads()
  const before = await savedGame()
  await landSeason(loaded)
  expect(await openedGame()).toContain('Replay FC')
  expect(location.pathname).toBe('/play')
  expect(await savedDraftTeam()).toBe('Replay FC')
  expect(await savedGame()).toEqual(before)
}, 20_000)

it.each(shellWidths)('shows the Home, not an empty page, when Back goes to a season that a replay replaced while it loaded ($shell)', async ({ width }) => {
  if (width) vi.stubGlobal('matchMedia', widthMedia(() => width))
  const loaded = await replayWhileSeasonLoads()
  await goFarther('back', 2)
  expect(await homeOffer()).toBe('continue the season of Ordinary FC')
  expect(location.pathname).toBe('/')
  await landSeason(loaded)
  expect(await homeOffer()).toBe('continue the season of Ordinary FC')
}, 20_000)

it('shows the Home when Forward goes to a season that was still loading when its account signed out', async () => {
  await savedSeason('league')
  await openApp('/play', '/')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })

  await closeApp()
  const loaded = holdSeasonCode()
  const { signIn, signOut } = await loadApp({ lateAuth: 'held' })
  await act(async () => { signIn() })
  await traverse('back')
  await act(async () => { signOut() })
  await traverse('forward')
  await homeOffer()
  expect(location.pathname).toBe('/')

  await act(async () => { loaded() })
  await vi.dynamicImportSettled()
  await homeOffer()
  expect(screen.queryByRole('button', { name: 'rematches of Ordinary FC' })).toBeNull()
}, 20_000)

it('shows the Home, not an empty page, when Back goes to a loaded season that a replay took out of memory', async () => {
  await savedSeason('league')
  await openApp('/play', '/')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
  await reload({ lateAuth: true })
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })

  configs.archive = await archiveReplay()
  await openPage('/arquivo')
  await press('start from the archive')
  await startHeld(1)
  await endMinimumWait(1)
  expect(await openedGame()).toContain('Replay FC')
  await browserBack()
  await screen.findByRole('button', { name: 'start from the archive' })
  await browserBack()
  expect(await homeOffer()).toBe('continue the season of Ordinary FC')
  expect(location.pathname).toBe('/')
}, 20_000)

it.each(shells)('keeps the page of a saved draft after Back and Forward before the account is known ($shell)', async ({ width }) => {
  vi.stubGlobal('matchMedia', widthMedia(() => width))
  await openGames[0].open('/')
  const before = (await progressOf(USER)).draft!

  const { signIn } = await reload({ lateAuth: 'held' })
  await browserBack()
  await traverse('forward')
  expect(location.pathname).toBe('/play')
  expect(navigationEntry()).toMatchObject({ index: 1 })
  expect(screen.queryByRole('button', { name: 'start from the Home' })).toBeNull()

  await act(async () => { signIn() })
  expect(await openedGame()).toContain('Ordinary FC')
  expect(location.pathname).toBe('/play')
  expect(navigationEntry()).toMatchObject({ index: 1, screen: 'draft' })
  expect((await progressOf(USER)).draft).toEqual({ ...before, savedAtMs: expect.any(Number) })
}, 20_000)

const STALE: DailyClientGateResult = {
  status: 'stale', mismatches: ['client-build'], serverClientBuildId: '2026-12-22.1', serverEngineVersion: 8,
  serverEngineFingerprint: 'a'.repeat(64),
}
/** The time App gives the loading screen to leave the page before the update. */
const NOTICE_PAUSE_MS = 50
type Settle = { resolve: (applied: boolean) => void }
/** Taps the ranked Daily while the server does not answer. The return value is its answer. */
async function tapUnansweredDaily() {
  let answer: (result: DailyClientGateResult) => void = () => {}
  gate.check.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
  configs.home = await rankedDaily()
  await openApp('/', '/arquivo')
  await press('start from the Home')
  await waitFor(() => expect(gate.check).toHaveBeenCalledTimes(1))
  return (result: DailyClientGateResult) => act(async () => {
    answer(result)
    await new Promise((done) => setTimeout(done, 0))
  })
}

it('shows the loading screen at the tap, before the server answers, and opens one game', async () => {
  const answer = await tapUnansweredDaily()
  expect(loadingScreen()).toBeTruthy()
  // The minimum time already runs: the wait for the server is part of it.
  expect(minimumWaits).toHaveLength(1)
  // Longer than the draw takes to say it is ready, and it still does not say so.
  await act(async () => { await new Promise((done) => setTimeout(done, 1_300)) })
  expect(loadingScreen()?.textContent).toContain('drawing your opponent...')

  fireEvent.click(screen.getByRole('button', { name: 'start from the Home' }))
  expect(gate.check).toHaveBeenCalledTimes(1)
  expect(await attemptsUsed()).toBe(0)

  await answer({ status: 'current' })
  await startHeld(1)
  await waitFor(() => expect(loadingScreen()?.textContent).toContain('your sheet is ready!'))
  await endMinimumWait(1)
  expect(await openedGame()).toContain('Daily FC')
  expect(loadingScreen()).toBeNull()
  expect(await attemptsUsed()).toBe(1)
  expect(startEvents().sort()).toEqual(['daily_started', 'draft_started'])
}, 20_000)

it('uses no attempt when Back leaves the loading screen before the server answers', async () => {
  const answer = await tapUnansweredDaily()
  expect(loadingScreen()).toBeTruthy()

  await browserBack()
  expect(location.pathname).toBe('/arquivo')
  expect(loadingScreen()).toBeNull()

  await answer({ status: 'current' })
  await vi.dynamicImportSettled()
  expect(loadingScreen()).toBeNull()
  expect(starts.settled).toBe(0)
  expect(await attemptsUsed()).toBe(0)
  expect(await savedDraftTeam()).toBeUndefined()
  expect(startEvents()).toEqual([])
}, 20_000)

it.each([
  ['site', false, /page will reload/i],
  ['app', true, /requires the latest app version/i],
])('takes the loading screen away before the update notice on the %s', async (_where, isNative, text) => {
  native.enabled = isNative
  const alerts: { text: string; loading: boolean }[] = []
  vi.spyOn(window, 'alert').mockImplementation((message) => {
    alerts.push({ text: String(message), loading: loadingScreen() !== null })
  })
  let updated: (applied: boolean) => void = () => {}
  gate.update.mockImplementationOnce(() => new Promise((resolve) => { updated = resolve }))
  const answer = await tapUnansweredDaily()
  expect(loadingScreen()).toBeTruthy()

  await answer(STALE)
  if (isNative) {
    await waitFor(() => expect(gate.update).toHaveBeenCalledTimes(1))
    await act(async () => { updated(false) })
  }
  // The app shell tells it in its sheet, the site in the browser's alert().
  await waitFor(() => expect(alerts.length > 0 || screen.queryByRole('dialog', { name: text }) !== null).toBe(true))
  expect(loadingScreen()).toBeNull()
  for (const alert of alerts) {
    expect(alert.text).toMatch(text)
    expect(alert.loading).toBe(false)
  }
  if (!isNative) await waitFor(() => expect(gate.reload).toHaveBeenCalledWith('2026-12-22.1'))
  expect(await attemptsUsed()).toBe(0)
  expect(startEvents()).toEqual([])
}, 20_000)

it('leaves the Home usable while the app downloads its update, and shows no notice after the person moved on', async () => {
  native.enabled = true
  await savedSeason('league')
  const alerts = vi.spyOn(window, 'alert').mockImplementation(() => {})
  let updated: (applied: boolean) => void = () => {}
  const loadingAtDownload: boolean[] = []
  gate.update.mockImplementationOnce(() => new Promise((resolve) => {
    loadingAtDownload.push(loadingScreen() !== null)
    updated = resolve
  }))
  const answer = await tapUnansweredDaily()
  expect(loadingScreen()).toBeTruthy()

  await answer(STALE)
  await waitFor(() => expect(loadingAtDownload).toEqual([false]))
  expect(loadingScreen()).toBeNull()
  await press('continue the season of Ordinary FC')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })

  await act(async () => {
    updated(false)
    await new Promise((done) => setTimeout(done, 100))
  })
  expect(alerts).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: /requires the latest app version/i })).toBeNull()
  expect(location.pathname).toBe('/play')
  expect(await attemptsUsed()).toBe(0)
  expect(startEvents()).toEqual([])
}, 20_000)

it.each([
  ['pt', 'Atualização do app', /Atualizando o app.*toque de novo para jogar/],
  ['en', 'App update', /Updating the app.*tap again to play/],
  ['es', 'Actualización de la app', /Actualizando la app.*toca de nuevo para jugar/],
] as const)('tells in %s that the app is updating until the download fails, and keeps the Home usable', async (lang, name, text) => {
  native.enabled = true
  setLang(lang)
  await savedSeason('league')
  let updated: (applied: boolean) => void = () => {}
  gate.update.mockImplementationOnce(() => new Promise((resolve) => { updated = resolve }))
  const updateNotice = () => screen.queryByRole('complementary', { name })
  const answer = await tapUnansweredDaily()
  expect(updateNotice()).toBeNull()

  await answer(STALE)
  await waitFor(() => expect(gate.update).toHaveBeenCalledTimes(1))
  expect(updateNotice()?.textContent).toMatch(text)
  expect(loadingScreen()).toBeNull()
  await press('start from the Home')
  expect(gate.check).toHaveBeenCalledTimes(1)
  expect(updateNotice()).toBeTruthy()

  const { setNoticeHost } = await import('../src/confirm')
  let closeSheet: () => void = () => {}
  const removeHost = setNoticeHost(() => new Promise((resolve) => { closeSheet = resolve }))
  await act(async () => { updated(false) })
  expect(updateNotice()).toBeNull()
  await act(async () => { closeSheet() })
  removeHost()
  await press('continue the season of Ordinary FC')
  await screen.findByRole('button', { name: 'rematches of Ordinary FC' })
}, 20_000)

it.each([
  ['the download ends', async (settle: Settle) => { await act(async () => { settle.resolve(true) }) }],
  ['the person leaves the Home', async () => { await browserBack() }],
])('takes the notice of the download away when %s', async (_when, end) => {
  native.enabled = true
  let settle: Settle = { resolve: () => {} }
  gate.update.mockImplementationOnce(() => new Promise((resolve) => { settle = { resolve } }))
  const answer = await tapUnansweredDaily()
  await answer(STALE)
  expect(await screen.findByRole('complementary', { name: 'App update' })).toBeTruthy()

  await end(settle)
  expect(screen.queryByRole('complementary', { name: 'App update' })).toBeNull()
}, 20_000)

/** Taps the ranked Daily on an old version of the app. Each update it starts stays open in `downloads`. */
async function tapStaleDaily() {
  native.enabled = true
  const downloads: { end: (applied: boolean) => void; fail: (error: Error) => void }[] = []
  gate.check.mockResolvedValue(STALE)
  gate.update.mockImplementation(() => new Promise((end, fail) => { downloads.push({ end, fail }) }))
  configs.home = await rankedDaily()
  const app = await openApp('/', '/arquivo')
  await press('start from the Home')
  await screen.findByRole('complementary', { name: 'App update' })
  return { ...app, downloads }
}
const updateSheet = () => screen.queryByRole('dialog', { name: /requires the latest app version/i })

const nativeShells = [{ shell: 'on', on: true }, { shell: 'off', on: false }]
async function setNativeShell(on: boolean) {
  native.enabled = true
  localStorage.setItem('38-0:flags:override:v1', JSON.stringify({ app_shell: on }))
  await (await import('../src/remoteFlags')).refreshRemoteFlags()
}

it.each(nativeShells)('keeps the notice of the download out of the page, which would not let it stick (app shell $shell)', async ({ on }) => {
  await setNativeShell(on)
  const { downloads } = await tapStaleDaily()
  await act(async () => { await (await import('../src/remoteFlags')).remoteFlagsReady(0) })
  const page = document.querySelector('.app')!
  expect(page.classList.contains('app-shell-on')).toBe(on)
  expect(screen.getByRole('complementary', { name: 'App update' }).nextElementSibling).toBe(page)
  await act(async () => { downloads[0].end(true) })
}, 20_000)

it('keeps the notice of a new download when the one of a start that was left ends', async () => {
  const { downloads } = await tapStaleDaily()
  await browserBack()
  await traverse('forward')
  expect(screen.queryByRole('complementary', { name: 'App update' })).toBeNull()
  await press('start from the Home')
  await waitFor(() => expect(downloads).toHaveLength(2))
  expect(screen.getByRole('complementary', { name: 'App update' })).toBeTruthy()

  await act(async () => { downloads[0].end(false) })
  expect(screen.getByRole('complementary', { name: 'App update' })).toBeTruthy()
  expect(updateSheet()).toBeNull()

  await act(async () => { downloads[1].end(true) })
  expect(screen.queryByRole('complementary', { name: 'App update' })).toBeNull()
}, 20_000)

it('takes the notice of the download away when the download throws, and the next tap asks again', async () => {
  const { downloads } = await tapStaleDaily()
  const failed = expect(homeStart.result).rejects.toThrow('the updater broke')
  await act(async () => { downloads[0].fail(new Error('the updater broke')) })
  await failed
  expect(screen.queryByRole('complementary', { name: 'App update' })).toBeNull()

  await press('start from the Home')
  await waitFor(() => expect(downloads).toHaveLength(2))
}, 20_000)

it('takes the notice of the download away, with no sheet, when it ends after the account changed', async () => {
  const { downloads, switchAccount } = await tapStaleDaily()
  await act(async () => { switchAccount('patron-2') })
  expect(screen.getByRole('complementary', { name: 'App update' })).toBeTruthy()

  await act(async () => { downloads[0].end(false) })
  expect(screen.queryByRole('complementary', { name: 'App update' })).toBeNull()
  expect(updateSheet()).toBeNull()
}, 20_000)

it.each([
  ['site', false],
  ['app', true],
])('neither updates nor tells about it on the %s when Back comes right after the loading screen leaves', async (_where, isNative) => {
  native.enabled = isNative
  const alerts = vi.spyOn(window, 'alert').mockImplementation(() => {})
  const answer = await tapUnansweredDaily()
  const passed = globalThis.setTimeout
  let endPause: (() => void) | null = null
  vi.stubGlobal('setTimeout', (callback: () => void, ms?: number, ...args: []) => {
    if (ms !== NOTICE_PAUSE_MS || endPause) return passed(callback, ms, ...args)
    endPause = callback
    return 0
  })
  await answer(STALE)
  await waitFor(() => expect(endPause).not.toBeNull())
  expect(loadingScreen()).toBeNull()

  await browserBack()
  expect(location.pathname).toBe('/arquivo')
  await act(async () => {
    endPause!()
    await new Promise((done) => setTimeout(done, 0))
    await vi.dynamicImportSettled()
  })
  expect(gate.update).not.toHaveBeenCalled()
  expect(gate.reload).not.toHaveBeenCalled()
  expect(alerts).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('complementary', { name: 'App update' })).toBeNull()
  expect(await attemptsUsed()).toBe(0)
  expect(startEvents()).toEqual([])
}, 20_000)

it.each([
  ['the extra ranked Daily', extraDaily],
  ['an ordinary game', async () => ordinary],
])('asks before the loading screen of %s, and a no neither shows it nor asks the server', async (_what, configure) => {
  await openRankedDaily()
  await browserBack()
  expect(gate.check).toHaveBeenCalledTimes(1)
  let answer: (yes: boolean) => void = () => {}
  const { setConfirmHost } = await import('../src/confirm')
  const asked = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve }))
  const removeHost = setConfirmHost(asked)
  let shown = 0
  const observer = new MutationObserver(() => { if (loadingScreen()) shown += 1 })
  observer.observe(document.body, { childList: true, subtree: true })
  try {
    configs.home = await configure()
    await press('start from the Home')
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
    expect(loadingScreen()).toBeNull()
    await act(async () => {
      answer(false)
      await new Promise((done) => setTimeout(done, 0))
      await vi.dynamicImportSettled()
    })
  } finally {
    observer.disconnect()
    removeHost()
  }

  expect(shown).toBe(0)
  // Only the start of the Daily itself reached the server and the loading screen.
  expect(gate.check).toHaveBeenCalledTimes(1)
  expect(minimumWaits).toHaveLength(1)
  expect(starts.settled).toBe(1)
  expect(await savedDraftTeam()).toBe('Daily FC')
}, 20_000)
