// @vitest-environment jsdom
// The rooms of the Home's Jogar card (useJogarRooms, src/screens/jogarData.ts): the seats saved here,
// then the account's list, which has the last word. A list without the Durable Object rooms
// (`partial`: mp-api did not answer) keeps the legacy rooms it lists and the DO seats saved here, as
// the lobby does.
import './dom-setup'
import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MultiplayerSession } from '../src/multiplayer'
import { fetchMyMultiplayerRooms, loadMultiplayerSessions, type MultiplayerOwnRoom } from '../src/multiplayerClient'
import { useJogarRooms } from '../src/screens/jogarData'

vi.mock('../src/multiplayerClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/multiplayerClient')>()),
  fetchMyMultiplayerRooms: vi.fn(async () => ({ ok: true, rooms: [] })),
  loadMultiplayerSessions: vi.fn(() => []),
}))

const SAVED: MultiplayerSession[] = [
  { roomCode: 'DOROOM3', playerId: 'seat-3', playerToken: 'do-session' },
  { roomCode: 'OLD123', playerId: 'seat-4', playerToken: 'legacy-token' },
]
const OTHER_DEVICE: MultiplayerOwnRoom = { code: 'ABC123', competition: 'worldcup', capacity: 4, status: 'lobby', role: 'guest', playerId: 'seat-1', updatedAt: '2026-11-28T12:00:00.000Z' }

beforeEach(() => {
  vi.mocked(loadMultiplayerSessions).mockReturnValue(SAVED)
})

describe('useJogarRooms', () => {
  it('a partial list: the legacy rooms it lists (another device\'s included) and the DO seats saved here; a legacy seat it lacks is over', async () => {
    vi.mocked(fetchMyMultiplayerRooms).mockResolvedValue({ ok: true, rooms: [OTHER_DEVICE], partial: true })
    const { result } = renderHook(() => useJogarRooms('user-1'))
    await waitFor(() => expect(result.current.map((room) => room.code)).toEqual(['ABC123', 'DOROOM3']))
    expect(result.current[0]).toEqual({ code: 'ABC123', competition: 'worldcup', capacity: 4, status: 'lobby' })
  })

  it('a whole list: only the rooms it lists', async () => {
    vi.mocked(fetchMyMultiplayerRooms).mockResolvedValue({ ok: true, rooms: [OTHER_DEVICE] })
    const { result } = renderHook(() => useJogarRooms('user-1'))
    await waitFor(() => expect(result.current.map((room) => room.code)).toEqual(['ABC123']))
  })

  it('a failed list: the seats saved here', async () => {
    vi.mocked(fetchMyMultiplayerRooms).mockResolvedValue({ ok: false, rooms: [] })
    const { result } = renderHook(() => useJogarRooms('user-1'))
    await waitFor(() => expect(fetchMyMultiplayerRooms).toHaveBeenCalled())
    expect(result.current.map((room) => room.code)).toEqual(['DOROOM3', 'OLD123'])
  })
})
