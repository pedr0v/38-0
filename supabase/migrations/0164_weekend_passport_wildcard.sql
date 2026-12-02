-- Weekend League Passport: from Season 5, each weekend result fills any of the three lanes.
--
-- Since edition 23/10, every weekend room uses the live draft. The live draft forces Stars on and
-- Encyclopedia off. So the weekend page could not get the Normal and Encyclopedia stamps, and
-- every weekend result fell in one decay lane.
--
-- 1. multiplayer_family_portfolio wraps multiplayer_decay_portfolio. For the weekend family in a
--    season window that starts on 2026-10-19 03:00 UTC (Season 5) or later, it ignores the style
--    of each result. Three weekend rooms give the three stamps.
-- 2. Every other family, and every season window before Season 5, keeps the decay result. Closed
--    seasons stay frozen in multiplayer_season_ranking_snapshots, but some views recompute old
--    windows live. The window gate keeps those views on the old rules.
-- 3. multiplayer_passport_status (body from 0143) and multiplayer_season_portfolio_rows_for_users
--    (body from 0151) call the new function. Nothing else in the two bodies changes.
--
-- No player loses points or stamps. Old front ends stay safe, because they count the stamps.
-- Rollback: apply the two function bodies from 0143 and 0151 again.

begin;

create or replace function public.multiplayer_family_portfolio(
  p_family text,
  p_scores numeric[],
  p_stars boolean[],
  p_encyclopedia boolean[],
  p_season_start timestamptz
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
  stamp_target integer;
  stamp_count integer;
  wildcard_total numeric;
begin
  -- The decay function keeps the array-mismatch guard and gives the current flags.
  select decay.contribution_points, decay.normal_completed,
      decay.encyclopedia_completed, decay.stars_completed
    into contribution_points, normal_completed, encyclopedia_completed, stars_completed
  from public.multiplayer_decay_portfolio(p_scores, p_stars, p_encyclopedia) decay;

  if p_family is distinct from 'weekend'
    or p_season_start is null
    or p_season_start < '2026-10-19T03:00:00Z'::timestamptz then
    return next;
    return;
  end if;

  -- Sort the scores (negative and null give 0). Place i (from 1) pays 0.75^floor((i-1)/3).
  -- Proof that the result never falls below the decay result: a 3-lane split has at most 3 places
  -- at each power of 0.75, and this order puts the largest weights on the largest scores
  -- (rearrangement inequality). greatest() also absorbs numeric rounding.
  select coalesce(sum(
      ranked.score * power(0.75::numeric, ((ranked.place - 1) / 3)::numeric)
    ), 0::numeric)
    into wildcard_total
  from (
    select clamped.score,
      row_number() over (order by clamped.score desc) as place
    from (
      select greatest(coalesce(item.value, 0::numeric), 0::numeric) as score
      from unnest(p_scores) as item(value)
    ) clamped
  ) ranked;
  contribution_points := greatest(contribution_points, wildcard_total);

  -- Keep every current stamp. Add the missing stamps in the order Normal, Encyclopedia, Stars
  -- until the page has one stamp for each room, with a maximum of three.
  stamp_target := least(score_count, 3);
  stamp_count := normal_completed::integer + encyclopedia_completed::integer
    + stars_completed::integer;
  if stamp_count < stamp_target and not normal_completed then
    normal_completed := true;
    stamp_count := stamp_count + 1;
  end if;
  if stamp_count < stamp_target and not encyclopedia_completed then
    encyclopedia_completed := true;
    stamp_count := stamp_count + 1;
  end if;
  if stamp_count < stamp_target and not stars_completed then
    stars_completed := true;
  end if;
  return next;
end;
$$;

revoke all on function public.multiplayer_family_portfolio(text, numeric[], boolean[], boolean[], timestamptz)
  from public, anon, authenticated;

-- Body from 0143. Only the portfolio call changes.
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
  ), families(family) as (
    values
      ('worldcup'), ('worldcup2026'),
      ('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil'),
      ('english'), ('champions'), ('libertadores'), ('euro'), ('copaamerica'), ('clubworldcup'), ('weekend')
  ), room_ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
      results.competition as family
    from public.multiplayer_results results cross join params
    where coalesce(results.season_started_at, results.created_at) >= params.season_start
      and coalesce(results.season_started_at, results.created_at) < params.season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 4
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
    when 'euro' then 10
    when 'copaamerica' then 11
    when 'clubworldcup' then 12
    when 'weekend' then 13
    end;
$$;
revoke execute on function public.multiplayer_passport_status() from public, anon;
grant execute on function public.multiplayer_passport_status() to authenticated;

-- Body from 0151. Only the portfolio call changes.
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
    cross join params
    cross join lateral public.multiplayer_family_portfolio(
      grouped_families.family,
      grouped_families.scores,
      grouped_families.stars_flags,
      grouped_families.encyclopedia_flags,
      params.season_start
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

commit;
