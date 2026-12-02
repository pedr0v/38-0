\set ON_ERROR_STOP on
-- Room entrances (0217). club_update accepts exactly the list of public.club_entrances(): an active
-- Patrono saves each of them, a member or a free account saves none but "none", an unknown name is
-- refused for everyone, and an entrance saved while Patrono stays stored but stops showing when the
-- Patrono ends. Runs as postgres inside one rolled-back transaction.
begin;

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

do $$
declare
  u uuid := '00000000-0000-4000-8000-000000021701';
  entrance text;
  result jsonb;
  refused boolean;
begin
  perform pg_temp.assert_true(
    public.club_entrances() = array['none','whistle','flare','banner','fireworks','confetti','tifo','drums','floodlights']::text[],
    'club entrances: the list, in the order of CLUB_ENTRANCES');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.club_entrances()', 'execute')
      and not has_function_privilege('authenticated', 'public.club_entrances()', 'execute'),
    'club entrances: the list is read by club_update only');

  insert into auth.users(id, email) values (u, 'club-entrances@example.invalid');
  insert into public.profiles(id, display_name, paid) values (u, 'EntranceTester', false)
    on conflict (id) do update set paid = false;
  perform set_config('request.jwt.claim.sub', u::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);

  -- A free account and a member save no entrance but "none".
  foreach entrance in array array['confetti', 'tifo', 'drums', 'floodlights'] loop
    refused := false;
    begin
      perform public.club_update('entrance-tester', '', 'classic', jsonb_build_object('entrance', entrance), 'none');
    exception when insufficient_privilege then refused := true; end;
    perform pg_temp.assert_true(refused, 'club entrances: a free account cannot save ' || entrance);
  end loop;
  update public.profiles set paid = true, paid_until = now() + interval '1 month' where id = u;
  foreach entrance in array array['confetti', 'tifo', 'drums', 'floodlights'] loop
    refused := false;
    begin
      perform public.club_update('entrance-tester', '', 'classic', jsonb_build_object('entrance', entrance), 'none');
    exception when insufficient_privilege then refused := true; end;
    perform pg_temp.assert_true(refused, 'club entrances: a member cannot save ' || entrance);
  end loop;
  result := public.club_update('entrance-tester', '', 'classic', '{"entrance":"none"}', 'none');
  perform pg_temp.assert_true(result#>>'{club_identity,entrance}' = 'none', 'club entrances: a member saves "none"');

  -- An active Patrono saves every entrance of the list.
  update public.profiles set patron_until = now() + interval '1 month' where id = u;
  foreach entrance in array public.club_entrances() loop
    result := public.club_update('entrance-tester', '', 'classic', jsonb_build_object('entrance', entrance), 'none');
    perform pg_temp.assert_true(result#>>'{club_identity,entrance}' = entrance, 'club entrances: a Patrono saves ' || entrance);
  end loop;

  -- A name outside the list is refused, for a Patrono too.
  refused := false;
  begin
    perform public.club_update('entrance-tester', '', 'classic', '{"entrance":"laser"}', 'none');
  exception when sqlstate '22023' then refused := true; end;
  perform pg_temp.assert_true(refused, 'club entrances: an unknown entrance is refused');

  -- The Patrono ends: the saved entrance stays stored but no longer shows.
  result := public.club_update('entrance-tester', '', 'classic', '{"entrance":"floodlights"}', 'none');
  update public.profiles set patron_until = now() - interval '1 day' where id = u;
  perform pg_temp.assert_true(
    (select p.club_identity->>'entrance' = 'floodlights' and public.club_identity_visible(p)->>'entrance' = 'none'
       from public.profiles p where p.id = u),
    'club entrances: an ended Patrono keeps the saved entrance, hidden');
end;
$$;

rollback;
