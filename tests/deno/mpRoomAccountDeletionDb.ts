// The deletion queue of the Durable Object rooms (migration 0255) against the db:verify database:
// the trigger on auth.users that queues (room, account) before the 0246 cascade, the enqueue the
// effect sink calls for a seat effect whose account is gone, the claim and done of mp-api's cron
// (workers/mp-api/src/roomDeletions.ts, with a fake room), and ticket preparation
// (workers/mp-api/src/roomTicketClaims.ts), each as the role it deploys with.
//
// Run by scripts/verify-migrations.mjs with the other mp-api suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomAccountDeletionDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Steps using a single connection run in a rolled-back transaction. now() is the start of that
// transaction on the database's clock: every fixture time below is read from the database.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { deliverAccountDeletions, subscribeRoomAccount, type RoomDeletionStub } from '../../workers/mp-api/src/roomDeletions.ts'
import { applyRoomEffect, type EffectSql } from '../../workers/mp-api/src/roomEffects.ts'
import { readRoomTicket, ROOM_TICKET_QUERY } from '../../workers/mp-api/src/roomTicketClaims.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const CLAIM = 'public.mp_room_account_deletion_claim(integer)'
const DONE = 'public.mp_room_account_deletion_done(uuid,uuid)'
const ENQUEUE = 'public.mp_room_account_deletion_enqueue(uuid,uuid)'
const EXISTS = 'public.mp_room_account_exists(uuid)'
const SUBSCRIBE = 'public.mp_room_account_subscribe(uuid,uuid)'
const PREPARE = 'public.mp_room_prepare_ticket(uuid,text)'
const TRIGGER = 'public.mp_room_queue_account_deletion()'

class Rollback extends Error {}

async function end(sql: SqlClient): Promise<void> {
  await (sql as unknown as { end(): Promise<void> }).end()
}

async function inRollback(sql: SqlClient, fn: (tx: SqlTx) => Promise<void>): Promise<void> {
  try {
    await sql.begin(async (tx) => {
      // The queue is one table for every room: a step starts from an empty one.
      await tx.unsafe('delete from public.mp_room_account_deletions')
      await fn(tx)
      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }
}

/** The session of a deployed mp-api role (0243, 0246): the role and an empty search_path. */
async function asRole(tx: SqlTx, role: 'mp_api_writer' | 'mp_api_reader'): Promise<void> {
  await tx.unsafe(`grant ${role} to current_user`)
  await tx.unsafe(`set local role ${role}`)
  await tx.unsafe(`set local search_path = ''`)
}

async function asOwner(tx: SqlTx): Promise<void> {
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
}

type Savepoints = { savepoint<T>(fn: (sp: SqlTx) => Promise<T>): Promise<T> }

/** mp-api's client inside the test's transaction: each statement in a savepoint, as each runs alone in production. */
function client(tx: SqlTx) {
  const savepoints = tx as unknown as Savepoints
  const sql: EffectSql = {
    unsafe: (query, params) => savepoints.savepoint((sp) => Promise.resolve(sp.unsafe(query, params))),
    begin: (fn) => savepoints.savepoint(fn),
  }
  return { sql, close: async () => {} }
}

async function createUser(tx: SqlTx): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, `room-deletion-${id.slice(0, 8)}@example.test`])
  return id
}

function code(): string {
  return `D${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

type Member = { user: string; active: boolean }

/** A directory room (0246) written by the owner, with its host and member rows. */
async function directoryRoom(tx: SqlTx, members: Member[], options: { host?: string | null; status?: string } = {}): Promise<{ id: string; code: string }> {
  const id = crypto.randomUUID()
  const roomCode = code()
  await tx.unsafe(`
    insert into public.multiplayer_room_directory (room_id, code, host_user_id, client_request_id, status, human_count)
    values ($1::uuid, $2, $3::uuid, case when $3::uuid is null then null else 'req-' || $2 end, $4, 1)`,
  [id, roomCode, options.host ?? null, options.status ?? 'live'])
  for (const member of members) {
    await tx.unsafe(`
      insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq, joined_at, left_at)
      values ($1::uuid, $2::uuid, $3, $4, 2, now(), case when $4 then null else now() end)`,
    [id, member.user, crypto.randomUUID(), member.active])
  }
  return { id, code: roomCode }
}

async function subscribe(tx: SqlTx, roomId: string, userId: string) {
  return await subscribeRoomAccount(client(tx).sql, roomId, userId)
}

function refusedTicket(outcome: 'account-deleted' | 'room-not-in-directory') {
  return [{
    outcome, display_name: null, is_member: null, is_admin: null, is_moderator: null,
    chat_banned: null, chat_ban_until_ms: null, auth_version: null,
    hosts_directory_room: null, directory_joined: null, legacy_joined: null,
  }]
}

async function queue(tx: SqlTx): Promise<Array<{ room: string; user: string; attempts: number }>> {
  const rows = await tx.unsafe(`
    select room_id::text as room, user_id::text as user, attempts
    from public.mp_room_account_deletions order by room_id, user_id`)
  return rows.map((row) => ({ room: String(row.room), user: String(row.user), attempts: Number(row.attempts) }))
}

const pairs = (list: Array<[string, string]>) => list.map(([room, user]) => ({ room, user, attempts: 0 })).sort((a, b) => a.room.localeCompare(b.room) || a.user.localeCompare(b.user))

/** Rooms that record what they were told and answer `answer`. */
function fakeRooms(answer: (code: string) => unknown = () => true) {
  const asked: Array<{ code: string; userId: string }> = []
  const room = (code: string): RoomDeletionStub => ({
    accountDeleted: async (userId: string) => {
      asked.push({ code, userId })
      return answer(code)
    },
  })
  return { room, asked }
}

Deno.test({
  name: 'mp room deletion queue (0255)',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('grants: definers with an empty search_path; the cron and the sink for the writer, the account check for the reader', async () => {
        const rows = await sql.unsafe(`
          select p.oid::regprocedure::text as name, p.prosecdef as definer, p.proconfig as config,
            has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
            has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
            has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
            has_function_privilege('service_role', p.oid, 'execute') as service,
            exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
          from pg_proc p where p.oid = any($1::text[]::regprocedure[]) order by 1`, [[CLAIM, DONE, ENQUEUE, EXISTS, TRIGGER]])
        const closed = { definer: true, config: ['search_path=""'], anon: false, authenticated: false, public: false }
        assertEquals([...rows], [
          { name: 'mp_room_account_deletion_claim(integer)', ...closed, reader: false, writer: true, service: true },
          { name: 'mp_room_account_deletion_done(uuid,uuid)', ...closed, reader: false, writer: true, service: true },
          { name: 'mp_room_account_deletion_enqueue(uuid,uuid)', ...closed, reader: false, writer: true, service: true },
          { name: 'mp_room_account_exists(uuid)', ...closed, reader: true, writer: false, service: true },
          // The trigger runs for whoever deletes the account; nobody calls it.
          { name: 'mp_room_queue_account_deletion()', ...closed, reader: false, writer: false, service: false },
        ])
        const [table] = await sql.unsafe(`
          select c.relrowsecurity as rls,
            (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies,
            has_table_privilege('mp_api_writer', c.oid, 'select, insert, update, delete, truncate, references, trigger') as writer,
            has_table_privilege('mp_api_reader', c.oid, 'select, insert, update, delete, truncate, references, trigger') as reader,
            has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger') as anon,
            has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger') as authenticated,
            has_table_privilege('service_role', c.oid, 'select, insert, update, delete') as service,
            exists (select 1 from aclexplode(c.relacl) acl where acl.grantee = 0) as public
          from pg_class c where c.oid = 'public.mp_room_account_deletions'::regclass`)
        assertEquals(table, { rls: true, policies: 0, writer: false, reader: false, anon: false, authenticated: false, service: true, public: false })
        const [trigger] = await sql.unsafe(`
          select t.tgenabled::text as enabled, (t.tgtype & 2) <> 0 as before, (t.tgtype & 8) <> 0 as on_delete, (t.tgtype & 1) <> 0 as per_row
          from pg_trigger t where t.tgrelid = 'auth.users'::regclass and t.tgname = 'mp_room_queue_account_deletion_before_auth_delete'`)
        assertEquals(trigger, { enabled: 'O', before: true, on_delete: true, per_row: true })
        // The trigger and the cascade look member rows up by account.
        const [index] = await sql.unsafe(`select indexdef from pg_indexes where indexname = 'multiplayer_room_members_user_idx'`)
        assertEquals(index?.indexdef, 'CREATE INDEX multiplayer_room_members_user_idx ON public.multiplayer_room_members USING btree (user_id)')
      })

      await t.step('grants: only the writer and service can enroll an account; the subscription table stays private', async () => {
        for (const [signature, returnsSet] of [[SUBSCRIBE, false], [PREPARE, true]] as const) {
          const [fn] = await sql.unsafe(`
            select p.prosecdef as definer, p.proconfig as config, p.provolatile::text as volatility,
              p.proretset as returns_set, p.prorettype = 'text'::regtype as returns_text,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
              has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
              has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
              has_function_privilege('service_role', p.oid, 'execute') as service,
              (select count(*)::int from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
                where acl.grantee not in (p.proowner, 'mp_api_writer'::regrole, 'service_role'::regrole)) as other_grants
            from pg_proc p where p.oid = $1::text::regprocedure`, [signature])
          assertEquals(fn, {
            definer: true, config: ['search_path=""'], volatility: 'v', returns_set: returnsSet, returns_text: !returnsSet,
            anon: false, authenticated: false, reader: false, writer: true, service: true, other_grants: 0,
          }, signature)
        }
        for (const role of ['mp_api_reader', 'anon', 'authenticated']) {
          await assertRejects(() => inRollback(sql, async (tx) => {
            await tx.unsafe('grant mp_api_reader to current_user')
            await tx.unsafe(`set local role ${role}`)
            await tx.unsafe(ROOM_TICKET_QUERY, [crypto.randomUUID(), code()])
          }), Error, 'permission denied for function mp_room_prepare_ticket', role)
        }
        const [table] = await sql.unsafe(`
          select c.relrowsecurity as rls,
            (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
            (select count(*)::int from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) acl
              where acl.grantee <> c.relowner) as non_owner_grants,
            (select count(*)::int from unnest(array['anon', 'authenticated', 'mp_api_reader', 'mp_api_writer', 'service_role']) roles(name)
              where has_table_privilege(roles.name, c.oid, 'select, insert, update, delete, truncate, references, trigger')
                or has_any_column_privilege(roles.name, c.oid, 'select, insert, update, references')) as roles_with_access
          from pg_class c where c.oid = 'public.mp_room_account_subscriptions'::regclass`)
        assertEquals(table, { rls: true, policies: 0, non_owner_grants: 0, roles_with_access: 0 })
        const [index] = await sql.unsafe(`select indexdef from pg_indexes where indexname = 'mp_room_account_subscriptions_user_idx'`)
        assertEquals(index?.indexdef, 'CREATE INDEX mp_room_account_subscriptions_user_idx ON public.mp_room_account_subscriptions USING btree (user_id)')
      })

      await t.step('the deletion queues every directory room the account sat in or hosts, before the cascade', async () => {
        await inRollback(sql, async (tx) => {
          const ana = await createUser(tx)
          const bia = await createUser(tx)
          const quiet = await createUser(tx)
          const seated = await directoryRoom(tx, [{ user: ana, active: true }, { user: bia, active: true }])
          const left = await directoryRoom(tx, [{ user: ana, active: false }])
          // Ana created it; her seat_claimed has not reached the directory yet.
          const hosted = await directoryRoom(tx, [], { host: ana, status: 'lobby' })
          const finished = await directoryRoom(tx, [{ user: ana, active: false }], { status: 'finished' })
          const both = await directoryRoom(tx, [{ user: ana, active: true }], { host: ana })
          const others = await directoryRoom(tx, [{ user: bia, active: true }], { host: bia })

          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [ana])
          assertEquals(await queue(tx), pairs([[seated.id, ana], [left.id, ana], [hosted.id, ana], [finished.id, ana], [both.id, ana]]))
          // The 0246 cascade ran after the trigger read the rows: no member row of Ana is left.
          assertEquals((await tx.unsafe(`select count(*)::int as n from public.multiplayer_room_members where user_id = $1::uuid`, [ana]))[0].n, 0)
          assertEquals((await tx.unsafe(`select count(*)::int as n from public.multiplayer_room_members where user_id = $1::uuid`, [bia]))[0].n, 2)

          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [bia])
          assertEquals(await queue(tx), pairs([[seated.id, ana], [left.id, ana], [hosted.id, ana], [finished.id, ana], [both.id, ana], [seated.id, bia], [others.id, bia]]))
          // An account with no room queues nothing.
          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [quiet])
          assertEquals((await queue(tx)).length, 7)
          // Deleting a directory row takes its queue rows with it.
          await tx.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [seated.id])
          assertEquals((await queue(tx)).length, 5)
        })
      })

      await t.step('a seatless subscriber is queued once; the active control stays subscribed and both FKs cascade', async () => {
        await inRollback(sql, async (tx) => {
          const reporter = await createUser(tx)
          const active = await createUser(tx)
          const room = await directoryRoom(tx, [{ user: active, active: true }], { host: active })
          const removed = await directoryRoom(tx, [])
          const missing = crypto.randomUUID()
          const subscriptions = async () => [...await tx.unsafe(`
            select room_id::text as room, user_id::text as account
            from public.mp_room_account_subscriptions where room_id in ($1::uuid, $2::uuid)
            order by room_id, user_id`, [room.id, removed.id])]

          await asRole(tx, 'mp_api_writer')
          assertEquals(await subscribe(tx, missing, reporter), 'room-not-in-directory')
          assertEquals(await subscribe(tx, room.id, missing), 'account-deleted')
          assertEquals(await subscribe(tx, room.id, reporter), 'subscribed')
          assertEquals(await subscribe(tx, room.id, reporter), 'subscribed')
          assertEquals(await subscribe(tx, removed.id, reporter), 'subscribed')
          assertEquals(await subscribe(tx, room.id, active), 'subscribed')
          await asOwner(tx)
          assertEquals((await subscriptions()).length, 3)
          const [membership] = await tx.unsafe(`
            select exists (select 1 from public.multiplayer_room_members where user_id = $1::uuid) as member`, [reporter])
          assertEquals(membership.member, false)
          assertEquals(await queue(tx), [])

          await tx.unsafe('delete from public.multiplayer_room_directory where room_id = $1::uuid', [removed.id])
          assertEquals((await subscriptions()).length, 2)
          await tx.unsafe('delete from auth.users where id = $1::uuid', [reporter])
          assertEquals(await queue(tx), pairs([[room.id, reporter]]))
          assertEquals(await subscriptions(), [{ room: room.id, account: active }])
          await asRole(tx, 'mp_api_writer')
          assertEquals(await subscribe(tx, room.id, reporter), 'account-deleted')
          assertEquals(await subscribe(tx, removed.id, active), 'room-not-in-directory')
          await asOwner(tx)
          assertEquals(await queue(tx), pairs([[room.id, reporter]]))
          assertEquals(await subscriptions(), [{ room: room.id, account: active }])

          // Active was a host, member and subscriber in the same room: those paths still queue one pair.
          await tx.unsafe('delete from auth.users where id = $1::uuid', [active])
          assertEquals(await queue(tx), pairs([[room.id, reporter], [room.id, active]]))
          assertEquals(await subscriptions(), [])
        })
      })

      await t.step('a seat effect that waited in the outbox while mp-api was down finds the account gone and queues its room', async () => {
        await inRollback(sql, async (tx) => {
          const host = await createUser(tx)
          const ana = await createUser(tx)
          const room = await directoryRoom(tx, [{ user: host, active: true }], { host })
          // Ana sat down while mp-api was down: her seat_claimed waits in the room. She deletes her
          // account: no member row names the room, the trigger queues nothing for her.
          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [ana])
          assertEquals(await queue(tx), [])
          // mp-api is back: the room's outbox delivers the seat effect.
          await asRole(tx, 'mp_api_writer')
          const logs: Record<string, unknown>[] = []
          const db = client(tx)
          const id = `${room.id}:4`
          const answer = await applyRoomEffect(
            { id, seq: 4, kind: 'seat_claimed', attempt: 7, roomCode: room.code, effect: { id, kind: 'seat_claimed', roomId: room.id, userId: ana, seatId: crypto.randomUUID() } },
            { openDb: () => db, log: (line) => logs.push(line) },
          )
          assertEquals(answer, { status: 'answered', ok: true })
          assertEquals(logs.map((line) => line.outcome), ['account-gone'])
          await asOwner(tx)
          assertEquals(await queue(tx), pairs([[room.id, ana]]))
          assertEquals((await tx.unsafe(`select count(*)::int as n from public.multiplayer_room_members where room_id = $1::uuid`, [room.id]))[0].n, 1)

          // The cron tells the room by its code, and the row goes once the room took it.
          await asRole(tx, 'mp_api_writer')
          const rooms = fakeRooms()
          const runLogs: Record<string, unknown>[] = []
          const run = await deliverAccountDeletions({ openDb: () => db, room: rooms.room, log: (line) => runLogs.push(line) })
          assertEquals(run, { outcome: 'delivered', claimed: 1, delivered: 1, failed: 0 })
          assertEquals(rooms.asked, [{ code: room.code, userId: ana }])
          await asOwner(tx)
          assertEquals(await queue(tx), [])
          // The next minute: nothing to claim, nothing said.
          await asRole(tx, 'mp_api_writer')
          const idle = await deliverAccountDeletions({ openDb: () => db, room: rooms.room, log: (line) => runLogs.push(line) })
          assertEquals(idle.outcome, 'idle')
          assertEquals(rooms.asked.length, 1)
          assertEquals(runLogs.length, 1)
          assert(!JSON.stringify(runLogs).includes(ana) && !JSON.stringify(runLogs).includes(room.code))
        })
      })

      await t.step('enqueue: only an account that does not exist, only a room the directory has; a repeat is due at once', async () => {
        await inRollback(sql, async (tx) => {
          const ana = await createUser(tx)
          const room = await directoryRoom(tx, [{ user: ana, active: true }])
          const gone = crypto.randomUUID()
          await asRole(tx, 'mp_api_writer')
          const enqueue = async (roomId: string | null, userId: string | null) =>
            (await tx.unsafe(`select public.mp_room_account_deletion_enqueue($1::uuid, $2::uuid) as queued`, [roomId, userId]))[0].queued
          // A live account is never queued: the sink cannot make a room drop it.
          assertEquals(await enqueue(room.id, ana), false)
          assertEquals(await enqueue(crypto.randomUUID(), gone), false)
          assertEquals(await enqueue(null, gone), false)
          assertEquals(await enqueue(room.id, null), false)
          assertEquals(await enqueue(room.id, gone), true)
          await asOwner(tx)
          assertEquals(await queue(tx), pairs([[room.id, gone]]))
          // A row whose next attempt is an hour away becomes due again with a new answer.
          await tx.unsafe(`update public.mp_room_account_deletions set next_at = now() + interval '1 hour', attempts = 3`)
          await asRole(tx, 'mp_api_writer')
          assertEquals(await enqueue(room.id, gone), true)
          await asOwner(tx)
          const [row] = await tx.unsafe(`select attempts, next_at <= now() as due from public.mp_room_account_deletions`)
          assertEquals(row, { attempts: 3, due: true })
          assertEquals((await queue(tx)).length, 1)
        })
      })

      await t.step('claim: due rows only, at most 100, each pushed back 1 min doubling to 1 h; done deletes one pair', async () => {
        await inRollback(sql, async (tx) => {
          const room = await directoryRoom(tx, [])
          const users = Array.from({ length: 130 }, () => crypto.randomUUID())
          await tx.unsafe(`
            insert into public.mp_room_account_deletions (room_id, user_id)
            select $1::uuid, u::uuid from unnest($2::text[]) u`, [room.id, users])
          await asRole(tx, 'mp_api_writer')
          const claim = async (limit: number | null) => [...await tx.unsafe(`
            select claimed.room_id::text as room, claimed.code, claimed.user_id::text as user, claimed.attempts
            from public.mp_room_account_deletion_claim($1::integer) claimed`, [limit])]
          assertEquals(await claim(0), [])
          assertEquals(await claim(-5), [])
          assertEquals(await claim(null), [])
          const first = await claim(1000)
          assertEquals(first.length, 100)
          assert(first.every((row) => row.room === room.id && row.code === room.code && row.attempts === 1))
          // The rest; then nothing is due.
          assertEquals((await claim(100)).length, 30)
          assertEquals(await claim(100), [])
          await asOwner(tx)
          const waits = async () => [...new Set((await tx.unsafe(`
            select round(extract(epoch from next_at - now()))::int as wait from public.mp_room_account_deletions`)).map((row) => Number(row.wait)))]
          assertEquals(await waits(), [60])
          // Attempt after attempt: 2, 4, 8, 16, 32 min, then an hour, and never dropped.
          const seen: number[] = []
          for (let attempt = 2; attempt <= 9; attempt += 1) {
            await tx.unsafe(`update public.mp_room_account_deletions set next_at = now()`)
            await asRole(tx, 'mp_api_writer')
            const rows = await claim(100)
            await asOwner(tx)
            assertEquals(rows.length, 100)
            assertEquals(new Set(rows.map((row) => row.attempts)), new Set([attempt]))
            await tx.unsafe(`update public.mp_room_account_deletions set next_at = now() where attempts < $1`, [attempt])
            await asRole(tx, 'mp_api_writer')
            await claim(100)
            await asOwner(tx)
            seen.push(...await waits())
          }
          assertEquals(seen, [120, 240, 480, 960, 1920, 3600, 3600, 3600])
          assertEquals((await queue(tx)).length, 130)
          await asRole(tx, 'mp_api_writer')
          const done = async (roomId: string, userId: string) =>
            (await tx.unsafe(`select public.mp_room_account_deletion_done($1::uuid, $2::uuid) as done`, [roomId, userId]))[0].done
          assertEquals(await done(room.id, users[0]), true)
          assertEquals(await done(room.id, users[0]), false)
          assertEquals(await done(crypto.randomUUID(), users[1]), false)
          await asOwner(tx)
          assertEquals((await queue(tx)).length, 129)
        })
      })

      await t.step('the cron keeps a row the room did not take, and its next attempt waits', async () => {
        await inRollback(sql, async (tx) => {
          const took = await directoryRoom(tx, [])
          const refused = await directoryRoom(tx, [])
          const ana = crypto.randomUUID()
          await tx.unsafe(`insert into public.mp_room_account_deletions (room_id, user_id) values ($1::uuid, $3::uuid), ($2::uuid, $3::uuid)`, [took.id, refused.id, ana])
          await asRole(tx, 'mp_api_writer')
          const rooms = fakeRooms((roomCode) => roomCode === took.code)
          const logs: Record<string, unknown>[] = []
          const run = await deliverAccountDeletions({ openDb: () => client(tx), room: rooms.room, log: (line) => logs.push(line) })
          assertEquals(run, { outcome: 'delivered', claimed: 2, delivered: 1, failed: 1 })
          assertEquals(logs.map((line) => line.errors), [{ refused: 1 }])
          await asOwner(tx)
          assertEquals(await queue(tx), [{ room: refused.id, user: ana, attempts: 1 }])
          // Not due before its minute: the next run asks nothing.
          await asRole(tx, 'mp_api_writer')
          await deliverAccountDeletions({ openDb: () => client(tx), room: rooms.room, log: () => {} })
          assertEquals(rooms.asked.length, 2)
        })
      })

      await t.step('ticket refusals are one null-payload row, with account deletion taking precedence', async () => {
        await inRollback(sql, async (tx) => {
          const live = await createUser(tx)
          const deleted = await createUser(tx)
          const room = await directoryRoom(tx, [])
          const absent = crypto.randomUUID()
          const missingCode = code()
          await tx.unsafe('delete from auth.users where id = $1::uuid', [deleted])
          await asRole(tx, 'mp_api_writer')
          for (const [userId, roomCode, outcome] of [
            [live, missingCode, 'room-not-in-directory'],
            [deleted, room.code, 'account-deleted'],
            [absent, room.code, 'account-deleted'],
            [absent, missingCode, 'account-deleted'],
          ] as const) {
            assertEquals([...await tx.unsafe(ROOM_TICKET_QUERY, [userId, roomCode])], refusedTicket(outcome))
            assertEquals(await readRoomTicket(tx, userId, roomCode), { outcome })
          }
          await asOwner(tx)
          const [row] = await tx.unsafe(`select count(*)::int as links from public.mp_room_account_subscriptions
            where room_id = $1::uuid or user_id = any($2::uuid[])`, [room.id, [live, deleted, absent]])
          assertEquals(row.links, 0)
          assertEquals(await queue(tx), [])
        })
      })
    } finally {
      await end(sql)
    }
  },
})

Deno.test({
  name: 'mp room ticket preparation: overlapping deletes serialize at READ COMMITTED',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const a = connectSettlementSql(url as string, 1)
    const b = connectSettlementSql(url as string, 1)
    try {
      for (const order of ['ticket before account delete', 'account delete first', 'ticket before directory delete', 'directory delete first'] as const) {
        await t.step(order, async () => {
          let user: string | undefined
          let room: string | undefined
          let contender: Promise<unknown> | undefined
          try {
            // Committed fixtures, so both connections see the same account and directory room.
            const accountId = user = await createUser(a)
            const candidate = await directoryRoom(a, [])
            const roomId = room = candidate.id
            const [{ pid }] = await b.unsafe('select pg_backend_pid() as pid')
            const deleteAccount = (tx: SqlTx) => tx.unsafe('delete from auth.users where id = $1::uuid', [accountId])
            const deleteRoom = (tx: SqlTx) => tx.unsafe('delete from public.multiplayer_room_directory where room_id = $1::uuid', [roomId])
            const prepare = async (tx: SqlTx) => [...await tx.unsafe(ROOM_TICKET_QUERY, [accountId, candidate.code])]
            const ticketFirst = order === 'ticket before account delete' || order === 'ticket before directory delete'
            await a.begin(async (holder) => {
              await holder.unsafe('set transaction isolation level read committed')
              if (ticketFirst) {
                await asRole(holder, 'mp_api_writer')
                const first = await prepare(holder)
                assertEquals(first.map((row) => row.outcome), ['subscribed'])
                assertEquals(await prepare(holder), first)
                await asOwner(holder)
                const [row] = await holder.unsafe(`select count(*)::int as links from public.mp_room_account_subscriptions
                  where room_id = $1::uuid and user_id = $2::uuid`, [roomId, accountId])
                assertEquals(row.links, 1, 'a repeat leaves only one enrollment')
              } else if (order === 'account delete first') {
                await deleteAccount(holder)
              } else {
                await deleteRoom(holder)
              }

              const attempt = contender = Promise.resolve(b.begin(async (tx) => {
                await tx.unsafe('set transaction isolation level read committed')
                await tx.unsafe("set local statement_timeout = '12s'")
                if (order === 'ticket before account delete') return await deleteAccount(tx)
                if (order === 'ticket before directory delete') return await deleteRoom(tx)
                await asRole(tx, 'mp_api_writer')
                return await prepare(tx)
              }))
              let settled = false
              void attempt.then(() => { settled = true }, () => { settled = true })

              // Observe B waiting on A before committing A. A sleep alone would not prove overlap.
              const deadline = performance.now() + 5000
              while (!settled && performance.now() < deadline) {
                const [row] = await holder.unsafe('select pg_backend_pid() = any(pg_blocking_pids($1::int)) as blocked', [pid])
                if (row.blocked) return
                await new Promise((resolve) => setTimeout(resolve, 20))
              }
              if (settled) await attempt // Surface an early SQL failure rather than hiding it.
              throw new Error(`expected ${order} to block the contender until commit`)
            })

            const answer = await contender
            if (order === 'account delete first') assertEquals(answer, refusedTicket('account-deleted'))
            if (order === 'directory delete first') assertEquals(answer, refusedTicket('room-not-in-directory'))
            // When the ticket wins, the deletion trigger on B sees A's committed enrollment before
            // the FK cascade. No host or member row was created that could otherwise queue this pair.
            const [rows] = await a.unsafe(`
              select (select count(*)::int from public.mp_room_account_subscriptions where room_id = $1::uuid and user_id = $2::uuid) as links,
                (select count(*)::int from public.mp_room_account_deletions where room_id = $1::uuid and user_id = $2::uuid) as queued`, [roomId, accountId])
            assertEquals(rows, { links: 0, queued: order === 'ticket before account delete' ? 1 : 0 })
          } finally {
            // A has committed or rolled back; let B finish before touching the fixtures.
            await Promise.allSettled([contender])
            if (room) await a.unsafe('delete from public.multiplayer_room_directory where room_id = $1::uuid', [room])
            if (user) await a.unsafe('delete from auth.users where id = $1::uuid', [user])
          }
        })
      }
    } finally {
      await Promise.all([end(a), end(b)])
    }
  },
})

Deno.test({
  name: 'mp room deletion queue: an overlapping claim skips the rows another one holds',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn() {
    const a = connectSettlementSql(url as string, 1)
    const b = connectSettlementSql(url as string, 1)
    const room = crypto.randomUUID()
    const users = [crypto.randomUUID(), crypto.randomUUID()]
    let release: () => void = () => {}
    const held = new Promise<void>((done) => { release = done })
    let holding: Promise<unknown> | null = null
    try {
      // Committed fixtures (two connections cannot share a rolled-back transaction), removed below.
      await a.unsafe(`insert into public.multiplayer_room_directory (room_id, code, status) values ($1::uuid, $2, 'live')`, [room, code()])
      await a.unsafe(`insert into public.mp_room_account_deletions (room_id, user_id, next_at) values ($1::uuid, $2::uuid, now() - interval '1 day'), ($1::uuid, $3::uuid, now() - interval '1 day')`, [room, ...users])
      let claimedByA: string[] = []
      let locked!: () => void
      const aHolds = new Promise<void>((done) => { locked = done })
      holding = Promise.resolve(a.begin(async (tx) => {
        const rows = await tx.unsafe(`select user_id::text as user from public.mp_room_account_deletion_claim(1) where room_id = $1::uuid`, [room])
        claimedByA = rows.map((row) => String(row.user))
        locked()
        await held
        throw new Rollback()
      })).catch((error: unknown) => {
        if (!(error instanceof Rollback)) throw error
      })
      await Promise.race([aHolds, holding])
      assertEquals(claimedByA.length, 1)
      // B does not wait for A's row: with a 2 s lock timeout a wait would fail, not answer.
      const rows = await b.begin(async (tx) => {
        await tx.unsafe(`set local lock_timeout = '2s'`)
        return [...await tx.unsafe(`select user_id::text as user from public.mp_room_account_deletion_claim(100) where room_id = $1::uuid`, [room])]
      })
      assertEquals(rows.map((row) => String(row.user)), users.filter((user) => !claimedByA.includes(user)))
    } finally {
      release()
      await holding
      await a.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [room])
      const [left] = await a.unsafe(`select count(*)::int as n from public.mp_room_account_deletions where room_id = $1::uuid`, [room])
      await end(a)
      await end(b)
      assertEquals(left.n, 0)
    }
  },
})
