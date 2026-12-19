// @vitest-environment jsdom
//
// Pull to refresh (mobile rework, phase 5): the gesture of src/components/appShell/pullGesture.ts and
// its chip (PullToRefresh.tsx), in the app shell of a phone only, and the loaders the Multi lobby and
// the Passaporte tab register with useAppRefresh while they are mounted.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  impact: vi.fn(async () => {}),
  request: vi.fn(),
  myRooms: vi.fn(),
  rpc: vi.fn(),
}))

vi.mock('../src/nativeFeedback', () => ({
  ImpactStyle: { Heavy: 'HEAVY', Medium: 'MEDIUM', Light: 'LIGHT' },
  NotificationType: { Success: 'SUCCESS', Warning: 'WARNING', Error: 'ERROR' },
  nativeImpact: harness.impact,
  nativeNotify: vi.fn(async () => {}),
}))
vi.mock('@capacitor/app', () => ({ App: { addListener: vi.fn(async () => ({ remove: async () => {} })) } }))
vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn(async () => ({ rpc: harness.rpc })) }))
vi.mock('../src/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/analytics')>()),
  trackEvent: vi.fn(),
}))
vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  multiplayerRequest: harness.request,
  fetchMyMultiplayerRooms: harness.myRooms,
  loadMultiplayerSessions: vi.fn(() => []),
  loadMultiplayerSession: vi.fn(() => null),
  removeMultiplayerSession: vi.fn(),
}))
vi.mock('../src/friends', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/friends')>()),
  fetchFriendsOverview: vi.fn(async () => ({ ok: true, me: { userKey: 'a'.repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })),
  watchDmInvalidations: vi.fn(() => () => {}),
}))

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AppShellProvider } from '../src/appShell'
import { refreshScreens, resetAppRefreshForTests } from '../src/appRefresh'
import { AuthCtx, type AuthValue } from '../src/authContext'
import { PullToRefresh } from '../src/components/appShell/PullToRefresh'
import { pullArrowTurn, PULL_ARM_PX, PULL_MAX_PX } from '../src/components/appShell/pullGesture'
import { setLang } from '../src/i18n'
import { setMultiplayerCreateLockNowForTests } from '../src/multiplayerCreateLock'
import { setPassNowForTests } from '../src/multiplayerPassLive'
import { MULTIPLAYER_PASSPORT_COMPETITIONS } from '../src/multiplayerPassport'
import { Multiplayer } from '../src/screens/Multiplayer'
import { Passport } from '../src/screens/Passport'
import { INACTIVE_PASS_ANSWER } from './pass-fixtures'
import { openSeason7, SEASON_7_EVE, SEASON_8_DAY, setCreateLockClock } from './season7'

// ── touch input on the document, as a finger gives it ──

const START = { x: 120, y: 200 }

function touch(type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', x: number, y: number, target: Element = document.body): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const point = { identifier: 0, clientX: x, clientY: y, target }
  const down = type === 'touchstart' || type === 'touchmove'
  Object.defineProperty(event, 'touches', { value: down ? [point] : [] })
  Object.defineProperty(event, 'changedTouches', { value: [point] })
  act(() => { target.dispatchEvent(event) })
  return event
}

/** A finger down at START, moved by (dx, dy) in steps. Returns the moves. */
function drag(dx: number, dy: number, target: Element = document.body, steps = 6): Event[] {
  touch('touchstart', START.x, START.y, target)
  const moves: Event[] = []
  for (let step = 1; step <= steps; step += 1) {
    moves.push(touch('touchmove', START.x + (dx * step) / steps, START.y + (dy * step) / steps, target))
  }
  return moves
}

const release = (target: Element = document.body) => touch('touchend', START.x, START.y, target)

// The finger distance that puts the chip at `px` (the chip moves at half the finger's speed).
const finger = (px: number) => px * 2

const chip = () => document.querySelector('.app-ptr')
const status = () => document.querySelector('.app-ptr [role="status"]')

function setScrollY(value: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, value })
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function mountChip(onRefresh: () => unknown, { shell = true, rail = false } = {}) {
  return render(
    <AppShellProvider value={shell} rail={rail}>
      <div className={shell ? 'app app-shell-on' : 'app'}>
        <PullToRefresh onRefresh={onRefresh} />
        <main><p>page</p></main>
      </div>
    </AppShellProvider>,
  )
}

beforeEach(() => {
  setLang('pt')
  localStorage.clear()
  setScrollY(0)
  harness.impact.mockClear()
  resetAppRefreshForTests()
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  setScrollY(0)
  vi.restoreAllMocks()
})

describe('the pull gesture', () => {
  it('follows the finger at half its speed and springs back, refreshing nothing, when released before the threshold', () => {
    const onRefresh = vi.fn()
    mountChip(onRefresh)
    expect(chip()?.className).toBe('app-ptr is-idle')
    const moves = drag(0, finger(PULL_ARM_PX - 8))
    expect(chip()?.className).toBe('app-ptr is-pulling')
    // The page does not bounce under the chip while the pull is on.
    expect(moves.every((event) => event.defaultPrevented)).toBe(true)
    const face = document.querySelector<HTMLElement>('.app-ptr-chip')!
    expect(face.style.transform).toBe(`translate3d(0, ${PULL_ARM_PX - 8}px, 0)`)
    expect(harness.impact).not.toHaveBeenCalled()
    release()
    expect(chip()?.className).toBe('app-ptr is-idle')
    expect(onRefresh).not.toHaveBeenCalled()
    expect(status()).toBeNull()
  })

  it('arms past the threshold with one light haptic, stops at the max, and refreshes once on release', async () => {
    const answer = deferred()
    const onRefresh = vi.fn(() => answer.promise)
    mountChip(onRefresh)
    drag(0, finger(PULL_ARM_PX + 4))
    expect(chip()?.className).toBe('app-ptr is-armed')
    expect(harness.impact).toHaveBeenCalledTimes(1)
    expect(harness.impact).toHaveBeenCalledWith('LIGHT')
    // Further down: no second haptic, and the chip stops at the max.
    touch('touchmove', START.x, START.y + finger(PULL_MAX_PX) + 200)
    expect(harness.impact).toHaveBeenCalledTimes(1)
    expect(document.querySelector<HTMLElement>('.app-ptr-chip')!.style.transform).toBe(`translate3d(0, ${PULL_MAX_PX}px, 0)`)
    release()
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(chip()?.className).toBe('app-ptr is-refreshing')
    expect(screen.getByRole('status').textContent).toBe('Atualizando…')
    expect(document.querySelector('.app-ptr-spinner')).not.toBeNull()
    // A second pull while the data loads starts nothing.
    drag(0, finger(PULL_MAX_PX))
    release()
    expect(onRefresh).toHaveBeenCalledTimes(1)
    await act(async () => { await new Promise((done) => setTimeout(done, 60)) })
    expect(screen.getByRole('status').textContent).toBe('Atualizando…')
    await act(async () => { answer.resolve() })
    await waitFor(() => expect(chip()?.className).toBe('app-ptr is-idle'))
    expect(status()).toBeNull()
  })

  it('keeps the spinner at least 400 ms when the answer is instant', async () => {
    vi.useFakeTimers()
    try {
      const onRefresh = vi.fn(async () => {})
      mountChip(onRefresh)
      drag(0, finger(PULL_ARM_PX + 10))
      release()
      await act(async () => { await vi.advanceTimersByTimeAsync(350) })
      expect(chip()?.className).toBe('app-ptr is-refreshing')
      await act(async () => { await vi.advanceTimersByTimeAsync(80) })
      expect(chip()?.className).toBe('app-ptr is-idle')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a failed refresh logs why and ends the spinner all the same, ready for the next pull', async () => {
    const reason = new Error('offline')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onRefresh = vi.fn(async () => { throw reason })
    mountChip(onRefresh)
    drag(0, finger(PULL_ARM_PX + 10))
    release()
    expect(chip()?.className).toBe('app-ptr is-refreshing')
    await waitFor(() => expect(chip()?.className).toBe('app-ptr is-idle'))
    expect(warn).toHaveBeenCalledWith('[pull-to-refresh] refresh failed:', reason)
    drag(0, finger(PULL_ARM_PX + 10))
    release()
    expect(onRefresh).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(chip()?.className).toBe('app-ptr is-idle'))
  })

  it('a refresh that throws before it returns a promise ends the spinner all the same', async () => {
    const reason = new Error('no loader')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mountChip(() => { throw reason })
    drag(0, finger(PULL_ARM_PX + 10))
    release()
    expect(chip()?.className).toBe('app-ptr is-refreshing')
    await waitFor(() => expect(chip()?.className).toBe('app-ptr is-idle'))
    expect(warn).toHaveBeenCalledWith('[pull-to-refresh] refresh failed:', reason)
  })

  it('a cancelled touch springs back without refreshing', () => {
    const onRefresh = vi.fn()
    mountChip(onRefresh)
    drag(0, finger(PULL_MAX_PX))
    touch('touchcancel', START.x, START.y)
    expect(chip()?.className).toBe('app-ptr is-idle')
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('does not start when the page is scrolled', () => {
    const onRefresh = vi.fn()
    mountChip(onRefresh)
    setScrollY(40)
    const moves = drag(0, finger(PULL_MAX_PX))
    expect(chip()?.className).toBe('app-ptr is-idle')
    expect(moves.some((event) => event.defaultPrevented)).toBe(false)
    release()
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('does not start while a sheet or a dialog is open', () => {
    const onRefresh = vi.fn()
    mountChip(onRefresh)
    for (const markup of ['<div class="overlay-sheet"></div>', '<dialog open></dialog>']) {
      const host = document.createElement('div')
      host.innerHTML = markup
      document.body.appendChild(host)
      const moves = drag(0, finger(PULL_MAX_PX))
      expect(chip()?.className).toBe('app-ptr is-idle')
      expect(moves.some((event) => event.defaultPrevented)).toBe(false)
      release()
      host.remove()
    }
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('leaves a sideways or an upward swipe to the browser', () => {
    const onRefresh = vi.fn()
    mountChip(onRefresh)
    for (const [dx, dy] of [[120, 60], [-120, 80], [0, -200]]) {
      const moves = drag(dx, dy)
      expect(chip()?.className).toBe('app-ptr is-idle')
      expect(moves.some((event) => event.defaultPrevented)).toBe(false)
      release()
    }
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('does not start in a box that scrolls by itself', () => {
    const onRefresh = vi.fn()
    mountChip(onRefresh)
    const row = document.createElement('div')
    row.style.overflowX = 'auto'
    Object.defineProperty(row, 'scrollWidth', { configurable: true, value: 800 })
    Object.defineProperty(row, 'clientWidth', { configurable: true, value: 390 })
    const chipInRow = document.createElement('button')
    row.appendChild(chipInRow)
    const list = document.createElement('div')
    list.style.overflowY = 'auto'
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 900 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 300 })
    const line = document.createElement('p')
    list.appendChild(line)
    document.querySelector('main')!.append(row, list)
    for (const target of [chipInRow, line]) {
      drag(0, finger(PULL_MAX_PX), target)
      expect(chip()?.className).toBe('app-ptr is-idle')
      release(target)
    }
    expect(onRefresh).not.toHaveBeenCalled()
    // A box with nothing to scroll does not hold the pull.
    Object.defineProperty(row, 'scrollWidth', { configurable: true, value: 390 })
    drag(0, finger(PULL_MAX_PX), chipInRow)
    expect(chip()?.className).toBe('app-ptr is-armed')
    release(chipInRow)
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('turns the arrow with the finger, or flips it at once with less motion', () => {
    expect(pullArrowTurn({ phase: 'pulling', distance: PULL_ARM_PX / 2 }, false)).toBe(90)
    expect(pullArrowTurn({ phase: 'armed', distance: PULL_MAX_PX }, false)).toBe(180)
    expect(pullArrowTurn({ phase: 'pulling', distance: PULL_ARM_PX / 2 }, true)).toBe(0)
    expect(pullArrowTurn({ phase: 'armed', distance: PULL_ARM_PX }, true)).toBe(180)
  })

  it('with the shell off, and beside the rail of a desktop, adds no listener and draws nothing', () => {
    for (const mode of [{ shell: false }, { shell: true, rail: true }]) {
      const added = vi.spyOn(document, 'addEventListener')
      const onRefresh = vi.fn()
      const view = mountChip(onRefresh, mode)
      expect(added.mock.calls.filter(([type]) => String(type).startsWith('touch'))).toEqual([])
      expect(chip()).toBeNull()
      const moves = drag(0, finger(PULL_MAX_PX))
      expect(moves.some((event) => event.defaultPrevented)).toBe(false)
      release()
      expect(onRefresh).not.toHaveBeenCalled()
      view.unmount()
      added.mockRestore()
    }
  })

  it('removes its listeners when the screen goes', () => {
    const removed = vi.spyOn(document, 'removeEventListener')
    const view = mountChip(vi.fn())
    view.unmount()
    expect(removed.mock.calls.map(([type]) => type).filter((type) => String(type).startsWith('touch')).sort())
      .toEqual(['touchcancel', 'touchend', 'touchmove', 'touchstart'])
  })
})

// ── the screens ──

function account(over: Partial<AuthValue> = {}): AuthValue {
  return {
    ready: true, paidResolved: true, session: null, userId: 'user-1', email: 'player@test.local', isRegistered: true,
    paid: false, renewsAt: null, patron: false, lifetimeMember: false, lifetimePatron: false, provider: null,
    subscriptionActive: false, discordId: null, displayName: 'Host', displayNameChangedAt: null, favoriteClub: null,
    favoriteClubPrompted: true, cloudEnabled: true, wakeAuth: () => {},
    signInWithEmail: async () => ({ ok: false }), verifyEmailCode: async () => ({ ok: false }),
    signInWithGoogle: async () => ({ ok: false }), signInWithApple: async () => ({ ok: false }),
    signOut: async () => {}, deleteAccount: async () => ({ ok: false }), refreshProfile: async () => false,
    updateDisplayName: async () => ({ ok: false }), setFavoriteClub: async () => ({ ok: false }),
    ...over,
  } as AuthValue
}

describe('the Multi lobby', () => {
  const listCalls = () => harness.request.mock.calls.filter(([action]) => action === 'list_public').length

  beforeEach(async () => {
    Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
    harness.myRooms.mockReset().mockImplementation(async () => ({ ok: true, rooms: [] }))
    harness.request.mockReset().mockImplementation(async (action: string) => {
      if (action === 'list_public') return { ok: true, rooms: [], activeRooms: [] }
      if (action === 'weekend_status') return { ok: true, event: null, ranking: [] }
      return { ok: false, error: 'test-stop' }
    })
    harness.rpc.mockReset().mockImplementation(async () => ({ data: null, error: { message: 'test-stop' } }))
    await openSeason7()
    await setCreateLockClock(SEASON_7_EVE)
  })
  afterEach(async () => { await setCreateLockClock(null) })

  function renderLobby(mode: 'phone' | 'site') {
    const shell = mode === 'phone'
    return render(
      <AppShellProvider value={shell}>
        <div className={shell ? 'app app-shell-on' : 'app'}>
          <AuthCtx.Provider value={account()}>
            <Multiplayer initialCode={null} onBack={() => {}} onSignIn={() => {}} />
          </AuthCtx.Provider>
        </div>
      </AppShellProvider>,
    )
  }

  it('on a phone reads the open rooms and the rooms of the account again, only while it is mounted', async () => {
    const view = renderLobby('phone')
    // A player with no room has no "Suas salas": the lobby is up when the listing says its line and the
    // rooms of the account were asked.
    await screen.findByText('Nenhuma sala esperando agora.')
    await waitFor(() => expect(harness.myRooms).toHaveBeenCalled())
    await waitFor(() => expect(listCalls()).toBeGreaterThan(0))
    const lists = listCalls()
    const mine = harness.myRooms.mock.calls.length
    await act(async () => { await refreshScreens() })
    expect(listCalls()).toBe(lists + 1)
    expect(harness.myRooms.mock.calls.length).toBe(mine + 1)
    // The gesture itself: a pull past the threshold on the lobby.
    drag(0, finger(PULL_ARM_PX + 10))
    expect(chip()?.className).toBe('app-ptr is-armed')
    release()
    expect(listCalls()).toBe(lists + 2)
    await waitFor(() => expect(chip()?.className).toBe('app-ptr is-idle'))
    view.unmount()
    await act(async () => { await refreshScreens() })
    expect(listCalls()).toBe(lists + 2)
    expect(harness.myRooms.mock.calls.length).toBe(mine + 2)
  })

  it('on the site registers nothing and draws no chip', async () => {
    renderLobby('site')
    await waitFor(() => expect(listCalls()).toBeGreaterThan(0))
    const lists = listCalls()
    await act(async () => { await refreshScreens() })
    expect(listCalls()).toBe(lists)
    expect(chip()).toBeNull()
  })
})

describe('the Passaporte tab', () => {
  const rows = () => MULTIPLAYER_PASSPORT_COMPETITIONS.map((family) => ({
    family, best_points: 0, second_points: 0, third_points: 0, contribution_points: 0, rooms_played: family === 'worldcup' ? 7 : 0,
    titles: 0, normal_completed: family === 'worldcup', encyclopedia_completed: false, stars_completed: false,
    completed: family === 'worldcup', mastered: false, season_key: '2026-09-27', season_ends_at: '2026-10-18T03:00:00Z',
  }))
  const series = {
    ready: true, season_key: '2026-09-27', season_number: 4, season_ends_at: '2026-10-18T03:00:00+00:00', series: 'B', size: 30,
    promotion_spots: 4, relegation_spots: 4,
    caller: { series: 'B', position: 3, total_points: 1612, zone: 'promotion', movement: 'seeded', previous_series: null },
    rows: [{ position: 3, user_id: 'user-1', user_key: null, display_name: 'Host', is_member: false, total_points: 1612, rooms_played: 12, titles: 1, zone: 'promotion', movement: 'seeded', is_caller: true }],
  }
  const rankingRow = (rank: number) => ({
    rank, user_id: `player-${rank}`, user_key: rank.toString(16).padStart(64, '0'), display_name: `Jogador ${rank}`,
    is_member: false, is_patron: false, equipped_frame_key: null, equipped_medal_key: null, total_points: 3000 - rank * 10,
    titles: 0, rooms_played: 9, families_played: 5, passport_complete: false, season_key: '2026-09-27',
    season_ends_at: '2026-10-18T03:00:00Z', series: 'A',
  })
  const server = { passportFails: false }
  const count = (name: string) => harness.rpc.mock.calls.filter(([called]) => called === name).length
  const realObserver = globalThis.IntersectionObserver

  beforeEach(async () => {
    server.passportFails = false
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = undefined
    harness.rpc.mockReset().mockImplementation(async (name: string) => {
      if (name === 'multiplayer_passport_status') return server.passportFails ? { data: null, error: { message: 'offline' } } : { data: rows(), error: null }
      if (name === 'multiplayer_series_table') return { data: series, error: null }
      if (name === 'multiplayer_pass_status') return { data: INACTIVE_PASS_ANSWER, error: null }
      if (name === 'multiplayer_season_ranking') return { data: [rankingRow(1), rankingRow(2)], error: null }
      return { data: [], error: null }
    })
    await openSeason7()
    setMultiplayerCreateLockNowForTests(Date.parse(SEASON_8_DAY))
    setPassNowForTests(Date.parse('2026-10-09T15:00:00.000Z'))
  })
  afterEach(() => {
    setPassNowForTests(null)
    setMultiplayerCreateLockNowForTests(null)
    ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = realObserver
  })

  function mount({ shell = true } = {}) {
    return render(
      <AuthCtx.Provider value={account()}>
        <AppShellProvider value={shell}>
          <div className={shell ? 'app app-shell-on' : 'app'}>
            <Passport onBack={() => {}} />
          </div>
        </AppShellProvider>
      </AuthCtx.Provider>,
    )
  }

  const settled = async () => {
    await waitFor(() => expect(document.querySelectorAll('.pass-stamp-page').length).toBe(MULTIPLAYER_PASSPORT_COMPETITIONS.length))
    await waitFor(() => expect(document.querySelector('.pass-card [aria-busy="true"], .pass-card .app-sk')).toBeNull())
  }

  it('reads the passport, the miles and the série again, over what is on screen, only while it is mounted', async () => {
    const view = mount()
    await settled()
    const before = ['multiplayer_passport_status', 'multiplayer_pass_status', 'multiplayer_series_table'].map(count)
    let refreshed!: Promise<void>
    act(() => { refreshed = refreshScreens() })
    // The pages stay on screen while the answer comes: no grey rows.
    expect(document.querySelectorAll('.pass-stamp-page').length).toBe(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    await act(async () => { await refreshed })
    expect(['multiplayer_passport_status', 'multiplayer_pass_status', 'multiplayer_series_table'].map(count)).toEqual(before.map((n) => n + 1))
    // A refresh that fails keeps the pages, with no error card.
    server.passportFails = true
    await act(async () => { await refreshScreens() })
    expect(document.querySelectorAll('.pass-stamp-page').length).toBe(MULTIPLAYER_PASSPORT_COMPETITIONS.length)
    expect(screen.queryByRole('button', { name: /Tentar de novo/ })).toBeNull()
    view.unmount()
    const after = count('multiplayer_passport_status')
    await act(async () => { await refreshScreens() })
    expect(count('multiplayer_passport_status')).toBe(after)
  })

  it('reads the first page of the ranking again while the Ranking segment is open', async () => {
    mount()
    await settled()
    expect(count('multiplayer_season_ranking')).toBe(0)
    fireEvent.click(screen.getByRole('tab', { name: 'Ranking' }))
    await screen.findByText('Jogador 2')
    expect(count('multiplayer_season_ranking')).toBe(1)
    await act(async () => { await refreshScreens() })
    const pages = harness.rpc.mock.calls.filter(([name]) => name === 'multiplayer_season_ranking').map(([, args]) => (args as { offset_n: number }).offset_n)
    expect(pages).toEqual([0, 0])
    expect(screen.getByText('Jogador 2')).toBeTruthy()
  })

  it('outside the phone shell registers nothing and draws no chip', async () => {
    mount({ shell: false })
    await waitFor(() => expect(count('multiplayer_passport_status')).toBe(1))
    await act(async () => { await refreshScreens() })
    expect(count('multiplayer_passport_status')).toBe(1)
    expect(chip()).toBeNull()
  })
})
