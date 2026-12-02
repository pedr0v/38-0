// The claims of a room ticket and the authorization version of an account
// (workers/mp-api/src/roomTicketClaims.ts, migration 0245) against the db:verify database, as the
// role mp-api deploys with (mp_api_reader). Issue #1, Phase 3 (4/7).
//
// Run by scripts/verify-migrations.mjs with the read API suite (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomTicketClaimsDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step that writes runs in one transaction that is rolled back, so nothing it writes stays.
import { assert, assertEquals, assertRejects, assertThrows } from 'jsr:@std/assert@1'
import type { RoomAccountAuth } from '../../supabase/functions/_shared/mpCore/roomTicket.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import type { SqlClient, SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import {
  ROOM_AUTH_STATE_MAX,
  readRoomAuthStates,
  readRoomTicket,
  readRoomTicketAccount,
  ticketAccountOf,
} from '../../workers/mp-api/src/roomTicketClaims.ts'
import type { ClaimsSql, RoomTicketAccount } from '../../workers/mp-api/src/roomTicketClaims.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const CLAIMS = 'public.mp_room_ticket_claims(uuid)'
const STATE = 'public.mp_room_auth_state(uuid[])'
const BUMP = 'public.mp_room_bump_auth_version()'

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

/** The session of the deployed reader: its role and its search_path (0243). */
async function asReader(tx: SqlTx): Promise<void> {
  await tx.unsafe('grant mp_api_reader to current_user')
  await tx.unsafe('set local role mp_api_reader')
  await tx.unsafe(`set local search_path = ''`)
}

/** Runs `fn` as the reader inside a transaction that also writes as postgres. */
async function readerDoes<T>(tx: SqlTx, fn: (claims: ClaimsSql) => Promise<T>): Promise<T> {
  await tx.unsafe('set local role mp_api_reader')
  const answer = await fn(tx as unknown as ClaimsSql)
  await tx.unsafe('reset role')
  return answer
}

async function createUser(tx: SqlTx, email: string | null): Promise<string> {
  const id = crypto.randomUUID()
  await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, email])
  return id
}

/** A ClaimsSql that answers `rows` and counts the queries, for the input rules of the module. */
function fakeSql(rows: (params: unknown[] | undefined) => Record<string, unknown>[]) {
  const calls: unknown[][] = []
  const sql: ClaimsSql = {
    unsafe(_query, params) {
      calls.push(params ?? [])
      return Promise.resolve(rows(params))
    },
  }
  return { sql, calls }
}

const plain: RoomTicketAccount = { displayName: null, member: false, admin: false, mod: false, chatBan: null, authVersion: 0 }

Deno.test({
  name: 'mp-api room ticket claims and authorization versions as mp_api_reader',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('both functions are definers with an empty search_path, executable by the reader and service_role only', async () => {
        for (const signature of [CLAIMS, STATE]) {
          const [row] = await sql.unsafe(`
            select p.prosecdef, p.proconfig, p.provolatile::text as volatility,
              has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
              has_function_privilege('mp_api_writer', p.oid, 'execute') as writer,
              has_function_privilege('service_role', p.oid, 'execute') as service_role,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
              exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
            from pg_proc p where p.oid = '${signature}'::regprocedure`)
          assertEquals(row, {
            prosecdef: true,
            proconfig: ['search_path=""'],
            volatility: 's',
            reader: true,
            writer: false,
            service_role: true,
            anon: false,
            authenticated: false,
            public: false,
          }, signature)
        }
      })

      await t.step('the version table and the trigger function are closed to the reader, anon and authenticated', async () => {
        const [row] = await sql.unsafe(`
          select c.relrowsecurity as rls,
            (select count(*)::int from pg_policy where polrelid = c.oid) as policies,
            array(select r from unnest(array['mp_api_reader', 'anon', 'authenticated']) r
              where has_table_privilege(r, c.oid, 'select, insert, update, delete, truncate, references, trigger')) as table_roles,
            has_table_privilege('service_role', c.oid, 'select, insert, update, delete') as service_role,
            array(select r from unnest(array['mp_api_reader', 'anon', 'authenticated']) r
              where has_function_privilege(r, '${BUMP}'::regprocedure, 'execute')) as bump_roles,
            exists (select 1 from aclexplode((select proacl from pg_proc where oid = '${BUMP}'::regprocedure)) acl
              where acl.grantee = 0) as bump_public,
            (select prosecdef from pg_proc where oid = '${BUMP}'::regprocedure) as bump_definer,
            (select proconfig from pg_proc where oid = '${BUMP}'::regprocedure) as bump_config,
            array(select format('%s:%s:%s', tg.tgrelid::regclass, tg.tgname, tg.tgenabled) from pg_trigger tg
              where tg.tgfoid = '${BUMP}'::regprocedure order by 1) as triggers
          from pg_class c where c.oid = 'public.mp_room_auth_versions'::regclass`)
        assertEquals(row, {
          rls: true,
          policies: 0,
          table_roles: [],
          service_role: true,
          bump_roles: [],
          bump_public: false,
          bump_definer: true,
          bump_config: ['search_path=""'],
          triggers: [
            'multiplayer_chat_bans:mp_room_auth_version_chat_bans:O',
            'multiplayer_chat_moderators:mp_room_auth_version_moderators:O',
          ],
        })
        for (const statement of [
          'select count(*) from public.mp_room_auth_versions',
          `insert into public.mp_room_auth_versions (user_id, version) values ('${crypto.randomUUID()}', 99)`,
        ]) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await asReader(tx)
              await tx.unsafe(statement)
            }),
            Error,
            'permission denied',
            `mp_api_reader: ${statement}`,
          )
        }
      })

      await t.step('anon and authenticated can call neither function nor read the version table', async () => {
        for (const role of ['anon', 'authenticated']) {
          for (const statement of [
            `select * from public.mp_room_ticket_claims('${crypto.randomUUID()}'::uuid)`,
            `select * from public.mp_room_auth_state(array['${crypto.randomUUID()}'::uuid])`,
            'select count(*) from public.mp_room_auth_versions',
          ]) {
            await assertRejects(
              () => inRollback(sql, async (tx) => {
                await tx.unsafe(`set local role ${role}`)
                await tx.unsafe(statement)
              }),
              Error,
              'permission denied',
              `${role}: ${statement}`,
            )
          }
        }
      })

      await t.step('the reader still cannot read what the functions read', async () => {
        for (const statement of [
          'select count(*) from public.profiles',
          'select count(*) from auth.users',
          'select count(*) from public.multiplayer_chat_bans',
          'select count(*) from public.multiplayer_chat_moderators',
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

      await t.step('name, membership, admin, moderator, chat ban and version, as the legacy Edge Function decides them', async () => {
        await inRollback(sql, async (tx) => {
          const tag = crypto.randomUUID().slice(0, 8)
          const users = {
            plain: await createUser(tx, `plain-${tag}@example.test`),
            member: await createUser(tx, `member-${tag}@example.test`),
            lifetime: await createUser(tx, `lifetime-${tag}@example.test`),
            lapsed: await createUser(tx, `lapsed-${tag}@example.test`),
            unpaidClock: await createUser(tx, `clock-${tag}@example.test`),
            // isAdminEmail trims and lower-cases (_shared/admin.ts:3-9).
            admin: await createUser(tx, ' admin@example.invalid '),
            lookalike: await createUser(tx, `admin@example.invalid.${tag}.example.test`),
            noEmail: await createUser(tx, null),
            moderator: await createUser(tx, `mod-${tag}@example.test`),
            permanent: await createUser(tx, `perm-${tag}@example.test`),
            timed: await createUser(tx, `timed-${tag}@example.test`),
            expired: await createUser(tx, `expired-${tag}@example.test`),
            infinite: await createUser(tx, `inf-${tag}@example.test`),
            noProfile: await createUser(tx, `noprofile-${tag}@example.test`),
          }
          const longName = `Nome ${tag} de quarenta letras ou mais`.padEnd(40, 'x')
          await tx.unsafe(`update public.profiles set display_name = $2 where id = $1::uuid`, [users.plain, longName])
          await tx.unsafe(`update public.profiles set paid = true, paid_until = now() + interval '30 days' where id = $1::uuid`, [users.member])
          await tx.unsafe(`update public.profiles set paid = true, paid_until = null where id = $1::uuid`, [users.lifetime])
          await tx.unsafe(`update public.profiles set paid = true, paid_until = now() - interval '1 second' where id = $1::uuid`, [users.lapsed])
          await tx.unsafe(`update public.profiles set paid = false, paid_until = now() + interval '30 days' where id = $1::uuid`, [users.unpaidClock])
          // A moderator whose profile row is gone: roles and version still come from their own tables.
          await tx.unsafe(`delete from public.profiles where id = $1::uuid`, [users.noProfile])
          await tx.unsafe(`
            insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values
              ($1::uuid, 'db-verify'), ($2::uuid, 'db-verify')`, [users.moderator, users.noProfile])
          await tx.unsafe(`
            insert into public.multiplayer_chat_bans (auth_user_id, banned_until, created_by) values
              ($1::uuid, null, 'db-verify'),
              ($2::uuid, '2031-01-02T03:04:05.678901Z', 'db-verify'),
              ($3::uuid, now() - interval '1 second', 'db-verify'),
              ($4::uuid, 'infinity', 'db-verify')`, [users.permanent, users.timed, users.expired, users.infinite])
          const names = new Map<string, unknown>()
          for (const row of await tx.unsafe(`select id::text as id, display_name from public.profiles where id = any($1::uuid[])`, [Object.values(users)])) {
            names.set(row.id as string, row.display_name)
          }
          assert(!names.has(users.noProfile), 'the profile of noProfile is gone')

          await asReader(tx)
          const read = (id: string) => readRoomTicketAccount(tx as unknown as ClaimsSql, id)
          // The name the signup gave each account, cleaned (ticketDisplayName is pinned in Vitest).
          for (const [key, id] of Object.entries(users)) {
            const stored = names.get(id)
            const expected = typeof stored === 'string' && stored.trim() ? Array.from(stored.trim().replace(/\s+/g, ' ')).slice(0, 24).join('') : null
            assertEquals((await read(id)).displayName, expected, `name of ${key}`)
          }
          assertEquals((await read(users.plain)).displayName, Array.from(longName).slice(0, 24).join(''))

          const account = async (id: string): Promise<RoomTicketAccount> => ({ ...(await read(id)), displayName: null })
          // Every moderator or ban row written once: version 1.
          assertEquals(await account(users.plain), plain)
          assertEquals(await account(users.member), { ...plain, member: true })
          assertEquals(await account(users.lifetime), { ...plain, member: true })
          assertEquals(await account(users.lapsed), plain)
          assertEquals(await account(users.unpaidClock), plain)
          assertEquals(await account(users.admin), { ...plain, admin: true })
          assertEquals(await account(users.lookalike), plain)
          assertEquals(await account(users.noEmail), plain)
          assertEquals(await account(users.moderator), { ...plain, mod: true, authVersion: 1 })
          assertEquals(await account(users.noProfile), { ...plain, mod: true, authVersion: 1 })
          assertEquals(await account(users.permanent), { ...plain, chatBan: { until: null }, authVersion: 1 })
          // Rounded up to the millisecond: a ticket never ends a ban early.
          assertEquals(await account(users.timed), { ...plain, chatBan: { until: Date.parse('2031-01-02T03:04:05.679Z') }, authVersion: 1 })
          // The ban ran out with no new version (the ticket carried its `until`).
          assertEquals(await account(users.expired), { ...plain, authVersion: 1 })
          assertEquals(await account(users.infinite), { ...plain, chatBan: { until: null }, authVersion: 1 })
          // An account with no row anywhere (deleted after its token was issued).
          assertEquals(await read(crypto.randomUUID()), plain)

          // The batch read answers the same roles, ban and version for every account, in the order asked.
          const ids = Object.values(users)
          const states = await readRoomAuthStates(tx as unknown as ClaimsSql, ids)
          assertEquals(states.map((state) => state.userId), ids)
          const expected = new Map<string, RoomTicketAccount>()
          for (const [index, id] of ids.entries()) {
            const claims = await read(id)
            expected.set(id, claims)
            assertEquals(states[index], { userId: id, version: claims.authVersion, admin: claims.admin, mod: claims.mod, chatBan: claims.chatBan }, id)
          }
          // And in SQL, column by column.
          const [disagree] = await tx.unsafe(`
            select count(*)::int as n
            from unnest($1::uuid[]) as ids(id)
            cross join lateral public.mp_room_ticket_claims(ids.id) claims
            cross join lateral public.mp_room_auth_state(array[ids.id]) state
            where (claims.auth_version, claims.is_admin, claims.is_moderator, claims.chat_banned, claims.chat_ban_until_ms)
              is distinct from (state.auth_version, state.is_admin, state.is_moderator, state.chat_banned, state.chat_ban_until_ms)
               or state.user_id is distinct from ids.id`, [ids])
          assertEquals(disagree.n, 0)
          const [answered] = await tx.unsafe(`
            select count(*)::int as n from unnest($1::uuid[]) as ids(id) cross join lateral public.mp_room_ticket_claims(ids.id)`, [ids])
          assertEquals(answered.n, ids.length)
          // A null account has no claims row (the module reads it as a plain account).
          const [nullClaims] = await tx.unsafe(`select count(*)::int as n from public.mp_room_ticket_claims(null)`)
          assertEquals(nullClaims.n, 0)

          // The writer's prepared ticket carries the same claims for every fixture above, including
          // the live account without a profile. The reader functions keep their own grants.
          await tx.unsafe('reset role')
          const roomId = crypto.randomUUID()
          const roomCode = `T${roomId.slice(0, 6).toUpperCase()}`
          await tx.unsafe(`insert into public.multiplayer_room_directory (room_id, code, status) values ($1::uuid, $2, 'lobby')`, [roomId, roomCode])
          await tx.unsafe('grant mp_api_writer to current_user')
          await tx.unsafe('set local role mp_api_writer')
          for (const [key, id] of Object.entries(users)) {
            const account = expected.get(id)
            assert(account, key)
            assertEquals(await readRoomTicket(tx, id, roomCode), {
              outcome: 'subscribed',
              account,
              live: { hostsDirectoryRoom: false, directoryJoined: 0, legacyJoined: 0 },
            }, key)
          }
        })
      })

      await t.step('every change of a moderator row or a ban row raises the version of its account, and only its account', async () => {
        await inRollback(sql, async (tx) => {
          const tag = crypto.randomUUID().slice(0, 8)
          const one = await createUser(tx, `one-${tag}@example.test`)
          const two = await createUser(tx, `two-${tag}@example.test`)
          const three = await createUser(tx, `three-${tag}@example.test`)
          await tx.unsafe('grant mp_api_reader to current_user')
          const versions = async () => (await readerDoes(tx, (claims) => readRoomAuthStates(claims, [one, two, three]))).map((state) => state.version)
          const expect = async (expected: number[], label: string) => assertEquals(await versions(), expected, label)

          await expect([0, 0, 0], 'no change yet')
          await tx.unsafe(`insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values ($1::uuid, 'db-verify')`, [one])
          await expect([1, 0, 0], 'moderator insert')
          await tx.unsafe(`update public.multiplayer_chat_moderators set created_by = 'db-verify-2' where auth_user_id = $1::uuid`, [one])
          await expect([2, 0, 0], 'moderator update')
          await tx.unsafe(`delete from public.multiplayer_chat_moderators where auth_user_id = $1::uuid`, [one])
          await expect([3, 0, 0], 'moderator delete')

          // As the Edge Functions write the bans (service_role): the definer trigger still writes the version.
          await tx.unsafe('set local role service_role')
          await tx.unsafe(`insert into public.multiplayer_chat_bans (auth_user_id, banned_until, created_by) values ($1::uuid, null, 'db-verify')`, [one])
          await tx.unsafe('reset role')
          await expect([4, 0, 0], 'ban insert as service_role')
          await tx.unsafe(`update public.multiplayer_chat_bans set banned_until = now() + interval '1 day' where auth_user_id = $1::uuid`, [one])
          await expect([5, 0, 0], 'ban update')
          // The upsert of applyChatBan (_shared/chatBan.ts) on an existing ban: the update path.
          await tx.unsafe(`
            insert into public.multiplayer_chat_bans (auth_user_id, banned_until, reason, created_at, created_by)
            values ($1::uuid, now() + interval '2 days', 'again', now(), 'db-verify')
            on conflict (auth_user_id) do update set banned_until = excluded.banned_until, reason = excluded.reason`, [one])
          await expect([6, 0, 0], 'ban upsert')
          // The ban runs out: no version for that, but the lazy delete of the expired row (0237) raises it.
          await tx.unsafe(`update public.multiplayer_chat_bans set banned_until = now() - interval '1 second' where auth_user_id = $1::uuid`, [one])
          await expect([7, 0, 0], 'ban moved to the past')
          const [expired] = await tx.unsafe(`select banned_until::text as until from public.multiplayer_chat_bans where auth_user_id = $1::uuid`, [one])
          await tx.unsafe(`
            delete from public.multiplayer_chat_bans
            where auth_user_id = $1::uuid
              and banned_until = $2::text::timestamptz`, [one, expired.until])
          await expect([8, 0, 0], 'expired ban delete')
          // The unban of applyChatBan: delete by account.
          await tx.unsafe(`insert into public.multiplayer_chat_bans (auth_user_id, banned_until, created_by) values ($1::uuid, null, 'db-verify')`, [two])
          await expect([8, 1, 0], 'ban insert of another account')
          await tx.unsafe(`delete from public.multiplayer_chat_bans where auth_user_id = $1::uuid`, [two])
          await expect([8, 2, 0], 'ban delete')
          // A row moved to another account raises both; an update in place raises its account once.
          await tx.unsafe(`insert into public.multiplayer_chat_bans (auth_user_id, banned_until, created_by) values ($1::uuid, null, 'db-verify')`, [two])
          await tx.unsafe(`update public.multiplayer_chat_bans set auth_user_id = $2::uuid where auth_user_id = $1::uuid`, [two, three])
          await expect([8, 4, 1], 'ban moved from two to three')
          await tx.unsafe(`update public.multiplayer_chat_bans set auth_user_id = auth_user_id, reason = 'same' where auth_user_id = $1::uuid`, [three])
          await expect([8, 4, 2], 'ban updated in place')

          // The version as stored, and the claims of the ticket read the same number.
          const stored = await tx.unsafe(`
            select user_id::text as id, version::int as version from public.mp_room_auth_versions
            where user_id = any($1::uuid[]) order by version desc`, [[one, two, three]])
          assertEquals([...stored], [{ id: one, version: 8 }, { id: two, version: 4 }, { id: three, version: 2 }])
          assertEquals((await readerDoes(tx, (claims) => readRoomTicketAccount(claims, three))).authVersion, 2)

          // A user deleted with its moderator row (on delete cascade, 0161): the version still rises.
          await tx.unsafe(`insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values ($1::uuid, 'db-verify')`, [three])
          await expect([8, 4, 3], 'moderator insert of three')
          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [three])
          await expect([8, 4, 4], 'moderator row deleted with the user')
        })
      })

      await t.step('mp_room_auth_state answers every distinct id once, and refuses more than 1024', async () => {
        await inRollback(sql, async (tx) => {
          const known = await createUser(tx, `known-${crypto.randomUUID().slice(0, 8)}@example.test`)
          await tx.unsafe(`insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values ($1::uuid, 'db-verify')`, [known])
          const unknown = crypto.randomUUID()
          await asReader(tx)
          const rows = await tx.unsafe(`
            select user_id::text as user_id, auth_version::text as auth_version, is_admin, is_moderator, chat_banned, chat_ban_until_ms
            from public.mp_room_auth_state(array[$1::uuid, $1::uuid, null, $3::uuid, $2::uuid, null]) order by is_moderator desc`,
          [known, unknown, known.toUpperCase()])
          assertEquals([...rows], [
            { user_id: known, auth_version: '1', is_admin: false, is_moderator: true, chat_banned: false, chat_ban_until_ms: null },
            { user_id: unknown, auth_version: '0', is_admin: false, is_moderator: false, chat_banned: false, chat_ban_until_ms: null },
          ])
          const [counts] = await tx.unsafe(`
            select
              (select count(*)::int from public.mp_room_auth_state(null)) as null_array,
              (select count(*)::int from public.mp_room_auth_state('{}'::uuid[])) as empty_array,
              (select count(*)::int from public.mp_room_auth_state(array[null]::uuid[])) as only_null,
              (select count(*)::int from public.mp_room_auth_state(array(select gen_random_uuid() from generate_series(1, 1024)))) as at_cap`)
          assertEquals(counts, { null_array: 0, empty_array: 0, only_null: 0, at_cap: 1024 })
        })
        await assertRejects(
          () => inRollback(sql, async (tx) => {
            await asReader(tx)
            await tx.unsafe(`select * from public.mp_room_auth_state(array(select gen_random_uuid() from generate_series(1, 1025)))`)
          }),
          Error,
          'at most 1024 accounts per call, got 1025',
        )
      })

      await t.step('the reader module through the real SQL: lower-cased, deduped, in the order asked', async () => {
        await inRollback(sql, async (tx) => {
          const banned = await createUser(tx, `banned-${crypto.randomUUID().slice(0, 8)}@example.test`)
          await tx.unsafe(`insert into public.multiplayer_chat_bans (auth_user_id, banned_until, created_by) values ($1::uuid, '2031-05-06T07:08:09Z', 'db-verify')`, [banned])
          const unknown = crypto.randomUUID()
          await asReader(tx)
          const states = await readRoomAuthStates(tx as unknown as ClaimsSql, [unknown.toUpperCase(), banned, unknown, banned.toUpperCase()])
          const expected: RoomAccountAuth[] = [
            { userId: unknown, version: 0, admin: false, mod: false, chatBan: null, deleted: true },
            { userId: banned, version: 1, admin: false, mod: false, chatBan: { until: Date.parse('2031-05-06T07:08:09Z') } },
          ]
          assertEquals(states, expected)
          assertEquals({ ...(await readRoomTicketAccount(tx as unknown as ClaimsSql, banned.toUpperCase())), displayName: null }, {
            ...plain,
            chatBan: { until: Date.parse('2031-05-06T07:08:09Z') },
            authVersion: 1,
          })
        })
      })

      await t.step('the reader module refuses bad input and bad answers', async () => {
        const id = crypto.randomUUID()
        const answer = (version: unknown) => fakeSql(() => [{ user_id: id, auth_version: version, is_admin: false, is_moderator: false, chat_banned: false, chat_ban_until_ms: null }])

        const empty = fakeSql(() => [])
        assertEquals(await readRoomAuthStates(empty.sql, []), [])
        assertEquals(empty.calls.length, 0, 'no query for no id')

        const many = Array.from({ length: ROOM_AUTH_STATE_MAX + 1 }, () => crypto.randomUUID())
        const tooMany = fakeSql(() => [])
        await assertRejects(() => readRoomAuthStates(tooMany.sql, many), Error, 'more than 1024')
        assertEquals(tooMany.calls.length, 0, 'no query past the cap')
        // Duplicates do not count against the cap.
        // The ids go as one text parameter, an array literal (the Worker's client sends no typed array).
        const atCap = fakeSql((params) => (params?.[0] as string).slice(1, -1).split(',').map((user) => ({ user_id: user, auth_version: '0' })))
        const capped = await readRoomAuthStates(atCap.sql, [...many.slice(0, ROOM_AUTH_STATE_MAX), many[0].toUpperCase()])
        assertEquals(capped.length, ROOM_AUTH_STATE_MAX)
        assertEquals(atCap.calls.length, 1)
        assertEquals(atCap.calls[0], [`{${many.slice(0, ROOM_AUTH_STATE_MAX).map((user) => user.toLowerCase()).join(',')}}`])

        const notUuid = fakeSql(() => [])
        await assertRejects(() => readRoomAuthStates(notUuid.sql, [id, 'not-a-uuid']), Error, 'bad account id')
        await assertRejects(() => readRoomAuthStates(notUuid.sql, [`${id}'`]), Error, 'bad account id')
        assertEquals(notUuid.calls.length, 0)

        // A version postgres.js gives as a string or a number; anything else is no version at all.
        assertEquals((await readRoomAuthStates(answer('7').sql, [id]))[0].version, 7)
        assertEquals((await readRoomAuthStates(answer(7).sql, [id]))[0].version, 7)
        for (const bad of [null, undefined, '', '-1', -1, '1.5', 1.5, '9007199254740993', 'abc']) {
          await assertRejects(() => readRoomAuthStates(answer(bad).sql, [id]), Error, 'bad auth version', String(bad))
          assertThrows(() => ticketAccountOf({ auth_version: bad }), Error, 'bad auth version', String(bad))
        }
        await assertRejects(
          () => readRoomTicketAccount(fakeSql(() => [{ display_name: 'Ana', auth_version: null }]).sql, id),
          Error,
          'bad auth version',
        )
        // No row (a null id): a plain account at version 0.
        assertEquals(ticketAccountOf(undefined), plain)

        // An answer for another account, twice for one, or missing one.
        await assertRejects(() => readRoomAuthStates(fakeSql(() => [{ user_id: crypto.randomUUID(), auth_version: '0' }]).sql, [id]), Error, 'unexpected account')
        await assertRejects(() => readRoomAuthStates(fakeSql(() => [{ user_id: id, auth_version: '0' }, { user_id: id, auth_version: '0' }]).sql, [id]), Error, 'unexpected account')
        await assertRejects(() => readRoomAuthStates(fakeSql(() => []).sql, [id]), Error, 'account missing')

        // A ban end the ticket cannot carry is a ban without an end, in both reads.
        const huge = { user_id: id, auth_version: '1', chat_banned: true, chat_ban_until_ms: '99999999999999999999' }
        assertEquals(ticketAccountOf(huge).chatBan, { until: null })
        assertEquals((await readRoomAuthStates(fakeSql(() => [huge]).sql, [id]))[0].chatBan, { until: null })
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
