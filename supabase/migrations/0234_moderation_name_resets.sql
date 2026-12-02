-- Moderation: reset the name of an account and the name of its club.
--
-- Two names of an account show in a room: profiles.display_name (the seat, the chat, the rankings)
-- and the club name of the customizer, profiles.club_identity->>'clubName' (the seat, the broadcast
-- and the profile, with the initials on the crest and the stadium name). The admin could reset only
-- the first one (admin_reset_display_name, 0142/0166), and only from a seat in the room.
--
-- 1. moderation_name_resets keeps one row per reset: who did it, with which role, on which account,
--    what the name was and when. Additive: no existing table or function changes.
-- 2. moderation_reset_name applies one reset and writes its row in one transaction.
--    - The admin (the account of the admin e-mail) acts on any account, by seat or by account id.
--    - A chat moderator (0161) acts only on a seat of a room, and never on the admin, on a
--      moderator or on himself: the protected targets of multiplayer_chat_moderator_ban. The
--      moderator row is read on each call.
--    - A CPU seat has no account and is refused.
--    - 'display_name' goes through admin_reset_display_name, so every stored copy of the name
--      follows (seats, chat, results, rankings) and display_name_resets keeps its row.
--    - 'club_name' empties the three free texts of the club (name, initials, stadium), which is
--      the state of a club that was never named. The colors, the crest shape and the rest stay.
--    - The open rooms of the account get the invalidation broadcast (the club is read from the
--      profile on each snapshot, and no trigger watches it).
-- 3. moderation_find_users is the search of the admin dashboard: by account id, e-mail, or a part
--    of the name, the club name or the profile slug.
--
-- Only the service role (edge functions) reads the table and calls the functions.

create table public.moderation_name_resets (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  actor_auth_user_id uuid not null,
  actor_role text not null check (actor_role in ('admin', 'moderator')),
  actor_email text,
  target_auth_user_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('display_name', 'club_name')),
  previous jsonb not null,
  replacement text,
  room_id uuid,
  room_code text,
  target_player_id uuid
);

create index moderation_name_resets_created_idx
  on public.moderation_name_resets (created_at desc);
create index moderation_name_resets_target_idx
  on public.moderation_name_resets (target_auth_user_id, created_at desc);

alter table public.moderation_name_resets enable row level security;
revoke all on table public.moderation_name_resets from anon, authenticated;
grant all on table public.moderation_name_resets to service_role;

create function public.moderation_reset_name(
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
  v_identity jsonb;
  v_previous jsonb;
  v_replacement text;
  v_changed boolean := true;
  v_log_id bigint;
  v_room uuid;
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
      nullif(v_actor_email, ''),
      v_target_user,
      p_kind,
      v_previous,
      v_replacement,
      p_room_id,
      v_room_code,
      case when p_target_player_id is null then null else v_seat.id end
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

revoke all on function public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)
  to service_role;

-- The search of the admin dashboard. An account id or an e-mail finds that account; any other
-- text finds the accounts whose name, club name or profile slug holds it.
create function public.moderation_find_users(p_query text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_query text := lower(trim(coalesce(p_query, '')));
  v_id uuid;
  v_rows jsonb;
begin
  if char_length(v_query) < 2 then
    return '[]'::jsonb;
  end if;
  if v_query ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_id := v_query::uuid;
  elsif position('@' in v_query) > 0 then
    select users.id into v_id from auth.users users where lower(trim(users.email)) = v_query limit 1;
    if v_id is null then
      return '[]'::jsonb;
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'auth_user_id', found.id,
      'display_name', found.display_name,
      'club_name', found.club_name,
      'initials', found.initials,
      'stadium', found.stadium,
      'slug', found.multiplayer_slug
    ) order by found.exact desc, found.display_name, found.id), '[]'::jsonb)
  into v_rows
  from (
    select
      profiles.id,
      profiles.display_name,
      coalesce(profiles.club_identity->>'clubName', '') as club_name,
      coalesce(profiles.club_identity->>'initials', '') as initials,
      coalesce(profiles.club_identity->>'stadium', '') as stadium,
      profiles.multiplayer_slug,
      (lower(coalesce(profiles.display_name, '')) = v_query
        or lower(coalesce(profiles.club_identity->>'clubName', '')) = v_query) as exact
    from public.profiles profiles
    where case
      when v_id is not null then profiles.id = v_id
      else strpos(lower(coalesce(profiles.display_name, '')), v_query) > 0
        or strpos(lower(coalesce(profiles.club_identity->>'clubName', '')), v_query) > 0
        or strpos(lower(coalesce(profiles.multiplayer_slug, '')), v_query) > 0
    end
    order by exact desc, profiles.display_name, profiles.id
    limit 20
  ) found;
  return v_rows;
end;
$$;

revoke all on function public.moderation_find_users(text)
  from public, anon, authenticated;
grant execute on function public.moderation_find_users(text)
  to service_role;
