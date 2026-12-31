-- Rollback of 0283 (mp_room_writer_additions): the standings rows mp-api adds stop being recorded, and
-- the changes are recorded as 0282 did. Safe with any mp-api deployed: both functions of the counts
-- stay, and the additions and failures they read empty by themselves.
--
-- DROP TRIGGER takes an ACCESS EXCLUSIVE lock on each table for an instant; the lock_timeout makes it
-- fail fast instead of queueing the readers behind a long query. Run it again if it does.
--
-- To undo 0282 as well, run this file first and then mp_room_writer_changes.sql.
--
-- Once no deployed mp-api calls the two-argument function (the one before 0283 is back), these can go too:
--   select cron.unschedule('prune-mp-room-writer-change-failures');
--   drop function public.mp_room_writer_changes(integer, integer);
--   drop table public.mp_room_writer_change_failures;
set lock_timeout = '3s';

drop trigger if exists mp_room_writer_addition on public.multiplayer_season_standings;
drop trigger if exists mp_room_writer_addition on public.multiplayer_season_family_standings;
drop trigger if exists mp_room_writer_addition on public.multiplayer_user_daily_stats;
drop trigger if exists mp_room_writer_addition on public.multiplayer_competition_daily_standings;

create or replace function public.mp_log_room_writer_change()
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

reset lock_timeout;
