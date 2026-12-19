// @vitest-environment jsdom
//
// The first open of the mobile rework (phase 3, flag onboarding_v1): the rules of src/onboarding.ts,
// the tips of the guided draft, the account card on the result of its Daily (with no member offer),
// the `first_result` push moment, and the flow on the real App of the store app.
import './dom-setup'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { DraftState, PickedPlayer } from '../src/engine/draft'
import type { GameConfig } from '../src/screens/Home'

type NativeListener = (payload: { canGoBack?: boolean; url?: string }) => void

const harness = vi.hoisted(() => ({
  native: false,
  ios: false,
  steps: [] as [string, string, number | undefined][],
  listeners: new Map<string, NativeListener>(),
  addListener: vi.fn(async (event: string, listener: NativeListener) => {
    harness.listeners.set(event, listener)
    return { remove: async () => { harness.listeners.delete(event) } }
  }),
}))

vi.mock('../src/native', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/native')>()
  return {
    ...original,
    isNativeApp: () => harness.native,
    isNativeExperience: () => harness.native,
    nativePlatform: () => (harness.ios ? 'ios' : original.nativePlatform()),
  }
})

vi.mock('@capacitor/app', () => ({
  App: { addListener: harness.addListener, getLaunchUrl: vi.fn(async () => null), exitApp: vi.fn(async () => {}) },
}))

vi.mock('../src/components/PaperInsert', async () => {
  const React = await import('react')
  return {
    PaperInsert: ({ className }: { className?: string }) => React.createElement('div', { className: `ad-slot ${className ?? ''}` }),
  }
})

vi.mock('../src/shellEvents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/shellEvents')>()),
  trackOnboardingStep: (step: string, action = 'viewed', slide?: number) => { harness.steps.push([step, action, slide]) },
}))

function auth(overrides: Partial<AuthValue> = {}): AuthValue {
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
    cloudEnabled: false,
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

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  localStorage.setItem('38-0:lang', 'en')
  setLang('en')
  harness.native = false
  harness.ios = false
  harness.steps = []
  history.replaceState(null, '', '/')
  Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: vi.fn() })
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

afterEach(() => {
  cleanup()
  harness.listeners.clear()
  document.documentElement.className = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.resetModules()
})

describe('the rules of the first open', () => {
  it('keeps its step on the device, and reads anything it cannot parse as over', async () => {
    const { readOnboardingStage, writeOnboardingStage, ONBOARDING_KEY, onboardingActive } = await import('../src/onboarding')
    expect(readOnboardingStage()).toBeNull()
    writeOnboardingStage('daily', 10)
    expect(JSON.parse(localStorage.getItem(ONBOARDING_KEY)!)).toEqual({ v: 1, stage: 'daily', at: 10 })
    expect(readOnboardingStage()).toBe('daily')
    expect(onboardingActive('daily')).toBe(true)
    expect(onboardingActive('done')).toBe(false)
    expect(onboardingActive(null)).toBe(false)
    localStorage.setItem(ONBOARDING_KEY, '{nope')
    expect(readOnboardingStage()).toBe('done')
    localStorage.setItem(ONBOARDING_KEY, JSON.stringify({ v: 1, stage: 'later' }))
    expect(readOnboardingStage()).toBe('done')
  })

  it('is a first open only in the first session of a device that never played and never saw the flow', async () => {
    const onboarding = await import('../src/onboarding')
    expect(onboarding.firstOpenCandidate()).toBe(true)
    expect(onboarding.siteOnboardingCandidate(false)).toBe(true)
    expect(onboarding.siteOnboardingCandidate(true)).toBe(false)

    localStorage.setItem('38-0:save', '{}')
    expect(onboarding.firstOpenCandidate()).toBe(false)
    expect(onboarding.siteOnboardingCandidate(false)).toBe(false)
    localStorage.removeItem('38-0:save')

    onboarding.writeOnboardingStage('done')
    expect(onboarding.firstOpenCandidate()).toBe(false)
    expect(onboarding.siteOnboardingCandidate(false)).toBe(false)
  })

  it('is not a first open in a later session of the device', async () => {
    localStorage.setItem('38-0:analytics:seen:v1', '1')
    const onboarding = await import('../src/onboarding')
    expect(onboarding.firstOpenCandidate()).toBe(false)
  })

  it('holds the native splash while the first open waits for its flag, and skips the web loader in the flow', async () => {
    const { nativeBootPlan } = await import('../src/onboarding')
    expect(nativeBootPlan({ firstOpen: false, decided: false, onboarding: false })).toBe('loader')
    expect(nativeBootPlan({ firstOpen: false, decided: true, onboarding: true })).toBe('loader')
    expect(nativeBootPlan({ firstOpen: true, decided: false, onboarding: false })).toBe('hold')
    expect(nativeBootPlan({ firstOpen: true, decided: true, onboarding: false })).toBe('loader')
    expect(nativeBootPlan({ firstOpen: true, decided: true, onboarding: true })).toBe('splash')
  })
})

describe('the tips of the guided draft', () => {
  const player = (name: string): PickedPlayer => ({ name, overall: 80 } as PickedPlayer)
  const draftWith = (picks: number, duel: 'open' | 'chosen' | 'none'): DraftState => ({
    formation: { id: '4-3-3', slots: Array.from({ length: 11 }, () => ({ pos: 'MEI', label: 'MEI' })) },
    picks: Array.from({ length: 11 }, (_, i) => (i < picks ? player(`P${i}`) : null)),
    current: { id: duel === 'open' ? 'daily-duel-100' : 'squad-1' },
    dailyDuel: duel === 'none' ? undefined : { dayIndex: 100, selected: duel === 'chosen' ? 'A' : undefined },
  } as unknown as DraftState)

  it('shows the duel, then the first signing, then the team, each once', async () => {
    const { draftCoachTip } = await import('../src/components/onboarding/draftCoachTip')
    const none = new Set<never>()
    expect(draftCoachTip(draftWith(0, 'open'), none)).toBe('duel')
    expect(draftCoachTip(draftWith(1, 'chosen'), none)).toBe('sign')
    expect(draftCoachTip(draftWith(2, 'chosen'), none)).toBe('tray')
    expect(draftCoachTip(draftWith(3, 'chosen'), none)).toBeNull()
    // A Daily without a duel starts at the first signing.
    expect(draftCoachTip(draftWith(0, 'none'), none)).toBe('sign')
    expect(draftCoachTip(draftWith(1, 'none'), none)).toBe('tray')
    // A hidden tip does not come back, and a full XI has none.
    expect(draftCoachTip(draftWith(0, 'open'), new Set(['duel'] as const))).toBeNull()
    expect(draftCoachTip(draftWith(11, 'chosen'), none)).toBeNull()
  })

  it('draws them on the real draft and hides one on a tap; a draft without the flow has none', async () => {
    const [{ Draft }, { startDraft, potPicksFor }, { mulberry32 }, { F433, POOLS }, { AuthCtx }] = await Promise.all([
      import('../src/screens/Draft'),
      import('../src/engine/draft'),
      import('../src/engine/rng'),
      import('./harness'),
      import('../src/authContext'),
    ])
    let draft = startDraft(POOLS.english(), F433, mulberry32(9), 3, false, potPicksFor('roundRobin'))
    const props = { teamName: 'QA XI', encyclopedia: false, onDone: () => {}, onChange: (next: DraftState) => { draft = next } }
    const view = render(createElement(AuthCtx.Provider, { value: auth() }, createElement(Draft, { ...props, draft, coach: true })))
    expect(screen.getByText('Tap to sign')).toBeTruthy()
    expect(harness.steps).toContainEqual(['first_signing', 'viewed', undefined])

    // The first signing: its tip goes, the one of the team comes.
    const sticker = [...document.querySelectorAll<HTMLButtonElement>('.album-page button.sticker:not([disabled])')][0]
    fireEvent.click(sticker)
    const position = document.querySelector<HTMLButtonElement>('.choice-box .slots button')
    if (position) fireEvent.click(position)
    expect(harness.steps).toContainEqual(['first_signing', 'done', undefined])
    view.rerender(createElement(AuthCtx.Provider, { value: auth() }, createElement(Draft, { ...props, draft, coach: true })))
    expect(screen.queryByText('Tap to sign')).toBeNull()
    fireEvent.click(screen.getByText('Your team takes shape'))
    expect(screen.queryByText('Your team takes shape')).toBeNull()

    view.rerender(createElement(AuthCtx.Provider, { value: auth() }, createElement(Draft, { ...props, draft })))
    expect(document.querySelector('.onb-coach')).toBeNull()
  })
})

// A Daily run played by the engine: a full XI, then the league. `roundsLeft` stops it that many
// rounds before the end (a season in progress), and `weakest` signs the worst player on offer each
// time (a team that wins no title).
async function dailyRun({ roundsLeft = 0, weakest = false } = {}) {
  const [{ startDraft, potPicksFor, isDraftDone, eligibleSlotsFor, pickPlayer, splitPots }, { mulberry32, shuffle }, harnessModule, season, team, sim] = await Promise.all([
    import('../src/engine/draft'),
    import('../src/engine/rng'),
    import('./harness'),
    import('../src/engine/season'),
    import('../src/engine/team'),
    import('../src/engine/sim'),
  ])
  const { F433, POOLS, buildUser, fieldFor } = harnessModule
  const pool = POOLS.english()
  let d = startDraft(pool, F433, mulberry32(712), 0, false, potPicksFor('worldcup'))
  let guard = 0
  while (!isDraftDone(d) && guard++ < 60) {
    const options = d.current.players.map((p) => ({ p, slots: eligibleSlotsFor(p, d) })).filter((x) => x.slots.length > 0)
    if (!options.length) break
    options.sort((a, b) => (weakest ? a.p.overall - b.p.overall : b.p.overall - a.p.overall))
    d = pickPlayer(d, options[0].p, options[0].slots[0])
  }
  const xi = d.picks.map((p, i) => ({ pos: d.formation.slots[i].pos, name: p!.name, overall: p!.overall }))
  const rng = mulberry32(712 * 7 + 1)
  const need = sim.MODE_CONFIG.roundRobin.teams - 1
  const opp = fieldFor('roundRobin', splitPots(pool).map((p) => shuffle(p, rng)), need).slice(0, need)
    .map((q) => ({ team: team.squadToTeam(q), xi: team.xiEntries(q) }))
  const s = season.createSeason('roundRobin', 'english', buildUser(xi, 0), xi, opp, rng)
  const lastRound = s.fixtures.length - roundsLeft
  guard = 0
  while (s.phase === 'league' && s.round < lastRound && guard++ < 80) season.playLeagueRound(s, rng)
  guard = 0
  while (s.phase === 'playoffs' && guard++ < 60) season.playPlayoffLeg(s, rng)
  const config: GameConfig = {
    league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'QA XI',
    encyclopedia: false, manager: false, stars: false, daily: 1,
  }
  return { season: s, rng, picks: d.picks.filter(Boolean) as PickedPlayer[], config }
}

describe('the result of the first Daily', () => {
  const finishedDaily = () => dailyRun()

  async function renderResult(value: AuthValue, onboarding?: Record<string, () => void>, onUpsell?: () => void) {
    const [{ Season }, { AuthCtx }] = await Promise.all([import('../src/screens/Season'), import('../src/authContext')])
    const done = await finishedDaily()
    const noop = () => {}
    return render(createElement(AuthCtx.Provider, { value }, createElement(Season, {
      season: done.season, config: done.config, picks: done.picks, teamName: 'QA XI', encyclopedia: false,
      rng: done.rng, onChange: noop, onHome: noop, onRematch: noop, onUpsell,
      onboarding: onboarding as never,
    })))
  }

  it('asks a visitor for the account as what it gives, with a real "Not now", and no member offer', async () => {
    const onboarding = { onResult: vi.fn(), onSave: vi.fn(), onLater: vi.fn(), onContinue: vi.fn() }
    await renderResult(auth(), onboarding)
    expect(await screen.findByText('Your result is not in the ranking yet')).toBeTruthy()
    expect(onboarding.onResult).toHaveBeenCalledTimes(1)
    expect(harness.steps).toContainEqual(['account', 'viewed', undefined])
    // No member offer, no way out of the flow through "New draft".
    expect(document.querySelector('.campaign-membership-offer, .campaign-offer')).toBeNull()
    expect(screen.queryByRole('button', { name: /New draft/i })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Save and join the ranking' }))
    expect(onboarding.onSave).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(onboarding.onLater).toHaveBeenCalledTimes(1)
    expect(harness.steps).toContainEqual(['account', 'skipped', undefined])
  }, 30_000)

  it('lets a signed-in player go on', async () => {
    const onboarding = { onResult: vi.fn(), onSave: vi.fn(), onLater: vi.fn(), onContinue: vi.fn() }
    await renderResult(auth({ userId: 'u1', isRegistered: true, email: 'u1@test.local' }), onboarding)
    fireEvent.click(await screen.findByRole('button', { name: /^Continue/ }))
    expect(onboarding.onContinue).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Your result is not in the ranking yet')).toBeNull()
  }, 30_000)

  it('keeps the result as it was outside the flow', async () => {
    await renderResult(auth(), undefined, vi.fn())
    await screen.findByRole('button', { name: /New draft/i })
    expect(screen.queryByText('Your result is not in the ranking yet')).toBeNull()
  }, 30_000)
})

describe('the push moment of the first result', () => {
  it('ends at once where the question cannot be asked (no account, no push plugin)', async () => {
    const [{ PushOptInPrompt }, { offerPushOptIn }, { AuthCtx }] = await Promise.all([
      import('../src/components/PushOptInPrompt'),
      import('../src/pushMoments'),
      import('../src/authContext'),
    ])
    const onMomentEnd = vi.fn()
    const onMomentOpen = vi.fn()
    render(createElement(AuthCtx.Provider, { value: auth() }, createElement(PushOptInPrompt, { blocked: false, onMomentEnd, onMomentOpen })))
    act(() => offerPushOptIn('first_result'))
    expect(onMomentEnd).toHaveBeenCalledWith('first_result')
    expect(onMomentOpen).not.toHaveBeenCalled()
  })
})

describe('the first open on the store app', () => {
  async function renderApp(flags: Record<string, boolean>, value = auth()) {
    localStorage.setItem('38-0:flags:override:v1', JSON.stringify(flags))
    const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/remoteFlags'),
    ])
    await refreshRemoteFlags()
    return render(createElement(AuthCtx.Provider, { value }, createElement(App)))
  }

  it('opens on the three screens, then plays today\'s Daily as a visitor, with its tips', async () => {
    harness.native = true
    await renderApp({ app_shell: true, onboarding_v1: true })
    expect(await screen.findByRole('heading', { name: /Build your team with legends/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Skip' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'I already have an account' })).toBeTruthy()
    expect(JSON.parse(localStorage.getItem('38-0:onboarding:v1')!).stage).toBe('intro')
    expect(harness.steps).toContainEqual(['slide', 'viewed', 1])
    // The account sheet opened from the flow hides its member line (Onboarding.css).
    expect(document.documentElement.classList.contains('onboarding-flow')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /^Continue/ }))
    expect(await screen.findByRole('heading', { name: /The ball rolls by itself/i })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Continue/ }))
    fireEvent.click(await screen.findByRole('button', { name: /Play today's Challenge/ }))
    expect(harness.steps).toContainEqual(['slide', 'done', 3])
    expect(JSON.parse(localStorage.getItem('38-0:onboarding:v1')!).stage).toBe('daily')

    await waitFor(() => expect(document.querySelector('.draft-screen')).toBeTruthy(), { timeout: 20_000 })
    expect(document.querySelector('.onb-intro')).toBeNull()
    expect(document.querySelector('.onb-coach')).toBeTruthy()
  }, 60_000)

  it('"I already have an account" opens the account sheet over the screens', async () => {
    harness.native = true
    await renderApp({ app_shell: true, onboarding_v1: true })
    fireEvent.click(await screen.findByRole('button', { name: 'I already have an account' }))
    await waitFor(() => expect(document.querySelector('.account-modal, .overlay-sheet')).toBeTruthy(), { timeout: 10_000 })
    expect(harness.steps).toContainEqual(['account', 'viewed', undefined])
  }, 60_000)

  it('a link to a room during the opening screens ends the flow there', async () => {
    harness.native = true
    await renderApp({ app_shell: true, onboarding_v1: true })
    await screen.findByRole('heading', { name: /Build your team with legends/i })
    await act(async () => { harness.listeners.get('appUrlOpen')?.({ url: 'https://38zero.com.br/multi/ABCD12' }) })
    await waitFor(() => expect(document.querySelector('.onb-intro')).toBeNull())
    expect(JSON.parse(localStorage.getItem('38-0:onboarding:v1')!).stage).toBe('done')
    expect(document.documentElement.classList.contains('onboarding-flow')).toBe(false)
  }, 60_000)

  it('shows nothing of the flow without the flag, nor on a device that already played', async () => {
    harness.native = true
    await renderApp({ app_shell: true })
    await screen.findByRole('navigation', { name: /tabs|abas|pestañas/i }).catch(() => null)
    await act(async () => { await new Promise((done) => setTimeout(done, 80)) })
    expect(document.querySelector('.onb')).toBeNull()
    expect(localStorage.getItem('38-0:onboarding:v1')).toBeNull()
    cleanup()
    vi.resetModules()

    sessionStorage.clear()
    localStorage.setItem('38-0:daily-played:x', '1')
    await renderApp({ app_shell: true, onboarding_v1: true })
    await act(async () => { await new Promise((done) => setTimeout(done, 80)) })
    expect(document.querySelector('.onb')).toBeNull()
  }, 60_000)
})

// Who the A/B test of the flag counts: only a device that may enter the flow (the first open of the
// store app, the site's visitor who never played). Everybody else follows the flag and sends no
// exposure event ($feature_flag_called), the guest lobby of /multi included.
describe('the exposure of the first-open A/B test', () => {
  const PLAYED = '38-0:daily-played:x'
  const LATER_SESSION = '38-0:analytics:seen:v1'

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const VISITOR = auth({ cloudEnabled: true })
  const PLAYER = auth({ cloudEnabled: true, userId: 'u1', isRegistered: true, email: 'u1@test.local' })

  // The answer PostHog gave this device about the flag (not the QA override, which never exposes).
  async function renderAnswered(path: string, variant: 'test' | 'control', value = VISITOR) {
    const now = Date.now()
    // The key of the kept answer changes when every device must ask again: read it from the module.
    const { REMOTE_FLAGS_CACHE_KEY } = await import('../src/remoteFlags')
    localStorage.setItem(REMOTE_FLAGS_CACHE_KEY, JSON.stringify({ v: 1, at: now, asked: now, flags: { onboarding_v1: variant, app_shell: true } }))
    localStorage.setItem('38-0:flags:id:v1', '0190b7a2-aaaa-7bbb-8ccc-0123456789ab')
    vi.stubEnv('VITE_POSTHOG_KEY', 'phc_testKey1234567890')
    // The iOS app sends events (and so exposures) only in a build that turned them on.
    vi.stubEnv('VITE_POSTHOG_NATIVE_ENABLED', '1')
    // A reload keeps the address, and with it the history entry the app wrote there.
    if (location.pathname + location.search !== path) history.replaceState(null, '', path)
    const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }, posthog] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/remoteFlags'),
      import('../src/posthog'),
    ])
    await refreshRemoteFlags()
    const tree = () => createElement(AuthCtx.Provider, { value }, createElement(App))
    const view = render(tree())
    const sdk = {
      init: vi.fn(),
      capture: vi.fn<(event: string, properties: Record<string, unknown>) => void>(),
      identify: vi.fn(),
      reset: vi.fn(),
      get_distinct_id: () => '0190b7a2-aaaa-7bbb-8ccc-0123456789ab',
      get_property: () => undefined,
      opt_out_capturing: vi.fn(),
      opt_in_capturing: vi.fn(),
      has_opted_out_capturing: () => false,
    }
    // Every exposure of this page load: the ones its SDK got, then the ones still waiting for it.
    const exposures = () => [
      ...sdk.capture.mock.calls
        .filter(([event, properties]) => event === '$feature_flag_called' && properties.$feature_flag === 'onboarding_v1')
        .map(([, properties]) => properties.$feature_flag_response),
      ...posthog.posthogQueueForTests()
        .filter((call) => call.kind === 'capture' && call.event === '$feature_flag_called' && call.properties.$feature_flag === 'onboarding_v1')
        .map((call) => (call.kind === 'capture' ? call.properties.$feature_flag_response : null)),
    ]
    // The SDK of the page loads (the first interaction, or seconds after the load) and takes what
    // waited for it. A page that goes away before this loses its queue; the exposure stays owed.
    const sdkLoads = () => posthog.loadPosthog(async () => ({ default: sdk as never }))
    return { exposures, sdkLoads, again: () => view.rerender(tree()) }
  }

  // /multi: the lobby with its board of open rooms, or the panel that asks a visitor for an account
  // (the page of the site, and the Multi tab of the app shell of a phone).
  const LOBBY = '.mpl-board, #multi-board-title'
  const ACCOUNT_PANEL = '.multiplayer-login-panel, .multi-gate'
  async function multiOnScreen(): Promise<'lobby' | 'account-panel'> {
    await waitFor(() => expect(document.querySelector(`${LOBBY}, ${ACCOUNT_PANEL}`)).toBeTruthy(), { timeout: 20_000 })
    await act(async () => { await new Promise((done) => setTimeout(done, 60)) })
    return document.querySelector(ACCOUNT_PANEL) ? 'account-panel' : 'lobby'
  }

  it('a visitor of /multi who already played sees the guest lobby and is not counted', async () => {
    localStorage.setItem(PLAYED, '1')
    const { exposures, again } = await renderAnswered('/multi', 'test')
    expect(await multiOnScreen()).toBe('lobby')
    again()
    expect(exposures()).toEqual([])
  }, 60_000)

  it('a visitor of /multi who already went through the flow is not counted again', async () => {
    localStorage.setItem('38-0:onboarding:v1', JSON.stringify({ v: 1, stage: 'done', at: 1 }))
    const { exposures } = await renderAnswered('/multi', 'test')
    expect(await multiOnScreen()).toBe('lobby')
    expect(exposures()).toEqual([])
  }, 60_000)

  it('a signed-in player on /multi is not counted', async () => {
    const { exposures } = await renderAnswered('/multi', 'test', PLAYER)
    expect(await multiOnScreen()).toBe('lobby')
    expect(exposures()).toEqual([])
  }, 60_000)

  it('a visitor of /multi who never played is counted once, in either arm', async () => {
    const test = await renderAnswered('/multi', 'test')
    expect(await multiOnScreen()).toBe('lobby')
    test.again()
    expect(test.exposures()).toEqual(['test'])
    await test.sdkLoads()
    expect(test.exposures()).toEqual(['test'])
    cleanup()
    vi.resetModules()

    sessionStorage.clear()
    const control = await renderAnswered('/multi', 'control')
    expect(await multiOnScreen()).toBe('account-panel')
    control.again()
    expect(control.exposures()).toEqual(['control'])
  }, 60_000)

  it('the store app counts a first open once, and no later session of the device', async () => {
    harness.native = true
    harness.ios = true
    // The first open of an install, landing on /multi: the flow is decided at boot (one exposure),
    // the link ends it, and the lobby reads the same answer.
    const first = await renderAnswered('/multi', 'test')
    expect(await multiOnScreen()).toBe('lobby')
    first.again()
    expect(first.exposures()).toEqual(['test'])
    expect(JSON.parse(localStorage.getItem('38-0:onboarding:v1')!).stage).toBe('done')
    cleanup()
    vi.resetModules()

    localStorage.clear()
    sessionStorage.clear()
    localStorage.setItem('38-0:lang', 'en')
    localStorage.setItem(LATER_SESSION, '1')
    const later = await renderAnswered('/multi', 'test')
    expect(await multiOnScreen()).toBe('lobby')
    expect(later.exposures()).toEqual([])
  }, 60_000)

  it('a flow that goes on from its kept step is not counted again, and still follows the flag', async () => {
    localStorage.setItem('38-0:onboarding:v1', JSON.stringify({ v: 1, stage: 'invite', at: 1 }))
    const on = await renderAnswered('/', 'test')
    await waitFor(() => expect(document.querySelector('.onb')).toBeTruthy(), { timeout: 20_000 })
    expect(JSON.parse(localStorage.getItem('38-0:onboarding:v1')!).stage).toBe('invite')
    expect(on.exposures()).toEqual([])
    cleanup()
    vi.resetModules()

    sessionStorage.clear()
    localStorage.setItem('38-0:onboarding:v1', JSON.stringify({ v: 1, stage: 'invite', at: 1 }))
    const off = await renderAnswered('/', 'control')
    await waitFor(() => expect(JSON.parse(localStorage.getItem('38-0:onboarding:v1')!).stage).toBe('done'), { timeout: 20_000 })
    expect(document.querySelector('.onb')).toBeNull()
    expect(off.exposures()).toEqual([])
  }, 60_000)

  it('the site counts the visitor when the Daily starts, and not again when a reload brings its draft back', async () => {
    const first = await renderAnswered('/', 'test')
    await waitFor(() => expect(document.querySelector('.draft-screen .onb-coach')).toBeTruthy(), { timeout: 20_000 })
    await waitFor(() => expect(localStorage.getItem('38-0:draft-progress')).toBeTruthy())
    expect(first.exposures()).toEqual(['test'])
    expect(location.pathname).toBe('/play')
    await first.sdkLoads()
    expect(first.exposures()).toEqual(['test'])
    cleanup()
    vi.resetModules()

    const again = await renderAnswered(location.pathname + location.search, 'test')
    await waitFor(() => expect(document.querySelector('.draft-screen .onb-coach')).toBeTruthy(), { timeout: 20_000 })
    await again.sdkLoads()
    expect(again.exposures()).toEqual([])
    cleanup()
    vi.resetModules()

    // The flag turned off meanwhile: the draft comes back as any other, and the flow is over.
    const off = await renderAnswered(location.pathname + location.search, 'control')
    await waitFor(() => expect(document.querySelector('.draft-screen')).toBeTruthy(), { timeout: 20_000 })
    await waitFor(() => expect(JSON.parse(localStorage.getItem('38-0:onboarding:v1')!).stage).toBe('done'))
    expect(document.querySelector('.onb-coach')).toBeNull()
    expect(document.documentElement.classList.contains('onboarding-flow')).toBe(false)
    expect(off.exposures()).toEqual([])
  }, 90_000)

  // The SDK loads at the first interaction, or seconds after the load. A page that reloads before
  // that loses the events that waited for it; the flow already started, so the next page load is
  // not a candidate and would never count the visitor. The exposure is owed until an SDK has it.
  it('the site still counts, once, a visitor whose page reloaded before its SDK loaded', async () => {
    const draftOnScreen = () => waitFor(() => expect(document.querySelector('.draft-screen .onb-coach')).toBeTruthy(), { timeout: 20_000 })
    const first = await renderAnswered('/', 'test')
    await draftOnScreen()
    await waitFor(() => expect(localStorage.getItem('38-0:draft-progress')).toBeTruthy())
    expect(first.exposures()).toEqual(['test'])
    // The reload: no SDK loaded on this page.
    cleanup()
    vi.resetModules()

    const second = await renderAnswered(location.pathname + location.search, 'test')
    await draftOnScreen()
    second.again()
    await second.sdkLoads()
    expect(second.exposures()).toEqual(['test'])
    cleanup()
    vi.resetModules()

    const third = await renderAnswered(location.pathname + location.search, 'test')
    await draftOnScreen()
    await third.sdkLoads()
    expect(third.exposures()).toEqual([])
  }, 90_000)

  it('a visitor of the control arm, a candidate again after the reload, is counted once there and not twice', async () => {
    const first = await renderAnswered('/multi', 'control')
    expect(await multiOnScreen()).toBe('account-panel')
    expect(first.exposures()).toEqual(['control'])
    cleanup()
    vi.resetModules()

    const second = await renderAnswered('/multi', 'control')
    expect(await multiOnScreen()).toBe('account-panel')
    second.again()
    await second.sdkLoads()
    expect(second.exposures()).toEqual(['control'])
  }, 60_000)

  it('the store app still counts, once, a first open closed before its SDK loaded', async () => {
    harness.native = true
    harness.ios = true
    const first = await renderAnswered('/', 'test')
    await waitFor(() => expect(document.querySelector('.onb')).toBeTruthy(), { timeout: 20_000 })
    expect(first.exposures()).toEqual(['test'])
    expect(JSON.parse(localStorage.getItem('38-0:onboarding:v1')!).stage).toBe('intro')
    // The app is closed here. The next open is not the first one of the install.
    cleanup()
    vi.resetModules()
    sessionStorage.clear()

    const second = await renderAnswered('/', 'test')
    await second.sdkLoads()
    second.again()
    expect(second.exposures()).toEqual(['test'])
    cleanup()
    vi.resetModules()
    sessionStorage.clear()

    const third = await renderAnswered('/', 'test')
    await third.sdkLoads()
    third.again()
    expect(third.exposures()).toEqual([])
  }, 60_000)
})

// The site keeps a game across a reload: the page comes back at /play, on the draft or the season
// that was on view, never on the Home. The flow of the first open goes on there from its kept step.
describe('the first open on the site, across a reload', () => {
  const STAGE_KEY = '38-0:onboarding:v1'
  const keptStage = () => {
    const raw = localStorage.getItem(STAGE_KEY)
    return raw ? (JSON.parse(raw) as { stage: string }).stage : null
  }
  const flowClass = () => document.documentElement.classList.contains('onboarding-flow')

  // `lateAuth`: the account is known only after the page mounted, as with a kept session. The game
  // is read from the device at that moment, not at the first render.
  async function loadSite({ lateAuth = false } = {}) {
    localStorage.setItem('38-0:flags:override:v1', JSON.stringify({ onboarding_v1: true }))
    const [{ default: App }, { AuthCtx }, { refreshRemoteFlags }] = await Promise.all([
      import('../src/App'),
      import('../src/authContext'),
      import('../src/remoteFlags'),
    ])
    await refreshRemoteFlags()
    const page = (value: AuthValue) => createElement(AuthCtx.Provider, { value }, createElement(App))
    const view = render(page(auth({ ready: !lateAuth })))
    if (lateAuth) {
      await act(async () => { await new Promise((done) => setTimeout(done, 30)) })
      expect(document.querySelector('.draft-screen')).toBeNull()
      view.rerender(page(auth()))
    }
    return view
  }

  // The page is closed and opened again: same address, same storage, same history entry.
  function closePage() {
    cleanup()
    vi.resetModules()
  }

  // A new visitor opens the site: today's Daily starts by itself, with its first tip.
  async function guidedDraftOnView() {
    await loadSite()
    await waitFor(() => expect(document.querySelector('.draft-screen .onb-coach')).toBeTruthy(), { timeout: 20_000 })
    await waitFor(() => expect(localStorage.getItem('38-0:draft-progress')).toBeTruthy())
    expect(keptStage()).toBe('daily')
    expect(flowClass()).toBe(true)
    expect(location.pathname).toBe('/play')
  }

  it('goes on with the tips of the guided draft', async () => {
    await guidedDraftOnView()
    closePage()
    expect(flowClass()).toBe(false)

    await loadSite()
    await waitFor(() => expect(document.querySelector('.draft-screen')).toBeTruthy(), { timeout: 20_000 })
    await waitFor(() => expect(document.querySelector('.onb-coach')).toBeTruthy())
    expect(flowClass()).toBe(true)
    expect(keptStage()).toBe('daily')
    closePage()

    await loadSite({ lateAuth: true })
    await waitFor(() => expect(document.querySelector('.draft-screen')).toBeTruthy(), { timeout: 20_000 })
    await waitFor(() => expect(document.querySelector('.onb-coach')).toBeTruthy())
    expect(flowClass()).toBe(true)
    expect(keptStage()).toBe('daily')
  }, 90_000)

  it('opens no flow on a draft that is back for a visitor who is not in it', async () => {
    // The flow is over (the visitor left it), and the Daily draft of the device is still kept.
    await guidedDraftOnView()
    closePage()
    localStorage.setItem(STAGE_KEY, JSON.stringify({ v: 1, stage: 'done', at: 1 }))
    await loadSite()
    await waitFor(() => expect(document.querySelector('.draft-screen')).toBeTruthy(), { timeout: 20_000 })
    await act(async () => { await new Promise((done) => setTimeout(done, 80)) })
    expect(document.querySelector('.onb-coach')).toBeNull()
    expect(flowClass()).toBe(false)
    expect(keptStage()).toBe('done')
    closePage()

    // A device that never went through the flow, with a Daily draft of its own.
    localStorage.removeItem(STAGE_KEY)
    await loadSite()
    await waitFor(() => expect(document.querySelector('.draft-screen')).toBeTruthy(), { timeout: 20_000 })
    await act(async () => { await new Promise((done) => setTimeout(done, 80)) })
    expect(document.querySelector('.onb-coach')).toBeNull()
    expect(flowClass()).toBe(false)
    expect(keptStage()).toBeNull()
  }, 90_000)

  it('ends the season of its Daily on the account card, with no member offer', async () => {
    const [{ saveGame }, { rngState }, { DAILY_RETRY_OFFER_DELAY_MS }] = await Promise.all([
      import('../src/persistence'),
      import('../src/engine/rng'),
      import('../src/memberOffer'),
    ])
    // The season of the flow's Daily, two rounds from its end, with no title left to win: outside
    // the flow, the final paper of this run opens the member offer by itself.
    const run = await dailyRun({ roundsLeft: 2, weakest: true })
    const user = run.season.table.find((row) => row.team === run.season.userIndex)!
    expect(Math.max(...run.season.table.map((row) => row.pts)) - user.pts).toBeGreaterThan(6)
    expect(saveGame({
      config: run.config,
      season: run.season,
      picks: run.picks,
      userXI: run.season.xiByTeam[run.season.userIndex],
      userTeam: run.season.teams[run.season.userIndex],
      dailyTrace: { v: 1, f: '4-3-3', s: 'balanced', d: [] },
      rngState: rngState(run.rng)!,
      savedAt: 'now',
    }, null)).toBe(true)
    localStorage.setItem(STAGE_KEY, JSON.stringify({ v: 1, stage: 'daily', at: 1 }))
    history.replaceState(null, '', '/play')

    await loadSite()
    const toTheEnd = await screen.findByRole('button', { name: /Straight to the end/ }, { timeout: 20_000 })
    expect.soft(flowClass()).toBe(true)
    fireEvent.click(toTheEnd)
    fireEvent.click(await screen.findByRole('button', { name: /Skip anyway/ }))
    await waitFor(() => expect(document.querySelector('.final-paper')).toBeTruthy(), { timeout: 20_000 })
    // Past the moment the member offer of a free Daily run opens by itself.
    await act(async () => { await new Promise((done) => setTimeout(done, DAILY_RETRY_OFFER_DELAY_MS + 400)) })

    expect.soft(screen.queryByText('Your result is not in the ranking yet')).toBeTruthy()
    expect.soft(screen.queryByRole('button', { name: 'Save and join the ranking' })).toBeTruthy()
    expect.soft(screen.queryByRole('button', { name: /New draft/i })).toBeNull()
    expect.soft(localStorage.getItem('38-0:member-offer:daily-end:v1')).toBeNull()
    expect.soft(document.body.textContent).not.toMatch(/Members (get a 2nd attempt|play the Challenge twice a day)/)
    expect.soft(keptStage()).toBe('result')
  }, 90_000)

  // A Daily replayed from the archive keeps `daily` (src/dailyReplayRun.ts) and is no part of the
  // flow: the flow's Daily is the ranked one of today.
  async function keepArchiveSeason() {
    const [{ saveGame }, { rngState }, { DAILY_REPLAY_ATTEMPT }] = await Promise.all([
      import('../src/persistence'),
      import('../src/engine/rng'),
      import('../src/dailyReplayRun'),
    ])
    const run = await dailyRun({ roundsLeft: 2, weakest: true })
    expect(saveGame({
      config: { ...run.config, dailyAttempt: DAILY_REPLAY_ATTEMPT, dailyReplay: 'archive' },
      season: run.season,
      picks: run.picks,
      userXI: run.season.xiByTeam[run.season.userIndex],
      userTeam: run.season.teams[run.season.userIndex],
      dailyTrace: { v: 1, f: '4-3-3', s: 'balanced', d: [] },
      rngState: rngState(run.rng)!,
      savedAt: 'now',
    }, null)).toBe(true)
  }

  async function playToTheFinalPaper() {
    fireEvent.click(await screen.findByRole('button', { name: /Straight to the end/ }, { timeout: 20_000 }))
    fireEvent.click(await screen.findByRole('button', { name: /Skip anyway/ }))
    await waitFor(() => expect(document.querySelector('.final-paper')).toBeTruthy(), { timeout: 20_000 })
    await act(async () => { await new Promise((done) => setTimeout(done, 300)) })
  }

  it('does not take a replay from the archive that a reload brought back for its Daily: no tips, and the step waits', async () => {
    const [{ startDraftFlow, engineVersionForNewGame }, { createDailyChallengeTrace }, { dailyArchiveConfig, dailyArchiveDays }, { DAILY_REPLAY_ATTEMPT }] = await Promise.all([
      import('../src/gameFlow'),
      import('../src/dailyLeaderboard'),
      import('../src/dailyArchive'),
      import('../src/dailyReplayRun'),
    ])
    const replay = dailyArchiveConfig(dailyArchiveDays(Date.now())[0], 'QA XI')
    await startDraftFlow({ ...replay, engineVersion: engineVersionForNewGame(replay) }, false, createDailyChallengeTrace({
      formationId: replay.formationId, style: replay.style, attempt: DAILY_REPLAY_ATTEMPT, encyclopedia: replay.encyclopedia,
    }), null)
    expect(localStorage.getItem('38-0:draft-progress')).toBeTruthy()
    localStorage.setItem(STAGE_KEY, JSON.stringify({ v: 1, stage: 'daily', at: 1 }))
    history.replaceState(null, '', '/play')
    closePage()

    await loadSite()
    await waitFor(() => expect(document.querySelector('.draft-screen')).toBeTruthy(), { timeout: 20_000 })
    await act(async () => { await new Promise((done) => setTimeout(done, 80)) })
    // The draft on view is the replay.
    expect(document.querySelector('.edition-strip-replay')).toBeTruthy()
    expect(document.querySelector('.onb-coach')).toBeNull()
    expect(flowClass()).toBe(false)
    expect(keptStage()).toBe('daily')
  }, 90_000)

  it('ends a replay from the archive that a reload brought back as any campaign, with no account card', async () => {
    await keepArchiveSeason()
    localStorage.setItem(STAGE_KEY, JSON.stringify({ v: 1, stage: 'daily', at: 1 }))
    history.replaceState(null, '', '/play')

    await loadSite()
    await playToTheFinalPaper()
    expect.soft(flowClass()).toBe(false)
    expect.soft(screen.queryByText('Your result is not in the ranking yet')).toBeNull()
    expect.soft(screen.queryByRole('button', { name: 'Save and join the ranking' })).toBeNull()
    expect.soft(screen.queryByRole('button', { name: /New draft/i })).toBeTruthy()
    expect.soft(keptStage()).toBe('daily')
  }, 90_000)

  it('keeps the flow out of a replay from the archive opened while the flow waits on the Home', async () => {
    await keepArchiveSeason()
    localStorage.setItem(STAGE_KEY, JSON.stringify({ v: 1, stage: 'daily', at: 1 }))

    // The Home takes the flow up at its kept step.
    await loadSite()
    const saved = await screen.findByRole('button', { name: /^Continue: / }, { timeout: 20_000 })
    await waitFor(() => expect(flowClass()).toBe(true))
    expect(keptStage()).toBe('daily')
    fireEvent.click(saved)
    await playToTheFinalPaper()
    // The result of the flow's Daily asks for the account and hides "New draft"; a replay does neither.
    expect.soft(screen.queryByText('Your result is not in the ranking yet')).toBeNull()
    expect.soft(screen.queryByRole('button', { name: 'Save and join the ranking' })).toBeNull()
    expect.soft(screen.queryByRole('button', { name: /New draft/i })).toBeTruthy()
    expect.soft(keptStage()).toBe('daily')
  }, 90_000)
})
