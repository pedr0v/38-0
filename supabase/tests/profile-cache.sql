\set ON_ERROR_STOP on
begin;
insert into auth.users(id,email) values('00000000-0000-4000-8000-000000001488','profile-cache@test.local');
insert into public.profiles(id,display_name,multiplayer_slug)
values('00000000-0000-4000-8000-000000001488','Cache Regression','cache-regression')
on conflict(id) do update set display_name=excluded.display_name,multiplayer_slug=excluded.multiplayer_slug;
insert into public.multiplayer_profile_season_cache(user_id,season_key,current_season,refreshed_at)
select '00000000-0000-4000-8000-000000001488',season_key,
 jsonb_build_object('rank',7,'total_points',123,'passport_complete',true,'season_key',season_key),now()
from public.multiplayer_current_season_window();

-- A public profile must still work if live ranking calculation fails.
alter function public.multiplayer_season_ranking_rows() rename to profile_test_live_ranking;
create function public.multiplayer_season_ranking_rows()
returns table(user_id uuid) language plpgsql as $$
begin raise exception 'Profile tried to calculate the live ranking'; end $$;
do $$ declare row jsonb; begin
 select to_jsonb(p) into strict row from public.multiplayer_public_profile('cache-regression') p;
 if row->'current_season'->>'total_points' <> '123' then raise exception 'Cached points missing'; end if;
 select public.club_profile('cache-regression',null) into row;
 if row->'current_season'->>'rank' <> '7' then raise exception 'Club rank missing'; end if;
 if not (row->'earned_titles' ? 'passport_master') then raise exception 'Earned title missing'; end if;
 if has_table_privilege('anon','public.multiplayer_profile_season_cache','SELECT') then raise exception 'Cache exposes user IDs'; end if;
 if has_function_privilege('authenticated','public.refresh_multiplayer_profile_season_cache()','EXECUTE') then raise exception 'Players can trigger ranking scans'; end if;
 update public.multiplayer_profile_season_cache set season_key='old-season';
 select to_jsonb(p) into strict row from public.multiplayer_public_profile('cache-regression') p;
 if row->'current_season' <> 'null'::jsonb then raise exception 'Previous season leaked'; end if;
end $$;
rollback;
