-- Every Weekend League edition gets its own frames when it settles: weekend_<NNN>_champion for the
-- overall champion and weekend_<NNN>_participant for every player with a recorded room result.
--
-- Until now only FDS #1 (0147), #2 (0152), #3 and #4 (0163) and the FdS edição Black, #9 (0181), got
-- them, each from its own migration. FDS #5, #6 and #7 settled with nothing after them: their
-- champions kept the generic weekend_champion award that settle_weekend_league gives, and their
-- participants got no frame. FDS #8 and every edition from #10 on were on the same path.
--
-- 1. weekend_edition_code() reads the edition from the id of a regular edition, weekend-YYYYMMDD of
--    its Friday: one edition a week from FDS #1 on Friday 2 October 2026, so the number is the whole
--    weeks since that Friday plus one, in three digits. It is the number the client shows
--    (weekendEditionNumber, src/weekendLeague.ts). Any other id has no edition code: the pilot
--    weekend-001 (0147 awards it), an id that is not such a Friday, an edition past #999.
-- 2. A trigger runs award_weekend_edition_frames() (0152) when settle_weekend_league marks an edition
--    settled, in the same transaction, after the reward and the generic weekend_champion award. The
--    rules are the ones of 0152: the champion award keeps its ID (an equipped frame stays equipped),
--    a featured weekend_champion medal follows it, every recorded result proves participation, and
--    no financial reward changes. A failed award never blocks the settlement or its prize: the
--    trigger logs a warning, and award_weekend_edition_frames(<event>, <code>) can run again later
--    (it is idempotent). The trigger of 0181 stays; for FDS #9 both make the same call.
-- 3. The award runs here for FDS #5, #6 and #7, which settled before this migration, and for FDS #8
--    (weekend-20261120, closes Sunday 22/11 at 21:00), in case it settles before this migration is
--    applied. The award does nothing for an edition that has not settled.
--
-- Deploy the front end first. It has the palettes of FDS #5 to #8 and a default palette for any
-- edition without one; a bundle from before it draws these keys with a transparent border and no
-- fill until it updates.
--
-- This file has no transaction of its own and can be applied twice: its test
-- (supabase/tests/weekend-edition-frames.sql) applies it again on settled editions.

create or replace function public.weekend_edition_code(p_event_id text)
returns text language plpgsql stable set search_path = '' as $$
declare
  friday date;
  days integer;
begin
  if p_event_id is null or p_event_id !~ '^weekend-\d{8}$' then return null; end if;
  -- to_date() refuses a day that does not exist (a 31 November, a month 13).
  begin
    friday := to_date(substr(p_event_id, 9), 'YYYYMMDD');
  exception when others then
    return null;
  end;
  days := friday - date '2026-10-02';
  -- FDS #1 is weekend-001, so the first id of this kind is the Friday after it.
  if days < 7 or days % 7 <> 0 or days / 7 + 1 > 999 then return null; end if;
  return lpad((days / 7 + 1)::text, 3, '0');
end $$;
revoke all on function public.weekend_edition_code(text) from public, anon, authenticated;
grant execute on function public.weekend_edition_code(text) to service_role;

create or replace function public.weekend_edition_frames_after_settlement()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  edition text;
begin
  begin
    edition := public.weekend_edition_code(new.id);
    if edition is not null then
      perform public.award_weekend_edition_frames(new.id, edition);
    end if;
  exception when others then
    raise warning 'weekend-edition-frames-failed: event % (%): %', new.id, sqlstate, sqlerrm;
  end;
  return new;
end $$;
revoke all on function public.weekend_edition_frames_after_settlement() from public, anon, authenticated;

drop trigger if exists weekend_edition_frames_after_settlement on public.weekend_league_events;
create trigger weekend_edition_frames_after_settlement after update of settled_at on public.weekend_league_events
for each row when (new.settled_at is not null and old.settled_at is null)
execute function public.weekend_edition_frames_after_settlement();

select public.award_weekend_edition_frames('weekend-20261030', '005');
select public.award_weekend_edition_frames('weekend-20261106', '006');
select public.award_weekend_edition_frames('weekend-20261113', '007');
select public.award_weekend_edition_frames('weekend-20261120', '008');
