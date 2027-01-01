// A request to the room function that runs out of time (functionRequest in src/multiplayerClient.ts):
// its attempt is aborted before the next one goes out. With a fake clock.
import { createClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { multiplayerRequest } from '../src/multiplayerClient'
import { LIVE_DRAFT_POLLING, fetchLiveDraftState } from '../src/multiplayerLiveDraftClient'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => ({ functions: { invoke: mocks.invoke } }),
}))

const TIMEOUT_MS = 12_000
const RETRY_DELAYS_MS = [450, 1_100, 2_400]
const SEAT = { code: 'ROOM1', playerId: 'p1', playerToken: 't1' }

interface Attempt {
  at: number
  signal: AbortSignal | undefined
  abortedAt: number | null
  answer: (data: unknown) => void
}

let attempts: Attempt[] = []
let startedAt = 0

const now = () => Date.now() - startedAt
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)

function track(signal: AbortSignal | undefined, answer: Attempt['answer']): void {
  const attempt: Attempt = { at: now(), signal, abortedAt: null, answer }
  signal?.addEventListener('abort', () => { attempt.abortedAt = now() })
  attempts.push(attempt)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  attempts = []
  startedAt = Date.now()
  // Never answers by itself and ignores the signal, like a client still reading its session.
  mocks.invoke.mockReset()
  mocks.invoke.mockImplementation((_name: string, { signal }: { signal?: AbortSignal }) => new Promise((resolve) => {
    track(signal, (data) => resolve({ data, error: null }))
  }))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('room request that runs out of time', () => {
  it('aborts each attempt at its limit, before the next one goes out', async () => {
    const reply = multiplayerRequest('start_draft', SEAT)
    await advance(60_000)
    await expect(reply).resolves.toEqual({ ok: false, error: 'request-timeout' })

    const starts = [0]
    for (const delay of RETRY_DELAYS_MS) starts.push(starts[starts.length - 1] + TIMEOUT_MS + delay)
    expect(attempts.map(({ at, abortedAt }) => ({ at, abortedAt })))
      .toEqual(starts.map((at) => ({ at, abortedAt: at + TIMEOUT_MS })))
    expect(new Set(attempts.map(({ signal }) => signal)).size).toBe(4)
  })

  it('aborts an action that is not retried, and sends it once', async () => {
    const reply = multiplayerRequest('live_draft_act', SEAT)
    await advance(60_000)
    await expect(reply).resolves.toEqual({ ok: false, error: 'request-timeout' })
    expect(attempts.map(({ abortedAt }) => abortedAt)).toEqual([TIMEOUT_MS])
  })

  it('aborts a live draft poll at its own limit', async () => {
    const reply = fetchLiveDraftState(SEAT, undefined, LIVE_DRAFT_POLLING.stuckMs)
    await advance(60_000)
    await expect(reply).resolves.toMatchObject({ ok: false, error: 'request-timeout' })
    expect(attempts.map(({ abortedAt }) => abortedAt)).toEqual([LIVE_DRAFT_POLLING.stuckMs])
  })

  it('leaves alone an attempt answered in time, and clears its timer', async () => {
    const reply = multiplayerRequest('start_draft', SEAT)
    await advance(TIMEOUT_MS - 1)
    attempts[0].answer({ ok: true })
    await expect(reply).resolves.toEqual({ ok: true })
    expect(vi.getTimerCount()).toBe(0)
    await advance(60_000)
    expect(attempts.map(({ abortedAt }) => abortedAt)).toEqual([null])
  })

  it('aborts only the attempt that ran out of time when the retry gets its answer', async () => {
    const reply = multiplayerRequest('start_draft', SEAT)
    await advance(TIMEOUT_MS + RETRY_DELAYS_MS[0])
    attempts[1].answer({ ok: true })
    await expect(reply).resolves.toEqual({ ok: true })
    await advance(60_000)
    expect(attempts.map(({ abortedAt }) => abortedAt)).toEqual([TIMEOUT_MS, null])
  })

  it('keeps one request open at a time through the real Supabase client', async () => {
    let sent = 0
    let open = 0
    let mostOpen = 0
    const client = createClient('https://project.example', 'public-key', {
      accessToken: async () => null,
      global: {
        fetch: (_input, init) => new Promise((_resolve, reject) => {
          const signal = init?.signal
          sent += 1
          open += 1
          mostOpen = Math.max(mostOpen, open)
          signal?.addEventListener('abort', () => {
            open -= 1
            reject(signal.reason as Error)
          })
        }),
      },
    })
    mocks.invoke.mockImplementation((...args: Parameters<typeof client.functions.invoke>) => client.functions.invoke(...args))

    const reply = multiplayerRequest('start_draft', SEAT)
    await advance(60_000)
    await expect(reply).resolves.toEqual({ ok: false, error: 'request-timeout' })
    expect({ sent, open, mostOpen }).toEqual({ sent: 4, open: 0, mostOpen: 1 })
  })
})
