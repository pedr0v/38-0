import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { listLeagueInvites } from '../src/leagueInvites'
import { getSupabase } from '../src/lib/supabase'

const mockedGetSupabase = vi.mocked(getSupabase)

function rpcClient(data: unknown, error: { message: string } | null = null) {
  return { rpc: vi.fn(async () => ({ data, error })) }
}

const row = { id: 'invite-1', league_key: 'ABCD2345', league_name: 'Friday League', created_at: '2026-12-20T12:00:00Z' }

beforeEach(() => {
  vi.clearAllMocks()
})

describe('listLeagueInvites', () => {
  it('reads the rows of the list', async () => {
    mockedGetSupabase.mockResolvedValue(rpcClient([row]) as never)
    await expect(listLeagueInvites()).resolves.toEqual([
      { id: 'invite-1', leagueKey: 'ABCD2345', leagueName: 'Friday League', createdAt: '2026-12-20T12:00:00Z' },
    ])
  })

  it.each([
    ['null', null],
    ['an object', { rows: [row] }],
    ['a string', 'invite-1'],
    ['a number', 3],
  ])('reads a list that is %s as no invite', async (_label, data) => {
    mockedGetSupabase.mockResolvedValue(rpcClient(data) as never)
    await expect(listLeagueInvites()).resolves.toEqual([])
  })

  it('skips the rows of the wrong shape and keeps the good ones', async () => {
    mockedGetSupabase.mockResolvedValue(rpcClient([
      null, 'invite-2', 7, [row],
      { ...row, id: 2 },
      { ...row, league_key: 'not a key' },
      { ...row, league_name: null },
      row,
    ]) as never)
    await expect(listLeagueInvites()).resolves.toEqual([
      { id: 'invite-1', leagueKey: 'ABCD2345', leagueName: 'Friday League', createdAt: '2026-12-20T12:00:00Z' },
    ])
  })

  it('still throws the error of the call', async () => {
    const error = { message: 'permission denied' }
    mockedGetSupabase.mockResolvedValue(rpcClient(null, error) as never)
    await expect(listLeagueInvites()).rejects.toBe(error)
  })

  it('reads no client as no invite', async () => {
    mockedGetSupabase.mockResolvedValue(null)
    await expect(listLeagueInvites()).resolves.toEqual([])
  })
})
