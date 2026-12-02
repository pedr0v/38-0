alter table public.profiles add column if not exists display_name text;
alter table public.profiles add column if not exists display_name_changed_at timestamptz;
alter table public.multiplayer_players add column if not exists formation_id text;
alter table public.multiplayer_players add column if not exists is_admin boolean not null default false;

with ranked_profile_names as (
  select
    id,
    row_number() over (
      partition by lower(btrim(display_name))
      order by coalesce(display_name_changed_at, created_at), id
    ) as name_rank
  from public.profiles
  where display_name is not null and btrim(display_name) <> ''
)
update public.profiles p
set
  display_name = 'Jogador' || upper(substr(md5(p.id::text), 1, 8)),
  display_name_changed_at = coalesce(p.display_name_changed_at, now())
from ranked_profile_names ranked
where p.id = ranked.id and ranked.name_rank > 1;

create unique index if not exists profiles_display_name_unique_idx
  on public.profiles (lower(btrim(display_name)))
  where display_name is not null and btrim(display_name) <> '';
