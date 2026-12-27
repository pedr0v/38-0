import { multiplayerRoomCatalogRevision } from '../src/multiplayerCatalog'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { XIEntry } from '../src/engine/sim'
import { MULTIPLAYER_TIMING, type MultiplayerSnapshot } from '../src/multiplayer'
import {
  multiplayerRequest,
  refreshMultiplayerRoom,
  transientFunctionError,
  watchMultiplayerRoom,
} from '../src/multiplayerClient'
import { LIVE_DRAFT_TIMING, LIVE_DRAFT_VERSION } from '../src/multiplayerLiveDraft'
import {
  MULTIPLAYER_POLLING,
  multiplayerNextDeadlineDelayMs,
  multiplayerRoomPhaseCritical,
  multiplayerSafetyPollBaseMs,
} from '../src/multiplayerPolling'
import { MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS } from '../supabase/functions/_shared/multiplayerDraftDeadline'
import { resetServerClock, serverClockOffsetMs } from '../src/serverClock'
import { engineSkew, resetEngineSkew } from '../src/engineSkew'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS } from '../src/engine/engineCompatibility'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { activeEngineVersion } from '../src/engineSchedule'
import { CLIENT_BUILD_ID } from '../src/clientBuild'

const engineIdentity = {
  // Informational: the version live now (before engine v8 starts, v7).
  engineVersion: activeEngineVersion(),
  engineFingerprint: ENGINE_FINGERPRINT,
  clientBuildId: CLIENT_BUILD_ID,
  clientPlatform: 'web',
  catalogRevisionProtocol: 1,
  catalogRevisionCapability: 'v8-league-positions',
  // Every revision this build reads (B and C); the single field above is B for older functions.
  catalogRevisionCapabilities: ['v8-league-positions', 'v8-bundesliga-history', 'v8-sudamericana-expansion', 'v8-bundesliga-positions'],
}

const supabaseMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  getSupabase: vi.fn(),
}))

// The realtime watcher only subscribes with a signed-in (non-anonymous) session; the private
// channel policy denies the anon role by design. Tests exercising the subscribe path mock a
// registered session.
const authenticatedAuth = () => ({
  getSession: vi.fn(async () => ({ data: { session: { user: { id: 'user-1' } } }, error: null })),
})

vi.mock('../src/lib/supabase', () => ({
  getSupabase: supabaseMocks.getSupabase,
}))

const xi: XIEntry[] = [
  { pos: 'GOL', name: 'Keeper', overall: 82 },
  { pos: 'LD', name: 'Right Back', overall: 82 },
  { pos: 'ZAG', name: 'Center Back 1', overall: 82 },
  { pos: 'ZAG', name: 'Center Back 2', overall: 82 },
  { pos: 'LE', name: 'Left Back', overall: 82 },
  { pos: 'VOL', name: 'Midfielder 1', overall: 82 },
  { pos: 'MEI', name: 'Midfielder 2', overall: 82 },
  { pos: 'MEI', name: 'Midfielder 3', overall: 82 },
  { pos: 'PD', name: 'Right Wing', overall: 82 },
  { pos: 'CA', name: 'Striker', overall: 82 },
  { pos: 'PE', name: 'Left Wing', overall: 82 },
]

function snapshot(): MultiplayerSnapshot {
  return {
    room: {
      id: 'room-1',
      code: 'ABC123',
      visibility: 'private',
      competition: 'worldcup',
      league: 'selecoes',
      mode: 'worldcup',
      capacity: 4,
      status: 'live',
      seed: 123,
      host_player_id: 'p1',
      current_round: 1,
      live_state: null,
      settings: null,
      created_at: '2026-07-02T09:50:00.000Z',
      updated_at: '2026-07-02T10:00:00.000Z',
      started_at: '2026-07-02T09:55:00.000Z',
    },
    players: [{
      id: 'p1',
      room_id: 'room-1',
      user_key: null,
      slot_number: 1,
      display_name: 'Host',
      draft_status: 'confirmed',
      picks_count: 11,
      average: 82,
      xi,
      confirmed_at: '2026-07-02T09:55:00.000Z',
      joined_at: '2026-07-02T09:50:00.000Z',
      last_seen_at: '2026-07-02T10:00:00.000Z',
    }],
  }
}

beforeEach(() => {
  resetServerClock()
  supabaseMocks.invoke.mockReset()
  supabaseMocks.getSupabase.mockResolvedValue({
    functions: {
      invoke: supabaseMocks.invoke,
    },
  })
})

describe('multiplayer client snapshots', () => {
  it('selects A only for an unpinned v8 draft and ignores a residual lobby pin', () => {
    const room = { ...snapshot().room, status: 'drafting' as const, engine_version: 8 }
    expect(multiplayerRoomCatalogRevision(room)).toBe('v8-legacy')
    expect(multiplayerRoomCatalogRevision({ ...room, engine_version: 7 })).toBeUndefined()
    expect(multiplayerRoomCatalogRevision({ ...room, catalogRevision: 'v8-fixture-b' })).toBe('v8-fixture-b')
    expect(multiplayerRoomCatalogRevision({ ...room, catalogRevision: 'not/a/revision' })).toBeNull()
    expect(multiplayerRoomCatalogRevision({ ...room, catalogRevisionUnavailable: true })).toBeNull()
    expect(multiplayerRoomCatalogRevision({
      ...room, status: 'lobby', catalogRevision: 'v8-fixture-b', catalogRevisionUnavailable: true,
    })).toBeUndefined()
  })

  it('asks for a fresh snapshot after an unavailable pinned read without sending the pin', async () => {
    const base = snapshot()
    const pinned = { ...base, room: { ...base.room, catalogRevision: 'v8-fixture-b' } }
    const recovered = structuredClone(pinned)
    supabaseMocks.invoke
      .mockResolvedValueOnce({ data: { ok: true, snapshot: pinned, snapshotVersion: 'v1:opaque' }, error: null })
      .mockResolvedValueOnce({ data: { ok: false, error: 'catalog-pool-unavailable' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, snapshot: recovered, snapshotVersion: 'v1:opaque' }, error: null })

    await expect(refreshMultiplayerRoom('ABC123')).resolves.toBe(pinned)
    await expect(refreshMultiplayerRoom('ABC123', pinned)).rejects.toThrow('catalog-pool-unavailable')
    await expect(refreshMultiplayerRoom('ABC123', pinned)).resolves.toBe(recovered)
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(2, 'multiplayer-room', {
      body: { action: 'get_room', code: 'ABC123', snapshotVersion: 'v1:opaque', ...engineIdentity },
      signal: expect.any(AbortSignal),
    })
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(3, 'multiplayer-room', {
      body: { action: 'get_room', code: 'ABC123', ...engineIdentity },
      signal: expect.any(AbortSignal),
    })
  })

  it('echoes the opaque server version token and keeps the cached snapshot on unchanged', async () => {
    const first = snapshot()
    supabaseMocks.invoke
      .mockResolvedValueOnce({ data: { ok: true, snapshot: first, snapshotVersion: 'v1:server-token-1' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, unchanged: true, snapshotVersion: 'v1:server-token-1' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, unchanged: true, snapshotVersion: 'v1:server-token-1' }, error: null })

    // First refresh has no token yet: full snapshot requested, server token remembered.
    await expect(refreshMultiplayerRoom('abc123')).resolves.toBe(first)
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(1, 'multiplayer-room', {
      body: { action: 'get_room', code: 'ABC123', ...engineIdentity },
      signal: expect.any(AbortSignal),
    })

    // The next polls echo the server token verbatim (the client never recomputes it) and an
    // `unchanged` response keeps both the snapshot object and its token.
    await expect(refreshMultiplayerRoom('abc123', first)).resolves.toBe(first)
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(2, 'multiplayer-room', {
      body: { action: 'get_room', code: 'ABC123', snapshotVersion: 'v1:server-token-1', ...engineIdentity },
      signal: expect.any(AbortSignal),
    })
    await expect(refreshMultiplayerRoom('abc123', first)).resolves.toBe(first)
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(3, 'multiplayer-room', {
      body: { action: 'get_room', code: 'ABC123', snapshotVersion: 'v1:server-token-1', ...engineIdentity },
      signal: expect.any(AbortSignal),
    })
  })

  it('adopts the token of a fresh snapshot and sends no token for cache without one', async () => {
    // Snapshots delivered by join/confirm responses carry no version token: the next get_room
    // goes without one (full snapshot), then adopts the token the server returns with it.
    const joined = snapshot()
    const fresh = snapshot()
    supabaseMocks.invoke
      .mockResolvedValueOnce({ data: { ok: true, snapshot: fresh, snapshotVersion: 'v1:server-token-2' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true, unchanged: true, snapshotVersion: 'v1:server-token-2' }, error: null })

    await expect(refreshMultiplayerRoom('abc123', joined)).resolves.toBe(fresh)
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(1, 'multiplayer-room', {
      body: { action: 'get_room', code: 'ABC123', ...engineIdentity },
      signal: expect.any(AbortSignal),
    })

    await expect(refreshMultiplayerRoom('abc123', fresh)).resolves.toBe(fresh)
    expect(supabaseMocks.invoke).toHaveBeenNthCalledWith(2, 'multiplayer-room', {
      body: { action: 'get_room', code: 'ABC123', snapshotVersion: 'v1:server-token-2', ...engineIdentity },
      signal: expect.any(AbortSignal),
    })
  })

  it('requests a full snapshot when there is no cached marker', async () => {
    const next = snapshot()
    supabaseMocks.invoke.mockResolvedValue({ data: { ok: true, snapshot: next }, error: null })

    await expect(refreshMultiplayerRoom('abc123')).resolves.toBe(next)
    expect(supabaseMocks.invoke).toHaveBeenCalledWith('multiplayer-room', {
      body: {
        action: 'get_room',
        code: 'ABC123',
        ...engineIdentity,
      },
      signal: expect.any(AbortSignal),
    })
  })

  it('retries draft initialization but stops on a rate-limit response', async () => {
    supabaseMocks.invoke
      .mockResolvedValueOnce({ data: { ok: false, error: 'draft-initializing' }, error: null })
      .mockResolvedValueOnce({ data: { ok: false, error: 'rate-limit' }, error: null })
      .mockResolvedValueOnce({ data: { ok: true }, error: null })

    const res = await multiplayerRequest('confirm_draft', {
      code: 'ABC123',
      playerId: 'p1',
      playerToken: 'token-1',
    })

    expect(res).toMatchObject({ ok: false, error: 'rate-limit' })
    expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2)
  }, 15_000)

  it('notes server time from successful and structured HTTP-error responses', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000)
    const httpError = new Error('Edge Function returned a non-2xx status code') as Error & { context: Response }
    httpError.context = new Response(JSON.stringify({
      ok: false,
      error: 'rate-limit',
      serverTime: new Date(16_000).toISOString(),
    }), {
      status: 429,
      headers: { 'Content-Type': 'application/json' },
    })
    supabaseMocks.invoke
      .mockResolvedValueOnce({
        data: { ok: true, serverTime: new Date(15_000).toISOString() },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: httpError })

    try {
      await expect(multiplayerRequest('list_public')).resolves.toMatchObject({ ok: true })
      expect(serverClockOffsetMs()).toBe(5_000)

      resetServerClock()
      await expect(multiplayerRequest('list_public')).resolves.toMatchObject({ ok: false, error: 'rate-limit' })
      expect(serverClockOffsetMs()).toBe(6_000)
    } finally {
      resetServerClock()
      now.mockRestore()
    }
  })

  it('learns the server engine identity from successful and structured HTTP-error responses', async () => {
    const otherFingerprint = 'a'.repeat(64)
    const httpError = new Error('Edge Function returned a non-2xx status code') as Error & { context: Response }
    httpError.context = new Response(JSON.stringify({
      ok: false,
      error: 'rate-limit',
      engineVersion: ENGINE_VERSION,
      engineFingerprint: otherFingerprint,
    }), { status: 429, headers: { 'Content-Type': 'application/json' } })
    const staleBuildHttpError = new Error('Edge Function returned a non-2xx status code') as Error & { context: Response }
    staleBuildHttpError.context = new Response(JSON.stringify({
      ok: false,
      error: 'client-build-stale',
      engineVersion: ENGINE_VERSION,
      engineFingerprint: ENGINE_FINGERPRINT,
      clientBuildId: '2026-08-08.2',
    }), { status: 409, headers: { 'Content-Type': 'application/json' } })

    try {
      // Agreement is silence: the gate must stay open when the server matches this build.
      supabaseMocks.invoke.mockResolvedValueOnce({
        data: {
          ok: true,
          engineVersion: ENGINE_VERSION,
          engineFingerprint: ENGINE_FINGERPRINT,
          clientBuildId: CLIENT_BUILD_ID,
        },
        error: null,
      })
      await multiplayerRequest('list_public')
      expect(engineSkew()).toBeNull()

      // The immediately previous production fingerprint is an explicit rollout bridge. It is
      // accepted only while this release crosses the function/front-end deployment window.
      expect(MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS).toContain('689cafa007d8a738eda66dd0878833dbf445388a7e7a286cfc5d114c91975ee5')
      for (const fingerprint of MULTIPLAYER_ROLLOUT_ENGINE_FINGERPRINTS) {
        resetEngineSkew()
        supabaseMocks.invoke.mockResolvedValueOnce({
          data: {
            ok: true,
            engineVersion: ENGINE_VERSION,
            engineFingerprint: fingerprint,
            clientBuildId: CLIENT_BUILD_ID,
          },
          error: null,
        })
        await multiplayerRequest('list_public')
        expect(engineSkew()).toBeNull()
      }

      // UI-only releases can share both engine fields. The server build stamp is authoritative,
      // so a different frontend identity still blocks gameplay and requires a cache-busted reload.
      resetEngineSkew()
      supabaseMocks.invoke.mockResolvedValueOnce({
        data: {
          ok: true,
          engineVersion: ENGINE_VERSION,
          engineFingerprint: ENGINE_FINGERPRINT,
          clientBuildId: '2026-08-08.0',
        },
        error: null,
      })
      await multiplayerRequest('list_public')
      expect(engineSkew()).toBe('client-build-stale')

      // A server that bumped its build but still lists this one keeps the client in: the client
      // applies the same allow-list rule the server gate uses.
      resetEngineSkew()
      supabaseMocks.invoke.mockResolvedValueOnce({
        data: {
          ok: true,
          engineVersion: ENGINE_VERSION,
          engineFingerprint: ENGINE_FINGERPRINT,
          clientBuildId: '2099-01-01.1',
          acceptedClientBuildIds: ['2099-01-01.1', CLIENT_BUILD_ID],
        },
        error: null,
      })
      await multiplayerRequest('list_public')
      expect(engineSkew()).toBeNull()

      // Once the server drops this build from the list, the client is stale.
      supabaseMocks.invoke.mockResolvedValueOnce({
        data: {
          ok: true,
          engineVersion: ENGINE_VERSION,
          engineFingerprint: ENGINE_FINGERPRINT,
          clientBuildId: '2099-01-01.1',
          acceptedClientBuildIds: ['2099-01-01.1'],
        },
        error: null,
      })
      await multiplayerRequest('list_public')
      expect(engineSkew()).toBe('client-build-stale')

      // The same identity is learned from a server-rejected mutation, so the client can turn the
      // alert action into a cache-busted reload instead of retrying the incompatible request.
      resetEngineSkew()
      supabaseMocks.invoke.mockResolvedValueOnce({ data: null, error: staleBuildHttpError })
      await expect(multiplayerRequest('create_room')).resolves.toMatchObject({
        ok: false,
        error: 'client-build-stale',
      })
      expect(engineSkew()).toBe('client-build-stale')

      // A newer server is the ordinary stale-client case.
      resetEngineSkew()
      supabaseMocks.invoke.mockResolvedValueOnce({
        data: { ok: true, engineVersion: ENGINE_VERSION + 1, engineFingerprint: otherFingerprint },
        error: null,
      })
      await multiplayerRequest('list_public')
      expect(engineSkew()).toBe('client-behind')

      // A server below the versions this build plays means a deploy is half-done or rolling back.
      resetEngineSkew()
      supabaseMocks.invoke.mockResolvedValueOnce({
        data: { ok: true, engineVersion: PREVIOUS_ENGINE_VERSION - 1, engineFingerprint: otherFingerprint },
        error: null,
      })
      await multiplayerRequest('list_public')
      expect(engineSkew()).toBe('client-ahead')

      // The eve of a version: the server plays the previous one, which this build plays too.
      resetEngineSkew()
      supabaseMocks.invoke.mockResolvedValueOnce({
        data: { ok: true, engineVersion: PREVIOUS_ENGINE_VERSION, engineFingerprint: ENGINE_FINGERPRINT },
        error: null,
      })
      await multiplayerRequest('list_public')
      expect(engineSkew()).toBeNull()

      // Same version, different content: the skew ENGINE_VERSION alone cannot see. Captured here
      // from the error branch, proving a rejected request still teaches the client.
      resetEngineSkew()
      supabaseMocks.invoke.mockResolvedValueOnce({ data: null, error: httpError })
      await expect(multiplayerRequest('list_public')).resolves.toMatchObject({ ok: false })
      expect(engineSkew()).toBe('content-drift')

      // A function deployed before the piggyback existed must read as "no opinion", not as skew,
      // or every client blocks itself the moment the order of deploy and push is imperfect.
      resetEngineSkew()
      supabaseMocks.invoke.mockResolvedValueOnce({ data: { ok: true }, error: null })
      await multiplayerRequest('list_public')
      expect(engineSkew()).toBeNull()
    } finally {
      resetEngineSkew()
    }
  })

  it('classifies restore retry errors without treating terminal room outcomes as transient', () => {
    expect(transientFunctionError('request-timeout')).toBe(true)
    expect(transientFunctionError('network unavailable')).toBe(true)
    expect(transientFunctionError('rate-limit')).toBe(false)
    expect(transientFunctionError('too many requests')).toBe(false)
    expect(transientFunctionError('room-not-found')).toBe(false)
    expect(transientFunctionError('join-limit-active')).toBe(false)
    expect(transientFunctionError('client-build-stale')).toBe(false)
    expect(transientFunctionError('room-full')).toBe(false)
  })

  it('uses fast critical safety polls and schedules a resubscribe after channel errors', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    vi.spyOn(Math, 'random').mockReturnValue(0)
    let reportStatus: ((status: string) => void) | undefined
    const channel = {
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn((callback: (status: string) => void) => {
        reportStatus = callback
        return channel
      }),
    }
    supabaseMocks.invoke.mockResolvedValue({ data: { ok: true, snapshot: snapshot() }, error: null })
    supabaseMocks.getSupabase.mockResolvedValue({
      functions: { invoke: supabaseMocks.invoke },
      auth: authenticatedAuth(),
      realtime: { setAuth: vi.fn(async () => undefined) },
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(async () => undefined),
    })
    const statusChanges: boolean[] = []
    const delays = () => setTimeoutSpy.mock.calls.map((call) => call[1])

    // The cached snapshot is a live room, so the watcher is in a critical phase throughout.
    const stop = await watchMultiplayerRoom(
      'room-1',
      'ABC123',
      vi.fn(),
      vi.fn(),
      () => snapshot(),
      undefined,
      (connected) => statusChanges.push(connected),
    )
    expect(statusChanges).toEqual([false])
    reportStatus?.('CHANNEL_ERROR')
    expect(statusChanges).toEqual([false])
    // Fast critical fallback poll, then the resubscribe retry.
    expect(delays().slice(-2)).toEqual([10_000, 5_000])

    reportStatus?.('SUBSCRIBED')
    expect(statusChanges).toEqual([false, true])
    // Connected critical safety poll, then the reconcile invalidation cooldown.
    expect(delays().slice(-2)).toEqual([20_000, 1_500])

    reportStatus?.('CHANNEL_ERROR')
    expect(statusChanges).toEqual([false, true, false])
    expect(delays().slice(-2)).toEqual([10_000, 5_000])

    stop()
    setTimeoutSpy.mockRestore()
    vi.mocked(Math.random).mockRestore()
  })

  it('re-subscribes to the invalidation channel after a channel error', async () => {
    vi.useFakeTimers()
    try {
      let reportStatus: ((status: string) => void) | undefined
      const channel = {
        on: vi.fn().mockReturnThis(),
        subscribe: vi.fn((callback: (status: string) => void) => {
          reportStatus = callback
          return channel
        }),
      }
      const channelFactory = vi.fn(() => channel)
      const removeChannel = vi.fn(async () => undefined)
      supabaseMocks.invoke.mockResolvedValue({ data: { ok: true, snapshot: snapshot() }, error: null })
      supabaseMocks.getSupabase.mockResolvedValue({
        functions: { invoke: supabaseMocks.invoke },
        auth: authenticatedAuth(),
        realtime: { setAuth: vi.fn(async () => undefined) },
        channel: channelFactory,
        removeChannel,
      })

      const stop = await watchMultiplayerRoom('room-1', 'ABC123', vi.fn())
      expect(channelFactory).toHaveBeenCalledTimes(1)

      reportStatus?.('CHANNEL_ERROR')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(removeChannel).toHaveBeenCalledTimes(1)
      expect(channelFactory).toHaveBeenCalledTimes(2)

      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('never opens the private channel for anonymous spectators and schedules no retries', async () => {
    // The broadcast policy only authorizes `authenticated` (by design): an anonymous subscribe
    // can never succeed and would only spam the Realtime error panel via the retry backoff.
    vi.useFakeTimers()
    try {
      const channelFactory = vi.fn()
      const setAuth = vi.fn(async () => undefined)
      supabaseMocks.invoke.mockResolvedValue({ data: { ok: true, snapshot: snapshot() }, error: null })
      supabaseMocks.getSupabase.mockResolvedValue({
        functions: { invoke: supabaseMocks.invoke },
        auth: { getSession: vi.fn(async () => ({ data: { session: null }, error: null })) },
        realtime: { setAuth },
        channel: channelFactory,
        removeChannel: vi.fn(async () => undefined),
      })
      const statusChanges: boolean[] = []

      const stop = await watchMultiplayerRoom(
        'room-1',
        'ABC123',
        vi.fn(),
        vi.fn(),
        undefined,
        undefined,
        (connected) => statusChanges.push(connected),
      )
      expect(channelFactory).not.toHaveBeenCalled()
      expect(setAuth).not.toHaveBeenCalled()
      expect(statusChanges).toEqual([false])

      // Well past the max resubscribe backoff: still no subscribe attempt, polling covers.
      await vi.advanceTimersByTimeAsync(120_000)
      expect(channelFactory).not.toHaveBeenCalled()
      expect(setAuth).not.toHaveBeenCalled()

      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('fully disposes the watcher after two consecutive room-not-found polls', async () => {
    // The server prunes finished rooms ~5 min after the result: orphan result-screen tabs must
    // stop polling and re-subscribing a room that no longer exists.
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      const channel = {
        on: vi.fn().mockReturnThis(),
        subscribe: vi.fn((callback: (status: string) => void) => {
          callback('SUBSCRIBED')
          return channel
        }),
      }
      const removeChannel = vi.fn(async () => undefined)
      supabaseMocks.invoke.mockResolvedValue({ data: { ok: false, error: 'room-not-found' }, error: null })
      supabaseMocks.getSupabase.mockResolvedValue({
        functions: { invoke: supabaseMocks.invoke },
        auth: authenticatedAuth(),
        realtime: { setAuth: vi.fn(async () => undefined) },
        channel: vi.fn(() => channel),
        removeChannel,
      })
      const statusChanges: boolean[] = []

      const stop = await watchMultiplayerRoom(
        'room-1',
        'ABC123',
        vi.fn(),
        vi.fn(),
        undefined,
        undefined,
        (connected) => statusChanges.push(connected),
      )
      // First poll fails, the post-subscribe reconcile (or safety poll) confirms: two strikes.
      await vi.advanceTimersByTimeAsync(300_000)
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2)
      expect(removeChannel).toHaveBeenCalledTimes(1)
      expect(statusChanges).toEqual([false, true, false])

      // Dead watcher: no more polls, no resubscribe retries, ever.
      await vi.advanceTimersByTimeAsync(600_000)
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2)
      expect(channel.subscribe).toHaveBeenCalledTimes(1)

      stop()
    } finally {
      vi.mocked(Math.random).mockRestore()
      vi.useRealTimers()
    }
  })

  it('disposes on the first room-not-found once the cached room is already finished', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      const finished = snapshot()
      finished.room = { ...finished.room, status: 'finished' }
      supabaseMocks.invoke.mockResolvedValue({ data: { ok: false, error: 'room-not-found' }, error: null })
      supabaseMocks.getSupabase.mockResolvedValue({
        functions: { invoke: supabaseMocks.invoke },
        auth: authenticatedAuth(),
        realtime: { setAuth: vi.fn(async () => undefined) },
        channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() })),
        removeChannel: vi.fn(async () => undefined),
      })

      const stop = await watchMultiplayerRoom('room-1', 'ABC123', vi.fn(), vi.fn(), () => finished)
      await vi.waitFor(() => expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1))

      // A finished room that disappeared was pruned, not glitched: one strike is enough.
      await vi.advanceTimersByTimeAsync(600_000)
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1)

      stop()
    } finally {
      vi.mocked(Math.random).mockRestore()
      vi.useRealTimers()
    }
  })

  it('survives a single transient room-not-found on a live room', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      const removeChannel = vi.fn(async () => undefined)
      supabaseMocks.invoke
        .mockResolvedValueOnce({ data: { ok: false, error: 'room-not-found' }, error: null })
        .mockResolvedValue({ data: { ok: true, snapshot: snapshot() }, error: null })
      supabaseMocks.getSupabase.mockResolvedValue({
        functions: { invoke: supabaseMocks.invoke },
        auth: authenticatedAuth(),
        realtime: { setAuth: vi.fn(async () => undefined) },
        channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn().mockReturnThis() })),
        removeChannel,
      })

      const stop = await watchMultiplayerRoom('room-1', 'ABC123', vi.fn(), vi.fn())
      await vi.waitFor(() => expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1))

      // The next poll succeeds and resets the streak: the watcher keeps polling normally.
      await vi.advanceTimersByTimeAsync(300_000)
      const afterRecovery = supabaseMocks.invoke.mock.calls.length
      expect(afterRecovery).toBeGreaterThan(2)
      await vi.advanceTimersByTimeAsync(300_000)
      expect(supabaseMocks.invoke.mock.calls.length).toBeGreaterThan(afterRecovery)
      expect(removeChannel).not.toHaveBeenCalled()

      stop()
    } finally {
      vi.mocked(Math.random).mockRestore()
      vi.useRealTimers()
    }
  })

  it('gives Realtime up after 15 straight failures without ever subscribing, keeping polling', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    try {
      const channel = {
        on: vi.fn().mockReturnThis(),
        subscribe: vi.fn((callback: (status: string) => void) => {
          callback('CHANNEL_ERROR')
          return channel
        }),
      }
      supabaseMocks.invoke.mockResolvedValue({ data: { ok: true, snapshot: snapshot() }, error: null })
      supabaseMocks.getSupabase.mockResolvedValue({
        functions: { invoke: supabaseMocks.invoke },
        auth: authenticatedAuth(),
        realtime: { setAuth: vi.fn(async () => undefined) },
        channel: vi.fn(() => channel),
        removeChannel: vi.fn(async () => undefined),
      })

      const stop = await watchMultiplayerRoom('room-1', 'ABC123', vi.fn())
      // Backoff for 15 retries totals ~12 minutes; run well past it.
      for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(60_000)
      // Initial subscribe + 15 capped retries, then silence.
      expect(channel.subscribe).toHaveBeenCalledTimes(16)

      const pollsAtGiveUp = supabaseMocks.invoke.mock.calls.length
      await vi.advanceTimersByTimeAsync(600_000)
      expect(channel.subscribe).toHaveBeenCalledTimes(16)
      // Polling is unaffected by the Realtime give-up.
      expect(supabaseMocks.invoke.mock.calls.length).toBeGreaterThan(pollsAtGiveUp)

      stop()
    } finally {
      vi.mocked(Math.random).mockRestore()
      vi.useRealTimers()
    }
  })

  it('runs one follow-up snapshot refresh when an invalidation lands during an older request', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0)
    let invalidateRoom: (() => void) | undefined
    let resolveFirst!: (value: { data: { ok: true; snapshot: MultiplayerSnapshot }; error: null }) => void
    const firstResponse = new Promise<{ data: { ok: true; snapshot: MultiplayerSnapshot }; error: null }>((resolve) => {
      resolveFirst = resolve
    })
    const firstSnapshot = snapshot()
    const nextSnapshot = snapshot()
    nextSnapshot.room = { ...nextSnapshot.room, status: 'finished', updated_at: '2026-07-02T10:01:00.000Z' }
    const channel = {
      on: vi.fn((_kind: string, filter: { event: string }, callback: () => void) => {
        if (filter.event === 'room_changed') invalidateRoom = callback
        return channel
      }),
      subscribe: vi.fn().mockReturnThis(),
    }
    supabaseMocks.invoke
      .mockImplementationOnce(() => firstResponse)
      .mockResolvedValueOnce({ data: { ok: true, snapshot: nextSnapshot }, error: null })
    supabaseMocks.getSupabase.mockResolvedValue({
      functions: { invoke: supabaseMocks.invoke },
      auth: authenticatedAuth(),
      realtime: { setAuth: vi.fn(async () => undefined) },
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(async () => undefined),
    })
    const onChange = vi.fn()

    try {
      const stop = await watchMultiplayerRoom('room-1', 'ABC123', onChange)
      await vi.waitFor(() => expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1))
      invalidateRoom?.()
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1)

      resolveFirst({ data: { ok: true, snapshot: firstSnapshot }, error: null })
      await vi.waitFor(() => expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(nextSnapshot))
      stop()
    } finally {
      vi.mocked(Math.random).mockRestore()
      vi.useRealTimers()
    }
  })

  it('fetches kickoff promptly when its notification follows the simulation claim', async () => {
    vi.useFakeTimers()
    let invalidateRoom: (() => void) | undefined
    const ready = snapshot()
    ready.room = { ...ready.room, status: 'ready' }
    const channel = {
      on: vi.fn((_kind: string, filter: { event: string }, callback: () => void) => {
        if (filter.event === 'room_changed') invalidateRoom = callback
        return channel
      }),
      subscribe: vi.fn().mockReturnThis(),
    }
    supabaseMocks.invoke.mockResolvedValue({ data: { ok: true, snapshot: ready }, error: null })
    supabaseMocks.getSupabase.mockResolvedValue({
      functions: { invoke: supabaseMocks.invoke }, auth: authenticatedAuth(),
      realtime: { setAuth: vi.fn(async () => undefined) },
      channel: vi.fn(() => channel), removeChannel: vi.fn(async () => undefined),
    })
    try {
      const stop = await watchMultiplayerRoom('room-1', 'ABC123', vi.fn(), vi.fn(), () => ready)
      await vi.waitFor(() => expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1))
      invalidateRoom?.() // simulation claim
      await vi.advanceTimersByTimeAsync(0)
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2)
      invalidateRoom?.() // kickoff, inside the cooldown
      invalidateRoom?.() // duplicate notification stays coalesced
      await vi.advanceTimersByTimeAsync(250)
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(3)
      stop()
    } finally { vi.useRealTimers() }
  })

  it('throttles room and chat broadcasts with immediate and trailing refreshes', async () => {
    vi.useFakeTimers()
    let invalidateRoom: (() => void) | undefined
    let invalidateChat: (() => void) | undefined
    const channel = {
      on: vi.fn((_kind: string, filter: { event: string }, callback: () => void) => {
        if (filter.event === 'room_changed') invalidateRoom = callback
        if (filter.event === 'chat_changed') invalidateChat = callback
        return channel
      }),
      subscribe: vi.fn().mockReturnThis(),
    }
    supabaseMocks.invoke.mockResolvedValue({ data: { ok: true, snapshot: snapshot() }, error: null })
    supabaseMocks.getSupabase.mockResolvedValue({
      functions: { invoke: supabaseMocks.invoke },
      auth: authenticatedAuth(),
      realtime: { setAuth: vi.fn(async () => undefined) },
      channel: vi.fn(() => channel),
      removeChannel: vi.fn(async () => undefined),
    })
    const onChatChange = vi.fn()

    try {
      const stop = await watchMultiplayerRoom('room-1', 'ABC123', vi.fn(), vi.fn(), undefined, onChatChange)
      await vi.waitFor(() => expect(supabaseMocks.invoke).toHaveBeenCalledTimes(1))

      invalidateRoom?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2)
      invalidateRoom?.()
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2)

      invalidateChat?.()
      expect(onChatChange).toHaveBeenCalledTimes(1)
      invalidateChat?.()
      expect(onChatChange).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(1_499)
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(2)
      expect(onChatChange).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(supabaseMocks.invoke).toHaveBeenCalledTimes(3)
      expect(onChatChange).toHaveBeenCalledTimes(2)

      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('covers connected and fallback safety polling for normal visible and hidden rooms', () => {
    expect(multiplayerSafetyPollBaseMs(false, false)).toBe(30_000)
    expect(multiplayerSafetyPollBaseMs(false, true)).toBe(120_000)
    expect(multiplayerSafetyPollBaseMs(true, false)).toBe(240_000)
    expect(multiplayerSafetyPollBaseMs(true, true)).toBe(300_000)
  })

  it('polls fast in transition-critical phases and stays sparse in the background', () => {
    expect(multiplayerRoomPhaseCritical({ status: 'drafting' })).toBe(true)
    expect(multiplayerRoomPhaseCritical({ status: 'ready' })).toBe(true)
    expect(multiplayerRoomPhaseCritical({ status: 'live' })).toBe(true)
    expect(multiplayerRoomPhaseCritical({ status: 'lobby' })).toBe(false)
    expect(multiplayerRoomPhaseCritical({ status: 'finished' })).toBe(false)
    expect(multiplayerRoomPhaseCritical(null)).toBe(false)

    expect(multiplayerSafetyPollBaseMs(false, false, true)).toBe(10_000)
    expect(multiplayerSafetyPollBaseMs(true, false, true)).toBe(20_000)
    expect(multiplayerSafetyPollBaseMs(false, true, true)).toBe(120_000)
    expect(multiplayerSafetyPollBaseMs(true, true, true)).toBe(300_000)
  })

  it('targets one poll right past the next server transition deadline', () => {
    const updatedAt = '2026-07-02T10:00:00.000Z'
    const base = Date.parse(updatedAt)

    // Round-start deadline (ready): updated_at + 20s, polled with a 1s epsilon.
    expect(multiplayerNextDeadlineDelayMs({ status: 'ready', updated_at: updatedAt }, base + 10_000)).toBe(11_000)
    // Right past the deadline the poll stays immediate so the first request kicks the round off.
    expect(multiplayerNextDeadlineDelayMs({ status: 'ready', updated_at: updatedAt }, base + 25_000)).toBe(1_000)
    // Long past the deadline the targeted poll hands back to the base cadence.
    expect(multiplayerNextDeadlineDelayMs({ status: 'ready', updated_at: updatedAt }, base + 51_001)).toBeNull()

    // Lobby countdown (lobbyReadyAt + 5min).
    expect(multiplayerNextDeadlineDelayMs(
      { status: 'lobby', settings: { lobbyReadyAt: '2026-07-02T09:56:00.000Z' } },
      base,
    )).toBe(61_000)

    // Stable phases have no deadline to chase.
    expect(multiplayerNextDeadlineDelayMs({ status: 'live', updated_at: updatedAt }, base)).toBeNull()
    expect(multiplayerNextDeadlineDelayMs({ status: 'lobby', settings: null }, base)).toBeNull()
    expect(multiplayerNextDeadlineDelayMs(null, base)).toBeNull()
  })

  // The server sweeps the seats that did not confirm a grace after the draft deadline
  // (_shared/multiplayerDraftDeadline.ts): that is the first moment a request settles the room, so
  // the targeted poll of a room in the draft goes right after it, not right after the deadline.
  it('targets the poll of a room in the draft right past the end of the confirmation grace', () => {
    const base = Date.parse('2026-07-02T10:00:00.000Z')
    const draft = MULTIPLAYER_TIMING.draftTimeoutMs
    const sweep = draft + MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS
    const epsilon = MULTIPLAYER_POLLING.deadlinePollEpsilonMs
    const drafting = (startedMsAgo: number) => ({ status: 'drafting', started_at: new Date(base - startedMsAgo).toISOString() })
    // One minute before the deadline: deadline + grace + epsilon from now.
    expect(multiplayerNextDeadlineDelayMs(drafting(draft - 60_000), base)).toBe(60_000 + MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS + epsilon)
    expect(multiplayerNextDeadlineDelayMs(drafting(draft - 60_000), base)).toBe(71_000)
    // At the deadline and inside the grace the poll still waits for the end of the grace.
    expect(multiplayerNextDeadlineDelayMs(drafting(draft), base)).toBe(MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS + epsilon)
    expect(multiplayerNextDeadlineDelayMs(drafting(sweep - 2_500), base)).toBe(2_500 + epsilon)
    // Right past it the poll is immediate, then hands back to the base cadence as before.
    expect(multiplayerNextDeadlineDelayMs(drafting(sweep), base)).toBe(MULTIPLAYER_POLLING.minimumDelayMs)
    expect(multiplayerNextDeadlineDelayMs(drafting(sweep + MULTIPLAYER_POLLING.deadlinePollGraceMs), base)).toBe(MULTIPLAYER_POLLING.minimumDelayMs)
    expect(multiplayerNextDeadlineDelayMs(drafting(sweep + MULTIPLAYER_POLLING.deadlinePollGraceMs + 1), base)).toBeNull()
  })

  it('gives a live draft room no confirmation grace: the poll goes right past its own hard stop', () => {
    const base = Date.parse('2026-07-02T10:00:00.000Z')
    const liveDraft = (startedMsAgo: number) => ({
      status: 'drafting', competition: 'weekend', settings: { liveDraft: LIVE_DRAFT_VERSION }, started_at: new Date(base - startedMsAgo).toISOString(),
    })
    expect(multiplayerNextDeadlineDelayMs(liveDraft(LIVE_DRAFT_TIMING.draftTimeoutMs - 60_000), base)).toBe(61_000)
    expect(multiplayerNextDeadlineDelayMs(liveDraft(LIVE_DRAFT_TIMING.draftTimeoutMs), base)).toBe(MULTIPLAYER_POLLING.minimumDelayMs)
  })
})
