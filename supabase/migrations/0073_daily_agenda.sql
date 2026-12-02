-- Server-authoritative Daily Duel agenda.
--
-- WHY. `scheduledDaysBefore()` in src/data/dailyDuels.ts counts curated entries before a given day,
-- so publishing ONE new curated duel re-indexes the fallback queue for every later day. Two app
-- builds then legitimately disagree about what today's challenge is, produce two different
-- `challenge_key` values for the same calendar day, and the same person can submit twice. The 422
-- `replay-mismatch` that follows is the anticheat working, not a bug.
--
-- Over-the-air updates cannot fix this: rollout is neither instant nor universal, so during any
-- window there are clients on both agendas. The fix is to stop deriving the agenda from whichever
-- code a client happens to be running, and publish it once, here.
--
-- The etag is a content hash of the descriptor. Clients send it back on submit; the server compares
-- it with what it published for that day and slot, which is how a submission from a stale agenda is
-- recognised as stale rather than as cheating.

begin;

create table if not exists public.daily_agenda (
  challenge_date date not null,
  slot text not null check (slot in ('main', 'extra')),
  day_index integer not null check (day_index >= 0),
  daily_number integer not null check (daily_number >= 1),
  pool text not null check (pool in ('br', 'en', 'wc', 'lib', 'ch', 'euro', 'season', 'sbr', 'sen')),
  league text not null,
  mode text not null,
  formation_id text not null check (formation_id in ('4-3-3', '4-4-2', '4-2-3-1', '3-5-2', '4-2-4')),
  style text not null check (style in ('defensive', 'balanced', 'offensive')),
  seed bigint not null,
  stars boolean not null default false,
  -- Tri-state on purpose: null means "this day predates the encyclopedia roll", which is different
  -- from a day that rolled false. Collapsing them would change how old days replay.
  encyclopedia boolean,
  duel jsonb,
  -- sha256 over the canonical descriptor. Regex-checked so a malformed publish cannot land.
  etag text not null check (etag ~ '^[0-9a-f]{64}$'),
  published_at timestamptz not null default now(),
  primary key (challenge_date, slot)
);

comment on table public.daily_agenda is
  'The published Daily Challenge descriptor per (date, slot). Single source of truth for clients and for the replay verifier, so an app on an older build is judged against what was actually published rather than against what its own code would derive.';
comment on column public.daily_agenda.etag is
  'sha256 of the canonical descriptor. Clients echo it on submit; a mismatch means the client played a different agenda and its score is accepted fail-open instead of replayed.';
comment on column public.daily_agenda.duel is
  'Resolved duel sides for Daily Duel days: {pool, source, A:{squadId,playerName,overall}, B:{...}, equalizedOverall, equalized}. Null before the Duel cutover.';

alter table public.daily_agenda enable row level security;

-- The agenda is public information — a logged-out visitor sees today's duel on the Home screen —
-- so reads are open. Writes are service-role only, through the publisher.
revoke all on table public.daily_agenda from public, anon, authenticated;
grant select on table public.daily_agenda to anon, authenticated;
grant select, insert, update, delete on table public.daily_agenda to service_role;

drop policy if exists "daily agenda public read" on public.daily_agenda;
create policy "daily agenda public read" on public.daily_agenda
  for select
  using (true);

create index if not exists daily_agenda_date_idx on public.daily_agenda (challenge_date);

-- Read helper. Returns both slots for a date in one round trip, because the client blocks its first
-- paint on this call and a second request would double the boot latency it has to budget for.
create or replace function public.daily_agenda_for(p_challenge_date date)
returns table (
  challenge_date date,
  slot text,
  day_index integer,
  daily_number integer,
  pool text,
  league text,
  mode text,
  formation_id text,
  style text,
  seed bigint,
  stars boolean,
  encyclopedia boolean,
  duel jsonb,
  etag text
)
language sql
stable
security definer
set search_path = public
as $$
  select a.challenge_date, a.slot, a.day_index, a.daily_number, a.pool, a.league, a.mode,
         a.formation_id, a.style, a.seed, a.stars, a.encyclopedia, a.duel, a.etag
  from public.daily_agenda a
  where a.challenge_date = p_challenge_date
  order by a.slot;
$$;

revoke execute on function public.daily_agenda_for(date) from public;
grant execute on function public.daily_agenda_for(date) to anon, authenticated, service_role;

-- Publish helper. Service-role only, and deliberately idempotent: the publisher runs ahead of time
-- for many days at once and must be safe to re-run.
create or replace function public.publish_daily_agenda(p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'rows-must-be-array' using errcode = '22000';
  end if;

  insert into public.daily_agenda as a (
    challenge_date, slot, day_index, daily_number, pool, league, mode,
    formation_id, style, seed, stars, encyclopedia, duel, etag
  )
  select
    (row ->> 'challenge_date')::date,
    row ->> 'slot',
    (row ->> 'day_index')::integer,
    (row ->> 'daily_number')::integer,
    row ->> 'pool',
    row ->> 'league',
    row ->> 'mode',
    row ->> 'formation_id',
    row ->> 'style',
    (row ->> 'seed')::bigint,
    coalesce((row ->> 'stars')::boolean, false),
    (row ->> 'encyclopedia')::boolean,
    row -> 'duel',
    row ->> 'etag'
  from jsonb_array_elements(p_rows) as row
  on conflict (challenge_date, slot) do update set
    day_index = excluded.day_index,
    daily_number = excluded.daily_number,
    pool = excluded.pool,
    league = excluded.league,
    mode = excluded.mode,
    formation_id = excluded.formation_id,
    style = excluded.style,
    seed = excluded.seed,
    stars = excluded.stars,
    encyclopedia = excluded.encyclopedia,
    duel = excluded.duel,
    etag = excluded.etag,
    published_at = now()
  -- A day that has already opened must never be rewritten: players are mid-attempt against the
  -- descriptor they were served, and changing it under them invalidates their traces.
  where a.challenge_date > (now() at time zone 'utc')::date;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke execute on function public.publish_daily_agenda(jsonb) from public, anon, authenticated;
grant execute on function public.publish_daily_agenda(jsonb) to service_role;

commit;
