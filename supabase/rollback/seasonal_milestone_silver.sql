-- Restore the 0257 targets for future grants only. Keep 0262 and the ledger
-- intact, and do not revoke awards or rewind progress.
create or replace function public._multiplayer_milestone_targets()
returns table (metric text, thresholds integer[])
language sql immutable set search_path = '' as $$
  -- Fixed published targets, calibrated on the complete T4–T6 windows.
  values ('goals', array[200, 750, 5276]), ('wins', array[50, 150, 1305]),
    ('titles', array[1, 3, 19]), ('rooms', array[5, 20, 182]),
    ('scorers', array[1, 3, 24]), ('competitions', array[1, 2, 8])
$$;
