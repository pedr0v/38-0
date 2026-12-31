-- What the Durable Object rooms add to the standings, next to what they change (issue #1, Phase 3):
-- the counts of 0282 for the volume alert of mp-api's cron (workers/mp-api/src/roomWriterVolume.ts),
-- with the rows added, the formula version of each row, and the rows that could not be recorded.
--
-- public.mp_room_writer_change_log gains two columns. `added`: the row was inserted, not updated.
--   `formula_version`: the one the row was written with. Still no account, room or value.
--
-- The triggers `mp_room_writer_addition`, on the four standings tables, with the role in their
-- condition as in 0282: for every other writer Postgres compares one name per inserted row. An upsert
-- that finds its row fires the update trigger of 0282 only, so a row is recorded once. Results need
-- none: 0281 already counts the ones added.
--
-- public.mp_room_writer_change_failures: one row per change or addition that could not be recorded,
--   with its table and its SQLSTATE. The write still goes through, as in 0282. Kept for two days.
--
-- public.mp_room_writer_changes(p_window_seconds, p_formula_version): the window of 0282, for a caller
-- that scores with p_formula_version.
--   changes            rows changed;
--   changes_irregular  rows changed or added against a rule of the settlement (the ones of 0282; an
--                      added standing counts no more results than the account has), or with a formula
--                      version above p_formula_version;
--   name_resets        as in 0282;
--   additions          standings rows added;
--   unrecorded         changes and additions that could not be recorded.
-- SECURITY DEFINER with an empty search_path, executable by service_role and mp_api_reader only. The
-- one-argument function of 0282 stays for the mp-api deployed before this file, and keeps its meaning:
-- rows changed. It can go once no deployed mp-api calls it.
--
-- Rollout: CREATE TRIGGER takes a SHARE ROW EXCLUSIVE lock on each of the four live tables, in the
-- order the settlement writes them, and the log is altered after them because every one of those
-- writes ends in it. The function that records comes after the columns it fills, so no write finds
-- one without the other. With the lock_timeout below the push fails fast behind a long write; apply
-- it outside the peak and before the mp-api that calls the function.
-- Rollback: supabase/rollback/mp_room_writer_additions.sql.
set lock_timeout = '3s';

create table public.mp_room_writer_change_failures (
  id bigint generated always as identity primary key,
  recorded_at timestamptz not null default clock_timestamp(),
  source text not null,
  error_code text not null
);

create index mp_room_writer_change_failures_recorded_idx
  on public.mp_room_writer_change_failures (recorded_at);

alter table public.mp_room_writer_change_failures enable row level security;
revoke all on table public.mp_room_writer_change_failures from public, anon, authenticated, mp_api_writer, mp_api_reader;
grant all on table public.mp_room_writer_change_failures to service_role;
revoke all on sequence public.mp_room_writer_change_failures_id_seq from public, anon, authenticated, mp_api_writer, mp_api_reader;
grant usage, select on sequence public.mp_room_writer_change_failures_id_seq to service_role;

comment on table public.mp_room_writer_change_failures is
  'One row per change of mp-api that mp_room_writer_change_log could not record, kept for two days (0283). No account, room or value.';

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed. prune-mp-room-writer-change-failures is not scheduled.';
    return;
  end if;
  if exists (select 1 from cron.job where jobname = 'prune-mp-room-writer-change-failures') then
    perform cron.unschedule('prune-mp-room-writer-change-failures');
  end if;
  perform cron.schedule(
    'prune-mp-room-writer-change-failures',
    '45 * * * *',
    $cron$delete from public.mp_room_writer_change_failures where recorded_at < now() - interval '2 days';$cron$
  );
end;
$$;

create trigger mp_room_writer_addition
  after insert on public.multiplayer_season_standings
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();
create trigger mp_room_writer_addition
  after insert on public.multiplayer_season_family_standings
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();
create trigger mp_room_writer_addition
  after insert on public.multiplayer_user_daily_stats
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();
create trigger mp_room_writer_addition
  after insert on public.multiplayer_competition_daily_standings
  for each row when (current_user = 'mp_api_writer')
  execute function public.mp_log_room_writer_change();

alter table public.mp_room_writer_change_log
  add column added boolean not null default false,
  add column formula_version smallint;

comment on table public.mp_room_writer_change_log is
  'One row per result changed, or standings row changed or added, by the role of mp-api, kept for two days (0282, 0283). Counts only: no account, room or value.';

create or replace function public.mp_log_room_writer_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_irregular boolean := false;
begin
  if tg_table_name = 'multiplayer_results' then
    v_irregular := new.formula_version is null or new.formula_version <= old.formula_version;
  else
    if tg_op = 'UPDATE' then
      v_irregular := (new.formula_version, new.results_counted) <= (old.formula_version, old.results_counted);
    end if;
    -- The limit stops the count at the number it is compared with.
    v_irregular := v_irregular or new.results_counted > (
      select count(*) from (
        select 1 from public.multiplayer_results r
        where r.user_id = new.user_id
        limit greatest(new.results_counted, 0)
      ) found
    );
  end if;
  insert into public.mp_room_writer_change_log (source, irregular, added, formula_version)
  values (tg_table_name, coalesce(v_irregular, false), tg_op = 'INSERT', new.formula_version);
  return null;
exception when others then
  raise warning 'mp_log_room_writer_change: a change was not recorded (%)', sqlstate;
  begin
    insert into public.mp_room_writer_change_failures (source, error_code) values (tg_table_name, sqlstate);
  exception when others then
    raise warning 'mp_log_room_writer_change: the failure was not recorded either (%)', sqlstate;
  end;
  return null;
end;
$$;

create or replace function public.mp_room_writer_changes(p_window_seconds integer)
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
    (select count(*) from public.mp_room_writer_change_log l where l.recorded_at >= win.since and not l.added),
    (select count(*) from public.mp_room_writer_change_log l where l.recorded_at >= win.since and not l.added and l.irregular),
    (
      select count(*) from public.mp_room_name_resets n
      where n.created_at >= win.since and n.kind = 'display_name' and n.outcome = 'reset'
    )
  from win
$$;

create function public.mp_room_writer_changes(p_window_seconds integer, p_formula_version integer)
returns table (
  changes bigint,
  changes_irregular bigint,
  name_resets bigint,
  additions bigint,
  unrecorded bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with win as (
    select now() - make_interval(secs => least(greatest(coalesce(p_window_seconds, 3600), 1), 3600)) as since
  )
  select l.changes, l.changes_irregular, n.name_resets, l.additions, f.unrecorded
  from win
  cross join lateral (
    select
      count(*) filter (where not c.added) as changes,
      count(*) filter (where c.irregular or c.formula_version > p_formula_version) as changes_irregular,
      count(*) filter (where c.added) as additions
    from public.mp_room_writer_change_log c where c.recorded_at >= win.since
  ) l
  cross join lateral (
    select count(*) as name_resets from public.mp_room_name_resets r
    where r.created_at >= win.since and r.kind = 'display_name' and r.outcome = 'reset'
  ) n
  cross join lateral (
    select count(*) as unrecorded from public.mp_room_writer_change_failures x where x.recorded_at >= win.since
  ) f
$$;

revoke all on function public.mp_room_writer_changes(integer, integer) from public, anon, authenticated;
grant execute on function public.mp_room_writer_changes(integer, integer) to service_role, mp_api_reader;

reset lock_timeout;
