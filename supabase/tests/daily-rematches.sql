\set ON_ERROR_STOP on
-- Daily rematches (0231): a Patrono challenges a friend on the Daily of today or of yesterday where
-- the Patrono has a ranked result; the friend answers with the result of a replay run. Only the two
-- accounts read the row. One transaction, rolled back. "Today" comes from the p_at of
-- daily_rematch_create_at, so nothing here depends on the real date except the wrapper block, which
-- writes its score on the real day.
begin;
select set_config('request.jwt.claims', '{"role":"service_role"}', true);

create function pg_temp.assert_true(p_ok boolean, p_name text)
returns void
language plpgsql
as $$
begin
  if p_ok is distinct from true then
    raise exception 'db:verify assertion failed: %', p_name using errcode = 'P0001';
  end if;
end;
$$;

create function pg_temp.account(p_id uuid, p_name text)
returns uuid
language plpgsql
as $$
begin
  insert into auth.users(id, email) values (p_id, 'daily-rematch-' || p_id || '@example.invalid');
  insert into public.profiles(id, paid) values (p_id, false) on conflict (id) do update set paid = false;
  update public.profiles set display_name = p_name where id = p_id;
  return p_id;
end;
$$;

create function pg_temp.patron(p_id uuid)
returns void
language sql
as $$
  update public.profiles set paid = true, paid_until = now() + interval '40 days', patron_until = now() + interval '40 days'
  where id = p_id;
$$;

create function pg_temp.key_of(p_id uuid)
returns text
language sql
as $$ select user_key from public.profiles where id = p_id; $$;

create function pg_temp.befriend(p_a uuid, p_b uuid, p_status text default 'accepted')
returns void
language sql
as $$
  insert into public.friendships (user_a_id, user_b_id, status, requested_by)
  values (least(p_a, p_b), greatest(p_a, p_b), p_status, p_a);
$$;

-- The Daily number of a date, as the ranking counts it (#1 = 2026-06-16).
create function pg_temp.daily_of(p_date date)
returns integer
language sql
as $$ select (p_date - date '2026-06-16') + 1; $$;

-- A ranked result. The anticheat trigger of the table reads the real clock: off for the fixture.
create function pg_temp.score(
  p_user uuid, p_date date, p_wins integer, p_draws integer, p_losses integer, p_gd integer,
  p_position integer default null, p_title boolean default false, p_slot text default '', p_verified boolean default null
)
returns void
language plpgsql
as $$
begin
  alter table public.daily_challenge_scores disable trigger user;
  insert into public.daily_challenge_scores (
    challenge_date, challenge_key, pool, daily_number, league, mode, duel_side, user_id, display_name,
    points, wins, draws, losses, goal_difference, final_position, won_title, verified
  ) values (
    p_date, p_date::text || ':br' || p_slot, 'br', pg_temp.daily_of(p_date), 'brasileirao2026', 'roundRobin', 'A',
    p_user, 'Rematch', 3 * p_wins + p_draws, p_wins, p_draws, p_losses, p_gd, p_position, p_title, p_verified
  );
  alter table public.daily_challenge_scores enable trigger user;
end;
$$;

create function pg_temp.claims(p_user uuid)
returns void
language sql
as $$
  select set_config('request.jwt.claims',
    case when p_user is null then '{"role":"anon"}'
         else json_build_object('role', 'authenticated', 'sub', p_user)::text end,
    true);
$$;

-- The answer code of a call: 'ok' or the refusal.
create function pg_temp.code(p_result jsonb)
returns text
language sql
as $$ select case when (p_result->>'ok')::boolean then 'ok' else coalesce(p_result->>'error', 'no-error') end; $$;

do $$
declare
  patron uuid := pg_temp.account('00000000-0000-0000-0000-000000231001', 'Patrono Teste');
  friend uuid := pg_temp.account('00000000-0000-0000-0000-000000231002', 'Amigo');
  friend_two uuid := pg_temp.account('00000000-0000-0000-0000-000000231003', 'Amiga');
  member uuid := pg_temp.account('00000000-0000-0000-0000-000000231004', 'Membro');
  free uuid := pg_temp.account('00000000-0000-0000-0000-000000231005', 'Grátis');
  lapsed uuid := pg_temp.account('00000000-0000-0000-0000-000000231006', 'Ex-Patrono');
  stranger uuid := pg_temp.account('00000000-0000-0000-0000-000000231007', 'Estranho');
  asked uuid := pg_temp.account('00000000-0000-0000-0000-000000231008', 'Pedido pendente');
  blocked uuid := pg_temp.account('00000000-0000-0000-0000-000000231009', 'Bloqueado');
  blocker uuid := pg_temp.account('00000000-0000-0000-0000-000000231010', 'Bloqueador');
  no_score uuid := pg_temp.account('00000000-0000-0000-0000-000000231011', 'Patrono sem jogo');
  extra_only uuid := pg_temp.account('00000000-0000-0000-0000-000000231012', 'Patrono só extra');
  fake uuid := pg_temp.account('00000000-0000-0000-0000-000000231013', 'Patrono reprovado');
  nameless uuid := pg_temp.account('00000000-0000-0000-0000-000000231014', '   ');
  bulk_a uuid := pg_temp.account('00000000-0000-0000-0000-000000231015', 'Muitas A');
  bulk_b uuid := pg_temp.account('00000000-0000-0000-0000-000000231016', 'Muitas B');
  live_patron uuid := pg_temp.account('00000000-0000-0000-0000-000000231017', 'Patrono Real');
  live_friend uuid := pg_temp.account('00000000-0000-0000-0000-000000231018', 'Amigo Real');
  crowd uuid[] := '{}';
  d0 date := date '2031-03-15';
  n0 integer := pg_temp.daily_of(date '2031-03-15');
  -- Noon in São Paulo on d0: the Daily of d0 is today's.
  at0 timestamptz := timestamptz '2031-03-15 15:00:00+00';
  real_today date := public.daily_rematch_day(now());
  result jsonb;
  again jsonb;
  live_friend_key text;
  real_n integer := pg_temp.daily_of(public.daily_rematch_day(now()));
  mine jsonb;
  row_id uuid;
  declined_id uuid;
  live_id uuid;
  rows_before integer;
  denied integer := 0;
  seen integer;
  i integer;
  wrapper_create jsonb;
  wrapper_mine jsonb;
  wrapper_finish jsonb;
  days jsonb;
  floor_id uuid;
  bare_id uuid;
begin
  perform pg_temp.patron(patron);
  perform pg_temp.patron(no_score);
  perform pg_temp.patron(extra_only);
  perform pg_temp.patron(fake);
  perform pg_temp.patron(bulk_a);
  perform pg_temp.patron(live_patron);
  update public.profiles set paid = true, paid_until = now() + interval '10 days' where id = member;
  update public.profiles set paid = true, paid_until = now() + interval '40 days', patron_until = now() - interval '1 day' where id = lapsed;

  perform pg_temp.befriend(patron, friend);
  perform pg_temp.befriend(friend_two, patron);
  perform pg_temp.befriend(patron, nameless);
  perform pg_temp.befriend(patron, asked, 'pending');
  perform pg_temp.befriend(patron, blocked);
  perform pg_temp.befriend(patron, blocker);
  insert into public.user_blocks (blocker_id, blocked_id) values (patron, blocked), (blocker, patron);
  perform pg_temp.befriend(member, friend);
  perform pg_temp.befriend(free, friend);
  perform pg_temp.befriend(lapsed, friend);
  perform pg_temp.befriend(no_score, friend);
  perform pg_temp.befriend(extra_only, friend);
  perform pg_temp.befriend(fake, friend);
  perform pg_temp.befriend(bulk_a, bulk_b);
  perform pg_temp.befriend(live_patron, live_friend);

  -- The Patrono played d0, the day before and two days before. The others have every score a
  -- refusal must not be explained by.
  perform pg_temp.score(patron, d0, 23, 3, 12, 31, 2);
  perform pg_temp.score(patron, d0 - 1, 30, 4, 4, 55, 1, true);
  perform pg_temp.score(patron, d0 - 2, 10, 0, 28, -40, 17);
  perform pg_temp.score(patron, d0 + 1, 1, 0, 0, 1);
  perform pg_temp.score(member, d0, 20, 0, 18, 5, 6);
  perform pg_temp.score(free, d0, 20, 0, 18, 5, 6);
  perform pg_temp.score(lapsed, d0, 20, 0, 18, 5, 6);
  perform pg_temp.score(extra_only, d0, 20, 0, 18, 5, 6, false, ':x');
  perform pg_temp.score(fake, d0, 38, 0, 0, 99, 1, true, '', false);
  perform pg_temp.score(bulk_a, d0, 5, 5, 5, 0, 9);
  perform pg_temp.score(live_patron, real_today, 12, 2, 4, 9, 3);

  perform pg_temp.assert_true(
    public.daily_rematch_day(timestamptz '2031-03-16 02:59:59+00') = d0
      and public.daily_rematch_day(timestamptz '2031-03-16 03:00:00+00') = d0 + 1
      and public.daily_rematch_day(timestamptz '2031-03-15 03:00:00+00') = d0,
    'daily rematch: a Daily day runs from 03:00 UTC, midnight in São Paulo');

  -- Refusals, in the order of the rules, before anything is written.
  perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_create_at(null, pg_temp.key_of(friend), n0, at0)) = 'auth-required',
    'daily rematch: a call without an account is refused');
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_create_at(free, pg_temp.key_of(friend), n0, at0)) = 'patron-only'
      and pg_temp.code(public.daily_rematch_create_at(member, pg_temp.key_of(friend), n0, at0)) = 'patron-only'
      and pg_temp.code(public.daily_rematch_create_at(lapsed, pg_temp.key_of(friend), n0, at0)) = 'patron-only',
    'daily rematch: a free account, a member and a lapsed Patrono cannot challenge');
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_create_at(patron, repeat('0', 64), n0, at0)) = 'invalid-opponent'
      and pg_temp.code(public.daily_rematch_create_at(patron, null, n0, at0)) = 'invalid-opponent'
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(patron), n0, at0)) = 'invalid-opponent',
    'daily rematch: an unknown opponent, no opponent and the caller are refused');
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(stranger), n0, at0)) = 'not-friends'
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(asked), n0, at0)) = 'not-friends',
    'daily rematch: no friendship, or a request still pending, is refused');
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(blocked), n0, at0)) = 'not-friends'
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(blocker), n0, at0)) = 'not-friends',
    'daily rematch: a block either way is refused');
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(friend), n0 - 2, at0)) = 'invalid-day'
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(friend), n0 + 1, at0)) = 'invalid-day'
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(friend), null, at0)) = 'invalid-day'
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(friend), 0, at0)) = 'invalid-day',
    'daily rematch: a Daily older than yesterday, a future one and no Daily are refused');
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_create_at(no_score, pg_temp.key_of(friend), n0, at0)) = 'no-score'
      and pg_temp.code(public.daily_rematch_create_at(extra_only, pg_temp.key_of(friend), n0, at0)) = 'no-score'
      and pg_temp.code(public.daily_rematch_create_at(fake, pg_temp.key_of(friend), n0, at0)) = 'no-score',
    'daily rematch: no ranked result in the main slot of the day (none, the extra slot only, a result proved fake) is refused');
  perform pg_temp.assert_true(not exists (select 1 from public.daily_rematches),
    'daily rematch: a refusal writes nothing');

  -- The rematch, by the friend's key as a pasted value would come.
  result := public.daily_rematch_create_at(patron, '  ' || upper(pg_temp.key_of(friend)) || ' ', n0, at0);
  row_id := (result->'rematch'->>'id')::uuid;
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and (result->>'created')::boolean
      and result->'rematch'->>'role' = 'challenger'
      and result->'rematch'->'rival'->>'userKey' = pg_temp.key_of(friend)
      and result->'rematch'->'rival'->>'displayName' = 'Amigo'
      and (result->'rematch'->>'dailyNumber')::integer = n0
      and (result->'rematch'->>'challengeDate')::date = d0
      and result->'rematch'->>'status' = 'pending'
      and result->'rematch'->'mine' = jsonb_build_object(
        'points', 72, 'wins', 23, 'draws', 3, 'losses', 12, 'goalDifference', 31, 'finalPosition', 2, 'wonTitle', false)
      and result->'rematch'->'theirs' = 'null'::jsonb
      and result->'rematch'->'finishedAt' = 'null'::jsonb,
    'daily rematch: a Patrono challenges a friend, with the result of the ranked Daily copied');
  perform pg_temp.assert_true(
    (select count(*) = 1 from public.daily_rematches r
      where r.id = row_id and r.challenger_id = patron and r.opponent_id = friend and r.daily_number = n0
        and r.challenge_date = d0 and r.status = 'pending' and r.opponent_points is null and r.finished_at is null),
    'daily rematch: one pending row for the pair and the Daily');

  -- The same friend and Daily again: the row that exists, no second one.
  again := public.daily_rematch_create_at(patron, pg_temp.key_of(friend), n0, at0);
  perform pg_temp.assert_true(
    pg_temp.code(again) = 'ok' and not (again->>'created')::boolean
      and (again->'rematch'->>'id')::uuid = row_id
      and (select count(*) = 1 from public.daily_rematches),
    'daily rematch: the same friend and Daily again answers the existing row');
  begin
    insert into public.daily_rematches (challenger_id, opponent_id, daily_number, challenge_date,
      challenger_points, challenger_wins, challenger_draws, challenger_losses, challenger_goal_difference, challenger_won_title)
    values (patron, friend, n0, d0, 3, 1, 0, 0, 1, false);
    perform pg_temp.assert_true(false, 'daily rematch: one row per challenger, opponent and Daily');
  exception when unique_violation then null;
  end;
  begin
    insert into public.daily_rematches (challenger_id, opponent_id, daily_number, challenge_date,
      challenger_points, challenger_wins, challenger_draws, challenger_losses, challenger_goal_difference, challenger_won_title)
    values (patron, patron, n0 + 5, d0 + 5, 3, 1, 0, 0, 1, false);
    perform pg_temp.assert_true(false, 'daily rematch: nobody is their own opponent');
  exception when check_violation then null;
  end;

  -- Yesterday counts, up to the last second of the day; then d0 is yesterday and d0 - 1 is gone.
  result := public.daily_rematch_create_at(patron, pg_temp.key_of(friend), n0 - 1, timestamptz '2031-03-16 02:59:59+00');
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and (result->>'created')::boolean
      and (result->'rematch'->>'challengeDate')::date = d0 - 1
      and (result->'rematch'->'mine'->>'points')::integer = 94 and (result->'rematch'->'mine'->>'wonTitle')::boolean,
    'daily rematch: the Daily of yesterday can be challenged until midnight in São Paulo');
  result := public.daily_rematch_create_at(patron, pg_temp.key_of(friend_two), n0, timestamptz '2031-03-16 03:00:00+00');
  declined_id := (result->'rematch'->>'id')::uuid;
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and (result->>'created')::boolean
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(friend_two), n0 - 1, timestamptz '2031-03-16 03:00:00+00')) = 'invalid-day'
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(nameless), n0, timestamptz '2031-03-17 03:00:00+00')) = 'invalid-day',
    'daily rematch: after midnight the Daily of the day is yesterday''s, and the one before is closed');

  -- A friend without a nick: the client falls back to the key, never to an e-mail.
  result := public.daily_rematch_create_at(patron, pg_temp.key_of(nameless), n0, at0);
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and result->'rematch'->'rival'->'displayName' = 'null'::jsonb
      and result::text not like '%example.invalid%',
    'daily rematch: a friend without a nick is named by nothing but the key');

  -- The allowance: 10 rematches per challenger and Daily. Three exist for n0.
  for i in 1..8 loop
    crowd := crowd || pg_temp.account(('00000000-0000-0000-0000-0000002311' || lpad(i::text, 2, '0'))::uuid, 'Turma ' || i);
    perform pg_temp.befriend(patron, crowd[i]);
  end loop;
  for i in 1..7 loop
    perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(crowd[i]), n0, at0)) = 'ok',
      'daily rematch: up to 10 rematches for one Daily');
  end loop;
  select count(*) into rows_before from public.daily_rematches;
  perform pg_temp.assert_true(
    (select count(*) = 10 from public.daily_rematches where challenger_id = patron and daily_number = n0)
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(crowd[8]), n0, at0)) = 'limit'
      and (select count(*) from public.daily_rematches) = rows_before,
    'daily rematch: the 11th rematch of a Daily is refused and writes nothing');
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(friend), n0, at0)) = 'ok'
      and pg_temp.code(public.daily_rematch_create_at(patron, pg_temp.key_of(crowd[8]), n0 - 1, at0)) = 'ok',
    'daily rematch: at the limit a repeated rematch still answers its row, and another Daily has its own allowance');

  -- The Dailies open to a rematch, as the list answers them: today's first, each with whether the
  -- account has a result to challenge on and how many rematches it sent.
  days := public.daily_rematch_days_at(patron, at0);
  perform pg_temp.assert_true(
    days = jsonb_build_array(
      jsonb_build_object('dailyNumber', n0, 'challengeDate', d0, 'hasScore', true, 'sent', 10),
      jsonb_build_object('dailyNumber', n0 - 1, 'challengeDate', d0 - 1, 'hasScore', true, 'sent', 2)),
    'daily rematch: the open Dailies are today''s and yesterday''s, with the result and the rematches sent of each');
  days := public.daily_rematch_days_at(patron, timestamptz '2031-03-16 02:59:59+00');
  perform pg_temp.assert_true(
    (days->0->>'dailyNumber')::integer = n0 and (days->1->>'dailyNumber')::integer = n0 - 1,
    'daily rematch: the open Dailies stay the same up to the last second of the day');
  days := public.daily_rematch_days_at(patron, timestamptz '2031-03-16 03:00:00+00');
  perform pg_temp.assert_true(
    days = jsonb_build_array(
      jsonb_build_object('dailyNumber', n0 + 1, 'challengeDate', d0 + 1, 'hasScore', true, 'sent', 0),
      jsonb_build_object('dailyNumber', n0, 'challengeDate', d0, 'hasScore', true, 'sent', 10)),
    'daily rematch: at midnight in São Paulo the Daily that was today''s is still open, as yesterday''s');
  days := public.daily_rematch_days_at(patron, timestamptz '2031-03-18 03:00:00+00');
  perform pg_temp.assert_true(
    jsonb_array_length(days) = 2
      and not (days->0->>'hasScore')::boolean and not (days->1->>'hasScore')::boolean
      and (days->0->>'sent')::integer = 0 and (days->1->>'sent')::integer = 0,
    'daily rematch: a day the account did not play has no result to challenge on');
  perform pg_temp.assert_true(
    (select bool_and(not (item->>'hasScore')::boolean)
      from unnest(array[no_score, extra_only, fake, friend]) who(id),
        jsonb_array_elements(public.daily_rematch_days_at(who.id, at0)) item),
    'daily rematch: no result, the extra slot only and a result proved fake are no result to challenge on');
  perform pg_temp.assert_true(
    public.daily_rematch_days_at(patron, timestamptz '2026-06-16 12:00:00+00') = jsonb_build_array(
      jsonb_build_object('dailyNumber', 1, 'challengeDate', date '2026-06-16', 'hasScore', false, 'sent', 0)),
    'daily rematch: on the day of Daily #1 there is no yesterday');
  perform pg_temp.assert_true(public.daily_rematch_limit() = 10,
    'daily rematch: the allowance the list answers is the one the 11th rematch is refused by');

  -- The fewest games of a whole campaign, by format. An unknown format has the floor of one game.
  perform pg_temp.assert_true(
    public.daily_rematch_min_games('brasileirao2026', 'roundRobin') = 38
      and public.daily_rematch_min_games('bundesliga', 'roundRobin') = 34
      and public.daily_rematch_min_games('brasileirao', 'knockout2002') = 25
      and public.daily_rematch_min_games('champions', 'champions') = 8
      and public.daily_rematch_min_games('wc2026', 'worldcup') = 3
      and public.daily_rematch_min_games('english', 'facup') = 1,
    'daily rematch: a league has every round, a cup its group stage or its first game');
  perform pg_temp.assert_true(
    public.daily_rematch_min_games('brasileirao', 'season') = 1
      and public.daily_rematch_min_games('liga-nova', 'roundRobin') = 1
      and public.daily_rematch_min_games('roundRobin', 'brasileirao') = 1
      and public.daily_rematch_min_games(null, 'roundRobin') = 1
      and public.daily_rematch_min_games('brasileirao', null) = 1
      and public.daily_rematch_min_games(null, null) = 1,
    'daily rematch: a format with no row has the floor of one game');

  -- The agenda says what the Daily of d0 was: a league of 38 rounds. The extra slot of the day and
  -- the day after are other formats, and must not be read. d0 - 1 has no agenda row.
  insert into public.daily_agenda (challenge_date, slot, day_index, daily_number, pool, league, mode, formation_id, style, seed, etag)
  values
    (d0, 'main', n0 - 1, n0, 'br', 'brasileirao2026', 'roundRobin', '4-3-3', 'balanced', 1, repeat('a', 64)),
    (d0, 'extra', n0 - 1, n0, 'en', 'english', 'facup', '4-3-3', 'balanced', 2, repeat('b', 64)),
    (d0 + 1, 'main', n0, n0 + 1, 'ch', 'champions', 'champions', '4-3-3', 'balanced', 3, repeat('c', 64));
  select id into floor_id from public.daily_rematches where challenger_id = patron and opponent_id = crowd[1] and daily_number = n0;
  select id into bare_id from public.daily_rematches where challenger_id = patron and opponent_id = crowd[8] and daily_number = n0 - 1;

  -- The result. A stranger, the challenger and an unknown id all read the same refusal.
  perform pg_temp.claims(stranger);
  perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_finish(row_id, 3, 1, 0, 0, 1, null, false)) = 'not-found',
    'daily rematch: a stranger cannot finish a rematch');
  perform pg_temp.claims(patron);
  perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_finish(row_id, 3, 1, 0, 0, 1, null, false)) = 'not-found',
    'daily rematch: the challenger cannot write the opponent''s result');
  perform pg_temp.claims(friend);
  perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_finish(gen_random_uuid(), 3, 1, 0, 0, 1, null, false)) = 'not-found',
    'daily rematch: an unknown rematch is not found');
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_finish(row_id, 3, -1, 6, 0, 1, null, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 0, 0, 0, 0, 0, null, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 255, 85, 0, 0, 90, 1, true)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 99, 23, 3, 12, 31, 2, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 72, 23, 3, 12, 1000, 2, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 72, 23, 3, 12, -1000, 2, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 72, 23, 3, 12, 31, 0, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 72, 23, 3, 12, 31, 65, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, null, 23, 3, 12, 31, 2, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 72, 23, 3, 12, 31, 2, null)) = 'invalid-result',
    'daily rematch: a result out of range is refused (negative, no game, too many games, points that do not add up, goal difference, position, missing field)');
  -- Half a campaign: fewer games than the 38 rounds of that Daily, down to the single game a call
  -- made by hand would send.
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematch_finish(row_id, 3, 1, 0, 0, 1, null, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 24, 8, 0, 0, 20, 1, true)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 111, 37, 0, 0, 90, 1, false)) = 'invalid-result'
      and pg_temp.code(public.daily_rematch_finish(row_id, 0, 0, 0, 37, -90, 20, false)) = 'invalid-result',
    'daily rematch: a result with fewer games than the campaign of the Daily is refused');
  perform pg_temp.assert_true(
    (select status = 'pending' and opponent_points is null and finished_at is null from public.daily_rematches where id = row_id),
    'daily rematch: a refused result leaves the rematch pending');
  perform pg_temp.claims(crowd[1]);
  result := public.daily_rematch_finish(floor_id, 20, 4, 8, 26, -30, 18, false);
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and (result->>'recorded')::boolean
      and (select status = 'finished' and opponent_wins + opponent_draws + opponent_losses = 38
        from public.daily_rematches where id = floor_id),
    'daily rematch: a result with exactly the games of the campaign is recorded');
  perform pg_temp.claims(crowd[8]);
  result := public.daily_rematch_finish(bare_id, 0, 0, 0, 1, -2, null, false);
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and (result->>'recorded')::boolean
      and (select status = 'finished' and opponent_losses = 1 from public.daily_rematches where id = bare_id),
    'daily rematch: a Daily with no agenda row keeps the floor of one game');
  perform pg_temp.claims(friend);

  result := public.daily_rematch_finish(row_id, 252, 84, 0, 0, 999, 1, true);
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and (result->>'recorded')::boolean
      and result->'rematch'->>'role' = 'opponent' and result->'rematch'->>'status' = 'finished'
      and result->'rematch'->'rival'->>'userKey' = pg_temp.key_of(patron)
      and result->'rematch'->'rival'->>'displayName' = 'Patrono Teste'
      and result->'rematch'->'mine' = jsonb_build_object(
        'points', 252, 'wins', 84, 'draws', 0, 'losses', 0, 'goalDifference', 999, 'finalPosition', 1, 'wonTitle', true)
      and result->'rematch'->'theirs' = jsonb_build_object(
        'points', 72, 'wins', 23, 'draws', 3, 'losses', 12, 'goalDifference', 31, 'finalPosition', 2, 'wonTitle', false)
      and (result->'rematch'->>'finishedAt')::timestamptz = now(),
    'daily rematch: the opponent finishes with a result at the edge of the ranges, and reads both results');
  again := public.daily_rematch_finish(row_id, 3, 1, 0, 0, 1, null, false);
  perform pg_temp.assert_true(
    pg_temp.code(again) = 'ok' and not (again->>'recorded')::boolean and again->'rematch' = result->'rematch'
      and (select opponent_points = 252 and opponent_wins = 84 and opponent_final_position = 1 and opponent_won_title
        from public.daily_rematches where id = row_id),
    'daily rematch: a second result answers the first one and changes nothing');
  perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_finish(row_id, 0, 0, 0, 0, 0, null, false)) = 'ok',
    'daily rematch: a finished rematch answers its result whatever is sent');
  perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_decline(row_id)) = 'already-finished',
    'daily rematch: a finished rematch cannot be declined');

  -- Decline: the opponent only, once and for all.
  perform pg_temp.claims(stranger);
  perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_decline(declined_id)) = 'not-found',
    'daily rematch: a stranger cannot decline a rematch');
  perform pg_temp.claims(patron);
  perform pg_temp.assert_true(pg_temp.code(public.daily_rematch_decline(declined_id)) = 'not-found',
    'daily rematch: the challenger cannot decline their own rematch');
  perform pg_temp.claims(friend_two);
  result := public.daily_rematch_decline(declined_id);
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok'
      and (select status = 'declined' and opponent_points is null and finished_at is null
        from public.daily_rematches where id = declined_id),
    'daily rematch: the opponent declines a pending rematch');
  result := public.daily_rematch_decline(declined_id);
  again := public.daily_rematch_finish(declined_id, 3, 1, 0, 0, 1, null, false);
  perform pg_temp.assert_true(
    pg_temp.code(result) = 'ok' and pg_temp.code(again) = 'not-found'
      and (select status = 'declined' and opponent_points is null from public.daily_rematches where id = declined_id),
    'daily rematch: a declined rematch stays declined and takes no result');
  select count(*) into rows_before from public.daily_rematches;
  again := public.daily_rematch_create_at(patron, pg_temp.key_of(friend_two), n0, at0);
  perform pg_temp.assert_true(
    pg_temp.code(again) = 'ok' and not (again->>'created')::boolean and again->'rematch'->>'status' = 'declined'
      and (select count(*) from public.daily_rematches) = rows_before,
    'daily rematch: a declined rematch is not sent again');

  -- The list: the two accounts of a row, and nobody else. now() is the creation time of every row
  -- here, so the rows are spread by hand.
  update public.daily_rematches set created_at = now() - interval '1 hour' where id = row_id;
  perform pg_temp.claims(patron);
  mine := public.daily_rematches_mine();
  perform pg_temp.assert_true(
    pg_temp.code(mine) = 'ok' and jsonb_array_length(mine->'rematches') = 12
      and (select bool_and(item->>'role' = 'challenger') from jsonb_array_elements(mine->'rematches') item)
      and (select count(*) = 1 from jsonb_array_elements(mine->'rematches') item where item->>'status' = 'declined')
      and mine->'rematches'->-1->>'id' = row_id::text
      and mine->'rematches'->-1->'theirs'->>'points' = '252',
    'daily rematch: the challenger lists every rematch sent, the declined one too, newest first');
  perform pg_temp.claims(friend);
  mine := public.daily_rematches_mine();
  perform pg_temp.assert_true(
    jsonb_array_length(mine->'rematches') = 2
      and (select bool_and(item->>'role' = 'opponent' and item->'rival'->>'userKey' = pg_temp.key_of(patron))
        from jsonb_array_elements(mine->'rematches') item)
      and (select count(*) = 1 from jsonb_array_elements(mine->'rematches') item
        where item->>'status' = 'pending' and item->'mine' = 'null'::jsonb and (item->'theirs'->>'points')::integer = 94),
    'daily rematch: the opponent lists the rematches received, with the challenger''s result');
  perform pg_temp.claims(friend_two);
  perform pg_temp.assert_true(public.daily_rematches_mine()->'rematches' = '[]'::jsonb,
    'daily rematch: a declined rematch leaves the opponent''s list');
  perform pg_temp.claims(stranger);
  mine := public.daily_rematches_mine();
  perform pg_temp.assert_true(
    mine - 'days' = jsonb_build_object('ok', true, 'rematches', '[]'::jsonb, 'limit', 10)
      and mine->'days' = jsonb_build_array(
        jsonb_build_object('dailyNumber', real_n, 'challengeDate', real_today, 'hasScore', false, 'sent', 0),
        jsonb_build_object('dailyNumber', real_n - 1, 'challengeDate', real_today - 1, 'hasScore', false, 'sent', 0)),
    'daily rematch: an account outside every rematch lists nothing, and reads the open Dailies and the allowance');
  perform pg_temp.claims(null);
  perform pg_temp.assert_true(
    pg_temp.code(public.daily_rematches_mine()) = 'auth-required'
      and pg_temp.code(public.daily_rematch_finish(row_id, 3, 1, 0, 0, 1, null, false)) = 'auth-required'
      and pg_temp.code(public.daily_rematch_decline(row_id)) = 'auth-required'
      and pg_temp.code(public.daily_rematch_create(pg_temp.key_of(friend), n0)) = 'auth-required',
    'daily rematch: without an account every function refuses');

  -- A block after the fact hides the row from both; 30 days close the list.
  insert into public.user_blocks (blocker_id, blocked_id) values (friend, patron);
  perform pg_temp.claims(friend);
  perform pg_temp.assert_true(public.daily_rematches_mine()->'rematches' = '[]'::jsonb,
    'daily rematch: a block hides the rematches from the one who blocked');
  perform pg_temp.claims(patron);
  perform pg_temp.assert_true(jsonb_array_length(public.daily_rematches_mine()->'rematches') = 10,
    'daily rematch: a block hides the rematches from the blocked one too');
  delete from public.user_blocks where blocker_id = friend and blocked_id = patron;
  update public.daily_rematches set created_at = now() - interval '30 days' where id = row_id;
  perform pg_temp.assert_true(jsonb_array_length(public.daily_rematches_mine()->'rematches') = 11,
    'daily rematch: a rematch of 30 days ago leaves the list');

  -- At most 50 rows, the newest ones.
  insert into public.daily_rematches (challenger_id, opponent_id, daily_number, challenge_date,
    challenger_points, challenger_wins, challenger_draws, challenger_losses, challenger_goal_difference, challenger_won_title, created_at)
  select bulk_a, bulk_b, n, date '2026-06-16' + (n - 1), 3, 1, 0, 0, 1, false, now() - make_interval(mins => n)
  from generate_series(1, 55) n;
  perform pg_temp.claims(bulk_b);
  mine := public.daily_rematches_mine();
  perform pg_temp.assert_true(
    jsonb_array_length(mine->'rematches') = 50
      and (mine->'rematches'->0->>'dailyNumber')::integer = 1
      and (mine->'rematches'->49->>'dailyNumber')::integer = 50,
    'daily rematch: the list holds the 50 newest rematches');

  -- The client RPCs as the real roles, on the real day.
  live_friend_key := pg_temp.key_of(live_friend);
  perform pg_temp.claims(live_patron);
  set local role authenticated;
  wrapper_create := public.daily_rematch_create(live_friend_key, real_n);
  begin
    perform public.daily_rematch_create_at('00000000-0000-0000-0000-000000231017', 'x', 1, now());
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematch_day(now());
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematch_view(null, '00000000-0000-0000-0000-000000231017');
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematch_limit();
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematch_score('00000000-0000-0000-0000-000000231017', current_date);
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematch_min_games('brasileirao', 'roundRobin');
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematch_days_at('00000000-0000-0000-0000-000000231002', now());
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform count(*) from public.daily_rematches;
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    insert into public.daily_rematches (challenger_id, opponent_id, daily_number, challenge_date,
      challenger_points, challenger_wins, challenger_draws, challenger_losses, challenger_goal_difference, challenger_won_title)
    values ('00000000-0000-0000-0000-000000231017', '00000000-0000-0000-0000-000000231002', 1, date '2026-06-16', 3, 1, 0, 0, 1, false);
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    update public.daily_rematches set challenger_points = 999;
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    delete from public.daily_rematches;
  exception when insufficient_privilege then denied := denied + 1;
  end;
  reset role;
  live_id := (wrapper_create->'rematch'->>'id')::uuid;
  perform pg_temp.assert_true(
    pg_temp.code(wrapper_create) = 'ok' and (wrapper_create->>'created')::boolean
      and (wrapper_create->'rematch'->>'challengeDate')::date = real_today
      and (wrapper_create->'rematch'->'mine'->>'points')::integer = 38,
    'daily rematch: the client RPC sends the rematch of today''s Daily');
  perform pg_temp.assert_true(denied = 11,
    'daily rematch: the browser cannot call the dated function or the helpers, nor read or write the table');

  -- The list of the Patrono, through the client RPC: today's Daily with its result and the rematch
  -- just sent; yesterday's, not played.
  set local role authenticated;
  wrapper_mine := public.daily_rematches_mine();
  reset role;
  perform pg_temp.assert_true(
    (wrapper_mine->>'limit')::integer = 10
      and wrapper_mine->'days' = jsonb_build_array(
        jsonb_build_object('dailyNumber', real_n, 'challengeDate', real_today, 'hasScore', true, 'sent', 1),
        jsonb_build_object('dailyNumber', real_n - 1, 'challengeDate', real_today - 1, 'hasScore', false, 'sent', 0)),
    'daily rematch: the client list answers the open Dailies of the real day and the allowance');

  perform pg_temp.claims(live_friend);
  set local role authenticated;
  wrapper_mine := public.daily_rematches_mine();
  wrapper_finish := public.daily_rematch_finish(
    (wrapper_mine->'rematches'->0->>'id')::uuid, 30, 10, 0, 8, 4, 5, false);
  reset role;
  perform pg_temp.assert_true(
    jsonb_array_length(wrapper_mine->'rematches') = 1 and (wrapper_mine->'rematches'->0->>'id')::uuid = live_id
      and pg_temp.code(wrapper_finish) = 'ok' and (wrapper_finish->>'recorded')::boolean
      and wrapper_finish->'rematch'->>'status' = 'finished'
      and (wrapper_finish->'rematch'->'mine'->>'points')::integer = 30
      and (wrapper_finish->'rematch'->'theirs'->>'points')::integer = 38,
    'daily rematch: the friend, a free account, lists the rematch and finishes it through the client RPCs');

  perform pg_temp.claims(null);
  denied := 0;
  set local role anon;
  begin
    perform public.daily_rematch_create('x', 1);
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematch_finish('00000000-0000-0000-0000-000000231001', 3, 1, 0, 0, 1, null, false);
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematch_decline('00000000-0000-0000-0000-000000231001');
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform public.daily_rematches_mine();
  exception when insufficient_privilege then denied := denied + 1;
  end;
  begin
    perform count(*) from public.daily_rematches;
  exception when insufficient_privilege then denied := denied + 1;
  end;
  reset role;
  perform pg_temp.assert_true(denied = 5, 'daily rematch: a visitor cannot call the RPCs nor read the table');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  -- The ranking is what it was: a rematch wrote no score.
  perform pg_temp.assert_true(
    (select count(*) = 1 and max(points) = 72 from public.daily_challenge_scores where user_id = patron and challenge_date = d0)
      and not exists (select 1 from public.daily_challenge_scores where user_id in (friend, friend_two, live_friend)),
    'daily rematch: no score of the ranking is written or changed');

  -- A deleted account takes its rematches with it, on either side.
  select count(*) into seen from public.daily_rematches where challenger_id = patron or opponent_id = friend;
  delete from auth.users where id in (patron, live_friend);
  perform pg_temp.assert_true(
    seen > 0
      and not exists (select 1 from public.daily_rematches where challenger_id = patron)
      and not exists (select 1 from public.daily_rematches where opponent_id = live_friend),
    'daily rematch: a deleted account takes its rematches with it');
end;
$$;

rollback;
