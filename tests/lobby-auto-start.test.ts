import { describe, expect, it } from 'vitest'
import { multiplayerLobbyAutoStartKey } from '../src/multiplayerPolling'

const base = { roomId: 'room-1', readyKey: '2026-10-23T11:00:00.000Z', queueRoom: true, humanCap: 16 }

describe('lobby auto-start key', () => {
  it('waits while the queue is not full and the timer runs', () => {
    expect(multiplayerLobbyAutoStartKey({ ...base, onlineHumans: 15, lobbyMsLeft: 60_000 })).toBeNull()
  })

  it('starts a full queue room before the timer ends', () => {
    expect(multiplayerLobbyAutoStartKey({ ...base, onlineHumans: 16, lobbyMsLeft: 60_000 })).toBe('room-1:2026-10-23T11:00:00.000Z:full')
  })

  it('gives the timer attempt its own key, so a rejected full attempt does not block it', () => {
    const full = multiplayerLobbyAutoStartKey({ ...base, onlineHumans: 16, lobbyMsLeft: 1_000 })
    const expired = multiplayerLobbyAutoStartKey({ ...base, onlineHumans: 16, lobbyMsLeft: 0 })
    expect(full).not.toBeNull()
    expect(expired).not.toBeNull()
    expect(expired).not.toBe(full)
  })

  it('counts online humans only, like the server', () => {
    // 16 seats are taken, but one human is offline: the client must not claim a full room.
    expect(multiplayerLobbyAutoStartKey({ ...base, onlineHumans: 15, lobbyMsLeft: 30_000 })).toBeNull()
  })

  it('never uses the full trigger in a host room', () => {
    expect(multiplayerLobbyAutoStartKey({ ...base, queueRoom: false, onlineHumans: 40, lobbyMsLeft: 30_000 })).toBeNull()
    expect(multiplayerLobbyAutoStartKey({ ...base, queueRoom: false, onlineHumans: 2, lobbyMsLeft: -5 })).toBe('room-1:2026-10-23T11:00:00.000Z:expired')
  })
})
