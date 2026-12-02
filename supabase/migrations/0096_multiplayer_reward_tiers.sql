-- Expand permanent rewards without changing multiplayer scoring.
-- Season placement keys are normalized at write time and Arena podiums are backfilled.

create or replace function public.multiplayer_passport_reward_medal_key(
  p_season_number integer,
  p_final_rank integer
)
returns text
language sql
immutable
strict
set search_path = public
as $$
  select 'passport_s' || $1::text || '_' || case
    when $2 = 1 then 'champion'
    when $2 = 2 then 'runner_up'
    when $2 = 3 then 'third_place'
    when $2 = 4 then 'fourth_place'
    when $2 = 5 then 'fifth_place'
    when $2 <= 10 then 'top_10'
    when $2 <= 25 then 'top_25'
    when $2 <= 50 then 'top_50'
    when $2 <= 100 then 'top_100'
    else 'participant'
  end;
$$;

revoke all on function public.multiplayer_passport_reward_medal_key(integer, integer)
  from public, anon, authenticated;

create or replace function public.normalize_multiplayer_passport_reward_key()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  season_number integer;
begin
  if new.season_key ~ '^passport-season-[1-9][0-9]*$'
    and new.final_rank is not null then
    season_number := substring(new.season_key from '([1-9][0-9]*)$')::integer;
    new.medal_key := public.multiplayer_passport_reward_medal_key(
      season_number,
      new.final_rank
    );
  end if;
  return new;
end;
$$;

revoke all on function public.normalize_multiplayer_passport_reward_key()
  from public, anon, authenticated;

drop trigger if exists normalize_multiplayer_passport_reward_key
  on public.multiplayer_medal_awards;
create trigger normalize_multiplayer_passport_reward_key
  before insert or update of medal_key, season_key, final_rank
  on public.multiplayer_medal_awards
  for each row execute function public.normalize_multiplayer_passport_reward_key();

update public.multiplayer_medal_awards awards
set medal_key = public.multiplayer_passport_reward_medal_key(
  substring(awards.season_key from '([1-9][0-9]*)$')::integer,
  awards.final_rank
)
where awards.season_key ~ '^passport-season-[1-9][0-9]*$'
  and awards.final_rank is not null;

create or replace function public.multiplayer_arena_placement_medal_key(
  p_season_number integer,
  p_arena_number integer,
  p_final_rank integer
)
returns text
language sql
immutable
strict
set search_path = public
as $$
  select 'arena_' || case $3
    when 1 then 'champion'
    when 2 then 'runner_up'
    when 3 then 'third_place'
  end || '_s' || $1::text || '_a' || $2::text;
$$;

revoke all on function public.multiplayer_arena_placement_medal_key(
  integer, integer, integer
) from public, anon, authenticated;

drop index if exists public.multiplayer_daily_arena_one_champion_idx;
create unique index if not exists multiplayer_daily_arena_one_placement_idx
  on public.multiplayer_medal_awards (medal_key, season_key)
  where medal_key ~ '^arena_(champion|runner_up|third_place)_s[1-9][0-9]*_a[1-9][0-9]*$';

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

  perform pg_advisory_xact_lock(
    hashtextextended('award_multiplayer_daily_arena_champions', 0)
  );

  with closed_arenas as (
    select arena_day::date as challenge_date,
      public.multiplayer_arena_season_number(arena_day::date) as season_number,
      (arena_day::date - launch_date) + 1 as arena_number,
      'multi-daily:' || arena_day::date::text as challenge_key
    from generate_series(launch_date, cutoff_date, interval '1 day') arena_day
  ), unawarded_arenas as (
    select closed_arenas.*
    from closed_arenas
    where exists (
      select 1
      from generate_series(1, 3) placement(final_rank)
      where not exists (
        select 1
        from public.multiplayer_medal_awards awards
        where awards.medal_key = public.multiplayer_arena_placement_medal_key(
            closed_arenas.season_number,
            closed_arenas.arena_number,
            placement.final_rank
          )
          and awards.season_key = 'arena-season-' || closed_arenas.season_number::text
      )
    )
      and not public.multiplayer_has_unsettled_rooms(
        closed_arenas.challenge_date::timestamp at time zone 'America/Sao_Paulo',
        (closed_arenas.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo',
        closed_arenas.challenge_key
      )
  ), room_ranked_results as (
    select results.*,
      unawarded_arenas.season_number,
      unawarded_arenas.arena_number,
      unawarded_arenas.challenge_date,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank
    from public.multiplayer_results results
    join unawarded_arenas
      on unawarded_arenas.challenge_key = results.daily_challenge_key
    where coalesce(results.season_started_at, results.created_at) >= (
        unawarded_arenas.challenge_date::timestamp at time zone 'America/Sao_Paulo'
      )
      and coalesce(results.season_started_at, results.created_at) < (
        (unawarded_arenas.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo'
      )
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
      and results.daily_attempt between 1 and 3
  ), reserved_results as (
    select room_ranked_results.*
    from room_ranked_results
    join public.multiplayer_daily_attempts reserved_attempt
      on reserved_attempt.user_id = room_ranked_results.user_id
      and reserved_attempt.room_id = room_ranked_results.room_id
      and reserved_attempt.challenge_key = room_ranked_results.daily_challenge_key
      and reserved_attempt.attempt_number = room_ranked_results.daily_attempt
  ), scored as (
    select reserved_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points,
      1
        + case when human_rank <= ceil(human_count::numeric / 2::numeric) then 1 else 0 end
        + case when human_rank = 1 then 1 else 0 end as result_stars
    from reserved_results
  ), daily_best as (
    select distinct on (scored.user_id, scored.daily_challenge_key)
      scored.*
    from scored
    order by scored.user_id, scored.daily_challenge_key,
      scored.raw_points desc, scored.result_stars desc,
      scored.created_at asc, scored.id asc
  ), attempts as (
    select daily_attempts.user_id, daily_attempts.challenge_key,
      count(*)::bigint as attempts_used
    from public.multiplayer_daily_attempts daily_attempts
    join unawarded_arenas
      on unawarded_arenas.challenge_date = daily_attempts.challenge_date
      and unawarded_arenas.challenge_key = daily_attempts.challenge_key
    group by daily_attempts.user_id, daily_attempts.challenge_key
  ), ranked as (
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
    public.multiplayer_arena_placement_medal_key(
      ranked.season_number,
      ranked.arena_number,
      ranked.daily_rank::integer
    ),
    'arena-season-' || ranked.season_number::text,
    ranked.daily_rank::integer,
    (ranked.challenge_date + 1)::timestamp at time zone 'America/Sao_Paulo'
  from ranked
  where ranked.daily_rank <= 3
  on conflict do nothing;

  get diagnostics awarded_count = row_count;
  return awarded_count;
end;
$$;

revoke execute on function public.award_multiplayer_daily_arena_champions(date)
  from public, anon, authenticated;
grant execute on function public.award_multiplayer_daily_arena_champions(date)
  to service_role;

-- Backfill second and third place for every settled Arena. Existing champions remain unchanged.
select public.award_multiplayer_daily_arena_champions();
