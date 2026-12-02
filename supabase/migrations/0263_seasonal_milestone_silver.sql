-- Apply the recalibrated Silver targets to new grants from Season 7 onward.
-- The result writer and the progress RPC share this helper. Replacing it does
-- not reprocess results, change counters, or touch existing awards or loadouts.
create or replace function public._multiplayer_milestone_targets()
returns table (metric text, thresholds integer[])
language sql immutable set search_path = '' as $$
  values ('goals', array[200, 900, 5276]), ('wins', array[50, 240, 1305]),
    ('titles', array[1, 5, 19]), ('rooms', array[5, 35, 182]),
    ('scorers', array[1, 5, 24]), ('competitions', array[1, 4, 8])
$$;
