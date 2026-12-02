-- Daily streak shield (Patrono perk): one missed Daily Challenge a week does not break the streak.
--
-- The streak itself stays where it was (localStorage, synced as trophy_room.daily_streak, 0004) and
-- is not ranked anywhere, so a shield changes no points, ranking or result. The server decides
-- whether a shield may be spent and keeps one row per account and week:
--
-- 1. public.daily_streak_shields: (user_id, week_index) is the key, so an account has at most one
--    covered day per Monday-Sunday week (São Paulo) of the missed day. RLS on, no policy, no grant
--    to the browser roles: only the definer functions below read and write it.
-- 2. public.daily_streak_shield_use_at(user, missed day, at): the rule, for service_role and the
--    tests (they move the clock). An active Patrono (public.is_patron), and the missed day must be
--    yesterday on the server's clock: a day turns at 00:00 in São Paulo, as challengeDayIndex in
--    src/engine/daily.ts. The same day again answers ok (repeated); another day of the same week
--    answers 'week-used'.
-- 3. public.daily_streak_shield_use(missed day): the client RPC, auth.uid() and now(). Every refusal
--    is logged.
-- 4. public.daily_streak_shields_mine(): the account's last 8 covered days and whether the week of
--    today has no shield yet.

begin;

-- ---------------------------------------------------------------------------
-- The day and the week.

-- The Daily day index of an instant: floor((epoch ms - 3 h) / 24 h), challengeDayIndex of the client.
create function public.daily_streak_shield_day(p_at timestamptz)
returns integer
language sql
stable
set search_path = ''
as $$
  select floor((extract(epoch from p_at) * 1000 - 10800000) / 86400000)::integer;
$$;

revoke all on function public.daily_streak_shield_day(timestamptz) from public, anon, authenticated;

-- The Monday-Sunday week of a day index (day 0 is Thursday 1970-01-01): dailyWeekIndex of
-- src/streakShield.ts.
create function public.daily_streak_shield_week(p_day integer)
returns integer
language sql
immutable
set search_path = ''
as $$
  select floor((p_day + 3) / 7.0)::integer;
$$;

revoke all on function public.daily_streak_shield_week(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. The table.

create table public.daily_streak_shields (
  user_id uuid not null references auth.users (id) on delete cascade,
  week_index integer not null,
  missed_day integer not null,
  used_at timestamptz not null default now(),
  primary key (user_id, week_index),
  -- The formula of daily_streak_shield_week, written out: a constraint should not depend on a function.
  constraint daily_streak_shields_week_of_day check (week_index = floor((missed_day + 3) / 7.0)::integer)
);

comment on table public.daily_streak_shields is
  'Patrono streak shields (0240): one covered Daily per account and Monday-Sunday week. Written only by daily_streak_shield_use_at.';

alter table public.daily_streak_shields enable row level security;
revoke all on table public.daily_streak_shields from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. The rule, at a given instant.

create function public.daily_streak_shield_use_at(p_user uuid, p_missed_day integer, p_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_profile public.profiles;
  v_week integer;
  v_row public.daily_streak_shields;
begin
  if p_user is null then
    return jsonb_build_object('ok', false, 'error', 'auth-required');
  end if;
  select * into v_profile from public.profiles where id = p_user;
  if not found or not coalesce(public.is_patron(v_profile), false) then
    return jsonb_build_object('ok', false, 'error', 'patron-only');
  end if;
  -- Only yesterday, on this clock: the client never picks the day.
  if p_missed_day is null or p_at is null or p_missed_day <> public.daily_streak_shield_day(p_at) - 1 then
    return jsonb_build_object('ok', false, 'error', 'invalid-day');
  end if;
  v_week := public.daily_streak_shield_week(p_missed_day);

  -- The key serializes two requests of one account: the second waits for the first and then finds
  -- its row.
  insert into public.daily_streak_shields as shields (user_id, week_index, missed_day, used_at)
  values (p_user, v_week, p_missed_day, p_at)
  on conflict (user_id, week_index) do nothing
  returning * into v_row;
  if found then
    return jsonb_build_object('ok', true, 'missed_day', v_row.missed_day, 'week_index', v_row.week_index,
      'used_at', v_row.used_at, 'repeated', false);
  end if;

  select * into v_row from public.daily_streak_shields where user_id = p_user and week_index = v_week;
  if v_row.missed_day = p_missed_day then
    return jsonb_build_object('ok', true, 'missed_day', v_row.missed_day, 'week_index', v_row.week_index,
      'used_at', v_row.used_at, 'repeated', true);
  end if;
  return jsonb_build_object('ok', false, 'error', 'week-used', 'week_index', v_week);
end;
$$;

revoke all on function public.daily_streak_shield_use_at(uuid, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.daily_streak_shield_use_at(uuid, integer, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- 3. The client RPC.

create function public.daily_streak_shield_use(p_missed_day integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_result jsonb;
begin
  if v_user is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    raise log 'daily_streak_shield_use refused: auth-required (missed day %)', p_missed_day;
    return jsonb_build_object('ok', false, 'error', 'auth-required');
  end if;
  v_result := public.daily_streak_shield_use_at(v_user, p_missed_day, now());
  if not coalesce((v_result ->> 'ok')::boolean, false) then
    raise log 'daily_streak_shield_use refused: % (user %, missed day %)', v_result ->> 'error', v_user, p_missed_day;
  end if;
  return v_result;
end;
$$;

revoke all on function public.daily_streak_shield_use(integer) from public, anon;
grant execute on function public.daily_streak_shield_use(integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. The account's own shields.

create function public.daily_streak_shields_mine()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_week integer := public.daily_streak_shield_week(public.daily_streak_shield_day(now()));
begin
  if v_user is null or coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) then
    return jsonb_build_object('ok', false, 'error', 'auth-required');
  end if;
  return jsonb_build_object(
    'ok', true,
    'week_index', v_week,
    'week_free', not exists (
      select 1 from public.daily_streak_shields where user_id = v_user and week_index = v_week
    ),
    'uses', coalesce((
      select jsonb_agg(jsonb_build_object('missed_day', recent.missed_day, 'used_at', recent.used_at)
                       order by recent.missed_day desc)
      from (
        select shields.missed_day, shields.used_at
        from public.daily_streak_shields shields
        where shields.user_id = v_user
        order by shields.missed_day desc
        limit 8
      ) recent
    ), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.daily_streak_shields_mine() from public, anon;
grant execute on function public.daily_streak_shields_mine() to authenticated;

commit;
