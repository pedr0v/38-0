\set ON_ERROR_STOP on
-- Club kits (0233). An active Patrono saves a shirt pattern and two colors; a member or a free account
-- gets club-patrons-only for anything but the stored or the default kit, and re-saving those passes;
-- an unknown pattern or a color outside #rrggbb is refused for everyone; club_identity_visible shows
-- the kit of an active Patrono only; the room entrances of 0217 still behave. Runs as postgres inside
-- one rolled-back transaction.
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
  u uuid := '00000000-0000-4000-8000-000000022601';
  kit text;
  bad jsonb;
  result jsonb;
  refused boolean;
  visible jsonb;
  stored jsonb;
  patron_kit constant jsonb := '{"kit":"sash","kitPrimary":"#8A302B","kitSecondary":"#ffffff"}';
begin
  perform pg_temp.assert_true(
    public.club_kits() = array['plain','stripes','hoops','sash','halves','sleeves']::text[],
    'club kits: the list, in the order of CLUB_KITS');
  perform pg_temp.assert_true(
    not has_function_privilege('anon', 'public.club_kits()', 'execute')
      and not has_function_privilege('authenticated', 'public.club_kits()', 'execute'),
    'club kits: the list is read by club_update only');

  insert into auth.users(id, email) values (u, 'club-kits@example.invalid');
  insert into public.profiles(id, display_name, paid) values (u, 'KitTester', false)
    on conflict (id) do update set paid = false;
  perform set_config('request.jwt.claim.sub', u::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);

  -- A free account: no pattern but plain, no color but the default; the default kit itself passes.
  foreach kit in array array['stripes', 'hoops', 'sash', 'halves', 'sleeves'] loop
    refused := false;
    begin
      perform public.club_update('kit-tester', '', 'classic', jsonb_build_object('kit', kit), 'none');
    exception when insufficient_privilege then refused := true; end;
    perform pg_temp.assert_true(refused, 'club kits: a free account cannot save ' || kit);
  end loop;
  foreach bad in array array['{"kitPrimary":"#8a302b"}', '{"kitSecondary":"#ffffff"}']::jsonb[] loop
    refused := false;
    begin
      perform public.club_update('kit-tester', '', 'classic', bad, 'none');
    exception when insufficient_privilege then refused := true; end;
    perform pg_temp.assert_true(refused, 'club kits: a free account cannot save the color ' || bad::text);
  end loop;
  result := public.club_update('kit-tester', '', 'classic', '{"kit":"plain","kitPrimary":"#245b3d","kitSecondary":"#f4ecd3"}', 'none');
  perform pg_temp.assert_true(result#>>'{club_identity,kit}' = 'plain', 'club kits: a free account re-saves the default kit');

  -- A member: the same.
  update public.profiles set paid = true, paid_until = now() + interval '1 month' where id = u;
  foreach kit in array array['stripes', 'hoops', 'sash', 'halves', 'sleeves'] loop
    refused := false;
    begin
      perform public.club_update('kit-tester', '', 'classic', jsonb_build_object('kit', kit), 'none');
    exception when insufficient_privilege then refused := true; end;
    perform pg_temp.assert_true(refused, 'club kits: a member cannot save ' || kit);
  end loop;
  refused := false;
  begin
    perform public.club_update('kit-tester', '', 'classic', '{"kitPrimary":"#8a302b"}', 'none');
  exception when insufficient_privilege then refused := true; end;
  perform pg_temp.assert_true(refused, 'club kits: a member cannot save a kit color');
  result := public.club_update('kit-tester', '', 'classic', '{}', 'none');
  perform pg_temp.assert_true(
    result->'club_identity' @> '{"kit":"plain","kitPrimary":"#245b3d","kitSecondary":"#f4ecd3"}',
    'club kits: a member without a kit stores the default one');

  -- An active Patrono saves every pattern and any #rrggbb color (stored lowercase).
  update public.profiles set patron_until = now() + interval '1 month' where id = u;
  foreach kit in array public.club_kits() loop
    result := public.club_update('kit-tester', '', 'classic', jsonb_build_object('kit', kit), 'none');
    perform pg_temp.assert_true(result#>>'{club_identity,kit}' = kit, 'club kits: a Patrono saves ' || kit);
  end loop;
  result := public.club_update('kit-tester', '', 'classic', patron_kit || '{"entrance":"drums"}', 'none');
  perform pg_temp.assert_true(
    result->'club_identity' @> '{"kit":"sash","kitPrimary":"#8a302b","kitSecondary":"#ffffff","entrance":"drums"}',
    'club kits: a Patrono saves a kit and its colors, lowercase, next to an entrance');
  perform pg_temp.assert_true(
    (select octet_length(p.club_identity::text) < 2500 from public.profiles p where p.id = u),
    'club kits: the identity stays under the 2500-byte check');
  perform pg_temp.assert_true(
    (select public.club_identity_visible(p) @> '{"kit":"sash","kitPrimary":"#8a302b","kitSecondary":"#ffffff"}' from public.profiles p where p.id = u),
    'club kits: everybody sees the kit of an active Patrono');

  -- An unknown pattern or a color outside #rrggbb is refused, for a Patrono too.
  foreach bad in array array['{"kit":"camo"}', '{"kit":"Stripes"}', '{"kitPrimary":"red"}', '{"kitPrimary":"#12345"}',
      '{"kitSecondary":"url(x)"}', '{"kitSecondary":"#1234567"}']::jsonb[] loop
    refused := false;
    begin
      perform public.club_update('kit-tester', '', 'classic', patron_kit || bad, 'none');
    exception when sqlstate '22023' then refused := true; end;
    perform pg_temp.assert_true(refused, 'club kits: invalid identity refused ' || bad::text);
  end loop;

  -- The Patrono ends while a member: the kit stays stored, everybody else sees the default, and the
  -- stored kit can be re-saved (the customizer sends it back) but not changed.
  update public.profiles set patron_until = now() - interval '1 day' where id = u;
  select p.club_identity, public.club_identity_visible(p) into stored, visible from public.profiles p where p.id = u;
  perform pg_temp.assert_true(stored @> '{"kit":"sash","kitPrimary":"#8a302b"}', 'club kits: an ended Patrono keeps the saved kit');
  perform pg_temp.assert_true(
    visible @> '{"kit":"plain","kitPrimary":"#245b3d","kitSecondary":"#f4ecd3","entrance":"none"}',
    'club kits: an ended Patrono''s kit is hidden from everybody else');
  result := public.club_update('kit-tester', 'still here', 'classic', patron_kit, 'none');
  perform pg_temp.assert_true(result#>>'{club_identity,kit}' = 'sash', 'club kits: a non-Patrono re-saves the stored kit');
  refused := false;
  begin
    perform public.club_update('kit-tester', '', 'classic', '{"kit":"halves","kitPrimary":"#8a302b","kitSecondary":"#ffffff"}', 'none');
  exception when insufficient_privilege then refused := true; end;
  perform pg_temp.assert_true(refused, 'club kits: a non-Patrono cannot change the stored kit');
  refused := false;
  begin
    perform public.club_update('kit-tester', '', 'classic', '{"kit":"sash","kitPrimary":"#253d66","kitSecondary":"#ffffff"}', 'none');
  exception when insufficient_privilege then refused := true; end;
  perform pg_temp.assert_true(refused, 'club kits: a non-Patrono cannot change a stored kit color');
  result := public.club_update('kit-tester', '', 'classic', '{}', 'none');
  perform pg_temp.assert_true(result#>>'{club_identity,kit}' = 'plain', 'club kits: a non-Patrono can go back to the default kit');

  -- Free again: the visible identity carries no kit, which the client reads as the default.
  update public.profiles set paid = false, paid_until = null where id = u;
  perform pg_temp.assert_true(
    (select coalesce(public.club_identity_visible(p)->>'kit', 'plain') = 'plain' from public.profiles p where p.id = u),
    'club kits: a free account shows no kit');

  -- The entrance rules of 0217 still hold in the re-created club_update.
  update public.profiles set paid = true, paid_until = now() + interval '1 month' where id = u;
  refused := false;
  begin
    perform public.club_update('kit-tester', '', 'classic', '{"entrance":"tifo"}', 'none');
  exception when insufficient_privilege then refused := true; end;
  perform pg_temp.assert_true(refused, 'club kits: a member still cannot save an entrance');
  update public.profiles set patron_until = now() + interval '1 month' where id = u;
  result := public.club_update('kit-tester', '', 'classic', '{"entrance":"floodlights"}', 'none');
  perform pg_temp.assert_true(result#>>'{club_identity,entrance}' = 'floodlights', 'club kits: a Patrono still saves an entrance');
  refused := false;
  begin
    perform public.club_update('kit-tester', '', 'classic', '{"entrance":"laser"}', 'none');
  exception when sqlstate '22023' then refused := true; end;
  perform pg_temp.assert_true(refused, 'club kits: an unknown entrance is still refused');
end;
$$;

rollback;
