-- The season ranking cache is computed again only when something it is made of changed.
--
-- Why: refresh_multiplayer_profile_season_cache() (0148) runs every minute (0207). Each run scored
-- the whole season and wrote every row of the cache again, also when no room had finished since the
-- run before, and its cost grows until the end of the season.
--
-- What the cached rows are made of, read from multiplayer_season_ranking_rows (0225) down:
--   1. the rows of multiplayer_results in the current season window. The display name and the member
--      badge of a player are the ones stored in their latest result, not the ones of the profile: a
--      membership that ends by the clock changes no row until the next result of that player;
--   2. whether the player has a profile (the join of the refresh);
--   3. the season window, the only thing here that moves with the clock;
--   4. the functions that score, whose constants are in their bodies (the points, the miles, the
--      season calendar, multiplayer_pass_starts_at).
--
-- What changes:
-- 1. multiplayer_profile_season_cache_state (new, one row) keeps what the last computation saw of
--    those four, and the version of the rows it stored.
-- 2. The refresh compares both first and returns when they are equal. The version of a row is its
--    xmin and ctid: every insert and update gives the row a new pair, whichever column it wrote, and
--    a deleted row leaves the sum. So a correction of an old result, a verification or a deletion is
--    seen like a new one, and no column added later has to be listed here. Nothing is added to the
--    write of a result.
--    A write that leaves the ranking as it was, or a table rewrite, costs one computation.
-- 3. A computation writes only the rows that differ and deletes the players who left the ranking.
--    refreshed_at becomes the time the row last changed; no function reads it.
--
-- What stays: the lock and its place before everything else (0242 takes it for a name reset), the
-- frequency of the job, the rows, the grants, `security definer` and the search_path.
--
-- To force a computation: delete from public.multiplayer_profile_season_cache_state.

create table if not exists public.multiplayer_profile_season_cache_state (
  singleton boolean primary key default true check (singleton),
  inputs_version text not null,
  cache_version text not null,
  computed_at timestamptz not null
);
alter table public.multiplayer_profile_season_cache_state enable row level security;
revoke all on public.multiplayer_profile_season_cache_state from public, anon, authenticated;
grant all on public.multiplayer_profile_season_cache_state to service_role;
comment on table public.multiplayer_profile_season_cache_state is
  'What the last computation of multiplayer_profile_season_cache read and stored. The refresh computes again when either differs.';

create or replace function public._multiplayer_profile_season_cache_version()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select concat_ws(':', count(*), sum(hashtextextended(concat_ws(' ', cache.user_id, cache.xmin, cache.ctid), 0)))
  from public.multiplayer_profile_season_cache cache;
$$;
revoke all on function public._multiplayer_profile_season_cache_version() from public, anon, authenticated;
grant execute on function public._multiplayer_profile_season_cache_version() to service_role;

create or replace function public._multiplayer_season_ranking_inputs_version()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select concat_ws('|',
    season_window.season_key,
    extract(epoch from season_window.season_start),
    extract(epoch from season_window.season_end),
    (
      select concat_ws(':', count(*), sum(hashtextextended(
        concat_ws(' ', results.id, results.xmin, results.ctid, profiles.id is not null), 0)))
      from public.multiplayer_results results
      left join public.profiles profiles on profiles.id = results.user_id
      -- coalesce(season_started_at, created_at) in the window, as the ranking has it, written so that
      -- the two indexes answer it: a read of the whole table also visits its dead pages.
      where (results.season_started_at >= season_window.season_start
          and results.season_started_at < season_window.season_end)
        or (results.season_started_at is null
          and results.created_at >= season_window.season_start
          and results.created_at < season_window.season_end)
    ),
    -- Every function of the schema, so that a scoring function added later is covered too. They
    -- change only with a migration.
    (
      select concat_ws(':', count(*), sum(hashtextextended(concat_ws(' ', functions.oid, functions.xmin, functions.ctid), 0)))
      from pg_catalog.pg_proc functions
      where functions.pronamespace = 'public'::regnamespace
    )
  )
  from public.multiplayer_current_season_window() season_window;
$$;
revoke all on function public._multiplayer_season_ranking_inputs_version() from public, anon, authenticated;
grant execute on function public._multiplayer_season_ranking_inputs_version() to service_role;

-- Previous definition: 0148.
create or replace function public.refresh_multiplayer_profile_season_cache() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_inputs text;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0)) then return; end if;

  -- Before the ranking: a result that commits between the two is in the ranking and not in this
  -- version, so the next run computes once more. The other order would miss it.
  v_inputs := public._multiplayer_season_ranking_inputs_version();
  if exists (
    select 1 from public.multiplayer_profile_season_cache_state state
    where state.inputs_version = v_inputs
      and state.cache_version = public._multiplayer_profile_season_cache_version()
  ) then return; end if;

  with ranking as materialized (
    select r.user_id, r.season_key, to_jsonb(r) - 'user_id' as current_season
    from public.multiplayer_season_ranking_rows() r
    join public.profiles p on p.id = r.user_id
  ), removed as (
    delete from public.multiplayer_profile_season_cache cache
    where not exists (select 1 from ranking where ranking.user_id = cache.user_id)
  )
  insert into public.multiplayer_profile_season_cache (user_id, season_key, current_season, refreshed_at)
  select ranking.user_id, ranking.season_key, ranking.current_season, clock_timestamp()
  from ranking
  left join public.multiplayer_profile_season_cache cache on cache.user_id = ranking.user_id
  where cache.user_id is null
    or (cache.season_key, cache.current_season) is distinct from (ranking.season_key, ranking.current_season)
  on conflict (user_id) do update set season_key = excluded.season_key,
    current_season = excluded.current_season, refreshed_at = excluded.refreshed_at;

  insert into public.multiplayer_profile_season_cache_state (inputs_version, cache_version, computed_at)
  values (v_inputs, public._multiplayer_profile_season_cache_version(), clock_timestamp())
  on conflict (singleton) do update set inputs_version = excluded.inputs_version,
    cache_version = excluded.cache_version, computed_at = excluded.computed_at;
end;
$$;
revoke all on function public.refresh_multiplayer_profile_season_cache() from public, anon, authenticated;
grant execute on function public.refresh_multiplayer_profile_season_cache() to service_role;
