// Applies the standings of rooms whose results are stored and whose standings were never applied
// (issue #1, Phase 1; the read switch, migration 0244). The case: a room written the legacy way
// (transaction 1 of the settlement writer failed and the room function wrote the results itself),
// or one that prune_multiplayer_rooms deleted before the sweeper settled it. Its results stay in
// multiplayer_results and the standings miss it. A Weekend edition with such a room waits for it
// before paying (settle_weekend_league, weekend_league_standings_gaps);
// supabase/rollout/weekend-settle-pending.sql lists the rooms (rooms_to_apply).
//
// The sweeper does the same on its own for the rooms of a Weekend edition still to be paid (third
// step of multiplayer-settlement, weekendGapRooms in mpSettlement/sweep.ts). This script is for
// what the sweeper does not take: the database before that sweeper is deployed (the gate of 0244
// runs before it), a sweeper that is stopped or failing, and rooms outside an edition to be paid.
//
// It runs transaction 2 of the writer for each room (applyRoomStandings): the standings of every
// player of the room, for every key the room touches (season, Arena, day, competition, Weekend),
// recomputed from the player's stored results, under the guard that never moves a row back. It
// needs no row in multiplayer_rooms, and running it twice writes nothing new. When the room has a
// settlement row, it also sets standings_applied_at, as the sweeper does. It pays nobody: the
// Weekend cron pays an edition once its standings are complete.
//
// Dry run first (reads only; the default), then --apply:
//   MP_SETTLEMENT_DB_URL=postgres://... deno run --allow-net --allow-env --allow-read --allow-import \
//     scripts/mp-refactor/standings-recover-rooms.ts --rooms <uuid>,<uuid> [--apply]
// MP_SETTLEMENT_DB_URL is the operator's copy of the Dashboard > Connect > Transaction pooler
// string. Output: one JSON line per room (room id, counts, settlement state, standings keys) and a
// summary; no user id, name or e-mail.
import { standingsKeyId } from '../../supabase/functions/_shared/mpSettlement/compute.ts'
import { connectSettlementSql, MP_SETTLEMENT_DB_URL } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { applyRoomStandings, roomStandingsKeys, type SqlClient } from '../../supabase/functions/_shared/mpSettlement/writer.ts'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export interface RecoveredRoom {
  roomId: string
  results: number
  /** none: no settlement row; pending: a settlement row without standings; applied: with them. */
  settlement: 'none' | 'pending' | 'applied'
  /** Standings keys the room touches (standingsKeyId). */
  keys: string[]
  applied: boolean
}

/** The room ids of --rooms: comma separated, lowercased, deduplicated. Throws on anything else. */
export function parseRoomIds(value: string | null): string[] {
  if (!value) throw new Error('Pass the rooms with --rooms <uuid>,<uuid> (rooms_to_apply of supabase/rollout/weekend-settle-pending.sql).')
  const ids = [...new Set(value.split(',').map((id) => id.trim().toLowerCase()).filter((id) => id !== ''))]
  const invalid = ids.filter((id) => !UUID.test(id))
  if (invalid.length > 0) throw new Error(`Not a room id: ${invalid.join(', ')}`)
  if (ids.length === 0) throw new Error('No room id in --rooms.')
  return ids
}

export async function recoverRooms(
  sql: SqlClient,
  roomIds: string[],
  options: { apply?: boolean; log?: (line: string) => void } = {},
): Promise<RecoveredRoom[]> {
  const log = options.log ?? ((line: string) => console.log(line))
  const out: RecoveredRoom[] = []
  for (const roomId of roomIds) {
    const [state] = await sql.unsafe(`
      select (select count(*)::integer from public.multiplayer_results where room_id = $1::uuid) as results,
        (select case when standings_applied_at is null then 'pending' else 'applied' end
          from public.multiplayer_room_settlements where room_id = $1::uuid) as settlement`, [roomId])
    const { keys } = await roomStandingsKeys(sql, roomId)
    const room: RecoveredRoom = {
      roomId,
      results: Number(state.results),
      settlement: state.settlement === 'pending' || state.settlement === 'applied' ? state.settlement : 'none',
      keys: keys.map(standingsKeyId),
      applied: false,
    }
    if (options.apply && room.results > 0) {
      await applyRoomStandings(sql, roomId, { log: (event, detail) => log(JSON.stringify({ event, room_id: roomId, keys: detail.key ?? null })) })
      room.applied = true
    }
    log(JSON.stringify(room))
    out.push(room)
  }
  return out
}

function option(args: string[], name: string): string | null {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : null
}

if (import.meta.main) {
  const args = Deno.args
  // Same variable as the Edge Functions' secret (postgres.ts). Never printed: it carries the password.
  const url = Deno.env.get(MP_SETTLEMENT_DB_URL)?.trim()
  if (!url) {
    console.error(`Set ${MP_SETTLEMENT_DB_URL} (the pooler connection string).`)
    Deno.exit(64)
  }
  let roomIds: string[]
  try {
    roomIds = parseRoomIds(option(args, '--rooms'))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    Deno.exit(64)
  }
  const apply = args.includes('--apply')
  const sql = connectSettlementSql(url, 1)
  try {
    const rooms = await recoverRooms(sql, roomIds, { apply })
    console.log(JSON.stringify({
      mode: apply ? 'apply' : 'dry-run',
      rooms: rooms.length,
      withoutResults: rooms.filter((room) => room.results === 0).length,
      applied: rooms.filter((room) => room.applied).length,
    }))
  } finally {
    await (sql as unknown as { end(): Promise<void> }).end()
  }
}
