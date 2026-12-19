// Weekend League rotation (src/weekendRotation.ts): the server-side draw, the four 16-team formats
// of the engine, the final placement used by the ranking and the drawn pools.
import { describe, expect, it } from 'vitest'
import { loadPool } from '../src/data/squads'
import type { Squad } from '../src/data/types'
import { draftPoolForConfig, requiredPoolsFor, replayPoolKey } from '../src/engine/dailyReplay'
import { mulberry32 } from '../src/engine/rng'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import type { XIEntry } from '../src/engine/sim'
import { WEEKEND_POOL_REQUIREMENTS, weekendPoolRequirementsFor } from '../src/engine/weekendPool'
import {
  defaultMultiplayerGameConfig,
  type MultiplayerLiveState,
  type MultiplayerPlayer,
  type MultiplayerRoom,
} from '../src/multiplayer'
import { buildMultiplayerLiveRound, nextMultiplayerOpponent, nextMultiplayerRoundAvailable, nextMultiplayerRoundLabel } from '../src/multiplayerLive'
import {
  WEEKEND_DRAFT_OPTIONS,
  WEEKEND_FORMAT_ROUNDS,
  WEEKEND_FORMATS,
  drawWeekendRotation,
  weekendRotationFinalOrder,
  weekendRotationFromSettings,
  weekendRotationOf,
  type WeekendFormat,
  type WeekendPoolKind,
  type WeekendRotation,
} from '../src/weekendRotation'
import { buildAuthoritativeMultiplayerAutoDrafts, buildAuthoritativeMultiplayerLiveRound, verifyMultiplayerDraftTrace } from '../supabase/functions/_shared/engineBundle.mjs'
import { startDraftFlow, xiFromDraft } from '../src/gameFlow'
import { deriveMultiplayerDraftSeed } from '../src/multiplayer'
import { eligibleSlotsFor, isDraftDone, pickPlayer } from '../src/engine/draft'
import type { MultiplayerDraftTraceOp } from '../src/multiplayerDraft'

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

function player(slot: number, overrides: Partial<MultiplayerPlayer> = {}): MultiplayerPlayer {
  return {
    id: `p${slot}`,
    room_id: 'room-1',
    user_key: null,
    slot_number: slot,
    display_name: `Jogador ${slot}`,
    draft_status: 'confirmed',
    picks_count: 11,
    // Spread strengths so tables and brackets are not all draws.
    average: 70 + slot,
    xi: makeXi(70 + slot),
    confirmed_at: '2026-11-06T11:00:00.000Z',
    joined_at: '2026-11-06T11:00:00.000Z',
    last_seen_at: '2026-11-06T11:00:00.000Z',
    ...overrides,
  }
}

function player0(): MultiplayerPlayer {
  return player(1, { draft_status: 'joined', xi: null, average: null, picks_count: 0, formation_id: '4-3-3' })
}

function players16(humanSlots: number[] = Array.from({ length: 16 }, (_, i) => i + 1)): MultiplayerPlayer[] {
  return Array.from({ length: 16 }, (_, i) => player(i + 1, { is_cpu: !humanSlots.includes(i + 1) }))
}

function rotationRoom(format: WeekendFormat, overrides: Partial<MultiplayerRoom> = {}, rotation: Partial<WeekendRotation> = {}): MultiplayerRoom {
  return {
    id: 'room-1',
    code: 'WKND16',
    visibility: 'public',
    competition: 'weekend',
    league: 'brasileirao',
    mode: 'copadobrasil',
    capacity: 16,
    status: 'ready',
    seed: 424242,
    engine_version: ENGINE_VERSION,
    host_player_id: null,
    current_round: 0,
    live_state: null,
    settings: {
      weekendEventId: 'weekend-20261106',
      weekendSeededHumans: true,
      roundSpeed: 'fast',
      formationId: '4-3-3',
      weekendRotation: 1,
      draftKind: 'classic',
      pool: 'full',
      format,
      ...rotation,
    },
    created_at: '2026-11-06T11:00:00.000Z',
    updated_at: '2026-11-06T11:00:00.000Z',
    started_at: '2026-11-06T11:00:00.000Z',
    ...overrides,
  }
}

// The server stores every round through cleanLiveState, which turns missing lists into [].
function stored(state: MultiplayerLiveState): MultiplayerLiveState {
  return {
    ...state,
    advancingPlayerIds: state.advancingPlayerIds ?? [],
    eliminatedPlayerIds: state.eliminatedPlayerIds ?? [],
    table: state.table ?? [],
    bracket: state.bracket ?? [],
    scorers: state.scorers ?? [],
    assists: state.assists ?? [],
  }
}

type PlayedRoom = { rounds: MultiplayerLiveState[]; room: MultiplayerRoom; players: MultiplayerPlayer[] }

function playRotationRoom(format: WeekendFormat, options: { seed?: number; humanSlots?: number[]; checkOpponents?: boolean } = {}): PlayedRoom {
  const players = players16(options.humanSlots)
  let room = rotationRoom(format, { seed: options.seed ?? 424242 })
  const rounds: MultiplayerLiveState[] = []
  for (let guard = 0; guard < 20; guard++) {
    if (!nextMultiplayerRoundAvailable(room, players)) break
    const label = nextMultiplayerRoundLabel(room)
    // Before the round, every player sees the opponent the engine then schedules.
    const previews = options.checkOpponents
      ? new Map(players.map((entry) => [entry.id, nextMultiplayerOpponent(room, players, entry.id, { revealKnockout: true })?.id ?? null]))
      : null
    const state = buildMultiplayerLiveRound(room, players, 'fast')
    expect(state, `${format} round ${room.current_round + 1}`).not.toBeNull()
    expect(state!.label).toBe(label)
    if (previews) {
      for (const fixture of state!.fixtures) {
        expect(previews.get(fixture.homePlayerId), `${format} ${label} ${fixture.id}`).toBe(fixture.awayPlayerId)
        expect(previews.get(fixture.awayPlayerId), `${format} ${label} ${fixture.id}`).toBe(fixture.homePlayerId)
      }
    }
    rounds.push(state!)
    room = { ...room, current_round: room.current_round + 1, live_state: stored(state!), status: state!.tournamentComplete ? 'finished' : 'ready' }
  }
  return { rounds, room, players }
}

function pairKey(a: string, b: string): string {
  return [a, b].sort().join(':')
}

describe('Weekend rotation draw', () => {
  it('draws the draft/pool and the format 1/4 each, independently', () => {
    const random = mulberry32(20261106)
    const source = () => Math.floor(random() * 0x1_0000_0000) >>> 0
    const draws = 40_000
    const drafts = new Map<string, number>()
    const formats = new Map<string, number>()
    const combos = new Map<string, number>()
    for (let i = 0; i < draws; i++) {
      const draw = drawWeekendRotation(source, { liveDraft: true })
      const draft = `${draw.draftKind}:${draw.pool}`
      drafts.set(draft, (drafts.get(draft) ?? 0) + 1)
      formats.set(draw.format, (formats.get(draw.format) ?? 0) + 1)
      combos.set(`${draft}:${draw.format}`, (combos.get(`${draft}:${draw.format}`) ?? 0) + 1)
    }
    expect([...drafts.keys()].sort()).toEqual(WEEKEND_DRAFT_OPTIONS.map((option) => `${option.draftKind}:${option.pool}`).sort())
    expect([...formats.keys()].sort()).toEqual([...WEEKEND_FORMATS].sort())
    // Chi-square with 3 degrees of freedom: 16.27 is the 0.1% critical value. 15 degrees for the
    // 16 combinations: 37.70.
    const chiSquare = (counts: Map<string, number>, cells: number) => {
      const expected = draws / cells
      return [...counts.values()].reduce((sum, count) => sum + (count - expected) ** 2 / expected, 0)
    }
    expect(chiSquare(drafts, 4)).toBeLessThan(16.27)
    expect(chiSquare(formats, 4)).toBeLessThan(16.27)
    expect(combos.size).toBe(16)
    expect(chiSquare(combos, 16)).toBeLessThan(37.7)
    for (const count of drafts.values()) expect(Math.abs(count / draws - 0.25)).toBeLessThan(0.01)
    for (const count of formats.values()) expect(Math.abs(count / draws - 0.25)).toBeLessThan(0.01)
  })

  it('draws from the CSPRNG the edge function uses', () => {
    const block = new Uint32Array(1)
    const csprng = () => { globalThis.crypto.getRandomValues(block); return block[0] }
    const counts = new Map<string, number>()
    for (let i = 0; i < 4_000; i++) {
      const draw = drawWeekendRotation(csprng, { liveDraft: true })
      counts.set(draw.format, (counts.get(draw.format) ?? 0) + 1)
      expect(weekendRotationFromSettings({ weekendRotation: 1, ...draw })).toEqual(draw)
    }
    // 4 sigma of a binomial(4000, 1/4) is about 110.
    for (const format of WEEKEND_FORMATS) expect(Math.abs((counts.get(format) ?? 0) - 1_000)).toBeLessThan(110)
  })

  it('keeps only the classic drafts when the live draft is off', () => {
    const random = mulberry32(7)
    const source = () => Math.floor(random() * 0x1_0000_0000) >>> 0
    const kinds = new Set<string>()
    for (let i = 0; i < 3_000; i++) {
      const draw = drawWeekendRotation(source, { liveDraft: false })
      kinds.add(`${draw.draftKind}:${draw.pool}`)
    }
    expect([...kinds].sort()).toEqual(['classic:clubs', 'classic:full', 'classic:nations'])
  })

  it('rejects the biased top of the uint32 range', () => {
    // 2^32 is a multiple of 4, so nothing is rejected for four options. With three classic options
    // the top value is rejected and the next one is used.
    const values = [0xffffffff, 1, 2]
    let index = 0
    const draw = drawWeekendRotation(() => values[index++], { liveDraft: false })
    expect(draw).toEqual({ draftKind: 'classic', pool: 'clubs', format: 'groups16' })
  })

  it('reads only a complete, drawable combination from the room settings', () => {
    const valid = { weekendRotation: 1, draftKind: 'classic', pool: 'nations', format: 'knockout16' }
    expect(weekendRotationFromSettings(valid)).toEqual({ draftKind: 'classic', pool: 'nations', format: 'knockout16' })
    expect(weekendRotationFromSettings({ ...valid, weekendRotation: 2 })).toBeNull()
    expect(weekendRotationFromSettings({ ...valid, draftKind: 'live' })).toBeNull()
    expect(weekendRotationFromSettings({ ...valid, format: 'knockout32' })).toBeNull()
    expect(weekendRotationFromSettings({ ...valid, pool: undefined })).toBeNull()
    expect(weekendRotationFromSettings(null)).toBeNull()
    expect(weekendRotationOf(rotationRoom('league16'))).toEqual({ draftKind: 'classic', pool: 'full', format: 'league16' })
    // A drawn setting on a 32-seat room or another competition is not a rotation room.
    expect(weekendRotationOf(rotationRoom('league16', { capacity: 32 }))).toBeNull()
    expect(weekendRotationOf(rotationRoom('league16', { competition: 'copaamerica' }))).toBeNull()
  })
})

describe('Weekend rotation formats', () => {
  it('knockout16: round of 16, quarterfinals, semifinals and final, one match each', () => {
    const { rounds, room } = playRotationRoom('knockout16', { checkOpponents: true })
    expect(rounds.map((round) => round.label)).toEqual(['Oitavas', 'Quartas', 'Semifinal', 'Final'])
    expect(rounds.map((round) => round.fixtures.length)).toEqual([8, 4, 2, 1])
    expect(rounds.length).toBe(WEEKEND_FORMAT_ROUNDS.knockout16)
    for (const round of rounds) {
      for (const fixture of round.fixtures) {
        expect(fixture.tieLeg).toBeNull()
        expect(fixture.aggregateHomeGoals).toBeNull()
        expect(fixture.winnerPlayerId).toMatch(/^p\d+$/)
        // A level match goes straight to penalties, without extra time.
        expect(fixture.duration).toBe(90)
        if (fixture.regularHomeGoals === fixture.regularAwayGoals) expect(fixture.shootout?.length).toBeGreaterThan(0)
      }
    }
    const final = rounds.at(-1)!
    expect(final.tournamentComplete).toBe(true)
    expect(final.championPlayerId).toBe(final.fixtures[0].winnerPlayerId)
    expect(final.bracket?.map((round) => round.label)).toEqual(['Oitavas', 'Quartas', 'Semifinal', 'Final'])
    expect(nextMultiplayerRoundAvailable(room, players16())).toBe(false)
    expect(nextMultiplayerRoundLabel(room)).toBe('Campeão definido')
  })

  it('knockout16: humans start in different round-of-16 ties', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const players = players16([1, 2, 3, 4, 5, 6, 7, 8])
      const round = buildMultiplayerLiveRound(rotationRoom('knockout16', { seed }), players, 'fast')!
      const humans = new Set(players.filter((entry) => !entry.is_cpu).map((entry) => entry.id))
      for (const fixture of round.fixtures) expect(humans.has(fixture.homePlayerId) && humans.has(fixture.awayPlayerId)).toBe(false)
    }
  })

  it('league16: 15 rounds, every pair once, champion from the table', () => {
    const { rounds, room, players } = playRotationRoom('league16', { checkOpponents: true })
    expect(rounds).toHaveLength(15)
    expect(rounds.map((round) => round.label)).toEqual(Array.from({ length: 15 }, (_, i) => `Rodada ${i + 1}`))
    const meetings = new Map<string, number>()
    const games = new Map<string, number>()
    for (const round of rounds) {
      expect(round.fixtures).toHaveLength(8)
      const seen = new Set<string>()
      for (const fixture of round.fixtures) {
        for (const id of [fixture.homePlayerId, fixture.awayPlayerId]) {
          expect(seen.has(id)).toBe(false)
          seen.add(id)
          games.set(id, (games.get(id) ?? 0) + 1)
        }
        meetings.set(pairKey(fixture.homePlayerId, fixture.awayPlayerId), (meetings.get(pairKey(fixture.homePlayerId, fixture.awayPlayerId)) ?? 0) + 1)
        expect(fixture.winnerPlayerId ?? null).toBeNull()
      }
    }
    expect(meetings.size).toBe(120)
    expect([...meetings.values()].every((count) => count === 1)).toBe(true)
    expect([...games.values()].every((count) => count === 15)).toBe(true)
    rounds.slice(0, 14).forEach((round) => {
      expect(round.tournamentComplete).toBeUndefined()
      expect(round.phase).toBe('league')
    })
    const last = rounds.at(-1)!
    expect(last.tournamentComplete).toBe(true)
    expect(last.phase).toBe('finished')
    const table = last.table!
    expect(table).toHaveLength(16)
    expect(table.every((row) => row.played === 15)).toBe(true)
    expect(last.championPlayerId).toBe(table[0].playerId)
    // The engine's league order: points, goal difference, goals for, then seat order.
    for (let i = 1; i < table.length; i++) {
      const a = table[i - 1]
      const b = table[i]
      const key = (row: typeof a) => [row.pts, row.gf - row.ga, row.gf]
      const [ap, agd, agf] = key(a)
      const [bp, bgd, bgf] = key(b)
      const ordered = ap > bp || (ap === bp && (agd > bgd || (agd === bgd && (agf > bgf || (agf === bgf
        && players.findIndex((entry) => entry.id === a.playerId) < players.findIndex((entry) => entry.id === b.playerId))))))
      expect(ordered, `${a.playerId} before ${b.playerId}`).toBe(true)
    }
    expect(nextMultiplayerRoundAvailable(room, players)).toBe(false)
  })

  it('groups16: 4 groups of 4 in one round robin, top 2 to single-leg quarterfinals', () => {
    const { rounds } = playRotationRoom('groups16', { checkOpponents: true })
    expect(rounds.map((round) => round.label)).toEqual([
      'Grupos · 1ª rodada', 'Grupos · 2ª rodada', 'Grupos · 3ª rodada', 'Quartas', 'Semifinal', 'Final',
    ])
    expect(rounds.map((round) => round.fixtures.length)).toEqual([8, 8, 8, 4, 2, 1])
    const groupMeetings = new Map<string, number>()
    for (const round of rounds.slice(0, 3)) {
      for (const fixture of round.fixtures) groupMeetings.set(pairKey(fixture.homePlayerId, fixture.awayPlayerId), (groupMeetings.get(pairKey(fixture.homePlayerId, fixture.awayPlayerId)) ?? 0) + 1)
    }
    // Each group plays once: 4 groups x 6 pairs.
    expect(groupMeetings.size).toBe(24)
    expect([...groupMeetings.values()].every((count) => count === 1)).toBe(true)
    const groupEnd = rounds[2]
    expect(groupEnd.groups).toHaveLength(4)
    expect(groupEnd.advancingPlayerIds).toHaveLength(8)
    expect(groupEnd.eliminatedPlayerIds).toHaveLength(8)
    const ranked = groupEnd.groups!.map((group) => group.table.map((row) => row.playerId))
    // Group winner against another group's runner-up, as in the two-legged 0162 rooms.
    expect(groupEnd.advancingPlayerIds).toEqual([ranked[0][0], ranked[3][1], ranked[1][0], ranked[2][1], ranked[2][0], ranked[1][1], ranked[3][0], ranked[0][1]])
    expect(Object.values(groupEnd.eliminationLabels ?? {})).toEqual(Array(8).fill('grupos'))
    const quarterfinals = rounds[3]
    expect(quarterfinals.fixtures.map((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]).flat()).toEqual(groupEnd.advancingPlayerIds)
    for (const round of rounds.slice(3)) for (const fixture of round.fixtures) expect(fixture.tieLeg).toBeNull()
    expect(rounds.at(-1)!.championPlayerId).toBe(rounds.at(-1)!.fixtures[0].winnerPlayerId)
    expect(rounds.at(-1)!.tournamentComplete).toBe(true)
  })

  it('champions16: 6-match league phase, play-off 5-12, quarterfinals against the top 4', () => {
    const { rounds } = playRotationRoom('champions16', { checkOpponents: true })
    expect(rounds.map((round) => round.label)).toEqual([
      ...Array.from({ length: 6 }, (_, i) => `Fase de liga · ${i + 1}ª rodada`), 'play-off', 'Quartas', 'Semifinal', 'Final',
    ])
    expect(rounds.map((round) => round.fixtures.length)).toEqual([8, 8, 8, 8, 8, 8, 4, 4, 2, 1])
    const opponents = new Map<string, Set<string>>()
    for (const round of rounds.slice(0, 6)) {
      const seen = new Set<string>()
      for (const fixture of round.fixtures) {
        for (const [me, other] of [[fixture.homePlayerId, fixture.awayPlayerId], [fixture.awayPlayerId, fixture.homePlayerId]]) {
          expect(seen.has(me)).toBe(false)
          seen.add(me)
          const set = opponents.get(me) ?? new Set<string>()
          expect(set.has(other), `${me} meets ${other} twice`).toBe(false)
          set.add(other)
          opponents.set(me, set)
        }
      }
    }
    expect(opponents.size).toBe(16)
    expect([...opponents.values()].every((set) => set.size === 6)).toBe(true)
    const leagueEnd = rounds[5]
    const table = leagueEnd.table!.map((row) => row.playerId)
    expect(leagueEnd.table!.every((row) => row.played === 6)).toBe(true)
    expect(leagueEnd.advancingPlayerIds).toEqual(table.slice(0, 12))
    expect(leagueEnd.eliminatedPlayerIds).toEqual(table.slice(12))
    expect(Object.values(leagueEnd.eliminationLabels ?? {})).toEqual(Array(4).fill('fase de liga'))
    const playoff = rounds[6]
    expect(playoff.fixtures.map((fixture) => [fixture.homePlayerId, fixture.awayPlayerId])).toEqual([
      [table[4], table[11]], [table[5], table[10]], [table[6], table[9]], [table[7], table[8]],
    ])
    const [w512, w611, w710, w89] = playoff.fixtures.map((fixture) => fixture.winnerPlayerId)
    expect(playoff.advancingPlayerIds).toEqual([table[0], w89, table[3], w512, table[1], w710, table[2], w611])
    expect(playoff.eliminatedPlayerIds).toHaveLength(4)
    expect(Object.entries(playoff.eliminationLabels ?? {}).filter(([, label]) => label === 'play-off')).toHaveLength(4)
    const quarterfinals = rounds[7]
    expect(quarterfinals.fixtures.map((fixture) => [fixture.homePlayerId, fixture.awayPlayerId]).flat()).toEqual(playoff.advancingPlayerIds)
    // The league table stays on the state through the knockout.
    expect(rounds.at(-1)!.table?.map((row) => row.playerId)).toEqual(table)
    expect(rounds.at(-1)!.tournamentComplete).toBe(true)
  })

  it('finishes the room at once when every human is out', () => {
    for (const format of ['knockout16', 'groups16', 'champions16'] as const) {
      let found = false
      for (let seed = 1; seed <= 60 && !found; seed++) {
        // One weak human: out early in most draws.
        const players = players16([1]).map((entry) => entry.id === 'p1' ? { ...entry, xi: makeXi(45), average: 45 } : entry)
        let room = rotationRoom(format, { seed })
        let state: MultiplayerLiveState | null = null
        for (let guard = 0; guard < 20 && nextMultiplayerRoundAvailable(room, players); guard++) {
          state = buildMultiplayerLiveRound(room, players, 'fast')
          room = { ...room, current_round: room.current_round + 1, live_state: stored(state!) }
          if (state?.allHumansEliminated) break
        }
        if (!state?.allHumansEliminated || room.current_round >= WEEKEND_FORMAT_ROUNDS[format]) continue
        found = true
        expect(state.tournamentComplete).toBe(true)
        expect(state.championPlayerId).toMatch(/^p\d+$/)
        expect(state.bracket?.at(-1)?.label).toBe('Final')
        expect(state.bracket?.at(-1)?.fixtures[0].winnerPlayerId).toBe(state.championPlayerId)
        expect(nextMultiplayerRoundAvailable(room, players)).toBe(false)
        const order = weekendRotationFinalOrder(format, state, players.map((entry) => entry.id))
        expect(new Set(order).size).toBe(16)
        expect(order[0]).toBe(state.championPlayerId)
      }
      expect(found, format).toBe(true)
    }
  })

  it('keeps the rooms without a draw on their old formats', () => {
    const players = players16()
    const legacyGroups: MultiplayerRoom = { ...rotationRoom('league16'), settings: { weekendEventId: 'weekend-20261030', weekendSeededHumans: true } }
    expect(nextMultiplayerRoundLabel(legacyGroups)).toBe('Grupos · 1ª rodada')
    const first = buildMultiplayerLiveRound(legacyGroups, players, 'fast')!
    expect(first.groups).toHaveLength(4)
    // A drawn setting on a 32-seat room keeps the two-legged knockout.
    const legacyKnockout = rotationRoom('league16', { capacity: 32 })
    const players32 = Array.from({ length: 32 }, (_, i) => player(i + 1))
    expect(buildMultiplayerLiveRound(legacyKnockout, players32, 'fast')!.label).toBe('16 avos — ida')
  })

  it('plays every format the same in the server bundle', () => {
    for (const format of WEEKEND_FORMATS) {
      const players = players16([1, 2, 3, 4, 5, 6])
      let room = rotationRoom(format, { seed: 99 })
      for (let guard = 0; guard < 20 && nextMultiplayerRoundAvailable(room, players); guard++) {
        const client = buildMultiplayerLiveRound(room, players, 'fast')!
        const server = buildAuthoritativeMultiplayerLiveRound(room, players, 'fast') as MultiplayerLiveState
        const strip = (state: MultiplayerLiveState) => ({ ...state, createdAt: '' })
        expect(strip(server), `${format} round ${room.current_round + 1}`).toEqual(strip(client))
        room = { ...room, current_round: room.current_round + 1, live_state: stored(client) }
      }
      expect(room.live_state?.tournamentComplete, format).toBe(true)
    }
  })
})

describe('Weekend rotation final placement', () => {
  it('ranks every seat by the stage it reached', () => {
    for (const format of WEEKEND_FORMATS) {
      const { rounds, players } = playRotationRoom(format, { seed: 31337 })
      const last = rounds.at(-1)!
      const order = weekendRotationFinalOrder(format, last, players.map((entry) => entry.id))
      expect(order, format).toHaveLength(16)
      expect(new Set(order).size).toBe(16)
      expect(order[0]).toBe(last.championPlayerId)
      const rank = (id: string) => order.indexOf(id) + 1
      if (format === 'league16') {
        expect(order).toEqual(last.table!.map((row) => row.playerId))
        continue
      }
      const losers = (label: string) => (last.bracket?.find((round) => round.label === label)?.fixtures ?? [])
        .map((fixture) => fixture.winnerPlayerId === fixture.homePlayerId ? fixture.awayPlayerId : fixture.homePlayerId)
      expect(losers('Final').map(rank)).toEqual([2])
      expect(losers('Semifinal').map(rank).sort((a, b) => a - b)).toEqual([3, 4])
      expect(losers('Quartas').map(rank).sort((a, b) => a - b)).toEqual([5, 6, 7, 8])
      if (format === 'knockout16') expect(losers('Oitavas').map(rank).sort((a, b) => a - b)).toEqual([9, 10, 11, 12, 13, 14, 15, 16])
      if (format === 'champions16') {
        expect(losers('play-off').map(rank).sort((a, b) => a - b)).toEqual([9, 10, 11, 12])
        // 13th to 16th of the league phase keep their table order.
        expect(order.slice(12)).toEqual(last.table!.slice(12).map((row) => row.playerId))
      }
      if (format === 'groups16') {
        const groupOut = order.slice(8)
        const position = (id: string) => last.groups!.flatMap((group) => group.table.map((row, index) => [row.playerId, index] as const)).find(([playerId]) => playerId === id)![1]
        // Third places first, then fourth places.
        expect(groupOut.slice(0, 4).every((id) => position(id) === 2)).toBe(true)
        expect(groupOut.slice(4).every((id) => position(id) === 3)).toBe(true)
      }
    }
  })
})

describe('Weekend rotation pools', () => {
  it('splits the Weekend pool into clubs and national teams', () => {
    const nations = ['selecoes', 'wc2026', 'euro', 'copaamerica']
    expect(weekendPoolRequirementsFor('full')).toEqual(WEEKEND_POOL_REQUIREMENTS)
    expect(weekendPoolRequirementsFor(undefined)).toEqual(WEEKEND_POOL_REQUIREMENTS)
    expect(weekendPoolRequirementsFor('nations').map((part) => part.league)).toEqual(nations)
    expect(weekendPoolRequirementsFor('clubs').map((part) => part.league)).toEqual(
      WEEKEND_POOL_REQUIREMENTS.map((part) => part.league).filter((league) => !nations.includes(league)),
    )
  })

  it('drafts and builds CPU XIs from the drawn pool on both sides', async () => {
    const parts = await Promise.all(WEEKEND_POOL_REQUIREMENTS.map(async ({ league, isCup }) => [replayPoolKey(league, isCup), await loadPool(league, isCup, ENGINE_VERSION)] as const))
    const byKey = new Map(parts)
    const source = { pool: (league: Parameters<typeof replayPoolKey>[0], isCup: boolean) => byKey.get(replayPoolKey(league, isCup))! }
    const nationIds = new Set(['selecoes:base', 'wc2026:base', 'euro:base', 'copaamerica:base'].flatMap((key) => byKey.get(key)!.map((squad) => squad.id)))
    const clubIds = new Set([...byKey].filter(([key]) => !['selecoes:base', 'wc2026:base', 'euro:base', 'copaamerica:base'].includes(key)).flatMap(([, squads]) => squads.map((squad) => squad.id)))
    const replayPools = { engineVersion: ENGINE_VERSION, pool: 'multi-weekend', pools: Object.fromEntries(parts) as Record<string, Squad[]> }
    for (const pool of ['full', 'clubs', 'nations'] as WeekendPoolKind[]) {
      const room = rotationRoom('knockout16', {}, { pool })
      const me = player(1, { draft_status: 'joined', xi: null, average: null })
      const cfg = defaultMultiplayerGameConfig(room, me, 123)
      expect(cfg.weekendPool).toBe(true)
      expect(cfg.weekendPoolKind).toBe(pool === 'full' ? undefined : pool)
      expect(requiredPoolsFor(cfg)).toEqual(weekendPoolRequirementsFor(pool))
      const draftPool = draftPoolForConfig(cfg, source)
      if (pool === 'clubs') expect(draftPool.every((squad) => !nationIds.has(squad.id) || clubIds.has(squad.id))).toBe(true)
      if (pool === 'nations') expect(draftPool.every((squad) => nationIds.has(squad.id))).toBe(true)
      if (pool === 'full') expect(draftPool.length).toBeGreaterThan(draftPoolForConfig({ ...cfg, weekendPoolKind: 'nations' }, source).length)
      // The server builds the CPU seats from the same pool.
      const drafts = buildAuthoritativeMultiplayerAutoDrafts(room, [me], replayPools) as { slotNumber: number; displayNames?: { en: string } | null }[]
      expect(drafts).toHaveLength(16)
      const names = new Set(draftPool.map((squad) => squad.club))
      for (const draft of drafts.filter((entry) => entry.slotNumber !== 1)) {
        expect([...names].some((club) => draft.displayNames?.en.startsWith(club)), `${pool}: ${draft.displayNames?.en}`).toBe(true)
      }
    }
  })

  it('accepts a classic draft of the drawn pool in the server replay check', async () => {
    const parts = await Promise.all(WEEKEND_POOL_REQUIREMENTS.map(async ({ league, isCup }) => [replayPoolKey(league, isCup), await loadPool(league, isCup, ENGINE_VERSION)] as const))
    const pools = Object.fromEntries(parts) as Record<string, Squad[]>
    const nationKeys = ['selecoes:base', 'wc2026:base', 'euro:base', 'copaamerica:base']
    const nationIds = new Set(nationKeys.flatMap((key) => pools[key].map((squad) => squad.id)))
    for (const pool of ['clubs', 'nations', 'full'] as WeekendPoolKind[]) {
      for (const stars of [false, true]) {
        const room = rotationRoom('league16', { seed: 4242 }, { pool })
        room.settings = { ...room.settings, stars, encyclopedia: !stars }
        const player = { ...player0(), slot_number: 3 }
        const cfg = defaultMultiplayerGameConfig(room, player, deriveMultiplayerDraftSeed(room.seed, player.slot_number))
        let draft = (await startDraftFlow(cfg, false)).draft!
        const ops: MultiplayerDraftTraceOp[] = []
        const offered: string[] = []
        while (!isDraftDone(draft)) {
          offered.push(draft.current.id)
          const pick = draft.current.players.map((candidate, index) => ({ candidate, index, slots: eligibleSlotsFor(candidate, draft) })).find((entry) => entry.slots.length)!
          ops.push(['p', pick.index, pick.slots[0]])
          draft = pickPlayer(draft, pick.candidate, pick.slots[0])
        }
        // Every squad the draft offered comes from the drawn pool.
        if (pool === 'nations') expect(offered.every((id) => nationIds.has(id)), `${pool} stars=${stars}`).toBe(true)
        if (pool === 'clubs') expect(offered.some((id) => nationIds.has(id)), `${pool} stars=${stars}`).toBe(false)
        const xi = xiFromDraft(draft)
        expect(verifyMultiplayerDraftTrace(room, player, ops, xi, false, { pool: 'multi-weekend', pools }), `${pool} stars=${stars}`).toEqual({ status: 'match', xi })
      }
    }
  }, 60_000)
})
