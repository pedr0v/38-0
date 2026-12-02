-- Multiplayer Phase 3 (issue #1, refactor plan 3.3): the notice of a paid gift in a Durable Object
-- room.
--
-- A player inside a multiplayer room can buy a membership gift for another player over Woovi PIX.
-- In a legacy room the notice goes like this (0126, 0238; supabase/functions/_shared/roomGift.ts):
-- woovi-checkout checks the room (multiplayer_rooms, multiplayer_players) and stores
-- {room_id, room_code} on billing_attempts.context; once the payment clears, the Woovi grant path
-- calls record_multiplayer_room_gift, which appends the event to multiplayer_rooms.settings.giftEvents,
-- and the room snapshot shows it. A Durable Object room has no row in multiplayer_rooms: its state
-- lives in the room, and Postgres holds its directory row and one member row per account
-- (multiplayer_room_directory, multiplayer_room_members, 0246). The legacy lookup therefore answered
-- `room-not-found` for every Durable Object room, and the gift went out with no notice.
--
-- This file gives the Edge Functions the same three steps for a Durable Object room, keyed by the
-- directory:
--
-- 1. mp_room_gifts (table): the gift events of the directory rooms, one row per room and event. The
--    event id is md5(btrim(grant key)), the id of 0238, so a replay of the payment (webhook, status
--    poll, reconcile) finds the row it wrote and records nothing twice. The row holds the two
--    accounts and the tier, never a name: the room shows the name each account has in it now (its
--    seat, mpCore/room.ts roomGiftNotices), so a name reset reaches the notice too. Deleting an
--    account sets its id to null and keeps the row (the room then shows 'Jogador',
--    ROOM_GIFT_UNKNOWN_NAME); deleting the directory row deletes its gifts.
-- 2. mp_room_gift_room: what woovi-checkout asks when the code names no legacy room. The room must
--    have a directory row, must not be finished, and the payer must hold an active member row in it.
-- 3. mp_room_gift_record: what the Woovi grant path calls when the attempt's context says
--    `runtime: 'do'`. It answers like record_multiplayer_room_gift: recorded, duplicate,
--    room-not-found or room-finished.
-- 4. mp_room_gifts (function): the newest 20 gifts of a room (ROOM_GIFT_EVENT_LIMIT), oldest first,
--    with the accounts and no name. The Durable Object room pulls the list through mp-api, which
--    calls it as mp_api_writer.
--
-- A Durable Object room counts as finished when its directory row says `finished` or when it is
-- older than the lifetime of a room (6 h, ROOM_LIFETIME_MS of mpCore/room.ts), the rule of the lobby
-- lists (0251): a room whose finish has not reached the directory yet (the sink down) stops taking
-- gifts at 6 h at the latest.
--
-- Grants: the table is for service_role only (RLS on, no policy). mp_room_gift_room and
-- mp_room_gift_record are executable by service_role only: the Edge Functions call them. mp_room_gifts
-- is executable by service_role and mp_api_writer, and reads nothing but the table; mp_api_writer
-- gets no grant on the table or on any other function of this file. The three functions are SECURITY DEFINER with an
-- empty search_path. Nothing here writes the legacy tables, and CREATE TABLE and CREATE FUNCTION lock
-- no live table.

-- 1. The gift events of the directory rooms.
create table public.mp_room_gifts (
  room_id uuid not null references public.multiplayer_room_directory (room_id) on delete cascade,
  -- md5(btrim(grant key)), as the event id of record_multiplayer_room_gift (0238).
  event_id text not null check (event_id ~ '^[0-9a-f]{32}$'),
  payer_user_id uuid references auth.users (id) on delete set null,
  recipient_user_id uuid references auth.users (id) on delete set null,
  tier text not null check (tier in ('member', 'patron')),
  created_at timestamptz not null default now(),
  primary key (room_id, event_id)
);

alter table public.mp_room_gifts enable row level security;
-- No policy: only the definer functions below and service_role touch it.
revoke all on table public.mp_room_gifts from public, anon, authenticated, mp_api_writer, mp_api_reader;
grant all on table public.mp_room_gifts to service_role;

-- 2. The room a gift checkout names, when the code names no legacy room. Answers
--      {"ok": true, "roomId": <uuid>, "code": <code>}
--    or {"ok": false, "reason": r}, r one of:
--      room-not-found      no code, a code that is not a room code, no payer, or no directory row;
--      room-finished       the directory row says finished, or the room is older than 6 h;
--      payer-seat-missing  the payer holds no active member row in the room.
--    The code is read in upper case, as the room shows it. Reads only.
create function public.mp_room_gift_room(p_code text, p_payer_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_code text := upper(btrim(p_code));
  v_room public.multiplayer_room_directory%rowtype;
begin
  if v_code is null or v_code !~ '^[A-Z0-9]{4,8}$' or p_payer_user_id is null then
    return jsonb_build_object('ok', false, 'reason', 'room-not-found');
  end if;

  select * into v_room from public.multiplayer_room_directory d where d.code = v_code;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'room-not-found');
  end if;
  if v_room.status = 'finished' or v_room.created_at < now() - interval '6 hours' then
    return jsonb_build_object('ok', false, 'reason', 'room-finished');
  end if;

  if not exists (
    select 1 from public.multiplayer_room_members m
    where m.room_id = v_room.room_id and m.user_id = p_payer_user_id and m.active
  ) then
    return jsonb_build_object('ok', false, 'reason', 'payer-seat-missing');
  end if;

  return jsonb_build_object('ok', true, 'roomId', v_room.room_id, 'code', v_room.code);
end;
$$;

revoke all on function public.mp_room_gift_room(text, uuid) from public, anon, authenticated;
grant execute on function public.mp_room_gift_room(text, uuid) to service_role;

-- 3. The notice of a paid gift in a directory room. Answers {"recorded", "reason", "eventId"}:
--      recorded true          the event was written (reason null);
--      duplicate              the room already has this event: a replay of the payment. Checked
--                             first, so a replay after the room finished still answers duplicate;
--      room-not-found         no directory row;
--      room-finished          the directory row says finished, or the room is older than 6 h.
--    Raises 'invalid multiplayer room gift' (22000) without a room, a grant key, a recipient or a
--    known tier, as record_multiplayer_room_gift. The payer may be null. An account that no longer
--    exists is stored as null: the gift was paid, and its notice shows 'Jogador' for that side. An
--    account deleted between that check and the insert fails the call on the foreign key; the next
--    replay of the payment records it.
create function public.mp_room_gift_record(
  p_room_id uuid,
  p_grant_key text,
  p_payer_user_id uuid,
  p_recipient_user_id uuid,
  p_tier text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event_id text;
  v_room public.multiplayer_room_directory%rowtype;
  v_inserted integer := 0;
begin
  if p_room_id is null
     or nullif(btrim(coalesce(p_grant_key, '')), '') is null
     or p_recipient_user_id is null
     or coalesce(p_tier, '') not in ('member', 'patron') then
    raise exception 'invalid multiplayer room gift' using errcode = '22000';
  end if;

  v_event_id := md5(btrim(p_grant_key));

  if exists (select 1 from public.mp_room_gifts g where g.room_id = p_room_id and g.event_id = v_event_id) then
    return jsonb_build_object('recorded', false, 'reason', 'duplicate', 'eventId', v_event_id);
  end if;

  select * into v_room from public.multiplayer_room_directory d where d.room_id = p_room_id;
  if not found then
    return jsonb_build_object('recorded', false, 'reason', 'room-not-found', 'eventId', v_event_id);
  end if;
  if v_room.status = 'finished' or v_room.created_at < now() - interval '6 hours' then
    return jsonb_build_object('recorded', false, 'reason', 'room-finished', 'eventId', v_event_id);
  end if;

  insert into public.mp_room_gifts (room_id, event_id, payer_user_id, recipient_user_id, tier)
  values (
    p_room_id,
    v_event_id,
    (select u.id from auth.users u where u.id = p_payer_user_id),
    (select u.id from auth.users u where u.id = p_recipient_user_id),
    p_tier
  )
  on conflict (room_id, event_id) do nothing;
  get diagnostics v_inserted = row_count;

  -- Two replays at the same moment: the second one waits on the key of the first and writes nothing.
  return jsonb_build_object(
    'recorded', v_inserted > 0,
    'reason', case when v_inserted > 0 then null else 'duplicate' end,
    'eventId', v_event_id
  );
end;
$$;

revoke all on function public.mp_room_gift_record(uuid, text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.mp_room_gift_record(uuid, text, uuid, uuid, text) to service_role;

-- 4. The notices of a directory room, as the room shows them: a JSON array (never null; [] for an
--    unknown room) of its newest 20 gifts, oldest first. Every object has every key:
--      id                event id;
--      at                epoch milliseconds of the record;
--      payerUserId, recipientUserId
--                        the accounts, null once deleted. mp-api hands them to the room, which keeps
--                        them on the server: its snapshot sends names only (roomGiftEvents.ts), the
--                        names of the seats (or chat lines) of those accounts in the room;
--      tier              member or patron.
--    No profile is read: a name the room does not have for an account shows as 'Jogador'.
create function public.mp_room_gifts(p_room_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', newest.event_id,
        'at', floor(extract(epoch from newest.created_at) * 1000)::bigint,
        'payerUserId', newest.payer_user_id,
        'recipientUserId', newest.recipient_user_id,
        'tier', newest.tier
      )
      order by newest.created_at, newest.event_id
    ),
    '[]'::jsonb
  )
  from (
    select g.event_id, g.created_at, g.payer_user_id, g.recipient_user_id, g.tier
    from public.mp_room_gifts g
    where g.room_id = p_room_id
    order by g.created_at desc, g.event_id desc
    limit 20
  ) newest;
$$;

revoke all on function public.mp_room_gifts(uuid) from public, anon, authenticated;
grant execute on function public.mp_room_gifts(uuid) to service_role, mp_api_writer;
