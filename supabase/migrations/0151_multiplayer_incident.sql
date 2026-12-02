-- Limit personal score calculations to relevant rooms. Rank every eligible opponent before filtering users.
create index if not exists multiplayer_results_user_season_eligible_idx
  on public.multiplayer_results (user_id, (coalesce(season_started_at, created_at)))
  where server_verified is true and engine_version >= 2 and human_count >= 4;

create or replace function public.multiplayer_season_portfolio_rows_for_users(
  p_season_start timestamptz,
  p_season_end timestamptz,
  p_season_key text,
  p_user_ids uuid[]
)
returns table (
  user_id uuid,
  display_name text,
  is_member boolean,
  total_points bigint,
  titles bigint,
  rooms_played bigint,
  families_played bigint,
  passport_complete boolean,
  season_key text,
  season_ends_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select $1 as season_start, $2 as season_end, $3 as season_key,
      case
        when $1 < '2026-09-06T03:00:00Z'::timestamptz then 10::bigint
        else 12::bigint
      end as required_families
  ), requested_rooms as materialized (
    select distinct results.room_id
    from public.multiplayer_results results cross join params
    where results.user_id = any(p_user_ids)
      and coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2 and results.human_count >= 4
  ), ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank,
      results.competition as family
    from public.multiplayer_results results cross join params
    where coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
      and (p_user_ids is null or results.room_id in (select room_id from requested_rooms))
  ), scored as (
    select ranked_results.*,
      (public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      )) * coalesce(ranked_results.weekend_points_multiplier, 1::numeric) as raw_points
    from ranked_results
    where p_user_ids is null or ranked_results.user_id = any(p_user_ids)
  ), grouped_families as (
    select scored.user_id, scored.family,
      array_agg(scored.raw_points order by scored.raw_points desc, scored.created_at asc, scored.id asc) as scores,
      array_agg(scored.stars order by scored.raw_points desc, scored.created_at asc, scored.id asc) as stars_flags,
      array_agg(scored.encyclopedia order by scored.raw_points desc, scored.created_at asc, scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where scored.final_rank = 1)::bigint as titles
    from scored
    group by scored.user_id, scored.family
  ), family_totals as (
    select grouped_families.user_id, grouped_families.family,
      floor(decay.contribution_points)::bigint as family_points,
      grouped_families.rooms_played,
      grouped_families.titles,
      decay.normal_completed
        and decay.encyclopedia_completed
        and decay.stars_completed as mastered
    from grouped_families
    cross join lateral public.multiplayer_decay_portfolio(
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags
    ) decay
  ), portfolio as (
    select family_totals.user_id,
      count(*)::bigint as families_played,
      count(*) filter (where mastered and family <> 'weekend') = params.required_families as passport_complete,
      floor(
        sum(family_points)::numeric
        * case
            when count(*) filter (where mastered and family <> 'weekend') = params.required_families then 1.10::numeric
            else 1::numeric
          end
      )::bigint as total_points,
      sum(family_totals.rooms_played)::bigint as rooms_played,
      sum(family_totals.titles)::bigint as titles
    from family_totals
    cross join params
    group by family_totals.user_id, params.required_families
  ), latest_profile as (
    select distinct on (scored.user_id)
      scored.user_id, scored.display_name, scored.is_member
    from scored
    order by scored.user_id, scored.created_at desc, scored.id desc
  )
  select
    portfolio.user_id,
    latest_profile.display_name,
    latest_profile.is_member,
    portfolio.total_points,
    portfolio.titles,
    portfolio.rooms_played,
    portfolio.families_played,
    portfolio.passport_complete,
    params.season_key,
    params.season_end as season_ends_at
  from portfolio
  join latest_profile on latest_profile.user_id = portfolio.user_id
  cross join params;
$$;
revoke all on function public.multiplayer_season_portfolio_rows_for_users(timestamptz,timestamptz,text,uuid[])
  from public, anon, authenticated;
grant execute on function public.multiplayer_season_portfolio_rows_for_users(timestamptz,timestamptz,text,uuid[])
  to service_role;

create or replace function public.multiplayer_season_ranking_rows_for_window(
  p_season_start timestamptz,
  p_season_end timestamptz,
  p_season_key text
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
  season_ends_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select row_number() over (
    order by p.total_points desc, p.passport_complete desc, p.families_played desc,
      p.titles desc, p.rooms_played asc, p.display_name asc, p.user_id asc
  ) as rank, p.*
  from public.multiplayer_season_portfolio_rows_for_users($1, $2, $3, null) p;
$$;

create or replace function public.multiplayer_ranking_totals_for_users_at(
  user_ids uuid[],
  season_at timestamptz
)
returns table (
  user_id uuid,
  total_points bigint
)
language sql
security definer
set search_path = public
as $$
  with requested as (
    select distinct requested_id as user_id
    from unnest((coalesce($1, '{}'::uuid[]))[1:100]) as requested_id
    where requested_id is not null
  ), season_window as (
    select * from public.multiplayer_season_window_at($2)
  ), season_rows as (
    select ranking.*
    from season_window
    cross join lateral public.multiplayer_season_portfolio_rows_for_users(
      season_window.season_start,
      season_window.season_end,
      season_window.season_key,
      coalesce((select array_agg(user_id) from requested), '{}'::uuid[])
    ) ranking
  )
  select requested.user_id,
    coalesce(season_rows.total_points, 0)::bigint as total_points
  from requested
  left join season_rows on season_rows.user_id = requested.user_id;
$$;

create or replace function public.multiplayer_ranking_totals_for_users(user_ids uuid[])
returns table (user_id uuid, user_key text, total_points bigint)
language sql security definer set search_path = public as $$
  select totals.user_id, profile.user_key, totals.total_points
  from public.multiplayer_ranking_totals_for_users_at($1, now()) totals
  join public.profiles profile on profile.id = totals.user_id;
$$;

-- Expected failures return data so the transaction retains its budget charge.
-- PostgREST returns an error status without rolling back the budget. Existing Edge Functions retain their error path.
create or replace function public.record_multiplayer_draft_progress(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_picks_count integer,
  p_draft_ops jsonb,
  p_expected_engine_version integer,
  p_user_id uuid,
  p_now timestamptz,
  p_budget_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_over boolean;
begin
  select budget.over into v_over
  from public.consume_multiplayer_user_budget(p_user_id, p_now, p_budget_limit) budget;
  if v_over then
    perform set_config('response.status', '429', true);
    return jsonb_build_object('error', 'rate-limit', 'message', 'rate-limit', 'code', 'P0001');
  end if;

  begin
    return public.record_multiplayer_draft_progress_unbudgeted(
    p_room_id,
    p_player_id,
    p_token_hash,
    p_picks_count,
    p_draft_ops,
    p_expected_engine_version
  );
  exception when sqlstate '40001' or sqlstate 'P0002' then
    if sqlerrm in ('draft-abandoned', 'player-left', 'player-not-found', 'room-engine-version-mismatch') then
      perform set_config('response.status', '409', true);
      return jsonb_build_object('error', sqlerrm, 'message', sqlerrm, 'code', sqlstate);
    end if;
    raise;
  end;
end;
$$;

-- The lobby needs only the caller's Arena rank. Share that calculation for sixty seconds.
-- Daily points and attempt counts remain live. Public ranking pages also remain live.
create table public.multiplayer_arena_status_cache (
  season_key text primary key,
  ranks jsonb not null,
  refreshed_at timestamptz not null
);
alter table public.multiplayer_arena_status_cache enable row level security;
revoke all on public.multiplayer_arena_status_cache from public, anon, authenticated;
grant all on public.multiplayer_arena_status_cache to service_role;

create function public.multiplayer_arena_status_rank() returns bigint
language plpgsql security definer set search_path = public as $$
declare
  caller_id uuid := auth.uid();
  season record;
  cached public.multiplayer_arena_status_cache%rowtype;
  computed jsonb;
begin
  if caller_id is null then return null; end if;
  select * into season from public.multiplayer_current_season_window();
  select * into cached from public.multiplayer_arena_status_cache where season_key = season.season_key;
  if cached.refreshed_at is null or cached.refreshed_at < clock_timestamp() - interval '60 seconds' then
    if pg_try_advisory_xact_lock(hashtextextended('multiplayer-arena-status-cache', 0)) then
      -- Recheck after acquiring the lock. Another transaction may have refreshed the cache.
      select * into cached from public.multiplayer_arena_status_cache where season_key = season.season_key;
      if cached.refreshed_at is null or cached.refreshed_at < clock_timestamp() - interval '60 seconds' then
        select coalesce(jsonb_object_agg(r.user_id::text, r.rank), '{}'::jsonb) into computed
        from public.multiplayer_arena_ranking_rows_for_window(season.season_start, season.season_end) r;
        insert into public.multiplayer_arena_status_cache(season_key, ranks, refreshed_at)
        values(season.season_key, computed, clock_timestamp())
        on conflict(season_key) do update set ranks=excluded.ranks, refreshed_at=excluded.refreshed_at
        returning * into cached;
        delete from public.multiplayer_arena_status_cache where season_key <> season.season_key;
      end if;
    end if;
  end if;
  return (cached.ranks->>caller_id::text)::bigint;
end;
$$;
revoke all on function public.multiplayer_arena_status_rank() from public, anon, authenticated;
grant execute on function public.multiplayer_arena_status_rank() to service_role;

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
$function$

