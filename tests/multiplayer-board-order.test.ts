// The order of the public board of the Multi lobby (src/multiplayerBoardOrder.ts): the room that
// starts first comes first, then the one with more players in it.
import { describe, expect, it } from 'vitest'
import { MULTIPLAYER_TIMING, type MultiplayerRoomSummary } from '../src/multiplayer'
import { compareBoardRooms, publicLobbyStartAt } from '../src/multiplayerBoardOrder'

const NOW = Date.parse('2026-11-24T15:00:00.000Z')

interface Shape {
  status?: MultiplayerRoomSummary['room']['status']
  humans: number
  /** How long ago the countdown of the room was armed; none while it waits for players. */
  readyAgoMs?: number
  updatedAgoMs?: number
  minimumHumans?: number
}

const summary = (code: string, { status = 'lobby', humans, readyAgoMs, updatedAgoMs = 0, minimumHumans }: Shape): MultiplayerRoomSummary => ({
  room: {
    id: `room-${code}`, code, competition: 'worldcup', capacity: 8, status,
    updated_at: new Date(NOW - updatedAgoMs).toISOString(),
    settings: {
      lobbyReadyAt: readyAgoMs == null ? null : new Date(NOW - readyAgoMs).toISOString(),
      ...(minimumHumans ? { dailyChallenge: { minimumHumans } as NonNullable<MultiplayerRoomSummary['room']['settings']['dailyChallenge']> } : {}),
    },
  },
  humanCount: humans, onlineHumans: humans, confirmedHumans: 0, cpuCount: 0, memberRoom: false, hostName: 'Rival', hostIsMember: false,
})

const order = (rooms: MultiplayerRoomSummary[]) => [...rooms].sort(compareBoardRooms).map((item) => item.room.code)

describe('the start of a waiting room', () => {
  it('is the instant its countdown ends, once the room has enough players and its timer synced', () => {
    expect(publicLobbyStartAt(summary('ARMED', { humans: 2, readyAgoMs: 95_000 }))).toBe(NOW - 95_000 + MULTIPLAYER_TIMING.lobbyTimeoutMs)
  })

  it('is unknown while the room waits for players, while its timer has not synced, and once it plays', () => {
    // One player of two: the timestamp of an older countdown does not count.
    expect(publicLobbyStartAt(summary('ALONE', { humans: 1, readyAgoMs: 95_000 }))).toBeNull()
    expect(publicLobbyStartAt(summary('UNSYNCED', { humans: 3 }))).toBeNull()
    expect(publicLobbyStartAt(summary('LIVE', { status: 'live', humans: 6, readyAgoMs: 95_000 }))).toBeNull()
    // A room of the Arena asks for its own minimum.
    expect(publicLobbyStartAt(summary('ARENA', { humans: 3, readyAgoMs: 95_000, minimumHumans: 4 }))).toBeNull()
    expect(publicLobbyStartAt(summary('ARENA', { humans: 4, readyAgoMs: 95_000, minimumHumans: 4 }))).not.toBeNull()
  })
})

describe('the order of the board', () => {
  it('puts the room that starts first on top, whatever its players, and the rooms with no countdown after them', () => {
    expect(order([
      summary('WAIT1', { humans: 1 }),
      summary('LATER', { humans: 7, readyAgoMs: 10_000 }),
      summary('SOON', { humans: 2, readyAgoMs: 200_000 }),
      summary('UNSYNCED', { humans: 5 }),
    ])).toEqual(['SOON', 'LATER', 'UNSYNCED', 'WAIT1'])
  })

  it('breaks a tie with the room that has more players, then with the one that moved last', () => {
    expect(order([
      summary('FEW', { humans: 2, readyAgoMs: 60_000 }),
      summary('MANY', { humans: 6, readyAgoMs: 60_000 }),
    ])).toEqual(['MANY', 'FEW'])
    expect(order([
      summary('OLD', { humans: 1, updatedAgoMs: 120_000 }),
      summary('NEW', { humans: 1, updatedAgoMs: 5_000 }),
    ])).toEqual(['NEW', 'OLD'])
  })

  it('orders the rooms already playing by their players alone', () => {
    expect(order([
      summary('LIVE3', { status: 'live', humans: 3, readyAgoMs: 900_000 }),
      summary('DRAFT8', { status: 'drafting', humans: 8, readyAgoMs: 100_000 }),
      summary('LIVE5', { status: 'live', humans: 5 }),
    ])).toEqual(['DRAFT8', 'LIVE5', 'LIVE3'])
  })
})
