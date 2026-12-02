-- One permanent champion medal for every closed Arena of the Day.

create extension if not exists pg_cron with schema extensions;

create index if not exists multiplayer_medal_awards_key_idx
  on public.multiplayer_medal_awards (medal_key, season_key);

create unique index if not exists multiplayer_daily_arena_one_champion_idx
  on public.multiplayer_medal_awards (medal_key, season_key)
  where medal_key ~ '^arena_champion_s[1-9][0-9]*_a[1-9][0-9]*$';

create or replace function public.award_multiplayer_daily_arena_champions(
  p_through_date date default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  launch_date constant date := date '2026-08-06';
  latest_closed_date date := (now() at time zone 'America/Sao_Paulo')::date - 1;
  cutoff_date date;
  awarded_count integer := 0;
begin
  cutoff_date := least(coalesce(p_through_date, latest_closed_date), latest_closed_date);
  if cutoff_date < launch_date then return 0; end if;

  -- The cron job and request-time fallbacks may overlap during rollover. Awarding is cheap and
  -- infrequent, so serialize it to guarantee exactly one permanent champion per Arena.
  perform pg_advisory_xact_lock(
    hashtextextended('award_multiplayer_daily_arena_champions', 0)
  );

  with closed_arenas as (
    select arena_day::date as challenge_date,
      ((arena_day::date - launch_date) / 15) + 1 as season_number,
      (arena_day::date - launch_date) + 1 as arena_number,
      'multi-daily:' || arena_day::date::text as challenge_key
    from generate_series(launch_date, cutoff_date, interval '1 day') arena_day
    where not exists (
      select 1
      from public.multiplayer_medal_awards awards
      where awards.medal_key = 'arena_champion_s'
          || (((arena_day::date - launch_date) / 15) + 1)::text
          || '_a' || ((arena_day::date - launch_date) + 1)::text
        and awards.season_key = 'arena-season-'
          || (((arena_day::date - launch_date) / 15) + 1)::text
    )
  ),
  room_ranked_results as (
    select results.*,
      closed_arenas.season_number,
      closed_arenas.arena_number,
      closed_arenas.challenge_date,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results
    join closed_arenas
      on closed_arenas.challenge_key = results.daily_challenge_key
    where results.created_at >= (
        closed_arenas.challenge_date::timestamp at time zone 'America/Sao_Paulo'
      )
      and results.created_at < (
        (closed_arenas.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo'
      )
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
      and results.daily_attempt between 1 and 3
  ),
  reserved_results as (
    select room_ranked_results.*
    from room_ranked_results
    join public.multiplayer_daily_attempts reserved_attempt
      on reserved_attempt.user_id = room_ranked_results.user_id
      and reserved_attempt.room_id = room_ranked_results.room_id
      and reserved_attempt.challenge_key = room_ranked_results.daily_challenge_key
      and reserved_attempt.attempt_number = room_ranked_results.daily_attempt
  ),
  scored as (
    select reserved_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points,
      1
        + case when human_rank <= ceil(human_count::numeric / 2::numeric) then 1 else 0 end
        + case when human_rank = 1 then 1 else 0 end as result_stars
    from reserved_results
  ),
  daily_best as (
    select distinct on (scored.user_id, scored.daily_challenge_key)
      scored.*
    from scored
    order by scored.user_id, scored.daily_challenge_key,
      scored.raw_points desc, scored.result_stars desc,
      scored.created_at asc, scored.id asc
  ),
  attempts as (
    select daily_attempts.user_id, daily_attempts.challenge_key,
      count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts daily_attempts
    join closed_arenas
      on closed_arenas.challenge_date = daily_attempts.challenge_date
      and closed_arenas.challenge_key = daily_attempts.challenge_key
    group by daily_attempts.user_id, daily_attempts.challenge_key
  ),
  ranked as (
    select daily_best.*,
      coalesce(attempts.attempts_used, 0)::bigint as attempts_used,
      row_number() over (
        partition by daily_best.daily_challenge_key
        order by floor(daily_best.raw_points) desc,
          daily_best.result_stars desc,
          coalesce(attempts.attempts_used, 0) asc,
          daily_best.display_name asc,
          daily_best.user_id asc
      ) as daily_rank
    from daily_best
    left join attempts
      on attempts.user_id = daily_best.user_id
      and attempts.challenge_key = daily_best.daily_challenge_key
  )
  insert into public.multiplayer_medal_awards (
    user_id, medal_key, season_key, final_rank, awarded_at
  )
  select ranked.user_id,
    'arena_champion_s' || ranked.season_number::text || '_a' || ranked.arena_number::text,
    'arena-season-' || ranked.season_number::text,
    1,
    (ranked.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo'
  from ranked
  where ranked.daily_rank = 1
  on conflict do nothing;

  get diagnostics awarded_count = row_count;
  return awarded_count;
end;
$$;

revoke execute on function public.award_multiplayer_daily_arena_champions(date)
  from public, anon, authenticated;
grant execute on function public.award_multiplayer_daily_arena_champions(date)
  to service_role;

-- Grant every already-closed Arena when this migration rolls out.
select public.award_multiplayer_daily_arena_champions();

-- Sao Paulo no longer observes daylight saving time, so 03:00 UTC is the local midnight. The
-- named job is idempotently updated if the migration is replayed.
select cron.schedule(
  'award-multiplayer-daily-arena-champions',
  '0 3 * * *',
  $cron$select public.award_multiplayer_daily_arena_champions();$cron$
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
