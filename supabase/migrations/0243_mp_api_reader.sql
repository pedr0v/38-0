-- Multiplayer Phase 2 (issue #1): the database role of the mp-api read API.
--
-- mp-api (workers/mp-api) reads the season ranking straight from the standings that the settlement
-- writer keeps (0166), through Hyperdrive, with plain SQL. It connects as mp_api_reader, which can
-- read exactly what the ranking boards already show to anyone, and nothing else:
--   * multiplayer_season_standings: the board of the season in progress;
--   * multiplayer_season_ranking_snapshots: the board of a closed season;
--   * multiplayer_series_assignments: the série column of the board;
--   * mp_api_player_loadout(uuid): is_patron and the equipped frame and medal of a player, the three
--     columns multiplayer_season_ranking adds from profiles. The function is the only way in to
--     profiles: the role has no grant on that table (it holds e-mails, billing and push state).
-- The boards are anon RPCs today (multiplayer_season_ranking, multiplayer_previous_season_ranking,
-- multiplayer_series_table), so the role reads no column that is not public already.
--
-- The role is born NOLOGIN, read-only and with short timeouts. The first deploy of the read API
-- turns login on with a password that never enters git (workers/README.md, "Before the first
-- deploy"); until then nobody can connect as it. Every grant is explicit: no default privilege of
-- postgres names this role, so a table created later stays closed to it.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'mp_api_reader') then
    create role mp_api_reader nologin noinherit nocreatedb nocreaterole noreplication connection limit 20;
  end if;
end;
$$;

-- Session defaults of the role. They hold for every connection Hyperdrive opens as it.
-- default_transaction_read_only = on is only a default: the session can turn it off
-- (set default_transaction_read_only = off, begin read write). The boundary is the grants below,
-- which give the role no write.
alter role mp_api_reader set default_transaction_read_only = on;
alter role mp_api_reader set statement_timeout = '5s';
alter role mp_api_reader set idle_in_transaction_session_timeout = '10s';
alter role mp_api_reader set search_path = '';

grant usage on schema public to mp_api_reader;

grant select on table public.multiplayer_season_standings to mp_api_reader;
grant select on table public.multiplayer_season_ranking_snapshots to mp_api_reader;
grant select on table public.multiplayer_series_assignments to mp_api_reader;

-- The three tables keep RLS on with no other policy for this role: these let it read every row,
-- which is what the public boards show.
create policy mp_api_reader_select on public.multiplayer_season_standings
  for select to mp_api_reader using (true);
create policy mp_api_reader_select on public.multiplayer_season_ranking_snapshots
  for select to mp_api_reader using (true);
create policy mp_api_reader_select on public.multiplayer_series_assignments
  for select to mp_api_reader using (true);

-- multiplayer_player_loadout (0145) is SECURITY INVOKER and reads profiles, medal loadouts and
-- medal awards. This wrapper runs it as its owner, for one player at a time, and returns the same
-- three columns the boards return. The board pages are 20 rows; the read API calls it once per row.
create function public.mp_api_player_loadout(p_user_id uuid)
returns table (
  is_patron boolean,
  equipped_frame_key text,
  equipped_medal_key text
)
language sql
stable
security definer
set search_path = ''
as $$
  select loadout.is_patron, loadout.equipped_frame_key, loadout.equipped_medal_key
  from public.multiplayer_player_loadout(p_user_id) loadout;
$$;
revoke all on function public.mp_api_player_loadout(uuid) from public, anon, authenticated;
grant execute on function public.mp_api_player_loadout(uuid) to service_role, mp_api_reader;
