import { describe, expect, it, vi } from 'vitest'

import {
  assertRoomSessionPlayerActive,
  isQueueRoom,
  liveBroadcastExpired,
  liveReadyExpired,
  loadRoomSession,
  multiplayerRoomTokenHash,
  settleRoomSession,
  snapshotNeedsCleanup,
  type RoomSessionDb,
  type RoomSessionRow,
} from '../supabase/functions/_shared/multiplayerRoomSession'
import { MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS, multiplayerDraftSweepAfterMs } from '../supabase/functions/_shared/multiplayerDraftDeadline'

const NOW = Date.parse('2026-09-02T12:00:00.000Z')
const FRESH = new Date(NOW - 10_000).toISOString()
const STALE = new Date(NOW - 10 * 60_000).toISOString()

function room(overrides: RoomSessionRow = {}): RoomSessionRow {
  return {
    id: 'room-1',
    code: 'ABC123',
    capacity: 2,
    status: 'lobby',
    engine_version: 1,
    host_player_id: 'player-1',
    settings: { lobbyReadyAt: FRESH },
    updated_at: FRESH,
    ...overrides,
  }
}

function player(id: string, overrides: RoomSessionRow = {}): RoomSessionRow {
  return {
    id,
    room_id: 'room-1',
    slot_number: id === 'player-1' ? 1 : 2,
    auth_user_id: `user-${id}`,
    guest_token_hash: '',
    draft_status: 'joined',
    is_cpu: false,
    is_member: false,
    joined_at: FRESH,
    last_seen_at: FRESH,
    ...overrides,
  }
}

function fakeDb(input: {
  room?: RoomSessionRow
  fullRoom?: RoomSessionRow
  players?: RoomSessionRow[]
  reconciledRoom?: RoomSessionRow
  readFrames?: RoomSessionDb['readFrames']
}) {
  const calls = { readRoom: 0, readPlayers: 0, readFrames: 0, reconcile: 0, close: 0 }
  const loadedRoom = input.room ?? room()
  const loadedPlayers = input.players ?? [player('player-1'), player('player-2')]
  const db: RoomSessionDb = {
    async readRoom(_code, options) {
      calls.readRoom += 1
      return { room: options.lean ? loadedRoom : input.fullRoom ?? loadedRoom, players: loadedPlayers }
    },
    async readPlayers() {
      calls.readPlayers += 1
      return loadedPlayers
    },
    async readFrames(userIds) {
      calls.readFrames += 1
      return input.readFrames ? input.readFrames(userIds) : new Map()
    },
    async reconcile() {
      calls.reconcile += 1
      return input.reconciledRoom ?? loadedRoom
    },
    async closeIncompatibleRoom() {
      calls.close += 1
    },
  }
  return { db, calls }
}

async function spectatorRead(
  db: RoomSessionDb,
  clientSnapshotVersion: string,
  serverSnapshotVersion: string,
) {
  const session = await loadRoomSession(db, 'ABC123', { lean: true })
  const cleanup = { now: NOW }
  if (clientSnapshotVersion === serverSnapshotVersion && !snapshotNeedsCleanup(session, cleanup)) {
    return { unchanged: true, snapshotVersion: serverSnapshotVersion }
  }
  const fullSession = await loadRoomSession(db, 'ABC123')
  return { session: await settleRoomSession(db, fullSession, { cleanup }) }
}

describe('multiplayer room session', () => {
  it('preserves compatible existing rooms during the v7 release', async () => {
    const { db, calls } = fakeDb({ room: room({ engine_version: 6, status: 'live' }) })
    const loaded = await loadRoomSession(db, 'ABC123', { engineVersion: 7, compatibleEngineVersions: [6] })
    expect(loaded.room.engine_version).toBe(6)
    expect(loaded.room.status).toBe('live')
    expect(calls.close).toBe(0)
  })
  it('does not treat arbitrary versions as compatible', async () => {
    const { db, calls } = fakeDb({ room: room({ engine_version: 8 }) })
    await expect(loadRoomSession(db, 'ABC123', { engineVersion: 7, compatibleEngineVersions: [6] })).rejects.toThrow('room-engine-version-mismatch')
    expect(calls.close).toBe(1)
  })

  it('loads a fresh lobby in one room read without reconciliation', async () => {
    const { db, calls } = fakeDb({})

    const loaded = await loadRoomSession(db, 'ABC123')
    const session = await settleRoomSession(db, loaded, { cleanup: { now: NOW } })

    expect(session.room.code).toBe('ABC123')
    expect(calls.readRoom).toBe(1)
    expect(calls.reconcile).toBe(0)
  })

  it('reconciles one stale lobby and keeps the RPC room row', async () => {
    const stalePlayers = [player('player-1', { last_seen_at: STALE }), player('player-2')]
    const reconciledRoom = room({ host_player_id: 'player-2', updated_at: new Date(NOW).toISOString() })
    const { db, calls } = fakeDb({ players: stalePlayers, reconciledRoom })
    const loaded = await loadRoomSession(db, 'ABC123')

    const settled = await settleRoomSession(db, loaded, { cleanup: { now: NOW } })

    expect(calls.readRoom).toBe(1)
    expect(calls.reconcile).toBe(1)
    expect(settled.room).toBe(reconciledRoom)
  })

  it('resolves player tokens and enforces the authenticated owner', async () => {
    const token = 'player-secret'
    const tokenHash = await multiplayerRoomTokenHash(token)
    const players = [player('player-1', {
      auth_user_id: 'user-1',
      guest_token_hash: tokenHash,
    })]
    const { db } = fakeDb({ players })

    const tokenSession = await loadRoomSession(db, 'ABC123', {
      playerId: 'player-1',
      playerToken: token,
      requirePlayer: true,
    })
    expect(tokenSession.player?.id).toBe('player-1')

    const ownerSession = await loadRoomSession(db, 'ABC123', {
      playerId: 'player-1',
      playerToken: token,
      authUserId: 'user-1',
      requirePlayer: true,
    })
    expect(ownerSession.player?.auth_user_id).toBe('user-1')

    await expect(loadRoomSession(db, 'ABC123', {
      playerId: 'player-1',
      playerToken: token,
      authUserId: 'user-2',
      requirePlayer: true,
    })).rejects.toThrow('session-owner-mismatch')
  })

  it('keeps player-left and draft-abandoned session errors distinct', () => {
    const activeRoom = room({ capacity: 2, status: 'ready' })

    expect(() => assertRoomSessionPlayerActive(
      player('player-1', { draft_status: 'left', slot_number: 1 }),
      activeRoom,
    )).toThrow('player-left')
    expect(() => assertRoomSessionPlayerActive(
      player('player-1', { draft_status: 'left', slot_number: 3 }),
      activeRoom,
    )).toThrow('draft-abandoned')
  })

  it('returns unchanged after one read while a live broadcast runs', async () => {
    const liveRoom = room({
      status: 'live',
      current_round: 1,
      settings: {},
      live_created_at: new Date(NOW - 10_000).toISOString(),
      live_speed: 'normal',
    })
    const livePlayers = [
      player('player-1', { draft_status: 'confirmed' }),
      player('player-2', { draft_status: 'confirmed' }),
    ]
    const { db, calls } = fakeDb({
      room: liveRoom,
      fullRoom: room({
        status: 'live',
        current_round: 1,
        settings: {},
        live_state: { createdAt: liveRoom.live_created_at, speed: 'normal' },
      }),
      players: livePlayers,
    })

    const result = await spectatorRead(db, 'v1:match', 'v1:match')

    expect(result).toEqual({ unchanged: true, snapshotVersion: 'v1:match' })
    expect(calls.readRoom).toBe(1)
    expect(calls.reconcile).toBe(0)
  })

  // After the broadcast, the lean read projects the live_state fields of the ready merge
  // (live_ready, live_advancing, live_eliminated, live_complete, live_champion). The settle runs
  // only when the merge would add a seat to the ready set.
  function readyWindowRoom(createdAgoMs: number, ready: string[], extra: RoomSessionRow = {}) {
    const createdAt = new Date(NOW - createdAgoMs).toISOString()
    const lean = room({
      status: 'live',
      current_round: 1,
      settings: {},
      live_created_at: createdAt,
      live_speed: 'normal',
      live_ready: ready,
      live_advancing: extra.advancingPlayerIds ?? null,
      live_eliminated: extra.eliminatedPlayerIds ?? null,
      live_complete: extra.tournamentComplete ?? null,
      live_champion: extra.championPlayerId ?? null,
    })
    const full = room({
      status: 'live',
      current_round: 1,
      settings: {},
      live_state: { createdAt, speed: 'normal', readyPlayerIds: ready, ...extra },
    })
    return { lean, full }
  }
  const confirmedPair = (overrides: RoomSessionRow = {}) => [
    player('player-1', { draft_status: 'confirmed' }),
    player('player-2', { draft_status: 'confirmed', ...overrides }),
  ]
  // Normal speed: the 90-minute broadcast lasts 21.6 s, the ready window 20 s more.
  const READY_WINDOW = 30_000
  const READY_EXPIRED = 50_000

  it('keeps the unchanged answer in the ready window while nobody has to be marked ready', async () => {
    const { lean, full } = readyWindowRoom(READY_WINDOW, ['player-1'])
    const { db, calls } = fakeDb({ room: lean, fullRoom: full, players: confirmedPair() })

    expect(await spectatorRead(db, 'v1:match', 'v1:match')).toEqual({ unchanged: true, snapshotVersion: 'v1:match' })
    expect(calls.readRoom).toBe(1)
    expect(calls.reconcile).toBe(0)
    // The full row reaches the same verdict: a ready click does not settle either.
    expect(snapshotNeedsCleanup({ room: full, players: confirmedPair() }, { now: NOW })).toBe(false)
  })

  it('settles in the ready window when an active seat went stale or idle and is not ready', async () => {
    for (const absent of [{ last_seen_at: STALE }, { presence_idle: true }]) {
      const { lean, full } = readyWindowRoom(READY_WINDOW, ['player-1'])
      const { db, calls } = fakeDb({ room: lean, fullRoom: full, players: confirmedPair(absent) })

      await spectatorRead(db, 'v1:match', 'v1:match')

      expect(calls.readRoom).toBe(2)
      expect(calls.reconcile).toBe(1)
    }
    // Once that seat is in the ready set, there is nothing left to merge.
    const { lean } = readyWindowRoom(READY_WINDOW, ['player-1', 'player-2'])
    expect(snapshotNeedsCleanup({ room: lean, players: confirmedPair({ presence_idle: true }) }, { now: NOW })).toBe(false)
  })

  it('settles in the ready window when a confirmed seat is out of the tournament and not ready', () => {
    const cases: RoomSessionRow[] = [
      { eliminatedPlayerIds: ['player-2'] },
      { advancingPlayerIds: ['player-1'] },
      { tournamentComplete: true, championPlayerId: 'player-1' },
    ]
    for (const extra of cases) {
      const { lean, full } = readyWindowRoom(READY_WINDOW, ['player-1'], extra)
      expect(snapshotNeedsCleanup({ room: lean, players: confirmedPair() }, { now: NOW })).toBe(true)
      expect(snapshotNeedsCleanup({ room: full, players: confirmedPair() }, { now: NOW })).toBe(true)
      const merged = readyWindowRoom(READY_WINDOW, ['player-1', 'player-2'], extra)
      expect(snapshotNeedsCleanup({ room: merged.lean, players: confirmedPair() }, { now: NOW })).toBe(false)
      expect(snapshotNeedsCleanup({ room: merged.full, players: confirmedPair() }, { now: NOW })).toBe(false)
    }
  })

  it('settles after the ready timeout until every confirmed seat is ready', async () => {
    const { lean, full } = readyWindowRoom(READY_EXPIRED, ['player-1'])
    const { db, calls } = fakeDb({ room: lean, fullRoom: full, players: confirmedPair() })

    await spectatorRead(db, 'v1:match', 'v1:match')

    expect(calls.readRoom).toBe(2)
    expect(calls.reconcile).toBe(1)
    const done = readyWindowRoom(READY_EXPIRED, ['player-1', 'player-2'])
    expect(snapshotNeedsCleanup({ room: done.lean, players: confirmedPair() }, { now: NOW })).toBe(false)
  })

  it('takes the full path after the broadcast when the lean read has no ready projection', async () => {
    const liveRoom = room({
      status: 'live',
      current_round: 1,
      settings: {},
      live_created_at: new Date(NOW - READY_WINDOW).toISOString(),
      live_speed: 'normal',
    })
    const { db, calls } = fakeDb({
      room: liveRoom,
      fullRoom: room({
        status: 'live',
        current_round: 1,
        settings: {},
        live_state: { createdAt: liveRoom.live_created_at, speed: 'normal', readyPlayerIds: ['player-1'], eliminatedPlayerIds: ['player-2'] },
      }),
      players: confirmedPair(),
    })

    await spectatorRead(db, 'v1:match', 'v1:match')

    expect(calls.readRoom).toBe(2)
    expect(calls.reconcile).toBe(1)
  })

  // The broadcast of a round ends at its longest match time plus its stoppage time (holdMs). The
  // lean read projects both, so a poll or a ready click between the last minute and the end of the
  // stoppage time is not sent to the settle path, which would find the broadcast still on.
  it('counts the stoppage time and the match length of the round in the lean timer', async () => {
    // Normal speed: 90 minutes last 21.6 s, 120 minutes 28.8 s.
    const leanAt = (elapsedMs: number, extra: RoomSessionRow) => room({
      status: 'live',
      current_round: 1,
      settings: {},
      live_created_at: new Date(NOW - elapsedMs).toISOString(),
      live_speed: 'normal',
      live_ready: [],
      ...extra,
    })
    const fullAt = (elapsedMs: number, extra: RoomSessionRow) => room({
      status: 'live',
      current_round: 1,
      settings: {},
      live_state: { createdAt: new Date(NOW - elapsedMs).toISOString(), speed: 'normal', readyPlayerIds: [], ...extra },
    })
    // 23 s into a 90-minute round with 4 s of stoppage time: the broadcast ends at 25.6 s.
    expect(liveBroadcastExpired(leanAt(23_000, { live_duration: 90, live_hold: 4_000 }), { now: NOW })).toBe(false)
    expect(liveBroadcastExpired(fullAt(23_000, { duration: 90, holdMs: 4_000 }), { now: NOW })).toBe(false)
    expect(liveBroadcastExpired(leanAt(26_000, { live_duration: 90, live_hold: 4_000 }), { now: NOW })).toBe(true)
    expect(liveBroadcastExpired(fullAt(26_000, { duration: 90, holdMs: 4_000 }), { now: NOW })).toBe(true)
    // 25 s into a round with extra time.
    expect(liveBroadcastExpired(leanAt(25_000, { live_duration: 120, live_hold: 0 }), { now: NOW })).toBe(false)
    expect(liveBroadcastExpired(leanAt(29_000, { live_duration: 120, live_hold: 0 }), { now: NOW })).toBe(true)
    // The ready timeout starts at the same end.
    expect(liveReadyExpired(leanAt(44_000, { live_duration: 90, live_hold: 4_000 }), { now: NOW })).toBe(false)
    expect(liveReadyExpired(leanAt(46_000, { live_duration: 90, live_hold: 4_000 }), { now: NOW })).toBe(true)
    // A lean row without the two projections keeps the 90-minute timer, as before.
    expect(liveBroadcastExpired(leanAt(23_000, {}), { now: NOW })).toBe(true)
    // A stoppage time that is not a whole number counts as none, as in the full row.
    expect(liveBroadcastExpired(leanAt(23_000, { live_duration: 90, live_hold: '4000' }), { now: NOW })).toBe(true)
    expect(liveBroadcastExpired(fullAt(23_000, { duration: 90, holdMs: '4000' }), { now: NOW })).toBe(true)

    // A poll in the stoppage time: one read, no settle, although a seat is out of the tournament.
    const lean = leanAt(23_000, { live_duration: 90, live_hold: 4_000, live_eliminated: ['player-2'] })
    const { db, calls } = fakeDb({
      room: lean,
      fullRoom: fullAt(23_000, { duration: 90, holdMs: 4_000, eliminatedPlayerIds: ['player-2'] }),
      players: confirmedPair(),
    })
    expect(await spectatorRead(db, 'v1:match', 'v1:match')).toEqual({ unchanged: true, snapshotVersion: 'v1:match' })
    expect(calls.readRoom).toBe(1)
    expect(calls.reconcile).toBe(0)
  })

  // The fixtures are not in the lean read. Their extra time and shootout can only make the
  // broadcast longer than the round's own length says, so the lean timer never ends after the full one.
  it('never ends the lean timer after the full one', () => {
    const fixtures = [
      { duration: 90 },
      { duration: 120, broadcastDuration: 140, shootout: [{}, {}, {}, {}, {}] },
    ]
    for (const duration of [undefined, 90, 120, 140, 300]) {
      for (const holdMs of [undefined, 0, 2_600, 500_000]) {
        for (let elapsedMs = 15_000; elapsedMs <= 70_000; elapsedMs += 500) {
          const createdAt = new Date(NOW - elapsedMs).toISOString()
          const lean = room({ status: 'live', live_created_at: createdAt, live_speed: 'normal', live_duration: duration ?? null, live_hold: holdMs ?? null })
          const full = room({ status: 'live', live_state: { createdAt, speed: 'normal', duration, holdMs, fixtures } })
          const label = `${duration}/${holdMs}/${elapsedMs}`
          if (liveBroadcastExpired(full, { now: NOW })) expect(liveBroadcastExpired(lean, { now: NOW }), label).toBe(true)
          if (liveReadyExpired(full, { now: NOW })) expect(liveReadyExpired(lean, { now: NOW }), label).toBe(true)
        }
      }
    }
  })

  it('reconciles a live room when projected createdAt is invalid', async () => {
    const liveRoom = room({
      status: 'live',
      current_round: 1,
      settings: {},
      live_created_at: 'invalid',
      live_speed: 'normal',
    })
    const livePlayers = [
      player('player-1', { draft_status: 'confirmed' }),
      player('player-2', { draft_status: 'confirmed' }),
    ]
    const { db, calls } = fakeDb({
      room: liveRoom,
      fullRoom: room({
        status: 'live',
        current_round: 1,
        settings: {},
        live_state: { createdAt: 'invalid', speed: 'normal' },
      }),
      players: livePlayers,
    })

    await spectatorRead(db, 'v1:match', 'v1:match')

    expect(calls.readRoom).toBe(2)
    expect(calls.reconcile).toBe(1)
  })

  it('treats a frame read failure as an empty frame map', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { db, calls } = fakeDb({
      players: [player('player-1', { auth_user_id: 'user-1', is_member: true })],
      readFrames: async () => { throw new Error('frames-unavailable') },
    })

    const session = await loadRoomSession(db, 'ABC123', { includeFrames: true })

    expect(calls.readFrames).toBe(1)
    expect(session.players[0].equipped_frame_key).toBe('member')
    expect(consoleError).toHaveBeenCalledWith(
      'multiplayer-player-frames-read-failed',
      expect.objectContaining({ message: 'frames-unavailable' }),
    )
    consoleError.mockRestore()
  })
})

it('immediately settles ready Weekend rooms while ordinary rooms keep their start timeout', () => {
  const players = [player('player-1', { draft_status: 'confirmed' })]
  const ready = room({ status: 'ready', updated_at: new Date(NOW).toISOString() })
  expect(snapshotNeedsCleanup({ room: ready, players }, { now: NOW })).toBe(false)
  expect(snapshotNeedsCleanup({ room: { ...ready, competition: 'weekend' }, players }, { now: NOW })).toBe(true)
})

it('treats the Weekend League and the daily Arena as queue rooms without a host', () => {
  const ready = room({ status: 'ready', updated_at: new Date(NOW).toISOString() })
  const arena = { ...ready, settings: { dailyChallenge: { key: 'multi-daily:2026-10-08' } } }
  expect(isQueueRoom(ready)).toBe(false)
  expect(isQueueRoom({ ...ready, competition: 'weekend' })).toBe(true)
  expect(isQueueRoom(arena)).toBe(true)
  expect(snapshotNeedsCleanup({ room: arena, players: [player('player-1', { draft_status: 'confirmed' })] }, { now: NOW })).toBe(true)
})

describe('live draft room timers', () => {
  const PRIVATE_DRAFT_TIMEOUT_MS = 3 * 60 * 1000
  const drafting = (settings: RoomSessionRow, startedMsAgo: number) => room({
    status: 'drafting',
    competition: 'weekend',
    host_player_id: null,
    settings,
    started_at: new Date(NOW - startedMsAgo).toISOString(),
  })
  const draftingPlayers = [
    player('player-1', { draft_status: 'drafting' }),
    player('player-2', { draft_status: 'drafting' }),
  ]

  it('keeps a live draft room drafting at 3:01', () => {
    const live = drafting({ liveDraft: 1, stars: true }, 3 * 60 * 1000 + 1000)
    expect(snapshotNeedsCleanup(
      { room: live, players: draftingPlayers },
      { now: NOW, draftTimeoutMs: PRIVATE_DRAFT_TIMEOUT_MS },
    )).toBe(false)
  })

  // A private draft is swept a grace after its deadline (_shared/multiplayerDraftDeadline.ts): the
  // app confirms an unfinished draft by itself at zero, and that confirmation must find the seat.
  it('expires a private Weekend draft when the grace after its 3 minutes is over, not at 3:01', () => {
    const needsCleanup = (startedMsAgo: number) => snapshotNeedsCleanup(
      { room: drafting({ stars: true }, startedMsAgo), players: draftingPlayers },
      { now: NOW, draftTimeoutMs: PRIVATE_DRAFT_TIMEOUT_MS },
    )
    expect(needsCleanup(PRIVATE_DRAFT_TIMEOUT_MS)).toBe(false)
    expect(needsCleanup(PRIVATE_DRAFT_TIMEOUT_MS + 1000)).toBe(false)
    expect(needsCleanup(PRIVATE_DRAFT_TIMEOUT_MS + MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS - 1)).toBe(false)
    expect(needsCleanup(PRIVATE_DRAFT_TIMEOUT_MS + MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS)).toBe(true)
  })

  // No grace there: the server builds every XI of a live draft, so no confirmation is on its way.
  it('expires a live draft room at its own hard stop, to the millisecond', () => {
    const needsCleanup = (startedMsAgo: number) => snapshotNeedsCleanup(
      { room: drafting({ liveDraft: 1 }, startedMsAgo), players: draftingPlayers },
      { now: NOW, draftTimeoutMs: PRIVATE_DRAFT_TIMEOUT_MS },
    )
    expect(needsCleanup(9 * 60 * 1000 - 1)).toBe(false)
    expect(needsCleanup(9 * 60 * 1000)).toBe(true)
  })

  it('does not run the draft timeout path for a live room past the private deadline and its grace, so nobody is marked left', async () => {
    const settleAt = async (settings: RoomSessionRow, startedMsAgo: number) => {
      const { db, calls } = fakeDb({ room: drafting(settings, startedMsAgo), players: draftingPlayers })
      const finalizeExpiredDraft = vi.fn(async (current: RoomSessionRow) => ({ room: current }))
      const session = await loadRoomSession(db, 'ABC123')
      await settleRoomSession(db, session, {
        cleanup: { now: NOW, draftTimeoutMs: PRIVATE_DRAFT_TIMEOUT_MS },
        finalizeExpiredDraft,
      })
      return { calls, finalizeExpiredDraft }
    }
    const sweepAfterMs = PRIVATE_DRAFT_TIMEOUT_MS + MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS

    const live = await settleAt({ liveDraft: 1 }, sweepAfterMs + 1000)
    expect(live.calls.reconcile).toBe(0)
    expect(live.finalizeExpiredDraft).not.toHaveBeenCalled()

    // A private draft inside the grace: no request settles the room yet.
    const inGrace = await settleAt({}, sweepAfterMs - 1)
    expect(inGrace.calls.reconcile).toBe(0)
    expect(inGrace.finalizeExpiredDraft).not.toHaveBeenCalled()

    const privateDraft = await settleAt({}, sweepAfterMs)
    expect(privateDraft.calls.reconcile).toBe(1)
    expect(privateDraft.finalizeExpiredDraft).toHaveBeenCalledTimes(1)
  })
})

describe('the sweep of a private draft (multiplayerDraftDeadline)', () => {
  it('waits the grace after the deadline of a private draft and none after a live draft', () => {
    expect(MULTIPLAYER_DRAFT_CONFIRM_GRACE_MS).toBe(10_000)
    expect(multiplayerDraftSweepAfterMs(180_000, false)).toBe(190_000)
    expect(multiplayerDraftSweepAfterMs(60_000, false)).toBe(70_000)
    expect(multiplayerDraftSweepAfterMs(540_000, true)).toBe(540_000)
  })

  // The files of the engine bundle feed ENGINE_FINGERPRINT: a server rule that changes there forces
  // a coordinated deploy of the functions and the front end. This one stays out of that graph.
  it('imports nothing and is not imported by the engine bundle graph', async () => {
    const { readFileSync } = await import('node:fs')
    const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
    expect(read('supabase/functions/_shared/multiplayerDraftDeadline.ts')).not.toMatch(/^\s*(import|export \* from|export \{[^}]*\} from)\b/m)
    for (const path of [
      'src/multiplayer.ts',
      'src/multiplayerLive.ts',
      'src/multiplayerLiveDraft.ts',
      'supabase/functions/_shared/engineBundle.entry.ts',
    ]) {
      expect(read(path), path).not.toContain('multiplayerDraftDeadline')
    }
  })
})
