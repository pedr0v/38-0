-- Arena allows three daily attempts for free players and five for members.

alter table public.multiplayer_results
  drop constraint if exists multiplayer_results_daily_attempt_check;
alter table public.multiplayer_results
  add constraint multiplayer_results_daily_attempt_check check (
    (daily_challenge_key is null and daily_attempt is null)
    or (
      daily_challenge_key ~ '^multi-daily:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and daily_attempt between 1 and 5
    )
  ) not valid;
alter table public.multiplayer_results
  validate constraint multiplayer_results_daily_attempt_check;

alter table public.multiplayer_daily_attempts
  drop constraint if exists multiplayer_daily_attempts_attempt_number_check;
alter table public.multiplayer_daily_attempts
  add constraint multiplayer_daily_attempts_attempt_number_check
  check (attempt_number between 1 and 5) not valid;
alter table public.multiplayer_daily_attempts
  validate constraint multiplayer_daily_attempts_attempt_number_check;



-- Preserve the existing function permissions.
create or replace function public.multiplayer_daily_status(challenge_key text)
returns table (
  attempts_used bigint,
  best_points bigint,
  best_stars integer,
  rank bigint
)
language sql
security definer
set search_path = public
as $$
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
      public.multiplayer_v4_result_score(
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
    select ranking.rank
    from public.multiplayer_daily_ranking($1, 1, (select user_id from me), 980) ranking
    join me on ranking.user_id = me.user_id
  )
  select attempt_summary.attempts_used,
    floor(coalesce(own_best.raw_points, 0))::bigint as best_points,
    coalesce(own_best.result_stars, 0)::integer as best_stars,
    own_season_row.rank
  from attempt_summary
  left join own_best on true
  left join own_season_row on true
  where (select user_id from me) is not null;
$$;

-- Preserve the existing function permissions.
create or replace function public.reserve_multiplayer_daily_attempt(
  p_challenge_key text,
  p_challenge_date date,
  p_room_id uuid,
  p_user_id uuid,
  p_attempt_limit integer
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  existing_attempt integer;
  next_attempt integer;
  attempt_limit integer := case when p_attempt_limit = 5 then 5 else 3 end;
begin
  if p_challenge_key <> 'multi-daily:' || p_challenge_date::text then
    raise exception 'invalid-multiplayer-daily-key';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_challenge_key || ':' || p_user_id::text, 0));

  select attempt_number into existing_attempt
  from public.multiplayer_daily_attempts
  where challenge_key = p_challenge_key
    and user_id = p_user_id
    and room_id = p_room_id;
  if existing_attempt is not null then return existing_attempt; end if;

  select coalesce(max(attempt_number), 0) + 1 into next_attempt
  from public.multiplayer_daily_attempts
  where challenge_key = p_challenge_key and user_id = p_user_id;

  if next_attempt > attempt_limit then return null; end if;

  insert into public.multiplayer_daily_attempts (
    challenge_key, challenge_date, user_id, room_id, attempt_number
  ) values (
    p_challenge_key, p_challenge_date, p_user_id, p_room_id, next_attempt
  );
  return next_attempt;
end;
$$;

-- Preserve the existing function permissions.
create or replace function public.award_multiplayer_daily_arena_champions(
  p_through_date date default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_launch_date constant date := date '2026-08-06';
  v_latest_closed_date date :=
    (now() at time zone 'America/Sao_Paulo')::date - 1;
  v_cutoff_date date;
  v_day date;
  v_season_number integer;
  v_arena_number integer;
  v_challenge_key text;
begin
  v_cutoff_date := least(
    coalesce(p_through_date, v_latest_closed_date),
    v_latest_closed_date
  );
  if v_cutoff_date < v_launch_date then
    return 0;
  end if;

  for v_day in
    select arena_day::date
    from generate_series(v_launch_date, v_cutoff_date, interval '1 day') arena_day
  loop
    v_season_number := public.multiplayer_arena_season_number(v_day);
    v_arena_number := (v_day - v_launch_date) + 1;
    v_challenge_key := 'multi-daily:' || v_day::text;
    if not exists (
      select 1
      from public.multiplayer_medal_awards award
      where award.medal_key = public.multiplayer_arena_placement_medal_key(
          v_season_number,
          v_arena_number,
          1
        )
        and award.season_key = 'arena-season-' || v_season_number::text
    ) and exists (
      select 1
      from public.multiplayer_results result
      join public.multiplayer_daily_attempts attempt
        on attempt.user_id = result.user_id
        and attempt.room_id = result.room_id
        and attempt.challenge_key = result.daily_challenge_key
        and attempt.attempt_number = result.daily_attempt
      where result.daily_challenge_key = v_challenge_key
        and coalesce(result.season_started_at, result.created_at) >=
          v_day::timestamp at time zone 'America/Sao_Paulo'
        and coalesce(result.season_started_at, result.created_at) <
          (v_day + 1)::timestamp at time zone 'America/Sao_Paulo'
        and result.server_verified is true
        and result.engine_version >= 2
        and result.human_count >= 4
        and result.daily_attempt between 1 and 5
    ) and not public.multiplayer_has_unsettled_rooms(
      v_day::timestamp at time zone 'America/Sao_Paulo',
      (v_day + 1)::timestamp at time zone 'America/Sao_Paulo',
      v_challenge_key
    ) then
      return public.award_multiplayer_daily_arena_champions_with_global_lock(
        p_through_date
      );
    end if;
  end loop;
  return 0;
end;
$$;

-- Preserve the existing function permissions.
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
      and results.daily_attempt between 1 and 5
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
