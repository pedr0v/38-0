-- The Duel launch night found three clocks disagreeing: engine (rollover-aware), edge function
-- (fixed the same night) and this trigger's hand-rolled `now() - 3h`, which rejected the whole
-- early-opened first Duel day as "the future". Re-create the validator with a one-day slack.

create or replace function public.validate_daily_challenge_score_anticheat()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  submitted_at timestamptz := now();
  submitted_utc_date date := ((submitted_at - interval '3 hours') at time zone 'utc')::date;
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

  if tg_op = 'INSERT' then
    if new.challenge_key <> (new.challenge_date::text || ':' || new.pool) then
      raise exception 'invalid daily challenge score: challenge_key is not canonical'
        using errcode = '22000';
    end if;

    if new.daily_number <> (new.challenge_date - date '2026-06-16') + 1 then
      raise exception 'invalid daily challenge score: daily_number does not match challenge_date'
        using errcode = '22000';
    end if;
  end if;

  if new.challenge_date >= date '2026-07-17'
     and (new.duel_side is null or new.duel_side not in ('A', 'B')) then
    raise exception 'invalid daily challenge score: duel_side is required after Daily Duel cutover'
      using errcode = '22000';
  end if;
  if new.challenge_date < date '2026-07-17' and new.duel_side is not null then
    raise exception 'invalid daily challenge score: legacy challenges cannot have duel_side'
      using errcode = '22000';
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

  if tg_op = 'INSERT' then
    -- One day of slack: challenge days can open early (the Duel era launched hours before its
    -- normal 03:00 UTC rollover and this exact check rejected every real submission). The edge
    -- function already enforces the engine's tight, rollover-aware window before any write —
    -- this trigger stays as defense-in-depth against anything beyond tomorrow.
    if new.challenge_date > submitted_utc_date + 1 then
      raise exception 'invalid daily challenge score: challenge_date cannot be in the future'
        using errcode = '22000';
    end if;

    if new.challenge_date < submitted_utc_date - 2 then
      raise exception 'invalid daily challenge score: challenge_date is older than 2 days'
        using errcode = '22000';
    end if;
  end if;

  games_played = new.wins + new.draws + new.losses;
  if games_played > max_games then
    raise exception 'invalid daily challenge score: campaign has too many games (% > %)', games_played, max_games
      using errcode = '22000';
  end if;

  return new;
end;
$$;
