-- Close the browser-write and public-read surfaces found in the July 2026 security review.
-- This migration is intentionally additive for deployed databases and safe on a fresh migration run.

-- ---------------------------------------------------------------------------
-- Profiles: provisioning is server-owned. Existing auth users are backfilled before browser INSERT
-- is removed; clients only read the trigger-created row after this migration.

create or replace function public.create_safe_profile_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id) values (new.id)
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke execute on function public.create_safe_profile_for_auth_user() from public, anon, authenticated;

drop trigger if exists create_safe_profile_after_signup on auth.users;
create trigger create_safe_profile_after_signup
  after insert on auth.users
  for each row execute function public.create_safe_profile_for_auth_user();

insert into public.profiles (id)
select users.id from auth.users users
on conflict (id) do nothing;

drop policy if exists "profiles insert own" on public.profiles;
revoke insert on table public.profiles from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Multiplayer reads now flow only through sanitized, rate-limited Edge responses. Browser roles
-- retain no direct table access, preventing bulk code, participant, formation, and chat scraping.

drop policy if exists "multiplayer rooms readable" on public.multiplayer_rooms;
drop policy if exists "multiplayer players readable" on public.multiplayer_players;
drop policy if exists "multiplayer chat readable" on public.multiplayer_chat_messages;
drop policy if exists "multiplayer rooms public or participant read" on public.multiplayer_rooms;
drop policy if exists "multiplayer players public or participant read" on public.multiplayer_players;
drop policy if exists "multiplayer chat public or participant read" on public.multiplayer_chat_messages;

revoke select on table public.multiplayer_rooms from anon, authenticated;
revoke select on table public.multiplayer_players from anon, authenticated;
revoke select on table public.multiplayer_chat_messages from anon, authenticated;

drop function if exists public.is_multiplayer_room_participant(uuid);

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'multiplayer_rooms', 'multiplayer_players', 'multiplayer_chat_messages'
  ] loop
    if exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime drop table public.%I', v_table);
    end if;
  end loop;
end
$$;

-- The authority cutover is explicit in both rooms and persisted results. Version-1 rooms/results
-- may have been derived from client-supplied live_state, so they are retained only as quarantined
-- history and never contribute to ranking. Any room active during the cutover is closed and scrubbed.

alter table public.multiplayer_rooms
  add column if not exists engine_version integer not null default 1;
alter table public.multiplayer_results
  add column if not exists engine_version integer not null default 1,
  add column if not exists server_verified boolean not null default false;

do $$
begin
  alter table public.multiplayer_rooms add constraint multiplayer_rooms_engine_version_check
    check (engine_version > 0);
exception when duplicate_object then null;
end $$;

do $$
begin
  alter table public.multiplayer_results add constraint multiplayer_results_engine_version_check
    check (engine_version > 0);
exception when duplicate_object then null;
end $$;

do $$
declare v_room_ids uuid[];
begin
  select coalesce(array_agg(id), '{}'::uuid[]) into v_room_ids
  from public.multiplayer_rooms
  where engine_version < 2 and status in ('lobby', 'drafting', 'ready', 'live');

  if cardinality(v_room_ids) > 0 then
    update public.multiplayer_rooms set
      status = 'finished', host_player_id = null, live_state = null,
      settings = '{}'::jsonb, updated_at = now()
    where id = any(v_room_ids);
    delete from public.multiplayer_chat_messages where room_id = any(v_room_ids);
    delete from public.multiplayer_presence where room_id = any(v_room_ids);
    update public.multiplayer_players set
      draft_status = 'left', picks_count = 0, average = null, xi = null,
      confirmed_at = null, last_seen_at = now()
    where room_id = any(v_room_ids);
  end if;
end $$;

drop policy if exists "multiplayer results readable" on public.multiplayer_results;
revoke select on table public.multiplayer_results from anon, authenticated;

create or replace function public.multiplayer_overall_ranking(
  period text default 'all', limit_n integer default 20, caller uuid default null
)
returns table (
  rank bigint, user_id uuid, display_name text, is_member boolean,
  total_points bigint, titles bigint, rooms_played bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select results.*
    from public.multiplayer_results results cross join params
    where results.server_verified is true and results.engine_version >= 2 and (
      params.period_name = 'all'
      or (params.period_name = 'day' and (results.created_at at time zone 'America/Sao_Paulo')::date = params.today_sp)
      or (params.period_name = 'week'
        and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.week_start_sp
        and (results.created_at at time zone 'America/Sao_Paulo')::date < params.week_start_sp + 7)
      or (params.period_name = 'month'
        and (results.created_at at time zone 'America/Sao_Paulo')::date >= params.month_start_sp
        and (results.created_at at time zone 'America/Sao_Paulo')::date < (params.month_start_sp + interval '1 month')::date)
    )
  ),
  totals as (
    select scoped.user_id, sum(scoped.points)::bigint as total_points,
      count(*) filter (where scoped.final_rank = 1)::bigint as titles,
      count(*)::bigint as rooms_played
    from scoped group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id)
      scoped.user_id, scoped.display_name, scoped.is_member
    from scoped
    order by scoped.user_id, scoped.created_at desc, scoped.id desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.titles desc, totals.rooms_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, latest_profile.display_name, latest_profile.is_member,
    totals.total_points, totals.titles, totals.rooms_played
    from totals join latest_profile on latest_profile.user_id = totals.user_id
  ),
  top_rows as (
    select ranked.* from ranked cross join params where ranked.rank <= params.limit_value
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and ranked.rank > params.limit_value
  )
  select * from top_rows union all select * from caller_row order by rank;
$$;

-- Private Broadcast carries invalidation only; snapshots and chat still come from the authenticated
-- Edge Function. Topic authorization is an indexed active-participant lookup, and no client gets
-- INSERT permission on realtime.messages.

create index if not exists multiplayer_players_auth_room_broadcast_idx
  on public.multiplayer_players (auth_user_id, room_id)
  where auth_user_id is not null and is_cpu = false and draft_status <> 'left';

create or replace function public.can_receive_multiplayer_broadcast(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.multiplayer_players player
    join public.multiplayer_rooms room on room.id = player.room_id
    where player.auth_user_id = auth.uid()
      and player.is_cpu = false
      and player.draft_status <> 'left'
      and room.engine_version >= 2
      and p_topic = 'multiplayer-room:' || player.room_id::text
  );
$$;

revoke execute on function public.can_receive_multiplayer_broadcast(text) from public, anon;
grant execute on function public.can_receive_multiplayer_broadcast(text) to authenticated;

drop policy if exists "multiplayer participants receive private invalidations" on realtime.messages;
create policy "multiplayer participants receive private invalidations"
  on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and public.can_receive_multiplayer_broadcast(realtime.topic())
  );

create or replace function public.broadcast_multiplayer_invalidation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room_id uuid;
  v_kind text;
begin
  if tg_table_name = 'multiplayer_players' then
    if tg_op = 'INSERT' then
      if new.is_cpu is true then return null; end if;
    elsif tg_op = 'DELETE' then
      if old.is_cpu is true then return null; end if;
    elsif old.is_cpu is true and new.is_cpu is true then
      return null;
    end if;
  end if;
  if tg_table_name = 'multiplayer_rooms' then
    v_room_id := coalesce(new.id, old.id);
    v_kind := 'room';
  elsif tg_table_name = 'multiplayer_chat_messages' then
    v_room_id := coalesce(new.room_id, old.room_id);
    v_kind := 'chat';
  else
    v_room_id := coalesce(new.room_id, old.room_id);
    v_kind := 'room';
  end if;
  if v_room_id is not null then
    begin
      perform realtime.send(
        jsonb_build_object('kind', v_kind),
        v_kind || '_changed',
        'multiplayer-room:' || v_room_id::text,
        true
      );
    exception when others then
      raise warning 'multiplayer invalidation broadcast failed: %', sqlerrm;
    end;
  end if;
  return null;
end;
$$;

revoke execute on function public.broadcast_multiplayer_invalidation() from public, anon, authenticated;

drop trigger if exists broadcast_multiplayer_room_invalidation on public.multiplayer_rooms;
create trigger broadcast_multiplayer_room_invalidation
  after insert or update or delete on public.multiplayer_rooms
  for each row execute function public.broadcast_multiplayer_invalidation();

drop trigger if exists broadcast_multiplayer_player_membership on public.multiplayer_players;
create trigger broadcast_multiplayer_player_membership
  after insert or delete on public.multiplayer_players
  for each row execute function public.broadcast_multiplayer_invalidation();

drop trigger if exists broadcast_multiplayer_player_state on public.multiplayer_players;
create trigger broadcast_multiplayer_player_state
  after update of slot_number, display_name, formation_id, draft_status, picks_count,
    average, xi, confirmed_at, is_member, is_admin on public.multiplayer_players
  for each row execute function public.broadcast_multiplayer_invalidation();

drop trigger if exists broadcast_multiplayer_chat_invalidation on public.multiplayer_chat_messages;
create trigger broadcast_multiplayer_chat_invalidation
  after insert or update or delete on public.multiplayer_chat_messages
  for each row execute function public.broadcast_multiplayer_invalidation();

create or replace function public.reconcile_multiplayer_room_presence(
  p_room_id uuid,
  p_stale_cutoff timestamptz,
  p_lobby_ready_cutoff timestamptz,
  p_now timestamptz default now(),
  p_leave_player_id uuid default null
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_active_count integer;
  v_online_count integer;
  v_host_is_fresh boolean;
  v_next_host uuid;
  v_settings jsonb;
  v_init_claimed_at timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_room_id is null or p_stale_cutoff is null or p_lobby_ready_cutoff is null then
    raise exception 'invalid-presence-reconciliation' using errcode = '22000';
  end if;

  -- Use the same per-room lock as seat claiming, then lock the presence rows before deciding that a
  -- player is stale. A concurrent heartbeat either wins first and is observed, or waits until this
  -- reconciliation has made one coherent room decision.
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status = 'finished' then return next v_room; return; end if;
  if v_room.settings ? 'draftInitialization' then
    begin
      v_init_claimed_at := nullif(v_room.settings#>>'{draftInitialization,claimedAt}', '')::timestamptz;
    exception when invalid_text_representation or datetime_field_overflow then
      v_init_claimed_at := null;
    end;
    -- A normal initializer owns the room without interference. If its Edge invocation disappears,
    -- the lease eventually expires and this same locked transaction removes every partial CPU/fallback
    -- write before reopening the lobby. Fifteen minutes is beyond the function's normal work window.
    if v_init_claimed_at is not null and v_init_claimed_at > p_now - interval '15 minutes' then
      return next v_room;
      return;
    end if;
    perform 1 from public.multiplayer_players where room_id = p_room_id for update;
    perform 1 from public.multiplayer_presence where room_id = p_room_id for update;
    delete from public.multiplayer_players where room_id = p_room_id and is_cpu = true;
    update public.multiplayer_players set
      draft_status = 'joined', picks_count = 0, average = null, xi = null, confirmed_at = null
    where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
    update public.multiplayer_rooms set
      status = 'lobby', started_at = null,
      settings = (coalesce(settings, '{}'::jsonb) - 'draftInitialization' - 'lobbyReadyAt'),
      updated_at = p_now
    where id = p_room_id
    returning * into v_room;
  else
    perform 1 from public.multiplayer_players where room_id = p_room_id for update;
    perform 1 from public.multiplayer_presence where room_id = p_room_id for update;
  end if;

  if v_room.status = 'lobby' then
    if p_leave_player_id is not null then
      update public.multiplayer_players set draft_status = 'left', last_seen_at = p_now
      where id = p_leave_player_id and room_id = p_room_id and is_cpu = false
        and draft_status <> 'left';
    end if;

    update public.multiplayer_players player set draft_status = 'left', last_seen_at = p_now
    where player.room_id = p_room_id and player.is_cpu = false and player.draft_status <> 'left'
      and coalesce(
        (select case when presence.updated_at >= player.last_seen_at
          then presence.last_seen_at else player.last_seen_at end
         from public.multiplayer_presence presence where presence.player_id = player.id),
        player.last_seen_at
      ) < p_stale_cutoff;
  end if;

  select count(*) into v_active_count
  from public.multiplayer_players player
  where player.room_id = p_room_id and player.is_cpu = false and player.draft_status <> 'left';

  select count(*) into v_online_count
  from public.multiplayer_players player
  left join public.multiplayer_presence presence on presence.player_id = player.id
  where player.room_id = p_room_id and player.is_cpu = false and player.draft_status <> 'left'
    and (case when presence.updated_at >= player.last_seen_at
      then presence.last_seen_at else player.last_seen_at end) >=
      case when v_room.status = 'lobby' then p_lobby_ready_cutoff else p_stale_cutoff end;

  if v_active_count = 0 or (v_room.status <> 'lobby' and v_online_count = 0) then
    update public.multiplayer_rooms set
      status = 'finished', host_player_id = null, updated_at = p_now
    where id = p_room_id
    returning * into v_room;
    return next v_room;
    return;
  end if;

  select exists (
    select 1
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.id = v_room.host_player_id and player.room_id = p_room_id
      and player.is_cpu = false and player.draft_status <> 'left'
      and (case when presence.updated_at >= player.last_seen_at
        then presence.last_seen_at else player.last_seen_at end) >= p_stale_cutoff
  ) into v_host_is_fresh;

  if v_host_is_fresh then
    v_next_host := v_room.host_player_id;
  else
    select player.id into v_next_host
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.room_id = p_room_id and player.is_cpu = false and player.draft_status <> 'left'
    order by ((case when presence.updated_at >= player.last_seen_at
      then presence.last_seen_at else player.last_seen_at end) >= p_stale_cutoff) desc,
      player.slot_number, player.joined_at
    limit 1;
  end if;

  v_settings := coalesce(v_room.settings, '{}'::jsonb);
  if v_room.status = 'lobby' then
    if v_online_count >= 2 then
      if nullif(v_settings->>'lobbyReadyAt', '') is null then
        v_settings := jsonb_set(v_settings, '{lobbyReadyAt}', to_jsonb(p_now), true);
      end if;
    else
      v_settings := v_settings - 'lobbyReadyAt';
    end if;
  end if;

  if v_next_host is distinct from v_room.host_player_id or v_settings is distinct from v_room.settings then
    update public.multiplayer_rooms set
      host_player_id = v_next_host, settings = v_settings, updated_at = p_now
    where id = p_room_id
    returning * into v_room;
  end if;
  return next v_room;
end;
$$;

revoke execute on function public.reconcile_multiplayer_room_presence(
  uuid, timestamptz, timestamptz, timestamptz, uuid
) from public, anon, authenticated;
grant execute on function public.reconcile_multiplayer_room_presence(
  uuid, timestamptz, timestamptz, timestamptz, uuid
) to service_role;

create or replace function public.complete_multiplayer_draft_initialization(
  p_room_id uuid, p_claim_token uuid, p_now timestamptz default now()
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_active_count integer;
  v_invalid_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status <> 'drafting'
     or v_room.settings#>>'{draftInitialization,token}' is distinct from p_claim_token::text then
    raise exception 'draft-initialization-lost' using errcode = '40001';
  end if;
  perform 1 from public.multiplayer_players where room_id = p_room_id for update;

  select count(*), count(*) filter (where not (
    case when jsonb_typeof(player.xi) = 'array' then jsonb_array_length(player.xi) >= 11 else false end
  ))
  into v_active_count, v_invalid_count
  from public.multiplayer_players player
  where player.room_id = p_room_id and player.draft_status <> 'left';

  if v_active_count <> v_room.capacity or v_invalid_count <> 0 then
    raise exception 'draft-initialization-incomplete' using errcode = '23514';
  end if;

  update public.multiplayer_players set
    draft_status = 'drafting', picks_count = 0, confirmed_at = null, last_seen_at = p_now
  where room_id = p_room_id and is_cpu = false and draft_status <> 'left';

  update public.multiplayer_rooms set
    settings = settings - 'draftInitialization', updated_at = p_now
  where id = p_room_id
  returning * into v_room;
  return next v_room;
end;
$$;

revoke execute on function public.complete_multiplayer_draft_initialization(uuid, uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.complete_multiplayer_draft_initialization(uuid, uuid, timestamptz)
  to service_role;

create or replace function public.rollback_multiplayer_draft_initialization(
  p_room_id uuid, p_claim_token uuid, p_original_settings jsonb, p_now timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_room public.multiplayer_rooms%rowtype;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found or v_room.status <> 'drafting'
     or v_room.settings#>>'{draftInitialization,token}' is distinct from p_claim_token::text then
    return false;
  end if;
  delete from public.multiplayer_players where room_id = p_room_id and is_cpu = true;
  update public.multiplayer_players set
    draft_status = 'joined', picks_count = 0, average = null, xi = null, confirmed_at = null
  where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
  update public.multiplayer_rooms set
    status = 'lobby', started_at = null, settings = coalesce(p_original_settings, '{}'::jsonb),
    updated_at = p_now
  where id = p_room_id;
  return true;
end;
$$;

revoke execute on function public.rollback_multiplayer_draft_initialization(uuid, uuid, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.rollback_multiplayer_draft_initialization(uuid, uuid, jsonb, timestamptz)
  to service_role;

create or replace function public.finalize_expired_multiplayer_draft(
  p_room_id uuid, p_started_at timestamptz, p_now timestamptz default now()
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_active_count integer;
  v_confirmed_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status <> 'drafting' or v_room.started_at is distinct from p_started_at
     or v_room.settings ? 'draftInitialization' then
    return next v_room;
    return;
  end if;
  perform 1 from public.multiplayer_players where room_id = p_room_id for update;

  update public.multiplayer_players player set
    draft_status = 'confirmed', picks_count = 11, confirmed_at = p_now, last_seen_at = p_now
  where player.room_id = p_room_id and player.is_cpu = false
    and player.draft_status not in ('confirmed', 'left')
    and case when jsonb_typeof(player.xi) = 'array'
      then jsonb_array_length(player.xi) >= 11 else false end;
  update public.multiplayer_players player set draft_status = 'left', last_seen_at = p_now
  where player.room_id = p_room_id and player.is_cpu = false
    and player.draft_status not in ('confirmed', 'left')
    and not (case when jsonb_typeof(player.xi) = 'array'
      then jsonb_array_length(player.xi) >= 11 else false end);

  select count(*), count(*) filter (where draft_status = 'confirmed')
  into v_active_count, v_confirmed_count
  from public.multiplayer_players
  where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
  if v_active_count > 0 and v_confirmed_count >= v_active_count then
    update public.multiplayer_rooms set status = 'ready', updated_at = p_now
    where id = p_room_id
    returning * into v_room;
  end if;
  return next v_room;
end;
$$;

revoke execute on function public.finalize_expired_multiplayer_draft(uuid, timestamptz, timestamptz)
  from public, anon, authenticated;
grant execute on function public.finalize_expired_multiplayer_draft(uuid, timestamptz, timestamptz)
  to service_role;

create or replace function public.commit_multiplayer_draft_confirmation(
  p_room_id uuid,
  p_player_id uuid,
  p_user_id uuid,
  p_started_at timestamptz,
  p_xi jsonb,
  p_average integer,
  p_now timestamptz default now()
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_player_id uuid;
  v_active_count integer;
  v_confirmed_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or p_average is null or p_average < 1 or p_average > 100
     or not (case when jsonb_typeof(p_xi) = 'array' then jsonb_array_length(p_xi) = 11 else false end) then
    raise exception 'invalid-draft-confirmation' using errcode = '22000';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status not in ('drafting', 'ready') or v_room.started_at is distinct from p_started_at
     or v_room.settings ? 'draftInitialization' or v_room.settings ? 'simulationClaim' then
    raise exception 'draft-confirmation-window-closed' using errcode = '40001';
  end if;

  update public.multiplayer_players set
    draft_status = 'confirmed', picks_count = 11, average = p_average, xi = p_xi,
    confirmed_at = p_now, last_seen_at = p_now
  where id = p_player_id and room_id = p_room_id and auth_user_id = p_user_id
    and is_cpu = false and draft_status <> 'left'
  returning id into v_player_id;
  if v_player_id is null then
    raise exception 'draft-confirmation-player-lost' using errcode = '40001';
  end if;

  if v_room.status = 'drafting' then
    select count(*), count(*) filter (where draft_status = 'confirmed')
    into v_active_count, v_confirmed_count
    from public.multiplayer_players
    where room_id = p_room_id and is_cpu = false and draft_status <> 'left';
    if v_active_count > 0 and v_confirmed_count >= v_active_count then
      update public.multiplayer_rooms set status = 'ready', updated_at = p_now
      where id = p_room_id
      returning * into v_room;
    end if;
  end if;
  return next v_room;
end;
$$;

revoke execute on function public.commit_multiplayer_draft_confirmation(
  uuid, uuid, uuid, timestamptz, jsonb, integer, timestamptz
) from public, anon, authenticated;
grant execute on function public.commit_multiplayer_draft_confirmation(
  uuid, uuid, uuid, timestamptz, jsonb, integer, timestamptz
) to service_role;

create or replace function public.merge_multiplayer_live_ready(
  p_room_id uuid, p_expected_round integer, p_ready_player_ids uuid[]
)
returns setof public.multiplayer_rooms
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room public.multiplayer_rooms%rowtype;
  v_ready jsonb;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  select * into v_room from public.multiplayer_rooms where id = p_room_id for update;
  if not found then raise exception 'room-not-found' using errcode = 'P0002'; end if;
  if v_room.status <> 'live' or v_room.current_round <> p_expected_round then
    return next v_room;
    return;
  end if;
  select coalesce(jsonb_agg(player_id order by player_id), '[]'::jsonb) into v_ready
  from (
    select candidate.player_id
    from (
      select jsonb_array_elements_text(case
        when jsonb_typeof(v_room.live_state->'readyPlayerIds') = 'array'
          then v_room.live_state->'readyPlayerIds' else '[]'::jsonb end) as player_id
      union
      select unnest(coalesce(p_ready_player_ids, '{}'::uuid[]))::text
    ) candidate
    join public.multiplayer_players player
      on player.id::text = candidate.player_id and player.room_id = p_room_id
  ) ready;
  update public.multiplayer_rooms set
    live_state = jsonb_set(coalesce(live_state, '{}'::jsonb), '{readyPlayerIds}', v_ready, true),
    updated_at = now()
  where id = p_room_id
  returning * into v_room;
  return next v_room;
end;
$$;

revoke execute on function public.merge_multiplayer_live_ready(uuid, integer, uuid[])
  from public, anon, authenticated;
grant execute on function public.merge_multiplayer_live_ready(uuid, integer, uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- Daily Challenge: direct score/trace writes are replaced by one service-role transaction. The
-- Edge Function derives user identity, canonicalizes the key, and replays the trace before calling
-- this RPC. New submissions fail closed if replay evidence is indeterminate; legacy observer rows may
-- remain verified = NULL, while confirmed mismatches (verified = false) never rank.

drop policy if exists "daily challenge scores insert own" on public.daily_challenge_scores;
drop policy if exists "daily challenge scores update own" on public.daily_challenge_scores;
drop policy if exists "daily challenge traces insert own" on public.daily_challenge_traces;
drop policy if exists "daily challenge traces update own" on public.daily_challenge_traces;

revoke insert, update on table public.daily_challenge_scores from authenticated;
revoke insert, update on table public.daily_challenge_traces from authenticated;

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

  -- The submission window is an INSERT invariant. On UPDATE the immutable challenge date has
  -- already been restored from OLD, and enforcing the current wall clock would block service-role
  -- verification or profile refreshes for legacy rows.
  if tg_op = 'INSERT' then
    if new.challenge_date > submitted_utc_date then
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

-- These identity mismatches are deterministic evidence, not an indeterminate replay verdict.
-- Delete pre-cutover forged identities so they cannot remain permanently NULL-ranked or block the
-- verifier's immutable UPDATE path. The aggregate ranking also retains a canonical predicate below.
delete from public.daily_challenge_traces traces
using public.daily_challenge_scores scores
where traces.user_id = scores.user_id and traces.challenge_key = scores.challenge_key
  and (
    scores.challenge_key <> (scores.challenge_date::text || ':' || scores.pool)
    or scores.daily_number <> (scores.challenge_date - date '2026-06-16') + 1
  );

delete from public.daily_challenge_scores scores
where scores.challenge_key <> (scores.challenge_date::text || ':' || scores.pool)
   or scores.daily_number <> (scores.challenge_date - date '2026-06-16') + 1;

create or replace function public.keep_best_daily_challenge_score()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  is_service_role boolean := coalesce(auth.role() = 'service_role', false);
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
    -- A service-role verification update is allowed to change only the verdict attached to the
    -- exact stored score. It must never copy a valid verdict from a lower/different replay onto the
    -- old keep-best statistics.
    if is_service_role and exact_stored_score and (
      new.verified is distinct from old.verified or
      new.verify_note is distinct from old.verify_note or
      new.display_name is distinct from old.display_name or
      new.is_member is distinct from old.is_member
    ) then
      old.verified = new.verified;
      old.verify_note = new.verify_note;
      old.display_name = new.display_name;
      old.is_member = new.is_member;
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

create table if not exists public.daily_challenge_submission_quota (
  user_id uuid not null references auth.users(id) on delete cascade,
  challenge_key text not null,
  submissions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, challenge_key),
  check (jsonb_typeof(submissions) = 'array' and jsonb_array_length(submissions) <= 3)
);
create index if not exists daily_challenge_submission_quota_created_idx
  on public.daily_challenge_submission_quota (created_at);

alter table public.daily_challenge_submission_quota enable row level security;
revoke all on table public.daily_challenge_submission_quota from anon, authenticated;
grant all on table public.daily_challenge_submission_quota to service_role;

create index if not exists daily_challenge_replay_user_recent_idx
  on public.daily_challenge_score_submission_log (user_id, created_at desc);

alter table public.daily_challenge_score_submission_log
  add column if not exists submission_id text,
  add column if not exists request_fingerprint text;
create index if not exists daily_challenge_replay_submission_idx
  on public.daily_challenge_score_submission_log (user_id, challenge_key, submission_id)
  where submission_id is not null;

create or replace function public.completed_daily_challenge_submission(
  p_user_id uuid, p_challenge_key text, p_submission_id text, p_request_fingerprint text
)
returns setof public.daily_challenge_scores
language sql
security definer
set search_path = public
stable
as $$
  select score.*
  from public.daily_challenge_scores score
  join public.daily_challenge_submission_quota quota
    on quota.user_id = score.user_id and quota.challenge_key = score.challenge_key
  where coalesce(auth.role() = 'service_role', false) is true
    and score.user_id = p_user_id and score.challenge_key = p_challenge_key
    and score.verified is true
    and exists (
      select 1 from jsonb_array_elements(quota.submissions) item
      where item->>'id' = lower(btrim(p_submission_id))
        and item->>'fingerprint' = lower(btrim(p_request_fingerprint))
    )
  limit 1
$$;

revoke execute on function public.completed_daily_challenge_submission(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.completed_daily_challenge_submission(uuid, text, text, text)
  to service_role;

create or replace function public.claim_daily_challenge_replay(
  p_user_id uuid, p_challenge_key text, p_submission_id text, p_request_fingerprint text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_recent_key integer;
  v_recent_global integer;
  v_submission_id text := lower(btrim(p_submission_id));
  v_known_fingerprint text;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or nullif(btrim(p_challenge_key), '') is null
     or v_submission_id is null
     or v_submission_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or p_request_fingerprint is null or p_request_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid replay claim' using errcode = '22000';
  end if;
  -- One user-wide lock makes the global hourly budget race-free across pool/date keys.
  perform pg_advisory_xact_lock(hashtext(p_user_id::text), 3802);
  select item->>'fingerprint' into v_known_fingerprint
  from public.daily_challenge_submission_quota quota,
    lateral jsonb_array_elements(quota.submissions) item
  where quota.user_id = p_user_id and quota.challenge_key = p_challenge_key
    and item->>'id' = v_submission_id
  limit 1;
  if v_known_fingerprint is null then
    select request_fingerprint into v_known_fingerprint
    from public.daily_challenge_score_submission_log
    where user_id = p_user_id and challenge_key = p_challenge_key
      and submission_id = v_submission_id
    order by created_at desc limit 1;
  end if;
  if v_known_fingerprint is not null and v_known_fingerprint <> p_request_fingerprint then
    raise exception 'daily challenge submission id reused with different replay' using errcode = '22000';
  end if;
  -- Per-user cleanup is index-bounded and keeps the pre-replay log from growing indefinitely.
  delete from public.daily_challenge_score_submission_log
  where user_id = p_user_id and created_at < now() - interval '24 hours';
  select count(*), count(*) filter (where challenge_key = p_challenge_key)
  into v_recent_global, v_recent_key
  from public.daily_challenge_score_submission_log
  where user_id = p_user_id and created_at > now() - interval '1 hour';
  if v_recent_global >= 12 or v_recent_key >= 6 then return false; end if;
  insert into public.daily_challenge_score_submission_log (
    user_id, challenge_key, submission_id, request_fingerprint, created_at
  ) values (p_user_id, p_challenge_key, v_submission_id, p_request_fingerprint, now());
  return true;
end;
$$;

revoke execute on function public.claim_daily_challenge_replay(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_daily_challenge_replay(uuid, text, text, text)
  to service_role;

create or replace function public.submit_daily_challenge_score(
  p_user_id uuid,
  p_challenge_date date,
  p_pool text,
  p_daily_number integer,
  p_league text,
  p_mode text,
  p_points integer,
  p_wins integer,
  p_draws integer,
  p_losses integer,
  p_goal_difference integer,
  p_final_position integer,
  p_won_title boolean,
  p_is_perfect boolean,
  p_trace jsonb,
  p_engine_version integer,
  p_submission_id text,
  p_request_fingerprint text,
  p_verified boolean,
  p_verify_note text default null
)
returns setof public.daily_challenge_scores
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := p_challenge_date::text || ':' || p_pool;
  v_profile public.profiles%rowtype;
  v_current public.daily_challenge_scores%rowtype;
  v_saved public.daily_challenge_scores%rowtype;
  v_quota public.daily_challenge_submission_quota%rowtype;
  v_current_exists boolean := false;
  v_name text;
  v_member boolean;
  v_submission_id text := lower(btrim(p_submission_id));
  v_replay_fingerprint text := lower(btrim(p_request_fingerprint));
  v_existing_fingerprint text;
  v_duplicate_submission boolean;
  v_exact_legacy_repair boolean;
  v_submission_limit integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_user_id is null or p_trace is null or p_engine_version is null or p_engine_version <= 0
     or p_verified is not true
     or v_submission_id is null
     or v_submission_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or v_replay_fingerprint is null or v_replay_fingerprint !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid daily challenge submission' using errcode = '22000';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_user_id::text), hashtext(v_key));

  if not exists (
    select 1 from public.daily_challenge_score_submission_log
    where user_id = p_user_id and challenge_key = v_key
      and submission_id = v_submission_id
      and request_fingerprint = v_replay_fingerprint
  ) then
    raise exception 'daily challenge replay claim required' using errcode = '42501';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;
  v_name := coalesce(nullif(btrim(v_profile.display_name), ''), 'Player');
  v_member := v_profile.paid is true and (
    v_profile.paid_until is null or v_profile.paid_until > now()
  );

  select * into v_current
  from public.daily_challenge_scores
  where challenge_key = v_key and user_id = p_user_id
  for update;
  v_current_exists := found;

  v_exact_legacy_repair := v_current_exists and v_current.verified is null
    and p_points = v_current.points
    and p_wins = v_current.wins
    and p_draws = v_current.draws
    and p_losses = v_current.losses
    and p_goal_difference = v_current.goal_difference
    and p_final_position is not distinct from v_current.final_position
    and p_won_title = v_current.won_title
    and p_is_perfect = v_current.is_perfect;

  -- One primary-key row lock per completed submission. A browser-generated UUID is created once per
  -- completed campaign and reused only for network retries, so identical gameplay traces still count
  -- as separate attempts without trusting trace.a. Free accounts get one completion and currently
  -- entitled accounts get two; one extra ID is reserved solely for an exact legacy NULL repair.
  insert into public.daily_challenge_submission_quota (user_id, challenge_key)
  values (p_user_id, v_key)
  on conflict (user_id, challenge_key) do nothing;
  select * into v_quota
  from public.daily_challenge_submission_quota
  where user_id = p_user_id and challenge_key = v_key
  for update;
  select item->>'fingerprint' into v_existing_fingerprint
  from jsonb_array_elements(v_quota.submissions) item
  where item->>'id' = v_submission_id
  limit 1;
  if v_existing_fingerprint is not null and v_existing_fingerprint <> v_replay_fingerprint then
    raise exception 'daily challenge submission id reused with different replay' using errcode = '22000';
  end if;
  v_duplicate_submission := v_existing_fingerprint is not null
    and v_existing_fingerprint = v_replay_fingerprint;
  v_submission_limit := case when v_member then 2 else 1 end;
  if not v_duplicate_submission
     and jsonb_array_length(v_quota.submissions) >= v_submission_limit
     and not v_exact_legacy_repair then
    raise exception 'daily challenge submission quota exceeded' using errcode = 'P0001';
  end if;
  if not v_duplicate_submission then
    update public.daily_challenge_submission_quota set
      submissions = submissions || jsonb_build_array(jsonb_build_object(
        'id', v_submission_id, 'fingerprint', v_replay_fingerprint
      )),
      updated_at = now()
    where user_id = p_user_id and challenge_key = v_key;
  end if;

  -- A rejected keep-best row must not block a later valid replay with lower stats. Delete the
  -- rejected score under the same advisory/row lock, then insert the newly verified result.
  if v_current_exists and v_current.verified is false then
    delete from public.daily_challenge_scores where id = v_current.id;
    v_current_exists := false;
  end if;

  if v_current_exists and public.daily_challenge_score_rank_value(
    p_points, p_goal_difference, p_wins, p_won_title, p_is_perfect,
    p_final_position, p_losses, p_draws
  ) <= public.daily_challenge_score_rank_value(
    v_current.points, v_current.goal_difference, v_current.wins,
    v_current.won_title, v_current.is_perfect, v_current.final_position,
    v_current.losses, v_current.draws
  ) then
    -- A legacy row may predate trace storage. An exact resubmission is allowed to attach its replay
    -- evidence and verification result without changing the score; a genuinely worse attempt never
    -- replaces the trace belonging to the stored best score.
    if p_points = v_current.points
       and p_wins = v_current.wins
       and p_draws = v_current.draws
       and p_losses = v_current.losses
       and p_goal_difference = v_current.goal_difference
       and p_final_position is not distinct from v_current.final_position
       and p_won_title = v_current.won_title
       and p_is_perfect = v_current.is_perfect then
      insert into public.daily_challenge_traces (
        user_id, challenge_key, engine_version, trace, created_at
      ) values (
        p_user_id, v_key, p_engine_version, p_trace, now()
      ) on conflict (user_id, challenge_key) do update set
        engine_version = excluded.engine_version,
        trace = excluded.trace,
        created_at = excluded.created_at;
      update public.daily_challenge_scores set
        display_name = v_name, is_member = v_member,
        verified = p_verified, verify_note = left(p_verify_note, 160), updated_at = now()
      where id = v_current.id returning * into v_current;
    end if;
    return next v_current;
    return;
  end if;

  insert into public.daily_challenge_traces (
    user_id, challenge_key, engine_version, trace, created_at
  ) values (
    p_user_id, v_key, p_engine_version, p_trace, now()
  )
  on conflict (user_id, challenge_key) do update set
    engine_version = excluded.engine_version,
    trace = excluded.trace,
    created_at = excluded.created_at;

  insert into public.daily_challenge_scores (
    challenge_date, challenge_key, pool, daily_number, league, mode, user_id,
    display_name, points, wins, draws, losses, goal_difference, final_position,
    won_title, is_perfect, is_member, verified, verify_note
  ) values (
    p_challenge_date, v_key, p_pool, p_daily_number, p_league, p_mode, p_user_id,
    v_name, p_points, p_wins, p_draws, p_losses, p_goal_difference, p_final_position,
    p_won_title, p_is_perfect, v_member, p_verified, left(p_verify_note, 160)
  )
  on conflict (challenge_key, user_id) do update set
    display_name = excluded.display_name,
    points = excluded.points,
    wins = excluded.wins,
    draws = excluded.draws,
    losses = excluded.losses,
    goal_difference = excluded.goal_difference,
    final_position = excluded.final_position,
    won_title = excluded.won_title,
    is_perfect = excluded.is_perfect,
    is_member = excluded.is_member,
    verified = excluded.verified,
    verify_note = excluded.verify_note,
    updated_at = now()
  returning * into v_saved;

  return next v_saved;
end;
$$;

revoke execute on function public.submit_daily_challenge_score(
  uuid, date, text, integer, text, text, integer, integer, integer, integer,
  integer, integer, boolean, boolean, jsonb, integer, text, text, boolean, text
) from public, anon, authenticated;
grant execute on function public.submit_daily_challenge_score(
  uuid, date, text, integer, text, text, integer, integer, integer, integer,
  integer, integer, boolean, boolean, jsonb, integer, text, text, boolean, text
) to service_role;

create or replace function public.prune_daily_challenge_security_state(p_limit integer default 1000)
returns table (submission_logs_deleted integer, quota_rows_deleted integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 1000), 5000));
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  with doomed as (
    select id from public.daily_challenge_score_submission_log
    where created_at < now() - interval '7 days'
    order by created_at limit v_limit for update skip locked
  )
  delete from public.daily_challenge_score_submission_log log
  using doomed where log.id = doomed.id;
  get diagnostics submission_logs_deleted = row_count;

  with doomed as (
    select user_id, challenge_key from public.daily_challenge_submission_quota
    where created_at < now() - interval '14 days'
    order by created_at limit v_limit for update skip locked
  )
  delete from public.daily_challenge_submission_quota quota
  using doomed
  where quota.user_id = doomed.user_id and quota.challenge_key = doomed.challenge_key;
  get diagnostics quota_rows_deleted = row_count;
  return next;
end;
$$;

revoke execute on function public.prune_daily_challenge_security_state(integer)
  from public, anon, authenticated;
grant execute on function public.prune_daily_challenge_security_state(integer) to service_role;

create or replace function public.daily_challenge_overall_ranking(
  period text default 'all', limit_n integer default 20, caller uuid default null
)
returns table (
  rank bigint, user_id uuid, display_name text, is_member boolean,
  total_points bigint, goal_difference bigint, wins bigint,
  challenges_played bigint, titles bigint
)
language sql
security definer
set search_path = public
as $$
  with params as (
    select
      case when coalesce($1, 'all') in ('all', 'month', 'week', 'day') then coalesce($1, 'all') else 'all' end as period_name,
      greatest(1, least(coalesce($2, 20), 100))::bigint as limit_value,
      $3::uuid as caller_id,
      (now() at time zone 'America/Sao_Paulo')::date as today_sp,
      date_trunc('week', now() at time zone 'America/Sao_Paulo')::date as week_start_sp,
      date_trunc('month', now() at time zone 'America/Sao_Paulo')::date as month_start_sp
  ),
  scoped as (
    select scores.*
    from public.daily_challenge_scores scores cross join params
    where scores.verified is distinct from false
      and scores.challenge_key = (scores.challenge_date::text || ':' || scores.pool)
      and scores.daily_number = (scores.challenge_date - date '2026-06-16') + 1
      and (
      params.period_name = 'all'
      or (params.period_name = 'day' and scores.challenge_date = params.today_sp)
      or (params.period_name = 'week' and scores.challenge_date >= params.week_start_sp and scores.challenge_date < params.week_start_sp + 7)
      or (params.period_name = 'month' and scores.challenge_date >= params.month_start_sp and scores.challenge_date < (params.month_start_sp + interval '1 month')::date)
    )
  ),
  totals as (
    select scoped.user_id, sum(scoped.points)::bigint as total_points,
      sum(scoped.goal_difference)::bigint as goal_difference,
      sum(scoped.wins)::bigint as wins, count(*)::bigint as challenges_played,
      count(*) filter (where scoped.won_title)::bigint as titles,
      bool_or(scoped.is_member)::boolean as is_member
    from scoped group by scoped.user_id
  ),
  latest_profile as (
    select distinct on (scoped.user_id) scoped.user_id, scoped.display_name
    from scoped
    order by scoped.user_id, scoped.challenge_date desc,
      coalesce(scoped.updated_at, scoped.created_at) desc,
      scoped.created_at desc, scoped.challenge_key desc
  ),
  ranked as (
    select row_number() over (
      order by totals.total_points desc, totals.goal_difference desc,
        totals.wins desc, totals.titles desc, totals.challenges_played asc,
        latest_profile.display_name asc, totals.user_id asc
    ) as rank,
    totals.user_id, latest_profile.display_name, totals.is_member,
    totals.total_points, totals.goal_difference, totals.wins,
    totals.challenges_played, totals.titles
    from totals join latest_profile on latest_profile.user_id = totals.user_id
  ),
  top_rows as (
    select ranked.* from ranked cross join params where ranked.rank <= params.limit_value
  ),
  caller_row as (
    select ranked.* from ranked cross join params
    where params.caller_id is not null and ranked.user_id = params.caller_id
      and ranked.rank > params.limit_value
  )
  select * from top_rows union all select * from caller_row order by rank;
$$;

-- ---------------------------------------------------------------------------
-- Billing: provider event claim, entitlement extension, and audit insertion happen under one row
-- lock and one database transaction. A transient failure rolls the claim back, and concurrent grants
-- serialize instead of losing an extension.

create or replace function public.grant_billing_entitlement(
  p_provider text,
  p_grant_key text,
  p_event_id text,
  p_event_type text,
  p_user_id uuid,
  p_access_seconds integer,
  p_renews_at timestamptz default null,
  p_profile_patch jsonb default '{}'::jsonb
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_paid_until timestamptz;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_provider not in ('asaas', 'abacatepay') or nullif(btrim(p_grant_key), '') is null
     or p_user_id is null or p_access_seconds <= 0 then
    raise exception 'invalid billing grant' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id
  ) values (
    p_provider, p_grant_key, p_event_id, p_event_type, p_user_id
  ) on conflict (provider, grant_key) do nothing;
  if not found then return false; end if;

  v_paid_until := greatest(now(), coalesce(v_profile.paid_until, now()))
    + make_interval(secs => p_access_seconds);

  update public.profiles set
    paid = true,
    paid_until = v_paid_until,
    renews_at = coalesce(p_renews_at, renews_at),
    asaas_customer_id = coalesce(nullif(p_profile_patch->>'asaas_customer_id', ''), asaas_customer_id),
    asaas_subscription_id = coalesce(nullif(p_profile_patch->>'asaas_subscription_id', ''), asaas_subscription_id),
    asaas_checkout_id = coalesce(nullif(p_profile_patch->>'asaas_checkout_id', ''), asaas_checkout_id),
    abacatepay_customer_id = coalesce(nullif(p_profile_patch->>'abacatepay_customer_id', ''), abacatepay_customer_id),
    abacatepay_subscription_id = coalesce(nullif(p_profile_patch->>'abacatepay_subscription_id', ''), abacatepay_subscription_id),
    abacatepay_checkout_id = coalesce(nullif(p_profile_patch->>'abacatepay_checkout_id', ''), abacatepay_checkout_id),
    asaas_canceled = case when p_profile_patch ? 'asaas_canceled' then (p_profile_patch->>'asaas_canceled')::boolean else asaas_canceled end,
    abacatepay_canceled = case when p_profile_patch ? 'abacatepay_canceled' then (p_profile_patch->>'abacatepay_canceled')::boolean else abacatepay_canceled end
  where id = p_user_id;
  return true;
end;
$$;

revoke execute on function public.grant_billing_entitlement(text, text, text, text, uuid, integer, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.grant_billing_entitlement(text, text, text, text, uuid, integer, timestamptz, jsonb)
  to service_role;

alter table public.profiles add column if not exists stripe_event_created_at bigint;

create or replace function public.apply_stripe_entitlement(
  p_user_id uuid,
  p_event_created bigint,
  p_paid boolean,
  p_renews_at timestamptz,
  p_customer_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_last bigint;
  v_current_paid boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_event_created is null or p_event_created <= 0 or p_paid is null then
    raise exception 'invalid stripe entitlement event' using errcode = '22000';
  end if;
  select stripe_event_created_at, paid into v_last, v_current_paid from public.profiles
  where id = p_user_id for update;
  if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;
  if v_last is not null and p_event_created < v_last then return false; end if;
  -- Stripe timestamps have one-second resolution. In a tie, a revocation may override a grant, but
  -- a grant never overrides a revocation; this is deliberately fail-closed.
  if v_last is not null and p_event_created = v_last and (v_current_paid is false or p_paid is true) then
    return false;
  end if;
  update public.profiles set
    paid = p_paid,
    renews_at = p_renews_at,
    stripe_customer_id = coalesce(nullif(p_customer_id, ''), stripe_customer_id),
    stripe_event_created_at = p_event_created
  where id = p_user_id;
  return true;
end;
$$;

revoke execute on function public.apply_stripe_entitlement(uuid, bigint, boolean, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.apply_stripe_entitlement(uuid, bigint, boolean, timestamptz, text)
  to service_role;

-- ---------------------------------------------------------------------------
-- Durable provider side-effect queues. External APIs are never part of the database transaction;
-- workers claim rows, perform the call with a stable idempotency key, then mark success/failure.

create table if not exists public.discord_role_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  discord_id text not null,
  action text not null check (action in ('add', 'remove')),
  status text not null default 'pending' check (status in ('pending', 'processing', 'sent', 'failed')),
  generation bigint not null default 1,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (discord_id)
);

create index if not exists discord_role_outbox_pending_idx
  on public.discord_role_outbox (status, next_attempt_at, created_at);
alter table public.discord_role_outbox enable row level security;
revoke all on table public.discord_role_outbox from anon, authenticated;
grant all on table public.discord_role_outbox to service_role;

create table if not exists public.discord_role_worker_leases (
  lease_name text primary key,
  holder uuid not null,
  leased_until timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.discord_role_worker_leases enable row level security;
revoke all on table public.discord_role_worker_leases from anon, authenticated;
grant all on table public.discord_role_worker_leases to service_role;

create or replace function public.claim_discord_role_worker_lease(
  p_holder uuid, p_lease_seconds integer default 60
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_holder uuid;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_holder is null then raise exception 'invalid-worker-holder' using errcode = '22000'; end if;
  insert into public.discord_role_worker_leases (lease_name, holder, leased_until, updated_at)
  values (
    'discord-role-worker', p_holder,
    now() + make_interval(secs => greatest(5, least(coalesce(p_lease_seconds, 60), 120))), now()
  )
  on conflict (lease_name) do update set
    holder = excluded.holder, leased_until = excluded.leased_until, updated_at = now()
  where public.discord_role_worker_leases.leased_until <= now()
  returning holder into v_holder;
  return v_holder = p_holder;
end;
$$;

revoke execute on function public.claim_discord_role_worker_lease(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.claim_discord_role_worker_lease(uuid, integer) to service_role;

alter table public.profiles
  add column if not exists discord_role_next_check_at timestamptz not null default now();
create index if not exists profiles_discord_role_due_idx
  on public.profiles (discord_role_next_check_at, id)
  where discord_id is not null;

create or replace function public.schedule_discord_role_check()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.discord_role_next_check_at = now();
  elsif new.discord_id is distinct from old.discord_id
     or new.paid is distinct from old.paid
     or new.paid_until is distinct from old.paid_until
     or new.renews_at is distinct from old.renews_at then
    new.discord_role_next_check_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists schedule_discord_role_check on public.profiles;
create trigger schedule_discord_role_check
  before insert or update of discord_id, paid, paid_until, renews_at on public.profiles
  for each row execute function public.schedule_discord_role_check();

revoke execute on function public.schedule_discord_role_check() from public, anon, authenticated;

create or replace function public.enqueue_due_discord_role_checks(p_limit integer default 50)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare v_count integer;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  with due as materialized (
    select profile.id, profile.discord_id,
      profile.paid is true and (profile.paid_until is null or profile.paid_until > now()) as is_member,
      profile.paid_until
    from public.profiles profile
    where profile.discord_id is not null
      and profile.discord_role_next_check_at <= now()
    order by profile.discord_role_next_check_at, profile.id
    limit greatest(1, least(coalesce(p_limit, 50), 500))
    for update skip locked
  ), queued as (
    insert into public.discord_role_outbox (
      user_id, discord_id, action, status, next_attempt_at, last_error, updated_at
    )
    select id, discord_id, case when is_member then 'add' else 'remove' end,
      'pending', now(), null, now()
    from due
    on conflict (discord_id) do update set
      user_id = excluded.user_id, action = excluded.action, status = 'pending',
      generation = public.discord_role_outbox.generation + 1, attempts = 0,
      next_attempt_at = now(), last_error = null, updated_at = now()
    returning discord_id
  ), checked as (
    update public.profiles profile set
      discord_role_next_check_at = case
        when due.is_member and due.paid_until is not null
          then least(due.paid_until, now() + interval '7 days')
        else now() + interval '7 days'
      end
    from due
    where profile.id = due.id
    returning profile.id
  )
  select count(*) into v_count from checked;
  return v_count;
end;
$$;

revoke execute on function public.enqueue_due_discord_role_checks(integer)
  from public, anon, authenticated;
grant execute on function public.enqueue_due_discord_role_checks(integer) to service_role;

create or replace function public.relink_discord_account(p_user_id uuid, p_discord_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_new_id text := nullif(btrim(p_discord_id), '');
  v_member boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if v_new_id is null then raise exception 'invalid-discord-id' using errcode = '22000'; end if;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then raise exception 'profile-not-found' using errcode = 'P0002'; end if;

  if v_profile.discord_id is not null and v_profile.discord_id <> v_new_id then
    insert into public.discord_role_outbox (user_id, discord_id, action, status, next_attempt_at, updated_at)
    values (p_user_id, v_profile.discord_id, 'remove', 'pending', now(), now())
    on conflict (discord_id) do update set
      user_id = excluded.user_id, action = excluded.action, status = 'pending',
      generation = public.discord_role_outbox.generation + 1, attempts = 0,
      next_attempt_at = now(), last_error = null, updated_at = now();
  end if;

  update public.profiles set discord_id = v_new_id where id = p_user_id;
  v_member := v_profile.paid is true and (
    v_profile.paid_until is null or v_profile.paid_until > now()
  );
  insert into public.discord_role_outbox (user_id, discord_id, action, status, next_attempt_at, updated_at)
  values (p_user_id, v_new_id, case when v_member then 'add' else 'remove' end, 'pending', now(), now())
  on conflict (discord_id) do update set
    user_id = excluded.user_id, action = excluded.action, status = 'pending',
    generation = public.discord_role_outbox.generation + 1, attempts = 0,
    next_attempt_at = now(), last_error = null, updated_at = now();
end;
$$;

create or replace function public.prepare_account_deletion_internal(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
  v_email text;
  v_checkout_ids text[];
  v_customer_ids text[];
  v_subscription_ids text[];
  v_payment_ids text[];
  v_grant_keys text[];
  v_player_ids uuid[];
  v_room_ids uuid[];
begin
  select * into v_profile from public.profiles where id = p_user_id for update;
  select email into v_email from auth.users where id = p_user_id;
  if v_profile.discord_id is not null then
    insert into public.discord_role_outbox (user_id, discord_id, action, status, next_attempt_at, updated_at)
    values (p_user_id, v_profile.discord_id, 'remove', 'pending', now(), now())
    on conflict (discord_id) do update set
      user_id = excluded.user_id, action = excluded.action, status = 'pending',
      generation = public.discord_role_outbox.generation + 1, attempts = 0,
      next_attempt_at = now(), last_error = null, updated_at = now();
  end if;

  v_checkout_ids := array_remove(array[
    v_profile.asaas_checkout_id, v_profile.abacatepay_checkout_id
  ]::text[], null);
  v_customer_ids := array_remove(array[
    v_profile.asaas_customer_id, v_profile.abacatepay_customer_id,
    v_profile.stripe_customer_id
  ]::text[], null);
  v_subscription_ids := array_remove(array[
    v_profile.asaas_subscription_id, v_profile.abacatepay_subscription_id,
    v_profile.apple_original_transaction_id, v_profile.google_purchase_token
  ]::text[], null);
  v_payment_ids := array_remove(array[
    v_profile.apple_transaction_id, v_profile.google_order_id
  ]::text[], null);
  select coalesce(array_agg(item), '{}'::text[]) into v_grant_keys
  from (
    select 'checkout:' || value as item from unnest(v_checkout_ids) value
    union all select 'payment:' || value from unnest(v_payment_ids) value
    union all select 'subscription:' || value from unnest(v_subscription_ids) value
  ) keys;

  delete from public.billing_attempts attempt
  where attempt.user_id = p_user_id
     or (v_email is not null and attempt.email = v_email)
     or attempt.checkout_id = any(v_checkout_ids)
     or attempt.customer_id = any(v_customer_ids)
     or attempt.subscription_id = any(v_subscription_ids)
     or attempt.payment_id = any(v_payment_ids);
  delete from public.billing_webhook_events event
  where event.user_id = p_user_id or event.grant_key = any(v_grant_keys);
  delete from public.asaas_checkout_sessions where user_id = p_user_id;

  select coalesce(array_agg(id), '{}'::uuid[]), coalesce(array_agg(distinct room_id), '{}'::uuid[])
  into v_player_ids, v_room_ids
  from public.multiplayer_players where auth_user_id = p_user_id;

  if cardinality(v_room_ids) > 0 then
    -- Ending affected ephemeral rooms is preferable to retaining a deleted user's roster or leaving
    -- a structurally invalid tournament after its participant disappears.
    update public.multiplayer_rooms set
      status = 'finished', host_player_id = null, live_state = null,
      settings = '{}'::jsonb, updated_at = now()
    where id = any(v_room_ids);
    delete from public.multiplayer_chat_messages where player_id = any(v_player_ids);
    delete from public.multiplayer_presence where player_id = any(v_player_ids);
    update public.multiplayer_players set
      auth_user_id = null,
      display_name = 'Deleted player',
      guest_token_hash = 'deleted:' || id::text,
      draft_status = 'left',
      picks_count = 0,
      average = null,
      xi = null,
      confirmed_at = null,
      is_member = false,
      is_admin = false,
      last_seen_at = now()
    where id = any(v_player_ids);
  end if;
end;
$$;

create or replace function public.prepare_account_deletion(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform public.prepare_account_deletion_internal(p_user_id);
end;
$$;

create or replace function public.prepare_account_deletion_before_auth_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.prepare_account_deletion_internal(old.id);
  return old;
end;
$$;

drop trigger if exists prepare_account_deletion_before_auth_delete on auth.users;
create trigger prepare_account_deletion_before_auth_delete
  before delete on auth.users
  for each row execute function public.prepare_account_deletion_before_auth_delete();

revoke execute on function public.relink_discord_account(uuid, text) from public, anon, authenticated;
grant execute on function public.relink_discord_account(uuid, text) to service_role;
revoke execute on function public.prepare_account_deletion_internal(uuid) from public, anon, authenticated;
revoke execute on function public.prepare_account_deletion(uuid) from public, anon, authenticated;
grant execute on function public.prepare_account_deletion(uuid) to service_role;
revoke execute on function public.prepare_account_deletion_before_auth_delete() from public, anon, authenticated;

alter table public.email_sends
  add column if not exists status text not null default 'sent',
  add column if not exists claimed_at timestamptz,
  add column if not exists provider_message_id text,
  add column if not exists attempts integer not null default 0,
  add column if not exists last_error text;

do $$
begin
  alter table public.email_sends add constraint email_sends_status_check
    check (status in ('pending', 'sent', 'failed'));
exception when duplicate_object then null;
end $$;

create or replace function public.claim_email_send(
  p_user_id uuid, p_campaign text, p_variant text default null
)
returns setof public.email_sends
language plpgsql
security definer
set search_path = public
as $$
declare v_row public.email_sends%rowtype;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_user_id::text), 3801);
  if exists (
    select 1 from public.email_sends send
    where send.user_id = p_user_id
      and send.campaign <> p_campaign
      and (
        (send.status = 'sent' and send.sent_at >= now() - interval '7 days')
        or (send.status = 'pending' and send.claimed_at >= now() - interval '15 minutes')
      )
  ) then
    return;
  end if;
  insert into public.email_sends (
    user_id, campaign, variant, status, claimed_at, sent_at, attempts
  ) values (
    p_user_id, p_campaign, p_variant, 'pending', now(), now(), 1
  )
  on conflict (user_id, campaign) do update set
    status = 'pending', claimed_at = now(), variant = excluded.variant,
    attempts = public.email_sends.attempts + 1, last_error = null
  where public.email_sends.status = 'failed'
     or (public.email_sends.status = 'pending' and public.email_sends.claimed_at < now() - interval '15 minutes')
  returning * into v_row;
  if found then return next v_row; end if;
end;
$$;

create or replace function public.complete_email_send(
  p_id uuid, p_sent boolean, p_provider_message_id text default null, p_error text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  update public.email_sends set
    status = case when p_sent then 'sent' else 'failed' end,
    sent_at = case when p_sent then now() else sent_at end,
    provider_message_id = case when p_sent then p_provider_message_id else provider_message_id end,
    last_error = case when p_sent then null else left(p_error, 500) end
  where id = p_id and status = 'pending';
end;
$$;

revoke execute on function public.claim_email_send(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_email_send(uuid, text, text) to service_role;
revoke execute on function public.complete_email_send(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.complete_email_send(uuid, boolean, text, text) to service_role;
