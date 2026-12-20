\set ON_ERROR_STOP on
-- 0267: a signup whose default address ('jogador-' plus 6 hex chars of the user_key) is taken still
-- creates its profile.
--
--   1. The pair of accounts of #198 shares the default address jogador-f330ad: both signups go
--      through, the first keeps the 6-char address and the second takes 8 chars of its own key.
--      The address of the first does not move.
--   2. With the 6- to 16-char addresses of an account all taken, its signup gets the -p2 suffix,
--      and -p3 when -p2 is taken too. With only the 6- to 14-char ones taken, it gets 16 chars.
--   3. A signup with a free default address keeps the 6-char address, and a slug given in the
--      insert is kept as it is.
--   4. Inserting an existing profile again (on conflict do nothing) changes nothing.
--   5. The pair of #198 inserted in one statement, as the Deno suites do, goes through too.
begin;

create function pg_temp.check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'profile slug insert collision: %', label;
  end if;
end;
$$;

create function pg_temp.key_of(p_user uuid) returns text language sql as $$
  select encode(
    extensions.digest(convert_to('38-0:moderation:' || p_user::text, 'UTF8'), 'sha256'),
    'hex'
  )
$$;

create function pg_temp.slug_of(p_user uuid) returns text language sql as $$
  select multiplayer_slug from public.profiles where id = p_user
$$;

create function pg_temp.valid_slug(p_slug text) returns boolean language sql as $$
  select p_slug is not null
    and char_length(p_slug) between 3 and 48
    and p_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
$$;

-- 1. The pair of #198. Each signup is its own insert, as in production.
select pg_temp.check(
  substr(pg_temp.key_of('c9ef0580-774a-4f76-8b84-37465c8b3d2d'), 1, 6) = 'f330ad'
    and substr(pg_temp.key_of('16f58442-1587-4597-a7e7-83bf381c21a7'), 1, 6) = 'f330ad',
  'the two fixture accounts share the 6-char prefix'
);

insert into auth.users (id, email) values
  ('c9ef0580-774a-4f76-8b84-37465c8b3d2d', 'slug-collision-first@example.invalid');
insert into auth.users (id, email) values
  ('16f58442-1587-4597-a7e7-83bf381c21a7', 'slug-collision-second@example.invalid');

select pg_temp.check(
  pg_temp.slug_of('c9ef0580-774a-4f76-8b84-37465c8b3d2d') = 'jogador-f330ad',
  'the first signup keeps the 6-char address'
);
select pg_temp.check(
  pg_temp.slug_of('16f58442-1587-4597-a7e7-83bf381c21a7')
    = 'jogador-' || substr(pg_temp.key_of('16f58442-1587-4597-a7e7-83bf381c21a7'), 1, 8),
  'the second signup takes 8 chars of its own key'
);
select pg_temp.check(
  pg_temp.valid_slug(pg_temp.slug_of('16f58442-1587-4597-a7e7-83bf381c21a7')),
  'the second address is a valid slug'
);

-- 2. Every hex length of 26700 taken by other profiles.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000026701', 'slug-holder-6-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026702', 'slug-holder-8-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026703', 'slug-holder-10-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026704', 'slug-holder-12-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026705', 'slug-holder-14-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026706', 'slug-holder-16-0267@example.invalid');
update public.profiles
set multiplayer_slug = 'jogador-' || substr(
  pg_temp.key_of('00000000-0000-4000-8000-000000026700'),
  1,
  4 + 2 * (right(id::text, 1))::integer
)
where id between '00000000-0000-4000-8000-000000026701' and '00000000-0000-4000-8000-000000026706';

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000026700', 'slug-suffix-0267@example.invalid');
select pg_temp.check(
  pg_temp.slug_of('00000000-0000-4000-8000-000000026700')
    = 'jogador-' || substr(pg_temp.key_of('00000000-0000-4000-8000-000000026700'), 1, 6) || '-p2',
  'past 16 chars the signup gets the -p2 suffix'
);
select pg_temp.check(
  pg_temp.valid_slug(pg_temp.slug_of('00000000-0000-4000-8000-000000026700')),
  'the suffixed address is a valid slug'
);

-- 2b. The 6- to 16-char addresses of 26720 and its -p2 address taken: the suffix counts on to -p3.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000026721', 'slug-holder-6-p3-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026722', 'slug-holder-8-p3-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026723', 'slug-holder-10-p3-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026724', 'slug-holder-12-p3-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026725', 'slug-holder-14-p3-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026726', 'slug-holder-16-p3-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026727', 'slug-holder-p2-0267@example.invalid');
update public.profiles
set multiplayer_slug = 'jogador-' || substr(
  pg_temp.key_of('00000000-0000-4000-8000-000000026720'),
  1,
  4 + 2 * (right(id::text, 1))::integer
)
where id between '00000000-0000-4000-8000-000000026721' and '00000000-0000-4000-8000-000000026726';
update public.profiles
set multiplayer_slug = 'jogador-' || substr(pg_temp.key_of('00000000-0000-4000-8000-000000026720'), 1, 6) || '-p2'
where id = '00000000-0000-4000-8000-000000026727';

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000026720', 'slug-suffix-p3-0267@example.invalid');
select pg_temp.check(
  pg_temp.slug_of('00000000-0000-4000-8000-000000026720')
    = 'jogador-' || substr(pg_temp.key_of('00000000-0000-4000-8000-000000026720'), 1, 6) || '-p3',
  'with -p2 taken too the signup gets the -p3 suffix'
);

-- 2c. The 6- to 14-char addresses of 26730 taken and its 16-char one free: the signup takes 16 chars.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000026731', 'slug-holder-6-16-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026732', 'slug-holder-8-16-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026733', 'slug-holder-10-16-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026734', 'slug-holder-12-16-0267@example.invalid'),
  ('00000000-0000-4000-8000-000000026735', 'slug-holder-14-16-0267@example.invalid');
update public.profiles
set multiplayer_slug = 'jogador-' || substr(
  pg_temp.key_of('00000000-0000-4000-8000-000000026730'),
  1,
  4 + 2 * (right(id::text, 1))::integer
)
where id between '00000000-0000-4000-8000-000000026731' and '00000000-0000-4000-8000-000000026735';

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000026730', 'slug-sixteen-0267@example.invalid');
select pg_temp.check(
  pg_temp.slug_of('00000000-0000-4000-8000-000000026730')
    = 'jogador-' || substr(pg_temp.key_of('00000000-0000-4000-8000-000000026730'), 1, 16),
  'with 6 to 14 chars taken the signup takes the free 16-char address'
);

-- 3. No collision, and a slug given in the insert.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000026710', 'slug-free-0267@example.invalid');
select pg_temp.check(
  pg_temp.slug_of('00000000-0000-4000-8000-000000026710')
    = 'jogador-' || substr(pg_temp.key_of('00000000-0000-4000-8000-000000026710'), 1, 6),
  'a free default address keeps 6 chars'
);

delete from public.profiles where id = '00000000-0000-4000-8000-000000026710';
insert into public.profiles (id, multiplayer_slug) values
  ('00000000-0000-4000-8000-000000026710', 'chosen-address-0267');
select pg_temp.check(
  pg_temp.slug_of('00000000-0000-4000-8000-000000026710') = 'chosen-address-0267',
  'a slug given in the insert is kept'
);

-- 4. The profile of an account inserted again: the conflict on id leaves both addresses alone.
insert into public.profiles (id) values
  ('c9ef0580-774a-4f76-8b84-37465c8b3d2d'),
  ('16f58442-1587-4597-a7e7-83bf381c21a7')
on conflict (id) do nothing;
select pg_temp.check(
  pg_temp.slug_of('c9ef0580-774a-4f76-8b84-37465c8b3d2d') = 'jogador-f330ad'
    and pg_temp.slug_of('16f58442-1587-4597-a7e7-83bf381c21a7')
      = 'jogador-' || substr(pg_temp.key_of('16f58442-1587-4597-a7e7-83bf381c21a7'), 1, 8),
  'inserting the profiles again changes no address'
);

-- 5. The pair of #198 in one insert, as the Deno suites of db:verify create their accounts: each
--    profile is its own insert of the auth.users trigger, so the second still sees the first.
delete from auth.users
where id in ('c9ef0580-774a-4f76-8b84-37465c8b3d2d', '16f58442-1587-4597-a7e7-83bf381c21a7');
insert into auth.users (id)
select account::uuid
from jsonb_array_elements_text('["c9ef0580-774a-4f76-8b84-37465c8b3d2d", "16f58442-1587-4597-a7e7-83bf381c21a7"]'::jsonb) as account;
select pg_temp.check(
  (select count(distinct multiplayer_slug) = 2
     and count(*) filter (where multiplayer_slug = 'jogador-f330ad') = 1
     and bool_and(multiplayer_slug in ('jogador-f330ad', 'jogador-' || substr(pg_temp.key_of(id), 1, 8)))
   from public.profiles
   where id in ('c9ef0580-774a-4f76-8b84-37465c8b3d2d', '16f58442-1587-4597-a7e7-83bf381c21a7')),
  'one insert of both accounts gives each its own address'
);

rollback;
