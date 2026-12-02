// Runs the real posthog-sync handler (Deno.serve shimmed, supabase-js faked) to pin the player
// opt-out on the scheduled events: division_changed and membership_ended(reason=expired) go out
// only for accounts whose profiles.analytics_opt_out was read and says false.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { analyticsDistinctId, ANALYTICS_CONSENT_CHUNK } from '../supabase/functions/_shared/posthog'

const SENDS = '11111111-1111-4111-8111-111111111111'
const OPTED_OUT = '22222222-2222-4222-8222-222222222222'
const NO_PROFILE = '33333333-3333-4333-8333-333333333333'
const CRON_SECRET = 'cron-test-secret'

type Handler = (req: Request) => Promise<Response>
type Row = Record<string, unknown>

const state = vi.hoisted(() => ({
  series: [] as Array<Record<string, unknown>>,
  expiries: [] as Array<Record<string, unknown>>,
  optOut: {} as Record<string, unknown>,
  consentMode: 'ok' as 'ok' | 'error' | 'throw',
  consentReads: [] as string[][],
}))

vi.mock('https://esm.sh/@supabase/supabase-js@2.108.2', () => {
  function query(table: string) {
    const q: Record<string, unknown> = {}
    for (const method of ['gte', 'lt', 'order', 'eq']) q[method] = () => q
    q.in = (column: string, values: string[]) => {
      if (table !== 'profiles' || column !== 'id') return q
      // The opt-out read of captureForUsers.
      state.consentReads.push(values)
      if (state.consentMode === 'throw') return Promise.reject(new TypeError('fetch failed'))
      if (state.consentMode === 'error') return Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement' } })
      return Promise.resolve({
        data: values.filter((id) => id in state.optOut).map((id) => ({ id, analytics_opt_out: state.optOut[id] })),
        error: null,
      })
    }
    q.range = async (from: number, to: number) => ({
      data: (table === 'multiplayer_series_assignments' ? state.series : state.expiries).slice(from, to + 1),
      error: null,
    })
    return q
  }
  const client = { from: (table: string) => ({ select: () => query(table) }) }
  return { createClient: () => client }
})

const env: Record<string, string> = {}
let handler: Handler
let fetchMock: ReturnType<typeof vi.fn>

function sync(dry = false): Promise<Response> {
  return handler(new Request(`https://example.supabase.co/functions/v1/posthog-sync${dry ? '?dry=1' : ''}`, {
    method: 'POST',
    headers: { 'x-cron-secret': CRON_SECRET },
  }))
}

function sent(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>)
}

function drawRow(userId: string, movement = 'promoted'): Row {
  return {
    season_key: '2026-11', user_id: userId, series: 'B', previous_series: 'C', movement,
    assigned_at: new Date(Date.now() - 30 * 60_000).toISOString(),
  }
}

function expiredRow(userId: string): Row {
  // Ended 2 hours ago: inside the window the job reads (past the 1 hour renewal grace).
  return { id: userId, paid: true, paid_until: new Date(Date.now() - 2 * 3600_000).toISOString(), woovi_customer_id: 'cus_1' }
}

beforeAll(async () => {
  Object.assign(env, {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role',
    DISCORD_CRON_SECRET: CRON_SECRET,
    POSTHOG_KEY: 'phc_test',
  })
  ;(globalThis as Record<string, unknown>).Deno = {
    env: { get: (name: string) => env[name] },
    serve: (fn: Handler) => { handler = fn },
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await import('../supabase/functions/posthog-sync/index.ts')
  expect(handler).toBeTypeOf('function')
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (globalThis as Record<string, unknown>).Deno
})

beforeEach(() => {
  state.series = [drawRow(SENDS), drawRow(OPTED_OUT, 'relegated'), drawRow(NO_PROFILE)]
  state.expiries = [expiredRow(SENDS), expiredRow(OPTED_OUT), expiredRow(NO_PROFILE)]
  state.optOut = { [SENDS]: false, [OPTED_OUT]: true }
  state.consentMode = 'ok'
  state.consentReads = []
  fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})

describe('posthog-sync with the player opt-out', () => {
  it('sends the division and expiry events only for accounts that did not opt out', async () => {
    const res = await sync()
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({
      ok: true,
      dry: false,
      counts: { division_changed: 3, membership_ended: 3 },
      allowed: 2,
      skipped: 4,
      errors: [],
    })
    // One read for the three accounts of both event kinds.
    expect(state.consentReads).toEqual([[SENDS, OPTED_OUT, NO_PROFILE]])
    const bodies = sent()
    expect(bodies.map((body) => body.event).sort()).toEqual(['division_changed', 'membership_ended'])
    const allowed = await analyticsDistinctId(SENDS)
    expect(bodies.every((body) => body.distinct_id === allowed)).toBe(true)
    expect(JSON.stringify(bodies)).not.toContain(SENDS)
  })

  it('sends nothing when the opt-out read fails, and says so', async () => {
    for (const mode of ['error', 'throw'] as const) {
      state.consentMode = mode
      const res = await sync()
      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toMatchObject({ ok: true, allowed: 0, skipped: 6, errors: ['opt-out'] })
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('counts on a dry run, opt-outs included, and sends nothing', async () => {
    const res = await sync(true)
    await expect(res.json()).resolves.toMatchObject({ ok: true, dry: true, allowed: 2, skipped: 4, errors: [] })
    expect(state.consentReads).toHaveLength(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads a large draw in chunks and sends for every account that did not opt out', async () => {
    const players = Array.from({ length: ANALYTICS_CONSENT_CHUNK * 2 + 1 }, (_, i) =>
      `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    state.series = players.map((id) => drawRow(id))
    state.expiries = []
    state.optOut = Object.fromEntries(players.map((id, i) => [id, i % 3 === 0]))
    const res = await sync()
    const body = await res.json()
    const expected = players.filter((_, i) => i % 3 !== 0).length
    expect(body).toMatchObject({ allowed: expected, skipped: players.length - expected, errors: [] })
    expect(state.consentReads.map((chunk) => chunk.length)).toEqual([ANALYTICS_CONSENT_CHUNK, ANALYTICS_CONSENT_CHUNK, 1])
    expect(fetchMock).toHaveBeenCalledTimes(expected)
  })
})
