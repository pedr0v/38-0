// End-to-end check of the Weekend League rotation (0173) against the db:verify database.
//
// Run by scripts/verify-migrations.mjs right after the migrations, like tests/deno/mpSettlementDb.ts:
//   MP_SETTLEMENT_DB_URL=postgres://...@127.0.0.1:<port>/postgres \
//     deno test --allow-net --allow-env --allow-read --allow-import tests/deno/weekendRotationDb.ts
// Not a Vitest file (no .test.ts suffix): it needs Deno and a database.
//
// The same 16 accounts play eight Weekend rooms, one per relevant draw: every format and every
// draft/pool option twice, two rooms with CPU seats, the last four under the 1.5x multiplier. Each
// room goes through the real path of the server, except HTTP and the draft screens:
//   enter_weekend_league with the draw (p_rotation, as multiplayer-room sends it) -> the stored room
//   -> the server engine bundle plays every round on the stored state -> buildMultiplayerResultRows
//   -> the settlement writer (MP_STANDINGS_WRITE=on). Then the Weekend ranking (SQL) must equal the
//   points of each room, and the standings the writer kept must equal the SQL ranking.
// Then the queue rules around the draw: with WEEKEND_ROTATION=0 (the 0162 overload), a full drawn
// classic lobby makes the 17th entrant watch (0174); and the draw stays with the event until a room
// starts, so leaving a lobby and entering again keeps the mode (0175).
// Everything it creates is deleted at the end.
import { assert, assertEquals } from 'jsr:@std/assert@1'
import { compareWeekendEvent } from '../../supabase/functions/_shared/mpSettlement/compare.ts'
import { settlementPayload } from '../../supabase/functions/_shared/mpSettlement/compute.ts'
import { connectSettlementSql } from '../../supabase/functions/_shared/mpSettlement/postgres.ts'
import { settleRoom, type SqlClient } from '../../supabase/functions/_shared/mpSettlement/writer.ts'
import { humanRanks, seasonRawPoints, type ScoringResult } from '../../supabase/functions/_shared/mpScoring/index.ts'
import { sum } from '../../supabase/functions/_shared/mpScoring/pgNumeric.ts'
import { buildMultiplayerResultRows } from '../../supabase/functions/_shared/multiplayerResultRows.ts'
import { buildAuthoritativeMultiplayerLiveRound } from '../../supabase/functions/_shared/engineBundle.mjs'
import { WEEKEND_FORMAT_ROUNDS, weekendRotationOf, type WeekendFormat, type WeekendRotation } from '../../src/weekendRotation.ts'

type Row = Record<string, unknown>

const url = Deno.env.get('MP_SETTLEMENT_DB_URL')
const NOW = Date.now()
const EVENT_ID = `test-weekend-rotation-${NOW.toString(36)}`
const ENGINE_VERSION = 7
const silent = () => {}

// Every format and every draft/pool option twice.
const ROOMS: { draw: WeekendRotation; humans: number }[] = [
  { draw: { draftKind: 'classic', pool: 'full', format: 'knockout16' }, humans: 16 },
  { draw: { draftKind: 'classic', pool: 'clubs', format: 'league16' }, humans: 16 },
  { draw: { draftKind: 'classic', pool: 'nations', format: 'groups16' }, humans: 12 },
  { draw: { draftKind: 'live', pool: 'full', format: 'champions16' }, humans: 16 },
  { draw: { draftKind: 'live', pool: 'full', format: 'knockout16' }, humans: 16 },
  { draw: { draftKind: 'classic', pool: 'nations', format: 'league16' }, humans: 12 },
  { draw: { draftKind: 'classic', pool: 'clubs', format: 'champions16' }, humans: 16 },
  { draw: { draftKind: 'classic', pool: 'full', format: 'groups16' }, humans: 16 },
]
// Rooms from this index on start after the multiplier.
const MULTIPLIER_FROM_ROOM = 4

const POSITIONS = ['GOL', 'LD', 'ZAG', 'ZAG', 'LE', 'VOL', 'MEI', 'MEI', 'PD', 'CA', 'PE']
const makeXi = (overall: number, tag: string) => POSITIONS.map((pos, index) => ({ pos, name: `${tag} ${pos} ${index + 1}`, overall }))

async function json<T = Row>(sql: SqlClient, query: string, params: unknown[] = []): Promise<T[]> {
  const rows = await sql.unsafe(query, params)
  return rows.map((row) => {
    const value = (row as Row).row
    return (typeof value === 'string' ? JSON.parse(value) : value) as T
  })
}

async function loadRoom(sql: SqlClient, roomId: string): Promise<Row> {
  const [room] = await json(sql, `select to_jsonb(r) as row from public.multiplayer_rooms r where r.id = $1::uuid`, [roomId])
  return room
}

async function loadPlayers(sql: SqlClient, roomId: string): Promise<Row[]> {
  return await json(sql, `select to_jsonb(p) as row from public.multiplayer_players p where p.room_id = $1::uuid order by p.slot_number`, [roomId])
}

// enter_weekend_league as multiplayer-room calls it: with the draw (0173 overload) or, with
// WEEKEND_ROTATION=0, without it (0162 overload). p_groups follows p_live_draft, as in the function.
async function enterWeekend(sql: SqlClient, user: string, hash: string, draw: WeekendRotation | null, liveDraft = true): Promise<Row> {
  const [entered] = draw
    ? await json(sql, `select public.enter_weekend_league($1::uuid, $2, $3, false, false, $4, $5, $5, $6::text::jsonb) as row`,
      [user, `Técnico ${hash}`, hash, ENGINE_VERSION, liveDraft, JSON.stringify(draw)])
    : await json(sql, `select public.enter_weekend_league($1::uuid, $2, $3, false, false, $4, $5, $5) as row`,
      [user, `Técnico ${hash}`, hash, ENGINE_VERSION, liveDraft])
  return entered
}

async function roomIdOf(sql: SqlClient, code: unknown): Promise<string> {
  const [{ id }] = await sql.unsafe(`select id::text as id from public.multiplayer_rooms where code = $1`, [String(code)])
  return String(id)
}

// Runs a service-role RPC: the presence and draft-start RPCs check auth.role(), as PostgREST sets it.
async function asServiceRole(sql: SqlClient, query: string, params: unknown[]): Promise<Row[]> {
  return await sql.begin(async (tx) => {
    await tx.unsafe(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`)
    return await tx.unsafe(query, params) as unknown as Row[]
  })
}

// A player leaves a lobby the way multiplayer-room's leave does: the presence reconciliation marks
// the seat left, and a lobby without humans closes (finished, never started).
async function leaveLobby(sql: SqlClient, roomId: string, playerId: unknown): Promise<void> {
  await asServiceRole(sql, `select 1 from public.reconcile_multiplayer_room_presence($1::uuid, now() - interval '3 minutes',
    now() - interval '90 seconds', now(), $2::uuid, 2)`, [roomId, String(playerId)])
}

// multiplayer-room's startDraft: it claims the lobby (status drafting, with a token) and builds the
// draft. When that fails, it rolls the claim back to the lobby with the original settings.
async function claimStart(sql: SqlClient, roomId: string): Promise<{ token: string; original: Row }> {
  const original = (await loadRoom(sql, roomId)).settings as Row
  const token = crypto.randomUUID()
  const claimed = await sql.unsafe(`update public.multiplayer_rooms set status = 'drafting', started_at = now(), updated_at = now(),
      settings = (settings - 'lobbyReadyAt') || jsonb_build_object('draftInitialization', jsonb_build_object('token', $2::text, 'claimedAt', now()))
    where id = $1::uuid and status = 'lobby' returning id`, [roomId, token])
  assertEquals(claimed.length, 1, 'the start claims the lobby')
  return { token, original }
}

async function rollbackStart(sql: SqlClient, roomId: string, claim: { token: string; original: Row }): Promise<void> {
  const [rolled] = await asServiceRole(sql, `select public.rollback_multiplayer_draft_initialization($1::uuid, $2::uuid, $3::text::jsonb, now()) as ok`,
    [roomId, claim.token, JSON.stringify(claim.original)])
  assertEquals(rolled.ok, true, 'the failed start rolls back to the lobby')
}

// What multiplayer-room's cleanLiveState keeps of a round: missing lists become [], flags booleans.
function stored(state: Row): Row {
  return JSON.parse(JSON.stringify({
    ...state,
    readyPlayerIds: [],
    advancingPlayerIds: state.advancingPlayerIds ?? [],
    eliminatedPlayerIds: state.eliminatedPlayerIds ?? [],
    eliminationLabels: state.eliminationLabels ?? {},
    allHumansEliminated: state.allHumansEliminated === true,
    tournamentComplete: state.tournamentComplete === true,
    table: state.table ?? [],
    bracket: state.bracket ?? [],
    scorers: state.scorers ?? [],
    assists: state.assists ?? [],
  }))
}

function losersOf(liveState: Row, label: string): string[] {
  const round = (liveState.bracket as Row[] | undefined ?? []).find((entry) => entry.label === label)
  return ((round?.fixtures as Row[] | undefined) ?? []).map((fixture) =>
    String(fixture.winnerPlayerId === fixture.homePlayerId ? fixture.awayPlayerId : fixture.homePlayerId))
}

// The stage every seat reached, as final_rank ranges (src/weekendRotation.ts).
function expectedRankRanges(format: WeekendFormat, liveState: Row): Map<string, [number, number]> {
  const ranges = new Map<string, [number, number]>()
  const set = (ids: string[], low: number, high: number) => ids.forEach((id) => ranges.set(id, [low, high]))
  const table = ((liveState.table as Row[] | undefined) ?? []).map((row) => String(row.playerId))
  ranges.set(String(liveState.championPlayerId), [1, 1])
  if (format === 'league16') {
    table.forEach((id, index) => ranges.set(id, [index + 1, index + 1]))
    return ranges
  }
  set(losersOf(liveState, 'Final'), 2, 2)
  set(losersOf(liveState, 'Semifinal'), 3, 4)
  set(losersOf(liveState, 'Quartas'), 5, 8)
  if (format === 'knockout16') set(losersOf(liveState, 'Oitavas'), 9, 16)
  if (format === 'champions16') {
    set(losersOf(liveState, 'play-off'), 9, 12)
    table.slice(12).forEach((id, index) => ranges.set(id, [13 + index, 13 + index]))
  }
  if (format === 'groups16') {
    for (const group of (liveState.groups as Row[] | undefined) ?? []) {
      const ids = ((group.table as Row[] | undefined) ?? []).map((row) => String(row.playerId))
      set(ids.slice(2, 3), 9, 12)
      set(ids.slice(3, 4), 13, 16)
    }
  }
  return ranges
}

Deno.test({
  name: 'Weekend rotation rooms against Postgres',
  ignore: !url,
  sanitizeOps: false,
  sanitizeResources: false,
  async fn(t) {
    const sql = connectSettlementSql(url!, 1)
    const users = Array.from({ length: 16 }, () => crypto.randomUUID())
    // A 17th account for the kill switch step: it never sits in a room.
    const watcher = crypto.randomUUID()
    const accounts = [...users, watcher]
    const createdRooms: string[] = []
    // Expected Weekend points per user, from the stored results of each room.
    const expected = new Map<string, ScoringResult[]>()
    const titles = new Map<string, number>()
    const pointTable: string[] = []
    try {
      await sql.unsafe(`insert into auth.users (id) select jsonb_array_elements_text($1::text::jsonb)::uuid`, [JSON.stringify(accounts)])
      await sql.unsafe(`insert into public.profiles (id, paid) select jsonb_array_elements_text($1::text::jsonb)::uuid, false
        on conflict (id) do update set paid = false`, [JSON.stringify(accounts)])
      // Opens now, so enter_weekend_league picks it; the multiplier comes later.
      await sql.unsafe(`insert into public.weekend_league_events (id, starts_at, ends_at, patron_cutoff_at, points_multiplier, multiplier_starts_at)
        values ($1, now() - interval '1 minute', now() + interval '2 hours', now(), 1.5, null)`, [EVENT_ID])

      for (const [index, spec] of ROOMS.entries()) {
        const { draw, humans } = spec
        await t.step(`room ${index + 1}: ${draw.draftKind} · ${draw.pool} · ${draw.format} · ${humans} humans`, async () => {
          if (index === MULTIPLIER_FROM_ROOM) {
            await sql.unsafe(`update public.weekend_league_events set multiplier_starts_at = now() where id = $1`, [EVENT_ID])
          }
          // Every entrant brings a draw, as multiplayer-room does; only the first opens the lobby.
          let code: string | null = null
          for (const [seat, user] of users.slice(0, humans).entries()) {
            const other = { draftKind: 'classic', pool: 'full', format: draw.format === 'league16' ? 'knockout16' : 'league16' }
            const [entered] = await json(sql, `select public.enter_weekend_league($1::uuid, $2, $3, false, false, $4, true, true, $5::text::jsonb) as row`,
              [user, `Técnico ${seat + 1}`, `rotation-hash-${index}-${seat}`, ENGINE_VERSION, JSON.stringify(seat === 0 ? draw : other)])
            assert(entered.code, `seat ${seat + 1} sits in a room: ${JSON.stringify(entered)}`)
            if (seat === 0) code = String(entered.code)
            assertEquals(entered.code, code, `seat ${seat + 1} joins the open lobby`)
          }
          const [{ id: roomId }] = await sql.unsafe(`select id::text as id from public.multiplayer_rooms where code = $1`, [code])
          createdRooms.push(String(roomId))
          let room = await loadRoom(sql, String(roomId))
          assertEquals(weekendRotationOf(room), draw, 'the room stores the draw that opened it')
          assertEquals(room.capacity, 16)
          assertEquals((room.settings as Row).liveDraft === 1, draw.draftKind === 'live')

          // Start: the draft screens are not part of this test, so every seat confirms an XI. Humans
          // get spread strengths; the empty seats become CPUs, as the server's fill does.
          await sql.unsafe(`update public.multiplayer_rooms set status = 'drafting', started_at = now(), updated_at = now() where id = $1::uuid`, [roomId])
          for (let slot = humans + 1; slot <= 16; slot++) {
            await sql.unsafe(`insert into public.multiplayer_players (room_id, slot_number, display_name, guest_token_hash, is_cpu, draft_status, picks_count)
              values ($1::uuid, $2, $3, $4, true, 'joined', 0)`, [roomId, slot, `CPU ${slot}`, `cpu:${roomId}:${slot}`])
          }
          for (const player of await loadPlayers(sql, String(roomId))) {
            const slot = Number(player.slot_number)
            const overall = 60 + ((slot * 7 + index * 3) % 30)
            await sql.unsafe(`update public.multiplayer_players set xi = $2::text::jsonb, average = $3, picks_count = 11, draft_status = 'confirmed', confirmed_at = now()
              where id = $1::uuid`, [player.id, JSON.stringify(makeXi(overall, String(player.display_name))), overall])
          }
          await sql.unsafe(`update public.multiplayer_rooms set status = 'ready', updated_at = now() where id = $1::uuid`, [roomId])
          room = await loadRoom(sql, String(roomId))
          assertEquals((room.settings as Row).weekendStartedFull, humans === 16)
          assertEquals(Number(room.weekend_points_multiplier), index >= MULTIPLIER_FROM_ROOM ? 1.5 : 1)

          // Play: the server bundle builds each round from the stored room, like advanceLiveRound.
          const players = await loadPlayers(sql, String(roomId))
          let rounds = 0
          while (room.status !== 'finished') {
            const state = buildAuthoritativeMultiplayerLiveRound(room, players, 'fast') as Row | null
            assert(state, `round ${rounds + 1} builds`)
            const next = stored(state)
            assertEquals(next.roundNumber, Number(room.current_round) + 1)
            await sql.unsafe(`update public.multiplayer_rooms set live_state = $2::text::jsonb, current_round = current_round + 1, status = $3, updated_at = now()
              where id = $1::uuid`, [roomId, JSON.stringify(next), next.tournamentComplete ? 'finished' : 'ready'])
            room = await loadRoom(sql, String(roomId))
            rounds++
            assert(rounds <= WEEKEND_FORMAT_ROUNDS[draw.format], 'no round after the last one')
          }
          const liveState = room.live_state as Row
          assert(liveState.tournamentComplete)
          // A room ends early only when every human is out, after simulating the rest.
          if (rounds < WEEKEND_FORMAT_ROUNDS[draw.format]) assert(liveState.allHumansEliminated)

          // Results: the server's row builder and the settlement writer.
          const built = buildMultiplayerResultRows({
            room, players, liveState, dailyAttemptByUser: new Map(), fallbackEngineVersion: ENGINE_VERSION, now: new Date().toISOString(),
          })
          assert(built, 'the room writes results')
          assertEquals(built.rows.length, humans)
          const payload = settlementPayload({
            roomId: built.roomId, roomCode: built.roomCode, competition: built.competition,
            weekendPointsMultiplier: room.weekend_points_multiplier, finishedAt: new Date().toISOString(), rows: built.rows,
          })
          const settled = await settleRoom(sql, payload, silent, 'on')
          assertEquals(settled.write.status, 'written')

          // Final placement by the stage each seat reached.
          const ranges = expectedRankRanges(draw.format, liveState)
          const results = await sql.unsafe(`
            select r.id::text as id, r.room_id::text as room_id, r.user_id::text as user_id, r.created_at::text as created_at,
              r.season_started_at::text as season_started_at, r.competition, r.display_name, r.is_member, r.final_rank,
              r.engine_version, r.server_verified, r.human_count, r.wins, r.draws, r.losses, r.gf, r.ga, r.camp_pts, r.camp_max_pts,
              r.camp_assists, r.top_scorer, r.top_assister, r.best_squad, r.stars, r.encyclopedia, r.daily_challenge_key,
              r.daily_attempt::integer as daily_attempt, r.weekend_event_id, r.weekend_points_multiplier::text as weekend_points_multiplier
            from public.multiplayer_results r where r.room_id = $1::uuid order by r.final_rank`, [roomId]) as unknown as ScoringResult[]
          assertEquals(results.length, humans)
          const playerByUser = new Map(players.map((player) => [String(player.auth_user_id), String(player.id)]))
          for (const result of results) {
            const range = ranges.get(playerByUser.get(result.user_id)!)
            assert(range, `${draw.format}: every human has a stage`)
            assert(result.final_rank >= range[0] && result.final_rank <= range[1], `${draw.format}: final_rank ${result.final_rank} in ${range}`)
            assertEquals(result.server_verified, true)
            assertEquals(result.human_count, humans)
            assertEquals(result.weekend_event_id, EVENT_ID)
          }
          const champion = results.find((result) => playerByUser.get(result.user_id) === liveState.championPlayerId)
          if (champion) titles.set(champion.user_id, (titles.get(champion.user_id) ?? 0) + 1)
          for (const result of results) expected.set(result.user_id, [...(expected.get(result.user_id) ?? []), result])
          // The points table of the PR: the score of each placement in this room.
          const ranks = humanRanks(results)
          pointTable.push(`${draw.format} ${draw.draftKind}/${draw.pool} ${humans}h x${room.weekend_points_multiplier}: ` + results
            .map((result) => `${result.final_rank}=${seasonRawPoints({ ...result, human_rank: ranks.get(result.id)! }).toString()}`)
            .join(' '))
        })
      }

      await t.step('the Weekend ranking adds up the points of every room', async () => {
        const ranking = await sql.unsafe(`select user_id::text as user_id, total_points::bigint as points, titles::bigint as titles,
          rooms_played::bigint as rooms from public.weekend_league_ranking($1)`, [EVENT_ID])
        assertEquals(ranking.length, users.length)
        for (const row of ranking) {
          const results = expected.get(String(row.user_id)) ?? []
          // human_rank inside each room, as the ranking computes it.
          const points = results.map((result) => {
            const room = [...expected.values()].flat().filter((entry) => entry.room_id === result.room_id)
            return seasonRawPoints({ ...result, human_rank: humanRanks(room).get(result.id)! })
          })
          const total = (sum(points) ?? sum([])!).floor().toString()
          assertEquals(String(row.points), total, `points of ${row.user_id}`)
          assertEquals(Number(row.titles), titles.get(String(row.user_id)) ?? 0, `titles of ${row.user_id}`)
          assertEquals(Number(row.rooms), results.length, `rooms of ${row.user_id}`)
        }
        assertEquals([...titles.values()].reduce((a, b) => a + b, 0) <= ROOMS.length, true)
      })

      await t.step('the standings the writer kept match the SQL ranking', async () => {
        assertEquals(await compareWeekendEvent(sql, EVENT_ID), [])
      })

      // 0174: with WEEKEND_ROTATION=0 the function calls the 0162 overload. A drawn classic room has
      // 16 seats; when its start fails, the 17th entrant watches it instead of failing with room-full.
      await t.step('kill switch: a full drawn classic lobby makes the 17th entrant watch', async () => {
        const draw: WeekendRotation = { draftKind: 'classic', pool: 'clubs', format: 'knockout16' }
        const first = await enterWeekend(sql, users[0], 'switch-1', draw)
        const roomId = await roomIdOf(sql, first.code)
        createdRooms.push(roomId)
        for (const [seat, user] of users.slice(1).entries()) {
          const entered = await enterWeekend(sql, user, `switch-${seat + 2}`, draw)
          assertEquals(entered.code, first.code, `seat ${seat + 2} joins the drawn lobby`)
        }
        const room = await loadRoom(sql, roomId)
        assertEquals(weekendRotationOf(room), draw)
        assertEquals(room.capacity, 16)
        assertEquals(room.status, 'lobby')
        assertEquals((await loadPlayers(sql, roomId)).length, 16)
        // The 16 seats are taken, the start failed, and the switch is off: watch, do not sit.
        assertEquals(await enterWeekend(sql, watcher, 'switch-17', null), { watchCode: first.code })
        assertEquals((await loadPlayers(sql, roomId)).length, 16, 'the watcher takes no seat')
        // Free the queue for the next step: the start goes through, then the room ends.
        await sql.unsafe(`update public.multiplayer_rooms set status = 'drafting', started_at = now(), updated_at = now() where id = $1::uuid`, [roomId])
        await sql.unsafe(`update public.multiplayer_rooms set status = 'finished', updated_at = now() where id = $1::uuid`, [roomId])
      })

      // 0175: the draw belongs to the event until a room starts. Leaving and entering again keeps the
      // mode; a room that starts makes the next lobby draw again.
      await t.step('the draw stays with the event until a room starts', async () => {
        const kept: WeekendRotation = { draftKind: 'classic', pool: 'nations', format: 'champions16' }
        const fresh: WeekendRotation = { draftKind: 'live', pool: 'full', format: 'league16' }
        const other: WeekendRotation = { draftKind: 'classic', pool: 'clubs', format: 'groups16' }
        // Every entrant brings a new draw of the function; the lobby shows which one it plays.
        const open = async (user: string, hash: string, draw: WeekendRotation, liveDraft = true) => {
          const entered = await enterWeekend(sql, user, hash, draw, liveDraft)
          assert(entered.code, `${hash} sits in a lobby: ${JSON.stringify(entered)}`)
          const roomId = await roomIdOf(sql, entered.code)
          createdRooms.push(roomId)
          const room = await loadRoom(sql, roomId)
          assertEquals(room.status, 'lobby')
          return { roomId, playerId: entered.playerId, room, rotation: weekendRotationOf(room) }
        }
        const finish = (roomId: string) =>
          sql.unsafe(`update public.multiplayer_rooms set status = 'finished', updated_at = now() where id = $1::uuid`, [roomId])

        // A player alone in a lobby leaves and enters again: same draft, pool and format.
        const lobby1 = await open(users[0], 'draw-1', kept)
        assertEquals(lobby1.rotation, kept, 'the first lobby takes the draw of the function')
        await leaveLobby(sql, lobby1.roomId, lobby1.playerId)
        assertEquals((await loadRoom(sql, lobby1.roomId)).status, 'finished', 'the empty lobby closes')
        const lobby2 = await open(users[0], 'draw-2', fresh)
        assert(lobby2.roomId !== lobby1.roomId, 'entering again opens another lobby')
        assertEquals(lobby2.rotation, kept, 'the next lobby keeps the draw')

        // Closed rooms are deleted 5 minutes later (prune_multiplayer_rooms): the event keeps the draw.
        await leaveLobby(sql, lobby2.roomId, lobby2.playerId)
        await sql.unsafe(`delete from public.multiplayer_rooms where id in ($1::uuid, $2::uuid)`, [lobby1.roomId, lobby2.roomId])
        const lobby3 = await open(users[1], 'draw-3', other)
        assertEquals(lobby3.rotation, kept, 'another entrant gets the kept draw too')

        // A room that starts spends the draw: the next lobby takes the new draw of the function.
        await claimStart(sql, lobby3.roomId)
        await finish(lobby3.roomId)
        const lobby4 = await open(users[0], 'draw-4', fresh)
        assertEquals(lobby4.rotation, fresh, 'after a start, the next lobby draws again')

        // A start that fails rolls back to the lobby and does not spend the draw.
        const claim = await claimStart(sql, lobby4.roomId)
        await rollbackStart(sql, lobby4.roomId, claim)
        const reverted = await loadRoom(sql, lobby4.roomId)
        assertEquals(reverted.status, 'lobby')
        assertEquals(weekendRotationOf(reverted), fresh)
        await leaveLobby(sql, lobby4.roomId, lobby4.playerId)
        const lobby5 = await open(users[0], 'draw-5', other)
        assertEquals(lobby5.rotation, fresh, 'a failed start does not spend the draw')

        // WEEKEND_LIVE_DRAFT=0 with a kept live draw: the classic draft with the whole pool, same format.
        await leaveLobby(sql, lobby5.roomId, lobby5.playerId)
        const lobby6 = await open(users[0], 'draw-6', other, false)
        assertEquals(lobby6.rotation, { draftKind: 'classic', pool: 'full', format: fresh.format })
        assertEquals((lobby6.room.settings as Row).liveDraft, undefined, 'no live draft with the switch off')

        // Leave the queue free for the SQL smoke tests: the last lobby starts and ends.
        await claimStart(sql, lobby6.roomId)
        await finish(lobby6.roomId)
      })

      console.log(['Weekend rotation points by final_rank (16 seats, v4 x multiplier):', ...pointTable].join('\n  '))
    } finally {
      await sql.unsafe(`delete from public.multiplayer_room_settlements where room_id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`, [JSON.stringify(createdRooms)])
      await sql.unsafe(`delete from public.multiplayer_rooms where id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`, [JSON.stringify(createdRooms)])
      await sql.unsafe(`delete from auth.users where id = any(array(select jsonb_array_elements_text($1::text::jsonb))::uuid[])`, [JSON.stringify(accounts)])
      await sql.unsafe(`delete from public.weekend_league_standings where event_id = $1`, [EVENT_ID])
      await sql.unsafe(`delete from public.weekend_league_patron_snapshot where event_id = $1`, [EVENT_ID])
      await sql.unsafe(`delete from public.weekend_league_entries where event_id = $1`, [EVENT_ID])
      await sql.unsafe(`delete from public.weekend_league_events where id = $1`, [EVENT_ID])
      await (sql as unknown as { end(): Promise<void> }).end()
    }
  },
})
