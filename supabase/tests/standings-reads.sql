\set ON_ERROR_STOP on
-- The read switch (migration 0244, issue #1 Phase 1). db:verify runs this after the migrations and
-- before the rollback file is applied. The answers themselves are compared with the old bodies,
-- on rooms settled by the writer, in tests/deno/readSwitchDb.ts.
begin;

-- The reads keep the grants they had right before the switch: db:verify checks that around the
-- migration itself (read-switch-before.sql / read-switch-after.sql). The new readers, the gate and
-- the tables stay internal.
do $$
declare
  v_signature text;
begin
  foreach v_signature in array array[
    'public.multiplayer_season_standings_rows(timestamptz,timestamptz,text,uuid)',
    'public.multiplayer_arena_standings_rows(timestamptz,timestamptz,text,uuid)',
    'public.multiplayer_standings_read_gate_check(timestamptz)'
  ] loop
    if has_function_privilege('anon', v_signature, 'EXECUTE')
      or has_function_privilege('authenticated', v_signature, 'EXECUTE')
      or not has_function_privilege('service_role', v_signature, 'EXECUTE') then
      raise exception 'db:verify assertion failed: grants of %', v_signature;
    end if;
  end loop;

  if exists (
    select 1
    from unnest(array[
      'public.multiplayer_room_settlements', 'public.multiplayer_season_standings',
      'public.multiplayer_season_family_standings', 'public.multiplayer_arena_standings',
      'public.multiplayer_user_daily_stats', 'public.multiplayer_competition_daily_standings',
      'public.weekend_league_standings', 'public.multiplayer_standings_read_gate'
    ]) as t(name)
    cross join unnest(array['anon', 'authenticated']) as r(role)
    where has_table_privilege(r.role, t.name, 'SELECT')
      or has_table_privilege(r.role, t.name, 'INSERT')
      or has_table_privilege(r.role, t.name, 'UPDATE')
      or has_table_privilege(r.role, t.name, 'DELETE')
  ) then
    raise exception 'db:verify assertion failed: a standings table is exposed to players';
  end if;
end;
$$;

-- No read scores results or reads a season cache any more: each reads its standings.
do $$
declare
  v_check record;
  v_definition text;
begin
  for v_check in
    select * from (values
      ('public.multiplayer_season_ranking(integer,uuid,integer)', 'public.multiplayer_season_standings_rows('),
      ('public.multiplayer_previous_season_ranking(integer,uuid,integer)', 'public.multiplayer_season_standings_rows('),
      ('public.multiplayer_daily_ranking(text,integer,uuid,integer)', 'public.multiplayer_arena_standings_rows('),
      ('public.multiplayer_daily_status(text)', 'public.multiplayer_arena_standings '),
      ('public.weekend_league_ranking(text)', 'public.weekend_league_standings'),
      ('public.multiplayer_competition_ranking(text,text,integer,uuid,integer)', 'public.multiplayer_competition_daily_standings'),
      ('public.multiplayer_goals_ranking(text,integer,uuid,integer)', 'public.multiplayer_user_daily_stats'),
      ('public.multiplayer_assists_ranking(text,integer,uuid,integer)', 'public.multiplayer_user_daily_stats'),
      ('public.multiplayer_passport_status()', 'public.multiplayer_season_family_standings'),
      ('public.multiplayer_series_table(text,integer,uuid)', 'public.multiplayer_season_standings_rows('),
      ('public._multiplayer_profile_row(uuid)', 'public.multiplayer_season_standings_rows('),
      ('public.club_update(text,text,text,jsonb,text,uuid)', 'public.multiplayer_season_standings ')
    ) as expected(signature, source)
  loop
    v_definition := pg_get_functiondef(v_check.signature::regprocedure);
    if position(v_check.source in v_definition) = 0 then
      raise exception 'db:verify assertion failed: % does not read %', v_check.signature, v_check.source;
    end if;
    if position('multiplayer_v4_result_score(' in v_definition) > 0
      or position('multiplayer_arena_result_score(' in v_definition) > 0
      or position('multiplayer_result_points(' in v_definition) > 0
      or position('multiplayer_family_portfolio(' in v_definition) > 0
      or position('multiplayer_season_portfolio_rows_for_users(' in v_definition) > 0
      or position('multiplayer_season_ranking_rows(' in v_definition) > 0
      or position('multiplayer_season_ranking_rows_for_window(' in v_definition) > 0
      or position('multiplayer_season_ranking_rows_cached(' in v_definition) > 0
      or position('multiplayer_arena_ranking_rows_for_window(' in v_definition) > 0
      or position('multiplayer_arena_status_rank(' in v_definition) > 0
      or position('multiplayer_profile_season_cache' in v_definition) > 0 then
      raise exception 'db:verify assertion failed: % still scores results or reads a season cache', v_check.signature;
    end if;
  end loop;
end;
$$;

-- A public profile and a club read their season from the standings and never rank the results.
insert into auth.users(id,email) values('00000000-0000-4000-8000-000000002431','standings-reads@test.local');
insert into public.profiles(id,display_name,multiplayer_slug)
values('00000000-0000-4000-8000-000000002431','Standings Reads','standings-reads')
on conflict(id) do update set display_name=excluded.display_name,multiplayer_slug=excluded.multiplayer_slug;
insert into public.multiplayer_season_standings(season_key,user_id,total_points,titles,rooms_played,families_played,
 passport_complete,display_name,is_member,formula_version,results_counted,passport_miles,passport_level,passport_all_competitions)
select season_key::date,'00000000-0000-4000-8000-000000002431',123,1,3,2,true,'Standings Reads',false,1,3,250,11,false
from public.multiplayer_current_season_window();

alter function public.multiplayer_season_ranking_rows() rename to standings_test_live_ranking;
create function public.multiplayer_season_ranking_rows()
returns table(user_id uuid) language plpgsql as $$
begin raise exception 'Profile tried to calculate the live ranking'; end $$;
alter function public.multiplayer_season_portfolio_rows_for_users(timestamptz,timestamptz,text,uuid[]) rename to standings_test_portfolio;
create function public.multiplayer_season_portfolio_rows_for_users(timestamptz,timestamptz,text,uuid[])
returns table(user_id uuid) language plpgsql as $$
begin raise exception 'Profile tried to score the results'; end $$;
delete from public.multiplayer_profile_season_cache;

do $$ declare row jsonb; expected_rank bigint; begin
 select ranking.rank into strict expected_rank
 from public.multiplayer_current_season_window() w
 cross join lateral public.multiplayer_season_standings_rows(w.season_start,w.season_end,w.season_key) ranking
 where ranking.user_id='00000000-0000-4000-8000-000000002431';
 select to_jsonb(p) into strict row from public.multiplayer_public_profile('standings-reads') p;
 if row->'current_season'->>'total_points' <> '123' then raise exception 'db:verify assertion failed: standings points missing'; end if;
 if (row->'current_season'->>'rank')::bigint <> expected_rank then raise exception 'db:verify assertion failed: profile rank missing'; end if;
 if row->'current_season'->>'passport_level' <> '11' or row->'current_season'->>'passport_miles' <> '250' then
  raise exception 'db:verify assertion failed: profile miles missing';
 end if;
 if row->'current_season' ? 'user_id' then raise exception 'db:verify assertion failed: profile season leaks the user id'; end if;
 select public.club_profile('standings-reads',null) into row;
 if (row->'current_season'->>'rank')::bigint <> expected_rank then raise exception 'db:verify assertion failed: club rank missing'; end if;
 update public.multiplayer_season_standings set season_key=date '2026-08-06'
  where user_id='00000000-0000-4000-8000-000000002431';
 select to_jsonb(p) into strict row from public.multiplayer_public_profile('standings-reads') p;
 if row->'current_season' <> 'null'::jsonb then raise exception 'db:verify assertion failed: another season leaked into the profile'; end if;
end $$;

rollback;
