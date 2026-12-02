-- Copa Sudamericana rooms in multiplayer: competition 'sudamericana', 32 seats, league and mode
-- 'sudamericana' (src/multiplayer.ts; only a Patrono creates one, which multiplayer-room checks).
--
-- Each object below is its latest definition with only the competition lists changed:
-- 1. Constraints: the competition lists of multiplayer_rooms and multiplayer_results (0139) and the
--    competition/capacity/league/mode tuple of multiplayer_rooms_check (0162).
-- 2. multiplayer_passport_status (0164): Sudamericana is page 13, the Weekend League moves to 14.
-- 3. multiplayer_season_portfolio_rows_for_users (0164): like the Weekend League, the Sudamericana
--    page does not count toward the x1.10 Passport bonus, which still needs the 12 regular pages.
--    Counting it would take the bonus away from a player with 13 mastered pages (the rule is
--    `= required_families`) and make a Patrono-only room required for it.
-- 4. multiplayer_competition_ranking (0143): accepts 'sudamericana' (capacity 32 in the pre-v3 CASE).
-- 5. trophy_room_mp_career_key (0176): 'sudamericana|sudamericana'.
-- 6. create_share_link (0125): the share link of a solo campaign accepts the stage 'playoff'.
-- multiplayer_overall_ranking and multiplayer_overall_ranking_rows (0143) are left alone: their
-- capacity CASE only scores results from before 2026-07-31 23:00 UTC, and the `else 48` never sees
-- a Sudamericana result.

begin;

-- Previous definitions: 0139 (competition lists), 0162 (multiplayer_rooms_check).
alter table public.multiplayer_rooms drop constraint if exists multiplayer_rooms_competition_check_v3;
alter table public.multiplayer_rooms
  add constraint multiplayer_rooms_competition_check_v3 check (
    competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana', 'weekend')
  ) not valid;
alter table public.multiplayer_rooms validate constraint multiplayer_rooms_competition_check_v3;
alter table public.multiplayer_rooms drop constraint multiplayer_rooms_competition_check;
alter table public.multiplayer_rooms rename constraint multiplayer_rooms_competition_check_v3 to multiplayer_rooms_competition_check;

alter table public.multiplayer_results drop constraint if exists multiplayer_results_competition_check_v3;
alter table public.multiplayer_results
  add constraint multiplayer_results_competition_check_v3 check (
    competition in ('worldcup', 'worldcup2026', 'brasileirao', 'brasileirao_knockout', 'copadobrasil', 'brasileirao2026', 'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup', 'sudamericana', 'weekend')
  ) not valid;
alter table public.multiplayer_results validate constraint multiplayer_results_competition_check_v3;
alter table public.multiplayer_results drop constraint multiplayer_results_competition_check;
alter table public.multiplayer_results rename constraint multiplayer_results_competition_check_v3 to multiplayer_results_competition_check;

alter table public.multiplayer_rooms drop constraint if exists multiplayer_rooms_check_v4;
alter table public.multiplayer_rooms
  add constraint multiplayer_rooms_check_v4 check (
    (competition = 'weekend' and capacity in (16, 32) and league = 'brasileirao' and mode = 'copadobrasil') or
    (competition = 'worldcup' and capacity = 48 and league = 'selecoes' and mode = 'worldcup') or
    (competition = 'worldcup2026' and capacity = 48 and league = 'wc2026' and mode = 'worldcup') or
    (competition = 'brasileirao' and capacity = 20 and league = 'brasileirao' and mode = 'roundRobin') or
    (competition = 'brasileirao_knockout' and capacity = 26 and league = 'brasileirao' and mode = 'knockout2002') or
    (competition = 'copadobrasil' and capacity = 64 and league = 'brasileirao' and mode = 'copadobrasil') or
    (competition = 'brasileirao2026' and capacity = 20 and league = 'brasileirao2026' and mode = 'roundRobin') or
    (competition = 'english' and capacity = 20 and league = 'english' and mode = 'roundRobin') or
    (competition = 'champions' and capacity = 36 and league = 'champions' and mode = 'champions') or
    (competition = 'libertadores' and capacity = 32 and league = 'libertadores' and mode = 'libertadores') or
    (competition = 'euro' and capacity = 24 and league = 'euro' and mode = 'euro') or
    (competition = 'copaamerica' and capacity = 16 and league = 'copaamerica' and mode = 'copaamerica') or
    (competition = 'clubworldcup' and capacity = 32 and league = 'clubworldcup' and mode = 'clubworldcup') or
    (competition = 'sudamericana' and capacity = 32 and league = 'sudamericana' and mode = 'sudamericana')
  ) not valid;
alter table public.multiplayer_rooms validate constraint multiplayer_rooms_check_v4;
alter table public.multiplayer_rooms drop constraint multiplayer_rooms_check;
alter table public.multiplayer_rooms rename constraint multiplayer_rooms_check_v4 to multiplayer_rooms_check;

-- Previous definition: 0164.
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
      ('english'), ('champions'), ('libertadores'), ('euro'), ('copaamerica'), ('clubworldcup'), ('sudamericana'), ('weekend')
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
    when 'sudamericana' then 13
    when 'weekend' then 14
    end;
$$;
revoke execute on function public.multiplayer_passport_status() from public, anon;
grant execute on function public.multiplayer_passport_status() to authenticated;

-- Previous definition: 0164.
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
      count(*) filter (where mastered and family not in ('weekend', 'sudamericana')) = params.required_families as passport_complete,
      floor(
        sum(family_points)::numeric
        * case
            when count(*) filter (where mastered and family not in ('weekend', 'sudamericana')) = params.required_families then 1.10::numeric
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

-- Previous definition: 0143.
create or replace function public.multiplayer_competition_ranking(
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
          'copaamerica', 'clubworldcup', 'sudamericana', 'weekend'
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
$$;
revoke all on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_competition_ranking(text, text, integer, uuid, integer) to anon, authenticated;

-- Previous definition: 0176.
create or replace function public.trophy_room_mp_career_key(p_competition text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case p_competition
    when 'worldcup' then 'selecoes|worldcup'
    when 'worldcup2026' then 'wc2026|worldcup'
    when 'brasileirao' then 'brasileirao|roundRobin'
    when 'brasileirao_knockout' then 'brasileirao|knockout2002'
    when 'copadobrasil' then 'brasileirao|copadobrasil'
    when 'brasileirao2026' then 'brasileirao2026|roundRobin'
    when 'english' then 'english|roundRobin'
    when 'champions' then 'champions|champions'
    when 'libertadores' then 'libertadores|libertadores'
    when 'euro' then 'euro|euro'
    when 'copaamerica' then 'copaamerica|copaamerica'
    when 'clubworldcup' then 'clubworldcup|clubworldcup'
    when 'sudamericana' then 'sudamericana|sudamericana'
    when 'weekend' then 'brasileirao|copadobrasil'
  end
$$;

revoke all on function public.trophy_room_mp_career_key(text) from public, anon, authenticated;
grant execute on function public.trophy_room_mp_career_key(text) to service_role;

-- Previous definition: 0125. Only the stage list changes: 'playoff' is the Copa Sudamericana play-off
-- (src/shareMeta.ts CHALLENGE_LINK_STAGES), so a solo campaign that ends there can be shared.
create or replace function public.create_share_link(
  p_kind text,
  p_payload jsonb,
  p_client_request_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alphabet constant text := '0123456789bcdfghjkmnpqrstvwxyz';
  v_user_id uuid := auth.uid();
  v_request_id text := lower(btrim(coalesce(p_client_request_id, '')));
  v_device_key text;
  v_existing public.share_links%rowtype;
  v_recent integer;
  v_author_key text;
  v_random bytea;
  v_byte integer;
  v_id text;
  v_attempt integer := 0;
begin
  if p_kind is distinct from 'challenge' then
    raise exception 'share-link-invalid-kind' using errcode = '22023';
  end if;
  if v_request_id !~ '^[0-9bcdfghjkmnpqrstvwxyz]{12}-[0-9bcdfghjkmnpqrstvwxyz]{12}$' then
    raise exception 'share-link-invalid-request' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'share-link-invalid-payload' using errcode = '22023';
  end if;
  -- The payload is an object here, so jsonb_object_keys() cannot fail.
  if not coalesce(
    octet_length(p_payload::text) <= 4096
    and not exists (
      select 1
      from jsonb_object_keys(p_payload) as payload_key(key_name)
      where payload_key.key_name not in ('token', 'outcome', 'stage', 'trophies')
    )
    and jsonb_typeof(p_payload->'token') = 'string'
    and char_length(p_payload->>'token') between 1 and 2048
    and (p_payload->>'token') ~ '^[A-Za-z0-9_-]+$'
    and jsonb_typeof(p_payload->'outcome') = 'string'
    and (p_payload->>'outcome') in ('perfect', 'champion', 'runner_up', 'out', 'finished')
    and (
      not (p_payload ? 'stage')
      or (
        jsonb_typeof(p_payload->'stage') = 'string'
        and (p_payload->>'stage') in (
          'group', 'league',
          'phase1', 'phase2', 'phase3', 'phase4', 'phase5',
          'faround1', 'faround2', 'faround3', 'faround4', 'faround5',
          'wcround32', 'championsplayoff', 'playoff', 'round16', 'quarterfinals', 'semifinals'
        )
      )
    )
    and (
      not (p_payload ? 'trophies')
      or (
        jsonb_typeof(p_payload->'trophies') = 'number'
        and (p_payload->>'trophies') ~ '^([0-9]|10)$'
      )
    ),
    false
  ) then
    raise exception 'share-link-invalid-payload' using errcode = '22023';
  end if;

  -- One lock per author bucket makes the limit exact and serializes twin retries.
  v_device_key := left(v_request_id, 12);
  if v_user_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('share_links:user:' || v_user_id::text, 0));
  else
    perform pg_advisory_xact_lock(hashtextextended('share_links:device:' || v_device_key, 0));
  end if;

  select * into v_existing
  from public.share_links link
  where link.client_request_id = v_request_id;
  if found then
    if v_existing.kind = p_kind and v_existing.payload = p_payload then
      return jsonb_build_object('id', v_existing.id, 'created', false);
    end if;
    raise exception 'share-link-request-conflict' using errcode = '22023';
  end if;

  if v_user_id is not null then
    select count(*) into v_recent
    from public.share_links link
    where link.author_user_id = v_user_id
      and link.created_at > now() - interval '24 hours';
    if v_recent >= 30 then
      raise exception 'rate-limit' using errcode = 'P0001';
    end if;
  else
    select count(*) into v_recent
    from public.share_links link
    where link.author_user_id is null
      and left(link.client_request_id, 12) = v_device_key
      and link.created_at > now() - interval '24 hours';
    if v_recent >= 10 then
      raise exception 'rate-limit' using errcode = 'P0001';
    end if;
  end if;

  v_author_key := left(
    encode(
      extensions.digest(
        convert_to(
          '38-0:share-author:' || coalesce(v_user_id::text, 'device:' || v_device_key),
          'UTF8'
        ),
        'sha256'
      ),
      'hex'
    ),
    16
  );

  loop
    v_attempt := v_attempt + 1;
    -- Rejection sampling: a byte of 240 or more would favour the first symbols, so skip it.
    v_random := extensions.gen_random_bytes(32);
    v_id := '';
    for v_index in 0 .. 31 loop
      v_byte := get_byte(v_random, v_index);
      if v_byte < 240 then
        v_id := v_id || substr(v_alphabet, (v_byte % 30) + 1, 1);
        exit when char_length(v_id) = 7;
      end if;
    end loop;

    if char_length(v_id) = 7 then
      begin
        insert into public.share_links (
          id, kind, payload, author_user_id, author_key, client_request_id
        ) values (
          v_id, p_kind, p_payload, v_user_id, v_author_key, v_request_id
        );
        return jsonb_build_object('id', v_id, 'created', true);
      exception when unique_violation then
        -- An id collision draws a new id. Five collisions in a row mean a real fault.
        if v_attempt >= 5 then
          raise;
        end if;
      end;
    elsif v_attempt >= 5 then
      raise exception 'share-link-id-unavailable' using errcode = 'P0001';
    end if;
  end loop;
end;
$$;

revoke all on function public.create_share_link(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_share_link(text, jsonb, text) to anon, authenticated;

commit;
