-- Multiplayer Phase 1 (issue #1): frozen result scores, settlement rows and standings tables.
--
-- The settlement writer (supabase/functions/_shared/mpSettlement) fills all of it. Nothing reads
-- the standings yet: the ranking RPCs keep their current bodies until the read switch (a later
-- migration, with the old bodies in supabase/rollback/legacy_ranking_reads.sql). The writer runs
-- behind MP_STANDINGS_WRITE (default off), so this migration changes no behavior on its own,
-- except prune_multiplayer_rooms, which now keeps an unsettled finished room (see below).
--
-- Every new table: RLS on, no policy, no grant to anon or authenticated; only service_role and
-- the postgres role of the writer touch them.

-- Frozen scores of each result (Pedro's decision 4: scores freeze when the room finishes).
-- Nullable: old rows get them from the backfill (scripts/mp-refactor/standings-backfill.ts).
-- The ranks are frozen_* because the legacy reads select results.* next to their own
-- rank() ... as human_rank, and a column of that name would make those reads ambiguous.
alter table public.multiplayer_results
  add column frozen_human_rank integer,
  add column frozen_arena_human_rank integer,
  add column score_points numeric,
  add column day_sp date,
  add column formula_version smallint;

comment on column public.multiplayer_results.frozen_human_rank is
  'Frozen rank() over (partition by room_id order by final_rank) among the room''s results with engine_version >= 2 and a human count.';
comment on column public.multiplayer_results.frozen_arena_human_rank is
  'Frozen rank among the room''s Arena-eligible results (daily attempt 1-5, verified, engine >= 2, 4+ humans).';
comment on column public.multiplayer_results.score_points is
  'Frozen v4 score times weekend_points_multiplier (raw points of the season, Passport and Weekend reads).';
comment on column public.multiplayer_results.day_sp is
  'Sao Paulo date of created_at.';
comment on column public.multiplayer_results.formula_version is
  'mp-scoring formula version of the frozen columns; null until the room is frozen.';

-- The backfill walks the rooms that still need frozen columns.
create index multiplayer_results_unfrozen_idx
  on public.multiplayer_results (room_id)
  where formula_version is null;

-- The goals, assists and competition snapshots read one user's results by competition and time.
create index multiplayer_results_user_competition_idx
  on public.multiplayer_results (user_id, competition, created_at);

-- One row per settled room, written in the same transaction as the room's results.
create table public.multiplayer_room_settlements (
  room_id uuid primary key,
  room_code text not null check (char_length(room_code) between 1 and 16),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  result_count integer not null default 0 check (result_count >= 0),
  formula_version smallint not null,
  results_written_at timestamptz not null default now(),
  standings_applied_at timestamptz,
  standings_attempts integer not null default 0,
  last_error text,
  hash_conflicts integer not null default 0,
  -- MP_STANDINGS_WRITE of the writer that wrote this row (request path or sweeper); null when the
  -- caller did not say (tests, scripts). The Phase 1 drop (0168) needs 7 days of 'on' rows.
  write_mode text check (write_mode in ('shadow', 'on'))
);
create index multiplayer_room_settlements_pending_idx
  on public.multiplayer_room_settlements (results_written_at)
  where standings_applied_at is null;

-- Season standings, one row per user and season (multiplayer_season_portfolio_rows_for_users).
create table public.multiplayer_season_standings (
  season_key date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  total_points bigint not null,
  titles integer not null,
  rooms_played integer not null,
  families_played integer not null,
  passport_complete boolean not null,
  display_name text not null,
  is_member boolean not null,
  formula_version smallint not null,
  results_counted integer not null,
  updated_at timestamptz not null default now(),
  primary key (season_key, user_id)
);
-- Tie-break order of multiplayer_season_ranking_rows_for_window.
create index multiplayer_season_standings_rank_idx
  on public.multiplayer_season_standings (
    season_key, total_points desc, passport_complete desc, families_played desc, titles desc,
    rooms_played asc, display_name asc, user_id asc
  );
create index multiplayer_season_standings_user_idx on public.multiplayer_season_standings (user_id);

-- Passport families of each season standing (multiplayer_passport_status).
create table public.multiplayer_season_family_standings (
  season_key date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  family text not null,
  family_points bigint not null,
  contribution_points numeric not null,
  best_points bigint not null,
  second_points bigint not null,
  third_points bigint not null,
  rooms_played integer not null,
  titles integer not null,
  normal_completed boolean not null,
  encyclopedia_completed boolean not null,
  stars_completed boolean not null,
  mastered boolean not null,
  formula_version smallint not null,
  results_counted integer not null,
  updated_at timestamptz not null default now(),
  primary key (season_key, user_id, family)
);

-- Arena standings: window_key 'season:<season_key>' for the Arena season, 'day:<challenge_key>'
-- for the best result of one daily challenge. attempts_used stays a read-time count.
create table public.multiplayer_arena_standings (
  window_key text not null check (window_key ~ '^(season:[0-9]{4}-[0-9]{2}-[0-9]{2}|day:multi-daily:[0-9]{4}-[0-9]{2}-[0-9]{2})$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  total_points bigint not null,
  stars integer not null,
  display_name text not null,
  is_member boolean not null,
  best_result_id uuid,
  formula_version smallint not null,
  results_counted integer not null,
  updated_at timestamptz not null default now(),
  primary key (window_key, user_id)
);
create index multiplayer_arena_standings_rank_idx
  on public.multiplayer_arena_standings (window_key, total_points desc, stars desc, display_name asc, user_id asc);
create index multiplayer_arena_standings_user_idx on public.multiplayer_arena_standings (user_id);

-- The Arena read counts attempts by consumed_at at read time (0131:223-300).
create index multiplayer_daily_attempts_user_consumed_idx
  on public.multiplayer_daily_attempts (user_id, consumed_at);

-- Goals and assists per Sao Paulo day (multiplayer_goals_ranking, multiplayer_assists_ranking).
create table public.multiplayer_user_daily_stats (
  day_sp date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  goals integer not null,
  goal_rooms integer not null,
  goal_latest_at timestamptz,
  goal_latest_result_id uuid,
  goal_display_name text,
  goal_is_member boolean,
  assists integer not null,
  assist_rooms integer not null,
  assist_latest_at timestamptz,
  assist_latest_result_id uuid,
  assist_display_name text,
  assist_is_member boolean,
  formula_version smallint not null,
  results_counted integer not null,
  updated_at timestamptz not null default now(),
  primary key (day_sp, user_id)
);
create index multiplayer_user_daily_stats_user_idx on public.multiplayer_user_daily_stats (user_id);

-- Competition points per Sao Paulo day (multiplayer_competition_ranking). A result's weight
-- depends on its rank inside the ISO week, so the writer rewrites the whole week of a user.
-- Legacy rows (human_count null) stay a read-time sum.
create table public.multiplayer_competition_daily_standings (
  competition text not null,
  day_sp date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  week_start date not null,
  weighted_points numeric not null,
  titles integer not null,
  rooms_played integer not null,
  latest_at timestamptz not null,
  latest_result_id uuid not null,
  display_name text not null,
  is_member boolean not null,
  formula_version smallint not null,
  results_counted integer not null,
  updated_at timestamptz not null default now(),
  primary key (competition, day_sp, user_id)
);
create index multiplayer_competition_daily_standings_user_idx
  on public.multiplayer_competition_daily_standings (user_id, competition);

-- Weekend League standings (weekend_league_ranking). is_member and is_patron stay read-time.
create table public.weekend_league_standings (
  event_id text not null references public.weekend_league_events(id),
  user_id uuid not null references auth.users(id) on delete cascade,
  points bigint not null,
  titles integer not null,
  rooms integer not null,
  first_result timestamptz not null,
  display_name text not null,
  formula_version smallint not null,
  results_counted integer not null,
  updated_at timestamptz not null default now(),
  primary key (event_id, user_id)
);
create index weekend_league_standings_rank_idx
  on public.weekend_league_standings (event_id, points desc, titles desc, rooms asc, first_result asc, user_id asc);
create index weekend_league_standings_user_idx on public.weekend_league_standings (user_id);

-- Releases of the read switch. scripts/mp-refactor/standings-compare.ts writes one row after a
-- full compare with no unexplained difference; the read switch migration refuses to apply on a
-- database with results and no recent row, and the Phase 1 drop (0168) needs one in each of the
-- last 7 nights. It lives here, and not in the read switch migration, because the compare has to
-- record the release before that migration exists in the database.
create table public.multiplayer_standings_read_gate (
  id bigint generated always as identity primary key,
  checked_at timestamptz not null default now(),
  windows integer not null check (windows > 0),
  window_names text[] not null,
  differing integer not null check (differing = 0),
  -- Users whose only differences the operator explained (--explained-users), with the reason:
  -- users that differed in this run, or users of a mismatch of the last 24 hours that no longer
  -- differ (a room the earlier compare caught mid-settlement).
  explained_users integer not null default 0 check (explained_users >= 0),
  note text check (note is null or char_length(note) between 1 and 500),
  formula_version smallint not null,
  legacy_schema text not null check (legacy_schema in ('public', 'mp_legacy')),
  -- The explained users themselves, so 0168 can tell that a later release explained every user
  -- of a mismatch below.
  explained_user_ids uuid[] not null default '{}',
  check ((explained_users = 0) = (note is null)),
  constraint multiplayer_standings_read_gate_explained_ids_check check (cardinality(explained_user_ids) = explained_users)
);
create index multiplayer_standings_read_gate_checked_idx
  on public.multiplayer_standings_read_gate (checked_at desc);

-- Compares with unexplained differences. standings-compare.ts writes one row per failed run, so a
-- dirty night leaves evidence instead of just a missing release. The Phase 1 drop (0168) refuses
-- to apply while a mismatch of the last 7 days has no later release, within 24 hours, that
-- explains every one of its users.
create table public.multiplayer_standings_compare_mismatches (
  id bigint generated always as identity primary key,
  checked_at timestamptz not null default now(),
  windows integer not null check (windows > 0),
  window_names text[] not null,
  -- Windows with at least one unexplained difference.
  differing integer not null check (differing > 0),
  -- Distinct users with an unexplained difference, and the first 1000 of them by id. A mismatch
  -- with more users than ids can never be explained.
  differing_users integer not null check (differing_users > 0),
  differing_user_ids uuid[] not null
    check (cardinality(differing_user_ids) between 1 and 1000 and cardinality(differing_user_ids) <= differing_users),
  formula_version smallint not null,
  legacy_schema text not null check (legacy_schema in ('public', 'mp_legacy'))
);
create index multiplayer_standings_compare_mismatches_checked_idx
  on public.multiplayer_standings_compare_mismatches (checked_at desc);

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'multiplayer_room_settlements',
    'multiplayer_season_standings',
    'multiplayer_season_family_standings',
    'multiplayer_arena_standings',
    'multiplayer_user_daily_stats',
    'multiplayer_competition_daily_standings',
    'weekend_league_standings',
    'multiplayer_standings_read_gate',
    'multiplayer_standings_compare_mismatches'
  ] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('revoke all on public.%I from public, anon, authenticated', v_table);
    execute format('grant all on public.%I to service_role', v_table);
  end loop;
end;
$$;

-- The table revoke does not reach the identity sequence, which the Supabase default privileges
-- open to anon and authenticated (as in 0033 and 0050).
revoke all on sequence public.multiplayer_standings_read_gate_id_seq from public, anon, authenticated;
grant all on sequence public.multiplayer_standings_read_gate_id_seq to service_role;
revoke all on sequence public.multiplayer_standings_compare_mismatches_id_seq from public, anon, authenticated;
grant all on sequence public.multiplayer_standings_compare_mismatches_id_seq to service_role;

-- Previous definition: 0139. A finished room whose tournament completed stays until its
-- settlement row exists, for up to 24 hours, so the multiplayer-settlement sweeper can still read
-- its players and live state. Legacy results without a settlement row (MP_STANDINGS_WRITE=off, or
-- the writer failed and the legacy path wrote them) keep the room for 30 minutes: about 14 sweeps
-- instead of the 2 to 5 minute window, and without the flag the sweeper does nothing anyway.
create or replace function public.prune_multiplayer_rooms(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_incompatible integer := 0;
  v_abandoned integer := 0;
  v_deleted integer := 0;
begin
  if p_now is null then
    raise exception 'invalid-prune-time' using errcode = '22023';
  end if;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.engine_version not in (5, 6, 7)
      and room.status in ('lobby', 'drafting', 'ready', 'live')
    order by room.updated_at
    limit 100
    for update skip locked
  )
  update public.multiplayer_rooms room
  set status = 'finished',
      host_player_id = null,
      live_state = null,
      settings = '{}'::jsonb,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_incompatible = row_count;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status in ('lobby', 'drafting', 'ready', 'live')
      and room.updated_at < p_now - interval '6 hours'
    order by room.updated_at
    limit 100
    for update skip locked
  )
  update public.multiplayer_rooms room
  set status = 'finished',
      host_player_id = null,
      live_state = null,
      settings = '{}'::jsonb,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_abandoned = row_count;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status = 'finished'
      and room.updated_at < p_now - interval '5 minutes'
      and (
        room.live_state->>'tournamentComplete' is distinct from 'true'
        or room.updated_at < p_now - interval '24 hours'
        or exists (select 1 from public.multiplayer_room_settlements settlement where settlement.room_id = room.id)
        or (
          room.updated_at < p_now - interval '30 minutes'
          and exists (select 1 from public.multiplayer_results result where result.room_id = room.id)
        )
      )
    order by room.updated_at
    limit 100
    for update skip locked
  )
  -- Room deletion cascades to players, presence, and chat.
  delete from public.multiplayer_rooms room
  using targets
  where room.id = targets.id;
  get diagnostics v_deleted = row_count;

  return jsonb_build_object(
    'incompatible_closed', v_incompatible,
    'abandoned_closed', v_abandoned,
    'finished_deleted', v_deleted
  );
end;
$$;
revoke all on function public.prune_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.prune_multiplayer_rooms(timestamptz)
  to service_role;

-- Previous definition: 0142. Also renames the user in the standings (temporary, issue #1:
-- admin-members takes this over when the function goes away).
create or replace function public.admin_reset_display_name(p_user_id uuid, p_actor_id uuid)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_previous text;
  v_name text;
begin
  select display_name into v_previous from public.profiles where id = p_user_id for update;
  if not found then raise exception 'profile-not-found'; end if;
  if p_actor_id is null then raise exception 'invalid-admin-actor'; end if;
  loop
    v_name := 'Jogador' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
    begin
      update public.profiles set display_name = v_name, display_name_changed_at = null where id = p_user_id;
      exit;
    exception when unique_violation then
      -- Generate another name if a profile already uses this name.
    end;
  end loop;
  update public.multiplayer_chat_messages set display_name = v_name
    where player_id in (select id from public.multiplayer_players where auth_user_id = p_user_id);
  update public.multiplayer_players set display_name = v_name where auth_user_id = p_user_id;
  update public.multiplayer_results set display_name = v_name where user_id = p_user_id;
  update public.daily_challenge_scores set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_series_assignments set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_classic_ranking_snapshot set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_season_ranking_snapshots set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_arena_season_ranking_snapshots set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_season_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_arena_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_competition_daily_standings set display_name = v_name where user_id = p_user_id;
  update public.weekend_league_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_user_daily_stats
    set goal_display_name = case when goal_display_name is null then null else v_name end,
        assist_display_name = case when assist_display_name is null then null else v_name end
    where user_id = p_user_id;
  insert into public.display_name_resets(user_id, actor_id, previous_name, replacement_name)
    values (p_user_id, p_actor_id, v_previous, v_name);
  return v_name;
end;
$$;
revoke all on function public.admin_reset_display_name(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_reset_display_name(uuid, uuid) to service_role;
