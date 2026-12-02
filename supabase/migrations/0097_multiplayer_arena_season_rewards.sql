-- Preserve each closed Arena season ranking and award its cumulative Top 10.
-- The ranking helper also powers the live table, so settlement cannot use different scoring.

create or replace function public.multiplayer_arena_ranking_rows_for_window(
  p_season_start timestamptz,
  p_season_end timestamptz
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
  with params as (
    select $1 as season_start, $2 as season_end
  ), ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results cross join params
    where coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.daily_challenge_key is not null
      and results.daily_attempt between 1 and 3
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ), scored as (
    select ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points,
      1
        + case when human_rank <= ceil(human_count::numeric / 2::numeric) then 1 else 0 end
        + case when human_rank = 1 then 1 else 0 end as result_stars
    from ranked_results
  ), daily_best as (
    select distinct on (scored.user_id, scored.daily_challenge_key)
      scored.user_id, scored.daily_challenge_key, scored.display_name, scored.is_member,
      scored.raw_points, scored.result_stars, scored.created_at, scored.id
    from scored
    order by scored.user_id, scored.daily_challenge_key,
      scored.raw_points desc, scored.result_stars desc, scored.created_at asc, scored.id asc
  ), totals as (
    select daily_best.user_id,
      floor(sum(daily_best.raw_points))::bigint as total_points,
      sum(daily_best.result_stars)::integer as stars
    from daily_best
    group by daily_best.user_id
  ), latest_profile as (
    select distinct on (daily_best.user_id)
      daily_best.user_id, daily_best.display_name, daily_best.is_member
    from daily_best
    order by daily_best.user_id, daily_best.created_at desc, daily_best.id desc
  ), attempts as (
    select daily_attempts.user_id, count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts daily_attempts cross join params
    where daily_attempts.consumed_at >= params.season_start
      and daily_attempts.consumed_at < params.season_end
    group by daily_attempts.user_id
  )
  select row_number() over (
      order by totals.total_points desc, totals.stars desc,
        coalesce(attempts.attempts_used, 0) asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, latest_profile.display_name, latest_profile.is_member,
    totals.total_points, totals.stars,
    coalesce(attempts.attempts_used, 0)::bigint as attempts_used
  from totals
  join latest_profile using (user_id)
  left join attempts using (user_id);
$$;

revoke all on function public.multiplayer_arena_ranking_rows_for_window(
  timestamptz, timestamptz
) from public, anon, authenticated;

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
  attempts_used bigint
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
  select * from page_rows union all select * from caller_row order by rank;
$$;

revoke execute on function public.multiplayer_daily_ranking(text, integer, uuid, integer)
  from public;
grant execute on function public.multiplayer_daily_ranking(text, integer, uuid, integer)
  to anon, authenticated;

create table if not exists public.multiplayer_arena_season_closures (
  season_key text primary key,
  season_number integer not null unique check (season_number > 0),
  season_start timestamptz not null,
  season_end timestamptz not null,
  ranked_players integer not null check (ranked_players >= 0),
  closed_at timestamptz not null default now(),
  check (season_key = 'arena-season-' || season_number::text),
  check (season_end > season_start)
);

create table if not exists public.multiplayer_arena_season_ranking_snapshots (
  season_key text not null references public.multiplayer_arena_season_closures(season_key) on delete cascade,
  season_number integer not null check (season_number > 0),
  season_start timestamptz not null,
  season_end timestamptz not null,
  rank bigint not null check (rank > 0),
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  is_member boolean not null,
  total_points bigint not null,
  stars integer not null,
  attempts_used bigint not null,
  primary key (season_key, user_id),
  unique (season_key, rank),
  check (season_key = 'arena-season-' || season_number::text),
  check (season_end > season_start)
);

create index if not exists multiplayer_arena_season_snapshots_latest_idx
  on public.multiplayer_arena_season_ranking_snapshots (season_end desc, rank asc);

alter table public.multiplayer_arena_season_closures enable row level security;
alter table public.multiplayer_arena_season_ranking_snapshots enable row level security;
revoke all on table public.multiplayer_arena_season_closures from anon, authenticated;
revoke all on table public.multiplayer_arena_season_ranking_snapshots from anon, authenticated;

create or replace function public.multiplayer_arena_season_reward_medal_key(
  p_season_number integer,
  p_final_rank integer
)
returns text
language sql
immutable
strict
set search_path = public
as $$
  select case
    when $1 < 1 or $2 < 1 or $2 > 10 then null
    else 'arena_season_s' || $1::text || '_' || case
      when $2 = 1 then 'champion'
      when $2 = 2 then 'runner_up'
      when $2 = 3 then 'third_place'
      when $2 = 4 then 'fourth_place'
      when $2 = 5 then 'fifth_place'
      else 'top_10'
    end
  end;
$$;

revoke all on function public.multiplayer_arena_season_reward_medal_key(
  integer, integer
) from public, anon, authenticated;

create unique index if not exists multiplayer_arena_season_one_rank_idx
  on public.multiplayer_medal_awards (season_key, final_rank)
  where medal_key ~ '^arena_season_s[1-9][0-9]*_(champion|runner_up|third_place|fourth_place|fifth_place|top_10)$';

create or replace function public.award_multiplayer_arena_season_rewards()
returns integer
language plpgsql
security definer
set search_path = public
set statement_timeout = '0'
as $$
declare
  settlement_cutoff timestamptz := now() - interval '1 hour';
  current_start timestamptz := '2026-08-06T18:29:39Z'::timestamptz;
  current_end timestamptz := '2026-08-22T03:00:00Z'::timestamptz;
  current_key text;
  current_number integer := 1;
  ranked_count integer;
  inserted_count integer;
  awarded_count integer := 0;
  safe_to_close boolean;
begin
  perform pg_advisory_xact_lock(
    hashtextextended('award_multiplayer_arena_season_rewards', 0)
  );

  while current_end <= settlement_cutoff loop
    current_key := 'arena-season-' || current_number::text;

    if not exists (
      select 1
      from public.multiplayer_arena_season_closures closures
      where closures.season_key = current_key
    ) then
      safe_to_close := exists (
        select 1
        from public.multiplayer_season_closures passport_closures
        where passport_closures.season_number = current_number
          and passport_closures.season_start = current_start
          and passport_closures.season_end = current_end
      ) or not public.multiplayer_has_unsettled_rooms(
        current_start,
        current_end,
        null
      );

      if safe_to_close then
        insert into public.multiplayer_arena_season_closures (
          season_key, season_number, season_start, season_end, ranked_players
        ) values (
          current_key, current_number, current_start, current_end, 0
        );

        insert into public.multiplayer_arena_season_ranking_snapshots (
          season_key, season_number, season_start, season_end, rank, user_id,
          display_name, is_member, total_points, stars, attempts_used
        )
        select current_key, current_number, current_start, current_end,
          ranking.rank, ranking.user_id, ranking.display_name, ranking.is_member,
          ranking.total_points, ranking.stars, ranking.attempts_used
        from public.multiplayer_arena_ranking_rows_for_window(
          current_start,
          current_end
        ) ranking;

        get diagnostics ranked_count = row_count;
        update public.multiplayer_arena_season_closures closures
        set ranked_players = ranked_count
        where closures.season_key = current_key;
      end if;
    end if;

    if exists (
      select 1
      from public.multiplayer_arena_season_closures closures
      where closures.season_key = current_key
    ) then
      insert into public.multiplayer_medal_awards (
        user_id, medal_key, season_key, final_rank, awarded_at
      )
      select snapshots.user_id,
        public.multiplayer_arena_season_reward_medal_key(
          current_number,
          snapshots.rank::integer
        ),
        current_key,
        snapshots.rank::integer,
        current_end + interval '1 hour'
      from public.multiplayer_arena_season_ranking_snapshots snapshots
      where snapshots.season_key = current_key
        and snapshots.rank <= 10
      on conflict do nothing;

      get diagnostics inserted_count = row_count;
      awarded_count := awarded_count + inserted_count;

      insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key)
      select awards.user_id, awards.id, 'medal'
      from public.multiplayer_medal_awards awards
      join public.multiplayer_arena_season_ranking_snapshots snapshots
        on snapshots.season_key = awards.season_key
        and snapshots.user_id = awards.user_id
        and snapshots.rank = awards.final_rank
      where snapshots.season_key = current_key
        and snapshots.rank <= 10
        and awards.medal_key = public.multiplayer_arena_season_reward_medal_key(
          current_number,
          snapshots.rank::integer
        )
      on conflict (user_id) do nothing;
    end if;

    current_start := current_end;
    current_end := current_end + interval '15 days';
    current_number := current_number + 1;
  end loop;

  return awarded_count;
end;
$$;

revoke all on function public.award_multiplayer_arena_season_rewards()
  from public, anon, authenticated;
grant execute on function public.award_multiplayer_arena_season_rewards()
  to service_role;

select cron.schedule(
  'award-multiplayer-arena-season-rewards',
  '15 * * * *',
  $cron$select public.award_multiplayer_arena_season_rewards();$cron$
);

create or replace function public.multiplayer_my_medals()
returns table (
  id uuid,
  medal_key text,
  season_key text,
  final_rank integer,
  awarded_at timestamptz,
  equipped boolean
)
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.award_multiplayer_daily_arena_champions();
  perform public.award_multiplayer_season_rewards();
  perform public.award_multiplayer_arena_season_rewards();

  return query
  select awards.id,
    awards.medal_key,
    awards.season_key,
    awards.final_rank,
    awards.awarded_at,
    loadouts.frame_key = 'medal' and loadouts.award_id = awards.id as equipped
  from public.multiplayer_medal_awards awards
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = awards.user_id
  where auth.uid() is not null
    and awards.user_id = auth.uid()
  order by (loadouts.frame_key = 'medal' and loadouts.award_id = awards.id) desc,
    awards.awarded_at desc,
    awards.final_rank asc nulls last,
    awards.id;
end;
$$;

revoke execute on function public.multiplayer_my_medals() from public;
grant execute on function public.multiplayer_my_medals() to authenticated;

-- Backfill Arena Season 1 after its Passport closure proved that the result window settled.
select public.award_multiplayer_arena_season_rewards();
