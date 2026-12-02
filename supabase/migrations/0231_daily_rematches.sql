-- Daily rematch with a friend (a Patrono perk): a Patrono who has a ranked result in the Daily of
-- today or of yesterday challenges one friend on that Daily. The friend plays the same Daily again
-- as a replay run (src/dailyReplayRun.ts) and the two results are compared. Only the two accounts
-- ever read the row. Nothing here touches points, rankings, streaks or trophies of anybody: the
-- table is read by the functions below and by nothing else.
--
-- Rules (the server owns all of them; the client only asks):
--   challenger  an active Patrono at the call: public.is_patron(profile), the rule of 0115.
--   opponent    a profile found by profiles.user_key, not the caller, with an accepted friendship
--               and no block either way. The friend needs an account, not a membership.
--   day         the Daily of today or of yesterday by the server clock, on the main-slot calendar
--               of the ranking (a day opens at 03:00 UTC, midnight in São Paulo; Daily #1 is
--               2026-06-16, as validate_daily_challenge_score_anticheat pins it).
--   score       the caller has a row in daily_challenge_scores for the main slot of that day
--               (challenge_key = date:pool) that no replay proved fake. Its result is copied into
--               the rematch at creation and never read again.
--   allowance   at most 10 rematches per challenger and Daily. The same friend and Daily again
--               answers the row that exists (also a declined one: it is not sent twice).
--   result      the opponent's own word. It is not replay-verified, and it counts for nothing.
--               The first result stands; ranges follow the ranked write (points = 3*wins + draws,
--               at most 84 games). A result with fewer games than a whole campaign of that Daily
--               has is refused: the format comes from daily_agenda, and a day with no agenda row or
--               a format this file does not know keeps the floor of one game.
--   list        daily_rematches_mine also answers the Dailies open to a rematch now (today and
--               yesterday), each with whether the caller has a result to challenge on and how many
--               rematches the caller sent, and the allowance: the screen offers what the server
--               would accept instead of finding out by a refusal.
--   refusals    answered as {ok: false, error: <code>} before anything is written, and logged:
--               auth-required, patron-only, invalid-opponent, not-friends, invalid-day, no-score,
--               limit, not-found, invalid-result, already-finished.
--
-- Rollout: db push only. No Edge Function changes. The front end calls the four client RPCs.
begin;

create table public.daily_rematches (
  id uuid primary key default gen_random_uuid(),
  challenger_id uuid not null references auth.users(id) on delete cascade,
  opponent_id uuid not null references auth.users(id) on delete cascade,
  daily_number integer not null check (daily_number > 0),
  challenge_date date not null,
  challenger_points integer not null,
  challenger_wins integer not null,
  challenger_draws integer not null,
  challenger_losses integer not null,
  challenger_goal_difference integer not null,
  challenger_final_position integer,
  challenger_won_title boolean not null,
  opponent_points integer,
  opponent_wins integer,
  opponent_draws integer,
  opponent_losses integer,
  opponent_goal_difference integer,
  opponent_final_position integer,
  opponent_won_title boolean,
  status text not null default 'pending' check (status in ('pending', 'finished', 'declined')),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (challenger_id, opponent_id, daily_number),
  check (challenger_id <> opponent_id),
  -- The opponent's result is there exactly when the rematch is finished.
  check ((status = 'finished') = (opponent_points is not null and opponent_wins is not null
    and opponent_draws is not null and opponent_losses is not null
    and opponent_goal_difference is not null and opponent_won_title is not null and finished_at is not null))
);
create index daily_rematches_opponent_idx on public.daily_rematches (opponent_id, created_at desc);
comment on table public.daily_rematches is
  'Daily rematches between two friends (0231): the challenger''s ranked result copied at creation and the opponent''s replay result. Read through daily_rematches_mine only; no ranking, streak or trophy reads it.';
alter table public.daily_rematches enable row level security;
revoke all on public.daily_rematches from public, anon, authenticated;
grant all on public.daily_rematches to service_role;

-- ---------------------------------------------------------------------------
-- 1. Helpers. Service role only.

-- The main-slot Daily date of an instant: the ranking's own clock (0052), a day from 03:00 UTC.
create function public.daily_rematch_day(p_at timestamptz)
returns date
language sql
stable
set search_path = ''
as $$
  select ((p_at - interval '3 hours') at time zone 'utc')::date;
$$;
revoke all on function public.daily_rematch_day(timestamptz) from public, anon, authenticated;
grant execute on function public.daily_rematch_day(timestamptz) to service_role;

-- A rematch as one of its two accounts reads it: `mine` and `theirs` follow the viewer.
create function public.daily_rematch_view(p_row public.daily_rematches, p_viewer uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_row.id,
    'role', case when sides.challenger then 'challenger' else 'opponent' end,
    'rival', jsonb_build_object(
      'userKey', rival.user_key,
      'displayName', nullif(btrim(rival.display_name), '')),
    'dailyNumber', p_row.daily_number,
    'challengeDate', p_row.challenge_date,
    'status', p_row.status,
    'mine', case when sides.challenger then results.challenger else results.opponent end,
    'theirs', case when sides.challenger then results.opponent else results.challenger end,
    'createdAt', p_row.created_at,
    'finishedAt', p_row.finished_at)
  from (select p_row.challenger_id = p_viewer as challenger) sides
  cross join (
    select
      jsonb_build_object(
        'points', p_row.challenger_points, 'wins', p_row.challenger_wins, 'draws', p_row.challenger_draws,
        'losses', p_row.challenger_losses, 'goalDifference', p_row.challenger_goal_difference,
        'finalPosition', p_row.challenger_final_position, 'wonTitle', p_row.challenger_won_title) as challenger,
      case when p_row.status = 'finished' then jsonb_build_object(
        'points', p_row.opponent_points, 'wins', p_row.opponent_wins, 'draws', p_row.opponent_draws,
        'losses', p_row.opponent_losses, 'goalDifference', p_row.opponent_goal_difference,
        'finalPosition', p_row.opponent_final_position, 'wonTitle', p_row.opponent_won_title) end as opponent
  ) results
  join public.profiles rival
    on rival.id = case when sides.challenger then p_row.opponent_id else p_row.challenger_id end;
$$;
revoke all on function public.daily_rematch_view(public.daily_rematches, uuid) from public, anon, authenticated;
grant execute on function public.daily_rematch_view(public.daily_rematches, uuid) to service_role;

-- The allowance: rematches one challenger sends for one Daily.
create function public.daily_rematch_limit()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 10;
$$;
revoke all on function public.daily_rematch_limit() from public, anon, authenticated;
grant execute on function public.daily_rematch_limit() to service_role;

-- The ranked result a rematch of a day is sent on: the account's row in the main slot of that day
-- (challenge_key = date:pool) that no replay proved fake. One global Daily a day means one row; the
-- order is the ranking's, as a guard against pool drift. No row: nothing to challenge on.
create function public.daily_rematch_score(p_user uuid, p_date date)
returns setof public.daily_challenge_scores
language sql
stable
set search_path = ''
as $$
  select s.*
  from public.daily_challenge_scores s
  where s.user_id = p_user
    and s.challenge_date = p_date
    and s.challenge_key = s.challenge_date::text || ':' || s.pool
    and s.verified is distinct from false
  order by public.daily_challenge_score_rank_value(
    s.points, s.goal_difference, s.wins, s.won_title, s.is_perfect, s.final_position, s.losses, s.draws
  ) desc, s.created_at asc
  limit 1;
$$;
revoke all on function public.daily_rematch_score(uuid, date) from public, anon, authenticated;
grant execute on function public.daily_rematch_score(uuid, date) to service_role;

-- The fewest games a whole campaign of a Daily format has: every round of a league, the regular
-- phase before a knockout, the group stage of a cup, one game of a straight knockout. One row per
-- competition the main slot of the Daily draws (src/engine/daily.ts);
-- tests/daily-rematch-campaign.test.ts compares the rows with real campaigns of the engine. A
-- format with no row answers 1, the floor every result has: an unknown format refuses nothing.
create function public.daily_rematch_min_games(p_league text, p_mode text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select coalesce((
    select known.games
    from (values
      ('brasileirao', 'roundRobin', 38),
      ('brasileirao', 'knockout2002', 25),
      ('brasileirao', 'copadobrasil', 1),
      ('brasileirao2026', 'roundRobin', 38),
      ('english', 'roundRobin', 38),
      ('english', 'facup', 1),
      ('bundesliga', 'roundRobin', 34),
      ('seriea', 'roundRobin', 38),
      ('ligue1', 'roundRobin', 34),
      ('mls', 'knockout2002', 34),
      ('ligamx', 'knockout2002', 17),
      ('argentina', 'knockout2002', 16),
      ('selecoes', 'worldcup', 3),
      ('wc2026', 'worldcup', 3),
      ('euro', 'euro', 3),
      ('copaamerica', 'copaamerica', 3),
      ('clubworldcup', 'clubworldcup', 3),
      ('libertadores', 'libertadores', 6),
      ('sudamericana', 'sudamericana', 6),
      ('champions', 'champions', 8)
    ) as known(league, mode, games)
    where known.league = p_league and known.mode = p_mode
  ), 1);
$$;
revoke all on function public.daily_rematch_min_games(text, text) from public, anon, authenticated;
grant execute on function public.daily_rematch_min_games(text, text) to service_role;

-- The Dailies open to a rematch at an instant, today's first: the two days daily_rematch_create_at
-- accepts. For each, whether the account has a result to challenge on and how many rematches it
-- sent (every row counts for the allowance, also one a block hides from the list).
create function public.daily_rematch_days_at(p_user uuid, p_at timestamptz)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'dailyNumber', open_day.daily_number,
    'challengeDate', open_day.challenge_date,
    'hasScore', exists (select 1 from public.daily_rematch_score(p_user, open_day.challenge_date)),
    'sent', (
      select count(*) from public.daily_rematches r
      where r.challenger_id = p_user and r.daily_number = open_day.daily_number
    )
  ) order by open_day.challenge_date desc), '[]'::jsonb)
  from (
    select day.challenge_date, (day.challenge_date - date '2026-06-16') + 1 as daily_number
    from (values (public.daily_rematch_day(p_at)), (public.daily_rematch_day(p_at) - 1)) as day(challenge_date)
  ) open_day
  -- Daily #1 is 2026-06-16: there is no Daily before it.
  where open_day.daily_number >= 1;
$$;
revoke all on function public.daily_rematch_days_at(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.daily_rematch_days_at(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Create, at a given instant. p_at decides which Dailies are "today" and "yesterday"; the
-- Patrono rule reads now(). Service role only: the SQL test passes p_at to move between days, the
-- client RPC below passes now().

create function public.daily_rematch_create_at(
  p_user uuid,
  p_opponent_key text,
  p_daily_number integer,
  p_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_opponent uuid;
  v_today date := public.daily_rematch_day(p_at);
  v_date date;
  v_score public.daily_challenge_scores%rowtype;
  v_row public.daily_rematches%rowtype;
begin
  if p_user is null then
    return jsonb_build_object('ok', false, 'error', 'auth-required');
  end if;
  select * into v_profile from public.profiles where id = p_user;
  if not found or not coalesce(public.is_patron(v_profile), false) then
    return jsonb_build_object('ok', false, 'error', 'patron-only');
  end if;

  select profile.id into v_opponent
  from public.profiles profile
  where profile.user_key = lower(btrim(coalesce(p_opponent_key, '')));
  if v_opponent is null or v_opponent = p_user then
    return jsonb_build_object('ok', false, 'error', 'invalid-opponent');
  end if;
  if not exists (
    select 1 from public.friendships f
    where f.user_a_id = least(p_user, v_opponent) and f.user_b_id = greatest(p_user, v_opponent)
      and f.status = 'accepted'
  ) or exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_user and b.blocked_id = v_opponent)
       or (b.blocker_id = v_opponent and b.blocked_id = p_user)
  ) then
    return jsonb_build_object('ok', false, 'error', 'not-friends');
  end if;

  -- Daily #1 is 2026-06-16 (the anticheat trigger of the ranking pins the same origin).
  if p_daily_number is null or p_daily_number <= 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid-day');
  end if;
  v_date := date '2026-06-16' + (p_daily_number - 1);
  if v_date <> v_today and v_date <> v_today - 1 then
    return jsonb_build_object('ok', false, 'error', 'invalid-day');
  end if;

  -- The caller's result in the main slot of that day.
  select * into v_score from public.daily_rematch_score(p_user, v_date);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'no-score');
  end if;

  -- Two calls of one challenger wait here, so the allowance is counted once.
  perform pg_advisory_xact_lock(hashtext('daily-rematch'), hashtext(p_user::text));

  select * into v_row from public.daily_rematches r
  where r.challenger_id = p_user and r.opponent_id = v_opponent and r.daily_number = p_daily_number;
  if found then
    return jsonb_build_object('ok', true, 'created', false, 'rematch', public.daily_rematch_view(v_row, p_user));
  end if;
  if (
    select count(*) from public.daily_rematches r
    where r.challenger_id = p_user and r.daily_number = p_daily_number
  ) >= public.daily_rematch_limit() then
    return jsonb_build_object('ok', false, 'error', 'limit');
  end if;

  insert into public.daily_rematches (
    challenger_id, opponent_id, daily_number, challenge_date,
    challenger_points, challenger_wins, challenger_draws, challenger_losses,
    challenger_goal_difference, challenger_final_position, challenger_won_title
  ) values (
    p_user, v_opponent, p_daily_number, v_date,
    v_score.points, v_score.wins, v_score.draws, v_score.losses,
    v_score.goal_difference, v_score.final_position, v_score.won_title
  ) returning * into v_row;
  return jsonb_build_object('ok', true, 'created', true, 'rematch', public.daily_rematch_view(v_row, p_user));
end;
$$;
revoke all on function public.daily_rematch_create_at(uuid, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.daily_rematch_create_at(uuid, text, integer, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The client RPCs: the caller's own rematches, now.

create function public.daily_rematch_create(p_opponent_key text, p_daily_number integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  v_result := public.daily_rematch_create_at(auth.uid(), p_opponent_key, p_daily_number, now());
  -- A refusal leaves a trace in the logs: production can tell why a rematch was not sent.
  if (v_result->>'ok')::boolean is not true then
    raise log 'daily-rematch create refused: % (user %, daily %)', v_result->>'error', auth.uid(), p_daily_number;
  end if;
  return v_result;
end;
$$;
revoke all on function public.daily_rematch_create(text, integer) from public, anon;
grant execute on function public.daily_rematch_create(text, integer) to authenticated, service_role;

-- The opponent's result of the replay run. A row that is not the caller's to finish, or that does
-- not exist, answers the same `not-found`: a stranger never learns that a row exists. A result with
-- fewer games than a whole campaign of that Daily is `invalid-result`, like one out of range: the
-- run ends before the result is sent, so only a call made by hand sends half a campaign.
create function public.daily_rematch_finish(
  p_id uuid,
  p_points integer,
  p_wins integer,
  p_draws integer,
  p_losses integer,
  p_goal_difference integer,
  p_final_position integer,
  p_won_title boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- The bounds of the ranked write (validate_daily_challenge_score_anticheat, 0052).
  c_max_games constant integer := 84;
  v_user uuid := auth.uid();
  v_row public.daily_rematches%rowtype;
  v_error text;
  v_min_games integer := 1;
begin
  if v_user is null then
    v_error := 'auth-required';
  else
    select * into v_row from public.daily_rematches r
    where r.id = p_id and r.opponent_id = v_user
    for update;
    if not found or v_row.status = 'declined' then
      v_error := 'not-found';
    elsif v_row.status = 'finished' then
      -- The first result stands. `recorded` tells the client that this call wrote nothing.
      return jsonb_build_object('ok', true, 'recorded', false, 'rematch', public.daily_rematch_view(v_row, v_user));
    elsif p_points is null or p_wins is null or p_draws is null or p_losses is null
       or p_goal_difference is null or p_won_title is null
       or p_wins < 0 or p_draws < 0 or p_losses < 0
       or p_wins + p_draws + p_losses not between 1 and c_max_games
       or p_points <> 3 * p_wins + p_draws
       or abs(p_goal_difference) > 999
       or (p_final_position is not null and p_final_position not between 1 and 64) then
      v_error := 'invalid-result';
    else
      -- The campaign of that Daily, by the format the agenda published for its day. No agenda row
      -- or an unknown format: the floor stays at one game.
      v_min_games := coalesce((
        select public.daily_rematch_min_games(a.league, a.mode)
        from public.daily_agenda a
        where a.challenge_date = v_row.challenge_date and a.slot = 'main'
      ), 1);
      if p_wins + p_draws + p_losses < v_min_games then
        v_error := 'invalid-result';
      end if;
    end if;
  end if;
  if v_error is not null then
    raise log 'daily-rematch finish refused: % (user %, rematch %, games %, campaign floor %)',
      v_error, v_user, p_id, p_wins + p_draws + p_losses, v_min_games;
    return jsonb_build_object('ok', false, 'error', v_error);
  end if;

  update public.daily_rematches set
    opponent_points = p_points,
    opponent_wins = p_wins,
    opponent_draws = p_draws,
    opponent_losses = p_losses,
    opponent_goal_difference = p_goal_difference,
    opponent_final_position = p_final_position,
    opponent_won_title = p_won_title,
    status = 'finished',
    finished_at = now()
  where id = v_row.id
  returning * into v_row;
  return jsonb_build_object('ok', true, 'recorded', true, 'rematch', public.daily_rematch_view(v_row, v_user));
end;
$$;
revoke all on function public.daily_rematch_finish(uuid, integer, integer, integer, integer, integer, integer, boolean) from public, anon;
grant execute on function public.daily_rematch_finish(uuid, integer, integer, integer, integer, integer, integer, boolean) to authenticated, service_role;

-- The opponent turns a pending rematch down. The challenger sees it as declined; it is not sent again.
create function public.daily_rematch_decline(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_row public.daily_rematches%rowtype;
  v_error text;
begin
  if v_user is null then
    v_error := 'auth-required';
  else
    select * into v_row from public.daily_rematches r
    where r.id = p_id and r.opponent_id = v_user
    for update;
    if not found then
      v_error := 'not-found';
    elsif v_row.status = 'finished' then
      v_error := 'already-finished';
    end if;
  end if;
  if v_error is not null then
    raise log 'daily-rematch decline refused: % (user %, rematch %)', v_error, v_user, p_id;
    return jsonb_build_object('ok', false, 'error', v_error);
  end if;
  update public.daily_rematches set status = 'declined' where id = v_row.id and status = 'pending';
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.daily_rematch_decline(uuid) from public, anon;
grant execute on function public.daily_rematch_decline(uuid) to authenticated, service_role;

-- The caller's rematches of the last 30 days, as challenger or opponent, newest first. A declined
-- rematch is listed to its challenger only, and a block either way hides the row from both. With
-- them, the Dailies the caller can send a rematch on now and the allowance of each.
create function public.daily_rematches_mine()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_rows jsonb;
begin
  if v_user is null then
    raise log 'daily-rematch list refused: auth-required';
    return jsonb_build_object('ok', false, 'error', 'auth-required');
  end if;
  select coalesce(jsonb_agg(public.daily_rematch_view(recent, v_user) order by recent.created_at desc, recent.id), '[]'::jsonb)
  into v_rows
  from (
    select r.* from public.daily_rematches r
    where r.created_at > now() - interval '30 days'
      and (r.challenger_id = v_user or (r.opponent_id = v_user and r.status <> 'declined'))
      and not exists (
        select 1 from public.user_blocks b
        where (b.blocker_id = r.challenger_id and b.blocked_id = r.opponent_id)
           or (b.blocker_id = r.opponent_id and b.blocked_id = r.challenger_id)
      )
    order by r.created_at desc, r.id
    limit 50
  ) recent;
  return jsonb_build_object(
    'ok', true,
    'rematches', v_rows,
    'days', public.daily_rematch_days_at(v_user, now()),
    'limit', public.daily_rematch_limit());
end;
$$;
revoke all on function public.daily_rematches_mine() from public, anon;
grant execute on function public.daily_rematches_mine() to authenticated, service_role;

commit;
