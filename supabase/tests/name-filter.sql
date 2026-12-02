\set ON_ERROR_STOP on
-- Name filter (0235). A write of profiles.club_identity that changes the club name, the initials
-- or the stadium to a refused text raises 'name-not-allowed:<field>', through club_update (the RPC
-- of the browser) or any other path. A text that does not change is never read, so what is stored
-- stays until the player edits it. The comparison of public.name_not_allowed with the TypeScript
-- filter on thousands of names is the "name filter parity" step of scripts/verify-migrations.mjs.
-- Runs as postgres inside one rolled-back transaction.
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

-- What club_update answers to a save of these club texts: null when it saves, or the SQLSTATE and
-- the message of the refusal.
create function pg_temp.club_save(p_identity jsonb)
returns text
language plpgsql
as $$
begin
  perform public.club_update('name-filter-tester', '', 'classic', p_identity, 'none');
  return null;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end;
$$;

do $$
declare
  u uuid := '00000000-0000-4000-8000-000000023501';
  v_name text;
  v_stored jsonb;
begin
  -- The filter itself, on the examples of the card.
  foreach v_name in array array['porra', 'PORRA', 'p.o.r.r.a', 'p0rr4', 'P0RR@', 'pórrá', 'pooorra', 'porrra', 'porra10',
    'Puta', 'put@', 'pu ta', 'Cu', 'FDP', '$hit', 'f u c k', 'Mierda', 'e5tupr4dor', 'Maricas',
    'p0rr', 'P0RR', 'Porr FC', 'p0rr10', 'merd', 'Boquete', 'Crioulos', 'KRL FC',
    'PutasDasBolas', 'NVPuta', 'estupradordedavi', 'niggerfc', 'Hitlerzinho', 'leofilhodaputa'] loop
    perform pg_temp.assert_true(public.name_not_allowed(v_name), 'name filter: refuses ' || v_name);
  end loop;
  foreach v_name in array array['Cuiabá', 'Curitiba', 'Scunthorpe United', 'Ponta Porã', 'Maricá', 'Piranhas', 'Carajás',
    'Marica', 'MARICA', 'Marica FC', 'Enver Marić', 'Bost', 'put', 'p o r r', 'CU Micaelense', 'Trà Cú', 'Puțu cu Salcie',
    'Alto Boquete', 'Conceição das Crioulas', 'São Miguel dos Macacos',
    'Ass. Atlética Ponte Preta', 'S.C.U.', 'Bucetta', 'Sexta 10', 'kkkkkk', 'Zé Pequeno',
    'Internazionale', 'Aviador', 'Şehitler', 'Fodé Sylla', 'FCPorto', 'Disputa'] loop
    perform pg_temp.assert_true(not public.name_not_allowed(v_name), 'name filter: lets pass ' || v_name);
  end loop;
  perform pg_temp.assert_true(
    public.name_not_allowed(null) is false and public.name_not_allowed('') is false,
    'name filter: no text is not a refused text');

  perform pg_temp.assert_true(
    (select bool_and(not has_function_privilege(r.role, f.name, 'execute'))
       from unnest(array['anon', 'authenticated']) as r(role),
            unnest(array['public.name_not_allowed(text)', 'public.name_filter_form(text)',
              'public.name_filter_pattern()', 'public.profiles_refuse_disallowed_club_texts()']) as f(name)),
    'name filter: the browser roles execute none of its functions');
  perform pg_temp.assert_true(
    (select count(*) = 1 from pg_trigger
      where tgrelid = 'public.profiles'::regclass and tgname = 'refuse_disallowed_club_texts' and not tgisinternal),
    'name filter: one trigger on profiles');

  insert into auth.users(id, email) values (u, 'name-filter@example.invalid');
  insert into public.profiles(id, display_name, paid) values (u, 'NameFilterTester', false)
    on conflict (id) do update set paid = false;
  perform set_config('request.jwt.claim.sub', u::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);

  -- The club name is free for every account. A clean one is saved.
  perform pg_temp.assert_true(pg_temp.club_save('{"clubName":"Cuiabá EC"}') is null, 'name filter: a clean club name is saved');
  perform pg_temp.assert_true(pg_temp.club_save('{"clubName":"Maricá FC"}') is null, 'name filter: Maricá FC is saved');
  perform pg_temp.assert_true(pg_temp.club_save('{"clubName":"Marica FC"}') is null, 'name filter: Marica FC, without the accent, is saved');
  perform pg_temp.assert_true(pg_temp.club_save('{"clubName":"Scunthorpe United"}') is null, 'name filter: Scunthorpe United is saved');

  -- A refused one is not, in any of its spellings, and the stored name stays.
  foreach v_name in array array['Porra FC', 'P0RR@ FC', 'P0RR FC', 'p.o.r.r.a', 'Pooorra', 'Real Puta', 'CU', 'Shit United 10'] loop
    perform pg_temp.assert_true(
      pg_temp.club_save(jsonb_build_object('clubName', v_name)) = '22023 name-not-allowed:clubName',
      'name filter: club_update refuses the club name ' || v_name);
  end loop;
  perform pg_temp.assert_true(
    (select club_identity->>'clubName' = 'Scunthorpe United' from public.profiles where id = u),
    'name filter: a refused save leaves the stored club name');

  -- Initials and stadium are of the Patrono, and pass the same filter.
  update public.profiles set paid = true, paid_until = now() + interval '1 month', patron_until = now() + interval '1 month' where id = u;
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"Scunthorpe United","initials":"cu"}') = '22023 name-not-allowed:initials',
    'name filter: club_update refuses the initials CU');
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"Scunthorpe United","initials":"FDP"}') = '22023 name-not-allowed:initials',
    'name filter: club_update refuses the initials FDP');
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"Scunthorpe United","initials":"SUFC","stadium":"Arena Caralho"}') = '22023 name-not-allowed:stadium',
    'name filter: club_update refuses the stadium');
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"Scunthorpe United","initials":"SUFC","stadium":"Glanford Park"}') is null,
    'name filter: clean initials and stadium are saved');
  perform pg_temp.assert_true(
    (select club_identity->>'initials' = 'SUFC' and club_identity->>'stadium' = 'Glanford Park' from public.profiles where id = u),
    'name filter: the clean texts are stored');

  -- A name stored before the filter existed.
  alter table public.profiles disable trigger refuse_disallowed_club_texts;
  update public.profiles
     set club_identity = club_identity || '{"clubName":"Porra FC","initials":"CU","stadium":"Arena Caralho"}'::jsonb
   where id = u;
  alter table public.profiles enable trigger refuse_disallowed_club_texts;
  select club_identity into v_stored from public.profiles where id = u;

  -- It stays through a save that does not touch it (colors, crest), and through other writes.
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"Porra FC","initials":"CU","stadium":"Arena Caralho","primary":"#112233","shape":"round"}') is null,
    'name filter: a save of colors keeps the stored texts');
  perform pg_temp.assert_true(
    (select club_identity->>'clubName' = 'Porra FC' and club_identity->>'primary' = '#112233' from public.profiles where id = u),
    'name filter: the colors are saved next to the stored name');
  update public.profiles set paid_until = now() + interval '2 months', display_name = 'NameFilterTester2' where id = u;
  update public.profiles set club_identity = club_identity where id = u;
  perform pg_temp.assert_true(
    (select club_identity->>'clubName' = 'Porra FC' and display_name = 'NameFilterTester2' from public.profiles where id = u),
    'name filter: billing and nickname writes do not reach the trigger');

  -- Editing one text is judged on that text only.
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"Porra FC","initials":"CU","stadium":"Arena Merda","primary":"#112233","shape":"round"}') = '22023 name-not-allowed:stadium',
    'name filter: a stored text edited to another refused one is refused');
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"Porra FC","initials":"CU","stadium":"Arena Pantanal","primary":"#112233","shape":"round"}') is null,
    'name filter: one text is cleaned while the other stored ones stay');
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"Porra FC","initials":"CU","stadium":"Arena Caralho","primary":"#112233","shape":"round"}') = '22023 name-not-allowed:stadium',
    'name filter: a cleaned text does not go back to the refused one');
  -- Only the case changes: it is a new text.
  perform pg_temp.assert_true(
    pg_temp.club_save('{"clubName":"PORRA FC","initials":"CU","stadium":"Arena Pantanal","primary":"#112233","shape":"round"}') = '22023 name-not-allowed:clubName',
    'name filter: the stored name in another case is a new name');

  -- The moderation reset (0234) empties the three texts: an empty text passes.
  update public.profiles
     set club_identity = club_identity || '{"clubName":"","initials":"","stadium":""}'::jsonb
   where id = u;
  perform pg_temp.assert_true(
    (select club_identity->>'clubName' = '' and club_identity->>'initials' = '' from public.profiles where id = u),
    'name filter: the texts can be emptied');

  -- Any writer is held, not only club_update: a direct write and an insert.
  begin
    update public.profiles set club_identity = club_identity || '{"clubName":"Merda FC"}'::jsonb where id = u;
    perform pg_temp.assert_true(false, 'name filter: a direct write of a refused name is refused');
  exception when sqlstate '22023' then
    perform pg_temp.assert_true(sqlerrm = 'name-not-allowed:clubName', 'name filter: the direct write names the field');
  end;
  delete from public.profiles where id = u;
  begin
    insert into public.profiles(id, club_identity) values (u, '{"clubName":"Merda FC"}');
    perform pg_temp.assert_true(false, 'name filter: an insert with a refused name is refused');
  exception when sqlstate '22023' then
    perform pg_temp.assert_true(sqlerrm = 'name-not-allowed:clubName', 'name filter: the insert names the field');
  end;
  insert into public.profiles(id, club_identity) values (u, '{"clubName":"Cuiabá EC"}');
  perform pg_temp.assert_true(
    (select club_identity->>'clubName' = 'Cuiabá EC' from public.profiles where id = u),
    'name filter: an insert with a clean name is stored');
end;
$$;

rollback;
