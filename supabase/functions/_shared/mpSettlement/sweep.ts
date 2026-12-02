// Settlement sweeper logic, shared by the multiplayer-settlement Edge Function and the tests.
import { ENGINE_VERSION } from '../../../../src/engine/engineVersion.ts'
import { buildMultiplayerResultRows, multiplayerResultEngineAccepted } from '../multiplayerResultRows.ts'
import { record, text, type Row } from '../rowValues.ts'
import { settlementPayload } from './compute.ts'
import {
  applyRoomStandings,
  pendingStandingsRooms,
  settleRoom,
  type SettlementWriteMode,
  type SqlClient,
  type WriterLog,
} from './writer.ts'

const defaultLog: WriterLog = (event, detail) => console.error(event, JSON.stringify(detail))

/** Finished rooms with a completed tournament and no settlement row, oldest first. */
export async function unsettledRooms(sql: SqlClient, limit: number): Promise<Row[]> {
  return await sql.unsafe(`
    select room.id::text as id, room.code, room.competition, room.visibility, room.engine_version,
      room.started_at::text as started_at, room.created_at::text as created_at,
      room.updated_at::text as updated_at, room.settings, room.live_state,
      room.weekend_points_multiplier::text as weekend_points_multiplier
    from public.multiplayer_rooms room
    where room.status = 'finished'
      and room.live_state->>'tournamentComplete' = 'true'
      and room.updated_at < now() - interval '2 minutes'
      and room.updated_at > now() - interval '24 hours'
      and not exists (select 1 from public.multiplayer_room_settlements s where s.room_id = room.id)
    order by room.updated_at
    limit $1::integer`, [String(limit)])
}

export async function settleUnsettledRoom(
  sql: SqlClient,
  room: Row,
  log: WriterLog = defaultLog,
  writeMode: SettlementWriteMode | null = null,
): Promise<'settled' | 'skipped'> {
  const liveState = record(room.live_state)
  if (!multiplayerResultEngineAccepted(room, liveState, ENGINE_VERSION)) return 'skipped'
  const roomId = String(room.id)
  const players = await sql.unsafe(`
    select id::text as id, auth_user_id::text as auth_user_id, slot_number, display_name, draft_status,
      is_cpu, is_member, average
    from public.multiplayer_players where room_id = $1::uuid order by slot_number`, [roomId])
  const attempts = await sql.unsafe(`
    select user_id::text as user_id, attempt_number::integer as attempt_number
    from public.multiplayer_daily_attempts
    where room_id = $1::uuid and challenge_key = $2`, [roomId, text(record(record(room.settings).dailyChallenge).key) ?? ''])
  const dailyAttemptByUser = new Map<string, number>()
  for (const attempt of attempts) dailyAttemptByUser.set(String(attempt.user_id), Number(attempt.attempt_number))
  const built = buildMultiplayerResultRows({
    room,
    players,
    liveState,
    dailyAttemptByUser,
    fallbackEngineVersion: ENGINE_VERSION,
    now: String(room.updated_at),
  })
  if (!built) return 'skipped'
  const payload = settlementPayload({
    roomId: built.roomId,
    roomCode: built.roomCode,
    competition: built.competition,
    weekendPointsMultiplier: room.weekend_points_multiplier,
    finishedAt: String(room.updated_at),
    rows: built.rows,
  })
  await settleRoom(sql, payload, log, writeMode)
  return 'settled'
}

/**
 * A room's results must be this old before the Weekend step applies them: by then the request
 * path and the two steps above (2 minutes after the end of the room, every 2 minutes) had their turn.
 */
export const WEEKEND_GAP_ROOM_SECONDS = 300
/**
 * A gap this old that is still there after a sweep is reported (mp-settlement-weekend-gaps-left).
 * The same age as the gate of the read switch (0244), on the same instant: the newest result of
 * the player in the edition.
 */
export const WEEKEND_GAP_REPORT_SECONDS = 600

/** The Weekend editions the cron still has to pay: the ones settle_weekend_league may wait on. */
const EDITIONS_TO_PAY = `edition.enabled and edition.settled_at is null and edition.starts_at <= now()`

/**
 * Rooms that hold the prize of a Weekend edition and that neither step above reaches: results of
 * a player whose Weekend standings miss some result (weekend_league_standings_gaps, 0244), in a
 * room with no settlement row. That is a room written the legacy way (transaction 1 failed and
 * the room function wrote the results itself) that the sweeper could not settle either, or that
 * prune_multiplayer_rooms deleted first; it needs no row in multiplayer_rooms. Only editions still
 * to be paid at selection time are considered. A gap is per player, so a selected room may already
 * be counted; a successful writer call does not necessarily close a gap.
 *
 * Advance a durable cursor through (first result time, room id), wrapping to the oldest candidates.
 * Commit the cursor before calling the writer so a failure, a no-op or an interrupted sweep cannot
 * keep the batch stuck, and any room still eligible is retried on the next pass. The singleton lock
 * serializes batch selection only, not the writer; it is not an exclusive reservation of a room.
 */
export async function weekendGapRooms(sql: SqlClient, limit: number, olderThanSeconds = WEEKEND_GAP_ROOM_SECONDS): Promise<string[]> {
  return await sql.begin(async (tx) => {
    const [cursor] = await tx.unsafe(`
      select first_result_at::text as first_result_at, room_id::text as room_id
      from public.multiplayer_weekend_recovery_cursor where singleton for update`)
    if (!cursor) throw new Error('Missing Weekend recovery cursor row')
    // Bind timestamps as text in both statements: the timestamptz codec in postgres.js
    // round-trips through a JS Date, dropping the microseconds that order the cursor.
    const rows = await tx.unsafe(`
      select result.room_id::text as room_id, min(result.created_at)::text as first_result_at
      from public.weekend_league_events edition
      cross join lateral public.weekend_league_standings_gaps(edition.id) gap
      join public.multiplayer_results result
        on result.weekend_event_id = edition.id and result.user_id = gap.user_id
      where ${EDITIONS_TO_PAY}
        and result.competition = 'weekend'
        and result.server_verified is true
        and result.engine_version >= 2
        and result.human_count >= 4
        and not exists (select 1 from public.multiplayer_room_settlements s where s.room_id = result.room_id)
      group by result.room_id
      having max(result.created_at) < now() - make_interval(secs => $2::integer)
      order by coalesce((min(result.created_at), result.room_id) <= ($3::text::timestamptz, $4::uuid), false),
        min(result.created_at), result.room_id
      limit $1::integer`, [String(limit), String(olderThanSeconds), cursor.first_result_at, cursor.room_id])
    const last = rows.at(-1)
    if (last) {
      await tx.unsafe(`
        update public.multiplayer_weekend_recovery_cursor
        set first_result_at = $1::text::timestamptz, room_id = $2::uuid where singleton`, [last.first_result_at, last.room_id])
    }
    return rows.map((row) => String(row.room_id))
  })
}

export interface WeekendGapsLeft {
  editions: number
  players: number
  results: number
  /** Minutes since the oldest newest-result among those players; null when there is none. */
  oldestMinutes: number | null
  eventIds: string[]
}

/**
 * What the Weekend editions still to be paid are waiting for: players whose standings miss a
 * result, counted when their newest result of the edition is older than the given age. Counts,
 * an age and edition ids: no player.
 */
export async function weekendGapsLeft(sql: SqlClient, olderThanSeconds = WEEKEND_GAP_REPORT_SECONDS): Promise<WeekendGapsLeft> {
  const [row] = await sql.unsafe(`
    select count(distinct edition.id)::integer as editions, count(*)::integer as players,
      coalesce(sum(gap.results - gap.counted), 0)::integer as results,
      floor(extract(epoch from now() - min(gap.latest_result_at)) / 60)::integer as oldest_minutes,
      coalesce(array_agg(distinct edition.id), '{}') as event_ids
    from public.weekend_league_events edition
    cross join lateral public.weekend_league_standings_gaps(edition.id) gap
    where ${EDITIONS_TO_PAY}
      and gap.latest_result_at < now() - make_interval(secs => $1::integer)`, [String(olderThanSeconds)])
  return {
    editions: Number(row.editions),
    players: Number(row.players),
    results: Number(row.results),
    oldestMinutes: row.oldest_minutes == null ? null : Number(row.oldest_minutes),
    eventIds: (row.event_ids as string[]).map(String).sort(),
  }
}

export interface SweepCounts {
  standingsRetried: number
  standingsFailed: number
  roomsSettled: number
  roomsSkipped: number
  roomsFailed: number
  /** Rooms out of the reach of the two steps above whose standings the Weekend step applied. */
  weekendRoomsApplied: number
  weekendRoomsFailed: number
  /** Players a Weekend edition still waits for after this sweep; null when it could not be read. */
  weekendGapPlayers: number | null
  weekendGapOldestMinutes: number | null
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300)
}

/**
 * One sweep: transaction 2 retries, then rooms without a settlement row, then the rooms that hold
 * the prize of a Weekend edition and that neither reaches (weekendGapRooms). Each step takes up to
 * `limit` rooms.
 *
 * The Weekend step pays nobody: it applies standings with the writer's own transaction 2, and
 * settle_weekend_league (the Weekend cron, every minute) pays once the edition has no gap left.
 * A gap older than ten minutes that is still there afterwards is logged as
 * mp-settlement-weekend-gaps-left on every sweep. The step fails open: an error in it is logged and
 * leaves the two steps above as they ran. On a database without 0244 it does nothing.
 */
export async function sweepSettlements(
  sql: SqlClient,
  limit: number,
  log: WriterLog = defaultLog,
  writeMode: SettlementWriteMode | null = null,
): Promise<SweepCounts> {
  const counts: SweepCounts = {
    standingsRetried: 0, standingsFailed: 0, roomsSettled: 0, roomsSkipped: 0, roomsFailed: 0,
    weekendRoomsApplied: 0, weekendRoomsFailed: 0, weekendGapPlayers: null, weekendGapOldestMinutes: null,
  }
  for (const roomId of await pendingStandingsRooms(sql, limit)) {
    try {
      await applyRoomStandings(sql, roomId, { log })
      counts.standingsRetried++
    } catch (error) {
      counts.standingsFailed++
      log('mp-settlement-sweep-standings-failed', { room_id: roomId, error: errorText(error) })
    }
  }
  for (const room of await unsettledRooms(sql, limit)) {
    try {
      if (await settleUnsettledRoom(sql, room, log, writeMode) === 'settled') counts.roomsSettled++
      else counts.roomsSkipped++
    } catch (error) {
      counts.roomsFailed++
      log('mp-settlement-sweep-room-failed', { room_id: String(room.id), error: errorText(error) })
    }
  }
  try {
    // Before 0244 the gaps do not exist, and no Weekend edition waits for its standings.
    const [ready] = await sql.unsafe(`select to_regprocedure('public.weekend_league_standings_gaps(text)') is not null as ready`)
    if (ready?.ready !== true) return counts
    for (const roomId of await weekendGapRooms(sql, limit)) {
      try {
        await applyRoomStandings(sql, roomId, { log })
        counts.weekendRoomsApplied++
      } catch (error) {
        counts.weekendRoomsFailed++
        log('mp-settlement-sweep-weekend-room-failed', { room_id: roomId, error: errorText(error) })
      }
    }
    const left = await weekendGapsLeft(sql)
    counts.weekendGapPlayers = left.players
    counts.weekendGapOldestMinutes = left.oldestMinutes
    if (left.players > 0) {
      log('mp-settlement-weekend-gaps-left', {
        editions: left.editions, players: left.players, results: left.results,
        oldest_minutes: left.oldestMinutes, event_ids: left.eventIds,
      })
    }
  } catch (error) {
    log('mp-settlement-sweep-weekend-gaps-failed', { error: errorText(error) })
  }
  return counts
}
