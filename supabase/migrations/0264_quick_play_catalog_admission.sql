-- "Jogar agora": the catalog a new lobby of the queue is born with, decided in the database.
--
-- A lobby of the queue is opened by a plain insert of the multiplayer-room Edge Function and its
-- seats are taken through claim_multiplayer_room_seat (0075). Neither knows a catalog revision, so
-- a function from before a change of revision (an isolate still serving, a request on its way)
-- would keep opening Bundesliga lobbies on A, and would seat an app that cannot read the new
-- catalog, while the queue allocates E (docs/bundesliga-effective-positions.md). The service role
-- is the same for every generation of the function, so the rule is on the rows it writes:
--
-- 1. multiplayer_quick_play_catalog_policy: one row per competition of the queue that leaves A
--    (the Bundesliga on E, v8-bundesliga-positions), off until it is switched on with
--    set_multiplayer_quick_play_catalog_admission. `generation` moves on every switch.
-- 2. A new room of the queue (public, with the mark `settings->'quickPlay'`) of a competition with
--    a row says how it was admitted: `settings.quickPlayAdmission = { generation, revision,
--    reason? }`. The insert trigger reads the row of the policy under a lock that the switch also
--    takes, so every insert is decided on one side of a switch:
--      policy off, no word            -> the lobby is on A, as before (a function from before this file);
--      policy off, word               -> A, and the generation must be the current one;
--      policy on, no word             -> refused (quick-play-admission-required): an older function;
--      policy on, old generation      -> refused (quick-play-admission-stale): decided before a switch;
--      policy on, the row's revision  -> the lobby is born on it;
--      policy on, A with a reason     -> A for the whole lobby (the object of the revision could not
--                                        be read when it was opened).
--    The word never stays in `settings`: the admission of the lobby is one row of
--    multiplayer_quick_play_admissions, which nothing updates and only the room's deletion removes.
-- 3. While that room is a lobby its `settings.catalogAdmission` is the admission it was born with,
--    whatever a later write stores, and its pin (`settings.catalogRevision`, `replay_pool_hash`)
--    can only be that revision and digest.
-- 4. claim_multiplayer_room_seat gets a ninth argument, the revisions the app of the request
--    reads. In a lobby of the queue born on a revision after A, the seat is given only to an app
--    that reads it ('app-update-required'), under the lock of the room. The eight-argument
--    function that older functions and the Weekend League call keeps every answer it had and
--    refuses such a lobby ('quick-play-writer-outdated'): it cannot know what the app reads.
--
-- With the policy off (as this file leaves it) nothing changes: no room has an admission row, so
-- neither trigger nor the claim finds one. Nothing here touches a room that already exists, a
-- private room, a hosted public room, the Arena, the Weekend League, the Daily or a save.
--
-- Switching back (select public.set_multiplayer_quick_play_catalog_admission('bundesliga', false))
-- sends new lobbies to A again; the lobbies born on E keep their row, pin and digest and still
-- take only the apps that read E. supabase/rollback/quick_play_catalog_admission.sql puts the
-- previous definitions back (0075) and keeps both tables.
--
-- Applies on its own over the production ledger (… 0258, 0244, 0259-0263): the previous definition
-- of the claim is 0075, and no migration after it re-creates the function.

create table public.multiplayer_quick_play_catalog_policy (
  competition text primary key,
  engine_version integer not null,
  catalog_revision text not null check (catalog_revision ~ '^[a-z0-9][a-z0-9-]{0,47}$' and catalog_revision <> 'v8-legacy'),
  pool_group text not null,
  pool_digest text not null check (pool_digest ~ '^[0-9a-f]{64}$'),
  enabled boolean not null default false,
  generation bigint not null default 1 check (generation > 0),
  updated_at timestamptz not null default now()
);

comment on table public.multiplayer_quick_play_catalog_policy is
  'The catalog revision new "Jogar agora" lobbies of a competition are born with (0264). Read by multiplayer-room; switched only by set_multiplayer_quick_play_catalog_admission.';

alter table public.multiplayer_quick_play_catalog_policy enable row level security;
revoke all on table public.multiplayer_quick_play_catalog_policy from public, anon, authenticated, service_role;
grant select on table public.multiplayer_quick_play_catalog_policy to service_role;

insert into public.multiplayer_quick_play_catalog_policy (competition, engine_version, catalog_revision, pool_group, pool_digest)
values ('bundesliga', 8, 'v8-bundesliga-positions', 'multi-bundesliga', '106c6bc3fbf9ca26ee725cdf6950e2ed4c6dc16d862152f179d144904a46d080')
on conflict (competition) do nothing;

-- The admission a lobby of the queue was born with. The foreign key is checked at commit: the
-- trigger writes the row before the room's own insert.
create table public.multiplayer_quick_play_admissions (
  room_id uuid primary key references public.multiplayer_rooms(id) on delete cascade deferrable initially deferred,
  competition text not null,
  engine_version integer not null,
  catalog_revision text not null,
  pool_group text,
  pool_digest text,
  generation bigint not null,
  reason text,
  created_at timestamptz not null default now()
);

comment on table public.multiplayer_quick_play_admissions is
  'The catalog revision each "Jogar agora" lobby was born with (0264). Written by the insert trigger of multiplayer_rooms only; never updated.';

alter table public.multiplayer_quick_play_admissions enable row level security;
revoke all on table public.multiplayer_quick_play_admissions from public, anon, authenticated, service_role;
grant select on table public.multiplayer_quick_play_admissions to service_role;

create or replace function public.set_multiplayer_quick_play_catalog_admission(p_competition text, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_policy public.multiplayer_quick_play_catalog_policy%rowtype;
begin
  if p_competition is null or p_enabled is null then
    raise exception 'invalid-quick-play-policy' using errcode = '22023';
  end if;
  -- The lock every insert of a lobby of this competition takes (shared): a switch waits for the
  -- lobbies being inserted, and the ones that come after it read the new generation.
  select * into v_policy
  from public.multiplayer_quick_play_catalog_policy policy
  where policy.competition = p_competition
  for update;
  if not found then
    raise exception 'quick-play-policy-not-found' using errcode = 'P0002';
  end if;
  if v_policy.enabled is distinct from p_enabled then
    update public.multiplayer_quick_play_catalog_policy policy
    set enabled = p_enabled, generation = policy.generation + 1, updated_at = clock_timestamp()
    where policy.competition = p_competition
    returning * into v_policy;
  end if;
  return to_jsonb(v_policy);
end;
$$;
revoke all on function public.set_multiplayer_quick_play_catalog_admission(text, boolean) from public, anon, authenticated;
grant execute on function public.set_multiplayer_quick_play_catalog_admission(text, boolean) to service_role;

create or replace function public.guard_multiplayer_quick_play_admission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_policy public.multiplayer_quick_play_catalog_policy%rowtype;
  v_admission public.multiplayer_quick_play_admissions%rowtype;
  v_word jsonb;
  v_revision text;
  v_reason text;
begin
  if tg_op = 'INSERT' then
    v_word := new.settings->'quickPlayAdmission';
    -- The word is for this trigger alone: no room keeps it.
    new.settings := new.settings - 'quickPlayAdmission';
    if new.visibility is distinct from 'public' or new.settings->'quickPlay' is null then
      return new;
    end if;
    select * into v_policy
    from public.multiplayer_quick_play_catalog_policy policy
    where policy.competition = new.competition
      and policy.engine_version = new.engine_version
    for share;
    if not found then
      return new;
    end if;
    if v_word is null or jsonb_typeof(v_word) <> 'object' then
      if v_policy.enabled then
        raise exception 'quick-play-admission-required' using errcode = 'MPQ01';
      end if;
      -- A function from before this file, with the policy off: a lobby on A, as before.
      return new;
    end if;
    if (v_word->>'generation') is distinct from v_policy.generation::text then
      raise exception 'quick-play-admission-stale' using errcode = 'MPQ02';
    end if;
    v_revision := v_word->>'revision';
    if v_policy.enabled and v_revision = v_policy.catalog_revision then
      new.settings := jsonb_set(new.settings, '{catalogAdmission}', to_jsonb(v_revision));
      insert into public.multiplayer_quick_play_admissions (room_id, competition, engine_version, catalog_revision, pool_group, pool_digest, generation)
      values (new.id, new.competition, new.engine_version, v_revision, v_policy.pool_group, v_policy.pool_digest, v_policy.generation);
      return new;
    end if;
    -- A, then: because the policy is off, or because the object of its revision could not be read
    -- when this lobby was opened. Nothing else is an admission.
    if v_revision is distinct from 'v8-legacy'
      or (v_policy.enabled and (v_word->>'reason') is distinct from 'object-unavailable') then
      raise exception 'quick-play-admission-invalid' using errcode = 'MPQ03';
    end if;
    v_reason := case when v_policy.enabled then 'object-unavailable' else 'policy-off' end;
    new.settings := new.settings - 'catalogAdmission';
    insert into public.multiplayer_quick_play_admissions (room_id, competition, engine_version, catalog_revision, generation, reason)
    values (new.id, new.competition, new.engine_version, v_revision, v_policy.generation, v_reason);
    return new;
  end if;

  -- UPDATE of a room of the queue: the admission it was born with holds.
  select * into v_admission
  from public.multiplayer_quick_play_admissions admission
  where admission.room_id = new.id;
  if not found then
    return new;
  end if;
  if new.status = 'lobby' then
    if v_admission.catalog_revision = 'v8-legacy' then
      new.settings := new.settings - 'catalogAdmission';
    elsif (new.settings->>'catalogAdmission') is distinct from v_admission.catalog_revision then
      new.settings := jsonb_set(new.settings, '{catalogAdmission}', to_jsonb(v_admission.catalog_revision));
    end if;
  end if;
  if new.settings ? 'catalogRevision' and (new.settings->>'catalogRevision') is distinct from v_admission.catalog_revision then
    raise exception 'quick-play-admission-mismatch' using errcode = 'MPQ04';
  end if;
  if v_admission.pool_digest is not null and new.replay_pool_hash is not null
    and new.replay_pool_hash is distinct from v_admission.pool_digest then
    raise exception 'quick-play-admission-mismatch' using errcode = 'MPQ04';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_multiplayer_quick_play_admission() from public, anon, authenticated, service_role;

drop trigger if exists guard_multiplayer_quick_play_admission_insert on public.multiplayer_rooms;
create trigger guard_multiplayer_quick_play_admission_insert
  before insert on public.multiplayer_rooms
  for each row
  when (new.settings ? 'quickPlayAdmission' or (new.visibility = 'public' and new.settings->'quickPlay' is not null))
  execute function public.guard_multiplayer_quick_play_admission();

-- A room keeps its mark while it is a room of the queue (0258 keeps it when it closes one), so the
-- rooms of every other kind never reach the function.
drop trigger if exists guard_multiplayer_quick_play_admission_update on public.multiplayer_rooms;
create trigger guard_multiplayer_quick_play_admission_update
  before update on public.multiplayer_rooms
  for each row
  when (old.visibility = 'public' and old.settings->'quickPlay' is not null)
  execute function public.guard_multiplayer_quick_play_admission();

-- The claim of 0075 with what the app of the request reads. The body is 0075's, with the
-- admission of a lobby of the queue judged under the lock of the room, before any seat is written.
create or replace function public.claim_multiplayer_room_seat(
  p_room_id uuid,
  p_auth_user_id uuid,
  p_display_name text,
  p_formation_id text,
  p_guest_token_hash text,
  p_is_member boolean,
  p_is_admin boolean,
  p_now timestamptz,
  p_catalog_revisions text[]
)
returns setof public.multiplayer_players
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_existing public.multiplayer_players%rowtype;
  v_reusable public.multiplayer_players%rowtype;
  v_player public.multiplayer_players%rowtype;
  v_slot integer;
  v_admitted text;
begin
  if p_room_id is null or p_auth_user_id is null then
    raise exception 'invalid-seat-claim';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);

  select *
  into v_room
  from public.multiplayer_rooms
  where id = p_room_id
  for update;

  if not found then
    raise exception 'room-not-found';
  end if;

  if v_room.status <> 'lobby' then
    raise exception 'room-already-started';
  end if;

  -- A lobby of the queue born on a revision after A (0264) seats only an app that reads it. A
  -- caller that does not say what the app reads (the eight-argument function) is a function from
  -- before the revision: it gets no seat here either, and not the answer of an app to update.
  select admission.catalog_revision
  into v_admitted
  from public.multiplayer_quick_play_admissions admission
  where admission.room_id = p_room_id;

  if v_admitted is not null and v_admitted <> 'v8-legacy' then
    if p_catalog_revisions is null then
      raise exception 'quick-play-writer-outdated';
    end if;
    if not (v_admitted = any(p_catalog_revisions)) then
      raise exception 'app-update-required';
    end if;
  end if;

  select *
  into v_existing
  from public.multiplayer_players
  where room_id = p_room_id
    and auth_user_id = p_auth_user_id
    and is_cpu = false
    and draft_status <> 'left'
  order by joined_at asc
  limit 1
  for update;

  if found then
    update public.multiplayer_players
    set guest_token_hash = 'retired:' || gen_random_uuid()::text
    where room_id = p_room_id
      and guest_token_hash = p_guest_token_hash
      and id <> v_existing.id;

    update public.multiplayer_players
    set display_name = p_display_name,
        formation_id = p_formation_id,
        is_member = coalesce(p_is_member, false),
        is_admin = coalesce(p_is_admin, false),
        guest_token_hash = p_guest_token_hash,
        draft_status = 'joined',
        last_seen_at = p_now
    where id = v_existing.id
    returning * into v_player;

    return next v_player;
    return;
  end if;

  select candidate.slot
  into v_slot
  from generate_series(1, v_room.capacity) as candidate(slot)
  where not exists (
    select 1
    from public.multiplayer_players p
    where p.room_id = p_room_id
      and p.slot_number = candidate.slot
      and p.is_cpu = false
      and p.draft_status <> 'left'
  )
  order by candidate.slot asc
  limit 1;

  if v_slot is null then
    raise exception 'room-full';
  end if;

  select *
  into v_reusable
  from public.multiplayer_players
  where room_id = p_room_id
    and slot_number = v_slot
    and draft_status = 'left'
  order by joined_at asc
  limit 1
  for update;

  if found then
    update public.multiplayer_players
    set guest_token_hash = 'retired:' || gen_random_uuid()::text
    where room_id = p_room_id
      and guest_token_hash = p_guest_token_hash
      and id <> v_reusable.id;

    update public.multiplayer_players
    set auth_user_id = p_auth_user_id,
        display_name = p_display_name,
        formation_id = p_formation_id,
        is_member = coalesce(p_is_member, false),
        is_admin = coalesce(p_is_admin, false),
        guest_token_hash = p_guest_token_hash,
        draft_status = 'joined',
        picks_count = 0,
        average = null,
        xi = null,
        confirmed_at = null,
        joined_at = p_now,
        last_seen_at = p_now
    where id = v_reusable.id
    returning * into v_player;
  else
    update public.multiplayer_players
    set guest_token_hash = 'retired:' || gen_random_uuid()::text
    where room_id = p_room_id
      and guest_token_hash = p_guest_token_hash;

    insert into public.multiplayer_players (
      room_id,
      slot_number,
      auth_user_id,
      display_name,
      formation_id,
      is_member,
      is_admin,
      guest_token_hash,
      last_seen_at
    )
    values (
      p_room_id,
      v_slot,
      p_auth_user_id,
      p_display_name,
      p_formation_id,
      coalesce(p_is_member, false),
      coalesce(p_is_admin, false),
      p_guest_token_hash,
      p_now
    )
    returning * into v_player;
  end if;

  return next v_player;
  return;
end;
$$;

revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz, text[]) from public;
revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz, text[]) from anon;
revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz, text[]) from authenticated;
grant execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz, text[]) to service_role;

-- Previous definition: 0075. The function older functions and the Weekend League call: the same
-- claim, by a caller that does not say what the app reads.
create or replace function public.claim_multiplayer_room_seat(
  p_room_id uuid,
  p_auth_user_id uuid,
  p_display_name text,
  p_formation_id text,
  p_guest_token_hash text,
  p_is_member boolean default false,
  p_is_admin boolean default false,
  p_now timestamptz default now()
)
returns setof public.multiplayer_players
language plpgsql
security invoker
set search_path = public
as $$
begin
  return query
  select *
  from public.claim_multiplayer_room_seat(
    p_room_id, p_auth_user_id, p_display_name, p_formation_id, p_guest_token_hash,
    p_is_member, p_is_admin, p_now, null::text[]
  );
end;
$$;

revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz) from public;
revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz) from anon;
revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz) from authenticated;
grant execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz) to service_role;
