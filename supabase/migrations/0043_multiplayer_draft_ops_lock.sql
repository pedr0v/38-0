-- 0043: multiplayer draft ops lock.
--
-- Closes the multiplayer draft F5 exploit: the in-browser draft is recreated from the same seed
-- on reload with a full reroll budget, so a player could scout every squad, redraft an optimized
-- XI and submit a fresh trace the verifier happily accepted. The server now keeps each seat's
-- draft operation trace (multiplayer_players.draft_ops, written by draft_progress as a
-- monotonically extending prefix) and confirm_draft rejects any submitted trace that does not
-- extend the stored ops. This migration adds the ops column and makes the confirmation commit
-- one-shot so a second confirm can never overwrite an already locked XI.

alter table public.multiplayer_players
  add column if not exists draft_ops jsonb not null default '[]'::jsonb;

-- Same definition as 0036, plus `and draft_status <> 'confirmed'` on the player UPDATE:
-- confirmation is one-shot. Re-confirming (retry after a lost response, or a redraft attempt
-- after F5) can never replace the XI that already locked in.
create or replace function public.commit_multiplayer_draft_confirmation(
  p_room_id uuid,
  p_player_id uuid,
  p_user_id uuid,
  p_started_at timestamptz,
  p_xi jsonb,
  p_average integer,
  p_now timestamptz default now()
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_player_id uuid;
  v_active_count integer;
  v_confirmed_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or p_average is null or p_average < 1 or p_average > 100
     or not (case when jsonb_typeof(p_xi) = 'array' then jsonb_array_length(p_xi) = 11 else false end) then
    raise exception 'invalid-draft-confirmation' using errcode = '22000';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status not in ('drafting', 'ready') or v_room.started_at is distinct from p_started_at
     or v_room.settings ? 'draftInitialization' or v_room.settings ? 'simulationClaim' then
    raise exception 'draft-confirmation-window-closed' using errcode = '40001';
  end if;

  update public.multiplayer_players set
    draft_status = 'confirmed', picks_count = 11, average = p_average, xi = p_xi,
    confirmed_at = p_now, last_seen_at = p_now
  where id = p_player_id and room_id = p_room_id and auth_user_id = p_user_id
    and is_cpu = false and draft_status <> 'left' and draft_status <> 'confirmed'
  returning id into v_player_id;
  if v_player_id is null then
    raise exception 'draft-confirmation-player-lost' using errcode = '40001';
  end if;

  if v_room.status = 'drafting' then
    select count(*), count(*) filter (where draft_status = 'confirmed')
    into v_active_count, v_confirmed_count
    from public.multiplayer_players
    where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
    if v_active_count > 0 and v_confirmed_count >= v_active_count then
      update public.multiplayer_rooms set status = 'ready', updated_at = p_now
      where id = p_room_id
      returning * into v_room;
    end if;
  end if;
  return next v_room;
end;
$$;

revoke execute on function public.commit_multiplayer_draft_confirmation(
  uuid, uuid, uuid, timestamptz, jsonb, integer, timestamptz
) from public, anon, authenticated;
grant execute on function public.commit_multiplayer_draft_confirmation(
  uuid, uuid, uuid, timestamptz, jsonb, integer, timestamptz
) to service_role;
