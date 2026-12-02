\set ON_ERROR_STOP on
begin;

create function pg_temp.assert_milestone(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'seasonal milestone upgrades: %', label; end if;
end $$;

create function pg_temp.milestone_user(n integer) returns uuid language sql immutable as $$
  select ('a0259000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.milestone_room(n integer) returns uuid language sql immutable as $$
  select ('a0259aaa-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.milestone_result(player integer, room integer, goals integer, started timestamptz) returns void language sql as $$
  insert into public.multiplayer_results (user_id, room_id, room_code, display_name, competition,
    season_started_at, created_at, gf, wins, final_rank, human_count, engine_version, server_verified)
  values (pg_temp.milestone_user(player), pg_temp.milestone_room(room), 'DBPROMO',
    'DB promo ' || player, 'worldcup', started, '2026-12-21 03:40Z', goals, 0, 2, 4, 2, true)
  on conflict (room_id, user_id) do nothing
$$;

insert into auth.users (id, email)
select pg_temp.milestone_user(n), 'db-promo-' || n || '@test.local' from generate_series(1, 4) n;

-- Result commits after the T7→T8 boundary; the room's origin is still T7.
select pg_temp.milestone_result(1, 1, 5276, '2026-12-21 02:50Z');
select pg_temp.assert_milestone((select array_agg(medal_key order by medal_key) = array['milestone_goals_gold']
    and bool_and(source_season_number = 7 and source_room_id = pg_temp.milestone_room(1))
  from public.multiplayer_medal_awards where user_id = pg_temp.milestone_user(1)
    and season_key = 'season-milestones'), 'a single jump issues only Gold, with the late room origin');

-- History issued before the upgrade, including a same-tier duplicate and an unrelated Passport award.
insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, awarded_at, source_season_number)
values (pg_temp.milestone_user(2), 'milestone_goals_bronze', 'career-milestones', '2026-11-01Z', null),
       (pg_temp.milestone_user(2), 'milestone_goals_bronze', 'season-milestones', '2026-11-30Z', 7),
       (pg_temp.milestone_user(2), 'milestone_goals_silver', 'season-milestones', '2026-11-30Z', 7),
       (pg_temp.milestone_user(2), 'pass_s7_bronze', 'pass-season-7', '2026-11-30Z', null),
       (pg_temp.milestone_user(3), 'milestone_titles_silver', 'career-milestones', '2026-11-01Z', null);
insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, patron_frame_key)
select user_id, id, 'patron', 'patron_aurora' from public.multiplayer_medal_awards
where user_id = pg_temp.milestone_user(2) and season_key = 'career-milestones';
update public.profiles set paid = true, paid_until = now() + interval '3 days', patron_until = now() + interval '3 days',
  club_identity = '{"hideFrame":true,"featuredMedalKey":"milestone_goals_bronze"}'
where id = pg_temp.milestone_user(2);
create temp table promo_awards_before as select * from public.multiplayer_medal_awards;
-- "No frame" is the club's choice (club_identity.hideFrame). The public profile row has never
-- answered it (0087 to 0244): it keeps the frame of the loadout, and club_profile and the two
-- loadout reads are the ones that answer 'none'.
create temp table promo_hidden_frame_before as
select equipped_frame_key from public._multiplayer_profile_row(pg_temp.milestone_user(2));
select pg_temp.assert_milestone((select equipped_frame_key = 'patron_aurora' from promo_hidden_frame_before),
  'the profile row of a hidden frame names the Patron frame of the loadout');

-- @migration 0262_seasonal_milestone_upgrades.sql

select pg_temp.assert_milestone(not exists (select * from promo_awards_before except select * from public.multiplayer_medal_awards),
  'historical awards including IDs and origin stay intact');
select pg_temp.assert_milestone((select l.frame_key = 'patron' and l.patron_frame_key = 'patron_aurora'
    and a.medal_key = 'milestone_goals_silver' and p.club_identity @> '{"hideFrame":true,"featuredMedalKey":"milestone_goals_silver"}'
  from public.multiplayer_medal_loadouts l join public.profiles p on p.id = l.user_id
  join public.multiplayer_medal_awards a on a.id = l.award_id where l.user_id = pg_temp.milestone_user(2)),
  'replay upgrades the reserve and feature without changing the Patron or hidden choice');

select pg_temp.milestone_result(3, 3, 200, '2026-12-21 03:01Z');
insert into public.multiplayer_medal_loadouts(user_id, award_id, frame_key)
select user_id, id, 'medal' from public.multiplayer_medal_awards
where user_id = pg_temp.milestone_user(3) and medal_key = 'milestone_goals_bronze';
select pg_temp.milestone_result(3, 4, 700, '2026-12-21 03:20Z');
select pg_temp.assert_milestone((select equipped_frame_key = 'milestone_goals_silver'
  from public.mp_api_player_loadout(pg_temp.milestone_user(3))), 'Bronze upgrades to Silver on the equipped frame');
select pg_temp.milestone_result(3, 5, 4376, '2026-12-21 03:30Z');
select pg_temp.milestone_result(3, 5, 4376, '2026-12-21 03:30Z');
select pg_temp.assert_milestone((select goals = 5276 and rooms = 3 from public.multiplayer_season_milestones
  where user_id = pg_temp.milestone_user(3) and season_number = 8), 'duplicate room does not count twice');
select pg_temp.assert_milestone((select equipped_frame_key = 'milestone_goals_gold'
  from public.multiplayer_player_loadout(pg_temp.milestone_user(3))), 'Silver upgrades to Gold for rankings');
select pg_temp.assert_milestone((select equipped_frame_key = 'none' and equipped_medal_key = 'milestone_goals_silver'
  from public.mp_api_player_loadout(pg_temp.milestone_user(2))), 'hidden frame stays hidden');
select pg_temp.assert_milestone((select row_frame.equipped_frame_key = before.equipped_frame_key
    and row_frame.equipped_medal_key = 'milestone_goals_silver'
  from public._multiplayer_profile_row(pg_temp.milestone_user(2)) row_frame, promo_hidden_frame_before before),
  'the public profile row of a hidden frame keeps its frame key, never none');

-- Crossing Bronze in T8 must not re-issue it after the T7 direct jump to Gold.
select pg_temp.milestone_result(1, 2, 200, '2026-12-21 03:01Z');
select pg_temp.assert_milestone((select count(*) = 1 from public.multiplayer_medal_awards
  where user_id = pg_temp.milestone_user(1) and season_key = 'season-milestones'), 'no cross-season downgrade or reissue');

do $$
declare
  v_user uuid := pg_temp.milestone_user(3);
  v_old uuid;
  v_winner uuid;
  v_foreign uuid;
  v_slug text;
  v_room_gold uuid := pg_temp.milestone_room(5);
  v_room_silver uuid := pg_temp.milestone_room(4);
  v_other_room uuid := pg_temp.milestone_room(1);
  v_awards jsonb;
  v_profile jsonb;
  v_equipped jsonb;
  v_collection jsonb;
  v_previous_room jsonb;
  v_other jsonb;
  v_legacy_ok boolean;
  v_foreign_ok boolean;
  v_stale_refused boolean := false;
begin
  select id into strict v_old from public.multiplayer_medal_awards where user_id = v_user and medal_key = 'milestone_goals_bronze';
  select id into strict v_winner from public.multiplayer_medal_awards where user_id = v_user and medal_key = 'milestone_goals_gold';
  select id into strict v_foreign from public.multiplayer_medal_awards where user_id = pg_temp.milestone_user(1) and medal_key = 'milestone_goals_gold';
  select multiplayer_slug into v_slug from public.profiles where id = v_user;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_legacy_ok := public.multiplayer_equip_medal(v_old);
  v_foreign_ok := public.multiplayer_equip_medal(v_foreign);
  begin
    perform public.multiplayer_equip_achievement_frame(v_old);
  exception when insufficient_privilege then
    v_stale_refused := true;
  end;
  v_equipped := public.multiplayer_equip_achievement_frame(v_winner);
  v_profile := public.club_update(v_slug, '', 'classic', '{}', 'medal:' || v_old::text, v_old);
  v_awards := public.multiplayer_achievements(v_room_gold);
  v_previous_room := public.multiplayer_achievements(v_room_silver);
  v_other := public.multiplayer_achievements(v_other_room);
  select jsonb_agg(to_jsonb(m)) into v_collection from public.multiplayer_my_medals() m;
  reset role;
  perform pg_temp.assert_milestone(v_legacy_ok and not v_foreign_ok and v_stale_refused and v_equipped->>'award_id' = v_winner::text
    and v_profile->>'equipped_frame_key' = 'milestone_goals_gold'
    and v_profile->>'featured_medal_key' = 'milestone_goals_gold', 'stale own IDs resolve, foreign IDs cannot equip, including legacy callers');
  perform pg_temp.assert_milestone(v_awards->>'result_recorded' = 'true'
    and v_awards->'awards' @> '[{"medal_key":"milestone_goals_gold","source_season_number":8}]'
    and v_previous_room->'awards' = '[]'::jsonb
    and v_other @> '{"result_recorded":false,"awards":[]}', 'post-game notices only announce the winner in its own room and account');
  perform pg_temp.assert_milestone(v_collection @> '[{"medal_key":"milestone_goals_gold","source_season_number":8},
      {"medal_key":"milestone_titles_silver","source_season_number":null}]'
    and jsonb_array_length(v_collection) = 2 and jsonb_array_length(v_profile->'medals') = 2,
    'collection and profile retain independent categories, not superseded levels or invented origins');
end;
$$;

-- "No frame" in the customizer, then the equip of an installed client (multiplayer_equip_medal),
-- which leaves the choice set. A visitor's profile read keeps the frame of the medal, as before
-- this migration; the club profile and the room and ranking loadouts still answer 'none'.
do $$
declare
  v_user uuid := pg_temp.milestone_user(3);
  v_winner uuid;
  v_slug text;
  v_equipped boolean;
  v_club jsonb;
  v_visitor jsonb;
  v_row jsonb;
begin
  select id into strict v_winner from public.multiplayer_medal_awards where user_id = v_user and medal_key = 'milestone_goals_gold';
  select multiplayer_slug into strict v_slug from public.profiles where id = v_user;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.club_update(v_slug, '', 'classic', '{}', 'none');
  v_equipped := public.multiplayer_equip_medal(v_winner);
  v_club := public.club_profile(v_slug);
  reset role;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  select to_jsonb(profile_row) into strict v_visitor from public.multiplayer_public_profile(v_slug) profile_row;
  reset role;
  select to_jsonb(profile_row) into strict v_row from public._multiplayer_profile_row(v_user) profile_row;
  perform pg_temp.assert_milestone(v_equipped
    and (select club_identity->>'hideFrame' = 'true' from public.profiles where id = v_user)
    and (select frame_key = 'medal' and award_id = v_winner from public.multiplayer_medal_loadouts where user_id = v_user),
    'fixture: the legacy equip leaves the No frame choice set');
  perform pg_temp.assert_milestone(v_visitor->>'equipped_frame_key' = 'milestone_goals_gold'
    and v_visitor->>'equipped_medal_key' = 'milestone_goals_gold'
    and v_row->>'equipped_frame_key' = 'milestone_goals_gold',
    'a visitor reads the medal frame of a hidden frame in the public profile, never none');
  perform pg_temp.assert_milestone(v_club->>'equipped_frame_key' = 'none'
    and v_club->'club_identity'->>'hideFrame' = 'true'
    and (select equipped_frame_key = 'none' from public.multiplayer_player_loadout(v_user))
    and (select equipped_frame_key = 'none' from public.mp_api_player_loadout(v_user)),
    'the club profile and the loadout reads still answer the No frame choice');
end;
$$;

-- The old room query's first 30 history rows contained 28 independent awards
-- and two more recent, superseded levels. Neither winner reached the client.
insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank, awarded_at, source_season_number)
values (pg_temp.milestone_user(4), 'milestone_goals_bronze', 'career-milestones', null, '2026-12-23Z', null),
       (pg_temp.milestone_user(4), 'milestone_goals_bronze', 'season-milestones', null, '2026-12-22Z', 8),
       (pg_temp.milestone_user(4), 'milestone_goals_silver', 'season-milestones', null, '2026-12-01Z', 7),
       (pg_temp.milestone_user(4), 'milestone_wins_gold', 'career-milestones', null, '2026-11-01Z', null),
       (pg_temp.milestone_user(4), 'pass_s7_silver', 'pass-season-7', null, '2026-10-01Z', null);
insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank, awarded_at)
select pg_temp.milestone_user(4), 'pass_s7_bronze', 'room-fixture-' || n, 3, '2026-12-24Z'::timestamptz + n * interval '1 second'
from generate_series(1, 28) n;
insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key)
select user_id, id, 'medal' from public.multiplayer_medal_awards
where user_id = pg_temp.milestone_user(4) and medal_key = 'milestone_goals_silver';

do $$
declare
  v_user uuid := pg_temp.milestone_user(4);
  v_silver uuid;
  v_historical uuid;
  v_room_medals jsonb;
  v_rpc constant text := 'public.multiplayer_room_player_medals(uuid)';
begin
  select id into strict v_silver from public.multiplayer_medal_awards where user_id = v_user and medal_key = 'milestone_goals_silver';
  select id into strict v_historical from public.multiplayer_medal_awards where user_id = v_user and medal_key = 'milestone_wins_gold';
  perform pg_temp.assert_milestone(not has_function_privilege('anon', v_rpc, 'EXECUTE')
    and not has_function_privilege('authenticated', v_rpc, 'EXECUTE'), 'room gallery is available only to the server');
  set local role service_role;
  select jsonb_agg(to_jsonb(m) order by m.awarded_at desc, m.id) into v_room_medals from public.multiplayer_room_player_medals(v_user) m;
  reset role;
  perform pg_temp.assert_milestone(jsonb_array_length(v_room_medals) = 30
    and not v_room_medals @> '[{"medal_key":"milestone_goals_bronze"}]'
    and v_room_medals->28 @> jsonb_build_object('id', v_silver, 'medal_key', 'milestone_goals_silver',
      'season_key', 'season-milestones', 'source_season_number', 7, 'final_rank', null, 'equipped', true)
    and v_room_medals->29 @> jsonb_build_object('id', v_historical, 'medal_key', 'milestone_wins_gold',
      'season_key', 'career-milestones', 'source_season_number', null, 'equipped', false)
    and v_room_medals->0 @> '{"medal_key":"pass_s7_bronze","final_rank":3}',
    'room gallery limits the projected winners, preserves actual or null origin and retains other medals');
  perform pg_temp.assert_milestone((select count(*) = 33 from public.multiplayer_medal_awards where user_id = v_user),
    'room gallery does not modify award history');
end;
$$;

rollback;
