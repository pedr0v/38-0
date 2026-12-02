alter table public.profiles add column if not exists discord_id text;

create unique index if not exists profiles_discord_id_unique_idx
  on public.profiles (discord_id)
  where discord_id is not null and btrim(discord_id) <> '';
