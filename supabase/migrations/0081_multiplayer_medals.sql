-- Private medal gallery + one public equipped frame per player.

create table if not exists public.multiplayer_medal_awards (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  medal_key text not null check (medal_key ~ '^[a-z0-9_-]{3,64}$'),
  season_key text not null check (char_length(season_key) between 3 and 64),
  final_rank integer check (final_rank is null or final_rank > 0),
  awarded_at timestamptz not null default now(),
  unique (user_id, medal_key, season_key)
);

create index if not exists multiplayer_medal_awards_user_idx
  on public.multiplayer_medal_awards (user_id, awarded_at desc);

create table if not exists public.multiplayer_medal_loadouts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  award_id uuid not null references public.multiplayer_medal_awards(id) on delete cascade,
  updated_at timestamptz not null default now()
);

alter table public.multiplayer_medal_awards enable row level security;
alter table public.multiplayer_medal_loadouts enable row level security;
revoke all on table public.multiplayer_medal_awards from anon, authenticated;
revoke all on table public.multiplayer_medal_loadouts from anon, authenticated;

-- Freeze the first v3 era before the Passport cutover. Each player receives exactly one
-- placement medal: podium, top 10, top 100, or participant.
with ranked_results as (
  select results.*,
    rank() over (
      partition by results.room_id
      order by results.final_rank
    )::integer as human_rank,
    date_trunc('week', results.created_at at time zone 'America/Sao_Paulo') as scoring_week
  from public.multiplayer_results results
  where results.created_at >= '2026-08-01T03:00:00Z'::timestamptz
    and results.created_at < '2026-08-06T03:00:00Z'::timestamptz
    and results.server_verified is true
    and results.engine_version >= 2
    and results.human_count >= 4
),
scored as (
  select ranked_results.*,
    public.multiplayer_v4_result_score(
      human_rank, human_count, final_rank, wins, draws, losses, gf, ga,
      camp_pts, camp_max_pts, top_scorer, top_assister, best_squad
    ) as raw_points
  from ranked_results
),
tiered as (
  select scored.*,
    row_number() over (
      partition by scored.user_id, scored.scoring_week
      order by scored.raw_points desc, scored.created_at asc, scored.id asc
    ) as weekly_slot
  from scored
),
totals as (
  select tiered.user_id,
    floor(sum(
      tiered.raw_points
        * power(0.5::numeric, floor((tiered.weekly_slot - 1)::numeric / 10::numeric))
    ))::bigint as total_points,
    count(*) filter (where tiered.final_rank = 1)::bigint as titles,
    count(*)::bigint as rooms_played
  from tiered
  group by tiered.user_id
),
latest_profile as (
  select distinct on (scored.user_id)
    scored.user_id, scored.display_name
  from scored
  order by scored.user_id, scored.created_at desc, scored.id desc
),
ranked as (
  select row_number() over (
    order by totals.total_points desc, totals.titles desc, totals.rooms_played asc,
      latest_profile.display_name asc, totals.user_id asc
  )::integer as final_rank,
  totals.user_id
  from totals join latest_profile using (user_id)
)
insert into public.multiplayer_medal_awards (user_id, medal_key, season_key, final_rank)
select ranked.user_id,
  case
    when ranked.final_rank = 1 then 'v3_champion'
    when ranked.final_rank = 2 then 'v3_runner_up'
    when ranked.final_rank = 3 then 'v3_third_place'
    when ranked.final_rank <= 10 then 'v3_top_10'
    when ranked.final_rank <= 100 then 'v3_top_100'
    else 'v3_participant'
  end,
  'pre-passport-v3',
  ranked.final_rank
from ranked
on conflict (user_id, medal_key, season_key) do nothing;

insert into public.multiplayer_medal_loadouts (user_id, award_id)
select awards.user_id, awards.id
from public.multiplayer_medal_awards awards
where awards.season_key = 'pre-passport-v3'
on conflict (user_id) do nothing;

create or replace function public.multiplayer_my_medals()
returns table (
  id uuid,
  medal_key text,
  season_key text,
  final_rank integer,
  awarded_at timestamptz,
  equipped boolean
)
language sql
security definer
set search_path = public
as $$
  select awards.id,
    awards.medal_key,
    awards.season_key,
    awards.final_rank,
    awards.awarded_at,
    loadouts.award_id = awards.id as equipped
  from public.multiplayer_medal_awards awards
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = awards.user_id
  where auth.uid() is not null
    and awards.user_id = auth.uid()
  order by (loadouts.award_id = awards.id) desc,
    awards.awarded_at desc,
    awards.final_rank asc nulls last,
    awards.id;
$$;

revoke execute on function public.multiplayer_my_medals() from public;
grant execute on function public.multiplayer_my_medals() to authenticated;

create or replace function public.multiplayer_equip_medal(p_award_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then return false; end if;
  if not exists (
    select 1 from public.multiplayer_medal_awards
    where id = p_award_id and user_id = auth.uid()
  ) then
    return false;
  end if;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, updated_at)
  values (auth.uid(), p_award_id, now())
  on conflict (user_id) do update
    set award_id = excluded.award_id,
        updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.multiplayer_equip_medal(uuid) from public;
grant execute on function public.multiplayer_equip_medal(uuid) to authenticated;
