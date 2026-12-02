import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  multiplayerHeadToHeadRows,
  type MultiplayerHeadToHeadPlayer,
} from '../supabase/functions/_shared/multiplayerHeadToHead'

const players: MultiplayerHeadToHeadPlayer[] = [
  {
    id: 'seat-b',
    authUserId: 'bbbbbbbb-0000-0000-0000-000000000000',
    userKey: 'b'.repeat(64),
    displayName: 'Bia',
    isMember: true,
  },
  {
    id: 'seat-a',
    authUserId: 'aaaaaaaa-0000-0000-0000-000000000000',
    userKey: 'a'.repeat(64),
    displayName: 'Ana',
    isMember: false,
  },
]

describe('multiplayer head-to-head persistence rows', () => {
  it('keeps a canonical user order and the direct fixture result', () => {
    const rows = multiplayerHeadToHeadRows('room-1', 'euro', players, {
      roundNumber: 3,
      createdAt: '2026-08-06T12:00:00.000Z',
      fixtures: [{
        id: 'fixture-7',
        homePlayerId: 'seat-b',
        awayPlayerId: 'seat-a',
        homeGoals: 2,
        awayGoals: 1,
        winnerPlayerId: 'seat-b',
      }],
    })

    expect(rows).toEqual([expect.objectContaining({
      room_id: 'room-1',
      fixture_id: 'fixture-7',
      round_number: 3,
      user_a_id: players[1].authUserId,
      user_b_id: players[0].authUserId,
      user_a_goals: 1,
      user_b_goals: 2,
      winner_user_id: players[0].authUserId,
    })])
  })

  it('does not persist CPU fixtures or unresolved fixtures', () => {
    const cpu: MultiplayerHeadToHeadPlayer = {
      id: 'cpu',
      authUserId: 'cccccccc-0000-0000-0000-000000000000',
      userKey: 'c'.repeat(64),
      displayName: 'CPU',
      isMember: false,
      isCpu: true,
    }
    const rows = multiplayerHeadToHeadRows('room-1', 'worldcup', [...players, cpu], {
      roundNumber: 1,
      createdAt: '2026-08-06T12:00:00.000Z',
      fixtures: [
        { id: 'human-cpu', homePlayerId: 'seat-a', awayPlayerId: 'cpu', homeGoals: 3, awayGoals: 0 },
        { id: 'pending', homePlayerId: 'seat-a', awayPlayerId: 'seat-b', homeGoals: null, awayGoals: null },
      ],
    })

    expect(rows).toEqual([])
  })

  it('counts a tied second leg as a draw, but honors a deciding shootout', () => {
    const rows = multiplayerHeadToHeadRows('room-1', 'champions', players, {
      roundNumber: 8,
      createdAt: '2026-08-06T12:00:00.000Z',
      fixtures: [
        {
          id: 'return-leg', tieLeg: 2, homePlayerId: 'seat-a', awayPlayerId: 'seat-b',
          homeGoals: 1, awayGoals: 1, winnerPlayerId: 'seat-a',
        },
        {
          id: 'shootout', tieLeg: 2, homePlayerId: 'seat-a', awayPlayerId: 'seat-b',
          homeGoals: 0, awayGoals: 0, penaltyHomeGoals: 5, penaltyAwayGoals: 4, winnerPlayerId: 'seat-a',
        },
      ],
    })

    expect(rows.map((row) => row.winner_user_id)).toEqual([null, players[1].authUserId])
  })

  it('persists every completed broadcast idempotently without leaking simulated results', () => {
    const fn = readFileSync(
      join(process.cwd(), 'supabase/functions/multiplayer-room/index.ts'), 'utf8')

    expect(fn).toContain('const humans: MultiplayerHeadToHeadPlayer[] = await Promise.all(resultHumanPlayers(players)')
    expect(fn).toContain("onConflict: 'room_id,round_number,fixture_id', ignoreDuplicates: true")
    expect(fn).toContain("console.error('multiplayer-head-to-head-persist-failed', error)")
    const kickoffBlock = fn.slice(fn.indexOf('async function advanceLiveRound'), fn.indexOf('async function autoAdvanceExpiredRound'))
    const cleanupBlock = fn.slice(fn.indexOf('async function mergeExpiredLiveReady'), fn.indexOf('async function listPublic'))
    const readyBlock = fn.slice(fn.indexOf('async function markLiveReady'), fn.indexOf('async function adminChatBan'))
    expect(kickoffBlock).not.toContain('persistMultiplayerHeadToHeadSafely')
    expect(cleanupBlock).toContain('if (!liveBroadcastExpired(currentRoom)) return')
    expect(cleanupBlock.indexOf('await persistMultiplayerHeadToHeadSafely')).toBeGreaterThan(cleanupBlock.indexOf('if (!liveBroadcastExpired(currentRoom)) return'))
    expect(readyBlock).toContain('if (!liveBroadcastExpired(room)) return')
    expect(readyBlock.indexOf('await persistMultiplayerHeadToHeadSafely')).toBeGreaterThan(readyBlock.indexOf('if (!liveBroadcastExpired(room)) return'))
  })
})
