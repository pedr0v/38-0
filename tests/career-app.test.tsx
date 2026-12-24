// @vitest-environment jsdom
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import type { GameConfig } from '../src/screens/Home'

const catalog = vi.hoisted(() => ({
  override: undefined as typeof import('../src/catalogPools').loadCatalogPool | undefined,
}))
vi.mock('../src/catalogPools', async (original) => {
  const module = await original<typeof import('../src/catalogPools')>()
  return {
    ...module,
    loadCatalogPool: (...args: Parameters<typeof module.loadCatalogPool>) =>
      (catalog.override ?? module.loadCatalogPool)(...args),
  }
})

// The seeds App would draw at random, fixed so that every run drafts the same squad.
const seeds = vi.hoisted(() => ({ career: 0, game: 0 }))
vi.mock('../src/engine/rng', async (original) => ({
  ...await original<typeof import('../src/engine/rng')>(),
  randomSeed: () => seeds.game++,
}))

const flags = vi.hoisted(() => ({ enabled: true as boolean | null, runtimeLoads: 0, realDraft: false, realSeason: false }))
const createShortLink = vi.hoisted(() => vi.fn(async () => null))
vi.mock('../src/share', async (original) => ({
  ...await original<typeof import('../src/share')>(),
  createShortLink,
}))
const trackScreen = vi.hoisted(() => vi.fn<typeof import('../src/analytics').trackScreen>())
const trackEvent = vi.hoisted(() => vi.fn<typeof import('../src/analytics').trackEvent>())
vi.mock('../src/analytics', async (original) => ({
  ...await original<typeof import('../src/analytics')>(),
  trackEvent,
  trackScreen,
}))
// Counts how often App's effects call each career action, and can hold a resume until a test lets it go.
const careerRuns = vi.hoisted(() => ({
  hydrateDraft: 0, updateMatchdays: 0, completeSeason: 0, resumeLocation: 0, resumeGate: null as Promise<void> | null,
  // The signed-in account and the storage owner each resume was started with.
  resumeOwners: [] as { userId: string | null, storageOwner: string | null | undefined }[],
}))
const countedCareerRuntime = vi.hoisted(() => async (original: () => Promise<unknown>) => {
  flags.runtimeLoads++
  const module = await original() as typeof import('../src/career/runtime')
  return {
    ...module,
    createCareer: (input: Parameters<typeof module.createCareer>[0]) => ({ ...module.createCareer(input), seed: seeds.career }),
    createCareerActions: (...args: Parameters<typeof module.createCareerActions>) => {
      const actions = module.createCareerActions(...args)
      return {
        ...actions,
        hydrateDraft: () => { careerRuns.hydrateDraft++; return actions.hydrateDraft() },
        updateMatchdays: () => { careerRuns.updateMatchdays++; return actions.updateMatchdays() },
        completeSeason: () => { careerRuns.completeSeason++; return actions.completeSeason() },
        resumeLocation: (stillCurrent: () => boolean) => {
          careerRuns.resumeLocation++
          careerRuns.resumeOwners.push({ userId: args[1].auth.userId, storageOwner: args[1].storageOwner })
          if (careerRuns.resumeGate) void careerRuns.resumeGate.then(() => actions.resumeLocation(stillCurrent))
          else actions.resumeLocation(stillCurrent)
        },
      }
    },
  }
})
vi.mock('../src/career/runtime', countedCareerRuntime)
const ordinaryConfig: GameConfig = {
  league: 'brasileirao', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced',
  teamName: 'Ordinary FC', encyclopedia: false, manager: false, stars: false, seed: 11,
}

vi.mock('../src/screens/Home', () => ({
  Home: (props: Parameters<typeof import('../src/screens/Home')['Home']>[0]) => <div>
    <span>Home</span>
    <button onClick={() => props.onStart(ordinaryConfig)}>Start ordinary draft</button>
    {localStorage.getItem('38-0:save') && <button onClick={props.onContinue}>Resume ordinary season</button>}
    {props.resumeDraft && <button onClick={props.onContinue}>Resume ordinary draft</button>}
  </div>,
}))
vi.mock('../src/screens/Draft', async () => {
  const { eligibleSlotsFor, pickPlayer } = await import('../src/engine/draft')
  return {
    Draft: ({ draft, onChange }: Parameters<typeof import('../src/screens/Draft')['Draft']>[0]) => {
      const player = draft.current.players.find((candidate) => eligibleSlotsFor(candidate, draft).length > 0)
      return <div>
        <span>Ordinary draft</span>
        <span>Play picks: {draft.picks.filter(Boolean).length}</span>
        {player && <button onClick={() => onChange(pickPlayer(draft, player, eligibleSlotsFor(player, draft)[0]))}>Pick ordinary player</button>}
      </div>
    },
  }
})
vi.mock('../src/screens/CareerHub', () => ({
  CareerHub: (props: Parameters<typeof import('../src/screens/CareerHub')['CareerHub']>[0]) => <div>
    <span>Career hub: {props.career?.seasonNumber ?? 'new'}</span>
    {!props.career && <button onClick={() => props.onCreate({ managerName: 'Test Manager', clubName: 'Test FC', division: 'A', region: 'brazil' })}>Create Career</button>}
    {props.career?.status === 'ready' && <button onClick={props.onStartSeason}>Start Career</button>}
    {props.career?.status === 'drafting' && <button onClick={props.onContinueDraft}>Resume draft</button>}
    {props.career?.status === 'in-season' && <button onClick={props.onContinueSeason}>Resume Career</button>}
    {props.career?.status === 'ready' && <>
      <button onClick={props.onRefreshMarket}>Refresh market</button>
      <button onClick={() => props.onRunScout('ATT')}>Send scout</button>
      <button onClick={() => props.onSellPlayer(props.career!.squad[1].id)}>Sell player</button>
      <button onClick={props.onDelete}>Delete Career</button>
    </>}
  </div>,
}))
vi.mock('../src/screens/CareerDraft', async (original) => {
  const { CareerDraft } = await original<typeof import('../src/screens/CareerDraft')>()
  return {
    CareerDraft: (props: Parameters<typeof CareerDraft>[0]) => flags.realDraft ? <CareerDraft {...props} /> : <div>
      <span>Picked: {props.draft.picked.length}</span>
      {props.draft.options[0] && <button onClick={() => props.onPick(props.draft.options[0].id)}>Pick player</button>}
      {props.draft.picked.length === 22 && <button onClick={props.onFinish}>Finish draft</button>}
    </div>,
  }
})
vi.mock('../src/components/career/CareerSeasonDesk', async (original) => {
  const { CareerSeasonDesk } = await original<typeof import('../src/components/career/CareerSeasonDesk')>()
  return {
    CareerSeasonDesk: (props: Parameters<typeof CareerSeasonDesk>[0]) => flags.realSeason ? <CareerSeasonDesk {...props} /> : null,
  }
})
vi.mock('../src/screens/Season', async (original) => {
  const { Season: RealSeason } = await original<typeof import('../src/screens/Season')>()
  const { useSeasonAutosave } = await import('../src/seasonAutosave')
  const { playLeagueRound, playPlayoffLeg } = await import('../src/engine/season')
  return {
    Season: (props: Parameters<typeof RealSeason>[0]) => flags.realSeason ? <RealSeason {...props} /> : <SimulatedSeason {...props} />,
  }

  function SimulatedSeason(props: Parameters<typeof RealSeason>[0]) {
    useSeasonAutosave({
      season: props.season, config: props.config, formationId: props.config.formationId,
      lineup: props.initialLineup ?? [], managerRoster: props.manager?.roster, picks: [],
      storageScope: props.storageScope, broadcasting: false,
      isOver: ['champion', 'eliminated', 'failed'].includes(props.season.phase),
    })
    return <div>
      <span>Playing {props.config.careerCompetition ?? props.config.teamName}</span>
      <button onClick={() => {
        const season = structuredClone(props.season)
        for (let count = 0; count < 200 && !['champion', 'eliminated', 'failed'].includes(season.phase); count++) {
          if (season.phase === 'league') playLeagueRound(season, props.rng!)
          else playPlayoffLeg(season, props.rng!)
        }
        props.onChange(season)
      }}>Finish competition</button>
      {props.careerNextCompetition}
    </div>
  }
})

// Vite transforms a lazy module the first time something imports it. On a loaded machine the squads
// and the runtime took longer than a wait gives a screen to appear, so they are transformed here.
beforeAll(async () => {
  const { loadPool } = await import('../src/data/squads')
  const { ENGINE_VERSION } = await import('../src/engine/engineVersion')
  await Promise.all([loadPool('brasileirao', false, ENGINE_VERSION), loadPool('brasileirao', true, ENGINE_VERSION)])
  // The catalogPools mock outlives a reset, so it must not hold the squads loaded above.
  vi.resetModules()
  await Promise.all([
    import('../src/App'),
    import('../src/gameFlow'),
    vi.importActual('../src/career/runtime'),
    vi.importActual('../src/screens/CareerDraft'),
    vi.importActual('../src/components/career/CareerSeasonDesk'),
    vi.importActual('../src/screens/Season'),
  ])
  vi.resetModules()
}, 120_000)
beforeEach(async () => {
  flags.enabled = true
  catalog.override = undefined
  Object.assign(seeds, { career: 1000, game: 5 })
  flags.runtimeLoads = 0
  flags.realDraft = false
  flags.realSeason = false
  Object.assign(careerRuns, { hydrateDraft: 0, updateMatchdays: 0, completeSeason: 0, resumeLocation: 0, resumeGate: null, resumeOwners: [] })
  createShortLink.mockClear()
  trackEvent.mockClear()
  trackScreen.mockClear()
  localStorage.clear()
  history.replaceState(null, '', '/')
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: vi.fn() })
  const { setActiveStorageUser } = await import('../src/storageScope')
  setActiveStorageUser(null)
})
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  document.documentElement.className = ''
  await vi.dynamicImportSettled()
  vi.resetModules()
  // resetModules keeps the module a mock factory returned: without a new registration the next
  // test would get the previous test's Career runtime, bound to the confirm host of an unmounted App.
  vi.doMock('../src/career/runtime', countedCareerRuntime)
})

async function mount(path = '/', userId: string | null = null, layout: 'phone' | 'rail' | 'site' = 'phone', lang: 'pt' | 'en' | 'es' = 'en', ready = true) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: (layout === 'phone' && query === '(max-width: 640px)') ||
      (layout === 'rail' && query === '(min-width: 1024px)') || query === '(prefers-reduced-motion: reduce)',
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
  const { REMOTE_FLAGS_OVERRIDE_KEY, refreshRemoteFlags } = await import('../src/remoteFlags')
  if (flags.enabled !== null) localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ career_mode: flags.enabled }))
  const request = refreshRemoteFlags()
  if (flags.enabled !== null) await request
  history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }, { setLang }] = await Promise.all([import('../src/App'), import('../src/authContext'), import('../src/i18n')])
  setLang(lang)
  const auth = {
    ready, paidResolved: true, session: null, userId: ready ? userId : null, email: null,
    isRegistered: false, paid: false, cloudEnabled: false, wakeAuth: () => {},
  } as AuthValue
  const { setActiveStorageUser } = await import('../src/storageScope')
  setActiveStorageUser(userId)
  const view = render(<AuthCtx.Provider value={auth}><App /></AuthCtx.Provider>)
  let current = auth
  return {
    ...view,
    request,
    async setUser(nextUser: string | null) {
      setActiveStorageUser(nextUser)
      current = { ...auth, userId: nextUser }
      view.rerender(<AuthCtx.Provider value={current}><App /></AuthCtx.Provider>)
    },
    /** Ends the account check that `ready = false` left open. */
    async resolveAccount() {
      current = { ...auth, ready: true, userId }
      await act(async () => { view.rerender(<AuthCtx.Provider value={current}><App /></AuthCtx.Provider>) })
    },
    // A new auth object with the same values: App renders again and builds new callbacks.
    async rerenderSameUser() {
      current = { ...current }
      await act(async () => { view.rerender(<AuthCtx.Provider value={current}><App /></AuthCtx.Provider>) })
    },
  }
}

it.each([['rail', '/'], ['phone', '/'], ['rail', '/carreira'], ['phone', '/carreira/jogo']] as const)(
  'keeps four %s tabs at %s while the first flags response arrives late', async (layout, path) => {
    flags.enabled = null
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_testCareerFirstPaint')
    let finish!: (answer: Response) => void
    const response = new Promise<Response>(resolve => { finish = resolve })
    const fetcher = vi.fn(async () => response)
    vi.stubGlobal('fetch', fetcher)
    try {
      const { request } = await mount(path, null, layout)
      const tabs = () => Array.from(document.querySelectorAll('.app-rail-nav [data-tab], .app-tabbar [data-tab]'), el => el.getAttribute('data-tab'))
      const firstPaint = tabs()
      expect(firstPaint).toEqual(['play', 'multi', 'passport', 'profile'])
      expect(fetcher).toHaveBeenCalledTimes(1)
      await act(async () => {
        finish(Response.json({ flags: { career_mode: { enabled: true } } }))
        await request
      })
      expect(tabs()).toEqual(firstPaint)
      expect(flags.runtimeLoads).toBe(0)
      expect(location.pathname).toBe('/')
    } finally {
      vi.unstubAllGlobals()
      vi.unstubAllEnvs()
    }
  },
)

it.each([
  ['phone', '/carreira'],
  ['rail', '/carreira/jogo'],
] as const)('falls back to Home without loading Career on %s when the flag is off', async (layout, path) => {
  flags.enabled = false
  await mount(path, null, layout)
  expect(await screen.findByText('Home')).toBeTruthy()
  expect(location.pathname).toBe('/')
  expect(document.querySelector('[data-tab="career"]')).toBeNull()
  await vi.dynamicImportSettled()
  expect(flags.runtimeLoads).toBe(0)
  expect(trackScreen.mock.calls.map(([name]) => name)).not.toContain('career_mode')
})

it.each([
  ['phone', 'pt', 'Carreira'],
  ['phone', 'en', 'Career'],
  ['phone', 'es', 'Carrera'],
  ['rail', 'pt', 'Carreira'],
  ['rail', 'en', 'Career'],
  ['rail', 'es', 'Carrera'],
] as const)('opens the dedicated %s tab in %s', async (layout, lang, label) => {
  await mount('/', null, layout, lang)
  const tab = await screen.findByRole(layout === 'phone' ? 'button' : 'link', { name: label })
  const tabs = Array.from(document.querySelectorAll(layout === 'phone' ? '.app-tabbar [data-tab]' : '.app-rail-nav [data-tab]'))
  expect(tabs.map((item) => item.getAttribute('data-tab'))).toEqual(['play', 'career', 'multi', 'passport', 'profile'])
  expect(tab.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
  expect(tab.getAttribute('aria-current')).toBeNull()
  if (layout === 'rail') expect(tab.getAttribute('href')).toBe('/carreira')
  expect(screen.queryByText('Career hub: new')).toBeNull()
  fireEvent.click(tab)
  expect(await screen.findByText('Career hub: new')).toBeTruthy()
  expect(location.pathname).toBe('/carreira')
  expect(tab.getAttribute('aria-current')).toBe('page')
  expect(trackScreen.mock.calls.map(([name]) => name)).toContain('career_mode')
})

it.each(['phone', 'rail'] as const)('selects Career on a direct link in the %s shell', async (layout) => {
  await mount('/carreira', null, layout)
  expect(await screen.findByText('Career hub: new')).toBeTruthy()
  expect(document.querySelector('[data-tab="career"]')?.getAttribute('aria-current')).toBe('page')
})

it('keeps Career accessible in the site menu without the shell', async () => {
  await mount('/', null, 'site')
  await screen.findByText('Home')
  fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
  const menu = await screen.findByRole('dialog')
  fireEvent.click(await within(menu).findByRole('button', { name: 'Career' }))
  expect(await screen.findByText('Career hub: new')).toBeTruthy()
  expect(location.pathname).toBe('/carreira')
})

it.each([false, true])('handles a fresh Home sign-in with existing account Career=%s', async (hasAccountCareer) => {
  const { createCareer } = await import('../src/career/create')
  const { loadCareer, saveCareer } = await import('../src/career/persistence')
  const anonymous = { ...createCareer({ managerName: 'Test Manager', clubName: 'Visitor FC', seed: 2 }), seasonNumber: 2 }
  const account = { ...createCareer({ managerName: 'Test Manager', clubName: 'Account FC', seed: 3 }), seasonNumber: 3 }
  expect(saveCareer(anonymous, null)).toBe(true)
  if (hasAccountCareer) expect(saveCareer(account, 'account-a')).toBe(true)

  const view = await mount()
  const careerButton = () => screen.findByRole('button', { name: 'Career' })
  const beforeSignIn = await screen.findByText('Home')
  expect(screen.queryByText(/Career hub:/)).toBeNull()

  await view.setUser('account-a')
  // Home is keyed by the authenticated user. Wait for the new Home before opening Career.
  await waitFor(() => expect(beforeSignIn.isConnected).toBe(false))
  const expected = hasAccountCareer ? account : anonymous
  await waitFor(() => expect(loadCareer('account-a')).toEqual(expected))
  expect(loadCareer(null)).toEqual(hasAccountCareer ? anonymous : null)
  fireEvent.click(await careerButton())
  expect(await screen.findByText(`Career hub: ${expected.seasonNumber}`)).toBeTruthy()
})

it('drives the App create → 22-player draft → league → cup → next-season hub flow without replacing a campaign', async () => {
  // Even an unrelated opaque campaign record must not be touched by the Career flow.
  localStorage.setItem('38-0:save', '{"regular-campaign":"preserve"}')
  const view = await mount('/carreira')
  fireEvent.click(await screen.findByRole('button', { name: 'Create Career' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start Career' }))
  for (let count = 0; count < 22; count++) {
    await screen.findByText(`Picked: ${count}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Pick player' }))
  }
  fireEvent.click(await screen.findByRole('button', { name: 'Finish draft' }))
  await screen.findByText('Playing league')
  expect(location.pathname).toBe('/carreira/jogo')
  view.unmount()
  const restored = await mount('/carreira/jogo')
  await screen.findByText('Playing league')
  await restored.setUser('account-a')
  await waitFor(() => expect(localStorage.getItem('38-0:career:user:account-a')).not.toBeNull())
  expect(localStorage.getItem('38-0:career')).toBeNull()
  expect(localStorage.getItem('38-0:career-season:v1:user:account-a')).not.toBeNull()
  expect(localStorage.getItem('38-0:save')).toBe('{"regular-campaign":"preserve"}')
  fireEvent.click(screen.getByRole('button', { name: 'Finish competition' }))
  const next = await screen.findByRole('button', { name: /Next competition/ })
  await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false))
  fireEvent.click(next)
  await screen.findByText('Playing domesticCup')
  fireEvent.click(screen.getByRole('button', { name: 'Finish competition' }))
  await screen.findByText('Career hub: 2')
  const { loadCareer } = await import('../src/career/persistence')
  const career = loadCareer('account-a')
  expect(career?.status).toBe('ready')
  expect(career?.seasons[0].competitions?.map((result) => result.competition)).toEqual(['league', 'domesticCup'])
  expect(localStorage.getItem('38-0:save')).toBe('{"regular-campaign":"preserve"}')
}, 60_000)

it('reports a missing checkpoint without resetting the season or its rewards', async () => {
  const { createCareer, beginCareerSeasonDraft, startCareerSeason } = await import('../src/career/create')
  const { saveCareer, loadCareer } = await import('../src/career/persistence')
  const career = { ...startCareerSeason(beginCareerSeasonDraft(createCareer({ managerName: 'Test Manager', clubName: 'Test FC', seed: 2 }), 2), 2), matchesPlayedInSeason: 3 }
  saveCareer(career, null)
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  await mount('/carreira')
  fireEvent.click(await screen.findByRole('button', { name: 'Resume Career' }))
  expect((await screen.findByRole('alert')).textContent).toContain('This season checkpoint is unavailable.')
  expect(alert).not.toHaveBeenCalled()
  expect(loadCareer(null)).toEqual(career)
  expect(screen.queryByText('Playing league')).toBeNull()
  alert.mockRestore()
})

it('starts each Career season with no question and leaves the pending ranked Daily as it was', async () => {
  const [{ challengeDayIndex, challengeNumber, dailyChallengeFor }, { createDailyChallengeTrace }, { startDraftFlow }, { rankedDailyRunInProgress }] = await Promise.all([
    import('../src/engine/daily'), import('../src/dailyLeaderboard'), import('../src/gameFlow'), import('../src/persistence'),
  ])
  const today = dailyChallengeFor('br', challengeDayIndex(Date.now()))
  await startDraftFlow({
    ...ordinaryConfig, teamName: 'Daily FC', league: today.league, mode: today.mode, formationId: today.formationId,
    style: today.style, stars: today.stars, seed: today.seed, daily: challengeNumber(today.dayIndex), dailyAttempt: 1,
  }, false, createDailyChallengeTrace({ formationId: today.formationId, style: today.style, attempt: 1, encyclopedia: false }), null)
  const pending = localStorage.getItem('38-0:draft-progress')
  expect(rankedDailyRunInProgress(null)).toBe(true)
  const asked = vi.spyOn(window, 'confirm').mockReturnValue(false)

  await mount('/carreira', null, 'site')
  await pickCareerDraftPlayers(22)
  fireEvent.click(await screen.findByRole('button', { name: 'Finish draft' }))
  await screen.findByText('Playing league')
  fireEvent.click(screen.getByRole('button', { name: 'Finish competition' }))
  const next = await screen.findByRole('button', { name: /Next competition/ })
  await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false))
  fireEvent.click(next)
  await screen.findByText('Playing domesticCup')
  fireEvent.click(screen.getByRole('button', { name: 'Finish competition' }))
  await screen.findByText('Career hub: 2')
  // From the second season on the squad is kept, and the start goes through App's handleStart.
  fireEvent.click(await screen.findByRole('button', { name: 'Start Career' }))
  await screen.findByText('Playing league', {}, { timeout: 10_000 })

  expect(asked).not.toHaveBeenCalled()
  expect(localStorage.getItem('38-0:draft-progress')).toBe(pending)
}, 60_000)

it.each(['Refresh market', 'Send scout', 'Start Career', 'Resume draft'])(
  'discards pending catalog work for %s after an account switch',
  async (action) => {
    const { createCareer, beginCareerSeasonDraft } = await import('../src/career/create')
    const { loadCareer, loadCareerDraft, saveCareer, saveCareerDraft } = await import('../src/career/persistence')
    const { startCareerPlayerDraft } = await import('../src/career/careerDraft')
    const { careerLeaguePoolFor } = await import('../src/career/calendar')
    const { careerPlayersFromRoster } = await import('../src/career/economy')
    const { loadCatalogPool } = await import('../src/catalogPools')
    const { ENGINE_VERSION } = await import('../src/engine/engineVersion')
    const { LEGACY_CATALOG_REVISION } = await import('../supabase/functions/_shared/catalogRevision')
    const pool = await loadCatalogPool(careerLeaguePoolFor('brazil'), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
    const pending = Promise.withResolvers<typeof pool>()
    catalog.override = vi.fn(() => pending.promise)

    let first = createCareer({ managerName: 'First Manager', clubName: 'First FC', division: 'A', region: 'brazil', seed: 5 })
    const second = { ...createCareer({ managerName: 'Second Manager', clubName: 'Second FC', seed: 7 }), seasonNumber: 3 }
    if (action === 'Refresh market') {
      first = {
        ...first,
        squad: careerPlayersFromRoster(first.seed, Array.from({ length: 16 }, (_, index) => ({
          name: `Player ${index}`, pos: ['MEI'], overall: 75, club: 'First FC', year: 2000,
          squadId: 'first-fc-2000', yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
        }))),
      }
    }
    const firstDraft = action === 'Resume draft' ? startCareerPlayerDraft(pool, 5, 3) : null
    if (firstDraft) {
      first = beginCareerSeasonDraft(first, 5)
      expect(saveCareerDraft(firstDraft, 'account-a')).toBe(true)
    }
    expect(saveCareer(first, 'account-a')).toBe(true)
    expect(saveCareer(second, 'account-b')).toBe(true)

    const view = await mount('/carreira', 'account-a')
    expect(await screen.findByText('Career hub: 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: action }))
    await waitFor(() => expect(catalog.override).toHaveBeenCalledOnce())

    await view.setUser('account-b')
    expect(await screen.findByText('Career hub: 3')).toBeTruthy()
    await act(async () => { pending.resolve(pool) })

    expect(screen.getByText('Career hub: 3')).toBeTruthy()
    expect(location.pathname).toBe('/carreira')
    expect(loadCareer('account-a')).toEqual(first)
    expect(loadCareer('account-b')).toEqual(second)
    expect(loadCareerDraft('account-a')).toEqual(firstDraft)
    expect(loadCareerDraft('account-b')).toBeNull()
  },
)

it('discards a pending Career draft after signing out and back into the same account', async () => {
  const { createCareer } = await import('../src/career/create')
  const { loadCareer, loadCareerDraft, saveCareer } = await import('../src/career/persistence')
  const { careerLeaguePoolFor } = await import('../src/career/calendar')
  const { loadCatalogPool } = await import('../src/catalogPools')
  const { ENGINE_VERSION } = await import('../src/engine/engineVersion')
  const { LEGACY_CATALOG_REVISION } = await import('../supabase/functions/_shared/catalogRevision')
  const pool = await loadCatalogPool(careerLeaguePoolFor('brazil'), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
  const pending = Promise.withResolvers<typeof pool>()
  catalog.override = vi.fn(() => pending.promise)

  const accountId = 'account-a'
  const previous = createCareer({ managerName: 'Test Manager', clubName: 'Account FC', region: 'brazil', seed: 5 })
  const current = { ...previous, seasonNumber: 2 }
  expect(saveCareer(previous, accountId)).toBe(true)

  const view = await mount('/carreira', accountId)
  expect(await screen.findByText('Career hub: 1')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Start Career' }))
  await waitFor(() => expect(catalog.override).toHaveBeenCalledOnce())

  await view.setUser(null)
  expect(await screen.findByText('Career hub: new')).toBeTruthy()
  // Represent progress saved by a new session while the previous request is still pending.
  expect(saveCareer(current, accountId)).toBe(true)
  await view.setUser(accountId)
  expect(await screen.findByText('Career hub: 2')).toBeTruthy()
  await act(async () => { pending.resolve(pool) })

  expect(screen.getByText('Career hub: 2')).toBeTruthy()
  expect(location.pathname).toBe('/carreira')
  expect(loadCareer(accountId)).toEqual(current)
  expect(loadCareerDraft(accountId)).toBeNull()
  expect(loadCareer(null)).toBeNull()
  expect(loadCareerDraft(null)).toBeNull()
})

it('settles authenticated Home after a Career runtime failure and offers recovery', async () => {
  const { createCareer } = await import('../src/career/create')
  const { loadCareer, saveCareer } = await import('../src/career/persistence')
  const anonymous = createCareer({ managerName: 'Visitor Manager', clubName: 'Visitor FC', seed: 9 })
  expect(saveCareer(anonymous, null)).toBe(true)
  const rejectRuntime = vi.fn(async () => { throw new Error('test: Career chunk unavailable') })
  vi.doMock('../src/career/runtime', rejectRuntime)
  try {
    const view = await mount()
    const careerButton = () => screen.findByRole('button', { name: 'Career' })
    const guestEntry = await screen.findByText('Home')
    await view.setUser('account-a')
    await waitFor(() => expect(guestEntry.isConnected).toBe(false))
    fireEvent.click(await careerButton())
    expect(await screen.findByText('Could not open Career')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy()
    expect(rejectRuntime).toHaveBeenCalledOnce()
    expect(loadCareer(null)).toEqual(anonymous)
    expect(loadCareer('account-a')).toBeNull()
  } finally {
    vi.doUnmock('../src/career/runtime')
  }
})

it('opens the saved Career on a fresh page load after the runtime becomes available', async () => {
  const { createCareer } = await import('../src/career/create')
  const { loadCareer, saveCareer } = await import('../src/career/persistence')
  const accountId = 'account-a'
  const career = { ...createCareer({ managerName: 'Test Manager', clubName: 'Account FC', seed: 9 }), seasonNumber: 3 }
  expect(saveCareer(career, accountId)).toBe(true)
  const rejectRuntime = vi.fn(async () => { throw new Error('test: Career chunk unavailable') })
  vi.doMock('../src/career/runtime', rejectRuntime)
  try {
    const view = await mount('/carreira', accountId)
    expect(await screen.findByText('Could not open Career')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy()
    expect(rejectRuntime).toHaveBeenCalledOnce()
    expect(loadCareer(accountId)).toEqual(career)

    // jsdom cannot reload the document. Reboot App and its modules at the same URL,
    // retaining the browser's storage and signed-in account.
    const path = location.pathname
    view.unmount()
    await vi.dynamicImportSettled()
    vi.doUnmock('../src/career/runtime')
    vi.resetModules()
    await mount(path, accountId)

    expect(await screen.findByText('Career hub: 3')).toBeTruthy()
    expect(screen.queryByText('Could not open Career')).toBeNull()
    expect(location.pathname).toBe('/carreira')
    expect(loadCareer(accountId)).toEqual(career)
    expect(loadCareer(null)).toBeNull()
  } finally {
    vi.doUnmock('../src/career/runtime')
  }
})


it.each([
  ['Refresh market', 'Sell player'],
  ['Send scout', 'Sell player'],
  ['Refresh market', 'Delete Career'],
  ['Send scout', 'Delete Career'],
  ['Refresh market', null],
  ['Send scout', null],
])('settles %s after intervening action %s in the same account', async (action, interveningAction) => {
  const { createCareer } = await import('../src/career/create')
  const { loadCareer, saveCareer } = await import('../src/career/persistence')
  const { careerLeaguePoolFor } = await import('../src/career/calendar')
  const { careerPlayersFromRoster } = await import('../src/career/economy')
  const { loadCatalogPool } = await import('../src/catalogPools')
  const { ENGINE_VERSION } = await import('../src/engine/engineVersion')
  const { LEGACY_CATALOG_REVISION } = await import('../supabase/functions/_shared/catalogRevision')
  const accountId = 'account-a'
  const career = createCareer({ managerName: 'Test Manager', clubName: 'Test FC', seed: 5 })
  career.squad = careerPlayersFromRoster(career.seed, Array.from({ length: 22 }, (_, index) => ({
    name: `Player ${index}`, pos: [index === 0 ? 'GOL' : 'MEI'], overall: 75, club: career.clubName, year: 2000,
    squadId: 'test-fc-2000', yellowCards: 0, suspendedGames: 0, injuredGames: 0, fatigue: 0,
  })))
  expect(saveCareer(career, accountId)).toBe(true)
  const pool = await loadCatalogPool(careerLeaguePoolFor(career.region), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
  const pending = Promise.withResolvers<typeof pool>()
  catalog.override = vi.fn(() => pending.promise)
  vi.spyOn(window, 'confirm').mockReturnValue(true)

  await mount('/carreira', accountId)
  fireEvent.click(await screen.findByRole('button', { name: action }))
  await waitFor(() => expect(catalog.override).toHaveBeenCalledOnce())
  if (interveningAction) fireEvent.click(screen.getByRole('button', { name: interveningAction }))
  if (interveningAction === 'Delete Career') {
    const confirmation = await screen.findByRole('dialog', { name: /Delete the career at/ })
    await act(async () => { fireEvent.click(within(confirmation).getByRole('button', { name: 'Confirm' })) })
  }
  const current = loadCareer(accountId)
  if (interveningAction === 'Delete Career') {
    expect(current).toBeNull()
  } else if (interveningAction === 'Sell player') {
    expect(current?.squad).toHaveLength(21)
    expect(current?.finances.cash).toBeGreaterThan(career.finances.cash)
  }

  await act(async () => { pending.resolve(pool) })
  const result = loadCareer(accountId)
  if (interveningAction) expect(result).toEqual(current)
  else if (action === 'Refresh market') expect(result?.marketOffers).toHaveLength(8)
  else expect(result?.scouts).toHaveLength(3)
})

it.each(['pick', 'reroll'] as const)('keeps the saved Career draft when a %s write fails and can retry', async (action) => {
  flags.realDraft = true
  const { loadCareerDraft } = await import('../src/career/persistence')
  const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  await mount('/carreira')
  fireEvent.click(await screen.findByRole('button', { name: 'Create Career' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start Career' }))
  await screen.findByRole('heading', { name: 'Pick 1 of 22' })
  const saved = loadCareerDraft(null)!
  const options = () => [...document.querySelectorAll('.career-draft-card h2')].map((card) => card.textContent)
  const actionButton = () => action === 'pick'
    ? screen.getAllByRole('button', { name: /Draft to squad/ })[0]
    : screen.getByRole('button', { name: /Reroll options \(3\)/ })

  const store = Object.hasOwn(localStorage, 'setItem') ? localStorage : Storage.prototype
  const setItem = store.setItem
  const write = vi.spyOn(store, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === '38-0:career-draft') throw new DOMException('Storage full', 'QuotaExceededError')
    setItem.call(this, key, value)
  })
  await act(async () => { fireEvent.click(actionButton()) })
  expect(write).toHaveBeenCalledWith('38-0:career-draft', expect.any(String))
  expect(loadCareerDraft(null)).toEqual(saved)
  expect.soft(screen.queryByRole('heading', { name: 'Pick 1 of 22' })).toBeTruthy()
  expect.soft(screen.queryByRole('button', { name: /Reroll options \(3\)/ })).toBeTruthy()
  expect.soft(options()).toEqual(saved.options.map((option) => option.name))
  expect((await screen.findByRole('alert')).textContent).toContain('Could not save the career draft. Try the action again.')

  write.mockRestore()
  await act(async () => { fireEvent.click(actionButton()) })
  const updated = loadCareerDraft(null)!
  expect(updated.picked).toEqual(action === 'pick' ? [saved.options[0]] : [])
  expect(updated.rerolls).toBe(action === 'reroll' ? 2 : 3)
  expect(screen.getByRole('heading', { name: `Pick ${updated.picked.length + 1} of 22` })).toBeTruthy()
  expect(options()).toEqual(updated.options.map((option) => option.name))
  expect(alert).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('persists a starter sale with a vacant slot and preserves the rest of the lineup on resume', async () => {
  flags.realSeason = true
  const { loadCareer, loadCareerSeason } = await import('../src/career/persistence')
  const view = await mount('/carreira')
  await pickCareerDraftPlayers(22)
  fireEvent.click(await screen.findByRole('button', { name: 'Finish draft' }))
  fireEvent.click(await screen.findByRole('button', { name: /Squad & Contracts/ }))

  const before = loadCareerSeason(null)!
  const career = loadCareer(null)!
  const soldIndex = Math.max(...before.lineup!.map((index) => index ?? -1))
  const starter = before.roster![soldIndex]
  const player = career.squad[soldIndex]
  const starters = (save: typeof before) => save.lineup!.map((index) => index === null ? null : save.roster![index].name)
  const expectedLineup = before.lineup!.map((index) => index === soldIndex ? null : index === null ? null : before.roster![index].name)
  const fee = Math.round(player.marketValue * 0.65 / 10_000) * 10_000
  const dialog = await screen.findByRole('dialog', { name: /Squad/ })
  const row = within(dialog).getByRole('rowheader', { name: starter.name }).closest('tr')!
  const sell = within(row).getByRole<HTMLButtonElement>('button', { name: 'Sell' })
  expect(sell.disabled).toBe(false)
  const checkpointKey = '38-0:career-season:v1'
  const staleCheckpoint = localStorage.getItem(checkpointKey)!
  const store = Object.hasOwn(localStorage, 'setItem') ? localStorage : Storage.prototype
  const writes = vi.spyOn(store, 'setItem')
  fireEvent.click(sell)

  const updated = loadCareer(null)!
  expect(updated.squad).toHaveLength(21)
  expect(updated.squad.some((entry) => entry.id === player.id)).toBe(false)
  expect(updated.finances.cash).toBe(career.finances.cash + fee)
  expect(updated.news.filter((item) => item.kind === 'transfer-out')).toHaveLength(1)
  expect(within(dialog).queryByRole('rowheader', { name: player.name })).toBeNull()
  expect(screen.getByRole('heading', { name: /Dressing room/ })).toBeTruthy()
  expect(starters(loadCareerSeason(null)!)).toEqual(expectedLineup)
  for (const [key, value] of writes.mock.calls) {
    if (key === checkpointKey) expect(starters(JSON.parse(value))).toEqual(expectedLineup)
  }
  writes.mockRestore()

  view.unmount()
  // The old release could persist the Career sale and then crash before saving the season.
  localStorage.setItem(checkpointKey, staleCheckpoint)
  await mount('/carreira')
  fireEvent.click(await screen.findByRole('button', { name: 'Resume Career' }))
  await screen.findByRole('heading', { name: /Dressing room/ })
  expect(starters(loadCareerSeason(null)!)).toEqual(expectedLineup)
  expect(loadCareerSeason(null)?.roster).toHaveLength(21)
  expect(loadCareer(null)).toEqual(updated)
}, 60_000)

it('does not sell the only goalkeeper of the squad', async () => {
  flags.realSeason = true
  seeds.game = 507 // The draft of this seed leaves one goalkeeper, who is also the last starter of the squad.
  const { loadCareer, loadCareerSeason } = await import('../src/career/persistence')
  await mount('/carreira')
  await pickCareerDraftPlayers(22)
  fireEvent.click(await screen.findByRole('button', { name: 'Finish draft' }))
  fireEvent.click(await screen.findByRole('button', { name: /Squad & Contracts/ }))

  const career = loadCareer(null)!
  const saved = loadCareerSeason(null)!
  const keepers = career.squad.filter((player) => player.pos.includes('GOL'))
  expect(keepers).toHaveLength(1)
  expect(career.squad.indexOf(keepers[0])).toBe(Math.max(...saved.lineup!.map((index) => index ?? -1)))
  const dialog = await screen.findByRole('dialog', { name: /Squad/ })
  const sellButton = (name: string) => within(within(dialog).getByRole('rowheader', { name }).closest('tr')!)
    .getByRole<HTMLButtonElement>('button', { name: 'Sell' })
  for (const player of career.squad) expect(sellButton(player.name).disabled).toBe(player === keepers[0])

  fireEvent.click(sellButton(keepers[0].name))
  expect(loadCareer(null)).toEqual(career)
  expect(loadCareerSeason(null)).toEqual(saved)
}, 60_000)

it('finishes the league in real Season without publishing an ordinary campaign result', async () => {
  flags.realSeason = true
  const { loadCareer } = await import('../src/career/persistence')
  const { loadCareerSeason } = await import('../src/career/persistence')
  const { loadRecords, loadCareer: loadCampaignStats } = await import('../src/records')
  const initialStats = loadCampaignStats(null)
  const campaignSlot = '{"regular-campaign":"preserve"}'
  localStorage.setItem('38-0:save', campaignSlot)

  await mount('/carreira')
  fireEvent.click(await screen.findByRole('button', { name: 'Create Career' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start Career' }))
  for (let count = 0; count < 22; count++) {
    await screen.findByText(`Picked: ${count}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Pick player' }))
  }
  fireEvent.click(await screen.findByRole('button', { name: 'Finish draft' }))
  fireEvent.click(await screen.findByRole('button', { name: /Straight to the end/ }))
  fireEvent.click(await screen.findByRole('button', { name: /Skip anyway/ }))
  const next = await screen.findByRole('button', { name: /Next competition/ })
  await waitFor(() => expect(next.hasAttribute('disabled')).toBe(false))

  const checkpoint = loadCareerSeason(null)
  const career = loadCareer(null)
  expect(checkpoint?.config.careerId).toBe(career?.id)
  expect(checkpoint?.config.careerCompetition).toBe('league')
  expect(checkpoint?.season.history).toHaveLength(38)
  expect(career?.matchesPlayedInSeason).toBe(38)
  expect(localStorage.getItem('38-0:save')).toBe(campaignSlot)
  expect.soft(loadRecords(null)).toEqual([])
  expect.soft(loadCampaignStats(null)).toEqual(initialStats)
  expect.soft(createShortLink).not.toHaveBeenCalled()
  const events = trackEvent.mock.calls.map(([event]) => event)
  expect(events).toContain('fast_forward_used')
  expect.soft(events).not.toContain('season_completed')
  expect.soft(events).not.toContain('practice_completed')

  fireEvent.click(next)
  await waitFor(() => expect(loadCareerSeason(null)?.config.careerCompetition).toBe('domesticCup'))
  expect(loadCareerSeason(null)?.config.careerResults).toEqual([
    expect.objectContaining({ competition: 'league', matches: 38 }),
  ])
}, 60_000)


async function pickCareerDraftPlayers(picks: number) {
  fireEvent.click(await screen.findByRole('button', { name: 'Create Career' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start Career' }))
  for (let count = 0; count < picks; count++) {
    await screen.findByText(`Picked: ${count}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Pick player' }))
  }
}

async function startCareerGame(stage: 'draft' | 'season') {
  await pickCareerDraftPlayers(stage === 'draft' ? 1 : 22)
  if (stage === 'season') fireEvent.click(await screen.findByRole('button', { name: 'Finish draft' }))
  const marker = stage === 'draft' ? 'Picked: 1' : 'Playing league'
  await screen.findByText(marker)
  return marker
}

it.each(['finish draft', 'advance competition'] as const)(
  'keeps the Play draft active when the Career build resolves after %s and a tab switch',
  async (action) => {
    const { loadDraftSnapshot } = await import('../src/persistence')
    const { loadCareer, loadCareerDraft, loadCareerSeason } = await import('../src/career/persistence')
    await mount('/', null, 'rail')
    fireEvent.click(await screen.findByRole('button', { name: 'Start ordinary draft' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pick ordinary player' }))
    await screen.findByText('Play picks: 1')
    const playPicks = loadDraftSnapshot(null)?.draft?.picks
    expect(playPicks?.filter(Boolean)).toHaveLength(1)
    fireEvent.click(screen.getByRole('link', { name: 'Career' }))

    let transition: HTMLElement
    if (action === 'finish draft') {
      await pickCareerDraftPlayers(22)
      transition = await screen.findByRole('button', { name: 'Finish draft' })
    } else {
      await startCareerGame('season')
      fireEvent.click(screen.getByRole('button', { name: 'Finish competition' }))
      transition = await screen.findByRole('button', { name: /Next competition/ })
      await waitFor(() => expect(transition.hasAttribute('disabled')).toBe(false))
    }
    const gameFlow = await import('../src/gameFlow')
    const buildSeason = gameFlow.buildSeasonFlow
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof buildSeason>>>()
    const build = vi.spyOn(gameFlow, 'buildSeasonFlow').mockReturnValueOnce(pending.promise)
    fireEvent.click(transition)
    await waitFor(() => expect(build).toHaveBeenCalledOnce())

    fireEvent.click(screen.getByRole('link', { name: 'Play' }))
    await screen.findByText('Play picks: 1')
    expect(location.pathname).toBe('/play')
    const playHistory = history.state
    const built = await buildSeason(...build.mock.calls[0])
    await act(async () => { pending.resolve(built) })

    expect(location.pathname).toBe('/play')
    expect(history.state).toEqual(playHistory)
    expect(screen.getByText('Play picks: 1')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Play' }).getAttribute('aria-current')).toBe('page')
    expect(loadDraftSnapshot(null)?.draft?.picks).toEqual(playPicks)
    if (action === 'finish draft') {
      expect(loadCareer(null)?.status).toBe('drafting')
      expect(loadCareerDraft(null)?.picked).toHaveLength(22)
    } else {
      expect(loadCareerSeason(null)?.config.careerCompetition).toBe('league')
    }
  },
  60_000,
)

it.each(['draft', 'season'] as const)('cancels manual Career %s resume after switching to Play', async (stage) => {
  const first = await mount('/carreira', null, 'rail')
  const marker = await startCareerGame(stage)
  first.unmount()
  const { loadCatalogPool } = await import('../src/catalogPools')
  const { careerLeaguePoolFor } = await import('../src/career/calendar')
  const { ENGINE_VERSION } = await import('../src/engine/engineVersion')
  const { LEGACY_CATALOG_REVISION } = await import('../supabase/functions/_shared/catalogRevision')
  const pool = await loadCatalogPool(careerLeaguePoolFor('brazil'), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
  const pending = Promise.withResolvers<typeof pool>()
  if (stage === 'draft') catalog.override = vi.fn(() => pending.promise)
  await mount('/carreira', null, 'rail')
  const resumeName = stage === 'draft' ? 'Resume draft' : 'Resume Career'
  const resume = await screen.findByRole('button', { name: resumeName })
  const play = screen.getByRole('link', { name: 'Play' })
  if (stage === 'draft') {
    fireEvent.click(resume)
    await waitFor(() => expect(catalog.override).toHaveBeenCalledOnce())
    fireEvent.click(play)
    await screen.findByText('Home')
    await act(async () => { pending.resolve(pool) })
  } else {
    await act(async () => {
      fireEvent.click(resume)
      fireEvent.click(play)
      await vi.dynamicImportSettled()
    })
  }
  expect(screen.getByText('Home')).toBeTruthy()
  expect(location.pathname).toBe('/')
  expect(play.getAttribute('aria-current')).toBe('page')
  expect(screen.queryByText(marker)).toBeNull()

  catalog.override = undefined
  fireEvent.click(screen.getByRole('link', { name: 'Career' }))
  fireEvent.click(await screen.findByRole('button', { name: resumeName }))
  expect(await screen.findByText(marker)).toBeTruthy()
  expect(location.pathname).toBe('/carreira/jogo')
  expect(screen.getByRole('link', { name: 'Career' }).getAttribute('aria-current')).toBe('page')
})

it('shows an in-app error when the club cannot be saved and can retry', async () => {
  const { loadCareer } = await import('../src/career/persistence')
  const nativeAlert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  await mount('/carreira')
  const create = await screen.findByRole('button', { name: 'Create Career' })
  const store = Object.hasOwn(localStorage, 'setItem') ? localStorage : Storage.prototype
  const setItem = store.setItem
  const write = vi.spyOn(store, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (key === '38-0:career') throw new DOMException('Storage full', 'QuotaExceededError')
    setItem.call(this, key, value)
  })
  fireEvent.click(create)
  expect((await screen.findByRole('alert')).textContent).toContain('Could not save the career on this device.')
  expect(nativeAlert).not.toHaveBeenCalled()
  expect(loadCareer(null)).toBeNull()
  write.mockRestore()
  fireEvent.click(create)
  expect(await screen.findByText('Career hub: 1')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows an in-app error when a saved draft catalog cannot load and can retry', async () => {
  const first = await mount('/carreira', null, 'rail')
  await startCareerGame('draft')
  first.unmount()
  const nativeAlert = vi.spyOn(window, 'alert').mockImplementation(() => {})
  catalog.override = vi.fn(async () => { throw new Error('Catalog unavailable') })
  await mount('/carreira', null, 'rail')
  const resume = await screen.findByRole('button', { name: 'Resume draft' })
  fireEvent.click(resume)
  expect((await screen.findByRole('alert')).textContent).toContain('Could not load draft squads.')
  expect(location.pathname).toBe('/carreira')
  expect(nativeAlert).not.toHaveBeenCalled()
  catalog.override = undefined
  fireEvent.click(resume)
  expect(await screen.findByText('Picked: 1')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['draft', 'season'] as const)('restores each draft or season in its own tab (%s)', async (stage) => {
  await mount('/carreira', null, 'rail')
  const marker = await startCareerGame(stage)
  fireEvent.click(screen.getByRole('link', { name: 'Play' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Start ordinary draft' }))
  await screen.findByText('Ordinary draft')
  fireEvent.click(screen.getByRole('link', { name: 'Career' }))
  expect(await screen.findByText(marker)).toBeTruthy()
  expect(location.pathname).toBe('/carreira/jogo')
  expect(screen.queryByText('Ordinary draft')).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: 'Play' }))
  expect(await screen.findByText('Ordinary draft')).toBeTruthy()
  expect(location.pathname).toBe('/play')
})

it.each([['rail', 'draft'], ['site', 'season']] as const)(
  'preserves the Play picks when using the %s logo to leave a Career %s',
  async (layout, stage) => {
    const { loadDraftSnapshot } = await import('../src/persistence')
    const play = await mount('/', null, 'rail')
    fireEvent.click(await screen.findByRole('button', { name: 'Start ordinary draft' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pick ordinary player' }))
    await screen.findByText('Play picks: 1')
    const picks = loadDraftSnapshot(null)?.draft?.picks
    expect(picks?.filter(Boolean)).toHaveLength(1)

    if (layout === 'rail') {
      fireEvent.click(screen.getByRole('link', { name: 'Career' }))
    } else {
      play.unmount()
      await mount('/carreira', null, 'site')
    }
    await startCareerGame(stage)
    if (layout === 'rail') {
      fireEvent.click(screen.getByRole('link', { name: '38-0, home' }))
      const confirm = await screen.findByRole('dialog', { name: 'Abandon the campaign and go back to the start?' })
      fireEvent.click(within(confirm).getByRole('button', { name: 'Abandon the campaign' }))
    } else {
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
      fireEvent.click(screen.getByRole('button', { name: 'Back to home' }))
      expect(confirm).toHaveBeenCalledOnce()
    }
    await screen.findByText('Home')
    expect(loadDraftSnapshot(null)?.draft?.picks).toEqual(picks)

    fireEvent.click(await screen.findByRole('button', { name: 'Resume ordinary draft' }))
    expect(await screen.findByText('Play picks: 1')).toBeTruthy()
    expect(location.pathname).toBe('/play')
    expect(loadDraftSnapshot(null)?.draft?.picks).toEqual(picks)
  },
)

it('returns to the Play root with the ordinary season still resumable', async () => {
  const { startSeason, POOLS } = await import('./harness')
  const { saveGame } = await import('../src/persistence')
  const { s: season } = startSeason('roundRobin', 'brasileirao', POOLS.brasileirao(), 11, 0)!
  expect(saveGame({
    config: ordinaryConfig,
    season,
    picks: [],
    userXI: season.xiByTeam[season.userIndex],
    userTeam: season.teams[season.userIndex],
    savedAt: 'now',
  }, null)).toBe(true)
  await mount('/carreira', null, 'rail')
  fireEvent.click(await screen.findByRole('link', { name: 'Play' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Resume ordinary season' }))
  await screen.findByText('Playing Ordinary FC')
  fireEvent.click(screen.getByRole('link', { name: 'Career' }))
  const marker = await startCareerGame('draft')
  expect(screen.getByText(marker)).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'Play' }))
  const resume = await screen.findByRole('button', { name: 'Resume ordinary season' })
  expect(location.pathname).toBe('/')
  expect(screen.queryByText(marker)).toBeNull()
  fireEvent.click(resume)
  expect(await screen.findByText('Playing Ordinary FC')).toBeTruthy()
  expect(location.pathname).toBe('/play')
})

it.each([['rail', 'draft'], ['phone', 'season'], ['site', 'draft']] as const)(
  'retains the Career game entry on Back and Forward in %s (%s)',
  async (layout, stage) => {
    await mount('/carreira', null, layout)
    const marker = await startCareerGame(stage)
    if (layout === 'rail') {
      fireEvent.click(await screen.findByRole('link', { name: 'Multi' }))
      await waitFor(() => expect(location.pathname).toBe('/multi'))
      history.back()
      await waitFor(() => expect(location.pathname).toBe('/carreira/jogo'))
      expect(await screen.findByText(marker)).toBeTruthy()
    }
    history.back()
    await waitFor(() => expect(location.pathname).toBe('/carreira'))
    await screen.findByRole('button', { name: stage === 'draft' ? 'Resume draft' : 'Resume Career' })
    history.forward()
    await waitFor(() => expect(location.pathname).toBe('/carreira/jogo'))
    expect(await screen.findByText(marker)).toBeTruthy()
  },
)

it('redirects historical game entries without loading Career when the flag is off', async () => {
  flags.enabled = false
  await mount()
  await screen.findByText('Home')
  history.pushState(null, '', '/carreira/jogo')
  history.pushState(null, '', '/multi')
  history.back()
  await waitFor(() => {
    expect(location.pathname).toBe('/')
    expect(history.state?.__38zeroNavigation?.screen).toBe('home')
  })
  await vi.dynamicImportSettled()
  expect(flags.runtimeLoads).toBe(0)
})

it('replaces a historical Career game URL when there is no resumable run', async () => {
  await mount('/carreira')
  await screen.findByText('Career hub: new')
  history.pushState(null, '', '/carreira/jogo')
  history.pushState(null, '', '/multi')
  history.back()
  await waitFor(() => {
    // The popstate handler must actually have visited the game entry before rewriting it.
    expect(history.state?.__38zeroNavigation?.screen).toBe('careerHub')
    expect(location.pathname).toBe('/carreira')
  })
  expect(screen.getByText('Career hub: new')).toBeTruthy()
})

// Tests above that fail the Career runtime unmock its path, so these register the counted runtime again.
it('hydrates the Career draft when its state changes, not on every render', async () => {
  vi.doMock('../src/career/runtime', countedCareerRuntime)
  const view = await mount('/carreira')
  await startCareerGame('draft')
  await vi.dynamicImportSettled()
  const runs = careerRuns.hydrateDraft
  expect(runs).toBeGreaterThan(0)
  await view.rerenderSameUser()
  await view.rerenderSameUser()
  expect(careerRuns.hydrateDraft).toBe(runs)
  expect(screen.getByText('Picked: 1')).toBeTruthy()
})

it('updates matchdays and checks the season end when the season changes, not on every render', async () => {
  vi.doMock('../src/career/runtime', countedCareerRuntime)
  const view = await mount('/carreira')
  await startCareerGame('season')
  await vi.dynamicImportSettled()
  const matchdays = careerRuns.updateMatchdays
  const completions = careerRuns.completeSeason
  expect(matchdays).toBeGreaterThan(0)
  expect(completions).toBeGreaterThan(0)
  await view.rerenderSameUser()
  await view.rerenderSameUser()
  expect(careerRuns.updateMatchdays).toBe(matchdays)
  expect(careerRuns.completeSeason).toBe(completions)
  expect(screen.getByText('Playing league')).toBeTruthy()
}, 60_000)

it('resumes a Career game URL once while the resume is still loading', async () => {
  vi.doMock('../src/career/runtime', countedCareerRuntime)
  const first = await mount('/carreira')
  await startCareerGame('season')
  first.unmount()
  const gate = Promise.withResolvers<void>()
  careerRuns.resumeGate = gate.promise
  const view = await mount('/carreira/jogo')
  await waitFor(() => expect(careerRuns.resumeLocation).toBe(1))
  await view.rerenderSameUser()
  await view.rerenderSameUser()
  expect(careerRuns.resumeLocation).toBe(1)
  await act(async () => { gate.resolve() })
  expect(await screen.findByText('Playing league')).toBeTruthy()
  expect(location.pathname).toBe('/carreira/jogo')
  expect(careerRuns.resumeLocation).toBe(1)
}, 60_000)

it('drops a held Career resume when the account changes and resumes for the new account', async () => {
  vi.doMock('../src/career/runtime', countedCareerRuntime)
  const first = await mount('/carreira', 'account-a')
  await startCareerGame('season')
  first.unmount()
  const gate = Promise.withResolvers<void>()
  careerRuns.resumeGate = gate.promise
  const view = await mount('/carreira/jogo', 'account-a')
  await waitFor(() => expect(careerRuns.resumeLocation).toBe(1))
  await act(async () => { await view.setUser('account-b') })
  await waitFor(() => expect(careerRuns.resumeLocation).toBe(2))
  await act(async () => { gate.resolve() })
  expect(await screen.findByText('Career hub: new')).toBeTruthy()
  expect(location.pathname).toBe('/carreira')
  expect(screen.queryByText('Playing league')).toBeNull()
  expect(careerRuns.resumeOwners).toEqual([
    { userId: 'account-a', storageOwner: 'account-a' },
    { userId: 'account-b', storageOwner: 'account-b' },
  ])
}, 60_000)

it('resumes a Career game URL for an account once its storage owner has caught up with the sign-in', async () => {
  vi.doMock('../src/career/runtime', countedCareerRuntime)
  const first = await mount('/carreira', 'account-a')
  await startCareerGame('season')
  first.unmount()
  const gate = Promise.withResolvers<void>()
  careerRuns.resumeGate = gate.promise
  const view = await mount('/carreira/jogo', null)
  await waitFor(() => expect(careerRuns.resumeLocation).toBe(1))
  await act(async () => { await view.setUser('account-a') })
  await waitFor(() => expect(careerRuns.resumeLocation).toBe(2))
  await act(async () => { gate.resolve() })
  expect(await screen.findByText('Playing league')).toBeTruthy()
  expect(location.pathname).toBe('/carreira/jogo')
  // No resume ran in the render where the account had signed in and the storage was still anonymous.
  expect(careerRuns.resumeOwners).toEqual([
    { userId: null, storageOwner: null },
    { userId: 'account-a', storageOwner: 'account-a' },
  ])
}, 60_000)

it('drops a matchday update that waits for the catalog when the player leaves the season', async () => {
  vi.doMock('../src/career/runtime', countedCareerRuntime)
  const { loadCareer } = await import('../src/career/persistence')
  const first = await mount('/carreira', null, 'rail')
  await startCareerGame('season')
  first.unmount()
  const firstPageMatchdays = careerRuns.updateMatchdays
  // A fresh page has no catalog pool in memory, so the first matchday update past round 18 loads it.
  await mount('/carreira', null, 'rail')
  fireEvent.click(await screen.findByRole('button', { name: 'Resume Career' }))
  await screen.findByText('Playing league')
  // The season can be on screen before its effects run, and one of them warms this same pool.
  await waitFor(() => expect(careerRuns.updateMatchdays).toBe(firstPageMatchdays + 1))
  await vi.dynamicImportSettled()
  const before = loadCareer(null)
  expect(before?.matchesPlayedInSeason).toBe(0)
  const { loadCatalogPool } = await import('../src/catalogPools')
  const { careerLeaguePoolFor } = await import('../src/career/calendar')
  const { ENGINE_VERSION } = await import('../src/engine/engineVersion')
  const { LEGACY_CATALOG_REVISION } = await import('../supabase/functions/_shared/catalogRevision')
  const loaded = await loadCatalogPool(careerLeaguePoolFor(before?.region), false, ENGINE_VERSION, LEGACY_CATALOG_REVISION)
  const pending = Promise.withResolvers<typeof loaded>()
  catalog.override = vi.fn(() => pending.promise)
  const matchdays = careerRuns.updateMatchdays
  fireEvent.click(screen.getByRole('button', { name: 'Finish competition' }))
  await waitFor(() => expect(catalog.override).toHaveBeenCalledOnce())
  expect(careerRuns.updateMatchdays).toBe(matchdays + 1)
  fireEvent.click(screen.getByRole('link', { name: 'Play' }))
  await screen.findByText('Home')
  await act(async () => { pending.resolve(loaded) })
  await vi.dynamicImportSettled()
  expect(loadCareer(null)).toEqual(before)
}, 60_000)

it.each((['draft', 'season'] as const).flatMap((stage) =>
  (['at page load', 'before Back', 'after Back'] as const).map((account) => ({ stage, account }))))('keeps a resumed Career $stage when the saved Play season finishes loading, with the account known $account', async ({ stage, account }) => {
  const first = await mount('/carreira', 'account-a', 'rail')
  const marker = await startCareerGame(stage)
  const { POOLS, startSeason } = await import('./harness')
  const { loadGame, saveGame } = await import('../src/persistence')
  const { s: season } = startSeason('roundRobin', 'brasileirao', POOLS.brasileirao(), 11, 0)!
  expect(saveGame({
    config: ordinaryConfig, season, picks: [], userXI: season.xiByTeam[season.userIndex],
    userTeam: season.teams[season.userIndex], savedAt: 'now',
  }, 'account-a')).toBe(true)
  const before = loadGame('account-a')
  first.unmount()
  await vi.dynamicImportSettled()
  vi.resetModules()

  // Only the first importer, the Play season, waits here: vi.doMock gives a later one the module at once.
  const code = Promise.withResolvers<void>()
  vi.doMock('../src/gameFlow', async (original: () => Promise<object>) => {
    await code.promise
    return original()
  })
  try {
    history.replaceState(null, '', '/')
    history.pushState(null, '', '/play')
    const view = await mount('/play', 'account-a', 'rail', 'en', account === 'at page load')
    if (account === 'before Back') await view.resolveAccount()
    await act(async () => {
      const gone = new Promise((done) => window.addEventListener('popstate', done, { once: true }))
      history.back()
      await gone
    })
    if (account === 'after Back') await view.resolveAccount()
    fireEvent.click(await screen.findByRole('link', { name: 'Career' }))
    fireEvent.click(await screen.findByRole('button', { name: stage === 'draft' ? 'Resume draft' : 'Resume Career' }))
    await screen.findByText(marker)

    await act(async () => { code.resolve() })
    await vi.dynamicImportSettled()
    await act(async () => {})
    expect(screen.getByText(marker)).toBeTruthy()
    expect(location.pathname).toBe('/carreira/jogo')
    expect((await import('../src/persistence')).loadGame('account-a')).toEqual(before)
  } finally {
    code.resolve()
    vi.doUnmock('../src/gameFlow')
  }
}, 60_000)
