-- Daily Challenge club ranking and the previous-month champion.
--
-- This migration adds three read paths:
--   1. daily_challenge_club_ranking(period, limit_n): the players of each favorite club add their
--      period points together. The period windows are the same as the player ranking.
--   2. daily_challenge_month_champion(): the #1 player of the previous calendar month
--      (America/Sao_Paulo). The result changes automatically on the first day of each month.
--   3. daily_home_snapshot: adds 'month_champion' and 'club_top' (today, top 3).
--
-- One definition for each rule:
--   - daily_challenge_period_window() is the only place that defines the period windows.
--   - daily_challenge_ranked_totals() is the only place that sums a player's points (with the
--     title bonus) and sorts the players.
-- daily_challenge_overall_ranking() now reads both helpers. Its columns, arguments and order do
-- not change.
--
-- profiles.favorite_club comes from 0120_favorite_club.sql.

begin;

-- The period window. start_date is inclusive and end_date is exclusive.
-- p_month_offset moves the 'month' window back by that number of calendar months (1 = previous
-- month). The other periods ignore it. An unknown period falls back to 'all'.
create or replace function public.daily_challenge_period_window(
  p_period text,
  p_month_offset integer default 0
)
returns table (
  period_name text,
  start_date date,
  end_date date
)
language sql
stable
set search_path = public
as $$
  with params as (
    select
      case
        when coalesce(p_period, 'all') in ('all', 'classic', 'month', 'week', 'day')
          then coalesce(p_period, 'all')
        else 'all'
      end as period_name,
      date '2026-07-17' as era_start_sp,
      now() at time zone 'America/Sao_Paulo' as now_sp,
      greatest(0, coalesce(p_month_offset, 0)) as month_offset
  )
  select
    params.period_name,
    case params.period_name
      when 'all' then params.era_start_sp
      when 'classic' then '-infinity'::date
      when 'day' then params.now_sp::date
      -- PostgreSQL date_trunc('week', ...) starts on Monday, matching ISO weeks.
      when 'week' then date_trunc('week', params.now_sp)::date
      else (date_trunc('month', params.now_sp) - make_interval(months => params.month_offset))::date
    end as start_date,
    case params.period_name
      when 'all' then 'infinity'::date
      when 'classic' then params.era_start_sp
      when 'day' then params.now_sp::date + 1
      when 'week' then date_trunc('week', params.now_sp)::date + 7
      else (date_trunc('month', params.now_sp) - make_interval(months => params.month_offset - 1))::date
    end as end_date
  from params;
$$;

revoke execute on function public.daily_challenge_period_window(text, integer) from public, anon, authenticated;
grant execute on function public.daily_challenge_period_window(text, integer) to service_role;

-- The per-player totals for one date window, with the absolute rank.
-- Title bonus: from the 2026-08-01 challenge on, a title adds +50 and an unbeaten title adds +100.
create or replace function public.daily_challenge_ranked_totals(
  p_start date,
  p_end date
)
returns table (
  rank bigint,
  user_id uuid,
  user_key text,
  favorite_club text,
  display_name text,
  is_member boolean,
  total_points bigint,
  goal_difference bigint,
  wins bigint,
  challenges_played bigint,
  titles bigint
)
language sql
stable
set search_path = public
as $$
  with scoped as (
    select scores.*
    from public.daily_challenge_scores scores
    where scores.challenge_date >= p_start
      and scores.challenge_date < p_end
  ),
  totals as (
    select
      scoped.user_id,
      (sum(scoped.points) + sum(
        case
          when scoped.challenge_date >= date '2026-08-01' and scoped.won_title
            then case when scoped.losses = 0 then 100 else 50 end
          else 0
        end
      ))::bigint as total_points,
      sum(scoped.goal_difference)::bigint as goal_difference,
      sum(scoped.wins)::bigint as wins,
      count(*)::bigint as challenges_played,
      count(*) filter (where scoped.won_title)::bigint as titles,
      bool_or(scoped.is_member)::boolean as is_member
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id,
      scoped.display_name
    from scoped
    order by
      scoped.user_id,
      scoped.challenge_date desc,
      coalesce(scoped.updated_at, scoped.created_at) desc,
      scoped.created_at desc,
      scoped.challenge_key desc
  )
  select
    row_number() over (
      order by
        totals.total_points desc,
        totals.goal_difference desc,
        totals.wins desc,
        totals.titles desc,
        totals.challenges_played asc,
        latest_profile.display_name asc,
        totals.user_id asc
    ) as rank,
    totals.user_id,
    profile.user_key,
    profile.favorite_club,
    latest_profile.display_name,
    totals.is_member,
    totals.total_points,
    totals.goal_difference,
    totals.wins,
    totals.challenges_played,
    totals.titles
  from totals
  join latest_profile on latest_profile.user_id = totals.user_id
  join public.profiles profile on profile.id = totals.user_id;
$$;

revoke execute on function public.daily_challenge_ranked_totals(date, date) from public, anon, authenticated;
grant execute on function public.daily_challenge_ranked_totals(date, date) to service_role;

-- Daily Challenge player ranking (previous definition: 0088_friends_and_dms.sql).
-- The arguments, the columns and the order are the same as before.
create or replace function public.daily_challenge_overall_ranking(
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
  total_points bigint,
  goal_difference bigint,
  wins bigint,
  challenges_played bigint,
  titles bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      greatest(0, least(coalesce($4, 0), 980))::bigint as offset_value
  ),
  ranked as materialized (
    select
      totals.rank,
      totals.user_id,
      totals.user_key,
      totals.display_name,
      totals.is_member,
      totals.total_points,
      totals.goal_difference,
      totals.wins,
      totals.challenges_played,
      totals.titles
    from public.daily_challenge_period_window($1) bounds
    cross join lateral public.daily_challenge_ranked_totals(bounds.start_date, bounds.end_date) totals
  ),
  page_rows as (
    select ranked.*
    from ranked
    order by ranked.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select ranked.*
    from ranked
    cross join params
    where params.caller_id is not null
      and ranked.user_id = params.caller_id
      and (
        ranked.rank <= params.offset_value
        or ranked.rank > params.offset_value + params.limit_value
      )
  )
  select *
  from page_rows
  union all
  select *
  from caller_row
  order by rank;
$$;

revoke execute on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) from public;
grant execute on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) to anon, authenticated;

-- Club ranking: each player adds the period points to the favorite club. A player without a
-- favorite club does not count. best_display_name is the club's highest-ranked player.
create or replace function public.daily_challenge_club_ranking(
  period text default 'month',
  limit_n integer default 20
)
returns table (
  rank bigint,
  club_id text,
  total_points bigint,
  players bigint,
  best_display_name text
)
language sql
security definer
set search_path = public
as $$
  with fans as materialized (
    select totals.*
    from public.daily_challenge_period_window($1) bounds
    cross join lateral public.daily_challenge_ranked_totals(bounds.start_date, bounds.end_date) totals
    where totals.favorite_club is not null
      and btrim(totals.favorite_club) <> ''
  ),
  clubs as (
    select
      fans.favorite_club as club_id,
      sum(fans.total_points)::bigint as total_points,
      count(*)::bigint as players,
      min(fans.rank) as best_rank
    from fans
    group by fans.favorite_club
  )
  select
    row_number() over (
      order by clubs.total_points desc, clubs.players asc, clubs.best_rank asc, clubs.club_id asc
    ) as rank,
    clubs.club_id,
    clubs.total_points,
    clubs.players,
    best.display_name as best_display_name
  from clubs
  join fans best on best.rank = clubs.best_rank
  order by rank
  limit greatest(1, least(coalesce($2, 20), 100));
$$;

revoke execute on function public.daily_challenge_club_ranking(text, integer) from public;
grant execute on function public.daily_challenge_club_ranking(text, integer) to anon, authenticated;

-- The #1 player of the previous calendar month. month_start is the first day of that month, so
-- the client can show the month name in each language.
create or replace function public.daily_challenge_month_champion()
returns table (
  month_start date,
  display_name text,
  user_key text,
  total_points bigint
)
language sql
security definer
set search_path = public
as $$
  select
    bounds.start_date as month_start,
    totals.display_name,
    totals.user_key,
    totals.total_points
  from public.daily_challenge_period_window('month', 1) bounds
  cross join lateral public.daily_challenge_ranked_totals(bounds.start_date, bounds.end_date) totals
  where totals.rank = 1
  limit 1;
$$;

revoke execute on function public.daily_challenge_month_champion() from public;
grant execute on function public.daily_challenge_month_champion() to anon, authenticated;

-- Daily Home snapshot (previous definition: 0104_daily_home_snapshot.sql).
-- New keys: 'month_champion' (previous-month #1) and 'club_top' (today's top 3 clubs).
-- 'classic_champion' stays for the Ranking screen.
create or replace function public.daily_home_snapshot(
  p_user uuid,
  p_day_key text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_day date;
  v_snapshot jsonb;
begin
  if p_day_key is null or p_day_key !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'invalid-day-key' using errcode = '22000';
  end if;
  if coalesce(auth.role() = 'service_role', false) is not true
     and p_user is distinct from auth.uid() then
    raise exception 'user-mismatch' using errcode = '42501';
  end if;
  v_day := p_day_key::date;

  with params as materialized (
    select
      v_day as main_date,
      v_day - 1 as yesterday_date,
      ((now() - interval '15 hours') at time zone 'utc')::date as extra_date
  ), agenda_rows as materialized (
    select agenda.*
    from params
    cross join lateral public.daily_agenda_for(params.main_date) agenda
    where agenda.slot = 'main'
    union all
    select agenda.*
    from params
    cross join lateral public.daily_agenda_for(params.extra_date) agenda
    where agenda.slot = 'extra'
    union all
    select agenda.*
    from params
    cross join lateral public.daily_agenda_for(params.yesterday_date) agenda
    where agenda.slot = 'main'
  ), slot_keys as materialized (
    select
      max(agenda.challenge_date::text || ':' || agenda.pool)
        filter (where agenda.slot = 'main' and agenda.challenge_date = params.main_date) as main_key,
      max(agenda.challenge_date::text || ':' || agenda.pool || ':x')
        filter (where agenda.slot = 'extra' and agenda.challenge_date = params.extra_date) as extra_key,
      max(agenda.day_index)
        filter (where agenda.slot = 'main' and agenda.challenge_date = params.main_date) as main_day_index,
      max(agenda.day_index)
        filter (where agenda.slot = 'extra' and agenda.challenge_date = params.extra_date) as extra_day_index,
      max(agenda.day_index)
        filter (where agenda.slot = 'main' and agenda.challenge_date = params.yesterday_date) as yesterday_day_index
    from agenda_rows agenda
    cross join params
  ), ranked_scores as materialized (
    select scores.*,
      row_number() over (
        partition by scores.challenge_key
        order by
          scores.points desc,
          scores.goal_difference desc,
          scores.wins desc,
          scores.won_title desc,
          scores.is_perfect desc,
          scores.final_position asc nulls last,
          scores.losses asc,
          scores.draws asc,
          scores.created_at asc
      ) as absolute_rank
    from public.daily_challenge_scores scores
    cross join slot_keys
    where scores.challenge_key in (slot_keys.main_key, slot_keys.extra_key)
      and scores.verified is distinct from false
  ), main_board as materialized (
    select coalesce(jsonb_agg(to_jsonb(ranked_scores) - 'absolute_rank' order by absolute_rank), '[]'::jsonb) as rows
    from ranked_scores cross join slot_keys
    where ranked_scores.challenge_key = slot_keys.main_key and ranked_scores.absolute_rank <= 10
  ), extra_board as materialized (
    select coalesce(jsonb_agg(to_jsonb(ranked_scores) - 'absolute_rank' order by absolute_rank), '[]'::jsonb) as rows
    from ranked_scores cross join slot_keys
    where ranked_scores.challenge_key = slot_keys.extra_key and ranked_scores.absolute_rank <= 10
  ), own_main as materialized (
    select to_jsonb(ranked_scores) - 'absolute_rank' as row
    from ranked_scores cross join slot_keys
    where ranked_scores.challenge_key = slot_keys.main_key and ranked_scores.user_id = p_user
    limit 1
  ), own_extra as materialized (
    select to_jsonb(ranked_scores) - 'absolute_rank' as row
    from ranked_scores cross join slot_keys
    where ranked_scores.challenge_key = slot_keys.extra_key and ranked_scores.user_id = p_user
    limit 1
  ), classic_champion as materialized (
    select to_jsonb(champion) as row
    from public.daily_challenge_classic_champion() champion
    limit 1
  ), month_champion as materialized (
    select to_jsonb(champion) as row
    from public.daily_challenge_month_champion() champion
    limit 1
  ), club_top as materialized (
    select coalesce(jsonb_agg(to_jsonb(club) order by club.rank), '[]'::jsonb) as rows
    from public.daily_challenge_club_ranking('day', 3) club
  ), main_duel as materialized (
    select coalesce(jsonb_agg(to_jsonb(result)), '[]'::jsonb) as rows
    from slot_keys
    cross join lateral public.daily_duel_result(slot_keys.main_day_index, 'main') result
  ), extra_duel as materialized (
    select coalesce(jsonb_agg(to_jsonb(result)), '[]'::jsonb) as rows
    from slot_keys
    cross join lateral public.daily_duel_result(slot_keys.extra_day_index, 'extra') result
  ), yesterday_duel as materialized (
    select coalesce(jsonb_agg(to_jsonb(result)), '[]'::jsonb) as rows
    from slot_keys
    cross join lateral public.daily_duel_result(slot_keys.yesterday_day_index, 'main') result
  ), trophy as materialized (
    select to_jsonb(room) as row
    from public.trophy_room room
    where room.user_id = p_user
    limit 1
  )
  select jsonb_build_object(
    'day_key', v_day::text,
    'agenda', coalesce((select jsonb_agg(to_jsonb(agenda_rows)) from agenda_rows), '[]'::jsonb),
    'classic_champion', (select row from classic_champion),
    'month_champion', (select row from month_champion),
    'club_top', (select rows from club_top),
    'duel_results', jsonb_build_object(
      'yesterday', (select rows from yesterday_duel),
      'main', (select rows from main_duel),
      'extra', (select rows from extra_duel)
    ),
    'slots', jsonb_build_object(
      'main', jsonb_build_object(
        'challenge_key', slot_keys.main_key,
        'attempts_used', case when slot_keys.main_key is null then null
          else public.daily_challenge_attempts_used(slot_keys.main_key) end,
        'board', jsonb_build_object(
          'rows', (select rows from main_board),
          'own_row', (select row from own_main)
        )
      ),
      'extra', jsonb_build_object(
        'challenge_key', slot_keys.extra_key,
        'attempts_used', case when slot_keys.extra_key is null then null
          else public.daily_challenge_attempts_used(slot_keys.extra_key) end,
        'board', jsonb_build_object(
          'rows', (select rows from extra_board),
          'own_row', (select row from own_extra)
        )
      )
    ),
    'trophy_room', (select row from trophy)
  ) into v_snapshot
  from slot_keys;

  return v_snapshot;
end;
$$;

revoke execute on function public.daily_home_snapshot(uuid, text) from public;
grant execute on function public.daily_home_snapshot(uuid, text) to anon, authenticated, service_role;

commit;
