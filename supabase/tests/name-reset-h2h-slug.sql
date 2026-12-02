\set ON_ERROR_STOP on
-- 0242: a name reset reaches the head-to-head, the profile address and the season ranking cache, and
-- works as postgres.
--
--   1. The backfill (the `@migration` line applies the migration again inside this transaction, on
--      the fixture): a head-to-head side whose name is the previous_name of a reset of that account
--      (any of its resets) gets the current name, on side A, on side B and on both sides of one
--      match; an old name the same account dropped by itself, and a name another account lost to a
--      reset, stay as they are. A refused slug moves to the address of the current name (with the
--      0087 suffix when another profile holds it). An account that was never reset keeps
--      everything. A second application writes nothing.
--   2. admin_reset_display_name run as postgres renames the head-to-head on both sides, moves the
--      profile to the address of the new name (the old one answers no profile) and renames
--      daily_challenge_scores without touching verified or the score. The season board and the
--      public profile, read right after it with no refresh of the cache, answer the new name: the
--      reset wrote it into the cache row of the account and left the rest of that row, its
--      refreshed_at and the row of another account as they were. It holds the lock of the refresh.
--   3. A browser role still cannot rename its daily score.
--   4. The reset of the club name leaves the address alone.
--   5. The reset run by the service role (the role of the Edge Functions) does the same.
--   6. The reset that goes through moderation_reset_name reaches the cache too, and a cache row
--      that is not a JSON object does not stop it.
begin;

create function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'name reset h2h slug: %', label;
  end if;
end;
$$;

create function pg_temp.slug_of(p_user uuid) returns text language sql as $$
  select multiplayer_slug from public.profiles where id = p_user
$$;

create function pg_temp.name_of(p_user uuid) returns text language sql as $$
  select display_name from public.profiles where id = p_user
$$;

-- 24100 opponent (lower id: user A of its match with 24101), 24101 reset by the function,
-- 24102 opponent (user B of its match with 24101, and the browser role of block 3), 24103 club reset,
-- 24104 reset before this migration, 24105 never reset, 24106 reset with an allowed slug that is the
-- address 24104 wants,
-- 24109 the admin.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000024100', 'opponent-low-0241@example.invalid'),
  ('00000000-0000-4000-8000-000000024101', 'target-0241@example.invalid'),
  ('00000000-0000-4000-8000-000000024102', 'opponent-high-0241@example.invalid'),
  ('00000000-0000-4000-8000-000000024103', 'club-0241@example.invalid'),
  ('00000000-0000-4000-8000-000000024104', 'old-reset-0241@example.invalid'),
  ('00000000-0000-4000-8000-000000024105', 'never-reset-0241@example.invalid'),
  ('00000000-0000-4000-8000-000000024106', 'slug-holder-0241@example.invalid'),
  ('00000000-0000-4000-8000-000000024109', 'admin-0241@example.invalid');

insert into public.profiles (id, display_name) values
  ('00000000-0000-4000-8000-000000024100', 'Rival Baixo 0241'),
  ('00000000-0000-4000-8000-000000024101', 'Porra FC 0241'),
  ('00000000-0000-4000-8000-000000024102', 'Rival Alto 0241'),
  ('00000000-0000-4000-8000-000000024103', 'Dono do Clube 0241'),
  ('00000000-0000-4000-8000-000000024104', 'JogadorA1B2C3D4E5F60241'),
  ('00000000-0000-4000-8000-000000024105', 'Caralho 0241'),
  ('00000000-0000-4000-8000-000000024106', 'Outro 0241'),
  ('00000000-0000-4000-8000-000000024109', 'Admin 0241')
on conflict (id) do update set display_name = excluded.display_name;

update public.profiles set multiplayer_slug = 'porra-fc-0241' where id = '00000000-0000-4000-8000-000000024101';
update public.profiles set multiplayer_slug = 'dono-do-clube-0241' where id = '00000000-0000-4000-8000-000000024103';
update public.profiles set multiplayer_slug = 'merda-0241' where id = '00000000-0000-4000-8000-000000024104';
update public.profiles set multiplayer_slug = 'caralho-velho-0241' where id = '00000000-0000-4000-8000-000000024105';
-- The address of 24104's current name is taken: the backfill gives it the -p2 one.
update public.profiles set multiplayer_slug = 'jogadora1b2c3d4e5f60241' where id = '00000000-0000-4000-8000-000000024106';
update public.profiles
set club_identity = jsonb_build_object(
  'clubName', 'Clube Feio 0241', 'initials', 'CFE', 'stadium', 'Arena 0241',
  'shape', 'round', 'primary', '#112233', 'secondary', '#445566', 'pitch', 'striped',
  'title', 'coach', 'entrance', 'none', 'hideFrame', false, 'featuredMedalKey', null)
where id = '00000000-0000-4000-8000-000000024103';

-- 24104 was reset twice before this migration: the old names stayed in its head-to-head. Before
-- them it was also 'Craque Antigo 0241', a name it changed by itself: that one was never reset.
insert into public.display_name_resets (user_id, actor_id, previous_name, replacement_name) values
  ('00000000-0000-4000-8000-000000024104', '00000000-0000-4000-8000-000000024109',
   'Bosta 0241', 'Jogador0000000000000241'),
  ('00000000-0000-4000-8000-000000024104', '00000000-0000-4000-8000-000000024109',
   'Merda 0241', 'JogadorA1B2C3D4E5F60241'),
-- 24106 was reset too, and its slug passes the filter: the backfill leaves it.
  ('00000000-0000-4000-8000-000000024106', '00000000-0000-4000-8000-000000024109',
   'Outro Velho 0241', 'Outro 0241');

create function pg_temp.add_match(p_fixture text, p_a uuid, p_b uuid, p_a_name text, p_b_name text)
returns void language sql as $$
  insert into public.multiplayer_head_to_head_matches (
    room_id, fixture_id, competition, round_number, user_a_id, user_b_id, user_a_key, user_b_key,
    user_a_display_name, user_b_display_name, user_a_goals, user_b_goals, winner_user_id, played_at
  )
  select '10000000-0000-4000-8000-000000024100', p_fixture, 'brasileirao2026', 1, p_a, p_b,
    a.user_key, b.user_key, p_a_name, p_b_name, 1, 0, p_a, now() - interval '1 day'
  from public.profiles a, public.profiles b
  where a.id = p_a and b.id = p_b
$$;

select pg_temp.add_match('old-a', '00000000-0000-4000-8000-000000024104', '00000000-0000-4000-8000-000000024105',
  'Merda 0241', 'Caralho antigo 0241');
select pg_temp.add_match('old-b', '00000000-0000-4000-8000-000000024100', '00000000-0000-4000-8000-000000024104',
  'Rival Baixo 0241', 'Merda 0241');
select pg_temp.add_match('never-a', '00000000-0000-4000-8000-000000024105', '00000000-0000-4000-8000-000000024106',
  'Caralho antigo 0241', 'Outro 0241');
-- Both sides of one match lost their name to a reset (24104 to its first one).
select pg_temp.add_match('both', '00000000-0000-4000-8000-000000024104', '00000000-0000-4000-8000-000000024106',
  'Bosta 0241', 'Outro Velho 0241');
-- 24104 under the name it changed by itself, and 24106 under a name only 24104 lost to a reset.
select pg_temp.add_match('legit-a', '00000000-0000-4000-8000-000000024104', '00000000-0000-4000-8000-000000024106',
  'Craque Antigo 0241', 'Merda 0241');
select pg_temp.add_match('legit-b', '00000000-0000-4000-8000-000000024100', '00000000-0000-4000-8000-000000024104',
  'Rival Baixo 0241', 'Craque Antigo 0241');
select pg_temp.add_match('reset-b', '00000000-0000-4000-8000-000000024100', '00000000-0000-4000-8000-000000024101',
  'Rival Baixo 0241', 'Porra FC 0241');
select pg_temp.add_match('reset-a', '00000000-0000-4000-8000-000000024101', '00000000-0000-4000-8000-000000024102',
  'Porra FC 0241', 'Rival Alto 0241');

-- Every UPDATE of a head-to-head row or a profile, counted: the second application writes nothing.
create temporary table name_reset_writes (tbl text not null, row_id uuid not null) on commit drop;
create function pg_temp.count_write() returns trigger language plpgsql as $$
begin
  insert into name_reset_writes (tbl, row_id) values (tg_table_name, new.id);
  return null;
end;
$$;
create trigger zz_count_name_reset_write
  after update on public.multiplayer_head_to_head_matches
  for each row execute function pg_temp.count_write();
create trigger zz_count_name_reset_write
  after update on public.profiles
  for each row execute function pg_temp.count_write();

-- 1. The backfill.
-- @migration 0242_name_reset_h2h_slug.sql

do $$
declare
  v_old constant uuid := '00000000-0000-4000-8000-000000024104';
  v_never constant uuid := '00000000-0000-4000-8000-000000024105';
begin
  perform pg_temp.check(
    (select user_a_display_name = 'JogadorA1B2C3D4E5F60241' and user_b_display_name = 'Caralho antigo 0241'
     from public.multiplayer_head_to_head_matches where fixture_id = 'old-a'),
    'the backfill renames side A of a reset account and leaves the account that was never reset');
  perform pg_temp.check(
    (select user_a_display_name = 'Rival Baixo 0241' and user_b_display_name = 'JogadorA1B2C3D4E5F60241'
     from public.multiplayer_head_to_head_matches where fixture_id = 'old-b'),
    'the backfill renames side B of a reset account and leaves the opponent');
  perform pg_temp.check(
    (select user_a_display_name = 'Caralho antigo 0241' and user_b_display_name = 'Outro 0241'
     from public.multiplayer_head_to_head_matches where fixture_id = 'never-a'),
    'the backfill leaves side A of an account that was never reset');
  perform pg_temp.check(
    (select user_a_display_name = 'JogadorA1B2C3D4E5F60241' and user_b_display_name = 'Outro 0241'
     from public.multiplayer_head_to_head_matches where fixture_id = 'both'),
    'the backfill renames both sides of a match, under the name of any reset of each account');
  perform pg_temp.check(
    (select user_a_display_name = 'Craque Antigo 0241' and user_b_display_name = 'Merda 0241'
     from public.multiplayer_head_to_head_matches where fixture_id = 'legit-a'),
    'the backfill leaves on side A an old name the account changed by itself, and on side B a name '
    'that only another account lost to a reset');
  perform pg_temp.check(
    (select user_a_display_name = 'Rival Baixo 0241' and user_b_display_name = 'Craque Antigo 0241'
     from public.multiplayer_head_to_head_matches where fixture_id = 'legit-b'),
    'the backfill leaves on side B an old name the account changed by itself');
  perform pg_temp.check(pg_temp.slug_of(v_old) = 'jogadora1b2c3d4e5f60241-p2',
    'the backfill moves a refused slug to the address of the current name, with the suffix when taken');
  perform pg_temp.check(pg_temp.slug_of('00000000-0000-4000-8000-000000024106') = 'jogadora1b2c3d4e5f60241',
    'the backfill leaves a reset account whose slug passes the filter');
  perform pg_temp.check(pg_temp.slug_of(v_never) = 'caralho-velho-0241',
    'the backfill leaves the slug of an account that was never reset');
  perform pg_temp.check(pg_temp.slug_of('00000000-0000-4000-8000-000000024101') = 'porra-fc-0241',
    'the backfill leaves the slug of an account that is not in display_name_resets');
  perform pg_temp.check(pg_temp.name_of(v_old) = 'JogadorA1B2C3D4E5F60241',
    'the backfill does not rename the profile');
end;
$$;

truncate name_reset_writes;

-- @migration 0242_name_reset_h2h_slug.sql

do $$
begin
  perform pg_temp.check((select count(*) from name_reset_writes) = 0,
    'the second application writes nothing');
end;
$$;

-- The counters are done: block 5 writes as the service role, which has nothing on a temp table.
drop trigger zz_count_name_reset_write on public.multiplayer_head_to_head_matches;
drop trigger zz_count_name_reset_write on public.profiles;

-- The address picker: the 0087 suffix, and the fallback of a name that makes no slug.
do $$
declare
  v_user constant uuid := '00000000-0000-4000-8000-000000024106';
begin
  update public.profiles set multiplayer_slug = 'nome-livre-0241-p2' where id = '00000000-0000-4000-8000-000000024105';
  update public.profiles set multiplayer_slug = 'nome-livre-0241' where id = '00000000-0000-4000-8000-000000024103';
  perform pg_temp.check(public.multiplayer_slug_from_name(v_user, 'Nome Livre 0241') = 'nome-livre-0241-p3',
    'the picker skips every taken suffix');
  perform pg_temp.check(
    public.multiplayer_slug_from_name('00000000-0000-4000-8000-000000024103', 'Nome Livre 0241') = 'nome-livre-0241',
    'the picker keeps the address the account itself holds');
  perform pg_temp.check(
    public.multiplayer_slug_from_name(v_user, '!!') = 'jogador-' || (select substr(user_key, 1, 6) from public.profiles where id = v_user),
    'a name with no slug gets the jogador-<key> address');
  update public.profiles set multiplayer_slug = 'caralho-velho-0241' where id = '00000000-0000-4000-8000-000000024105';
  update public.profiles set multiplayer_slug = 'dono-do-clube-0241' where id = '00000000-0000-4000-8000-000000024103';
  perform pg_temp.check(
    has_function_privilege('service_role', 'public.multiplayer_slug_from_name(uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.multiplayer_slug_from_name(uuid, text)', 'execute')
    and not has_function_privilege('anon', 'public.multiplayer_slug_from_name(uuid, text)', 'execute'),
    'only the service role calls the address picker');
  perform pg_temp.check(
    has_function_privilege('service_role', 'public.admin_reset_display_name(uuid, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.admin_reset_display_name(uuid, uuid)', 'execute')
    and not has_function_privilege('anon', 'public.admin_reset_display_name(uuid, uuid)', 'execute'),
    'only the service role calls the name reset');
end;
$$;

-- Daily scores of the reset account (verified) and of the browser account, written with the
-- triggers off: the fixture is not a submission.
alter table public.daily_challenge_scores disable trigger user;
insert into public.daily_challenge_scores (
  challenge_date, challenge_key, pool, daily_number, league, mode, user_id, display_name,
  points, wins, draws, losses, goal_difference, duel_side, verified, verify_note
) values
  (date '2026-11-01', '2026-11-01:br', 'br', (date '2026-11-01' - date '2026-06-16') + 1, 'brasileirao2026', 'roundRobin',
   '00000000-0000-4000-8000-000000024101', 'Porra FC 0241', 9, 3, 0, 1, 4, 'A', true, 'replay-ok'),
  (date '2026-11-01', '2026-11-01:br', 'br', (date '2026-11-01' - date '2026-06-16') + 1, 'brasileirao2026', 'roundRobin',
   '00000000-0000-4000-8000-000000024102', 'Rival Alto 0241', 7, 2, 1, 1, 2, 'B', true, 'replay-ok');
alter table public.daily_challenge_scores enable trigger user;

-- The season cache as a refresh left it three minutes ago: 24100 leads, 24101 and 24105 follow,
-- each with the name it had then. No refresh runs in this file: every read below is the stored row.
delete from public.multiplayer_profile_season_cache;
insert into public.multiplayer_profile_season_cache (user_id, season_key, current_season, refreshed_at)
select seat.user_id, season.season_key,
  jsonb_build_object('rank', seat.rank, 'display_name', seat.display_name, 'is_member', seat.rank = 2,
    'total_points', 100 - seat.rank * 10, 'titles', 3 - seat.rank, 'rooms_played', 4 + seat.rank,
    'families_played', seat.rank, 'passport_complete', seat.rank = 1, 'season_key', season.season_key,
    'season_ends_at', season.season_end, 'passport_miles', seat.rank * 1000, 'passport_level', seat.rank,
    'passport_all_competitions', seat.rank = 1),
  now() - interval '3 minutes'
from public.multiplayer_current_season_window() season
cross join (values
  ('00000000-0000-4000-8000-000000024100'::uuid, 1, 'Rival Baixo 0241'),
  ('00000000-0000-4000-8000-000000024101'::uuid, 2, 'Porra FC 0241'),
  ('00000000-0000-4000-8000-000000024105'::uuid, 3, 'Caralho 0241')
) as seat(user_id, rank, display_name);
-- A row that is not a JSON object, of another season (the board never reads it): block 6.
insert into public.multiplayer_profile_season_cache (user_id, season_key, current_season, refreshed_at)
values ('00000000-0000-4000-8000-000000024103', 'old-season-0241', '"not an object"'::jsonb,
  now() - interval '30 days');
create temporary table name_reset_cache_before on commit drop as
  select user_id, season_key, current_season, refreshed_at from public.multiplayer_profile_season_cache;

-- The cache rows of the accounts in p_renamed hold p_names (same order) and nothing else changed:
-- the other keys, the season, refreshed_at, the rows of every other account and the number of rows.
create function pg_temp.cache_only_renamed(p_renamed uuid[], p_names text[]) returns boolean
language sql as $$
  select count(*) = (select count(*) from name_reset_cache_before)
    and count(*) = (select count(*) from public.multiplayer_profile_season_cache)
    and bool_and(
      cache.season_key = before.season_key
      and cache.refreshed_at = before.refreshed_at
      and case
        when cache.user_id = any(p_renamed) then
          cache.current_season - 'display_name' = before.current_season - 'display_name'
          and cache.current_season ->> 'display_name' = p_names[array_position(p_renamed, cache.user_id)]
          and before.current_season ->> 'display_name' <> p_names[array_position(p_renamed, cache.user_id)]
        else cache.current_season = before.current_season
      end)
  from name_reset_cache_before before
  join public.multiplayer_profile_season_cache cache using (user_id)
$$;

create function pg_temp.board_name_of(p_user uuid) returns text language sql as $$
  select display_name from public.multiplayer_season_ranking(20, null, 0) where user_id = p_user
$$;

create function pg_temp.holds_cache_refresh_lock() returns boolean language sql as $$
  select exists (
    select 1 from pg_locks
    where locktype = 'advisory' and granted and pid = pg_backend_pid()
      and ((classid::bigint << 32) | objid::bigint) = hashtextextended('multiplayer-profile-season-cache', 0))
$$;

-- 2. The reset, run as postgres (no request claims).
select set_config('request.jwt.claims', '{}', true);

do $$
declare
  v_target constant uuid := '00000000-0000-4000-8000-000000024101';
  v_low constant uuid := '00000000-0000-4000-8000-000000024100';
  v_name text;
begin
  perform pg_temp.check(current_user = 'postgres' and coalesce(auth.role(), '') <> 'service_role',
    'block 2 runs as postgres, not as the service role');
  perform pg_temp.check(
    pg_temp.board_name_of(v_target) = 'Porra FC 0241' and pg_temp.board_name_of(v_low) = 'Rival Baixo 0241',
    'before the reset the season board answers the names of the cache');
  perform pg_temp.check(not pg_temp.holds_cache_refresh_lock(),
    'nothing holds the lock of the cache refresh before the reset');

  v_name := public.admin_reset_display_name(v_target, '00000000-0000-4000-8000-000000024109');

  -- No refresh of the cache between the reset and these reads.
  perform pg_temp.check(pg_temp.board_name_of(v_target) = v_name,
    'the season board answers the new name right after the reset, with no refresh of the cache');
  perform pg_temp.check(pg_temp.board_name_of(v_low) = 'Rival Baixo 0241',
    'the season board keeps the name of another account');
  perform pg_temp.check(
    (select string_agg(board.user_id::text || ':' || board.rank || ':' || board.total_points, ' ' order by board.rank)
     from public.multiplayer_season_ranking(20, null, 0) board)
    = v_low::text || ':1:90 ' || v_target::text || ':2:80 00000000-0000-4000-8000-000000024105:3:70',
    'the season board keeps the ranks and the points of the cache');
  perform pg_temp.check(pg_temp.cache_only_renamed(array[v_target], array[v_name]),
    'the reset changes only the name in the cache row of the account');
  perform pg_temp.check(
    (select current_season ->> 'display_name' = v_name and (current_season ->> 'rank')::integer = 2
     from public.multiplayer_public_profile(lower(v_name))),
    'the public profile answers the new name in its season row');
  perform pg_temp.check(pg_temp.holds_cache_refresh_lock(),
    'the reset holds the lock of the cache refresh until it commits');

  perform pg_temp.check(pg_temp.name_of(v_target) = v_name, 'the reset renames the profile');
  perform pg_temp.check(
    (select user_a_display_name = 'Rival Baixo 0241' and user_b_display_name = v_name
     from public.multiplayer_head_to_head_matches where fixture_id = 'reset-b'),
    'the reset renames side B of the head-to-head and leaves the opponent');
  perform pg_temp.check(
    (select user_a_display_name = v_name and user_b_display_name = 'Rival Alto 0241'
     from public.multiplayer_head_to_head_matches where fixture_id = 'reset-a'),
    'the reset renames side A of the head-to-head and leaves the opponent');
  perform pg_temp.check(pg_temp.slug_of(v_target) = lower(v_name),
    'the reset moves the profile to the address of the new name');
  perform pg_temp.check((select count(*) from public.multiplayer_public_profile('porra-fc-0241')) = 0,
    'the old address answers no profile');
  perform pg_temp.check((select count(*) from public.multiplayer_public_profile(lower(v_name))) = 1,
    'the new address answers the profile');
  perform pg_temp.check(
    (select display_name = v_name and verified is true and verify_note = 'replay-ok'
       and points = 9 and wins = 3 and losses = 1 and goal_difference = 4 and duel_side = 'A'
     from public.daily_challenge_scores where user_id = v_target and challenge_key = '2026-11-01:br'),
    'a reset as postgres renames the daily score and keeps verified and the score');
  perform pg_temp.check(
    (select count(*) = 1 from public.display_name_resets where user_id = v_target and replacement_name = v_name),
    'the reset keeps its display_name_resets row');
end;
$$;

-- postgres may rename a daily score, nothing else of it.
update public.daily_challenge_scores
set verified = false, verify_note = 'changed', is_member = true
where user_id = '00000000-0000-4000-8000-000000024101' and challenge_key = '2026-11-01:br';

do $$
begin
  perform pg_temp.check(
    (select verified is true and verify_note = 'replay-ok' and is_member is not true
     from public.daily_challenge_scores
     where user_id = '00000000-0000-4000-8000-000000024101' and challenge_key = '2026-11-01:br'),
    'postgres changes only the name of a daily score');
end;
$$;

-- 3. The browser role cannot rename its daily score. authenticated has no UPDATE on the table
-- (0036), and the trigger refuses the rename to any role but the service role, postgres and
-- supabase_admin: a probe role with UPDATE and no RLS gets its statement through and the name back.
select set_config('request.jwt.claims',
  '{"role":"authenticated","sub":"00000000-0000-4000-8000-000000024102"}', true);
create temporary table name_reset_browser (refused boolean not null) on commit drop;
grant insert on name_reset_browser to authenticated;
do $$
begin
  set local role authenticated;
  begin
    update public.daily_challenge_scores set display_name = 'Nome Novo 0241'
    where user_id = '00000000-0000-4000-8000-000000024102';
    insert into name_reset_browser values (false);
  exception when insufficient_privilege then
    insert into name_reset_browser values (true);
  end;
  reset role;
end;
$$;

create role name_reset_probe_0241 nologin bypassrls;
grant name_reset_probe_0241 to postgres;
grant select, update on public.daily_challenge_scores to name_reset_probe_0241;
grant execute on function public.daily_challenge_score_rank_value(
  integer, integer, integer, boolean, boolean, integer, integer, integer
) to name_reset_probe_0241;
set local role name_reset_probe_0241;
update public.daily_challenge_scores set display_name = 'Nome Novo 0241'
where user_id = '00000000-0000-4000-8000-000000024102';
reset role;
select set_config('request.jwt.claims', '{}', true);

do $$
begin
  perform pg_temp.check((select bool_and(refused) and count(*) = 1 from name_reset_browser),
    'authenticated cannot update a daily score');
  perform pg_temp.check(
    (select display_name = 'Rival Alto 0241' and verified is true
     from public.daily_challenge_scores
     where user_id = '00000000-0000-4000-8000-000000024102' and challenge_key = '2026-11-01:br'),
    'another role still cannot rename a daily score');
end;
$$;

-- 4. The reset of the club name leaves the address.
do $$
declare
  v_club constant uuid := '00000000-0000-4000-8000-000000024103';
begin
  perform public.moderation_reset_name(
    '00000000-0000-4000-8000-000000024109', true, 'admin-0241@example.invalid',
    'club_name', v_club, null, null);
  perform pg_temp.check(
    (select coalesce(club_identity ->> 'clubName', '') = '' from public.profiles where id = v_club),
    'the club reset empties the club name');
  perform pg_temp.check(pg_temp.slug_of(v_club) = 'dono-do-clube-0241',
    'the club reset leaves the address');
  perform pg_temp.check(pg_temp.name_of(v_club) = 'Dono do Clube 0241',
    'the club reset leaves the account name');
  perform pg_temp.check(
    pg_temp.cache_only_renamed(
      array['00000000-0000-4000-8000-000000024101'::uuid],
      array[pg_temp.name_of('00000000-0000-4000-8000-000000024101')]),
    'the club reset leaves the season cache');
end;
$$;

-- 5. The reset run by the service role, as admin_reset_display_name is security invoker: the role
-- needs the tables the reset writes, the season cache among them (0148 grants it).
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
do $$
declare
  v_target constant uuid := '00000000-0000-4000-8000-000000024105';
  v_first constant uuid := '00000000-0000-4000-8000-000000024101';
  v_role text;
  v_name text;
begin
  set local role service_role;
  v_role := current_user;
  v_name := public.admin_reset_display_name(v_target, '00000000-0000-4000-8000-000000024109');
  reset role;

  perform pg_temp.check(v_role = 'service_role', 'block 5 runs as the service role');
  perform pg_temp.check(pg_temp.name_of(v_target) = v_name and pg_temp.slug_of(v_target) = lower(v_name),
    'the reset by the service role renames the profile and moves its address');
  perform pg_temp.check(
    (select user_a_display_name = v_name from public.multiplayer_head_to_head_matches where fixture_id = 'never-a')
    and (select user_b_display_name = v_name from public.multiplayer_head_to_head_matches where fixture_id = 'old-a'),
    'the reset by the service role renames the head-to-head on both sides');
  perform pg_temp.check(pg_temp.board_name_of(v_target) = v_name,
    'the season board answers the name of a reset by the service role, with no refresh of the cache');
  perform pg_temp.check(
    pg_temp.cache_only_renamed(array[v_first, v_target], array[pg_temp.name_of(v_first), v_name]),
    'the reset by the service role changes only the name in the cache row of the account');
end;
$$;
select set_config('request.jwt.claims', '{}', true);

-- 6. The name reset of the panel and of a room goes through moderation_reset_name (security
-- definer). 24103 has a cache row that is not a JSON object: the reset goes through and leaves it.
do $$
declare
  v_club constant uuid := '00000000-0000-4000-8000-000000024103';
  v_low constant uuid := '00000000-0000-4000-8000-000000024100';
  v_first constant uuid := '00000000-0000-4000-8000-000000024101';
  v_second constant uuid := '00000000-0000-4000-8000-000000024105';
  v_answer jsonb;
begin
  v_answer := to_jsonb(public.moderation_reset_name(
    '00000000-0000-4000-8000-000000024109', true, 'admin-0241@example.invalid',
    'display_name', v_club, null, null));
  perform pg_temp.check(
    pg_temp.name_of(v_club) ~ '^Jogador[0-9A-F]{16}$' and pg_temp.slug_of(v_club) = lower(pg_temp.name_of(v_club)),
    'the name reset through moderation_reset_name renames the profile and moves its address');
  perform pg_temp.check(
    pg_temp.cache_only_renamed(array[v_first, v_second], array[pg_temp.name_of(v_first), pg_temp.name_of(v_second)]),
    'a cache row that is not an object stays as it is and does not stop the reset');

  v_answer := to_jsonb(public.moderation_reset_name(
    '00000000-0000-4000-8000-000000024109', true, 'admin-0241@example.invalid',
    'display_name', v_low, null, null));
  perform pg_temp.check(pg_temp.board_name_of(v_low) = pg_temp.name_of(v_low)
    and pg_temp.name_of(v_low) <> 'Rival Baixo 0241',
    'the season board answers the name of a reset through moderation_reset_name, with no refresh of the cache');
  perform pg_temp.check(
    pg_temp.cache_only_renamed(
      array[v_low, v_first, v_second],
      array[pg_temp.name_of(v_low), pg_temp.name_of(v_first), pg_temp.name_of(v_second)]),
    'the reset through moderation_reset_name changes only the name in the cache row of the account');
end;
$$;

rollback;
