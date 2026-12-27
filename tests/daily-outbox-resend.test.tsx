// @vitest-environment jsdom
//
// A finished Daily whose sends all failed stays in the outbox of the device. With the app open it
// goes out again by itself, when its time comes or when the connection is back, and every send of
// one result is the same request: the server refuses an id that comes back with other content.
import './dom-setup'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthValue } from '../src/authContext'
import type { DailyChallengeScoreSubmission } from '../src/dailyLeaderboard'
import { challengeDayFromNumber } from '../src/engine/daily'

type Answer = { data: unknown; error: unknown }
type Body = Record<string, unknown> & { submissionId: string; agendaEtag?: string }

const server = vi.hoisted(() => ({
  submit: null as unknown as (body: unknown) => Promise<unknown>,
  agenda: [] as unknown[],
  session: 'player-1',
}))
vi.mock('../src/lib/supabase', () => ({
  cloudEnabled: false,
  getSupabase: async () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: server.session } } }, error: null }) },
    functions: {
      invoke: async (name: string, options: { body: unknown }) =>
        name === 'daily-challenge-submit' ? server.submit(options.body) : { data: null, error: null },
    },
    rpc: async (name: string) => ({ data: name === 'daily_agenda_for' ? server.agenda : null, error: null }),
  }),
}))
vi.mock('../src/accountPlayerSnapshot', () => ({
  loadAccountPlayerSnapshot: async () => ({ profile: null, division: null, titles: null, passport: null }),
  forgetAccountPlayerSnapshots: () => {},
}))
vi.mock('../src/screens/Home', () => ({ Home: () => null }))

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const USER = 'player-1'
const ID = '00000000-0000-4000-8000-000000000001'
const ETAG = 'a'.repeat(64)
const OTHER_ETAG = 'b'.repeat(64)
const DAILY_NUMBER = 16

const offline = async (): Promise<Answer> => ({ data: null, error: new Error('Failed to send a request to the Edge Function') })
const refusal = (error: string) => async (): Promise<Answer> => ({ data: { ok: false, error }, error: null })

/** The sends that got to `daily-challenge-submit`, in order. */
let sent: Body[] = []
/** What the next sends get, in order. After them the server answers. */
let failures: (() => Promise<Answer>)[] = []
let accepted = new Map<string, string>()

/** The result of a Daily; each `n` is another Daily, with another id. */
function result(n = 0): DailyChallengeScoreSubmission {
  const challengeDate = `2024-10-0${n + 1}`
  return {
    submissionId: ID.slice(0, -1) + String(n + 1), userId: USER, displayName: 'Player', isMember: false,
    challengeKey: `${challengeDate}:wc`, challengeDate, pool: 'wc', dailyNumber: DAILY_NUMBER + n,
    league: 'wc2026', mode: 'worldcup',
    points: 10, wins: 3, draws: 1, losses: 0, goalDifference: 4, finalPosition: null, wonTitle: false, isPerfect: false,
    trace: { v: 1, f: '4-3-3', s: 'balanced', a: 1, d: [] },
  }
}
const agendaRow = (etag: string, dailyNumber = DAILY_NUMBER) => ({
  slot: 'main', challenge_date: '2024-10-01', day_index: challengeDayFromNumber(dailyNumber), daily_number: dailyNumber,
  pool: 'wc', league: 'wc2026', mode: 'worldcup', formation_id: '4-3-3', style: 'balanced', seed: 1, etag,
})

// Imported by each call: a test that opens the app again starts from new modules.
async function submitWithRetry(run: DailyChallengeScoreSubmission, delays?: number[]) {
  const { submitDailyChallengeScoreWithRetry } = await import('../src/dailyLeaderboard')
  return submitDailyChallengeScoreWithRetry(run, delays)
}
async function queue(run: DailyChallengeScoreSubmission) {
  const { queuePendingDailySubmission } = await import('../src/dailyLeaderboard')
  queuePendingDailySubmission(run)
}
async function waiting() {
  const { pendingDailySubmissions } = await import('../src/dailyLeaderboard')
  return pendingDailySubmissions(USER).map((item) => item.submissionId)
}
async function recover() {
  const { recoverPendingDailySubmission } = await import('../src/dailyLeaderboard')
  return recoverPendingDailySubmission(USER)
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const connectionIsBack = () => window.dispatchEvent(new Event('online'))
async function finish(run = result(), delays?: number[]) {
  const flight = submitWithRetry(run, delays)
  await wait((delays ?? [1, 3, 10].map((s) => s * SECOND)).reduce((total, delay) => total + delay, 0))
  return flight
}
async function publish(rows: unknown[]) {
  const { loadDailyAgenda, resetDailyAgendaForTests } = await import('../src/dailyAgenda')
  resetDailyAgendaForTests()
  server.agenda = rows
  await loadDailyAgenda('2024-10-01')
}
const entryKey = () => Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
  .find((key) => key.endsWith(ID))!
const entry = () => JSON.parse(localStorage.getItem(entryKey())!) as Record<string, unknown>

beforeEach(() => {
  localStorage.clear()
  sent = []
  failures = []
  accepted = new Map()
  server.agenda = []
  server.session = USER
  server.submit = async (value) => {
    const body = value as Body
    sent.push(body)
    const failure = failures.shift()
    // The server took the request before its answer was lost, so it knows the id from here on.
    const content = JSON.stringify({ ...body, clientBuildId: null })
    const first = accepted.get(body.submissionId) ?? content
    accepted.set(body.submissionId, first)
    if (failure) return failure()
    return first === content ? { data: { ok: true, row: null }, error: null } : refusal('submission id reused')()
  }
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2024-10-01T12:00:00Z'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  await vi.dynamicImportSettled()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('the app open on an account', () => {
  const account = (userId: string | null) => ({
    ready: true, paidResolved: true, membershipReady: true, session: null, userId, email: null,
    isRegistered: userId !== null, paid: false, patron: false, displayName: 'Player', favoriteClub: null,
    favoriteClubPrompted: true, cloudEnabled: false, wakeAuth: () => {}, refreshProfile: async () => false,
  }) as unknown as AuthValue

  async function openApp() {
    const [{ default: App }, { AuthCtx }] = await Promise.all([import('../src/App'), import('../src/authContext')])
    const page = (userId: string | null) => <AuthCtx.Provider value={account(userId)}><App /></AuthCtx.Provider>
    const { rerender } = render(page(USER))
    await wait(MINUTE)
    return { show: (userId: string | null) => rerender(page(userId)) }
  }

  it('sends a result whose four sends failed again after five minutes, without a new start', async () => {
    failures = [offline, offline, offline, offline]
    await openApp()
    expect((await finish()).ok).toBe(false)
    expect(sent).toHaveLength(4)

    await wait(5 * MINUTE - SECOND)
    expect(sent).toHaveLength(4)
    await wait(SECOND)
    expect(sent).toHaveLength(5)
    expect(await waiting()).toEqual([])
    await wait(HOUR)
    expect(sent).toHaveLength(5)
  }, 60_000)

  it('sends it as soon as the connection is back, once', async () => {
    failures = [offline, offline, offline, offline]
    await openApp()
    await finish()
    await wait(20 * SECOND)
    connectionIsBack()
    connectionIsBack()
    await wait(SECOND)
    expect(sent).toHaveLength(5)
    expect(await waiting()).toEqual([])
    connectionIsBack()
    await wait(HOUR)
    expect(sent).toHaveLength(5)
  }, 60_000)

  it.each([['signs out', null], ['changes account', 'player-2']])('sends nothing more when the person %s', async (_, next) => {
    failures = [offline]
    const app = await openApp()
    await finish(result(), [])
    app.show(next)
    // The stored session is still the old one, so nothing but the canceled resend holds the result.
    connectionIsBack()
    await wait(HOUR)
    expect(sent).toHaveLength(1)
    expect(await waiting()).toEqual([ID])
  }, 60_000)
})

describe('the resend of the outbox', () => {
  let stop = () => {}
  const start = async () => { stop = (await import('../src/dailyOutboxRecovery')).startDailyOutboxRecovery(USER) }
  afterEach(() => { stop() })

  it('has no timer while the outbox is empty, before and after a result', async () => {
    await start()
    expect(vi.getTimerCount()).toBe(0)
    failures = [offline]
    await finish(result(), [])
    expect(vi.getTimerCount()).toBe(1)
    await wait(5 * MINUTE)
    expect(sent).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits one hour after replay-rate-limit, also when the connection comes back', async () => {
    await start()
    failures = [refusal('replay-rate-limit')]
    await finish(result(), [])
    connectionIsBack()
    await wait(HOUR - SECOND)
    expect(sent).toHaveLength(1)
    await wait(SECOND)
    expect(sent).toHaveLength(2)
  })

  it.each(['replay-mismatch', 'invalid-score', 'attempt-limit'])('never sends a result refused with %s again', async (error) => {
    await start()
    failures = [refusal(error)]
    await finish()
    connectionIsBack()
    await wait(2 * HOUR)
    expect(sent).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves the time of a failure that was not of the connection alone', async () => {
    await start()
    failures = [offline, refusal('daily-submit-failed')]
    await finish(result(), [])
    connectionIsBack()
    await wait(750)
    expect(sent).toHaveLength(2)
    connectionIsBack()
    await wait(5 * MINUTE - SECOND)
    expect(sent).toHaveLength(2)
    await wait(SECOND)
    expect(sent).toHaveLength(3)
  })

  it('sends at most three results in 30 s, also with a connection that comes and goes', async () => {
    for (let n = 0; n < 5; n++) await queue(result(n))
    await start()
    await wait(750)
    expect(sent).toHaveLength(3)
    for (let second = 0; second < 29; second++) {
      connectionIsBack()
      await wait(SECOND)
    }
    expect(sent).toHaveLength(3)
    await wait(SECOND)
    expect(sent).toHaveLength(5)
  })

  it('stops with a send under way', async () => {
    await start()
    let answer: (value: Answer) => void = () => {}
    failures = [offline, () => new Promise((resolve) => { answer = resolve })]
    await finish(result(), [])
    await wait(5 * MINUTE)
    expect(sent).toHaveLength(2)
    stop()
    answer(await offline())
    await wait(HOUR)
    expect(sent).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('the agenda each send of a result carries', () => {
  const etags = () => sent.map((body) => body.agendaEtag)

  it.each([
    { change: 'the day was published again', first: [agendaRow(ETAG)], then: [agendaRow(OTHER_ETAG)], etag: ETAG },
    { change: 'the next day opened', first: [agendaRow(ETAG)], then: [agendaRow(OTHER_ETAG, DAILY_NUMBER + 1)], etag: ETAG },
    { change: 'it was not known at first', first: [], then: [agendaRow(ETAG)], etag: undefined },
  ])('is the one of the first send when $change', async ({ first, then, etag }) => {
    await publish(first)
    failures = [offline, offline, offline]
    const flight = submitWithRetry(result(), [SECOND])
    await wait(0)
    await publish(then)
    await wait(SECOND)
    expect((await flight).ok).toBe(false)
    await wait(5 * MINUTE)
    expect((await recover()).ok).toBe(false)

    // The app closes and opens again, on the new agenda.
    vi.resetModules()
    await publish(then)
    await wait(5 * MINUTE)
    expect(await recover()).toMatchObject({ ok: true })
    expect(etags()).toEqual([etag, etag, etag, etag])
    expect(await waiting()).toEqual([])
  })

  it('is the one of the first send when the device cannot store the result', async () => {
    await publish([agendaRow(ETAG)])
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    failures = [offline]
    expect((await finish(result(), [])).ok).toBe(false)
    expect(await waiting()).toEqual([])
    await publish([agendaRow(OTHER_ETAG)])
    expect((await finish(result(), [])).ok).toBe(true)
    expect(etags()).toEqual([ETAG, ETAG])
  })

  it.each([
    { stored: 'by an older version of the app, without it', agendaEtag: undefined },
    { stored: 'with a damaged one', agendaEtag: 'damaged' },
  ])('is the published one for a result stored $stored, and stays from there on', async ({ agendaEtag }) => {
    await queue(result())
    localStorage.setItem(entryKey(), JSON.stringify({ ...entry(), agendaEtag }))
    await publish([agendaRow(ETAG)])
    failures = [offline]
    expect((await recover()).ok).toBe(false)
    expect(entry().agendaEtag).toBe(ETAG)

    vi.resetModules()
    await publish([agendaRow(OTHER_ETAG)])
    await wait(5 * MINUTE)
    expect(await recover()).toMatchObject({ ok: true })
    expect(etags()).toEqual([ETAG, ETAG])
    expect(await waiting()).toEqual([])
  })
})
