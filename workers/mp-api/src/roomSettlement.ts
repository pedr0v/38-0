// The effect sink of the Durable Object rooms, part 2 (issue #1, "Result write-back and
// idempotency"): what mp-api does with the two effects that carry the game itself.
//
//   - room_results: the room finished its last round. mp-api builds the result rows as the legacy
//     runtime does (buildMultiplayerResultRows) and settles the room with the writer of Phase 1
//     (mpSettlement/writer.ts, settleRoom): transaction 1 writes the settlement row and the results,
//     transaction 2 the standings. The answer carries the season points the room gave each seat.
//   - round_played: a round's broadcast ended. mp-api inserts its head-to-head rows.
//
// Once, however many times the effect arrives:
//   - the settlement row is one per room (its primary key) and is written in the transaction of
//     the results, which are unique per room and account. A second delivery finds the row, writes
//     no result, queues no e-mail and applies the standings again, which the standings guard makes
//     a no-op; its answer carries the same points, read from the stored results;
//   - the payload is the same on every delivery: nothing in it comes from mp-api's clock or from a
//     table (the results are stamped with the room's own finish time). So a delivery that finds a
//     settlement row with another hash is not a retry gone wrong: the row is left as it is, counted
//     and logged (`hash-mismatch`), and the room still gets its points;
//   - a head-to-head row is unique per room, round and fixture.
// Medals and prizes are not written here: the season closures award them from the standings.
//
// Never refused (AGENTS.md, fail-open doctrine): everything this part cannot settle is answered
// `retry`, and the row stays in the room's outbox, which never drops a `room_results`:
//   - the transaction of the results failed (`db-error`);
//   - the results are written and the standings failed (`standings-pending`): the next delivery
//     applies them, and so does the settlement sweeper;
//   - a room of a kind this part does not settle, the Weekend (`room-kind-unsupported`): its
//     multiplier and its standings are not in mp-api's reach until Phase 4;
//   - an engine version this build does not know (`engine-version-unknown`): mp-api is behind the
//     room's build, or the room outlived two versions. The legacy runtime writes no result then.
//
// The times are the room's: results.created_at is its finish, results.season_started_at its start
// (the draft), head-to-head played_at the kickoff of the round. Rankings, prizes and audits read
// those, never the times of the directory (migration 0247, column comments).
//
// Deno-clean (tests/deno/mpRoomSettlementDb.ts runs it against the db:verify database): relative
// imports only, no Worker, Node or npm import.
import { ENGINE_VERSION, SUPPORTED_ENGINE_VERSIONS } from '../../../src/engine/engineVersion.ts'
import type { RoomEffect, RoomResultPlayer } from '../../../supabase/functions/_shared/mpCore/room.ts'
import { roomUserKey } from '../../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { settlementPayload, type SettlementPayload } from '../../../supabase/functions/_shared/mpSettlement/compute.ts'
import { settleRoom, type SqlClient, type WriterLog } from '../../../supabase/functions/_shared/mpSettlement/writer.ts'
import { multiplayerHeadToHeadRows, type MultiplayerHeadToHeadLiveState } from '../../../supabase/functions/_shared/multiplayerHeadToHead.ts'
import {
  buildMultiplayerResultRows,
  cleanName,
  validCompetition,
  validVisibility,
  type Competition,
  type Visibility,
} from '../../../supabase/functions/_shared/multiplayerResultRows.ts'
import type { Row } from '../../../supabase/functions/_shared/rowValues.ts'
import { ROOM_SEATS_MAX, intIn, isObject, own, roomCode, uuid } from './effectValues.ts'

type ResultsEffectIn = Extract<RoomEffect, { kind: 'room_results' }>
type RoundEffectIn = Extract<RoomEffect, { kind: 'round_played' }>

/** A `room_results` effect, checked field by field. */
export interface ResultsEffect extends Omit<ResultsEffectIn, 'id' | 'competition'> {
  competition: Competition
}

/** A `round_played` effect, checked field by field. */
export interface RoundEffect extends Omit<RoundEffectIn, 'id' | 'competition'> {
  competition: Competition
}

export type GameEffect = ResultsEffect | RoundEffect
export type GameEffectError = 'bad-envelope' | 'room-kind-unsupported' | 'engine-version-unknown'
export type ParsedGameEffect = { ok: true; effect: GameEffect } | { ok: false; error: GameEffectError }

// A name of the reducer (a league, a mode) is a short identifier.
const NAME = /^[A-Za-z0-9_-]{1,64}$/
// A seat's name as the room holds it; cleanName cuts it to what a result stores.
const DISPLAY_NAME_MAX = 200

function players(value: unknown): RoomResultPlayer[] | null {
  if (!Array.isArray(value) || value.length > ROOM_SEATS_MAX) return null
  const out: RoomResultPlayer[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    const seatId = uuid(own(raw, 'seatId'))
    const userId = uuid(own(raw, 'userId'))
    const displayName = own(raw, 'displayName')
    const isMember = own(raw, 'isMember')
    const average = own(raw, 'average')
    const slot = intIn(own(raw, 'slot'), 1, ROOM_SEATS_MAX)
    if (seatId == null || userId == null || slot == null || typeof isMember !== 'boolean') return null
    if (typeof displayName !== 'string' || displayName.length > DISPLAY_NAME_MAX) return null
    if (average !== null && (typeof average !== 'number' || !Number.isFinite(average))) return null
    // One seat per account and one account per seat: a result is unique per room and account.
    if (seen.has(seatId) || seen.has(userId)) return null
    seen.add(seatId)
    seen.add(userId)
    out.push({ seatId, userId, displayName, isMember, average, slot })
  }
  return out
}

/**
 * The `effect` of a room_results or round_played envelope whose header roomEffects.ts already
 * checked (id, kind, sequence, and that `roomId` is the room of the id). Extra keys are ignored.
 */
export function parseGameEffect(kind: 'room_results' | 'round_played', roomId: string, effect: unknown): ParsedGameEffect {
  const bad = { ok: false as const, error: 'bad-envelope' as const }
  const rawCompetition = own(effect, 'competition')
  const competition = validCompetition(rawCompetition)
  const engineVersion = intIn(own(effect, 'engineVersion'), 1, Number.MAX_SAFE_INTEGER)
  const seats = players(own(effect, 'players'))
  const liveState = own(effect, 'liveState')
  if (typeof rawCompetition !== 'string' || engineVersion == null || seats == null || !isObject(liveState)) return bad
  // The reducer stamps the room's version on every round it builds.
  if (own(liveState, 'engineVersion') !== engineVersion) return bad
  // A competition this build does not know (mp-api is behind the room's build), or the Weekend:
  // its results carry the edition's multiplier and move its standings, which is Phase 4.
  if (competition == null || competition === 'weekend') return { ok: false, error: 'room-kind-unsupported' }
  if (!SUPPORTED_ENGINE_VERSIONS.includes(engineVersion)) return { ok: false, error: 'engine-version-unknown' }

  if (kind === 'round_played') {
    const round = intIn(own(effect, 'round'), 1, 1000)
    if (round == null || own(liveState, 'roundNumber') !== round) return bad
    return { ok: true, effect: { kind, roomId, competition, engineVersion, round, players: seats, liveState } }
  }

  const code = roomCode(own(effect, 'roomCode'))
  const league = own(effect, 'league')
  const mode = own(effect, 'mode')
  const visibility: Visibility | null = validVisibility(own(effect, 'visibility'))
  const createdAt = intIn(own(effect, 'createdAt'), 1, Number.MAX_SAFE_INTEGER)
  const rawStartedAt = own(effect, 'startedAt')
  const startedAt = rawStartedAt === null ? null : intIn(rawStartedAt, 1, Number.MAX_SAFE_INTEGER)
  const finishedAt = intIn(own(effect, 'finishedAt'), 1, Number.MAX_SAFE_INTEGER)
  const settings = own(effect, 'settings')
  const stars = own(settings, 'stars')
  const encyclopedia = own(settings, 'encyclopedia')
  if (code == null || visibility == null || createdAt == null || finishedAt == null) return bad
  if (typeof league !== 'string' || !NAME.test(league) || typeof mode !== 'string' || !NAME.test(mode)) return bad
  if (rawStartedAt !== null && startedAt == null) return bad
  if (typeof stars !== 'boolean' || typeof encyclopedia !== 'boolean') return bad
  // Only a completed tournament has results (persistMultiplayerResults, index.ts:1989).
  if (own(liveState, 'tournamentComplete') !== true) return bad
  return {
    ok: true,
    effect: { kind, roomId, roomCode: code, competition, league, mode, visibility, engineVersion, createdAt, startedAt, finishedAt, settings: { stars, encyclopedia }, players: seats, liveState },
  }
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

// The seats of the effect as the rows the legacy code reads (multiplayer_players): every one is a
// confirmed human with an account (room.ts, resultPlayers).
function playerRows(effect: GameEffect): Row[] {
  return effect.players.map((player) => ({
    id: player.seatId,
    auth_user_id: player.userId,
    slot_number: player.slot,
    display_name: player.displayName,
    draft_status: 'confirmed',
    is_cpu: false,
    is_member: player.isMember,
    average: player.average,
  }))
}

export type SettlementOutcome = 'settled' | 'replayed' | 'hash-mismatch'

export type ResultsApplied =
  | { ok: true; outcome: SettlementOutcome; results: number; rankingPointsByPlayerId: Record<string, number> }
  // The results are written (or were): only the standings are missing.
  | { ok: false; error: 'standings-pending'; outcome: SettlementOutcome; results: number }

/**
 * The settlement payload of a checked room_results effect: the result rows of the room, built as
 * the legacy runtime builds them. The same for every delivery of the effect: nothing in it is read
 * from a clock or a table.
 */
export function roomResultsPayload(effect: ResultsEffect): SettlementPayload {
  const finishedAt = iso(effect.finishedAt)
  const built = buildMultiplayerResultRows({
    room: {
      id: effect.roomId,
      code: effect.roomCode,
      competition: effect.competition,
      visibility: effect.visibility,
      league: effect.league,
      engine_version: effect.engineVersion,
      started_at: effect.startedAt == null ? null : iso(effect.startedAt),
      created_at: iso(effect.createdAt),
      settings: effect.settings,
    },
    players: playerRows(effect),
    liveState: effect.liveState,
    // A custom room is no Arena room: no daily attempt to read.
    dailyAttemptByUser: new Map(),
    fallbackEngineVersion: ENGINE_VERSION,
    now: finishedAt,
  })
  // The competition, the visibility and the code were checked: the builder refuses nothing else.
  if (!built) throw new Error('mp-room-results-not-built')
  return settlementPayload({
    roomId: built.roomId,
    roomCode: built.roomCode,
    competition: built.competition,
    weekendPointsMultiplier: null,
    finishedAt,
    rows: built.rows,
  })
}

/**
 * Settles the room of a checked room_results effect. Throws when the transaction of the results
 * fails: nothing of the room is written then. `log` gets the writer's own events (a hash mismatch,
 * a standings failure) by name.
 */
export async function applyRoomResults(sql: SqlClient, effect: ResultsEffect, log: (event: string) => void = () => {}): Promise<ResultsApplied> {
  const payload = roomResultsPayload(effect)
  // The writer's details hold account and result ids and database messages: only the event's name
  // goes on (the settlement row keeps the message in last_error).
  const writerLog: WriterLog = (event) => log(event)
  const settled = await settleRoom(sql, payload, writerLog, null, { access: 'functions' })
  const outcome: SettlementOutcome = settled.write.status === 'written' ? 'settled' : settled.write.status
  if (!settled.pointsByUser) return { ok: false, error: 'standings-pending', outcome, results: settled.write.resultCount }
  // rankingPointsByPlayer, index.ts:1965-1977: the points of every seat with a result row, and no
  // key for a seat without one (an account deleted before the settlement). The rows are the stored
  // ones, so a replay answers the same map as the delivery that wrote them.
  const stored = new Set((await sql.unsafe(ROOM_RESULT_ACCOUNTS_SQL, [effect.roomId])).map((row) => String(row.user_id)))
  const rankingPointsByPlayerId: Record<string, number> = {}
  for (const player of effect.players) {
    if (stored.has(player.userId)) rankingPointsByPlayerId[player.seatId] = settled.pointsByUser.get(player.userId) ?? 0
  }
  return { ok: true, outcome, results: settled.write.resultCount, rankingPointsByPlayerId }
}

/** The accounts with a stored result in the room. */
export const ROOM_RESULT_ACCOUNTS_SQL = `
  select r.user_id::text as user_id from public.multiplayer_results r where r.room_id = $1::text::uuid`

// The head-to-head rows of one round: only between two accounts that still exist (a foreign key
// to a deleted one would refuse the whole insert on every retry), and only the fixtures the table
// does not hold yet. persistMultiplayerHeadToHead, index.ts:2156-2186.
export const HEAD_TO_HEAD_SQL = `
  with fixtures as (
    select * from jsonb_to_recordset($1::text::jsonb) as v(
      fixture_id text, user_a_id uuid, user_b_id uuid, user_a_key text, user_b_key text,
      user_a_display_name text, user_b_display_name text, user_a_is_member boolean, user_b_is_member boolean,
      user_a_goals integer, user_b_goals integer, winner_user_id uuid, played_at timestamptz
    )
  ), accounts as (
    select a.id from public.mp_room_existing_accounts(
      array(select f.user_a_id from fixtures f union select f.user_b_id from fixtures f)
    ) as a (id)
  ), written as (
    insert into public.multiplayer_head_to_head_matches (
      room_id, fixture_id, competition, round_number, user_a_id, user_b_id, user_a_key, user_b_key,
      user_a_display_name, user_b_display_name, user_a_is_member, user_b_is_member,
      user_a_goals, user_b_goals, winner_user_id, played_at
    )
    select $2::text::uuid, f.fixture_id, $3::text, $4::text::integer, f.user_a_id, f.user_b_id, f.user_a_key, f.user_b_key,
      f.user_a_display_name, f.user_b_display_name, f.user_a_is_member, f.user_b_is_member,
      f.user_a_goals, f.user_b_goals, f.winner_user_id, f.played_at
    from fixtures f
    where f.user_a_id in (select id from accounts) and f.user_b_id in (select id from accounts)
    order by f.fixture_id
    on conflict (room_id, round_number, fixture_id) do nothing
    returning 1
  )
  select (select count(*) from written)::int as written`

/** Inserts the head-to-head rows of a checked round_played effect. Returns [rows built, rows written]. */
export async function applyRoundPlayed(sql: Pick<SqlClient, 'unsafe'>, effect: RoundEffect): Promise<{ fixtures: number; written: number }> {
  const humans = await Promise.all(effect.players.map(async (player) => ({
    id: player.seatId,
    authUserId: player.userId,
    userKey: await roomUserKey(player.userId),
    displayName: cleanName(player.displayName),
    isMember: player.isMember,
  })))
  // Only with two humans or more (index.ts:2171); the reducer sends none otherwise.
  const rows = humans.length < 2 ? [] : multiplayerHeadToHeadRows(effect.roomId, effect.competition, humans, effect.liveState as MultiplayerHeadToHeadLiveState)
  if (rows.length === 0) return { fixtures: 0, written: 0 }
  const fixtures = rows.map((row) => ({
    fixture_id: row.fixture_id,
    user_a_id: row.user_a_id,
    user_b_id: row.user_b_id,
    user_a_key: row.user_a_key,
    user_b_key: row.user_b_key,
    user_a_display_name: row.user_a_display_name,
    user_b_display_name: row.user_b_display_name,
    user_a_is_member: row.user_a_is_member,
    user_b_is_member: row.user_b_is_member,
    user_a_goals: row.user_a_goals,
    user_b_goals: row.user_b_goals,
    winner_user_id: row.winner_user_id,
    played_at: row.played_at,
  }))
  const answer = await sql.unsafe(HEAD_TO_HEAD_SQL, [JSON.stringify(fixtures), effect.roomId, effect.competition, String(effect.round)])
  return { fixtures: rows.length, written: Number(answer[0]?.written ?? 0) }
}
