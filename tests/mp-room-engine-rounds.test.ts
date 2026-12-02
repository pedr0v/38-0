// The round shell both room runtimes run (supabase/functions/_shared/multiplayerLiveRound.ts): the
// legacy Edge Function's advanceLiveRound over its rows (simulateLiveRound), and RoomDO's round
// builder over the reducer's input (buildRoomLiveRound, workers/mp-rooms/src/roomDeps.ts), both on
// the engine bundle. The same room gives the same round either way; the shell's own rules (the
// English schedule, the round number, the end of a league) and its failures are pinned here.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { leagueProfile, regularPhaseShape } from '../src/engine/leagues'
import {
  MULTIPLAYER_ASSIST_ROWS_MAX,
  MULTIPLAYER_ROOM_SIZES,
  MULTIPLAYER_SCORER_ROWS_MAX,
  multiplayerCompetitionConfig,
  type MultiplayerCompetition,
} from '../src/multiplayer'
import type { RoomLiveRoundInput, RoomLiveRoundResult } from '../supabase/functions/_shared/mpCore/room.ts'
import {
  buildRoomLiveRound,
  liveGroupSeatsMax,
  roomLiveRoundRows,
  simulateLiveRound,
  type LiveRoundEngine,
} from '../supabase/functions/_shared/multiplayerLiveRound.ts'
import { cleanName, finalRankByPlayer, rankedLeagueTableRows } from '../supabase/functions/_shared/multiplayerResultRows.ts'
import { multiplayerResultStatsByPlayer } from '../supabase/functions/_shared/multiplayerResultStats.ts'
import { roomDeps, roomEngine } from '../workers/mp-rooms/src/roomDeps.ts'

type Row = Record<string, unknown>

const rootDir = resolve(import.meta.dirname, '..')
const read = (path: string) => readFileSync(resolve(rootDir, path), 'utf8')

const ROOM_ID = '11111111-1111-4111-8111-111111111111'
const POSITIONS = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'PE', 'CA']

// competition, league, mode (multiplayerCompetitionConfig) and the one room size of each
// (MULTIPLAYER_ROOM_SIZES, src/multiplayer.ts).
interface Kind {
  competition: string
  league: string
  mode: string
  capacity: number
}
const WORLD_CUP_2026: Kind = { competition: 'worldcup2026', league: 'wc2026', mode: 'worldcup', capacity: 48 }
const BRASILEIRAO: Kind = { competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin', capacity: 20 }
const ENGLISH: Kind = { competition: 'english', league: 'english', mode: 'roundRobin', capacity: 20 }
const COPA_DO_BRASIL: Kind = { competition: 'copadobrasil', league: 'brasileirao', mode: 'copadobrasil', capacity: 64 }
const COPA_AMERICA: Kind = { competition: 'copaamerica', league: 'copaamerica', mode: 'copaamerica', capacity: 16 }

// A room of a competition as createRoom stores it: its league, its mode and its one size.
function kindOf(competition: Exclude<MultiplayerCompetition, 'weekend'>): Kind {
  return { competition, ...multiplayerCompetitionConfig(competition), capacity: MULTIPLAYER_ROOM_SIZES[competition][0] }
}

// Every seat confirmed with an XI: the first `humans` seats are accounts, the rest CPUs.
function seats(kind: Kind, humans = 6): RoomLiveRoundInput['players'] {
  return Array.from({ length: kind.capacity }, (_, index) => {
    const slot = index + 1
    return {
      id: `00000000-0000-4000-8000-${String(slot).padStart(12, '0')}`,
      slot,
      displayName: slot <= humans ? `Técnica ${slot}` : `CPU ${String(slot).padStart(2, '0')}`,
      displayNames: null,
      draftStatus: 'confirmed' as const,
      isCpu: slot > humans,
      xi: POSITIONS.map((pos, at) => ({ pos, name: `Jogador ${slot}-${at}`, overall: 68 + ((slot * 7 + at * 3) % 26) })),
      average: 70 + (slot % 15),
      formationId: '4-3-3',
    }
  })
}

function input(kind: Kind, players: RoomLiveRoundInput['players'], currentRound: number, liveState: Row | null): RoomLiveRoundInput {
  return {
    room: { id: ROOM_ID, seed: 20261127, ...kind, engineVersion: ENGINE_VERSION, stars: false, playStyle: null, currentRound, liveState },
    players,
    speed: 'fast',
  }
}

// The rows of the same room as the legacy runtime reads them (select * of multiplayer_rooms and
// multiplayer_players), with the columns the Durable Object does not carry.
function legacyRows(kind: Kind, players: RoomLiveRoundInput['players'], currentRound: number, liveState: Row | null): { room: Row; players: Row[] } {
  return {
    room: {
      id: ROOM_ID,
      code: 'ABC2345',
      visibility: 'private',
      competition: kind.competition,
      league: kind.league,
      mode: kind.mode,
      capacity: kind.capacity,
      status: 'ready',
      seed: 20261127,
      engine_version: ENGINE_VERSION,
      host_player_id: players[0].id,
      current_round: currentRound,
      live_state: liveState,
      started_at: '2026-11-27T12:00:00.000Z',
      updated_at: '2026-11-27T12:05:00.000Z',
      settings: { roundSpeed: 'fast', stars: false, memberRoom: true, lobbyReadyAt: null, simulationClaim: { round: currentRound + 1, token: 'claim', claimedAt: '2026-11-27T12:05:00.000Z' } },
    },
    players: players.map((player) => ({
      id: player.id,
      room_id: ROOM_ID,
      slot_number: player.slot,
      display_name: player.displayName,
      draft_status: player.draftStatus,
      is_cpu: player.isCpu,
      picks_count: 11,
      average: player.average,
      xi: player.xi,
      formation_id: player.formationId,
      auth_user_id: player.isCpu ? null : `22222222-2222-4222-8222-${String(player.slot).padStart(12, '0')}`,
      guest_token_hash: null,
      last_seen_at: '2026-11-27T12:04:59.000Z',
    })),
  }
}

// The builder stamps its own clock; the reducer replaces createdAt with the room's.
const withoutClock = (state: Row): Row => ({ ...state, createdAt: null })

interface Played {
  rounds: Row[]
  // The engine's own answers, before the shell.
  raw: Row[]
}

// Plays the room to its end through RoomDO's round builder and, round by round, through the
// legacy runtime's simulateLiveRound on its own rows: the two must give the same round.
function play(kind: Kind, players = seats(kind)): Played {
  const rounds: Row[] = []
  const raw: Row[] = []
  let previous: Row | null = null
  for (let currentRound = 0; currentRound < 60; currentRound += 1) {
    const built = buildRoomLiveRound(input(kind, players, currentRound, previous), roomEngine)
    const rows = legacyRows(kind, players, currentRound, previous)
    if (!built.ok) {
      // The legacy runtime refuses the same round.
      expect(() => simulateLiveRound(roomEngine, rows.room, rows.players, 'fast', currentRound + 1)).toThrow(built.error)
      break
    }
    const legacy = simulateLiveRound(roomEngine, rows.room, rows.players, 'fast', currentRound + 1)
    expect(withoutClock(built.liveState)).toEqual(withoutClock(legacy))
    const simulationRoom = kind.competition === 'english' ? { ...rows.room, competition: 'brasileirao' } : rows.room
    raw.push(roomEngine.buildAuthoritativeMultiplayerLiveRound(simulationRoom, rows.players, 'fast') as Row)
    rounds.push(built.liveState)
    // What the room keeps for the next round (reduceRoom's kickoff, then liveView).
    previous = { ...built.liveState, readyPlayerIds: [] }
    if (built.liveState.tournamentComplete === true) break
  }
  return { rounds, raw }
}

function okLive(result: RoomLiveRoundResult): Row {
  if (!result.ok) throw new Error(`expected a round, got ${result.error}`)
  return result.liveState
}

describe('the round shell of both room runtimes', () => {
  it('is wired into RoomDO and into the legacy advanceLiveRound, with the bundle as the engine', () => {
    const worker = read('workers/mp-rooms/src/roomDeps.ts')
    expect(worker).toContain('buildLiveRound: (input) => buildRoomLiveRound(input, roomEngine)')
    expect(worker).toContain("import * as engineBundleModule from '../../../supabase/functions/_shared/engineBundle.mjs'")
    // The auto drafts are tests/mp-room-auto-drafts.test.ts, the verifier tests/mp-room-confirm-draft.test.ts.
    const legacy = read('supabase/functions/multiplayer-room/index.ts')
    const kickoff = legacy.slice(legacy.indexOf('async function advanceLiveRound'), legacy.indexOf('async function autoAdvanceExpiredRound'))
    expect(kickoff).toContain('const nextLiveState = simulateLiveRound(LIVE_ROUND_ENGINE, room, players, speed, expectedRound)')
    expect(legacy).not.toContain('function cleanLiveState')
    expect(legacy).not.toContain('function maybeCompleteRoundRobinLiveState')
    // The bundle is the engine of this build, with the client's limits.
    expect(roomEngine.ENGINE_VERSION).toBe(ENGINE_VERSION)
    expect(roomEngine.MULTIPLAYER_SCORER_ROWS_MAX).toBe(MULTIPLAYER_SCORER_ROWS_MAX)
    expect(roomEngine.MULTIPLAYER_ASSIST_ROWS_MAX).toBe(MULTIPLAYER_ASSIST_ROWS_MAX)
  })

  it('maps the reducer input to the rows the builder reads', () => {
    const players = seats(BRASILEIRAO).slice(0, 4)
    const previous = { roundNumber: 1, fixtures: [] }
    const rows = roomLiveRoundRows({ ...input(BRASILEIRAO, players, 1, previous), speed: 'normal' })
    expect(rows.room).toEqual({
      id: ROOM_ID,
      competition: 'brasileirao',
      league: 'brasileirao',
      mode: 'roundRobin',
      capacity: 20,
      status: 'ready',
      seed: 20261127,
      engine_version: ENGINE_VERSION,
      current_round: 1,
      live_state: previous,
      settings: { roundSpeed: 'normal', stars: false, playStyle: null },
    })
    expect(rows.players[1]).toEqual({
      id: players[1].id,
      room_id: ROOM_ID,
      slot_number: 2,
      display_name: 'Técnica 2',
      draft_status: 'confirmed',
      is_cpu: false,
      average: players[1].average,
      xi: players[1].xi,
      formation_id: '4-3-3',
    })
  })

  it('plays a 48-seat World Cup 2026 to its champion the same way as the legacy runtime', () => {
    // Every seat a human (the launch gate), so the tournament runs to its final.
    const { rounds } = play(WORLD_CUP_2026, seats(WORLD_CUP_2026, 48))
    expect(rounds).toHaveLength(8)
    expect(rounds.map((round) => round.roundNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(rounds[0].phase).toBe('groups')
    expect(rounds[0].fixtures).toHaveLength(24)
    expect(rounds.at(-1)).toMatchObject({ tournamentComplete: true, phase: 'finished', engineVersion: ENGINE_VERSION, readyPlayerIds: [] })
    expect(typeof rounds.at(-1)!.championPlayerId).toBe('string')
  })

  it('plays the knockout cups the same way as the legacy runtime', () => {
    for (const kind of [COPA_DO_BRASIL, COPA_AMERICA]) {
      const { rounds } = play(kind, seats(kind, kind.capacity))
      expect(rounds.length).toBeGreaterThan(2)
      expect(rounds.some((round) => round.phase === 'knockout')).toBe(true)
      expect(rounds.at(-1)).toMatchObject({ tournamentComplete: true, phase: 'finished' })
    }
  })

  it('ends a Brasileirão after its 38th round with the leader as champion, which the engine itself does not', () => {
    const players = seats(BRASILEIRAO)
    const { rounds, raw } = play(BRASILEIRAO, players)
    expect(rounds).toHaveLength(38)
    for (const round of rounds.slice(0, 37)) expect(round).toMatchObject({ tournamentComplete: false, phase: 'league', championPlayerId: null })
    // The engine's last round does not close the league: the shell does (maybeCompleteRoundRobinLiveState).
    expect(raw[37].tournamentComplete).not.toBe(true)
    const last = rounds[37]
    const leader = rankedLeagueTableRows(last, { competition: 'brasileirao', league: 'brasileirao', engine_version: ENGINE_VERSION })[0]
    expect(last).toMatchObject({ roundNumber: 38, phase: 'finished', tournamentComplete: true, championPlayerId: leader.playerId })
    expect(last.championName).toBe(cleanName(players.find((player) => player.id === leader.playerId)!.displayName))
    expect(last.engineVersion).toBe(ENGINE_VERSION)
  })

  it('gives the builder the Brasileirão schedule for an English league, and keeps English for the end of the league', () => {
    const calls: Row[] = []
    const spy: LiveRoundEngine = {
      ...roomEngine,
      buildAuthoritativeMultiplayerLiveRound: (room, players, speed) => {
        calls.push(room)
        return roomEngine.buildAuthoritativeMultiplayerLiveRound(room, players, speed)
      },
    }
    const players = seats(ENGLISH)
    okLive(buildRoomLiveRound(input(ENGLISH, players, 0, null), spy))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ competition: 'brasileirao', league: 'english', mode: 'roundRobin' })
    // The whole league: the Brasileirão's schedule, the English table rule, an English champion.
    const english = play(ENGLISH, players)
    expect(english.rounds).toHaveLength(38)
    const last = english.rounds[37]
    expect(last).toMatchObject({ tournamentComplete: true, phase: 'finished' })
    const leader = rankedLeagueTableRows(last, { competition: 'english', league: 'english', engine_version: ENGINE_VERSION })[0]
    expect(last.championPlayerId).toBe(leader.playerId)
    // Round 1 pairs the seats as a Brasileirão room with the same seed does.
    const brasileirao = okLive(buildRoomLiveRound(input({ ...BRASILEIRAO, league: 'english' }, players, 0, null), roomEngine))
    const pairs = (state: Row) => (state.fixtures as Row[]).map((fixture) => [fixture.homePlayerId, fixture.awayPlayerId])
    expect(pairs(english.rounds[0])).toEqual(pairs(brasileirao))
  })

  it('refuses a round with another number than current_round + 1', () => {
    const players = seats(BRASILEIRAO)
    const next = (shift: number): LiveRoundEngine => ({
      ...roomEngine,
      buildAuthoritativeMultiplayerLiveRound: (room, rows, speed) => {
        const built = roomEngine.buildAuthoritativeMultiplayerLiveRound(room, rows, speed)
        return built && { ...built, roundNumber: Number(built.roundNumber) + shift }
      },
    })
    expect(buildRoomLiveRound(input(BRASILEIRAO, players, 0, null), next(0)).ok).toBe(true)
    expect(buildRoomLiveRound(input(BRASILEIRAO, players, 0, null), next(1))).toEqual({ ok: false, error: 'invalid-live-round' })
    expect(buildRoomLiveRound(input(BRASILEIRAO, players, 0, null), next(-1))).toEqual({ ok: false, error: 'invalid-live-round' })
    const rows = legacyRows(BRASILEIRAO, players, 0, null)
    expect(() => simulateLiveRound(next(1), rows.room, rows.players, 'fast', 1)).toThrow('invalid-live-round')
  })

  it('answers an error, never a throw, when the builder has no round or fails', () => {
    const players = seats(BRASILEIRAO)
    const room = input(BRASILEIRAO, players, 0, null)
    const engine = (build: LiveRoundEngine['buildAuthoritativeMultiplayerLiveRound']): LiveRoundEngine => ({ ...roomEngine, buildAuthoritativeMultiplayerLiveRound: build })
    expect(buildRoomLiveRound(room, engine(() => null))).toEqual({ ok: false, error: 'invalid-live-round' })
    expect(buildRoomLiveRound(room, engine(() => { throw new Error('boom') }))).toEqual({ ok: false, error: 'live-round-exception' })
    expect(buildRoomLiveRound(room, engine(() => { throw new TypeError('Cannot read properties of undefined') }))).toEqual({ ok: false, error: 'live-round-exception' })
    // A fixture cleanLiveState refuses, and a round without fixtures.
    expect(buildRoomLiveRound(room, engine(() => ({ roundNumber: 1, fixtures: [{ homePlayerId: 'a', awayPlayerId: 'b' }] })))).toEqual({ ok: false, error: 'invalid-live-fixture' })
    expect(buildRoomLiveRound(room, engine(() => ({ roundNumber: 1, fixtures: [] })))).toEqual({ ok: false, error: 'invalid-live-fixtures' })
    // An odd league has no round (the engine answers null).
    expect(buildRoomLiveRound(input(BRASILEIRAO, players.slice(0, 5), 0, null), roomEngine)).toEqual({ ok: false, error: 'invalid-live-round' })
    // Past the last round of the league.
    expect(buildRoomLiveRound(input(BRASILEIRAO, players, 38, null), roomEngine)).toEqual({ ok: false, error: 'invalid-live-round' })
  })

  it('is what RoomDO gives the reducer', () => {
    const players = seats(WORLD_CUP_2026)
    const room = input(WORLD_CUP_2026, players, 0, null)
    expect(withoutClock(okLive(roomDeps.buildLiveRound(room)))).toEqual(withoutClock(okLive(buildRoomLiveRound(room, roomEngine))))
  })
})

// What a round keeps of its `groups` (cleanGroupState). A group stage plays groups of 4. The league
// rooms with two zones (Argentina, MLS) send their zones there, 15 seats each: the room page draws
// the zone table from them and reads which games belong to the zone from their ids.
describe('the groups of a round, in both room runtimes', () => {
  const groupsOf = (round: Row) => (round.groups ?? []) as { id: string; playerIds: string[]; table: Row[] }[]
  const tableOf = (round: Row) => (round.table ?? []) as Row[]
  const fixturesOf = (round: Row) => round.fixtures as Row[]
  const idsOf = (rows: Row[]) => rows.map((row) => String(row.playerId))

  // The record of every seat from the games played so far, counted here from the fixtures.
  function recordsAfter(rounds: Row[]): Map<string, { played: number; pts: number; gf: number; ga: number }> {
    const records = new Map<string, { played: number; pts: number; gf: number; ga: number }>()
    const of = (id: string) => records.get(id) ?? records.set(id, { played: 0, pts: 0, gf: 0, ga: 0 }).get(id)!
    for (const round of rounds) {
      for (const fixture of fixturesOf(round)) {
        const home = of(String(fixture.homePlayerId))
        const away = of(String(fixture.awayPlayerId))
        const homeGoals = Number(fixture.homeGoals)
        const awayGoals = Number(fixture.awayGoals)
        home.played += 1
        away.played += 1
        home.gf += homeGoals
        home.ga += awayGoals
        away.gf += awayGoals
        away.ga += homeGoals
        home.pts += homeGoals > awayGoals ? 3 : homeGoals === awayGoals ? 1 : 0
        away.pts += awayGoals > homeGoals ? 3 : homeGoals === awayGoals ? 1 : 0
      }
    }
    return records
  }

  for (const competition of ['argentina', 'mls'] as const) {
    it(`${competition}: each zone keeps its 15 seats and its 15 rows in every round, and its first 8 go to the knockout`, () => {
      const kind = kindOf(competition)
      // The room of the report: 6 accounts and 24 CPUs in 30 seats.
      const players = seats(kind, 6)
      const { rounds, raw } = play(kind, players)
      const format = leagueProfile(competition).regularPhase!
      const shape = regularPhaseShape(format)
      const zoneSeats = format.teams / format.zones
      expect(zoneSeats).toBe(15)
      expect(rounds).toHaveLength(shape.rounds + shape.knockoutRounds * format.knockoutLegs)
      expect(rounds.at(-1)).toMatchObject({ tournamentComplete: true, phase: 'finished' })

      const firstZones = groupsOf(rounds[0]).map((zone) => zone.playerIds)
      for (const [index, round] of rounds.entries()) {
        const zones = groupsOf(round)
        expect(zones.map((zone) => zone.id), `round ${index + 1}`).toEqual(['A', 'B'])
        // Every seat of the room is in one zone, and the zones never change.
        expect(zones.map((zone) => zone.playerIds), `round ${index + 1}`).toEqual(firstZones)
        expect(zones.map((zone) => zone.playerIds.length)).toEqual([zoneSeats, zoneSeats])
        expect(new Set(zones.flatMap((zone) => zone.playerIds))).toEqual(new Set(players.map((player) => player.id)))
        // Nothing of what the engine sent was cut.
        expect(round.groups, `round ${index + 1}`).toEqual(raw[index].groups)
        const league = rounds.slice(0, Math.min(index + 1, shape.rounds))
        const records = recordsAfter(league)
        for (const zone of zones) {
          expect(zone.table).toHaveLength(zoneSeats)
          expect(new Set(idsOf(zone.table))).toEqual(new Set(zone.playerIds))
          // The zone table is the league table of the zone, in its order, with every game of each seat.
          expect(zone.table).toEqual(tableOf(round).filter((row) => zone.playerIds.includes(String(row.playerId))))
          for (const row of zone.table) {
            const record = records.get(String(row.playerId))!
            expect({ played: row.played, pts: row.pts, gf: row.gf, ga: row.ga }, `round ${index + 1}, ${String(row.playerId)}`).toEqual(record)
            expect(row.played).toBe(league.length)
          }
          // The games of the zone, as the room page filters them: one per seat, a game across the
          // zones counted in both.
          if (index < shape.rounds) {
            const games = fixturesOf(round).filter((fixture) => zone.playerIds.includes(String(fixture.homePlayerId)) || zone.playerIds.includes(String(fixture.awayPlayerId)))
            const seated = games.flatMap((fixture) => [String(fixture.homePlayerId), String(fixture.awayPlayerId)]).filter((id) => zone.playerIds.includes(id))
            expect(new Set(seated).size).toBe(zoneSeats)
          }
        }
      }

      // The knockout: the first 8 of each whole zone, seeded place by place across the zones.
      const endOfLeague = rounds[shape.rounds - 1]
      const advancing = endOfLeague.advancingPlayerIds as string[]
      expect(advancing).toHaveLength(16)
      const zones = groupsOf(endOfLeague)
      for (const zone of zones) {
        const top = idsOf(zone.table).slice(0, format.qualifiersPerZone)
        expect(advancing.filter((id) => zone.playerIds.includes(id)).sort()).toEqual([...top].sort())
      }
      for (let place = 0; place < format.qualifiersPerZone; place += 1) {
        expect(advancing.slice(place * 2, place * 2 + 2).sort(), `place ${place + 1}`).toEqual(zones.map((zone) => String(zone.table[place].playerId)).sort())
      }
      // The round of 16 plays those 16, best seed against the worst, the seed at home.
      const roundOf16 = rounds[shape.rounds]
      expect(roundOf16.phase).toBe('knockout')
      expect(fixturesOf(roundOf16).map((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]))
        .toEqual(Array.from({ length: 8 }, (_, seed) => [advancing[seed], advancing[15 - seed]]))

      // The result rows of the room read the league table, not the zones: every seat has the games of
      // its league phase and of its knockout, and a final place.
      const final = rounds.at(-1)!
      const knockoutGames = recordsAfter(rounds.slice(shape.rounds))
      const stats = multiplayerResultStatsByPlayer(players, final as never, false)
      for (const player of players) {
        const seat = stats.get(player.id)!
        expect(seat.wins! + seat.draws! + seat.losses!, player.id).toBe(shape.rounds + (knockoutGames.get(player.id)?.played ?? 0))
      }
      const rows = legacyRows(kind, players, rounds.length, final)
      const ranks = finalRankByPlayer(rows.room, rows.players, final)
      expect([...ranks.values()].sort((a, b) => a - b)).toEqual(Array.from({ length: kind.capacity }, (_, at) => at + 1))
      expect(ranks.get(String(final.championPlayerId))).toBe(1)
    })
  }

  it('gives a room that stored zones of 4 its whole zones back at the next kickoff of its league phase', () => {
    // What a round kept of each zone before: its first 4 ids and its first 4 rows.
    const cut = (round: Row): Row => ({
      ...round,
      groups: groupsOf(round).map((zone) => ({ ...zone, playerIds: zone.playerIds.slice(0, 4), table: zone.table.slice(0, 4) })),
    })
    for (const competition of ['argentina', 'mls'] as const) {
      const kind = kindOf(competition)
      const players = seats(kind, 6)
      const { rounds } = play(kind, players)
      const leagueRounds = regularPhaseShape(leagueProfile(competition).regularPhase!).rounds
      // The league phase draws the zones again from the seed and reads the league table, which was
      // never cut: the next round is the round of a room that never lost a row.
      for (const played of [1, 12, leagueRounds - 1]) {
        const next = okLive(buildRoomLiveRound(input(kind, players, played, cut(rounds[played - 1])), roomEngine))
        expect(withoutClock(next), `${competition} after round ${played}`).toEqual(withoutClock(rounds[played]))
        expect(groupsOf(next).map((zone) => [zone.playerIds.length, zone.table.length])).toEqual([[15, 15], [15, 15]])
      }
      // A room already in its knockout plays the same games and the same bracket: the seeds come
      // from the league table and from the zones drawn again. Its zone tables stay as stored, since
      // a knockout round carries them from the round before.
      let previous = cut(rounds[leagueRounds - 1])
      for (let currentRound = leagueRounds; currentRound < rounds.length; currentRound += 1) {
        const next = okLive(buildRoomLiveRound(input(kind, players, currentRound, previous), roomEngine))
        expect(withoutClock({ ...next, groups: null }), `${competition} round ${currentRound + 1}`).toEqual(withoutClock({ ...rounds[currentRound], groups: null }))
        expect(groupsOf(next).map((zone) => [zone.playerIds.length, zone.table.length])).toEqual([[4, 4], [4, 4]])
        previous = { ...next, readyPlayerIds: [] }
      }
      expect(previous).toMatchObject({ tournamentComplete: true, championPlayerId: rounds.at(-1)!.championPlayerId })
    }
  })

  it('Liga MX and the Brasileirão Mata-Mata play one table with every seat, and no zones', () => {
    for (const competition of ['ligamx', 'brasileirao_knockout'] as const) {
      const kind = kindOf(competition)
      const players = seats(kind, 6)
      const { rounds, raw } = play(kind, players)
      expect(kind.capacity).toBe(competition === 'ligamx' ? 18 : 26)
      expect(rounds.at(-1)).toMatchObject({ tournamentComplete: true, phase: 'finished' })
      const leagueRounds = kind.capacity - 1
      for (const [index, round] of rounds.entries()) {
        expect(round.groups, `${competition} round ${index + 1}`).toBeUndefined()
        expect(tableOf(round), `${competition} round ${index + 1}`).toEqual(raw[index].table)
        expect(new Set(idsOf(tableOf(round)))).toEqual(new Set(players.map((player) => player.id)))
        expect(tableOf(round)).toHaveLength(kind.capacity)
        for (const row of tableOf(round)) expect(row.played).toBe(Math.min(index + 1, leagueRounds))
      }
      expect(rounds[leagueRounds - 1].advancingPlayerIds).toEqual(idsOf(tableOf(rounds[leagueRounds - 1])).slice(0, 8))
    }
  })

  it('keeps the groups of 4 of every group stage as the engine sends them', () => {
    const groupStages = ['worldcup', 'worldcup2026', 'libertadores', 'sudamericana', 'euro', 'copaamerica', 'clubworldcup'] as const
    for (const competition of groupStages) {
      const kind = kindOf(competition)
      const { rounds, raw } = play(kind, seats(kind, 6))
      expect(rounds.at(-1)).toMatchObject({ tournamentComplete: true, phase: 'finished' })
      expect(groupsOf(rounds[0]).length, competition).toBe(kind.capacity / 4)
      for (const [index, round] of rounds.entries()) {
        expect(round.groups, `${competition} round ${index + 1}`).toEqual(raw[index].groups)
        for (const group of groupsOf(round)) {
          expect(group.playerIds, `${competition} round ${index + 1}`).toHaveLength(4)
          expect(idsOf(group.table).sort()).toEqual([...group.playerIds].sort())
        }
      }
    }
  })

  it('keeps the groups of 4 of a Weekend League room (two-legged groups, and the drawn groups16)', () => {
    const weekend: Kind = { competition: 'weekend', league: 'brasileirao', mode: 'copadobrasil', capacity: 16 }
    const players = seats(weekend, 6)
    for (const settings of [{}, { weekendRotation: 1, draftKind: 'classic', pool: 'full', format: 'groups16' }]) {
      let previous: Row | null = null
      let groupRounds = 0
      for (let currentRound = 0; currentRound < 20; currentRound += 1) {
        const rows = legacyRows(weekend, players, currentRound, previous)
        const room = { ...rows.room, settings: { ...(rows.room.settings as Row), ...settings } }
        const round = simulateLiveRound(roomEngine, room, rows.players, 'fast', currentRound + 1)
        const sent = roomEngine.buildAuthoritativeMultiplayerLiveRound(room, rows.players, 'fast') as Row
        expect(round.groups).toEqual(sent.groups)
        if (round.phase === 'groups') {
          groupRounds += 1
          expect(groupsOf(round)).toHaveLength(4)
          for (const group of groupsOf(round)) {
            expect(group.playerIds).toHaveLength(4)
            expect(idsOf(group.table).sort()).toEqual([...group.playerIds].sort())
          }
        }
        previous = round
        if (round.tournamentComplete === true) break
      }
      expect(previous).toMatchObject({ tournamentComplete: true })
      expect(groupRounds).toBe('format' in settings ? 3 : 6)
    }
  })

  it('reads the seats of a group from the format of the room: 15 in a zone of Argentina and MLS, 4 everywhere else', () => {
    for (const competition of Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]) {
      const format = competition === 'weekend' ? undefined : leagueProfile(multiplayerCompetitionConfig(competition).league).regularPhase
      const zones = multiplayerCompetitionConfig(competition).mode === 'knockout2002' && format && format.zones > 1
      expect(liveGroupSeatsMax(competition), competition).toBe(zones ? format.teams / format.zones : 4)
    }
    expect(liveGroupSeatsMax('argentina')).toBe(15)
    expect(liveGroupSeatsMax('mls')).toBe(15)
    expect(liveGroupSeatsMax('ligamx')).toBe(4)
    // Not a competition, or a name of Object.prototype: the smallest group.
    for (const other of [undefined, null, 15, '', 'ARGENTINA', 'constructor', 'toString', '__proto__']) expect(liveGroupSeatsMax(other)).toBe(4)
  })

  it('still cuts a group larger than the format of the room, and a 13th group', () => {
    // The engine's own round with one seat too many in every group: the seat is cut again.
    const swollen = (extra: number): LiveRoundEngine => ({
      ...roomEngine,
      buildAuthoritativeMultiplayerLiveRound: (room, rows, speed) => {
        const built = roomEngine.buildAuthoritativeMultiplayerLiveRound(room, rows, speed)
        if (!built) return built
        const more = Array.from({ length: extra }, (_, at) => `99999999-0000-4000-8000-${String(at).padStart(12, '0')}`)
        return {
          ...built,
          groups: (built.groups as { id: string; playerIds: string[]; table: Row[] }[]).map((group) => ({
            ...group,
            playerIds: [...group.playerIds, ...more],
            table: [...group.table, ...more.map((playerId) => ({ playerId, played: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }))],
          })),
        }
      },
    })
    for (const [competition, size] of [['argentina', 15], ['mls', 15], ['libertadores', 4], ['worldcup2026', 4], ['euro', 4]] as const) {
      const kind = kindOf(competition)
      const players = seats(kind)
      const whole = okLive(buildRoomLiveRound(input(kind, players, 0, null), roomEngine))
      for (const extra of [1, 11, 60]) {
        const cut = okLive(buildRoomLiveRound(input(kind, players, 0, null), swollen(extra)))
        expect(groupsOf(cut).map((group) => group.playerIds.length), `${competition} +${extra}`).toEqual(groupsOf(whole).map(() => size))
        expect(groupsOf(cut).map((group) => group.table.length), `${competition} +${extra}`).toEqual(groupsOf(whole).map(() => size))
        expect(cut.groups).toEqual(whole.groups)
        const rows = legacyRows(kind, players, 0, null)
        expect(simulateLiveRound(swollen(extra), rows.room, rows.players, 'fast', 1).groups).toEqual(whole.groups)
      }
    }
    // The zone limit belongs to the competition of the room, not to the size of what arrives: a group
    // of 15 in a room of groups of 4 is cut to 4.
    const libertadores = kindOf('libertadores')
    expect(groupsOf(okLive(buildRoomLiveRound(input(libertadores, seats(libertadores), 0, null), swollen(11)))).every((group) => group.playerIds.length === 4 && group.table.length === 4)).toBe(true)
    // No more than 12 groups (the World Cup).
    const worldCup = kindOf('worldcup2026')
    const thirteen: LiveRoundEngine = {
      ...roomEngine,
      buildAuthoritativeMultiplayerLiveRound: (room, rows, speed) => {
        const built = roomEngine.buildAuthoritativeMultiplayerLiveRound(room, rows, speed)
        return built && { ...built, groups: [...(built.groups as Row[]), (built.groups as Row[])[0]] }
      },
    }
    expect(groupsOf(okLive(buildRoomLiveRound(input(worldCup, seats(worldCup), 0, null), thirteen)))).toHaveLength(12)
  })
})
