\set ON_ERROR_STOP on
-- Moderation name resets: the ceiling of a moderator (0236). A moderator with 10 resets in the
-- last hour is refused with 'rate-limited' and nothing changes; an older reset, another moderator
-- and the admin are not counted against him. The rest of the function is in moderation-name-reset.sql.
begin;

create function pg_temp.reset_error(
  p_actor uuid,
  p_is_admin boolean,
  p_kind text,
  p_target_user uuid,
  p_room uuid,
  p_target_player uuid
)
returns text
language plpgsql
as $$
begin
  perform public.moderation_reset_name(p_actor, p_is_admin, 'admin-0236@example.invalid', p_kind, p_target_user, p_room, p_target_player);
  return null;
exception when others then
  return sqlerrm;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000023601', 'admin-0236@example.invalid'),
  ('00000000-0000-4000-8000-000000023602', 'moderator-0236@example.invalid'),
  ('00000000-0000-4000-8000-000000023603', 'other-moderator-0236@example.invalid'),
  ('00000000-0000-4000-8000-000000023604', 'troll-0236@example.invalid');

insert into public.profiles (id, display_name) values
  ('00000000-0000-4000-8000-000000023601', 'Admin 0236'),
  ('00000000-0000-4000-8000-000000023602', 'Moderator 0236'),
  ('00000000-0000-4000-8000-000000023603', 'Other Moderator 0236'),
  ('00000000-0000-4000-8000-000000023604', 'Troll 0236')
on conflict (id) do update set display_name = excluded.display_name;

update public.profiles
set club_identity = jsonb_build_object('clubName', 'Bad Club 0236', 'initials', 'BAD', 'stadium', 'Bad Arena 0236')
where id = '00000000-0000-4000-8000-000000023604';

insert into public.multiplayer_chat_moderators (auth_user_id, created_by) values
  ('00000000-0000-4000-8000-000000023602', 'db-verify'),
  ('00000000-0000-4000-8000-000000023603', 'db-verify');

insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version, created_at, updated_at
) values
  ('10000000-0000-4000-8000-000000023600', 'DBRATE', 'public',
   'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby',
   236, '{}', '00000000-0000-4000-8000-000000023604', 8, now(), now());

insert into public.multiplayer_players (
  id, room_id, slot_number, display_name, guest_token_hash, auth_user_id, is_admin, is_cpu,
  last_seen_at, joined_at
) values
  ('20000000-0000-4000-8000-000000023601', '10000000-0000-4000-8000-000000023600', 1, 'Admin 0236', 'r1',
   '00000000-0000-4000-8000-000000023601', false, false, now(), now()),
  ('20000000-0000-4000-8000-000000023604', '10000000-0000-4000-8000-000000023600', 4, 'Troll 0236', 'r4',
   '00000000-0000-4000-8000-000000023604', false, false, now(), now());

do $$
declare
  v_admin uuid := '00000000-0000-4000-8000-000000023601';
  v_mod uuid := '00000000-0000-4000-8000-000000023602';
  v_other_mod uuid := '00000000-0000-4000-8000-000000023603';
  v_troll uuid := '00000000-0000-4000-8000-000000023604';
  v_room uuid := '10000000-0000-4000-8000-000000023600';
  v_admin_seat uuid := '20000000-0000-4000-8000-000000023601';
  v_troll_seat uuid := '20000000-0000-4000-8000-000000023604';
  v_sig text := 'public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)';
  v_result jsonb;
  v_name text;
  v_error text;
begin
  -- 0236 keeps the function closed to clients and open to the edge functions.
  if has_function_privilege('anon', v_sig, 'execute')
     or has_function_privilege('authenticated', v_sig, 'execute')
     or not has_function_privilege('service_role', v_sig, 'execute') then
    raise exception 'moderation name reset ceiling: the grants of the function changed';
  end if;
  if to_regclass('public.moderation_name_resets_actor_idx') is null then
    raise exception 'moderation name reset ceiling: the actor index is missing';
  end if;

  -- 9 resets of the moderator in the last hour, and one from 61 minutes ago that no longer counts.
  insert into public.moderation_name_resets (actor_auth_user_id, actor_role, target_auth_user_id, kind, previous, replacement, created_at)
  select v_mod, 'moderator', v_troll, 'display_name', jsonb_build_object('display_name', 'Old ' || n), 'Jogador' || n,
         now() - (n || ' minutes')::interval
  from generate_series(1, 9) as n;
  insert into public.moderation_name_resets (actor_auth_user_id, actor_role, target_auth_user_id, kind, previous, replacement, created_at)
  values (v_mod, 'moderator', v_troll, 'display_name', '{"display_name": "Older"}', 'JogadorOld', now() - interval '61 minutes');

  -- The 10th reset of the hour passes.
  v_result := public.moderation_reset_name(v_mod, false, 'admin-0236@example.invalid', 'display_name', null, v_room, v_troll_seat);
  v_name := v_result->>'display_name';
  if v_name is null or (select display_name from public.profiles where id = v_troll) <> v_name then
    raise exception 'moderation name reset ceiling: the 10th reset of the hour was refused: %', v_result;
  end if;

  -- The 11th is refused, for both names, and changes nothing.
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room, v_troll_seat);
  if v_error is distinct from 'rate-limited' then
    raise exception 'moderation name reset ceiling: the 11th name reset of the hour passed: %', v_error;
  end if;
  v_error := pg_temp.reset_error(v_mod, false, 'club_name', null, v_room, v_troll_seat);
  if v_error is distinct from 'rate-limited' then
    raise exception 'moderation name reset ceiling: the 11th club reset of the hour passed: %', v_error;
  end if;
  if (select display_name from public.profiles where id = v_troll) <> v_name
     or (select club_identity->>'clubName' from public.profiles where id = v_troll) <> 'Bad Club 0236'
     or (select count(*) from public.moderation_name_resets where actor_auth_user_id = v_mod) <> 11 then
    raise exception 'moderation name reset ceiling: a refused reset wrote something';
  end if;

  -- The other refusals keep their place: a protected target is still told so.
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room, v_admin_seat);
  if v_error is distinct from 'chat-moderation-protected-target' then
    raise exception 'moderation name reset ceiling: a protected target got another refusal: %', v_error;
  end if;

  -- Another moderator has his own count.
  v_result := public.moderation_reset_name(v_other_mod, false, 'admin-0236@example.invalid', 'club_name', null, v_room, v_troll_seat);
  if (v_result->>'changed')::boolean is not true
     or (select club_identity->>'clubName' from public.profiles where id = v_troll) <> '' then
    raise exception 'moderation name reset ceiling: another moderator was refused: %', v_result;
  end if;

  -- The admin has no ceiling, even with more than 10 resets in the hour.
  insert into public.moderation_name_resets (actor_auth_user_id, actor_role, target_auth_user_id, kind, previous, replacement)
  select v_admin, 'admin', v_troll, 'display_name', jsonb_build_object('display_name', 'Admin old ' || n), 'Jogador' || n
  from generate_series(1, 12) as n;
  v_result := public.moderation_reset_name(v_admin, true, 'admin-0236@example.invalid', 'display_name', v_troll, null, null);
  if v_result->>'display_name' is null or v_result->>'display_name' = v_name then
    raise exception 'moderation name reset ceiling: the admin was refused: %', v_result;
  end if;

  -- Once the oldest counted reset leaves the hour, the moderator may reset again.
  update public.moderation_name_resets
  set created_at = now() - interval '2 hours'
  where actor_auth_user_id = v_mod and previous = '{"display_name": "Old 9"}';
  v_error := pg_temp.reset_error(v_mod, false, 'display_name', null, v_room, v_troll_seat);
  if v_error is not null then
    raise exception 'moderation name reset ceiling: the moderator stayed refused after the hour: %', v_error;
  end if;
end;
$$;

rollback;
