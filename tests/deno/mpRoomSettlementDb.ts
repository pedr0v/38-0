// The effect sink of mp-api, part 2 (workers/mp-api/src/roomSettlement.ts, migration 0247) against
// the db:verify database, as the role it deploys with (mp_api_writer): a room_results effect
// settles its room once, a round_played effect files its head-to-head rows once, and the role
// reaches what that takes and nothing more. Issue #1, Phase 3 (4/7, sink part 2).
//
// Run by scripts/verify-migrations.mjs with the other mp-api suites (checkReadApi):
//   MP_SETTLEMENT_DB_URL=postgres://postgres:***@127.0.0.1:54328/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-write --allow-import tests/deno/mpRoomSettlementDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// Every step but one runs in a transaction that is rolled back. The sink runs after
// `set local role mp_api_writer` and an empty search_path, the session the role gets at login; a
// statement of its own runs in a savepoint, and so does each of the writer's transactions. The
// step with two connections commits, and deletes what it wrote in a `finally`.
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1'
import { ENGINE_VERSION } from '../../src/engine/engineVersion.ts'
import { payloadHash } from '../../supabase/functions/_shared/mpSettlement/compute.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { freezeRooms, settleRoom, type SqlClient, type SqlTx } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { STATUS_EFFECT_SQL, applyRoomEffect, parseRoomEffectEnvelope, type EffectSql, type RoomEffectAnswer } from '../../workers/mp-api/src/roomEffects.ts'
import { HEAD_TO_HEAD_SQL, roomResultsPayload, type ResultsEffect } from '../../workers/mp-api/src/roomSettlement.ts'

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')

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

/** The session of the deployed writer: its role and its search_path (0246). */
async function asWriter(tx: SqlTx): Promise<void> {
  await tx.unsafe('grant mp_api_writer to current_user')
  await tx.unsafe('set local role mp_api_writer')
  await tx.unsafe(`set local search_path = ''`)
}

async function asOwner(tx: SqlTx): Promise<void> {
  await tx.unsafe('reset role')
  await tx.unsafe('set local search_path = public')
}

/** Reads as the owner (the writer cannot read every table the checks look at), then goes back. */
async function owner<T>(tx: SqlTx, fn: () => PromiseLike<T>): Promise<T> {
  await asOwner(tx)
  try {
    return await fn()
  } finally {
    await asWriter(tx)
  }
}

type Savepoints = { savepoint<T>(fn: (sp: SqlTx) => Promise<T>): Promise<T> }
type Fault = (query: string) => Error | null

/** A client over `tx` as postgres.js gives one to mp-api: each statement alone, `begin` a transaction. */
function clientOf(tx: SqlTx, fault: Fault = () => null): EffectSql {
  const savepoints = tx as unknown as Savepoints
  const guarded = (target: SqlTx): SqlTx => ({
    unsafe: (query, params) => {
      const error = fault(query)
      return error ? Promise.reject(error) : target.unsafe(query, params)
    },
  })
  return {
    unsafe: (query, params) => savepoints.savepoint((sp) => Promise.resolve(guarded(sp).unsafe(query, params))),
    begin: (fn) => savepoints.savepoint((sp) => fn(guarded(sp))),
  }
}

function sink(sql: EffectSql) {
  const logs: Record<string, unknown>[] = []
  const apply = (envelope: unknown) => applyRoomEffect(envelope, { openDb: () => ({ sql, close: async () => {} }), log: (line) => logs.push(line) })
  return { apply, logs }
}

async function createUsers(tx: SqlTx, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let index = 0; index < count; index += 1) {
    const id = crypto.randomUUID()
    await tx.unsafe(`insert into auth.users (id, email) values ($1::uuid, $2::text)`, [id, `room-settlement-${id.slice(0, 8)}@example.test`])
    ids.push(id)
  }
  return ids
}

// A finished round-robin room of `users.length` humans and one CPU. The table gives every human
// its place by points, in seat order; the CPU is last. Times: the room's own.
const NOW = Date.now()
const STARTED = NOW - 40 * 60_000
const FINISHED = NOW - 5 * 60_000

interface RoomFixture {
  roomId: string
  roomCode: string
  users: string[]
  seats: string[]
}

function roomOf(users: string[]): RoomFixture {
  const roomId = crypto.randomUUID()
  return { roomId, roomCode: `Z${roomId.replace(/-/g, '').slice(0, 6).toUpperCase()}`, users, seats: users.map(() => crypto.randomUUID()) }
}

/** The directory row that makes it a room of the Durable Objects, written as the writer (0246, 0247). */
async function openRoom(tx: SqlTx, room: RoomFixture): Promise<void> {
  await tx.unsafe(`insert into public.multiplayer_room_directory (room_id, code, status) values ($1::uuid, $2, 'lobby')`, [room.roomId, room.roomCode])
}

function playersOf(room: RoomFixture, names: (index: number) => string = (index) => `Jogador ${index + 1}`) {
  return room.users.map((userId, index) => ({ seatId: room.seats[index], userId, displayName: names(index), isMember: index === 0, average: 80 - index, slot: index + 1 }))
}

function liveStateOf(room: RoomFixture, round: number, complete: boolean) {
  const cpu = '99999999-9999-4999-8999-999999999999'
  const ids = [...room.seats, cpu]
  const fixtures = []
  // Seat 1 x seat 2, seat 3 x seat 4, ... and the last human against the CPU when they are odd.
  for (let index = 0; index + 1 < ids.length; index += 2) {
    fixtures.push({ id: `r${round}m${index / 2 + 1}`, homePlayerId: ids[index], awayPlayerId: ids[index + 1], homeGoals: 2, awayGoals: index === 2 ? 2 : 1, duration: 90, events: [] })
  }
  return {
    roundNumber: round,
    createdAt: new Date(FINISHED - (3 - round) * 60_000).toISOString(),
    engineVersion: ENGINE_VERSION,
    status: 'complete',
    speed: 'fast',
    tournamentComplete: complete,
    championPlayerId: complete ? room.seats[0] : null,
    fixtures,
    table: ids.map((playerId, index) => ({ playerId, played: 3, w: Math.max(0, 3 - index), d: 0, l: Math.min(3, index), gf: 9 - index, ga: 2 + index, pts: 3 * Math.max(0, 3 - index) })),
    scorers: [{ playerId: room.seats[0], goals: 5 }, { playerId: room.seats[1], goals: 2 }],
    assists: [{ playerId: room.seats[1], assists: 4 }],
  }
}

async function checkMatchHistory(sql: SqlClient, room: RoomFixture, a: SqlClient, b: SqlClient) {
  const first = sink(a)
  const second = sink(b)
  const scores = [
    { homeGoals: 1, awayGoals: 1 },
    { homeGoals: 0, awayGoals: 0, penaltyHomeGoals: 4, penaltyAwayGoals: 5 },
    { homeGoals: 2, awayGoals: 1 },
  ]
  const expected = new Map<number, (number | null)[]>()
  const trace: string[] = []
  async function check() {
    const rows = await sql.unsafe(`select round_number,
      case when user_a_id = $2 then user_a_goals else user_b_goals end as home,
      case when user_a_id = $2 then user_b_goals else user_a_goals end as away,
      array_position($3::text[]::uuid[], winner_user_id) as winner,
      user_a_id = least($2::uuid, $4::uuid) and user_b_id = greatest($2::uuid, $4::uuid) as pair
      from public.multiplayer_head_to_head_matches where room_id = $1 order by round_number`,
    [room.roomId, room.users[0], `{${room.users.join(',')}}`, room.users[1]])
    assertEquals(rows.map(row => [row.round_number, row.home, row.away, row.winner, row.pair]),
      [...expected].sort(([left], [right]) => left - right).map(([round, result]) => [round, ...result, true]),
      `match history ${trace.join(' -> ')}`)
  }
  for (const round of [2, 1, 3]) {
    const envelope = roundEnvelope(room, 20 + round, round)
    const live = envelope.effect.liveState
    live.fixtures = [live.fixtures[0]]
    const score = scores[round - 1]
    Object.assign(live.fixtures[0], score)
    const delta = score.homeGoals - score.awayGoals || (score.penaltyHomeGoals ?? 0) - (score.penaltyAwayGoals ?? 0)
    expected.set(round, [score.homeGoals, score.awayGoals, delta === 0 ? null : delta > 0 ? 1 : 2])
    const answers = await Promise.all([first.apply(envelope), second.apply({ ...envelope, attempt: 2 })])
    trace.push(`round ${round} twice`)
    for (const answer of answers) assertEquals(answer, { status: 'answered', ok: true })
    assertEquals([first.logs.at(-1)?.written, second.logs.at(-1)?.written].sort(), [0, 1])
    await check()
    const late = roundEnvelope(room, 20 + round, round, 3)
    late.effect.liveState.fixtures = [{ ...late.effect.liveState.fixtures[0], homeGoals: delta > 0 ? 0 : 6, awayGoals: delta > 0 ? 6 : 0 }]
    trace.push(`conflicting round ${round}`)
    assertEquals(await first.apply(late), { status: 'answered', ok: true })
    await check()
  }
}

function resultsEnvelope(room: RoomFixture, seq: number, attempt = 1, overrides: Record<string, unknown> = {}) {
  const id = `${room.roomId}:${seq}`
  return {
    id, seq, kind: 'room_results', attempt, roomCode: room.roomCode,
    effect: {
      id, kind: 'room_results', roomId: room.roomId, roomCode: room.roomCode, competition: 'brasileirao', league: 'brasileirao', mode: 'roundRobin',
      visibility: 'public', engineVersion: ENGINE_VERSION, createdAt: STARTED - 60_000, startedAt: STARTED, finishedAt: FINISHED,
      settings: { stars: false, encyclopedia: false }, players: playersOf(room), liveState: liveStateOf(room, 3, true),
      ...overrides,
    },
  }
}

function roundEnvelope(room: RoomFixture, seq: number, round: number, attempt = 1) {
  const id = `${room.roomId}:${seq}`
  return {
    id, seq, kind: 'round_played', attempt, roomCode: room.roomCode,
    effect: { id, kind: 'round_played', roomId: room.roomId, competition: 'brasileirao', engineVersion: ENGINE_VERSION, round, players: playersOf(room), liveState: liveStateOf(room, round, round === 3) },
  }
}

function effectOf(envelope: unknown): ResultsEffect {
  const parsed = parseRoomEffectEnvelope(envelope)
  if (!parsed.ok || parsed.envelope.effect.kind !== 'room_results') throw new Error('not a room_results envelope')
  return parsed.envelope.effect
}

/** The points of a room_results answer (the answer type also holds the chat effects' answers). */
function pointsOf(answer: RoomEffectAnswer): Record<string, number> {
  if (answer.status !== 'answered' || !answer.ok || !answer.result || !('rankingPointsByPlayerId' in answer.result)) throw new Error(`no points: ${JSON.stringify(answer)}`)
  return answer.result.rankingPointsByPlayerId
}

const settledAnswer = (room: RoomFixture, points: number[]): RoomEffectAnswer => ({
  status: 'answered', ok: true, result: { rankingPointsByPlayerId: Object.fromEntries(room.seats.map((seat, index) => [seat, points[index]])) },
})

// Everything a settlement writes, with the accounts as their place in the room (so two rooms of
// other accounts compare) and without the ids and clocks of the database.
async function written(tx: SqlTx, room: RoomFixture) {
  const place = `array_position($2::text[]::uuid[], user_id)`
  const users = `{${room.users.join(',')}}`
  const rows = (query: string, params: unknown[] = [room.roomId, users]) => tx.unsafe(query, params).then((result) => [...result])
  return {
    settlement: await rows(`
      select room_code = $2 as code, payload_hash ~ '^[0-9a-f]{64}$' as hashed, result_count, formula_version::int as formula_version,
        standings_applied_at is not null as applied, last_error, hash_conflicts, write_mode
      from public.multiplayer_room_settlements where room_id = $1::uuid`, [room.roomId, room.roomCode]),
    results: await rows(`
      select ${place} as place, competition, display_name, is_member, final_rank, engine_version, server_verified, human_count,
        season_started_at::text as season_started_at, created_at::text as created_at, stars, encyclopedia, weekend_event_id,
        daily_challenge_key, daily_attempt, wins, draws, losses, gf, ga, camp_pts, camp_max_pts, camp_assists, top_scorer, top_assister,
        best_squad, weekend_points_multiplier::text as multiplier, frozen_human_rank, frozen_arena_human_rank,
        score_points::text as score_points, day_sp::text as day_sp, formula_version::int as formula_version
      from public.multiplayer_results where room_id = $1::uuid order by 1`),
    season: await rows(`
      select ${place} as place, season_key::text as season_key, total_points::text as total_points, titles, rooms_played, families_played,
        passport_miles::text as passport_miles, passport_level, display_name, is_member, results_counted
      from public.multiplayer_season_standings where user_id = any($2::text[]::uuid[]) and $1::uuid is not null order by 1, 2`),
    families: await rows(`
      select ${place} as place, family, family_points::text as family_points, contribution_points::text as contribution_points, rooms_played, titles, results_counted
      from public.multiplayer_season_family_standings where user_id = any($2::text[]::uuid[]) and $1::uuid is not null order by 1, 2`),
    days: await rows(`
      select ${place} as place, day_sp::text as day_sp, goals, goal_rooms, assists, assist_rooms, results_counted
      from public.multiplayer_user_daily_stats where user_id = any($2::text[]::uuid[]) and $1::uuid is not null order by 1, 2`),
    competitionDays: await rows(`
      select ${place} as place, competition, day_sp::text as day_sp, weighted_points::text as weighted_points, titles, rooms_played, results_counted
      from public.multiplayer_competition_daily_standings where user_id = any($2::text[]::uuid[]) and $1::uuid is not null order by 1, 2, 3`),
    emails: await rows(`
      select array_position($2::text[]::uuid[], s.user_id) as place, s.campaign, s.provider, s.language, s.attempted_at::text as attempted_at, s.source,
        s.attempt_key = 'activity:multiplayer:' || r.id::text as keyed, s.variant is not distinct from public.email_automation_variant(s.user_id) as variant_ok
      from public.email_automation_candidate_state s
      join public.multiplayer_results r on r.user_id = s.user_id and r.room_id = $1::uuid
      where s.user_id = any($2::text[]::uuid[]) order by 1`),
  }
}

const TOUCHED = [
  'public.multiplayer_room_settlements', 'public.multiplayer_results', 'public.multiplayer_season_standings',
  'public.multiplayer_season_family_standings', 'public.multiplayer_user_daily_stats',
  'public.multiplayer_competition_daily_standings', 'public.multiplayer_head_to_head_matches',
]

Deno.test({
  name: 'mp-api room settlement sink as mp_api_writer',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url as string, 1)
    try {
      await t.step('the role: what 0247 adds to its reach, column by column, and its functions', async () => {
        await inRollback(sql, async (tx) => {
          await tx.unsafe('create role mp_api_writer_probe_nobody nologin')
          const tables = await tx.unsafe(`
            select format('%I.%I', n.nspname, c.relname) as name,
              array_remove(array[
                case when has_table_privilege('mp_api_writer', c.oid, 'select') then 'select' end,
                case when has_table_privilege('mp_api_writer', c.oid, 'insert') then 'insert' end,
                case when has_table_privilege('mp_api_writer', c.oid, 'update') then 'update' end,
                case when has_table_privilege('mp_api_writer', c.oid, 'delete') then 'delete' end,
                case when has_table_privilege('mp_api_writer', c.oid, 'truncate') then 'truncate' end,
                case when has_table_privilege('mp_api_writer', c.oid, 'references') then 'references' end,
                case when has_table_privilege('mp_api_writer', c.oid, 'trigger') then 'trigger' end
              ], null) as privileges,
              array(select a.attname::text from pg_attribute a
                where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                  and not has_table_privilege('mp_api_writer', c.oid, 'update')
                  and has_column_privilege('mp_api_writer', c.oid, a.attnum, 'update') order by 1) as update_columns
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r', 'p', 'v', 'm', 'f')
              and n.nspname not in ('pg_catalog', 'information_schema')
              and (has_any_column_privilege('mp_api_writer', c.oid, 'select, insert, update, references')
                or has_table_privilege('mp_api_writer', c.oid, 'delete, truncate, trigger'))
              and not has_any_column_privilege('mp_api_writer_probe_nobody', c.oid, 'select, insert, update, references')
            order by 1`)
          assertEquals([...tables], [
            { name: 'public.multiplayer_competition_daily_standings', privileges: ['select', 'insert', 'update'], update_columns: [] },
            { name: 'public.multiplayer_head_to_head_matches', privileges: ['select', 'insert'], update_columns: [] },
            { name: 'public.multiplayer_result_season_moves', privileges: ['select'], update_columns: [] },
            { name: 'public.multiplayer_results', privileges: ['select', 'insert'], update_columns: ['day_sp', 'formula_version', 'frozen_arena_human_rank', 'frozen_human_rank', 'score_points'] },
            // The lifecycle of a row moves; its room id and code never do (0247).
            { name: 'public.multiplayer_room_directory', privileges: ['select', 'insert'], update_columns: ['finish_reason', 'finished_at', 'human_count', 'started_at', 'status', 'status_seq', 'updated_at'] },
            { name: 'public.multiplayer_room_members', privileges: ['select', 'insert', 'update'], update_columns: [] },
            { name: 'public.multiplayer_room_settlements', privileges: ['select', 'insert'], update_columns: ['hash_conflicts', 'last_error', 'result_count', 'standings_applied_at', 'standings_attempts'] },
            { name: 'public.multiplayer_season_family_standings', privileges: ['select', 'insert', 'update'], update_columns: [] },
            { name: 'public.multiplayer_season_standings', privileges: ['select', 'insert', 'update'], update_columns: [] },
            { name: 'public.multiplayer_user_daily_stats', privileges: ['select', 'insert', 'update'], update_columns: [] },
          ])
          const functions = await tx.unsafe(`
            select p.oid::regprocedure::text as name, p.prosecdef as definer, p.proconfig as config,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
              has_function_privilege('mp_api_reader', p.oid, 'execute') as reader,
              exists (select 1 from aclexplode(p.proacl) acl where acl.grantee = 0) as public
            from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname not in ('pg_catalog', 'information_schema')
              and has_function_privilege('mp_api_writer', p.oid, 'execute')
              and not has_function_privilege('mp_api_writer_probe_nobody', p.oid, 'execute')
            order by 1`)
          const closed = { definer: true, config: ['search_path=""'], anon: false, authenticated: false, reader: false, public: false }
          // The scope of the policies: two that read as the writer, one that answers about one id.
          const scope = { ...closed, definer: false }
          assertEquals([...functions], [
            // The deletion queue of the rooms (0255): tests/deno/mpRoomAccountDeletionDb.ts.
            { name: 'mp_room_account_deletion_claim(integer)', ...closed },
            { name: 'mp_room_account_deletion_done(uuid,uuid)', ...closed },
            { name: 'mp_room_account_deletion_enqueue(uuid,uuid)', ...closed },
            { name: 'mp_room_account_subscribe(uuid,uuid)', ...closed },
            // The chat effects (0248): tests/deno/mpRoomChatDb.ts.
            { name: 'mp_room_chat_moderate(text,uuid,bigint,timestamp with time zone,uuid,text,uuid,uuid,text,numeric,boolean,text,jsonb)', ...closed },
            { name: 'mp_room_chat_report(uuid,uuid,uuid,uuid,uuid,text,text,timestamp with time zone,jsonb,text,text)', ...closed },
            // What the create route reads (0249): tests/deno/mpRoomCreateDb.ts.
            { name: 'mp_room_create_claims(uuid,text,integer)', ...closed },
            { name: 'mp_room_existing_accounts(uuid[])', ...closed },
            // The gift notices of a room (0254): tests/deno/mpRoomGiftDb.ts.
            { name: 'mp_room_gifts(uuid)', ...closed },
            { name: 'mp_room_id_taken(uuid)', ...closed },
            // The name reset of a moderator (0253): tests/deno/mpRoomNameResetDb.ts.
            { name: 'mp_room_name_reset(text,uuid,bigint,timestamp with time zone,uuid,text,text,uuid,uuid)', ...closed },
            // Ticket preparation (0255): tests/deno/mpRoomAccountDeletionDb.ts.
            { name: 'mp_room_prepare_ticket(uuid,text)', ...closed },
            { name: 'mp_room_queue_result_emails(uuid[])', ...closed },
            { name: 'mp_room_writer_account(uuid)', ...scope },
            { name: 'mp_room_writer_room(uuid)', ...scope },
          ])
        })
      })

      await t.step('RLS stays on in every table the settlement writes, with policies for the two mp-api roles only', async () => {
        const rows = await sql.unsafe(`
          select c.relname::text as name, c.relrowsecurity as rls,
            array(select format('%s:%s', p.cmd, array_to_string(p.roles, ','))
              from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname order by 1) as policies,
            has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger') as anon,
            has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger') as authenticated
          from pg_class c where c.oid = any($1::text[]::regclass[]) order by 1`, [[...TOUCHED, 'public.multiplayer_result_season_moves']])
        const all = ['INSERT:mp_api_writer', 'SELECT:mp_api_writer', 'UPDATE:mp_api_writer']
        const closed = { rls: true, anon: false, authenticated: false }
        assertEquals([...rows], [
          { name: 'multiplayer_competition_daily_standings', ...closed, policies: all },
          { name: 'multiplayer_head_to_head_matches', ...closed, policies: ['INSERT:mp_api_writer', 'SELECT:mp_api_writer'] },
          { name: 'multiplayer_result_season_moves', ...closed, policies: ['SELECT:mp_api_writer'] },
          { name: 'multiplayer_results', ...closed, policies: all },
          { name: 'multiplayer_room_settlements', ...closed, policies: all },
          { name: 'multiplayer_season_family_standings', ...closed, policies: all },
          // The read API's own policy (0243).
          { name: 'multiplayer_season_standings', ...closed, policies: ['INSERT:mp_api_writer', 'SELECT:mp_api_reader', 'SELECT:mp_api_writer', 'UPDATE:mp_api_writer'] },
          { name: 'multiplayer_user_daily_stats', ...closed, policies: all },
        ])
      })

      await t.step('what the writer still cannot do', async () => {
        const refused: [string, string][] = [
          ['select count(*) from auth.users', 'permission denied'],
          ['select count(*) from public.profiles', 'permission denied'],
          ['select count(*) from public.multiplayer_rooms', 'permission denied'],
          ['select count(*) from public.email_automation_candidate_state', 'permission denied'],
          ['select count(*) from public.multiplayer_arena_standings', 'permission denied'],
          ['select count(*) from public.weekend_league_standings', 'permission denied'],
          ['select count(*) from public.weekend_league_events', 'permission denied'],
          // A stored result keeps its rank, its account and its stats; the settlement row its hash.
          ['update public.multiplayer_results set final_rank = 1', 'permission denied'],
          ['update public.multiplayer_results set user_id = gen_random_uuid()', 'permission denied'],
          ['update public.multiplayer_results set gf = 99, score_points = 1', 'permission denied'],
          [`update public.multiplayer_room_settlements set payload_hash = repeat('0', 64)`, 'permission denied'],
          ['update public.multiplayer_head_to_head_matches set user_a_goals = 9', 'permission denied'],
          ['delete from public.multiplayer_results', 'permission denied'],
          ['delete from public.multiplayer_room_settlements', 'permission denied'],
          ['delete from public.multiplayer_season_standings', 'permission denied'],
          ['delete from public.multiplayer_head_to_head_matches', 'permission denied'],
          ['truncate public.multiplayer_results', 'permission denied'],
          // No e-mail candidate of its choosing: only the function that reads the stored results.
          [`select public.upsert_email_automation_candidate(gen_random_uuid(), 'checkout-abandoned-v1', 'stripe', 'pt', now(), 'k', 's')`, 'permission denied'],
          ['select public.email_automation_variant(gen_random_uuid())', 'permission denied'],
          ['select public.admin_reset_display_name(gen_random_uuid(), gen_random_uuid())', 'permission denied'],
        ]
        for (const [statement, message] of refused) {
          await assertRejects(
            () => inRollback(sql, async (tx) => {
              await asWriter(tx)
              await tx.unsafe(statement)
            }),
            Error,
            message,
            statement,
          )
        }
        // The frozen columns are the ones it may move.
        await inRollback(sql, async (tx) => {
          await asWriter(tx)
          await tx.unsafe(`update public.multiplayer_results set score_points = score_points, formula_version = formula_version where false`)
          await tx.unsafe(`update public.multiplayer_room_settlements set standings_attempts = standings_attempts where false`)
        })
      })

      await t.step('the policies hold the writer to the rooms of the directory: no legacy room, no Weekend, Arena or event row, no standing of another account', async () => {
        await inRollback(sql, async (tx) => {
          const run = clientOf(tx)
          // A legacy room settled by the Phase 1 writer, as postgres (the Edge Functions' path: the
          // policies do not reach it), and a legacy room still in multiplayer_rooms.
          const legacy = roomOf(await createUsers(tx, 4))
          const legacySettled = await settleRoom(run, roomResultsPayload(effectOf(resultsEnvelope(legacy, 40))), () => {}, null)
          assertEquals([legacySettled.write.status, legacySettled.standingsError], ['written', null])
          const live = crypto.randomUUID()
          await tx.unsafe(`
            insert into public.multiplayer_rooms (id, code, visibility, competition, league, mode, capacity, status, seed, engine_version)
            values ($1::uuid, $2, 'public', 'brasileirao', 'brasileirao', 'roundRobin', 20, 'lobby', 1, $3::integer)`,
          [live, `L${live.replace(/-/g, '').slice(0, 6).toUpperCase()}`, ENGINE_VERSION])
          const [outsider, newcomer] = await createUsers(tx, 2)
          const legacyBefore = await written(tx, legacy)
          const legacyFixtures = { fixture_id: 'r1m1', user_a_id: [...legacy.users].sort()[0], user_b_id: [...legacy.users].sort()[1], user_a_key: 'a'.repeat(64), user_b_key: 'b'.repeat(64),
            user_a_display_name: 'A', user_b_display_name: 'B', user_a_is_member: false, user_b_is_member: false, user_a_goals: 1, user_b_goals: 0,
            winner_user_id: [...legacy.users].sort()[0], played_at: new Date(FINISHED).toISOString() }

          // A room of the directory, settled through the sink.
          const room = roomOf(await createUsers(tx, 4))
          await asWriter(tx)
          await openRoom(tx, room)
          assert((await sink(run).apply(resultsEnvelope(room, 40))).status === 'answered')

          const rls = async (statement: string, params: unknown[], label: string) => {
            await assertRejects(() => Promise.resolve(run.unsafe(statement, params)), Error, 'row-level security', label)
          }
          const rows = async (statement: string, params: unknown[]) => (await run.unsafe(statement, params)).length
          // A copy of a result of the room into `target` for `user`, with the columns a case changes.
          const resultInsert = (target: string, user: string, changes: Record<string, string> = {}) => {
            const columns = ['competition', 'display_name', 'is_member', 'engine_version', 'server_verified', 'human_count', 'season_started_at', 'created_at', ...Object.keys(changes).filter((c) => c !== 'competition')]
            const value = (column: string) => changes[column] ?? `r.${column}`
            return `
              insert into public.multiplayer_results (room_id, room_code, user_id, final_rank, ${columns.join(', ')})
              select '${target}'::uuid, r.room_code, '${user}'::uuid, 9, ${columns.map(value).join(', ')}
              from public.multiplayer_results r where r.room_id = $1::uuid limit 1`
          }

          // The directory takes no room id the legacy runtime knows, settled or live; of a row,
          // only the lifecycle moves.
          for (const id of [legacy.roomId, live]) {
            await rls(`insert into public.multiplayer_room_directory (room_id, code, status) values ($1::uuid, 'LEGACY1', 'lobby')`, [id], `directory ${id}`)
          }
          // A room of the directory has results once settled; a late status still moves it (the
          // sink's upsert runs the insert check on the conflict path too).
          assertEquals(await rows(STATUS_EFFECT_SQL, [room.roomId, room.roomCode, 'finished', '4', String(FINISHED), 'complete', '99']), 1)
          await assertRejects(() => Promise.resolve(run.unsafe(`update public.multiplayer_room_directory set room_id = $1::uuid where room_id = $2::uuid`, [legacy.roomId, room.roomId])), Error, 'permission denied')
          await assertRejects(() => Promise.resolve(run.unsafe(`update public.multiplayer_room_directory set code = 'OTHER1' where room_id = $1::uuid`, [room.roomId])), Error, 'permission denied')

          // Results: none in a legacy room, none of the Weekend, the Arena or an event in its own.
          await rls(resultInsert(legacy.roomId, outsider), [room.roomId], 'result in a legacy room')
          await rls(resultInsert(live, outsider), [room.roomId], 'result in a live legacy room')
          await rls(resultInsert(room.roomId, outsider, { daily_challenge_key: `'multi-daily:2026-11-27'` }), [room.roomId], 'Arena result')
          await rls(resultInsert(room.roomId, outsider, { daily_attempt: '1::smallint' }), [room.roomId], 'Arena attempt')
          await rls(resultInsert(room.roomId, outsider, { weekend_event_id: `'weekend-2026-11-27'` }), [room.roomId], 'event result')
          await rls(resultInsert(room.roomId, outsider, { competition: `'weekend'` }), [room.roomId], 'Weekend result')
          // The frozen columns of a legacy result: no row to update, none to lock.
          assertEquals(await rows(`update public.multiplayer_results set score_points = 1 where room_id = $1::uuid returning 1`, [legacy.roomId]), 0)
          assertEquals(await rows(`select 1 from public.multiplayer_results where room_id = $1::uuid for update`, [legacy.roomId]), 0)
          // But it reads them: a standing is rebuilt from every result of its account.
          assertEquals(await rows(`select 1 from public.multiplayer_results where room_id = $1::uuid`, [legacy.roomId]), 4)

          // The settlement row of a legacy room: not seen, not moved; a sink delivery for it writes nothing.
          assertEquals(await rows(`select 1 from public.multiplayer_room_settlements where room_id = $1::uuid`, [legacy.roomId]), 0)
          assertEquals(await rows(`update public.multiplayer_room_settlements set last_error = 'x' where room_id = $1::uuid returning 1`, [legacy.roomId]), 0)
          await rls(`insert into public.multiplayer_room_settlements (room_id, room_code, payload_hash, result_count, formula_version) values ($1::uuid, 'LEGACY1', repeat('0', 64), 0, 1)`, [live], 'settlement of a live legacy room')
          const delivered = sink(run)
          assertEquals((await delivered.apply(resultsEnvelope(legacy, 40))).status, 'retry')
          const never = roomOf([outsider, newcomer])
          assertEquals(await delivered.apply(resultsEnvelope(never, 40)), { status: 'retry', error: 'db-error' })
          assertEquals(delivered.logs.at(-1)?.errorClass, 'PostgresError:42501')

          // Head-to-head: none in a legacy room, none of the Weekend.
          await rls(HEAD_TO_HEAD_SQL, [JSON.stringify([legacyFixtures]), legacy.roomId, 'brasileirao', '9'], 'head-to-head of a legacy room')
          const own = { ...legacyFixtures, user_a_id: [...room.users].sort()[0], user_b_id: [...room.users].sort()[1], winner_user_id: [...room.users].sort()[0] }
          await rls(HEAD_TO_HEAD_SQL, [JSON.stringify([own]), room.roomId, 'weekend', '9'], 'Weekend head-to-head')
          assertEquals(await rows(`select 1 from public.multiplayer_head_to_head_matches where room_id = $1::uuid`, [legacy.roomId]), 0)

          // Standings: only of an account with a result in a directory room.
          const today = `(now() at time zone 'America/Sao_Paulo')::date`
          await rls(`insert into public.multiplayer_season_standings (season_key, user_id, total_points, formula_version, results_counted) values (${today}, $1::uuid, 999, 99, 99)`, [outsider], 'season standing of another account')
          await rls(`insert into public.multiplayer_user_daily_stats (day_sp, user_id, formula_version, results_counted) values (${today}, $1::uuid, 99, 99)`, [outsider], 'daily stats of another account')
          await rls(`insert into public.multiplayer_season_family_standings (season_key, user_id, family, formula_version, results_counted) values (${today}, $1::uuid, 'brasileirao', 99, 99)`, [outsider], 'family standing of another account')
          await rls(`insert into public.multiplayer_competition_daily_standings (competition, day_sp, user_id, week_start, formula_version, results_counted) values ('brasileirao', ${today}, $1::uuid, ${today}, 99, 99)`, [outsider], 'competition day of another account')
          await rls(`insert into public.multiplayer_competition_daily_standings (competition, day_sp, user_id, week_start, formula_version, results_counted) values ('weekend', ${today}, $1::uuid, ${today}, 99, 99)`, [room.users[0]], 'Weekend competition day')
          for (const table of ['multiplayer_season_standings', 'multiplayer_season_family_standings', 'multiplayer_user_daily_stats', 'multiplayer_competition_daily_standings']) {
            assertEquals(await rows(`update public.${table} set results_counted = results_counted + 100 where user_id = any($1::text[]::uuid[]) returning 1`, [`{${legacy.users.join(',')}}`]), 0, table)
            assertEquals(await rows(`select 1 from public.${table} where user_id = any($1::text[]::uuid[])`, [`{${legacy.users.join(',')}}`]), 0, table)
            // Its own accounts' rows: seen (the upsert needs them).
            assert(await rows(`select 1 from public.${table} where user_id = any($1::text[]::uuid[])`, [`{${room.users.join(',')}}`]) > 0, table)
          }

          // The e-mail function queues nothing for a legacy result.
          const legacyIds = await owner(tx, () => tx.unsafe(`select array_agg(id::text) as ids from public.multiplayer_results where room_id = $1::uuid`, [legacy.roomId]).then((r) => r[0].ids as string[]))
          assertEquals((await run.unsafe(`select public.mp_room_queue_result_emails($1::text[]::uuid[]) as n`, [`{${legacyIds.join(',')}}`]))[0].n, 0)

          // The control: the same shape is accepted for a new account in its own room.
          assertEquals(await rows(resultInsert(room.roomId, newcomer) + ' returning 1', [room.roomId]), 1)

          // Nothing of the legacy room moved.
          assertEquals(await owner(tx, () => written(tx, legacy)), legacyBefore)
        })
      })

      await t.step('a legacy result its role cannot freeze holds the standings (retry) until the Phase 1 sweeper freezes it', async () => {
        await inRollback(sql, async (tx) => {
          const users = await createUsers(tx, 4)
          const legacy = roomOf(users)
          const run = clientOf(tx)
          await settleRoom(run, roomResultsPayload(effectOf(resultsEnvelope(legacy, 40))), () => {}, null)
          // A result of the legacy path written before the freeze (formula_version null).
          await tx.unsafe(`update public.multiplayer_results set frozen_human_rank = null, frozen_arena_human_rank = null, score_points = null, day_sp = null, formula_version = null where room_id = $1::uuid`, [legacy.roomId])
          const room = roomOf(users)
          await asWriter(tx)
          await openRoom(tx, room)
          const { apply } = sink(run)
          assertEquals(await apply(resultsEnvelope(room, 40)), { status: 'retry', error: 'standings-pending' })
          const unfrozen = () => owner(tx, () => tx.unsafe(`select count(*)::int as n from public.multiplayer_results where room_id = $1::uuid and formula_version is null`, [legacy.roomId]).then((r) => r[0].n))
          assertEquals(await unfrozen(), 4)
          // The sweeper of Phase 1 (freezeNextRooms, as postgres) freezes it; the next delivery settles.
          await owner(tx, () => freezeRooms(run, [legacy.roomId]))
          assertEquals(await unfrozen(), 0)
          const answer = await apply(resultsEnvelope(room, 40, 2))
          assert(answer.status === 'answered' && Object.keys(pointsOf(answer)).length === 4, JSON.stringify(answer))
        })
      })

      await t.step('the accounts function answers only about the ids it is given, and the e-mail function only queues stored results', async () => {
        await inRollback(sql, async (tx) => {
          const [here, other] = await createUsers(tx, 2)
          const gone = crypto.randomUUID()
          await asWriter(tx)
          const found = await tx.unsafe(`select id::text as id from public.mp_room_existing_accounts($1::text[]::uuid[]) order by 1`, [`{${here},${gone}}`])
          assertEquals(found.map((row) => row.id), [here])
          assertEquals([...await tx.unsafe(`select id::text as id from public.mp_room_existing_accounts('{}'::uuid[])`)], [])
          assertEquals([...await tx.unsafe(`select id::text as id from public.mp_room_existing_accounts(null)`)], [])
          // An id that is no result queues nothing, for anyone.
          const [queued] = await tx.unsafe(`select public.mp_room_queue_result_emails($1::text[]::uuid[]) as n`, [`{${other},${gone}}`])
          assertEquals(queued.n, 0)
          const state = await owner(tx, () => tx.unsafe(`select count(*)::int as n from public.email_automation_candidate_state where user_id = any($1::text[]::uuid[])`, [`{${here},${other}}`]))
          assertEquals(state[0].n, 0)
        })
      })

      await t.step('room_results: one settlement row, one result per account with the room\'s own times, the standings and the points', async () => {
        await inRollback(sql, async (tx) => {
          const room = roomOf(await createUsers(tx, 5))
          await asWriter(tx)
          await openRoom(tx, room)
          const { apply, logs } = sink(clientOf(tx))
          const answer = await apply(resultsEnvelope(room, 40))
          const state = await owner(tx, () => written(tx, room))
          assertEquals(state.settlement, [{ code: true, hashed: true, result_count: 5, formula_version: state.settlement[0].formula_version, applied: true, last_error: null, hash_conflicts: 0, write_mode: null }])
          assertEquals(state.results.map((row) => [row.place, row.final_rank, row.frozen_human_rank, row.display_name, row.is_member]), [
            [1, 1, 1, 'Jogador 1', true], [2, 2, 2, 'Jogador 2', false], [3, 3, 3, 'Jogador 3', false], [4, 4, 4, 'Jogador 4', false], [5, 5, 5, 'Jogador 5', false],
          ])
          const [times] = await tx.unsafe(`select $1::text::timestamptz::text as started, $2::text::timestamptz::text as finished`, [new Date(STARTED).toISOString(), new Date(FINISHED).toISOString()])
          for (const row of state.results) {
            // The room's start and finish, not the time mp-api got the effect.
            assertEquals([row.season_started_at, row.created_at], [times.started, times.finished])
            assertEquals([row.competition, row.engine_version, row.server_verified, row.human_count, row.multiplier], ['brasileirao', ENGINE_VERSION, true, 5, '1.00'])
            assertEquals([row.daily_challenge_key, row.daily_attempt, row.weekend_event_id, row.frozen_arena_human_rank], [null, null, null, null])
            assert(row.score_points != null && row.formula_version != null && row.day_sp != null)
          }
          assertEquals(state.results[0].top_scorer, true)
          assertEquals(state.results[1].top_assister, true)
          // One season row, one day row and one competition day per account; an e-mail candidate each.
          assertEquals(state.season.map((row) => [row.place, row.rooms_played, row.results_counted]), [1, 2, 3, 4, 5].map((place) => [place, 1, 1]))
          assertEquals(state.season[0].titles, 1)
          assertEquals(state.days.map((row) => row.place), [1, 2, 3, 4, 5])
          assertEquals(state.competitionDays.map((row) => [row.place, row.competition, row.rooms_played]), [1, 2, 3, 4, 5].map((place) => [place, 'brasileirao', 1]))
          assertEquals(state.emails.map((row) => [row.place, row.campaign, row.provider, row.source, row.keyed, row.variant_ok, row.attempted_at]),
            [1, 2, 3, 4, 5].map((place) => [place, 'active-nonmember-v1', 'activity', 'multiplayer_results', true, true, times.finished]))
          // New accounts: what the room added is their whole season total.
          const points = state.season.map((row) => Number(row.total_points))
          assert(points[0] > points[4] && points[4] >= 0, JSON.stringify(points))
          assertEquals(answer, settledAnswer(room, points))
          assertEquals(logs, [{ evt: 'mp-room-effect', effectId: `${room.roomId}:40`, kind: 'room_results', seq: 40, attempt: 1, outcome: 'settled', results: 5 }])
          const text = JSON.stringify(logs)
          for (const id of [...room.users, ...room.seats]) assert(!text.includes(id))
          assert(!text.includes(room.roomCode) && !text.includes('Jogador'))
        })
      })

      await t.step('the e-mail candidates come from the sink itself, not only from the trigger Phase 1 will drop', async () => {
        await inRollback(sql, async (tx) => {
          // queue_email_candidate_from_multiplayer_activity (0037) queues the same candidate today.
          await tx.unsafe('alter table public.multiplayer_results disable trigger queue_email_candidate_from_multiplayer_activity')
          const room = roomOf(await createUsers(tx, 3))
          await asWriter(tx)
          await openRoom(tx, room)
          const answer = await sink(clientOf(tx)).apply(resultsEnvelope(room, 40))
          assert(answer.status === 'answered')
          const state = await owner(tx, () => written(tx, room))
          assertEquals(state.emails.map((row) => [row.place, row.campaign, row.keyed, row.variant_ok]), [1, 2, 3].map((place) => [place, 'active-nonmember-v1', true, true]))
          // A second call for the same results changes nothing.
          const before = await owner(tx, () => tx.unsafe(`select user_id::text, updated_at::text, attempted_at::text from public.email_automation_candidate_state where user_id = any($1::text[]::uuid[]) order by 1`, [`{${room.users.join(',')}}`]).then((rows) => [...rows]))
          const ids = await owner(tx, () => tx.unsafe(`select coalesce(array_agg(id::text order by id), '{}') as ids from public.multiplayer_results where room_id = $1::uuid`, [room.roomId]).then((rows) => rows[0].ids as string[]))
          await tx.unsafe(`select public.mp_room_queue_result_emails($1::text[]::uuid[])`, [`{${ids.join(',')}}`])
          const after = await owner(tx, () => tx.unsafe(`select user_id::text, updated_at::text, attempted_at::text from public.email_automation_candidate_state where user_id = any($1::text[]::uuid[]) order by 1`, [`{${room.users.join(',')}}`]).then((rows) => [...rows]))
          assertEquals(after, before)
        })
      })

      await t.step('exactly once: the same effect again, late, after a lost answer and in any order with its rounds, writes nothing more', async () => {
        await inRollback(sql, async (tx) => {
          const room = roomOf(await createUsers(tx, 4))
          await asWriter(tx)
          await openRoom(tx, room)
          const { apply, logs } = sink(clientOf(tx))
          const first = await apply(resultsEnvelope(room, 40))
          assert(first.status === 'answered')
          for (const round of [1, 2, 3]) assertEquals(await apply(roundEnvelope(room, 30 + round, round)), { status: 'answered', ok: true })
          const reference = await owner(tx, async () => ({
            written: await written(tx, room),
            counts: await tx.unsafe(`
              select (select count(*)::int from public.multiplayer_results where room_id = $1::uuid) as results,
                (select count(*)::int from public.multiplayer_room_settlements where room_id = $1::uuid) as settlements,
                (select count(*)::int from public.multiplayer_head_to_head_matches where room_id = $1::uuid) as fixtures,
                (select array_agg(id::text order by id) from public.multiplayer_results where room_id = $1::uuid) as ids,
                (select max(updated_at)::text from public.multiplayer_season_standings where user_id = any($2::text[]::uuid[])) as season_at,
                (select max(updated_at)::text from public.email_automation_candidate_state where user_id = any($2::text[]::uuid[])) as email_at`,
            [room.roomId, `{${room.users.join(',')}}`]).then((rows) => rows[0]),
          }))
          assertEquals([reference.counts.results, reference.counts.settlements, reference.counts.fixtures], [4, 1, 6])

          // The answer was lost: the room sends it again, and again an hour later, with the rounds
          // it already sent, in every order.
          let seed = 20261127
          const random = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648
            return seed / 2147483648
          }
          const again = [2, 3, 4, 5].flatMap((attempt) => [resultsEnvelope(room, 40, attempt), ...[1, 2, 3].map((round) => roundEnvelope(room, 30 + round, round, attempt))])
          for (let index = again.length - 1; index > 0; index -= 1) {
            const other = Math.floor(random() * (index + 1))
            ;[again[index], again[other]] = [again[other], again[index]]
          }
          for (const envelope of again) {
            const answer = await apply(envelope)
            // The same points every time: they are read from the stored results.
            assertEquals(answer, envelope.kind === 'room_results' ? first : { status: 'answered', ok: true })
          }
          const after = await owner(tx, async () => ({
            written: await written(tx, room),
            counts: await tx.unsafe(`
              select (select count(*)::int from public.multiplayer_results where room_id = $1::uuid) as results,
                (select count(*)::int from public.multiplayer_room_settlements where room_id = $1::uuid) as settlements,
                (select count(*)::int from public.multiplayer_head_to_head_matches where room_id = $1::uuid) as fixtures,
                (select array_agg(id::text order by id) from public.multiplayer_results where room_id = $1::uuid) as ids,
                (select max(updated_at)::text from public.multiplayer_season_standings where user_id = any($2::text[]::uuid[])) as season_at,
                (select max(updated_at)::text from public.email_automation_candidate_state where user_id = any($2::text[]::uuid[])) as email_at`,
            [room.roomId, `{${room.users.join(',')}}`]).then((rows) => rows[0]),
          }))
          // Not a row more, not a row rewritten: the same result ids, standings and candidates untouched.
          assertEquals(after, reference)
          assertEquals(logs.filter((line) => line.kind === 'room_results').map((line) => line.outcome), ['settled', 'replayed', 'replayed', 'replayed', 'replayed'])
          assertEquals(logs.filter((line) => line.kind === 'round_played').map((line) => [line.outcome, line.written]), [
            ...[1, 2, 3].map(() => ['applied', 2]), ...Array.from({ length: 12 }, () => ['unchanged', 0]),
          ])
        })
      })

      await t.step('the same rows as the Edge Functions\' path: mp-api through the two functions, postgres through auth.users', async () => {
        await inRollback(sql, async (tx) => {
          const viaFunctions = roomOf(await createUsers(tx, 5))
          const viaOwner = roomOf(await createUsers(tx, 5))
          // The Phase 1 path, as postgres: the writer joins auth.users and queues the e-mails itself.
          const ownerClient: SqlClient = clientOf(tx)
          const settled = await settleRoom(ownerClient, roomResultsPayload(effectOf(resultsEnvelope(viaOwner, 40))), () => {}, null)
          assertEquals([settled.write.status, settled.standingsError], ['written', null])
          await asWriter(tx)
          await openRoom(tx, viaFunctions)
          const answer = await sink(clientOf(tx)).apply(resultsEnvelope(viaFunctions, 40))
          assert(answer.status === 'answered')
          const [left, right] = await owner(tx, async () => [await written(tx, viaFunctions), await written(tx, viaOwner)])
          assertEquals(left, right)
          assertEquals(left.results.length, 5)
          assertEquals(left.emails.length, 5)
          // And the same points as the Phase 1 writer computes.
          assertEquals(Object.values(pointsOf(answer)), viaOwner.users.map((user) => settled.pointsByUser!.get(user)))
        })
      })

      await t.step('a deleted account is skipped: before the settlement, and between a settlement and its retry', async () => {
        await inRollback(sql, async (tx) => {
          const room = roomOf(await createUsers(tx, 5))
          await tx.unsafe(`delete from auth.users where id = $1::uuid`, [room.users[1]])
          await asWriter(tx)
          await openRoom(tx, room)
          const { apply } = sink(clientOf(tx))
          const answer = await apply(resultsEnvelope(room, 40))
          assert(answer.status === 'answered')
          const state = await owner(tx, () => written(tx, room))
          assertEquals(state.settlement[0].result_count, 4)
          assertEquals(state.results.map((row) => [row.place, row.final_rank, row.frozen_human_rank]), [[1, 1, 1], [3, 3, 2], [4, 4, 3], [5, 5, 4]])
          // The seat of the deleted account has no result, so no key (rankingPointsByPlayer of the
          // legacy runtime maps the result rows); the others get theirs.
          assertEquals(Object.keys(pointsOf(answer)).sort(), [0, 2, 3, 4].map((index) => room.seats[index]).sort())
          assert(pointsOf(answer)[room.seats[0]] > 0)
          // Another account goes after the settlement; the retry still answers, and writes nothing.
          await owner(tx, () => tx.unsafe(`delete from auth.users where id = $1::uuid`, [room.users[2]]))
          const retried = await apply(resultsEnvelope(room, 40, 2))
          assert(retried.status === 'answered')
          // Its result went with it (the foreign key), and so did its key.
          assertEquals(Object.keys(pointsOf(retried)).sort(), [0, 3, 4].map((index) => room.seats[index]).sort())
          assertEquals(pointsOf(retried)[room.seats[0]], pointsOf(answer)[room.seats[0]])
          const after = await owner(tx, () => written(tx, room))
          assertEquals(after.results.map((row) => row.place), [1, 4, 5])
          // The ranks frozen at the settlement do not move when an account goes.
          assertEquals(after.results.map((row) => row.frozen_human_rank), [1, 3, 4])
        })
      })

      await t.step('a room with no account left still gets its settlement row', async () => {
        await inRollback(sql, async (tx) => {
          const room = roomOf(await createUsers(tx, 2))
          await tx.unsafe(`delete from auth.users where id = any($1::text[]::uuid[])`, [`{${room.users.join(',')}}`])
          await asWriter(tx)
          await openRoom(tx, room)
          const { apply } = sink(clientOf(tx))
          const none: RoomEffectAnswer = { status: 'answered', ok: true, result: { rankingPointsByPlayerId: {} } }
          assertEquals(await apply(resultsEnvelope(room, 40)), none)
          assertEquals(await apply(resultsEnvelope(room, 40, 2)), none)
          const state = await owner(tx, () => written(tx, room))
          assertEquals([state.settlement.length, state.settlement[0].result_count, state.settlement[0].applied, state.results.length], [1, 0, true, 0])
          // And a room that finished with no human seat at all.
          const empty = roomOf([])
          await openRoom(tx, empty)
          assertEquals(await apply(resultsEnvelope(empty, 40)), { status: 'answered', ok: true, result: { rankingPointsByPlayerId: {} } })
        })
      })

      await t.step('the transaction of the results fails late: nothing of the room is written, and the retry settles it once', async () => {
        await inRollback(sql, async (tx) => {
          const room = roomOf(await createUsers(tx, 4))
          await asWriter(tx)
          await openRoom(tx, room)
          let broken = true
          // The last statement of transaction 1: the settlement row, the results, the frozen
          // columns and the e-mail candidates are already written in it.
          const fault: Fault = (query) => (broken && /set result_count =/.test(query) ? Object.assign(new Error('canceling statement due to statement timeout'), { name: 'PostgresError', code: '57014' }) : null)
          const { apply, logs } = sink(clientOf(tx, fault))
          assertEquals(await apply(resultsEnvelope(room, 40)), { status: 'retry', error: 'db-error' })
          const nothing = await owner(tx, () => written(tx, room))
          assertEquals([nothing.settlement, nothing.results, nothing.season, nothing.days, nothing.competitionDays, nothing.emails], [[], [], [], [], [], []])
          broken = false
          const answer = await apply(resultsEnvelope(room, 40, 2))
          assert(answer.status === 'answered')
          const state = await owner(tx, () => written(tx, room))
          assertEquals([state.settlement.length, state.results.length, state.emails.length], [1, 4, 4])
          assertEquals(logs.map((line) => [line.outcome, line.error ?? null, line.errorClass ?? null]), [['retry', 'db-error', 'PostgresError:57014'], ['settled', null, null]])
        })
      })

      await t.step('the standings fail: the results stay, the effect is retried, and the retry gives the points', async () => {
        await inRollback(sql, async (tx) => {
          const room = roomOf(await createUsers(tx, 4))
          await asWriter(tx)
          await openRoom(tx, room)
          let broken = true
          const fault: Fault = (query) => (broken && /insert into public\.multiplayer_season_standings/.test(query) ? Object.assign(new Error('lock timeout: a secret detail'), { name: 'PostgresError', code: '55P03' }) : null)
          const { apply, logs } = sink(clientOf(tx, fault))
          assertEquals(await apply(resultsEnvelope(room, 40)), { status: 'retry', error: 'standings-pending' })
          const pending = await owner(tx, () => written(tx, room))
          assertEquals([pending.results.length, pending.emails.length, pending.season.length], [4, 4, 0])
          assertEquals([pending.settlement[0].applied, pending.settlement[0].result_count], [false, 4])
          assert(String(pending.settlement[0].last_error).includes('lock timeout'))
          broken = false
          const answer = await apply(resultsEnvelope(room, 40, 2))
          const state = await owner(tx, () => written(tx, room))
          assertEquals(answer, settledAnswer(room, state.season.map((row) => Number(row.total_points))))
          assertEquals([state.settlement[0].applied, state.settlement[0].last_error, state.results.length, state.emails.length], [true, null, 4, 4])
          assertEquals(pending.results, state.results)
          assertEquals(logs.map((line) => [line.outcome, line.error ?? line.event ?? null, line.settlement ?? null]), [
            ['writer-event', 'mp-settlement-standings-failed', null], ['retry', 'standings-pending', 'settled'], ['replayed', null, null],
          ])
          // The database's message stays in the settlement row; the log never carries it.
          assert(!JSON.stringify(logs).includes('secret detail'))
        })
      })

      await t.step('another payload for a settled room changes no result: counted, logged, and the room still gets its points', async () => {
        await inRollback(sql, async (tx) => {
          const room = roomOf(await createUsers(tx, 4))
          await asWriter(tx)
          await openRoom(tx, room)
          const { apply, logs } = sink(clientOf(tx))
          const first = await apply(resultsEnvelope(room, 40))
          const before = await owner(tx, () => written(tx, room))
          // The same room and effect id with other names and another table (a build of mp-api
          // that builds the rows another way).
          const other = resultsEnvelope(room, 40, 2, { players: playersOf(room, (index) => `Outro ${index + 1}`).reverse() })
          const firstHash = await payloadHash(roomResultsPayload(effectOf(resultsEnvelope(room, 40))))
          assert(firstHash !== await payloadHash(roomResultsPayload(effectOf(other))))
          assertEquals(await apply(other), first)
          const after = await owner(tx, () => written(tx, room))
          assertEquals(after, { ...before, settlement: [{ ...before.settlement[0], hash_conflicts: 1 }] })
          assertEquals(logs.map((line) => [line.outcome, line.event ?? null]), [['settled', null], ['writer-event', 'mp-settlement-hash-mismatch'], ['hash-mismatch', null]])
        })
      })

      await t.step('round_played: the fixtures between two accounts, once, with the kickoff of the round; none with a deleted account', async () => {
        await inRollback(sql, async (tx) => {
          const room = roomOf(await createUsers(tx, 5))
          await asWriter(tx)
          await openRoom(tx, room)
          const { apply, logs } = sink(clientOf(tx))
          const read = () => tx.unsafe(`
            select round_number, fixture_id, competition,
              array_position($2::text[]::uuid[], user_a_id) as a, array_position($2::text[]::uuid[], user_b_id) as b,
              user_a_goals, user_b_goals, array_position($2::text[]::uuid[], winner_user_id) as winner,
              user_a_display_name, user_b_display_name, user_a_is_member, user_b_is_member,
              user_a_key ~ '^[0-9a-f]{64}$' and user_b_key ~ '^[0-9a-f]{64}$' and user_a_key <> user_b_key as keyed, played_at::text as played_at
            from public.multiplayer_head_to_head_matches where room_id = $1::uuid order by 1, 2`, [room.roomId, `{${room.users.join(',')}}`]).then((rows) => [...rows])
          assertEquals(await apply(roundEnvelope(room, 31, 1)), { status: 'answered', ok: true })
          const [kickoff] = await tx.unsafe(`select $1::text::timestamptz::text as at`, [new Date(FINISHED - 2 * 60_000).toISOString()])
          const rows = await read()
          // Seat 5 played the CPU: no row. The accounts of a row are in id order, goals with them.
          assertEquals(rows.map((row) => [row.round_number, row.fixture_id, row.competition, row.keyed, row.played_at]), [
            [1, 'r1m1', 'brasileirao', true, kickoff.at], [1, 'r1m2', 'brasileirao', true, kickoff.at],
          ])
          for (const row of rows) {
            const home = row.fixture_id === 'r1m1' ? 1 : 3
            const [homeGoals, awayGoals] = row.a === home ? [row.user_a_goals, row.user_b_goals] : [row.user_b_goals, row.user_a_goals]
            assertEquals([row.a, row.b].sort(), [home, home + 1])
            assertEquals([homeGoals, awayGoals, row.winner], row.fixture_id === 'r1m1' ? [2, 1, 1] : [2, 2, null])
            assertEquals([row.user_a_display_name, row.user_a_is_member], [`Jogador ${row.a}`, row.a === 1])
          }
          // The same round again: nothing written.
          assertEquals(await apply(roundEnvelope(room, 31, 1, 2)), { status: 'answered', ok: true })
          assertEquals(await read(), rows)
          // An account is deleted: its rows go with it (the foreign key), and the next round files
          // only the fixture between accounts that exist, instead of failing on every retry.
          await owner(tx, () => tx.unsafe(`delete from auth.users where id = $1::uuid`, [room.users[0]]))
          assertEquals(await apply(roundEnvelope(room, 32, 2)), { status: 'answered', ok: true })
          assertEquals((await read()).map((row) => [row.round_number, row.fixture_id]), [[1, 'r1m2'], [2, 'r2m2']])
          assertEquals(logs.map((line) => [line.kind, line.outcome, line.fixtures, line.written]), [
            ['round_played', 'applied', 2, 2], ['round_played', 'unchanged', 2, 0], ['round_played', 'applied', 2, 1],
          ])
          const text = JSON.stringify(logs)
          for (const id of [...room.users, ...room.seats]) assert(!text.includes(id))
          // One human: no fixture between accounts, nothing to write, answered.
          const alone = roomOf([room.users[1]])
          await openRoom(tx, alone)
          assertEquals(await apply(roundEnvelope(alone, 31, 1)), { status: 'answered', ok: true })
          assertEquals(logs.at(-1), { evt: 'mp-room-effect', effectId: `${alone.roomId}:31`, kind: 'round_played', seq: 31, attempt: 1, outcome: 'unchanged', fixtures: 0, written: 0 })
        })
      })

      await t.step('the head-to-head statement passes the checks of the table with the longest values a room sends', async () => {
        await inRollback(sql, async (tx) => {
          // The accounts of a row go in id order (a check of the table; multiplayerHeadToHeadRows sorts them).
          const room = roomOf((await createUsers(tx, 2)).sort())
          await asWriter(tx)
          await openRoom(tx, room)
          const fixture = {
            fixture_id: 'x'.repeat(160), user_a_id: room.users[0], user_b_id: room.users[1], user_a_key: 'a'.repeat(64), user_b_key: 'b'.repeat(64),
            user_a_display_name: 'N'.repeat(24), user_b_display_name: 'Jogador', user_a_is_member: true, user_b_is_member: false,
            user_a_goals: 30, user_b_goals: 0, winner_user_id: room.users[0], played_at: new Date(FINISHED).toISOString(),
          }
          const [first] = await tx.unsafe(HEAD_TO_HEAD_SQL, [JSON.stringify([fixture]), room.roomId, 'copadobrasil', '7'])
          const [second] = await tx.unsafe(HEAD_TO_HEAD_SQL, [JSON.stringify([fixture]), room.roomId, 'copadobrasil', '7'])
          assertEquals([first.written, second.written], [1, 0])
        })
      })

      await t.step('two deliveries of the same results at the same moment, on two connections: settled once', async () => {
        const a = connectSettlementSql(url as string, 1)
        const b = connectSettlementSql(url as string, 1)
        const users: string[] = []
        const room = { current: null as RoomFixture | null }
        try {
          await sql.begin(async (tx) => { users.push(...await createUsers(tx, 4)) })
          room.current = roomOf(users)
          await openRoom(sql, room.current)
          await sql.unsafe('grant mp_api_writer to current_user')
          for (const client of [a, b]) {
            await client.unsafe('set role mp_api_writer')
            await client.unsafe(`set search_path = ''`)
            assertEquals((await client.unsafe('select current_user::text as role'))[0].role, 'mp_api_writer')
          }
          await checkMatchHistory(sql, room.current, a, b)
          const left = sink(a)
          const right = sink(b)
          const answers = await Promise.all([left.apply(resultsEnvelope(room.current, 40)), right.apply(resultsEnvelope(room.current, 40))])
          // One wrote the results; the other found them (it waited for the first one's commit).
          const outcomes = [...left.logs, ...right.logs].map((line) => line.outcome).sort()
          assertEquals(outcomes, ['replayed', 'settled'])
          assert(answers[0].status === 'answered' && answers[1].status === 'answered')
          assertEquals(answers[0], answers[1])
          const [counts] = await sql.unsafe(`
            select (select count(*)::int from public.multiplayer_results where room_id = $1::uuid) as results,
              (select count(*)::int from public.multiplayer_room_settlements where room_id = $1::uuid and standings_applied_at is not null and hash_conflicts = 0) as settlements,
              (select count(*)::int from public.multiplayer_season_standings where user_id = any($2::text[]::uuid[]) and results_counted = 1) as standings,
              (select count(*)::int from public.email_automation_candidate_state where user_id = any($2::text[]::uuid[])) as emails`,
          [room.current.roomId, `{${users.join(',')}}`])
          assertEquals(counts, { results: 4, settlements: 1, standings: 4, emails: 4 })
        } finally {
          for (const client of [a, b]) await (client as unknown as { end(): Promise<void> }).end()
          await sql.unsafe('revoke mp_api_writer from current_user')
          if (room.current) {
            await sql.unsafe(`delete from public.multiplayer_room_settlements where room_id = $1::uuid`, [room.current.roomId])
            await sql.unsafe(`delete from public.multiplayer_room_directory where room_id = $1::uuid`, [room.current.roomId])
          }
          if (users.length > 0) await sql.unsafe(`delete from auth.users where id = any($1::text[]::uuid[])`, [`{${users.join(',')}}`])
        }
      })
    } finally {
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
