// The read API of mp-api (workers/mp-api/src/seasonRanking.ts) against the db:verify database, as
// the role it deploys with (mp_api_reader, migration 0243). Issue #1, Phase 2 (2/5).
//
// Run by scripts/verify-migrations.mjs right after the migrations:
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpReadApiDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step runs in one transaction that is rolled back, so nothing it writes stays. The reads run
// after `set local role mp_api_reader` and an empty search_path, the session the role gets at login.
// The seasons are far in the future (2031), so no real season row, closure or cron job meets them.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { compareSeasonRows, rankRows } from '../../supabase/functions/_shared/mpScoring/index.ts'
import type { SeasonStanding } from '../../supabase/functions/_shared/mpScoring/index.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { boardSeason, readSeasonPage, readSeasonRowOf, SEASON_PAGE_SIZE } from '../../workers/mp-api/src/seasonRanking.ts'
import type { SeasonInfo, SeasonRankingRow } from '../../workers/mp-api/src/seasonRanking.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
// A date in season 7 + 66 (2031); its previous season is the one before.
const NOW = Date.parse('2031-03-10T15:00:00Z')
const CURRENT = boardSeason('current', NOW) as SeasonInfo
const PREVIOUS = boardSeason('previous', NOW) as SeasonInfo
// A closure keeps the end it was closed with, which may differ from today's window (0154 moved one).
const SNAPSHOT_END = new Date(Date.parse(PREVIOUS.startsAt) + 22 * 86_400_000).toISOString()

class Rollback extends Error {}

/** Runs `fn` in a transaction that is always rolled back. */
async function inRollback(sql: SqlClient, fn: (tx: SqlTx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      await fn(tx)
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
}

/** The session of the deployed reader: its role and its search_path (0243). */
async function asReader(tx: SqlTx): Promise<void> {
  await tx.unsafe('grant mp_api_reader to current_user')
  await tx.unsafe('set local role mp_api_reader')
  await tx.unsafe(`set local search_path = ''`)
}

async function asOwner(tx: SqlTx): Promise<void> {
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
}

type Standing = {
  userId: string
  totalPoints: number
  passportLevel: number
  passportComplete: boolean
  familiesPlayed: number
  titles: number
  roomsPlayed: number
  displayName: string
  isMember: boolean
  passportAllCompetitions: boolean
}

// 25 players with every tie-break of the board exercised: equal points split by level, by
// passport_complete, by families, by titles, by rooms (fewer first), by name, and by user id.
function standings(users: string[]): Standing[] {
  const base = { totalPoints: 500, passportLevel: 10, passportComplete: false, familiesPlayed: 5, titles: 3, roomsPlayed: 10, displayName: 'Mesmo Nome' }
  const variants: Array<Partial<typeof base>> = [
    { totalPoints: 900 },
    { totalPoints: 900, passportLevel: 30 },
    {},
    { passportLevel: 11 },
    { passportComplete: true },
    { familiesPlayed: 6 },
    { titles: 4 },
    { roomsPlayed: 9 },
    { displayName: 'Ana' },
    { displayName: 'Bruno' },
    {},
    {},
  ]
  return users.map((userId, index) => ({
    ...base,
    ...(variants[index] ?? { totalPoints: 100 + index * 7, displayName: `Jogador ${index}` }),
    userId,
    isMember: index % 3 === 0,
    passportAllCompetitions: index % 4 === 0,
  }))
}

async function insertStandings(tx: SqlTx, seasonKey: string, rows: Standing[]): Promise<void> {
  await tx.unsafe(`
    insert into public.multiplayer_season_standings (season_key, user_id, total_points, titles, rooms_played,
      families_played, passport_complete, display_name, is_member, formula_version, results_counted,
      passport_miles, passport_level, passport_all_competitions)
    select $1::date, (r->>'userId')::uuid, (r->>'totalPoints')::bigint, (r->>'titles')::int, (r->>'roomsPlayed')::int,
      (r->>'familiesPlayed')::int, (r->>'passportComplete')::boolean, r->>'displayName', (r->>'isMember')::boolean, 1, 1,
      0, (r->>'passportLevel')::int, (r->>'passportAllCompetitions')::boolean
    from jsonb_array_elements($2::text::jsonb) r`, [seasonKey, JSON.stringify(rows)])
}

function expectedOrder(rows: Standing[]): Array<Standing & { rank: number }> {
  return rankRows(rows.map((row) => ({ ...row, seasonKey: '', passportMiles: 0, resultsCounted: 1 }) as unknown as Standing & SeasonStanding), compareSeasonRows)
}

async function loadoutsAsOwner(tx: SqlTx, users: string[]): Promise<Map<string, Record<string, unknown>>> {
  const rows = await tx.unsafe(`
    select u.id::text as user_id, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
    from unnest($1::uuid[]) u(id)
    left join lateral public.multiplayer_player_loadout(u.id) loadout on true`, [users])
  return new Map(rows.map((row) => [row.user_id as string, row]))
}

function assertBoardRow(row: SeasonRankingRow, standing: Standing & { rank: number }, season: SeasonInfo, loadout: Record<string, unknown> | undefined) {
  assertEquals(row, {
    rank: standing.rank,
    user_id: standing.userId,
    display_name: standing.displayName,
    is_member: standing.isMember,
    total_points: standing.totalPoints,
    titles: standing.titles,
    rooms_played: standing.roomsPlayed,
    families_played: standing.familiesPlayed,
    passport_complete: standing.passportComplete,
    season_key: season.key,
    season_ends_at: season.endsAt,
    is_patron: (loadout?.is_patron ?? null) as boolean | null,
    equipped_frame_key: (loadout?.equipped_frame_key ?? null) as string | null,
    equipped_medal_key: (loadout?.equipped_medal_key ?? null) as string | null,
    ...(row.series === undefined ? {} : { series: row.series }),
    passport_level: standing.passportLevel,
    passport_all_competitions: standing.passportAllCompetitions,
  })
}

async function createUsers(tx: SqlTx, count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, () => crypto.randomUUID())
  await tx.unsafe(`insert into auth.users (id) select unnest($1::uuid[])`, [ids])
  return ids
}

Deno.test({
  name: 'mp-api read API: season boards as mp_api_reader',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      assert(CURRENT.number > PREVIOUS.number && PREVIOUS.number > 7, 'the test seasons are far ahead of any real one')

      await t.step('the role is born closed: no login, read-only, timeouts, and nothing beyond the boards', async () => {
        const [role] = await sql.unsafe(`
          select rolcanlogin, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolbypassrls, rolconnlimit
          from pg_roles where rolname = 'mp_api_reader'`)
        assertEquals(role, {
          rolcanlogin: false, rolsuper: false, rolinherit: false, rolcreaterole: false, rolcreatedb: false,
          rolbypassrls: false, rolconnlimit: 20,
        })
        const [settings] = await sql.unsafe(`
          select array_agg(setting order by setting) as settings
          from pg_db_role_setting, unnest(setconfig) setting
          where setrole = 'mp_api_reader'::regrole and setdatabase = 0`)
        assertEquals(settings.settings, [
          'default_transaction_read_only=on',
          'idle_in_transaction_session_timeout=10s',
          'search_path=""',
          'statement_timeout=5s',
        ])

        // What the reader can reach and a role with no grant at all cannot: exactly the three
        // tables (select only), the loadout wrapper, the room ticket functions and the public schema.
        await inRollback(sql, async (tx) => {
          await tx.unsafe('create role mp_api_reader_probe_nobody nologin')
          const tables = await tx.unsafe(`
            select format('%I.%I', n.nspname, c.relname) as name,
              array_remove(array[
                case when has_table_privilege('mp_api_reader', c.oid, 'select') then 'select' end,
                case when has_table_privilege('mp_api_reader', c.oid, 'insert') then 'insert' end,
                case when has_table_privilege('mp_api_reader', c.oid, 'update') then 'update' end,
                case when has_table_privilege('mp_api_reader', c.oid, 'delete') then 'delete' end,
                case when has_table_privilege('mp_api_reader', c.oid, 'truncate') then 'truncate' end,
                case when has_table_privilege('mp_api_reader', c.oid, 'references') then 'references' end,
                case when has_table_privilege('mp_api_reader', c.oid, 'trigger') then 'trigger' end
              ], null) as privileges
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r', 'p', 'v', 'm', 'f')
              and n.nspname not in ('pg_catalog', 'information_schema')
              and has_table_privilege('mp_api_reader', c.oid, 'select, insert, update, delete, truncate, references, trigger')
              and not has_table_privilege('mp_api_reader_probe_nobody', c.oid, 'select, insert, update, delete, truncate, references, trigger')
            order by 1`)
          assertEquals([...tables], [
            { name: 'public.multiplayer_season_ranking_snapshots', privileges: ['select'] },
            { name: 'public.multiplayer_season_standings', privileges: ['select'] },
            { name: 'public.multiplayer_series_assignments', privileges: ['select'] },
          ])
          const functions = await tx.unsafe(`
            select p.oid::regprocedure::text as name
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname not in ('pg_catalog', 'information_schema')
              and has_function_privilege('mp_api_reader', p.oid, 'execute')
              and not has_function_privilege('mp_api_reader_probe_nobody', p.oid, 'execute')
            order by p.oid::regprocedure::text collate "C"`)
          // mp_room_auth_state and mp_room_ticket_claims (0245): the authorization state of accounts and
          // the canonical claims, tests/deno/mpRoomTicketClaimsDb.ts. mp_room_live_rooms (0250):
          // the limits across both runtimes, tests/deno/mpRoomLiveRoomsDb.ts.
          // mp_room_my_rooms and mp_room_public_rooms (0251): the lobby lists of the rooms,
          // tests/deno/mpRoomListsDb.ts. mp_room_account_exists (0255): detect deleted accounts in
          // periodic authorization checks. mp_room_writer_volume (0281) and
          // mp_room_writer_changes (0282, 0283): the counts of the volume alert, tests/deno/mpRoomWriterVolumeDb.ts
          // and tests/deno/mpRoomWriterChangesDb.ts. Ticket preparation itself is not granted to the reader.
          assertEquals(functions.map((row) => row.name), [
            'mp_api_player_loadout(uuid)',
            'mp_room_account_exists(uuid)',
            'mp_room_auth_state(uuid[])',
            'mp_room_live_rooms(uuid,text)',
            'mp_room_my_rooms(uuid)',
            'mp_room_public_rooms()',
            'mp_room_ticket_claims(uuid)',
            'mp_room_writer_changes(integer)',
            'mp_room_writer_changes(integer,integer)',
            'mp_room_writer_volume(integer)',
          ])
          // Usage on public (PUBLIC already holds it on this database; the grant keeps it when that
          // changes), create on no schema.
          const [schemas] = await tx.unsafe(`
            select has_schema_privilege('mp_api_reader', 'public', 'usage') as public_usage,
              array(select nspname::text from pg_namespace where has_schema_privilege('mp_api_reader', oid, 'create') order by 1) as creatable,
              array(select nspname::text from pg_namespace
                where has_schema_privilege('mp_api_reader', oid, 'usage') and not has_schema_privilege('mp_api_reader_probe_nobody', oid, 'usage')
                  and nspname <> 'public' order by 1) as extra_usage`)
          assertEquals(schemas, { public_usage: true, creatable: [], extra_usage: [] })
          const [wrapper] = await tx.unsafe(`
            select prosecdef, proconfig, has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated
            from pg_proc p where p.oid = 'public.mp_api_player_loadout(uuid)'::regprocedure`)
          assertEquals(wrapper, { prosecdef: true, proconfig: ['search_path=""'], anon: false, authenticated: false })
        })
      })

      await t.step('the reader cannot read profiles, write a standing or call the invoker loadout', async () => {
        for (const statement of [
          `select count(*) from public.profiles`,
          `select * from public.multiplayer_player_loadout('${crypto.randomUUID()}'::uuid)`,
          `select count(*) from public.multiplayer_results`,
          `delete from public.multiplayer_season_standings`,
          `update public.multiplayer_series_assignments set series = 'A'`,
        ]) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await asReader(tx)
              await tx.unsafe(statement)
            }),
            Error,
            'permission denied',
            statement,
          )
        }
      })

      await t.step('the current board: pages in the tie-break order, the série, the loadouts, the own row', async () => {
        await inRollback(sql, async (tx) => {
          const users = await createUsers(tx, 25)
          const rows = standings(users)
          await insertStandings(tx, CURRENT.key, rows)
          // Another season's rows never show on this board.
          await insertStandings(tx, PREVIOUS.key, standings(users.slice(0, 3)).map((row) => ({ ...row, totalPoints: 99_999 })))
          // A patron with a frame hidden and a paid member, so the loadout columns are not all null.
          await tx.unsafe(`update public.profiles set paid = true, paid_until = now() + interval '30 days', patron_until = now() + interval '30 days' where id = $1::uuid`, [users[0]])
          await tx.unsafe(`update public.profiles set paid = true, paid_until = now() + interval '30 days' where id = $1::uuid`, [users[1]])
          const loadouts = await loadoutsAsOwner(tx, users)
          assert([...loadouts.values()].some((row) => row.is_patron === true), 'one patron in the fixture')
          const expected = expectedOrder(rows)

          // Before the draw of the season: no série.
          await asReader(tx)
          const firstPage = await readSeasonPage(tx, 'current', CURRENT, 0)
          const secondPage = await readSeasonPage(tx, 'current', CURRENT, 1)
          assertEquals(firstPage.length, SEASON_PAGE_SIZE)
          assertEquals(secondPage.length, 5)
          assertEquals(await readSeasonPage(tx, 'current', CURRENT, 2), [])
          const board = [...firstPage, ...secondPage]
          board.forEach((row, index) => assertBoardRow(row, expected[index], CURRENT, loadouts.get(row.user_id)))
          assert(board.every((row) => row.series === null), 'no série before the draw')

          // After the draw: the assigned série, D for everyone else.
          await asOwner(tx)
          await tx.unsafe(`
            insert into public.multiplayer_series_assignments (season_key, user_id, series, movement)
            values ($1, $2::uuid, 'A', 'seeded'), ($1, $3::uuid, 'B', 'seeded')`, [CURRENT.key, expected[4].userId, expected[22].userId])
          await asReader(tx)
          const drawn = [...await readSeasonPage(tx, 'current', CURRENT, 0), ...await readSeasonPage(tx, 'current', CURRENT, 1)]
          assertEquals(drawn.map((row) => row.series), expected.map((_, index) => index === 4 ? 'A' : index === 22 ? 'B' : 'D'))

          const own = await readSeasonRowOf(tx, 'current', CURRENT, expected[22].userId)
          assert(own)
          assertBoardRow(own, expected[22], CURRENT, loadouts.get(own.user_id))
          assertEquals(own.series, 'B')
          assertEquals(await readSeasonRowOf(tx, 'current', CURRENT, crypto.randomUUID()), null)
        })
      })

      await t.step('the previous board: the closure snapshot, then the standings while it is not closed', async () => {
        await inRollback(sql, async (tx) => {
          const users = await createUsers(tx, 4)
          const rows = standings(users)
          await insertStandings(tx, PREVIOUS.key, rows)
          const loadouts = await loadoutsAsOwner(tx, users)

          // Not closed: the standings of that season, ranked.
          await asReader(tx)
          const live = await readSeasonPage(tx, 'previous', PREVIOUS, 0)
          const expected = expectedOrder(rows)
          live.forEach((row, index) => assertBoardRow(row, expected[index], PREVIOUS, loadouts.get(row.user_id)))
          assert(live.every((row) => !('series' in row)), 'the previous board has no série column')

          // Closed: the snapshot's own ranks and end, whatever the standings say now.
          await asOwner(tx)
          await tx.unsafe(`
            insert into public.multiplayer_season_closures (season_key, season_number, season_start, season_end, ranked_players)
            values ($1, $2, $3::timestamptz, $4::timestamptz, 2)`, [PREVIOUS.key, PREVIOUS.number, PREVIOUS.startsAt, SNAPSHOT_END])
          await tx.unsafe(`
            insert into public.multiplayer_season_ranking_snapshots (season_key, season_number, season_start, season_end, rank,
              user_id, display_name, is_member, total_points, titles, rooms_played, families_played, passport_complete,
              passport_miles, passport_level, passport_all_competitions)
            values ($1, $2, $3::timestamptz, $6::timestamptz, 1, $4::uuid, 'Campeão', true, 777, 9, 30, 12, true, 1300, 30, true),
                   ($1, $2, $3::timestamptz, $6::timestamptz, 2, $5::uuid, 'Vice', false, 600, 1, 20, 8, false, null, null, null)`,
          [PREVIOUS.key, PREVIOUS.number, PREVIOUS.startsAt, users[3], users[2], SNAPSHOT_END])
          await asReader(tx)
          const archived = await readSeasonPage(tx, 'previous', PREVIOUS, 0)
          assertEquals(archived.map((row) => [row.rank, row.user_id, row.display_name, row.total_points, row.passport_level, row.passport_all_competitions, row.season_ends_at]), [
            [1, users[3], 'Campeão', 777, 30, true, SNAPSHOT_END],
            [2, users[2], 'Vice', 600, 0, false, SNAPSHOT_END],
          ])
          assertEquals((await readSeasonRowOf(tx, 'previous', PREVIOUS, users[2]))?.rank, 2)
          assertEquals(await readSeasonRowOf(tx, 'previous', PREVIOUS, users[0]), null)
        })
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
