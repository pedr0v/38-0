-- Passport levels above 30 (progress only).
--
-- Level 30 (1,200 miles) came within a few days of season 7 for the most active players, and the
-- Passport then had nothing left to show them. From this migration the Passport goes on to level
-- 60 with the miles a player already has: nothing is written, nothing resets, and no new room is
-- needed for a player who already has the miles. Each level costs more than the one before:
--   levels 31 to 40: 120 miles each (2,400 at level 40)
--   levels 41 to 50: 200 miles each (4,400 at level 50)
--   levels 51 to 60: 300 miles each (7,400 at level 60, the last one)
--
-- These levels are progress of the Passport only. They give no bonus, no frame, no title, no
-- medal and break no tie. Everything the season reads keeps the level of 0225, which stops at 30:
-- multiplayer_pass_level, multiplayer_pass_level_miles, multiplayer_pass_bonus,
-- multiplayer_pass_rows_for_users (and the private copy 0257 builds from its text), the season
-- totals and the tie-break, the ranking reads and boards, the standings, the closure snapshots,
-- the Passport frames of 10, 20 and 30, the six seasonal milestones and the "Mestre do Passaporte"
-- title. None of them is re-created here, so no closed season is read again or rewritten.
--
-- What changes:
-- 1. New: multiplayer_pass_progress_level and multiplayer_pass_progress_level_miles (levels 0 to
--    60; up to 30 they answer what multiplayer_pass_level / multiplayer_pass_level_miles answer).
--    The TypeScript mirror is passProgressLevel / passProgressLevelMiles in
--    supabase/functions/_shared/multiplayerPassMiles.ts; db:verify compares them.
-- 2. multiplayer_pass_status (body of 0225) gets keys and keeps every key it had with the same
--    value: `level` still stops at 30, `next_level_miles` is still null at 30 and `rules.max_level`
--    is still 30, so an app built before this migration shows what it showed. New keys:
--    `progress_level`, `progress_level_miles`, `progress_next_level_miles` (null at level 60),
--    `rules.progress_max_level` (60) and `rules.progress_marks` (the levels 40, 50 and 60 and their
--    miles). An app built after it reads the new keys, and without them (a server before this
--    migration) shows level 30 as the last one, as before.
-- Same owner, `security definer`, search_path and grants as in 0225.

-- Level of the Passport for a number of miles, 0 to 60. Up to 1,200 miles it is the level of the
-- season (multiplayer_pass_level).
create function public.multiplayer_pass_progress_level(p_miles bigint)
returns integer
language sql
immutable
parallel safe
as $$
  select case
    when coalesce(p_miles, 0) < 1200 then public.multiplayer_pass_level(p_miles)
    when p_miles < 2400 then (30 + (p_miles - 1200) / 120)::integer
    when p_miles < 4400 then (40 + (p_miles - 2400) / 200)::integer
    else least(60, 50 + (p_miles - 4400) / 300)::integer
  end
$$;
revoke all on function public.multiplayer_pass_progress_level(bigint) from public, anon, authenticated;
grant execute on function public.multiplayer_pass_progress_level(bigint) to service_role;

-- Miles at which a level of the Passport starts (the inverse of multiplayer_pass_progress_level,
-- levels 0 to 60; anything else is clamped).
create function public.multiplayer_pass_progress_level_miles(p_level integer)
returns bigint
language sql
immutable
parallel safe
as $$
  select case
    when clamped.level <= 30 then public.multiplayer_pass_level_miles(clamped.level)
    when clamped.level <= 40 then 1200 + (clamped.level - 30) * 120
    when clamped.level <= 50 then 2400 + (clamped.level - 40) * 200
    else 4400 + (clamped.level - 50) * 300
  end::bigint
  from (select least(greatest(coalesce(p_level, 0), 0), 60) as level) clamped
$$;
revoke all on function public.multiplayer_pass_progress_level_miles(integer) from public, anon, authenticated;
grant execute on function public.multiplayer_pass_progress_level_miles(integer) to service_role;

-- Previous definition: 0225. Same keys and values, plus the levels of the Passport after 30.
create or replace function public.multiplayer_pass_status()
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
  ), progress as (
    select public.multiplayer_pass_progress_level(coalesce((select own.miles from own), 0)) as level
  ), rules as (
    select to_jsonb(pass_rules) || jsonb_build_object(
      'max_level', 30,
      'marks', jsonb_build_array(
        jsonb_build_object('level', 10, 'miles', public.multiplayer_pass_level_miles(10), 'bonus', public.multiplayer_pass_bonus(10)),
        jsonb_build_object('level', 20, 'miles', public.multiplayer_pass_level_miles(20), 'bonus', public.multiplayer_pass_bonus(20)),
        jsonb_build_object('level', 30, 'miles', public.multiplayer_pass_level_miles(30), 'bonus', public.multiplayer_pass_bonus(30))
      ),
      'progress_max_level', 60,
      'progress_marks', jsonb_build_array(
        jsonb_build_object('level', 40, 'miles', public.multiplayer_pass_progress_level_miles(40)),
        jsonb_build_object('level', 50, 'miles', public.multiplayer_pass_progress_level_miles(50)),
        jsonb_build_object('level', 60, 'miles', public.multiplayer_pass_progress_level_miles(60))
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
    'progress_level', progress.level,
    'progress_level_miles', public.multiplayer_pass_progress_level_miles(progress.level),
    'progress_next_level_miles', case when progress.level < 60
      then public.multiplayer_pass_progress_level_miles(progress.level + 1) end,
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
  cross join progress
  left join own on true;
$$;
revoke all on function public.multiplayer_pass_status() from public, anon, authenticated;
grant execute on function public.multiplayer_pass_status() to authenticated;
