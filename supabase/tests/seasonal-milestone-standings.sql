\set ON_ERROR_STOP on
begin;

-- Identical standings fixtures exercise the combined bodies before either rollback.
-- Freeze only the caller's clock; the production season calendar still picks the window.
create or replace function public.multiplayer_current_season_window()
returns table (season_start timestamptz, season_end timestamptz, season_key text)
language sql stable set search_path = public as $$
  select w.season_start, w.season_end, w.season_key
  from public.multiplayer_season_window_at(current_setting('db_verify.milestone_clock')::timestamptz) w;
$$;

insert into auth.users (id, email)
values ('a0262fff-0000-4000-8000-000000000001', 'milestone-standings@test.local');
insert into public.multiplayer_season_standings
  (season_key, user_id, total_points, titles, rooms_played, families_played,
    passport_complete, display_name, is_member, formula_version, results_counted)
values ('2026-11-09', 'a0262fff-0000-4000-8000-000000000001', 62, 1, 4, 3, false, 'Standings fixture', false, 4, 4),
       ('2026-11-30', 'a0262fff-0000-4000-8000-000000000001', 73, 2, 5, 4, true, 'Standings fixture', false, 4, 5);

do $$
declare
  player constant uuid := 'a0262fff-0000-4000-8000-000000000001';
  slug text;
  season jsonb;
  result jsonb;
  refused boolean := false;
begin
  select multiplayer_slug into strict slug from public.profiles where id = player;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', player, 'role', 'authenticated')::text, true);

  perform set_config('db_verify.milestone_clock', '2026-11-27T15:00:00Z', true);
  select current_season into strict season from public._multiplayer_profile_row(player);
  if season->>'season_key' is distinct from '2026-11-09' or season->>'total_points' is distinct from '62' then
    raise exception '0262 standings regression: T6 profile must use its standings row';
  end if;
  set local role authenticated;
  begin
    perform public.club_update(slug, '', 'classic', '{"title":"passport_master"}', 'none');
  exception when insufficient_privilege then
    if sqlerrm <> 'club-title-not-earned' then raise; end if;
    refused := true;
  end;
  reset role;
  if not refused then raise exception '0262 standings regression: a future season cannot unlock the title'; end if;

  perform set_config('db_verify.milestone_clock', '2026-12-03T15:00:00Z', true);
  select current_season into strict season from public._multiplayer_profile_row(player);
  if season->>'season_key' is distinct from '2026-11-30' or season->>'total_points' is distinct from '73' then
    raise exception '0262 standings regression: T7 profile must use its standings row';
  end if;
  set local role authenticated;
  result := public.club_update(slug, '', 'classic', '{"title":"passport_master"}', 'none');
  reset role;
  if (select club_identity->>'title' from public.profiles where id = player) is distinct from 'passport_master'
    or result->'current_season'->>'total_points' is distinct from '73' then
    raise exception '0262 standings regression: a title earned in standings must be applied and return the T7 profile';
  end if;
end;
$$;
rollback;
