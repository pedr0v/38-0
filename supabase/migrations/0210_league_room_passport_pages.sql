-- The six league rooms get a Passport page each: Bundesliga, Serie A, Ligue 1, Liga MX, the
-- Argentine league and MLS. Until here a result of the first three counted on the Champions League
-- page (0204) and a result of the other three on the Copa Libertadores page (0208). From here every
-- room competition is its own page, as the Copa Sudamericana already was (0203), and the six new
-- pages stay out of the x1.10 Passport bonus like it.
--
-- Each object below is its latest definition with only the lists changed:
-- 1. multiplayer_passport_family (body of 0208): no competition counts on the page of another, so
--    the two `when ... then` branches are gone and the function returns the competition. It stays,
--    as the one place of the family map (multiplayer_passport_status and
--    multiplayer_season_portfolio_rows_for_users read it); the TypeScript mirror is
--    multiplayerPassportFamily in supabase/functions/_shared/multiplayerEuropeanLeagues.ts.
-- 2. multiplayer_passport_status (body of 0204): twenty pages. The six leagues come after the
--    Premier League, in the order of the client list (MULTIPLAYER_ROOM_SIZES in src/multiplayer.ts);
--    the pages from the Champions League on move six places down. The seven pages of season 7 (the
--    six leagues and the Copa Sudamericana) are listed only from the start of season 7, the moment
--    their rooms open (engine_version_starts_at, 0202): until then the function answers the
--    thirteen older pages, as before this migration.
-- 3. multiplayer_season_portfolio_rows_for_users (body of 0204): the six leagues join the Weekend
--    League and the Copa Sudamericana in the pages that the bonus does not count, in the two places
--    that read the rule (passport_complete and the x1.10 of total_points). The bonus still asks for
--    the twelve older pages (required_families does not change), so a mastered league page neither
--    takes the bonus away nor stands in for a missing page. The TypeScript mirror of the list is
--    supabase/functions/_shared/multiplayerPassportBonus.ts.
--
-- A league result is now a family of its own in the season total, with its own decay, instead of
-- competing for the counted results of the Champions or the Libertadores page. The six open with
-- season 7 (2026-11-30 03:00 UTC): applied before it, this migration moves no stored score.
--
-- No table constraint or SQL whitelist restricts a stored Passport family
-- (multiplayer_season_family_standings.family is free text), and the competition constraints of
-- 0208 already hold the six competitions.

-- Previous definition: 0208. A plain immutable SQL function with no `set` clause and no table
-- access, so the planner inlines it into the ranking queries (a `set search_path` would turn it
-- into a call per result row; the body names no object).
create or replace function public.multiplayer_passport_family(p_competition text)
returns text
language sql
immutable
parallel safe
as $$
  select p_competition
$$;

revoke all on function public.multiplayer_passport_family(text) from public, anon, authenticated;
grant execute on function public.multiplayer_passport_family(text) to service_role;

-- Previous definition: 0204. The page list and the page order change, and the pages of season 7
-- wait for its start (`season7_open` in params and the last line of the `where`).
--
-- A client draws one page for each row it receives and counts the competitions of the season by the
-- rows. The bundles released before this migration do not know the seven new competitions: with
-- their rows they would show seven pages named by the raw id and count twenty competitions. The
-- migrations go out before the functions, the website and the app bundles, so the list opens here,
-- by the date, and the order of the rollout does not matter: nobody receives a page of a
-- competition that has not opened. The competitions are the ones of engine v8 in
-- supabase/functions/_shared/competitionLaunch.ts (tests/competition-launch.test.ts compares the
-- two lists), and the moment is the one at which multiplayer-room starts to accept their rooms.
-- No start in the season calendar (null) keeps them closed.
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
      season_window.season_key,
      coalesce(now() >= public.engine_version_starts_at(8), false) as season7_open
    from public.multiplayer_current_season_window() season_window
  ), families(family) as (
    values
      ('worldcup'), ('worldcup2026'),
      ('brasileirao'), ('brasileirao2026'), ('brasileirao_knockout'), ('copadobrasil'),
      ('english'), ('bundesliga'), ('seriea'), ('ligue1'), ('ligamx'), ('argentina'), ('mls'),
      ('champions'), ('libertadores'), ('euro'), ('copaamerica'), ('clubworldcup'), ('sudamericana'), ('weekend')
  ), room_ranked_results as (
    select results.*,
      rank() over (partition by results.room_id order by results.final_rank)::integer as human_rank,
      public.multiplayer_passport_family(results.competition) as family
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
$$;
revoke execute on function public.multiplayer_passport_status() from public, anon;
grant execute on function public.multiplayer_passport_status() to authenticated;

-- Previous definition: 0204. Only the pages outside the Passport bonus change.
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
      public.multiplayer_passport_family(results.competition) as family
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
      count(*) filter (where mastered and family not in ('weekend', 'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')) = params.required_families as passport_complete,
      floor(
        sum(family_points)::numeric
        * case
            when count(*) filter (where mastered and family not in ('weekend', 'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')) = params.required_families then 1.10::numeric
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
