-- Widen the published agenda's formation CHECK to every shape the Duel can draw.
--
-- 0073 froze the five formations that the Duel used when the table was written. The Duel now draws
-- from all nine from DAILY_DUEL_FORMATION_V2_DAY_INDEX on — a fallback day picks any shape and the
-- star pair is chosen among players it can field — so the first publish was rejected outright by
-- this constraint. It did its job; it was simply describing an older rule.
--
-- Kept as a CHECK rather than dropped: a typo'd formation_id must still be impossible, because the
-- client compares trace.f against this value and a bad row would reject every score for that day.
-- Drop-then-add, matching 0065_daily_challenge_euro.sql.

alter table public.daily_agenda drop constraint if exists daily_agenda_formation_id_check;

alter table public.daily_agenda add constraint daily_agenda_formation_id_check
  check (formation_id in (
    '4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4', '4-3-2-1', '5-3-2', '5-4-1', '3-4-3'
  ));
