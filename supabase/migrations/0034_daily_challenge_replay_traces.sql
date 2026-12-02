-- Replay-verification trace storage for Daily Challenge leaderboard observer mode.
-- Clients may write only their own compact trace. Service-role verifier reads traces and writes
-- nullable verification results; missing/stale traces intentionally leave scores at verified = null.

alter table public.daily_challenge_scores
  add column if not exists verify_note text;

comment on column public.daily_challenge_scores.verify_note
  is 'Short service-role replay verification note. Null unless a replay was checked or rejected.';

create table if not exists public.daily_challenge_traces (
  user_id uuid not null references auth.users(id) on delete cascade,
  challenge_key text not null,
  engine_version integer not null check (engine_version > 0),
  trace jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, challenge_key)
);

create index if not exists daily_challenge_traces_lookup_idx
  on public.daily_challenge_traces (challenge_key, engine_version);

comment on table public.daily_challenge_traces
  is 'Compact client replay traces for Daily Challenge observer-mode verification. Select is service-role only.';

alter table public.daily_challenge_traces enable row level security;

revoke all on table public.daily_challenge_traces from anon, authenticated;
grant insert, update on public.daily_challenge_traces to authenticated;

create policy "daily challenge traces insert own" on public.daily_challenge_traces
  for insert with check (auth.uid() = user_id);

create policy "daily challenge traces update own" on public.daily_challenge_traces
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

create or replace function public.validate_daily_challenge_score_anticheat()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  submitted_at timestamptz := now();
  submitted_utc_date date := (submitted_at at time zone 'utc')::date;
  games_played integer;
  max_games integer := 84;
  is_service_role boolean := coalesce(auth.role() = 'service_role', false);
begin
  if tg_op = 'UPDATE' then
    new.id = old.id;
    new.user_id = old.user_id;
    new.challenge_key = old.challenge_key;
    new.challenge_date = old.challenge_date;
    new.pool = old.pool;
    new.daily_number = old.daily_number;
    new.league = old.league;
    new.mode = old.mode;
    new.created_at = old.created_at;
  end if;

  if not is_service_role then
    new.verified = null;
    new.verify_note = null;
  end if;

  if new.verify_note is not null and char_length(new.verify_note) > 160 then
    raise exception 'invalid daily challenge score: verify_note is too long'
      using errcode = '22000';
  end if;

  if new.wins < 0 or new.draws < 0 or new.losses < 0 then
    raise exception 'invalid daily challenge score: wins, draws, and losses must be non-negative'
      using errcode = '22000';
  end if;

  if new.points <> (3 * new.wins + new.draws) then
    raise exception 'invalid daily challenge score: points must equal 3*wins + draws'
      using errcode = '22000';
  end if;

  if new.challenge_date > submitted_utc_date then
    raise exception 'invalid daily challenge score: challenge_date cannot be in the future'
      using errcode = '22000';
  end if;

  if new.challenge_date < submitted_utc_date - 2 then
    raise exception 'invalid daily challenge score: challenge_date is older than 2 days'
      using errcode = '22000';
  end if;

  games_played = new.wins + new.draws + new.losses;
  if games_played > max_games then
    raise exception 'invalid daily challenge score: campaign has too many games (% > %)', games_played, max_games
      using errcode = '22000';
  end if;

  return new;
end;
$$;

create or replace function public.keep_best_daily_challenge_score()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  is_service_role boolean := coalesce(auth.role() = 'service_role', false);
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
    if is_service_role and (
      new.verified is distinct from old.verified or
      new.verify_note is distinct from old.verify_note
    ) then
      old.verified = new.verified;
      old.verify_note = new.verify_note;
      old.updated_at = now();
    end if;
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
  if not is_service_role then
    new.verified = null;
    new.verify_note = null;
  end if;
  return new;
end;
$$;
