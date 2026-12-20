// The chat effects of the rooms (workers/mp-api/src/roomChat.ts, migration 0248) against the db:verify
// database, as the role mp-api deploys with (mp_api_writer). Issue #1, Phase 3 (4/7, sink part 3);
// refactor plan 3.3 lists what this suite covers: removal of a moderator, self-targeting, admin
// targeting, a forged role, and nothing of the chat outside the tables an admin reads.
//
// Run by scripts/verify-migrations.mjs with the other mp-api suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomChatDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step but the last runs in one transaction that is rolled back. The sink runs after
// `set local role mp_api_writer` and an empty search_path, the session the role gets at login; each
// of its statements runs in a savepoint, as each runs alone in production.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { applyRoomEffect } from '../../workers/mp-api/src/roomEffects.ts'
import type { EffectSql, RoomEffectAnswer } from '../../workers/mp-api/src/roomEffects.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const OK: RoomEffectAnswer = { status: 'answered', ok: true }
const HOUR = 60 * 60 * 1000

class Rollback extends Error {}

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

async function asWriter(tx: SqlTx): Promise<void> {
  await tx.unsafe('grant mp_api_writer to current_user')
  await tx.unsafe('set local role mp_api_writer')
  await tx.unsafe(`set local search_path = ''`)
}

async function asOwner(tx: SqlTx): Promise<void> {
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
}

type Savepoints = { savepoint<T>(fn: (sp: SqlTx) => Promise<T>): Promise<T> }

function sink(tx: SqlTx | SqlClient, savepoint = true) {
  const sql: EffectSql = savepoint
    ? {
      unsafe: (query, params) => (tx as unknown as Savepoints).savepoint((sp) => Promise.resolve(sp.unsafe(query, params))),
      begin: (fn) => (tx as unknown as Savepoints).savepoint(fn),
    }
    : (tx as EffectSql)
  const logs: Record<string, unknown>[] = []
  const apply = (envelope: unknown) => applyRoomEffect(envelope, { openDb: () => ({ sql, close: async () => {} }), log: (line) => logs.push(line) })
  return { apply, logs }
}

async function createUser(tx: SqlTx | SqlClient, email: string | null, name: string | null = null): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, email])
  if (name != null) await tx.unsafe(`update public.profiles set display_name = $2 where id = $1::uuid`, [id, name])
  return id
}

function code(): string {
  return `Z${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

/** A directory room with the given members (seat id per account), written as the owner. */
async function openRoom(tx: SqlTx | SqlClient, members: Record<string, string>, seq = 1, active = true): Promise<{ roomId: string; roomCode: string }> {
  const roomId = crypto.randomUUID()
  const roomCode = code()
  await tx.unsafe(`insert into public.multiplayer_room_directory (room_id, code, status, human_count, status_seq) values ($1::uuid, $2, 'drafting', 2, 1)`, [roomId, roomCode])
  for (const [userId, seatId] of Object.entries(members)) {
    await tx.unsafe(`insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq) values ($1::uuid, $2::uuid, $3, $4, $5)`, [roomId, userId, seatId, active, seq])
  }
  return { roomId, roomCode }
}

const T0 = Date.parse('2031-05-04T20:00:00.000Z')

function contextLine(name: string, body: string, minute: number, isTarget?: boolean) {
  const line: Record<string, unknown> = { display_name: name, body, created_at: new Date(T0 + minute * 60_000).toISOString() }
  if (isTarget !== undefined) line.is_target = isTarget
  return line
}

function report(roomId: string, seq: number, reporterUserId: string, message: { id?: string; seatId: string; authorUserId: string | null }, reason = 'harassment') {
  const id = `${roomId}:${seq}`
  return {
    id, seq, kind: 'chat_report', attempt: 1, roomCode: 'IGNORED1',
    effect: {
      id, kind: 'chat_report', roomId, roomCode: 'IGNORED1', reporterUserId, reason, reasonDetail: 'no chat',
      message: { id: message.id ?? crypto.randomUUID(), seatId: message.seatId, authorUserId: message.authorUserId, displayName: 'Autor', body: 'linha denunciada', createdAt: T0 + 5 * 60_000 },
      context: [contextLine('Autor', 'linha anterior', 4), contextLine('Autor', 'linha denunciada', 5)],
    },
  }
}

type Moderation = { actor: string; role: 'admin' | 'moderator'; target: string; targetSeat: string; action?: 'ban' | 'unban'; banHours?: number | null; permanent?: boolean; reason?: string | null; at?: number }

function moderate(roomId: string, seq: number, m: Moderation) {
  const id = `${roomId}:${seq}`
  const action = m.action ?? 'ban'
  return {
    id, seq, kind: 'chat_moderate', attempt: 1, roomCode: null,
    effect: {
      id, kind: 'chat_moderate', roomId, roomCode: 'IGNORED1', actorUserId: m.actor, actorRole: m.role, targetUserId: m.target, targetSeatId: m.targetSeat,
      // When the room took the command: now on the runner's clock, unless the step says otherwise.
      // Later than the step's fixtures only because those are backdated ("The two clocks" below).
      at: m.at ?? Date.now(),
      action,
      banHours: action === 'unban' ? null : m.banHours === undefined ? 2 : m.banHours,
      permanent: action === 'unban' ? false : m.permanent ?? false,
      reason: m.reason === undefined ? '  ofensas   repetidas ' : m.reason,
      // Names a room could forge: the log must not take them for the actor or the target.
      actorName: 'FORJADO', actorEmail: 'forjado@example.test', targetName: 'FORJADO',
      context: [contextLine('Alvo', 'xingamento', 1, true), contextLine('Outro', 'para com isso', 2, false)],
    },
  }
}

const refused = (error: string): RoomEffectAnswer => ({ status: 'answered', ok: false, error } as RoomEffectAnswer)

/** The target's authorization version (0245): 0 with no row. */
async function versionOf(tx: SqlTx | SqlClient, userId: string): Promise<number> {
  const [row] = await tx.unsafe(`select coalesce((select version from public.mp_room_auth_versions where user_id = $1::uuid), 0)::int as v`, [userId])
  return Number(row.v)
}

/** When the newest decision about the account was taken (mp_room_auth_versions.updated_at), epoch ms. */
async function decidedAt(tx: SqlTx | SqlClient, userId: string): Promise<number | null> {
  const [row] = await tx.unsafe(`select round(extract(epoch from updated_at) * 1000)::bigint::text as at from public.mp_room_auth_versions where user_id = $1::uuid`, [userId])
  return row ? Number(row.at) : null
}

/** Fixture decisions taken in the step's transaction happened two hours ago, before any command. */
async function backdate(tx: SqlTx | SqlClient, userIds: string[]): Promise<void> {
  await tx.unsafe(`update public.mp_room_auth_versions set updated_at = now() - interval '2 hours' where user_id = any($1::uuid[])`, [userIds])
}

// The two clocks. A fixture row is a decision too, stamped by the database (0245 trigger:
// `updated_at = now()`), and a command's `at` is stamped by the runner (Date.now()). The two
// machines do not agree to the millisecond (the database of a local db:verify runs in a VM, some
// 10 ms ahead of the host), so a command sent right after a fixture may carry an `at` before it and
// be superseded. No step may rest on that order: the fixtures below are decided two hours ago, and
// a step that wants a decision newer than a command puts minutes between them, or reads both
// times from the database (the step of the room whose clock runs behind).

/** A moderator row, decided two hours ago. */
async function addModerator(tx: SqlTx | SqlClient, userId: string): Promise<void> {
  await tx.unsafe(`insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values ($1::uuid, 'db-verify')`, [userId])
  await backdate(tx, [userId])
}

/** A permanent ban of the dashboard ('antigo'), decided two hours ago. */
async function oldBan(tx: SqlTx | SqlClient, userId: string): Promise<void> {
  await tx.unsafe(`insert into public.multiplayer_chat_bans (auth_user_id, banned_until, reason, created_by) values ($1::uuid, null, 'antigo', 'admin')`, [userId])
  await backdate(tx, [userId])
}

Deno.test({
  name: 'mp-api chat effects as mp_api_writer',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('the two functions: SECURITY DEFINER, empty search_path, EXECUTE for service_role and the writer only', async () => {
        const rows = await sql.unsafe(`
          select p.oid::regprocedure::text as name, p.prosecdef as definer, p.proconfig as config,
            has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
            has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
            has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
            has_function_privilege('service_role', p.oid, 'execute') as service,
            exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname in ('mp_room_chat_report', 'mp_room_chat_moderate', 'mp_room_chat_ban_lift') order by 1`)
        const closed = { definer: true, config: ['search_path=""'], anon: false, authenticated: false, reader: false, writer: true, service: true, public: false }
        assertEquals([...rows], [
          // The dashboard's unban (updateChatBan): service_role only.
          { name: 'mp_room_chat_ban_lift(uuid)', ...closed, writer: false },
          { name: 'mp_room_chat_moderate(text,uuid,bigint,timestamp with time zone,uuid,text,uuid,uuid,text,numeric,boolean,text,jsonb)', ...closed },
          { name: 'mp_room_chat_report(uuid,uuid,uuid,uuid,uuid,text,text,timestamp with time zone,jsonb,text,text)', ...closed },
        ])
      })

      await t.step('the receipts table: RLS on, no policy, nothing for the writer, anon, authenticated or PUBLIC', async () => {
        const [row] = await sql.unsafe(`
          select c.relrowsecurity as rls,
            (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies,
            has_table_privilege('mp_api_writer', c.oid, 'select, insert, update, delete, truncate, references, trigger') as writer,
            has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger') as anon,
            has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger') as authenticated,
            exists (select 1 from aclexplode(c.relacl) acl where acl.grantee = 0) as public
          from pg_class c where c.oid = 'public.mp_room_chat_moderations'::regclass`)
        assertEquals(row, { rls: true, policies: 0, writer: false, anon: false, authenticated: false, public: false })
      })

      await t.step('the writer reaches none of the chat tables by itself', async () => {
        for (const statement of [
          'select count(*) from public.multiplayer_chat_reports',
          `insert into public.multiplayer_chat_reports (reporter_auth_user_id, room_id, message_id, author_name, body) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x', 'y')`,
          'select count(*) from public.multiplayer_chat_bans',
          'delete from public.multiplayer_chat_bans',
          'select count(*) from public.multiplayer_chat_moderation_log',
          'select count(*) from public.multiplayer_chat_moderators',
          'select count(*) from public.mp_room_chat_moderations',
          'delete from public.mp_room_chat_moderations',
        ]) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await asWriter(tx)
              await tx.unsafe(statement)
            }),
            Error,
            'permission denied',
            statement,
          )
        }
      })

      await t.step('chat_report: filed once with the profile\'s reporter name and the directory\'s code; a repeat files nothing', async () => {
        await inRollback(sql, async (tx) => {
          const reporter = await createUser(tx, `rep-${crypto.randomUUID().slice(0, 6)}@example.test`, 'Quem Denuncia')
          const author = await createUser(tx, null)
          const authorSeat = crypto.randomUUID()
          const room = await openRoom(tx, { [author]: authorSeat })
          await asWriter(tx)
          const { apply, logs } = sink(tx)
          const envelope = report(room.roomId, 7, reporter, { seatId: authorSeat, authorUserId: author })
          assertEquals(await apply(envelope), OK)
          assertEquals(await apply(envelope), OK)
          assertEquals(await apply({ ...envelope, attempt: 2 }), OK)
          assertEquals(logs.map((line) => line.outcome), ['filed', 'repeated', 'repeated'])
          await asOwner(tx)
          const rows = await tx.unsafe(`
            select reporter_name, room_code, author_auth_user_id::text as author, author_player_id, author_name, body,
              message_created_at = to_timestamp($3::bigint / 1000.0) as message_time, jsonb_array_length(context) as context, reason, reason_detail, status
            from public.multiplayer_chat_reports where reporter_auth_user_id = $1::uuid and room_id = $2::uuid`, [reporter, room.roomId, T0 + 5 * 60_000])
          assertEquals([...rows], [{
            reporter_name: 'Quem Denuncia', room_code: room.roomCode, author, author_player_id: authorSeat, author_name: 'Autor', body: 'linha denunciada',
            message_time: true, context: 2, reason: 'harassment', reason_detail: 'no chat', status: 'open',
          }])
        })
      })

      await t.step('chat_report: a room outside the directory (a legacy room) waits and files nothing', async () => {
        await inRollback(sql, async (tx) => {
          const reporter = await createUser(tx, null)
          const legacyRoom = crypto.randomUUID()
          await asWriter(tx)
          const { apply } = sink(tx)
          assertEquals(await apply(report(legacyRoom, 3, reporter, { seatId: crypto.randomUUID(), authorUserId: null })), { status: 'retry', error: 'room-not-in-directory' })
          await asOwner(tx)
          const [row] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_chat_reports where reporter_auth_user_id = $1::uuid`, [reporter])
          assertEquals(row.n, 0)
        })
      })

      await t.step('chat_report: 10 in the last hour, every room counted, then refused; an older report does not count', async () => {
        await inRollback(sql, async (tx) => {
          const reporter = await createUser(tx, null)
          const room = await openRoom(tx, {})
          const other = await openRoom(tx, {})
          // A legacy report of two hours ago and one of this hour (the Edge Function's rows).
          await tx.unsafe(`
            insert into public.multiplayer_chat_reports (reporter_auth_user_id, room_id, message_id, author_name, body, created_at) values
              ($1::uuid, gen_random_uuid(), gen_random_uuid(), 'x', 'y', now() - interval '2 hours'),
              ($1::uuid, gen_random_uuid(), gen_random_uuid(), 'x', 'y', now() - interval '10 minutes')`, [reporter])
          await asWriter(tx)
          const { apply } = sink(tx)
          const firstLine = crypto.randomUUID()
          for (let i = 0; i < 9; i += 1) {
            const target = i % 2 === 0 ? room : other
            const line = { id: i === 0 ? firstLine : undefined, seatId: crypto.randomUUID(), authorUserId: null }
            assertEquals(await apply(report(target.roomId, 10 + i, reporter, line)), OK, `report ${i}`)
          }
          const eleventh = report(room.roomId, 30, reporter, { seatId: crypto.randomUUID(), authorUserId: null })
          assertEquals(await apply(eleventh), refused('report-rate-limited'))
          // A repeat of a report already filed still answers ok at the limit.
          assertEquals(await apply(report(room.roomId, 10, reporter, { id: firstLine, seatId: crypto.randomUUID(), authorUserId: null })), OK)
          await asOwner(tx)
          const [row] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_chat_reports where reporter_auth_user_id = $1::uuid`, [reporter])
          assertEquals(row.n, 11)
        })
      })

      await t.step('chat_moderate by a seated moderator: the ban and the audit row in one transaction, names and e-mail from Postgres', async () => {
        await inRollback(sql, async (tx) => {
          const tag = crypto.randomUUID().slice(0, 6)
          const moderator = await createUser(tx, ` Mod-${tag}@Example.test `, 'Moderadora')
          const target = await createUser(tx, `alvo-${tag}@example.test`, 'Alvo Real')
          await addModerator(tx, moderator)
          const targetSeat = crypto.randomUUID()
          const room = await openRoom(tx, { [moderator]: crypto.randomUUID(), [target]: targetSeat })
          const before = await versionOf(tx, target)
          await asWriter(tx)
          const { apply, logs } = sink(tx)
          const envelope = moderate(room.roomId, 9, { actor: moderator, role: 'moderator', target, targetSeat, banHours: 2 })
          const answer = await apply(envelope)
          assert(answer.status === 'answered' && answer.ok && answer.result && 'bannedUntil' in answer.result, JSON.stringify(answer))
          const bannedUntil = answer.result.bannedUntil as number
          assert(Math.abs(bannedUntil - (Date.now() + 2 * HOUR)) < 5 * 60_000, 'about two hours from now')
          await asOwner(tx)
          const [ban] = await tx.unsafe(`
            select ceil(extract(epoch from banned_until) * 1000)::bigint::text as until, reason, created_by
            from public.multiplayer_chat_bans where auth_user_id = $1::uuid`, [target])
          // created_by: the moderator's e-mail, trimmed (0161).
          assertEquals(ban, { until: String(bannedUntil), reason: 'ofensas repetidas', created_by: `Mod-${tag}@Example.test` })
          const logRows = await tx.unsafe(`
            select actor_email, actor_name, action, target_player_id::text as seat, target_name, room_code, ban_permanent, reason, previous_ban, context
            from public.multiplayer_chat_moderation_log where target_auth_user_id = $1::uuid`, [target])
          assertEquals([...logRows], [{
            actor_email: ` Mod-${tag}@Example.test `, actor_name: 'Moderadora', action: 'ban', seat: targetSeat, target_name: 'Alvo Real',
            room_code: room.roomCode, ban_permanent: false, reason: 'ofensas repetidas', previous_ban: null,
            context: [
              { display_name: 'Alvo', body: 'xingamento', created_at: new Date(T0 + 60_000).toISOString(), is_target: true },
              { display_name: 'Outro', body: 'para com isso', created_at: new Date(T0 + 120_000).toISOString(), is_target: false },
            ],
          }])
          // Every room of the target learns it through the authorization version (0245).
          const [after] = await tx.unsafe(`select version::int as v from public.mp_room_auth_versions where user_id = $1::uuid`, [target])
          assertEquals(after.v, before + 1)

          // The same effect again, after a lost answer: the stored answer, nothing written again.
          await asWriter(tx)
          assertEquals(await apply({ ...envelope, attempt: 3 }), answer)
          await asOwner(tx)
          const [counts] = await tx.unsafe(`
            select (select count(*)::int from public.multiplayer_chat_moderation_log where target_auth_user_id = $1::uuid) as logs,
              (select version::int from public.mp_room_auth_versions where user_id = $1::uuid) as version`, [target])
          assertEquals(counts, { logs: 1, version: before + 1 })
          assertEquals(logs.map((line) => line.outcome), ['banned', 'banned'])
          // No line of the sink names an account, a seat, a name or a text.
          const text = JSON.stringify(logs)
          for (const secret of [moderator, target, targetSeat, 'Moderadora', 'Alvo', 'xingamento', 'ofensas', room.roomCode, tag]) assert(!text.includes(secret), secret)
        })
      })

      await t.step('chat_moderate: a moderator\'s unban removes the ban and logs the previous one', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const target = await createUser(tx, null)
          await addModerator(tx, moderator)
          await oldBan(tx, target)
          const targetSeat = crypto.randomUUID()
          const room = await openRoom(tx, { [moderator]: crypto.randomUUID(), [target]: targetSeat })
          await asWriter(tx)
          const { apply } = sink(tx)
          assertEquals(await apply(moderate(room.roomId, 4, { actor: moderator, role: 'moderator', target, targetSeat, action: 'unban' })), OK)
          await asOwner(tx)
          const [row] = await tx.unsafe(`
            select (select count(*)::int from public.multiplayer_chat_bans where auth_user_id = $1::uuid) as bans,
              (select previous_ban->>'reason' from public.multiplayer_chat_moderation_log where target_auth_user_id = $1::uuid and action = 'unban') as previous,
              (select created_by from public.multiplayer_chat_bans where auth_user_id = $2::uuid) as moderator_ban`, [target, moderator])
          assertEquals(row, { bans: 0, previous: 'antigo', moderator_ban: null })
        })
      })

      await t.step('chat_moderate: a removed moderator, a forged role and a moderator with no seat are forbidden; nothing written', async () => {
        await inRollback(sql, async (tx) => {
          const removed = await createUser(tx, null)
          const plain = await createUser(tx, null)
          const lookalike = await createUser(tx, 'admin@example.invalid.example.test')
          const leftEarly = await createUser(tx, null)
          const leftLater = await createUser(tx, null)
          const target = await createUser(tx, null)
          for (const id of [removed, leftEarly, leftLater]) {
            await addModerator(tx, id)
          }
          const targetSeat = crypto.randomUUID()
          const room = await openRoom(tx, { [removed]: crypto.randomUUID(), [plain]: crypto.randomUUID(), [lookalike]: crypto.randomUUID(), [target]: targetSeat })
          // Left the seat before the command (seq 3 < 20), and after it (seq 30 > 21).
          await tx.unsafe(`insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq) values ($1::uuid, $2::uuid, 's1', false, 3), ($1::uuid, $3::uuid, 's2', false, 30)`, [room.roomId, leftEarly, leftLater])
          // The ticket said moderator; the row is gone by the time mp-api applies it.
          await tx.unsafe(`delete from public.multiplayer_chat_moderators where auth_user_id = $1::uuid`, [removed])
          await asWriter(tx)
          const { apply } = sink(tx)
          const base = { target, targetSeat }
          assertEquals(await apply(moderate(room.roomId, 10, { ...base, actor: removed, role: 'moderator' })), refused('forbidden'))
          assertEquals(await apply(moderate(room.roomId, 11, { ...base, actor: plain, role: 'moderator' })), refused('forbidden'))
          assertEquals(await apply(moderate(room.roomId, 12, { ...base, actor: plain, role: 'admin' })), refused('forbidden'))
          assertEquals(await apply(moderate(room.roomId, 13, { ...base, actor: lookalike, role: 'admin' })), refused('forbidden'))
          assertEquals(await apply(moderate(room.roomId, 20, { ...base, actor: leftEarly, role: 'moderator' })), refused('forbidden'))
          await asOwner(tx)
          const [none] = await tx.unsafe(`
            select (select count(*)::int from public.multiplayer_chat_bans where auth_user_id = $1::uuid) as bans,
              (select count(*)::int from public.multiplayer_chat_moderation_log where target_auth_user_id = $1::uuid) as logs`, [target])
          assertEquals(none, { bans: 0, logs: 0 })
          // A refusal is stored: the same effect after the moderator row comes back is still refused.
          await tx.unsafe(`insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values ($1::uuid, 'db-verify')`, [removed])
          await asWriter(tx)
          assertEquals(await apply(moderate(room.roomId, 10, { ...base, actor: removed, role: 'moderator' })), refused('forbidden'))
          // Left after the command: it held the seat when the room took it.
          const answer = await apply(moderate(room.roomId, 21, { ...base, actor: leftLater, role: 'moderator' }))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
        })
      })

      await t.step('chat_moderate: a moderator cannot touch himself, another moderator or the admin; the admin can', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const otherModerator = await createUser(tx, null)
          const admin = await createUser(tx, ' admin@example.invalid ')
          const target = await createUser(tx, null)
          for (const id of [moderator, otherModerator]) {
            await addModerator(tx, id)
          }
          const seats = { [moderator]: crypto.randomUUID(), [otherModerator]: crypto.randomUUID(), [admin]: crypto.randomUUID(), [target]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          await asWriter(tx)
          const { apply } = sink(tx)
          for (const [seq, victim] of [[30, moderator], [31, otherModerator], [32, admin]] as const) {
            assertEquals(await apply(moderate(room.roomId, seq, { actor: moderator, role: 'moderator', target: victim, targetSeat: seats[victim] })), refused('chat-moderation-protected-target'))
          }
          // The admin, with no protected target (adminChatBan) and no audit row (updateChatBan).
          assertEquals(
            await apply(moderate(room.roomId, 33, { actor: admin, role: 'admin', target: otherModerator, targetSeat: seats[otherModerator], banHours: null, permanent: true })),
            { status: 'answered', ok: true, result: { bannedUntil: null } },
          )
          assertEquals((await apply(moderate(room.roomId, 34, { actor: admin, role: 'admin', target, targetSeat: seats[target], banHours: 1.5 }))).status, 'answered')
          await asOwner(tx)
          const rows = await tx.unsafe(`
            select auth_user_id::text as id, banned_until is null as permanent, created_by
            from public.multiplayer_chat_bans where auth_user_id = any($1::uuid[]) order by permanent desc`, [[moderator, otherModerator, admin, target]])
          assertEquals([...rows], [
            { id: otherModerator, permanent: true, created_by: 'admin@example.invalid' },
            { id: target, permanent: false, created_by: 'admin@example.invalid' },
          ])
          const [logs] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_chat_moderation_log where room_id = $1::uuid`, [room.roomId])
          assertEquals(logs.n, 0)
        })
      })

      await t.step('chat_moderate: a deleted target is refused; a seat not yet in the members table waits; so does a room outside the directory', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const late = await createUser(tx, null)
          await addModerator(tx, moderator)
          const room = await openRoom(tx, { [moderator]: crypto.randomUUID() })
          const noSeatModerator = await createUser(tx, null)
          await addModerator(tx, noSeatModerator)
          await asWriter(tx)
          const { apply } = sink(tx)
          const gone = crypto.randomUUID()
          assertEquals(await apply(moderate(room.roomId, 40, { actor: moderator, role: 'moderator', target: gone, targetSeat: crypto.randomUUID() })), refused('invalid-chat-ban-target'))
          assertEquals(await apply(moderate(room.roomId, 41, { actor: moderator, role: 'moderator', target: late, targetSeat: crypto.randomUUID() })), { status: 'retry', error: 'member-pending' })
          assertEquals(await apply(moderate(room.roomId, 42, { actor: noSeatModerator, role: 'moderator', target: late, targetSeat: crypto.randomUUID() })), { status: 'retry', error: 'member-pending' })
          assertEquals(await apply(moderate(crypto.randomUUID(), 43, { actor: moderator, role: 'moderator', target: late, targetSeat: crypto.randomUUID() })), { status: 'retry', error: 'room-not-in-directory' })
          await asOwner(tx)
          // Only the decision is kept; the waits keep no receipt (their retry decides).
          const receipts = await tx.unsafe(`select seq::int as seq, outcome from public.mp_room_chat_moderations where room_id = $1::uuid order by seq`, [room.roomId])
          assertEquals([...receipts], [{ seq: 40, outcome: 'invalid-target' }])
          // The seat arrives: the retry applies.
          await tx.unsafe(`insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq) values ($1::uuid, $2::uuid, 's', true, 5)`, [room.roomId, late])
          await asWriter(tx)
          const answer = await apply(moderate(room.roomId, 41, { actor: moderator, role: 'moderator', target: late, targetSeat: crypto.randomUUID() }))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
        })
      })

      await t.step('chat_moderate: a ban that arrives after the unban that followed it in the same room is not applied', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const target = await createUser(tx, null)
          await addModerator(tx, moderator)
          const targetSeat = crypto.randomUUID()
          const room = await openRoom(tx, { [moderator]: crypto.randomUUID(), [target]: targetSeat })
          await asWriter(tx)
          const { apply } = sink(tx)
          const base = { actor: moderator, role: 'moderator' as const, target, targetSeat }
          assertEquals(await apply(moderate(room.roomId, 51, { ...base, action: 'unban', at: Date.now() })), OK)
          assertEquals(await apply(moderate(room.roomId, 50, { ...base, banHours: 24, at: Date.now() - 60_000 })), refused('chat-moderation-superseded'))
          // Two commands of one room in the same millisecond: the sequence orders them.
          const sameMs = Date.now()
          assertEquals(await apply(moderate(room.roomId, 53, { ...base, action: 'unban', at: sameMs })), OK)
          assertEquals(await apply(moderate(room.roomId, 52, { ...base, banHours: 24, at: sameMs })), refused('chat-moderation-superseded'))
          await asOwner(tx)
          const [row] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_chat_bans where auth_user_id = $1::uuid`, [target])
          assertEquals(row.n, 0)
        })
      })

      await t.step('chat_moderate: a decision taken on the dashboard after the command wins (an unban with a ban row, one with none, a ban)', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const banned = await createUser(tx, null)
          const clean = await createUser(tx, null)
          const later = await createUser(tx, null)
          await addModerator(tx, moderator)
          await oldBan(tx, banned)
          const seats = { [moderator]: crypto.randomUUID(), [banned]: crypto.randomUUID(), [clean]: crypto.randomUUID(), [later]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          // The room took the three commands ten minutes ago; mp-api was down since.
          const commandAt = Date.now() - 10 * 60_000
          // The dashboard, now (updateChatBan): lifts the ban of `banned`, confirms `clean` has none
          // (no row to delete: still a decision), bans `later` (the upsert of updateChatBan).
          const [lifted] = await tx.unsafe(`select public.mp_room_chat_ban_lift($1::uuid) as deleted`, [banned])
          const [confirmed] = await tx.unsafe(`select public.mp_room_chat_ban_lift($1::uuid) as deleted`, [clean])
          assertEquals([lifted.deleted, confirmed.deleted], [true, false])
          await tx.unsafe(`
            insert into public.multiplayer_chat_bans (auth_user_id, banned_until, reason, created_at, created_by)
            values ($1::uuid, now() + interval '7 days', 'painel', now(), 'admin@example.test')
            on conflict (auth_user_id) do update set banned_until = excluded.banned_until, reason = excluded.reason,
              created_at = excluded.created_at, created_by = excluded.created_by`, [later])
          await asWriter(tx)
          const { apply, logs } = sink(tx)
          const base = { actor: moderator, role: 'moderator' as const, at: commandAt }
          assertEquals(await apply(moderate(room.roomId, 70, { ...base, target: banned, targetSeat: seats[banned], banHours: 24 })), refused('chat-moderation-superseded'))
          assertEquals(await apply(moderate(room.roomId, 71, { ...base, target: clean, targetSeat: seats[clean], banHours: null, permanent: true })), refused('chat-moderation-superseded'))
          assertEquals(await apply(moderate(room.roomId, 72, { ...base, target: later, targetSeat: seats[later], action: 'unban' })), refused('chat-moderation-superseded'))
          assertEquals(logs.map((line) => line.outcome), ['superseded', 'superseded', 'superseded'])
          await asOwner(tx)
          const bans = await tx.unsafe(`select auth_user_id::text as id, reason from public.multiplayer_chat_bans where auth_user_id = any($1::uuid[])`, [[banned, clean, later]])
          assertEquals([...bans], [{ id: later, reason: 'painel' }])
          const [counts] = await tx.unsafe(`
            select (select count(*)::int from public.multiplayer_chat_moderation_log where room_id = $1::uuid) as logs,
              (select count(*)::int from public.mp_room_chat_moderations where room_id = $1::uuid and outcome = 'superseded') as receipts`, [room.roomId])
          assertEquals(counts, { logs: 0, receipts: 3 })
        })
      })

      await t.step('chat_moderate: a room whose clock runs behind the database\'s loses to a dashboard decision it came after (fail closed); the command taken again later is applied', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const target = await createUser(tx, null)
          await addModerator(tx, moderator)
          const targetSeat = crypto.randomUUID()
          const room = await openRoom(tx, { [moderator]: crypto.randomUUID(), [target]: targetSeat })
          // The dashboard bans the target (the upsert of updateChatBan): decided at the database's now().
          await tx.unsafe(`
            insert into public.multiplayer_chat_bans (auth_user_id, banned_until, reason, created_at, created_by)
            values ($1::uuid, now() + interval '7 days', 'painel', now(), 'admin@example.test')
            on conflict (auth_user_id) do update set banned_until = excluded.banned_until, reason = excluded.reason,
              created_at = excluded.created_at, created_by = excluded.created_by`, [target])
          // Both times from the database, so the step does not depend on the runner's clock: the
          // decision (whole ms, rounded down) and the database's clock after it.
          const [clock] = await tx.unsafe(`
            select floor(extract(epoch from updated_at) * 1000)::bigint::text as decided, floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text as later
            from public.mp_room_auth_versions where user_id = $1::uuid`, [target])
          const decided = Number(clock.decided)
          assert(Number(clock.later) >= decided, 'the command is taken after the dashboard decision')
          const before = await versionOf(tx, target)
          await asWriter(tx)
          const { apply, logs } = sink(tx)
          const base = { actor: moderator, role: 'moderator' as const, target, targetSeat, action: 'unban' as const }
          // A moderator lifts the ban in a room after that, but the room's clock is behind the
          // database's by more than the time between the two: the command's `at` falls before the
          // decision. The function cannot tell this from a command that waited in the outbox while
          // the dashboard decided: the standing decision stays.
          const behind = moderate(room.roomId, 61, { ...base, at: decided - 1 })
          assertEquals(await apply(behind), refused('chat-moderation-superseded'))
          // The refusal is the effect's answer for good: its repeat changes nothing.
          assertEquals(await apply({ ...behind, attempt: 2 }), refused('chat-moderation-superseded'))
          await asOwner(tx)
          const [kept] = await tx.unsafe(`
            select (select reason from public.multiplayer_chat_bans where auth_user_id = $1::uuid) as ban,
              (select count(*)::int from public.multiplayer_chat_moderation_log where room_id = $2::uuid) as logs,
              (select string_agg(outcome, ',') from public.mp_room_chat_moderations where room_id = $2::uuid) as receipts,
              (select floor(extract(epoch from updated_at) * 1000)::bigint::text from public.mp_room_auth_versions where user_id = $1::uuid) as decided`, [target, room.roomId])
          assertEquals(kept, { ban: 'painel', logs: 0, receipts: 'superseded', decided: String(decided) })
          assertEquals(await versionOf(tx, target), before)
          // The moderator sees the refusal and takes the command again (a new effect): by then the
          // room's clock is past the decision (the first whole ms after it is enough), and it applies.
          await asWriter(tx)
          assertEquals(await apply(moderate(room.roomId, 62, { ...base, at: decided + 1 })), OK)
          assertEquals(logs.map((line) => line.outcome), ['superseded', 'superseded', 'unbanned'])
          await asOwner(tx)
          const [lifted] = await tx.unsafe(`
            select (select count(*)::int from public.multiplayer_chat_bans where auth_user_id = $1::uuid) as bans,
              (select previous_ban->>'reason' from public.multiplayer_chat_moderation_log where room_id = $2::uuid and action = 'unban') as previous`, [target, room.roomId])
          assertEquals(lifted, { bans: 0, previous: 'painel' })
          assertEquals(await versionOf(tx, target), before + 1)
        })
      })

      await t.step('chat_moderate: decisions of two rooms are ordered by when each room took them, not by when they arrive', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const first = await createUser(tx, null)
          const second = await createUser(tx, null)
          await addModerator(tx, moderator)
          const seatsA = { [moderator]: crypto.randomUUID(), [first]: crypto.randomUUID(), [second]: crypto.randomUUID() }
          const seatsB = { [moderator]: crypto.randomUUID(), [first]: crypto.randomUUID(), [second]: crypto.randomUUID() }
          const roomA = await openRoom(tx, seatsA)
          const roomB = await openRoom(tx, seatsB)
          const banAt = Date.now() - 20 * 60_000
          const unbanAt = Date.now() - 10 * 60_000
          await asWriter(tx)
          const { apply } = sink(tx)
          const base = { actor: moderator, role: 'moderator' as const }
          // `first`: room B's newer unban arrives first, room A's older ban after it: refused.
          assertEquals(await apply(moderate(roomB.roomId, 5, { ...base, target: first, targetSeat: seatsB[first], action: 'unban', at: unbanAt })), OK)
          assertEquals(await apply(moderate(roomA.roomId, 5, { ...base, target: first, targetSeat: seatsA[first], at: banAt })), refused('chat-moderation-superseded'))
          // `second`: room A's older ban arrives first, room B's newer unban after it: both applied.
          const banned = await apply(moderate(roomA.roomId, 6, { ...base, target: second, targetSeat: seatsA[second], at: banAt }))
          assert(banned.status === 'answered' && banned.ok, JSON.stringify(banned))
          assertEquals(await apply(moderate(roomB.roomId, 6, { ...base, target: second, targetSeat: seatsB[second], action: 'unban', at: unbanAt })), OK)
          await asOwner(tx)
          const [bans] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_chat_bans where auth_user_id = any($1::uuid[])`, [[first, second]])
          assertEquals(bans.n, 0)
          // The clock holds the newest decision time of each account: the unban's.
          assertEquals(await decidedAt(tx, first), unbanAt)
          assertEquals(await decidedAt(tx, second), unbanAt)
        })
      })

      await t.step('chat_moderate: with no newer decision the ban runs from the command; one that ran out on its way is not written', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const fresh = await createUser(tx, null)
          const late = await createUser(tx, null)
          const standing = await createUser(tx, null)
          await addModerator(tx, moderator)
          // A permanent ban decided two hours ago, before any command here.
          await oldBan(tx, standing)
          const seats = { [moderator]: crypto.randomUUID(), [fresh]: crypto.randomUUID(), [late]: crypto.randomUUID(), [standing]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          const before = await versionOf(tx, late)
          await asWriter(tx)
          const { apply } = sink(tx)
          const base = { actor: moderator, role: 'moderator' as const }
          // Taken 30 minutes ago, two hours long: ends 90 minutes from now, not two hours from now.
          const freshAt = Date.now() - 30 * 60_000
          const answer = await apply(moderate(room.roomId, 80, { ...base, target: fresh, targetSeat: seats[fresh], banHours: 2, at: freshAt }))
          assert(answer.status === 'answered' && answer.ok && answer.result, JSON.stringify(answer))
          assert(Math.abs((('bannedUntil' in answer.result ? answer.result.bannedUntil : 0) as number) - (freshAt + 2 * HOUR)) <= 1, JSON.stringify(answer))
          // Taken 50 minutes ago, half an hour long: over before it arrived.
          const lateAt = Date.now() - 50 * 60_000
          const expired = await apply(moderate(room.roomId, 81, { ...base, target: late, targetSeat: seats[late], banHours: 0.5, at: lateAt }))
          assert(expired.status === 'answered' && expired.ok && expired.result, JSON.stringify(expired))
          assert(Math.abs((('bannedUntil' in expired.result ? expired.result.bannedUntil : 0) as number) - (lateAt + HOUR / 2)) <= 1, JSON.stringify(expired))
          // The same over a permanent ban that stands: the room hears the permanent ban, which stays.
          assertEquals(
            await apply(moderate(room.roomId, 82, { ...base, target: standing, targetSeat: seats[standing], banHours: 0.5, at: lateAt })),
            { status: 'answered', ok: true, result: { bannedUntil: null } },
          )
          await asOwner(tx)
          const [ban] = await tx.unsafe(`
            select round(extract(epoch from banned_until) * 1000)::bigint::text as until, round(extract(epoch from created_at) * 1000)::bigint::text as created
            from public.multiplayer_chat_bans where auth_user_id = $1::uuid`, [fresh])
          assert(Math.abs(Number(ban.until) - (freshAt + 2 * HOUR)) <= 1 && Math.abs(Number(ban.created) - freshAt) <= 1, JSON.stringify(ban))
          const rows = await tx.unsafe(`select auth_user_id::text as id, banned_until is null as permanent, reason from public.multiplayer_chat_bans where auth_user_id = any($1::uuid[])`, [[late, standing]])
          assertEquals([...rows], [{ id: standing, permanent: true, reason: 'antigo' }])
          const receipts = await tx.unsafe(`select seq::int as seq, outcome from public.mp_room_chat_moderations where room_id = $1::uuid order by seq`, [room.roomId])
          assertEquals([...receipts], [{ seq: 80, outcome: 'banned' }, { seq: 81, outcome: 'expired' }, { seq: 82, outcome: 'expired' }])
          // The run-out ban is still the moderator's act (audit row) and still a decision (clock).
          const [logRows] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_chat_moderation_log where room_id = $1::uuid and action = 'ban'`, [room.roomId])
          assertEquals(logRows.n, 3)
          assertEquals(await versionOf(tx, late), before + 1)
          assertEquals(await decidedAt(tx, late), lateAt)
          assertEquals(await decidedAt(tx, fresh), freshAt)
        })
      })

      await t.step('chat_moderate: a legacy room\'s unban of an account with no ban row (0161) is a decision too', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const target = await createUser(tx, null)
          await addModerator(tx, moderator)
          const legacy = crypto.randomUUID()
          const player = crypto.randomUUID()
          await tx.unsafe(`
            insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed, engine_version)
            values ($1::uuid, $2, 'public', 'brasileirao', 'brasileirao', 'roundRobin', 20, 'lobby', 1, 7)`,
          [legacy, `L${legacy.replace(/-/g, '').slice(0, 6).toUpperCase()}`])
          await tx.unsafe(`
            insert into public.multiplayer_players (id, room_id, slot_number, display_name, guest_token_hash, draft_status, auth_user_id)
            values ($1::uuid, $2::uuid, 1, 'Alvo', 'hash-1', 'confirmed', $3::uuid)`, [player, legacy, target])
          const before = await versionOf(tx, target)
          const [legacyAnswer] = await tx.unsafe(`
            select public.multiplayer_chat_moderator_ban($1::uuid, 'admin@example.invalid', $2::uuid, $3::uuid, null, null, true, null, now()) as answer`,
          [moderator, legacy, player])
          const answer = legacyAnswer.answer
          assert(answer !== null && typeof answer === 'object' && 'action' in answer)
          assertEquals(answer.action, 'unban')
          assertEquals(await versionOf(tx, target), before + 1)
          const seats = { [moderator]: crypto.randomUUID(), [target]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          await asWriter(tx)
          const { apply } = sink(tx)
          assertEquals(
            await apply(moderate(room.roomId, 90, { actor: moderator, role: 'moderator', target, targetSeat: seats[target], at: Date.now() - 10 * 60_000 })),
            refused('chat-moderation-superseded'),
          )
          await asOwner(tx)
          const [bans] = await tx.unsafe(`select count(*)::int as n from public.multiplayer_chat_bans where auth_user_id = $1::uuid`, [target])
          assertEquals(bans.n, 0)
        })
      })

      await t.step('the functions refuse arguments the room never sends, whoever calls them', async () => {
        for (const [label, statement] of [
          ['ban with hours and permanent', `select * from public.mp_room_chat_moderate('${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}:1', '${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}', 1, now(), gen_random_uuid(), 'moderator', gen_random_uuid(), gen_random_uuid(), 'ban', 2, true, null, '[]')`],
          ['an effect id of another room', `select * from public.mp_room_chat_moderate('${'1'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}:1', '${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}', 1, now(), gen_random_uuid(), 'moderator', gen_random_uuid(), gen_random_uuid(), 'unban', null, false, null, '[]')`],
          ['a role the room has not', `select * from public.mp_room_chat_moderate('${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}:1', '${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}', 1, now(), gen_random_uuid(), 'owner', gen_random_uuid(), gen_random_uuid(), 'unban', null, false, null, '[]')`],
          ['41 context lines', `select * from public.mp_room_chat_moderate('${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}:1', '${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}', 1, now(), gen_random_uuid(), 'moderator', gen_random_uuid(), gen_random_uuid(), 'unban', null, false, null, (select jsonb_agg(i) from generate_series(1, 41) i))`],
          ['a decision time three hours ago', `select * from public.mp_room_chat_moderate('${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}:1', '${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}', 1, now() - interval '3 hours', gen_random_uuid(), 'moderator', gen_random_uuid(), gen_random_uuid(), 'unban', null, false, null, '[]')`],
          ['a decision time five minutes ahead', `select * from public.mp_room_chat_moderate('${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}:1', '${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}', 1, now() + interval '5 minutes', gen_random_uuid(), 'moderator', gen_random_uuid(), gen_random_uuid(), 'unban', null, false, null, '[]')`],
          ['no decision time', `select * from public.mp_room_chat_moderate('${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}:1', '${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}', 1, null, gen_random_uuid(), 'moderator', gen_random_uuid(), gen_random_uuid(), 'unban', null, false, null, '[]')`],
          ['a report reason the table refuses', `select public.mp_room_chat_report(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), null, gen_random_uuid(), 'a', 'b', now(), '[]', 'rude', null)`],
          ['a body over 180 characters', `select public.mp_room_chat_report(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), null, gen_random_uuid(), 'a', repeat('x', 181), now(), '[]', 'spam', null)`],
        ]) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await asWriter(tx)
              await tx.unsafe(statement)
            }),
            Error,
            'invalid-chat-',
            label,
          )
        }
      })

      await t.step('the same moderation on two connections at the same moment: decided once, one audit row, the same answer', async () => {
        const a = connectSettlementSql(url as string, 1)
        const b = connectSettlementSql(url as string, 1)
        const users: string[] = []
        let roomId: string | null = null
        try {
          const moderator = await createUser(sql, null)
          const target = await createUser(sql, null)
          users.push(moderator, target)
          await addModerator(sql, moderator)
          const targetSeat = crypto.randomUUID()
          roomId = (await openRoom(sql, { [moderator]: crypto.randomUUID(), [target]: targetSeat })).roomId
          await sql.unsafe('grant mp_api_writer to current_user')
          for (const client of [a, b]) {
            await client.unsafe('set role mp_api_writer')
            await client.unsafe(`set search_path = ''`)
          }
          const envelope = moderate(roomId, 60, { actor: moderator, role: 'moderator', target, targetSeat, banHours: 3 })
          const answers = await Promise.all([sink(a, false).apply(envelope), sink(b, false).apply(envelope)])
          assert(answers[0].status === 'answered' && answers[0].ok, JSON.stringify(answers))
          assertEquals(answers[0], answers[1])
          const [counts] = await sql.unsafe(`
            select (select count(*)::int from public.multiplayer_chat_moderation_log where target_auth_user_id = $1::uuid) as logs,
              (select count(*)::int from public.mp_room_chat_moderations where room_id = $2::uuid) as receipts,
              (select count(*)::int from public.multiplayer_chat_bans where auth_user_id = $1::uuid) as bans`, [target, roomId])
          assertEquals(counts, { logs: 1, receipts: 1, bans: 1 })
        } finally {
          for (const client of [a, b]) await (client as unknown as { end(): Promise<void> }).end()
          await sql.unsafe('revoke mp_api_writer from current_user')
          if (roomId) await sql.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [roomId])
          if (users.length > 0) {
            await sql.unsafe(`delete from public.multiplayer_chat_moderation_log where actor_auth_user_id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
            await sql.unsafe(`delete from public.multiplayer_chat_bans where auth_user_id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
            await sql.unsafe(`delete from public.multiplayer_chat_moderators where auth_user_id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
            await sql.unsafe(`delete from public.mp_room_auth_versions where user_id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
            await sql.unsafe(`delete from auth.users where id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
          }
        }
      })

      await t.step('a dashboard decision committed while a late moderation runs wins: the moderation waits, then is superseded', async () => {
        const panel = connectSettlementSql(url as string, 1)
        const writer = connectSettlementSql(url as string, 1)
        const users: string[] = []
        const rooms: string[] = []
        const open: { release: () => void }[] = []
        try {
          await sql.unsafe('grant mp_api_writer to current_user')
          await writer.unsafe('set role mp_api_writer')
          await writer.unsafe(`set search_path = ''`)
          const [{ pid }] = await writer.unsafe('select pg_backend_pid() as pid')
          const moderator = await createUser(sql, null)
          users.push(moderator)
          await addModerator(sql, moderator)

          /** One case: `dashboard` runs in a transaction held open until the moderation waits for it. */
          const race = async (label: string, banned: boolean, dashboard: (tx: SqlTx, target: string) => PromiseLike<unknown>, action: 'ban' | 'unban') => {
            const target = await createUser(sql, null)
            users.push(target)
            if (banned) {
              await oldBan(sql, target)
            }
            const seats = { [moderator]: crypto.randomUUID(), [target]: crypto.randomUUID() }
            const room = await openRoom(sql, seats)
            rooms.push(room.roomId)
            let release!: () => void
            const gate = new Promise<void>((resolve) => { release = resolve })
            const hold = { release }
            open.push(hold)
            let holding!: () => void
            const held = new Promise<void>((resolve) => { holding = resolve })
            const committed = panel.begin(async (tx) => {
              await dashboard(tx, target)
              holding()
              await gate
            })
            await held
            const pending = sink(writer, false).apply(moderate(room.roomId, 7, {
              actor: moderator, role: 'moderator', target, targetSeat: seats[target], action, at: Date.now() - 10 * 60_000,
              ...(action === 'ban' ? { banHours: 24 } : {}),
            }))
            // The moderation waits for the dashboard's transaction (a row, the unique key or the
            // advisory lock of the target), never decides past it.
            const started = Date.now()
            for (;;) {
              const [row] = await sql.unsafe(`select count(*)::int as n from pg_locks where pid = $1 and not granted`, [pid])
              if (Number(row.n) > 0) break
              if (Date.now() - started > 10_000) throw new Error(`${label}: the moderation did not wait for the dashboard`)
              await new Promise((resolve) => setTimeout(resolve, 20))
            }
            hold.release()
            await committed
            assertEquals(await pending, refused('chat-moderation-superseded'), label)
            return target
          }

          const upsertBan = (tx: SqlTx, target: string) => tx.unsafe(`
            insert into public.multiplayer_chat_bans (auth_user_id, banned_until, reason, created_at, created_by)
            values ($1::uuid, now() + interval '7 days', 'painel', now(), 'admin@example.test')
            on conflict (auth_user_id) do update set banned_until = excluded.banned_until, reason = excluded.reason,
              created_at = excluded.created_at, created_by = excluded.created_by`, [target])
          // The dashboard bans over an old ban while a late unban runs: the unban waits on the row,
          // deletes the new ban, sees a second raise of the version and rolls back.
          const overRow = await race('ban over a row vs a late unban', true, upsertBan, 'unban')
          // The dashboard bans an account with no ban while a late ban runs: the ban waits on the
          // unique key, then updates the dashboard's row, sees the second raise and rolls back.
          const newRow = await race('a new ban vs a late ban', false, upsertBan, 'ban')
          // The dashboard confirms an unban of an account with no ban while a late ban runs: the ban
          // waits on the target's lock and then reads the newer decision.
          const lifted = await race('an unban with no row vs a late ban', false, (tx, target) => tx.unsafe(`select public.mp_room_chat_ban_lift($1::uuid)`, [target]), 'ban')

          const rows = await sql.unsafe(`select auth_user_id::text as id, reason from public.multiplayer_chat_bans where auth_user_id = any($1::uuid[]) order by reason`, [[overRow, newRow, lifted]])
          const reasons = Object.fromEntries([...rows].map((row) => [row.id, row.reason]))
          assertEquals(reasons, { [overRow]: 'painel', [newRow]: 'painel' })
          const [logs] = await sql.unsafe(`select count(*)::int as n from public.multiplayer_chat_moderation_log where actor_auth_user_id = $1::uuid`, [moderator])
          assertEquals(logs.n, 0)
        } finally {
          for (const hold of open) hold.release()
          for (const client of [panel, writer]) await (client as unknown as { end(): Promise<void> }).end()
          await sql.unsafe('revoke mp_api_writer from current_user')
          for (const roomId of rooms) await sql.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [roomId])
          if (users.length > 0) {
            const ids = `{${users.join(',')}}`
            await sql.unsafe(`delete from public.multiplayer_chat_moderation_log where actor_auth_user_id = any($1::text[]::uuid[])`, [ids])
            await sql.unsafe(`delete from public.multiplayer_chat_bans where auth_user_id = any($1::text[]::uuid[])`, [ids])
            await sql.unsafe(`delete from public.multiplayer_chat_moderators where auth_user_id = any($1::text[]::uuid[])`, [ids])
            await sql.unsafe(`delete from public.mp_room_auth_versions where user_id = any($1::text[]::uuid[])`, [ids])
            await sql.unsafe(`delete from auth.users where id = any($1::text[]::uuid[])`, [ids])
          }
        }
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
