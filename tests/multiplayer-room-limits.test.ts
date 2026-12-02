// The room limits across both runtimes (issue #1, "Rooms, directory and limits"; migration 0250):
// the rule both the legacy Edge Function and the ticket route of mp-api apply to one row of
// public.mp_room_live_rooms. tests/deno/mpRoomLiveRoomsDb.ts runs the SQL against the db:verify
// database, tests/multiplayer-room-behavior.test.ts the legacy create and join with it, and
// tests/mp-api-rooms.test.ts the ticket route.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  MULTIPLAYER_JOIN_LIMIT,
  NO_LIVE_ROOMS,
  multiplayerJoinLimitReached,
  multiplayerLiveRoomsOf,
  multiplayerTicketAtJoinLimit,
} from '../supabase/functions/_shared/multiplayerRoomLimits'

const row = (overrides: Record<string, unknown> = {}) => ({
  hosts_directory_room: false,
  directory_joined: 0,
  legacy_joined: 0,
  ...overrides,
})

describe('multiplayer room limits across both runtimes', () => {
  it('keeps the join limit of the legacy assertCanJoinRoom: 2 rooms joined, a hosted room aside', () => {
    expect(MULTIPLAYER_JOIN_LIMIT).toBe(2)
    expect([0, 1, 2, 3].map(multiplayerJoinLimitReached)).toEqual([false, false, true, true])
  })

  it('reads one row of mp_room_live_rooms', () => {
    expect(multiplayerLiveRoomsOf(row({ hosts_directory_room: true, directory_joined: 2, legacy_joined: 1 }))).toEqual({
      hostsDirectoryRoom: true,
      directoryJoined: 2,
      legacyJoined: 1,
    })
    // A column the rule does not use is not read.
    expect(multiplayerLiveRoomsOf(row({ in_room: true }))).toEqual(NO_LIVE_ROOMS)
    // No row: nothing was read, nothing counts.
    expect(multiplayerLiveRoomsOf(null)).toEqual(NO_LIVE_ROOMS)
    expect(multiplayerLiveRoomsOf(undefined)).toBe(NO_LIVE_ROOMS)
    expect(NO_LIVE_ROOMS).toEqual({ hostsDirectoryRoom: false, directoryJoined: 0, legacyJoined: 0 })
    expect(Object.isFrozen(NO_LIVE_ROOMS)).toBe(true)
  })

  it('throws on a value it does not understand, never guesses a count', () => {
    for (const bad of [
      row({ directory_joined: '1' }),
      row({ directory_joined: -1 }),
      row({ legacy_joined: 1.5 }),
      row({ legacy_joined: null }),
      row({ legacy_joined: Number.MAX_SAFE_INTEGER + 2 }),
      row({ hosts_directory_room: 1 }),
      { directory_joined: 0, legacy_joined: 0 },
    ]) {
      expect(() => multiplayerLiveRoomsOf(bad), JSON.stringify(bad)).toThrow(/mp-room-live-rooms/)
    }
    expect(() => multiplayerLiveRoomsOf([row()])).toThrow('mp-room-live-rooms: bad row')
    expect(() => multiplayerLiveRoomsOf('row')).toThrow('mp-room-live-rooms: bad row')
  })

  it('puts a ticket at the limit when the account already sits in 2 rooms of either runtime, hosted ones aside', () => {
    const atLimit = (overrides: Record<string, unknown>) => multiplayerTicketAtJoinLimit(multiplayerLiveRoomsOf(row(overrides)))
    expect(atLimit({})).toBe(false)
    expect(atLimit({ legacy_joined: 1 })).toBe(false)
    expect(atLimit({ directory_joined: 1 })).toBe(false)
    expect(atLimit({ legacy_joined: 2 })).toBe(true)
    expect(atLimit({ directory_joined: 2 })).toBe(true)
    expect(atLimit({ legacy_joined: 1, directory_joined: 1 })).toBe(true)
    expect(atLimit({ legacy_joined: 5, directory_joined: 3 })).toBe(true)
    // Hosting is the create limit's business.
    expect(atLimit({ hosts_directory_room: true })).toBe(false)
    expect(atLimit({ hosts_directory_room: true, legacy_joined: 1 })).toBe(false)
  })

  it('reads no seat of the room of the ticket from the directory: only the room says it (0250 has no in_room)', () => {
    const migration = readFileSync('supabase/migrations/0250_mp_room_live_rooms.sql', 'utf8')
    const body = migration.slice(migration.indexOf('create function public.mp_room_live_rooms'))
    expect(body).not.toContain('in_room')
    expect(body).toContain('legacy_joined integer\n)')
    // p_code only takes the room of the ticket out of directory_joined.
    expect(body.match(/p_code/g)).toEqual(['p_code', 'p_code'])
  })

  it('calls the function of 0250 with its own parameter names: PGRST202 can only mean it is not deployed', () => {
    // PostgREST also answers PGRST202 for a call whose argument names match no signature, and the Edge
    // Function reads PGRST202 as "0250 not applied, count nothing". Pin the names on both sides.
    const migration = readFileSync('supabase/migrations/0250_mp_room_live_rooms.sql', 'utf8')
    const edge = readFileSync('supabase/functions/multiplayer-room/index.ts', 'utf8')
    expect(migration).toContain('create function public.mp_room_live_rooms(p_user_id uuid, p_code text)')
    expect(edge).toContain("admin.rpc('mp_room_live_rooms', { p_user_id: userId, p_code: null })")
    expect(edge.match(/rpc\('mp_room_live_rooms'/g)).toHaveLength(1)
    expect(edge).toContain('mp_room_live_rooms: { Args: { p_user_id: string; p_code: string | null }; Returns: Row[] }')
  })
})
