import { readFileSync, readdirSync } from 'node:fs'
import { MULTIPLAYER_ROOM_SIZES as SERVER_ROOM_SIZES, multiplayerCompetitionConfig as serverCompetitionConfig } from '../supabase/functions/_shared/multiplayerRoomCreate'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LIGA_MX_FORMAT, ARGENTINA_FORMAT, MLS_FORMAT, leagueProfile, type RegularPhaseFormat } from '../src/engine/leagues'
import type { XIEntry } from '../src/engine/sim'
import {
  isLeagueKnockoutMultiplayerCompetition,
  isRoundRobinMultiplayerCompetition,
  isValidMultiplayerRoomSize,
  MULTIPLAYER_ROOM_SIZES,
  multiplayerCompetitionConfig,
  multiplayerCompetitionLabel,
  multiplayerCompetitionRequiresMemberToCreate,
  multiplayerCompetitionRequiresPatronToCreate,
  type MultiplayerCompetition,
  type MultiplayerLiveState,
  type MultiplayerPlayer,
  type MultiplayerRoom,
} from '../src/multiplayer'
import { nextMultiplayerOpponent, nextMultiplayerRoundAvailable, nextMultiplayerRoundLabel } from '../src/multiplayerLive'
import { MULTIPLAYER_PASSPORT_COMPETITIONS, PASSPORT_BONUS_EXCLUDED_COMPETITIONS, passportBonusCompetitionCount } from '../src/multiplayerPassport'
import { memberOfferOpens, multiplayerCompetitionUpsellSurface } from '../src/membershipCopy'
import { REPLAY_POOL_CONFIGS } from '../src/engine/dailyReplay'
import { buildAuthoritativeMultiplayerLiveRound } from '../supabase/functions/_shared/engineBundle.mjs'
import { seasonRankedResults, seasonStanding, type ScoringResult } from '../supabase/functions/_shared/mpScoring/index'
import { multiplayerCompetitionFamily } from '../supabase/functions/_shared/multiplayerDaily'
import { AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS } from '../supabase/functions/_shared/multiplayerAmericasLeagues'
import {
  EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS,
  multiplayerPassportFamily,
  PATRON_CUP_MULTIPLAYER_COMPETITIONS,
} from '../supabase/functions/_shared/multiplayerEuropeanLeagues'
import { finalRankByPlayer, isRoundRobinCompetition, validCompetition } from '../supabase/functions/_shared/multiplayerResultRows'

// Liga MX, Argentina and MLS rooms: the league phase + knockout of each league row (the
// 'knockout2002' mode), rooms only a Patrono creates, each with a Passport page of its own.

const LEAGUES = [
  { competition: 'ligamx', seats: 18, format: LIGA_MX_FORMAT, label: 'Liga MX', leagueRounds: 17, stages: ['Quartas', 'Semifinal', 'Final'] },
  { competition: 'argentina', seats: 30, format: ARGENTINA_FORMAT, label: 'Argentine League', leagueRounds: 16, stages: ['Oitavas', 'Quartas', 'Semifinal', 'Final'] },
  { competition: 'mls', seats: 30, format: MLS_FORMAT, label: 'MLS', leagueRounds: 34, stages: ['Oitavas', 'Quartas', 'Semifinal', 'Final'] },
] as const satisfies readonly {
  competition: MultiplayerCompetition; seats: number; format: RegularPhaseFormat; label: string; leagueRounds: number; stages: readonly string[]
}[]

const ROOT = join(__dirname, '..')
const MIGRATIONS = join(ROOT, 'supabase/migrations')

function latestDefinition(marker: string): string {
  const files = readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).sort()
  let latest: string | null = null
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8')
    const at = sql.lastIndexOf(marker)
    if (at >= 0) latest = sql.slice(at)
  }
  if (latest === null) throw new Error(`No migration holds ${marker}`)
  return latest
}

// The body of a read before the read switch (0243), as its rollback file keeps it: the scoring SQL
// that the standings replaced, kept current by tests/read-switch-rollback.test.ts.
function rollbackBody(name: string): string {
  const sql = readFileSync(join(ROOT, 'supabase/rollback/legacy_ranking_reads.sql'), 'utf8')
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`)
  if (start < 0) throw new Error(`No rollback body for ${name}`)
  const body = sql.indexOf('AS $function$', start) + 'AS $function$'.length
  return sql.slice(body, sql.indexOf('$function$;', body))
}

const quoted = (text: string) => [...text.matchAll(/'([^']+)'/g)].map((match) => match[1])

// Different strengths, so the zone draw and the seeding have something to sort.
function xi(overall: number): XIEntry[] {
  return (['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE'] as const)
    .map((pos, index) => ({ pos, name: `Jogador ${index + 1}`, overall }))
}

function room(competition: MultiplayerCompetition, capacity: number, seed: number): MultiplayerRoom {
  return {
    id: `room-${competition}`,
    code: 'AMERIC',
    visibility: 'public',
    competition,
    ...multiplayerCompetitionConfig(competition),
    capacity,
    status: 'ready',
    seed,
    host_player_id: 'p1',
    current_round: 0,
    live_state: null,
    engine_version: 8,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    started_at: null,
  }
}

function players(seats: number): MultiplayerPlayer[] {
  return Array.from({ length: seats }, (_, index) => {
    const slot = index + 1
    return {
      id: `p${slot}`,
      room_id: 'room',
      user_key: null,
      slot_number: slot,
      display_name: `Clube ${slot}`,
      draft_status: 'confirmed',
      picks_count: 11,
      average: 70 + (slot * 7) % 20,
      xi: xi(70 + (slot * 7) % 20),
      is_cpu: slot > 2,
      confirmed_at: '2026-12-01T00:00:00.000Z',
      joined_at: '2026-12-01T00:00:00.000Z',
      last_seen_at: '2026-12-01T00:00:00.000Z',
    } as MultiplayerPlayer
  })
}

// The room as the server plays it: buildAuthoritativeMultiplayerLiveRound of the engine bundle,
// one round per call, current_round and live_state carried from round to round.
function playRoom(competition: MultiplayerCompetition, seats: number, seed: number) {
  const seated = players(seats)
  const base = room(competition, seats, seed)
  const states: MultiplayerLiveState[] = []
  const labels: string[] = []
  let state: MultiplayerLiveState | null = null
  let round = 0
  for (; round < 200 && state?.tournamentComplete !== true; round++) {
    const current = { ...base, current_round: round, live_state: state }
    expect(nextMultiplayerRoundAvailable(current, seated), `round ${round + 1}`).toBe(true)
    labels.push(nextMultiplayerRoundLabel(current))
    state = buildAuthoritativeMultiplayerLiveRound(current, seated, 'fast') as MultiplayerLiveState | null
    expect(state, `round ${round + 1}`).toBeTruthy()
    states.push(state!)
  }
  const after = { ...base, current_round: round, live_state: state }
  return { seated, base, states, labels, final: state!, rounds: round, after }
}

const strip = (state: MultiplayerLiveState) => ({ ...state, createdAt: null })

describe('Liga MX, Argentina and MLS rooms', () => {
  it('lists the three leagues once, on the client and on the server', () => {
    expect(LEAGUES.map((league) => league.competition)).toEqual([...AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS])
    for (const { competition, seats, format, label } of LEAGUES) {
      expect(MULTIPLAYER_ROOM_SIZES[competition], competition).toEqual([seats])
      expect(seats).toBe(format.teams)
      expect(leagueProfile(competition).regularPhase).toBe(format)
      expect(isValidMultiplayerRoomSize(competition, seats)).toBe(true)
      expect(isValidMultiplayerRoomSize(competition, seats + 2)).toBe(false)
      expect(multiplayerCompetitionConfig(competition)).toEqual({ league: competition, mode: 'knockout2002' })
      expect(multiplayerCompetitionLabel(competition)).toBe(label)
      expect(isLeagueKnockoutMultiplayerCompetition(competition)).toBe(true)
      expect(isRoundRobinMultiplayerCompetition(competition)).toBe(false)
      expect(validCompetition(competition)).toBe(competition)
      expect(isRoundRobinCompetition(competition)).toBe(false)
      // The server's room sizes and league/mode map.
      expect(SERVER_ROOM_SIZES[competition]).toEqual([seats])
      expect(serverCompetitionConfig(competition)).toEqual({ league: competition, mode: 'knockout2002' })
      // The replay pool group the server loads for the room: v8 only (the export writes every
      // version of this build, as for the European leagues).
      expect(REPLAY_POOL_CONFIGS[`multi-${competition}`]).toEqual([{ league: competition, mode: 'knockout2002' }])
    }
    expect(isLeagueKnockoutMultiplayerCompetition('brasileirao_knockout')).toBe(true)
    expect((Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]).filter(isLeagueKnockoutMultiplayerCompetition))
      .toEqual(['brasileirao_knockout', 'ligamx', 'argentina', 'mls'])
  })

  it('lets only a Patrono create one, through the rule of the European league rooms', () => {
    for (const { competition } of LEAGUES) {
      expect(multiplayerCompetitionRequiresPatronToCreate(competition), competition).toBe(true)
      expect(multiplayerCompetitionRequiresMemberToCreate(competition), competition).toBe(false)
      const surface = multiplayerCompetitionUpsellSurface(competition)
      expect(surface).toBe(`multiplayer_${competition}`)
      expect(memberOfferOpens(surface, { paid: false, onMembershipPage: false })).toBe(false)
    }
    // ... and the Copa Sudamericana rooms, a cup with a Passport page of its own.
    const patron = [...EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS, ...AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS, ...PATRON_CUP_MULTIPLAYER_COMPETITIONS] as readonly string[]
    for (const competition of Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]) {
      expect(multiplayerCompetitionRequiresPatronToCreate(competition), competition).toBe(patron.includes(competition))
    }
    // One rule on the server, checked at creation and never when somebody joins. It lasts until season
    // 8 starts: multiplayerCompetitionRequiresPatronToCreate is the list, the lock has the dates.
    const roomFunction = readFileSync(join(ROOT, 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    // createRoom alone: the "Jogar agora" queue below it (enterQuickRoom) reads the Patrono for the
    // seats it holds, never to create a room.
    const createRoom = roomFunction.slice(roomFunction.indexOf('async function createRoom'), roomFunction.indexOf('async function weekendStatus'))
    expect(createRoom.length).toBeGreaterThan(2000)
    const joinRoom = roomFunction.slice(roomFunction.indexOf('async function joinRoom'), roomFunction.indexOf('async function startDraft'))
    // The lock of the launch (_shared/multiplayerCreateLock.ts, tests/multiplayer-create-lock.test.ts)
    // is the one place that asks for a Patrono to create a room. The other read of the Patrono is
    // no rule of creation: the seat the entrant that opened a queue lobby gets in it, when the
    // others of that moment sat first (tests/multiplayer-room-behavior.test.ts).
    expect(createRoom.match(/multiplayerCreateLockError\(/g)).toHaveLength(1)
    expect(createRoom.match(/isPatron/g)).toHaveLength(1)
    expect(createRoom).toContain("if (quickPlay && await returnHeldQuickPlaySeat(admin, room, player, identity.isPatron)) throw new Error('room-full')")
    expect(createRoom).toContain('const createLockError = dailyChallenge ? null : multiplayerCreateLockError(multiplayerCreateLockAt(competition, Date.now()), identity)')
    // A lobby of the "Jogar agora" queue has no creator: the lock is not asked of its entrant.
    expect(createRoom).toContain('if (createLockError && !quickPlay) throw new Error(createLockError)')
    expect(joinRoom).not.toContain('patron-required')
  })

  it('stays out of the multiplayer daily rotation and the Weekend League', () => {
    const daily = readFileSync(join(ROOT, 'supabase/functions/_shared/multiplayerDaily.ts'), 'utf8')
    const rotation = readFileSync(join(ROOT, 'src/weekendRotation.ts'), 'utf8')
    for (const { competition } of LEAGUES) {
      expect(daily).not.toContain(`'${competition}'`)
      expect(rotation).not.toContain(`'${competition}'`)
    }
  })

  for (const { competition, seats, format, leagueRounds, stages } of LEAGUES) {
    const legs = format.knockoutLegs
    const totalRounds = leagueRounds + stages.length * legs

    it(`${competition}: ${seats} seats, ${leagueRounds} league rounds${format.zones === 2 ? ' in two zones' : ''}, then ${stages.join(', ')} of ${legs === 1 ? 'one game' : 'two legs'}`, () => {
      const { seated, states, labels, final, rounds, after } = playRoom(competition, seats, 20261201)
      expect(rounds).toBe(totalRounds)
      expect(final.tournamentComplete).toBe(true)
      expect(final.phase).toBe('finished')
      expect(final.championPlayerId).toBeTruthy()
      expect(seated.map((player) => player.id)).toContain(final.championPlayerId)
      // No round after the final.
      expect(nextMultiplayerRoundAvailable(after, seated)).toBe(false)
      expect(buildAuthoritativeMultiplayerLiveRound(after, seated, 'fast')).toBeNull()

      // League phase: every seat plays every round.
      const league = states.slice(0, leagueRounds)
      const meetings = new Map<string, number>()
      for (const [index, state] of league.entries()) {
        expect(state.phase).toBe('league')
        expect(state.label).toBe(`Rodada ${index + 1}`)
        expect(labels[index]).toBe(`Rodada ${index + 1}`)
        expect(state.fixtures).toHaveLength(seats / 2)
        const ids = state.fixtures.flatMap((fixture) => [fixture.homePlayerId, fixture.awayPlayerId])
        expect(new Set(ids).size).toBe(seats)
        for (const fixture of state.fixtures) {
          const key = [fixture.homePlayerId, fixture.awayPlayerId].sort().join('|')
          meetings.set(key, (meetings.get(key) ?? 0) + 1)
        }
      }
      const endOfLeague = league[leagueRounds - 1]
      expect(endOfLeague.table).toHaveLength(seats)
      expect(endOfLeague.table!.every((row) => row.played === leagueRounds)).toBe(true)
      expect(endOfLeague.advancingPlayerIds).toHaveLength(format.qualifiersPerZone * format.zones)
      expect(endOfLeague.eliminatedPlayerIds).toHaveLength(seats - format.qualifiersPerZone * format.zones)

      if (format.zones === 1) {
        // One table: everyone meets everyone once, the top 8 advance in table order.
        expect(meetings.size).toBe(seats * (seats - 1) / 2)
        expect([...meetings.values()].every((count) => count === 1)).toBe(true)
        expect(endOfLeague.groups).toBeUndefined()
        expect(endOfLeague.advancingPlayerIds).toEqual(endOfLeague.table!.slice(0, 8).map((row) => row.playerId))
      } else {
        // Two zones of 15: home and away (MLS) or once (Argentina) inside the zone, plus interzone games.
        const zones = endOfLeague.groups!
        expect(zones.map((zone) => zone.id)).toEqual(['A', 'B'])
        expect(zones.map((zone) => zone.playerIds.length)).toEqual([seats / 2, seats / 2])
        expect(new Set(zones.flatMap((zone) => zone.playerIds)).size).toBe(seats)
        // Seat 1 is in zone A, as the user of a solo season.
        expect(zones[0].playerIds).toContain('p1')
        const zoneOf = new Map(zones.flatMap((zone) => zone.playerIds.map((id) => [id, zone.id] as const)))
        let inside = 0
        let across = 0
        for (const [key, count] of meetings) {
          const [a, b] = key.split('|')
          if (zoneOf.get(a) === zoneOf.get(b)) {
            expect(count, key).toBe(format.zoneLegs)
            inside += 1
          } else {
            expect(count, key).toBe(1)
            across += 1
          }
        }
        expect(inside).toBe(2 * (15 * 14) / 2)
        expect(across).toBe(15 * (format.zoneLegs + format.interzoneRounds))
        // Every zone table is the league table filtered to the zone; the top 8 of each zone advance.
        for (const zone of zones) {
          expect(zone.table.map((row) => row.playerId)).toEqual(endOfLeague.table!.map((row) => row.playerId).filter((id) => zone.playerIds.includes(id)))
          const top = zone.table.slice(0, 8).map((row) => row.playerId)
          expect([...endOfLeague.advancingPlayerIds!].filter((id) => zone.playerIds.includes(id)).sort()).toEqual([...top].sort())
        }
        // Seeds place by place across the zones: the two zone winners are the first two seeds.
        expect(endOfLeague.advancingPlayerIds!.slice(0, 2).sort()).toEqual([zones[0].table[0].playerId, zones[1].table[0].playerId].sort())
        // The round of 16: each zone winner meets an 8th of the other zone.
        const first = endOfLeague.bracket!.find((stage) => stage.label === 'Oitavas')!
        for (const fixture of first.fixtures) expect(zoneOf.get(fixture.homePlayerId)).not.toBe(zoneOf.get(fixture.awayPlayerId))
      }

      // Knockout: the stages in order, single games hosted by the better seed, or two legs.
      const knockout = states.slice(leagueRounds)
      const expectedLabels = stages.flatMap((stage) => legs === 1 ? [stage] : [`${stage} — ida`, `${stage} — volta`])
      expect(knockout.map((state) => state.label)).toEqual(expectedLabels)
      expect(labels.slice(leagueRounds)).toEqual(expectedLabels)
      let field = format.qualifiersPerZone * format.zones
      for (const [index, state] of knockout.entries()) {
        expect(state.fixtures).toHaveLength(field / 2)
        expect(state.knockoutStageLabel).toBe(stages[Math.floor(index / legs)])
        if (legs === 1) {
          expect(state.knockoutLeg).toBeUndefined()
          for (const fixture of state.fixtures) {
            expect(fixture.winnerPlayerId).toBeTruthy()
            // No extra time in this mode: a draw goes straight to penalties, as in a solo season.
            expect(fixture.duration ?? 90).toBe(90)
            if (fixture.note === 'penaltis') expect(fixture.homeGoals).toBe(fixture.awayGoals)
          }
          // The seed hosts: the home side is the better seed of the league phase.
          const seeds = endOfLeague.advancingPlayerIds!
          for (const fixture of state.fixtures) expect(seeds.indexOf(fixture.homePlayerId)).toBeLessThan(seeds.indexOf(fixture.awayPlayerId))
          field /= 2
        } else {
          expect(state.knockoutLeg).toBe(index % 2 === 0 ? 1 : 2)
          if (index % 2 === 1) field /= 2
        }
      }
      expect(field).toBe(1)
      expect(final.advancingPlayerIds).toEqual([final.championPlayerId])

      // Every seat gets a final rank, the champion first (the server's rule for result rows).
      const ranks = finalRankByPlayer({ ...after, competition } as never, seated as never, final as never)
      expect(ranks.size).toBe(seats)
      expect(ranks.get(final.championPlayerId!)).toBe(1)
      expect(new Set(ranks.values()).size).toBe(seats)
    })

    it(`${competition}: the same seed plays the same season, and the opponent preview matches the round`, () => {
      const first = playRoom(competition, seats, 777)
      const again = playRoom(competition, seats, 777)
      expect(again.states.map(strip)).toEqual(first.states.map(strip))
      const other = playRoom(competition, seats, 778)
      expect(other.states.map(strip)).not.toEqual(first.states.map(strip))
      // The lobby's next opponent is the fixture the round then plays (league phase).
      const { seated, base } = first
      for (const round of [0, 1, leagueRounds - 1]) {
        const current = { ...base, current_round: round, live_state: round ? first.states[round - 1] : null }
        const opponent = nextMultiplayerOpponent(current, seated, 'p1')
        const fixture = first.states[round].fixtures.find((entry) => entry.homePlayerId === 'p1' || entry.awayPlayerId === 'p1')!
        expect(opponent?.id).toBe(fixture.homePlayerId === 'p1' ? fixture.awayPlayerId : fixture.homePlayerId)
      }
    })
  }
})

describe('the Passport page of an Americas league room', () => {
  it('has a page of its own, outside the ×1.10 bonus', () => {
    for (const competition of Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]) {
      expect(multiplayerPassportFamily(competition), competition).toBe(competition)
      expect(MULTIPLAYER_PASSPORT_COMPETITIONS.includes(competition), competition).toBe(true)
    }
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS).toHaveLength(20)
    for (const { competition } of LEAGUES) {
      expect(multiplayerCompetitionFamily(competition)).toBe(competition)
      expect(PASSPORT_BONUS_EXCLUDED_COMPETITIONS, competition).toContain(competition)
    }
    expect(passportBonusCompetitionCount()).toBe(12)
  })

  it('reads the same family map in SQL (multiplayer_passport_family) as in TypeScript', () => {
    const definition = latestDefinition('create or replace function public.multiplayer_passport_family(')
    const body = definition.slice(definition.indexOf('$$') + 2, definition.indexOf('$$;'))
    // The competition itself: a league result does not count on the Copa Libertadores page.
    expect(body.trim()).toBe('select p_competition')
    const status = latestDefinition('create or replace function public.multiplayer_passport_status(')
    for (const { competition } of LEAGUES) expect(status.slice(0, status.indexOf('$$;')), competition).toContain(`('${competition}')`)
  })

  it('scores an Americas league result on its own page of the season standing', () => {
    const result = (id: number, competition: string, overrides: Partial<ScoringResult> = {}): ScoringResult => ({
      id: `00000000-0000-4000-8000-0000000000${String(id).padStart(2, '0')}`,
      room_id: `10000000-0000-4000-8000-0000000000${String(id).padStart(2, '0')}`,
      user_id: 'user-1',
      created_at: '2026-12-01T12:00:00Z',
      season_started_at: '2026-12-01T10:00:00Z',
      competition,
      display_name: 'Player',
      is_member: true,
      final_rank: 1,
      engine_version: 8,
      server_verified: true,
      human_count: 4,
      wins: 20, draws: 8, losses: 6, gf: 60, ga: 30,
      camp_pts: 68, camp_max_pts: 102, camp_assists: 0,
      top_scorer: false, top_assister: false, best_squad: false,
      stars: false, encyclopedia: false,
      daily_challenge_key: null, daily_attempt: null, weekend_event_id: null,
      weekend_points_multiplier: '1.00',
      ...overrides,
    })
    const window = { seasonStart: '2026-11-30T03:00:00Z', seasonEnd: '2026-12-21T03:00:00Z', seasonKey: '2026-11-30' }
    const standingOf = (results: ScoringResult[]) => seasonStanding(seasonRankedResults(results, window), window)
    // One room of each league: three pages, and nothing on the Libertadores page.
    const leagues = standingOf([result(1, 'ligamx'), result(2, 'argentina', { stars: true }), result(3, 'mls', { encyclopedia: true })])
    expect(leagues?.families.map((family) => [family.family, family.roomsPlayed, family.mastered]))
      .toEqual([['argentina', 1, false], ['ligamx', 1, false], ['mls', 1, false]])
    // A league result and a Libertadores result are two pages.
    const mixed = standingOf([result(1, 'ligamx'), result(2, 'libertadores')])
    expect(mixed?.families.map((family) => [family.family, family.roomsPlayed])).toEqual([['libertadores', 1], ['ligamx', 1]])
  })
})

describe('the SQL lists of room competitions (0208)', () => {
  const competitions = Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]

  it('accepts the three leagues with their seats, league and mode', () => {
    const tuple = latestDefinition('add constraint multiplayer_rooms_check')
    for (const { competition, seats } of LEAGUES) {
      expect(tuple).toContain(`(competition = '${competition}' and capacity = ${seats} and league = '${competition}' and mode = 'knockout2002')`)
    }
    for (const constraint of ['constraint multiplayer_rooms_competition_check', 'constraint multiplayer_results_competition_check']) {
      const sql = latestDefinition(`add ${constraint}`)
      expect(quoted(sql.match(/competition in \(([^)]*)\)/)![1]).sort(), constraint).toEqual([...competitions].sort())
    }
  })

  it('ranks each league on its own board and keys its trophy career by league and mode', () => {
    const ranking = latestDefinition('create or replace function public.multiplayer_competition_ranking(')
    const whitelist = ranking.match(/coalesce\(\$1, ''\) in \(([^)]*)\)/)
    expect(quoted(whitelist![1]).sort()).toEqual([...competitions].sort())
    // Since the read switch the board reads the standings; the room sizes of the results scored
    // before the human count stay in the scoring SQL it replaced (and in the mp-scoring port).
    const scoring = rollbackBody('multiplayer_competition_ranking')
    expect(quoted(scoring.match(/coalesce\(\$1, ''\) in \(([^)]*)\)/)![1]).sort()).toEqual([...competitions].sort())
    for (const { competition, seats } of LEAGUES) expect(scoring).toContain(`when '${competition}' then ${seats}\n`)
    const key = latestDefinition('create or replace function public.trophy_room_mp_career_key(')
    for (const { competition } of LEAGUES) expect(key).toContain(`when '${competition}' then '${competition}|knockout2002'`)
  })
})
