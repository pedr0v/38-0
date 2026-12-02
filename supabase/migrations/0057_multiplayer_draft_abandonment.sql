-- Expiring an unfinished multiplayer draft is abandonment. Keep the human row as a `left`
-- identity record outside the playable slot range so saved sessions receive the precise outcome;
-- the Edge Function fills the newly free in-range slot through the normal deterministic CPU path.

create or replace function public.finalize_expired_multiplayer_draft(
  p_room_id uuid, p_started_at timestamptz, p_now timestamptz default now()
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status <> 'drafting' or v_room.started_at is distinct from p_started_at
     or v_room.settings ? 'draftInitialization' then
    return next v_room;
    return;
  end if;
  perform 1 from public.multiplayer_players where room_id = p_room_id for update;

  update public.multiplayer_players player set
    draft_status = 'left',
    slot_number = v_room.capacity + player.slot_number,
    last_seen_at = p_now
  where player.room_id = p_room_id and player.is_cpu = false
    and player.draft_status not in ('confirmed', 'left');

  return next v_room;
end;
$$;

revoke execute on function public.finalize_expired_multiplayer_draft(uuid, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.finalize_expired_multiplayer_draft(uuid, timestamptz, timestamptz)
  to service_role;
