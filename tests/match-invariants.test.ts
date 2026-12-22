import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { mulberry32 } from '../src/engine/rng.ts'
import type { XIEntry } from '../src/engine/sim.ts'
import {
  decideTwoLegScores,
  runShootoutWithXI,
  userMatchOutcome,
  type UserMatch,
} from '../src/engine/season.ts'
import type { TeamInfo } from '../src/engine/team.ts'
import {
  ROOM_ROUND_START_TIMEOUT_MS,
  roomSnapshot,
  type RoomEffect,
  type RoomState,
} from '../supabase/functions/_shared/mpCore/room.ts'
import {
  multiplayerHeadToHeadRows,
  type MultiplayerHeadToHeadInsert,
  type MultiplayerHeadToHeadPlayer,
} from '../supabase/functions/_shared/multiplayerHeadToHead.ts'
import { RoomPersistence } from '../workers/mp-rooms/src/roomPersistence.ts'
import { ensureRoomStoreSchema, type RoomSql, type RoomSqlValue } from '../workers/mp-rooms/src/roomStorage.ts'
import { U, confirmAll, lobbyOfThree, xi, type Room, type Who } from './mpRoomHarness.ts'

type MatchSpec = {
  round: number
  homeGoals: number
  awayGoals: number
  penaltyHomeGoals?: number
  penaltyAwayGoals?: number
  tieLeg?: 1 | 2
  explicitWinner: 'creator' | 'ana' | null
}

type Outcome = 'win' | 'draw' | 'loss'
type ParticipantView = { goalsFor: number; goalsAgainst: number; outcome: Outcome }
type LiveFixture = {
  homePlayerId: string
  awayPlayerId: string
  homeGoals: number
  awayGoals: number
  penaltyHomeGoals?: number
  penaltyAwayGoals?: number
  winnerPlayerId?: string | null
}

const engineXi = (tag: string): XIEntry[] => xi(tag) as XIEntry[]

const TEAM = (id: string): TeamInfo => ({
  id,
  name: id,
  shortName: id,
  colors: { primary: '#000000', secondary: '#ffffff' },
  ratings: { def: 70, mid: 70, atk: 70, overall: 70 },
  mods: { own: 1, opp: 1 },
  form: 0,
  isUser: false,
})

const SHOOTOUT = runShootoutWithXI(0, 1, engineXi('Home'), engineXi('Away'), mulberry32(29))
const TWO_LEG = decideTwoLegScores(
  { homeGoals: 0, awayGoals: 2 },
  { homeGoals: 1, awayGoals: 1 },
  TEAM('creator'),
  TEAM('ana'),
  engineXi('Creator'),
  engineXi('Ana'),
  mulberry32(31),
  'copadobrasil',
)

const MATCHES: readonly MatchSpec[] = [
  { round: 1, homeGoals: 2, awayGoals: 0, explicitWinner: 'creator' },
  { round: 2, homeGoals: 0, awayGoals: 1, explicitWinner: 'ana' },
  { round: 3, homeGoals: 1, awayGoals: 1, explicitWinner: null },
  {
    round: 4,
    homeGoals: 0,
    awayGoals: 0,
    penaltyHomeGoals: SHOOTOUT.a,
    penaltyAwayGoals: SHOOTOUT.b,
    explicitWinner: SHOOTOUT.winner === 0 ? 'creator' : 'ana',
  },
  // The engine gives the creator the aggregate tie. The second leg itself remains a draw.
  {
    round: 5,
    homeGoals: 1,
    awayGoals: 1,
    tieLeg: 2,
    explicitWinner: TWO_LEG.winner === 'a' ? 'creator' : 'ana',
  },
]

// The bounds are five rounds, three simultaneous ready commands per round, and six event orders.
const SEEDS = [1, 3, 251, 257, 1112, 1116] as const
const HUMANS: readonly Who[] = ['creator', 'ana', 'bia']

function lcg(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x1_0000_0000
  }
}

function shuffled<T>(values: readonly T[], random: () => number): T[] {
  const out = [...values]
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[out[index], out[other]] = [out[other], out[index]]
  }
  return out
}

function storage() {
  const database = new DatabaseSync(':memory:')
  const sql: RoomSql = {
    exec(query: string, ...bindings: RoomSqlValue[]) {
      return database.prepare(query).all(...bindings) as Record<string, unknown>[]
    },
  }
  ensureRoomStoreSchema(sql)
  return {
    database,
    storage: {
      sql,
      transactionSync<T>(run: () => T): T {
        database.exec('begin')
        try {
          const value = run()
          database.exec('commit')
          return value
        } catch (error) {
          database.exec('rollback')
          throw error
        }
      },
    },
  }
}

function seatId(room: Room, who: Who): string {
  const id = room.seat(who)?.id
  if (!id) throw new Error(`missing seat for ${who}`)
  return id
}

function terminalProjection(state: RoomState) {
  return {
    status: state.status,
    currentRound: state.currentRound,
    finishReason: state.finishReason,
    finishedAt: state.finishedAt,
    live: state.live,
    resultsEffectId: state.results?.effectId,
  }
}

function fixture(spec: MatchSpec, creator: string, ana: string) {
  return {
    id: `match-${spec.round}`,
    homePlayerId: creator,
    awayPlayerId: ana,
    homeGoals: spec.homeGoals,
    awayGoals: spec.awayGoals,
    ...(spec.penaltyHomeGoals == null ? {} : { penaltyHomeGoals: spec.penaltyHomeGoals }),
    ...(spec.penaltyAwayGoals == null ? {} : { penaltyAwayGoals: spec.penaltyAwayGoals }),
    ...(spec.tieLeg == null ? {} : { tieLeg: spec.tieLeg }),
    winnerPlayerId: spec.explicitWinner == null ? null : spec.explicitWinner === 'creator' ? creator : ana,
    duration: 90,
    events: [],
  }
}

function expectedWinner(spec: MatchSpec): 'creator' | 'ana' | null {
  if (spec.homeGoals > spec.awayGoals) return 'creator'
  if (spec.awayGoals > spec.homeGoals) return 'ana'
  if (spec.penaltyHomeGoals != null && spec.penaltyAwayGoals != null) {
    if (spec.penaltyHomeGoals > spec.penaltyAwayGoals) return 'creator'
    if (spec.penaltyAwayGoals > spec.penaltyHomeGoals) return 'ana'
  }
  return null
}

function modelView(spec: MatchSpec, who: 'creator' | 'ana'): ParticipantView {
  const home = who === 'creator'
  const winner = expectedWinner(spec)
  return {
    goalsFor: home ? spec.homeGoals : spec.awayGoals,
    goalsAgainst: home ? spec.awayGoals : spec.homeGoals,
    outcome: winner == null ? 'draw' : winner === who ? 'win' : 'loss',
  }
}

function persistedView(row: MultiplayerHeadToHeadInsert, userId: string): ParticipantView {
  const first = row.user_a_id === userId
  if (!first && row.user_b_id !== userId) throw new Error(`user ${userId} is not in ${row.fixture_id}`)
  return {
    goalsFor: first ? row.user_a_goals : row.user_b_goals,
    goalsAgainst: first ? row.user_b_goals : row.user_a_goals,
    outcome: row.winner_user_id == null ? 'draw' : row.winner_user_id === userId ? 'win' : 'loss',
  }
}

function userMatchFrom(fixtureRow: LiveFixture, who: 'creator' | 'ana', creator: string, ana: string): UserMatch {
  const playerId = who === 'creator' ? creator : ana
  const home = fixtureRow.homePlayerId === playerId
  const opponent = home ? fixtureRow.awayPlayerId : fixtureRow.homePlayerId
  const hasShootout = Number.isInteger(fixtureRow.penaltyHomeGoals) && Number.isInteger(fixtureRow.penaltyAwayGoals)
  const us = home ? fixtureRow.penaltyHomeGoals : fixtureRow.penaltyAwayGoals
  const them = home ? fixtureRow.penaltyAwayGoals : fixtureRow.penaltyHomeGoals
  return {
    opponent: opponent === creator ? 0 : 1,
    home,
    score: { homeGoals: fixtureRow.homeGoals, awayGoals: fixtureRow.awayGoals },
    scorers: [],
    oppScorers: [],
    events: [],
    label: 'Invariant fixture',
    ...(hasShootout ? { pens: { won: fixtureRow.winnerPlayerId === playerId, us: us!, them: them! } } : {}),
  }
}

function expectMatch(value: unknown, spec: MatchSpec, creator: string, ana: string, label: string) {
  expect(value, label).toMatchObject({
    roundNumber: spec.round,
    fixtures: [{
      id: `match-${spec.round}`, homePlayerId: creator, awayPlayerId: ana,
      homeGoals: spec.homeGoals, awayGoals: spec.awayGoals,
      winnerPlayerId: spec.explicitWinner == null ? null : spec.explicitWinner === 'creator' ? creator : ana,
    }],
  })
  const match = liveFixture(value)
  for (const who of ['creator', 'ana'] as const) {
    expect(userMatchOutcome(userMatchFrom(match, who, creator, ana)), label).toBe(modelView(spec, who).outcome)
  }
}

function play(seed: number) {
  const random = lcg(seed)
  const room = lobbyOfThree()
  const creator = seatId(room, 'creator')
  const ana = seatId(room, 'ana')
  room.h.liveResult = (input) => {
    const spec = MATCHES[input.room.currentRound]
    if (!spec) return { ok: false, error: 'invalid-live-round' }
    const complete = spec.round === MATCHES.length
    return {
      ok: true,
      liveState: {
        roundNumber: spec.round,
        fixtures: [fixture(spec, creator, ana)],
        tournamentComplete: complete,
        championPlayerId: complete ? creator : null,
      },
    }
  }
  confirmAll(room, [...HUMANS])

  const opened = storage()
  const persistence = new RoomPersistence(opened.storage)
  const trace: string[] = []
  const participantRounds: Array<{ creator: unknown; ana: unknown }> = []
  let finished = false
  const persist = (label: string) => {
    trace.push(label)
    persistence.commit(room.state, undefined, 'game')
    const reloaded = new RoomPersistence(opened.storage).read()
    if (!reloaded) throw new Error(`room vanished after ${label}`)
    room.state = reloaded
    if (finished) {
      expect(reloaded.status, label).toBe('finished')
      for (const id of [creator, ana]) {
        const view = roomSnapshot(reloaded, id, room.now).room.live_state
        expectMatch(view, MATCHES.at(-1)!, creator, ana, `seed=${seed}; ${label}; seat=${id}`)
        expect(view).toMatchObject({ tournamentComplete: true, championPlayerId: creator })
      }
    }
  }
  persist('confirmed')
  room.at(ROOM_ROUND_START_TIMEOUT_MS).alarm()
  persist('kickoff:1')

  for (const spec of MATCHES) {
    const live = room.state.live
    if (!live) throw new Error(`round ${spec.round} has no live state`)
    room.now = live.startedAt + live.durationMs
    room.alarm()
    persist(`broadcast:${spec.round}`)
    participantRounds.push({
      creator: roomSnapshot(room.state, creator, room.now).room.live_state,
      ana: roomSnapshot(room.state, ana, room.now).room.live_state,
    })

    if (spec.round > 1) {
      const before = structuredClone(terminalProjection(room.state))
      room.cmd('ana', 'ready', { round: spec.round - 1 })
      persist(`stale:${spec.round - 1}`)
      expect(terminalProjection(room.state), `seed=${seed}; trace=${trace.join(',')}`).toEqual(before)
    }
    const ready = shuffled(HUMANS, random)
    const ids = new Map<Who, string>()
    for (const [index, who] of ready.entries()) {
      const id = `10000000-0000-4000-8000-${String(spec.round * 10 + index).padStart(12, '0')}`
      ids.set(who, id)
      room.cmd(who, 'ready', { round: spec.round }, { id })
      finished = spec.round === MATCHES.length
      persist(`ready:${spec.round}:${who}`)
    }
    const repeated = ready[Math.floor(random() * ready.length)]
    room.cmd(repeated, 'ready', { round: spec.round }, { id: ids.get(repeated) })
    persist(`repeat:${spec.round}:${repeated}`)

    if (spec.round < MATCHES.length) {
      room.cmd('creator', 'ready', { round: spec.round + 1 })
      persist(`kickoff:${spec.round + 1}`)
    }
  }

  const terminal = structuredClone(terminalProjection(room.state))
  const effectsBeforeLate = room.allEffects().length
  room.now += 60_000
  room.alarm()
  persist('late:alarm')
  for (const who of shuffled(HUMANS, random)) {
    room.cmd(who, 'ready', { round: MATCHES.length })
    persist(`late:ready:${who}`)
  }
  expect(terminalProjection(room.state), `seed=${seed}; trace=${trace.join(',')}`).toEqual(terminal)
  expect(room.allEffects()).toHaveLength(effectsBeforeLate)
  return { room, trace, participantRounds, database: opened.database }
}

function roundEffects(room: Room) {
  return room.allEffects().filter((effect): effect is Extract<RoomEffect, { kind: 'round_played' }> => effect.kind === 'round_played')
}

function players(room: Room): MultiplayerHeadToHeadPlayer[] {
  return [
    { id: seatId(room, 'creator'), authUserId: U.creator, userKey: 'creator-key', displayName: 'Creator', isMember: true },
    { id: seatId(room, 'ana'), authUserId: U.ana, userKey: 'ana-key', displayName: 'Ana', isMember: false },
  ]
}

function actualRows(room: Room): MultiplayerHeadToHeadInsert[] {
  const expected = HUMANS.map(who => ({ seatId: seatId(room, who), userId: U[who] }))
  return roundEffects(room).flatMap((effect, index) => {
    expect(effect.round).toBe(MATCHES[index].round)
    expect(effect.players).toHaveLength(expected.length)
    expect(effect.players.map(({ seatId, userId }) => ({ seatId, userId }))).toEqual(expect.arrayContaining(expected))
    return multiplayerHeadToHeadRows(
      effect.roomId,
      effect.competition,
      effect.players.map(player => ({
        id: player.seatId, authUserId: player.userId, userKey: player.userId,
        displayName: player.displayName, isMember: player.isMember,
      })),
      effect.liveState,
    )
  })
}

function liveFixture(value: unknown): LiveFixture {
  const state = value as { fixtures?: unknown[] }
  const match = state.fixtures?.[0]
  if (!match || typeof match !== 'object') throw new Error('participant snapshot has no fixture')
  return match as LiveFixture
}

describe('match terminal invariants under reordered room events', () => {
  it.each(SEEDS)('matches an independent participant model after durable event permutations (seed %s)', (seed) => {
    const { room, trace, participantRounds, database } = play(seed)
    try {
      const rounds = roundEffects(room)
      const results = room.allEffects().filter((effect) => effect.kind === 'room_results')
      expect(rounds, `seed=${seed}; trace=${trace.join(',')}`).toHaveLength(MATCHES.length)
      expect(results).toHaveLength(1)
      expect(room.state).toMatchObject({ status: 'finished', finishReason: 'complete', currentRound: MATCHES.length })

      const creatorId = seatId(room, 'creator')
      const anaId = seatId(room, 'ana')
      const rows = actualRows(room)
      expect(rows).toHaveLength(MATCHES.length)
      for (const [index, spec] of MATCHES.entries()) {
        const views = participantRounds[index]
        expect(views.creator, `seed=${seed}; round=${spec.round}; snapshots`).toEqual(views.ana)
        expectMatch(views.creator, spec, creatorId, anaId, `seed=${seed}; round=${spec.round}`)
        expect(rows[index]).toMatchObject({ fixture_id: `match-${spec.round}`, round_number: spec.round })
        expect(persistedView(rows[index], U.creator), `seed=${seed}; round=${spec.round}; participant=creator`).toEqual(modelView(spec, 'creator'))
        expect(persistedView(rows[index], U.ana), `seed=${seed}; round=${spec.round}; participant=ana`).toEqual(modelView(spec, 'ana'))
      }

      const finalView = results[0].liveState
      expectMatch(finalView, MATCHES.at(-1)!, creatorId, anaId, `seed=${seed}; room_results`)
      expect(finalView).toMatchObject({ tournamentComplete: true, championPlayerId: creatorId })
      // The room champion is separate from the result of the last match, which was a draw.
      expect(persistedView(rows.at(-1)!, U.creator).outcome).toBe('draw')
    } finally {
      database.close()
    }
  })

  it('keeps an aggregate winner out of a drawn second-leg record', () => {
    expect(TWO_LEG).toMatchObject({ winner: 'a', aggregate: { a: 3, b: 1 } })
    const room = lobbyOfThree()
    const leg = MATCHES[MATCHES.length - 1]
    const [row] = multiplayerHeadToHeadRows(room.state.id, room.state.competition, players(room), {
      roundNumber: leg.round,
      createdAt: new Date(room.now).toISOString(),
      fixtures: [fixture(leg, seatId(room, 'creator'), seatId(room, 'ana'))],
    })
    expect(row).toMatchObject({ user_a_goals: 1, user_b_goals: 1, winner_user_id: null })
    expect(persistedView(row, U.creator)).toEqual({ goalsFor: 1, goalsAgainst: 1, outcome: 'draw' })
    expect(persistedView(row, U.ana)).toEqual({ goalsFor: 1, goalsAgainst: 1, outcome: 'draw' })
  })
})
