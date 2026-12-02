import { describe, expect, it } from 'vitest'
import type { XIEntry } from '../src/engine/sim'
import type { MultiplayerLiveFixture, MultiplayerPlayer, MultiplayerRoom } from '../src/multiplayer'
import {
  buildMultiplayerLiveRound,
  nextMultiplayerOpponent,
  nextMultiplayerRoundAvailable,
  nextMultiplayerRoundLabel,
  sortMultiplayerTableRows,
} from '../src/multiplayerLive'

// A Copa Sudamericana room: 32 seats, 8 groups of 4 (home and away), then a two-legged play-off
// (runner-up of group k x third of group k+1), a round of 16 (winner of group k x winner of
// play-off k+4), two-legged quarters and semis, and a single neutral final.

const xi: XIEntry[] = [
  { pos: 'GOL', name: 'Goleiro', overall: 82 },
  { pos: 'LD', name: 'Lateral D', overall: 82 },
  { pos: 'ZAG', name: 'Zagueiro 1', overall: 82 },
  { pos: 'ZAG', name: 'Zagueiro 2', overall: 82 },
  { pos: 'LE', name: 'Lateral E', overall: 82 },
  { pos: 'VOL', name: 'Volante', overall: 82 },
  { pos: 'MEI', name: 'Meia 1', overall: 82 },
  { pos: 'MEI', name: 'Meia 2', overall: 82 },
  { pos: 'PD', name: 'Ponta D', overall: 82 },
  { pos: 'CA', name: 'Centroavante', overall: 82 },
  { pos: 'PE', name: 'Ponta E', overall: 82 },
]

function room(overrides: Partial<MultiplayerRoom> = {}): MultiplayerRoom {
  return {
    id: 'room-sula',
    code: 'SULA32',
    visibility: 'public',
    competition: 'sudamericana',
    league: 'sudamericana',
    mode: 'sudamericana',
    capacity: 32,
    status: 'ready',
    seed: 20261119,
    host_player_id: 'p1',
    current_round: 0,
    live_state: null,
    created_at: '2026-11-19T00:00:00.000Z',
    updated_at: '2026-11-19T00:00:00.000Z',
    started_at: null,
    ...overrides,
  }
}

function player(slot: number, overrides: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
  return {
    id: `p${slot}`,
    room_id: 'room-sula',
    user_key: null,
    slot_number: slot,
    display_name: `Clube ${slot}`,
    draft_status: 'confirmed',
    picks_count: 11,
    average: 82,
    xi,
    confirmed_at: '2026-11-19T00:00:00.000Z',
    joined_at: '2026-11-19T00:00:00.000Z',
    last_seen_at: '2026-11-19T00:00:00.000Z',
    ...overrides,
  }
}

type LiveRound = NonNullable<ReturnType<typeof buildMultiplayerLiveRound>>

const pairKey = (fixture: Pick<MultiplayerLiveFixture, 'homePlayerId' | 'awayPlayerId'>) => `${fixture.homePlayerId}>${fixture.awayPlayerId}`
const tieKey = (a: string, b: string) => [a, b].sort().join(':')

describe('multiplayer Copa Sudamericana', () => {
  it('plays 6 group rounds, the play-off, the round of 16, two-legged quarters and semis and a single final', () => {
    // Every seat is a human with its XI: once all humans are out the room simulates the rest at once,
    // so a full human field keeps every round on the board.
    const players = Array.from({ length: 32 }, (_, i) => player(i + 1))
    const base = room()
    expect(nextMultiplayerRoundAvailable(base, players)).toBe(true)
    expect(nextMultiplayerRoundLabel(base)).toBe('Grupos · 1ª rodada')
    expect(nextMultiplayerOpponent(base, players, 'p1')).toBeTruthy()

    let state: LiveRound | null = null
    const groupMeetings = new Map<string, number>()
    for (let currentRound = 0; currentRound < 6; currentRound++) {
      state = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: state }, players)!
      expect(state.label).toBe(`Grupos · ${currentRound + 1}ª rodada`)
      expect(state.phase).toBe('groups')
      expect(state.fixtures).toHaveLength(16)
      expect(state.groups).toHaveLength(8)
      for (const fixture of state.fixtures) {
        const key = tieKey(fixture.homePlayerId, fixture.awayPlayerId)
        groupMeetings.set(key, (groupMeetings.get(key) ?? 0) + 1)
      }
      if (currentRound < 5) expect(state.advancingPlayerIds).toBeUndefined()
    }
    // 8 groups x 6 pairs, each pair home and away.
    expect(groupMeetings.size).toBe(48)
    expect([...groupMeetings.values()].every((meetings) => meetings === 2)).toBe(true)

    const groupStage = state!
    expect(groupStage.groups!.every((group) => group.playerIds.length === 4 && group.table.every((row) => row.played === 6))).toBe(true)
    const ranked = groupStage.groups!.map((group) => sortMultiplayerTableRows(group.table, group.playerIds).map((row) => row.playerId))
    const winners = ranked.map((rows) => rows[0])
    const runnersUp = ranked.map((rows) => rows[1])
    const thirds = ranked.map((rows) => rows[2])
    const fourths = ranked.map((rows) => rows[3])

    // 24 go on: [8 winners, 8 runners-up, 8 thirds], each block in group order. The fourths are out.
    expect(groupStage.advancingPlayerIds).toEqual([...winners, ...runnersUp, ...thirds])
    expect([...(groupStage.eliminatedPlayerIds ?? [])].sort()).toEqual([...fourths].sort())

    // The bracket opens with the play-off: runner-up of group k x third of group k+1.
    const playoffPreview = groupStage.bracket?.find((round) => round.label === 'play-off')
    expect(groupStage.bracket?.[0]?.label).toBe('play-off')
    expect(playoffPreview?.fixtures).toHaveLength(8)
    expect(playoffPreview!.fixtures.map((fixture) => tieKey(fixture.homePlayerId, fixture.awayPlayerId)).sort())
      .toEqual(runnersUp.map((id, k) => tieKey(id, thirds[(k + 1) % 8])).sort())
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 6, live_state: groupStage })).toBe('play-off — ida')

    // While the play-off is played, a group winner has no next opponent: it waits in the round of 16.
    const beforePlayoff = { ...base, current_round: 6, live_state: groupStage }
    for (const id of winners) expect(nextMultiplayerOpponent(beforePlayoff, players, id)).toBeNull()
    for (const id of fourths) expect(nextMultiplayerOpponent(beforePlayoff, players, id)).toBeNull()
    for (let k = 0; k < 8; k++) {
      expect(nextMultiplayerOpponent(beforePlayoff, players, runnersUp[k])?.id).toBe(thirds[(k + 1) % 8])
      expect(nextMultiplayerOpponent(beforePlayoff, players, thirds[(k + 1) % 8])?.id).toBe(runnersUp[k])
    }

    // Play-off first leg at the third's home.
    const playoffFirstLeg = buildMultiplayerLiveRound(beforePlayoff, players)!
    expect(playoffFirstLeg.label).toBe('play-off — ida')
    expect(playoffFirstLeg.knockoutStageLabel).toBe('play-off')
    expect(playoffFirstLeg.knockoutLeg).toBe(1)
    expect(playoffFirstLeg.fixtures).toHaveLength(8)
    expect(playoffFirstLeg.fixtures.every((fixture) => fixture.tieLeg === 1 && fixture.winnerPlayerId == null)).toBe(true)
    expect(playoffFirstLeg.fixtures.map(pairKey).sort())
      .toEqual(runnersUp.map((id, k) => `${thirds[(k + 1) % 8]}>${id}`).sort())
    expect(playoffFirstLeg.advancingPlayerIds).toEqual(groupStage.advancingPlayerIds)
    expect(playoffFirstLeg.eliminatedPlayerIds ?? []).toHaveLength(0)
    const duringPlayoff = { ...base, current_round: 7, live_state: playoffFirstLeg }
    for (const id of winners) expect(nextMultiplayerOpponent(duringPlayoff, players, id)).toBeNull()
    expect(nextMultiplayerRoundLabel(duringPlayoff)).toBe('play-off — volta')

    // Second leg at the runner-up's home decides the tie.
    const playoffSecondLeg = buildMultiplayerLiveRound(duringPlayoff, players)!
    expect(playoffSecondLeg.label).toBe('play-off — volta')
    expect(playoffSecondLeg.knockoutLeg).toBe(2)
    expect(playoffSecondLeg.fixtures.map(pairKey).sort())
      .toEqual(runnersUp.map((id, k) => `${id}>${thirds[(k + 1) % 8]}`).sort())
    expect(playoffSecondLeg.fixtures.every((fixture) =>
      fixture.tieLeg === 2 && fixture.winnerPlayerId && fixture.aggregateHomeGoals != null && fixture.aggregateAwayGoals != null,
    )).toBe(true)
    // The play-off winner of tie k (the tie of runner-up k).
    const playoffWinners = runnersUp.map((id) => playoffSecondLeg.fixtures.find((fixture) => fixture.homePlayerId === id)!.winnerPlayerId!)
    const playoffLosers = playoffSecondLeg.fixtures.map((fixture) => fixture.winnerPlayerId === fixture.homePlayerId ? fixture.awayPlayerId : fixture.homePlayerId)
    expect([...(playoffSecondLeg.eliminatedPlayerIds ?? [])].sort()).toEqual([...playoffLosers].sort())

    // Round of 16: winner of group k x winner of play-off k+4.
    const roundOf16 = winners.flatMap((id, k) => [id, playoffWinners[(k + 4) % 8]])
    expect(playoffSecondLeg.advancingPlayerIds).toEqual(roundOf16)
    expect(playoffSecondLeg.bracket?.some((round) => round.label === 'Oitavas')).toBe(true)
    expect(nextMultiplayerRoundLabel({ ...base, current_round: 8, live_state: playoffSecondLeg })).toBe('Oitavas — ida')
    expect(nextMultiplayerOpponent({ ...base, current_round: 8, live_state: playoffSecondLeg }, players, winners[0])?.id).toBe(playoffWinners[4])

    // The rest: two-legged round of 16, quarters and semis, then one final.
    state = playoffSecondLeg
    const labels: string[] = []
    const out = new Set([...fourths, ...playoffLosers])
    let currentRound = 8
    while (!state!.tournamentComplete && currentRound < 30) {
      const next: LiveRound = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: state }, players)!
      labels.push(next.label)
      for (const fixture of next.fixtures) {
        expect(out.has(fixture.homePlayerId)).toBe(false)
        expect(out.has(fixture.awayPlayerId)).toBe(false)
      }
      if (next.label === 'Oitavas — ida') {
        expect(next.fixtures.map((fixture) => tieKey(fixture.homePlayerId, fixture.awayPlayerId)).sort())
          .toEqual(winners.map((id, k) => tieKey(id, playoffWinners[(k + 4) % 8])).sort())
      }
      for (const id of next.eliminatedPlayerIds ?? []) out.add(id)
      state = next
      currentRound++
    }
    expect(labels).toEqual([
      'Oitavas — ida', 'Oitavas — volta', 'Quartas — ida', 'Quartas — volta', 'Semifinal — ida', 'Semifinal — volta', 'Final',
    ])
    const final = state!.fixtures
    expect(final).toHaveLength(1)
    expect(final[0].tieLeg).toBeNull()
    expect(final[0].aggregateHomeGoals).toBeNull()
    expect(final[0].winnerPlayerId).toBeTruthy()
    expect(state!.tournamentComplete).toBe(true)
    expect(state!.championPlayerId).toBe(final[0].winnerPlayerId)
    expect(state!.advancingPlayerIds).toEqual([final[0].winnerPlayerId])
    expect(out.size).toBe(31)
    expect(nextMultiplayerRoundAvailable({ ...base, current_round: currentRound, live_state: state }, players)).toBe(false)
  })

  it('crowns a champion when the humans are knocked out and CPU seats finish the tournament', () => {
    const players = Array.from({ length: 32 }, (_, i) => player(i + 1, i < 2 ? {} : { is_cpu: true, display_name: `CPU ${String(i + 1).padStart(2, '0')}` }))
    const base = room()
    let state: LiveRound | null = null
    let currentRound = 0
    while (!state?.tournamentComplete && currentRound < 30) {
      state = buildMultiplayerLiveRound({ ...base, current_round: currentRound, live_state: state }, players)!
      expect(state).toBeTruthy()
      currentRound++
    }
    expect(state?.tournamentComplete).toBe(true)
    expect(state?.championPlayerId).toBeTruthy()
    expect(players.some((entry) => entry.id === state?.championPlayerId)).toBe(true)
    // The bracket of a finished room ends with a single final.
    expect(state?.bracket?.at(-1)?.label).toBe('Final')
  })
})
