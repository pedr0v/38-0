-- Engine v8: the squad pools change (new Libertadores, Premier League and World Cup squads, titles and
-- names). The functions ship a day ahead and keep playing v7 until v8 starts by itself at the start
-- of season 7 (engine_version_starts_at below); a room keeps the version it was created on to the
-- end, so v7 rooms go on after the switch. As in 0109, the SQL guards accept the outgoing and the
-- incoming version: applying this migration first prunes no v7 room, and the v8 rooms are listed and
-- kept. Versions 5 and 6 leave the lists: their rooms ended long ago (a room lives 6 hours at most).
--
-- The four functions are the latest definitions with only the version list changed
-- ((5, 6, 7) -> (7, 8)); supabase/tests/engine-version-guards.sql checks the lists in the database.

-- When engine v8 starts: the start of season 7 in the season calendar (multiplayer_season_window_at,
-- 2026-11-30 03:00 UTC, 0h of Monday in Brasília). The edge functions read it
-- (supabase/functions/_shared/engineSchedule.ts) and tell the clients; their fallback is the same
-- moment, ENGINE_VERSION_STARTS_AT in src/engine/engineVersion.ts. Walking the windows from season 5
-- keeps it right if the calendar of season 6 moves. Null for any other version.
create or replace function public.engine_version_starts_at(p_engine_version integer)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  with recursive seasons(season_start, season_end, season_number, step) as (
    select w.season_start, w.season_end, w.season_number, 0
    from public.multiplayer_season_window_at('2026-10-19T03:00:00Z'::timestamptz) as w
    union all
    select w.season_start, w.season_end, w.season_number, seasons.step + 1
    from seasons
    cross join lateral public.multiplayer_season_window_at(seasons.season_end) as w
    where seasons.season_number < 7 and seasons.step < 10
  )
  select seasons.season_start
  from seasons
  where p_engine_version = 8 and seasons.season_number = 7
  limit 1;
$$;
revoke all on function public.engine_version_starts_at(integer)
  from public, anon, authenticated;
grant execute on function public.engine_version_starts_at(integer)
  to service_role;

-- Previous definition: 0139.
create or replace function public.multiplayer_presence_beat_unbudgeted(
  p_room_id uuid,
  p_player_id uuid,
  p_token_hash text,
  p_idle boolean,
  p_idle_for_ms integer,
  p_now timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_joined record;
  v_readiness record;
  v_room public.multiplayer_rooms%rowtype;
  v_ready_room public.multiplayer_rooms%rowtype;
  v_player public.multiplayer_players%rowtype;
  v_idle_for_ms integer;
  v_last_seen_at timestamptz;
  v_after_online integer := 0;
  v_min_humans integer;
  v_lobby_ready_changed boolean := false;
  v_settle_due boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_room_id is null or p_player_id is null or nullif(p_token_hash, '') is null
     or p_now is null then
    raise exception 'invalid-session' using errcode = '22023';
  end if;

  select room as room_row, player as player_row
  into v_joined
  from public.multiplayer_rooms room
  join public.multiplayer_players player on player.room_id = room.id
  where room.id = p_room_id
    and player.id = p_player_id
    and player.guest_token_hash = p_token_hash
    and player.is_cpu = false;
  if not found then
    raise exception 'player-not-found' using errcode = 'P0002';
  end if;
  v_room := v_joined.room_row;
  v_player := v_joined.player_row;
  if v_room.engine_version not in (7, 8) then
    raise exception 'room-engine-version-mismatch' using errcode = '40001';
  end if;
  if v_player.draft_status = 'left' then
    if v_player.slot_number > v_room.capacity then
      raise exception 'draft-abandoned' using errcode = '40001';
    end if;
    raise exception 'player-left' using errcode = '40001';
  end if;

  -- Reference elapsed milliseconds follow the TypeScript helper.
  -- Active inputs 0, 1, 90000, and 600000 use 0.
  -- Idle inputs -1, 0, 89999, 90000, 120000, and 599999 use 91000.
  -- Idle inputs 600000 and 900000 use 181000.
  v_idle_for_ms := greatest(0, least(coalesce(p_idle_for_ms, 0), 600000));
  v_last_seen_at := case
    when coalesce(p_idle, false) is not true then p_now
    when v_idle_for_ms >= 600000 then p_now - interval '181 seconds'
    else p_now - interval '91 seconds'
  end;
  v_settle_due := coalesce(p_idle, false) and v_idle_for_ms >= 600000;
  v_min_humans := public.multiplayer_room_min_humans(v_room.settings);

  insert into public.multiplayer_presence (
    player_id,
    room_id,
    last_seen_at,
    idle,
    updated_at
  ) values (
    p_player_id,
    p_room_id,
    v_last_seen_at,
    coalesce(p_idle, false),
    p_now
  )
  on conflict (player_id) do update
  set room_id = excluded.room_id,
      last_seen_at = excluded.last_seen_at,
      idle = excluded.idle,
      updated_at = excluded.updated_at;

  if v_room.status = 'lobby' then
    select count(*) into v_after_online
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.room_id = p_room_id
      and player.is_cpu = false
      and player.draft_status <> 'left'
      and case
        when presence.updated_at >= player.last_seen_at then presence.last_seen_at
        else player.last_seen_at
      end >= p_now - interval '90 seconds';

    if (
         nullif(coalesce(v_room.settings, '{}'::jsonb)->>'lobbyReadyAt', '')
           is not null
       ) is distinct from (v_after_online >= v_min_humans) then
      perform pg_advisory_xact_lock(hashtext(p_room_id::text), 3800);
      select ready.room as room_row, ready.changed as changed
      into v_readiness
      from public.set_multiplayer_lobby_readiness(
        p_room_id,
        p_now,
        v_min_humans
      ) ready;
      v_ready_room := v_readiness.room_row;
      v_lobby_ready_changed := v_readiness.changed;
      v_room := v_ready_room;
    end if;
  end if;

  return jsonb_build_object(
    'status', v_room.status,
    'lobby_ready_changed', v_lobby_ready_changed,
    'settle_due', v_settle_due
  );
end;
$$;

revoke all on function public.multiplayer_presence_beat_unbudgeted(
  uuid, uuid, text, boolean, integer, timestamptz
) from public, anon, authenticated, service_role;

-- Previous definition: 0141. The one-argument wrapper of 0141 calls this one and stays as it is.
create or replace function public.list_public_multiplayer_rooms(p_now timestamptz, p_include_private boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with lobby_candidates as (
    select room.*, 'lobby'::text as list_kind
    from public.multiplayer_rooms room
    where (room.visibility = 'public' or p_include_private is true)
      and room.engine_version in (7, 8)
      and room.status = 'lobby'
    order by room.created_at desc
    limit 20
  ),
  active_candidates as (
    select room.*, 'active'::text as list_kind
    from public.multiplayer_rooms room
    where (room.visibility = 'public' or p_include_private is true)
      and room.engine_version in (7, 8)
      and room.status in ('drafting', 'ready', 'live')
    order by room.updated_at desc
    limit 20
  ),
  candidates as (
    select * from lobby_candidates
    union all
    select * from active_candidates
  ),
  counted as (
    select candidate.*,
      coalesce(humans.human_count, 0)::integer as human_count,
      coalesce(humans.online_humans, 0)::integer as online_humans,
      host.display_name as host_name,
      coalesce(host.is_member, false) as host_is_member,
      coalesce(host.is_admin, false) as host_is_admin,
      public.multiplayer_room_daily_challenge(candidate.settings) as daily_challenge
    from candidates candidate
    left join lateral (
      select
        count(*)::integer as human_count,
        count(*) filter (
          where case
            when presence.updated_at >= player.last_seen_at then presence.last_seen_at
            else player.last_seen_at
          end >= p_now - case
            when candidate.status = 'lobby' then interval '90 seconds'
            else interval '3 minutes'
          end
        )::integer as online_humans
      from public.multiplayer_players player
      left join public.multiplayer_presence presence on presence.player_id = player.id
      where player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
    ) humans on true
    left join lateral (
      select player.display_name, player.is_member, player.is_admin
      from public.multiplayer_players player
      where player.id = candidate.host_player_id
        and player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
      limit 1
    ) host on true
  ),
  shaped as (
    select counted.list_kind,
      counted.online_humans,
      counted.updated_at,
      jsonb_build_object(
        'room', jsonb_build_object(
          'id', counted.id,
          'code', counted.code,
          'visibility', counted.visibility,
          'competition', counted.competition,
          'capacity', counted.capacity,
          'status', counted.status,
          'settings', jsonb_build_object(
            'lobbyReadyAt', nullif(btrim(counted.settings->>'lobbyReadyAt'), ''),
            'stars', coalesce(counted.settings->'stars' = 'true'::jsonb, false),
            'encyclopedia', coalesce(
              counted.settings->'encyclopedia' = 'true'::jsonb,
              false
            ),
            'dailyChallenge', counted.daily_challenge
          ),
          'updated_at', counted.updated_at
        ),
        'humanCount', counted.human_count,
        'onlineHumans', counted.online_humans,
        'memberRoom', coalesce(
          counted.settings->'memberRoom' = 'true'::jsonb,
          false
        ) or counted.host_is_member,
        'hostName', counted.host_name,
        'hostIsMember', counted.host_is_member,
        'hostIsAdmin', counted.host_is_admin
      ) as summary
    from counted
    where (counted.list_kind = 'lobby' and counted.online_humans > 0)
      or (
        counted.list_kind = 'active'
        and (
          counted.online_humans > 0
          or counted.settings ? 'draftInitialization'
        )
      )
  )
  select jsonb_build_object(
    'rooms', coalesce(
      jsonb_agg(shaped.summary order by shaped.online_humans desc, shaped.updated_at desc)
        filter (where shaped.list_kind = 'lobby'),
      '[]'::jsonb
    ),
    'activeRooms', coalesce(
      jsonb_agg(shaped.summary order by shaped.online_humans desc, shaped.updated_at desc)
        filter (where shaped.list_kind = 'active'),
      '[]'::jsonb
    )
  )
  from shaped;
$$;

revoke all on function public.list_public_multiplayer_rooms(timestamptz, boolean)
  from public, anon, authenticated;
grant execute on function public.list_public_multiplayer_rooms(timestamptz, boolean)
  to service_role;

-- Previous definition: 0139.
create or replace function public.reconcile_stale_public_multiplayer_rooms(
  p_now timestamptz
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room record;
  v_reconciled integer := 0;
begin
  if p_now is null then
    raise exception 'invalid-reconcile-time' using errcode = '22023';
  end if;

  -- Cron has no request JWT. This local claim lets the service-only RPC validate this call.
  perform set_config('request.jwt.claim.role', 'service_role', true);
  for v_room in
    with lobby_candidates as (
      select room.*
      from public.multiplayer_rooms room
      where room.visibility = 'public'
        and room.engine_version in (7, 8)
        and room.status = 'lobby'
      order by room.created_at desc
      limit 20
    ), active_candidates as (
      select room.*
      from public.multiplayer_rooms room
      where room.visibility = 'public'
        and room.engine_version in (7, 8)
        and room.status in ('drafting', 'ready', 'live')
      order by room.updated_at desc
      limit 20
    ), candidates as (
      select * from lobby_candidates
      union all
      select * from active_candidates
    )
    select candidate.id,
      public.multiplayer_room_min_humans(candidate.settings) as min_humans
    from candidates candidate
    left join lateral (
      select count(*) filter (
        where case
          when presence.updated_at >= player.last_seen_at then presence.last_seen_at
          else player.last_seen_at
        end >= p_now - case
          when candidate.status = 'lobby' then interval '90 seconds'
          else interval '3 minutes'
        end
      )::integer as online_humans
      from public.multiplayer_players player
      left join public.multiplayer_presence presence on presence.player_id = player.id
      where player.room_id = candidate.id
        and player.is_cpu = false
        and player.draft_status <> 'left'
    ) humans on true
    where (
        (candidate.status = 'lobby' and coalesce(humans.online_humans, 0) = 0)
        or (
          candidate.status in ('drafting', 'ready', 'live')
          and not (candidate.settings ? 'draftInitialization')
        )
      )
    order by candidate.updated_at
  loop
    perform public.reconcile_multiplayer_room_presence(
      v_room.id,
      p_now - interval '3 minutes',
      p_now - interval '90 seconds',
      p_now,
      null,
      v_room.min_humans
    );
    v_reconciled := v_reconciled + 1;
  end loop;
  return v_reconciled;
end;
$$;

revoke all on function public.reconcile_stale_public_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.reconcile_stale_public_multiplayer_rooms(timestamptz)
  to service_role;

-- Previous definition: 0166.
create or replace function public.prune_multiplayer_rooms(p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_incompatible integer := 0;
  v_abandoned integer := 0;
  v_deleted integer := 0;
begin
  if p_now is null then
    raise exception 'invalid-prune-time' using errcode = '22023';
  end if;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.engine_version not in (7, 8)
      and room.status in ('lobby', 'drafting', 'ready', 'live')
    order by room.updated_at
    limit 100
    for update skip locked
  )
  update public.multiplayer_rooms room
  set status = 'finished',
      host_player_id = null,
      live_state = null,
      settings = '{}'::jsonb,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_incompatible = row_count;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status in ('lobby', 'drafting', 'ready', 'live')
      and room.updated_at < p_now - interval '6 hours'
    order by room.updated_at
    limit 100
    for update skip locked
  )
  update public.multiplayer_rooms room
  set status = 'finished',
      host_player_id = null,
      live_state = null,
      settings = '{}'::jsonb,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_abandoned = row_count;

  with targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status = 'finished'
      and room.updated_at < p_now - interval '5 minutes'
      and (
        room.live_state->>'tournamentComplete' is distinct from 'true'
        or room.updated_at < p_now - interval '24 hours'
        or exists (select 1 from public.multiplayer_room_settlements settlement where settlement.room_id = room.id)
        or (
          room.updated_at < p_now - interval '30 minutes'
          and exists (select 1 from public.multiplayer_results result where result.room_id = room.id)
        )
      )
    order by room.updated_at
    limit 100
    for update skip locked
  )
  -- Room deletion cascades to players, presence, and chat.
  delete from public.multiplayer_rooms room
  using targets
  where room.id = targets.id;
  get diagnostics v_deleted = row_count;

  return jsonb_build_object(
    'incompatible_closed', v_incompatible,
    'abandoned_closed', v_abandoned,
    'finished_deleted', v_deleted
  );
end;
$$;
revoke all on function public.prune_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.prune_multiplayer_rooms(timestamptz)
  to service_role;
