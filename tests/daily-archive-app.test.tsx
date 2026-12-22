// @vitest-environment jsdom
//
// App's side of the archive of past Dailies: the `/arquivo` screen, and the start-time re-check of
// `handleStart`. A config that replays a Daily starts only for a Patrono, whatever built it (a
// hidden button is no gate), asks the server nothing and never takes the place of a ranked Daily
// that already used its attempt.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'

const appMocks = vi.hoisted(() => ({
  checkDailyClientCurrent: vi.fn(async () => ({ status: 'current' as const })),
  startDraftFlow: vi.fn(),
  /** The config the stub of the archive screen starts: what a forged or stale screen could send. */
  config: null as unknown,
}))

vi.mock('../src/dailyClientGate', () => ({
  checkDailyClientCurrent: appMocks.checkDailyClientCurrent,
}))

// The Patrono streak shield of a Daily start (src/streakShield.ts), in an object of its own.
const shieldMocks = vi.hoisted(() => ({
  beforeDaily: vi.fn<(account: unknown, dailyNumber: number) => Promise<'skipped'>>(async () => 'skipped'),
}))
vi.mock('../src/streakShield', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/streakShield')>(),
  applyStreakShieldBeforeDaily: shieldMocks.beforeDaily,
}))

vi.mock('../src/gameFlow', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/gameFlow')>(),
  startDraftFlow: appMocks.startDraftFlow,
}))

// The screen under test is App. Its archive screen is a button that starts whatever the test set,
// with no tier check of its own; the plans page and the draft print what they were opened with.
vi.mock('../src/screens/DailyArchive', () => ({
  DailyArchive: ({ onStart }: { onStart: (config: GameConfig) => void }) => (
    <button type="button" onClick={() => onStart(appMocks.config as GameConfig)}>start the replay</button>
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
const PATRON = () => account('patron-1', { paid: true, patron: true })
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
  return screen.findByRole('button', { name: 'start the replay' })
}

// A start outlives its test: it holds the loading screen for a while and then goes to /play, even with the app
// unmounted. A test that starts a draft waits for it here, or the next test opens the app on /play.
const draftOpened = () => screen.findByTestId('draft-screen')

/** The archive config of a past day, as the real screen builds it. */
async function archiveConfig(date: string, over: Partial<GameConfig> = {}): Promise<GameConfig> {
  const [{ dailyArchiveConfig }, { dailyChallengeFor }, { dailyDuelDayIndexForDate }] = await Promise.all([
    import('../src/dailyArchive'),
    import('../src/engine/daily'),
    import('../src/data/dailyDuels'),
  ])
  return { ...dailyArchiveConfig(dailyChallengeFor('br', dailyDuelDayIndexForDate(date)), 'Test XI'), ...over }
}

function eventNames(gtag: ReturnType<typeof vi.fn>): string[] {
  return gtag.mock.calls.filter((call) => call[0] === 'event').map((call) => call[1] as string)
}

let gtag: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  setLang('pt')
  window.history.pushState(null, '', '/arquivo')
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

describe('the archive screen in App', () => {
  it('lives at /arquivo, with its name in the header path', async () => {
    const { screenFromUrl, urlForScreen } = await import('../src/appUrls')
    expect(screenFromUrl(new URL('https://38zero.com.br/arquivo'))).toBe('dailyArchive')
    expect(screenFromUrl(new URL('https://38zero.com.br/arquivo/'))).toBe('dailyArchive')
    expect(urlForScreen('dailyArchive')).toBe('/arquivo')
    await renderApp(FREE())
    expect(document.querySelector('.site-header-crumb')?.textContent).toContain('Arquivo')
  })
})

describe('starting a replay (the re-check of handleStart)', () => {
  it.each([
    ['a visitor', () => authValue()],
    ['a free account', FREE],
    ['a member', MEMBER],
  ])('opens the plans page on the archive surface for %s, and starts nothing', async (_who, auth) => {
    appMocks.config = await archiveConfig('2026-11-19')
    fireEvent.click(await renderApp(auth()))

    expect((await screen.findByTestId('plans-page')).textContent).toBe('patron_daily_archive_lock')
    expect(location.pathname).toBe('/benefits')
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    expect(appMocks.checkDailyClientCurrent).not.toHaveBeenCalled()
    expect(eventNames(gtag)).not.toContain('daily_archive_started')
    expect(eventNames(gtag)).not.toContain('draft_started')
  })

  it('starts the draft of a Patrono as a replay: its own attempt, its own event, no word to the server', async () => {
    // A config with the attempt of a ranked run, as a forged caller would send it.
    appMocks.config = await archiveConfig('2026-11-19', { dailyAttempt: 1 })
    fireEvent.click(await renderApp(PATRON()))

    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1))
    const [config, paid, trace, owner] = appMocks.startDraftFlow.mock.calls[0]
    const { DAILY_REPLAY_ATTEMPT } = await import('../src/dailyReplayRun')
    const { PREVIOUS_ENGINE_VERSION } = await import('../src/engine/engineVersion')
    expect(config).toMatchObject({
      daily: 157, dailyReplay: 'archive', dailyAttempt: DAILY_REPLAY_ATTEMPT, engineVersion: PREVIOUS_ENGINE_VERSION,
    })
    expect(trace).toMatchObject({ a: DAILY_REPLAY_ATTEMPT })
    expect(paid).toBe(true)
    expect(owner).toBe('patron-1')
    // No client probe of daily-challenge-submit: a replay uses no attempt and submits nothing.
    expect(appMocks.checkDailyClientCurrent).not.toHaveBeenCalled()

    await draftOpened()
    expect(location.pathname).toBe('/play')
    // The strip of the campaign names the archive day.
    expect(document.querySelector('.edition-strip-replay')?.textContent).toBe('Arquivo de Desafios · #157 (19/11)')
    // Its own event; never the events of the Daily of today.
    const archiveStart = gtag.mock.calls.find((call) => call[1] === 'daily_archive_started')
    const { compSlug } = await import('../src/analytics')
    expect(archiveStart?.[2]).toMatchObject({ daily_id: 157, mode: compSlug(config.league, config.mode) })
    expect(eventNames(gtag)).not.toContain('daily_started')
    expect(eventNames(gtag)).not.toContain('daily_challenge')
    expect(eventNames(gtag)).toContain('draft_started')
  })

  it('starts no replay of a day the archive does not hold: today and the two days the ranking still takes', async () => {
    const [{ dailyArchiveConfig }, { challengeDayIndex, challengeNumber, dailyChallengeFor }] = await Promise.all([
      import('../src/dailyArchive'),
      import('../src/engine/daily'),
    ])
    const today = challengeDayIndex(Date.now())
    const replayOf = (daysBack: number) => dailyArchiveConfig(dailyChallengeFor('br', today - daysBack), 'Test XI')
    const start = await renderApp(PATRON())
    for (const daysBack of [0, 1, 2]) {
      appMocks.config = replayOf(daysBack)
      fireEvent.click(start)
      await act(async () => { await new Promise((done) => setTimeout(done, 150)) })
      expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    }
    expect(location.pathname).toBe('/arquivo')
    expect(screen.queryByTestId('plans-page')).toBeNull()
    expect(eventNames(gtag)).not.toContain('daily_archive_started')

    // The first day outside that window starts, on the same page: nothing above left a start on its way.
    appMocks.config = replayOf(3)
    fireEvent.click(start)
    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1))
    expect(appMocks.startDraftFlow.mock.calls[0][0]).toMatchObject({ daily: challengeNumber(today - 3), dailyReplay: 'archive' })
    await draftOpened()
  })

  it('still asks the client gate for the ranked Daily of the day', async () => {
    const solo: GameConfig = { ...await archiveConfig('2026-11-19') }
    delete solo.daily
    delete solo.dailyReplay
    const { challengeDayIndex, challengeNumber, dailyChallengeFor } = await import('../src/engine/daily')
    const today = dailyChallengeFor('br', challengeDayIndex(Date.now()))
    appMocks.config = {
      ...solo, league: today.league, mode: today.mode, formationId: today.formationId, style: today.style,
      stars: today.stars, seed: today.seed, daily: challengeNumber(today.dayIndex), dailyAttempt: 1,
    }
    fireEvent.click(await renderApp(PATRON()))
    await waitFor(() => expect(appMocks.checkDailyClientCurrent).toHaveBeenCalledTimes(1))
    await draftOpened()
  })

  it('waits for a ranked Daily in progress instead of taking its place', async () => {
    // The ranked Daily of a day, started for real: its draft is saved and its attempt used.
    const { startDraftFlow } = await vi.importActual<typeof import('../src/gameFlow')>('../src/gameFlow')
    const { createDailyChallengeTrace } = await import('../src/dailyLeaderboard')
    const ranked: GameConfig = { ...await archiveConfig('2026-11-18'), dailyAttempt: 1, engineVersion: 7 }
    delete ranked.dailyReplay
    const daily = ranked.daily
    await startDraftFlow(ranked, true, createDailyChallengeTrace({
      formationId: ranked.formationId, style: ranked.style, attempt: 1, encyclopedia: ranked.encyclopedia,
    }), 'patron-1')
    const savedDraft = localStorage.getItem('38-0:draft-progress:user:patron-1')
    expect(savedDraft).toBeTruthy()

    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    appMocks.config = await archiveConfig('2026-11-19')
    fireEvent.click(await renderApp(PATRON()))

    await waitFor(() => expect(alert).toHaveBeenCalledWith(
      'Você tem um Desafio do Dia em andamento. Termine-o antes de jogar um Desafio do Arquivo.',
    ))
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem('38-0:draft-progress:user:patron-1')!).config).toMatchObject({ daily, dailyAttempt: 1 })
    expect(JSON.parse(localStorage.getItem('38-0:draft-progress:user:patron-1')!).config.dailyReplay).toBeUndefined()
  })
})

describe('the streak shield at the start (src/streakShield.ts)', () => {
  it('asks for no shield when a replay starts: a replay is no play of today', async () => {
    shieldMocks.beforeDaily.mockResolvedValue('skipped')
    appMocks.config = await archiveConfig('2026-11-19')
    fireEvent.click(await renderApp(PATRON()))

    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1))
    expect(appMocks.startDraftFlow.mock.calls[0][0]).toMatchObject({ daily: 157, dailyReplay: 'archive' })
    expect(shieldMocks.beforeDaily).not.toHaveBeenCalled()
    await draftOpened()
  })

  it('still asks for it, and waits for the answer, before the ranked Daily of the day starts', async () => {
    let answer: (outcome: 'skipped') => void = () => {}
    shieldMocks.beforeDaily.mockReturnValue(new Promise<'skipped'>((resolve) => { answer = resolve }))
    const solo: GameConfig = { ...await archiveConfig('2026-11-19') }
    delete solo.daily
    delete solo.dailyReplay
    const { challengeDayIndex, challengeNumber, dailyChallengeFor } = await import('../src/engine/daily')
    const today = dailyChallengeFor('br', challengeDayIndex(Date.now()))
    const number = challengeNumber(today.dayIndex)
    appMocks.config = {
      ...solo, league: today.league, mode: today.mode, formationId: today.formationId, style: today.style,
      stars: today.stars, seed: today.seed, daily: number, dailyAttempt: 1,
    }
    fireEvent.click(await renderApp(PATRON()))

    await waitFor(() => expect(shieldMocks.beforeDaily).toHaveBeenCalledTimes(1))
    expect(shieldMocks.beforeDaily.mock.calls[0][1]).toBe(number)
    // The draft (which ticks the streak) waits for the shield.
    await act(async () => { await new Promise((done) => setTimeout(done, 150)) })
    expect(appMocks.startDraftFlow).not.toHaveBeenCalled()
    await act(async () => { answer('skipped') })
    await waitFor(() => expect(appMocks.startDraftFlow).toHaveBeenCalledTimes(1))
    await draftOpened()
  })
})
