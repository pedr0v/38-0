-- Moderation name resets: a ceiling per moderator (the audit of 0234 now shows in the admin dashboard).
--
-- 0234 lets a chat moderator reset the name and the club name of a player in a room, and writes one
-- row per reset in moderation_name_resets. Nothing bounded how many. This file:
-- 1. adds an index for "the resets of this actor in the last hour";
-- 2. re-creates moderation_reset_name with the same body plus one rule: a moderator who already
--    has 10 resets in the last hour is refused with 'rate-limited' before anything changes. The
--    admin has no ceiling. The other refusals keep their order (forbidden, target, protected).
--
-- Additive: no table, column or row changes; the function keeps its signature and grants.

create index if not exists moderation_name_resets_actor_idx
  on public.moderation_name_resets (actor_auth_user_id, created_at desc);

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
  v_identity jsonb;
  v_previous jsonb;
  v_replacement text;
  v_changed boolean := true;
  v_log_id bigint;
  v_room uuid;
  v_recent integer;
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
