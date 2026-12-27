// @vitest-environment jsdom
//
// Back from a finished season and Forward to it mount the season screen again on the same campaign.
// That campaign was already sent to the Daily ranking and saved in the trophy room: nothing of it is
// sent, counted or measured twice, and the person is not told that the result missed the ranking.
import './dom-setup'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { AuthValue } from '../src/authContext'
import { setLang } from '../src/i18n'
import type { GameConfig } from '../src/screens/Home'

vi.mock('@capacitor/app', () => ({
  App: { addListener: async () => ({ remove: async () => {} }), getLaunchUrl: async () => null, exitApp: async () => {} },
}))
vi.mock('../src/dailyClientGate', () => ({ checkDailyClientCurrent: async () => ({ status: 'current' }) }))
vi.mock('../src/streakShield', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/streakShield')>(),
  applyStreakShieldBeforeDaily: async () => 'skipped',
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: async () => ({ profile: null, division: null, titles: null, passport: null }),
  forgetAccountPlayerSnapshots: () => {},
}))

/** `daily-challenge-submit`, as the server answers it. */
const server = vi.hoisted(() => ({ submit: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: false,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'player-1' } } }, error: null }) },
    functions: {
      invoke: async (name: string, options: { body: unknown }) =>
        name === 'daily-challenge-submit' ? server.submit(options.body) : { data: null, error: null },
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}))

const home = vi.hoisted(() => ({ config: null as unknown }))
vi.mock('../src/screens/Home', () => ({
  Home: ({ onStart }: { onStart: (config: GameConfig) => void }) => (
    <button type="button" onClick={() => onStart(home.config as GameConfig)}>start the Daily</button>
  ),
}))
// Drafts the XI in one tap, with every signing in the trace that goes to the ranking.
vi.mock('../src/screens/Draft', async () => {
  const { eligibleSlotsFor, isDraftDone, pickPlayer } = await import('../src/engine/draft')
  type Props = Parameters<typeof import('../src/screens/Draft')['Draft']>[0]
  return {
    Draft: ({ draft, onChange, onDone, onTracePick }: Props) => (
      isDraftDone(draft)
        ? <button type="button" onClick={() => onDone()}>finish the draft</button>
        : <button
            type="button"
            onClick={() => {
              let state = draft
              while (!isDraftDone(state)) {
                const index = state.current.players.findIndex((player) => eligibleSlotsFor(player, state).length > 0)
                const player = state.current.players[index]
                const slot = eligibleSlotsFor(player, state)[0]
                onTracePick?.(index, slot, 'draft')
                state = pickPlayer(state, player, slot)
              }
              onChange(state)
            }}
          >pick the XI</button>
    ),
  }
})

const USER = 'player-1'
const auth = {
  ready: true, paidResolved: true, membershipReady: true, session: null, userId: USER, email: 'player-1@test.local',
  isRegistered: true, paid: true, patron: false, renewsAt: null, provider: null, subscriptionActive: false,
  discordId: null, displayName: 'Player', displayNameChangedAt: null, favoriteClub: null, favoriteClubPrompted: true,
  cloudEnabled: false,
  wakeAuth: () => {},
  signOut: async () => {},
  refreshProfile: async () => false,
} as unknown as AuthValue

interface SubmittedBody { submissionId: string; trace: { a?: number } }
const submissions = () => server.submit.mock.calls.map(([body]) => body as SubmittedBody)
const submittedIds = () => submissions().map((body) => body.submissionId)
const eventNames = () => gtag.mock.calls.filter((call) => call[0] === 'event').map((call) => call[1] as string)
const timesSent = (name: string) => eventNames().filter((event) => event === name).length
const missedRankingNotice = () => screen.queryByText(/We couldn't submit your result/)
const press = async (name: string | RegExp) => {
  fireEvent.click(await screen.findByRole('button', { name }, { timeout: 10_000 }))
}
const settle = () => act(async () => {
  await new Promise((done) => setTimeout(done, 100))
  await vi.dynamicImportSettled()
})
const traverse = async (step: 'back' | 'forward') => {
  await act(async () => {
    const gone = new Promise((done) => window.addEventListener('popstate', done, { once: true }))
    window.history[step]()
    await gone
  })
  await settle()
}

async function rankedDaily(attempt: number): Promise<GameConfig> {
  const { challengeDayIndex, challengeNumber, dailyChallengeFor } = await import('../src/engine/daily')
  const today = dailyChallengeFor('br', challengeDayIndex(Date.now()))
  return {
    league: today.league, mode: today.mode, formationId: today.formationId, style: today.style, stars: today.stars,
    seed: today.seed, daily: challengeNumber(today.dayIndex), dailyAttempt: attempt,
    teamName: 'Daily FC', encyclopedia: false, manager: false,
  }
}
async function openApp() {
  const [{ default: App }, { AuthCtx }, { setActiveStorageUser }] = await Promise.all([
    import('../src/App'),
    import('../src/authContext'),
    import('../src/storageScope'),
  ])
  setActiveStorageUser(USER)
  render(<AuthCtx.Provider value={auth}><App /></AuthCtx.Provider>)
}
/** Plays the Daily of the Home from its start to the last match. */
async function playDaily(attempt: number) {
  home.config = await rankedDaily(attempt)
  await press('start the Daily')
  await press('pick the XI')
  await press('finish the draft')
  await press(/^Straight to the (end|trophy)/)
  const skip = screen.queryByRole('button', { name: /^Skip anyway/ })
  if (skip) fireEvent.click(skip)
  await waitFor(() => expect(timesSent('season_completed')).toBe(attempt), { timeout: 10_000 })
  await settle()
}
async function saved() {
  const { loadCareer, loadRecords } = await import('../src/records')
  return { campaigns: loadCareer(USER).campaigns, trophies: loadRecords(USER).length }
}

let gtag: ReturnType<typeof vi.fn>

beforeEach(() => {
  // A fixed day, so that the competition of the Daily does not change with the calendar.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-12T15:00:00Z') })
  localStorage.clear()
  setLang('en')
  window.history.replaceState(null, '', '/')
  gtag = vi.fn()
  ;(window as unknown as { gtag?: unknown }).gtag = gtag
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  // One result per attempt: the same id is a repeat of it, another id has no attempt left.
  const taken = new Map<number, string>()
  server.submit.mockReset().mockImplementation(async (body: SubmittedBody) => {
    const attempt = body.trace.a ?? 0
    const id = taken.get(attempt) ?? body.submissionId
    taken.set(attempt, id)
    return { data: id === body.submissionId ? { ok: true, row: null } : { ok: false, error: 'attempt-limit' }, error: null }
  })
})

afterEach(async () => {
  cleanup()
  await vi.dynamicImportSettled()
  vi.useRealTimers()
  vi.restoreAllMocks()
  delete (window as unknown as { gtag?: unknown }).gtag
  window.history.replaceState(null, '', '/')
  localStorage.clear()
  vi.resetModules()
})

it('sends and counts a finished Daily once, however many times the person returns to it', async () => {
  await openApp()
  await playDaily(1)
  await waitFor(() => expect(submittedIds()).toHaveLength(1))
  expect(await saved()).toEqual({ campaigns: 1, trophies: 1 })

  for (let visit = 0; visit < 2; visit++) {
    await traverse('back')
    await screen.findByRole('button', { name: 'start the Daily' })
    await traverse('forward')
    expect(location.pathname).toBe('/play')
    expect(screen.queryByRole('button', { name: 'start the Daily' })).toBeNull()
  }

  expect(submittedIds()).toHaveLength(1)
  expect(missedRankingNotice()).toBeNull()
  expect(await saved()).toEqual({ campaigns: 1, trophies: 1 })
  expect(timesSent('season_completed')).toBe(1)
  expect(timesSent('daily_completed')).toBe(1)
}, 60_000)

it('sends the result that the network lost again with the same id, and counts it once', async () => {
  server.submit.mockImplementationOnce(async () => ({ data: null, error: new Error('auth-session-changed') }))
  await openApp()
  await playDaily(1)
  await waitFor(() => expect(submittedIds()).toHaveLength(1))

  await traverse('back')
  await traverse('forward')
  await waitFor(() => expect(submittedIds()).toHaveLength(2))
  await traverse('back')
  await traverse('forward')

  expect(submittedIds()).toHaveLength(2)
  expect(new Set(submittedIds()).size).toBe(1)
  expect(missedRankingNotice()).toBeNull()
  expect(await saved()).toEqual({ campaigns: 1, trophies: 1 })
}, 60_000)

it('keeps saying that a refused result missed the ranking, without sending it again', async () => {
  server.submit.mockImplementation(async () => ({ data: { ok: false, error: 'invalid-score' }, error: null }))
  await openApp()
  await playDaily(1)
  await waitFor(() => expect(missedRankingNotice()).toBeTruthy())

  await traverse('back')
  await traverse('forward')
  await waitFor(() => expect(missedRankingNotice()).toBeTruthy())
  expect(submittedIds()).toHaveLength(1)
}, 60_000)

it('sends and counts the second attempt of the day after a return to the first', async () => {
  await openApp()
  await playDaily(1)
  await traverse('back')
  await traverse('forward')
  await traverse('back')
  await playDaily(2)

  await waitFor(() => expect(submittedIds()).toHaveLength(2))
  expect(new Set(submittedIds()).size).toBe(2)
  expect(submissions().map((body) => body.trace.a)).toEqual([1, 2])
  expect(missedRankingNotice()).toBeNull()
  expect((await saved()).campaigns).toBe(2)
  expect(timesSent('daily_completed')).toBe(2)
}, 60_000)
