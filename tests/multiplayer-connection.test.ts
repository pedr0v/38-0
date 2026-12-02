// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MultiplayerSnapshot } from '../src/multiplayer'
import { connectMultiplayerRoom, multiplayerRequest } from '../src/multiplayerClient'
import { createMultiplayerDraftSync } from '../src/multiplayerDraftSync'
import { MULTIPLAYER_POLLING } from '../src/multiplayerPolling'
import {
  multiplayerMinPollIntervalMs,
  multiplayerPollFloorBaseMs,
} from '../supabase/functions/_shared/multiplayerPollCadence'

const supabaseMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  getSupabase: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: supabaseMocks.getSupabase,
}))

function liveSnapshot(status: MultiplayerSnapshot['room']['status'] = 'live'): MultiplayerSnapshot {
  return {
    room: {
      id: 'room-1',
      code: 'ABC123',
      visibility: 'private',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 4,
      status,
      seed: 123,
      host_player_id: 'p1',
      current_round: 1,
      live_state: null,
      settings: null,
      created_at: '2026-07-02T09:50:00.000Z',
      updated_at: '2026-07-02T10:00:00.000Z',
      started_at: '2026-07-02T09:55:00.000Z',
    },
    players: [],
  }
}

function requestCount(action: string): number {
  return supabaseMocks.invoke.mock.calls.filter(([, request]) => request.body.action === action).length
}

function connectionSupabase(
  onSubscribe?: (callback: (status: string) => void) => void,
  onRoomChanged?: (callback: () => void) => void,
) {
  const channel = {
    on: vi.fn((_kind: string, filter: { event: string }, callback: () => void) => {
      if (filter.event === 'room_changed') onRoomChanged?.(callback)
      return channel
    }),
    subscribe: vi.fn((callback: (status: string) => void) => {
      onSubscribe?.(callback)
      return channel
    }),
  }
  return {
    functions: { invoke: supabaseMocks.invoke },
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { user: { id: 'user-1' } } }, error: null })),
    },
    realtime: { setAuth: vi.fn(async () => undefined) },
    channel: vi.fn(() => channel),
    removeChannel: vi.fn(async () => undefined),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  supabaseMocks.invoke.mockReset().mockImplementation(async (_name: string, request: { body: { action: string } }) => {
    if (request.body.action === 'get_room') return { data: { ok: true, snapshot: liveSnapshot() }, error: null }
    if (request.body.action === 'list_chat') return { data: { ok: true, messages: [] }, error: null }
    return { data: { ok: true }, error: null }
  })
  supabaseMocks.getSupabase.mockReset().mockResolvedValue(connectionSupabase())
})

afterEach(() => {
  vi.mocked(Math.random).mockRestore()
  vi.useRealTimers()
})

describe('multiplayer room connection', () => {
  it('uses the server floor for room and chat safety polls', async () => {
    supabaseMocks.invoke.mockImplementation(async (_name: string, request: { body: { action: string } }) => {
      if (request.body.action === 'get_room') {
        return { data: { ok: true, snapshot: liveSnapshot(), minPollIntervalMs: 45_000 }, error: null }
      }
      if (request.body.action === 'list_chat') return { data: { ok: true, messages: [] }, error: null }
      return { data: { ok: true }, error: null }
    })
    const connection = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'ABC123',
      session: { playerId: 'p1', playerToken: 'token-1' },
      getCachedSnapshot: liveSnapshot,
    }, {
      onSnapshot: vi.fn(),
      onChat: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect({ room: requestCount('get_room'), chat: requestCount('list_chat') })
      .toEqual({ room: 1, chat: 1 })

    await vi.advanceTimersByTimeAsync(44_999)
    expect({ room: requestCount('get_room'), chat: requestCount('list_chat') })
      .toEqual({ room: 1, chat: 1 })
    await vi.advanceTimersByTimeAsync(1)
    expect({ room: requestCount('get_room'), chat: requestCount('list_chat') })
      .toEqual({ room: 2, chat: 2 })
    connection.dispose()
  })

  it('never lets a smaller server floor speed up local polling', async () => {
    supabaseMocks.invoke.mockImplementation(async (_name: string, request: { body: { action: string } }) => {
      if (request.body.action === 'get_room') {
        return { data: { ok: true, snapshot: liveSnapshot(), minPollIntervalMs: 5_000 }, error: null }
      }
      if (request.body.action === 'list_chat') return { data: { ok: true, messages: [] }, error: null }
      return { data: { ok: true }, error: null }
    })
    const connection = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'ABC123',
      getCachedSnapshot: liveSnapshot,
    }, { onSnapshot: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)

    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.criticalFallbackForegroundMs - 1)
    expect(requestCount('get_room')).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(requestCount('get_room')).toBe(2)
    connection.dispose()
  })

  it('keeps the current cadence when the server omits the floor', async () => {
    const connection = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'ABC123',
      getCachedSnapshot: liveSnapshot,
    }, {
      onSnapshot: vi.fn(),
      onChat: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)

    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.criticalFallbackForegroundMs)
    expect(requestCount('get_room')).toBe(2)
    expect(requestCount('list_chat')).toBe(1)
    await vi.advanceTimersByTimeAsync(
      MULTIPLAYER_POLLING.realtimeFallbackForegroundMs - MULTIPLAYER_POLLING.criticalFallbackForegroundMs,
    )
    expect(requestCount('list_chat')).toBe(2)
    connection.dispose()
  })

  it('keeps the last floor while a room reconnect request fails', async () => {
    supabaseMocks.invoke.mockImplementation(async (_name: string, request: { body: { action: string } }) => {
      if (request.body.action === 'get_room') {
        return { data: { ok: true, snapshot: liveSnapshot(), minPollIntervalMs: 45_000 }, error: null }
      }
      return { data: { ok: true }, error: null }
    })
    const first = await connectMultiplayerRoom({ roomId: 'room-1', code: 'KEEP01' }, { onSnapshot: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)
    first.dispose()

    supabaseMocks.invoke.mockImplementation(async (_name: string, request: { body: { action: string } }) => {
      if (request.body.action === 'get_room') {
        return { data: { ok: false, error: 'network unavailable' }, error: null }
      }
      return { data: { ok: true }, error: null }
    })
    supabaseMocks.invoke.mockClear()
    const second = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'KEEP01',
      getCachedSnapshot: liveSnapshot,
    }, { onSnapshot: vi.fn() })
    await vi.advanceTimersByTimeAsync(0)

    await vi.advanceTimersByTimeAsync(44_999)
    expect(requestCount('get_room')).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(requestCount('get_room')).toBe(2)
    second.dispose()
  })

  it('keeps the chat cursor inside one connection, so the next room reads its whole history', async () => {
    const chatReads: { code: string; chatCursor: unknown }[] = []
    const firstRoomMessage = {
      id: '10000000-0000-4000-8000-000000000001',
      room_id: 'room-a',
      player_id: 'p2',
      display_name: 'Rival',
      body: 'first room message',
      created_at: '2026-07-02T10:00:01.000Z',
    }
    supabaseMocks.invoke.mockImplementation(async (_name: string, request: { body: { action: string; code: string; chatCursor?: unknown } }) => {
      if (request.body.action === 'get_room') return { data: { ok: true, snapshot: liveSnapshot() }, error: null }
      if (request.body.action === 'list_chat') {
        chatReads.push({ code: request.body.code, chatCursor: request.body.chatCursor })
        const messages = request.body.code === 'CURSA1' && !request.body.chatCursor ? [firstRoomMessage] : []
        return { data: { ok: true, messages }, error: null }
      }
      return { data: { ok: true }, error: null }
    })
    const firstRoomChat = vi.fn()
    const first = await connectMultiplayerRoom({ roomId: 'room-a', code: 'CURSA1' }, { onSnapshot: vi.fn(), onChat: firstRoomChat })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.realtimeFallbackForegroundMs)
    first.dispose()

    const nextRoomChat = vi.fn()
    const next = await connectMultiplayerRoom({ roomId: 'room-b', code: 'CURSB2' }, { onSnapshot: vi.fn(), onChat: nextRoomChat })
    await vi.advanceTimersByTimeAsync(0)
    next.dispose()

    const firstRoomCursor = { id: firstRoomMessage.id, createdAt: firstRoomMessage.created_at }
    expect(chatReads).toEqual([
      { code: 'CURSA1', chatCursor: undefined },
      { code: 'CURSA1', chatCursor: firstRoomCursor },
      { code: 'CURSB2', chatCursor: undefined },
    ])
    expect(firstRoomChat.mock.calls).toEqual([[[firstRoomMessage], false], [[], true]])
    expect(nextRoomChat.mock.calls).toEqual([[[], false]])
  })

  // A Durable Object room says which lines it still has (onChatHistory, src/mpRoomTransport.ts) and
  // the chat drops the others. The legacy chat is read after a cursor: an answer holds only what is
  // new, so it must never be taken for the whole chat.
  it('never says which lines a legacy room still has: its chat only adds', async () => {
    const message = {
      id: '10000000-0000-4000-8000-000000000009',
      room_id: 'room-a',
      player_id: 'p2',
      display_name: 'Rival',
      body: 'a legacy line',
      created_at: '2026-07-02T10:00:01.000Z',
    }
    let chatReads = 0
    supabaseMocks.invoke.mockImplementation(async (_name: string, request: { body: { action: string; chatCursor?: unknown } }) => {
      if (request.body.action === 'get_room') return { data: { ok: true, snapshot: liveSnapshot() }, error: null }
      if (request.body.action === 'list_chat') {
        chatReads += 1
        return { data: { ok: true, messages: request.body.chatCursor ? [] : [message] }, error: null }
      }
      return { data: { ok: true }, error: null }
    })
    const onChat = vi.fn()
    const onChatHistory = vi.fn()
    const connection = await connectMultiplayerRoom({ roomId: 'room-a', code: 'CURSA1' }, { onSnapshot: vi.fn(), onChat, onChatHistory })
    await vi.advanceTimersByTimeAsync(0)
    // The history, then answers after the cursor with no line: a poll, a flush, a recover.
    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.realtimeFallbackForegroundMs)
    connection.flushChat()
    await vi.advanceTimersByTimeAsync(0)
    connection.recover()
    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.realtimeFallbackForegroundMs)
    connection.dispose()

    expect(chatReads).toBeGreaterThanOrEqual(3)
    expect(onChat.mock.calls[0]).toEqual([[message], false])
    expect(onChat.mock.calls.slice(1).every(([messages]) => messages.length === 0)).toBe(true)
    expect(onChatHistory).not.toHaveBeenCalled()
  })

  it('reports the connection request count with the presence beat', async () => {
    const connection = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'COUNT1',
      session: { playerId: 'p1', playerToken: 'token-1' },
    }, {
      onSnapshot: vi.fn(),
      onChat: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)

    const heartbeat = supabaseMocks.invoke.mock.calls.find(([, request]) => request.body.action === 'heartbeat')?.[1]
    expect(heartbeat?.body.clientRequestCount).toBe(3)
    connection.dispose()
  })

  it('debounces one resume gesture and suppresses calls after fresh successes', async () => {
    const connection = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'ABC123',
      session: { playerId: 'p1', playerToken: 'token-1' },
    }, {
      onSnapshot: vi.fn(),
      onChat: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)
    supabaseMocks.invoke.mockClear()

    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.resumeDebounceMs)
    expect(requestCount('get_room')).toBe(0)
    expect(requestCount('list_chat')).toBe(0)
    expect(requestCount('heartbeat')).toBe(0)

    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.resumeFreshnessMs)
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.resumeDebounceMs)
    expect(requestCount('get_room')).toBe(1)
    expect(requestCount('list_chat')).toBe(1)
    expect(requestCount('heartbeat')).toBe(1)
    connection.dispose()
  })

  it('recovers foreground requests and replaces the realtime channel on demand', async () => {
    let reportStatus: ((status: string) => void) | undefined
    const supabase = connectionSupabase((callback) => { reportStatus = callback })
    supabaseMocks.getSupabase.mockResolvedValue(supabase)
    const connection = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'ABC123',
      session: { playerId: 'p1', playerToken: 'token-1' },
    }, {
      onSnapshot: vi.fn(),
      onChat: vi.fn(),
    })
    reportStatus?.('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.resumeFreshnessMs)
    supabaseMocks.invoke.mockClear()

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    try {
      connection.recover()
      await vi.advanceTimersByTimeAsync(MULTIPLAYER_POLLING.resumeDebounceMs)

      expect(supabase.removeChannel).toHaveBeenCalledTimes(1)
      expect(supabase.channel).toHaveBeenCalledTimes(2)
      expect(requestCount('get_room')).toBe(1)
      expect(requestCount('list_chat')).toBe(1)
      expect(requestCount('heartbeat')).toBe(1)
    } finally {
      connection.dispose()
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    }
  })

  it('does not restart the heartbeat when the room status changes', async () => {
    let invalidateRoom: (() => void) | undefined
    let nextStatus: MultiplayerSnapshot['room']['status'] = 'live'
    supabaseMocks.getSupabase.mockResolvedValue(connectionSupabase(undefined, (callback) => {
      invalidateRoom = callback
    }))
    supabaseMocks.invoke.mockImplementation(async (_name: string, request: { body: { action: string } }) => {
      if (request.body.action === 'get_room') return { data: { ok: true, snapshot: liveSnapshot(nextStatus) }, error: null }
      if (request.body.action === 'list_chat') return { data: { ok: true, messages: [] }, error: null }
      return { data: { ok: true }, error: null }
    })
    const connection = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'ABC123',
      session: { playerId: 'p1', playerToken: 'token-1' },
    }, {
      onSnapshot: vi.fn(),
      onChat: vi.fn(),
    })
    await vi.advanceTimersByTimeAsync(0)
    supabaseMocks.invoke.mockClear()

    nextStatus = 'ready'
    invalidateRoom?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(requestCount('get_room')).toBe(1)
    expect(requestCount('heartbeat')).toBe(0)
    connection.dispose()
  })

  it('keeps the connected live-room request budget within one minute', async () => {
    let reportStatus: ((status: string) => void) | undefined
    supabaseMocks.getSupabase.mockResolvedValue(connectionSupabase((callback) => {
      reportStatus = callback
    }))
    const connection = await connectMultiplayerRoom({
      roomId: 'room-1',
      code: 'ABC123',
      session: { playerId: 'p1', playerToken: 'token-1' },
      getCachedSnapshot: liveSnapshot,
    }, {
      onSnapshot: vi.fn(),
      onChat: vi.fn(),
    })
    reportStatus?.('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(1_500)
    supabaseMocks.invoke.mockClear()

    await vi.advanceTimersByTimeAsync(60_000)
    expect({
      getRoom: requestCount('get_room'),
      listChat: requestCount('list_chat'),
      heartbeat: requestCount('heartbeat'),
    }).toEqual({ getRoom: 3, listChat: 0, heartbeat: 1 })
    connection.dispose()
  })

  it('does not retry a rate-limit response', async () => {
    supabaseMocks.invoke
      .mockResolvedValueOnce({ data: { ok: false, error: 'rate-limit' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true }, error: null })

    await expect(multiplayerRequest('confirm_draft', {
      code: 'ABC123',
      playerId: 'p1',
      playerToken: 'token-1',
    })).resolves.toMatchObject({ ok: false, error: 'rate-limit' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1)
  })

  it('retries a saved-seat join but does not retry a fresh join with an uncertain outcome', async () => {
    supabaseMocks.invoke
      .mockResolvedValueOnce({ data: { ok: false, error: 'network unavailable' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true }, error: null })

    await expect(multiplayerRequest('join_room', { code: 'ABC123' }))
      .resolves.toMatchObject({ ok: false, error: 'network unavailable' })
    expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1)

    supabaseMocks.invoke.mockReset()
    supabaseMocks.invoke
      .mockResolvedValueOnce({ data: { ok: false, error: 'network unavailable' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true }, error: null })
    const reconnect = multiplayerRequest('join_room', {
      code: 'ABC123',
      playerId: 'p1',
      playerToken: 'token-1',
    })
    await vi.advanceTimersByTimeAsync(450)

    await expect(reconnect).resolves.toMatchObject({ ok: true })
    expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2)
  })
})

describe('multiplayer server poll floor', () => {
  it.each([
    ['lobby', 1, 'player', 30_000],
    ['lobby', 2, 'player', 1_000],
    ['drafting', 2, 'player', 1_000],
    ['ready', 2, 'spectator', 1_000],
    ['live', 4, 'player', 10_000],
    ['finished', 4, 'spectator', 30_000],
  ] as const)('uses the current %s floor', (status, participants, audience, expected) => {
    expect(multiplayerPollFloorBaseMs(status, participants, audience)).toBe(expected)
  })

  it('applies the server multiplier without accepting a speed-up value', () => {
    expect(multiplayerMinPollIntervalMs('live', 4, 'player', 2.5)).toBe(25_000)
    expect(multiplayerMinPollIntervalMs('live', 4, 'player', 0.5)).toBe(10_000)
  })
})

describe('multiplayer draft sync', () => {
  it.each(['draft-abandoned', 'player-left', 'player-not-found', 'room-not-found', 'room-engine-version-mismatch'])(
    'stops sending progress after %s until a new session resets it', async (error) => {
      supabaseMocks.invoke.mockResolvedValue({ data: { ok: false, error }, error: null })
      const onError = vi.fn()
      const sync = createMultiplayerDraftSync({ code: 'ABC123', playerId: 'p1', playerToken: 'token', onError })
      sync.record(['p', 0, 0])
      expect(await sync.flush()).toBe(false)
      sync.record(['p', 1, 1])
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await sync.flush()).toBe(false)
      expect(requestCount('draft_progress')).toBe(1)
      expect(onError).toHaveBeenCalledOnce()
      sync.reset()
      supabaseMocks.invoke.mockResolvedValue({ data: { ok: true }, error: null })
      sync.record(['p', 0, 0])
      expect(await sync.flush()).toBe(true)
      expect(requestCount('draft_progress')).toBe(2)
    },
  )

  it('does not retry a rate limit immediately', async () => {
    supabaseMocks.invoke.mockResolvedValue({ data: { ok: false, error: 'rate-limit' }, error: null })
    const sync = createMultiplayerDraftSync({ code: 'ABC123', playerId: 'p1', playerToken: 'token' })
    sync.record(['p', 0, 0])
    expect(await sync.flush()).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(requestCount('draft_progress')).toBe(1)
    sync.reset()
  })

  it('retries temporary failures and preserves the pending picks', async () => {
    supabaseMocks.invoke.mockResolvedValueOnce({ data: { ok: false, error: 'temporary-error' }, error: null })
    const sync = createMultiplayerDraftSync({ code: 'ABC123', playerId: 'p1', playerToken: 'token' })
    sync.record(['p', 0, 0])
    const sent = sync.flush()
    await vi.advanceTimersByTimeAsync(701)
    expect(await sent).toBe(true)
    expect(requestCount('draft_progress')).toBe(2)
    expect(sync.operations()).toEqual([['p', 0, 0]])
    sync.reset()
  })

  it('sends one progress request for five picks recorded within 500 ms', async () => {
    const sync = createMultiplayerDraftSync({
      code: 'ABC123',
      playerId: 'p1',
      playerToken: 'token-1',
    })
    for (let index = 0; index < 5; index++) {
      sync.record(['p', index, index])
      if (index < 4) await vi.advanceTimersByTimeAsync(100)
    }

    expect(requestCount('draft_progress')).toBe(0)
    await vi.advanceTimersByTimeAsync(1_499)
    expect(requestCount('draft_progress')).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(requestCount('draft_progress')).toBe(1)
    const progressRequest = supabaseMocks.invoke.mock.calls.find(([, request]) => request.body.action === 'draft_progress')?.[1]
    expect(progressRequest.body).toMatchObject({
      picksCount: 5,
      draftOps: [
        ['p', 0, 0],
        ['p', 1, 1],
        ['p', 2, 2],
        ['p', 3, 3],
        ['p', 4, 4],
      ],
    })
    sync.reset()
  })

  it('sends the moves of a signed player with the signings, and counts only the signings', async () => {
    // "Drag to swap": ['s', fromSlot, toSlot] is an op of the ledger. It signs nobody, so the
    // picks count the room shows for the seat does not move with it.
    const sync = createMultiplayerDraftSync({ code: 'ABC123', playerId: 'p1', playerToken: 'token-1' })
    sync.record(['p', 0, 2])
    sync.record(['p', 1, 3])
    sync.record(['s', 2, 3])
    sync.record(['r'])
    sync.record(['s', 3, 2])
    expect(sync.operations()).toEqual([['p', 0, 2], ['p', 1, 3], ['s', 2, 3], ['r'], ['s', 3, 2]])
    await vi.advanceTimersByTimeAsync(1_500)
    expect(requestCount('draft_progress')).toBe(1)
    const progressRequest = supabaseMocks.invoke.mock.calls.find(([, request]) => request.body.action === 'draft_progress')?.[1]
    expect(progressRequest.body).toMatchObject({
      picksCount: 2,
      draftOps: [['p', 0, 2], ['p', 1, 3], ['s', 2, 3], ['r'], ['s', 3, 2]],
    })

    // A draft resumed from a ledger with moves in it sends nothing until the next op.
    sync.reset([['p', 0, 2], ['s', 2, 3]])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(requestCount('draft_progress')).toBe(1)
    sync.record(['s', 3, 2])
    await vi.advanceTimersByTimeAsync(1_500)
    expect(requestCount('draft_progress')).toBe(2)
    const resumed = supabaseMocks.invoke.mock.calls.filter(([, request]) => request.body.action === 'draft_progress')[1][1]
    expect(resumed.body).toMatchObject({ picksCount: 1, draftOps: [['p', 0, 2], ['s', 2, 3], ['s', 3, 2]] })
    sync.reset()
  })
})
