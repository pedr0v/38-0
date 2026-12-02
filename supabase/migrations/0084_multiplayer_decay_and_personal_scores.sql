-- Multiplayer season follow-up: every campaign counts with a 75% geometric decay.
-- Combined Encyclopedia + Stars rooms are assigned to exactly one category, whichever produces
-- the largest Passport contribution. Personal summaries rank the whole room before selecting the
-- signed-in player's row, so they never turn every campaign into a human victory.

create or replace function public.multiplayer_result_category(
  p_stars boolean,
  p_encyclopedia boolean
)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_stars is true and p_encyclopedia is true then 'combined'
    when p_stars is true then 'stars'
    when p_encyclopedia is true then 'encyclopedia'
    else 'normal'
  end;
$$;

revoke all on function public.multiplayer_result_category(boolean, boolean) from public, anon, authenticated;

-- Scores arrive in descending order. Normal campaigns have one fixed lane. The other campaigns
-- use a compact dynamic programme: for each possible Encyclopedia count, keep only the best total
-- seen so far; Stars count is implied by the number of processed campaigns. This finds the exact
-- best allocation in polynomial time without branching into every possible combined-room history.
create or replace function public.multiplayer_decay_portfolio(
  p_scores numeric[],
  p_stars boolean[],
  p_encyclopedia boolean[]
)
returns table (
  contribution_points numeric,
  normal_completed boolean,
  encyclopedia_completed boolean,
  stars_completed boolean
)
language plpgsql
immutable
set search_path = public
as $$
declare
  score_count integer := coalesce(array_length(p_scores, 1), 0);
  item_index integer;
  encyclopedia_count integer;
  stars_count integer;
  mode_count integer := 0;
  normal_count integer := 0;
  normal_total numeric := 0::numeric;
  score numeric;
  is_stars boolean;
  is_encyclopedia boolean;
  current_total numeric;
  candidate numeric;
  best_totals numeric[] := array[0::numeric];
  next_totals numeric[];
  best_mode_total numeric := null;
  best_encyclopedia_count integer := 0;
  best_coverage integer := -1;
  coverage integer;
begin
  if score_count <> coalesce(array_length(p_stars, 1), 0)
    or score_count <> coalesce(array_length(p_encyclopedia, 1), 0) then
    raise exception 'multiplayer-decay-array-mismatch';
  end if;

  if score_count > 0 then
    for item_index in 1..score_count loop
      score := greatest(coalesce(p_scores[item_index], 0::numeric), 0::numeric);
      is_stars := coalesce(p_stars[item_index], false);
      is_encyclopedia := coalesce(p_encyclopedia[item_index], false);

      if not is_stars and not is_encyclopedia then
        normal_total := normal_total
          + score * power(0.75::numeric, normal_count::numeric);
        normal_count := normal_count + 1;
        continue;
      end if;

      next_totals := array_fill(null::numeric, array[mode_count + 2]);
      for encyclopedia_count in 0..mode_count loop
        current_total := best_totals[encyclopedia_count + 1];
        if current_total is null then continue; end if;
        stars_count := mode_count - encyclopedia_count;

        if is_encyclopedia then
          candidate := current_total
            + score * power(0.75::numeric, encyclopedia_count::numeric);
          if next_totals[encyclopedia_count + 2] is null
            or candidate > next_totals[encyclopedia_count + 2] then
            next_totals[encyclopedia_count + 2] := candidate;
          end if;
        end if;

        if is_stars then
          candidate := current_total
            + score * power(0.75::numeric, stars_count::numeric);
          if next_totals[encyclopedia_count + 1] is null
            or candidate > next_totals[encyclopedia_count + 1] then
            next_totals[encyclopedia_count + 1] := candidate;
          end if;
        end if;
      end loop;
      best_totals := next_totals;
      mode_count := mode_count + 1;
    end loop;
  end if;

  for encyclopedia_count in 0..mode_count loop
    current_total := best_totals[encyclopedia_count + 1];
    if current_total is null then continue; end if;
    stars_count := mode_count - encyclopedia_count;
    coverage := (encyclopedia_count > 0)::integer + (stars_count > 0)::integer;
    if best_mode_total is null
      or current_total > best_mode_total
      or (current_total = best_mode_total and coverage > best_coverage) then
      best_mode_total := current_total;
      best_encyclopedia_count := encyclopedia_count;
      best_coverage := coverage;
    end if;
  end loop;

  contribution_points := normal_total + coalesce(best_mode_total, 0::numeric);
  normal_completed := normal_count > 0;
  encyclopedia_completed := best_encyclopedia_count > 0;
  stars_completed := mode_count - best_encyclopedia_count > 0;
  return next;
end;
$$;

revoke all on function public.multiplayer_decay_portfolio(numeric[], boolean[], boolean[])
  from public, anon, authenticated;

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
  season_ends_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      greatest(1, least(coalesce($1, 20), 100))::bigint as limit_value,
      $2::uuid as caller_id,
      greatest(0, least(coalesce($3, 0), 980))::bigint as offset_value,
      season_window.season_start,
      season_window.season_end,
      season_window.season_key
    from public.multiplayer_current_season_window() season_window
  ),
  ranked_results as (
    select results.*,
      rank() over (
        partition by results.room_id
        order by results.final_rank
      )::integer as human_rank,
      results.competition as family
    from public.multiplayer_results results cross join params
    where results.created_at >= params.season_start
      and results.created_at < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ),
  scored as (
    select ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points
    from ranked_results
  ),
  grouped_families as (
    select scored.user_id, scored.family,
      array_agg(scored.raw_points order by scored.raw_points desc, scored.created_at asc, scored.id asc) as scores,
      array_agg(scored.stars order by scored.raw_points desc, scored.created_at asc, scored.id asc) as stars_flags,
      array_agg(scored.encyclopedia order by scored.raw_points desc, scored.created_at asc, scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where scored.final_rank = 1)::bigint as titles
    from scored
    group by scored.user_id, scored.family
  ),
  family_totals as (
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
  ),
  portfolio as (
    select family_totals.user_id,
      count(*)::bigint as families_played,
      count(*) filter (where mastered) = 10 as passport_complete,
      floor(
        sum(family_points)::numeric
        * case when count(*) filter (where mastered) = 10 then 1.10::numeric else 1::numeric end
      )::bigint as total_points,
      sum(family_totals.rooms_played)::bigint as rooms_played,
      sum(family_totals.titles)::bigint as titles
    from family_totals
    group by family_totals.user_id
  ),
  latest_profile as (
    select distinct on (scored.user_id)
      scored.user_id, scored.display_name, scored.is_member
    from scored
    order by scored.user_id, scored.created_at desc, scored.id desc
  ),
  ranked as (
    select row_number() over (
      order by portfolio.total_points desc,
        portfolio.passport_complete desc,
        portfolio.families_played desc,
        portfolio.titles desc,
        portfolio.rooms_played asc,
        latest_profile.display_name asc,
        portfolio.user_id asc
    ) as rank,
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
    cross join params
  ),
  page_rows as (
    select ranked.* from ranked
    order by ranked.rank
    limit (select limit_value from params)
    offset (select offset_value from params)
  ),
  caller_row as (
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

revoke execute on function public.multiplayer_season_ranking(integer, uuid, integer) from public;
grant execute on function public.multiplayer_season_ranking(integer, uuid, integer) to anon, authenticated;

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
      season_window.season_key
    from public.multiplayer_current_season_window() season_window
  ),
  families(family) as (
    values
      ('worldcup'), ('worldcup2026'),
      ('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil'),
      ('english'), ('champions'), ('libertadores'), ('euro')
  ),
  room_ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
      results.competition as family
    from public.multiplayer_results results cross join params
    where results.created_at >= params.season_start
      and results.created_at < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
  ),
  own_scored as (
    select room_ranked_results.*,
      public.multiplayer_v4_result_score(
        human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
        camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
      ) as raw_points
    from room_ranked_results cross join params
    where params.user_id is not null
      and room_ranked_results.user_id = params.user_id
  ),
  grouped_families as (
    select own_scored.family,
      array_agg(own_scored.raw_points order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as scores,
      array_agg(own_scored.stars order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as stars_flags,
      array_agg(own_scored.encyclopedia order by own_scored.raw_points desc, own_scored.created_at asc, own_scored.id asc) as encyclopedia_flags,
      count(*)::bigint as rooms_played,
      count(*) filter (where own_scored.final_rank = 1)::bigint as titles
    from own_scored
    group by own_scored.family
  ),
  totals as (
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
    cross join lateral public.multiplayer_decay_portfolio(
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags
    ) decay
  )
  select families.family,
    coalesce(totals.best_points, 0)::bigint as best_points,
    coalesce(totals.second_points, 0)::bigint as second_points,
    coalesce(totals.third_points, 0)::bigint as third_points,
    coalesce(totals.contribution_points, 0)::bigint as contribution_points,
    coalesce(totals.rooms_played, 0)::bigint as rooms_played,
    coalesce(totals.titles, 0)::bigint as titles,
    coalesce(totals.normal_completed, false) as normal_completed,
    coalesce(totals.encyclopedia_completed, false) as encyclopedia_completed,
    coalesce(totals.stars_completed, false) as stars_completed,
    coalesce(totals.rooms_played, 0) >= 1 as completed,
    coalesce(totals.normal_completed, false)
      and coalesce(totals.encyclopedia_completed, false)
      and coalesce(totals.stars_completed, false) as mastered,
    params.season_key,
    params.season_end as season_ends_at
  from families cross join params
  left join totals using (family)
  where params.user_id is not null
  order by case families.family
    when 'worldcup' then 1
    when 'worldcup2026' then 2
    when 'brasileirao' then 3
    when 'brasileirao2026' then 4
    when 'brasileirao_knockout' then 5
    when 'copadobrasil' then 6
    when 'english' then 7
    when 'champions' then 8
    when 'libertadores' then 9
    else 10 end;
$$;

revoke execute on function public.multiplayer_passport_status() from public;
grant execute on function public.multiplayer_passport_status() to authenticated;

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
      and results.daily_attempt between 1 and 3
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

revoke execute on function public.multiplayer_daily_status(text) from public;
grant execute on function public.multiplayer_daily_status(text) to authenticated;
