// The name reset of a moderator in a Durable Object room (workers/mp-api/src/roomNameReset.ts,
// migration 0253) against the db:verify database, as the role mp-api deploys with (mp_api_writer).
// Issue #1, Phase 3 (5/7); refactor plan 3.3: removal of a moderator, self-targeting, admin
// targeting, a forged role, the moderator's ceiling across both runtimes, and nothing written twice.
//
// Run by scripts/verify-migrations.mjs with the other mp-api suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomNameResetDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step but the last runs in one transaction that is rolled back. The sink runs after
// `set local role mp_api_writer` and an empty search_path, the session the role gets at login; each
// of its statements runs in a savepoint, as each runs alone in production.
import { assert, assertEquals, assertMatch, assertRejects } from 'jsr:@std/assert@1'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { applyRoomEffect } from '../../workers/mp-api/src/roomEffects.ts'
import type { EffectSql, RoomEffectAnswer } from '../../workers/mp-api/src/roomEffects.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const RESET_NAME = /^Jogador[0-9A-F]{16}$/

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

function sink(tx: SqlTx | SqlClient, savepoint = true, now?: number) {
  const sql: EffectSql = savepoint
    ? {
      unsafe: (query, params) => (tx as unknown as Savepoints).savepoint((sp) => Promise.resolve(sp.unsafe(query, params))),
      begin: (fn) => (tx as unknown as Savepoints).savepoint(fn),
    }
    : (tx as EffectSql)
  const logs: Record<string, unknown>[] = []
  const apply = (envelope: unknown) => applyRoomEffect(envelope, {
    openDb: () => ({ sql, close: async () => {} }),
    log: (line) => logs.push(line),
    ...(now === undefined ? {} : { now: () => now }),
  })
  return { apply, logs }
}

/** An account with a profile whose name was chosen two hours ago (before any command below). */
async function createUser(tx: SqlTx | SqlClient, email: string | null, name: string | null = null): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, email])
  await tx.unsafe(`
    update public.profiles set display_name = coalesce($2, display_name), display_name_changed_at = now() - interval '2 hours'
    where id = $1::uuid`, [id, name])
  return id
}

function code(): string {
  return `Z${crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

/** A directory room with the given members (seat id per account), written as the owner. */
async function openRoom(tx: SqlTx | SqlClient, members: Record<string, string>, seq = 1, active = true): Promise<{ roomId: string; roomCode: string }> {
  const roomId = crypto.randomUUID()
  const roomCode = code()
  await tx.unsafe(`insert into public.multiplayer_room_directory (room_id, code, status, human_count, status_seq) values ($1::uuid, $2, 'lobby', 2, 1)`, [roomId, roomCode])
  for (const [userId, seatId] of Object.entries(members)) {
    await tx.unsafe(`insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq) values ($1::uuid, $2::uuid, $3, $4, $5)`, [roomId, userId, seatId, active, seq])
  }
  return { roomId, roomCode }
}

async function addModerator(tx: SqlTx | SqlClient, userId: string): Promise<void> {
  await tx.unsafe(`insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values ($1::uuid, 'db-verify')`, [userId])
}

type Reset = { actor: string; role: 'admin' | 'moderator'; target: string; targetSeat: string; kind?: 'display_name' | 'club_name'; at?: number }

function reset(roomId: string, seq: number, r: Reset) {
  const id = `${roomId}:${seq}`
  return {
    id, seq, kind: 'name_reset', attempt: 1, roomCode: 'IGNORED1',
    effect: {
      id, kind: 'name_reset', roomId, roomCode: 'IGNORED1', actorUserId: r.actor, actorRole: r.role, targetUserId: r.target, targetSeatId: r.targetSeat,
      // When the room took the command: a minute ago on the runner's clock, so a database clock a
      // few ms ahead never makes the fixtures (two hours old) newer than it.
      at: r.at ?? Date.now() - 60_000,
      resetKind: r.kind ?? 'display_name',
      // Names a room could forge: nothing may take them.
      actorEmail: 'forjado@example.test', displayName: 'FORJADO',
    },
  }
}

const refused = (error: string): RoomEffectAnswer => ({ status: 'answered', ok: false, error } as RoomEffectAnswer)

async function profileOf(tx: SqlTx | SqlClient, userId: string): Promise<{ name: string; club: Record<string, unknown> | null }> {
  const [row] = await tx.unsafe(`select display_name as name, club_identity as club from public.profiles where id = $1::uuid`, [userId])
  return { name: String(row.name), club: (row.club ?? null) as Record<string, unknown> | null }
}

async function resetsOf(tx: SqlTx | SqlClient, targetUserId: string) {
  return [...await tx.unsafe(`
    select actor_auth_user_id::text as actor, actor_role, actor_email, kind, previous, replacement, room_id::text as room, room_code, target_player_id::text as seat
    from public.moderation_name_resets where target_auth_user_id = $1::uuid order by id`, [targetUserId])]
}

Deno.test({
  name: 'mp-api name reset as mp_api_writer',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('the functions: the room\'s for service_role and the writer; the write for nobody; the legacy one unchanged', async () => {
        const rows = await sql.unsafe(`
          select p.oid::regprocedure::text as name, p.prosecdef as definer, p.proconfig as config,
            has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
            has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
            has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
            has_function_privilege('service_role', p.oid, 'execute') as service,
            exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname in ('mp_room_name_reset', 'moderation_name_reset_write', 'moderation_reset_name') order by 1`)
        const none = { anon: false, authenticated: false, reader: false, public: false }
        assertEquals([...rows], [
          { name: 'moderation_name_reset_write(uuid,boolean,text,text,uuid,uuid,text,uuid)', definer: false, config: ['search_path=public, pg_temp'], ...none, writer: false, service: false },
          { name: 'moderation_reset_name(uuid,boolean,text,text,uuid,uuid,uuid)', definer: true, config: ['search_path=public, pg_temp'], ...none, writer: false, service: true },
          { name: 'mp_room_name_reset(text,uuid,bigint,timestamp with time zone,uuid,text,text,uuid,uuid)', definer: true, config: ['search_path=""'], ...none, writer: true, service: true },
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
          from pg_class c where c.oid = 'public.mp_room_name_resets'::regclass`)
        assertEquals(row, { rls: true, policies: 0, writer: false, anon: false, authenticated: false, public: false })
      })

      await t.step('the writer reaches no profile, no reset log and no reset function by itself', async () => {
        for (const statement of [
          'select count(*) from public.profiles',
          `update public.profiles set display_name = 'x' where false`,
          'select count(*) from public.moderation_name_resets',
          'select count(*) from public.display_name_resets',
          'select count(*) from public.mp_room_name_resets',
          'delete from public.mp_room_name_resets',
          `select public.moderation_name_reset_write(gen_random_uuid(), true, '', 'display_name', gen_random_uuid(), null, null, null)`,
          `select public.moderation_reset_name(gen_random_uuid(), true, 'admin@example.invalid', 'display_name', gen_random_uuid(), null, null)`,
          `select public.admin_reset_display_name(gen_random_uuid(), gen_random_uuid())`,
        ]) {
          await inRollback(sql, async (tx) => {
            await asWriter(tx)
            await assertRejects(() => Promise.resolve(tx.unsafe(statement)), Error, 'permission denied', statement)
          })
        }
      })

      await t.step('a seated moderator resets a name: a new name everywhere, one log row with the directory\'s room and code; a repeat resets nothing', async () => {
        await inRollback(sql, async (tx) => {
          const tag = crypto.randomUUID().slice(0, 6)
          const moderator = await createUser(tx, ` Mod-${tag}@Example.test `, `Moderadora${tag}`)
          const target = await createUser(tx, `alvo-${tag}@example.test`, `NomeFeio${tag}`)
          await addModerator(tx, moderator)
          const targetSeat = crypto.randomUUID()
          const room = await openRoom(tx, { [moderator]: crypto.randomUUID(), [target]: targetSeat })
          await asWriter(tx)
          const { apply, logs } = sink(tx)
          const envelope = reset(room.roomId, 9, { actor: moderator, role: 'moderator', target, targetSeat })
          const answer = await apply(envelope)
          assert(answer.status === 'answered' && answer.ok && answer.result && 'displayName' in answer.result, JSON.stringify(answer))
          const name = answer.result.displayName as string
          assertMatch(name, RESET_NAME)
          assertEquals(answer.result, { changed: true, displayName: name })
          await asOwner(tx)
          assertEquals((await profileOf(tx, target)).name, name)
          assertEquals(await resetsOf(tx, target), [{
            actor: moderator, actor_role: 'moderator', actor_email: `mod-${tag}@example.test`, kind: 'display_name',
            previous: { display_name: `NomeFeio${tag}` }, replacement: name, room: room.roomId, room_code: room.roomCode, seat: targetSeat,
          }])
          const [history] = await tx.unsafe(`select count(*)::int as n from public.display_name_resets where user_id = $1::uuid and replacement_name = $2`, [target, name])
          assertEquals(history.n, 1)

          // The same effect again, after a lost answer: the stored answer, no second reset.
          await asWriter(tx)
          assertEquals(await apply({ ...envelope, attempt: 3 }), answer)
          await asOwner(tx)
          assertEquals((await profileOf(tx, target)).name, name)
          assertEquals((await resetsOf(tx, target)).length, 1)
          assertEquals(logs.map((line) => line.outcome), ['reset', 'reset'])
          // No line of the sink names an account, a seat or a name.
          const text = JSON.stringify(logs)
          for (const secret of [moderator, target, targetSeat, name, `NomeFeio${tag}`, room.roomCode, tag]) assert(!text.includes(secret), secret)
        })
      })

      await t.step('a club reset empties the three texts and keeps the rest; a club with nothing to reset writes nothing', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const target = await createUser(tx, null, 'Torcedor')
          const plain = await createUser(tx, null)
          await addModerator(tx, moderator)
          await tx.unsafe(`update public.profiles set club_identity = '{"clubName":"Clube Feio","initials":"CF","stadium":"Arena","primary":"#123456"}'::jsonb where id = $1::uuid`, [target])
          const seats = { [moderator]: crypto.randomUUID(), [target]: crypto.randomUUID(), [plain]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          await asWriter(tx)
          const { apply } = sink(tx)
          assertEquals(await apply(reset(room.roomId, 3, { actor: moderator, role: 'moderator', target, targetSeat: seats[target], kind: 'club_name' })), { status: 'answered', ok: true, result: { changed: true, displayName: null } })
          assertEquals(await apply(reset(room.roomId, 4, { actor: moderator, role: 'moderator', target: plain, targetSeat: seats[plain], kind: 'club_name' })), { status: 'answered', ok: true, result: { changed: false, displayName: null } })
          await asOwner(tx)
          const after = await profileOf(tx, target)
          assertEquals(after.name, 'Torcedor')
          assertEquals(after.club, { clubName: '', initials: '', stadium: '', primary: '#123456' })
          assertEquals((await resetsOf(tx, target)).map((row) => [row.kind, row.previous, row.replacement]), [['club_name', { clubName: 'Clube Feio', initials: 'CF', stadium: 'Arena' }, '']])
          assertEquals(await resetsOf(tx, plain), [])
        })
      })

      await t.step('a removed moderator, a forged admin role and a moderator with no seat are forbidden; one who left after the command is not', async () => {
        await inRollback(sql, async (tx) => {
          const removed = await createUser(tx, null)
          const forger = await createUser(tx, 'admin@example.invalid.example.test')
          const seatless = await createUser(tx, null)
          const leftAfter = await createUser(tx, null)
          const target = await createUser(tx, null, 'Alvo')
          for (const id of [seatless, leftAfter]) await addModerator(tx, id)
          const seats = { [removed]: crypto.randomUUID(), [forger]: crypto.randomUUID(), [target]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          // Seats that left: before the command (seq 5 < 10), after it (seq 20 > 10).
          await tx.unsafe(`insert into public.multiplayer_room_members (room_id, user_id, seat_id, active, seq) values ($1::uuid, $2::uuid, 's1', false, 5), ($1::uuid, $3::uuid, 's2', false, 20)`, [room.roomId, seatless, leftAfter])
          await asWriter(tx)
          const { apply } = sink(tx)
          const ask = (seq: number, actor: string, role: 'admin' | 'moderator') => apply(reset(room.roomId, seq, { actor, role, target, targetSeat: seats[target] }))
          assertEquals(await ask(10, removed, 'moderator'), refused('forbidden'))
          assertEquals(await ask(10 + 1, forger, 'admin'), refused('forbidden'))
          assertEquals(await ask(10 + 2, seatless, 'moderator'), refused('forbidden'))
          await asOwner(tx)
          assertEquals((await profileOf(tx, target)).name, 'Alvo')
          assertEquals(await resetsOf(tx, target), [])
          await asWriter(tx)
          const answer = await apply(reset(room.roomId, 10 + 3, { actor: leftAfter, role: 'moderator', target, targetSeat: seats[target] }))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
          // A refusal is stored too: a repeat gets it back even after the role is given.
          await asOwner(tx)
          await addModerator(tx, removed)
          await asWriter(tx)
          assertEquals(await ask(10, removed, 'moderator'), refused('forbidden'))
        })
      })

      await t.step('a moderator cannot reset himself, another moderator or the admin; the admin can reset a moderator', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const otherModerator = await createUser(tx, null, 'OutroMod')
          const admin = await createUser(tx, ' admin@example.invalid ')
          await addModerator(tx, moderator)
          await addModerator(tx, otherModerator)
          const seats = { [moderator]: crypto.randomUUID(), [otherModerator]: crypto.randomUUID(), [admin]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          await asWriter(tx)
          const { apply } = sink(tx)
          for (const [seq, victim] of [[30, moderator], [31, otherModerator], [32, admin]] as const) {
            assertEquals(await apply(reset(room.roomId, seq, { actor: moderator, role: 'moderator', target: victim, targetSeat: seats[victim] })), refused('chat-moderation-protected-target'))
          }
          const answer = await apply(reset(room.roomId, 33, { actor: admin, role: 'admin', target: otherModerator, targetSeat: seats[otherModerator] }))
          assert(answer.status === 'answered' && answer.ok, JSON.stringify(answer))
          await asOwner(tx)
          assertEquals((await resetsOf(tx, otherModerator)).map((row) => [row.actor_role, row.actor_email]), [['admin', 'admin@example.invalid']])
          assertEquals(await resetsOf(tx, moderator), [])
          assertEquals(await resetsOf(tx, admin), [])
        })
      })

      await t.step('a deleted target is refused; a seat not yet in the members table waits; so does a room outside the directory', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const target = await createUser(tx, null)
          const newcomer = await createUser(tx, null)
          const gone = await createUser(tx, null)
          await addModerator(tx, moderator)
          const room = await openRoom(tx, { [moderator]: crypto.randomUUID(), [target]: crypto.randomUUID(), [gone]: crypto.randomUUID() })
          const emptyRoom = await openRoom(tx, { [target]: crypto.randomUUID() })
          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [gone])
          await asWriter(tx)
          const { apply } = sink(tx)
          assertEquals(await apply(reset(room.roomId, 40, { actor: moderator, role: 'moderator', target: gone, targetSeat: crypto.randomUUID() })), refused('invalid-reset-name-target'))
          assertEquals(await apply(reset(room.roomId, 41, { actor: moderator, role: 'moderator', target: newcomer, targetSeat: crypto.randomUUID() })), { status: 'retry', error: 'member-pending' })
          assertEquals(await apply(reset(emptyRoom.roomId, 42, { actor: moderator, role: 'moderator', target, targetSeat: crypto.randomUUID() })), { status: 'retry', error: 'member-pending' })
          assertEquals(await apply(reset(crypto.randomUUID(), 43, { actor: moderator, role: 'moderator', target, targetSeat: crypto.randomUUID() })), { status: 'retry', error: 'room-not-in-directory' })
          await asOwner(tx)
          const [receipts] = await tx.unsafe(`select count(*)::int as n from public.mp_room_name_resets where room_id = any($1::uuid[])`, [[room.roomId, emptyRoom.roomId]])
          // Only the decision is stored; the waits keep no receipt.
          assertEquals(receipts.n, 1)
        })
      })

      await t.step('the ceiling of 10 resets an hour counts the moderator\'s resets of both runtimes; the admin has none', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const admin = await createUser(tx, 'admin@example.invalid')
          const target = await createUser(tx, null, 'Alvo')
          const other = await createUser(tx, null)
          await addModerator(tx, moderator)
          // Nine resets of a legacy room (moderation_reset_name, as service_role), one older than an hour.
          for (let index = 0; index < 9; index += 1) {
            await tx.unsafe(`
              insert into public.moderation_name_resets (actor_auth_user_id, actor_role, target_auth_user_id, kind, previous, replacement, created_at)
              values ($1::uuid, 'moderator', $2::uuid, 'club_name', '{}'::jsonb, '', now() - interval '30 minutes')`, [moderator, other])
          }
          await tx.unsafe(`
            insert into public.moderation_name_resets (actor_auth_user_id, actor_role, target_auth_user_id, kind, previous, replacement, created_at)
            values ($1::uuid, 'moderator', $2::uuid, 'club_name', '{}'::jsonb, '', now() - interval '2 hours')`, [moderator, other])
          const seats = { [moderator]: crypto.randomUUID(), [admin]: crypto.randomUUID(), [target]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          await asWriter(tx)
          const { apply } = sink(tx)
          const tenth = await apply(reset(room.roomId, 50, { actor: moderator, role: 'moderator', target, targetSeat: seats[target] }))
          assert(tenth.status === 'answered' && tenth.ok, JSON.stringify(tenth))
          const nameAfterTenth = tenth.result && 'displayName' in tenth.result ? tenth.result.displayName : null
          assertEquals(await apply(reset(room.roomId, 51, { actor: moderator, role: 'moderator', target, targetSeat: seats[target], kind: 'club_name', at: Date.now() - 30_000 })), refused('name-reset-rate-limited'))
          await asOwner(tx)
          assertEquals((await profileOf(tx, target)).name, nameAfterTenth)
          assertEquals((await resetsOf(tx, target)).length, 1)
          await asWriter(tx)
          // The admin has no ceiling (club reset: no name change to supersede anything).
          const byAdmin = await apply(reset(room.roomId, 52, { actor: admin, role: 'admin', target, targetSeat: seats[target], kind: 'club_name', at: Date.now() - 30_000 }))
          assert(byAdmin.status === 'answered' && byAdmin.ok, JSON.stringify(byAdmin))
        })
      })

      await t.step('a name reset of an account whose name changed after the command is superseded; a club reset is not', async () => {
        await inRollback(sql, async (tx) => {
          const moderator = await createUser(tx, null)
          const chose = await createUser(tx, null, 'Escolheu')
          const resetBefore = await createUser(tx, null, 'JaResetado')
          await addModerator(tx, moderator)
          const seats = { [moderator]: crypto.randomUUID(), [chose]: crypto.randomUUID(), [resetBefore]: crypto.randomUUID() }
          const room = await openRoom(tx, seats)
          // The player chose a new name five minutes ago; another reset gave one three minutes ago.
          await tx.unsafe(`update public.profiles set display_name = 'NovoNome', display_name_changed_at = now() - interval '5 minutes' where id = $1::uuid`, [chose])
          await tx.unsafe(`
            insert into public.moderation_name_resets (actor_auth_user_id, actor_role, target_auth_user_id, kind, previous, replacement, created_at)
            values ($1::uuid, 'admin', $2::uuid, 'display_name', '{}'::jsonb, 'JogadorAAAA', now() - interval '3 minutes')`, [moderator, resetBefore])
          await asWriter(tx)
          const tenMinutesAgo = Date.now() - 10 * 60_000
          const { apply } = sink(tx, true, tenMinutesAgo)
          assertEquals(await apply(reset(room.roomId, 60, { actor: moderator, role: 'moderator', target: chose, targetSeat: seats[chose], at: tenMinutesAgo })), refused('name-reset-superseded'))
          assertEquals(await apply(reset(room.roomId, 61, { actor: moderator, role: 'moderator', target: resetBefore, targetSeat: seats[resetBefore], at: tenMinutesAgo })), refused('name-reset-superseded'))
          const club = await apply(reset(room.roomId, 62, { actor: moderator, role: 'moderator', target: chose, targetSeat: seats[chose], kind: 'club_name', at: tenMinutesAgo }))
          assert(club.status === 'answered' && club.ok, JSON.stringify(club))
          await asOwner(tx)
          assertEquals((await profileOf(tx, chose)).name, 'NovoNome')
          assertEquals((await profileOf(tx, resetBefore)).name, 'JaResetado')
        })
      })

      await t.step('the function refuses arguments the room never sends, whoever calls them', async () => {
        const room = `${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`
        const cases: [string, string][] = [
          ['an effect id of another room', `select * from public.mp_room_name_reset('${'1'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}:1', '${room}', 1, now(), gen_random_uuid(), 'moderator', 'display_name', gen_random_uuid(), gen_random_uuid())`],
          ['a sequence that is not the id\'s', `select * from public.mp_room_name_reset('${room}:1', '${room}', 2, now(), gen_random_uuid(), 'moderator', 'display_name', gen_random_uuid(), gen_random_uuid())`],
          ['a role the room has not', `select * from public.mp_room_name_reset('${room}:1', '${room}', 1, now(), gen_random_uuid(), 'owner', 'display_name', gen_random_uuid(), gen_random_uuid())`],
          ['a kind the room has not', `select * from public.mp_room_name_reset('${room}:1', '${room}', 1, now(), gen_random_uuid(), 'moderator', 'club', gen_random_uuid(), gen_random_uuid())`],
          ['a command three hours ago', `select * from public.mp_room_name_reset('${room}:1', '${room}', 1, now() - interval '3 hours', gen_random_uuid(), 'moderator', 'display_name', gen_random_uuid(), gen_random_uuid())`],
          ['a command five minutes ahead', `select * from public.mp_room_name_reset('${room}:1', '${room}', 1, now() + interval '5 minutes', gen_random_uuid(), 'moderator', 'display_name', gen_random_uuid(), gen_random_uuid())`],
          ['no target seat', `select * from public.mp_room_name_reset('${room}:1', '${room}', 1, now(), gen_random_uuid(), 'moderator', 'display_name', gen_random_uuid(), null)`],
        ]
        for (const [label, statement] of cases) {
          await inRollback(sql, async (tx) => {
            await asWriter(tx)
            await assertRejects(() => Promise.resolve(tx.unsafe(statement)), Error, 'invalid-name-reset', label)
          })
        }
      })

      await t.step('the same reset on two connections at the same moment: reset once, one log row, the same answer', async () => {
        const a = connectSettlementSql(url as string, 1)
        const b = connectSettlementSql(url as string, 1)
        const users: string[] = []
        let roomId: string | null = null
        try {
          const moderator = await createUser(sql, null)
          const target = await createUser(sql, null, `Corrida${crypto.randomUUID().slice(0, 6)}`)
          users.push(moderator, target)
          await addModerator(sql, moderator)
          const targetSeat = crypto.randomUUID()
          roomId = (await openRoom(sql, { [moderator]: crypto.randomUUID(), [target]: targetSeat })).roomId
          await sql.unsafe('grant mp_api_writer to current_user')
          for (const client of [a, b]) {
            await client.unsafe('set role mp_api_writer')
            await client.unsafe(`set search_path = ''`)
          }
          const envelope = reset(roomId, 70, { actor: moderator, role: 'moderator', target, targetSeat })
          const answers = await Promise.all([sink(a, false).apply(envelope), sink(b, false).apply(envelope)])
          assert(answers[0].status === 'answered' && answers[0].ok, JSON.stringify(answers))
          assertEquals(answers[0], answers[1])
          const [counts] = await sql.unsafe(`
            select (select count(*)::int from public.moderation_name_resets where target_auth_user_id = $1::uuid) as logs,
              (select count(*)::int from public.display_name_resets where user_id = $1::uuid) as history,
              (select count(*)::int from public.mp_room_name_resets where room_id = $2::uuid) as receipts`, [target, roomId])
          assertEquals(counts, { logs: 1, history: 1, receipts: 1 })
        } finally {
          for (const client of [a, b]) await (client as unknown as { end(): Promise<void> }).end()
          await sql.unsafe('revoke mp_api_writer from current_user')
          if (roomId) await sql.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [roomId])
          if (users.length > 0) {
            const ids = `{${users.join(',')}}`
            await sql.unsafe(`delete from public.moderation_name_resets where actor_auth_user_id = any($1::text[]::uuid[])`, [ids])
            await sql.unsafe(`delete from public.display_name_resets where user_id = any($1::text[]::uuid[])`, [ids])
            await sql.unsafe(`delete from public.multiplayer_chat_moderators where auth_user_id = any($1::text[]::uuid[])`, [ids])
            await sql.unsafe(`delete from auth.users where id = any($1::text[]::uuid[])`, [ids])
          }
        }
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
