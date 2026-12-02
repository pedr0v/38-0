-- Durable, match-level history for authenticated human-vs-human multiplayer fixtures.
-- Rooms are ephemeral, so room_id is intentionally not a foreign key to multiplayer_rooms.

create table if not exists public.multiplayer_head_to_head_matches (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null,
  fixture_id text not null check (char_length(btrim(fixture_id)) between 1 and 160),
  competition text not null check (char_length(btrim(competition)) between 1 and 40),
  round_number integer not null check (round_number >= 1),
  user_a_id uuid not null references auth.users(id) on delete cascade,
  user_b_id uuid not null references auth.users(id) on delete cascade,
  user_a_key text not null check (user_a_key ~ '^[0-9a-f]{64}$'),
  user_b_key text not null check (user_b_key ~ '^[0-9a-f]{64}$'),
  user_a_display_name text not null check (char_length(btrim(user_a_display_name)) between 1 and 40),
  user_b_display_name text not null check (char_length(btrim(user_b_display_name)) between 1 and 40),
  user_a_is_member boolean not null default false,
  user_b_is_member boolean not null default false,
  user_a_goals integer not null check (user_a_goals >= 0),
  user_b_goals integer not null check (user_b_goals >= 0),
  winner_user_id uuid references auth.users(id) on delete cascade,
  played_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (room_id, round_number, fixture_id),
  check (user_a_id < user_b_id),
  check (user_a_key <> user_b_key),
  check (winner_user_id is null or winner_user_id in (user_a_id, user_b_id))
);

create index if not exists multiplayer_head_to_head_user_a_played_idx
  on public.multiplayer_head_to_head_matches (user_a_id, played_at desc);
create index if not exists multiplayer_head_to_head_user_b_played_idx
  on public.multiplayer_head_to_head_matches (user_b_id, played_at desc);

alter table public.multiplayer_head_to_head_matches enable row level security;
revoke all on table public.multiplayer_head_to_head_matches from public, anon, authenticated;

create or replace function public.multiplayer_head_to_head(
  period text default 'all',
  opponent_key text default null,
  limit_n integer default 100
)
returns table (
  opponent_key text,
  display_name text,
  is_member boolean,
  encounters bigint,
  wins bigint,
  draws bigint,
  losses bigint,
  goals_for bigint,
  goals_against bigint,
  last_played_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  with params as (
    select
      auth.uid() as caller_id,
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day')
        then coalesce($1, 'all') else 'all' end as period_name,
      nullif(btrim($2), '') as requested_opponent_key,
      greatest(1, least(coalesce($3, 100), 200))::bigint as limit_value,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select
      matches.id,
      matches.played_at,
      case when matches.user_a_id = params.caller_id then matches.user_b_key else matches.user_a_key end as public_opponent_key,
      case when matches.user_a_id = params.caller_id then matches.user_b_display_name else matches.user_a_display_name end as opponent_display_name,
      case when matches.user_a_id = params.caller_id then matches.user_b_is_member else matches.user_a_is_member end as opponent_is_member,
      case when matches.user_a_id = params.caller_id then matches.user_a_goals else matches.user_b_goals end as caller_goals,
      case when matches.user_a_id = params.caller_id then matches.user_b_goals else matches.user_a_goals end as opponent_goals,
      case
        when matches.winner_user_id is null then 0
        when matches.winner_user_id = params.caller_id then 1
        else -1
      end as outcome
    from public.multiplayer_head_to_head_matches matches
    cross join params
    where params.caller_id is not null
      and params.caller_id in (matches.user_a_id, matches.user_b_id)
      and (
        params.requested_opponent_key is null
        or params.requested_opponent_key = case
          when matches.user_a_id = params.caller_id then matches.user_b_key else matches.user_a_key
        end
      )
      and (
        params.period_name = 'all'
        or (params.period_name = 'day'
          and (matches.played_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
        or (params.period_name = 'week'
          and (matches.played_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
          and (matches.played_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
        or (params.period_name = 'month'
          and (matches.played_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
          and (matches.played_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
      )
  ),
  totals as (
    select
      scoped.public_opponent_key,
      (array_agg(scoped.opponent_display_name order by scoped.played_at desc, scoped.id desc))[1] as display_name,
      (array_agg(scoped.opponent_is_member order by scoped.played_at desc, scoped.id desc))[1] as is_member,
      count(*)::bigint as encounters,
      count(*) filter (where scoped.outcome = 1)::bigint as wins,
      count(*) filter (where scoped.outcome = 0)::bigint as draws,
      count(*) filter (where scoped.outcome = -1)::bigint as losses,
      sum(scoped.caller_goals)::bigint as goals_for,
      sum(scoped.opponent_goals)::bigint as goals_against,
      max(scoped.played_at) as last_played_at
    from scoped
    group by scoped.public_opponent_key
  )
  select
    totals.public_opponent_key as opponent_key,
    totals.display_name,
    totals.is_member,
    totals.encounters,
    totals.wins,
    totals.draws,
    totals.losses,
    totals.goals_for,
    totals.goals_against,
    totals.last_played_at
  from totals
  order by totals.encounters desc, totals.last_played_at desc,
    lower(totals.display_name) asc, totals.public_opponent_key asc
  limit (select params.limit_value from params);
$$;

revoke execute on function public.multiplayer_head_to_head(text, text, integer) from public, anon;
grant execute on function public.multiplayer_head_to_head(text, text, integer) to authenticated;
