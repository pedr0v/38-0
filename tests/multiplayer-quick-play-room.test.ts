// A room of "Jogar agora" in a competition the queue did not play before version 2, from the lobby
// the queue opens to the result rows: the draft the server builds for every seat (the timeout
// draft of the humans and the squads of the CPU seats, from the replay pool of the room's engine
// version), every round to the champion, and the multiplayer_results rows of the humans.
//
// The room row is the one createRoom stores for a queue lobby (the router test of that insert:
// tests/multiplayer-room-behavior.test.ts); the draft builder, the round builder and the result
// rows are the modules the legacy Edge Function runs (multiplayer-room).
import { describe, expect, it } from 'vitest'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import type { MultiplayerLiveState, MultiplayerPlayer, MultiplayerRoom } from '../src/multiplayer'
import { nextMultiplayerRoundAvailable } from '../src/multiplayerLive'
import { leagueEngineVersionAtStart } from '../supabase/functions/_shared/competitionLaunch'
import { buildAuthoritativeMultiplayerAutoDrafts, buildAuthoritativeMultiplayerLiveRound } from '../supabase/functions/_shared/engineBundle.mjs'
import {
  buildAutoDraftsWithStarsFallback,
  cleanAutoDrafts,
  multiplayerReplayPoolGroup,
  readReplayPoolFile,
} from '../supabase/functions/_shared/multiplayerAutoDrafts'
import {
  QUICK_PLAY_ROTATION,
  QUICK_PLAY_SLOT_MS,
  QUICK_PLAY_V1_COMPETITIONS,
  quickPlayRoomCompetition,
  quickPlaySettings,
  quickPlaySlot,
  type QuickPlayCompetition,
} from '../supabase/functions/_shared/multiplayerQuickPlay'
import { buildMultiplayerResultRows, finalRankByPlayer } from '../supabase/functions/_shared/multiplayerResultRows'
import { MULTIPLAYER_ROOM_SIZES, multiplayerCompetitionConfig } from '../supabase/functions/_shared/multiplayerRoomCreate'
import { isQueueRoom } from '../supabase/functions/_shared/multiplayerRoomSession'
import { roomPoolFile } from './mpRoomPools'
import { SEASON_7_DAY } from './season7'

type Row = Record<string, unknown>

const ROOM_ID = '77777777-7777-4777-8777-777777777777'
const seatId = (slot: number) => `00000000-0000-4000-8000-${String(slot).padStart(12, '0')}`
const accountId = (slot: number) => `22222222-2222-4222-8222-${String(slot).padStart(12, '0')}`

// The three accounts that entered the queue: a free one opened the lobby, a member and a Patrono
// took the next seats. Nothing in the room depends on the tier; is_member is what a seat stores.
const HUMANS = [
  { slot: 1, name: 'Grátis', isMember: false },
  { slot: 2, name: 'Membro', isMember: true },
  { slot: 3, name: 'Patrono', isMember: true },
]

/** A moment of season 7 in the slot of the rotation that plays `competition`. */
function momentOf(competition: QuickPlayCompetition): number {
  const first = Math.ceil(Date.parse(SEASON_7_DAY) / QUICK_PLAY_SLOT_MS) * QUICK_PLAY_SLOT_MS
  for (let slot = 0; slot < QUICK_PLAY_ROTATION.length; slot++) {
    const at = first + slot * QUICK_PLAY_SLOT_MS + 60_000
    if (quickPlaySlot(at).competition === competition) return at
  }
  throw new Error(`no slot plays ${competition}`)
}

/** The row createRoom inserts for the lobby the queue opens at `at`, once its draft started. */
function queueRoom(at: number, seed: number): Row {
  const slot = quickPlaySlot(at, ENGINE_VERSION)
  const config = multiplayerCompetitionConfig(slot.competition)
  const opened = new Date(at).toISOString()
  return {
    id: ROOM_ID,
    code: 'QUEUE7',
    visibility: 'public',
    competition: slot.competition,
    ...config,
    capacity: slot.capacity,
    status: 'drafting',
    seed,
    engine_version: leagueEngineVersionAtStart(config.league, ENGINE_VERSION),
    host_player_id: seatId(1),
    current_round: 0,
    live_state: null,
    created_at: opened,
    updated_at: opened,
    started_at: new Date(at + 5 * 60_000).toISOString(),
    settings: { quickPlay: quickPlaySettings(slot), roundSpeed: 'fast' },
  }
}

function humanRows(): Row[] {
  return HUMANS.map(({ slot, name, isMember }) => ({
    id: seatId(slot),
    room_id: ROOM_ID,
    slot_number: slot,
    display_name: name,
    formation_id: '4-3-3',
    draft_status: 'joined',
    is_cpu: false,
    is_member: isMember,
    picks_count: 0,
    average: null,
    xi: null,
    auth_user_id: accountId(slot),
  }))
}

async function playQueueRoom(competition: QuickPlayCompetition, seed: number) {
  const room = queueRoom(momentOf(competition), seed)
  const kind = { competition, ...multiplayerCompetitionConfig(competition), capacity: Number(room.capacity) }
  const { body } = await roomPoolFile(kind, Number(room.engine_version))
  const pool = (await readReplayPoolFile(body, multiplayerReplayPoolGroup(competition)!, Number(room.engine_version)))!
  expect(pool, competition).toBeTruthy()

  // The draft: nobody confirmed in time, so the server drafts every seat (finalizeExpiredDraft).
  const drafts = cleanAutoDrafts(buildAutoDraftsWithStarsFallback({ buildAuthoritativeMultiplayerAutoDrafts }, room, humanRows(), pool, () => {
    throw new Error('a queue room has no stars mode')
  }))
  const seats = Array.from({ length: Number(room.capacity) }, (_, index) => index + 1)
  const players: Row[] = seats.map((slot) => {
    const human = HUMANS.find((entry) => entry.slot === slot)
    const draft = drafts.get(slot)
    expect(draft, `${competition} slot ${slot}`).toBeTruthy()
    return {
      id: seatId(slot),
      room_id: ROOM_ID,
      user_key: null,
      slot_number: slot,
      display_name: human?.name ?? String(draft!.displayName ?? `CPU ${slot}`),
      draft_status: 'confirmed',
      picks_count: 11,
      average: draft!.average,
      xi: draft!.xi,
      is_cpu: !human,
      is_member: human?.isMember ?? false,
      auth_user_id: human ? accountId(slot) : null,
      confirmed_at: room.started_at,
      joined_at: room.created_at,
      last_seen_at: room.started_at,
    }
  })

  // Every round, as startLiveRound plays it: one call per round, the state carried along, until
  // the room has no next round (the last round of a league, the final of a cup).
  let state: MultiplayerLiveState | null = null
  let round = 0
  const at = (): MultiplayerRoom => ({ ...room, status: 'live', current_round: round, live_state: state }) as unknown as MultiplayerRoom
  for (; round < 200 && nextMultiplayerRoundAvailable(at(), players as unknown as MultiplayerPlayer[]); round++) {
    state = buildAuthoritativeMultiplayerLiveRound(at() as unknown as Row, players, 'fast') as MultiplayerLiveState | null
    expect(state, `${competition} round ${round + 1}`).toBeTruthy()
  }
  const finished: Row = { ...room, status: 'finished', current_round: round, live_state: state }
  return { room, finished, players, drafts, state: state!, rounds: round }
}

// One of each kind the queue did not play: a member cup with a format of its own, a cup of engine
// v8 under the create lock, a league of engine v8 under the create lock.
// The multiplayer_results rows of the finished room: one per human, of the competition of the
// room, ranked without a tie.
function expectHumanResults(competition: QuickPlayCompetition, seats: number, finished: Row, players: Row[], state: MultiplayerLiveState, room: Row): void {
  const results = buildMultiplayerResultRows({
    room: finished, players, liveState: state as unknown as Row,
    dailyAttemptByUser: new Map(), fallbackEngineVersion: ENGINE_VERSION, now: '2026-12-05T18:00:00.000Z',
  })!
  expect(results).toBeTruthy()
  expect(results.competition).toBe(competition)
  expect(results.rows).toHaveLength(HUMANS.length)
  for (const [index, row] of results.rows.entries()) {
    expect(row).toMatchObject({
      room_id: ROOM_ID, room_code: 'QUEUE7', competition, user_id: accountId(HUMANS[index].slot), display_name: HUMANS[index].name,
      is_member: HUMANS[index].isMember, engine_version: ENGINE_VERSION, server_verified: true, human_count: HUMANS.length,
      season_started_at: room.started_at, stars: false, encyclopedia: false,
    })
    expect(row).not.toHaveProperty('daily_challenge_key')
    expect(row).not.toHaveProperty('weekend_event_id')
    expect(Number.isInteger(row.final_rank)).toBe(true)
    expect(row.final_rank as number).toBeGreaterThanOrEqual(1)
    expect(row.final_rank as number).toBeLessThanOrEqual(seats)
  }
  expect(new Set(results.rows.map((row) => row.final_rank)).size).toBe(HUMANS.length)
}

// `firstPhase`: the rounds every seat plays (the league phase, the groups, the whole league). A cup
// goes on with its knockout until the final, or until its last human is out: the server then
// decides the rest of the bracket at once, and the room ends with its champion all the same.
const ROOMS: { competition: QuickPlayCompetition; seats: number; seed: number; firstPhase: number; cup: boolean }[] = [
  { competition: 'champions', seats: 36, seed: 20261205, firstPhase: 8, cup: true },
  { competition: 'sudamericana', seats: 32, seed: 20261206, firstPhase: 6, cup: true },
  // 18 clubs, home and away.
  { competition: 'bundesliga', seats: 18, seed: 20261207, firstPhase: 34, cup: false },
]

describe('a "Jogar agora" room of a competition the queue did not play before', () => {
  it.each(ROOMS)('$competition: drafts every seat, plays to the champion and writes the results of the humans', async ({ competition, seats, seed, firstPhase, cup }) => {
    expect(QUICK_PLAY_V1_COMPETITIONS).not.toContain(competition)
    const { room, finished, players, drafts, state, rounds } = await playQueueRoom(competition, seed)

    // The lobby the queue opened: a queue room of this competition, at its one size.
    expect(room).toMatchObject({ competition, capacity: seats, visibility: 'public', engine_version: ENGINE_VERSION })
    expect(isQueueRoom(room)).toBe(true)
    expect(quickPlayRoomCompetition(room)).toBe(competition)

    // The draft: 11 players in every seat, humans and CPU alike.
    expect(drafts.size).toBe(seats)
    for (const player of players) {
      expect(player.xi, `slot ${player.slot_number}`).toHaveLength(11)
      expect(typeof player.average, `slot ${player.slot_number}`).toBe('number')
    }

    // The end: the whole first phase, then the knockout of a cup; one champion among the seats, and
    // no round after it.
    expect(nextMultiplayerRoundAvailable(finished as unknown as MultiplayerRoom, players as unknown as MultiplayerPlayer[])).toBe(false)
    const ranks = finalRankByPlayer(finished, players, state as unknown as Row)
    if (cup) {
      expect(rounds).toBeGreaterThan(firstPhase)
      expect(state.tournamentComplete).toBe(true)
      expect(state.phase).toBe('finished')
      expect(players.map((player) => player.id)).toContain(state.championPlayerId)
    } else {
      expect(rounds).toBe(firstPhase)
      expect(state.table).toHaveLength(seats)
      expect(state.table!.every((row) => row.played === firstPhase)).toBe(true)
      expect(players.filter((player) => ranks.get(String(player.id)) === 1)).toHaveLength(1)
    }
    // The room played what it opened with, to the end.
    expect(quickPlayRoomCompetition(finished)).toBe(competition)

    expectHumanResults(competition, seats, finished, players, state, room)

    // The same room again gives the same game: nothing in it reads the clock or the entrant.
    const again = await playQueueRoom(competition, seed)
    expect(again.rounds).toBe(rounds)
    expect(JSON.stringify({ ...again.state, createdAt: null })).toBe(JSON.stringify({ ...state, createdAt: null }))
    expect(again.players.map((player) => player.xi)).toEqual(players.map((player) => player.xi))
  })

  // The other competitions the queue plays since version 2, each from its lobby to its results.
  const OTHERS = [...new Set(QUICK_PLAY_ROTATION)].filter((competition) => !QUICK_PLAY_V1_COMPETITIONS.includes(competition) && !ROOMS.some((room) => room.competition === competition))

  it('covers, with the three rooms above, every competition new to the queue', () => {
    expect([...OTHERS].sort()).toEqual(['argentina', 'brasileirao2026', 'clubworldcup', 'copaamerica', 'euro', 'libertadores', 'ligamx', 'ligue1', 'mls', 'seriea'])
  })

  it.each(OTHERS)('%s: drafts every seat, plays until no round is left and writes the results of the humans', async (competition) => {
    const { room, finished, players, drafts, state, rounds } = await playQueueRoom(competition, 20261208)
    const seats = MULTIPLAYER_ROOM_SIZES[competition][0]
    expect(room).toMatchObject({ competition, capacity: seats, visibility: 'public', engine_version: ENGINE_VERSION })
    expect(isQueueRoom(room)).toBe(true)
    expect(drafts.size).toBe(seats)
    for (const player of players) expect(player.xi, `slot ${player.slot_number}`).toHaveLength(11)
    expect(rounds).toBeGreaterThan(0)
    expect(nextMultiplayerRoundAvailable(finished as unknown as MultiplayerRoom, players as unknown as MultiplayerPlayer[])).toBe(false)
    expect(quickPlayRoomCompetition(finished)).toBe(competition)
    expectHumanResults(competition, seats, finished, players, state, room)
  })
})
