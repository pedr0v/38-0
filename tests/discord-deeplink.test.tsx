// @vitest-environment jsdom
import './dom-setup'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import {
  loadGame,
  saveGame,
  saveMenuPrefs,
  type MenuPrefs,
  type SaveData,
} from '../src/persistence'
import { setLang } from '../src/i18n'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'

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

function authValue(overrides: Partial<AuthValue> = {}): AuthValue {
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
    ...overrides,
  } as AuthValue
}

afterEach(async () => {
  // The real App asks for lazy chunks as it renders (the screens, the squad pools). One still in flight
  // when the file ends makes vitest exit 1 with every test green (EnvironmentTeardownError). So:
  // unmount, when nothing can ask for another chunk; wait for the imports in flight; and only then the
  // reset, which would hide them from the wait.
  cleanup()
  await vi.dynamicImportSettled()
  window.history.pushState(null, '', '/')
  vi.resetModules()
})

function savedCampaign(teamName: string): SaveData {
  const userTeam: SaveData['userTeam'] = {
    id: 'user', name: teamName, shortName: 'XI', colors: { primary: '#111111', secondary: '#eeeeee' },
    ratings: { def: 80, mid: 80, atk: 80, overall: 80 }, mods: { own: 1, opp: 1 }, form: 0, isUser: true,
  }
  const userXI: SaveData['userXI'] = [{ pos: 'GOL', name: 'Keeper', overall: 80 }]
  const opponent = { ...userTeam, id: 'opponent', name: 'Opponent', shortName: 'OPP', isUser: false }
  return {
    config: {
      league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced',
      teamName, encyclopedia: false, manager: false, stars: false,
    },
    season: {
      id: 1, mode: 'roundRobin', league: 'english', teams: [userTeam, opponent], xiByTeam: [userXI, userXI], playerForm: {},
      userIndex: 0, fixtures: [[{ home: 0, away: 1 }]], round: 0,
      table: [
        { team: 0, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 },
        { team: 1, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 },
      ],
      history: [], phase: 'league', goals: {}, assists: {},
    },
    picks: [], userXI, userTeam, savedAt: teamName,
  }
}

function terminalDailyCampaign(teamName: string): SaveData {
  const save = savedCampaign(teamName)
  save.config = { ...save.config, daily: 1, dailyAttempt: 1 }
  save.dailyTrace = { v: 1, f: '4-3-3', s: 'balanced', a: 1, d: [] }
  save.rngState = 38
  save.season = {
    ...save.season,
    round: 1,
    phase: 'champion',
    table: [
      { team: 0, pts: 3, w: 1, d: 0, l: 0, gf: 1, ga: 0 },
      { team: 1, pts: 0, w: 0, d: 0, l: 1, gf: 0, ga: 1 },
    ],
    history: [{
      opponent: 1,
      home: true,
      score: { homeGoals: 1, awayGoals: 0 },
      scorers: ['Keeper'],
      oppScorers: [],
      events: [{ minute: 38, team: 'user', scorer: 'Keeper' }],
      label: 'Premier League · final round',
    }],
  }
  return save
}

function menuPrefs(teamName: string, formationId = '4-3-3'): MenuPrefs {
  return {
    league: 'english', modeByLeague: { english: 'roundRobin' }, formationId, style: 'balanced',
    teamName, encyclopedia: false, manager: false, stars: false,
  }
}

async function openCampaignConfig() {
  const ticket = await screen.findByLabelText(/Campaign ticket/i)
  fireEvent.click(within(ticket).getAllByRole('button')[0])
  return screen.findByRole('dialog', { name: /Campaign ticket/i })
}

async function flushEnglishPoolLoad() {
  const { loadPool } = await import('../src/data/squads')
  await act(async () => { await loadPool('english', false, ENGINE_VERSION) })
}

describe('Discord deep links', () => {
  it('opens the account modal for ?discord=verify', async () => {
    localStorage.setItem('38-0:lang', 'pt')
    setLang('pt')
    window.history.pushState(null, '', '/?discord=verify')
    const wakeAuth = vi.fn()
    const [{ default: App }, { AuthCtx }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
    ])

    render(
      <AuthCtx.Provider value={authValue({ wakeAuth })}>
        <App />
      </AuthCtx.Provider>,
    )

    expect(await screen.findByRole('dialog', { name: /Sua conta|Entrar ou criar conta/i })).toBeTruthy()
    expect(screen.getByLabelText(/E-mail/i)).toBeTruthy()
    await waitFor(() => expect(wakeAuth).toHaveBeenCalled())
  })

  it('cleans the ?discord=linked return in place and keeps the app history entry', async () => {
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    window.history.replaceState(null, '', '/?discord=linked')
    const refreshProfile = vi.fn(async () => true)
    const [{ default: App }, { AuthCtx }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
    ])

    render(
      <AuthCtx.Provider value={authValue({ refreshProfile })}>
        <App />
      </AuthCtx.Provider>,
    )

    await waitFor(() => expect(window.location.search).toBe(''))
    expect(refreshProfile).toHaveBeenCalledOnce()
    // The return replaced its own entry: the App still knows it as its first screen.
    expect(window.history.state).toEqual(expect.objectContaining({ __38zeroNavigation: { index: 0, screen: 'home' } }))
  })
})

describe('browser history routes', () => {
  it('keeps the rendered screen in sync with Back/Forward popstate URLs', async () => {
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    window.history.pushState(null, '', '/')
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

    act(() => {
      window.history.pushState(null, '', '/multi/ABC123')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { name: /Create an account to play online/i })).toBeTruthy()

    act(() => {
      window.history.pushState(null, '', '/')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(await screen.findByRole('heading', { level: 2, name: /TODAY'S TOP 3$/i })).toBeTruthy()
  })

  it('pushes the Trophy Room URL and returns Home with browser Back', async () => {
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
    const pushState = vi.spyOn(window.history, 'pushState')

    // The trophy room moved from a header chip into the ≡ menu.
    fireEvent.click(await screen.findByRole('button', { name: 'Open menu' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Menu' })).getByRole('button', { name: 'Trophies' }))

    expect(await screen.findByRole('heading', { name: /Trophy Room/i })).toBeTruthy()
    expect(window.location.pathname).toBe('/trophies')
    expect(pushState).toHaveBeenCalledWith(
      expect.anything(),
      '',
      expect.stringMatching(/^\/trophies(?:[?#]|$)/),
    )

    act(() => { window.history.back() })
    await waitFor(() => expect(window.location.pathname).toBe('/'))
    expect(await screen.findByRole('heading', { level: 2, name: /TODAY'S TOP 3$/i })).toBeTruthy()
    pushState.mockRestore()
  })

  it('lands on the Trophy Room after refreshing /trophies', async () => {
    localStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    setLang('en')
    window.history.replaceState(null, '', '/trophies')
    const [{ default: App }, { AuthCtx }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
    ])

    render(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )

    expect(await screen.findByRole('heading', { name: /Trophy Room/i })).toBeTruthy()
    expect(window.location.pathname).toBe('/trophies')
  })
})

describe('account-owned game progress', () => {
  it('drops account A state and shows only account B save after an identity transition', async () => {
    localStorage.clear()
    window.history.pushState(null, '', '/')
    expect(saveGame(savedCampaign('ACCOUNT A XI'), 'user-a')).toBe(true)
    saveMenuPrefs(menuPrefs('ACCOUNT A MENU'), 'user-a')
    expect(saveGame(savedCampaign('ACCOUNT B XI'), 'user-b')).toBe(true)
    saveMenuPrefs(menuPrefs('ACCOUNT B MENU', '4-4-2'), 'user-b')
    expect(loadGame('user-a')?.config.teamName).toBe('ACCOUNT A XI')
    expect(loadGame('user-b')?.config.teamName).toBe('ACCOUNT B XI')

    const [{ default: App }, { AuthCtx }, { setActiveStorageUser }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/storageScope'),
      import('../src/gameFlow'),
    ])
    setActiveStorageUser('user-a')
    const view = render(
      <AuthCtx.Provider value={authValue({ userId: 'user-a', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )
    let campaignDialog = await openCampaignConfig()
    expect(within(campaignDialog).getByPlaceholderText('TEAM NAME (OPTIONAL)')).toHaveProperty('value', 'ACCOUNT A MENU')
    fireEvent.click(within(campaignDialog).getByRole('button', { name: /Close/i }))

    fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
    expect(await screen.findByText(/ACCOUNT A XI · Premier League/)).toBeTruthy()

    setActiveStorageUser('user-b')
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-b', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )
    campaignDialog = await openCampaignConfig()
    expect(within(campaignDialog).getByPlaceholderText('TEAM NAME (OPTIONAL)')).toHaveProperty('value', 'ACCOUNT B MENU')
    fireEvent.click(within(campaignDialog).getByRole('button', { name: /Close/i }))
    fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
    expect(await screen.findByText(/ACCOUNT B XI · Premier League/)).toBeTruthy()
    expect(screen.queryByText(/ACCOUNT A XI/)).toBeNull()
    await flushEnglishPoolLoad()
  })

  it('keeps an in-flight anonymous match mounted when its progress is claimed by an empty account', async () => {
    localStorage.clear()
    window.history.pushState(null, '', '/')
    setLang('en')
    expect(saveGame(savedCampaign('ANONYMOUS LIVE XI'), null)).toBe(true)

    const [
      { default: App },
      { AuthCtx },
      { setActiveStorageUser },
      { claimAnonymousGameProgress, clearAnonymousGameClaimResult },
    ] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/storageScope'),
      import('../src/persistence'),
      import('../src/gameFlow'),
    ])
    setActiveStorageUser(null)
    const view = render(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )

    fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
    expect(await screen.findByText(/ANONYMOUS LIVE XI · Premier League/)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /^Play/i }))
    expect(await screen.findByRole('button', { name: /Skip to the end/i })).toBeTruthy()

    // Opening auth makes readiness temporarily false before an OTP/session exists. That must not
    // unmount the live broadcast or lose its local clock/pending-match state.
    view.rerender(
      <AuthCtx.Provider value={authValue({ ready: false })}>
        <App />
      </AuthCtx.Provider>,
    )
    expect(screen.getByRole('button', { name: /Skip to the end/i })).toBeTruthy()
    view.rerender(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )
    expect(screen.getByRole('button', { name: /Skip to the end/i })).toBeTruthy()

    expect(claimAnonymousGameProgress('user-a')).toMatchObject({
      progressClaimed: true,
      progressConflict: false,
    })
    setActiveStorageUser('user-a')
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-a', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )

    await waitFor(() => expect(screen.getByRole('button', { name: /Skip to the end/i })).toBeTruthy())
    expect(screen.queryByRole('button', { name: /^Play/i })).toBeNull()
    expect(loadGame('user-a')?.config.teamName).toBe('ANONYMOUS LIVE XI')
    clearAnonymousGameClaimResult('user-a')
    await flushEnglishPoolLoad()
  })

  it('queues a completed anonymous Daily exactly once after sign-in to an empty account', async () => {
    localStorage.clear()
    window.history.pushState(null, '', '/')
    setLang('en')
    expect(saveGame(terminalDailyCampaign('ANONYMOUS DAILY XI'), null)).toBe(true)

    const [
      { default: App },
      { AuthCtx },
      { setActiveStorageUser },
      { claimAnonymousGameProgress, clearAnonymousGameClaimResult },
      { pendingDailySubmissions },
    ] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/storageScope'),
      import('../src/persistence'),
      import('../src/dailyLeaderboard'),
      import('../src/gameFlow'),
    ])
    setActiveStorageUser(null)
    const view = render(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )

    fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
    expect(await screen.findByRole('dialog', { name: /Final campaign headline/i })).toBeTruthy()
    await waitFor(() => expect(loadGame(null)).toBeNull())

    expect(claimAnonymousGameProgress('user-a')).toMatchObject({
      progressClaimed: false,
      progressConflict: false,
      safeToAdoptInMemory: true,
    })
    setActiveStorageUser('user-a')
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-a', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )

    await waitFor(() => expect(pendingDailySubmissions('user-a')).toHaveLength(1))
    expect(loadGame('user-a')).toBeNull()
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-a', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )
    expect(pendingDailySubmissions('user-a')).toHaveLength(1)
    clearAnonymousGameClaimResult('user-a')
    await flushEnglishPoolLoad()
  })

  // The version sent with a Daily result is the one the run started on (card t_d844dbc3): a save of
  // the build before engine v8 has no version and is a run of the previous one, and a stamped save
  // sends its stamp. Neither follows the version live when the result is sent, whatever the date
  // this test runs on (before the switch the live version is the previous one, after it the current).
  it.each([
    ['a save without the version (the build before engine v8)', undefined, PREVIOUS_ENGINE_VERSION],
    ['a save stamped with the previous version', PREVIOUS_ENGINE_VERSION, PREVIOUS_ENGINE_VERSION],
    ['a save stamped with the current version', ENGINE_VERSION, ENGINE_VERSION],
  ])('queues the finished Daily of %s with the engine version of the run', async (_name, stamp, sent) => {
    localStorage.clear()
    window.history.pushState(null, '', '/')
    setLang('en')
    const save = terminalDailyCampaign('STAMPED DAILY XI')
    if (stamp !== undefined) save.config = { ...save.config, engineVersion: stamp }
    expect(saveGame(save, 'user-a')).toBe(true)
    expect(JSON.parse(localStorage.getItem('38-0:save:user:user-a')!).config.engineVersion).toBe(stamp)

    const [
      { default: App },
      { AuthCtx },
      { setActiveStorageUser },
      { pendingDailySubmissions },
    ] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/storageScope'),
      import('../src/dailyLeaderboard'),
      import('../src/gameFlow'),
    ])
    setActiveStorageUser('user-a')
    render(
      <AuthCtx.Provider value={authValue({ userId: 'user-a', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )

    fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
    expect(await screen.findByRole('dialog', { name: /Final campaign headline/i })).toBeTruthy()
    await waitFor(() => expect(pendingDailySubmissions('user-a')).toHaveLength(1))
    const [{ submissionId }] = pendingDailySubmissions('user-a')
    const key = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .find((candidate) => candidate?.includes(submissionId))!
    expect(JSON.parse(localStorage.getItem(key)!).engineVersion).toBe(sent)
    await flushEnglishPoolLoad()
  })

  it('keeps the newer live anonymous run mounted on conflict and parks the account save in :orphan', async () => {
    localStorage.clear()
    window.history.pushState(null, '', '/')
    setLang('en')
    const anonymousSave = { ...savedCampaign('ANONYMOUS LIVE XI'), savedAtMs: 2_000_000 }
    expect(saveGame(anonymousSave, null)).toBe(true)
    expect(saveGame({ ...savedCampaign('ACCOUNT OLD XI'), savedAtMs: 1_000_000 }, 'user-b')).toBe(true)

    const [
      { default: App },
      { AuthCtx },
      { setActiveStorageUser },
      { claimAnonymousGameProgress, clearAnonymousGameClaimResult, clearSave },
    ] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/storageScope'),
      import('../src/persistence'),
      import('../src/gameFlow'),
    ])
    setActiveStorageUser(null)
    const view = render(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )
    fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
    expect(await screen.findByRole('button', { name: 'Play round 1' })).toBeTruthy()

    // The live run is the most recent one: it wins the conflict and can stay mounted.
    expect(claimAnonymousGameProgress('user-b')).toMatchObject({
      progressClaimed: true,
      progressConflict: true,
      safeToAdoptInMemory: true,
    })
    setActiveStorageUser('user-b')
    // A passive autosave captured by the last anonymous render can flush after Auth's synchronous
    // claim. Recreate that ordering deterministically: owner settlement must clean the stale source.
    expect(saveGame(anonymousSave, null)).toBe(true)
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-b', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )

    await waitFor(() => expect(screen.getByRole('button', { name: 'Play round 1' })).toBeTruthy())
    expect(loadGame('user-b')?.config.teamName).toBe('ANONYMOUS LIVE XI')
    expect(loadGame(null)).toBeNull()
    // The losing account run is parked, not deleted, and resurfaces once the slot is vacant.
    expect(JSON.parse(localStorage.getItem('38-0:save:user:user-b:orphan')!).config.teamName).toBe('ACCOUNT OLD XI')
    clearSave('user-b')
    expect(loadGame('user-b')?.config.teamName).toBe('ACCOUNT OLD XI')
    clearAnonymousGameClaimResult('user-b')
    await flushEnglishPoolLoad()
  })

  it('hides an older anonymous run on conflict, preserves the account save and parks the loser', async () => {
    localStorage.clear()
    window.history.pushState(null, '', '/')
    setLang('en')
    expect(saveGame({ ...savedCampaign('ANONYMOUS OLD XI'), savedAtMs: 1_000_000 }, null)).toBe(true)
    // Mounting the anonymous run re-stamps its autosave with Date.now(); keep the account save
    // strictly newer so this test exercises the account-wins side of the recency rule.
    expect(saveGame({ ...savedCampaign('ACCOUNT SAFE XI'), savedAtMs: Date.now() + 3_600_000 }, 'user-b')).toBe(true)
    saveMenuPrefs(menuPrefs('ACCOUNT SAFE MENU'), 'user-b')

    const [
      { default: App },
      { AuthCtx },
      { setActiveStorageUser },
      { claimAnonymousGameProgress, clearAnonymousGameClaimResult },
    ] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/storageScope'),
      import('../src/persistence'),
      import('../src/gameFlow'),
    ])
    setActiveStorageUser(null)
    const view = render(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )
    fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
    expect(await screen.findByRole('button', { name: 'Play round 1' })).toBeTruthy()

    expect(claimAnonymousGameProgress('user-b')).toMatchObject({
      progressClaimed: false,
      progressConflict: true,
      safeToAdoptInMemory: false,
    })
    setActiveStorageUser('user-b')
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-b', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )

    expect(screen.queryByRole('button', { name: 'Play round 1' })).toBeNull()
    expect(loadGame('user-b')?.config.teamName).toBe('ACCOUNT SAFE XI')
    const campaignDialog = await openCampaignConfig()
    expect(within(campaignDialog).getByPlaceholderText('TEAM NAME (OPTIONAL)')).toHaveProperty('value', 'ACCOUNT SAFE MENU')
    expect(loadGame('user-b')?.config.teamName).toBe('ACCOUNT SAFE XI')
    expect(JSON.parse(localStorage.getItem('38-0:save:user:user-b:orphan')!).config.teamName).toBe('ANONYMOUS OLD XI')
    clearAnonymousGameClaimResult('user-b')
    await flushEnglishPoolLoad()
  })

  it('submits a completed anonymous Daily after sign-in even when the account already has a campaign', async () => {
    localStorage.clear()
    window.history.pushState(null, '', '/')
    setLang('en')
    expect(saveGame(terminalDailyCampaign('ANONYMOUS DAILY XI'), null)).toBe(true)
    expect(saveGame(savedCampaign('ACCOUNT SAFE XI'), 'user-c')).toBe(true)

    const [
      { default: App },
      { AuthCtx },
      { setActiveStorageUser },
      { claimAnonymousGameProgress, clearAnonymousGameClaimResult },
      { pendingDailySubmissions },
    ] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/storageScope'),
      import('../src/persistence'),
      import('../src/dailyLeaderboard'),
      import('../src/gameFlow'),
    ])
    setActiveStorageUser(null)
    const view = render(
      <AuthCtx.Provider value={authValue()}>
        <App />
      </AuthCtx.Provider>,
    )

    fireEvent.click((await screen.findAllByRole('button', { name: /Continue/i }))[0])
    expect(await screen.findByRole('dialog', { name: /Final campaign headline/i })).toBeTruthy()
    await waitFor(() => expect(loadGame(null)).toBeNull())

    // The account has its own campaign, so the claim itself denies adoption — but the mounted
    // campaign is TERMINAL (submit-only), so App keeps it mounted and the submission still happens.
    expect(claimAnonymousGameProgress('user-c')).toMatchObject({
      progressClaimed: false,
      progressConflict: false,
      safeToAdoptInMemory: false,
    })
    setActiveStorageUser('user-c')
    view.rerender(
      <AuthCtx.Provider value={authValue({ userId: 'user-c', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )

    expect(screen.getByRole('dialog', { name: /Final campaign headline/i })).toBeTruthy()
    await waitFor(() => expect(pendingDailySubmissions('user-c')).toHaveLength(1))
    // The account campaign is parked during the adoption and resurfaces intact.
    expect(loadGame('user-c')?.config.teamName).toBe('ACCOUNT SAFE XI')
    clearAnonymousGameClaimResult('user-c')
    await flushEnglishPoolLoad()
  })

  it('remounts account preferences after an unresolved-auth cold boot', async () => {
    localStorage.clear()
    window.history.pushState(null, '', '/')
    setLang('en')
    saveMenuPrefs(menuPrefs('ANONYMOUS MENU'), null)
    saveMenuPrefs(menuPrefs('SIGNED IN MENU', '3-5-2'), 'user-a')

    const [{ default: App }, { AuthCtx }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
    ])
    const view = render(
      <AuthCtx.Provider value={authValue({ ready: false })}>
        <App />
      </AuthCtx.Provider>,
    )
    expect(screen.queryByText('ANONYMOUS MENU')).toBeNull()
    expect(screen.queryByPlaceholderText('TEAM NAME (OPTIONAL)')).toBeNull()

    view.rerender(
      <AuthCtx.Provider value={authValue({ ready: true, userId: 'user-a', isRegistered: true })}>
        <App />
      </AuthCtx.Provider>,
    )
    const campaignDialog = await openCampaignConfig()
    expect(within(campaignDialog).getByPlaceholderText('TEAM NAME (OPTIONAL)')).toHaveProperty('value', 'SIGNED IN MENU')
    expect(screen.queryByText('ANONYMOUS MENU')).toBeNull()
  })
})
