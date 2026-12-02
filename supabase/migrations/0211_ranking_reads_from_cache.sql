-- Two ranking reads stop recomputing a whole ranking on every call.
--
-- Why: 0207 moved the série table off the live season ranking (2.7 s per call, the statement that
-- took the database down on 2026-11-01). pg_stat_statements of production, 2026-11-05 to
-- 2026-11-20, shows two more reads of the same shape, one call per player who opens a screen:
--   - weekend_league_ranking, under the weekend_status action that every app opening calls:
--     105,341 calls, 355 ms mean, 37,447 s in all. It is the second statement of the database by
--     total time, after the série table. It scores every result of the edition on each call, and
--     for six days of the week the edition on screen is a settled one, whose ranking cannot change.
--   - multiplayer_season_ranking (the season board of the Ranking screen): 1,282 calls, 3.2 s
--     mean, 4,103 s in all.
--
-- 1. multiplayer_season_ranking takes the ranking from multiplayer_season_ranking_rows_cached
--    (0207): the rows of multiplayer_profile_season_cache for the current season (refreshed every
--    minute), or the live ranking while the cache has no row of that season. Nothing else in the
--    body changes (it is the one of 0130), and CREATE OR REPLACE keeps its grants.
-- 2. weekend_league_ranking_cached(event) answers weekend_status. It keeps the ranking of an
--    edition in weekend_league_ranking_cache and computes it again when the stored rows are older
--    than 15 seconds (an edition that is running or not settled yet) or 10 minutes (a settled
--    edition, whose rows were computed after the settlement). is_member and is_patron are never
--    stored: they are read from the profile on each call, as in weekend_league_ranking.
--    weekend_league_ranking itself does not change: the settlement of the edition and the standings
--    compare keep reading it.
-- 3. The stored ranking holds the user id and the name of every player of the edition, so it
--    follows the two changes that may not wait for the next scoring: a name reset by the
--    moderation (admin_reset_display_name) and a deleted account. Both reach the ranking through
--    multiplayer_results (the reset renames the results of the player, the deletion of the account
--    cascades to them), and a trigger there deletes the stored ranking of each edition the player
--    is in. The next weekend_status scores that edition again. An edition nobody reads again keeps
--    no row, so no name of a deleted account stays stored.
--
-- Not here: multiplayer_my_leagues and multiplayer_league_standings (1.2 s and 4.0 s mean) rank
-- through _multiplayer_league_member_ranks, which the patron leagues migration rewrites over the
-- standings table; multiplayer_passport_status (417 ms mean) is recreated by the migrations of the
-- new competitions. A second body of either function here would undo or break theirs.
--
-- Multiplayer Phase 1 moves these reads to the standings tables. Its read switch must replace
-- the body of multiplayer_season_ranking below, not the one of 0130.

begin;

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
  season_ends_at timestamptz,
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text,
  series text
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
  select combined.*, loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key,
    case when series_state.drawn then coalesce(assignments.series, 'D') end as series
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

create table public.weekend_league_ranking_cache (
  event_id text primary key references public.weekend_league_events(id) on delete cascade,
  ranking jsonb not null,
  refreshed_at timestamptz not null
);
alter table public.weekend_league_ranking_cache enable row level security;
revoke all on public.weekend_league_ranking_cache from public, anon, authenticated;
grant all on public.weekend_league_ranking_cache to service_role;

create function public.weekend_league_ranking_cached(p_event_id text)
returns table (
  rank bigint,
  user_id uuid,
  display_name text,
  total_points bigint,
  titles bigint,
  rooms_played bigint,
  is_member boolean,
  is_patron boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settled_at timestamptz;
  v_ranking jsonb;
  v_refreshed_at timestamptz;
  v_final boolean;
  v_store boolean;
  v_now timestamptz := clock_timestamp();
begin
  select event.settled_at into v_settled_at
  from public.weekend_league_events event
  where event.id = p_event_id;
  -- An unknown edition has no ranking, and no cache row can point at it.
  if not found then return; end if;

  select cache.ranking, cache.refreshed_at into v_ranking, v_refreshed_at
  from public.weekend_league_ranking_cache cache
  where cache.event_id = p_event_id;

  -- Rows computed after the settlement are final: the settlement waits for every room of the
  -- edition. Ten minutes still pick up a result that is corrected afterwards. Any other row is the
  -- ranking of an edition in progress.
  v_final := v_settled_at is not null and v_refreshed_at >= v_settled_at;
  if v_ranking is null
    or v_refreshed_at <= v_now - (case when v_final then interval '10 minutes' else interval '15 seconds' end)
  then
    -- The rows are stored only under the lock of the edition, which a rename or a deletion of a
    -- result of the edition holds until it commits (forget_weekend_league_ranking_cache below).
    -- Without it, rows scored just before that commit would be stored just after it, with the old
    -- name, for up to 10 minutes. A call that does not get the lock never waits: it answers the
    -- rows it scored and stores nothing.
    v_store := pg_try_advisory_xact_lock(hashtextextended('weekend-league-ranking-cache:' || p_event_id, 0));

    select coalesce(jsonb_agg(jsonb_build_object(
      'rank', live.rank,
      'user_id', live.user_id,
      'display_name', live.display_name,
      'total_points', live.total_points,
      'titles', live.titles,
      'rooms_played', live.rooms_played
    ) order by live.rank), '[]'::jsonb)
    into v_ranking
    from public.weekend_league_ranking(p_event_id) live;

    -- Two calls that find the rows too old at the same moment both score the edition, and only
    -- the one that holds the lock stores its rows.
    if v_store then
      insert into public.weekend_league_ranking_cache (event_id, ranking, refreshed_at)
      values (p_event_id, v_ranking, clock_timestamp())
      on conflict (event_id) do update
        set ranking = excluded.ranking, refreshed_at = excluded.refreshed_at;
    end if;
  end if;

  return query
  select stored.rank, stored.user_id, stored.display_name, stored.total_points, stored.titles,
    stored.rooms_played,
    coalesce(public.is_member(account), false),
    coalesce(public.is_patron(account), false)
  from jsonb_to_recordset(v_ranking) as stored(
    rank bigint, user_id uuid, display_name text, total_points bigint, titles bigint, rooms_played bigint
  )
  left join public.profiles account on account.id = stored.user_id
  order by stored.rank;
end;
$$;

revoke all on function public.weekend_league_ranking_cached(text) from public, anon, authenticated;
grant execute on function public.weekend_league_ranking_cached(text) to service_role;

-- A result of an edition that changes its name or its player, or that is deleted, takes the stored
-- ranking of that edition with it. The lock is the one weekend_league_ranking_cached stores under:
-- taken here before the delete and held until this transaction commits, it waits for a scoring that
-- is being stored (and then deletes its row) and keeps a scoring that starts before the commit from
-- being stored.
create function public.forget_weekend_league_ranking_cache()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('weekend-league-ranking-cache:' || old.weekend_event_id, 0));
  delete from public.weekend_league_ranking_cache cache where cache.event_id = old.weekend_event_id;
  return null;
end;
$$;

revoke all on function public.forget_weekend_league_ranking_cache() from public, anon, authenticated;

create trigger forget_weekend_league_ranking_cache_on_rename
  after update of display_name, user_id on public.multiplayer_results
  for each row
  when (old.weekend_event_id is not null
    and (old.display_name is distinct from new.display_name or old.user_id is distinct from new.user_id))
  execute function public.forget_weekend_league_ranking_cache();

create trigger forget_weekend_league_ranking_cache_on_delete
  after delete on public.multiplayer_results
  for each row
  when (old.weekend_event_id is not null)
  execute function public.forget_weekend_league_ranking_cache();

commit;
