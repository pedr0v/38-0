-- Rollback of the read switch (supabase/migrations/0244_multiplayer_standings_read_switch.sql).
--
-- The bodies that migration replaces (the ranking reads, and settle_weekend_league of 0215, which
-- does not wait for the standings), as pg_get_functiondef prints them on a database with every
-- migration of main up to 0243 applied, in the order of scripts/mp-refactor/legacy-reads.mjs.
-- CREATE OR REPLACE keeps the owner and the grants. The two readers, weekend_league_standings_gaps
-- and the gate function of 0244 stay, as does the private Weekend recovery cursor. The Edge
-- sweeper can still use them; none holds a grant for players.
--
-- Run it in one transaction, with MP_STANDINGS_WRITE at off or shadow (the cache tables, the
-- cron refresh-profile-season-cache and multiplayer_arena_status_cache that these bodies read are
-- still in place until the drop PR). db:verify applies this file after the checks of the switch
-- and compares every definition and ACL with the ones captured right before 0244
-- (supabase/tests/read-switch-rollback.sql). tests/read-switch-rollback.test.ts fails when a later
-- migration re-creates one of these functions: the same change then has to reach its body here.

begin;

CREATE OR REPLACE FUNCTION public.multiplayer_season_ranking(limit_n integer DEFAULT 20, caller uuid DEFAULT NULL::uuid, offset_n integer DEFAULT 0)
 RETURNS TABLE(rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint, titles bigint, rooms_played bigint, families_played bigint, passport_complete boolean, season_key text, season_ends_at timestamp with time zone, is_patron boolean, equipped_frame_key text, equipped_medal_key text, series text, passport_level integer, passport_all_competitions boolean)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '15s'
AS $function$
  with params as (
    select greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value
  ), ranked as materialized (
    select ranking.*
    from public.multiplayer_current_season_window() season_window
    cross join lateral public.multiplayer_season_ranking_rows_cached(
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
$function$;

CREATE OR REPLACE FUNCTION public.multiplayer_previous_season_ranking(limit_n integer DEFAULT 20, caller uuid DEFAULT NULL::uuid, offset_n integer DEFAULT 0)
 RETURNS TABLE(rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint, titles bigint, rooms_played bigint, families_played bigint, passport_complete boolean, season_key text, season_ends_at timestamp with time zone, is_patron boolean, equipped_frame_key text, equipped_medal_key text, passport_level integer, passport_all_competitions boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '15s'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.multiplayer_daily_ranking(challenge_key text, limit_n integer DEFAULT 20, caller uuid DEFAULT NULL::uuid, offset_n integer DEFAULT 0)
 RETURNS TABLE(rank bigint, user_id uuid, display_name text, is_member boolean, total_points bigint, stars integer, attempts_used bigint, is_patron boolean, equipped_frame_key text, equipped_medal_key text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '15s'
AS $function$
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
$function$;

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
  room_ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank
    from public.multiplayer_results results
    where results.daily_challenge_key = $1
      and results.daily_attempt between 1 and 5
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ),
  own_ranked_results as (
    select room_ranked_results.*
    from room_ranked_results
    cross join me
    join public.multiplayer_daily_attempts reserved_attempt
      on reserved_attempt.user_id = room_ranked_results.user_id
      and reserved_attempt.room_id = room_ranked_results.room_id
      and reserved_attempt.challenge_key = room_ranked_results.daily_challenge_key
      and reserved_attempt.attempt_number = room_ranked_results.daily_attempt
    where me.user_id is not null
      and room_ranked_results.user_id = me.user_id
  ),
  scored as (
    select own_ranked_results.*,
      public.multiplayer_arena_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points,
      1
        + case when human_rank <= ceil(human_count::numeric / 2::numeric) then 1 else 0 end
        + case when human_rank = 1 then 1 else 0 end as result_stars
    from own_ranked_results
  ),
  own_best as (
    select scored.raw_points, scored.result_stars
    from scored
    order by scored.raw_points desc, scored.result_stars desc, scored.created_at asc, scored.id asc
    limit 1
  ),
  own_season_row as (
    select public.multiplayer_arena_status_rank() as rank
    where coalesce($1, '') ~ '^multi-daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  )
  select attempt_summary.attempts_used,
    floor(coalesce(own_best.raw_points, 0))::bigint as best_points,
    coalesce(own_best.result_stars, 0)::integer as best_stars,
    own_season_row.rank
  from attempt_summary
  left join own_best on true
  left join own_season_row on true
  where (select user_id from me) is not null;
$function$;

CREATE OR REPLACE FUNCTION public.weekend_league_ranking(p_event_id text)
 RETURNS TABLE(rank bigint, user_id uuid, display_name text, total_points bigint, titles bigint, rooms_played bigint, is_member boolean, is_patron boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 with ranked as (
   select r.*,rank() over(partition by r.room_id order by r.final_rank)::integer human_rank
   from public.multiplayer_results r join public.weekend_league_events e on e.id=r.weekend_event_id
   left join public.multiplayer_result_season_moves moves on moves.result_id=r.id
   where e.id=p_event_id and r.competition='weekend' and r.server_verified is true and r.engine_version>=2 and r.human_count>=4
     and coalesce(moves.original_season_started_at,r.season_started_at)>=e.starts_at
     and coalesce(moves.original_season_started_at,r.season_started_at)<e.ends_at
 ), scored as (
   select ranked.*, (public.multiplayer_v4_result_score(human_rank,human_count,final_rank,wins,draws,losses,gf,ga,camp_pts,camp_max_pts,top_scorer,top_assister,best_squad)) * coalesce(ranked.weekend_points_multiplier, 1::numeric) raw_points from ranked
 ), totals as (
   select user_id,floor(sum(raw_points))::bigint points,count(*) filter(where final_rank=1) titles,count(*) rooms,min(created_at) first_result from scored group by user_id
 ), profiles as (
   select distinct on(user_id) user_id,display_name from scored order by user_id,created_at desc,id desc
 ) select row_number() over(order by t.points desc,t.titles desc,t.rooms asc,t.first_result asc,t.user_id),t.user_id,p.display_name,t.points,t.titles,t.rooms,coalesce(public.is_member(account),false),coalesce(public.is_patron(account),false)
 from totals t join profiles p using(user_id) left join public.profiles account on account.id=t.user_id;
$function$;

CREATE OR REPLACE FUNCTION public.multiplayer_competition_ranking(competition text, period text DEFAULT 'all'::text, limit_n integer DEFAULT 20, caller uuid DEFAULT NULL::uuid, offset_n integer DEFAULT 0)
 RETURNS TABLE(rank bigint, user_id uuid, user_key text, display_name text, is_member boolean, total bigint, rooms_played bigint, is_patron boolean, equipped_frame_key text, equipped_medal_key text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
                          when 'sudamericana' then 32
                          when 'bundesliga' then 18
                          when 'seriea' then 20
                          when 'ligue1' then 18
                          when 'ligamx' then 18
                          when 'argentina' then 30
                          when 'mls' then 30
                          when 'weekend' then 32
                          else 48
                        end) - 1,
                        1
                      )::numeric,
                  1::numeric
                ),
                2::numeric
              )
      end * coalesce(results.weekend_points_multiplier, 1::numeric) as raw_points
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
$function$;

CREATE OR REPLACE FUNCTION public.multiplayer_goals_ranking(period text DEFAULT 'all'::text, limit_n integer DEFAULT 20, caller uuid DEFAULT NULL::uuid, offset_n integer DEFAULT 0)
 RETURNS TABLE(rank bigint, user_id uuid, user_key text, display_name text, is_member boolean, total bigint, rooms_played bigint, is_patron boolean, equipped_frame_key text, equipped_medal_key text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.multiplayer_assists_ranking(period text DEFAULT 'all'::text, limit_n integer DEFAULT 20, caller uuid DEFAULT NULL::uuid, offset_n integer DEFAULT 0)
 RETURNS TABLE(rank bigint, user_id uuid, user_key text, display_name text, is_member boolean, total bigint, rooms_played bigint, is_patron boolean, equipped_frame_key text, equipped_medal_key text)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.multiplayer_passport_status()
 RETURNS TABLE(family text, best_points bigint, second_points bigint, third_points bigint, contribution_points bigint, rooms_played bigint, titles bigint, normal_completed boolean, encyclopedia_completed boolean, stars_completed boolean, completed boolean, mastered boolean, season_key text, season_ends_at timestamp with time zone)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  ), own_rooms as materialized (
    -- 0212: the rooms of the caller in the season, read by multiplayer_results_user_season_eligible_idx.
    -- The caller and the season are single values here, not a join with params: the planner takes
    -- params for a thousand rows and would rather read the whole table than look a thousand players up.
    select distinct results.room_id
    from public.multiplayer_results results
    where results.user_id = (select params.user_id from params)
      and coalesce(results.season_started_at, results.created_at) >= (select params.season_start from params)
      and coalesce(results.season_started_at, results.created_at) < (select params.season_end from params)
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ), room_ranked_results as (
    -- 0212: one read per room of the caller, by multiplayer_results_room_id_user_id_key. The rank
    -- still counts every result of the room.
    select ranked.*
    from own_rooms
    cross join lateral (
      select results.*,
        rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
        public.multiplayer_passport_family(results.competition) as family
      from public.multiplayer_results results
      where results.room_id = own_rooms.room_id
        and coalesce(results.season_started_at, results.created_at) >= (select params.season_start from params)
        and coalesce(results.season_started_at, results.created_at) < (select params.season_end from params)
        and results.server_verified is true
        and results.engine_version >= 2
        and results.human_count >= 4
    ) ranked
  ), own_scored as (
    select room_ranked_results.*,
      (public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      )) * coalesce(room_ranked_results.weekend_points_multiplier, 1::numeric) as raw_points
    from room_ranked_results cross join params
    where params.user_id is not null
      and room_ranked_results.user_id = params.user_id
  ), grouped_families as (
    select own_scored.family,
      array_agg(own_scored.raw_points order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as scores,
      array_agg(own_scored.stars order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as stars_flags,
      array_agg(own_scored.encyclopedia order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where own_scored.final_rank = 1)::bigint as titles
    from own_scored
    group by own_scored.family
  ), totals as (
    select grouped_families.family,
      floor(coalesce(grouped_families.scores[1], 0::numeric))::bigint as best_points,
      floor(coalesce(grouped_families.scores[2], 0::numeric))::bigint as second_points,
      floor(coalesce(grouped_families.scores[3], 0::numeric))::bigint as third_points,
      floor(decay.contribution_points)::bigint as contribution_points,
      grouped_families.rooms_played,
      grouped_families.titles,
      decay.normal_completed,
      decay.encyclopedia_completed,
      decay.stars_completed
    from grouped_families
    cross join params
    cross join lateral public.multiplayer_family_portfolio(
      grouped_families.family,
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags,
      params.season_start
    ) decay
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
$function$;

CREATE OR REPLACE FUNCTION public.multiplayer_series_table(p_series text DEFAULT NULL::text, p_limit integer DEFAULT 30, caller uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '15s'
AS $function$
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
    from public.multiplayer_season_ranking_rows_cached(v_start, v_end, v_key) ranking_rows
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
$function$;

CREATE OR REPLACE FUNCTION public._multiplayer_profile_row(profile_user_id uuid)
 RETURNS TABLE(slug text, user_key text, display_name text, bio text, theme text, is_owner boolean, is_member boolean, is_patron boolean, member_since timestamp with time zone, equipped_frame_key text, equipped_medal_key text, medals jsonb, current_season jsonb)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    select cache.current_season
    from public.multiplayer_profile_season_cache cache
    where cache.user_id = profiles.id
      and cache.season_key = (select season_key from public.multiplayer_current_season_window())
  ) season on true
  where profiles.id = profile_user_id;
$function$;

CREATE OR REPLACE FUNCTION public.club_update(p_slug text, p_bio text, p_theme text, p_identity jsonb, p_frame text, p_medal uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
 if c->>'title'='passport_master' and not (exists(select 1 from public.multiplayer_season_ranking_snapshots s where s.user_id=p.id and s.passport_complete) or exists(select 1 from public.multiplayer_season_ranking_rows() r where r.user_id=p.id and r.passport_complete)) then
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
$function$;

CREATE OR REPLACE FUNCTION public.settle_weekend_league(p_event_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare e public.weekend_league_events%rowtype; winner uuid; prize text; p public.profiles%rowtype;
  tier text; pix integer; member_until timestamptz; prize_from timestamptz;
begin
 select * into e from public.weekend_league_events where id=p_event_id for update;
 if not found or not e.enabled or now()<e.ends_at or e.settled_at is not null then return false; end if;
 if exists(select 1 from public.multiplayer_rooms r where r.settings->>'weekendEventId'=e.id
   and r.started_at<e.ends_at and (r.status<>'finished' or not exists(select 1 from public.multiplayer_results res where res.room_id=r.id))) then return false; end if;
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
end $function$;

commit;
