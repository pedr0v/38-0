// The SQL tests of db:verify that read the rankings, on the bodies of the read switch (0244).
//
// supabase/tests/smoke.sql and supabase/tests/weekend-league.sql write multiplayer results by hand
// and assert the rules on what the rankings answer. Since the read switch a ranking answers from the
// standings, and only the settlement writer keeps those
// (supabase/functions/_shared/mpSettlement/writer.ts): a result written by hand has none, and psql
// cannot run the writer. So this suite runs each file as psql does, in the one transaction the file
// opens and rolls back, and at every
//
//   -- @standings
//
// line of the file it runs transaction 2 of the writer (applyRoomStandings, the call of the
// settlement of a room and of the sweeper) for every room with a result that is not frozen yet,
// oldest first: the rooms the file wrote since the marker before. The writer freezes the results of
// the room and stores the standings of each window the room is in, as it does in production; then
// the file goes on and reads the rankings.
//
// As in production, a room is applied once and the writer takes nothing back: a frozen result keeps
// its score, and a standings row only moves forward in (formula_version, results_counted). A test
// that undoes results it had standings for does it with a savepoint around the results and the
// marker, so what the writer stored goes with them.
//
// Run by scripts/verify-migrations.mjs before the rollback of the read switch, so with the bodies
// production has. It runs the same files again with psql after the rollback, on the bodies of main
// before the switch, where the marker is a comment. The setting db_verify.standings ('writer' here,
// unset there) tells the file which of the two it runs on, for the few assertions about the body of
// a read.
//   MP_SETTLEMENT_DB_URL=postgres://postgres:<password>@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/standingsSqlTestsDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { applyRoomStandings, type SqlClient, type SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const FILES = ['smoke.sql', 'weekend-league.sql']
const MARKER = /^-- @standings[ \t]*$/m
// A line that looks like the marker and is not one (a typo, an argument) would be skipped silently.
const MARKER_LIKE = /^--\s*@standings.*$/gm

type Transaction = SqlTx & { savepoint<T>(fn: (inner: SqlTx) => Promise<T>): PromiseLike<T> }
type Connection = SqlClient & { end(): Promise<void> }

class RolledBack extends Error {}

/** The parts of a psql test file: what it runs before `begin;`, and the transaction, cut at the markers. */
function sqlTestParts(name: string, text: string): { session: string; segments: string[] } {
  // psql commands (\set ON_ERROR_STOP on, \echo): this runner stops at the first error as well.
  const sql = text.replace(/^\\(?:set ON_ERROR_STOP on|echo 'All database smoke assertions passed\.')$/gm, '')
  if (/^\\/m.test(sql)) throw new Error(`${name}: unsupported psql command`)
  const begins = [...sql.matchAll(/^begin;[ \t]*$/gm)]
  const rollbacks = [...sql.matchAll(/^rollback;[ \t]*$/gm)]
  if (begins.length !== 1 || rollbacks.length !== 1 || /^commit;[ \t]*$/m.test(sql)) {
    throw new Error(`${name}: expected one "begin;", one "rollback;" and no "commit;"`)
  }
  const start = begins[0].index! + begins[0][0].length
  const end = rollbacks[0].index!
  if (end < start || sql.slice(end + rollbacks[0][0].length).trim() !== '') {
    throw new Error(`${name}: "rollback;" must be the last statement`)
  }
  const body = sql.slice(start, end)
  for (const [line] of body.matchAll(MARKER_LIKE)) {
    if (!MARKER.test(line)) throw new Error(`${name}: "${line}" is not a "-- @standings" line`)
  }
  const segments = body.split(new RegExp(MARKER.source, 'gm'))
  if (segments.length < 2) throw new Error(`${name} has no "-- @standings" line`)
  return { session: sql.slice(0, begins[0].index!), segments }
}

/** Transaction 2 of the writer for every room with a result to freeze, inside the transaction of the test. */
async function applyStandingsOfNewRooms(tx: Transaction): Promise<number> {
  // The transaction as a client: its begin is a savepoint.
  const client: SqlClient = { unsafe: tx.unsafe.bind(tx), begin: tx.savepoint.bind(tx) as SqlClient['begin'] }
  const rooms = await tx.unsafe(`
    select room_id::text as room_id from public.multiplayer_results
    group by room_id having bool_or(formula_version is null)
    order by min(created_at), room_id`)
  for (const room of rooms) {
    await applyRoomStandings(client, String(room.room_id), {
      // A score that drifts from the formula, or anything else the writer would only log in production.
      log: (event, detail) => { throw new Error(`the writer logged ${event}: ${JSON.stringify(detail)}`) },
    })
  }
  return rooms.length
}

Deno.test({
  name: 'the SQL tests that read the rankings pass on the standings the writer stores',
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    assert(url && new URL(url).hostname === '127.0.0.1', 'MP_SETTLEMENT_DB_URL must point at the disposable local verifier')
    for (const name of FILES) {
      await t.step(name, async () => {
        const text = await Deno.readTextFile(new URL(`../../supabase/tests/${name}`, import.meta.url))
        const { session, segments } = sqlTestParts(name, text)
        // One connection per file: what a file sets for its session ends with it, as with psql.
        const sql = connectSettlementSql(url, 1) as Connection
        let rooms = 0
        try {
          await sql.unsafe(`select set_config('db_verify.standings', 'writer', false)`)
          await sql.unsafe(session)
          const [before] = await sql.unsafe(`select exists(select 1 from public.multiplayer_results) as has_results`)
          assertEquals(before.has_results, false, 'earlier suites must leave no results on the verifier')
          await sql.begin(async (raw) => {
            const tx = raw as Transaction
            for (const [index, segment] of segments.entries()) {
              if (index > 0) {
                const count = await applyStandingsOfNewRooms(tx)
                // A marker with no room to apply is a marker in the wrong place, or one left behind.
                assert(count > 0, `${name}: no result to freeze at "-- @standings" marker ${index}`)
                rooms += count
              }
              await tx.unsafe(segment)
            }
            throw new RolledBack()
          }).then(() => undefined, (error) => {
            if (!(error instanceof RolledBack)) throw error
          })
          const [after] = await sql.unsafe(`select exists(select 1 from public.multiplayer_results) as has_results`)
          assertEquals(after.has_results, false, 'the test leaves no result behind')
        } finally {
          await sql.end()
        }
        console.log(`${name}: the writer applied the standings of ${rooms} rooms at ${segments.length - 1} markers`)
      })
    }
  },
})
