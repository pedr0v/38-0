-- Rollback of 0282 (mp_room_writer_changes): the results and the standings go back to having no
-- trigger of mp-api, and nothing of theirs is touched. Safe with any mp-api deployed: the one that
-- reads the counts finds the function, and the log it reads empties by itself.
--
-- DROP TRIGGER takes an ACCESS EXCLUSIVE lock on each table for an instant; the lock_timeout makes it
-- fail fast instead of queueing the readers behind a long query. Run it again if it does.
--
-- Run mp_room_writer_additions.sql (0283) first: its triggers call the function dropped here.
--
-- Once no deployed mp-api calls the function (the one before 0282 is back), the rest can go too:
--   select cron.unschedule('prune-mp-room-writer-change-log');
--   drop function public.mp_room_writer_changes(integer);
--   drop table public.mp_room_writer_change_log;
set lock_timeout = '3s';

drop trigger if exists mp_room_writer_change on public.multiplayer_results;
drop trigger if exists mp_room_writer_change on public.multiplayer_season_standings;
drop trigger if exists mp_room_writer_change on public.multiplayer_season_family_standings;
drop trigger if exists mp_room_writer_change on public.multiplayer_user_daily_stats;
drop trigger if exists mp_room_writer_change on public.multiplayer_competition_daily_standings;
drop function if exists public.mp_log_room_writer_change();

reset lock_timeout;
