-- What the Durable Object rooms changed in the last while, as counts (issue #1, Phase 3): the second
-- measure behind the volume alert of mp-api's cron (workers/mp-api/src/roomWriterVolume.ts). 0281
-- counts the rows mp-api adds; this counts the existing rows of the results and of the standings that
-- it rewrites when a room settles, which leave no trace of their own.
--
-- public.mp_room_writer_change_log: one row per result or standings row changed by the role of mp-api.
--   It holds when, which table and whether the change breaks a rule of the settlement: never an
--   account, a room or a value. Rows older than two days are deleted every hour; the alert reads one
--   hour at most.
--
-- The triggers `mp_room_writer_change`, on multiplayer_results and the four standings tables a custom
-- room reaches. The role is a condition of the trigger itself (WHEN current_user = 'mp_api_writer'),
-- so for every other writer (the Edge Functions, the scripts, a SECURITY DEFINER function whoever
-- calls it) Postgres compares one name per updated row and calls nothing. The condition cannot move
-- into the function: that one is SECURITY DEFINER, and there current_user is its owner.
--
-- `irregular`: what the settlement (supabase/functions/_shared/mpSettlement/writer.ts) never does.
--   results    a change that does not raise formula_version: a result is frozen once per version;
--   standings  a change that does not raise (formula_version, results_counted), the guard of every
--              standings upsert, or that counts more results than the account has.
--
-- A change that cannot be recorded raises a warning and goes through: the log never costs a room its
-- results.
--
-- public.mp_room_writer_changes(p_window_seconds): one row for the last p_window_seconds (clamped as
-- 0281 does, to 1 s - 1 h; null is 1 h).
--   changes            rows changed;
--   changes_irregular  the irregular ones among them;
--   name_resets        player names reset by moderators of the rooms: the applied receipts of 0253,
--                      club names apart.
-- SECURITY DEFINER with an empty search_path, executable by service_role and mp_api_reader only. No
-- grant for mp_api_writer: it reaches neither the log nor any function of this file.
--
-- Rollout: CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on each of the five live tables: readers go
-- on, writers wait until the end of the migration, so the triggers come last. With the lock_timeout
-- below the push fails fast behind a long write; apply it outside the peak and before the mp-api that
-- calls the function. Rollback: supabase/rollback/mp_room_writer_changes.sql.
set lock_timeout = '3s';

create table public.mp_room_writer_change_log (
  id bigint generated always as identity primary key,
  recorded_at timestamptz not null default clock_timestamp(),
  source text not null,
  irregular boolean not null
);

create index mp_room_writer_change_log_recorded_idx
  on public.mp_room_writer_change_log (recorded_at);

alter table public.mp_room_writer_change_log enable row level security;
revoke all on table public.mp_room_writer_change_log from public, anon, authenticated, mp_api_writer, mp_api_reader;
grant all on table public.mp_room_writer_change_log to service_role;
revoke all on sequence public.mp_room_writer_change_log_id_seq from public, anon, authenticated, mp_api_writer, mp_api_reader;
grant usage, select on sequence public.mp_room_writer_change_log_id_seq to service_role;

comment on table public.mp_room_writer_change_log is
  'One row per result or standings row changed by the role of mp-api, kept for two days (0282). Counts only: no account, room or value.';

create function public.mp_log_room_writer_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_irregular boolean;
begin
  if tg_table_name = 'multiplayer_results' then
    v_irregular := new.formula_version is null or new.formula_version <= old.formula_version;
  else
    v_irregular := (new.formula_version, new.results_counted) <= (old.formula_version, old.results_counted)
      -- The limit stops the count at the number it is compared with.
      or new.results_counted > (
        select count(*) from (
          select 1 from public.multiplayer_results r
          where r.user_id = new.user_id
          limit greatest(new.results_counted, 0)
        ) found
      );
  end if;
  insert into public.mp_room_writer_change_log (source, irregular)
  values (tg_table_name, coalesce(v_irregular, false));
  return null;
exception when others then
  raise warning 'mp_log_room_writer_change: a change was not recorded (%)', sqlstate;
  return null;
end;
$$;

revoke all on function public.mp_log_room_writer_change() from public, anon, authenticated, service_role, mp_api_writer, mp_api_reader;

create function public.mp_room_writer_changes(p_window_seconds integer)
returns table (
  changes bigint,
  changes_irregular bigint,
  name_resets bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with win as (
    select now() - make_interval(secs => least(greatest(coalesce(p_window_seconds, 3600), 1), 3600)) as since
  )
  select
    (select count(*) from public.mp_room_writer_change_log l where l.recorded_at >= win.since),
    (select count(*) from public.mp_room_writer_change_log l where l.recorded_at >= win.since and l.irregular),
    (
      select count(*) from public.mp_room_name_resets n
      where n.created_at >= win.since and n.kind = 'display_name' and n.outcome = 'reset'
    )
  from win
$$;

revoke all on function public.mp_room_writer_changes(integer) from public, anon, authenticated;
grant execute on function public.mp_room_writer_changes(integer) to service_role, mp_api_reader;

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed. prune-mp-room-writer-change-log is not scheduled.';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'prune-mp-room-writer-change-log') then
    perform cron.unschedule('prune-mp-room-writer-change-log');
  end if;
  perform cron.schedule(
    'prune-mp-room-writer-change-log',
    '40 * * * *',
    $cron$delete from public.mp_room_writer_change_log where recorded_at < now() - interval '2 days';$cron$
  );
end;
$$;

create trigger mp_room_writer_change
  after update on public.multiplayer_results
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();
create trigger mp_room_writer_change
  after update on public.multiplayer_season_standings
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();
create trigger mp_room_writer_change
  after update on public.multiplayer_season_family_standings
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();
create trigger mp_room_writer_change
  after update on public.multiplayer_user_daily_stats
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();
create trigger mp_room_writer_change
  after update on public.multiplayer_competition_daily_standings
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();

reset lock_timeout;
