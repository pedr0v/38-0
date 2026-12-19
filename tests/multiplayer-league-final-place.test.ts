import { describe, expect, it } from 'vitest'
import type { XIEntry } from '../src/engine/sim'
import type { MultiplayerCompetition, MultiplayerLiveState, MultiplayerPlayer, MultiplayerRoom, MultiplayerTableRow } from '../src/multiplayer'
import { buildMultiplayerLiveRound, nextMultiplayerRoundAvailable } from '../src/multiplayerLive'
import { isMultiplayerLeagueRoom, multiplayerLeagueFinalPlace } from '../src/multiplayerPresentation'
import { weekendRotationFinalOrder, type WeekendFormat } from '../src/weekendRotation'
import { buildAuthoritativeMultiplayerLiveRound } from '../supabase/functions/_shared/engineBundle.mjs'
import { buildMultiplayerResultRows, rankedLeagueTableRows } from '../supabase/functions/_shared/multiplayerResultRows'
import type { Row } from '../supabase/functions/_shared/rowValues'

// The old pontos corridos competitions: turno e returno, no knockout.
const ROUND_ROBIN = ['brasileirao', 'brasileirao2026', 'english'] as const

const makeXi = (overall: number): XIEntry[] => [
  { pos: 'GOL', name: 'Goleiro', overall },
  { pos: 'LD', name: 'Lateral D', overall },
  { pos: 'ZAG', name: 'Zagueiro 1', overall },
  { pos: 'ZAG', name: 'Zagueiro 2', overall },
  { pos: 'LE', name: 'Lateral E', overall },
  { pos: 'VOL', name: 'Volante', overall },
  { pos: 'MEI', name: 'Meia 1', overall },
  { pos: 'MEI', name: 'Meia 2', overall },
  { pos: 'PD', name: 'Ponta D', overall },
  { pos: 'CA', name: 'Centroavante', overall },
  { pos: 'PE', name: 'Ponta E', overall },
]

function seat(id: string, slot: number, overrides: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
  return {
    id,
    room_id: 'room-1',
    user_key: null,
    slot_number: slot,
    display_name: `Jogador ${slot}`,
    draft_status: 'confirmed',
    picks_count: 11,
    average: 80,
    xi: makeXi(80),
    confirmed_at: '2026-11-06T11:00:00.000Z',
    joined_at: '2026-11-06T11:00:00.000Z',
    last_seen_at: '2026-11-06T11:00:00.000Z',
    ...overrides,
  }
}

function room(competition: MultiplayerCompetition, overrides: Partial<MultiplayerRoom> = {}): MultiplayerRoom {
  return {
    id: 'room-1',
    code: 'LIGA01',
    visibility: 'private',
    competition,
    league: competition === 'english' || competition === 'brasileirao2026' ? competition : 'brasileirao',
    mode: 'roundRobin',
    capacity: 20,
    status: 'finished',
    seed: 20261106,
    engine_version: 7,
    host_player_id: null,
    current_round: 0,
    live_state: null,
    settings: null,
    created_at: '2026-11-06T11:00:00.000Z',
    updated_at: '2026-11-06T11:00:00.000Z',
    started_at: '2026-11-06T11:00:00.000Z',
    ...overrides,
  }
}

function weekendRoom(format: WeekendFormat, overrides: Partial<MultiplayerRoom> = {}): MultiplayerRoom {
  return room('weekend', {
    league: 'brasileirao',
    mode: 'copadobrasil',
    capacity: 16,
    visibility: 'public',
    settings: { weekendEventId: 'weekend-20261106', weekendSeededHumans: true, weekendRotation: 1, draftKind: 'classic', pool: 'full', format },
    ...overrides,
  })
}

function leagueState(table: MultiplayerTableRow[], roundNumber: number): MultiplayerLiveState {
  return {
    roundNumber,
    label: `Rodada ${roundNumber}`,
    createdAt: '2026-11-06T12:00:00.000Z',
    status: 'complete',
    phase: 'league',
    speed: 'fast',
    fixtures: [],
    readyPlayerIds: [],
    table,
  }
}

// What maybeCompleteRoundRobinLiveState (supabase/functions/multiplayer-room/index.ts) stores after
// the last round of a round-robin room: phase 'finished', tournamentComplete and the top row of
// rankedLeagueTableRows as champion, with no eliminatedPlayerIds.
function completedLikeTheServer(state: MultiplayerLiveState, players: MultiplayerPlayer[]): MultiplayerLiveState {
  const championPlayerId = String(rankedLeagueTableRows(state as unknown as Row, {})[0]?.playerId)
  return {
    ...state,
    phase: 'finished',
    tournamentComplete: true,
    championPlayerId,
    championName: players.find((player) => player.id === championPlayerId)?.display_name ?? null,
  }
}

// multiplayer_results.final_rank by seat, from the server's result writer. Every seat counts as a
// human with an account here, so every seat gets a row.
function serverFinalRanks(finished: MultiplayerRoom, players: MultiplayerPlayer[], state: MultiplayerLiveState): Record<string, number> {
  const built = buildMultiplayerResultRows({
    room: finished as unknown as Row,
    players: players.map((player) => ({ ...player, is_cpu: false, auth_user_id: `user-${player.id}` })) as unknown as Row[],
    liveState: state as unknown as Row,
    dailyAttemptByUser: new Map(),
    fallbackEngineVersion: 7,
    now: '2026-11-06T12:00:00.000Z',
  })
  expect(built?.rows).toHaveLength(players.length)
  return Object.fromEntries(built!.rows.map((row) => [String(row.user_id).replace(/^user-/, ''), Number(row.final_rank)]))
}

function places(target: MultiplayerRoom, state: MultiplayerLiveState, players: MultiplayerPlayer[]): Record<string, number | null> {
  return Object.fromEntries(players.map((player) => [player.id, multiplayerLeagueFinalPlace(target, state, players, player.id)]))
}

// Six seats whose final table needs every tiebreak of rankedLeagueTableRows. p-f leads on points;
// p-b, p-c and p-a tie on 10 points and p-b has the best goal difference; p-c and p-a also tie on
// goal difference and p-c scored more; p-d and p-e tie on everything, so playerId puts p-d first.
// The seat order runs the other way for that last pair (p-e sits in seat 1, p-d in seat 6).
const TIE_SEATS = [
  seat('p-e', 1), seat('p-a', 2), seat('p-b', 3), seat('p-c', 4), seat('p-f', 5), seat('p-d', 6),
]
// The table as the engine stores it (sortTable: points, goal difference, goals for, then seat order),
// so the full tie sits in seat order there: p-e above p-d.
const TIE_TABLE: MultiplayerTableRow[] = [
  { playerId: 'p-f', played: 10, w: 4, d: 0, l: 6, gf: 9, ga: 7, pts: 12 },
  { playerId: 'p-b', played: 10, w: 3, d: 1, l: 6, gf: 9, ga: 4, pts: 10 },
  { playerId: 'p-c', played: 10, w: 2, d: 4, l: 4, gf: 10, ga: 7, pts: 10 },
  { playerId: 'p-a', played: 10, w: 3, d: 1, l: 6, gf: 8, ga: 5, pts: 10 },
  { playerId: 'p-e', played: 10, w: 2, d: 1, l: 7, gf: 6, ga: 6, pts: 7 },
  { playerId: 'p-d', played: 10, w: 1, d: 4, l: 5, gf: 6, ga: 6, pts: 7 },
]
const TIE_PLACES = { 'p-f': 1, 'p-b': 2, 'p-c': 3, 'p-a': 4, 'p-d': 5, 'p-e': 6 }

describe('final place of a league room', () => {
  it('treats the round-robin competitions and the Weekend league16 draw as league rooms, and nothing else', () => {
    for (const competition of ROUND_ROBIN) expect(isMultiplayerLeagueRoom(room(competition)), competition).toBe(true)
    expect(isMultiplayerLeagueRoom(weekendRoom('league16'))).toBe(true)
    for (const format of ['knockout16', 'groups16', 'champions16'] as const) {
      expect(isMultiplayerLeagueRoom(weekendRoom(format)), format).toBe(false)
    }
    // A Weekend room without a draw keeps its old groups or knockout format.
    expect(isMultiplayerLeagueRoom(weekendRoom('league16', { settings: { weekendEventId: 'weekend-20261106' } }))).toBe(false)
    for (const competition of ['worldcup', 'worldcup2026', 'brasileirao_knockout', 'copadobrasil', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup'] as const) {
      expect(isMultiplayerLeagueRoom(room(competition)), competition).toBe(false)
    }
    expect(isMultiplayerLeagueRoom(null)).toBe(false)
  })

  it.each(ROUND_ROBIN)('places every %s seat by points, goal difference, goals for and playerId, as final_rank does', (competition) => {
    const state = completedLikeTheServer(leagueState(TIE_TABLE, 10), TIE_SEATS)
    const finished = room(competition, { current_round: 10, live_state: state })
    expect(state.championPlayerId).toBe('p-f')

    expect(places(finished, state, TIE_SEATS)).toEqual(TIE_PLACES)
    expect(serverFinalRanks(finished, TIE_SEATS, state)).toEqual(TIE_PLACES)
    // The order the table is stored in does not matter.
    expect(places(finished, { ...state, table: [...TIE_TABLE].reverse() }, TIE_SEATS)).toEqual(TIE_PLACES)
    // It is not the league16 order either: that one follows the stored table, so the full tie would
    // come out in seat order (p-e 5th, p-d 6th).
    const league16Order = weekendRotationFinalOrder('league16', state, TIE_SEATS.map((player) => player.id))
    expect([league16Order.indexOf('p-e') + 1, league16Order.indexOf('p-d') + 1]).toEqual([5, 6])
  })

  it.each(ROUND_ROBIN)('gives no place before a %s room ends, outside the table or outside a league', (competition) => {
    const live = room(competition, { status: 'live', current_round: 9 })
    expect(Object.values(places(live, leagueState(TIE_TABLE, 9), TIE_SEATS))).toEqual(TIE_SEATS.map(() => null))
    const state = completedLikeTheServer(leagueState(TIE_TABLE, 10), TIE_SEATS)
    expect(multiplayerLeagueFinalPlace(room(competition), state, TIE_SEATS, 'spectator')).toBeNull()
    expect(multiplayerLeagueFinalPlace(room('champions'), state, TIE_SEATS, 'p-b')).toBeNull()
  })

  it.each(ROUND_ROBIN)('matches final_rank in a %s room played to the end on the server bundle, with a tie on points', (competition) => {
    let checked = false
    for (let seed = 1; seed <= 40 && !checked; seed++) {
      // Six seats of nearly the same strength, two of them CPUs.
      const players = Array.from({ length: 6 }, (_, index) => seat(`p${index + 1}`, index + 1, {
        is_cpu: index >= 4,
        average: 78 + index,
        xi: makeXi(78 + index),
      }))
      let current = room(competition, { status: 'ready', seed })
      let state: MultiplayerLiveState | null = null
      while (nextMultiplayerRoundAvailable(current, players)) {
        // The server simulates English on the bundled Brasileirão schedule (startLiveRound).
        const simulationRoom = competition === 'english' ? { ...current, competition: 'brasileirao' as const } : current
        state = buildAuthoritativeMultiplayerLiveRound(simulationRoom, players, 'fast') as MultiplayerLiveState
        current = { ...current, current_round: current.current_round + 1, live_state: state }
      }
      expect(current.current_round).toBe(10)
      const points = state!.table!.map((row) => row.pts)
      if (new Set(points).size === points.length) continue
      checked = true

      const final = completedLikeTheServer(state!, players)
      const finished = { ...current, status: 'finished' as const, live_state: final }
      const clientPlaces = places(finished, final, players)
      expect(clientPlaces).toEqual(serverFinalRanks(finished, players, final))
      expect(clientPlaces[final.championPlayerId!]).toBe(1)
      expect(Object.values(clientPlaces).sort()).toEqual([1, 2, 3, 4, 5, 6])
    }
    expect(checked).toBe(true)
  })

  it('keeps the league16 place on the Weekend final order', () => {
    const players = Array.from({ length: 16 }, (_, index) => seat(`p${index + 1}`, index + 1, {
      is_cpu: index >= 6,
      average: 70 + index,
      xi: makeXi(70 + index),
    }))
    let current = weekendRoom('league16', { status: 'ready' })
    let state: MultiplayerLiveState | null = null
    while (nextMultiplayerRoundAvailable(current, players)) {
      state = buildMultiplayerLiveRound(current, players, 'fast')
      current = { ...current, current_round: current.current_round + 1, live_state: state }
    }
    expect(state?.tournamentComplete).toBe(true)
    const finished = { ...current, status: 'finished' as const }
    // The PR #40 formula: the seat's index in weekendRotationFinalOrder, seats in slot order.
    const order = weekendRotationFinalOrder('league16', state, players.map((player) => player.id))
    const clientPlaces = places(finished, state!, players)
    expect(clientPlaces).toEqual(Object.fromEntries(players.map((player) => [player.id, order.indexOf(player.id) + 1])))
    expect(clientPlaces).toEqual(serverFinalRanks(finished, players, state!))
  })
})
