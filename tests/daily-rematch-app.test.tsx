// @vitest-environment jsdom
//
// App's side of the Daily rematch with a friend: the `/revanches` screen, and the start-time
// re-check of `handleStart`. A rematch run asks for no tier (the Patrono gate is on the server,
// where the Patrono creates the rematch), but it never starts without the row it answers, never
// before the ranked attempts of today's Daily are used, and never in place of a ranked Daily in
// progress. It asks the server nothing at the start and sends its own event.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'
import { draftOpened } from './draftOpened'

const appMocks = vi.hoisted(() => ({
  checkDailyClientCurrent: vi.fn(async () => ({ status: 'current' as const })),
  startDraftFlow: vi.fn(),
  /** The config the stub of the rematches screen starts: what a forged or stale screen could send. */
  config: null as unknown,
}))

vi.mock('../src/dailyClientGate', () => ({
  checkDailyClientCurrent: appMocks.checkDailyClientCurrent,
}))

vi.mock('../src/gameFlow', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/gameFlow')>(),
  startDraftFlow: appMocks.startDraftFlow,
}))

// The screen under test is App. Its rematches screen is a button that starts whatever the test
// set, with no check of its own; the plans page and the draft print what they were opened with.
vi.mock('../src/screens/DailyRematch', () => ({
  DailyRematch: ({ onStart }: { onStart: (config: GameConfig) => void }) => (
    <button type="button" onClick={() => onStart(appMocks.config as GameConfig)}>start the rematch</button>
  ),
}))
vi.mock('../src/screens/Benefits', () => ({
  Benefits: ({ surface }: { surface: string | null }) => <p data-testid="plans-page">{surface ?? 'no surface'}</p>,
}))
vi.mock('../src/screens/Draft', () => ({
  Draft: () => <p data-testid="draft-screen">draft</p>,
}))

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: null, email: null, isRegistered: false, paid: false,
    patron: false, renewsAt: null, provider: null, subscriptionActive: false, discordId: null, displayName: null,
    displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true, cloudEnabled: false,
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
    ...overrides,
  } as AuthValue
}
const account = (id: string, tier: Partial<AuthValue>) =>
  authValue({ userId: id, email: `${id}@test.local`, isRegistered: true, displayName: id, ...tier })
const MEMBER = () => account('member-1', { paid: true })
const FREE = () => account('free-1', {})

async function renderApp(auth: AuthValue) {
  const [{ default: App }, { AuthCtx }, { setActiveStorageUser }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/storageScope'),
  ])
  // AuthProvider does this for a real session; the test hands App the session directly.
  setActiveStorageUser(auth.userId)
  render(<AuthCtx.Provider value={auth}><App /></AuthCtx.Provider>)
  return screen.findByRole('button', { name: 'start the rematch' })
}

const REMATCH = { id: 'rematch-1', rival: { userKey: 'ab'.repeat(32), displayName: 'Fulano' } }

/** The rematch config of a day, as the real screen builds it. */
async function rematchConfig(date: string | 'today', over: Partial<GameConfig> = {}): Promise<GameConfig> {
  const [{ dailyRematchConfig }, { challengeDayIndex, dailyChallengeFor }, { dailyDuelDayIndexForDate }] = await Promise.all([
    import('../src/dailyRematch'),
    import('../src/engine/daily'),
    import('../src/data/dailyDuels'),
  ])
  const day = date === 'today' ? challengeDayIndex(Date.now()) : dailyDuelDayIndexForDate(date)
  return { ...dailyRematchConfig(REMATCH, dailyChallengeFor('br', day), 'Test XI'), ...over }
}

function eventNames(gtag: ReturnType<typeof vi.fn>): string[] {
  return gtag.mock.calls.filter((call) => call[0] === 'event').map((call) => call[1] as string)
}

let gtag: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  setLang('pt')
  window.history.pushState(null, '', '/revanches')
  appMocks.checkDailyClientCurrent.mockResolvedValue({ status: 'current' })
  appMocks.startDraftFlow.mockReset().mockResolvedValue({ rng: () => 0.5, draft: { stub: true }, rosterDraft: null })
  gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
})

afterEach(() => {
  cleanup()
  delete (window as unknown as { gtag?: unknown }).gtag
  vi.restoreAllMocks()
  window.history.pushState(null, '', '/')
  localStorage.clear()
  vi.resetModules()
})

describe('the rematches screen in App', () => {
  it.each([
    ['pt', 'Revanches'],
    ['en', 'Rematches'],
    ['es', 'Revanchas'],
  ] as const)('lives at /revanches, with its name in the header path, in %s', async (lang, crumb) => {
    setLang(lang)
    const { screenFromUrl, urlForScreen } = await import('../src/appUrls')
    expect(screenFromUrl(new URL('https://38zero.com.br/revanches'))).toBe('dailyRematch')
    expect(screenFromUrl(new URL('https://38zero.com.br/revanches/'))).toBe('dailyRematch')
    expect(urlForScreen('dailyRematch')).toBe('/revanches')
    await renderApp(FREE())
    expect(document.querySelector('.site-header-crumb')?.textContent).toContain(crumb)
  })

  it('counts its page view under its own name', async () => {
    await renderApp(FREE())
    await waitFor(() => expect(gtag.mock.calls.some((call) => call[0] === 'event' && call[1] === 'page_view'
      && String(call[2]?.page_path ?? call[2]?.page_location ?? '').includes('/revanches'))).toBe(true))
  })
})

describe('starting a rematch run (the re-check of handleStart)', () => {
  it('starts the draft of a free account as a replay: no tier asked, its own attempt and event, no word to the server', async () => {
    // A config with the attempt of a ranked run, as a forged caller would send it.
    appMocks.config = await rematchConfig('2026-11-19', { dailyAttempt: 1 })
    fireEvent.click(await renderApp(FREE()))

    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1))
    const [config, paid, trace, owner] = appMocks.startDraftFlow.mock.calls[0]
    const { DAILY_REPLAY_ATTEMPT } = await import('../src/dailyReplayRun')
    const { PREVIOUS_ENGINE_VERSION } = await import('../src/engine/engineVersion')
    expect(config).toMatchObject({
      daily: 157, dailyReplay: 'rematch', dailyAttempt: DAILY_REPLAY_ATTEMPT, engineVersion: PREVIOUS_ENGINE_VERSION,
      dailyRematch: { id: 'rematch-1', rivalName: 'Fulano' },
    })
    expect(trace).toMatchObject({ a: DAILY_REPLAY_ATTEMPT })
    expect(paid).toBe(false)
    expect(owner).toBe('free-1')
    // No plans page, and no client probe of daily-challenge-submit: a replay submits nothing.
    expect(screen.queryByTestId('plans-page')).toBeNull()
    expect(appMocks.checkDailyClientCurrent).not.toHaveBeenCalled()

    await draftOpened()
    expect(location.pathname).toBe('/play')
    // The strip of the campaign names the rematch and the rival.
    expect(document.querySelector('.edition-strip-replay')?.textContent).toBe('Revanche · #157 (19/11) · contra Fulano')
    // Its own event; never the events of the archive or of the Daily of today.
    const started = gtag.mock.calls.find((call) => call[1] === 'daily_rematch_started')
    const { compSlug } = await import('../src/analytics')
    expect(started?.[2]).toMatchObject({ daily_id: 157, mode: compSlug(config.league, config.mode) })
    expect(eventNames(gtag)).not.toContain('daily_archive_started')
    expect(eventNames(gtag)).not.toContain('daily_started')
    expect(eventNames(gtag)).not.toContain('daily_challenge')
    expect(eventNames(gtag)).toContain('draft_started')
  })

  it('still asks a Patrono for an archive run: the kind of the replay decides the gate', async () => {
    appMocks.config = { ...await rematchConfig('2026-11-19'), dailyReplay: 'archive', dailyRematch: undefined }
    fireEvent.click(await renderApp(FREE()))
    expect((await screen.findByTestId('plans-page')).textContent).toBe('patron_daily_archive_lock')
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    expect(eventNames(gtag)).not.toContain('daily_rematch_started')
  })

  it.each([
    ['no rematch at all', undefined],
    ['a rematch without its id', { id: '', rivalName: 'Fulano' }],
  ])('refuses to start with %s: the run could never send its result', async (_what, dailyRematch) => {
    appMocks.config = { ...await rematchConfig('2026-11-19'), dailyRematch }
    fireEvent.click(await renderApp(MEMBER()))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    expect(screen.queryByTestId('plans-page')).toBeNull()
    expect(location.pathname).toBe('/revanches')
    expect(eventNames(gtag)).not.toContain('daily_rematch_started')
    expect(eventNames(gtag)).not.toContain('draft_started')
  })

  it('holds a rematch of today\'s Daily until the ranked attempts of today are used: two for a member', async () => {
    const { challengeDayIndex, dailyChallengeFor } = await import('../src/engine/daily')
    const { recordDailyPlay } = await import('../src/persistence')
    const today = dailyChallengeFor('br', challengeDayIndex(Date.now()))
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    appMocks.config = await rematchConfig('today')
    const button = await renderApp(MEMBER())

    // One ranked attempt used: a member still has the second.
    recordDailyPlay(today.group, today.dayIndex, 'member-1')
    fireEvent.click(button)
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Jogue o seu Desafio de hoje primeiro'))
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    expect(eventNames(gtag)).not.toContain('daily_rematch_started')

    recordDailyPlay(today.group, today.dayIndex, 'member-1')
    fireEvent.click(button)
    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1))
    expect(alert).toHaveBeenCalledTimes(1)
    expect(appMocks.startDraftFlow.mock.calls[0][0]).toMatchObject({ daily: today.number, dailyReplay: 'rematch' })
    // The rematch used no attempt of its own.
    const { dailyAttemptsToday } = await import('../src/persistence')
    expect(dailyAttemptsToday(today.group, today.dayIndex, 'member-1')).toBe(2)
    await draftOpened()
  })

  it('lets a free friend play a rematch of a full Season, the Daily a free account never plays ranked', async () => {
    const { dailyChallengeAccess } = await import('../src/entitlements')
    expect(dailyChallengeAccess('brasileirao', 'season', false, Date.now()).canEnter).toBe(false)
    appMocks.config = await rematchConfig('2026-11-19', { league: 'brasileirao', mode: 'season' })
    fireEvent.click(await renderApp(FREE()))
    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('plans-page')).toBeNull()
    await draftOpened()
  })

  it('waits for a ranked Daily in progress instead of taking its place', async () => {
    // The ranked Daily of a day, started for real: its draft is saved and its attempt used.
    const { startDraftFlow } = await vi.importActual<typeof import('../src/gameFlow')>('../src/gameFlow')
    const { createDailyChallengeTrace } = await import('../src/dailyLeaderboard')
    const ranked: GameConfig = { ...await rematchConfig('2026-11-18'), dailyAttempt: 1, engineVersion: 7 }
    delete ranked.dailyReplay
    delete ranked.dailyRematch
    const daily = ranked.daily
    await startDraftFlow(ranked, false, createDailyChallengeTrace({
      formationId: ranked.formationId, style: ranked.style, attempt: 1, encyclopedia: ranked.encyclopedia,
    }), 'free-1')
    expect(localStorage.getItem('38-0:draft-progress:user:free-1')).toBeTruthy()

    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    appMocks.config = await rematchConfig('2026-11-19')
    fireEvent.click(await renderApp(FREE()))

    await waitFor(() => expect(alert).toHaveBeenCalledWith(
      'Você tem um Desafio do Dia em andamento. Termine-o antes de jogar a revanche.',
    ))
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    const kept = JSON.parse(localStorage.getItem('38-0:draft-progress:user:free-1')!).config
    expect(kept).toMatchObject({ daily, dailyAttempt: 1 })
    expect(kept.dailyReplay).toBeUndefined()
  })
})
