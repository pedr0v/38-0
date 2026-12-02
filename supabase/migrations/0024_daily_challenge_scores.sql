-- Public Daily Challenge leaderboard. Clients read the current challenge directly and authenticated
-- users write only their own row; the trigger keeps the best attempt if a later attempt is worse.

create table if not exists public.daily_challenge_scores (
  id uuid primary key default gen_random_uuid(),
  challenge_date date not null,
  challenge_key text not null,
  pool text not null check (pool in ('br', 'en', 'wc', 'lib', 'ch', 'season', 'sbr', 'sen')),
  daily_number integer not null check (daily_number > 0),
  league text not null,
  mode text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 32),
  points integer not null check (points >= 0),
  wins integer not null check (wins >= 0),
  draws integer not null check (draws >= 0),
  losses integer not null check (losses >= 0),
  goal_difference integer not null,
  final_position integer check (final_position is null or final_position > 0),
  won_title boolean not null default false,
  is_perfect boolean not null default false,
  is_member boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (challenge_key, user_id)
);

create index if not exists daily_challenge_scores_lookup_idx
  on public.daily_challenge_scores (challenge_date, pool);

create index if not exists daily_challenge_scores_rank_idx
  on public.daily_challenge_scores (
    challenge_key,
    points desc,
    goal_difference desc,
    wins desc,
    won_title desc,
    is_perfect desc,
    final_position asc nulls last,
    losses asc,
    draws asc,
    created_at asc
  );

create or replace function public.daily_challenge_score_rank_value(
  p_points integer,
  p_goal_difference integer,
  p_wins integer,
  p_won_title boolean,
  p_is_perfect boolean,
  p_final_position integer,
  p_losses integer,
  p_draws integer
) returns integer[]
language sql
immutable
as $$
  select array[
    p_points,
    p_goal_difference,
    p_wins,
    case when p_won_title then 1 else 0 end,
    case when p_is_perfect then 1 else 0 end,
    case when p_final_position is null then 0 else 1000 - p_final_position end,
    -p_losses,
    -p_draws
  ];
$$;

create or replace function public.keep_best_daily_challenge_score()
returns trigger
language plpgsql
as $$
begin
  if public.daily_challenge_score_rank_value(
    new.points,
    new.goal_difference,
    new.wins,
    new.won_title,
    new.is_perfect,
    new.final_position,
    new.losses,
    new.draws
  ) <= public.daily_challenge_score_rank_value(
    old.points,
    old.goal_difference,
    old.wins,
    old.won_title,
    old.is_perfect,
    old.final_position,
    old.losses,
    old.draws
  ) then
    return old;
  end if;

  new.id = old.id;
  new.user_id = old.user_id;
  new.challenge_key = old.challenge_key;
  new.challenge_date = old.challenge_date;
  new.pool = old.pool;
  new.daily_number = old.daily_number;
  new.league = old.league;
  new.mode = old.mode;
  new.created_at = old.created_at;
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists keep_best_daily_challenge_score on public.daily_challenge_scores;
create trigger keep_best_daily_challenge_score
  before update on public.daily_challenge_scores
  for each row
  execute function public.keep_best_daily_challenge_score();

alter table public.daily_challenge_scores enable row level security;

create policy "daily challenge scores readable" on public.daily_challenge_scores
  for select using (true);

create policy "daily challenge scores insert own" on public.daily_challenge_scores
  for insert with check (auth.uid() = user_id);

create policy "daily challenge scores update own" on public.daily_challenge_scores
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

grant select on public.daily_challenge_scores to anon, authenticated;
grant insert, update on public.daily_challenge_scores to authenticated;
