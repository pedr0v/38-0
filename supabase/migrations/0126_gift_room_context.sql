-- 0126: A gift that a player buys inside a multiplayer room announces itself in that room.
--
-- 1. The checkout stores the room on the billing attempt (billing_attempts.context).
-- 2. After the payment clears, the Woovi grant path calls record_multiplayer_room_gift.
-- 3. The RPC appends one public event to multiplayer_rooms.settings.giftEvents.
-- 4. The RPC also marks the active seats of the recipient as member.
--
-- The room snapshot already carries settings, so each client reads the list on its next snapshot.
-- The chat table stays unchanged: multiplayer_chat_messages.player_id is NOT NULL (0017).

-- ---------------------------------------------------------------------------
-- 1. Checkout context.

alter table public.billing_attempts
  add column if not exists context jsonb;

alter table public.billing_attempts
  drop constraint if exists billing_attempts_context_check;
alter table public.billing_attempts
  add constraint billing_attempts_context_check
  check (context is null or (jsonb_typeof(context) = 'object' and octet_length(context::text) <= 512));

comment on column public.billing_attempts.context is
  'Where the checkout started. A gift from a multiplayer room stores {room_id, room_code}.';

-- ---------------------------------------------------------------------------
-- 2. Only the gift RPC changes settings.giftEvents.
--
-- The multiplayer-room function writes settings from its own earlier read, guarded by updated_at.
-- The gift RPC does not change updated_at, so it never breaks those guards. This trigger puts
-- the current list back when a stale copy of settings would drop an event.

create or replace function public.preserve_multiplayer_room_gift_events()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('app.multiplayer_room_gift_write', true), '') = 'on' then
    return new;
  end if;
  new.settings := jsonb_set(
    coalesce(new.settings, '{}'::jsonb),
    '{giftEvents}',
    old.settings -> 'giftEvents',
    true
  );
  return new;
end;
$$;

revoke execute on function public.preserve_multiplayer_room_gift_events() from public, anon, authenticated;

drop trigger if exists preserve_multiplayer_room_gift_events on public.multiplayer_rooms;
create trigger preserve_multiplayer_room_gift_events
  before update of settings on public.multiplayer_rooms
  for each row
  when (
    old.settings ? 'giftEvents'
    and (new.settings -> 'giftEvents') is distinct from (old.settings -> 'giftEvents')
  )
  execute function public.preserve_multiplayer_room_gift_events();

-- ---------------------------------------------------------------------------
-- 3. The announcement.
--
-- The grant key makes the call idempotent: webhook, woovi-status and woovi-reconcile can all call
-- it for the same payment. The public event id is a hash, so the provider charge id stays private.

create or replace function public.record_multiplayer_room_gift(
  p_room_id uuid,
  p_grant_key text,
  p_payer_user_id uuid,
  p_recipient_user_id uuid,
  p_tier text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_event_id text;
  v_events jsonb;
  v_payer_name text;
  v_recipient_name text;
  v_recorded boolean := false;
  v_seats integer := 0;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_room_id is null
     or nullif(btrim(coalesce(p_grant_key, '')), '') is null
     or p_recipient_user_id is null
     or coalesce(p_tier, '') not in ('member', 'patron') then
    raise exception 'invalid multiplayer room gift' using errcode = '22000';
  end if;

  v_event_id := md5(btrim(p_grant_key));

  -- Seat claims and presence reconciliation take the same room lock, in the same order.
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then
    return jsonb_build_object('recorded', false, 'reason', 'room-not-found', 'seats', 0);
  end if;
  if v_room.status = 'finished' then
    return jsonb_build_object('recorded', false, 'reason', 'room-finished', 'seats', 0);
  end if;

  v_events := case
    when jsonb_typeof(v_room.settings -> 'giftEvents') = 'array' then v_room.settings -> 'giftEvents'
    else '[]'::jsonb
  end;

  if not exists (
    select 1 from jsonb_array_elements(v_events) as gift(item)
    where gift.item ->> 'id' = v_event_id
  ) then
    -- The seat name is what the room already shows. The profile name is the fallback.
    select left(btrim(player.display_name), 24) into v_payer_name
    from public.multiplayer_players player
    where player.room_id = p_room_id
      and player.auth_user_id = p_payer_user_id
      and player.is_cpu = false
      and nullif(btrim(player.display_name), '') is not null
    order by (player.draft_status <> 'left') desc, player.joined_at desc
    limit 1;
    if v_payer_name is null then
      select left(nullif(btrim(profile.display_name), ''), 24) into v_payer_name
      from public.profiles profile
      where profile.id = p_payer_user_id;
    end if;

    select left(btrim(player.display_name), 24) into v_recipient_name
    from public.multiplayer_players player
    where player.room_id = p_room_id
      and player.auth_user_id = p_recipient_user_id
      and player.is_cpu = false
      and nullif(btrim(player.display_name), '') is not null
    order by (player.draft_status <> 'left') desc, player.joined_at desc
    limit 1;
    if v_recipient_name is null then
      select left(nullif(btrim(profile.display_name), ''), 24) into v_recipient_name
      from public.profiles profile
      where profile.id = p_recipient_user_id;
    end if;

    v_events := v_events || jsonb_build_array(jsonb_build_object(
      'id', v_event_id,
      'at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payerName', coalesce(v_payer_name, 'Jogador'),
      'recipientName', coalesce(v_recipient_name, 'Jogador'),
      'tier', p_tier
    ));
    -- The room keeps the newest 20 events.
    select coalesce(jsonb_agg(gift.item order by gift.idx), '[]'::jsonb) into v_events
    from jsonb_array_elements(v_events) with ordinality as gift(item, idx)
    where gift.idx > jsonb_array_length(v_events) - 20;

    perform set_config('app.multiplayer_room_gift_write', 'on', true);
    update public.multiplayer_rooms
    set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{giftEvents}', v_events, true)
    where id = p_room_id;
    perform set_config('app.multiplayer_room_gift_write', 'off', true);
    v_recorded := true;
  end if;

  -- The recipient's open seats show the member frame on the next snapshot. A replay repeats this
  -- step, so a seat that joined after the first call also gets the flag.
  update public.multiplayer_players player
  set is_member = true
  from public.multiplayer_rooms room
  where room.id = player.room_id
    and room.status <> 'finished'
    and player.auth_user_id = p_recipient_user_id
    and player.is_cpu = false
    and player.draft_status <> 'left'
    and player.is_member is distinct from true;
  get diagnostics v_seats = row_count;

  return jsonb_build_object(
    'recorded', v_recorded,
    'reason', case when v_recorded then null else 'duplicate' end,
    'eventId', v_event_id,
    'seats', v_seats
  );
end;
$$;

revoke execute on function public.record_multiplayer_room_gift(uuid, text, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.record_multiplayer_room_gift(uuid, text, uuid, uuid, text)
  to service_role;
