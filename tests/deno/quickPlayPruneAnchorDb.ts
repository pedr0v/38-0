// "Jogar agora": the prune and the anchor of the lobby chain (0258), on the db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/weekendRotationDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/quickPlayPruneAnchorDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// The queue opens its next lobby under the code that follows from the newest room of the queue
// (newestQuickRoom in multiplayer-room/index.ts, quickPlayLobbyCode). When the */15 prune deleted
// that room in the middle of a burst, the entrants that read before it followed its code and the
// ones that read after it started the chain from nothing: two lobbies. Here:
//   - the prune of 0258 does what the prune of 0202 did to every room but the anchor (a matrix of
//     statuses, ages, engine versions, results, settlements and kinds of room, both functions run on
//     the same rows), and keeps the mark of a room of the queue it closes;
//   - the chain reads the same code on both sides of the prune (and with 0202 it does not);
//   - a lobby another connection is inserting while the prune runs: the prune keeps the room every
//     entrant already follows, without waiting for that insert, and deletes it once the lobby exists.
// supabase/tests/quick-play-prune-anchor.sql covers the single-connection rules.
// Everything it commits is deleted at the end.
import { assert, assertEquals, assertNotEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { quickPlayLobbyCode } from '../../supabase/functions/_shared/multiplayerQuickPlayLobbyCode.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const TAG = `QPA${Date.now().toString(36).toUpperCase().slice(-5)}`
const SECRET = 'quick-play-prune-anchor-test'
const WAIT_MS = 10_000
const OLD_PRUNE = 'pg_temp.prune_multiplayer_rooms_0202'

// The 0202 definition, the one production runs before 0258, as a function of the session.
function oldPruneDefinition(): string {
  const text = Deno.readTextFileSync(new URL('../../supabase/migrations/0202_multiplayer_engine_v8.sql', import.meta.url))
  const head = 'create or replace function public.prune_multiplayer_rooms('
  const start = text.indexOf(head)
  const end = text.indexOf('\n$$;', start)
  assert(start >= 0 && end > start, '0202 holds the previous prune')
  return `create function ${OLD_PRUNE}(` + text.slice(start + head.length, end + 4)
}

// The room newestQuickRoom reads: the same filters and order (pinned against index.ts in
// tests/multiplayer-quick-play.test.ts).
const ANCHOR_SQL = `select code from public.multiplayer_rooms
  where visibility = 'public'
    and status in ('lobby', 'drafting', 'ready', 'live', 'finished')
    and settings->'quickPlay' is not null
  order by created_at desc, code asc
  limit 1`

const MARK = { key: 'quick:2026-12-01T06:00:00.000Z', version: 2, competition: 'worldcup' }

type Spec = {
  code: string
  visibility: 'public' | 'private'
  quick: boolean
  status: 'lobby' | 'live' | 'finished'
  created_min: number
  updated_min: number
  engine: number
  complete: boolean
  settlement: boolean
  results: boolean
}
type Outcome = { status: string; settings: string } | null

function within<T>(promise: PromiseLike<T>, label: string): Promise<T> {
  let stop = () => {}
  const late = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: no answer in ${WAIT_MS} ms`)), WAIT_MS)
    stop = () => clearTimeout(timer)
  })
  return Promise.race([Promise.resolve(promise), late]).finally(stop)
}

class Rollback extends Error {}
/** Runs `work` in a transaction that is always rolled back. */
async function rolledBack<T>(client: SqlClient, work: (tx: SqlTx) => Promise<T>): Promise<T> {
  let value: T | undefined
  try {
    await client.begin(async (tx) => {
      value = await work(tx)
      throw new Rollback('rollback')
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
  return value as T
}

async function insertRooms(tx: SqlTx, specs: Spec[]) {
  await tx.unsafe(
    `insert into public.multiplayer_rooms (code, visibility, competition, league, mode, capacity, status, seed, engine_version, settings, live_state, created_at, updated_at)
     select s.code, s.visibility, 'worldcup', 'selecoes', 'worldcup', 48, s.status, 1, s.engine,
       case when s.quick then jsonb_build_object('quickPlay', $2::text::jsonb, 'members', jsonb_build_array('x'))
         else jsonb_build_object('members', jsonb_build_array('x')) end,
       case when s.complete then '{"tournamentComplete": true}'::jsonb end,
       now() + make_interval(mins => s.created_min), now() + make_interval(mins => s.updated_min)
     from jsonb_to_recordset($1::text::jsonb) as s(code text, visibility text, quick boolean, status text,
       created_min integer, updated_min integer, engine integer, complete boolean, settlement boolean, results boolean)`,
    [JSON.stringify(specs), JSON.stringify(MARK)])
  await tx.unsafe(
    `insert into public.multiplayer_room_settlements (room_id, room_code, payload_hash, formula_version)
     select id, code, repeat('a', 64), 1 from public.multiplayer_rooms where code = any(array(select jsonb_array_elements_text($1::text::jsonb)))`,
    [JSON.stringify(specs.filter((spec) => spec.settlement).map((spec) => spec.code))])
  const withResults = specs.filter((spec) => spec.results).map((spec) => spec.code)
  if (withResults.length > 0) {
    const user = crypto.randomUUID()
    await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2)`, [user, `prune-${user.slice(0, 8)}@example.invalid`])
    await tx.unsafe(
      `insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank, human_count)
       select id, code, 'worldcup', $2::uuid, 'Prune', 1, 2 from public.multiplayer_rooms
       where code = any(array(select jsonb_array_elements_text($1::text::jsonb)))`,
      [JSON.stringify(withResults), user])
  }
}

async function outcomes(tx: SqlTx, specs: Spec[]): Promise<Map<string, Outcome>> {
  const rows = await tx.unsafe(
    `select code, status, settings::text as settings from public.multiplayer_rooms where code like $1`, [`${TAG}%`])
  const found = new Map(rows.map((row) => [String(row.code), { status: String(row.status), settings: String(row.settings) }]))
  return new Map(specs.map((spec) => [spec.code, found.get(spec.code) ?? null]))
}

const anchorOf = async (tx: SqlTx | SqlClient): Promise<string | null> => {
  const rows = await tx.unsafe(ANCHOR_SQL)
  return rows.length === 0 ? null : String(rows[0].code)
}

/** Every combination the prune reads, plus the anchor (the newest room of the queue). */
function matrix(anchor: Pick<Spec, 'status' | 'updated_min'>): Spec[] {
  const specs: Spec[] = []
  const kinds = [
    { visibility: 'public', quick: true },
    { visibility: 'public', quick: false },
    { visibility: 'private', quick: true },
  ] as const
  for (const kind of kinds) {
    for (const updated of [-1, -10, -40, -1500]) {
      for (const complete of [false, true]) {
        for (const settlement of [false, true]) {
          for (const results of [false, true]) {
            specs.push({ code: '', ...kind, status: 'finished', created_min: 0, updated_min: updated, engine: 8, complete, settlement, results })
          }
        }
      }
    }
    for (const status of ['lobby', 'live'] as const) {
      for (const updated of [-1, -420]) {
        for (const engine of [8, 6]) {
          specs.push({ code: '', ...kind, status, created_min: 0, updated_min: updated, engine, complete: false, settlement: false, results: false })
        }
      }
    }
  }
  specs.forEach((spec, index) => {
    spec.code = `${TAG}${String(index).padStart(3, '0')}`
    spec.created_min = -2000 - index
  })
  specs.push({
    code: `${TAG}ANC`, visibility: 'public', quick: true, status: anchor.status, created_min: 1, updated_min: anchor.updated_min,
    engine: 8, complete: false, settlement: false, results: false,
  })
  return specs
}

Deno.test({
  name: '"Jogar agora": the prune keeps the anchor of the lobby chain',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 1)
    const entrant = connectSettlementSql(url!, 1)
    const pruner = connectSettlementSql(url!, 1)
    const committed: string[] = []
    const open: Array<() => Promise<void>> = []
    try {
      for (const anchor of [
        { label: 'a finished room every rule of the prune deletes', status: 'finished', updated_min: -1500 },
        { label: 'a lobby', status: 'lobby', updated_min: -1 },
      ] as const) {
        await t.step(`the prune of 0202 on every other room, with the anchor ${anchor.label}`, async () => {
          const specs = matrix(anchor)
          const run = (prune: string) => rolledBack(sql, async (tx) => {
            // Rolled back: the database's other rooms would take the anchor or a place in a batch.
            await tx.unsafe(`delete from public.multiplayer_rooms where code not like $1`, [`${TAG}%`])
            await tx.unsafe(oldPruneDefinition())
            await insertRooms(tx, specs)
            assertEquals(await anchorOf(tx), `${TAG}ANC`)
            const [answer] = await tx.unsafe(`select ${prune}(now())::text as answer`)
            return { answer: JSON.parse(String(answer.answer)), rooms: await outcomes(tx, specs) }
          })
          const before = await run(OLD_PRUNE)
          const after = await run('public.prune_multiplayer_rooms')
          const deletedBefore = specs.filter((spec) => before.rooms.get(spec.code) === null)
          const closedBefore = specs.filter((spec) => spec.status !== 'finished' && before.rooms.get(spec.code)?.status === 'finished')
          // The matrix reaches every branch: deletions, both closures and rooms kept.
          assert(deletedBefore.length >= 40, `0202 deleted ${deletedBefore.length} rooms`)
          assertEquals(before.answer.incompatible_closed, 12)
          assertEquals(before.answer.abandoned_closed, 6)
          assertEquals(closedBefore.length, 18)
          assertEquals(after.answer.incompatible_closed, before.answer.incompatible_closed)
          assertEquals(after.answer.abandoned_closed, before.answer.abandoned_closed)
          const anchorDeletedBefore = before.rooms.get(`${TAG}ANC`) === null
          assertEquals(anchorDeletedBefore, anchor.status === 'finished', 'with 0202 the anchor fixture is deletable exactly when finished')
          assertEquals(after.answer.finished_deleted, before.answer.finished_deleted - (anchorDeletedBefore ? 1 : 0))
          assertEquals(after.rooms.get(`${TAG}ANC`)?.status, anchor.status, '0258 keeps the anchor')

          for (const spec of specs) {
            if (spec.code === `${TAG}ANC`) continue
            const old = before.rooms.get(spec.code) ?? null
            const now = after.rooms.get(spec.code) ?? null
            assertEquals(now?.status ?? null, old?.status ?? null, `${spec.code} ${JSON.stringify(spec)}`)
            if (!old || !now) continue
            const closed = spec.status !== 'finished' && old.status === 'finished'
            if (closed && spec.quick && spec.visibility === 'public') {
              assertEquals(old.settings, '{}', `${spec.code} 0202 cleared the settings`)
              assertEquals(JSON.parse(now.settings), { quickPlay: MARK }, `${spec.code} 0258 keeps the mark alone`)
            } else {
              assertEquals(now.settings, old.settings, `${spec.code} ${JSON.stringify(spec)}`)
            }
          }
        })
      }

      await t.step('the chain reads one code on both sides of the prune (and two with 0202)', async () => {
        const specs: Spec[] = [
          { code: `${TAG}OLD`, visibility: 'public', quick: true, status: 'finished', created_min: -180, updated_min: -120, engine: 8, complete: false, settlement: false, results: false },
          // The newest room of the queue: finished 10 minutes ago, in a calm hour.
          { code: `${TAG}NEW`, visibility: 'public', quick: true, status: 'finished', created_min: -60, updated_min: -10, engine: 8, complete: false, settlement: false, results: false },
        ]
        const read = (prune: string) => rolledBack(sql, async (tx) => {
          await tx.unsafe(`delete from public.multiplayer_rooms where settings->'quickPlay' is not null`)
          await tx.unsafe(oldPruneDefinition())
          await insertRooms(tx, specs)
          const before = await quickPlayLobbyCode(SECRET, await anchorOf(tx))
          await tx.unsafe(`select ${prune}(now())`)
          const after = await quickPlayLobbyCode(SECRET, await anchorOf(tx))
          return { before, after, anchor: await anchorOf(tx) }
        })
        const now = await read('public.prune_multiplayer_rooms')
        assertEquals(now.anchor, `${TAG}NEW`)
        assertEquals(now.after, now.before, 'an entrant that reads after the prune opens the code of the one that read before it')
        const old = await read(OLD_PRUNE)
        assertEquals(old.anchor, null)
        assertNotEquals(old.after, old.before, 'with 0202 the entrants on both sides of the prune open two lobbies')
      })

      await t.step('a lobby being inserted on another connection while the prune runs', async () => {
        // Committed: the prune runs on its own connection. Created a day ahead, so that no room of
        // the database is newer.
        const anchorCode = `${TAG}FIN`
        await sql.unsafe(
          `insert into public.multiplayer_rooms (code, visibility, competition, league, mode, capacity, status, seed, engine_version, settings, created_at, updated_at)
           values ($1, 'public', 'worldcup', 'selecoes', 'worldcup', 48, 'finished', 1, 8, jsonb_build_object('quickPlay', $2::text::jsonb),
             now() + interval '1 day', now() - interval '10 minutes')`,
          [anchorCode, JSON.stringify(MARK)])
        committed.push(anchorCode)
        assertEquals(await anchorOf(sql), anchorCode)
        // The entrant opens the lobby that follows the anchor, as enterQuickRoom does, and has not
        // committed when the prune runs.
        const lobbyCode = await quickPlayLobbyCode(SECRET, anchorCode)
        committed.push(lobbyCode)
        let commitNow = () => {}
        const gate = new Promise<void>((resolve) => { commitNow = resolve })
        let inserted = () => {}
        const written = new Promise<void>((resolve) => { inserted = resolve })
        const insert = Promise.resolve(entrant.begin(async (tx) => {
          await tx.unsafe(
            `insert into public.multiplayer_rooms (code, visibility, competition, league, mode, capacity, status, seed, engine_version, settings, created_at, updated_at)
             values ($1, 'public', 'worldcup', 'selecoes', 'worldcup', 48, 'lobby', 1, 8, jsonb_build_object('quickPlay', $2::text::jsonb),
               now() + interval '1 day 1 second', now())`,
            [lobbyCode, JSON.stringify(MARK)])
          inserted()
          await gate
        }))
        insert.catch(() => {})
        const commit = async () => { commitNow(); await within(insert, 'lobby commit') }
        open.push(commit)
        await within(Promise.race([written, insert.then(() => { throw new Error('the insert ended early') })]), 'lobby insert')

        const [first] = await within(pruner.unsafe(`select public.prune_multiplayer_rooms(now())::text as answer`), 'prune during the insert')
        assert(first.answer, 'the prune answered without waiting for the insert')
        assertEquals(await anchorOf(sql), anchorCode, 'the prune kept the room the entrants follow')
        assertEquals(await quickPlayLobbyCode(SECRET, await anchorOf(sql)), lobbyCode, 'an entrant reading now finds the lobby being inserted')

        await commit()
        open.splice(open.indexOf(commit), 1)
        assertEquals(await anchorOf(sql), lobbyCode)
        await within(pruner.unsafe(`select public.prune_multiplayer_rooms(now())`), 'prune after the insert')
        const rows = await sql.unsafe(`select code, status from public.multiplayer_rooms where code = any(array(select jsonb_array_elements_text($1::text::jsonb))) order by code`, [JSON.stringify([anchorCode, lobbyCode])])
        assertEquals(rows.map((row) => `${row.code} ${row.status}`), [`${lobbyCode} lobby`], 'the old anchor goes once the lobby exists')
      })
    } finally {
      for (const close of open.splice(0)) await close().catch(() => {})
      if (committed.length > 0) await sql.unsafe(`delete from public.multiplayer_rooms where code = any(array(select jsonb_array_elements_text($1::text::jsonb)))`, [JSON.stringify(committed)])
      const [left] = await sql.unsafe(`select count(*)::integer as left from public.multiplayer_rooms where code like $1 or code = any(array(select jsonb_array_elements_text($2::text::jsonb)))`, [`${TAG}%`, JSON.stringify(committed)])
      for (const client of [sql, entrant, pruner]) await (client as unknown as { end(): Promise<void> }).end()
      assertEquals(Number(left.left), 0, 'rooms left behind')
    }
  },
})
