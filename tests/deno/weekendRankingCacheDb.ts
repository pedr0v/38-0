// The stored Weekend League ranking (0211) against a name reset and a deleted account that happen
// on another connection, on the db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/weekendRotationDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/weekendRankingCacheDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// supabase/tests/ranking-reads-cache.sql proves, on one connection, that both changes delete the
// stored ranking. That is not enough when weekend_status scores the edition at the same moment:
// rows scored before the change commits, and stored after it, would keep the old name for 10
// minutes. Here one connection scores the edition and another one resets a name or deletes an
// account, in both orders:
//   - the scoring is being stored: the change waits for it, then deletes what it stored;
//   - the change has not committed: the scoring answers without waiting and stores nothing.
//
// The season ranking cache (multiplayer_profile_season_cache, 0148) has the same two orders against
// a name reset (0242), which writes the new name into the cache row of the account under the lock
// of the refresh. supabase/tests/name-reset-h2h-slug.sql proves the write on one connection; here:
//   - a refresh is being stored: the reset waits for it, on the lock and before any row lock (the
//     refresh that stores the first row of an account holds a key lock on its profile), then
//     renames what the refresh stored;
//   - the reset has not committed: a refresh returns at once and stores nothing.
// The first order is run through both ways into the reset: admin_reset_display_name, and
// moderation_reset_name, the function the panel and the rooms call.
// And the refresh against a result (0279): one that commits while the refresh is running is not in
// what it stores, and the next refresh must not take it for already seen.
// Everything it creates is deleted at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const EVENT_ID = `test-ranking-cache-${Date.now().toString(36)}`
const WAIT_MS = 10_000

type RankingRow = { rank: number; user_id: string; display_name: string }
type SeasonCacheRow = { user_id: string; display_name: string; rank: number; rooms: number; refreshed_at: string }
// The key refresh_multiplayer_profile_season_cache (0148) stores under.
const SEASON_CACHE_LOCK = 'multiplayer-profile-season-cache'

function within<T>(promise: PromiseLike<T>, label: string): Promise<T> {
  let stop = () => {}
  const late = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}: no answer in ${WAIT_MS} ms`)), WAIT_MS)
    stop = () => clearTimeout(timer)
  })
  return Promise.race([Promise.resolve(promise), late]).finally(stop)
}

// Transactions a step left open. A failed step never reaches its commit, and the next step and the
// clean-up at the end would then wait for the locks of that transaction: every step closes them.
const openTransactions: Array<() => Promise<void>> = []
async function closeOpenTransactions() {
  for (const close of openTransactions.splice(0)) await close().catch(() => {})
}

/** Runs `work` in a transaction and keeps it open until commit() is called. */
async function openTransaction<T>(client: SqlClient, label: string, work: (tx: SqlTx) => Promise<T>) {
  let commitNow = () => {}
  const gate = new Promise<void>((resolve) => { commitNow = resolve })
  let worked: (value: T) => void = () => {}
  const result = new Promise<T>((resolve) => { worked = resolve })
  const done = Promise.resolve(client.begin(async (tx) => {
    worked(await work(tx))
    await gate
  }))
  const commit = async () => { commitNow(); await within(done, `${label} commit`) }
  openTransactions.push(commit)
  // If the work fails, `done` rejects and the race does not hang on `result`.
  const value = await within(Promise.race([result, done.then(() => { throw new Error(`${label}: ended early`) })]), label)
  return { value, commit }
}

const readRanking = async (sql: SqlTx): Promise<RankingRow[]> =>
  (await sql.unsafe(
    `select rank::integer as rank, user_id::text as user_id, display_name
     from public.weekend_league_ranking_cached($1) order by rank`, [EVENT_ID])) as unknown as RankingRow[]

const namesByUser = (rows: RankingRow[]) => rows.map((row) => `${row.user_id} ${row.display_name}`).sort()

Deno.test({
  name: 'Stored Weekend ranking against a name reset and a deleted account on another connection',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    // One connection each: the player who opens the app, the moderation or the account deletion,
    // and this test looking at the database.
    const reader = connectSettlementSql(url!, 1)
    const changer = connectSettlementSql(url!, 1)
    const sql = connectSettlementSql(url!, 1)
    const users: string[] = Array.from({ length: 5 }, () => crypto.randomUUID())
    const [renamedLate, renamedEarly, deletedEarly, deletedLate, stays] = users
    const nameOf = (user: string) => `Cache ${users.indexOf(user) + 1}`

    const storedRanking = async (): Promise<RankingRow[] | null> => {
      const rows = await sql.unsafe(
        `select ranking::text as ranking from public.weekend_league_ranking_cache where event_id = $1`, [EVENT_ID])
      return rows.length === 0 ? null : JSON.parse(String(rows[0].ranking))
    }
    /** The stored rows are older than the 10 minutes of a settled edition: the next call scores it. */
    const expireStored = async () => {
      await sql.unsafe(
        `update public.weekend_league_ranking_cache set refreshed_at = clock_timestamp() - interval '11 minutes' where event_id = $1`,
        [EVENT_ID])
    }
    /** Asks the database until `query` answers `waiting` = 1. */
    const untilWaiting = async (failure: string, query: string, param: string | number) => {
      const started = Date.now()
      while (Date.now() - started < WAIT_MS) {
        const [row] = await sql.unsafe(query, [param])
        if (Number(row.waiting) === 1) return
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      throw new Error(failure)
    }
    /** Waits until one statement is waiting for a lock: by default, the one of the edition's stored ranking. */
    const changeIsWaiting = (label: string, lock = `weekend-league-ranking-cache:${EVENT_ID}`) =>
      untilWaiting(
        `${label}: the change did not wait for the lock of the stored ranking`,
        `select count(*)::integer as waiting from pg_locks
         where locktype = 'advisory' and not granted
           and ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)`,
        lock)

    // The season ranking cache: three accounts with a result in the current season.
    const seasonUsers: string[] = Array.from({ length: 3 }, () => crypto.randomUUID())
    const [seasonLate, seasonEarly, seasonStays] = seasonUsers
    const seasonNameOf = (user: string) => `Season ${seasonUsers.indexOf(user) + 1}`
    const seasonCache = async (client: SqlTx): Promise<SeasonCacheRow[]> =>
      (await client.unsafe(
        `select user_id::text as user_id, current_season ->> 'display_name' as display_name,
           (current_season ->> 'rank')::integer as rank, (current_season ->> 'rooms_played')::integer as rooms,
           refreshed_at::text as refreshed_at
         from public.multiplayer_profile_season_cache
         where user_id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])
         order by user_id`, [JSON.stringify(seasonUsers)])) as unknown as SeasonCacheRow[]
    const seasonCacheOf = async (user: string) => (await seasonCache(sql)).find((row) => row.user_id === user)
    /** One room of the current season: `players` in the order they finished. */
    const playSeasonRoom = async (client: SqlTx, code: string, players: string[]) => {
      await client.unsafe(
        `insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank,
           engine_version, server_verified, human_count, season_started_at)
         select $2::uuid, $3, 'brasileirao2026', (seat.player ->> 'id')::uuid, seat.player ->> 'name', seat.n,
           7, true, 4, (select season_start from public.multiplayer_current_season_window())
         from jsonb_array_elements($1::text::jsonb) with ordinality as seat(player, n)`,
        [JSON.stringify(players.map((id) => ({ id, name: seasonNameOf(id) }))), crypto.randomUUID(), code])
    }
    const seasonBoardNameOf = async (user: string) => {
      const rows = await sql.unsafe(
        `select display_name from public.multiplayer_season_ranking(100, null, 0) where user_id = $1::uuid`, [user])
      return rows.length === 0 ? null : String(rows[0].display_name)
    }
    // The reset of the panel: its target gets its first result in the step, and the admin has the e-mail.
    const panelTarget = crypto.randomUUID()
    const panelAdmin = crypto.randomUUID()
    const panelAdminEmail = `admin-${panelAdmin.slice(0, 8)}@example.invalid`
    /** A refresh that stores: it waits for the refresh of pg_cron (every minute here) instead of giving way to it. */
    const refreshSeasonCache = async (tx: SqlTx) => {
      await tx.unsafe(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [SEASON_CACHE_LOCK])
      await tx.unsafe(`select public.refresh_multiplayer_profile_season_cache()`)
    }

    const step = (name: string, run: () => Promise<void>) =>
      t.step(name, async () => {
        try {
          await run()
        } finally {
          await closeOpenTransactions()
        }
      })

    try {
      await sql.unsafe(`insert into auth.users (id) select jsonb_array_elements_text($1::text::jsonb)::uuid`, [JSON.stringify([...users, ...seasonUsers, panelTarget])])
      await sql.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2)`, [panelAdmin, panelAdminEmail])
      // A settled edition: its stored rows answer for 10 minutes.
      await sql.unsafe(
        `insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, settled_at)
         values ($1, now() - interval '3 days', now() - interval '1 day', now() - interval '3 days', now() - interval '20 hours')`,
        [EVENT_ID])
      // One room with the five players.
      await sql.unsafe(
        `insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank,
           engine_version, server_verified, human_count, season_started_at, weekend_event_id)
         select $2::uuid, 'CACHEROOM', 'weekend', seat.user_id::uuid, 'Cache ' || seat.n, seat.n,
           7, true, 5, now() - interval '2 days', $3
         from jsonb_array_elements_text($1::text::jsonb) with ordinality as seat(user_id, n)`,
        [JSON.stringify(users), crypto.randomUUID(), EVENT_ID])

      await step('the edition is scored and stored with the five names', async () => {
        const ranking = await readRanking(reader)
        assertEquals(namesByUser(ranking), users.map((user) => `${user} ${nameOf(user)}`).sort())
        assertEquals(namesByUser(await storedRanking() ?? []), namesByUser(ranking))
      })

      await step('a name reset waits for a scoring that is being stored, then deletes its rows', async () => {
        await expireStored()
        // The reader scores the edition (old names) and has not committed yet.
        const scoring = await openTransaction(reader, 'scoring', readRanking)
        assert(scoring.value.some((row) => row.display_name === nameOf(renamedLate)))
        const reset = Promise.resolve(changer.unsafe(
          `select public.admin_reset_display_name($1::uuid, $2::uuid) as name`, [renamedLate, stays]))
        await changeIsWaiting('name reset')
        await scoring.commit()
        const [{ name }] = await within(reset, 'name reset')
        // The rows the scoring stored, with the old name, went with the reset.
        assertEquals(await storedRanking(), null)
        const ranking = await readRanking(reader)
        assertEquals(ranking.find((row) => row.user_id === renamedLate)?.display_name, name)
        assert(!JSON.stringify(await storedRanking()).includes(nameOf(renamedLate)))
      })

      await step('a scoring during a name reset that has not committed answers at once and stores nothing', async () => {
        await expireStored()
        const reset = await openTransaction(changer, 'name reset', async (tx) => {
          const [{ name }] = await tx.unsafe(
            `select public.admin_reset_display_name($1::uuid, $2::uuid) as name`, [renamedEarly, stays])
          return String(name)
        })
        // The reset is not committed: the player still has the old name, and the call does not wait.
        const before = await within(readRanking(reader), 'scoring during a name reset')
        assertEquals(before.find((row) => row.user_id === renamedEarly)?.display_name, nameOf(renamedEarly))
        await reset.commit()
        // Nothing scored before the commit was stored after it.
        assertEquals(await storedRanking(), null)
        const after = await readRanking(reader)
        assertEquals(after.find((row) => row.user_id === renamedEarly)?.display_name, reset.value)
        assert(!JSON.stringify(await storedRanking()).includes(nameOf(renamedEarly)))
      })

      await step('a scoring during an account deletion that has not committed answers at once and stores nothing', async () => {
        await expireStored()
        const deletion = await openTransaction(changer, 'account deletion', async (tx) => {
          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [deletedEarly])
        })
        const before = await within(readRanking(reader), 'scoring during an account deletion')
        assert(before.some((row) => row.user_id === deletedEarly))
        await deletion.commit()
        assertEquals(await storedRanking(), null)
        const after = await readRanking(reader)
        assert(!after.some((row) => row.user_id === deletedEarly))
        assertEquals(after.length, 4)
        assert(!JSON.stringify(await storedRanking()).includes(deletedEarly))
      })

      await step('an account deletion waits for a scoring that is being stored, then deletes its rows', async () => {
        await expireStored()
        const scoring = await openTransaction(reader, 'scoring', readRanking)
        assert(scoring.value.some((row) => row.user_id === deletedLate))
        const deletion = Promise.resolve(changer.unsafe(`delete from auth.users where id = $1::uuid`, [deletedLate]))
        await changeIsWaiting('account deletion')
        await scoring.commit()
        await within(deletion, 'account deletion')
        // The rows the scoring stored, with the account, went with the deletion.
        assertEquals(await storedRanking(), null)
        const after = await readRanking(reader)
        assertEquals(after.map((row) => row.user_id).sort(), [renamedLate, renamedEarly, stays].sort())
        assertEquals(after.map((row) => row.rank), [1, 2, 3])
        const stored = JSON.stringify(await storedRanking())
        assert(!stored.includes(deletedLate) && !stored.includes(nameOf(deletedLate)))
      })

      await step('a name reset waits for a refresh of the season cache that is storing the first row of the account, then renames it', async () => {
        // The results of the season are written in the transaction of the refresh: no earlier
        // refresh saw them, so this one stores the first cache row of each account, which takes a
        // key lock on its profile. A reset that locked the profile before the lock of the cache
        // would wait for that row, not for the lock.
        const refresh = await openTransaction(reader, 'season cache refresh', async (tx) => {
          await playSeasonRoom(tx, 'CACHESEASON', seasonUsers)
          await refreshSeasonCache(tx)
          return await seasonCache(tx)
        })
        assertEquals(namesByUser(refresh.value), seasonUsers.map((user) => `${user} ${seasonNameOf(user)}`).sort())
        const reset = Promise.resolve(changer.unsafe(
          `select public.admin_reset_display_name($1::uuid, $2::uuid) as name`, [seasonLate, stays]))
        await changeIsWaiting('name reset', SEASON_CACHE_LOCK)
        await refresh.commit()
        const [{ name }] = await within(reset, 'name reset')
        // The row the refresh stored, with the old name, has the new one, and no refresh ran for it.
        const stored = await seasonCache(sql)
        assertEquals(namesByUser(stored), seasonUsers.map((user) => `${user} ${user === seasonLate ? name : seasonNameOf(user)}`).sort())
        assertEquals(stored.map((row) => `${row.user_id} ${row.rank}`), refresh.value.map((row) => `${row.user_id} ${row.rank}`))
        assertEquals(await seasonBoardNameOf(seasonLate), name)
        assertEquals(await seasonBoardNameOf(seasonStays), seasonNameOf(seasonStays))
      })

      await step('a result that commits while the season cache is being refreshed is stored by the next refresh', async () => {
        const roomsBefore = (await seasonCacheOf(seasonEarly))!.rooms
        const refresh = await openTransaction(reader, 'season cache refresh', async (tx) => {
          const [{ pid }] = await tx.unsafe(`select pg_backend_pid() as pid`)
          await tx.unsafe(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [SEASON_CACHE_LOCK])
          // The refresh has a new row to store for this player and waits for whoever holds the old
          // one: by then it has read the results.
          const cacheRow = await openTransaction(changer, 'cache row', async (holder) =>
            await holder.unsafe(`select 1 from public.multiplayer_profile_season_cache where user_id = $1::uuid for update`, [seasonStays]))
          await playSeasonRoom(tx, 'CACHEBEFORE', [seasonStays])
          const running = Promise.resolve(tx.unsafe(`select public.refresh_multiplayer_profile_season_cache()`))
          await untilWaiting(
            'season cache refresh: it did not wait for the cache row',
            `select (cardinality(pg_blocking_pids($1::integer)) > 0)::integer as waiting`,
            Number(pid))
          await playSeasonRoom(sql, 'CACHEDURING', [seasonEarly])
          await cacheRow.commit()
          await running
          return await seasonCache(tx)
        })
        assertEquals(refresh.value.find((row) => row.user_id === seasonEarly)?.rooms, roomsBefore)
        await refresh.commit()
        await reader.begin(refreshSeasonCache)
        assertEquals((await seasonCacheOf(seasonEarly))?.rooms, roomsBefore + 1)
      })

      await step('a refresh of the season cache during a name reset that has not committed stores nothing', async () => {
        const reset = await openTransaction(changer, 'name reset', async (tx) => {
          const [{ name }] = await tx.unsafe(
            `select public.admin_reset_display_name($1::uuid, $2::uuid) as name`, [seasonEarly, stays])
          return String(name)
        })
        // From here to the commit of the reset nothing can store: the reset holds the lock.
        const before = await seasonCache(sql)
        assertEquals(before.find((row) => row.user_id === seasonEarly)?.display_name, seasonNameOf(seasonEarly))
        // A new result, so that the refresh is held back by the lock and not by having nothing to do.
        await playSeasonRoom(sql, 'CACHERESET', [seasonStays])
        await within(reader.unsafe(`select public.refresh_multiplayer_profile_season_cache()`), 'refresh during a name reset')
        assertEquals(await seasonCache(sql), before)
        await reset.commit()
        // The reset itself wrote the name: no refresh ran between its commit and this read.
        const after = await seasonCache(sql)
        assertEquals(after.find((row) => row.user_id === seasonEarly)?.display_name, reset.value)
        assertEquals(await seasonBoardNameOf(seasonEarly), reset.value)
        // The next refresh reads the renamed results and keeps it.
        await reader.begin(refreshSeasonCache)
        const refreshed = await seasonCache(sql)
        assertEquals(refreshed.find((row) => row.user_id === seasonEarly)?.display_name, reset.value)
        assertEquals(refreshed.find((row) => row.user_id === seasonStays)?.display_name, seasonNameOf(seasonStays))
        assertEquals(
          refreshed.find((row) => row.user_id === seasonStays)?.rooms,
          before.find((row) => row.user_id === seasonStays)!.rooms + 1)
        assert(!JSON.stringify(refreshed).includes(seasonNameOf(seasonEarly)))
      })

      await step('a name reset of the panel waits for the refresh on the same lock, before it locks the profile', async () => {
        const cachedName = async (client: SqlTx) => {
          const rows = await client.unsafe(
            `select current_season ->> 'display_name' as display_name from public.multiplayer_profile_season_cache where user_id = $1::uuid`,
            [panelTarget])
          return rows.length === 0 ? null : String(rows[0].display_name)
        }
        // As above: the refresh stores the first cache row of the account and holds its profile row.
        const refresh = await openTransaction(reader, 'season cache refresh', async (tx) => {
          await tx.unsafe(
            `insert into public.multiplayer_results (room_id, room_code, competition, user_id, display_name, final_rank,
               engine_version, server_verified, human_count, season_started_at)
             values ($2::uuid, 'CACHEPANEL', 'brasileirao2026', $1::uuid, 'Season Panel', 1,
               7, true, 4, (select season_start from public.multiplayer_current_season_window()))`,
            [panelTarget, crypto.randomUUID()])
          await refreshSeasonCache(tx)
          return await cachedName(tx)
        })
        assertEquals(refresh.value, 'Season Panel')
        const reset = Promise.resolve(changer.unsafe(
          `select public.moderation_reset_name($1::uuid, true, $2, 'display_name', $3::uuid, null, null) ->> 'display_name' as name`,
          [panelAdmin, panelAdminEmail, panelTarget]))
        await changeIsWaiting('name reset of the panel', SEASON_CACHE_LOCK)
        await refresh.commit()
        const [{ name }] = await within(reset, 'name reset of the panel')
        assert(/^Jogador[0-9A-F]{16}$/.test(String(name)))
        assertEquals(await cachedName(sql), name)
        assertEquals(await seasonBoardNameOf(panelTarget), name)
      })
    } finally {
      // The results go with their accounts (and so do their season cache rows and the log of the
      // panel reset), and the stored ranking with its edition.
      await sql.unsafe(`delete from auth.users where id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`, [JSON.stringify([...users, ...seasonUsers, panelTarget, panelAdmin])])
      await sql.unsafe(`delete from public.weekend_league_events where id = $1`, [EVENT_ID])
      for (const client of [reader, changer, sql]) await (client as unknown as { end(): Promise<void> }).end()
    }
  },
})
