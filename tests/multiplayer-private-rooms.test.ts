import { describe, expect, it } from 'vitest'
import { canHostMultiplayerVisibility } from '../supabase/functions/_shared/multiplayerPrivateRooms'

describe('private room hosting membership', () => {
  it.each([
    ['private', false, false],
    ['private', true, true],
    ['public', false, true],
    ['public', true, true],
  ] as const)('%s hosting, member=%s: %s', (visibility, isMember, allowed) => {
    expect(canHostMultiplayerVisibility(visibility, isMember)).toBe(allowed)
  })
})
