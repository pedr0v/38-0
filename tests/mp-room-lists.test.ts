// The lobby lists of the Durable Object rooms on the client (src/mpRoomLists.ts): with `mp_room_do`
// on, list_public and list_my_rooms add the rooms of mp-api (GET /v1/rooms/public, /v1/rooms/mine) to
// the legacy answer. The routes themselves: tests/mp-api-room-lists.test.ts.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/mpRoomTransport', () => ({ mpRoomAccountSession: async () => null }))

import type { MultiplayerRoomSummary } from '../src/multiplayer'
import type { MultiplayerOwnRoom } from '../src/multiplayerClient'
import { MP_ROOM_LIST_TIMEOUT_MS, mpRoomListRequest, type MpRoomListAnswer, type MpRoomListDeps } from '../src/mpRoomLists'

const ORIGIN = 'https://mp.test'
const TOKEN = 'test-token_0123.sig-ABC_xyz'
const ACCOUNT = { userId: '00000000-0000-4000-8000-000000000001', accessToken: TOKEN }

function summary(code: string, overrides: Partial<MultiplayerRoomSummary> = {}): MultiplayerRoomSummary {
  return {
    room: { id: `id-${code}`, code, competition: 'worldcup', capacity: 48, status: 'lobby', settings: { lobbyReadyAt: null }, updated_at: '2026-11-20T12:00:00.000Z' },
    humanCount: 2,
    onlineHumans: 2,
    confirmedHumans: 0,
    cpuCount: 0,
    hostName: 'Ana',
    ...overrides,
  }
}

function own(code: string, overrides: Partial<MultiplayerOwnRoom> = {}): MultiplayerOwnRoom {
  return { code, competition: 'brasileirao', capacity: 20, status: 'lobby', role: 'guest', playerId: `seat-${code}`, updatedAt: '2026-11-20T12:00:00.000Z', ...overrides }
}

type Call = { url: string; init: RequestInit }

function mpApi(answer: (url: string) => Response | Promise<Response> | 'network') {
  const calls: Call[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, init })
    const value = await answer(url)
    if (value === 'network') throw new TypeError('Failed to fetch')
    return value
  }) as typeof fetch
  return { fetchImpl, calls }
}

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const deps = (fetchImpl: typeof fetch, account: typeof ACCOUNT | null = ACCOUNT): MpRoomListDeps => ({ fetch: fetchImpl, origin: ORIGIN, session: async () => account })

describe('list_public with the rooms of mp-api', () => {
  const legacy = (answer: MpRoomListAnswer) => vi.fn(async () => answer)

  it('adds the public rooms of mp-api after the legacy ones, in both lists, asked with no token', async () => {
    const api = mpApi(() => jsonResponse({ ok: true, rooms: [summary('DOROOM2')], activeRooms: [summary('DOGAME2', { room: { ...summary('DOGAME2').room, status: 'live' } })], generatedAt: 'x' }))
    const answer = await mpRoomListRequest('list_public', legacy({ ok: true, rooms: [summary('ABC123')], activeRooms: [summary('ABCD1234')] }), deps(api.fetchImpl))
    expect(answer.rooms?.map((row) => row.room.code)).toEqual(['ABC123', 'DOROOM2'])
    expect(answer.activeRooms?.map((row) => row.room.code)).toEqual(['ABCD1234', 'DOGAME2'])
    expect(answer.ok).toBe(true)
    expect(api.calls).toEqual([{ url: `${ORIGIN}/v1/rooms/public`, init: expect.objectContaining({ method: 'GET', headers: {} }) }])
  })

  it('keeps the other fields of the legacy answer (quick play, the server clock)', async () => {
    const api = mpApi(() => jsonResponse({ ok: true, rooms: [], activeRooms: [] }))
    const answer = await mpRoomListRequest('list_public', legacy({ ok: true, rooms: [], quickPlay: { humans: 3 }, serverTime: 't' } as MpRoomListAnswer), deps(api.fetchImpl))
    expect(answer).toEqual({ ok: true, rooms: [], activeRooms: [], quickPlay: { humans: 3 }, serverTime: 't' })
  })

  it('mp-api that does not answer: the legacy answer as it is', async () => {
    const base: MpRoomListAnswer = { ok: true, rooms: [summary('ABC123')] }
    for (const answer of [
      () => jsonResponse({ ok: false, error: 'db-unavailable' }, 503),
      () => jsonResponse({ ok: false, error: 'not-found' }, 404),
      () => new Response('not json', { status: 200 }),
      () => jsonResponse([1, 2]),
      () => 'network' as const,
    ]) {
      const api = mpApi(answer)
      expect(await mpRoomListRequest('list_public', legacy(base), deps(api.fetchImpl))).toBe(base)
    }
    // runtime off: no Durable Object room exists; the legacy lists with nothing added.
    const off = mpApi(() => jsonResponse({ ok: false, error: 'room-runtime-off' }, 404))
    expect(await mpRoomListRequest('list_public', legacy(base), deps(off.fetchImpl))).toEqual({ ok: true, rooms: [summary('ABC123')], activeRooms: [] })
  })

  it('a legacy failure stays the failure: the screen keeps the list it had', async () => {
    const api = mpApi(() => jsonResponse({ ok: true, rooms: [summary('DOROOM2')], activeRooms: [] }))
    const failed: MpRoomListAnswer = { ok: false, error: 'rate-limit' }
    expect(await mpRoomListRequest('list_public', legacy(failed), deps(api.fetchImpl))).toBe(failed)
  })

  it('leaves out a row of mp-api that is not a Durable Object room it can show; a code already listed stays the legacy row', async () => {
    const api = mpApi(() => jsonResponse({
      ok: true,
      rooms: [
        summary('ABC123'),
        summary('ABCD1234'),
        { ...summary('DOROOM2'), onlineHumans: '2' },
        { room: null },
        'x',
        summary('DOROOM3', { room: { ...summary('DOROOM3').room, capacity: 4.5 } }),
        summary('KEEPME2', { hostName: 'mp' }),
        summary('DOROOM4'),
      ],
      activeRooms: 'nope',
    }))
    const answer = await mpRoomListRequest('list_public', legacy({ ok: true, rooms: [summary('KEEPME2', { hostName: 'legacy' })] }), deps(api.fetchImpl))
    expect(answer.rooms?.map((row) => [row.room.code, row.hostName])).toEqual([['KEEPME2', 'legacy'], ['DOROOM4', 'Ana']])
    expect(answer.activeRooms).toEqual([])
  })

  it('asks both at once', async () => {
    let releaseLegacy: () => void = () => {}
    const legacyDone = new Promise<void>((resolve) => { releaseLegacy = resolve })
    const api = mpApi(() => jsonResponse({ ok: true, rooms: [], activeRooms: [] }))
    const pending = mpRoomListRequest('list_public', async () => { await legacyDone; return { ok: true, rooms: [] } }, deps(api.fetchImpl))
    await vi.waitFor(() => expect(api.calls).toHaveLength(1))
    releaseLegacy()
    expect((await pending).ok).toBe(true)
  })

  it(`gives up on mp-api after ${MP_ROOM_LIST_TIMEOUT_MS} ms`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const api = mpApi((url) => new Promise<Response>((_, reject) => {
        const init = api.calls.find((call) => call.url === url)?.init
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      }))
      const base: MpRoomListAnswer = { ok: true, rooms: [summary('ABC123')] }
      const pending = mpRoomListRequest('list_public', async () => base, deps(api.fetchImpl))
      await vi.advanceTimersByTimeAsync(MP_ROOM_LIST_TIMEOUT_MS - 1)
      let settled = false
      void pending.then(() => { settled = true })
      await Promise.resolve()
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await pending).toBe(base)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('list_my_rooms with the rooms of mp-api', () => {
  const legacy = (answer: MpRoomListAnswer) => vi.fn(async () => answer)

  it('adds the seats of mp-api after the legacy ones; the token goes in the Authorization header only', async () => {
    const api = mpApi(() => jsonResponse({ ok: true, myRooms: [own('DOROOM2', { role: 'host' })] }))
    const answer = await mpRoomListRequest('list_my_rooms', legacy({ ok: true, myRooms: [own('ABC123')] }), deps(api.fetchImpl))
    // Whole: no partial mark.
    expect(answer).toEqual({ ok: true, myRooms: [own('ABC123'), own('DOROOM2', { role: 'host' })] })
    expect(api.calls).toHaveLength(1)
    expect(api.calls[0].url).toBe(`${ORIGIN}/v1/rooms/mine`)
    expect(api.calls[0].init.headers).toEqual({ authorization: `Bearer ${TOKEN}` })
    expect(api.calls[0].url).not.toContain(TOKEN)
  })

  it('mp-api down never hides a legacy room: the legacy rooms come (another device\'s included), marked partial', async () => {
    // ABC123: a legacy seat this browser never saved (taken on another device); XYZ789: one it did.
    const base: MpRoomListAnswer = { ok: true, myRooms: [own('ABC123'), own('XYZ789', { role: 'host' })] }
    for (const answer of [
      () => jsonResponse({ ok: false, error: 'db-error' }, 503),
      () => jsonResponse({ ok: false, error: 'db-unavailable' }, 503),
      () => jsonResponse({ ok: false, error: 'invalid-token' }, 401),
      () => new Response('<html>bad gateway</html>', { status: 502 }),
      () => jsonResponse({ ok: false }),
      () => 'network' as const,
    ]) {
      const api = mpApi(answer)
      expect(await mpRoomListRequest('list_my_rooms', legacy(base), deps(api.fetchImpl))).toEqual({ ...base, myRoomsPartial: true })
      expect(api.calls).toHaveLength(1)
    }
  })

  it(`mp-api that has not answered in ${MP_ROOM_LIST_TIMEOUT_MS} ms: the legacy rooms, marked partial`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const api = mpApi((url) => new Promise<Response>((_, reject) => {
        const init = api.calls.find((call) => call.url === url)?.init
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      }))
      const base: MpRoomListAnswer = { ok: true, myRooms: [own('ABC123')] }
      const pending = mpRoomListRequest('list_my_rooms', async () => base, deps(api.fetchImpl))
      await vi.advanceTimersByTimeAsync(MP_ROOM_LIST_TIMEOUT_MS)
      expect(await pending).toEqual({ ...base, myRoomsPartial: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('no account for mp-api (a visitor, an anonymous session) or its runtime off: the legacy list is whole, nothing asked without an account', async () => {
    const none = mpApi(() => jsonResponse({ ok: true, myRooms: [own('DOROOM2')] }))
    const base: MpRoomListAnswer = { ok: true, myRooms: [own('ABC123')] }
    expect(await mpRoomListRequest('list_my_rooms', legacy(base), deps(none.fetchImpl, null))).toEqual(base)
    expect(none.calls).toHaveLength(0)
    const off = mpApi(() => jsonResponse({ ok: false, error: 'room-runtime-off' }, 404))
    expect(await mpRoomListRequest('list_my_rooms', legacy(base), deps(off.fetchImpl))).toEqual(base)
  })

  it('a legacy failure stays the failure', async () => {
    const api = mpApi(() => jsonResponse({ ok: true, myRooms: [own('DOROOM2')] }))
    const failed: MpRoomListAnswer = { ok: false, error: 'function-failed' }
    expect(await mpRoomListRequest('list_my_rooms', legacy(failed), deps(api.fetchImpl))).toBe(failed)
  })

  it('leaves out a seat of mp-api it cannot show', async () => {
    const api = mpApi(() => jsonResponse({
      ok: true,
      myRooms: [own('ABC123'), own('DOROOM2', { playerId: '' }), own('DOROOM3', { role: 'owner' as never }), { ...own('DOROOM4'), capacity: '20' }, null, own('DOROOM5')],
    }))
    const answer = await mpRoomListRequest('list_my_rooms', legacy({ ok: true, myRooms: [] }), deps(api.fetchImpl))
    expect(answer.myRooms?.map((room) => room.code)).toEqual(['DOROOM5'])
  })
})
