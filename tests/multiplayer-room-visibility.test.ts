import { describe, expect, it, vi } from 'vitest'
import { canListPrivateMultiplayerRooms } from '../supabase/functions/_shared/multiplayerRoomVisibility'
import { listPublicMultiplayerRooms } from '../supabase/functions/_shared/multiplayerWriteRpcs'

describe('private lobby discovery', () => {
  it.each(['admin@example.invalid', 'admin@example.invalid', ' admin@example.invalid '])('allows the exact owner account: %s', email => {
    expect(canListPrivateMultiplayerRooms(email)).toBe(true)
  })
  it.each([null, undefined, '', 'another@gmail.com', 'admin+other@gmail.com', 'admin@example.invalid.example.org'])('rejects other or missing identities: %s', email => {
    expect(canListPrivateMultiplayerRooms(email)).toBe(false)
  })
  it('keeps regular requests on the public-only RPC, with a separate private signature', async () => {
    const call = vi.fn(async () => ({ rooms: [], activeRooms: [] }))
    await listPublicMultiplayerRooms({ call }, '2026-09-10T12:00:00Z')
    expect(call).toHaveBeenLastCalledWith('list_public_multiplayer_rooms', { p_now: '2026-09-10T12:00:00Z' })
    await listPublicMultiplayerRooms({ call }, '2026-09-10T12:00:00Z', true)
    expect(call).toHaveBeenLastCalledWith('list_public_multiplayer_rooms', { p_now: '2026-09-10T12:00:00Z', p_include_private: true })
  })
})
