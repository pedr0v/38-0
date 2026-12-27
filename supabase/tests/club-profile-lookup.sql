\set ON_ERROR_STOP on
-- club_profile finds the profile by an index and answers what it always did (0280). The body of 0145
-- is kept here as the reference: every case below is asked to both, and names the profile it expects.
begin;

create function pg_temp.assert_true(p_condition boolean, p_message text) returns void
language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'db:verify assertion failed: %', p_message;
  end if;
end;
$$;

create function pg_temp.club_profile_0145(p_slug text default null, p_user_key text default null) returns jsonb
language sql stable security definer set search_path = public as $$
 select to_jsonb(info) || jsonb_build_object(
   'club_identity', case when auth.uid()=p.id then p.club_identity else public.club_identity_visible(p) end,
   'equipped_frame_key',case when p.club_identity->>'hideFrame'='true' then 'none' else info.equipped_frame_key end,
   'featured_medal_key',p.club_identity->>'featuredMedalKey',
   'earned_titles',case when coalesce((info.current_season->>'passport_complete')::boolean,false) or exists(select 1 from public.multiplayer_season_ranking_snapshots s where s.user_id=p.id and s.passport_complete) then jsonb_build_array('passport_master') else '[]'::jsonb end)
 from public.profiles p cross join lateral public._multiplayer_profile_row(p.id) info
 where case when p_slug is not null then p.multiplayer_slug=public.normalize_multiplayer_slug(p_slug)
   when p_user_key is not null then p.user_key=p_user_key and p_user_key ~ '^[0-9a-f]{64}$'
   else p.id=auth.uid() end limit 1;
$$;

-- Null signs out.
create function pg_temp.sign_in(p_user uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', case when p_user is null then '{"role":"anon"}'
    else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
end;
$$;

-- The signature, the attributes and the grants of 0145.
do $$
declare
  v_function regprocedure := 'public.club_profile(text,text)';
begin
  perform pg_temp.assert_true((select count(*) from pg_proc where proname = 'club_profile' and pronamespace = 'public'::regnamespace) = 1,
    'club_profile has one signature');
  perform pg_temp.assert_true(
    pg_get_function_arguments(v_function) = 'p_slug text DEFAULT NULL::text, p_user_key text DEFAULT NULL::text'
      and pg_get_function_result(v_function) = 'jsonb', 'club_profile keeps its arguments and result');
  perform pg_temp.assert_true((select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=public']
      and p.proowner = (select c.relowner from pg_class c where c.oid = 'public.profiles'::regclass)
    from pg_proc p where p.oid = v_function), 'club_profile stays stable, security definer and with its search_path');
  perform pg_temp.assert_true(has_function_privilege('anon', v_function, 'EXECUTE')
    and has_function_privilege('authenticated', v_function, 'EXECUTE'), 'visitors and players can open a club page');
  perform pg_temp.assert_true(not exists (
    select 1 from pg_proc p cross join lateral aclexplode(p.proacl) a where p.oid = v_function and a.grantee = 0
  ), 'club_profile is not granted to public');
end;
$$;

-- 3,000 invented players, so that reading all of them is not the cheapest plan, and the ones of the
-- cases: 1 is a Patrono with a dressed club, 2 a free account with an accent in the name, 3 has no
-- slug, 4 has a user key that is not 64 hex digits, and 5 signs in and has no profile.
insert into auth.users (id, email)
select ('00000000-0000-4000-8000-' || lpad((365400000 + n)::text, 12, '0'))::uuid, 'club-lookup-' || n || '@test.local'
from generate_series(1, 3005) n;
insert into public.profiles (id, display_name)
select ('00000000-0000-4000-8000-' || lpad((365400000 + n)::text, 12, '0'))::uuid, 'Lookup ' || n
from generate_series(1, 3005) n
on conflict (id) do update set display_name = excluded.display_name;

update public.profiles set multiplayer_slug = 'lookup-club-one', paid = true, paid_until = now() + interval '1 month',
  patron_until = now() + interval '1 month', club_identity = '{"clubName":"Lookup FC","initials":"LFC","shape":"round","primary":"#123abc","secondary":"#ffffff","stadium":"Lookup Park","pitch":"circles","title":"legend","entrance":"flare","hideFrame":true}'
where id = '00000000-0000-4000-8000-000365400001';
-- A free account reads more of its own identity than the others do.
update public.profiles set multiplayer_slug = 's-o-lookup', club_identity = '{"clubName":"São Lookup","stadium":"Old Park","title":"legend"}'
where id = '00000000-0000-4000-8000-000365400002';
update public.profiles set multiplayer_slug = null where id = '00000000-0000-4000-8000-000365400003';
update public.profiles set user_key = 'lookup-not-hex' where id = '00000000-0000-4000-8000-000365400004';
delete from public.profiles where id = '00000000-0000-4000-8000-000365400005';

create temp table lookup_case (label text primary key, slug text, user_key text, expected uuid);
insert into lookup_case
select c.label, c.slug, c.user_key, c.expected::uuid
from (select user_key from public.profiles where id = '00000000-0000-4000-8000-000365400001') one,
  (select user_key from public.profiles where id = '00000000-0000-4000-8000-000365400003') three,
  lateral (values
    ('slug', 'lookup-club-one', null, '00000000-0000-4000-8000-000365400001'),
    ('slug in capitals', 'LOOKUP-Club-One', null, '00000000-0000-4000-8000-000365400001'),
    ('slug with spaces', '  lookup club   one ', null, '00000000-0000-4000-8000-000365400001'),
    ('slug with an accent', 'São Lookup', null, '00000000-0000-4000-8000-000365400002'),
    ('slug of nobody', 'lookup-club-nobody', null, null),
    ('empty slug', '', null, null),
    ('slug of spaces', '   ', null, null),
    ('slug that normalizes to null', '!!!', null, null),
    ('user key', null, one.user_key, '00000000-0000-4000-8000-000365400001'),
    ('user key of a profile without a slug', null, three.user_key, '00000000-0000-4000-8000-000365400003'),
    ('user key in capitals', null, upper(one.user_key), null),
    ('user key with a space', null, one.user_key || ' ', null),
    ('user key with a line break', null, one.user_key || E'\n', null),
    ('short user key', null, left(one.user_key, 63), null),
    ('empty user key', null, '', null),
    ('user key a profile has, not in hex', null, 'lookup-not-hex', null),
    ('user key of nobody', null, repeat('0', 64), null),
    ('slug and user key: the slug wins', 'lookup-club-one', three.user_key, '00000000-0000-4000-8000-000365400001'),
    ('slug of nobody and user key: no fall back', 'lookup-club-nobody', one.user_key, null),
    ('slug that normalizes to null and user key: no fall back', '!!!', one.user_key, null)
  ) as c(label, slug, user_key, expected);

-- Each case for a visitor, for the owners of the profiles and for an account without one.
do $$
declare
  c record;
  v_viewer uuid;
  v_own uuid;
  v_new jsonb;
  v_who text;
begin
  perform pg_temp.assert_true((select upper(user_key) <> user_key from public.profiles where id = '00000000-0000-4000-8000-000365400001'),
    'the user key of the fixture has a letter');
  foreach v_viewer in array array[null, '00000000-0000-4000-8000-000365400001', '00000000-0000-4000-8000-000365400002',
    '00000000-0000-4000-8000-000365400003', '00000000-0000-4000-8000-000365400005']::uuid[] loop
    perform pg_temp.sign_in(v_viewer);
    v_own := (select id from public.profiles where id = v_viewer);
    for c in select * from lookup_case union all select 'no argument', null, null, v_own loop
      v_who := format('%s, viewer %s', c.label, coalesce(right(v_viewer::text, 1), 'signed out'));
      v_new := public.club_profile(c.slug, c.user_key);
      perform pg_temp.assert_true(v_new is not distinct from pg_temp.club_profile_0145(c.slug, c.user_key), 'same answer as 0145: ' || v_who);
      perform pg_temp.assert_true((v_new is null) = (c.expected is null)
        and v_new->>'user_key' is not distinct from (select user_key from public.profiles where id = c.expected), 'the expected profile: ' || v_who);
    end loop;
  end loop;

  -- The owner reads the whole identity and the others the visible part.
  perform pg_temp.sign_in('00000000-0000-4000-8000-000365400002');
  perform pg_temp.assert_true(public.club_profile()#>>'{club_identity,stadium}' = 'Old Park'
    and (public.club_profile()->>'is_owner')::boolean, 'the owner reads the identity as saved');
  perform pg_temp.sign_in(null);
  perform pg_temp.assert_true(public.club_profile('s-o-lookup')#>>'{club_identity,stadium}' is null, 'a visitor does not');
  perform pg_temp.assert_true(public.club_profile('lookup-club-one')#>>'{club_identity,stadium}' = 'Lookup Park'
    and public.club_profile('lookup-club-one')->>'equipped_frame_key' = 'none', 'a visitor sees the club of a Patrono');
end;
$$;

-- The role of a visitor, not only its claims.
set local role anon;
do $$
begin
  if public.club_profile('lookup-club-one')->>'slug' is distinct from 'lookup-club-one' then
    raise exception 'db:verify assertion failed: anon opens a club page';
  end if;
end;
$$;
reset role;

-- No call may scan the profiles, whether it finds one or not. The same meter counts the scan of the
-- body of 0145, so a zero here is not a meter that stopped counting.
create function pg_temp.profile_reads(p_call text, p_slug text, p_user_key text, out scans bigint, out scanned bigint, out fetched bigint)
language plpgsql as $$
declare
  v_before record;
  v_after record;
begin
  select seq_scan, seq_tup_read, idx_tup_fetch into v_before from pg_stat_xact_user_tables where relid = 'public.profiles'::regclass;
  execute format('select %s($1, $2)', p_call) using p_slug, p_user_key;
  select seq_scan, seq_tup_read, idx_tup_fetch into v_after from pg_stat_xact_user_tables where relid = 'public.profiles'::regclass;
  scans := v_after.seq_scan - v_before.seq_scan;
  scanned := v_after.seq_tup_read - v_before.seq_tup_read;
  fetched := v_after.idx_tup_fetch - v_before.idx_tup_fetch;
end;
$$;

do $$
declare
  c record;
  r record;
begin
  perform pg_temp.sign_in('00000000-0000-4000-8000-000365400001');
  for c in select * from lookup_case union all select 'no argument', null, null, null loop
    select * into r from pg_temp.profile_reads('public.club_profile', c.slug, c.user_key);
    perform pg_temp.assert_true(r.scans = 0 and r.scanned = 0 and r.fetched <= 10,
      format('%s reads the profiles by index (%s scans, %s rows scanned, %s fetched)', c.label, r.scans, r.scanned, r.fetched));
  end loop;
  for c in select * from lookup_case where label in ('slug', 'user key', 'slug of nobody') union all select 'no argument', null, null, null loop
    select * into r from pg_temp.profile_reads('pg_temp.club_profile_0145', c.slug, c.user_key);
    perform pg_temp.assert_true(r.scans > 0, format('the meter sees the scan of 0145: %s (%s rows)', c.label, r.scanned));
  end loop;
end;
$$;

-- Saving the club page answers with the page of the player who saved it.
do $$
declare
  v_saved jsonb;
begin
  perform pg_temp.sign_in('00000000-0000-4000-8000-000365400001');
  v_saved := public.club_update('lookup-club-one', 'Lookup bio', 'gold', '{"clubName":"Lookup United","title":"legend"}', 'none');
  perform pg_temp.assert_true(v_saved is not distinct from pg_temp.club_profile_0145()
    and v_saved->>'slug' = 'lookup-club-one' and v_saved->>'bio' = 'Lookup bio'
    and v_saved#>>'{club_identity,clubName}' = 'Lookup United', 'club_update answers with the saved page');
end;
$$;

rollback;
