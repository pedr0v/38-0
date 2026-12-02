-- Name reset: the head-to-head, the public profile address, the season ranking cache and a reset
-- run as postgres.
--
-- admin_reset_display_name (0237) gives an account a new name in every stored copy of it, but four
-- places kept the old one:
-- 1. multiplayer_head_to_head_matches stores both names of each match (user_a_display_name,
--    user_b_display_name, 0076), and multiplayer_head_to_head (0088) shows the opponent's one.
-- 2. profiles.multiplayer_slug, the address of the public profile (/u/<slug>), was made from the
--    name (0087/0091). A slug that spells the reset name keeps it online.
-- 3. keep_best_daily_challenge_score (0045) takes a new display_name of an equal score only from the
--    service role. A reset run by the postgres role (SQL editor, a security definer caller) left
--    daily_challenge_scores with the old name and no error.
-- 4. multiplayer_profile_season_cache (0148) stores the season ranking row of each account as JSON,
--    name included, and the season board, the série table and the league ranks answer from it
--    (multiplayer_season_ranking_rows_cached, 0207/0225). The old name stayed on those screens until
--    the next refresh of the cache, and for as long as that refresh failed.
--
-- 1. multiplayer_slug_from_name picks the address of a name: the name normalized as 0087 does
--    (normalize_multiplayer_slug), or jogador-<user key> as 0091 when that is not a valid slug, and
--    -p2, -p3... (the 0087 suffix) while another profile holds it.
-- 2. admin_reset_display_name keeps everything 0237 does, renames the account in the head-to-head
--    on both sides, and moves the profile to the address of the new name. The old address is not
--    redirected: it answers "player not found". The reset of the club name (moderation_reset_name,
--    kind 'club_name') does not call this function and leaves the address alone.
--    It also writes the new name into the season cache row of the account, and nothing else of that
--    row: rank, points and refreshed_at stay as the last refresh left them. The reset holds the
--    lock of refresh_multiplayer_profile_season_cache (0148) until it commits, taken before any row
--    lock: it waits for a refresh that is being stored (which may have read the old name) and then
--    renames what that refresh stored, and a refresh that starts before the commit stores nothing
--    (the 0148 function already returns when it does not get the lock; the next one runs a minute
--    later and reads the new name from multiplayer_results).
--    moderation_reset_name (0236), the caller of the panel and of the rooms, locks the profile
--    before it calls this function, so it is re-created here to take the same lock first: the
--    order is the same on both ways in, and its body is otherwise the one of 0236.
-- 3. keep_best_daily_challenge_score also takes a new display_name of the same score when the
--    statement runs as postgres or supabase_admin, and only the name: verified, the score and the
--    rest stay as they are. Everything else is 0045 unchanged; the browser roles still cannot rename.
-- 4. Backfill of the accounts already reset (display_name_resets): a head-to-head side whose stored
--    name is the previous_name of a reset of that same account gets the current name of the account,
--    and a slug the name filter refuses moves to the address of the current name. Any other old name
--    of the account (one it chose and changed itself, never reset) stays in its matches as it was. daily_challenge_scores was completed by hand and is left as it is. The season
--    cache needs none: every refresh since those resets read the new name.
--
-- The file can be applied again: the second application writes nothing.

create or replace function public.multiplayer_slug_from_name(p_user_id uuid, p_name text)
returns text
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_base text := public.normalize_multiplayer_slug(p_name);
  v_candidate text;
  v_suffix bigint := 2;
begin
  if v_base is not null then
    v_base := rtrim(left(v_base, 48), '-');
  end if;
  if v_base is null
     or char_length(v_base) < 3
     or v_base !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
     or v_base ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    select 'jogador-' || substr(profile.user_key, 1, 6) into v_base
    from public.profiles profile
    where profile.id = p_user_id;
  end if;
  if v_base is null then
    raise exception 'profile-not-found';
  end if;

  v_candidate := v_base;
  while exists (
    select 1 from public.profiles existing
    where existing.multiplayer_slug = v_candidate
      and existing.id <> p_user_id
  ) loop
    v_candidate := rtrim(left(v_base, 48 - char_length('-p' || v_suffix::text)), '-')
      || '-p' || v_suffix::text;
    v_suffix := v_suffix + 1;
  end loop;
  return v_candidate;
end;
$$;
revoke all on function public.multiplayer_slug_from_name(uuid, text) from public, anon, authenticated;
grant execute on function public.multiplayer_slug_from_name(uuid, text) to service_role;

-- Previous definition: 0237. New: the address of the profile follows the new name (same UPDATE, so
-- a slug taken between the check and the write gives another name and another slug), the
-- head-to-head rows of the account, on either side, and the name in its season cache row, under
-- the lock of the cache refresh.
create or replace function public.admin_reset_display_name(p_user_id uuid, p_actor_id uuid)
returns text
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_previous text;
  v_name text;
begin
  -- The key of refresh_multiplayer_profile_season_cache (0148), before the row lock of the profile:
  -- a refresh that stores the first cache row of this account needs that profile row (foreign key).
  perform pg_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0));
  select display_name into v_previous from public.profiles where id = p_user_id for update;
  if not found then raise exception 'profile-not-found'; end if;
  if p_actor_id is null then raise exception 'invalid-admin-actor'; end if;
  loop
    v_name := 'Jogador' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));
    begin
      update public.profiles
        set display_name = v_name,
            display_name_changed_at = null,
            multiplayer_slug = public.multiplayer_slug_from_name(p_user_id, v_name)
        where id = p_user_id;
      exit;
    exception when unique_violation then
      -- Generate another name if a profile already uses this name or its address.
    end;
  end loop;
  update public.multiplayer_chat_messages set display_name = v_name
    where author_auth_user_id = p_user_id;
  update public.multiplayer_players set display_name = v_name where auth_user_id = p_user_id;
  update public.multiplayer_results set display_name = v_name where user_id = p_user_id;
  update public.daily_challenge_scores set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_series_assignments set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_classic_ranking_snapshot set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_season_ranking_snapshots set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_arena_season_ranking_snapshots set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_season_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_arena_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_competition_daily_standings set display_name = v_name where user_id = p_user_id;
  update public.weekend_league_standings set display_name = v_name where user_id = p_user_id;
  update public.multiplayer_user_daily_stats
    set goal_display_name = case when goal_display_name is null then null else v_name end,
        assist_display_name = case when assist_display_name is null then null else v_name end
    where user_id = p_user_id;
  update public.multiplayer_head_to_head_matches set user_a_display_name = v_name where user_a_id = p_user_id;
  update public.multiplayer_head_to_head_matches set user_b_display_name = v_name where user_b_id = p_user_id;
  -- Only the name: the rest of the row and refreshed_at belong to the refresh.
  update public.multiplayer_profile_season_cache
    set current_season = jsonb_set(current_season, '{display_name}', to_jsonb(v_name))
    where user_id = p_user_id and jsonb_typeof(current_season) = 'object';
  insert into public.display_name_resets(user_id, actor_id, previous_name, replacement_name)
    values (p_user_id, p_actor_id, v_previous, v_name);
  return v_name;
end;
$$;
revoke all on function public.admin_reset_display_name(uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_reset_display_name(uuid, uuid) to service_role;

-- Previous definition: 0236. New: the block before the row lock of the profile. This function locks
-- the profile and then calls admin_reset_display_name, which waits for the refresh of the season
-- cache. A refresh that stores the first cache row of the same account needs that profile row
-- (foreign key), so the two would wait for each other and PostgreSQL would end one of them with
-- "deadlock detected". With the lock of the refresh taken first, the reset waits with no row
-- lock held. The reset of the club name writes nothing the cache stores and takes no lock.
create or replace function public.moderation_reset_name(
  p_actor_user_id uuid,
  p_actor_is_admin boolean,
  p_admin_email text,
  p_kind text,
  p_target_user_id uuid,
  p_room_id uuid,
  p_target_player_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin_email text := lower(trim(coalesce(p_admin_email, '')));
  v_actor_email text;
  v_is_admin boolean;
  v_target_user uuid := p_target_user_id;
  v_seat public.multiplayer_players%rowtype;
  v_target_email text;
  v_room_code text;
  v_identity jsonb;
  v_previous jsonb;
  v_replacement text;
  v_changed boolean := true;
  v_log_id bigint;
  v_room uuid;
  v_recent integer;
begin
  if p_actor_user_id is null or p_kind is null or p_kind not in ('display_name', 'club_name') then
    raise exception 'invalid-reset-name' using errcode = '22023';
  end if;
  -- Fail closed: without the admin e-mail the function cannot tell or protect the admin.
  if v_admin_email = '' then
    raise exception 'invalid-admin-email' using errcode = '22023';
  end if;

  select lower(trim(coalesce(users.email, ''))) into v_actor_email
  from auth.users users
  where users.id = p_actor_user_id;
  -- The edge function says the caller is the admin; the account must agree.
  v_is_admin := coalesce(p_actor_is_admin, false) and coalesce(v_actor_email, '') = v_admin_email;

  if not v_is_admin then
    -- Read the moderator row on each call. A removed moderator loses the power at once.
    perform 1 from public.multiplayer_chat_moderators where auth_user_id = p_actor_user_id;
    if not found then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    -- A moderator acts on a seat of a room, never on an account id.
    if p_target_player_id is null then
      raise exception 'forbidden' using errcode = '42501';
    end if;
  end if;

  if p_target_player_id is not null then
    if p_room_id is null then
      raise exception 'invalid-reset-name' using errcode = '22023';
    end if;
    select * into v_seat
    from public.multiplayer_players
    where id = p_target_player_id and room_id = p_room_id;
    if not found or v_seat.is_cpu or v_seat.auth_user_id is null then
      raise exception 'invalid-reset-name-target' using errcode = '22023';
    end if;
    v_target_user := v_seat.auth_user_id;
    select rooms.code into v_room_code from public.multiplayer_rooms rooms where rooms.id = p_room_id;
  end if;
  if v_target_user is null then
    raise exception 'invalid-reset-name-target' using errcode = '22023';
  end if;

  if not v_is_admin then
    -- Protected targets: the moderator himself, any moderator and the admin.
    select lower(trim(coalesce(users.email, ''))) into v_target_email
    from auth.users users
    where users.id = v_target_user;
    if v_target_user = p_actor_user_id
       or exists (
         select 1 from public.multiplayer_chat_moderators
         where auth_user_id = v_target_user
       )
       or coalesce(v_seat.is_admin, false)
       or coalesce(v_target_email, '') = v_admin_email then
      raise exception 'chat-moderation-protected-target' using errcode = '42501';
    end if;
  end if;

  if not v_is_admin then
    -- The ceiling of a moderator: 10 resets in the last hour. One lock per moderator, so two calls
    -- at once cannot both read 9. Only the resets that wrote a row count (a club already without a
    -- name writes none), and the admin has no ceiling.
    perform pg_advisory_xact_lock(hashtextextended('moderation_reset_name:' || p_actor_user_id::text, 0));
    select count(*) into v_recent
    from public.moderation_name_resets resets
    where resets.actor_auth_user_id = p_actor_user_id
      and resets.created_at > now() - interval '1 hour';
    if v_recent >= 10 then
      raise exception 'rate-limited' using errcode = '54000';
    end if;
  end if;

  if p_kind = 'display_name' then
    -- The lock of the season cache refresh (0148), before the row lock of the profile below:
    -- admin_reset_display_name holds it for the name it writes into the cache.
    perform pg_advisory_xact_lock(hashtextextended('multiplayer-profile-season-cache', 0));
  end if;

  select jsonb_build_object('display_name', profiles.display_name), profiles.club_identity
  into v_previous, v_identity
  from public.profiles profiles
  where profiles.id = v_target_user
  for update;
  if not found then
    raise exception 'invalid-reset-name-target' using errcode = '22023';
  end if;

  if p_kind = 'display_name' then
    v_replacement := public.admin_reset_display_name(v_target_user, p_actor_user_id);
  else
    v_previous := jsonb_build_object(
      'clubName', coalesce(v_identity->>'clubName', ''),
      'initials', coalesce(v_identity->>'initials', ''),
      'stadium', coalesce(v_identity->>'stadium', '')
    );
    v_replacement := '';
    v_changed := (v_previous->>'clubName') <> ''
      or (v_previous->>'initials') <> ''
      or (v_previous->>'stadium') <> '';
    if v_changed then
      update public.profiles
      set club_identity = club_identity || jsonb_build_object('clubName', '', 'initials', '', 'stadium', '')
      where id = v_target_user;
    end if;
  end if;

  -- A club that has no name, initials or stadium has nothing to reset and nothing to log.
  if v_changed then
    insert into public.moderation_name_resets (
      actor_auth_user_id, actor_role, actor_email, target_auth_user_id, kind, previous, replacement,
      room_id, room_code, target_player_id
    ) values (
      p_actor_user_id,
      case when v_is_admin then 'admin' else 'moderator' end,
      nullif(v_actor_email, ''),
      v_target_user,
      p_kind,
      v_previous,
      v_replacement,
      p_room_id,
      v_room_code,
      case when p_target_player_id is null then null else v_seat.id end
    )
    returning id into v_log_id;

    -- Tell the open rooms of the account to read the snapshot again. A failed broadcast never
    -- undoes the reset: the rooms read it on their next poll.
    for v_room in
      select distinct players.room_id
      from public.multiplayer_players players
      join public.multiplayer_rooms rooms on rooms.id = players.room_id
      where players.auth_user_id = v_target_user and rooms.status <> 'finished'
    loop
      begin
        perform realtime.send(
          jsonb_build_object('kind', 'room'),
          'room_changed',
          'multiplayer-room:' || v_room::text,
          true
        );
      exception when others then
        raise warning 'moderation name reset broadcast failed: %', sqlerrm;
      end;
    end loop;
  end if;

  return jsonb_build_object(
    'kind', p_kind,
    'changed', v_changed,
    'auth_user_id', v_target_user,
    'display_name', case when p_kind = 'display_name' then v_replacement else null end,
    'previous', v_previous,
    'log_id', v_log_id
  );
end;
$$;

revoke all on function public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.moderation_reset_name(uuid, boolean, text, text, uuid, uuid, uuid)
  to service_role;

-- Previous definition: 0045. New: the elsif branch, a rename of the same score by postgres or
-- supabase_admin. current_user is the role of the statement: authenticated or anon for the browser,
-- postgres in a migration, the SQL editor or a security definer function owned by postgres (all of
-- them service-role only for this table).
create or replace function public.keep_best_daily_challenge_score()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  is_service_role boolean := coalesce(auth.role() = 'service_role', false);
  is_database_owner boolean := current_user in ('postgres', 'supabase_admin');
  exact_stored_score boolean;
begin
  exact_stored_score := new.points = old.points
    and new.wins = old.wins
    and new.draws = old.draws
    and new.losses = old.losses
    and new.goal_difference = old.goal_difference
    and new.final_position is not distinct from old.final_position
    and new.won_title = old.won_title
    and new.is_perfect = old.is_perfect;

  if public.daily_challenge_score_rank_value(
    new.points, new.goal_difference, new.wins, new.won_title, new.is_perfect,
    new.final_position, new.losses, new.draws
  ) <= public.daily_challenge_score_rank_value(
    old.points, old.goal_difference, old.wins, old.won_title, old.is_perfect,
    old.final_position, old.losses, old.draws
  ) then
    if is_service_role and exact_stored_score and (
      new.verified is distinct from old.verified or
      new.verify_note is distinct from old.verify_note or
      new.display_name is distinct from old.display_name or
      new.is_member is distinct from old.is_member or
      new.duel_side is distinct from old.duel_side
    ) then
      old.verified = new.verified;
      old.verify_note = new.verify_note;
      old.display_name = new.display_name;
      old.is_member = new.is_member;
      old.duel_side = new.duel_side;
      old.updated_at = now();
    elsif is_database_owner and exact_stored_score
       and new.display_name is distinct from old.display_name then
      old.display_name = new.display_name;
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

-- Backfill: the head-to-head sides that still show a name a reset took away. A side is renamed only
-- when its stored name is the previous_name of a reset of that same account; an old name the
-- account dropped by itself (never reset) is history and stays. The name written is the current one
-- of the account (the reset name, or the name the player chose after it).
update public.multiplayer_head_to_head_matches matches
set user_a_display_name = profile.display_name
from public.profiles profile
where profile.id = matches.user_a_id
  and exists (
    select 1 from public.display_name_resets reset
    where reset.user_id = matches.user_a_id
      and reset.previous_name = matches.user_a_display_name
  )
  and char_length(btrim(coalesce(profile.display_name, ''))) between 1 and 40
  and matches.user_a_display_name is distinct from profile.display_name;

update public.multiplayer_head_to_head_matches matches
set user_b_display_name = profile.display_name
from public.profiles profile
where profile.id = matches.user_b_id
  and exists (
    select 1 from public.display_name_resets reset
    where reset.user_id = matches.user_b_id
      and reset.previous_name = matches.user_b_display_name
  )
  and char_length(btrim(coalesce(profile.display_name, ''))) between 1 and 40
  and matches.user_b_display_name is distinct from profile.display_name;

-- Backfill: the address of an account already reset, when the name filter refuses it.
do $$
declare
  v_profile record;
  v_slug text;
begin
  for v_profile in
    select profile.id, profile.display_name, profile.multiplayer_slug
    from public.profiles profile
    where exists (select 1 from public.display_name_resets reset where reset.user_id = profile.id)
      and profile.multiplayer_slug is not null
      and public.name_not_allowed(profile.multiplayer_slug)
    order by profile.id
  loop
    v_slug := public.multiplayer_slug_from_name(v_profile.id, v_profile.display_name);
    if v_slug is distinct from v_profile.multiplayer_slug then
      update public.profiles set multiplayer_slug = v_slug where id = v_profile.id;
    end if;
  end loop;
end;
$$;
