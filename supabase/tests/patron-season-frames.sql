\set ON_ERROR_STOP on
-- Patrono season frames (0218). An account that is an active Patrono at any moment of a season gets
-- every frame of that season's set, once, and keeps them after the Patrono ends. Nothing before the
-- season starts or after it ends, nothing for a member, a free account or a Patrono whose clock ended
-- before the season. The season rollover job grants the accounts already Patrono when the season
-- starts; a profile write grants an account that becomes Patrono during it.
-- The clock of the award is public.patron_season_frames_season_at: this test swaps its body for a
-- fixed season and puts the migration's definition back before the rollback.
begin;

do $$ begin perform set_config('request.jwt.claims', '{"role":"service_role"}', true); end $$;

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'db:verify assertion failed: %', p_name using errcode = 'P0001';
  end if;
end;
$$;

-- The season the award sees, whatever the real clock says. Null: no season.
create function pg_temp.season(p_season integer)
returns void
language plpgsql
as $fn$
begin
  execute format(
    $f$create or replace function public.patron_season_frames_season_at(p_at timestamptz)
    returns integer language sql stable set search_path = '' as $b$ select %s::integer $b$ $f$,
    coalesce(p_season::text, 'null'));
end;
$fn$;

-- The season frames an account owns, in the order of the set.
create function pg_temp.frames(p_user uuid)
returns text[]
language sql
as $$
  select coalesce(array_agg(award.medal_key order by frame.season_number, frame.position), '{}')
  from public.multiplayer_medal_awards award
  join public.patron_season_frames frame on frame.medal_key = award.medal_key
  where award.user_id = p_user;
$$;

create function pg_temp.patron(p_user uuid, p_until timestamptz)
returns void
language sql
as $$
  update public.profiles set paid = true, paid_until = null, patron_until = p_until where id = p_user;
$$;

create temporary table saved_season_at as
select pg_get_functiondef('public.patron_season_frames_season_at(timestamptz)'::regprocedure) as definition;

-- 1. The calendar: season 7 starts at 00:00 of 30 November 2026 in Brasília and lasts 21 days.
do $$
begin
  perform pg_temp.assert_true(public.patron_season_frames_season_at('2026-11-30T02:59:59.999999Z') = 6, 'the last instant before 30/11 00:00 in Brasília is season 6');
  perform pg_temp.assert_true(public.patron_season_frames_season_at('2026-11-30T03:00:00Z') = 7, 'season 7 starts at 30/11 00:00 in Brasília');
  perform pg_temp.assert_true(public.patron_season_frames_season_at('2026-12-21T02:59:59Z') = 7, 'season 7 runs to 21/12 00:00 in Brasília');
  perform pg_temp.assert_true(public.patron_season_frames_season_at('2026-12-21T03:00:00Z') = 8, 'season 8 follows season 7');
  perform pg_temp.assert_true(
    (select array_agg(medal_key order by position) from public.patron_season_frames where season_number = 7)
      = array['patron_s7_listrada', 'patron_s7_faixa', 'patron_s7_aros'],
    'season 7 has its three frames, in order');
  perform pg_temp.assert_true(not exists (select 1 from public.patron_season_frames where season_number < 7), 'no set for seasons 1-6');
end;
$$;

-- 2. Grants: only the server awards; the client reads the season in progress.
do $$
begin
  perform pg_temp.assert_true(not has_function_privilege('authenticated', 'public.award_patron_season_frames(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.award_patron_season_frames(uuid)', 'execute'), 'no client role awards season frames');
  perform pg_temp.assert_true(not has_function_privilege('authenticated', 'public.patron_season_frames_season_at(timestamptz)', 'execute'), 'the season clock is server-only');
  perform pg_temp.assert_true(has_function_privilege('authenticated', 'public.patron_season_frame_window()', 'execute')
    and not has_function_privilege('anon', 'public.patron_season_frame_window()', 'execute'), 'a signed-in player reads the season frames window');
  perform pg_temp.assert_true(not has_table_privilege('authenticated', 'public.patron_season_frames', 'select')
    and not has_table_privilege('authenticated', 'public.patron_season_frames', 'insert'), 'the client never touches the sets table');
end;
$$;

-- Season 6, before the set: every account is created and dressed with no frame written.
select pg_temp.season(6);

insert into auth.users (id, email)
select ('00000000-0000-4000-8000-000000218' || lpad(n::text, 3, '0'))::uuid, 'patron-season-' || n || '@example.invalid'
from generate_series(1, 8) n;
update public.profiles set paid = false, paid_until = null, patron_until = null
where id::text like '00000000-0000-4000-8000-000000218%';

-- 1 Patrono through the season start; 2 member; 3 free; 4 Patrono that ended before the season;
-- 5 becomes Patrono during the season; 6 another Patrono through the start; 7 becomes Patrono only
-- after the season; 8 Patrono whose member clock ended (not an active Patrono).
do $$
begin
  perform pg_temp.patron('00000000-0000-4000-8000-000000218001', now() + interval '40 days');
  update public.profiles set paid = true, paid_until = now() + interval '30 days' where id = '00000000-0000-4000-8000-000000218002';
  perform pg_temp.patron('00000000-0000-4000-8000-000000218004', now() - interval '1 day');
  perform pg_temp.patron('00000000-0000-4000-8000-000000218006', public.membership_lifetime_until());
  update public.profiles set paid = true, paid_until = now() - interval '1 hour', patron_until = now() + interval '10 days'
  where id = '00000000-0000-4000-8000-000000218008';
  perform pg_temp.assert_true(
    not exists (select 1 from public.multiplayer_medal_awards where medal_key like 'patron\_s%' and user_id::text like '00000000-0000-4000-8000-000000218%'),
    'nothing is granted before the season starts, also to a Patrono');
  perform pg_temp.assert_true(public.award_patron_season_frames(null) = 0, 'the award before the season writes nothing');
  perform pg_temp.assert_true(public.patron_season_frame_window() = '{"season_number": 6, "medal_keys": []}'::jsonb,
    'before the season the editor gets no frames to show');
end;
$$;

-- 3. The season starts: the rollover job grants every account already Patrono, once.
select pg_temp.season(7);
do $$
declare
  v_set text[] := array['patron_s7_listrada', 'patron_s7_faixa', 'patron_s7_aros'];
  v_before integer;
begin
  perform pg_temp.assert_true(public.patron_season_frame_window() = jsonb_build_object('season_number', 7, 'medal_keys', to_jsonb(v_set)),
    'during season 7 the editor gets its three frames');
  perform public.roll_multiplayer_season_series();
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218001') = v_set, 'the season start grants a Patrono the three frames');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218006') = v_set, 'the season start grants every Patrono, a lifetime one too');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218002') = '{}', 'a member does not earn the season frames');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218003') = '{}', 'a free account does not earn the season frames');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218004') = '{}', 'a Patrono that ended before the season does not earn them');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218008') = '{}', 'a Patrono clock without an active membership earns nothing');
  perform pg_temp.assert_true(
    (select bool_and(award.final_rank is null and award.season_key = 'patron-season-7')
     from public.multiplayer_medal_awards award where award.user_id = '00000000-0000-4000-8000-000000218001' and award.medal_key like 'patron\_s7\_%'),
    'a season frame is a rankless medal of season 7');

  v_before := (select count(*) from public.multiplayer_medal_awards);
  perform pg_temp.assert_true(public.award_patron_season_frames(null) = 0, 'a second award writes nothing');
  perform public.roll_multiplayer_season_series();
  perform pg_temp.assert_true((select count(*) from public.multiplayer_medal_awards) = v_before, 'the next rollover runs write nothing');
end;
$$;

-- 4. Becoming Patrono during the season: the profile write grants the frames at once; a renewal adds
-- nothing.
do $$
declare
  v_set text[] := array['patron_s7_listrada', 'patron_s7_faixa', 'patron_s7_aros'];
begin
  perform pg_temp.patron('00000000-0000-4000-8000-000000218005', now() + interval '30 days');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218005') = v_set, 'becoming Patrono during the season grants the three frames');
  perform pg_temp.patron('00000000-0000-4000-8000-000000218005', now() + interval '60 days');
  perform pg_temp.assert_true(
    (select count(*) from public.multiplayer_medal_awards where user_id = '00000000-0000-4000-8000-000000218005') = 3,
    'a renewal during the season keeps one of each frame');
  update public.profiles set paid_until = now() + interval '5 days' where id = '00000000-0000-4000-8000-000000218002';
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218002') = '{}', 'a member renewal grants no season frame');
end;
$$;

-- 5. The frames stay after the Patrono ends, and the owner still wears one.
do $$
declare
  v_award uuid;
begin
  perform pg_temp.patron('00000000-0000-4000-8000-000000218001', now() - interval '1 minute');
  update public.profiles set paid = false where id = '00000000-0000-4000-8000-000000218001';
  perform pg_temp.assert_true(
    pg_temp.frames('00000000-0000-4000-8000-000000218001') = array['patron_s7_listrada', 'patron_s7_faixa', 'patron_s7_aros'],
    'the frames stay after the Patrono ends');
  select id into v_award from public.multiplayer_medal_awards
  where user_id = '00000000-0000-4000-8000-000000218001' and medal_key = 'patron_s7_faixa';
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000218001","role":"authenticated"}', true);
  perform pg_temp.assert_true(public.multiplayer_equip_medal(v_award), 'a former Patrono equips a season frame');
  perform pg_temp.assert_true(
    (select equipped_frame_key from public._multiplayer_profile_row('00000000-0000-4000-8000-000000218001')) = 'patron_s7_faixa',
    'the profile shows the season frame of a free account');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
end;
$$;

-- 6. After the season: season 8 has no set, so a new Patrono earns nothing, and season 7 cannot be
-- earned any more.
select pg_temp.season(8);
do $$
begin
  perform pg_temp.patron('00000000-0000-4000-8000-000000218007', now() + interval '30 days');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218007') = '{}', 'a Patrono after the season does not earn its frames');
  perform pg_temp.assert_true(public.award_patron_season_frames(null) = 0, 'a season without a set awards nothing');
  perform pg_temp.assert_true(public.patron_season_frame_window() = '{"season_number": 8, "medal_keys": []}'::jsonb,
    'a season without a set shows no frames');
end;
$$;

-- 7. A later season with its own set: the rows are the whole change. The Patronos of that season
-- get its frames, and keep the earlier ones.
do $$
begin
  insert into public.patron_season_frames (medal_key, season_number, position) values ('patron_s8_teste', 8, 1);
  perform public.roll_multiplayer_season_series();
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218005') = array['patron_s7_listrada', 'patron_s7_faixa', 'patron_s7_aros', 'patron_s8_teste'],
    'a Patrono of two seasons collects both sets');
  perform pg_temp.assert_true(pg_temp.frames('00000000-0000-4000-8000-000000218007') = array['patron_s8_teste'],
    'a Patrono of the later season gets only its set');
  perform pg_temp.assert_true(
    (select season_key from public.multiplayer_medal_awards where user_id = '00000000-0000-4000-8000-000000218007') = 'patron-season-8',
    'a frame of season 8 is a medal of season 8');
end;
$$;

-- The season clock goes back to the migration's definition.
do $$
begin
  execute (select definition from saved_season_at);
  perform pg_temp.assert_true(
    pg_get_functiondef('public.patron_season_frames_season_at(timestamptz)'::regprocedure) = (select definition from saved_season_at),
    'the season clock is the migration''s again');
end;
$$;

rollback;
