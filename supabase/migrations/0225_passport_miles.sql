-- Passport miles (Programa de Milhas), from season 7 on.
--
-- Until season 6 the Passport is a list to complete: twelve pages, three stamps each, and the
-- x1.10 bonus of the season total only with all 36. In season 5, 13 of 1,683 ranked players got it.
-- From season 7 every room moves the Passport: rooms give miles, miles give levels 1 to 30, and the
-- bonus comes in steps on the way.
--
-- The rule (one row: multiplayer_pass_rules()). Everything is read from multiplayer_results;
-- nothing is written when a room ends.
--   valid room (verified, engine >= 2, 4+ humans)                           10 miles
--   first valid room of the day (Sao Paulo)                                +10
--   first valid room of the season in a competition                        +40
--   new stamp in a competition already played (2nd and 3rd of its page)    +10
--   "Passaporte completo": the room that brings the last required
--     competition of the season (multiplayer_pass_required_families)      +150, once
--   week goal: the week of the season in which the miles reach 100         +50, once per week
--   room with 2 or 3 humans: 3 miles, the first 10 of the season; no stamp, no point, no day bonus
-- The season of a room is decided by its start, as before (coalesce(season_started_at, created_at)).
-- Inside the season, the rooms are read in the order they ended (created_at), and a room belongs
-- to the day and the week in which it ended: a result is written when its room ends, so a new
-- result always comes last and never takes a bonus from a room already counted. The miles, the
-- level and the season total can only go up. The weeks count from the season start, a Monday 0h in
-- Brasilia, so they are Monday-to-Sunday weeks; a room that started in the season and ended after
-- it counts in the last week.
--
-- Levels: 1 to 10 cost 20 miles each, 11 to 20 cost 40, 21 to 30 cost 60 (200, 600 and 1,200
-- miles). Bonus of the season total: x1.02 from level 10 (Viajante), x1.05 from level 20
-- (Explorador), x1.10 at level 30 (Embaixador). It replaces the all-or-nothing x1.10.
--
-- Why these numbers (season 5 replayed room by room, 1,683 ranked players; the tables are in the
-- pull request): a new competition is worth four rooms and four times a new style, so breadth pays
-- first. The 36 players who played the twelve required competitions reach level 30 at their 45th
-- room (median; the 35th at best), against the 54th with a flat 20 miles per stamp. No player of
-- one competition reaches level 20 there, and by the rule alone three rooms a day in one
-- competition end the season at level 27, while the twelve competitions reach level 30 at the 25th
-- room and the nineteen of season 7 at the 19th. Level 30 stays a mark of the top: 42 players,
-- against 13 complete Passports under the old rule.
--
-- What changes:
-- 1. New: multiplayer_pass_starts_at, multiplayer_pass_rules, multiplayer_pass_required_families,
--    multiplayer_pass_level, multiplayer_pass_level_miles, multiplayer_pass_bonus,
--    multiplayer_pass_rows_for_users (the miles of each player of a season window) and
--    multiplayer_pass_status (the caller's miles, level, week goal and the rule, for the screens).
-- 2. multiplayer_season_portfolio_rows_for_users (body of 0210): for a season that starts at
--    multiplayer_pass_starts_at() or later, the total is multiplied by the bonus of the level and
--    passport_complete means level 30. Three new columns at the end: passport_miles,
--    passport_level and passport_all_competitions (the "Passaporte completo" seal). Earlier
--    seasons keep the 0210 rule and answer 0, 0 and false there.
-- 3. multiplayer_season_ranking_rows_for_window (0151): the three columns, and passport_level
--    breaks a tie before passport_complete. Level 0 in every earlier season, so their order does
--    not move.
-- 4. The reads over it carry the columns: multiplayer_season_ranking_rows (0094, the source of the
--    profile season cache, whose jsonb gets the three keys), multiplayer_season_ranking_rows_cached
--    (0207, a cache row written before this migration reads as 0, 0, false), and the two boards,
--    multiplayer_season_ranking (0211) and multiplayer_previous_season_ranking (0130), each with
--    two columns at the end: passport_level and passport_all_competitions. The board of the
--    previous season reads them from the closure snapshot (item 6), so the level and the seal of
--    a closed season of the miles stay on its board; a season closed before the miles answers 0
--    and false.
-- 5. multiplayer_season_ranking_snapshots and multiplayer_season_standings get the three columns;
--    the standings index follows the new tie-break.
-- 6. Closure (award_multiplayer_season_rewards_with_global_lock, body of 0157): the snapshot stores
--    the three columns and, for a season of the miles, grant_multiplayer_pass_season_medals gives
--    the Passport frame of the level reached: pass_s<N>_bronze (10), _silver (20), _gold (30).
--    release_multiplayer_season_rewards gives them for a held season. The division frames, the
--    Arena medals and the Patrono frames are untouched.
-- 7. The title "Mestre do Passaporte" needs no change: club_profile and club_update (0145, 0149)
--    read passport_complete from the snapshots, the profile cache and the live ranking, and from
--    season 7 on that column is level 30.
--
-- multiplayer_passport_status (the pages and stamps) does not change: older app bundles keep
-- drawing their Passport.
--
-- Applied after season 7 has started, the totals of the players at level 10 or more go up by the
-- bonus at the next cache refresh; nothing is lost, the miles are read from the results.

-- The first season of the miles: season 7, from the season calendar (2026-11-30 03:00 UTC).
-- `set search_path` keeps the function from being inlined, so a test can replace it.
create function public.multiplayer_pass_starts_at()
returns timestamptz
language sql
stable
set search_path = ''
as $$
  with recursive seasons(season_start, season_end, season_number, step) as (
    select w.season_start, w.season_end, w.season_number, 0
    from public.multiplayer_season_window_at('2026-10-19T03:00:00Z'::timestamptz) as w
    union all
    select w.season_start, w.season_end, w.season_number, seasons.step + 1
    from seasons
    cross join lateral public.multiplayer_season_window_at(seasons.season_end) as w
    where seasons.season_number < 7 and seasons.step < 10
  )
  select seasons.season_start
  from seasons
  where seasons.season_number = 7
  limit 1;
$$;
revoke all on function public.multiplayer_pass_starts_at() from public, anon, authenticated;
grant execute on function public.multiplayer_pass_starts_at() to service_role;

-- The numbers of the rule. The TypeScript mirror is PASS_RULES in
-- supabase/functions/_shared/multiplayerPassMiles.ts.
create function public.multiplayer_pass_rules()
returns table (
  room_miles integer,
  day_miles integer,
  competition_miles integer,
  style_miles integer,
  complete_miles integer,
  week_goal integer,
  week_bonus integer,
  small_room_miles integer,
  small_room_cap integer
)
language sql
immutable
parallel safe
as $$
  select 10, 10, 40, 10, 150, 100, 50, 3, 10
$$;
revoke all on function public.multiplayer_pass_rules() from public, anon, authenticated;
grant execute on function public.multiplayer_pass_rules() to service_role;

-- The competitions that "Passaporte completo" asks for: the twelve pages that counted for the old
-- bonus. The Weekend League and the seven competitions that arrived in season 7 (whose rooms only
-- a Patrono creates during it) give the miles of a new competition and are not required. Same
-- list as the pages outside PASSPORT_BONUS_EXCLUDED_FAMILIES
-- (supabase/functions/_shared/multiplayerPassportBonus.ts). The season is an argument so the list
-- can grow at a season edge.
create function public.multiplayer_pass_required_families(p_season_start timestamptz)
returns text[]
language sql
immutable
parallel safe
as $$
  select array[
    'worldcup', 'worldcup2026',
    'brasileirao', 'brasileirao2026', 'brasileirao_knockout', 'copadobrasil',
    'english', 'champions', 'libertadores', 'euro', 'copaamerica', 'clubworldcup'
  ]::text[]
$$;
revoke all on function public.multiplayer_pass_required_families(timestamptz) from public, anon, authenticated;
grant execute on function public.multiplayer_pass_required_families(timestamptz) to service_role;

-- Level of a number of miles: 20 miles a level up to 10, 40 up to 20, 60 up to 30.
create function public.multiplayer_pass_level(p_miles bigint)
returns integer
language sql
immutable
parallel safe
as $$
  select case
    when coalesce(p_miles, 0) < 200 then (greatest(coalesce(p_miles, 0), 0) / 20)::integer
    when p_miles < 600 then (10 + (p_miles - 200) / 40)::integer
    else least(30, 20 + (p_miles - 600) / 60)::integer
  end
$$;
revoke all on function public.multiplayer_pass_level(bigint) from public, anon, authenticated;
grant execute on function public.multiplayer_pass_level(bigint) to service_role;

-- Miles at which a level starts (the inverse of multiplayer_pass_level, levels 0 to 30).
create function public.multiplayer_pass_level_miles(p_level integer)
returns bigint
language sql
immutable
parallel safe
as $$
  select case
    when least(greatest(coalesce(p_level, 0), 0), 30) <= 10 then least(greatest(coalesce(p_level, 0), 0), 30) * 20
    when least(p_level, 30) <= 20 then 200 + (least(p_level, 30) - 10) * 40
    else 600 + (least(p_level, 30) - 20) * 60
  end::bigint
$$;
revoke all on function public.multiplayer_pass_level_miles(integer) from public, anon, authenticated;
grant execute on function public.multiplayer_pass_level_miles(integer) to service_role;

-- Bonus of the season total at a level.
create function public.multiplayer_pass_bonus(p_level integer)
returns numeric
language sql
immutable
parallel safe
as $$
  select case
    when coalesce(p_level, 0) >= 30 then 1.10::numeric
    when p_level >= 20 then 1.05::numeric
    when p_level >= 10 then 1.02::numeric
    else 1::numeric
  end
$$;
revoke all on function public.multiplayer_pass_bonus(integer) from public, anon, authenticated;
grant execute on function public.multiplayer_pass_bonus(integer) to service_role;

-- The miles of each player in a season window. p_user_ids null: every player of the window.
-- It answers any window; the callers decide which seasons use it (multiplayer_pass_starts_at).
--
-- The stamps of a page are counted without the scoring functions, by the rule their result
-- follows: a Normal room gives the Normal stamp; the rooms with a style (Stars, Encyclopedia or
-- both) give one stamp with one such room and two with two or more that cover both styles; a
-- Weekend League room gives one stamp, up to three. supabase/tests/passport-miles.sql compares the
-- count with multiplayer_family_portfolio, and tests/mp-scoring.test.ts with the port.
create function public.multiplayer_pass_rows_for_users(
  p_season_start timestamptz,
  p_season_end timestamptz,
  p_user_ids uuid[]
)
returns table (
  user_id uuid,
  miles bigint,
  level integer,
  rooms bigint,
  small_rooms bigint,
  days bigint,
  competitions bigint,
  styles bigint,
  required_competitions bigint,
  all_competitions boolean,
  room_miles bigint,
  day_miles bigint,
  competition_miles bigint,
  style_miles bigint,
  complete_miles bigint,
  small_miles bigint,
  week_bonus_miles bigint,
  weeks jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select rules.*,
      public.multiplayer_pass_required_families(p_season_start) as required_families,
      greatest(ceil(extract(epoch from (p_season_end - p_season_start)) / 604800)::integer, 1) as week_count
    from public.multiplayer_pass_rules() rules
  ), results as (
    select results.id, results.user_id,
      row_number() over (partition by results.user_id order by results.created_at, results.id) as seq,
      -- The week of the season in which the room ended, from 0; a room moved into the season
      -- (0155) or ended after it stays inside the season's weeks.
      least(
        greatest(floor(extract(epoch from (results.created_at - p_season_start)) / 604800)::integer, 0),
        params.week_count - 1
      ) as week,
      (results.created_at at time zone 'America/Sao_Paulo')::date as day_sp,
      public.multiplayer_passport_family(results.competition) as family,
      coalesce(results.stars, false) as stars,
      coalesce(results.encyclopedia, false) as encyclopedia,
      results.human_count >= 4 as valid
    from public.multiplayer_results results cross join params
    where coalesce(results.season_started_at, results.created_at) >= p_season_start
      and coalesce(results.season_started_at, results.created_at) < p_season_end
      and results.server_verified is true
      and results.engine_version >= 2
      and results.human_count >= 2
      and (p_user_ids is null or results.user_id = any(p_user_ids))
  ), valid_rooms as (
    select results.*,
      row_number() over (partition by results.user_id, results.day_sp order by results.seq) = 1 as first_of_day,
      row_number() over family_rooms as family_seq,
      bool_or(not results.stars and not results.encyclopedia) over family_rooms as normal_any,
      count(*) filter (where results.stars or results.encyclopedia) over family_rooms as style_rooms,
      bool_or(results.encyclopedia) over family_rooms as encyclopedia_any,
      bool_or(results.stars) over family_rooms as stars_any
    from results
    where results.valid
    window family_rooms as (partition by results.user_id, results.family order by results.seq)
  ), stamped as (
    select valid_rooms.*,
      case
        when valid_rooms.family = 'weekend' then least(valid_rooms.family_seq, 3)::integer
        else valid_rooms.normal_any::integer + case
          when valid_rooms.style_rooms >= 2 and valid_rooms.encyclopedia_any and valid_rooms.stars_any then 2
          when valid_rooms.style_rooms >= 1 then 1
          else 0
        end
      end as stamps
    from valid_rooms
  ), marked as (
    select stamped.user_id, stamped.seq, stamped.week,
      stamped.first_of_day,
      stamped.family_seq = 1 as new_competition,
      stamped.family_seq > 1
        and stamped.stamps > lag(stamped.stamps) over (partition by stamped.user_id, stamped.family order by stamped.seq) as new_style,
      stamped.family_seq = 1 and stamped.family = any(params.required_families) as new_required
    from stamped cross join params
  ), numbered as (
    select marked.*,
      case when marked.new_required
        then row_number() over (partition by marked.user_id, marked.new_required order by marked.seq)
      end as required_index
    from marked
  ), small_rooms as (
    select results.user_id, results.seq, results.week,
      row_number() over (partition by results.user_id order by results.seq) as small_index
    from results
    where not results.valid
  ), events as (
    select numbered.user_id, numbered.week,
      1 as rooms, 0 as small_rooms,
      numbered.first_of_day::integer as days,
      numbered.new_competition::integer as competitions,
      numbered.new_style::integer as styles,
      numbered.new_required::integer as required_competitions,
      params.room_miles as room_miles,
      case when numbered.first_of_day then params.day_miles else 0 end as day_miles,
      case when numbered.new_competition then params.competition_miles else 0 end as competition_miles,
      case when numbered.new_style then params.style_miles else 0 end as style_miles,
      case when numbered.required_index = cardinality(params.required_families) then params.complete_miles else 0 end as complete_miles,
      0 as small_miles
    from numbered cross join params
    union all
    select small_rooms.user_id, small_rooms.week,
      0, (small_rooms.small_index <= params.small_room_cap)::integer, 0, 0, 0, 0,
      0, 0, 0, 0, 0,
      case when small_rooms.small_index <= params.small_room_cap then params.small_room_miles else 0 end
    from small_rooms cross join params
  ), week_totals as (
    select events.user_id, events.week,
      sum(events.rooms) as rooms,
      sum(events.small_rooms) as small_rooms,
      sum(events.days) as days,
      sum(events.competitions) as competitions,
      sum(events.styles) as styles,
      sum(events.required_competitions) as required_competitions,
      sum(events.room_miles) as room_miles,
      sum(events.day_miles) as day_miles,
      sum(events.competition_miles) as competition_miles,
      sum(events.style_miles) as style_miles,
      sum(events.complete_miles) as complete_miles,
      sum(events.small_miles) as small_miles,
      sum(events.room_miles + events.day_miles + events.competition_miles + events.style_miles
        + events.complete_miles + events.small_miles) as earned_miles
    from events
    group by events.user_id, events.week
  ), week_rows as (
    select week_totals.*,
      case when week_totals.earned_miles >= params.week_goal then params.week_bonus else 0 end as week_bonus
    from week_totals cross join params
  ), totals as (
    select week_rows.user_id,
      sum(week_rows.earned_miles + week_rows.week_bonus)::bigint as miles,
      sum(week_rows.rooms)::bigint as rooms,
      sum(week_rows.small_rooms)::bigint as small_rooms,
      sum(week_rows.days)::bigint as days,
      sum(week_rows.competitions)::bigint as competitions,
      sum(week_rows.styles)::bigint as styles,
      sum(week_rows.required_competitions)::bigint as required_competitions,
      sum(week_rows.room_miles)::bigint as room_miles,
      sum(week_rows.day_miles)::bigint as day_miles,
      sum(week_rows.competition_miles)::bigint as competition_miles,
      sum(week_rows.style_miles)::bigint as style_miles,
      sum(week_rows.complete_miles)::bigint as complete_miles,
      sum(week_rows.small_miles)::bigint as small_miles,
      sum(week_rows.week_bonus)::bigint as week_bonus_miles,
      jsonb_agg(jsonb_build_object(
        'week', week_rows.week + 1,
        'miles', week_rows.earned_miles,
        'bonus', week_rows.week_bonus
      ) order by week_rows.week) as weeks
    from week_rows
    group by week_rows.user_id
  )
  select totals.user_id,
    totals.miles,
    public.multiplayer_pass_level(totals.miles),
    totals.rooms,
    totals.small_rooms,
    totals.days,
    totals.competitions,
    totals.styles,
    totals.required_competitions,
    totals.required_competitions >= cardinality(params.required_families),
    totals.room_miles,
    totals.day_miles,
    totals.competition_miles,
    totals.style_miles,
    totals.complete_miles,
    totals.small_miles,
    totals.week_bonus_miles,
    totals.weeks
  from totals cross join params;
$$;
revoke all on function public.multiplayer_pass_rows_for_users(timestamptz, timestamptz, uuid[]) from public, anon, authenticated;
grant execute on function public.multiplayer_pass_rows_for_users(timestamptz, timestamptz, uuid[]) to service_role;

-- The caller's miles in the current season, with the rule, for the Passport, the Ranking card and
-- the profile. One jsonb object, so a later season can add keys without a new return type.
-- `active` false: the current season is before the miles (the screens keep the stamp Passport and
-- may announce `starts_at`).
create function public.multiplayer_pass_status()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with season as (
    select season_window.season_start, season_window.season_end, season_window.season_key,
      season_window.season_number,
      public.multiplayer_pass_starts_at() as starts_at
    from public.multiplayer_season_window_at(now()) season_window
  ), state as (
    select season.*,
      coalesce(season.season_start >= season.starts_at, false) as active,
      floor(extract(epoch from (now() - season.season_start)) / 604800)::integer + 1 as week,
      ceil(extract(epoch from (season.season_end - season.season_start)) / 604800)::integer as weeks
    from season
  ), own as (
    select pass_rows.*
    from state
    cross join lateral public.multiplayer_pass_rows_for_users(
      state.season_start, state.season_end, array[auth.uid()]
    ) pass_rows
    where state.active and auth.uid() is not null
  ), rules as (
    select to_jsonb(pass_rules) || jsonb_build_object(
      'max_level', 30,
      'marks', jsonb_build_array(
        jsonb_build_object('level', 10, 'miles', public.multiplayer_pass_level_miles(10), 'bonus', public.multiplayer_pass_bonus(10)),
        jsonb_build_object('level', 20, 'miles', public.multiplayer_pass_level_miles(20), 'bonus', public.multiplayer_pass_bonus(20)),
        jsonb_build_object('level', 30, 'miles', public.multiplayer_pass_level_miles(30), 'bonus', public.multiplayer_pass_bonus(30))
      )
    ) as rules
    from public.multiplayer_pass_rules() pass_rules
  )
  select jsonb_build_object(
    'active', state.active,
    'starts_at', state.starts_at,
    'season_key', state.season_key,
    'season_number', state.season_number,
    'season_ends_at', state.season_end,
    'rules', rules.rules,
    'required_competitions', to_jsonb(public.multiplayer_pass_required_families(state.season_start))
  ) || case when not state.active then '{}'::jsonb else jsonb_build_object(
    'miles', coalesce(own.miles, 0),
    'level', coalesce(own.level, 0),
    'level_miles', public.multiplayer_pass_level_miles(coalesce(own.level, 0)),
    'next_level_miles', case when coalesce(own.level, 0) < 30
      then public.multiplayer_pass_level_miles(coalesce(own.level, 0) + 1) end,
    'bonus', public.multiplayer_pass_bonus(coalesce(own.level, 0)),
    'week', least(greatest(state.week, 1), state.weeks),
    'weeks', state.weeks,
    'week_ends_at', state.season_start + least(greatest(state.week, 1), state.weeks) * interval '7 days',
    'week_miles', coalesce((
      select (entry ->> 'miles')::bigint
      from jsonb_array_elements(coalesce(own.weeks, '[]'::jsonb)) entry
      where (entry ->> 'week')::integer = least(greatest(state.week, 1), state.weeks)
    ), 0),
    'week_goal_reached', coalesce((
      select (entry ->> 'bonus')::bigint > 0
      from jsonb_array_elements(coalesce(own.weeks, '[]'::jsonb)) entry
      where (entry ->> 'week')::integer = least(greatest(state.week, 1), state.weeks)
    ), false),
    'rooms', coalesce(own.rooms, 0),
    'small_rooms', coalesce(own.small_rooms, 0),
    'competitions', coalesce(own.competitions, 0),
    'required_played', coalesce(own.required_competitions, 0),
    'all_competitions', coalesce(own.all_competitions, false),
    'sources', jsonb_build_object(
      'rooms', coalesce(own.room_miles, 0),
      'days', coalesce(own.day_miles, 0),
      'competitions', coalesce(own.competition_miles, 0),
      'styles', coalesce(own.style_miles, 0),
      'complete', coalesce(own.complete_miles, 0),
      'weeks', coalesce(own.week_bonus_miles, 0),
      'small_rooms', coalesce(own.small_miles, 0)
    )
  ) end
  from state
  cross join rules
  left join own on true;
$$;
revoke all on function public.multiplayer_pass_status() from public, anon, authenticated;
grant execute on function public.multiplayer_pass_status() to authenticated;

-- Previous definition: 0210. New: the `pass` CTE, the bonus of the level and the three columns at
-- the end. The return type changes, so the function is dropped first; no view depends on it.
drop function public.multiplayer_season_portfolio_rows_for_users(timestamptz, timestamptz, text, uuid[]);
create function public.multiplayer_season_portfolio_rows_for_users(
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
  season_ends_at timestamptz,
  passport_miles bigint,
  passport_level integer,
  passport_all_competitions boolean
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
      end as required_families,
      coalesce($1 >= public.multiplayer_pass_starts_at(), false) as pass_active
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
  ), pass as (
    -- The miles of the season, only for a season of the miles: the filter is on params alone, so
    -- an earlier season never calls the function.
    select pass_rows.user_id, pass_rows.miles, pass_rows.level, pass_rows.all_competitions
    from params
    cross join lateral public.multiplayer_pass_rows_for_users(
      params.season_start, params.season_end, p_user_ids
    ) pass_rows
    where params.pass_active
  ), family_portfolio as (
    select family_totals.user_id,
      count(*)::bigint as families_played,
      count(*) filter (where mastered and family not in ('weekend', 'sudamericana', 'bundesliga', 'seriea', 'ligue1', 'ligamx', 'argentina', 'mls')) = params.required_families as stamps_complete,
      sum(family_points)::numeric as family_points,
      sum(family_totals.rooms_played)::bigint as rooms_played,
      sum(family_totals.titles)::bigint as titles
    from family_totals
    cross join params
    group by family_totals.user_id, params.required_families
  ), portfolio as (
    select family_portfolio.user_id,
      family_portfolio.families_played,
      case
        when params.pass_active then coalesce(pass.level, 0) >= 30
        else family_portfolio.stamps_complete
      end as passport_complete,
      floor(
        family_portfolio.family_points
        * case
            when params.pass_active then public.multiplayer_pass_bonus(coalesce(pass.level, 0))
            when family_portfolio.stamps_complete then 1.10::numeric
            else 1::numeric
          end
      )::bigint as total_points,
      family_portfolio.rooms_played,
      family_portfolio.titles,
      coalesce(pass.miles, 0)::bigint as passport_miles,
      coalesce(pass.level, 0)::integer as passport_level,
      coalesce(pass.all_competitions, false) as passport_all_competitions
    from family_portfolio
    cross join params
    left join pass on pass.user_id = family_portfolio.user_id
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
    params.season_end as season_ends_at,
    portfolio.passport_miles,
    portfolio.passport_level,
    portfolio.passport_all_competitions
  from portfolio
  join latest_profile on latest_profile.user_id = portfolio.user_id
  cross join params;
$$;
revoke all on function public.multiplayer_season_portfolio_rows_for_users(timestamptz, timestamptz, text, uuid[])
  from public, anon, authenticated;
grant execute on function public.multiplayer_season_portfolio_rows_for_users(timestamptz, timestamptz, text, uuid[])
  to service_role;

-- Previous definition: 0151. The three columns, and the level before passport_complete in the order.
drop function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text);
create function public.multiplayer_season_ranking_rows_for_window(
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
  season_ends_at timestamptz,
  passport_miles bigint,
  passport_level integer,
  passport_all_competitions boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select row_number() over (
    order by p.total_points desc, p.passport_level desc, p.passport_complete desc, p.families_played desc,
      p.titles desc, p.rooms_played asc, p.display_name asc, p.user_id asc
  ) as rank, p.*
  from public.multiplayer_season_portfolio_rows_for_users($1, $2, $3, null) p;
$$;
revoke all on function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.multiplayer_season_ranking_rows_for_window(timestamptz, timestamptz, text)
  to service_role;

-- Previous definition: 0094. The three columns; refresh_multiplayer_profile_season_cache (0148)
-- stores to_jsonb of these rows, so the profile cache gets the three keys at its next refresh.
drop function public.multiplayer_season_ranking_rows();
create function public.multiplayer_season_ranking_rows()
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
  season_ends_at timestamptz,
  passport_miles bigint,
  passport_level integer,
  passport_all_competitions boolean
)
language sql
security definer
set search_path = public
as $$
  select ranking.*
  from public.multiplayer_current_season_window() season_window
  cross join lateral public.multiplayer_season_ranking_rows_for_window(
    season_window.season_start,
    season_window.season_end,
    season_window.season_key
  ) ranking;
$$;
revoke all on function public.multiplayer_season_ranking_rows() from public, anon, authenticated;
grant execute on function public.multiplayer_season_ranking_rows() to service_role;

-- Previous definition: 0207. The three columns; a cache row written before this migration has no
-- such key and reads as 0, 0 and false until the next refresh (one minute).
drop function public.multiplayer_season_ranking_rows_cached(timestamptz, timestamptz, text);
create function public.multiplayer_season_ranking_rows_cached(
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
  season_ends_at timestamptz,
  passport_miles bigint,
  passport_level integer,
  passport_all_competitions boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.multiplayer_profile_season_cache cache
    where cache.season_key = p_season_key
  ) then
    return query
    select (cache.current_season ->> 'rank')::bigint,
      cache.user_id,
      cache.current_season ->> 'display_name',
      (cache.current_season ->> 'is_member')::boolean,
      (cache.current_season ->> 'total_points')::bigint,
      (cache.current_season ->> 'titles')::bigint,
      (cache.current_season ->> 'rooms_played')::bigint,
      (cache.current_season ->> 'families_played')::bigint,
      (cache.current_season ->> 'passport_complete')::boolean,
      cache.season_key,
      (cache.current_season ->> 'season_ends_at')::timestamptz,
      coalesce((cache.current_season ->> 'passport_miles')::bigint, 0),
      coalesce((cache.current_season ->> 'passport_level')::integer, 0),
      coalesce((cache.current_season ->> 'passport_all_competitions')::boolean, false)
    from public.multiplayer_profile_season_cache cache
    where cache.season_key = p_season_key;
    return;
  end if;

  return query
  select live.*
  from public.multiplayer_season_ranking_rows_for_window(p_season_start, p_season_end, p_season_key) live;
end;
$$;
revoke all on function public.multiplayer_season_ranking_rows_cached(timestamptz, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.multiplayer_season_ranking_rows_cached(timestamptz, timestamptz, text)
  to service_role;

-- Previous definition: 0211. The columns of the ranking are named (they were `ranked.*`), and
-- passport_level and passport_all_competitions come at the end. An older bundle ignores them.
drop function public.multiplayer_season_ranking(integer, uuid, integer);
create function public.multiplayer_season_ranking(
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
  season_ends_at timestamptz,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text,
  series text,
  passport_level integer,
  passport_all_competitions boolean
)
language sql
security definer
set search_path = public
set statement_timeout = '15s'
as $$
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
$$;
revoke all on function public.multiplayer_season_ranking(integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_season_ranking(integer, uuid, integer) to anon, authenticated;

-- Previous definition: 0130. passport_level and passport_all_competitions come at the end, as on
-- the board of the current season: the level and the seal each player ended the season with. They
-- are read from the closure snapshot, which keeps them from this migration on (null in a season
-- closed before the miles: 0 and false here), or from the live ranking while the season is not
-- closed yet. An older bundle ignores them.
drop function public.multiplayer_previous_season_ranking(integer, uuid, integer);
create function public.multiplayer_previous_season_ranking(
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
  season_ends_at timestamptz,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text,
  passport_level integer,
  passport_all_competitions boolean
)
language plpgsql
security definer
set search_path = public
set statement_timeout = '15s'
as $$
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
$$;
revoke all on function public.multiplayer_previous_season_ranking(integer, uuid, integer) from public, anon, authenticated;
grant execute on function public.multiplayer_previous_season_ranking(integer, uuid, integer) to anon, authenticated;

-- The closure snapshot keeps the miles, the level and the seal. Null in the seasons closed before
-- the miles.
alter table public.multiplayer_season_ranking_snapshots
  add column passport_miles bigint,
  add column passport_level integer,
  add column passport_all_competitions boolean;

-- The standings of Multiplayer Phase 1 (0166), written by mpSettlement.
alter table public.multiplayer_season_standings
  add column passport_miles bigint not null default 0,
  add column passport_level integer not null default 0,
  add column passport_all_competitions boolean not null default false;
drop index public.multiplayer_season_standings_rank_idx;
-- Tie-break order of multiplayer_season_ranking_rows_for_window.
create index multiplayer_season_standings_rank_idx
  on public.multiplayer_season_standings (
    season_key, total_points desc, passport_level desc, passport_complete desc, families_played desc,
    titles desc, rooms_played asc, display_name asc, user_id asc
  );

-- The Passport frame of a closed season of the miles, by the level in the closure snapshot:
-- bronze from level 10, silver from 20, gold at 30. One frame per player, the highest reached.
-- The awards are unique by (user, medal, season), so a second call inserts nothing. It equips
-- nothing: the division frame of the season is still the one a player without a frame wears.
create function public.grant_multiplayer_pass_season_medals(p_season_number integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inserted integer;
begin
  insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank, awarded_at)
  select snapshots.user_id,
    'pass_s' || p_season_number::text || '_' || case
      when snapshots.passport_level >= 30 then 'gold'
      when snapshots.passport_level >= 20 then 'silver'
      else 'bronze'
    end,
    'pass-season-' || p_season_number::text,
    null,
    snapshots.season_end + interval '1 hour'
  from public.multiplayer_season_ranking_snapshots snapshots
  where snapshots.season_number = p_season_number
    and snapshots.passport_level >= 10
  on conflict do nothing;
  get diagnostics v_inserted = row_count;
  return v_inserted;
end;
$$;
revoke all on function public.grant_multiplayer_pass_season_medals(integer) from public, anon, authenticated;
grant execute on function public.grant_multiplayer_pass_season_medals(integer) to service_role;

-- Previous definition: 0157. A held season also gets its Passport frames at the release.
create or replace function public.release_multiplayer_season_rewards(p_season_number integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
  v_season_medals integer;
begin
  select closures.season_key into v_key
  from public.multiplayer_season_closures closures
  where closures.season_number = p_season_number;
  if v_key is null then
    raise exception 'multiplayer-season-not-closed' using errcode = '22023';
  end if;

  update public.multiplayer_season_reward_holds holds
  set released_at = now()
  where holds.season_number = p_season_number and holds.released_at is null;

  if exists (
    select 1 from public.multiplayer_series_assignments assignments
    where assignments.season_key = v_key
  ) then
    v_season_medals := public.grant_multiplayer_series_season_medals(p_season_number);
  else
    v_season_medals := public.grant_multiplayer_passport_season_medals(v_key);
  end if;

  return v_season_medals + public.grant_multiplayer_arena_season_medals(p_season_number)
    + public.grant_multiplayer_pass_season_medals(p_season_number);
end;
$$;
revoke all on function public.release_multiplayer_season_rewards(integer) from public, anon, authenticated;
grant execute on function public.release_multiplayer_season_rewards(integer) to service_role;

-- Previous definition: 0157. The snapshot stores the three new columns, and a season that is not
-- held gets its Passport frames right after the snapshot (they do not wait for the draw).
create or replace function public.award_multiplayer_season_rewards_with_global_lock()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  settlement_cutoff timestamptz := now() - interval '1 hour';
  current_start timestamptz;
  current_end timestamptz;
  current_key text;
  current_number integer;
  ranked_count integer;
  awarded_count integer := 0;
begin
  select season_window.season_start, season_window.season_end, season_window.season_number
  into current_start, current_end, current_number
  from public.multiplayer_season_window_at(null) season_window;

  perform pg_advisory_xact_lock(hashtextextended('award_multiplayer_season_rewards', 0));

  while current_end <= settlement_cutoff loop
    current_key := to_char(current_start at time zone 'America/Sao_Paulo', 'YYYY-MM-DD');

    if not exists (
      select 1 from public.multiplayer_season_closures closures
      where closures.season_key = current_key
    ) and not public.multiplayer_has_unsettled_rooms(
      current_start, current_end, null
    ) then
      select count(*)::integer into ranked_count
      from public.multiplayer_season_ranking_rows_for_window(
        current_start, current_end, current_key
      );

      insert into public.multiplayer_season_closures (
        season_key, season_number, season_start, season_end, ranked_players
      ) values (
        current_key, current_number, current_start, current_end, ranked_count
      );

      insert into public.multiplayer_season_ranking_snapshots (
        season_key, season_number, season_start, season_end, rank, user_id,
        display_name, is_member, total_points, titles, rooms_played,
        families_played, passport_complete,
        passport_miles, passport_level, passport_all_competitions
      )
      select current_key, current_number, current_start, current_end,
        ranking.rank, ranking.user_id, ranking.display_name, ranking.is_member,
        ranking.total_points, ranking.titles, ranking.rooms_played,
        ranking.families_played, ranking.passport_complete,
        case when current_start >= public.multiplayer_pass_starts_at() then ranking.passport_miles end,
        case when current_start >= public.multiplayer_pass_starts_at() then ranking.passport_level end,
        case when current_start >= public.multiplayer_pass_starts_at() then ranking.passport_all_competitions end
      from public.multiplayer_season_ranking_rows_for_window(
        current_start, current_end, current_key
      ) ranking;

      if not public.multiplayer_season_rewards_held(current_number) then
        awarded_count := awarded_count
          + public.grant_multiplayer_pass_season_medals(current_number);
      end if;

      if not public.multiplayer_season_rewards_held(current_number) and not exists (
        select 1 from public.multiplayer_series_assignments assignments
        where assignments.season_key = current_key
      ) then
        awarded_count := awarded_count
          + public.grant_multiplayer_passport_season_medals(current_key);
      end if;
    end if;

    select season_window.season_start, season_window.season_end, season_window.season_number
    into current_start, current_end, current_number
    from public.multiplayer_season_window_at(current_end) season_window;
  end loop;

  return awarded_count;
end;
$$;
revoke all on function public.award_multiplayer_season_rewards_with_global_lock() from public, anon, authenticated;
grant execute on function public.award_multiplayer_season_rewards_with_global_lock() to service_role;
