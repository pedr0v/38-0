-- 0238: a room gift notice names the accounts of the payer and of the recipient.
--
-- The notice of a paid gift (0126) kept two texts in multiplayer_rooms.settings.giftEvents,
-- payerName and recipientName, copied from the seats when the payment cleared. Nothing said whose
-- names they were, so a name reset (admin_reset_display_name, moderation_reset_name) renamed the
-- seat, the chat lines and the rankings of the account, and the notice went on showing the name
-- that had just been reset, to everyone in the room, also after a reload.
--
-- 1. record_multiplayer_room_gift also writes payerUserId and recipientUserId on the event. The
--    room function (multiplayer-room, _shared/roomGift.ts) then shows the name the account has in
--    the room now: the name of its seat row, or the name of its profile once that row went to
--    another player (claim_multiplayer_room_seat, 0075, gives the 'left' row of a lobby slot to the
--    next player). The account is the key, never the seat row, so the next player in the slot
--    never gets the notice. The ids are not sent to the clients.
-- 2. The events that already exist in a room get their accounts from membership_gifts, the row the
--    same payment wrote with the same grant key (the event id is its md5). An event with no such
--    row stays as it is and goes on showing the names it holds.
--
-- admin_reset_display_name does not change: the reset already renames the seat rows and the
-- profile, which is where the name of the notice now comes from. The file can be applied again:
-- the second application changes nothing.

-- ---------------------------------------------------------------------------
-- 1. The announcement. Previous definition: 0126. The only change is the two account ids on the
--    event.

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

    -- The accounts stay in the database: the room snapshot sends names only (publicRoomGiftEvents).
    -- The two names are what a function from before this migration shows, and nothing else reads
    -- them once the event names its accounts. An account that no longer exists leaves no key.
    v_events := v_events || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'id', v_event_id,
      'at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payerName', coalesce(v_payer_name, 'Jogador'),
      'recipientName', coalesce(v_recipient_name, 'Jogador'),
      'payerUserId', p_payer_user_id,
      'recipientUserId', p_recipient_user_id,
      'tier', p_tier
    )));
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

-- ---------------------------------------------------------------------------
-- 2. The accounts of the events that already exist.
--
-- Only the keys an event does not have are added; names, time and tier are not touched. A gift
-- whose payer account was deleted (payer_user_id is null) gets the recipient only. The 0126
-- trigger puts the stored list back on any other write, so the write is flagged like the RPC's.

do $$
begin
  perform set_config('app.multiplayer_room_gift_write', 'on', true);

  update public.multiplayer_rooms room
  set settings = jsonb_set(room.settings, '{giftEvents}', known.events, true)
  from (
    select target.id,
      jsonb_agg(
        case when jsonb_typeof(gift.item) = 'object' then
          jsonb_strip_nulls(jsonb_build_object(
            'payerUserId', purchase.payer_user_id,
            'recipientUserId', purchase.recipient_user_id
          )) || gift.item
        else gift.item end
        order by gift.idx
      ) as events
    from public.multiplayer_rooms target
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(target.settings -> 'giftEvents') = 'array'
        then target.settings -> 'giftEvents' else '[]'::jsonb end
    ) with ordinality as gift(item, idx)
    left join public.membership_gifts purchase
      on jsonb_typeof(gift.item) = 'object'
     and md5(btrim(purchase.grant_key)) = gift.item ->> 'id'
    group by target.id
  ) known
  where room.id = known.id
    and (room.settings -> 'giftEvents') is distinct from known.events;

  perform set_config('app.multiplayer_room_gift_write', 'off', true);
end;
$$;
