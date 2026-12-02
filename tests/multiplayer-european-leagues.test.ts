import { readFileSync, readdirSync } from 'node:fs'
import { MULTIPLAYER_ROOM_SIZES as SERVER_ROOM_SIZES, multiplayerCompetitionConfig as serverCompetitionConfig } from '../supabase/functions/_shared/multiplayerRoomCreate'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { XIEntry } from '../src/engine/sim'
import {
  isRoundRobinMultiplayerCompetition,
  isValidMultiplayerRoomSize,
  MULTIPLAYER_ROOM_SIZES,
  multiplayerCompetitionConfig,
  multiplayerCompetitionLabel,
  multiplayerCompetitionRequiresMemberToCreate,
  multiplayerCompetitionRequiresPatronToCreate,
  type MultiplayerCompetition,
  type MultiplayerPlayer,
  type MultiplayerRoom,
} from '../src/multiplayer'
import { buildMultiplayerLiveRound, nextMultiplayerRoundAvailable, nextMultiplayerRoundLabel } from '../src/multiplayerLive'
import { MULTIPLAYER_PASSPORT_COMPETITIONS, PASSPORT_BONUS_EXCLUDED_COMPETITIONS, passportBonusCompetitionCount } from '../src/multiplayerPassport'
import { memberOfferOpens, multiplayerCompetitionUpsellSurface, offerVariantFor } from '../src/membershipCopy'
import { seasonRankedResults, seasonStanding, type ScoringResult } from '../supabase/functions/_shared/mpScoring/index'
import { multiplayerCompetitionFamily } from '../supabase/functions/_shared/multiplayerDaily'
import {
  EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS,
  multiplayerPassportFamily,
  PATRON_CUP_MULTIPLAYER_COMPETITIONS,
} from '../supabase/functions/_shared/multiplayerEuropeanLeagues'
import { AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS } from '../supabase/functions/_shared/multiplayerAmericasLeagues'
import { isRoundRobinCompetition, validCompetition } from '../supabase/functions/_shared/multiplayerResultRows'

// Bundesliga, Serie A and Ligue 1 rooms: full round-robin leagues of 18, 20 and 18 seats that only a
// Patrono creates. Each has a Passport page of its own, outside the ×1.10 bonus.

const LEAGUES = [
  { competition: 'bundesliga', seats: 18, rounds: 34, label: 'Bundesliga' },
  { competition: 'seriea', seats: 20, rounds: 38, label: 'Serie A' },
  { competition: 'ligue1', seats: 18, rounds: 34, label: 'Ligue 1' },
] as const satisfies readonly { competition: MultiplayerCompetition; seats: number; rounds: number; label: string }[]

const ROOT = join(__dirname, '..')
const MIGRATIONS = join(ROOT, 'supabase/migrations')

// The latest migration that defines `marker`, and the text from the marker on.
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

function room(competition: MultiplayerCompetition, capacity: number): MultiplayerRoom {
  return {
    id: 'room-league',
    code: 'LEAGUE',
    visibility: 'public',
    competition,
    ...multiplayerCompetitionConfig(competition),
    capacity,
    status: 'ready',
    seed: 20261119,
    host_player_id: 'p1',
    current_round: 0,
    live_state: null,
    created_at: '2026-11-19T00:00:00.000Z',
    updated_at: '2026-11-19T00:00:00.000Z',
    started_at: null,
  }
}

function player(slot: number): MultiplayerPlayer {
  return {
    id: `p${slot}`,
    room_id: 'room-league',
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
  }
}

describe('Bundesliga, Serie A and Ligue 1 rooms', () => {
  it('lists the three leagues once, on the client and on the server', () => {
    expect(LEAGUES.map((league) => league.competition)).toEqual([...EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS])
    for (const { competition, seats, label } of LEAGUES) {
      expect(MULTIPLAYER_ROOM_SIZES[competition], competition).toEqual([seats])
      expect(isValidMultiplayerRoomSize(competition, seats)).toBe(true)
      expect(isValidMultiplayerRoomSize(competition, seats + 2)).toBe(false)
      expect(multiplayerCompetitionConfig(competition)).toEqual({ league: competition, mode: 'roundRobin' })
      expect(multiplayerCompetitionLabel(competition)).toBe(label)
      expect(isRoundRobinMultiplayerCompetition(competition)).toBe(true)
      expect(validCompetition(competition)).toBe(competition)
      expect(isRoundRobinCompetition(competition)).toBe(true)
    }
    for (const { competition, seats } of LEAGUES) {
      expect(SERVER_ROOM_SIZES[competition]).toEqual([seats])
      expect(serverCompetitionConfig(competition)).toEqual({ league: competition, mode: 'roundRobin' })
    }
  })

  it('lets only a Patrono create one, and sends the lock to the membership page', () => {
    for (const { competition } of LEAGUES) {
      expect(multiplayerCompetitionRequiresPatronToCreate(competition), competition).toBe(true)
      // The member gate is another rule: these rooms are not a member perk.
      expect(multiplayerCompetitionRequiresMemberToCreate(competition), competition).toBe(false)
      const surface = multiplayerCompetitionUpsellSurface(competition)
      expect(surface).toBe(`multiplayer_${competition}`)
      // No in-place member offer: the click opens the membership page, which sells the Patrono tier.
      expect(memberOfferOpens(surface, { paid: false, onMembershipPage: false })).toBe(false)
      expect(memberOfferOpens(surface, { paid: true, onMembershipPage: false })).toBe(false)
      expect(offerVariantFor(surface).key).toBe('default')
    }
    // The same rule covers the Americas league rooms (tests/multiplayer-americas-leagues.test.ts).
    // ... and the Copa Sudamericana rooms, a cup with a Passport page of its own.
    const patron = [...EUROPEAN_LEAGUE_MULTIPLAYER_COMPETITIONS, ...AMERICAS_LEAGUE_MULTIPLAYER_COMPETITIONS, ...PATRON_CUP_MULTIPLAYER_COMPETITIONS] as readonly string[]
    for (const competition of Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]) {
      expect(multiplayerCompetitionRequiresPatronToCreate(competition), competition).toBe(patron.includes(competition))
    }
    // The server: the Patrono of the billing code (membershipOf in _shared/membership.ts: an active
    // membership plus a Patrono clock in the future), checked when the room is created and never when
    // somebody joins. tests/multiplayer-room-behavior.test.ts runs the gate. It lasts until season 8
    // starts: multiplayerCompetitionRequiresPatronToCreate is the list, and the lock of the launch
    // (_shared/multiplayerCreateLock.ts, tests/multiplayer-create-lock.test.ts) has the dates.
    const roomFunction = readFileSync(join(ROOT, 'supabase/functions/multiplayer-room/index.ts'), 'utf8')
    expect(roomFunction).toContain("import { membershipOf } from '../_shared/membership.ts'")
    const identity = roomFunction.slice(roomFunction.indexOf('async function multiplayerIdentity'), roomFunction.indexOf('function cleanChatBody'))
    expect(identity.length).toBeGreaterThan(200)
    expect(identity).toContain('const { active: isMember, patron: isPatron } = membershipOf(profile)')
    // No second copy of the two clocks in the room function.
    expect(identity).not.toContain('Date.parse')
    expect(identity).not.toContain('Date.now()')
    const createRoom = roomFunction.slice(roomFunction.indexOf('async function createRoom'), roomFunction.indexOf('async function fillCpuSeats'))
    const joinRoom = roomFunction.slice(roomFunction.indexOf('async function joinRoom'), roomFunction.indexOf('async function startDraft'))
    expect(createRoom).toContain('const createLockError = dailyChallenge ? null : multiplayerCreateLockError(multiplayerCreateLockAt(competition, Date.now()), identity)')
    // A lobby of the "Jogar agora" queue has no creator: the lock is not asked of its entrant.
    expect(createRoom).toContain('if (createLockError && !quickPlay) throw new Error(createLockError)')
    expect(joinRoom).not.toContain('patron-required')
    // A join reads the Patrono for one rule only, and never for a league room: the last seats of a
    // "Jogar agora" lobby wait for a Patrono (_shared/multiplayerQuickPlay.ts), and anyone else finds
    // that lobby full. Twice: the count before the claim, and the seat the claim gave (entrants of
    // one moment read the same count).
    expect(joinRoom.match(/isPatron/g)).toHaveLength(2)
    expect(joinRoom).toContain("if (await returnHeldQuickPlaySeat(admin, room, player, identity.isPatron)) throw new Error('room-full')")
    expect(joinRoom).toContain("if (roomQuickPlay(room) && !quickPlayHasSeatFor(humanPlayers(session.players).length, Number(room.capacity), identity.isPatron)) {\n    throw new Error('room-full')")
  })

  for (const { competition, seats, rounds } of LEAGUES) {
    it(`${competition}: ${seats} seats play ${rounds} rounds, every pair home and away`, () => {
      const players = Array.from({ length: seats }, (_, index) => player(index + 1))
      const base = room(competition, seats)
      expect(nextMultiplayerRoundAvailable(base, players)).toBe(true)
      expect(nextMultiplayerRoundLabel(base)).toBe('Rodada 1')
      let state: ReturnType<typeof buildMultiplayerLiveRound> = null
      const meetings = new Map<string, number>()
      for (let round = 0; round < rounds; round++) {
        state = buildMultiplayerLiveRound({ ...base, current_round: round, live_state: state }, players)
        expect(state, `round ${round + 1}`).toBeTruthy()
        expect(state!.label).toBe(`Rodada ${round + 1}`)
        expect(state!.phase).toBe('league')
        expect(state!.fixtures).toHaveLength(seats / 2)
        for (const fixture of state!.fixtures) {
          const key = `${fixture.homePlayerId}>${fixture.awayPlayerId}`
          meetings.set(key, (meetings.get(key) ?? 0) + 1)
        }
      }
      // Every ordered pair once: each club hosts every other club.
      expect(meetings.size).toBe(seats * (seats - 1))
      expect([...meetings.values()].every((count) => count === 1)).toBe(true)
      expect(state!.table).toHaveLength(seats)
      expect(state!.table!.every((row) => row.played === rounds)).toBe(true)
      // No round after the last one.
      const after = { ...base, current_round: rounds, live_state: state }
      expect(nextMultiplayerRoundAvailable(after, players)).toBe(false)
      expect(buildMultiplayerLiveRound(after, players)).toBeNull()
    })
  }
})

describe('the Passport page of a league room', () => {
  it('has a page of its own, outside the ×1.10 bonus', () => {
    // Every room competition is its own page: none counts on the page of another.
    for (const competition of Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]) {
      expect(multiplayerPassportFamily(competition), competition).toBe(competition)
      expect(MULTIPLAYER_PASSPORT_COMPETITIONS.includes(competition), competition).toBe(true)
    }
    expect(MULTIPLAYER_PASSPORT_COMPETITIONS).toHaveLength(20)
    for (const { competition } of LEAGUES) {
      expect(multiplayerCompetitionFamily(competition)).toBe(competition)
      expect(PASSPORT_BONUS_EXCLUDED_COMPETITIONS, competition).toContain(competition)
    }
    // The bonus still asks for the twelve older pages.
    expect(passportBonusCompetitionCount()).toBe(12)
  })

  it('reads the same family map in SQL (multiplayer_passport_family) as in TypeScript', () => {
    const definition = latestDefinition('create or replace function public.multiplayer_passport_family(')
    const body = definition.slice(definition.indexOf('$$') + 2, definition.indexOf('$$;'))
    // The competition itself: a league result does not count on the Champions League page.
    expect(body.trim()).toBe('select p_competition')
    // Both readers of the Passport take the family from it: the season portfolio, and the Passport
    // status before the read switch, which now reads the family standings the writer keeps.
    const portfolio = latestDefinition('create or replace function public.multiplayer_season_portfolio_rows_for_users(')
    expect(portfolio.slice(0, portfolio.indexOf('$$;'))).toContain('public.multiplayer_passport_family(results.competition) as family')
    expect(rollbackBody('multiplayer_passport_status')).toContain('public.multiplayer_passport_family(results.competition) as family')
    const current = latestDefinition('create or replace function public.multiplayer_passport_status(')
    expect(current.slice(0, current.indexOf('$$;'))).toContain('from public.multiplayer_season_family_standings standings')
    // Each league is a page of the server list.
    const status = latestDefinition('create or replace function public.multiplayer_passport_status(')
    for (const { competition } of LEAGUES) expect(status.slice(0, status.indexOf('$$;')), competition).toContain(`('${competition}')`)
  })

  it('scores a league result on its own page of the season standing', () => {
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

    // One room of each league: three pages, one stamp each, and nothing on the Champions page.
    const leagues = standingOf([result(1, 'bundesliga'), result(2, 'seriea', { stars: true }), result(3, 'ligue1', { encyclopedia: true })])
    expect(leagues?.families.map((family) => family.family)).toEqual(['bundesliga', 'ligue1', 'seriea'])
    expect(leagues?.familiesPlayed).toBe(3)
    expect(leagues?.roomsPlayed).toBe(3)
    expect(leagues?.families.map((family) => family.mastered)).toEqual([false, false, false])

    // The same three results played as Champions League rooms are one mastered page: another standing.
    const champions = standingOf([result(1, 'champions'), result(2, 'champions', { stars: true }), result(3, 'champions', { encyclopedia: true })])
    expect(champions?.families.map((family) => [family.family, family.mastered])).toEqual([['champions', true]])

    // A league result and a Champions result are two pages.
    const mixed = standingOf([result(1, 'bundesliga'), result(2, 'champions'), result(3, 'english')])
    expect(mixed?.families.map((family) => [family.family, family.roomsPlayed])).toEqual([['bundesliga', 1], ['champions', 1], ['english', 1]])
  })
})

describe('the SQL lists of room competitions (0204)', () => {
  const competitions = Object.keys(MULTIPLAYER_ROOM_SIZES) as MultiplayerCompetition[]

  it('accepts exactly the room competitions of the client in the three constraints', () => {
    for (const constraint of ['constraint multiplayer_rooms_competition_check', 'constraint multiplayer_results_competition_check']) {
      const sql = latestDefinition(`add ${constraint}`)
      const list = sql.match(/competition in \(([^)]*)\)/)
      expect(list, constraint).not.toBeNull()
      expect(quoted(list![1]).sort(), constraint).toEqual([...competitions].sort())
    }
    const tuple = latestDefinition('add constraint multiplayer_rooms_check')
    const rows = [...tuple.slice(0, tuple.indexOf(') not valid;')).matchAll(/\(competition = '(\w+)' and capacity (?:= (\d+)|in \(([\d, ]+)\)) and league = '(\w+)' and mode = '(\w+)'\)/g)]
    expect(rows.map((row) => row[1]).sort()).toEqual([...competitions].sort())
    for (const [, competition, capacity, capacities, league, mode] of rows) {
      if (competition === 'weekend') continue // its capacities and pool are the rotation's (0162)
      expect(capacities, competition).toBeUndefined()
      expect([Number(capacity)], competition).toEqual(MULTIPLAYER_ROOM_SIZES[competition as MultiplayerCompetition])
      expect({ league, mode }, competition).toEqual(multiplayerCompetitionConfig(competition as MultiplayerCompetition))
    }
  })

  it('ranks each league on its own competition board', () => {
    const ranking = latestDefinition('create or replace function public.multiplayer_competition_ranking(')
    const whitelist = ranking.match(/coalesce\(\$1, ''\) in \(([^)]*)\)/)
    expect(quoted(whitelist![1]).sort()).toEqual([...competitions].sort())
    // Since the read switch the board reads the standings; the room sizes of the results scored
    // before the human count stay in the scoring SQL it replaced (and in the mp-scoring port).
    const scoring = rollbackBody('multiplayer_competition_ranking')
    expect(quoted(scoring.match(/coalesce\(\$1, ''\) in \(([^)]*)\)/)![1]).sort()).toEqual([...competitions].sort())
    for (const { competition, seats } of LEAGUES) expect(scoring).toContain(`when '${competition}' then ${seats}\n`)
  })
})
