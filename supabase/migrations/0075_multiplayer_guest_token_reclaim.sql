-- Claiming a multiplayer seat must be serialized per room. The unique
-- constraints remain the final guard, but this keeps normal joins from racing
-- on the same open slot when a lobby is filling fast.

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
declare
  v_room public.multiplayer_rooms%rowtype;
  v_existing public.multiplayer_players%rowtype;
  v_reusable public.multiplayer_players%rowtype;
  v_player public.multiplayer_players%rowtype;
  v_slot integer;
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

revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz) from public;
revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz) from anon;
revoke execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz) from authenticated;
grant execute on function public.claim_multiplayer_room_seat(uuid, uuid, text, text, text, boolean, boolean, timestamptz) to service_role;
