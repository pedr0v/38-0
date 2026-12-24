import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteResponseTime } from '../src/responseClock'
import {
  noteCoarseServerTime,
  noteServerTime,
  resetServerClock,
  serverClockOffsetMs,
  serverMoment,
  subscribeServerClock,
} from '../src/serverClock'

const URL_BASE = 'https://backend.test.invalid'
const DEVICE = Date.UTC(2026, 11, 23, 3, 10)
const MINUTE = 60_000

beforeEach(() => {
  resetServerClock()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(DEVICE)
})
afterEach(() => { resetServerClock(); vi.useRealTimers() })

const token = (iatMs: number) =>
  `e30.${Buffer.from(JSON.stringify({ sub: 'user-a', iat: iatMs / 1000 })).toString('base64url')}.c2ln`

/** One call answered with the Date and the body given, `took` ms after it was sent. */
async function call(path: string, init: RequestInit | undefined, answer: { date?: number; body?: unknown; status?: number; took?: number }) {
  const headers = new Headers(answer.date === undefined ? {} : { Date: new Date(answer.date).toUTCString() })
  const send = vi.fn(async () => {
    vi.setSystemTime(Date.now() + (answer.took ?? 0))
    return new Response(JSON.stringify(answer.body ?? null), { status: answer.status ?? 200, headers })
  })
  const response = await noteResponseTime(send as typeof fetch, `${URL_BASE}/`)(`${URL_BASE}${path}`, init)
  const body: unknown = await response.json()
  await new Promise((resolve) => { setImmediate(resolve) })
  return body
}
const POST = { method: 'POST' }
const minutesOff = () => Math.round(serverClockOffsetMs() / MINUTE)

describe('the time of the server, from the answers of the backend', () => {
  it.each([-35, 35])('reads the Date of the database API with a clock %i min wrong', async (error) => {
    await call('/rest/v1/rpc/daily_agenda_for', POST, { date: DEVICE - error * MINUTE })
    expect(minutesOff()).toBe(-error)
  })

  it('reads it from a refusal too: a slow clock is what gets a 401', async () => {
    await call('/rest/v1/rpc/daily_home_snapshot', POST, { date: DEVICE + 35 * MINUTE, status: 401 })
    expect(minutesOff()).toBe(35)
  })

  it('reads the moment a token was issued, and leaves the answer to the client', async () => {
    const body = { access_token: token(DEVICE + 35 * MINUTE) }
    await expect(call('/auth/v1/token?grant_type=refresh_token', POST, { body })).resolves.toEqual(body)
    expect(minutesOff()).toBe(35)
  })

  it('does not take the time from a read the HTTP cache may answer, nor from an answer without it', async () => {
    const old = DEVICE - 35 * MINUTE
    await call('/rest/v1/daily_challenge_scores?select=*', undefined, { date: old })
    await call('/rest/v1/daily_challenge_scores?select=*', { method: 'GET' }, { date: old })
    await call('/functions/v1/daily-challenge-submit', POST, { date: old, body: { access_token: token(old) } })
    await call('/rest/v1/rpc/daily_agenda_for', POST, {})
    await call('/auth/v1/token?grant_type=refresh_token', POST, { status: 400, body: { error: 'invalid_grant' } })
    await call('/auth/v1/token?grant_type=refresh_token', POST, { body: { access_token: 'not-a-token' } })
    expect(serverClockOffsetMs()).toBe(0)
  })

  it('does not trust an answer that took too long', async () => {
    await call('/rest/v1/rpc/daily_agenda_for', POST, { date: DEVICE - 35 * MINUTE, took: 11_000 })
    expect(serverClockOffsetMs()).toBe(0)
  })
})

describe('the coarse time beside the samples of the multiplayer', () => {
  it('leaves a right clock and a precise sample alone', () => {
    noteCoarseServerTime(DEVICE + 4000, DEVICE, DEVICE)
    expect(serverClockOffsetMs()).toBe(0)
    noteServerTime(new Date(DEVICE + 35 * MINUTE + 123).toISOString(), DEVICE, DEVICE)
    noteCoarseServerTime(DEVICE + 35 * MINUTE - 900, DEVICE, DEVICE)
    expect(serverClockOffsetMs()).toBe(35 * MINUTE + 123)
  })

  it('gives way to the next precise sample, even a slower one', () => {
    noteServerTime(new Date(DEVICE).toISOString(), DEVICE - 10, DEVICE)
    noteCoarseServerTime(DEVICE + 35 * MINUTE, DEVICE, DEVICE)
    noteServerTime(new Date(DEVICE + 35 * MINUTE + 321).toISOString(), DEVICE - 800, DEVICE, 'response')
    expect(serverMoment(DEVICE)).toBe(DEVICE + 35 * MINUTE + 321)
  })

  it('goes back to the clock of the device once it is right', () => {
    noteCoarseServerTime(DEVICE + 35 * MINUTE, DEVICE, DEVICE)
    noteCoarseServerTime(DEVICE + 700, DEVICE, DEVICE)
    expect(serverClockOffsetMs()).toBe(0)
  })

  it('tells the screens about a correction, not about each sample', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeServerClock(listener)
    noteCoarseServerTime(DEVICE + 35 * MINUTE, DEVICE, DEVICE)
    expect(listener).toHaveBeenCalledTimes(1)
    noteServerTime(new Date(DEVICE + 35 * MINUTE + 40).toISOString(), DEVICE, DEVICE)
    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
    noteCoarseServerTime(DEVICE, DEVICE, DEVICE)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
