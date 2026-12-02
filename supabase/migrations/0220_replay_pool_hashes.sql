-- The replay pool a multiplayer room and a Daily were played on.
--
-- The replay pools in Storage are keyed only by engine version (`v{N}/{group}.json`) and every
-- `npm run replay-pools:upload` overwrites them. A room or a Daily that started before an upload was
-- then verified on the new pool: an honest confirm_draft failed with `invalid-confirm-xi`, an honest
-- Daily got a 422 `replay-mismatch`, and leaderboard-verify could mark an honest row
-- `verified = false`. The edge functions now note the hash of the pool content (sha256 of its
-- `pools`) at the start, and a verification on a pool with another hash is indeterminate, never a
-- rejection. The hash is always computed by the server from the file it read: no client value
-- reaches these columns.
--
-- 1. multiplayer_rooms.replay_pool_hash: written by multiplayer-room in the lobby -> drafting
--    claim of start_draft, from the pool that builds the CPU and fallback XIs of the room.
--    multiplayer_rooms has no write policy for anon or authenticated (0014, 0036): only the
--    service role writes it.
-- 2. daily_replay_pool_hashes: one row per Daily day, engine version and replay pool group. The
--    first submission of the day that reaches the replay records the hash of the pool it read
--    (record_daily_replay_pool_hash); every later submission of that day and leaderboard-verify
--    compare with it. Service role only.

begin;

alter table public.multiplayer_rooms
  add column if not exists replay_pool_hash text;

alter table public.multiplayer_rooms
  drop constraint if exists multiplayer_rooms_replay_pool_hash_check;
alter table public.multiplayer_rooms
  add constraint multiplayer_rooms_replay_pool_hash_check
  check (replay_pool_hash is null or replay_pool_hash ~ '^[0-9a-f]{64}$');

create table if not exists public.daily_replay_pool_hashes (
  challenge_date date not null,
  engine_version integer not null check (engine_version > 0),
  pool_group text not null check (length(pool_group) between 1 and 64),
  pool_hash text not null check (pool_hash ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz not null default now(),
  primary key (challenge_date, engine_version, pool_group)
);

alter table public.daily_replay_pool_hashes enable row level security;
revoke all on public.daily_replay_pool_hashes from public, anon, authenticated;
grant all on public.daily_replay_pool_hashes to service_role;

-- Records the hash of the pool a Daily day is played on, once: the first call of a day, version
-- and group writes it, every call answers the recorded hash (which may be another one than
-- p_pool_hash, when the pool changed during the day).
create or replace function public.record_daily_replay_pool_hash(
  p_challenge_date date,
  p_engine_version integer,
  p_pool_group text,
  p_pool_hash text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  insert into public.daily_replay_pool_hashes (challenge_date, engine_version, pool_group, pool_hash)
  values (p_challenge_date, p_engine_version, p_pool_group, p_pool_hash)
  on conflict (challenge_date, engine_version, pool_group) do nothing;
  select hashes.pool_hash into v_hash
  from public.daily_replay_pool_hashes hashes
  where hashes.challenge_date = p_challenge_date
    and hashes.engine_version = p_engine_version
    and hashes.pool_group = p_pool_group;
  return v_hash;
end;
$$;

revoke all on function public.record_daily_replay_pool_hash(date, integer, text, text) from public, anon, authenticated;
grant execute on function public.record_daily_replay_pool_hash(date, integer, text, text) to service_role;

commit;
