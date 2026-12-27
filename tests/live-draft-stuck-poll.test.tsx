// @vitest-environment jsdom
// The live draft with a room function that never answers a request (src/multiplayerLiveDraftClient.ts
// on the real src/multiplayerClient.ts, with a fake clock).
import './dom-setup'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { multiplayerRequest, type MultiplayerAction } from '../src/multiplayerClient'
import { LIVE_DRAFT_POLLING, useLiveDraft, type LiveDraftClientView } from '../src/multiplayerLiveDraftClient'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => ({ functions: { invoke: mocks.invoke } }),
}))

const STATE_TIMEOUT_MS = 5_000
const DEFAULT_TIMEOUT_MS = 12_000
// The fake clock runs a timer of 0 ms one millisecond later.
const AT_ONCE_MS = 1
const SEAT = { code: 'ROOM1', playerId: 'p1', playerToken: 't1', enabled: true }

interface Call {
  action: MultiplayerAction
  at: number
  answer: (data: unknown) => void
}

let calls: Call[] = []
let startedAt = 0
let consoleError: ReturnType<typeof vi.spyOn>

const callsOf = (action: MultiplayerAction) => calls.filter((call) => call.action === action)
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

function draftView(version: number, overrides: Partial<LiveDraftClientView> = {}): LiveDraftClientView {
  return {
    v: 1,
    rules: 3,
    version,
    serverNow: Date.now(),
    round: 4,
    rounds: 11,
    phase: 'choose',
    phaseEndsAt: Date.now() + 600_000,
    raceStartsAt: null,
    squad: null,
    roundPicks: [],
    contested: [],
    order: [],
    me: { playerId: 'p1', rank: 5, choice: null, list: [], pick: null, eligible: [1, 2, 3], slots: [], absent: false },
    done: false,
    ...overrides,
  }
}

const drafting = (version: number) => ({ ok: true, roomStatus: 'drafting', liveDraft: draftView(version) })

async function openDraft() {
  const hook = renderHook(() => useLiveDraft(SEAT))
  await advance(0)
  expect(callsOf('live_draft_state')).toHaveLength(1)
  return hook
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  calls = []
  startedAt = Date.now()
  mocks.invoke.mockReset()
  mocks.invoke.mockImplementation((_name: string, { body }: { body: { action: MultiplayerAction } }) => new Promise((resolve) => {
    calls.push({ action: body.action, at: Date.now() - startedAt, answer: (data) => resolve({ data, error: null }) })
  }))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('request limit of the room function', () => {
  // A Record, so a new action has to be listed here.
  const actions: Record<MultiplayerAction, true> = {
    list_public: true,
    list_my_rooms: true,
    get_room: true,
    create_room: true,
    enter_daily: true,
    enter_weekend: true,
    enter_quick: true,
    weekend_status: true,
    join_room: true,
    start_draft: true,
    draft_progress: true,
    confirm_draft: true,
    set_speed: true,
    start_live_round: true,
    mark_live_ready: true,
    list_chat: true,
    send_chat: true,
    report_chat_message: true,
    player_profile: true,
    admin_chat_ban: true,
    chat_moderation_role: true,
    admin_reset_name: true,
    leave_room: true,
    heartbeat: true,
    live_draft_state: true,
    live_draft_act: true,
  }

  it.each([
    ...(Object.keys(actions) as MultiplayerAction[]).map((action) => [action, DEFAULT_TIMEOUT_MS, undefined] as const),
    ['live_draft_state', STATE_TIMEOUT_MS, STATE_TIMEOUT_MS] as const,
  ])('gives up on %s after %i ms (limit given: %s)', async (action, limit, given) => {
    void multiplayerRequest(action, { code: 'ROOM1' }, given)
    await vi.advanceTimersByTimeAsync(limit - 1)
    expect(calls).toHaveLength(1)
    expect(consoleError).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(consoleError.mock.calls[0]?.[1]).toMatchObject({ message: 'request-timeout' })
  })
})

describe('live draft with a stuck poll', () => {
  it('asks again right after the timeout, so the board stops for about 5 s', async () => {
    const { result } = await openDraft()
    calls[0].answer(drafting(3))
    await advance(LIVE_DRAFT_POLLING.baseMs)
    const polls = callsOf('live_draft_state')
    expect(polls).toHaveLength(2) // this one never answers

    await advance(STATE_TIMEOUT_MS - 1)
    expect(callsOf('live_draft_state')).toHaveLength(2)
    await advance(1 + AT_ONCE_MS)
    expect(callsOf('live_draft_state')).toHaveLength(3)
    expect(callsOf('live_draft_state')[2].at - polls[1].at).toBe(STATE_TIMEOUT_MS + AT_ONCE_MS)

    calls[2].answer(drafting(4))
    await advance(0)
    expect(result.current.view?.version).toBe(4)
    expect(result.current.error).toBeNull()
  })

  it('goes back to the error interval when timeouts repeat, until a poll answers', async () => {
    await openDraft()
    await advance(55_000)
    const starts = callsOf('live_draft_state').map((call) => call.at)
    const gap = DEFAULT_TIMEOUT_MS + LIVE_DRAFT_POLLING.errorMs
    const second = STATE_TIMEOUT_MS + AT_ONCE_MS
    expect(starts).toEqual([0, second, second + gap, second + 2 * gap, second + 3 * gap])

    // An answer ends the series: the next timeout is asked again at once.
    calls[4].answer(drafting(3))
    await advance(LIVE_DRAFT_POLLING.baseMs)
    expect(calls).toHaveLength(6)
    await advance(STATE_TIMEOUT_MS + AT_ONCE_MS)
    expect(calls).toHaveLength(7)
    expect(calls[6].at - calls[5].at).toBe(STATE_TIMEOUT_MS + AT_ONCE_MS)
  })

  it.each([6_000, 9_000])('keeps updating the board when every answer takes %i ms', async (answerMs) => {
    let version = 0
    mocks.invoke.mockImplementation(() => new Promise((resolve) => {
      version += 1
      const data = drafting(version)
      setTimeout(() => resolve({ data, error: null }), answerMs)
    }))
    const { result } = renderHook(() => useLiveDraft(SEAT))
    const seen = new Set<number>()
    for (let elapsed = 0; elapsed < 120_000; elapsed += 500) {
      await advance(500)
      if (result.current.view) seen.add(result.current.view.version)
    }
    // One poll of 5 s is dropped, the next one gets its answer, and the cycle starts again.
    const cycleMs = STATE_TIMEOUT_MS + AT_ONCE_MS + answerMs + LIVE_DRAFT_POLLING.baseMs
    expect(seen.size).toBeGreaterThanOrEqual(Math.floor(120_000 / cycleMs))
  })

  it.each([
    ['an error answer', () => ({ data: { ok: false, error: 'server-error' }, error: null })],
    ['a network failure', () => ({ data: null, error: new Error('Failed to send a request to the Edge Function') })],
    ['a rejected call', () => { throw new Error('boom') }],
  ])('keeps the error interval after %s', async (_name, reply) => {
    let polls = 0
    mocks.invoke.mockImplementation(async () => {
      polls += 1
      return reply()
    })
    renderHook(() => useLiveDraft(SEAT))
    await advance(0)
    expect(polls).toBe(1)
    await advance(LIVE_DRAFT_POLLING.errorMs - 1)
    expect(polls).toBe(1)
    await advance(1)
    expect(polls).toBe(2)
  })

  it('ignores the late answer of a poll it gave up on', async () => {
    const { result } = await openDraft()
    await advance(STATE_TIMEOUT_MS + AT_ONCE_MS)
    expect(calls).toHaveLength(2)
    calls[1].answer({ ok: true, roomStatus: 'live', liveDraft: draftView(9, { round: 11, done: true }) })
    await advance(0)
    expect(result.current.view?.version).toBe(9)
    expect(result.current.roomStatus).toBe('live')

    calls[0].answer(drafting(3))
    await advance(1_000)
    expect(result.current.view).toMatchObject({ version: 9, round: 11, done: true })
    expect(result.current.roomStatus).toBe('live')
    expect(result.current.error).toBeNull()
  })
})

describe('live_draft_act with no answer', () => {
  it('sends a claim once', async () => {
    const { result } = await openDraft()
    calls[0].answer(drafting(3))
    await advance(0)
    let outcome: unknown = 'waiting'
    act(() => { void result.current.act(2).then((value) => { outcome = value }) })
    await advance(DEFAULT_TIMEOUT_MS - 1)
    expect(outcome).toBe('waiting')
    await advance(1)
    expect(outcome).toBeNull()
    await advance(60_000)
    expect(callsOf('live_draft_act')).toHaveLength(1)
  })

  it('sends a ranked list once', async () => {
    const { result } = await openDraft()
    calls[0].answer(drafting(3))
    await advance(0)
    act(() => { result.current.toggleListPlayer(2) })
    await advance(DEFAULT_TIMEOUT_MS - 1)
    expect(result.current.listSaving).toBe(true)
    await advance(1)
    expect(result.current.listSaving).toBe(false)
    await advance(60_000)
    expect(callsOf('live_draft_act')).toHaveLength(1)
  })
})
