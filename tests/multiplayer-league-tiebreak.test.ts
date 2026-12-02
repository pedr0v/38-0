// The live league table and the server's ranking of it must agree on the Brasileirão wins tiebreak.
//
// A round-robin room's live table is sorted by sortTable (src/engine/sim.ts) with the room's league
// and engine_version (src/multiplayerLive.ts, which the server runs from the engine bundle). The
// server ranks the same rows again with rankedLeagueTableRows
// (supabase/functions/_shared/multiplayerResultRows.ts): its first row is the champion of
// maybeCompleteRoundRobinLiveState and its order is final_rank (finalRankByPlayer). From
// BR_WINS_TIEBREAK_FROM_ENGINE_VERSION on (inert today: Number.MAX_SAFE_INTEGER), sortTable ranks
// brasileirao and brasileirao2026 by points, wins, goal difference, goals scored.
//
// Most tests turn the gate on by giving the room that engine version, as tests/engine.test.ts and
// tests/multiplayer.test.ts do. The cutover test lowers the constant itself with vi.doMock; the real
// value in src/engine/engineVersion.ts never changes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BR_WINS_TIEBREAK_FROM_ENGINE_VERSION, ENGINE_VERSION } from '../src/engine/engineVersion'
import { sortTable, type League, type TableRow, type XIEntry } from '../src/engine/sim'
import { ALL_LEAGUES } from '../src/gameModes'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig, type MultiplayerCompetition, type MultiplayerTableRow } from '../src/multiplayer'
import { sortMultiplayerTableRows } from '../src/multiplayerLive'
import { buildAuthoritativeMultiplayerLiveRound } from '../supabase/functions/_shared/engineBundle.mjs'
import {
  buildMultiplayerResultRows,
  finalRankByPlayer,
  rankedLeagueTableRows,
} from '../supabase/functions/_shared/multiplayerResultRows'
import type { Row } from '../supabase/functions/_shared/rowValues'
import { AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS } from '../supabase/functions/_shared/multiplayerAmericasLeagues'

const GATE_ON = BR_WINS_TIEBREAK_FROM_ENGINE_VERSION
const GATE_OFF = ENGINE_VERSION
type RoundRobinLeague = 'brasileirao' | 'brasileirao2026' | 'english'

interface Standing { id: string; w: number; d: number; l: number; gf: number; ga: number }

function tableRows(standings: Standing[]): MultiplayerTableRow[] {
  return standings.map(({ id, w, d, l, gf, ga }) => ({ playerId: id, played: w + d + l, w, d, l, gf, ga, pts: 3 * w + d }))
}

// Tied on 3 points: A has more wins, B the better goal difference.
const CLASSIC = tableRows([
  { id: 'A', w: 1, d: 0, l: 1, gf: 2, ga: 3 },
  { id: 'B', w: 0, d: 3, l: 0, gf: 2, ga: 2 },
])

// sortTable on the rows in seat order, the way multiplayerLive builds the live table.
function engineOrder(rows: MultiplayerTableRow[], league: League, engineVersion?: number, sort = sortTable): string[] {
  const table: TableRow[] = rows.map((row, team) => ({ team, pts: row.pts, w: row.w, d: row.d, l: row.l, gf: row.gf, ga: row.ga }))
  return sort(table, league, engineVersion).map((row) => rows[row.team].playerId)
}

function serverOrder(rows: MultiplayerTableRow[], room: Row): string[] {
  return rankedLeagueTableRows({ table: rows }, room).map((row) => String(row.playerId))
}

// A multiplayer_rooms row. In the round-robin competitions the league is the competition.
function roomRow(league: RoundRobinLeague, engineVersion: number | undefined): Row {
  return {
    id: 'room-1',
    code: 'ABC123',
    visibility: 'private',
    competition: league,
    league,
    mode: 'roundRobin',
    ...(engineVersion === undefined ? {} : { engine_version: engineVersion }),
  }
}

// final_rank of every seat, as persistMultiplayerResults and the settlement sweeper write it.
function finalRanks(room: Row, rows: MultiplayerTableRow[]): Record<string, number> {
  const players = rows.map((row, index) => ({
    id: row.playerId,
    auth_user_id: `user-${row.playerId}`,
    slot_number: index + 1,
    display_name: `Jogador ${index + 1}`,
    draft_status: 'confirmed',
  }))
  const built = buildMultiplayerResultRows({
    room,
    players,
    liveState: { tournamentComplete: true, table: rows },
    dailyAttemptByUser: new Map(),
    fallbackEngineVersion: ENGINE_VERSION,
    now: '2026-11-06T00:00:00.000Z',
  })
  return Object.fromEntries((built?.rows ?? []).map((row) => [String(row.user_id).replace('user-', ''), Number(row.final_rank)]))
}

function rankMap(ranks: Map<string, number>): Record<string, number> {
  return Object.fromEntries(ranks)
}

describe('rankedLeagueTableRows breaks points ties like the live table (BR_WINS gate)', () => {
  it.each([
    { name: 'gate inactive (current engine): brasileirao', league: 'brasileirao', engineVersion: GATE_OFF, first: 'B' },
    { name: 'gate inactive (current engine): brasileirao2026', league: 'brasileirao2026', engineVersion: GATE_OFF, first: 'B' },
    { name: 'gate inactive (current engine): english', league: 'english', engineVersion: GATE_OFF, first: 'B' },
    { name: 'gate active: brasileirao', league: 'brasileirao', engineVersion: GATE_ON, first: 'A' },
    { name: 'gate active: brasileirao2026', league: 'brasileirao2026', engineVersion: GATE_ON, first: 'A' },
    { name: 'gate active: english, a league without the tiebreak', league: 'english', engineVersion: GATE_ON, first: 'B' },
  ] as const)('A 1W 0D 1L GD −1 against B 0W 3D 0L GD 0, $name', ({ league, engineVersion, first }) => {
    const order = first === 'A' ? ['A', 'B'] : ['B', 'A']
    const room = roomRow(league, engineVersion)

    // The live table: sortTable, and the multiplayerLive path that writes live_state.table.
    expect(engineOrder(CLASSIC, league, engineVersion)).toEqual(order)
    expect(sortMultiplayerTableRows(CLASSIC, ['A', 'B'], league, engineVersion).map((row) => row.playerId)).toEqual(order)
    // The server: champion (first row), finalRankByPlayer and the final_rank it writes.
    expect(serverOrder(CLASSIC, room)).toEqual(order)
    expect(rankMap(finalRankByPlayer(room, [], { table: CLASSIC }))).toEqual({ [order[0]]: 1, [order[1]]: 2 })
    expect(finalRanks(room, CLASSIC)).toEqual({ [order[0]]: 1, [order[1]]: 2 })
  })

  it('matches sortTable in every league and engine version', () => {
    // Points ties broken at every level: wins against goal difference (P1/P2 and P5/P6), goal
    // difference (P3/P4) and goals scored (P7/P8). No two rows tie on everything.
    const rows = tableRows([
      { id: 'P1', w: 3, d: 1, l: 2, gf: 7, ga: 8 },
      { id: 'P2', w: 2, d: 4, l: 0, gf: 9, ga: 4 },
      { id: 'P3', w: 2, d: 2, l: 2, gf: 6, ga: 6 },
      { id: 'P4', w: 2, d: 2, l: 2, gf: 8, ga: 7 },
      { id: 'P5', w: 1, d: 3, l: 2, gf: 4, ga: 7 },
      { id: 'P6', w: 0, d: 6, l: 0, gf: 3, ga: 3 },
      { id: 'P7', w: 1, d: 1, l: 4, gf: 5, ga: 9 },
      { id: 'P8', w: 1, d: 1, l: 4, gf: 6, ga: 10 },
    ])
    // Not vacuous: the gate changes this table's order.
    expect(engineOrder(rows, 'brasileirao', GATE_ON)).not.toEqual(engineOrder(rows, 'brasileirao', GATE_OFF))

    // Every league a room can carry: the ones a room competition maps to. The MLS, Liga MX and
    // Argentine league rooms play a league phase + knockout: finalRankByPlayer ranks them by the
    // bracket and never reaches rankedLeagueTableRows, so their own tiebreak in the league table
    // (src/engine/leagues.ts) is no claim about it.
    const roomLeagues = new Set((Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[])
      .filter((competition) => !(AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS as readonly string[]).includes(competition))
      .map((competition) => multiplayerCompetitionConfig(competition).league))
    expect(ALL_LEAGUES.filter((league) => !roomLeagues.has(league))).toEqual(['mls', 'ligamx', 'argentina'])
    for (const league of ALL_LEAGUES.filter((item) => roomLeagues.has(item))) {
      for (const engineVersion of [undefined, 1, 6, GATE_OFF, GATE_ON]) {
        const room = { league, ...(engineVersion === undefined ? {} : { engine_version: engineVersion }) }
        expect(serverOrder(rows, room), `${league} engine ${engineVersion}`).toEqual(engineOrder(rows, league, engineVersion))
      }
    }
  })

  it('still breaks a full tie by playerId, with the gate on and off', () => {
    // Same points, wins, goal difference and goals: the one place where the two orders already
    // differed and still do. The engine falls back to seat order (Z sits first); the server keeps
    // its own last tiebreak, the playerId.
    const rows = tableRows([
      { id: 'Z', w: 1, d: 1, l: 1, gf: 3, ga: 3 },
      { id: 'A', w: 1, d: 1, l: 1, gf: 3, ga: 3 },
    ])
    for (const engineVersion of [GATE_OFF, GATE_ON]) {
      expect(engineOrder(rows, 'brasileirao', engineVersion)).toEqual(['Z', 'A'])
      expect(serverOrder(rows, roomRow('brasileirao', engineVersion))).toEqual(['A', 'Z'])
    }
  })

  it('reads the competition when the room row has no league column (settlement sweeper)', () => {
    // mpSettlement/sweep.ts selects competition and engine_version, not league.
    for (const league of ['brasileirao', 'brasileirao2026', 'english'] as const) {
      for (const engineVersion of [GATE_OFF, GATE_ON]) {
        const sweeperRow = roomRow(league, engineVersion)
        delete sweeperRow.league
        expect(serverOrder(CLASSIC, sweeperRow), `${league} engine ${engineVersion}`).toEqual(engineOrder(CLASSIC, league, engineVersion))
        expect(finalRanks(sweeperRow, CLASSIC)).toEqual(finalRanks(roomRow(league, engineVersion), CLASSIC))
      }
    }
  })

  it('keeps goal difference first for a room without engine_version, like the engine', () => {
    expect(engineOrder(CLASSIC, 'brasileirao', undefined)).toEqual(['B', 'A'])
    expect(serverOrder(CLASSIC, roomRow('brasileirao', undefined))).toEqual(['B', 'A'])
  })
})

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

// Equal squads draw a lot, so points ties are common. Zero-padded ids keep the playerId order equal
// to the seat order, so even a full tie ranks the same on both sides.
const SEATS: Row[] = Array.from({ length: 20 }, (_, index) => ({
  id: `p${String(index + 1).padStart(2, '0')}`,
  room_id: 'room-1',
  user_key: null,
  slot_number: index + 1,
  display_name: `Jogador ${index + 1}`,
  draft_status: 'confirmed',
  picks_count: 11,
  average: 82,
  xi: makeXi(82),
  confirmed_at: '2026-06-29T00:00:00.000Z',
  joined_at: '2026-06-29T00:00:00.000Z',
  last_seen_at: '2026-06-29T00:00:00.000Z',
}))

// The 38 rounds of a 20-seat room, built by the engine bundle the multiplayer-room function runs.
function playRoom(league: RoundRobinLeague, seed: number, engineVersion: number) {
  const room: Row = {
    ...roomRow(league, engineVersion),
    capacity: 20,
    status: 'ready',
    seed,
    host_player_id: 'p01',
    current_round: 0,
    live_state: null,
    created_at: '2026-06-29T00:00:00.000Z',
    updated_at: '2026-06-29T00:00:00.000Z',
    started_at: null,
  }
  // multiplayer-room simulates English rooms on the Brasileirão format and keeps the English league.
  const simulationRoom = league === 'english' ? { ...room, competition: 'brasileirao' } : room
  let state: Row | null = null
  for (let round = 0; round < 38; round++) {
    state = buildAuthoritativeMultiplayerLiveRound({ ...simulationRoom, current_round: round, live_state: state }, SEATS)
  }
  const liveOrder = ((state?.table ?? []) as MultiplayerTableRow[]).map((row) => row.playerId)
  return { room, state: state ?? {}, liveOrder }
}

describe('a 20-seat round-robin room played to the end', () => {
  it.each(['brasileirao', 'brasileirao2026'] as const)('%s with the gate active: the server crowns and ranks like the live table', (league) => {
    // The first seed in 1..400 whose live table puts on top a team that goal difference would not.
    const seed = Array.from({ length: 400 }, (_, index) => index + 1).find((candidate) => {
      const { room, state, liveOrder } = playRoom(league, candidate, GATE_ON)
      const goalDifferenceFirst = rankedLeagueTableRows(state, { ...room, engine_version: GATE_OFF })
      return liveOrder[0] !== goalDifferenceFirst[0]?.playerId
    })
    expect(seed, 'a seed where the wins tiebreak decides the title').toBeDefined()

    const { room, state, liveOrder } = playRoom(league, seed!, GATE_ON)
    expect(liveOrder).toHaveLength(20)
    expect(rankedLeagueTableRows(state, room).map((row) => row.playerId)).toEqual(liveOrder)
    expect(rankMap(finalRankByPlayer(room, SEATS, state))).toEqual(
      Object.fromEntries(liveOrder.map((playerId, index) => [playerId, index + 1])),
    )

    // The same room on the current engine keeps goal difference first, on both sides.
    const current = playRoom(league, seed!, GATE_OFF)
    expect(current.liveOrder).not.toEqual(liveOrder)
    expect(rankedLeagueTableRows(current.state, current.room).map((row) => row.playerId)).toEqual(current.liveOrder)
  })

  it('english with the gate version: both sides keep goal difference first', () => {
    for (const seed of [1, 2, 3]) {
      const { room, state, liveOrder } = playRoom('english', seed, GATE_ON)
      expect(rankedLeagueTableRows(state, room).map((row) => row.playerId)).toEqual(liveOrder)
      expect(playRoom('english', seed, GATE_OFF).liveOrder).toEqual(liveOrder)
    }
  })
})

describe('the real BR_WINS_TIEBREAK_FROM_ENGINE_VERSION', () => {
  it('flips the live table and the server ranking together when it is lowered (simulated cutover)', async () => {
    vi.resetModules()
    vi.doMock('../src/engine/engineVersion', async (importOriginal) => ({
      ...await importOriginal<typeof import('../src/engine/engineVersion')>(),
      BR_WINS_TIEBREAK_FROM_ENGINE_VERSION: ENGINE_VERSION,
    }))
    try {
      const engine = await import('../src/engine/sim')
      const server = await import('../supabase/functions/_shared/multiplayerResultRows')
      const order = (league: RoundRobinLeague, engineVersion: number) => ({
        engine: engineOrder(CLASSIC, league, engineVersion, engine.sortTable),
        server: server.rankedLeagueTableRows({ table: CLASSIC }, roomRow(league, engineVersion)).map((row) => row.playerId),
      })

      expect(engine.leagueUsesWinsTiebreak('brasileirao', ENGINE_VERSION)).toBe(true)
      expect(order('brasileirao', ENGINE_VERSION)).toEqual({ engine: ['A', 'B'], server: ['A', 'B'] })
      expect(order('brasileirao2026', ENGINE_VERSION)).toEqual({ engine: ['A', 'B'], server: ['A', 'B'] })
      expect(order('english', ENGINE_VERSION)).toEqual({ engine: ['B', 'A'], server: ['B', 'A'] })
      // Rooms created before the cutover keep their rule.
      expect(order('brasileirao', ENGINE_VERSION - 1)).toEqual({ engine: ['B', 'A'], server: ['B', 'A'] })
    } finally {
      vi.doUnmock('../src/engine/engineVersion')
      vi.resetModules()
    }
  })
})

describe('maybeCompleteRoundRobinLiveState', () => {
  it('crowns the first row of rankedLeagueTableRows for the room', () => {
    // The round shell of both room runtimes (advanceLiveRound and RoomDO's round builder).
    const fn = readFileSync(join(process.cwd(), 'supabase/functions/_shared/multiplayerLiveRound.ts'), 'utf8')
    const completion = fn.slice(fn.indexOf('export function maybeCompleteRoundRobinLiveState'), fn.indexOf('function cleanLiveFixture'))
    expect(completion).toContain('const championPlayerId = text(rankedLeagueTableRows(liveState, room)[0]?.playerId)')
  })
})
