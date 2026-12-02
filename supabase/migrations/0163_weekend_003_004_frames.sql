-- FDS #3 (weekend-20261016) and FDS #4 (weekend-20261023) get their own edition frames.
-- award_weekend_edition_frames() from 0152 applies the rules. It keeps award IDs and loadouts.
-- It never changes financial rewards.
-- Both events settled before this migration, so each award runs once here.
-- Deploy the front end first. It must have the 003 and 004 palettes before these keys exist.
select public.award_weekend_edition_frames('weekend-20261016','003');
select public.award_weekend_edition_frames('weekend-20261023','004');
