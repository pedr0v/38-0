-- Multiplayer Phase 3 (issue #1, "Rooms, directory and limits"; 4/7, effect sink part 1): the room
-- directory and its members, the two Postgres tables of the Durable Object rooms.
--
--   * multiplayer_room_directory: one row per Durable Object room (code, lifecycle, human count).
--     The code is unique and never reused.
--   * multiplayer_room_members: one row per account that took a seat in a room; `active` is
--     whether it holds the seat now. Rows of finished rooms never count for a limit.
--
-- Writer: mp-api, through Hyperdrive, as the new role mp_api_writer (below), with plain SQL. In this
-- slice it applies the directory effects the rooms send through their outbox
-- (workers/mp-api/src/roomEffects.ts): seat_claimed / seat_released upsert a member row, and
-- room_status updates the directory row, each only when its sequence is newer than the stored one.
--
-- host_user_id, client_request_id, visibility, competition and capacity are nullable only because
-- this slice does not write them: the create route (a later PR) inserts the directory row with all
-- of them before it creates the room, so (host_user_id, client_request_id) makes a client retry
-- return the same room. A room_status of a room that has no row yet (created before that route)
-- inserts a row with its code and status alone.
--
-- Accounts: members.user_id references auth.users with ON DELETE CASCADE. Deleting an account
-- deletes its member rows in the same transaction, so no row of the directory tables names a
-- deleted account (the same rule as multiplayer_results), and a seat effect that arrives after the
-- deletion cannot bring one back: the foreign key refuses it (mp-api answers it as applied, there
-- is nothing left to record). host_user_id is set to null instead: the directory row is the ledger
-- of the room and stays. The account deletion flow that needs "the rooms of this account" reads the
-- member rows before it deletes the account.
--
-- RLS is on and there is no policy for anon or authenticated: the client never reads these tables
-- directly (the room list and "my rooms" will be mp-api routes).

create table public.multiplayer_room_directory (
  room_id uuid primary key,
  code text not null unique check (code ~ '^[A-Z0-9]{4,8}$'),
  host_user_id uuid references auth.users (id) on delete set null,
  client_request_id text check (client_request_id is null or char_length(client_request_id) between 1 and 128),
  visibility text check (visibility is null or visibility in ('public', 'private')),
  competition text,
  capacity integer check (capacity is null or capacity between 2 and 64),
  status text not null check (status in ('lobby', 'drafting', 'ready', 'live', 'finished')),
  human_count integer not null default 0 check (human_count between 0 and 64),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  finish_reason text check (finish_reason is null or finish_reason in ('abandoned', 'lifetime', 'complete')),
  -- The sequence (`<roomId>:<seq>`) of the last room_status applied; 0 before any.
  status_seq bigint not null default 0 check (status_seq >= 0),
  updated_at timestamptz not null default now(),
  unique (host_user_id, client_request_id)
);

create table public.multiplayer_room_members (
  room_id uuid not null references public.multiplayer_room_directory (room_id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  seat_id text not null,
  active boolean not null,
  -- The sequence of the last seat effect applied for this account in this room.
  seq bigint not null check (seq > 0),
  joined_at timestamptz,
  left_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

-- "The rooms this account sits in now" (join limits, deletion fan-out, my rooms).
create index multiplayer_room_members_active_user_idx
  on public.multiplayer_room_members (user_id) where active;

alter table public.multiplayer_room_directory enable row level security;
alter table public.multiplayer_room_members enable row level security;
revoke all on table public.multiplayer_room_directory from public, anon, authenticated;
revoke all on table public.multiplayer_room_members from public, anon, authenticated;

-- The role mp-api writes as. Born NOLOGIN with short timeouts, like mp_api_reader (0243): the
-- rollout that turns the effect sink on gives it a login and a password that never enters git
-- (workers/README.md, "Effect sink"). Every grant is explicit: no default privilege of postgres
-- names this role, so a table created later stays closed to it. It reads nothing else, deletes
-- nothing and executes no function.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'mp_api_writer') then
    create role mp_api_writer nologin noinherit nocreatedb nocreaterole noreplication connection limit 20;
  end if;
end;
$$;

alter role mp_api_writer set statement_timeout = '5s';
alter role mp_api_writer set lock_timeout = '2s';
alter role mp_api_writer set idle_in_transaction_session_timeout = '10s';
alter role mp_api_writer set search_path = '';

grant usage on schema public to mp_api_writer;
grant select, insert, update on table public.multiplayer_room_directory to mp_api_writer;
grant select, insert, update on table public.multiplayer_room_members to mp_api_writer;

-- RLS stays on; these policies let the writer reach every row of the two tables and nothing else.
-- `insert ... on conflict do update` needs SELECT and UPDATE as well as INSERT.
create policy mp_api_writer_select on public.multiplayer_room_directory
  for select to mp_api_writer using (true);
create policy mp_api_writer_insert on public.multiplayer_room_directory
  for insert to mp_api_writer with check (true);
create policy mp_api_writer_update on public.multiplayer_room_directory
  for update to mp_api_writer using (true) with check (true);
create policy mp_api_writer_select on public.multiplayer_room_members
  for select to mp_api_writer using (true);
create policy mp_api_writer_insert on public.multiplayer_room_members
  for insert to mp_api_writer with check (true);
create policy mp_api_writer_update on public.multiplayer_room_members
  for update to mp_api_writer using (true) with check (true);
