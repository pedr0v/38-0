\set ON_ERROR_STOP on
-- 0238: a room gift notice names the accounts of the payer and of the recipient.
--   1. The events a room already has get their accounts from the purchase with the same grant key,
--      and nothing else of the event or of the room changes. db:verify applies the migration on an
--      empty database, where this step writes nothing, so scripts/verify-migrations.mjs replaces
--      each "@migration" line below with the text of the file and the step runs on the rooms of
--      this test. The second application writes nothing.
--   2. record_multiplayer_room_gift writes the two accounts on a new event.
-- What the room shows from these accounts after a name reset is tested with the code that reads
-- them: tests/deno/roomGiftNamesDb.ts (this database) and tests/multiplayer-room-behavior.test.ts.
begin;

create function pg_temp.gift_check(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Room gift accounts: %', label; end if;
end $$;

create function pg_temp.gift_event(p_key text, p_extra jsonb default '{}'::jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'id', md5(p_key), 'at', '2026-11-25T07:02:51.897Z', 'tier', 'member',
    'payerName', 'Pagador Antigo', 'recipientName', 'Amiga Antiga'
  ) || p_extra
$$;

create temporary table gift_ids on commit drop as
select
  '00000000-0000-4000-8000-000002380001'::uuid as payer,
  '00000000-0000-4000-8000-000002380002'::uuid as friend,
  '00000000-0000-4000-8000-000002380003'::uuid as other,
  '00000000-0000-4000-8000-00000238000a'::uuid as room_lobby,
  '00000000-0000-4000-8000-00000238000b'::uuid as room_not_a_list,
  '00000000-0000-4000-8000-00000238000c'::uuid as room_no_gift,
  '00000000-0000-4000-8000-00000238000d'::uuid as room_finished;

insert into auth.users (id, email)
select id, 'room-gift-accounts-' || n || '@test.local'
from gift_ids, unnest(array[payer, friend, other]) with ordinality as account(id, n);
insert into public.profiles (id, display_name)
select id, 'Gift accounts ' || n
from gift_ids, unnest(array[payer, friend, other]) with ordinality as account(id, n)
on conflict (id) do update set display_name = excluded.display_name;

-- The purchases. The second one lost its payer account (on delete set null). The fourth belongs to
-- an event that already names other accounts. 'charge:gift-accounts-3' has no purchase row.
insert into public.membership_gifts (payer_user_id, recipient_user_id, plan, tier, access_seconds, grant_key)
select payer, friend, 'gift-member-month', 'member', 2592000, 'charge:gift-accounts-1' from gift_ids
union all select null, friend, 'gift-member-month', 'member', 2592000, '  charge:gift-accounts-2 ' from gift_ids
union all select payer, friend, 'gift-member-month', 'member', 2592000, 'charge:gift-accounts-4' from gift_ids;

-- Events as the function of 0126 wrote them: no account.
insert into public.multiplayer_rooms (
  id, code, visibility, competition, league, mode, capacity, status,
  seed, settings, creator_auth_user_id, engine_version
)
select room_lobby, 'GIFTACA', 'private', 'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby', 2381,
  jsonb_build_object('roundSpeed', 'fast', 'giftEvents', jsonb_build_array(
    pg_temp.gift_event('charge:gift-accounts-1'),
    pg_temp.gift_event('charge:gift-accounts-2', '{"tier":"patron"}'),
    pg_temp.gift_event('charge:gift-accounts-3'),
    pg_temp.gift_event('charge:gift-accounts-4',
      jsonb_build_object('payerUserId', other, 'recipientUserId', other)),
    'not-an-object'
  )), payer, 8
from gift_ids
union all
select room_not_a_list, 'GIFTACB', 'private', 'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'drafting', 2382,
  '{"giftEvents":{"id":"x"},"roundSpeed":"fast"}'::jsonb, payer, 8
from gift_ids
union all
select room_no_gift, 'GIFTACC', 'private', 'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'lobby', 2383,
  '{"roundSpeed":"fast"}'::jsonb, payer, 8
from gift_ids
union all
select room_finished, 'GIFTACD', 'private', 'brasileirao2026', 'brasileirao2026', 'roundRobin', 20, 'finished', 2384,
  jsonb_build_object('giftEvents', jsonb_build_array(pg_temp.gift_event('charge:gift-accounts-1'))), payer, 8
from gift_ids;

create temporary table gift_rooms_before on commit drop as
select room.id, room.settings, room.updated_at
from public.multiplayer_rooms room;

-- Every write to a room from here on, whatever it writes.
create temporary table gift_room_writes (room_id uuid) on commit drop;
create function pg_temp.note_gift_room_write() returns trigger language plpgsql as $$
begin
  insert into gift_room_writes values (new.id);
  return null;
end $$;
create trigger note_gift_room_write after update on public.multiplayer_rooms
  for each row execute function pg_temp.note_gift_room_write();

-- @migration 0238_room_gift_event_accounts.sql

do $$
declare
  v record;
  v_events jsonb;
  v_settings jsonb;
begin
  select * into v from gift_ids;
  select settings, settings -> 'giftEvents' into v_settings, v_events
  from public.multiplayer_rooms where id = v.room_lobby;

  perform pg_temp.gift_check(
    v_events -> 0 = pg_temp.gift_event('charge:gift-accounts-1',
      jsonb_build_object('payerUserId', v.payer, 'recipientUserId', v.friend)),
    'an event gets the payer and the recipient of the purchase with its grant key, and keeps the rest');
  perform pg_temp.gift_check(
    v_events -> 1 = pg_temp.gift_event('charge:gift-accounts-2',
      jsonb_build_object('tier', 'patron', 'recipientUserId', v.friend))
      and not (v_events -> 1) ? 'payerUserId',
    'an event whose payer account is gone gets the recipient only');
  perform pg_temp.gift_check(
    v_events -> 2 = pg_temp.gift_event('charge:gift-accounts-3'),
    'an event with no purchase row stays as it is');
  perform pg_temp.gift_check(
    v_events -> 3 = pg_temp.gift_event('charge:gift-accounts-4',
      jsonb_build_object('payerUserId', v.other, 'recipientUserId', v.other)),
    'an event that already names its accounts keeps them');
  perform pg_temp.gift_check(
    jsonb_array_length(v_events) = 5 and v_events -> 4 = '"not-an-object"'::jsonb,
    'the list keeps its length, its order and an item that is not an event');
  perform pg_temp.gift_check(
    v_settings - 'giftEvents' = '{"roundSpeed":"fast"}'::jsonb
      and (select room.updated_at = before.updated_at
           from public.multiplayer_rooms room join gift_rooms_before before using (id)
           where room.id = v.room_lobby),
    'the other settings and updated_at of the room do not change');
  perform pg_temp.gift_check(
    (select settings -> 'giftEvents' -> 0 from public.multiplayer_rooms where id = v.room_finished)
      = pg_temp.gift_event('charge:gift-accounts-1',
          jsonb_build_object('payerUserId', v.payer, 'recipientUserId', v.friend)),
    'a room of any status gets the accounts');
  perform pg_temp.gift_check(
    (select count(*) = 2 and bool_and(room.settings = before.settings)
     from public.multiplayer_rooms room join gift_rooms_before before using (id)
     where room.id in (v.room_not_a_list, v.room_no_gift)),
    'a room with no list of events is not written');
  perform pg_temp.gift_check(
    (select array_agg(room_id order by room_id) from gift_room_writes) = array[v.room_lobby, v.room_finished],
    'the first application writes the two rooms with an event to complete, once each');
  perform pg_temp.gift_check(
    not exists (
      select 1 from public.multiplayer_rooms room join gift_rooms_before before using (id)
      where room.id not in (v.room_lobby, v.room_finished) and room.settings is distinct from before.settings
    ),
    'no other room of the database changes');
end $$;

truncate gift_room_writes;
create temporary table gift_rooms_after_first on commit drop as
select room.id, room.settings from public.multiplayer_rooms room;

-- @migration 0238_room_gift_event_accounts.sql

do $$
declare
  v record;
  v_result jsonb;
  v_events jsonb;
  v_event jsonb;
begin
  select * into v from gift_ids;
  perform pg_temp.gift_check(
    not exists (select 1 from gift_room_writes)
      and not exists (
        select 1 from public.multiplayer_rooms room join gift_rooms_after_first first using (id)
        where room.settings is distinct from first.settings
      ),
    'the second application writes nothing');

  -- The migration leaves the write flag off: a stale copy of settings still cannot drop the list.
  update public.multiplayer_rooms set settings = '{"roundSpeed":"normal"}'::jsonb where id = v.room_lobby;
  perform pg_temp.gift_check(
    (select room.settings ->> 'roundSpeed' = 'normal' and room.settings -> 'giftEvents' = first.settings -> 'giftEvents'
     from public.multiplayer_rooms room join gift_rooms_after_first first using (id)
     where room.id = v.room_lobby),
    'after the migration a stale settings write keeps the list, accounts included');

  -- A new gift: the RPC writes the two accounts next to the names of the seats.
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  insert into public.multiplayer_players (
    room_id, slot_number, display_name, guest_token_hash, auth_user_id, draft_status, last_seen_at, joined_at
  ) values
    (v.room_no_gift, 1, 'Pagador na Sala', 'gift-accounts-token-payer', v.payer, 'joined', now(), now()),
    (v.room_no_gift, 2, 'Amiga na Sala', 'gift-accounts-token-friend', v.friend, 'joined', now(), now());
  v_result := public.record_multiplayer_room_gift(v.room_no_gift, 'charge:gift-accounts-new', v.payer, v.friend, 'patron');
  v_events := (select settings -> 'giftEvents' from public.multiplayer_rooms where id = v.room_no_gift);
  v_event := v_events -> 0;
  perform pg_temp.gift_check(
    v_result ->> 'recorded' = 'true'
      and jsonb_array_length(v_events) = 1
      and v_event - 'at' = jsonb_build_object(
        'id', md5('charge:gift-accounts-new'), 'tier', 'patron',
        'payerName', 'Pagador na Sala', 'recipientName', 'Amiga na Sala',
        'payerUserId', v.payer, 'recipientUserId', v.friend),
    'a new gift event names the account of the payer and the account of the recipient');

  v_result := public.record_multiplayer_room_gift(v.room_no_gift, 'charge:gift-accounts-new', v.payer, v.friend, 'patron');
  perform pg_temp.gift_check(
    v_result ->> 'reason' = 'duplicate'
      and (select settings -> 'giftEvents' from public.multiplayer_rooms where id = v.room_no_gift) = v_events,
    'a replay of the same payment leaves the event as it is');

  -- A payer the grant could not name: the event shows, with no key for that side.
  v_result := public.record_multiplayer_room_gift(v.room_no_gift, 'charge:gift-accounts-no-payer', null, v.friend, 'member');
  v_event := (select settings -> 'giftEvents' -> 1 from public.multiplayer_rooms where id = v.room_no_gift);
  perform pg_temp.gift_check(
    v_result ->> 'recorded' = 'true'
      and not v_event ? 'payerUserId'
      and v_event ->> 'recipientUserId' = v.friend::text
      and v_event ->> 'payerName' = 'Jogador',
    'an event without a payer account has no payer key');
end $$;

rollback;
