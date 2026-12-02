-- CPU seats used to store a single-language display_name resolved on the server (which has no
-- client language, so everyone got English squad names — "Germany" instead of "Alemanha" for
-- PT users). Store the trilingual squad title alongside it; clients localize via tr() and fall
-- back to display_name for rooms created before this column existed. Human players never carry
-- display_names (nicknames are not translatable).
alter table public.multiplayer_players
  add column if not exists display_names jsonb;
