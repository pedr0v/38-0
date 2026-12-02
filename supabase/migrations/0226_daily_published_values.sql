-- What the server published for the Daily Challenge: the engine fingerprints and the agenda etags.
--
-- A Daily submission says which engine content played the run (`engineFingerprint`) and which
-- agenda of the day it played (`agendaEtag`). Both are client input. When one differed from the
-- server's, daily-challenge-submit accepted the score without replaying it (verified = null,
-- `indeterminate:engine-fingerprint` / `indeterminate:agenda-etag`), ranked like a verified one and
-- never judged later. Any 64 hex digits did it, on any day.
--
-- From now on such a value counts as indeterminate only while it is one the server itself
-- published, up to 7 days after the server replaced it (the window is applied by the function,
-- supabase/functions/_shared/dailyPublishedValues.ts). Any other value is replayed on what the
-- server publishes now and is refused only by that replay. For that the server keeps its history:
--
-- 1. daily_engine_fingerprints: one row per engine bundle daily-challenge-submit ran. An instance
--    of the function writes the fingerprint of its own bundle when it starts
--    (publish_daily_engine_fingerprint) and gets the recent history back. The first instance of a
--    deploy with another bundle replaces the fingerprint before, at that moment: `replaced_at` is
--    the time of the deploy that replaced it. Nobody keeps this list by hand.
-- 2. daily_agenda_etags: every etag a day and slot of daily_agenda had, kept by a trigger, so a
--    correction written straight to the table is on record too.
--
-- Both tables and both functions are for the service role only: no client value reaches them
-- except as the argument of a lookup, and a lookup writes nothing.

begin;

-- 1. Engine fingerprints ------------------------------------------------------------------------

create table if not exists public.daily_engine_fingerprints (
  fingerprint text primary key check (fingerprint ~ '^[0-9a-f]{64}$'),
  first_published_at timestamptz not null default now(),
  last_published_at timestamptz not null default now(),
  -- Null while it is the bundle the function runs.
  replaced_at timestamptz
);

-- One bundle is the published one at a time.
create unique index if not exists daily_engine_fingerprints_published_idx
  on public.daily_engine_fingerprints ((true))
  where replaced_at is null;

comment on table public.daily_engine_fingerprints is
  'The engine bundles daily-challenge-submit ran, by fingerprint. A fingerprint a Daily submission declares skips the replay only while it is in here and was replaced less than 7 days ago.';
comment on column public.daily_engine_fingerprints.replaced_at is
  'When an instance of the function first published another fingerprint (the deploy that replaced this bundle). Null while this is the bundle the function runs.';

alter table public.daily_engine_fingerprints enable row level security;
revoke all on table public.daily_engine_fingerprints from public, anon, authenticated;
grant all on table public.daily_engine_fingerprints to service_role;

-- Writes p_fingerprint as the bundle the function runs now and answers the recent history:
-- [{ "fingerprint": ..., "replaced_at": timestamptz or null }, ...]. Called by every instance of
-- daily-challenge-submit when it starts and every few minutes after: when the fingerprint is
-- already the published one, nothing is written. A fingerprint that comes back (a rollback of the
-- function) is the published one again, and the one it rolled back is replaced at that moment.
create or replace function public.publish_daily_engine_fingerprint(p_fingerprint text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_published boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid-engine-fingerprint' using errcode = '22000';
  end if;

  select fingerprints.replaced_at is null into v_published
  from public.daily_engine_fingerprints fingerprints
  where fingerprints.fingerprint = p_fingerprint;

  if v_published is not true then
    -- Two instances of a new deploy start together: the second waits and finds the first's row.
    perform pg_advisory_xact_lock(hashtext('daily-engine-fingerprints'));
    update public.daily_engine_fingerprints fingerprints
    set replaced_at = now()
    where fingerprints.replaced_at is null
      and fingerprints.fingerprint <> p_fingerprint;
    insert into public.daily_engine_fingerprints as fingerprints (fingerprint)
    values (p_fingerprint)
    on conflict (fingerprint) do update set
      replaced_at = null,
      last_published_at = now();
  end if;

  -- The function applies the 7-day window; 30 days bounds the answer.
  return coalesce((
    select jsonb_agg(
      jsonb_build_object('fingerprint', fingerprints.fingerprint, 'replaced_at', fingerprints.replaced_at)
      order by fingerprints.replaced_at desc nulls first, fingerprints.fingerprint
    )
    from public.daily_engine_fingerprints fingerprints
    where fingerprints.replaced_at is null
      or fingerprints.replaced_at > now() - interval '30 days'
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.publish_daily_engine_fingerprint(text) from public, anon, authenticated;
grant execute on function public.publish_daily_engine_fingerprint(text) to service_role;

-- The history starts here, and the server did not write down its deploys before. The fingerprints
-- that `main` carried in the days before this migration are entered as replaced at the moment it
-- runs, so that a tab or an app bundle that was current last week is not replayed on a newer bundle
-- the day this ships: each of them leaves 7 days after this migration. Entered are the ones `main`
-- still carried 9 days before it runs (the 7 days of the rule, plus 2: in that week a merge took up
-- to two days to be deployed). After that only what the function publishes enters the table.
insert into public.daily_engine_fingerprints (fingerprint, first_published_at, last_published_at, replaced_at)
select seed.fingerprint, seed.on_main_from, seed.on_main_from, now()
from (values
  ('cab6f8a28803da5e626373a01d26a9fb996e823359c3ba189462399e26cffee4', timestamptz '2026-11-06 15:28:47-03', timestamptz '2026-11-14 14:24:09-03'),
  ('c91092c90140a4f2f5fba48c272145b3a0d80c621398fcc4b317a0eda97f7735', timestamptz '2026-11-14 14:24:09-03', timestamptz '2026-11-15 20:19:08-03'),
  ('25853c442243de91e28e5796fe27a5ee969053f7b7d5f3e9f2f8e32067b44fc8', timestamptz '2026-11-15 20:19:08-03', timestamptz '2026-11-18 06:16:47-03'),
  ('4de0a79979027f4676c8bbc7991285042767c8580af616850b936034c8acdbe0', timestamptz '2026-11-18 06:16:47-03', timestamptz '2026-11-19 08:29:48-03'),
  ('eda4860a8db4953c8b1ac4e8ec8c06d7e4b1c56d550d6a6486038ba4668d2889', timestamptz '2026-11-19 08:29:48-03', timestamptz '2026-11-20 05:49:22-03'),
  ('f05b4d388282e233abd2bbf9ca302936fe43f7be64b6735307c09742936cc061', timestamptz '2026-11-20 05:49:22-03', timestamptz '2026-11-20 11:01:58-03'),
  ('36a42101de6531bc64a52a4cee0ead403e84f5b00346683f240464f17d6d7152', timestamptz '2026-11-20 11:01:58-03', timestamptz '2026-11-20 12:07:55-03'),
  ('ca0ba9a0948208fe3d1cf2cd996eb49a5f541cb202d1f47003805df97b2411f5', timestamptz '2026-11-20 12:07:55-03', timestamptz '2026-11-20 13:36:57-03'),
  ('1f9549e634c80a3c1ff1211d01dd2ce7d09994dedb91f3df44a5e51c3d76cfc1', timestamptz '2026-11-20 13:36:57-03', timestamptz '2026-11-20 14:25:33-03'),
  ('660b71968f8f2fb8e7a90e140b5982d79ba5fa8da70ac2f62730981bef63a373', timestamptz '2026-11-20 14:25:33-03', timestamptz '2026-11-20 16:32:11-03')
  -- The fingerprint `main` has had since then is not in this list: the function that ships with
  -- this migration publishes its own bundle on its first request (and no migration names the
  -- fingerprint of the tree it is written in, tests/daily-client-gate.test.ts).
) as seed(fingerprint, on_main_from, on_main_until)
where seed.on_main_until > now() - interval '9 days'
on conflict (fingerprint) do nothing;

-- 2. Agenda etags -------------------------------------------------------------------------------

create table if not exists public.daily_agenda_etags (
  challenge_date date not null,
  slot text not null check (slot in ('main', 'extra')),
  etag text not null check (etag ~ '^[0-9a-f]{64}$'),
  published_at timestamptz not null default now(),
  -- Null while it is the etag of the day and slot in daily_agenda.
  replaced_at timestamptz,
  primary key (challenge_date, slot, etag)
);

-- One etag is the published one of a day and slot at a time.
create unique index if not exists daily_agenda_etags_published_idx
  on public.daily_agenda_etags (challenge_date, slot)
  where replaced_at is null;

comment on table public.daily_agenda_etags is
  'Every etag a day and slot of daily_agenda had. An etag a Daily submission declares, other than the published one, skips the replay only while it is in here for that day and slot and was replaced less than 7 days ago.';

alter table public.daily_agenda_etags enable row level security;
revoke all on table public.daily_agenda_etags from public, anon, authenticated;
grant all on table public.daily_agenda_etags to service_role;

create or replace function public.record_daily_agenda_etag()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and new.challenge_date = old.challenge_date
     and new.slot = old.slot
     and new.etag = old.etag then
    -- publish_daily_agenda writes every column on a republish, also when nothing changed.
    return new;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    update public.daily_agenda_etags etags
    set replaced_at = now()
    where etags.challenge_date = old.challenge_date
      and etags.slot = old.slot
      and etags.replaced_at is null;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;

  update public.daily_agenda_etags etags
  set replaced_at = now()
  where etags.challenge_date = new.challenge_date
    and etags.slot = new.slot
    and etags.replaced_at is null
    and etags.etag <> new.etag;
  -- An etag that comes back (a republish undone) is the published one again.
  insert into public.daily_agenda_etags as etags (challenge_date, slot, etag)
  values (new.challenge_date, new.slot, new.etag)
  on conflict (challenge_date, slot, etag) do update set
    replaced_at = null,
    published_at = now();
  return new;
end;
$$;

revoke all on function public.record_daily_agenda_etag() from public, anon, authenticated;

drop trigger if exists daily_agenda_record_etag on public.daily_agenda;
create trigger daily_agenda_record_etag
  after insert or delete or update of challenge_date, slot, etag on public.daily_agenda
  for each row execute function public.record_daily_agenda_etag();

-- The agenda as it is published now. The etags a day had before this migration were not kept: a
-- submission that declares one of them is replayed on the published agenda.
insert into public.daily_agenda_etags (challenge_date, slot, etag, published_at)
select agenda.challenge_date, agenda.slot, agenda.etag, agenda.published_at
from public.daily_agenda agenda
on conflict (challenge_date, slot, etag) do nothing;

-- Whether the server published p_etag for that day and slot, and when it replaced it:
-- { "published": true, "replaced_at": timestamptz or null } or { "published": false }.
create or replace function public.daily_agenda_etag_history(
  p_challenge_date date,
  p_slot text,
  p_etag text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_found boolean := false;
  v_replaced_at timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;

  select true, etags.replaced_at into v_found, v_replaced_at
  from public.daily_agenda_etags etags
  where etags.challenge_date = p_challenge_date
    and etags.slot = p_slot
    and etags.etag = p_etag;

  if v_found is not true then
    return jsonb_build_object('published', false);
  end if;
  return jsonb_build_object('published', true, 'replaced_at', v_replaced_at);
end;
$$;

revoke all on function public.daily_agenda_etag_history(date, text, text) from public, anon, authenticated;
grant execute on function public.daily_agenda_etag_history(date, text, text) to service_role;

commit;
