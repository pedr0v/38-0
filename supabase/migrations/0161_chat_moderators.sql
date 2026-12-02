-- Chat moderators for the multiplayer chat.
--
-- 1. multiplayer_chat_moderators lists the accounts that can apply and remove the soft chat ban
--    (multiplayer_chat_bans, 0058). The admin is not in this table. The edge function keeps the
--    admin e-mail check (ADMIN_EMAIL).
-- 2. multiplayer_chat_moderation_log keeps each ban and unban that a moderator applies. Each row
--    keeps the moderator, the target, the room, the reason, the replaced ban and the room chat at
--    the time of the action. Rooms and their chat get deleted later, so the row keeps a copy.
-- 3. multiplayer_chat_moderator_ban applies one moderator change and writes its log row in one
--    transaction. It reads the moderator row on each call, so a removed moderator loses the
--    power at once. It refuses the admin, any moderator and the moderator himself as targets.
-- 4. The seed adds moderator@example.invalid from auth.users.
--
-- Only the service role (edge functions) can read or write these tables and call the function.
-- To remove a moderator, delete the row:
--   delete from public.multiplayer_chat_moderators where auth_user_id = '<id>';
begin;

create table public.multiplayer_chat_moderators (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by text not null
);

alter table public.multiplayer_chat_moderators enable row level security;
revoke all on table public.multiplayer_chat_moderators from anon, authenticated;
grant all on table public.multiplayer_chat_moderators to service_role;

create table public.multiplayer_chat_moderation_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  actor_auth_user_id uuid not null,
  actor_email text,
  actor_name text,
  action text not null check (action in ('ban', 'unban')),
  target_auth_user_id uuid not null,
  target_player_id uuid,
  target_name text,
  room_id uuid,
  room_code text,
  banned_until timestamptz,
  ban_permanent boolean not null default false,
  reason text,
  previous_ban jsonb,
  context jsonb not null default '[]'::jsonb
);

create index multiplayer_chat_moderation_log_created_idx
  on public.multiplayer_chat_moderation_log (created_at desc);

alter table public.multiplayer_chat_moderation_log enable row level security;
revoke all on table public.multiplayer_chat_moderation_log from anon, authenticated;
grant all on table public.multiplayer_chat_moderation_log to service_role;

create function public.multiplayer_chat_moderator_ban(
  p_actor_user_id uuid,
  p_admin_email text,
  p_room_id uuid,
  p_target_player_id uuid,
  p_ban_hours numeric,
  p_ban_permanent boolean,
  p_unban boolean,
  p_reason text,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin_email text := lower(trim(coalesce(p_admin_email, '')));
  v_target public.multiplayer_players%rowtype;
  v_target_email text;
  v_actor_email text;
  v_actor_name text;
  v_room_code text;
  v_previous public.multiplayer_chat_bans%rowtype;
  v_previous_ban jsonb;
  v_action text;
  v_banned_until timestamptz;
  v_reason text;
  v_context jsonb;
  v_log_id uuid;
begin
  if p_actor_user_id is null or p_room_id is null or p_target_player_id is null or p_now is null then
    raise exception 'invalid-chat-ban' using errcode = '22023';
  end if;
  -- Fail closed: without the admin e-mail the function cannot protect the admin.
  if v_admin_email = '' then
    raise exception 'invalid-admin-email' using errcode = '22023';
  end if;

  -- Read the moderator row on each call. A removed moderator loses the power at once.
  perform 1 from public.multiplayer_chat_moderators where auth_user_id = p_actor_user_id;
  if not found then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if (p_ban_hours is not null)::integer
     + coalesce(p_ban_permanent, false)::integer
     + coalesce(p_unban, false)::integer <> 1 then
    raise exception 'invalid-chat-ban' using errcode = '22023';
  end if;
  if p_ban_hours is not null and (p_ban_hours = 'NaN'::numeric or p_ban_hours <= 0 or p_ban_hours > 87600) then
    raise exception 'invalid-chat-ban' using errcode = '22023';
  end if;

  select * into v_target
  from public.multiplayer_players
  where id = p_target_player_id and room_id = p_room_id;
  if not found or v_target.is_cpu or v_target.auth_user_id is null then
    raise exception 'invalid-chat-ban-target' using errcode = '22023';
  end if;

  -- Protected targets: the moderator himself, any moderator and the admin.
  select lower(trim(coalesce(users.email, ''))) into v_target_email
  from auth.users users
  where users.id = v_target.auth_user_id;
  if v_target.auth_user_id = p_actor_user_id
     or exists (
       select 1 from public.multiplayer_chat_moderators
       where auth_user_id = v_target.auth_user_id
     )
     or coalesce(v_target.is_admin, false)
     or coalesce(v_target_email, '') = v_admin_email then
    raise exception 'chat-moderation-protected-target' using errcode = '42501';
  end if;

  select * into v_previous
  from public.multiplayer_chat_bans
  where auth_user_id = v_target.auth_user_id
  for update;
  if found then
    v_previous_ban := jsonb_build_object(
      'banned_until', v_previous.banned_until,
      'reason', v_previous.reason,
      'created_at', v_previous.created_at,
      'created_by', v_previous.created_by
    );
  end if;

  select users.email into v_actor_email from auth.users users where users.id = p_actor_user_id;
  select profiles.display_name into v_actor_name from public.profiles profiles where profiles.id = p_actor_user_id;
  select rooms.code into v_room_code from public.multiplayer_rooms rooms where rooms.id = p_room_id;
  v_reason := left(nullif(regexp_replace(trim(coalesce(p_reason, '')), '\s+', ' ', 'g'), ''), 200);

  if coalesce(p_unban, false) then
    v_action := 'unban';
    delete from public.multiplayer_chat_bans where auth_user_id = v_target.auth_user_id;
  else
    v_action := 'ban';
    v_banned_until := case
      when coalesce(p_ban_permanent, false) then null
      else p_now + make_interval(secs => (p_ban_hours * 3600)::double precision)
    end;
    insert into public.multiplayer_chat_bans (auth_user_id, banned_until, reason, created_at, created_by)
    values (
      v_target.auth_user_id,
      v_banned_until,
      v_reason,
      p_now,
      coalesce(nullif(trim(v_actor_email), ''), p_actor_user_id::text)
    )
    on conflict (auth_user_id) do update set
      banned_until = excluded.banned_until,
      reason = excluded.reason,
      created_at = excluded.created_at,
      created_by = excluded.created_by;
  end if;

  -- Keep the last 30 room messages and the last 10 target messages in this room.
  select coalesce(jsonb_agg(jsonb_build_object(
      'display_name', chat.display_name,
      'body', chat.body,
      'created_at', chat.created_at,
      'is_target', chat.player_id = v_target.id
    ) order by chat.created_at, chat.id), '[]'::jsonb)
  into v_context
  from (
    (
      select message.id, message.player_id, message.display_name, message.body, message.created_at
      from public.multiplayer_chat_messages message
      where message.room_id = p_room_id
      order by message.created_at desc, message.id desc
      limit 30
    )
    union
    (
      select message.id, message.player_id, message.display_name, message.body, message.created_at
      from public.multiplayer_chat_messages message
      where message.room_id = p_room_id and message.player_id = v_target.id
      order by message.created_at desc, message.id desc
      limit 10
    )
  ) chat;

  insert into public.multiplayer_chat_moderation_log (
    created_at,
    actor_auth_user_id,
    actor_email,
    actor_name,
    action,
    target_auth_user_id,
    target_player_id,
    target_name,
    room_id,
    room_code,
    banned_until,
    ban_permanent,
    reason,
    previous_ban,
    context
  ) values (
    p_now,
    p_actor_user_id,
    v_actor_email,
    v_actor_name,
    v_action,
    v_target.auth_user_id,
    v_target.id,
    v_target.display_name,
    p_room_id,
    v_room_code,
    v_banned_until,
    v_action = 'ban' and coalesce(p_ban_permanent, false),
    v_reason,
    v_previous_ban,
    v_context
  )
  returning id into v_log_id;

  return jsonb_build_object(
    'action', v_action,
    'banned_until', v_banned_until,
    'log_id', v_log_id
  );
end;
$$;

revoke all on function public.multiplayer_chat_moderator_ban(uuid, text, uuid, uuid, numeric, boolean, boolean, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.multiplayer_chat_moderator_ban(uuid, text, uuid, uuid, numeric, boolean, boolean, text, timestamptz)
  to service_role;

-- Seed the first moderator from auth.users. Nothing is inserted if the account does not exist.
insert into public.multiplayer_chat_moderators (auth_user_id, created_by)
select users.id, 'migration 0161'
from auth.users users
where lower(trim(users.email)) = 'moderator@example.invalid'
on conflict (auth_user_id) do nothing;

do $$
begin
  if not exists (
    select 1
    from public.multiplayer_chat_moderators moderators
    join auth.users users on users.id = moderators.auth_user_id
    where lower(trim(users.email)) = 'moderator@example.invalid'
  ) then
    raise notice 'moderator@example.invalid has no account. No chat moderator was added.';
  end if;
end;
$$;

commit;
