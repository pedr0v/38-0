-- Keep admin and public listings on the same engine versions.
-- Only the authenticated owner may request the service-only private listing.
-- Room visibility and join/spectate permissions remain unchanged.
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
      and room.engine_version in (5, 6, 7)
      and room.status = 'lobby'
    order by room.created_at desc
    limit 20
  ),
  active_candidates as (
    select room.*, 'active'::text as list_kind
    from public.multiplayer_rooms room
    where (room.visibility = 'public' or p_include_private is true)
      and room.engine_version in (5, 6, 7)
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

-- Preserve the public-only RPC for existing clients.
create or replace function public.list_public_multiplayer_rooms(p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select public.list_public_multiplayer_rooms(p_now, false);
$$;

revoke all on function public.list_public_multiplayer_rooms(timestamptz)
  from public, anon, authenticated;
grant execute on function public.list_public_multiplayer_rooms(timestamptz)
  to service_role;
