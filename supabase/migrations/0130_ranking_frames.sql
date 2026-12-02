-- 0130: Frames on the Ranking boards.
--
-- The Ranking screen draws the frame of each player on the podium and in the table. This
-- migration adds three columns to each ranking function that the screen calls:
--   is_patron           public.is_patron(profiles)
--   equipped_frame_key  the frame that the player wears
--   equipped_medal_key  the displayed medal. The client shows it beside a Patrono frame only.
-- multiplayer_player_loadout() holds the rule. It is the same rule as
-- multiplayer_league_standings (0117) and _multiplayer_profile_row (0116).
--
-- Contract:
-- 1. The arguments, the old columns and their order do not change. The new columns come last.
-- 2. The grants do not change. Each function is executable by anon and authenticated only.
-- 3. Only the page rows and the caller row read the loadout, so the cost does not grow with
--    the size of the board.
-- A table function cannot change its result type with create or replace (error 42804). So this
-- transaction drops each table function and creates it again. multiplayer_series_table returns
-- jsonb, so create or replace adds the three keys to each row object.
-- The bodies are the live bodies from 0082, 0088, 0094, 0095, 0097, 0107, 0121 and 0129.

begin;

-- The display loadout of one player. A missing profile gives no row.
create function public.multiplayer_player_loadout(p_user_id uuid)
returns table (
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text
)
language sql
stable
set search_path = public
as $$
  select public.is_patron(profiles) as is_patron,
    case
      when loadouts.frame_key = 'patron' and public.is_patron(profiles) then loadouts.patron_frame_key
      when loadouts.frame_key = 'patron' and equipped_award.medal_key is not null then equipped_award.medal_key
      when loadouts.frame_key = 'patron' and public.is_member(profiles) then 'member'
      when loadouts.frame_key = 'member' then 'member'
      when loadouts.frame_key = 'medal' then equipped_award.medal_key
      else null
    end as equipped_frame_key,
    equipped_award.medal_key as equipped_medal_key
  from public.profiles profiles
  left join public.multiplayer_medal_loadouts loadouts on loadouts.user_id = profiles.id
  left join public.multiplayer_medal_awards equipped_award
    on loadouts.frame_key in ('medal', 'patron')
    and equipped_award.id = loadouts.award_id
    and equipped_award.user_id = profiles.id
  where profiles.id = p_user_id;
$$;

revoke all on function public.multiplayer_player_loadout(uuid) from public, anon, authenticated;

-- Daily Challenge player board (previous definition: 0121_daily_club_ranking.sql).
drop function public.daily_challenge_overall_ranking(text, integer, uuid, integer);

create function public.daily_challenge_overall_ranking(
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
  titles bigint,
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
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
  from (
    select * from page_rows
    union all
    select * from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  order by combined.rank;
$$;

revoke all on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.daily_challenge_overall_ranking(text, integer, uuid, integer) to anon, authenticated;

-- Multiplayer season board (previous definition: 0095_multiplayer_season_ranking_timeout.sql).
drop function public.multiplayer_season_ranking(integer, uuid, integer);

create function public.multiplayer_season_ranking(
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
  series text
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
    from public.multiplayer_season_ranking_rows() ranking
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
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key,
    case when series_state.drawn then coalesce(assignments.series, 'D') end as series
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

revoke all on function public.multiplayer_season_ranking(integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_season_ranking(integer, uuid, integer) to anon, authenticated;

-- Closed season board (previous definition: 0094_multiplayer_season_rewards.sql, timeout: 0095).
drop function public.multiplayer_previous_season_ranking(integer, uuid, integer);

create function public.multiplayer_previous_season_ranking(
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
  equipped_medal_key text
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
      snapshots.season_end as season_ends_at
    from public.multiplayer_season_ranking_snapshots snapshots
    join previous_window using (season_key)
  ), live_fallback as (
    select ranking.*
    from previous_window
    cross join lateral public.multiplayer_season_ranking_rows_for_window(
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
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
  from (
    select page_rows.* from page_rows
    union all
    select caller_row.* from caller_row
  ) combined
  left join lateral public.multiplayer_player_loadout(combined.user_id) loadout on true
  order by combined.rank;
end;
$$;

revoke all on function public.multiplayer_previous_season_ranking(integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_previous_season_ranking(integer, uuid, integer) to anon, authenticated;

-- Classic Era board (previous definition: 0082_multiplayer_classic_ranking.sql).
drop function public.multiplayer_classic_ranking(integer, uuid, integer);

create function public.multiplayer_classic_ranking(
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
      greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value
  ),
  page_rows as (
    select snapshot.rank, snapshot.user_id, snapshot.display_name, snapshot.is_member,
      snapshot.total_points, snapshot.titles, snapshot.rooms_played
    from public.multiplayer_classic_ranking_snapshot snapshot cross join params
    order by snapshot.rank
    limit (select params.limit_value from params)
    offset (select params.offset_value from params)
  ),
  caller_row as (
    select snapshot.rank, snapshot.user_id, snapshot.display_name, snapshot.is_member,
      snapshot.total_points, snapshot.titles, snapshot.rooms_played
    from public.multiplayer_classic_ranking_snapshot snapshot cross join params
    where params.caller_id is not null
      and snapshot.user_id = params.caller_id
      and (
        snapshot.rank <= params.offset_value
        or snapshot.rank > params.offset_value + params.limit_value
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

revoke all on function public.multiplayer_classic_ranking(integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_classic_ranking(integer, uuid, integer) to anon, authenticated;

-- Arena of the Day board (previous definition: 0097_multiplayer_arena_season_rewards.sql).
drop function public.multiplayer_daily_ranking(text, integer, uuid, integer);

create function public.multiplayer_daily_ranking(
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
      season_window.season_end
    from public.multiplayer_current_season_window() season_window
  ), ranked as (
    select ranking.*
    from params
    cross join lateral public.multiplayer_arena_ranking_rows_for_window(
      params.season_start,
      params.season_end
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

revoke all on function public.multiplayer_daily_ranking(text, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_daily_ranking(text, integer, uuid, integer) to anon, authenticated;

-- Goals board (previous definition: 0088_friends_and_dms.sql).
drop function public.multiplayer_goals_ranking(text, integer, uuid, integer);

create function public.multiplayer_goals_ranking(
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
  scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where results.gf is not null
      and results.server_verified is true
      and results.human_count >= 4
      and (
        params.period_name = 'all'
        or (params.period_name = 'day'
          and (results.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
        or (params.period_name = 'week'
          and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
          and (results.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
          and (results.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  totals as (
    select scoped.user_id,
      sum(scoped.gf)::bigint as total,
      count(*)::bigint as rooms_played
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id, scoped.display_name, scoped.is_member
    from scoped
    order by scoped.user_id, scoped.created_at desc, scoped.id desc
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

revoke all on function public.multiplayer_goals_ranking(text, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_goals_ranking(text, integer, uuid, integer) to anon, authenticated;

-- Assists board (previous definition: 0088_friends_and_dms.sql).
drop function public.multiplayer_assists_ranking(text, integer, uuid, integer);

create function public.multiplayer_assists_ranking(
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
  scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where results.camp_assists is not null
      and results.server_verified is true
      and results.human_count >= 4
      and (
        params.period_name = 'all'
        or (params.period_name = 'day'
          and (results.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
        or (params.period_name = 'week'
          and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
          and (results.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
          and (results.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  totals as (
    select scoped.user_id,
      sum(scoped.camp_assists)::bigint as total,
      count(*)::bigint as rooms_played
    from scoped
    group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id, scoped.display_name, scoped.is_member
    from scoped
    order by scoped.user_id, scoped.created_at desc, scoped.id desc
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

revoke all on function public.multiplayer_assists_ranking(text, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_assists_ranking(text, integer, uuid, integer) to anon, authenticated;

-- Per-competition board (previous definition: 0107_seasons_21_days_and_new_competitions.sql).
drop function public.multiplayer_competition_ranking(text, text, integer, uuid, integer);

create function public.multiplayer_competition_ranking(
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
          'copaamerica', 'clubworldcup'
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
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results cross join params
    where results.engine_version >= 2
      and results.human_count is not null
      and results.competition = params.competition_name
  ),
  post_cutoff_eligible as (
    select results.*,
      date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week,
      case
        -- v3 scores the player's finish among the humans who joined.
        when results.created_at >= '2026-07-31T23:00:00Z'::timestamptz then
          public.multiplayer_result_points(results.human_rank)::numeric
            * 30::numeric
            * v3.human_factor
            * v3.quality_multiplier
            * case
                when v3.aproveitamento = 1::numeric and results.final_rank = 1 then 1.20::numeric
                when results.losses = 0
                  and coalesce(results.wins, 0) + coalesce(results.draws, 0) + coalesce(results.losses, 0) > 0
                  then 1.05::numeric
                else 1::numeric
              end
            + case when results.top_scorer is true then 4::numeric * v3.human_factor else 0::numeric end
            + case when results.top_assister is true then 3::numeric * v3.human_factor else 0::numeric end
            + case when results.best_squad is true then 2::numeric * v3.human_factor else 0::numeric end
        else
          -- Keep this capacity CASE in sync with ROOM_SIZES in supabase/functions/multiplayer-room/index.ts.
          public.multiplayer_result_points(results.final_rank)::numeric
            * 30::numeric
            * power(
                least(
                  greatest(results.human_count - 1, 0)::numeric
                    / greatest(
                        (case results.competition
                          when 'worldcup' then 48
                          when 'worldcup2026' then 48
                          when 'brasileirao' then 20
                          when 'brasileirao_knockout' then 26
                          when 'copadobrasil' then 64
                          when 'brasileirao2026' then 20
                          when 'english' then 20
                          when 'champions' then 36
                          when 'libertadores' then 32
                          when 'euro' then 24
                          when 'copaamerica' then 16
                          when 'clubworldcup' then 32
                          else 48
                        end) - 1,
                        1
                      )::numeric,
                  1::numeric
                ),
                2::numeric
              )
      end as raw_points
    from ranked_results results
    cross join lateral (
      select
        least(results.human_count - 1, 19)::numeric / 19::numeric
          + 0.5::numeric * greatest(results.human_count - 20, 0)::numeric / 28::numeric as human_factor,
        case
          when results.camp_pts is null
            or results.camp_max_pts is null
            or results.camp_max_pts <= 0
            or results.wins is null
            or results.draws is null
            or results.losses is null
            or results.gf is null
            or results.ga is null
            or results.wins + results.draws + results.losses <= 0
            then 1::numeric
          else 0.85::numeric
            + 0.25::numeric * least(greatest(
                results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
                0::numeric
              ), 1::numeric)
            + 0.03::numeric * least(greatest(
                (results.gf - results.ga)::numeric
                  / nullif(results.wins + results.draws + results.losses, 0),
                -1.5::numeric
              ), 1.5::numeric) / 1.5::numeric
        end as quality_multiplier,
        case
          when results.camp_pts is null or results.camp_max_pts is null or results.camp_max_pts <= 0 then null::numeric
          else least(greatest(
            results.camp_pts::numeric / nullif(results.camp_max_pts, 0),
            0::numeric
          ), 1::numeric)
        end as aproveitamento
    ) v3
    where results.server_verified is true
      and results.human_count is not null
      and results.human_count >= 4
  ),
  post_cutoff_tiered as (
    select post_cutoff_eligible.*,
      row_number() over (
        partition by post_cutoff_eligible.user_id, post_cutoff_eligible.scoring_week
        order by post_cutoff_eligible.raw_points desc,
          post_cutoff_eligible.created_at asc, post_cutoff_eligible.id asc
      ) as rn
    from post_cutoff_eligible
  ),
  post_cutoff_scoped as (
    select post_cutoff_tiered.*
    from post_cutoff_tiered cross join params
    where params.period_name = 'all'
      or (params.period_name = 'day'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
      or (params.period_name = 'week'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
      or (params.period_name = 'month'
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
        and (post_cutoff_tiered.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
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
    select post_cutoff_scoped.user_id,
      -- Floor the sum once to keep fractional room credit deterministic.
      floor(sum(
        post_cutoff_scoped.raw_points
        * power(0.5::numeric, floor((post_cutoff_scoped.rn - 1)::numeric / 10::numeric))
      ))::bigint as total_points
    from post_cutoff_scoped
    group by post_cutoff_scoped.user_id
  ),
  legacy_totals as (
    select legacy_scoped.user_id,
      least(sum(legacy_scoped.points)::bigint, 50::bigint) as total_points
    from legacy_scoped
    group by legacy_scoped.user_id
  ),
  activity as (
    select post_cutoff_scoped.user_id, post_cutoff_scoped.display_name,
      post_cutoff_scoped.is_member, post_cutoff_scoped.final_rank,
      post_cutoff_scoped.created_at, post_cutoff_scoped.id, post_cutoff_scoped.human_count
    from post_cutoff_scoped
    union all
    select legacy_scoped.user_id, legacy_scoped.display_name,
      legacy_scoped.is_member, legacy_scoped.final_rank,
      legacy_scoped.created_at, legacy_scoped.id, legacy_scoped.human_count
    from legacy_scoped
  ),
  totals as (
    select activity.user_id,
      (coalesce(post_cutoff_totals.total_points, 0)
        + coalesce(legacy_totals.total_points, 0))::bigint as total_points,
      count(*) filter (where activity.final_rank = 1
        and activity.human_count is not null)::bigint as titles,
      count(*) filter (where activity.human_count is not null)::bigint as rooms_played
    from activity
    left join post_cutoff_totals on post_cutoff_totals.user_id = activity.user_id
    left join legacy_totals on legacy_totals.user_id = activity.user_id
    group by activity.user_id, post_cutoff_totals.total_points, legacy_totals.total_points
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

revoke all on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) to anon, authenticated;

-- Séries board (previous definition: 0129_multiplayer_season_series.sql). The result type stays
-- jsonb, so the grants stay. Each row object gets is_patron, equipped_frame_key and
-- equipped_medal_key.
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
      'caller', null,
      'rows', '[]'::jsonb
    );
  end if;

  with ranking as materialized (
    select ranking_rows.rank, ranking_rows.user_id, ranking_rows.display_name, ranking_rows.is_member,
      ranking_rows.total_points, ranking_rows.titles, ranking_rows.rooms_played
    from public.multiplayer_season_ranking_rows_for_window(v_start, v_end, v_key) ranking_rows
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
  ), zoned as materialized (
    select positioned.*,
      case
        when rules.promotion_spots > 0 and positioned.position <= rules.promotion_spots then 'promotion'
        when rules.relegation_spots > 0 and positioned.position > positioned.series_size - rules.relegation_spots then 'relegation'
      end as zone
    from positioned
    join public.multiplayer_series_rules() rules on rules.series = positioned.series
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

commit;
