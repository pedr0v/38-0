\set ON_ERROR_STOP on
-- Chat moderators (0161). The moderator applies the soft chat ban. The function refuses the admin,
-- any moderator and the moderator himself, and writes one audit row for each change.
begin;

create function pg_temp.moderator_error(
  p_actor uuid,
  p_target_player uuid,
  p_hours numeric,
  p_permanent boolean,
  p_unban boolean
)
returns text
language plpgsql
as $$
begin
  perform public.multiplayer_chat_moderator_ban(
    p_actor, 'admin-0161@example.invalid', '10000000-0000-4000-8000-000000016100',
    p_target_player, p_hours, p_permanent, p_unban, 'test', now()
  );
  return null;
exception when others then
  return sqlerrm;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000016101', 'admin-0161@example.invalid'),
  ('00000000-0000-4000-8000-000000016102', 'moderator-0161@example.invalid'),
  ('00000000-0000-4000-8000-000000016103', 'other-moderator-0161@example.invalid'),
  ('00000000-0000-4000-8000-000000016104', 'troll-0161@example.invalid'),
  ('00000000-0000-4000-8000-000000016105', null);

insert into public.profiles (id, display_name) values
  ('00000000-0000-4000-8000-000000016102', 'Moderator 0161')
on conflict (id) do update set display_name = excluded.display_name;

insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values
  ('00000000-0000-4000-8000-000000016102', 'db-verify'),
  ('00000000-0000-4000-8000-000000016103', 'db-verify');

insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version, created_at, updated_at
) values (
  '10000000-0000-4000-8000-000000016100', 'DBMODR', 'public',
  'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
  161, '{}', '00000000-0000-4000-8000-000000016104', 8, now(), now()
);

-- Seats: admin (with and without the admin flag on the seat), moderator, other moderator,
-- troll, guest account without e-mail and a CPU.
insert into public.multiplayer_players (
  id, room_id, slot_number, display_name, guest_token_hash, auth_user_id, is_admin, is_cpu,
  last_seen_at, joined_at
) values
  ('20000000-0000-4000-8000-000000016101', '10000000-0000-4000-8000-000000016100', 1, 'Admin', 't1',
   '00000000-0000-4000-8000-000000016101', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000016102', '10000000-0000-4000-8000-000000016100', 2, 'Moderator', 't2',
   '00000000-0000-4000-8000-000000016102', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000016103', '10000000-0000-4000-8000-000000016100', 3, 'Other Moderator', 't3',
   '00000000-0000-4000-8000-000000016103', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000016104', '10000000-0000-4000-8000-000000016100', 4, 'Troll', 't4',
   '00000000-0000-4000-8000-000000016104', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000016105', '10000000-0000-4000-8000-000000016100', 5, 'Guest', 't5',
   '00000000-0000-4000-8000-000000016105', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000016106', '10000000-0000-4000-8000-000000016100', 6, 'CPU 06', 'cpu-token',
   null, false, true, now(), now());

insert into public.multiplayer_chat_messages (room_id, player_id, display_name, body, created_at)
select '10000000-0000-4000-8000-000000016100', '20000000-0000-4000-8000-000000016104', 'Troll',
       'troll message ' || n, now() - interval '1 hour' + n * interval '1 second'
from generate_series(1, 3) n;
insert into public.multiplayer_chat_messages (room_id, player_id, display_name, body, created_at)
select '10000000-0000-4000-8000-000000016100', '20000000-0000-4000-8000-000000016102', 'Moderator',
       'room message ' || n, now() - interval '30 minutes' + n * interval '1 second'
from generate_series(1, 40) n;

do $$
declare
  v_admin uuid := '00000000-0000-4000-8000-000000016101';
  v_mod uuid := '00000000-0000-4000-8000-000000016102';
  v_other_mod uuid := '00000000-0000-4000-8000-000000016103';
  v_troll uuid := '00000000-0000-4000-8000-000000016104';
  v_guest uuid := '00000000-0000-4000-8000-000000016105';
  v_admin_seat uuid := '20000000-0000-4000-8000-000000016101';
  v_mod_seat uuid := '20000000-0000-4000-8000-000000016102';
  v_other_mod_seat uuid := '20000000-0000-4000-8000-000000016103';
  v_troll_seat uuid := '20000000-0000-4000-8000-000000016104';
  v_guest_seat uuid := '20000000-0000-4000-8000-000000016105';
  v_cpu_seat uuid := '20000000-0000-4000-8000-000000016106';
  v_result jsonb;
  v_log public.multiplayer_chat_moderation_log%rowtype;
  v_ban public.multiplayer_chat_bans%rowtype;
  v_error text;
begin
  -- Clients get no access to the tables or the function.
  if has_table_privilege('anon', 'public.multiplayer_chat_moderators', 'select')
     or has_table_privilege('authenticated', 'public.multiplayer_chat_moderators', 'select')
     or has_table_privilege('authenticated', 'public.multiplayer_chat_moderators', 'insert')
     or has_table_privilege('anon', 'public.multiplayer_chat_moderation_log', 'select')
     or has_table_privilege('authenticated', 'public.multiplayer_chat_moderation_log', 'select')
     or has_table_privilege('authenticated', 'public.multiplayer_chat_moderation_log', 'insert') then
    raise exception 'chat moderator tables are visible to clients';
  end if;
  if has_function_privilege('anon', 'public.multiplayer_chat_moderator_ban(uuid, text, uuid, uuid, numeric, boolean, boolean, text, timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.multiplayer_chat_moderator_ban(uuid, text, uuid, uuid, numeric, boolean, boolean, text, timestamptz)', 'execute') then
    raise exception 'clients can call the moderator ban function';
  end if;
  if not has_function_privilege('service_role', 'public.multiplayer_chat_moderator_ban(uuid, text, uuid, uuid, numeric, boolean, boolean, text, timestamptz)', 'execute') then
    raise exception 'the edge function cannot call the moderator ban function';
  end if;

  -- A non-moderator gets forbidden, also against an ordinary player.
  v_error := pg_temp.moderator_error(v_troll, v_guest_seat, 24, false, false);
  if v_error is distinct from 'forbidden' then raise exception 'non-moderator was not refused: %', v_error; end if;
  v_error := pg_temp.moderator_error(v_admin, v_troll_seat, 24, false, false);
  if v_error is distinct from 'forbidden' then
    raise exception 'the admin account must use the admin path, not the moderator path: %', v_error;
  end if;

  -- Protected targets: the admin (by e-mail and by seat flag), another moderator and self.
  v_error := pg_temp.moderator_error(v_mod, v_admin_seat, 24, false, false);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'admin by e-mail: %', v_error; end if;
  v_error := pg_temp.moderator_error(v_mod, v_admin_seat, null, false, true);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'admin unban: %', v_error; end if;
  update public.multiplayer_players set is_admin = true where id = v_troll_seat;
  v_error := pg_temp.moderator_error(v_mod, v_troll_seat, 24, false, false);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'admin by seat flag: %', v_error; end if;
  update public.multiplayer_players set is_admin = false where id = v_troll_seat;
  v_error := pg_temp.moderator_error(v_mod, v_other_mod_seat, null, true, false);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'other moderator: %', v_error; end if;
  v_error := pg_temp.moderator_error(v_mod, v_mod_seat, 24, false, false);
  if v_error is distinct from 'chat-moderation-protected-target' then raise exception 'self: %', v_error; end if;
  v_error := pg_temp.moderator_error(v_mod, v_cpu_seat, 24, false, false);
  if v_error is distinct from 'invalid-chat-ban-target' then raise exception 'cpu: %', v_error; end if;
  if exists (select 1 from public.multiplayer_chat_bans where auth_user_id in (v_admin, v_mod, v_other_mod))
     or exists (select 1 from public.multiplayer_chat_moderation_log) then
    raise exception 'a refused change wrote a ban or a log row';
  end if;

  -- Invalid changes: no mode, two modes, zero hours.
  v_error := pg_temp.moderator_error(v_mod, v_troll_seat, null, false, false);
  if v_error is distinct from 'invalid-chat-ban' then raise exception 'no mode: %', v_error; end if;
  v_error := pg_temp.moderator_error(v_mod, v_troll_seat, 24, true, false);
  if v_error is distinct from 'invalid-chat-ban' then raise exception 'two modes: %', v_error; end if;
  v_error := pg_temp.moderator_error(v_mod, v_troll_seat, 0, false, false);
  if v_error is distinct from 'invalid-chat-ban' then raise exception 'zero hours: %', v_error; end if;

  -- Without the admin e-mail the function fails closed.
  begin
    perform public.multiplayer_chat_moderator_ban(
      v_mod, ' ', '10000000-0000-4000-8000-000000016100', v_troll_seat, 24, false, false, null, now()
    );
    raise exception 'missing admin e-mail was accepted';
  exception when others then
    if sqlerrm <> 'invalid-admin-email' then raise; end if;
  end;

  -- A moderator bans the troll for 24 hours. The ban and the log row commit together.
  v_result := public.multiplayer_chat_moderator_ban(
    v_mod, 'ADMIN-0161@example.invalid ', '10000000-0000-4000-8000-000000016100', v_troll_seat,
    24, false, false, '  flood   in chat ', now()
  );
  select * into v_ban from public.multiplayer_chat_bans where auth_user_id = v_troll;
  if not found or v_ban.created_by <> 'moderator-0161@example.invalid' or v_ban.reason <> 'flood in chat'
     or v_ban.banned_until <> now() + interval '24 hours' then
    raise exception 'moderator ban row is wrong: %', to_jsonb(v_ban);
  end if;
  select * into v_log from public.multiplayer_chat_moderation_log where id = (v_result->>'log_id')::uuid;
  if not found or v_log.action <> 'ban' or v_log.actor_auth_user_id <> v_mod
     or v_log.actor_email <> 'moderator-0161@example.invalid' or v_log.actor_name <> 'Moderator 0161'
     or v_log.target_auth_user_id <> v_troll or v_log.target_player_id <> v_troll_seat
     or v_log.target_name <> 'Troll' or v_log.room_code <> 'DBMODR' or v_log.ban_permanent
     or v_log.banned_until <> v_ban.banned_until or v_log.previous_ban is not null then
    raise exception 'moderator ban log is wrong: %', to_jsonb(v_log);
  end if;
  -- The context keeps the last 30 room messages plus the older target messages.
  if jsonb_array_length(v_log.context) <> 33
     or (select count(*) from jsonb_array_elements(v_log.context) item where (item->>'is_target')::boolean) <> 3
     or v_log.context->0->>'body' <> 'troll message 1'
     or v_log.context->32->>'body' <> 'room message 40' then
    raise exception 'moderator ban context is wrong: %', v_log.context;
  end if;

  -- A guest account without e-mail is an ordinary target.
  v_result := public.multiplayer_chat_moderator_ban(
    v_mod, 'admin-0161@example.invalid', '10000000-0000-4000-8000-000000016100', v_guest_seat,
    null, true, false, null, now()
  );
  if not exists (
    select 1 from public.multiplayer_chat_bans
    where auth_user_id = v_guest and banned_until is null
  ) then
    raise exception 'guest permanent ban is missing';
  end if;

  -- The moderator can lift a ban that the admin applied. The log keeps the admin ban.
  update public.multiplayer_chat_bans
  set banned_until = null, reason = 'admin reason', created_by = 'admin-0161@example.invalid'
  where auth_user_id = v_troll;
  v_result := public.multiplayer_chat_moderator_ban(
    v_mod, 'admin-0161@example.invalid', '10000000-0000-4000-8000-000000016100', v_troll_seat,
    null, false, true, null, now()
  );
  select * into v_log from public.multiplayer_chat_moderation_log where id = (v_result->>'log_id')::uuid;
  if exists (select 1 from public.multiplayer_chat_bans where auth_user_id = v_troll)
     or v_log.action <> 'unban'
     or v_log.previous_ban->>'created_by' <> 'admin-0161@example.invalid'
     or v_log.previous_ban->>'reason' <> 'admin reason'
     or v_log.previous_ban->'banned_until' <> 'null'::jsonb then
    raise exception 'unban of an admin ban is wrong: %', to_jsonb(v_log);
  end if;

  -- A removed moderator loses the power at once.
  delete from public.multiplayer_chat_moderators where auth_user_id = v_mod;
  v_error := pg_temp.moderator_error(v_mod, v_troll_seat, 24, false, false);
  if v_error is distinct from 'forbidden' then raise exception 'removed moderator: %', v_error; end if;
  if (select count(*) from public.multiplayer_chat_moderation_log) <> 3 then
    raise exception 'unexpected log row count';
  end if;
end;
$$;

rollback;
