// @vitest-environment jsdom
import './dom-setup'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { getSupabase } from '../src/lib/supabase'
import {
  challengeDayIndex,
  challengeDayFromNumber,
  challengeNumber,
  DAILY_DUEL_CUTOVER_DAY_INDEX,
  dailyChallengeFor,
  dailyEncyclopediaForChallenge,
  dailyExtraChallengeFor,
  extraChallengeDayIndex,
  extraChallengeUnlockMs,
} from '../src/engine/daily'
import { dailyDuelDayIndexForDate } from '../src/data/dailyDuels'
import { noteCoarseServerTime, resetServerClock } from '../src/serverClock'
import { FORMATIONS } from '../src/engine/formations'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { CLIENT_BUILD_ID } from '../src/clientBuild'
import { checkDailyClientCurrent } from '../src/dailyClientGate'
import { engineVersionStartsAtMs, resetEngineScheduleForTests } from '../src/engineSchedule'
import { noteServerEngine, resetEngineSkew, serverEngineIdentity } from '../src/engineSkew'
import {
  appendDailyTracePick,
  appendDailyTraceSwap,
  compareDailyChallengeScores,
  createDailyChallengeTrace,
  createDailySubmissionId,
  dailyChallengeIdentity,
  fetchDailyAttemptsUsed,
  fetchDailyDuelResult,
  nextPendingDailyRecoveryDelay,
  markDailyTraceDuelChoicePending,
  pendingDailySubmissions,
  queuePendingDailySubmission,
  recoverPendingDailySubmission,
  setDailyTraceDuelSide,
  shouldReplaceDailyChallengeScore,
  submitDailyChallengeScore,
  submitDailyChallengeScoreWithRetry,
  type DailyChallengeScoreFields,
  type DailyChallengeScoreRow,
  type DailyChallengeTrace,
} from '../src/dailyLeaderboard'
import { dailyAttemptsToday, reconcileDailyAttempts, recordDailyPlay } from '../src/persistence'
import { setActiveStorageUser } from '../src/storageScope'

const mockedGetSupabase = vi.mocked(getSupabase)

function formationAllowlist(path: string, constant: string): Set<string> {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const match = source.match(new RegExp(`const ${constant} = new Set\\(\\[([^\\]]+)\\]\\)`))
  expect(match, `${constant} declaration`).not.toBeNull()
  return new Set(Array.from(match![1].matchAll(/'([^']+)'/g), (entry) => entry[1]))
}

const score = (over: Partial<DailyChallengeScoreFields> = {}): DailyChallengeScoreFields => ({
  points: 9,
  wins: 3,
  draws: 0,
  losses: 1,
  goalDifference: 4,
  finalPosition: null,
  wonTitle: false,
  isPerfect: false,
  ...over,
})

const row = (over: Partial<DailyChallengeScoreRow> = {}): DailyChallengeScoreRow => ({
  challenge_date: '2026-07-01',
  challenge_key: '2026-07-01:wc',
  pool: 'wc',
  daily_number: 16,
  league: 'wc2026',
  mode: 'worldcup',
  user_id: 'user-1',
  display_name: 'Craque',
  points: 9,
  wins: 3,
  draws: 0,
  losses: 1,
  goal_difference: 4,
  final_position: null,
  won_title: false,
  is_perfect: false,
  is_member: false,
  created_at: '2026-07-01T12:00:00.000Z',
  ...over,
})

const submission = (over: Partial<Parameters<typeof submitDailyChallengeScore>[0]> = {}) => ({
  ...dailyChallengeIdentity({ dayIndex: 20_000, pool: 'wc', dailyNumber: 16, league: 'wc2026', mode: 'worldcup' }),
  submissionId: '00000000-0000-4000-8000-000000000001',
  userId: 'user-1',
  displayName: 'Craque',
  isMember: true,
  trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 }),
  ...score({ points: 10, wins: 3, draws: 1 }),
  ...over,
})

function singleBuilder(data: DailyChallengeScoreRow | null, error: { message: string } | null = null) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    or: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => ({ data, error })),
  }
  return builder
}

// What the code under test passes to supabase.functions.invoke.
type InvokeOptions = { body: Record<string, unknown> }
type Invoke = (name: string, options: InvokeOptions) => Promise<{ data: unknown; error: unknown }>

function authenticatedClient(invoke: ReturnType<typeof vi.fn>, from?: ReturnType<typeof vi.fn>, userId = 'user-1') {
  return {
    auth: { getSession: vi.fn(async () => ({ data: { session: { user: { id: userId } } }, error: null })) },
    functions: { invoke },
    ...(from ? { from } : {}),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  setActiveStorageUser(null)
  resetEngineSkew()
  resetEngineScheduleForTests()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  setActiveStorageUser(null)
})

describe('daily leaderboard scoring', () => {
  it('prefers points first, then goal difference and campaign result tie-breakers', () => {
    expect(shouldReplaceDailyChallengeScore(score({ points: 10 }), score({ points: 9, goalDifference: 20 }))).toBe(true)
    expect(shouldReplaceDailyChallengeScore(score({ points: 8, goalDifference: 20 }), score({ points: 9 }))).toBe(false)
    expect(compareDailyChallengeScores(score({ goalDifference: 5 }), score({ goalDifference: 4 }))).toBeGreaterThan(0)
    expect(compareDailyChallengeScores(score({ wonTitle: true }), score({ wonTitle: false }))).toBeGreaterThan(0)
    expect(compareDailyChallengeScores(score({ finalPosition: 1 }), score({ finalPosition: 3 }))).toBeGreaterThan(0)
  })

  it('marks encyclopedia daily traces without changing classic traces', () => {
    expect(createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1, encyclopedia: true }))
      .toMatchObject({ e: 1 })

    expect(createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1, encyclopedia: false }))
      .not.toHaveProperty('e')

    expect(createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 }))
      .not.toHaveProperty('e')

    expect(dailyEncyclopediaForChallenge(dailyChallengeFor('wc', challengeDayFromNumber(25)), true)).toBe(true)
    expect(dailyEncyclopediaForChallenge(dailyChallengeFor('wc', challengeDayFromNumber(24)), true)).toBe(false)
  })

  it('records a compact Daily Duel side independently of draft picks', () => {
    const trace = createDailyChallengeTrace({
      formationId: '4-3-3',
      style: 'balanced',
      attempt: 1,
      duelSide: 'B',
    })
    expect(trace).toMatchObject({ u: 'B', d: [] })
    expect(setDailyTraceDuelSide(trace, 'A')).toMatchObject({ u: 'A', d: [] })
    expect(createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced' })).not.toHaveProperty('u')
  })

  it('turns the opening indexed duel offer into side A/B and clears the pending marker', () => {
    const trace = createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced' })
    expect(markDailyTraceDuelChoicePending(trace)).toBe(trace)
    expect(trace.q).toBe(1)

    const chosen = appendDailyTracePick(trace, 1, 0)
    expect(chosen).toMatchObject({ u: 'B', d: [['p', 1, 0]] })
    expect(chosen).not.toHaveProperty('q')
  })

  it('derives the one global post-cutover key from the day, not the selected legacy pool', () => {
    const dailyNumber = challengeNumber(DAILY_DUEL_CUTOVER_DAY_INDEX)
    const fromBrazilTab = dailyChallengeIdentity({
      dayIndex: DAILY_DUEL_CUTOVER_DAY_INDEX,
      pool: 'br',
      dailyNumber,
      league: 'wc2026',
      mode: 'worldcup',
    })
    const fromWorldCupTab = dailyChallengeIdentity({
      dayIndex: DAILY_DUEL_CUTOVER_DAY_INDEX,
      pool: 'wc',
      dailyNumber,
      league: 'wc2026',
      mode: 'worldcup',
    })

    expect(fromBrazilTab).toEqual(fromWorldCupTab)
    expect(fromBrazilTab).toMatchObject({
      challengeDate: '2026-07-17',
      challengeKey: '2026-07-17:wc',
      pool: 'wc',
    })
  })

  it('appends :x and preserves the extra slot marker in the canonical identity', () => {
    const dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX + 1
    const identity = dailyChallengeIdentity({
      dayIndex,
      pool: 'br',
      dailyNumber: challengeNumber(dayIndex),
      league: 'wc2026',
      mode: 'worldcup',
      slot: 'extra',
    })

    expect(identity).toMatchObject({
      challengeDate: '2026-07-18',
      challengeKey: '2026-07-18:wc:x',
      pool: 'wc',
      slot: 'extra',
    })
  })
})

describe('daily duel result', () => {
  const duelRows = [
    {
      side: 'A', players: 12, total_wins: 48, avg_points: 11.5, win_share: 0.6,
      top_display_name: 'Craque', top_points: 18, top_side: 'A',
    },
    {
      side: 'B', players: 9, total_wins: 32, avg_points: 9, win_share: 0.4,
      top_display_name: 'Craque', top_points: 18, top_side: 'A',
    },
  ] as const

  it('reads the public two-side aggregation through the RPC', async () => {
    const rpc = vi.fn(async () => ({ data: duelRows, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchDailyDuelResult(20_651)).resolves.toEqual({ ok: true, rows: duelRows })
    expect(rpc).toHaveBeenCalledWith('daily_duel_result', { p_day_index: 20_651 })
  })

  it('rejects an invalid day locally and reports RPC errors', async () => {
    await expect(fetchDailyDuelResult(-1)).resolves.toEqual({ ok: false, rows: [], error: 'invalid-day-index' })
    expect(mockedGetSupabase).not.toHaveBeenCalled()

    const rpc = vi.fn(async () => ({ data: null, error: { message: 'rpc unavailable' } }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)
    await expect(fetchDailyDuelResult(20_650)).resolves.toEqual({ ok: false, rows: [], error: 'rpc unavailable' })
  })

  it('serves a second call within the TTL without invoking the RPC again', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 6, 20, 12, 0, 0))
    const dayIndex = challengeDayIndex(Date.now())
    const rpc = vi.fn(async () => ({ data: duelRows, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchDailyDuelResult(dayIndex)).resolves.toEqual({ ok: true, rows: duelRows })
    await expect(fetchDailyDuelResult(dayIndex)).resolves.toEqual({ ok: true, rows: duelRows })

    expect(rpc).toHaveBeenCalledTimes(1)
    expect(mockedGetSupabase).toHaveBeenCalledTimes(1)
  })

  it('keeps v2 main and extra cache entries separate and sends p_slot only for extra', async () => {
    const dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX + 150
    // The cache write prunes stored days older than yesterday by the clock, so pin the clock to this
    // day (both slots open): on the real date the main entry would be pruned once the day is past.
    vi.useFakeTimers()
    vi.setSystemTime(extraChallengeUnlockMs(dayIndex))
    expect([challengeDayIndex(Date.now()), extraChallengeDayIndex(Date.now())]).toEqual([dayIndex, dayIndex])
    const extraRows = duelRows.map((entry) => ({ ...entry, players: entry.players + 10 }))
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: duelRows, error: null })
      .mockResolvedValueOnce({ data: extraRows, error: null })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchDailyDuelResult(dayIndex)).resolves.toEqual({ ok: true, rows: duelRows })
    await expect(fetchDailyDuelResult(dayIndex, 'extra')).resolves.toEqual({ ok: true, rows: extraRows })
    await fetchDailyDuelResult(dayIndex)
    await fetchDailyDuelResult(dayIndex, 'extra')

    expect(rpc).toHaveBeenNthCalledWith(1, 'daily_duel_result', { p_day_index: dayIndex })
    expect(rpc).toHaveBeenNthCalledWith(2, 'daily_duel_result', { p_day_index: dayIndex, p_slot: 'extra' })
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(JSON.parse(localStorage.getItem(`38-0:duel-result:v2:${dayIndex}:main`) ?? '{}')).toMatchObject({
      v: 2, dayIndex, slot: 'main',
    })
    expect(JSON.parse(localStorage.getItem(`38-0:duel-result:v2:${dayIndex}:extra`) ?? '{}')).toMatchObject({
      v: 2, dayIndex, slot: 'extra',
    })
  })

  it('refetches after a successful score submission invalidates the cached result', async () => {
    const dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX + 101
    const updatedRows = duelRows.map((entry) => (
      entry.side === 'A' ? { ...entry, players: entry.players + 1 } : entry
    ))
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: duelRows, error: null })
      .mockResolvedValueOnce({ data: updatedRows, error: null })
    const invoke = vi.fn(async () => ({ data: { ok: true, row: row({ duel_side: 'A' }) }, error: null }))
    mockedGetSupabase.mockResolvedValue({ ...authenticatedClient(invoke), rpc } as never)
    const input = submission({
      ...dailyChallengeIdentity({
        dayIndex,
        pool: 'wc',
        dailyNumber: challengeNumber(dayIndex),
        league: 'wc2026',
        mode: 'worldcup',
      }),
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', duelSide: 'A' }),
    })

    await expect(fetchDailyDuelResult(dayIndex)).resolves.toEqual({ ok: true, rows: duelRows })
    await expect(submitDailyChallengeScoreWithRetry(input, [])).resolves.toMatchObject({ ok: true })
    await expect(fetchDailyDuelResult(dayIndex)).resolves.toEqual({ ok: true, rows: updatedRows })

    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['corrupted', '{not-json'],
    ['wrong-version', JSON.stringify({
      v: 1,
      dayIndex: challengeDayIndex(Date.UTC(2026, 6, 22, 12, 0, 0)),
      slot: 'main',
      fetchedAt: Date.UTC(2026, 6, 22, 12, 0, 0),
      rows: duelRows,
    })],
  ])('falls through to a fresh fetch for a %s localStorage entry', async (kind, stored) => {
    vi.useFakeTimers()
    const day = kind === 'corrupted' ? 21 : 22
    vi.setSystemTime(Date.UTC(2026, 6, day, 12, 0, 0))
    const dayIndex = challengeDayIndex(Date.now())
    localStorage.setItem(`38-0:duel-result:v2:${dayIndex}:main`, stored)
    const rpc = vi.fn(async () => ({ data: duelRows, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchDailyDuelResult(dayIndex)).resolves.toEqual({ ok: true, rows: duelRows })
    expect(rpc).toHaveBeenCalledOnce()
  })

  it('rejects a cache payload whose stored slot does not match its key', async () => {
    const dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX + 190
    localStorage.setItem(`38-0:duel-result:v2:${dayIndex}:extra`, JSON.stringify({
      v: 2,
      dayIndex,
      slot: 'main',
      fetchedAt: Date.now(),
      rows: duelRows,
    }))
    const rpc = vi.fn(async () => ({ data: duelRows, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchDailyDuelResult(dayIndex, 'extra')).resolves.toEqual({ ok: true, rows: duelRows })
    expect(rpc).toHaveBeenCalledWith('daily_duel_result', { p_day_index: dayIndex, p_slot: 'extra' })
  })

  it('does not cache RPC errors', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 6, 23, 12, 0, 0))
    const dayIndex = challengeDayIndex(Date.now())
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'rpc unavailable' } })
      .mockResolvedValueOnce({ data: duelRows, error: null })
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchDailyDuelResult(dayIndex)).resolves.toEqual({ ok: false, rows: [], error: 'rpc unavailable' })
    await expect(fetchDailyDuelResult(dayIndex)).resolves.toEqual({ ok: true, rows: duelRows })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('refetches today\'s result after its 120-second TTL expires', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.UTC(2026, 6, 24, 12, 0, 0))
    const dayIndex = challengeDayIndex(Date.now())
    const rpc = vi.fn(async () => ({ data: duelRows, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await fetchDailyDuelResult(dayIndex)
    vi.advanceTimersByTime(120_000)
    await fetchDailyDuelResult(dayIndex)

    expect(rpc).toHaveBeenCalledTimes(2)
  })
})

describe('daily attempt reconciliation safety', () => {
  const dailyNumber = 16
  const dayIndex = challengeDayIndex(Date.UTC(2026, 6, 1, 12, 0, 0))
  const identity = dailyChallengeIdentity({
    dayIndex,
    pool: 'wc',
    dailyNumber,
    league: 'wc2026',
    mode: 'worldcup',
  })

  it('restores an idle local attempt when the fetched server quota is lower, including zero', async () => {
    setActiveStorageUser('user-1')
    recordDailyPlay('wc', dayIndex, 'user-1')
    const rpc = vi.fn(async () => ({ data: 0, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc } as never)

    await expect(fetchDailyAttemptsUsed(identity.challengeKey)).resolves.toBe(0)

    expect(dailyAttemptsToday('wc', dayIndex, 'user-1')).toBe(0)
  })

  it('does not reconcile down while the same challenge has a pending submission', () => {
    const input = submission({ ...identity, dailyNumber })
    recordDailyPlay('wc', dayIndex, 'user-1')
    recordDailyPlay('wc', dayIndex, 'user-1')
    expect(queuePendingDailySubmission(input)).toBe(true)

    reconcileDailyAttempts('wc', dayIndex, 1, 'user-1')

    expect(dailyAttemptsToday('wc', dayIndex, 'user-1')).toBe(2)
  })

  it('keeps the existing raise-up behavior unchanged', () => {
    recordDailyPlay('wc', dayIndex, 'user-1')

    reconcileDailyAttempts('wc', dayIndex, 2, 'user-1')

    expect(dailyAttemptsToday('wc', dayIndex, 'user-1')).toBe(2)
  })

  it('restores the attempt immediately after replay-mismatch settlement', async () => {
    const input = submission({ ...identity, dailyNumber })
    recordDailyPlay('wc', dayIndex, 'user-1')
    const invoke = vi.fn(async () => ({ data: { ok: false, error: 'replay-mismatch' }, error: null }))
    const rpc = vi.fn(async () => ({ data: 0, error: null }))
    mockedGetSupabase.mockResolvedValue({ ...authenticatedClient(invoke), rpc } as never)

    await expect(submitDailyChallengeScoreWithRetry(input, [])).resolves.toEqual({
      ok: false,
      error: 'replay-mismatch',
    })

    expect(rpc).toHaveBeenCalledWith('daily_challenge_attempts_used', { p_challenge_key: identity.challengeKey })
    expect(pendingDailySubmissions('user-1')).toEqual([])
    expect(dailyAttemptsToday('wc', dayIndex, 'user-1')).toBe(0)
  })
})

describe('daily leaderboard submission', () => {
  it('keeps both Daily formation validators aligned with every canonical formation', () => {
    const canonical = new Set(FORMATIONS.map((formation) => formation.id))
    const client = formationAllowlist('../src/dailyLeaderboard.ts', 'PENDING_FORMATIONS')
    const server = formationAllowlist('../supabase/functions/daily-challenge-submit/index.ts', 'VALID_FORMATIONS')

    expect(client).toEqual(canonical)
    expect(server).toEqual(canonical)
  })

  it('uses and accepts 5-4-1 for the 2026-08-10 Daily Challenge', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-08-10')
    const challenge = dailyChallengeFor('wc', dayIndex)
    expect(challenge.formationId).toBe('5-4-1')

    const input = submission({
      ...dailyChallengeIdentity({
        dayIndex,
        pool: challenge.group,
        dailyNumber: challenge.number,
        league: challenge.league,
        mode: challenge.mode,
      }),
      trace: createDailyChallengeTrace({
        formationId: challenge.formationId,
        style: challenge.style,
        duelSide: 'A',
      }),
    })

    expect(queuePendingDailySubmission(input)).toBe(true)
    expect(pendingDailySubmissions(input.userId)[0]?.trace?.f).toBe('5-4-1')
    expect(formationAllowlist('../supabase/functions/daily-challenge-submit/index.ts', 'VALID_FORMATIONS'))
      .toContain('5-4-1')
  })

  it('keeps a completion whose trace has moves of a signed player in the outbox, with the shape the server takes', () => {
    // The outbox re-reads every entry with validPendingTrace and silently drops what it refuses:
    // a "drag to swap" op it did not know would lose the score of every run that moved a player.
    const dayIndex = dailyDuelDayIndexForDate('2026-08-10')
    const challenge = dailyChallengeFor('wc', dayIndex)
    const identity = dailyChallengeIdentity({
      dayIndex, pool: challenge.group, dailyNumber: challenge.number, league: challenge.league, mode: challenge.mode,
    })
    let trace = createDailyChallengeTrace({ formationId: challenge.formationId, style: challenge.style, duelSide: 'A' })
    trace = appendDailyTracePick(trace, 0, 2)
    trace = appendDailyTraceSwap(trace, 2, 3)
    trace = appendDailyTraceSwap(trace, 3, 10)
    trace = appendDailyTraceSwap(trace, 0, 10, 'worldCup')
    const input = submission({ ...identity, trace })

    expect(queuePendingDailySubmission(input)).toBe(true)
    expect(pendingDailySubmissions(input.userId)).toHaveLength(1)
    expect(pendingDailySubmissions(input.userId)[0].trace).toEqual(trace)
    expect(trace.d).toEqual([['p', 0, 2], ['s', 2, 3], ['s', 3, 10]])
    expect(trace.w).toEqual([['s', 0, 10]])

    // A move names two of the eleven slots (0..10), as in validTraceOps of daily-challenge-submit.
    for (const move of [['s', 0, 11], ['s', 11, 0], ['s', -1, 0], ['s', 0, 1.5], ['s', 0], ['s', 0, 1, 2], ['s', '0', 1]]) {
      const malformed = { ...trace, d: [['p', 0, 2], move] } as unknown as DailyChallengeTrace
      expect(queuePendingDailySubmission(submission({ ...identity, submissionId: createDailySubmissionId(), trace: malformed }))).toBe(false)
    }
  })

  it('creates a fresh completion id for each independently completed attempt', () => {
    expect(createDailySubmissionId()).not.toBe(createDailySubmissionId())
  })

  it('creates an RFC UUID v4 when randomUUID is unavailable', () => {
    const originalCrypto = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto) })
    expect(createDailySubmissionId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('submits a lower completed second run so the server can count its attempt and keep the best row', async () => {
    const invoke = vi.fn(async () => ({
      data: { ok: true, row: row({ points: 12, wins: 4, goal_difference: 8, verified: true }) },
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    const identity = dailyChallengeIdentity({ dayIndex: 20_000, pool: 'wc', dailyNumber: 16, league: 'wc2026', mode: 'worldcup' })
    const replayTrace = createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 2 })
    const result = await submitDailyChallengeScore({
      ...identity,
      submissionId: 'second-completion',
      userId: 'user-1',
      displayName: 'Craque',
      isMember: false,
      trace: replayTrace,
      ...score({ points: 9, wins: 3, goalDifference: 4 }),
    })

    expect(result).toMatchObject({ ok: true, row: expect.objectContaining({ points: 12 }) })
    expect(invoke).toHaveBeenCalledWith('daily-challenge-submit', { body: expect.objectContaining({
      submissionId: 'second-completion', points: 9, trace: replayTrace,
    }) })
  })

  it('derives the public duelSide submission field from the compact trace', async () => {
    const invoke = vi.fn(async () => ({ data: { ok: true, row: row({ duel_side: 'B' }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const duelIdentity = dailyChallengeIdentity({
      dayIndex: DAILY_DUEL_CUTOVER_DAY_INDEX,
      pool: 'wc',
      dailyNumber: challengeNumber(DAILY_DUEL_CUTOVER_DAY_INDEX),
      league: 'wc2026',
      mode: 'worldcup',
    })
    const input = submission({
      ...duelIdentity,
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', duelSide: 'B' }),
    })

    await expect(submitDailyChallengeScore(input)).resolves.toMatchObject({ ok: true })
    expect(invoke).toHaveBeenCalledWith('daily-challenge-submit', {
      body: expect.objectContaining({ duelSide: 'B', trace: expect.objectContaining({ u: 'B' }) }),
    })
    expect(queuePendingDailySubmission(input)).toBe(true)
    expect(pendingDailySubmissions(input.userId)[0]).toMatchObject({ duelSide: 'B', trace: { u: 'B' } })
  })

  it('submits the extra identity and slot without changing the main payload default', async () => {
    const invoke = vi.fn(async () => ({ data: { ok: true, row: row({ challenge_key: '2026-07-18:wc:x', duel_side: 'A' }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX + 1
    const input = submission({
      ...dailyChallengeIdentity({
        dayIndex,
        pool: 'wc',
        dailyNumber: challengeNumber(dayIndex),
        league: 'wc2026',
        mode: 'worldcup',
        slot: 'extra',
      }),
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', duelSide: 'A' }),
    })

    await expect(submitDailyChallengeScore(input)).resolves.toMatchObject({ ok: true })
    expect(invoke).toHaveBeenCalledWith('daily-challenge-submit', {
      body: expect.objectContaining({
        challengeKey: '2026-07-18:wc:x',
        duelSide: 'A',
      }),
    })
    expect(queuePendingDailySubmission(input)).toBe(true)
    expect(pendingDailySubmissions(input.userId)[0]).toMatchObject({
      challengeKey: '2026-07-18:wc:x',
      slot: 'extra',
    })
  })

  it('refuses contradictory public and traced duel choices before invoking the server', async () => {
    const invoke = vi.fn()
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const duelIdentity = dailyChallengeIdentity({
      dayIndex: DAILY_DUEL_CUTOVER_DAY_INDEX,
      pool: 'wc',
      dailyNumber: challengeNumber(DAILY_DUEL_CUTOVER_DAY_INDEX),
      league: 'wc2026',
      mode: 'worldcup',
    })
    const input = submission({
      ...duelIdentity,
      duelSide: 'A',
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', duelSide: 'B' }),
    })

    await expect(submitDailyChallengeScore(input)).resolves.toEqual({ ok: false, error: 'invalid-duel-side' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('does not queue or submit a post-cutover completion before the opening choice is recorded', async () => {
    const invoke = vi.fn()
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const duelIdentity = dailyChallengeIdentity({
      dayIndex: DAILY_DUEL_CUTOVER_DAY_INDEX,
      pool: 'wc',
      dailyNumber: challengeNumber(DAILY_DUEL_CUTOVER_DAY_INDEX),
      league: 'wc2026',
      mode: 'worldcup',
    })
    const input = submission({
      ...duelIdentity,
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced' }),
    })

    expect(queuePendingDailySubmission(input)).toBe(false)
    await expect(submitDailyChallengeScore(input)).resolves.toEqual({ ok: false, error: 'missing-duel-side' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('keeps the canonical brasileirao2026 fallback in the durable outbox', () => {
    const dayIndex = DAILY_DUEL_CUTOVER_DAY_INDEX + 8
    const identity = dailyChallengeIdentity({
      dayIndex,
      pool: 'br',
      dailyNumber: challengeNumber(dayIndex),
      league: 'brasileirao2026',
      mode: 'roundRobin',
    })
    const input = submission({
      ...identity,
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', duelSide: 'A' }),
    })

    expect(queuePendingDailySubmission(input)).toBe(true)
    expect(pendingDailySubmissions(input.userId)).toHaveLength(1)
  })

  it('accepts only the Euro league/mode pair for the Euro Daily pool', () => {
    const dayIndex = dailyDuelDayIndexForDate('2026-07-30')
    const identity = dailyChallengeIdentity({
      dayIndex,
      pool: 'euro',
      dailyNumber: challengeNumber(dayIndex),
      league: 'euro',
      mode: 'euro',
    })
    const input = submission({
      ...identity,
      isMember: false,
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', duelSide: 'A' }),
    })

    expect(queuePendingDailySubmission(input)).toBe(true)
    expect(pendingDailySubmissions(input.userId)).toHaveLength(1)
    expect(queuePendingDailySubmission({
      ...input,
      submissionId: '00000000-0000-4000-8000-000000000002',
      mode: 'worldcup',
    })).toBe(false)
  })

  it('resubmits a legacy unverified best score so replay evidence can repair it', async () => {
    const current = singleBuilder(row({ points: 12, wins: 4, goal_difference: 8, verified: null }))
    const from = vi.fn(() => current)
    const invoke = vi.fn(async () => ({
      data: { ok: true, row: row({ points: 12, wins: 4, goal_difference: 8, verified: true }) },
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke, from) as never)

    const identity = dailyChallengeIdentity({ dayIndex: 20_000, pool: 'wc', dailyNumber: 16, league: 'wc2026', mode: 'worldcup' })
    const replayTrace = createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 })
    const result = await submitDailyChallengeScore({
      ...identity,
      submissionId: 'legacy-repair',
      userId: 'user-1',
      displayName: 'Craque',
      isMember: false,
      trace: replayTrace,
      ...score({ points: 12, wins: 4, losses: 0, goalDifference: 8 }),
    })

    expect(result.ok).toBe(true)
    expect(result.skipped).not.toBe(true)
    expect(invoke).toHaveBeenCalledWith('daily-challenge-submit', {
      body: expect.objectContaining({ points: 12, trace: replayTrace }),
    })
  })

  it('submits a better attempt through the server-authoritative Edge Function', async () => {
    const current = singleBuilder(row({ points: 7, wins: 2, goal_difference: 1 }))
    const from = vi.fn(() => current)
    const invoke = vi.fn(async () => ({
      data: {
        ok: true,
        row: row({ points: 10, wins: 3, goal_difference: 5, won_title: true, is_member: true }),
        engineVersion: ENGINE_VERSION,
        engineFingerprint: ENGINE_FINGERPRINT,
        clientBuildId: CLIENT_BUILD_ID,
      },
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke, from) as never)

    const identity = dailyChallengeIdentity({ dayIndex: 20_000, pool: 'wc', dailyNumber: 16, league: 'wc2026', mode: 'worldcup' })
    const replayTrace = createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 })
    const result = await submitDailyChallengeScore({
      ...identity,
      submissionId: 'better-completion',
      userId: 'user-1',
      displayName: 'Craque',
      isMember: true,
      trace: replayTrace,
      ...score({ points: 10, wins: 3, goalDifference: 5, wonTitle: true }),
    })

    expect(result.ok).toBe(true)
    expect(invoke).toHaveBeenCalledWith('daily-challenge-submit', { body: expect.objectContaining({
      challengeDate: identity.challengeDate,
      pool: identity.pool,
      dailyNumber: identity.dailyNumber,
      points: 10,
      goalDifference: 5,
      trace: replayTrace,
      engineVersion: expect.any(Number),
      engineFingerprint: ENGINE_FINGERPRINT,
      clientBuildId: CLIENT_BUILD_ID,
    }) })
    expect(serverEngineIdentity()).toEqual({
      version: ENGINE_VERSION,
      fingerprint: ENGINE_FINGERPRINT,
      clientBuildId: CLIENT_BUILD_ID,
      acceptedClientBuildIds: null,
    })
  })

  it('refuses to submit a score without replay evidence', async () => {
    const current = singleBuilder(null)
    const invoke = vi.fn()
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke, vi.fn(() => current)) as never)
    const identity = dailyChallengeIdentity({ dayIndex: 20_000, pool: 'wc', dailyNumber: 16, league: 'wc2026', mode: 'worldcup' })
    const result = await submitDailyChallengeScore({
      ...identity,
      submissionId: 'missing-trace',
      userId: 'user-1',
      displayName: 'Craque',
      isMember: false,
      ...score(),
    })
    expect(result).toEqual({ ok: false, error: 'missing-replay-trace' })
    expect(invoke).not.toHaveBeenCalled()
  })

  it('reuses one completion id across bounded transient retries', async () => {
    const invoke = vi.fn()
      .mockResolvedValueOnce({ data: null, error: new Error('network unavailable') })
      .mockResolvedValueOnce({ data: { ok: true, row: row({ points: 10 }) }, error: null })
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const identity = dailyChallengeIdentity({ dayIndex: 20_000, pool: 'wc', dailyNumber: 16, league: 'wc2026', mode: 'worldcup' })
    const result = await submitDailyChallengeScoreWithRetry({
      ...identity,
      submissionId: '00000000-0000-4000-8000-000000000010',
      userId: 'user-1', displayName: 'Craque', isMember: false,
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 2 }),
      ...score({ points: 10, draws: 1 }),
    }, [0])

    expect(result.ok).toBe(true)
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(invoke.mock.calls.map((call) => call[1].body.submissionId)).toEqual([
      '00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000010',
    ])
  })

  // The real client of supabase-js over a fetch of the test, so the errors are the ones the app gets.
  function clientOver(fetch: () => Promise<Response>) {
    const { functions } = createClient('https://project.invalid', 'anon-key', {
      accessToken: async () => 'token',
      global: { fetch },
    })
    return authenticatedClient(vi.fn<Invoke>((name, options) => functions.invoke(name, options)))
  }
  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  })
  const offline = (): Promise<Response> => Promise.reject(new TypeError('Failed to fetch'))

  it('sends an offline completion again after 1, 3 and 10 s, and keeps it in the outbox when all fail', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(offline)
    mockedGetSupabase.mockResolvedValue(clientOver(fetch) as never)

    const sent = submitDailyChallengeScoreWithRetry(submission())
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(1)
    for (const [index, delay] of [1_000, 3_000, 10_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(fetch).toHaveBeenCalledTimes(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(fetch).toHaveBeenCalledTimes(index + 2)
    }

    expect(await sent).toEqual({ ok: false, error: 'Failed to send a request to the Edge Function' })
    expect(pendingDailySubmissions('user-1').map((item) => item.submissionId)).toEqual([submission().submissionId])
    expect(nextPendingDailyRecoveryDelay('user-1')).toBe(5 * 60_000)
  })

  it('takes an offline completion once when the connection is back during the retries', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn(offline)
      .mockImplementationOnce(offline)
      .mockImplementationOnce(offline)
      .mockImplementationOnce(async () => answer({ ok: true, row: row({ points: 10 }) }))
    const client = clientOver(fetch)
    mockedGetSupabase.mockResolvedValue(client as never)

    const sent = submitDailyChallengeScoreWithRetry(submission())
    await vi.advanceTimersByTimeAsync(60_000)

    expect(await sent).toMatchObject({ ok: true, row: { points: 10 } })
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(new Set(client.functions.invoke.mock.calls.map((call) => call[1].body.submissionId)))
      .toEqual(new Set([submission().submissionId]))
    expect(pendingDailySubmissions('user-1')).toEqual([])
    expect(await recoverPendingDailySubmission('user-1')).toEqual({ ok: true, skipped: true })
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['attempt-limit', 429],
    ['invalid-score', 422],
    ['replay-mismatch', 422],
    ['unauthorized', 401],
  ])('does not send a completion refused with %s again', async (error, status) => {
    vi.useFakeTimers()
    const fetch = vi.fn(async () => answer({ error }, status))
    mockedGetSupabase.mockResolvedValue(clientOver(fetch) as never)

    const sent = submitDailyChallengeScoreWithRetry(submission())
    await vi.advanceTimersByTimeAsync(60_000)

    expect(await sent).toEqual({ ok: false, error })
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('reads an explicit 429 quota code from FunctionsHttpError and does not retry it', async () => {
    const error = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
      context: new Response(JSON.stringify({ error: 'replay-rate-limit' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      }),
    })
    const invoke = vi.fn(async () => ({ data: null, error }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const identity = dailyChallengeIdentity({ dayIndex: 20_000, pool: 'wc', dailyNumber: 16, league: 'wc2026', mode: 'worldcup' })
    const result = await submitDailyChallengeScoreWithRetry({
      ...identity,
      submissionId: '00000000-0000-4000-8000-000000000011',
      userId: 'user-1', displayName: 'Craque', isMember: true,
      trace: createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 2 }),
      ...score({ points: 10, draws: 1 }),
    }, [0, 0, 0])

    expect(result).toEqual({ ok: false, error: 'replay-rate-limit' })
    expect(invoke).toHaveBeenCalledOnce()
  })

  it('retains unknown server failures but clears deterministic replay rejection', async () => {
    const input = submission()
    const invoke = vi.fn()
      .mockResolvedValueOnce({ data: null, error: new Error('database connection reset') })
      .mockResolvedValueOnce({ data: { ok: false, error: 'replay-mismatch' }, error: null })
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    expect((await submitDailyChallengeScoreWithRetry(input, [])).ok).toBe(false)
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)
    expect((await submitDailyChallengeScoreWithRetry(input, [])).error).toBe('replay-mismatch')
    expect(pendingDailySubmissions('user-1')).toEqual([])
  })

  // Both slots of 2 December 2026, played on that day by the clock of the device. `opens`: when the
  // slot turns to its next day.
  it.each([
    { slot: 'main', opens: '03:00:00.000Z' },
    { slot: 'extra', opens: '15:00:00.000Z' },
  ] as const)('drops a refused $slot run only once its day has left the window of the server', async ({ slot, opens }) => {
    vi.useFakeTimers()
    const dayIndex = dailyDuelDayIndexForDate('2026-12-02')
    const challenge = slot === 'extra' ? dailyExtraChallengeFor(dayIndex)! : dailyChallengeFor('br', dayIndex)
    const input = submission({
      ...dailyChallengeIdentity({
        dayIndex, pool: challenge.group, dailyNumber: challenge.number, league: challenge.league, mode: challenge.mode, slot,
      }),
      duelSide: 'A',
      trace: setDailyTraceDuelSide(createDailyChallengeTrace({ formationId: '4-3-3', style: 'balanced', attempt: 1 }), 'A'),
    })
    const invoke = vi.fn(async () => ({ data: { ok: false, error: 'invalid-challenge' }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const opensAt = (date: string) => Date.parse(`${date}T${opens}`)

    // A clock ahead of the server's, just after the turn it shows: the server is still on the day
    // before and refuses the run, which it takes minutes later.
    vi.setSystemTime(opensAt('2026-12-02') + 60_000)
    expect(await submitDailyChallengeScoreWithRetry(input, [])).toEqual({ ok: false, error: 'invalid-challenge' })
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)
    expect(nextPendingDailyRecoveryDelay('user-1')).toBe(5 * 60_000)

    // The clock was put right: the run is now of a day to come.
    vi.setSystemTime(opensAt('2026-12-02') - 60_000)
    await submitDailyChallengeScoreWithRetry(input, [])
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)

    // Another run, which ended after the turn and has been refused since: kept to the last moment of
    // the window, two days after its own, and dropped by the first refusal after it.
    localStorage.clear()
    vi.setSystemTime(opensAt('2026-12-03') + 60_000)
    await submitDailyChallengeScoreWithRetry(input, [])
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)

    vi.setSystemTime(opensAt('2026-12-05') - 1)
    await submitDailyChallengeScoreWithRetry(input, [])
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)

    vi.setSystemTime(opensAt('2026-12-05') - 1 + 5 * 60_000)
    invoke.mockClear()
    expect(await recoverPendingDailySubmission('user-1')).toEqual({ ok: false, error: 'invalid-challenge' })
    expect(invoke).toHaveBeenCalledOnce()
    expect(pendingDailySubmissions('user-1')).toEqual([])
    expect(nextPendingDailyRecoveryDelay('user-1')).toBeNull()
  })

  it.each([-35, 35])('settles a refused run by the day of the server with a clock %i min wrong', async (minutes) => {
    vi.useFakeTimers()
    const error = minutes * 60_000
    const input = submission()
    const invoke = vi.fn(async () => ({ data: { ok: false, error: 'invalid-challenge' }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const closes = challengeDayFromNumber(input.dailyNumber) * 86_400_000 + 3 * 3_600_000 + 3 * 86_400_000
    const refusedAt = async (serverMs: number) => {
      localStorage.clear()
      vi.setSystemTime(serverMs + error)
      noteCoarseServerTime(serverMs, serverMs + error, serverMs + error)
      await submitDailyChallengeScoreWithRetry(input, [])
      return pendingDailySubmissions('user-1').length
    }
    try {
      expect(await refusedAt(closes - 10 * 60_000)).toBe(1)
      expect(await refusedAt(closes + 10 * 60_000)).toBe(0)
    } finally {
      resetServerClock()
    }
  })

  it('keeps a run of a closed day when the server did not refuse it', async () => {
    vi.useFakeTimers()
    const input = submission()
    const invoke = vi.fn(async () => ({ data: null, error: new Error('network unavailable') }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    vi.setSystemTime(new Date('2026-07-10T12:00:00Z'))
    await submitDailyChallengeScoreWithRetry(input, [])
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)
  })

  it('keeps a bounded per-account outbox and removes only the acknowledged completion', async () => {
    const first = submission()
    const second = submission({ submissionId: '00000000-0000-4000-8000-000000000002' })
    expect(queuePendingDailySubmission(first)).toBe(true)
    expect(queuePendingDailySubmission(second)).toBe(true)

    const invoke = vi.fn(async () => ({ data: { ok: true, row: row({ points: 10 }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    await submitDailyChallengeScoreWithRetry(first, [])

    expect(pendingDailySubmissions('user-1').map((item) => item.submissionId)).toEqual([second.submissionId])
    expect(pendingDailySubmissions('user-2')).toEqual([])
    expect(invoke).toHaveBeenCalledWith('daily-challenge-submit', {
      body: expect.objectContaining({ submissionId: first.submissionId, expectedUserId: 'user-1' }),
    })
  })

  it('does not invoke under a swapped account and retains the original owner submission', async () => {
    const input = submission()
    const invoke = vi.fn()
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke, undefined, 'user-2') as never)

    const result = await submitDailyChallengeScoreWithRetry(input, [])

    expect(result).toEqual({ ok: false, error: 'auth-session-changed' })
    expect(invoke).not.toHaveBeenCalled()
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)
    expect(pendingDailySubmissions('user-2')).toEqual([])
  })

  it('still submits the completion when the outbox cannot be persisted', async () => {
    const input = submission()
    const invoke = vi.fn(async () => ({ data: { ok: true, row: row({ points: 10 }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const originalSetItem = localStorage.setItem.bind(localStorage)
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.includes('daily-submissions-pending')) throw new DOMException('quota', 'QuotaExceededError')
      originalSetItem(key, value)
    })

    // Fail-open: losing the durable retry safety net must not silently lose the result itself.
    expect((await submitDailyChallengeScoreWithRetry(input, [])).ok).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
    setItem.mockRestore()
  })

  it('accepts a server row committed as indeterminate (verified null) and clears the outbox', async () => {
    const input = submission()
    const invoke = vi.fn(async () => ({
      data: {
        ok: true,
        row: row({ points: 10, verified: null }),
        verified: false,
        verifyNote: 'indeterminate:replay-pool-unavailable',
      },
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    const result = await submitDailyChallengeScoreWithRetry(input, [])
    expect(result.ok).toBe(true)
    expect(result.row).toMatchObject({ points: 10 })
    expect(pendingDailySubmissions('user-1')).toEqual([])
  })

  it('retains the outbox entry across a transient auth failure mentioning an invalid token', async () => {
    const input = submission()
    const invoke = vi.fn(async () => ({ data: null, error: new Error('Invalid JWT') }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    expect((await submitDailyChallengeScoreWithRetry(input, [])).ok).toBe(false)
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)
  })

  it('retains an unsupported-engine-version rejection for a later deferred retry', async () => {
    const input = submission()
    const invoke = vi.fn(async () => ({ data: { ok: false, error: 'unsupported-engine-version' }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    expect((await submitDailyChallengeScoreWithRetry(input, []))).toEqual({
      ok: false,
      error: 'unsupported-engine-version',
    })
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)
  })

  it('recovers an entry recorded by an older engine build with its original engine version', async () => {
    const input = submission()
    expect(queuePendingDailySubmission(input)).toBe(true)
    const key = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .find((candidate) => candidate?.includes(input.submissionId))!
    const stored = JSON.parse(localStorage.getItem(key)!)
    stored.engineVersion = 1
    delete stored.engineFingerprint
    localStorage.setItem(key, JSON.stringify(stored))
    const invoke = vi.fn<Invoke>(async () => ({ data: { ok: true, row: row({ points: 10, verified: null }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    expect((await recoverPendingDailySubmission('user-1')).ok).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
    expect(invoke.mock.calls[0][1].body.engineVersion).toBe(1)
    expect(invoke.mock.calls[0][1].body).not.toHaveProperty('engineFingerprint')
    expect(pendingDailySubmissions('user-1')).toEqual([])
  })

  it('stores and recovers the exact engine fingerprint that recorded the queued trace', async () => {
    const input = submission()
    expect(queuePendingDailySubmission(input)).toBe(true)
    const key = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .find((candidate) => candidate?.includes(input.submissionId))!
    const stored = JSON.parse(localStorage.getItem(key)!)
    expect(stored.engineFingerprint).toBe(ENGINE_FINGERPRINT)

    const originalFingerprint = 'a'.repeat(64)
    stored.engineFingerprint = originalFingerprint
    localStorage.setItem(key, JSON.stringify(stored))
    const invoke = vi.fn<Invoke>(async () => ({ data: { ok: true, row: row({ points: 10, verified: null }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    expect((await recoverPendingDailySubmission('user-1')).ok).toBe(true)
    expect(invoke.mock.calls[0][1].body.engineFingerprint).toBe(originalFingerprint)
  })

  it('stays current after it sends a queued run of an older build that the server answers with that fingerprint', async () => {
    // The entry of supabase/functions/_shared/dailyCompatibleFingerprints.ts.
    const olderFingerprint = '6d244caeb8d2d35d807c21b825b45a20d2fc84f1a4e53536145ecce43dfc8abd'
    // daily-challenge-submit: a compatible older fingerprint comes back as sent, else the server's own.
    const invoke = vi.fn<Invoke>(async (_name, { body }) => ({
      data: {
        ok: true,
        row: row({ points: 10 }),
        clientBuildId: CLIENT_BUILD_ID,
        engineVersion: ENGINE_VERSION,
        engineFingerprint: body.engineFingerprint === olderFingerprint ? olderFingerprint : ENGINE_FINGERPRINT,
      },
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    // The queued run is the first answer of the session, then one that comes after the identity is known.
    for (const known of [null, ENGINE_FINGERPRINT]) {
      if (known) noteServerEngine(ENGINE_VERSION, known, CLIENT_BUILD_ID)
      expect(queuePendingDailySubmission(submission(), ENGINE_VERSION, olderFingerprint)).toBe(true)
      expect((await recoverPendingDailySubmission('user-1')).ok).toBe(true)
      expect(invoke.mock.lastCall?.[1].body.engineFingerprint).toBe(olderFingerprint)
      expect(serverEngineIdentity().fingerprint).toBe(known)
      expect(await checkDailyClientCurrent()).toEqual({ status: 'current' })
    }
  })

  it('records the server fingerprint that the answer to a queued run of an unlisted build brings', async () => {
    const unlistedFingerprint = 'a'.repeat(64)
    const serverFingerprint = 'b'.repeat(64)
    const invoke = vi.fn<Invoke>(async () => ({
      data: {
        ok: true,
        row: row({ points: 10, verified: null }),
        clientBuildId: CLIENT_BUILD_ID,
        engineVersion: ENGINE_VERSION,
        engineFingerprint: serverFingerprint,
      },
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, CLIENT_BUILD_ID)

    expect(queuePendingDailySubmission(submission(), ENGINE_VERSION, unlistedFingerprint)).toBe(true)
    expect((await recoverPendingDailySubmission('user-1')).ok).toBe(true)

    expect(serverEngineIdentity().fingerprint).toBe(serverFingerprint)
    expect(invoke).toHaveBeenCalledOnce()
    expect(invoke.mock.calls[0][1].body.engineFingerprint).toBe(unlistedFingerprint)
  })

  it('takes the engine schedule of an answer that repeats the fingerprint of an older queued run', async () => {
    const olderFingerprint = 'a'.repeat(64)
    const startsAt = '2027-01-15T03:00:00.000Z'
    const invoke = vi.fn<Invoke>(async () => ({
      data: {
        ok: true,
        row: row({ points: 10 }),
        clientBuildId: CLIENT_BUILD_ID,
        engineVersion: ENGINE_VERSION,
        engineFingerprint: olderFingerprint,
        engineSchedule: { version: ENGINE_VERSION, startsAt },
      },
      error: null,
    }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    expect(engineVersionStartsAtMs()).not.toBe(Date.parse(startsAt))

    expect(queuePendingDailySubmission(submission(), ENGINE_VERSION, olderFingerprint)).toBe(true)
    expect((await recoverPendingDailySubmission('user-1')).ok).toBe(true)

    expect(engineVersionStartsAtMs()).toBe(Date.parse(startsAt))
    expect(serverEngineIdentity().fingerprint).toBeNull()
  })

  it('drops malformed local outbox data without invoking the verifier', async () => {
    const input = submission()
    expect(queuePendingDailySubmission(input)).toBe(true)
    const key = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .find((candidate) => candidate?.includes(input.submissionId))!
    const stored = JSON.parse(localStorage.getItem(key)!)
    stored.submission.trace.unexpected = true
    localStorage.setItem(key, JSON.stringify(stored))
    const invoke = vi.fn()
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    expect(await recoverPendingDailySubmission('user-1')).toEqual({ ok: true, skipped: true })
    expect(invoke).not.toHaveBeenCalled()
    expect(pendingDailySubmissions('user-1')).toEqual([])
  })

  it('removes one invalid JSON entry without hiding a valid queued completion', async () => {
    const input = submission()
    expect(queuePendingDailySubmission(input)).toBe(true)
    const validKey = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .find((candidate) => candidate?.includes(input.submissionId))!
    const badKey = validKey.replace(input.submissionId, '00000000-0000-4000-8000-000000000099')
    localStorage.setItem(badKey, '{bad')
    const invoke = vi.fn(async () => ({ data: { ok: true, row: row({ points: 10 }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)

    expect((await recoverPendingDailySubmission('user-1')).ok).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
    expect(localStorage.getItem(badKey)).toBeNull()
    expect(pendingDailySubmissions('user-1')).toEqual([])
  })

  it('queues a run with the engine version it was played on and resends that version, not the one live now', async () => {
    // A run of the previous version that ends after the app switched to the next one: Season.tsx
    // passes the version stamped on the run's config. The first send is lost; the entry waits in
    // the queue and goes out later with the same version and its engine fingerprint.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T03:01:00Z'))
    expect(PREVIOUS_ENGINE_VERSION).not.toBe(ENGINE_VERSION)
    const input = submission()
    const lostInvoke = vi.fn<Invoke>(async () => ({ data: null, error: new Error('network unavailable') }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(lostInvoke) as never)
    expect((await submitDailyChallengeScoreWithRetry(input, [], PREVIOUS_ENGINE_VERSION)).ok).toBe(false)
    expect(lostInvoke.mock.calls[0][1].body.engineVersion).toBe(PREVIOUS_ENGINE_VERSION)

    const key = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .find((candidate) => candidate?.includes(input.submissionId))!
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({
      engineVersion: PREVIOUS_ENGINE_VERSION,
      engineFingerprint: ENGINE_FINGERPRINT,
    })

    vi.setSystemTime(new Date('2026-11-30T03:07:00Z'))
    const invoke = vi.fn<Invoke>(async () => ({ data: { ok: true, row: row({ points: 10 }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    expect((await recoverPendingDailySubmission('user-1')).ok).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
    expect(invoke.mock.calls[0][1].body).toMatchObject({
      submissionId: input.submissionId,
      engineVersion: PREVIOUS_ENGINE_VERSION,
      engineFingerprint: ENGINE_FINGERPRINT,
    })
    expect(pendingDailySubmissions('user-1')).toEqual([])
  })

  it('keeps the version of an entry that is queued twice (the first one wins)', () => {
    const input = submission()
    expect(queuePendingDailySubmission(input, PREVIOUS_ENGINE_VERSION)).toBe(true)
    expect(queuePendingDailySubmission(input, ENGINE_VERSION)).toBe(true)
    const key = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .find((candidate) => candidate?.includes(input.submissionId))!
    expect(JSON.parse(localStorage.getItem(key)!).engineVersion).toBe(PREVIOUS_ENGINE_VERSION)
  })

  it('recovers one response-loss submission with the same UUID and coalesces concurrent sends', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-10T12:00:00Z'))
    const input = submission()
    const lostInvoke = vi.fn(async () => ({ data: null, error: new Error('network unavailable') }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(lostInvoke) as never)
    expect((await submitDailyChallengeScoreWithRetry(input, [])).ok).toBe(false)
    expect(pendingDailySubmissions('user-1')).toHaveLength(1)
    expect(nextPendingDailyRecoveryDelay('user-1')).toBe(5 * 60_000)

    vi.setSystemTime(new Date('2026-07-10T12:06:00Z'))
    const invoke = vi.fn<Invoke>(async () => ({ data: { ok: true, row: row({ points: 10 }) }, error: null }))
    mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
    const [left, right] = await Promise.all([
      recoverPendingDailySubmission('user-1'),
      recoverPendingDailySubmission('user-1'),
    ])

    expect(left.ok).toBe(true)
    expect(right.ok).toBe(true)
    expect(invoke).toHaveBeenCalledOnce()
    expect(invoke.mock.calls[0][1].body.submissionId).toBe(input.submissionId)
    expect(pendingDailySubmissions('user-1')).toEqual([])
  })
})

describe('daily RPC bodies are read as unknown', () => {
  it('counts attempts only from a numeric body', async () => {
    for (const data of [null, undefined, '2', {}, [1], true]) {
      const rpc = vi.fn(async () => ({ data, error: null }))
      mockedGetSupabase.mockResolvedValue({ rpc } as never)
      await expect(fetchDailyAttemptsUsed('2026-07-01:wc'), String(data)).resolves.toBeNull()
    }
  })

  it('reads a missing duel body as no rows and any other malformed body as an invalid response', async () => {
    const empty = vi.fn(async () => ({ data: null, error: null }))
    mockedGetSupabase.mockResolvedValue({ rpc: empty } as never)
    await expect(fetchDailyDuelResult(20_640)).resolves.toEqual({ ok: true, rows: [] })

    for (const [offset, data] of [{}, 'oops', 42, [null], [{ side: 'C' }]].entries()) {
      const rpc = vi.fn(async () => ({ data, error: null }))
      mockedGetSupabase.mockResolvedValue({ rpc } as never)
      await expect(fetchDailyDuelResult(20_641 + offset), JSON.stringify(data)).resolves.toEqual({
        ok: false, rows: [], error: 'invalid-response',
      })
    }
  })

  it('reports a failed submit for a body that is not an object', async () => {
    for (const data of [null, undefined, 'ok', 42, true]) {
      const invoke = vi.fn(async () => ({ data, error: null }))
      mockedGetSupabase.mockResolvedValue(authenticatedClient(invoke) as never)
      await expect(submitDailyChallengeScore(submission()), String(data)).resolves.toEqual({
        ok: false, error: 'daily-submit-failed',
      })
    }
  })
})
