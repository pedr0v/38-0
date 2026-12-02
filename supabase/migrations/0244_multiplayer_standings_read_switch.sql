-- Multiplayer Phase 1 (issue #1, docs/multiplayer-refactor-plan.md): the read switch. The ranking
-- reads take their numbers from the standings that the settlement writer keeps (0166; the
-- multiplayer-settlement Edge Function and its sweeper), instead of scoring every result on each
-- call (or reading the season caches of 0207 and 0211, which score them once a minute).
--
-- Each function below is the latest definition on main with only the source of the data changed:
-- same name, signature, return type, language, volatility, SECURITY DEFINER, search_path and
-- statement_timeout. CREATE OR REPLACE keeps the owner and every grant; db:verify compares the
-- metadata and the ACL of each one right before and right after this file
-- (supabase/tests/read-switch-before.sql, read-switch-after.sql). The exception is
-- settle_weekend_league: it reads what it read, and gains one wait (see its comment below).
--
--   function                              latest definition   now reads
--   multiplayer_season_ranking            0225                multiplayer_season_standings_rows (new)
--   multiplayer_previous_season_ranking   0225                the closure snapshot, as before; the live
--                                                             fallback reads multiplayer_season_standings_rows
--   multiplayer_series_table              0207                multiplayer_season_standings_rows
--   _multiplayer_profile_row              0148                multiplayer_season_standings_rows
--   club_update                           0233                multiplayer_season_standings (passport_master)
--   multiplayer_daily_ranking             0130                multiplayer_arena_standings_rows (new)
--   multiplayer_daily_status              0151                multiplayer_arena_standings ('day:' row, own rank)
--   weekend_league_ranking                0158                weekend_league_standings
--   multiplayer_competition_ranking       0208                multiplayer_competition_daily_standings
--   multiplayer_goals_ranking             0130                multiplayer_user_daily_stats
--   multiplayer_assists_ranking           0130                multiplayer_user_daily_stats
--   multiplayer_passport_status           0212                multiplayer_season_family_standings
--   settle_weekend_league                 0215                weekend_league_ranking, as before; it also
--                                                             waits until the standings count every
--                                                             result of the edition
-- _multiplayer_league_member_ranks (0205) already reads multiplayer_season_standings and is not
-- touched here (0213 points it at the season cache only while it still has the body of 0117).
--
-- What stays read-time: the Arena attempts (multiplayer_daily_attempts by consumed_at), is_member
-- and is_patron of the Weekend, loadouts, séries, user keys, the closure snapshots of a closed
-- season and the competition rows of legacy results (human_count null).
--
-- The rollback is supabase/rollback/legacy_ranking_reads.sql: the bodies these replace, as
-- pg_get_functiondef prints them on a database with main applied. db:verify applies it after the
-- checks of the switch and compares every definition and ACL with the ones captured before this
-- file. tests/read-switch-rollback.test.ts fails when a later migration re-creates one of these
-- functions, so the rollback cannot go stale.
--
-- The one difference with the bodies replaced, by design (Pedro's decision 4): a room where an
-- account was deleted after the settlement keeps its frozen scores, while the old reads ranked the
-- room again without that account. tests/deno/readSwitchDb.ts compares every function with its old
-- body on both sides of the turn of season 7, and names that case.
--
-- The functions, tables, cache and cron that the old bodies read are not dropped here: that is the
-- drop PR, after this switch has been live for 7 days with a clean nightly compare.

-- ---------------------------------------------------------------------------------------------
-- The players of a Weekend edition whose results are not all in weekend_league_standings yet.
-- Internal: settle_weekend_league waits while it returns a row, and the gate below refuses the
-- switch while an edition still to be paid has one.
--
-- It starts from the results, not from the rooms or their settlement rows. Every result stays in
-- multiplayer_results, while the room goes away (prune_multiplayer_rooms deletes a finished room 5
-- minutes after its settlement row, or 30 minutes after its results when it has none) and a room
-- written the legacy way (transaction 1 failed and the room function wrote the results itself) has
-- no settlement row. And a standings row counts results, not rooms: transaction 2 of the writer
-- (or the backfill) reads every result of the player in the edition and stores how many it read in
-- results_counted. So a player is complete when results_counted reaches the number of their
-- results that the edition counts, however those results were written.
--
-- The players are the ones weekend_league_ranking of 0158 ranks (a result of the edition inside
-- its window, from a verified room of 4 or more humans); the count is the one of the writer
-- (readSnapshot and weekendStandings in mpSettlement: every such result of the edition, also the
-- ones outside the window). latest_result_at is the newest result of the player in the edition.
-- supabase/rollout/weekend-settle-pending.sql lists the same players by edition for the operator,
-- before and after this migration; tests/deno/readSwitchDb.ts checks that both agree.
-- ---------------------------------------------------------------------------------------------
create or replace function public.weekend_league_standings_gaps(p_event_id text)
returns table (user_id uuid, results integer, counted integer, latest_result_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  with edition_results as (
    select result.user_id, result.created_at,
      coalesce(moves.original_season_started_at, result.season_started_at) >= edition.starts_at
        and coalesce(moves.original_season_started_at, result.season_started_at) < edition.ends_at as in_window
    from public.weekend_league_events edition
    join public.multiplayer_results result on result.weekend_event_id = edition.id
    left join public.multiplayer_result_season_moves moves on moves.result_id = result.id
    where edition.id = p_event_id
      and result.competition = 'weekend'
      and result.server_verified is true
      and result.engine_version >= 2
      and result.human_count >= 4
  ), players as (
    select edition_results.user_id, count(*)::integer as results, max(edition_results.created_at) as latest_result_at
    from edition_results
    group by edition_results.user_id
    having bool_or(coalesce(edition_results.in_window, false))
  )
  select players.user_id, players.results, coalesce(standing.results_counted, 0), players.latest_result_at
  from players
  left join public.weekend_league_standings standing
    on standing.event_id = p_event_id and standing.user_id = players.user_id
  where coalesce(standing.results_counted, 0) < players.results;
$$;
revoke all on function public.weekend_league_standings_gaps(text) from public, anon, authenticated;
grant execute on function public.weekend_league_standings_gaps(text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Gate. The read switch must not reach a database whose standings were never checked, and a
-- migration in supabase/migrations is applied by any later `supabase db push`. So this migration
-- aborts as a whole (mp-read-switch-gated) on a database with results unless:
--   * standings-compare.ts recorded a clean compare in multiplayer_standings_read_gate (0166)
--     in the last 24 hours, for the formula version of the frozen results, and no compare with
--     unexplained differences (multiplayer_standings_compare_mismatches) after the newest one;
--   * every result older than 10 minutes is frozen (the backfill ran);
--   * every result written between 1 hour and 10 minutes ago has a settlement row
--     (MP_STANDINGS_WRITE is shadow or on, and the sweeper runs);
--   * no settlement row has waited more than 10 minutes for its standings;
--   * no Weekend edition still to be paid (enabled, started, not settled) has a player with a
--     result older than 10 minutes that its standings do not count (weekend_league_standings_gaps):
--     the switched settle_weekend_league would wait for it, and a room that is gone, or that has
--     no settlement row, is out of the reach of the sweeper deployed before this migration (the
--     one that ships with it applies such a room on its own, see settle_weekend_league below).
--     This is the case of any age, the edition in progress at the push included; editions already
--     paid are left alone. supabase/rollout/weekend-settle-pending.sql lists them, with the rooms
--     to recover.
-- An empty database (db:verify, a new project) has nothing to compare and passes. The function
-- stays, internal, for the drop migration to call.
-- ---------------------------------------------------------------------------------------------
create or replace function public.multiplayer_standings_read_gate_check(p_now timestamptz default now())
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_formula_version smallint;
  v_release_at timestamptz;
  v_count bigint;
  v_editions bigint;
begin
  if not exists (select 1 from public.multiplayer_results) then
    return;
  end if;

  select max(result.formula_version) into v_formula_version from public.multiplayer_results result;
  select max(gate.checked_at) into v_release_at
  from public.multiplayer_standings_read_gate gate
  where gate.checked_at > p_now - interval '24 hours'
    and gate.checked_at <= p_now
    and gate.differing = 0
    and gate.formula_version = coalesce(v_formula_version, gate.formula_version);
  if v_release_at is null then
    raise exception 'mp-read-switch-gated'
      using detail = 'No clean standings compare in the last 24 hours (multiplayer_standings_read_gate).',
        hint = 'Run scripts/mp-refactor/standings-compare.ts against this database, then push again.';
  end if;

  -- A compare with unexplained differences after the newest release closes the gate again, until
  -- a later compare is clean.
  if exists (
    select 1
    from public.multiplayer_standings_compare_mismatches mismatch
    where mismatch.checked_at > v_release_at
      and mismatch.checked_at <= p_now
  ) then
    raise exception 'mp-read-switch-gated'
      using detail = 'A standings compare recorded unexplained differences after the last clean one (multiplayer_standings_compare_mismatches).',
        hint = 'Fix or explain the differences, run scripts/mp-refactor/standings-compare.ts until it records a clean compare, then push again.';
  end if;

  select count(*) into v_count
  from public.multiplayer_results result
  where result.formula_version is null
    and result.created_at < p_now - interval '10 minutes';
  if v_count > 0 then
    raise exception 'mp-read-switch-gated'
      using detail = format('%s results older than 10 minutes have no frozen score.', v_count),
        hint = 'Run scripts/mp-refactor/standings-backfill.ts, then the compare, then push again.';
  end if;

  select count(*) into v_count
  from public.multiplayer_results result
  where result.created_at >= p_now - interval '1 hour'
    and result.created_at < p_now - interval '10 minutes'
    and not exists (
      select 1 from public.multiplayer_room_settlements settlement
      where settlement.room_id = result.room_id
    );
  if v_count > 0 then
    raise exception 'mp-read-switch-gated'
      using detail = format('%s results from the last hour have no settlement row after 10 minutes.', v_count),
        hint = 'Set MP_STANDINGS_WRITE to shadow or on and check the multiplayer-settlement sweeper.';
  end if;

  -- A settled room whose standings are still not applied after 10 minutes (transaction 2 of the
  -- writer keeps failing, or the sweeper is stuck) would be missing from the reads below.
  select count(*) into v_count
  from public.multiplayer_room_settlements settlement
  where settlement.standings_applied_at is null
    and settlement.results_written_at < p_now - interval '10 minutes';
  if v_count > 0 then
    raise exception 'mp-read-switch-gated'
      using detail = format('%s settled rooms have had no standings applied for more than 10 minutes.', v_count),
        hint = 'Check the multiplayer-settlement sweeper and last_error of multiplayer_room_settlements, then push again.';
  end if;

  -- A Weekend edition still to be paid with results its standings do not count would hold its
  -- prize after the switch (settle_weekend_league waits for them), whatever the age of the room.
  select count(*), count(distinct edition.id) into v_count, v_editions
  from public.weekend_league_events edition
  cross join lateral public.weekend_league_standings_gaps(edition.id) gap
  where edition.enabled
    and edition.settled_at is null
    and edition.starts_at <= p_now
    and gap.latest_result_at < p_now - interval '10 minutes';
  if v_count > 0 then
    raise exception 'mp-read-switch-gated'
      using detail = format('%s players of %s Weekend editions still to be paid have results that weekend_league_standings does not count.', v_count, v_editions),
        hint = 'Run supabase/rollout/weekend-settle-pending.sql, apply the standings of the rooms it lists (scripts/mp-refactor/standings-recover-rooms.ts), then push again.';
  end if;
end;
$$;
revoke all on function public.multiplayer_standings_read_gate_check(timestamptz) from public, anon, authenticated;
grant execute on function public.multiplayer_standings_read_gate_check(timestamptz) to service_role;

select public.multiplayer_standings_read_gate_check();

-- Scheduling state for the legacy Weekend recovery step. One row, no link to a room or a
-- settlement: it records where to resume the scan, not which rooms have been applied.
create table if not exists public.multiplayer_weekend_recovery_cursor (
  singleton boolean primary key default true check (singleton),
  first_result_at timestamptz,
  room_id uuid,
  check ((first_result_at is null) = (room_id is null))
);
alter table public.multiplayer_weekend_recovery_cursor enable row level security;
revoke all on public.multiplayer_weekend_recovery_cursor from public, anon, authenticated, service_role;
grant select, update on public.multiplayer_weekend_recovery_cursor to service_role;
insert into public.multiplayer_weekend_recovery_cursor (singleton) values (true) on conflict do nothing;

-- ---------------------------------------------------------------------------------------------
-- Readers shared by the reads below. Internal: no grant to anon or authenticated.
-- ---------------------------------------------------------------------------------------------

-- Same columns and order as multiplayer_season_ranking_rows_for_window and
-- multiplayer_season_ranking_rows_cached (0225), whose tie-break multiplayer_season_standings_rank_idx
-- follows. p_user_id, for the rank of one player (the profile): only the rows that can be ahead of
-- that player (total_points is the first key), so the rank is the same and the rows behind are never
-- sorted. A player with no standing gets no row.
create or replace function public.multiplayer_season_standings_rows(
  p_season_start timestamptz,
  p_season_end timestamptz,
  p_season_key text,
  p_user_id uuid default null
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint,
  families_played bigint,
  passport_complete boolean,
  season_key text,
  season_ends_at timestamptz,
  passport_miles bigint,
  passport_level integer,
  passport_all_competitions boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select row_number() over (
      order by standings.total_points desc, standings.passport_level desc, standings.passport_complete desc,
        standings.families_played desc, standings.titles desc, standings.rooms_played asc,
        standings.display_name asc, standings.user_id asc
    ) as rank,
    standings.user_id, standings.display_name, standings.is_member, standings.total_points,
    standings.titles::bigint, standings.rooms_played::bigint, standings.families_played::bigint,
    standings.passport_complete, $3 as season_key, $2 as season_ends_at,
    standings.passport_miles, standings.passport_level, standings.passport_all_competitions
  from public.multiplayer_season_standings standings
  where standings.season_key = $3::date
    and ($4 is null or standings.total_points >= (
      select own.total_points from public.multiplayer_season_standings own
      where own.season_key = $3::date and own.user_id = $4
    ));
$$;
revoke all on function public.multiplayer_season_standings_rows(timestamptz, timestamptz, text, uuid)
  from public, anon, authenticated;
grant execute on function public.multiplayer_season_standings_rows(timestamptz, timestamptz, text, uuid)
  to service_role;

-- Same columns and order as multiplayer_arena_ranking_rows_for_window (0131). attempts_used is a
-- read-time count by consumed_at, as in the SQL it replaces. p_user_id: the rank of one player (the
-- Arena status), from the rows that can be ahead of that player, as above.
create or replace function public.multiplayer_arena_standings_rows(
  p_season_start timestamptz,
  p_season_end timestamptz,
  p_season_key text,
  p_user_id uuid default null
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  stars integer,
  attempts_used bigint
)
language sql
stable
security definer
set search_path = public
as $$
  with board as (
    select standings.user_id, standings.display_name, standings.is_member, standings.total_points, standings.stars
    from public.multiplayer_arena_standings standings
    where standings.window_key = 'season:' || $3
      and ($4 is null or standings.total_points >= (
        select own.total_points from public.multiplayer_arena_standings own
        where own.window_key = 'season:' || $3 and own.user_id = $4
      ))
  ),
  attempts as (
    select daily_attempts.user_id, count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts daily_attempts
    where daily_attempts.consumed_at >= $1
      and daily_attempts.consumed_at < $2
      and ($4 is null or daily_attempts.user_id in (select board.user_id from board))
    group by daily_attempts.user_id
  )
  select row_number() over (
      order by standings.total_points desc, standings.stars desc,
        coalesce(attempts.attempts_used, 0) asc,
        standings.display_name asc, standings.user_id asc
    ) as rank,
    standings.user_id, standings.display_name, standings.is_member,
    standings.total_points, standings.stars,
    coalesce(attempts.attempts_used, 0)::bigint as attempts_used
  from board standings
  left join attempts on attempts.user_id = standings.user_id;
$$;
revoke all on function public.multiplayer_arena_standings_rows(timestamptz, timestamptz, text, uuid)
  from public, anon, authenticated;
grant execute on function public.multiplayer_arena_standings_rows(timestamptz, timestamptz, text, uuid)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- Season. Previous definitions: 0225 (both); the season board read the cache of 0207/0211.
-- ---------------------------------------------------------------------------------------------

create or replace function public.multiplayer_season_ranking(
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint,
  families_played bigint,
  passport_complete boolean,
  season_key text,
  season_ends_at timestamptz,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text,
  series text,
  passport_level integer,
  passport_all_competitions boolean
)
language sql
security definer
set search_path = public
set statement_timeout = '15s'
as $$
  with params as (
    select greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value
  ), ranked as materialized (
    select ranking.*
    from public.multiplayer_current_season_window() season_window
    cross join lateral public.multiplayer_season_standings_rows(
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    ) ranking
  ), page_rows as (
    select ranked.* from ranked
    order by ranked.rank
    limit (select limit_value from params)
    offset (select offset_value from params)
  ), caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null
      and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  -- The série of each row replaces the old point divisions on the board. A missing
  -- assignment means Série D. Before the draw of the season, the column is null.
  select combined.rank, combined.user_id, combined.display_name, combined.is_member,
    combined.total_points, combined.titles, combined.rooms_played, combined.families_played,
    combined.passport_complete, combined.season_key, combined.season_ends_at,
    loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key,
    case when series_state.drawn then coalesce(assignments.series, 'D') end as series,
    combined.passport_level, combined.passport_all_competitions
  from (
    select page_rows.* from page_rows
    union all
    select caller_row.* from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  left join public.multiplayer_series_assignments assignments
    on assignments.season_key = combined.season_key and assignments.user_id = combined.user_id
  cross join lateral (
    select exists (
      select 1 from public.multiplayer_series_assignments drawn_rows
      where drawn_rows.season_key = combined.season_key and drawn_rows.series in ('A', 'B', 'C')
    ) as drawn
  ) series_state
  order by combined.rank;
$$;

create or replace function public.multiplayer_previous_season_ranking(
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint,
  families_played bigint,
  passport_complete boolean,
  season_key text,
  season_ends_at timestamptz,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text,
  passport_level integer,
  passport_all_competitions boolean
)
language plpgsql
security definer
set search_path = public
set statement_timeout = '15s'
as $$
begin
  perform public.award_multiplayer_season_rewards();

  -- The output columns are also PL/pgSQL variables. Every new reference stays qualified.
  return query
  with params as (
    select greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value
  ), previous_window as (
    select * from public.multiplayer_previous_season_window()
  ), archived as (
    select snapshots.rank, snapshots.user_id, snapshots.display_name,
      snapshots.is_member, snapshots.total_points, snapshots.titles,
      snapshots.rooms_played, snapshots.families_played,
      snapshots.passport_complete, snapshots.season_key,
      snapshots.season_end as season_ends_at,
      coalesce(snapshots.passport_level, 0) as passport_level,
      coalesce(snapshots.passport_all_competitions, false) as passport_all_competitions
    from public.multiplayer_season_ranking_snapshots snapshots
    join previous_window using (season_key)
  ), live_fallback as (
    select ranking.rank, ranking.user_id, ranking.display_name,
      ranking.is_member, ranking.total_points, ranking.titles,
      ranking.rooms_played, ranking.families_played,
      ranking.passport_complete, ranking.season_key,
      ranking.season_ends_at,
      ranking.passport_level, ranking.passport_all_competitions
    from previous_window
    cross join lateral public.multiplayer_season_standings_rows(
      previous_window.season_start,
      previous_window.season_end,
      previous_window.season_key
    ) ranking
    where not exists (select 1 from archived)
  ), ranked as (
    select * from archived
    union all
    select * from live_fallback
  ), page_rows as (
    select ranked.* from ranked
    order by ranked.rank
    limit (select limit_value from params)
    offset (select offset_value from params)
  ), caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null
      and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select combined.rank, combined.user_id, combined.display_name, combined.is_member,
    combined.total_points, combined.titles, combined.rooms_played, combined.families_played,
    combined.passport_complete, combined.season_key, combined.season_ends_at,
    loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key,
    combined.passport_level, combined.passport_all_competitions
  from (
    select page_rows.* from page_rows
    union all
    select caller_row.* from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  order by combined.rank;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Séries (0207: the season cache), profile (0148: the profile season cache) and the
-- passport_master title of the club (0233: the live season ranking).
-- ---------------------------------------------------------------------------------------------

create or replace function public.multiplayer_series_table(
  p_series text default null,
  p_limit integer default 30,
  caller uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '15s'
as $$
declare
  v_start timestamptz;
  v_end timestamptz;
  v_key text;
  v_number integer;
  v_series text;
  v_caller_series text;
  v_limit integer := greatest(1, least(coalesce(p_limit, 30), 100));
  v_promotion_spots integer;
  v_relegation_spots integer;
  v_result jsonb;
begin
  select season_window.season_start, season_window.season_end, season_window.season_key, season_window.season_number
  into v_start, v_end, v_key, v_number
  from public.multiplayer_season_window_at(now()) season_window;

  if caller is not null then
    select assignments.series into v_caller_series
    from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key and assignments.user_id = caller;
    v_caller_series := coalesce(v_caller_series, 'D');
  end if;

  v_series := coalesce(upper(nullif(btrim(p_series), '')), v_caller_series, 'A');
  if v_series not in ('A', 'B', 'C', 'D') then
    raise exception 'multiplayer-series-invalid' using errcode = '22023';
  end if;

  select rules.promotion_spots, rules.relegation_spots
  into v_promotion_spots, v_relegation_spots
  from public.multiplayer_series_rules() rules
  where rules.series = v_series;

  if not exists (
    select 1 from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key and assignments.series in ('A', 'B', 'C')
  ) then
    return jsonb_build_object(
      'ready', false,
      'season_key', v_key,
      'season_number', v_number,
      'season_ends_at', v_end,
      'series', v_series,
      'size', 0,
      'promotion_spots', v_promotion_spots,
      'relegation_spots', v_relegation_spots,
      'extra_promotion_spots', 0,
      'caller', null,
      'rows', '[]'::jsonb
    );
  end if;

  with ranking as materialized (
    select ranking_rows.rank, ranking_rows.user_id, ranking_rows.display_name, ranking_rows.is_member,
      ranking_rows.total_points, ranking_rows.titles, ranking_rows.rooms_played
    from public.multiplayer_season_standings_rows(v_start, v_end, v_key) ranking_rows
  ), assigned as (
    select assignments.user_id, assignments.series, assignments.seed_rank, assignments.movement,
      assignments.previous_series, assignments.display_name
    from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key
  ), members as (
    select assigned.series, assigned.user_id, assigned.seed_rank, assigned.movement, assigned.previous_series,
      ranking.rank as season_rank,
      coalesce(ranking.display_name, assigned.display_name) as display_name,
      ranking.is_member,
      coalesce(ranking.total_points, 0) as total_points,
      coalesce(ranking.rooms_played, 0) as rooms_played,
      coalesce(ranking.titles, 0) as titles
    from assigned
    left join ranking on ranking.user_id = assigned.user_id
    where assigned.series in ('A', 'B', 'C')
    union all
    select 'D', ranking.user_id, null::integer, assigned.movement, assigned.previous_series,
      ranking.rank, ranking.display_name, ranking.is_member,
      ranking.total_points, ranking.rooms_played, ranking.titles
    from ranking
    left join assigned on assigned.user_id = ranking.user_id
    where assigned.user_id is null or assigned.series = 'D'
  ), positioned as (
    select members.*,
      row_number() over (
        partition by members.series
        order by members.season_rank asc nulls last, members.seed_rank asc nulls last, members.user_id
      ) as position,
      count(*) over (partition by members.series) as series_size
    from members
  ), ruled as (
    select positioned.*, rules.tier, rules.promotion_spots, rules.relegation_spots,
      rules.tier < 4 and positioned.total_points <= 0 as without_points
    from positioned
    join public.multiplayer_series_rules() rules on rules.series = positioned.series
  ), extra as (
    select ruled.tier + 1 as tier,
      count(*) filter (
        where ruled.without_points and ruled.position <= ruled.series_size - ruled.relegation_spots
      ) as extra_spots
    from ruled
    group by ruled.tier
  ), zoned as materialized (
    select ruled.*,
      coalesce(extra.extra_spots, 0) as extra_promotion_spots,
      case
        when ruled.promotion_spots > 0 and ruled.total_points > 0
          and ruled.position <= ruled.promotion_spots + coalesce(extra.extra_spots, 0) then 'promotion'
        when ruled.relegation_spots > 0
          and (ruled.without_points or ruled.position > ruled.series_size - ruled.relegation_spots) then 'relegation'
      end as zone
    from ruled
    left join extra on extra.tier = ruled.tier
  )
  select jsonb_build_object(
    'ready', true,
    'season_key', v_key,
    'season_number', v_number,
    'season_ends_at', v_end,
    'series', v_series,
    'size', coalesce((select max(zoned.series_size) from zoned where zoned.series = v_series), 0),
    'promotion_spots', v_promotion_spots,
    'relegation_spots', v_relegation_spots,
    'extra_promotion_spots', coalesce((
      select extra.extra_spots
      from extra
      join public.multiplayer_series_rules() rules on rules.tier = extra.tier
      where rules.series = v_series and rules.promotion_spots > 0
    ), 0),
    'caller', case when caller is null then null else coalesce(
      (
        select jsonb_build_object(
          'series', zoned.series,
          'position', zoned.position,
          'total_points', zoned.total_points,
          'zone', zoned.zone,
          'movement', zoned.movement,
          'previous_series', zoned.previous_series
        )
        from zoned
        where zoned.user_id = caller
      ),
      (
        select jsonb_build_object(
          'series', coalesce(assigned.series, 'D'),
          'position', null,
          'total_points', 0,
          'zone', null,
          'movement', assigned.movement,
          'previous_series', assigned.previous_series
        )
        from (select 1) single_row
        left join assigned on assigned.user_id = caller
      )
    ) end,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'position', zoned.position,
        'user_id', zoned.user_id,
        'user_key', profiles.user_key,
        'display_name', coalesce(
          nullif(btrim(zoned.display_name), ''),
          nullif(btrim(profiles.display_name), ''),
          'Jogador'
        ),
        'is_member', coalesce(zoned.is_member, public.is_member(profiles), false),
        'total_points', zoned.total_points,
        'rooms_played', zoned.rooms_played,
        'titles', zoned.titles,
        'zone', zoned.zone,
        'movement', zoned.movement,
        'is_caller', zoned.user_id is not distinct from caller,
        'is_patron', coalesce(loadout.is_patron, false),
        'equipped_frame_key', loadout.equipped_frame_key,
        'equipped_medal_key', loadout.equipped_medal_key
      ) order by zoned.position)
      from zoned
      left join public.profiles profiles on profiles.id = zoned.user_id
      left join lateral public.multiplayer_player_loadout(zoned.user_id) loadout on true
      where zoned.series = v_series
        and (v_series <> 'D' or zoned.position <= v_limit or zoned.user_id is not distinct from caller)
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$$;

create or replace function public._multiplayer_profile_row(profile_user_id uuid)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  is_patron boolean,
  member_since timestamptz,
  equipped_frame_key text,
  equipped_medal_key text,
  medals jsonb,
  current_season jsonb
)
language sql
security definer
set search_path = public
as $$
  select profiles.multiplayer_slug as slug,
    profiles.user_key,
    profiles.display_name,
    profiles.multiplayer_bio as bio,
    profiles.multiplayer_theme as theme,
    coalesce(auth.uid() = profiles.id, false) as is_owner,
    public.is_member(profiles) as is_member,
    public.is_patron(profiles) as is_patron,
    profiles.member_since,
    case
      when loadouts.frame_key = 'patron' and public.is_patron(profiles) then loadouts.patron_frame_key
      when loadouts.frame_key = 'patron' and equipped_award.medal_key is not null then equipped_award.medal_key
      when loadouts.frame_key = 'patron' and public.is_member(profiles) then 'member'
      when loadouts.frame_key = 'member' then 'member'
      when loadouts.frame_key = 'medal' then equipped_award.medal_key
      else null
    end as equipped_frame_key,
    equipped_award.medal_key as equipped_medal_key,
    coalesce(gallery.medals, '[]'::jsonb) as medals,
    season.current_season
  from public.profiles profiles
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = profiles.id
  left join public.multiplayer_medal_awards equipped_award
    on loadouts.frame_key in ('medal', 'patron')
    and equipped_award.id = loadouts.award_id
    and equipped_award.user_id = profiles.id
  left join lateral (
    select jsonb_agg(
      jsonb_build_object(
        'medal_key', awards.medal_key,
        'season_key', awards.season_key,
        'final_rank', awards.final_rank,
        'awarded_at', awards.awarded_at,
        'equipped', loadouts.frame_key in ('medal', 'patron') and loadouts.award_id = awards.id
      )
      order by
        (loadouts.frame_key in ('medal', 'patron') and loadouts.award_id = awards.id) desc,
        awards.awarded_at desc,
        awards.final_rank asc nulls last,
        awards.medal_key
    ) as medals
    from public.multiplayer_medal_awards awards
    where awards.user_id = profiles.id
  ) gallery on true
  left join lateral (
    -- The keys of the profile season cache (0148: to_jsonb of a season ranking row, without user_id).
    select to_jsonb(ranking) - 'user_id' as current_season
    from public.multiplayer_current_season_window() season_window
    cross join lateral public.multiplayer_season_standings_rows(
      season_window.season_start,
      season_window.season_end,
      season_window.season_key,
      profiles.id
    ) ranking
    where ranking.user_id = profiles.id
  ) season on true
  where profiles.id = profile_user_id;
$$;

create or replace function public.club_update(p_slug text,p_bio text,p_theme text,p_identity jsonb,p_frame text,p_medal uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p public.profiles%rowtype; c jsonb; member boolean; patron boolean; k text; medal_key text; normalized_slug text; frame_award uuid;
begin
 if auth.uid() is null then raise exception 'club-auth-required' using errcode='42501'; end if;
 select * into strict p from public.profiles where id=auth.uid() for update;
 member:=public.is_member(p) or public.is_patron(p); patron:=public.is_patron(p);
 if p_identity is null or jsonb_typeof(p_identity)<>'object' then raise exception 'club-invalid-identity'; end if;
 c:=jsonb_build_object(
  'clubName',btrim(coalesce(p_identity->>'clubName','')),'initials',upper(btrim(coalesce(p_identity->>'initials',''))),
  'shape',coalesce(p_identity->>'shape','shield'),'primary',lower(coalesce(p_identity->>'primary','#245b3d')),'secondary',lower(coalesce(p_identity->>'secondary','#f4ecd3')),
  'stadium',btrim(coalesce(p_identity->>'stadium','')),'pitch',coalesce(p_identity->>'pitch','plain'),'title',coalesce(p_identity->>'title','coach'),
  'entrance',coalesce(p_identity->>'entrance','none'),
  'kit',coalesce(p_identity->>'kit','plain'),'kitPrimary',lower(coalesce(p_identity->>'kitPrimary','#245b3d')),'kitSecondary',lower(coalesce(p_identity->>'kitSecondary','#f4ecd3')),
  'hideFrame',p_frame='none');
 if char_length(c->>'clubName')>32 or char_length(c->>'initials')>4 or char_length(c->>'stadium')>40
   or c->>'shape' not in ('shield','round','diamond','pennant')
   or c->>'pitch' not in ('striped','checkered','plain','circles')
   or c->>'title' not in ('coach','unbeaten','draft_king','professor','defensive','attacking','legend','founder','passport_master')
   or not (c->>'entrance' = any(public.club_entrances()))
   or not (c->>'kit' = any(public.club_kits()))
   or c->>'primary' !~ '^#[0-9a-f]{6}$' or c->>'secondary' !~ '^#[0-9a-f]{6}$'
   or c->>'kitPrimary' !~ '^#[0-9a-f]{6}$' or c->>'kitSecondary' !~ '^#[0-9a-f]{6}$'
   or ((c->>'clubName')||(c->>'stadium')||(c->>'initials')) ~ '[[:cntrl:]]'
   then raise exception 'club-invalid-identity' using errcode='22023'; end if;
 if not member then
  foreach k in array array['title'] loop
   if c->>k is distinct from coalesce(p.club_identity->>k,case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'plain' when 'title' then 'coach' else '' end)
     and c->>k is distinct from (case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'plain' when 'title' then 'coach' else '' end)
     and not(k='title' and c->>k='passport_master') then raise exception 'club-members-only' using errcode='42501'; end if;
  end loop;
 end if;
 if not patron then
  foreach k in array array['initials','shape','primary','secondary','stadium','pitch','kit','kitPrimary','kitSecondary'] loop
   if c->>k is distinct from coalesce(p.club_identity->>k,case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'plain' when 'kit' then 'plain' when 'kitPrimary' then '#245b3d' when 'kitSecondary' then '#f4ecd3' else '' end)
    and c->>k is distinct from (case k when 'shape' then 'shield' when 'primary' then '#245b3d' when 'secondary' then '#f4ecd3' when 'pitch' then 'plain' when 'kit' then 'plain' when 'kitPrimary' then '#245b3d' when 'kitSecondary' then '#f4ecd3' else '' end)
   then
    -- The customizer re-sends a locked key unchanged: a refusal here is a lapsed tier mid-edit or a forged call.
    raise log 'club_update: club-patrons-only (%) for %', k, p.id;
    raise exception 'club-patrons-only' using errcode='42501';
   end if;
  end loop;
 end if;
 if not patron and ((c->>'entrance'<>'none' and c->>'entrance' is distinct from p.club_identity->>'entrance')
   or (c->>'title' in ('legend','founder') and c->>'title' is distinct from p.club_identity->>'title')) then raise exception 'club-patrons-only' using errcode='42501'; end if;
 if c->>'title'='passport_master' and not (exists(select 1 from public.multiplayer_season_ranking_snapshots s where s.user_id=p.id and s.passport_complete) or exists(select 1 from public.multiplayer_current_season_window() w join public.multiplayer_season_standings r on r.season_key=w.season_key::date where r.user_id=p.id and r.passport_complete)) then
  raise exception 'club-title-not-earned' using errcode='42501'; end if;
 if p_medal is not null then
  select a.medal_key into medal_key from public.multiplayer_medal_awards a where a.id=p_medal and a.user_id=p.id;
  if not found then raise exception 'club-medal-not-owned' using errcode='42501'; end if;
 end if;
 c:=c||jsonb_build_object('featuredMedalKey',medal_key);
 normalized_slug:=public.normalize_multiplayer_slug(p_slug);
 if normalized_slug is null or char_length(normalized_slug) not between 3 and 48 then raise exception 'multiplayer-profile-invalid-slug'; end if;
 if char_length(coalesce(p_bio,''))>160 then raise exception 'multiplayer-profile-invalid-bio'; end if;
 if p_theme not in ('classic','stadium','midnight','gold','neon','aurora') then raise exception 'multiplayer-profile-invalid-theme'; end if;
 if not member and p_theme in ('gold','neon','aurora') and p_theme is distinct from p.multiplayer_theme then raise exception 'club-members-only' using errcode='42501'; end if;
 if p_frame='none' then
  delete from public.multiplayer_medal_loadouts where user_id=p.id;
 elsif p_frame='member' then
  if not member then raise exception 'club-members-only' using errcode='42501'; end if;
  perform public.multiplayer_equip_member_frame();
 elsif p_frame like 'patron_%' then
  perform public.multiplayer_equip_patron_frame(p_frame,p_medal);
 elsif p_frame like 'medal:%' then
  frame_award:=substring(p_frame from 7)::uuid;
  -- Explicitly replace any old Patron frame; the legacy equip RPC intentionally preserves it.
  if not exists(select 1 from public.multiplayer_medal_awards where id=frame_award and user_id=p.id) then raise exception 'club-medal-not-owned' using errcode='42501'; end if;
  delete from public.multiplayer_medal_loadouts where user_id=p.id;
  perform public.multiplayer_equip_medal(frame_award);
 else raise exception 'club-invalid-frame'; end if;
 update public.profiles set multiplayer_slug=normalized_slug,multiplayer_bio=nullif(btrim(p_bio),''),multiplayer_theme=p_theme,club_identity=c where id=p.id;
 return public.club_profile();
exception when unique_violation then raise exception 'multiplayer-profile-slug-taken';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Arena. Previous definitions: daily ranking 0130, daily status 0151 (own rank from the 60-second
-- cache of multiplayer_arena_status_rank). The old status also joined the reserved attempt of each
-- result: a no-op, since the result takes daily_attempt from that same multiplayer_daily_attempts
-- row and those rows go away only with the account.
-- ---------------------------------------------------------------------------------------------

create or replace function public.multiplayer_daily_ranking(
  challenge_key text,
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  stars integer,
  attempts_used bigint,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text
)
language sql
security definer
set search_path = public
set statement_timeout = '15s'
as $$
  with params as (
    select
      case when coalesce($1, '') ~ '^multi-daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$' then $1 else null end as challenge_key,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    from public.multiplayer_current_season_window() season_window
  ), ranked as (
    select ranking.*
    from params
    cross join lateral public.multiplayer_arena_standings_rows(
      params.season_start,
      params.season_end,
      params.season_key
    ) ranking
    where params.challenge_key is not null
  ), page_rows as (
    select ranked.* from ranked order by ranked.rank
    limit (select limit_value from params)
    offset (select offset_value from params)
  ), caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null
      and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
  from (
    select * from page_rows
    union all
    select * from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  order by combined.rank;
$$;

CREATE OR REPLACE FUNCTION public.multiplayer_daily_status(challenge_key text)
 RETURNS TABLE(attempts_used bigint, best_points bigint, best_stars integer, rank bigint)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with me as (
    select auth.uid() as user_id
  ),
  attempt_summary as (
    select count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts cross join me
    where me.user_id is not null
      and multiplayer_daily_attempts.user_id = me.user_id
      and multiplayer_daily_attempts.challenge_key = $1
  ),
  -- The best result of the caller in this challenge: its 'day:<challenge>' Arena standing.
  own_best as (
    select standings.total_points, standings.stars
    from public.multiplayer_arena_standings standings cross join me
    where me.user_id is not null
      and standings.user_id = me.user_id
      and standings.window_key = 'day:' || $1
  ),
  -- The caller's rank in the Arena of the current season.
  own_season_row as (
    select ranking.rank
    from public.multiplayer_current_season_window() season_window
    cross join me
    cross join lateral public.multiplayer_arena_standings_rows(
      season_window.season_start,
      season_window.season_end,
      season_window.season_key,
      me.user_id
    ) ranking
    where ranking.user_id = me.user_id
      and coalesce($1, '') ~ '^multi-daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  )
  select attempt_summary.attempts_used,
    coalesce(own_best.total_points, 0)::bigint as best_points,
    coalesce(own_best.stars, 0)::integer as best_stars,
    own_season_row.rank
  from attempt_summary
  left join own_best on true
  left join own_season_row on true
  where (select user_id from me) is not null;
$function$;

-- ---------------------------------------------------------------------------------------------
-- Weekend League. Previous definitions: 0158 (ranking), 0215 (settlement). The settlement of an
-- edition (settle_weekend_league) and weekend_league_ranking_cached (0211) read this function, so
-- both now rank the edition from its standings.
-- ---------------------------------------------------------------------------------------------

create or replace function public.weekend_league_ranking(p_event_id text)
returns table(rank bigint, user_id uuid, display_name text, total_points bigint, titles bigint, rooms_played bigint, is_member boolean, is_patron boolean)
language sql
stable
security definer
set search_path to 'public'
as $function$
 select row_number() over(order by s.points desc,s.titles desc,s.rooms asc,s.first_result asc,s.user_id),
   s.user_id,s.display_name,s.points,s.titles::bigint,s.rooms::bigint,
   coalesce(public.is_member(account),false),coalesce(public.is_patron(account),false)
 from public.weekend_league_standings s
 left join public.profiles account on account.id=s.user_id
 where s.event_id=p_event_id;
$function$;

-- Previous definition: 0215. The settlement now picks the champion from the standings, so it
-- also waits until the standings count every result of the edition: a result whose standings are
-- not applied yet (between the two transactions of the settlement writer, after a transaction 2
-- that failed until the sweeper applies it, or a room written the legacy way, with no settlement
-- row) would leave its points out and could pay the wrong player. The wait reads the results
-- (weekend_league_standings_gaps), not the rooms: prune_multiplayer_rooms deletes a finished room
-- 5 to 30 minutes after its results, and a wait on the room would end with it. It returns false
-- meanwhile and logs the edition and how many players are missing, and maintain_weekend_league
-- (every minute) tries again. The wait ends on its own: the settlement sweeper
-- (multiplayer-settlement, every 2 minutes) applies the standings of a settled room that waits
-- for them, settles a finished room with no settlement row, and applies the rooms of an edition
-- still to be paid that neither reaches (a legacy write, with or without its room row), and it
-- logs mp-settlement-weekend-gaps-left while a gap older than 10 minutes is still there.
-- supabase/rollout/weekend-settle-pending.sql shows an edition that waits and is the runbook for
-- a gap the sweeper does not close. The rest is the body of 0215 as it was, the wait for the rooms
-- still being played included.
create or replace function public.settle_weekend_league(p_event_id text) returns boolean
language plpgsql security definer set search_path=public as $$
declare e public.weekend_league_events%rowtype; winner uuid; prize text; p public.profiles%rowtype;
  tier text; pix integer; member_until timestamptz; prize_from timestamptz; missing integer;
begin
 select * into e from public.weekend_league_events where id=p_event_id for update;
 if not found or not e.enabled or now()<e.ends_at or e.settled_at is not null then return false; end if;
 if exists(select 1 from public.multiplayer_rooms r where r.settings->>'weekendEventId'=e.id
   and r.started_at<e.ends_at and (r.status<>'finished' or not exists(select 1 from public.multiplayer_results res where res.room_id=r.id))) then return false; end if;
 select count(*) into missing from public.weekend_league_standings_gaps(e.id);
 if missing>0 then
   raise log 'weekend-settle-waits-for-standings: % (% players)', e.id, missing;
   return false;
 end if;
 select user_id into winner from public.weekend_league_ranking(e.id) where rank=1;
 if winner is null then return false; end if;
 insert into public.profiles(id) values(winner) on conflict do nothing;
 select * into p from public.profiles where id=winner for update;
 if e.champion_member_pix_brl is null then
   if exists(select 1 from public.weekend_league_patron_snapshot s where s.event_id=e.id and s.user_id=winner and s.eligible) then
     prize:='pix_'||e.champion_pix_brl; pix:=e.champion_pix_brl;
   else prize:='member_month';
   end if;
 else
   select s.paid_tier into tier from public.weekend_league_patron_snapshot s where s.event_id=e.id and s.user_id=winner;
   if tier='patron' then prize:='pix_'||e.champion_pix_brl; pix:=e.champion_pix_brl;
   elsif tier='member' then prize:='pix_'||e.champion_member_pix_brl; pix:=e.champion_member_pix_brl;
   else prize:='member_month';
   end if;
 end if;
 insert into public.weekend_league_rewards(event_id,user_id,reward,pix_brl,paid_tier) values(e.id,winner,prize,pix,tier);
 if prize='member_month' then
   if public.is_member(p) and (p.paid_until is null or p.paid_until=public.membership_lifetime_until()) then
     -- An open or lifetime member clock: a month adds nothing to it.
     null;
   else
     member_until:=greatest(now(),coalesce(p.paid_until,now()))+interval '1 month';
     -- A member's month starts where the paid member clock ends; anyone else's starts now.
     prize_from:=case when public.is_member(p) then greatest(now(),p.paid_until) else now() end;
     insert into public.weekend_league_prize_time(event_id,user_id,tier,starts_at,ends_at) values(e.id,winner,'member',prize_from,member_until);
     update public.profiles set paid=true,paid_until=member_until where id=winner;
   end if;
 end if;
 insert into public.multiplayer_medal_awards(user_id,medal_key,season_key,final_rank)
 values(winner,'weekend_champion',e.id,1) on conflict do nothing;
 update public.weekend_league_events set settled_at=now() where id=e.id;
 return true;
end $$;
revoke all on function public.settle_weekend_league(text) from public,anon,authenticated;
grant execute on function public.settle_weekend_league(text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Competition, goals and assists. Previous definitions: competition 0208, goals and assists 0130.
-- ---------------------------------------------------------------------------------------------

create or replace function public.multiplayer_competition_ranking(
  competition text,
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  user_key text,
  display_name text,
  is_member boolean,
  total bigint,
  rooms_played bigint,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case
        when coalesce($1, '') in (
          'worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout',
          'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro',
          'copaamerica', 'clubworldcup', 'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina',
          'mls', 'weekend'
        ) then $1
        else null
      end as competition_name,
      case when coalesce($2, 'all') in ('all', 'month', 'week', 'day') then coalesce($2, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($3, 20), 100))::bigint as limit_value,
      $4::uuid as caller_id,
      greatest(0, least(coalesce($5, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  -- One row per user and Sao Paulo day (0166); the weekly tier weight is already in weighted_points.
  days_scoped as (
    select days.*
    from public.multiplayer_competition_daily_standings days cross join params
    where days.competition = params.competition_name
      and (
        params.period_name = 'all'
        or (params.period_name = 'day' and days.day_sp = params.today_sp)
        or (params.period_name = 'week'
          and days.day_sp >= params.week_start_sp and days.day_sp < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and days.day_sp >= params.month_start_sp
          and days.day_sp < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  legacy_scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where params.period_name = 'all'
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count is null
      and results.competition = params.competition_name
  ),
  post_cutoff_totals as (
    select days_scoped.user_id,
      -- Floor the sum once to keep fractional room credit deterministic.
      floor(sum(days_scoped.weighted_points))::bigint as total_points,
      sum(days_scoped.titles)::bigint as titles,
      sum(days_scoped.rooms_played)::bigint as rooms_played
    from days_scoped
    group by days_scoped.user_id
  ),
  legacy_totals as (
    select legacy_scoped.user_id,
      least(sum(legacy_scoped.points)::bigint, 50::bigint) as total_points
    from legacy_scoped
    group by legacy_scoped.user_id
  ),
  activity as (
    select days_scoped.user_id, days_scoped.display_name, days_scoped.is_member,
      days_scoped.latest_at as created_at, days_scoped.latest_result_id as id
    from days_scoped
    union all
    select legacy_scoped.user_id, legacy_scoped.display_name, legacy_scoped.is_member,
      legacy_scoped.created_at, legacy_scoped.id
    from legacy_scoped
  ),
  totals as (
    select users.user_id,
      (coalesce(post_cutoff_totals.total_points, 0)
        + coalesce(legacy_totals.total_points, 0))::bigint as total_points,
      coalesce(post_cutoff_totals.titles, 0)::bigint as titles,
      coalesce(post_cutoff_totals.rooms_played, 0)::bigint as rooms_played
    from (select distinct activity.user_id from activity) users
    left join post_cutoff_totals on post_cutoff_totals.user_id = users.user_id
    left join legacy_totals on legacy_totals.user_id = users.user_id
  ),
  latest_profile as (
    select distinct on (activity.user_id)
      activity.user_id, activity.display_name, activity.is_member
    from activity
    order by activity.user_id, activity.created_at desc, activity.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.titles desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total_points as total, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
    join public.profiles profile on profile.id = totals.user_id
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
  from (
    select * from page_rows
    union all
    select * from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  order by combined.rank;
$$;

create or replace function public.multiplayer_goals_ranking(
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  user_key text,
  display_name text,
  is_member boolean,
  total bigint,
  rooms_played bigint,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  -- One row per user and Sao Paulo day (0166).
  scoped as (
    select stats.*
    from public.multiplayer_user_daily_stats stats cross join params
    where stats.goal_rooms > 0
      and (
        params.period_name = 'all'
        or (params.period_name = 'day' and stats.day_sp = params.today_sp)
        or (params.period_name = 'week'
          and stats.day_sp >= params.week_start_sp and stats.day_sp < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and stats.day_sp >= params.month_start_sp
          and stats.day_sp < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  totals as (
    select scoped.user_id,
      sum(scoped.goals)::bigint as total,
      sum(scoped.goal_rooms)::bigint as rooms_played
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id, scoped.goal_display_name as display_name, scoped.goal_is_member as is_member
    from scoped
    order by scoped.user_id, scoped.goal_latest_at desc, scoped.goal_latest_result_id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
    join public.profiles profile on profile.id = totals.user_id
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
  from (
    select * from page_rows
    union all
    select * from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  order by combined.rank;
$$;

create or replace function public.multiplayer_assists_ranking(
  period text default 'all',
  limit_n integer default 20,
  caller uuid default null,
  offset_n integer default 0
)
returns table (
  rank bigint,
  user_id uuid,
  user_key text,
  display_name text,
  is_member boolean,
  total bigint,
  rooms_played bigint,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  -- One row per user and Sao Paulo day (0166).
  scoped as (
    select stats.*
    from public.multiplayer_user_daily_stats stats cross join params
    where stats.assist_rooms > 0
      and (
        params.period_name = 'all'
        or (params.period_name = 'day' and stats.day_sp = params.today_sp)
        or (params.period_name = 'week'
          and stats.day_sp >= params.week_start_sp and stats.day_sp < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and stats.day_sp >= params.month_start_sp
          and stats.day_sp < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  totals as (
    select scoped.user_id,
      sum(scoped.assists)::bigint as total,
      sum(scoped.assist_rooms)::bigint as rooms_played
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id, scoped.assist_display_name as display_name, scoped.assist_is_member as is_member
    from scoped
    order by scoped.user_id, scoped.assist_latest_at desc, scoped.assist_latest_result_id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, profile.user_key, latest_profile.display_name, latest_profile.is_member,
    totals.total, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
    join public.profiles profile on profile.id = totals.user_id
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
  from (
    select * from page_rows
    union all
    select * from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  order by combined.rank;
$$;

-- ---------------------------------------------------------------------------------------------
-- Passport pages. Previous definition: 0212. The pages of season 7 still wait for engine v8.
-- ---------------------------------------------------------------------------------------------

create or replace function public.multiplayer_passport_status()
returns table (
  family text,
  best_points bigint,
  second_points bigint,
  third_points bigint,
  contribution_points bigint,
  rooms_played bigint,
  titles bigint,
  normal_completed boolean,
  encyclopedia_completed boolean,
  stars_completed boolean,
  completed boolean,
  mastered boolean,
  season_key text,
  season_ends_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select auth.uid() as user_id,
      season_window.season_start,
      season_window.season_end,
      season_window.season_key,
      coalesce(now() >= public.engine_version_starts_at(8), false) as season7_open
    from public.multiplayer_current_season_window() season_window
  ), families(family) as (
    values
      ('worldcup'), ('worldcup2026'),
      ('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil'),
      ('english'), ('bundesliga'), ('seriea'), ('ligue1'), ('ligamx'), ('argentina'), ('mls'),
      ('champions'), ('libertadores'), ('euro'), ('copaamerica'), ('clubworldcup'), ('sudamericana'), ('weekend')
  ), totals as (
    -- The pages of the caller in the season: one family standing each (0166), written by the
    -- settlement writer with the rules of the body this replaces (0212).
    select standings.family,
      standings.best_points,
      standings.second_points,
      standings.third_points,
      floor(standings.contribution_points)::bigint as contribution_points,
      standings.rooms_played::bigint as rooms_played,
      standings.titles::bigint as titles,
      standings.normal_completed,
      standings.encyclopedia_completed,
      standings.stars_completed
    from public.multiplayer_season_family_standings standings
    where standings.user_id = (select params.user_id from params)
      and standings.season_key = (select params.season_key from params)::date
  )
  select families.family,
    coalesce(totals.best_points, 0)::bigint,
    coalesce(totals.second_points, 0)::bigint,
    coalesce(totals.third_points, 0)::bigint,
    coalesce(totals.contribution_points, 0)::bigint,
    coalesce(totals.rooms_played, 0)::bigint,
    coalesce(totals.titles, 0)::bigint,
    coalesce(totals.normal_completed, false),
    coalesce(totals.encyclopedia_completed, false),
    coalesce(totals.stars_completed, false),
    coalesce(totals.rooms_played, 0) >= 1,
    coalesce(totals.normal_completed, false)
      and coalesce(totals.encyclopedia_completed, false)
      and coalesce(totals.stars_completed, false),
    params.season_key,
    params.season_end
  from families cross join params
  left join totals using (family)
  where params.user_id is not null
    and (params.season7_open or families.family not in ('sudamericana', 'bundesliga', 'seriea', 'ligue1', 'mls', 'ligamx', 'argentina'))
  order by case families.family
    when 'worldcup' then 1
    when 'worldcup2026' then 2
    when 'brasileirao' then 3
    when 'brasileirao2026' then 4
    when 'brasileirao_knockout' then 5
    when 'copadobrasil' then 6
    when 'english' then 7
    when 'bundesliga' then 8
    when 'seriea' then 9
    when 'ligue1' then 10
    when 'ligamx' then 11
    when 'argentina' then 12
    when 'mls' then 13
    when 'champions' then 14
    when 'libertadores' then 15
    when 'euro' then 16
    when 'copaamerica' then 17
    when 'clubworldcup' then 18
    when 'sudamericana' then 19
    when 'weekend' then 20
    end;
$$;
