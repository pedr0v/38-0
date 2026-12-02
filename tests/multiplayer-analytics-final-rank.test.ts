// final_rank on multiplayer_room_completed (PostHog) is the seat's multiplayer_results.final_rank.
//
// multiplayerFinalRank (src/multiplayerAnalytics.ts) runs the server's own finalRankByPlayer
// (supabase/functions/_shared/multiplayerResultRows.ts) on the snapshot's room, seats and final
// live_state. Every test here compares it with the final_rank that buildMultiplayerResultRows writes
// (persistMultiplayerResults and the settlement sweeper), not with an order written by hand, so the
// tests hold whatever order the server uses. The Brasileirão wins tiebreak (BR_WINS gate, inert
// today: Number.MAX_SAFE_INTEGER) is the server's to adopt; the analytics follow it with no client
// change. The gate is turned on by giving the room that engine version, or by lowering the constant
// with vi.doMock (the real value in src/engine/engineVersion.ts never changes).
import { describe, expect, it, vi } from 'vitest'
import { BR_WINS_TIEBREAK_FROM_ENGINE_VERSION, ENGINE_VERSION } from '../src/engine/engineVersion'
import type { XIEntry } from '../src/engine/sim'
import {
  MULTIPLAYER_ROOM_SIZES,
  isRoundRobinMultiplayerCompetition,
  multiplayerCompetitionConfig,
  type MultiplayerCompetition,
  type MultiplayerLiveState,
  type MultiplayerPlayer,
  type MultiplayerRoom,
  type MultiplayerTableRow,
} from '../src/multiplayer'
import { multiplayerFinalRank } from '../src/multiplayerAnalytics'
import { sortMultiplayerTableRows } from '../src/multiplayerLive'
import { buildAuthoritativeMultiplayerLiveRound } from '../supabase/functions/_shared/engineBundle.mjs'
import { buildMultiplayerResultRows } from '../supabase/functions/_shared/multiplayerResultRows'
import type { Row } from '../supabase/functions/_shared/rowValues'

const GATE_ON = BR_WINS_TIEBREAK_FROM_ENGINE_VERSION
const GATE_OFF = ENGINE_VERSION
const ROUND_ROBIN = ['brasileirao', 'brasileirao2026', 'english'] as const
type RoundRobinLeague = typeof ROUND_ROBIN[number]
type Analytics = typeof import('../src/multiplayerAnalytics')
type Server = typeof import('../supabase/functions/_shared/multiplayerResultRows')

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

// A seat as the snapshot carries it. Human seats have an account, so the server writes their
// final_rank; CPU seats are ranked too but get no result row.
function seat(id: string, slot: number, options: { cpu?: boolean } = {}): MultiplayerPlayer {
  return {
    id,
    room_id: 'room-1',
    user_key: null,
    slot_number: slot,
    display_name: `Jogador ${slot}`,
    draft_status: 'confirmed',
    picks_count: 11,
    average: 82,
    xi: makeXi(82),
    is_cpu: options.cpu === true,
    confirmed_at: '2026-06-29T00:00:00.000Z',
    joined_at: '2026-06-29T00:00:00.000Z',
    last_seen_at: '2026-06-29T00:00:00.000Z',
    ...(options.cpu ? {} : { auth_user_id: `user-${id}` }),
  } as MultiplayerPlayer
}

// Equal squads: many draws in the leagues, so points ties are common.
function seats(count: number): MultiplayerPlayer[] {
  return Array.from({ length: count }, (_, index) => seat(`p${String(index + 1).padStart(2, '0')}`, index + 1))
}

function roomRow(competition: MultiplayerCompetition, engineVersion: number, capacity: number): MultiplayerRoom {
  return {
    id: 'room-1',
    code: 'ABC123',
    visibility: 'private',
    competition,
    ...multiplayerCompetitionConfig(competition),
    capacity,
    status: 'ready',
    seed: 1,
    engine_version: engineVersion,
    host_player_id: null,
    current_round: 0,
    live_state: null,
    settings: null,
    created_at: '2026-06-29T00:00:00.000Z',
    updated_at: '2026-06-29T00:00:00.000Z',
    started_at: '2026-06-29T00:00:00.000Z',
  }
}

function finishedLeagueRoom(league: RoundRobinLeague, engineVersion: number, table: MultiplayerTableRow[]): MultiplayerRoom {
  const liveState: MultiplayerLiveState = {
    roundNumber: 38,
    label: 'Rodada 38',
    createdAt: '2026-06-29T00:00:00.000Z',
    status: 'complete',
    phase: 'finished',
    speed: 'normal',
    fixtures: [],
    readyPlayerIds: [],
    table,
    tournamentComplete: true,
  }
  return { ...roomRow(league, engineVersion, 20), status: 'finished', live_state: liveState }
}

// final_rank of every human seat, as persistMultiplayerResults and the settlement sweeper write it.
function writtenFinalRanks(room: MultiplayerRoom, players: MultiplayerPlayer[], server?: Server): Record<string, number> {
  const build = server?.buildMultiplayerResultRows ?? buildMultiplayerResultRows
  const built = build({
    room: room as unknown as Row,
    players: players as unknown as Row[],
    liveState: room.live_state as unknown as Row,
    dailyAttemptByUser: new Map(),
    fallbackEngineVersion: ENGINE_VERSION,
    now: '2026-11-06T00:00:00.000Z',
  })
  return Object.fromEntries((built?.rows ?? []).map((row) => [String(row.user_id).replace('user-', ''), Number(row.final_rank)]))
}

// What multiplayer_room_completed sends for every human seat.
function sentFinalRanks(room: MultiplayerRoom, players: MultiplayerPlayer[], analytics?: Analytics): Record<string, number | undefined> {
  const rank = analytics?.multiplayerFinalRank ?? multiplayerFinalRank
  return Object.fromEntries(players.filter((player) => !player.is_cpu).map((player) => [player.id, rank(room, players, player.id)]))
}

// Tied on 3 points: A has more wins, B the better goal difference.
const CLASSIC: MultiplayerTableRow[] = [
  { playerId: 'A', played: 2, w: 1, d: 0, l: 1, gf: 2, ga: 3, pts: 3 },
  { playerId: 'B', played: 3, w: 0, d: 3, l: 0, gf: 2, ga: 2, pts: 3 },
]
const CLASSIC_SEATS = [seat('A', 1), seat('B', 2)]

describe('A 1W 0D 1L GD −1 against B 0W 3D 0L GD 0, tied on points', () => {
  it.each([
    { league: 'brasileirao', gate: 'inactive', engineVersion: GATE_OFF },
    { league: 'brasileirao2026', gate: 'inactive', engineVersion: GATE_OFF },
    { league: 'english', gate: 'inactive', engineVersion: GATE_OFF },
    { league: 'brasileirao', gate: 'active', engineVersion: GATE_ON },
    { league: 'brasileirao2026', gate: 'active', engineVersion: GATE_ON },
    { league: 'english', gate: 'active', engineVersion: GATE_ON },
  ] as const)('$league, gate $gate: the event sends the final_rank the server writes', ({ league, gate, engineVersion }) => {
    const room = finishedLeagueRoom(league, engineVersion, CLASSIC)
    const sent = sentFinalRanks(room, CLASSIC_SEATS)

    expect(sent).toEqual(writtenFinalRanks(room, CLASSIC_SEATS))
    if (gate === 'inactive' || league === 'english') {
      // No wins tiebreak: goal difference first, in the live table, on the server and in the event.
      expect(sortMultiplayerTableRows(CLASSIC, ['A', 'B'], league, engineVersion).map((row) => row.playerId)).toEqual(['B', 'A'])
      expect(sent).toEqual({ B: 1, A: 2 })
    }
  })
})

describe('the real BR_WINS_TIEBREAK_FROM_ENGINE_VERSION lowered to the current engine (simulated cutover)', () => {
  it('keeps the event on the final_rank the server writes, in every round-robin league', async () => {
    vi.resetModules()
    vi.doMock('../src/engine/engineVersion', async (importOriginal) => ({
      ...await importOriginal<typeof import('../src/engine/engineVersion')>(),
      BR_WINS_TIEBREAK_FROM_ENGINE_VERSION: ENGINE_VERSION,
    }))
    try {
      const engine = await import('../src/engine/sim')
      const analytics = await import('../src/multiplayerAnalytics')
      const server = await import('../supabase/functions/_shared/multiplayerResultRows')
      // Not vacuous: rooms on the current engine now break points ties by wins in the live table.
      expect(engine.leagueUsesWinsTiebreak('brasileirao', ENGINE_VERSION)).toBe(true)
      expect(engine.leagueUsesWinsTiebreak('brasileirao2026', ENGINE_VERSION)).toBe(true)
      expect(engine.leagueUsesWinsTiebreak('english', ENGINE_VERSION)).toBe(false)

      for (const league of ROUND_ROBIN) {
        for (const engineVersion of [ENGINE_VERSION, ENGINE_VERSION - 1]) {
          const room = finishedLeagueRoom(league, engineVersion, CLASSIC)
          expect(sentFinalRanks(room, CLASSIC_SEATS, analytics), `${league} engine ${engineVersion}`)
            .toEqual(writtenFinalRanks(room, CLASSIC_SEATS, server))
        }
      }
    } finally {
      vi.doUnmock('../src/engine/engineVersion')
      vi.resetModules()
    }
  })
})

// A room played round by round with the engine bundle the multiplayer-room function runs, up to
// the state the server stores when the tournament ends.
function playRoom(competition: MultiplayerCompetition, seed: number, players: MultiplayerPlayer[], engineVersion = GATE_OFF): MultiplayerRoom {
  const room = { ...roomRow(competition, engineVersion, players.length), seed }
  // multiplayer-room simulates English rooms on the Brasileirão format and keeps the English league.
  const simulationRoom = competition === 'english' ? { ...room, competition: 'brasileirao' as const } : room
  // Every league room (Bundesliga, Serie A and Ligue 1 too), not only the three of ROUND_ROBIN.
  const roundRobin = isRoundRobinMultiplayerCompetition(competition)
  let state: MultiplayerLiveState | null = null
  for (let round = 0; round < 200 && state?.tournamentComplete !== true; round++) {
    state = buildAuthoritativeMultiplayerLiveRound({ ...simulationRoom, current_round: round, live_state: state }, players) as MultiplayerLiveState | null
    if (!state) throw new Error(`${competition}: no round ${round + 1}`)
    // maybeCompleteRoundRobinLiveState (multiplayer-room) closes a league after its last round.
    if (roundRobin && state.roundNumber === (players.length - 1) * 2) state = { ...state, phase: 'finished', tournamentComplete: true }
  }
  expect(state?.tournamentComplete, `${competition} seed ${seed} ends`).toBe(true)
  return { ...room, status: 'finished', current_round: state!.roundNumber, live_state: state }
}

describe('rooms played to the end by the server engine', () => {
  it.each(Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[])('%s: every seat gets the final_rank the server writes', (competition) => {
    const size = MULTIPLAYER_ROOM_SIZES[competition][0]
    for (const seed of [1, 2, 3]) {
      const players = seats(size)
      const room = playRoom(competition, seed, players)
      const sent = sentFinalRanks(room, players)

      // Every seat, including the ones out before the knockout, gets a distinct place.
      expect(Object.values(sent).sort((a, b) => a! - b!), `${competition} seed ${seed}`)
        .toEqual(Array.from({ length: size }, (_, index) => index + 1))
      expect(sent, `${competition} seed ${seed}`).toEqual(writtenFinalRanks(room, players))
    }
  })

  it.each(['brasileirao', 'brasileirao2026'] as const)('%s with the gate active: every seat gets the final_rank the server writes', (league) => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const players = seats(20)
      const room = playRoom(league, seed, players, GATE_ON)
      expect(sentFinalRanks(room, players), `${league} seed ${seed}`).toEqual(writtenFinalRanks(room, players))
    }
  })
})

describe('multiplayerFinalRank outside a finished room', () => {
  it('sends nothing until the tournament is complete, when the server writes no result', () => {
    const room = finishedLeagueRoom('brasileirao', GATE_OFF, CLASSIC)
    const playing: MultiplayerRoom = { ...room, status: 'ready', live_state: { ...room.live_state!, phase: 'league', tournamentComplete: undefined } }
    expect(multiplayerFinalRank(playing, CLASSIC_SEATS, 'A')).toBeUndefined()
    expect(multiplayerFinalRank({ ...room, live_state: null }, CLASSIC_SEATS, 'A')).toBeUndefined()
    expect(multiplayerFinalRank(null, CLASSIC_SEATS, 'A')).toBeUndefined()
    expect(multiplayerFinalRank(room, CLASSIC_SEATS, undefined)).toBeUndefined()
    expect(multiplayerFinalRank(room, CLASSIC_SEATS, 'not-a-seat')).toBeUndefined()
    expect(multiplayerFinalRank(room, CLASSIC_SEATS, 'A')).toBe(2)
  })

  it('ranks a seat the bracket does not resolve like the server: after the knockout, in seat order, CPU seats included', () => {
    // p1 beat p2 in the final. p3 (CPU) and p4 never reached the bracket: the server places them
    // after every knockout seat, by seat order.
    const players = [seat('p1', 1), seat('p2', 2), seat('p3', 3, { cpu: true }), seat('p4', 4)]
    const room: MultiplayerRoom = {
      ...roomRow('champions', GATE_OFF, 4),
      status: 'finished',
      live_state: {
        roundNumber: 9,
        label: 'Final',
        createdAt: '2026-06-29T00:00:00.000Z',
        status: 'complete',
        phase: 'finished',
        speed: 'normal',
        fixtures: [],
        readyPlayerIds: [],
        tournamentComplete: true,
        championPlayerId: 'p1',
        bracket: [{
          label: 'Final',
          fixtures: [{ id: 'final', homePlayerId: 'p1', awayPlayerId: 'p2', homeName: 'Jogador 1', awayName: 'Jogador 2', winnerPlayerId: 'p1' }],
        }],
      },
    }
    expect(sentFinalRanks(room, players)).toEqual({ p1: 1, p2: 2, p4: 4 })
    expect(sentFinalRanks(room, players)).toEqual(writtenFinalRanks(room, players))
  })
})
