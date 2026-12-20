// @vitest-environment jsdom
import './dom-setup'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import type { SaveData } from '../src/persistence'
import { pendingCheckoutRecoveryDelayMs } from '../src/billingRecovery'

// How often the App's boot, owner and checkout-return effects run: a re-render that changes none of
// what they list (here, a new auth object with the same session) must not run them again.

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
  cleanup()
  await vi.dynamicImportSettled()
  vi.restoreAllMocks()
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.resetModules()
})

async function mount(path: string, auth: AuthValue) {
  localStorage.setItem('38-0:lang', 'en')
  window.history.replaceState(null, '', path)
  const [{ default: App }, { AuthCtx }, { setLang }, { setActiveStorageUser }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/i18n'),
    import('../src/storageScope'),
  ])
  setLang('en')
  setActiveStorageUser(auth.userId)
  const view = render(<AuthCtx.Provider value={auth}><App /></AuthCtx.Provider>)
  return {
    // The same session in a new auth object: every callback the App builds from it is new.
    async rerender(next: AuthValue = { ...auth }) {
      view.rerender(<AuthCtx.Provider value={next}><App /></AuthCtx.Provider>)
      await act(async () => {})
    },
  }
}

function savedCampaign(): SaveData {
  const userTeam: SaveData['userTeam'] = {
    id: 'user', name: 'Boot FC', shortName: 'XI', colors: { primary: '#111111', secondary: '#eeeeee' },
    ratings: { def: 80, mid: 80, atk: 80, overall: 80 }, mods: { own: 1, opp: 1 }, form: 0, isUser: true,
  }
  const userXI: SaveData['userXI'] = [{ pos: 'GOL', name: 'Keeper', overall: 80 }]
  const opponent = { ...userTeam, id: 'opponent', name: 'Opponent', shortName: 'OPP', isUser: false }
  return {
    config: {
      league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced',
      teamName: 'Boot FC', encyclopedia: false, manager: false, stars: false,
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
    picks: [], userXI, userTeam, rngState: 38, savedAt: 'boot',
  }
}

describe('App boot effects run once', () => {
  it('writes the Home entry under a cold URL on mount only', async () => {
    const view = await mount('/trophies', authValue())
    await waitFor(() => expect(window.history.state).toEqual(expect.objectContaining({ __38zeroNavigation: expect.objectContaining({ index: 1 }) })))
    // Something outside the App drops the entry's state; a re-render must not write the cold entries again.
    window.history.replaceState(null, '', '/trophies')
    const push = vi.spyOn(window.history, 'pushState')
    const length = window.history.length
    await view.rerender()
    expect(push).not.toHaveBeenCalled()
    expect(window.history.length).toBe(length)
    expect(window.history.state).toBeNull()
  })

  it('restores the boot game once', async () => {
    const { saveGame } = await import('../src/persistence')
    saveGame(savedCampaign(), null)
    const gameFlow = await import('../src/gameFlow')
    const restore = vi.spyOn(gameFlow, 'restoreMatchRng')
    const view = await mount('/play', authValue())
    await waitFor(() => expect(restore).toHaveBeenCalledOnce())
    await view.rerender()
    await view.rerender()
    expect(restore).toHaveBeenCalledOnce()
  })

  it('writes the boot language to the document once', async () => {
    const view = await mount('/', authValue())
    await waitFor(() => expect(document.documentElement.lang).toBe('en'))
    const { setLang } = await import('../src/i18n')
    setLang('es')
    await view.rerender()
    expect(document.documentElement.lang).toBe('es')
  })
})

describe('App owner effect', () => {
  it('runs when the owner changes, not when the auth object does', async () => {
    const auth = authValue({ userId: 'user-a', isRegistered: true })
    const view = await mount('/', auth)
    await act(async () => {})
    const persistence = await import('../src/persistence')
    // A claim of anonymous progress the owner effect has not consumed yet: only an owner change
    // reads it, and only a run with the same owner clears it.
    persistence.claimAnonymousGameProgress('user-a')
    await view.rerender()
    expect(persistence.pendingAnonymousGameClaimResult('user-a')).not.toBeNull()
  })
})

describe('App checkout return', () => {
  afterEach(() => { vi.useRealTimers() })

  // The first read of the profile is held, so the retry it schedules runs on fake timers.
  async function startPoll(auth: AuthValue) {
    const firstRead = Promise.withResolvers<boolean>()
    const refresh = vi.mocked(auth.refreshProfile)
    refresh.mockImplementationOnce(() => firstRead.promise)
    const view = await mount('/?account=1', auth)
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce())
    await waitFor(() => expect(window.location.search).toBe(''))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => { firstRead.resolve(false) })
    return view
  }

  it('keeps polling with the session it started with across a re-render', async () => {
    const first = vi.fn(async () => false)
    const second = vi.fn(async () => false)
    const auth = authValue({ userId: 'user-a', refreshProfile: first })
    const view = await startPoll(auth)
    await view.rerender({ ...auth, refreshProfile: second })
    await act(async () => { await vi.advanceTimersByTimeAsync(pendingCheckoutRecoveryDelayMs(1)) })
    expect(first).toHaveBeenCalledTimes(2)
    expect(second).not.toHaveBeenCalled()
  })

  it('stops polling for the first session when the account changes', async () => {
    const first = vi.fn(async () => false)
    const second = vi.fn(async () => false)
    const view = await startPoll(authValue({ userId: 'user-a', refreshProfile: first }))
    await view.rerender(authValue({ userId: 'user-b', refreshProfile: second }))
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(first).toHaveBeenCalledOnce()
    // The return was already handled and cleared from the address: the new session does not poll.
    expect(second).not.toHaveBeenCalled()
  })

  it('waits for the session before it polls, then polls once with it', async () => {
    const anonymous = vi.fn(async () => true)
    const signedIn = vi.fn(async () => true)
    // Off the Home, which writes its own ?play= address on mount.
    const view = await mount('/trophies?account=1', authValue({ userId: null, refreshProfile: anonymous }))
    await act(async () => {})
    expect(anonymous).not.toHaveBeenCalled()
    expect(window.location.search).toBe('?account=1')
    await view.rerender(authValue({ userId: 'user-a', refreshProfile: signedIn }))
    await waitFor(() => expect(signedIn).toHaveBeenCalledOnce())
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(anonymous).not.toHaveBeenCalled()
  })
})
