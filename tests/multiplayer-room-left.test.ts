// @vitest-environment jsdom
// multiplayer_room_left (PostHog only, src/multiplayerRoomLeft.ts): the phase of a room in
// progress, the fixed properties of the event, what each seat may send, and the pagehide beacon.
// tests/multiplayer-screen.test.tsx covers the ways out of the screen itself.
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MultiplayerLiveState, MultiplayerRoom } from '../src/multiplayer'
import type { MultiplayerRoomLeftSeat } from '../src/multiplayerRoomLeft'

const KEY = 'phc_roomLeftTest1234567890'

function liveState(overrides: Partial<MultiplayerLiveState> = {}): MultiplayerLiveState {
  return {
    roundNumber: 2,
    label: 'Round 2',
    createdAt: '2026-07-02T10:00:00.000Z',
    status: 'complete',
    speed: 'normal',
    fixtures: [],
    readyPlayerIds: [],
    ...overrides,
  } as MultiplayerLiveState
}

function room(overrides: Partial<MultiplayerRoom> = {}): MultiplayerRoom {
  return {
    id: '0190b7a2-aaaa-7bbb-8ccc-0123456789ab',
    code: 'ABC123',
    visibility: 'private',
    competition: 'worldcup',
    capacity: 4,
    status: 'live',
    host_player_id: 'p1',
    started_at: '2026-07-02T09:55:00.000Z',
    created_at: '2026-07-02T09:50:00.000Z',
    live_state: liveState({ phase: 'groups' }),
    ...overrides,
  } as MultiplayerRoom
}

function seat(overrides: Partial<MultiplayerRoomLeftSeat> = {}): MultiplayerRoomLeftSeat {
  return {
    room: room(),
    me: { id: 'p2' },
    spectating: false,
    participantRole: 'guest',
    humanCount: 3,
    cpuCount: 1,
    campaignOver: false,
    ...overrides,
  }
}

async function loadModules() {
  const posthog = await import('../src/posthog')
  const roomLeft = await import('../src/multiplayerRoomLeft')
  posthog.resetPosthogForTests()
  roomLeft.resetMultiplayerRoomLeftForTests()
  return { posthog, roomLeft }
}

// A new page of the same device: fresh modules, the same localStorage.
async function loadModulesKeepingStore() {
  const posthog = await import('../src/posthog')
  const roomLeft = await import('../src/multiplayerRoomLeft')
  posthog.resetPosthogForTests()
  return { posthog, roomLeft }
}

function roomLeftCalls(posthog: typeof import('../src/posthog')) {
  return posthog.posthogQueueForTests().flatMap((call) =>
    call.kind === 'capture' && call.event === 'multiplayer_room_left' ? [call] : [])
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  localStorage.clear()
  sessionStorage.clear()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('multiplayerRoomPhase', () => {
  it('names the phase of a room between its start and its end, and nothing outside it', async () => {
    const { roomLeft } = await loadModules()
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'lobby', live_state: null }))).toBeNull()
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'drafting', live_state: null }))).toBe('draft')
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'ready', live_state: null }))).toBe('pre_kickoff')
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'live', live_state: liveState({ phase: 'league' }) }))).toBe('league')
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'ready', live_state: liveState({ phase: 'groups' }) }))).toBe('groups')
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'live', live_state: liveState({ phase: 'knockout' }) }))).toBe('knockout')
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'live', live_state: liveState() }))).toBe('matches')
    // The last round was played: the room has ended even before its status says so.
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'live', live_state: liveState({ phase: 'finished' }) }))).toBeNull()
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'ready', live_state: liveState({ phase: 'knockout', tournamentComplete: true }) }))).toBeNull()
    expect(roomLeft.multiplayerRoomPhase(room({ status: 'finished' }))).toBeNull()
  })
})

describe('multiplayerSeatLossExit', () => {
  it('maps the refusals of the seat to fixed ways out', async () => {
    const { roomLeft } = await loadModules()
    expect(roomLeft.multiplayerSeatLossExit('room-not-found')).toBe('room_gone')
    expect(roomLeft.multiplayerSeatLossExit('room-engine-version-mismatch')).toBe('room_closed_by_update')
    expect(roomLeft.multiplayerSeatLossExit('draft-abandoned')).toBe('draft_abandoned')
    expect(roomLeft.multiplayerSeatLossExit('player-left')).toBe('seat_lost')
    expect(roomLeft.multiplayerSeatLossExit('player-not-found')).toBe('seat_lost')
  })
})

describe('multiplayerRoomLeftProperties', () => {
  it('sends fixed values and counts, never an id, a code or a name', async () => {
    const { roomLeft } = await loadModules()
    const now = Date.parse('2026-07-02T10:05:00.000Z')
    const properties = roomLeft.multiplayerRoomLeftProperties(seat(), 'page_closed', now)
    expect(properties).toEqual({
      phase: 'groups',
      exit: 'page_closed',
      seat_kept: true,
      room_kind: 'private',
      visibility: 'private',
      competition: 'worldcup',
      capacity: 4,
      participant_role: 'guest',
      human_count: 3,
      cpu_count: 1,
      campaign_over: false,
      since_start_msec: 10 * 60 * 1000,
    })
    const text = JSON.stringify(properties)
    expect(text).not.toContain('ABC123')
    expect(text).not.toContain('0190b7a2')
    expect(text).not.toContain('p2')
  })

  it('keeps the seat only for the ways out the player can come back from', async () => {
    const { roomLeft } = await loadModules()
    const kept = roomLeft.MULTIPLAYER_ROOM_EXITS.filter((exit) => roomLeft.multiplayerRoomLeftProperties(seat(), exit)?.seat_kept)
    expect(kept).toEqual(['left_kept_seat', 'navigated_away', 'account_changed', 'page_closed'])
  })

  it('sends nothing for a spectator, a lobby or a room that ended', async () => {
    const { roomLeft } = await loadModules()
    expect(roomLeft.multiplayerRoomLeftProperties(seat({ spectating: true }), 'navigated_away')).toBeNull()
    expect(roomLeft.multiplayerRoomLeftProperties(seat({ room: room({ status: 'lobby', live_state: null }) }), 'abandoned')).toBeNull()
    expect(roomLeft.multiplayerRoomLeftProperties(seat({ room: room({ status: 'finished' }) }), 'page_closed')).toBeNull()
  })
})

describe('trackMultiplayerRoomLeft', () => {
  it('sends one way out that kept the seat per room and seat, also after a reload of the page', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog, roomLeft } = await loadModules()
    expect(roomLeft.trackMultiplayerRoomLeft(seat(), 'page_closed', { beacon: true })).toBe(true)
    expect(roomLeft.trackMultiplayerRoomLeft(seat(), 'navigated_away')).toBe(false)
    expect(roomLeftCalls(posthog)).toHaveLength(1)
    expect(roomLeftCalls(posthog)[0]).toMatchObject({ properties: { exit: 'page_closed', phase: 'groups' }, beacon: true })

    // A new page of the same device: the seat already sent its event.
    vi.resetModules()
    const again = await import('../src/multiplayerRoomLeft')
    const posthogAgain = await import('../src/posthog')
    posthogAgain.resetPosthogForTests()
    expect(again.multiplayerRoomLeftSent(room().id, 'p2')).toBe(true)
    expect(again.trackMultiplayerRoomLeft(seat(), 'left_kept_seat')).toBe(false)
    // Another seat, or the same seat in another room, sends its own.
    expect(again.trackMultiplayerRoomLeft(seat({ me: { id: 'p3' } }), 'left_kept_seat')).toBe(true)
    expect(again.trackMultiplayerRoomLeft(seat({ room: room({ id: 'other-room' }) }), 'left_kept_seat')).toBe(true)
    expect(roomLeftCalls(posthogAgain)).toHaveLength(2)
    expect(localStorage.getItem('38-0:mp-room-left:v1')).not.toBeNull()
  })

  it('sends the way out that gave the seat up after one that kept it, and nothing after that', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { roomLeft } = await loadModules()
    expect(roomLeft.trackMultiplayerRoomLeft(seat({ room: room({ status: 'drafting', live_state: null }) }), 'page_closed')).toBe(true)

    // The page after the reload: the seat is abandoned in the knockout.
    vi.resetModules()
    const second = await loadModulesKeepingStore()
    const knockout = seat({ room: room({ live_state: liveState({ phase: 'knockout' }) }) })
    expect(second.roomLeft.trackMultiplayerRoomLeft(knockout, 'abandoned')).toBe(true)
    expect(roomLeftCalls(second.posthog).map((call) => call.properties)).toEqual([
      expect.objectContaining({ exit: 'abandoned', phase: 'knockout', seat_kept: false }),
    ])
    for (const exit of second.roomLeft.MULTIPLAYER_ROOM_EXITS) {
      expect(second.roomLeft.trackMultiplayerRoomLeft(knockout, exit), exit).toBe(false)
    }

    // Nothing more on a third page either, and the seat takes one entry of the store.
    vi.resetModules()
    const third = await loadModulesKeepingStore()
    expect(third.roomLeft.multiplayerRoomLeftSent(room().id, 'p2')).toBe(true)
    for (const exit of third.roomLeft.MULTIPLAYER_ROOM_EXITS) {
      expect(third.roomLeft.trackMultiplayerRoomLeft(knockout, exit), exit).toBe(false)
    }
    expect(JSON.parse(localStorage.getItem('38-0:mp-room-left:v1')!)).toHaveLength(1)
  })

  it('stores nothing and sends nothing for a spectator or a room that is not running', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog, roomLeft } = await loadModules()
    expect(roomLeft.trackMultiplayerRoomLeft(seat({ spectating: true }), 'navigated_away')).toBe(false)
    expect(roomLeft.trackMultiplayerRoomLeft(seat({ room: room({ status: 'finished' }) }), 'page_closed')).toBe(false)
    expect(roomLeftCalls(posthog)).toHaveLength(0)
    expect(roomLeft.multiplayerRoomLeftSent(room().id, 'p2')).toBe(false)
    // The seat can still send when it really leaves later.
    expect(roomLeft.trackMultiplayerRoomLeft(seat(), 'abandoned')).toBe(true)
  })

  it('stores nothing for a visitor who opted out of analytics', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog, roomLeft } = await loadModules()
    posthog.setAnalyticsOptOut(true)
    expect(roomLeft.trackMultiplayerRoomLeft(seat(), 'abandoned')).toBe(false)
    expect(localStorage.getItem('38-0:mp-room-left:v1')).toBeNull()
    expect(roomLeftCalls(posthog)).toHaveLength(0)
  })

  it('never reaches GA4', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const gtag = vi.fn()
    ;(window as unknown as { gtag?: typeof gtag }).gtag = gtag
    try {
      const { roomLeft } = await loadModules()
      expect(roomLeft.trackMultiplayerRoomLeft(seat(), 'abandoned')).toBe(true)
      expect(gtag).not.toHaveBeenCalled()
    } finally {
      delete (window as unknown as { gtag?: unknown }).gtag
    }
  })

  it('hands a pagehide event to the SDK with sendBeacon, and the others to its batch', async () => {
    vi.stubEnv('VITE_POSTHOG_KEY', KEY)
    const { posthog, roomLeft } = await loadModules()
    const capture = vi.fn()
    const ph = {
      init: vi.fn(),
      capture,
      identify: vi.fn(),
      reset: vi.fn(),
      get_distinct_id: vi.fn(() => 'anon'),
      get_property: vi.fn(() => undefined),
      opt_out_capturing: vi.fn(),
      opt_in_capturing: vi.fn(),
      has_opted_out_capturing: vi.fn(() => false),
    }
    await posthog.loadPosthog(async () => ({ default: ph as never }))
    roomLeft.trackMultiplayerRoomLeft(seat(), 'page_closed', { beacon: true })
    roomLeft.trackMultiplayerRoomLeft(seat({ me: { id: 'p3' } }), 'left_kept_seat')
    const calls = capture.mock.calls.filter((call) => call[0] === 'multiplayer_room_left')
    expect(calls).toHaveLength(2)
    expect(calls[0][1]).toMatchObject({ exit: 'page_closed' })
    expect(calls[0][2]).toEqual({ transport: 'sendBeacon' })
    expect(calls[1][1]).toMatchObject({ exit: 'left_kept_seat' })
    expect(calls[1]).toHaveLength(2)
  })
})
