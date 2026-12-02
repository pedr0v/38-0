-- Multiplayer Phase 3 (issue #1, refactor plan 3.3; 5/7): the name reset of a moderator or the admin
-- in a Durable Object room, written by mp-api (workers/mp-api/src/roomNameReset.ts) as mp_api_writer
-- (0246).
--
-- In a legacy room the reset goes through moderation_reset_name (0234, 0236, 0242), called by the
-- Edge Function (admin_reset_name) as service_role: it finds the target from a seat of
-- multiplayer_players. A Durable Object room has no row there: its seats live in the room, and the
-- directory holds one member row per account (multiplayer_room_members, 0246). The room sends the
-- reset as an effect (`name_reset`, mpCore/room.ts) with the target's account and seat; this file
-- gives mp-api one function that decides it from Postgres and applies it with the same write as the
-- legacy path:
--
-- 1. moderation_name_reset_write: the write of moderation_reset_name, moved out of it as it was (the
--    moderator's ceiling of 10 resets an hour under its lock, the reset of the name through
--    admin_reset_display_name or of the club's three texts, the row of moderation_name_resets, the
--    invalidation broadcast to the legacy rooms of the account). One write for both runtimes: the
--    ceiling counts the resets of a moderator in either. SECURITY INVOKER, executable by nobody but
--    its owner: only the two definer functions below call it.
-- 2. moderation_reset_name: re-created with the same checks, then a call to the write. Nothing the
--    legacy path answers or writes changes (supabase/tests/moderation-name-reset*.sql and
--    name-reset-h2h-slug.sql run against it).
-- 3. mp_room_name_resets: the decided resets of the directory rooms, keyed by the effect id, so a
--    repeated effect gets its first answer and resets nothing again (a second reset would give the
--    account another name and count again against the moderator's ceiling).
-- 4. mp_room_name_reset: the reset a Durable Object room asked. It decides from Postgres and the
--    arguments, never from a role the room claims, with the rules of mp_room_chat_moderate (0248):
--      * the room must have a directory row;
--      * `admin` is the account whose e-mail is the admin e-mail (mp_room_auth_state, 0245);
--        `moderator` is a row of multiplayer_chat_moderators read in this transaction, and the
--        moderator must hold a seat in the room when it took the command (a member row active, or
--        one that left after it);
--      * the target must be a member of the room; a moderator cannot reset himself, a moderator or
--        the admin (the protected targets of 0234);
--      * a `display_name` reset of an account whose name changed after the room took the command (the
--        player chose another, or another reset gave one) is `superseded`: the name the moderator
--        saw is gone. The outbox keeps the effect up to an hour, so a late one must not rename the
--        account again;
--      * the names and e-mails are read here, never taken from the room.
--
-- mp_api_writer gets EXECUTE on mp_room_name_reset and nothing else: no grant on profiles,
-- moderation_name_resets, mp_room_name_resets or any table admin_reset_display_name writes. CREATE
-- TABLE and CREATE OR REPLACE FUNCTION lock no live table.

-- 1. The write, moved from moderation_reset_name (0242) without a change. The caller has decided
--    the actor, the role and the target; this checks the moderator's ceiling, resets and logs.
--    Raises 'rate-limited' (54000) over the ceiling and 'invalid-reset-name-target' (22023) when the
--    account has no profile.
create function public.moderation_name_reset_write(
  p_actor_user_id uuid,
  p_is_admin boolean,
  p_actor_email text,
  p_kind text,
  p_target_user_id uuid,
  p_room_id uuid,
  p_room_code text,
  p_target_player_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_is_admin boolean := coalesce(p_is_admin, false);
  v_target_user uuid := p_target_user_id;
  v_identity jsonb;
  v_previous jsonb;
  v_replacement text;
  v_changed boolean := true;
  v_log_id bigint;
  v_room uuid;
  v_recent integer;
begin
  if p_actor_user_id is null or v_target_user is null or p_kind is null or p_kind not in ('display_name', 'club_name') then
    raise exception 'invalid-reset-name' using errcode = '22023';
  end if;

  if not v_is_admin then
    -- The ceiling of a moderator: 10 resets in the last hour. One lock per moderator, so two calls
    -- at once cannot both read 9. Only the resets that wrote a row count (a club already without a
    -- name writes none), and the admin has no ceiling.
    perform pg_advisory_xact_lock(hashtextextended('moderation_reset_name:' || p_actor_user_id::text, 0));
    select count(*) into v_recent
    from public.moderation_name_resets resets
    where resets.actor_auth_user_id = p_actor_user_id
      and resets.created_at > now() - interval '1 hour';
    if v_recent >= 10 then
      raise exception 'rate-limited' using errcode = '54000';
    end if;
  end if;

  if p_kind = 'display_name' then
    -- The lock of the season cache refresh (0148), before the row lock of the profile below:
    -- admin_reset_display_name holds it for the name it writes into the cache.
    perform pg_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0));
  end if;

  select jsonb_build_object('display_name', profiles.display_name), profiles.club_identity
  into v_previous, v_identity
  from public.profiles profiles
  where profiles.id = v_target_user
  for update;
  if not found then
    raise exception 'invalid-reset-name-target' using errcode = '22023';
  end if;

  if p_kind = 'display_name' then
    v_replacement := public.admin_reset_display_name(v_target_user, p_actor_user_id);
  else
    v_previous := jsonb_build_object(
      'clubName', coalesce(v_identity->>'clubName', ''),
      'initials', coalesce(v_identity->>'initials', ''),
      'stadium', coalesce(v_identity->>'stadium', '')
    );
    v_replacement := '';
    v_changed := (v_previous->>'clubName') <> ''
      or (v_previous->>'initials') <> ''
      or (v_previous->>'stadium') <> '';
    if v_changed then
      update public.profiles
      set club_identity = club_identity || jsonb_build_object('clubName', '', 'initials', '', 'stadium', '')
      where id = v_target_user;
    end if;
  end if;

  -- A club that has no name, initials or stadium has nothing to reset and nothing to log.
  if v_changed then
    insert into public.moderation_name_resets (
      actor_auth_user_id, actor_role, actor_email, target_auth_user_id, kind, previous, replacement,
      room_id, room_code, target_player_id
    ) values (
      p_actor_user_id,
      case when v_is_admin then 'admin' else 'moderator' end,
      nullif(p_actor_email, ''),
      v_target_user,
      p_kind,
      v_previous,
      v_replacement,
      p_room_id,
      p_room_code,
      p_target_player_id
    )
    returning id into v_log_id;

    -- Tell the open rooms of the account to read the snapshot again. A failed broadcast never
    -- undoes the reset: the rooms read it on their next poll.
    for v_room in
      select distinct players.room_id
      from public.multiplayer_players players
      join public.multiplayer_rooms rooms on rooms.id = players.room_id
      where players.auth_user_id = v_target_user and rooms.status <> 'finished'
    loop
      begin
        perform realtime.send(
          jsonb_build_object('kind', 'room'),
          'room_changed',
          'multiplayer-room:' || v_room::text,
          true
        );
      exception when others then
        raise warning 'moderation name reset broadcast failed: %', sqlerrm;
      end;
    end loop;
  end if;

  return jsonb_build_object(
    'kind', p_kind,
    'changed', v_changed,
    'auth_user_id', v_target_user,
    'display_name', case when p_kind = 'display_name' then v_replacement else null end,
    'previous', v_previous,
    'log_id', v_log_id
  );
end;
$$;

revoke all on function public.moderation_name_reset_write(uuid, boolean, text, text, uuid, uuid, text, uuid)
  from public, anon, authenticated, service_role;

-- 2. Previous definition: 0242. Same checks; the write is the function above, with the arguments
--    the old body used: the account's lower-cased e-mail, the target account, the legacy room and
--    its code, and the seat only for a reset by seat.
create or replace function public.moderation_reset_name(
  p_actor_user_id uuid,
  p_actor_is_admin boolean,
  p_admin_email text,
  p_kind text,
  p_target_user_id uuid,
  p_room_id uuid,
  p_target_player_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin_email text := lower(trim(coalesce(p_admin_email, '')));
  v_actor_email text;
  v_is_admin boolean;
  v_target_user uuid := p_target_user_id;
  v_seat public.multiplayer_players%rowtype;
  v_target_email text;
  v_room_code text;
begin
  if p_actor_user_id is null or p_kind is null or p_kind not in ('display_name', 'club_name') then
    raise exception 'invalid-reset-name' using errcode = '22023';
  end if;
  -- Fail closed: without the admin e-mail the function cannot tell or protect the admin.
  if v_admin_email = '' then
    raise exception 'invalid-admin-email' using errcode = '22023';
  end if;

  select lower(trim(coalesce(users.email, ''))) into v_actor_email
  from auth.users users
  where users.id = p_actor_user_id;
  -- The edge function says the caller is the admin; the account must agree.
  v_is_admin := coalesce(p_actor_is_admin, false) and coalesce(v_actor_email, '') = v_admin_email;

  if not v_is_admin then
    -- Read the moderator row on each call. A removed moderator loses the power at once.
    perform 1 from public.multiplayer_chat_moderators where auth_user_id = p_actor_user_id;
    if not found then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    -- A moderator acts on a seat of a room, never on an account id.
    if p_target_player_id is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  end if;

  if p_target_player_id is not null then
    if p_room_id is null then
      raise exception 'invalid-reset-name' using errcode = '22023';
    end if;
    select * into v_seat
    from public.multiplayer_players
    where id = p_target_player_id and room_id = p_room_id;
    if not found or v_seat.is_cpu or v_seat.auth_user_id is null then
      raise exception 'invalid-reset-name-target' using errcode = '22023';
    end if;
    v_target_user := v_seat.auth_user_id;
    select rooms.code into v_room_code from public.multiplayer_rooms rooms where rooms.id = p_room_id;
  end if;
  if v_target_user is null then
    raise exception 'invalid-reset-name-target' using errcode = '22023';
  end if;

  if not v_is_admin then
    -- Protected targets: the moderator himself, any moderator and the admin.
    select lower(trim(coalesce(users.email, ''))) into v_target_email
    from auth.users users
    where users.id = v_target_user;
    if v_target_user = p_actor_user_id
       or exists (
         select 1 from public.multiplayer_chat_moderators
         where auth_user_id = v_target_user
       )
       or coalesce(v_seat.is_admin, false)
       or coalesce(v_target_email, '') = v_admin_email then
      raise exception 'chat-moderation-protected-target' using errcode = '42501';
    end if;
  end if;

  return public.moderation_name_reset_write(
    p_actor_user_id,
    v_is_admin,
    v_actor_email,
    p_kind,
    v_target_user,
    p_room_id,
    v_room_code,
    case when p_target_player_id is null then null else v_seat.id end
  );
end;
$$;

revoke all on function public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)
  to service_role;

-- 3. The decided resets of the directory rooms: what a repeated effect is answered. One small row
--    per reset a moderator or the admin asks in a Durable Object room.
create table public.mp_room_name_resets (
  effect_id text primary key check (effect_id ~ '^[0-9a-f-]{36}:[1-9][0-9]{0,15}$'),
  room_id uuid not null references public.multiplayer_room_directory (room_id) on delete cascade,
  seq bigint not null check (seq > 0),
  target_user_id uuid not null,
  kind text not null check (kind in ('display_name', 'club_name')),
  outcome text not null check (outcome in ('reset', 'unchanged', 'forbidden', 'protected-target', 'invalid-target', 'rate-limited', 'superseded')),
  -- The new name of a `display_name` reset; null otherwise.
  display_name text,
  created_at timestamptz not null default now()
);

alter table public.mp_room_name_resets enable row level security;
-- No policy: only the definer function below and service_role touch it.
revoke all on table public.mp_room_name_resets from public, anon, authenticated, mp_api_writer;
grant all on table public.mp_room_name_resets to service_role;

-- 4. A name reset asked in a Durable Object room by its admin or a seated moderator. Answers, with
--    the new name of a `display_name` reset:
--      reset                  the name or the club was reset (stored);
--      unchanged              a club reset of a club with no name, initials or stadium: nothing
--                             written, no log row, as the legacy path (stored);
--      forbidden              the account is not the admin, or not a moderator, or holds no seat (stored);
--      protected-target       a moderator against himself, a moderator or the admin (stored);
--      invalid-target         the target account or its profile no longer exists (stored);
--      rate-limited           the moderator's ceiling of 10 resets an hour, both runtimes (stored);
--      superseded             a `display_name` reset of an account whose name changed after the room
--                             took the command: its own change or another reset (stored);
--      room-not-in-directory  no directory row (nothing written, no receipt; mp-api retries);
--      member-pending         the seat of the moderator or of the target has no member row yet (the
--                             room delivers seat effects first; nothing written, no receipt).
-- A repeated effect id answers what was stored the first time, whatever the arguments say.
create function public.mp_room_name_reset(
  p_effect_id text,
  p_room_id uuid,
  p_seq bigint,
  p_at timestamptz,
  p_actor_user_id uuid,
  p_actor_role text,
  p_kind text,
  p_target_user_id uuid,
  p_target_seat_id uuid
)
returns table (outcome text, display_name text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_variable
declare
  v_code text;
  v_stored public.mp_room_name_resets%rowtype;
  v_actor_email text;
  v_target_email text;
  v_member public.multiplayer_room_members%rowtype;
  v_changed_at timestamptz;
  v_answer jsonb;
  v_name text;
  v_outcome text;
begin
  if p_effect_id is null or p_effect_id !~ '^[0-9a-f-]{36}:[1-9][0-9]{0,15}$'
     or p_room_id is null or p_seq is null or p_seq <= 0
     or p_effect_id <> p_room_id::text || ':' || p_seq::text
     -- mp-api takes `at` within an hour and five minutes ago and a minute ahead (roomNameReset.ts);
     -- this bounds what any caller may present as the time of the command.
     or p_at is null or not isfinite(p_at) or p_at < now() - interval '2 hours' or p_at > now() + interval '2 minutes'
     or p_actor_user_id is null or p_target_user_id is null or p_target_seat_id is null
     or p_actor_role is null or p_actor_role not in ('admin', 'moderator')
     or p_kind is null or p_kind not in ('display_name', 'club_name') then
    raise exception 'invalid-name-reset' using errcode = '22023';
  end if;

  select d.code into v_code from public.multiplayer_room_directory d where d.room_id = p_room_id;
  if not found then
    return query select 'room-not-in-directory'::text, null::text;
    return;
  end if;

  -- One call per effect at a time: a repeat waits for the first call and then reads its receipt.
  perform pg_advisory_xact_lock(hashtextextended('mp_room_name_reset:' || p_effect_id, 0));

  select * into v_stored from public.mp_room_name_resets r where r.effect_id = p_effect_id;
  if found then
    return query select v_stored.outcome, v_stored.display_name;
    return;
  end if;

  select lower(btrim(u.email)) into v_actor_email from auth.users u where u.id = p_actor_user_id;
  if p_actor_role = 'admin' then
    -- The admin of mp_room_auth_state (0245): no e-mail, no admin.
    if coalesce(v_actor_email, '') <> 'admin@example.invalid' then
      v_outcome := 'forbidden';
    end if;
  else
    if not exists (select 1 from public.multiplayer_chat_moderators m where m.auth_user_id = p_actor_user_id) then
      v_outcome := 'forbidden';
    else
      select * into v_member from public.multiplayer_room_members m
      where m.room_id = p_room_id and m.user_id = p_actor_user_id;
      if not found then
        return query select 'member-pending'::text, null::text;
        return;
      end if;
      -- Seated when the room took the command: still active, or it left after (a newer sequence).
      if not (v_member.active or v_member.seq > p_seq) then
        v_outcome := 'forbidden';
      end if;
    end if;
  end if;

  if v_outcome is null then
    select lower(btrim(u.email)) into v_target_email from auth.users u where u.id = p_target_user_id;
    if not found or not exists (select 1 from public.profiles p where p.id = p_target_user_id) then
      v_outcome := 'invalid-target';
    elsif not exists (
      select 1 from public.multiplayer_room_members m where m.room_id = p_room_id and m.user_id = p_target_user_id
    ) then
      return query select 'member-pending'::text, null::text;
      return;
    elsif p_actor_role = 'moderator' and (
      p_target_user_id = p_actor_user_id
      or exists (select 1 from public.multiplayer_chat_moderators m where m.auth_user_id = p_target_user_id)
      or coalesce(v_target_email, '') = 'admin@example.invalid'
    ) then
      v_outcome := 'protected-target';
    end if;
  end if;

  if v_outcome is null and p_kind = 'display_name' then
    -- The name the moderator saw is gone: the account chose another one, or a reset from any room or
    -- the dashboard gave it a new one, after the room took this command.
    select p.display_name_changed_at into v_changed_at from public.profiles p where p.id = p_target_user_id;
    if v_changed_at > p_at or exists (
      select 1 from public.moderation_name_resets r
      where r.target_auth_user_id = p_target_user_id and r.kind = 'display_name' and r.created_at > p_at
    ) then
      v_outcome := 'superseded';
    end if;
  end if;

  if v_outcome is null then
    begin
      v_answer := public.moderation_name_reset_write(
        p_actor_user_id,
        p_actor_role = 'admin',
        coalesce(v_actor_email, ''),
        p_kind,
        p_target_user_id,
        p_room_id,
        v_code,
        p_target_seat_id
      );
      v_outcome := case when coalesce((v_answer->>'changed')::boolean, false) then 'reset' else 'unchanged' end;
      v_name := case when p_kind = 'display_name' then v_answer->>'display_name' end;
    exception when sqlstate '54000' then
      -- The moderator's ceiling: nothing of the reset was written (the savepoint of this block).
      v_outcome := 'rate-limited';
      v_name := null;
    end;
  end if;

  insert into public.mp_room_name_resets (effect_id, room_id, seq, target_user_id, kind, outcome, display_name)
  values (p_effect_id, p_room_id, p_seq, p_target_user_id, p_kind, v_outcome, v_name);

  return query select v_outcome, v_name;
end;
$$;

revoke all on function public.mp_room_name_reset(text, uuid, bigint, timestamptz, uuid, text, text, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.mp_room_name_reset(text, uuid, bigint, timestamptz, uuid, text, text, uuid, uuid)
  to service_role, mp_api_writer;
