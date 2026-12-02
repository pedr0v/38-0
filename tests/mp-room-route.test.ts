// Which runtime a room request goes to (src/mpRoomRoute.ts, wired in src/multiplayerClient.ts): with
// `mp_room_do` off every request goes to the legacy function exactly as before (a 7-character code
// too) and the client of a Durable Object room is never loaded; on, a room request about a
// 7-character code goes to the room's socket (src/mpRoomTransport.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const flags = vi.hoisted(() => ({ mpRoomDo: false }))
const legacy = vi.hoisted(() => ({ invoke: vi.fn() }))
const transport = vi.hoisted(() => ({ loads: 0, request: vi.fn(), connect: vi.fn() }))
const lists = vi.hoisted(() => ({ loads: 0, actions: [] as string[], real: false }))

vi.mock('../src/remoteFlags', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/remoteFlags')>()
  return { ...real, remoteFlagUnexposed: (key: string) => (key === 'mp_room_do' ? flags.mpRoomDo : real.remoteFlagUnexposed(key as never)) }
})
vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => ({
    functions: { invoke: legacy.invoke },
    auth: { getSession: async () => ({ data: { session: null } }) },
    channel: () => ({ on() { return this }, subscribe() { return this } }),
    removeChannel: async () => {},
    realtime: { setAuth: async () => {} },
  }),
}))
vi.mock('../src/mpRoomTransport', () => {
  transport.loads += 1
  return {
    mpRoomRequest: transport.request,
    connectMpRoom: transport.connect,
    mpRoomAccountSession: async () => ({ userId: '00000000-0000-4000-8000-000000000001', accessToken: 'test-token' }),
  }
})
// The lists module adds mp-api's rooms to the legacy answer (tests/mp-room-lists.test.ts); here it
// only says it ran and hands the legacy answer back, or (`lists.real`) runs the module itself.
vi.mock('../src/mpRoomLists', () => {
  lists.loads += 1
  return {
    mpRoomListRequest: async (action: 'list_public' | 'list_my_rooms', legacyRequest: () => Promise<{ ok: boolean }>) => {
      lists.actions.push(action)
      if (lists.real) return (await vi.importActual<typeof import('../src/mpRoomLists')>('../src/mpRoomLists')).mpRoomListRequest(action, legacyRequest)
      return { ...(await legacyRequest() as object), listedBy: 'mp-room-lists' }
    },
  }
})

import { connectMultiplayerRoom, fetchMyMultiplayerRooms, multiplayerRequest } from '../src/multiplayerClient'
import { MP_ROOM_CREATE_MARK_KEY, MP_ROOM_ROUTED_ACTIONS, isMpRoomCode, markMpRoomCreateAsked, mpRoomCreateUsesRecord, mpRoomListsRequest, mpRoomRoutes, mpRoomRoutesRequest } from '../src/mpRoomRoute'
import { scopedStorageKey } from '../src/storageScope'

const storage = new Map<string, string>()

beforeEach(() => {
  flags.mpRoomDo = false
  legacy.invoke.mockReset().mockResolvedValue({ data: { ok: true }, error: null })
  transport.request.mockReset().mockResolvedValue({ ok: true, snapshot: { room: { code: 'ABC2345' }, players: [] } })
  transport.connect.mockReset().mockResolvedValue({ refresh() {}, flushChat() {}, recover() {}, dispose() {} })
  storage.clear()
  lists.actions.length = 0
  lists.real = false
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test') }))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, String(value)) },
    removeItem: (key: string) => { storage.delete(key) },
  })
})

describe('the route of a room request', () => {
  it('with the switch off a 7-character code goes to the legacy function and nothing of the room client loads', async () => {
    const res = await multiplayerRequest('join_room', { code: 'ABC2345', formationId: '4-3-3' })
    expect(res).toEqual({ ok: true })
    expect(legacy.invoke).toHaveBeenCalledTimes(1)
    expect(legacy.invoke.mock.calls[0][1].body).toMatchObject({ action: 'join_room', code: 'ABC2345' })
    const connection = await connectMultiplayerRoom({ roomId: 'room-1', code: 'ABC2345' }, { onSnapshot: () => {} })
    connection.dispose()
    expect(transport.loads).toBe(0)
    expect(transport.request).not.toHaveBeenCalled()
    expect(transport.connect).not.toHaveBeenCalled()
  })

  it('with the switch on a room request about a 7-character code goes to the room socket, nothing to the legacy function', async () => {
    flags.mpRoomDo = true
    const res = await multiplayerRequest('send_chat', { code: 'abc-2345', body: 'oi', clientMessageId: 'chat-0001-x' })
    expect(res.ok).toBe(true)
    expect(transport.request).toHaveBeenCalledWith('send_chat', { code: 'abc-2345', body: 'oi', clientMessageId: 'chat-0001-x' })
    expect(legacy.invoke).not.toHaveBeenCalled()
    const handlers = { onSnapshot: () => {} }
    await connectMultiplayerRoom({ roomId: 'room-do', code: 'ABC2345' }, handlers)
    expect(transport.connect).toHaveBeenCalledWith({ roomId: 'room-do', code: 'ABC2345' }, handlers)
  })

  it('with the switch on a legacy code, and actions that name no room, stay on the legacy function', async () => {
    flags.mpRoomDo = true
    await multiplayerRequest('join_room', { code: 'ABC123' })
    await multiplayerRequest('join_room', { code: 'ABCD1234' })
    await multiplayerRequest('list_public', {})
    await multiplayerRequest('create_room', { code: 'ABC2345' } as never)
    await multiplayerRequest('player_profile', { code: 'ABC2345' } as never)
    expect(legacy.invoke).toHaveBeenCalledTimes(5)
    expect(transport.request).not.toHaveBeenCalled()
  })

  it('with the switch off the lobby lists are the legacy ones: nothing of the lists module loads, nothing asks mp-api', async () => {
    const fetchSpy = vi.mocked(fetch)
    const loadsBefore = lists.loads
    expect(await multiplayerRequest('list_public', { includePrivate: false })).toEqual({ ok: true })
    expect(await multiplayerRequest('list_my_rooms')).toEqual({ ok: true })
    expect(legacy.invoke.mock.calls.map((call) => call[1].body.action)).toEqual(['list_public', 'list_my_rooms'])
    expect(lists.loads).toBe(loadsBefore)
    expect(lists.actions).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(mpRoomListsRequest('list_public')).toBe(false)
  })

  it('with the switch on list_public and list_my_rooms go through the lists module, which runs the legacy request too', async () => {
    flags.mpRoomDo = true
    expect(await multiplayerRequest('list_public', { includePrivate: true })).toEqual({ ok: true, listedBy: 'mp-room-lists' })
    expect(await multiplayerRequest('list_my_rooms')).toEqual({ ok: true, listedBy: 'mp-room-lists' })
    expect(lists.actions).toEqual(['list_public', 'list_my_rooms'])
    expect(legacy.invoke.mock.calls.map((call) => call[1].body)).toEqual([
      expect.objectContaining({ action: 'list_public', includePrivate: true }),
      expect.objectContaining({ action: 'list_my_rooms' }),
    ])
    // Any other action stays on the legacy function alone.
    for (const action of ['weekend_status', 'player_profile', 'enter_daily', 'get_room']) expect(mpRoomListsRequest(action)).toBe(false)
    await multiplayerRequest('weekend_status')
    expect(lists.actions).toHaveLength(2)
  })

  it('mp-api down: "Suas salas" still has every legacy room, another device\'s included, marked partial', async () => {
    flags.mpRoomDo = true
    lists.real = true
    // The legacy function lists a seat this browser never saved (taken on another device); mp-api
    // does not answer (fetch fails).
    const otherDevice = { code: 'ABC123', competition: 'brasileirao', capacity: 20, status: 'lobby', role: 'guest', playerId: 'seat-1', updatedAt: '2026-11-28T12:00:00.000Z' }
    legacy.invoke.mockResolvedValue({ data: { ok: true, myRooms: [otherDevice] }, error: null })
    expect(await fetchMyMultiplayerRooms()).toEqual({ ok: true, rooms: [otherDevice], partial: true })
    expect(vi.mocked(fetch).mock.calls.map((call) => String(call[0]))).toEqual([expect.stringMatching(/\/v1\/rooms\/mine$/)])
    // mp-api answers: the list is whole, no mark.
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, myRooms: [] }), { status: 200 }))
    expect(await fetchMyMultiplayerRooms()).toEqual({ ok: true, rooms: [otherDevice] })
  })

  it('names Durable Object rooms by their 7 characters', () => {
    expect(isMpRoomCode('ABC2345')).toBe(true)
    for (const code of ['ABC234', 'ABC23456', 'abc2345', 'ABC-345', '']) expect(isMpRoomCode(code)).toBe(false)
    flags.mpRoomDo = true
    expect(mpRoomRoutes('abc 2345')).toBe(true)
    expect(mpRoomRoutes(undefined)).toBe(false)
    expect(mpRoomRoutesRequest('get_room', 'ABC2345')).toBe(true)
    expect(mpRoomRoutesRequest('enter_daily', 'ABC2345')).toBe(false)
    expect(MP_ROOM_ROUTED_ACTIONS).not.toContain('create_room')
    flags.mpRoomDo = false
    expect(mpRoomRoutes('ABC2345')).toBe(false)
  })
})

describe('whether a create reads the record of mp-api requests', () => {
  it('not with the switch off and no mark; yes with the switch on, or with the mark of the account', () => {
    expect(mpRoomCreateUsesRecord('user-1')).toBe(false)
    expect(mpRoomCreateUsesRecord(null)).toBe(false)
    flags.mpRoomDo = true
    expect(mpRoomCreateUsesRecord('user-1')).toBe(true)
    expect(mpRoomCreateUsesRecord(null)).toBe(false)
    flags.mpRoomDo = false
    markMpRoomCreateAsked('user-1')
    expect(storage.get(scopedStorageKey(MP_ROOM_CREATE_MARK_KEY, 'user-1'))).toBe('1')
    expect(mpRoomCreateUsesRecord('user-1')).toBe(true)
    // Per account.
    expect(mpRoomCreateUsesRecord('user-2')).toBe(false)
  })
})
