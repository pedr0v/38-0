-- FDS #9, the FdS edição Black (weekend-20261127, 0180), gets its own frames: weekend_009_champion
-- for the overall champion and weekend_009_participant for every player with a recorded room result.
-- The front end draws them in black and gold with the FDS BLACK plaque (is-weekend-black-frame).
--
-- The editions before it got their frames in a migration written after they settled (0152, 0163).
-- This edition is still ahead, so its award waits for the settlement, as the FDS #1 award does
-- (0147): a trigger runs award_weekend_edition_frames() (0152) when settle_weekend_league marks the
-- edition settled, in the same transaction, after the reward and the generic weekend_champion award.
-- The rules are the ones of 0152: the champion award keeps its ID (an equipped frame stays equipped),
-- a featured weekend_champion medal follows it, every recorded result proves participation, and no
-- financial reward changes. A failed award never blocks the settlement or its prize: the trigger logs
-- a warning, and award_weekend_edition_frames('weekend-20261127','009') can run again later (it is
-- idempotent).
--
-- Deploy the front end before the edition settles (29/11, after 21:00): it must have the 009
-- palettes before these keys exist. Without this migration, the award is one later migration:
--   select public.award_weekend_edition_frames('weekend-20261127','009');
begin;

create function public.weekend_black_frames_after_settlement()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform public.award_weekend_edition_frames(new.id, '009');
  exception when others then
    raise warning 'weekend-black-frames-failed: event % (%): %', new.id, sqlstate, sqlerrm;
  end;
  return new;
end $$;
revoke all on function public.weekend_black_frames_after_settlement() from public, anon, authenticated;

create trigger weekend_black_frames_after_settlement after update of settled_at on public.weekend_league_events
for each row when (new.id = 'weekend-20261127' and new.settled_at is not null and old.settled_at is null)
execute function public.weekend_black_frames_after_settlement();

-- Applied after the settlement, the award runs here. Before it, this does nothing.
select public.award_weekend_edition_frames('weekend-20261127', '009');

commit;
