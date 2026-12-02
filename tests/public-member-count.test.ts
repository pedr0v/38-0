// @vitest-environment jsdom
import './dom-setup'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const supabaseMocks = vi.hoisted(() => ({
  configured: true,
  rpc: vi.fn(),
}))

vi.mock('../src/lib/supabase', () => ({
  getSupabase: async () => supabaseMocks.configured ? { rpc: supabaseMocks.rpc } : null,
}))

import {
  cachedPublicMemberCount,
  loadPublicMemberCount,
  PUBLIC_MEMBER_COUNT_TTL_MS,
} from '../src/publicMemberCount'

const NOW = Date.UTC(2026, 8, 23, 12, 0, 0)

beforeEach(() => {
  localStorage.clear()
  supabaseMocks.configured = true
  supabaseMocks.rpc.mockReset()
})

describe('public member count', () => {
  it('asks the server once and keeps the answer for one hour', async () => {
    supabaseMocks.rpc.mockResolvedValue({ data: 212, error: null })

    expect(await loadPublicMemberCount(NOW)).toBe(212)
    expect(supabaseMocks.rpc).toHaveBeenCalledWith('public_member_count')
    expect(await loadPublicMemberCount(NOW + PUBLIC_MEMBER_COUNT_TTL_MS - 1)).toBe(212)
    expect(supabaseMocks.rpc).toHaveBeenCalledTimes(1)
    expect(cachedPublicMemberCount(NOW + 60_000)).toBe(212)
  })

  it('asks again after one hour', async () => {
    supabaseMocks.rpc.mockResolvedValueOnce({ data: 212, error: null })
    supabaseMocks.rpc.mockResolvedValueOnce({ data: 215, error: null })

    expect(await loadPublicMemberCount(NOW)).toBe(212)
    expect(cachedPublicMemberCount(NOW + PUBLIC_MEMBER_COUNT_TTL_MS)).toBeNull()
    expect(await loadPublicMemberCount(NOW + PUBLIC_MEMBER_COUNT_TTL_MS)).toBe(215)
    expect(supabaseMocks.rpc).toHaveBeenCalledTimes(2)
  })

  it('shares one request between two page mounts', async () => {
    supabaseMocks.rpc.mockResolvedValue({ data: 99, error: null })

    const [first, second] = await Promise.all([loadPublicMemberCount(NOW), loadPublicMemberCount(NOW)])

    expect([first, second]).toEqual([99, 99])
    expect(supabaseMocks.rpc).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['an RPC error', { data: null, error: { message: 'boom' } }],
    ['a row list', { data: [{ count: 3 }], error: null }],
    ['a negative number', { data: -1, error: null }],
    ['a fraction', { data: 2.5, error: null }],
  ])('hides the line after %s and caches nothing', async (_label, response) => {
    supabaseMocks.rpc.mockResolvedValue(response)

    expect(await loadPublicMemberCount(NOW)).toBeNull()
    expect(cachedPublicMemberCount(NOW)).toBeNull()
  })

  it('hides the line when the request throws or Supabase is not configured', async () => {
    supabaseMocks.rpc.mockRejectedValue(new Error('offline'))
    expect(await loadPublicMemberCount(NOW)).toBeNull()

    supabaseMocks.configured = false
    expect(await loadPublicMemberCount(NOW)).toBeNull()
  })

  it('ignores a damaged or future cache entry', () => {
    localStorage.setItem('38-0:public-member-count:v1', '{not json')
    expect(cachedPublicMemberCount(NOW)).toBeNull()
    localStorage.setItem('38-0:public-member-count:v1', JSON.stringify({ count: 10, fetchedAt: NOW + 60_000 }))
    expect(cachedPublicMemberCount(NOW)).toBeNull()
    localStorage.setItem('38-0:public-member-count:v1', JSON.stringify({ count: '10', fetchedAt: NOW }))
    expect(cachedPublicMemberCount(NOW)).toBeNull()
  })
})
