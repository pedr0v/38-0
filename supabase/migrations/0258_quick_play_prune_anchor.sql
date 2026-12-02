-- "Jogar agora": the prune keeps the anchor of the lobby chain.
--
-- The queue opens its next lobby under a code that follows from the code of the newest room of the
-- queue (supabase/functions/_shared/multiplayerQuickPlayLobbyCode.ts, newestQuickRoom in
-- multiplayer-room/index.ts): entrants that read the same newest room insert the same code, and the
-- unique code lets one lobby in. When the prune deleted that newest room in the middle of a burst
-- (a finished room of a calm hour, at the */15 cron), the entrants that read before the prune
-- followed its code and the ones that read after it started the chain from nothing: two lobbies.
--
-- From here on:
-- 1. The newest room with the queue's mark (the room newestQuickRoom reads: public, any status,
--    `settings->'quickPlay'` present, newest `created_at`, then lowest `code`) is never deleted. It is
--    deleted by the first prune after a newer room of the queue exists, exactly as before.
-- 2. Closing a room of the queue (older engine version, 6 h without use) keeps its mark, and only
--    its mark, in `settings`. Before, `settings = '{}'` took the room out of the chain the same way
--    the delete did. Every other room is closed with `settings = '{}'` as before.
-- Nothing else changes: the same rooms are closed and deleted, in the same batches, with the same
-- cascades (players, presence, chat); results, settlements and standings are never touched.
--
-- Applies on its own over the production ledger (0243 + 0257): the previous definition is 0202,
-- and no migration from 0203 on re-creates this function. Rollback: re-create the 0202 definition
-- (it stays valid; the only difference is that the newest finished room of the queue becomes
-- deletable again and a closed room of the queue loses its mark).

-- Previous definition: 0202.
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
      settings = case
        when room.visibility = 'public' and room.settings->'quickPlay' is not null
          then jsonb_build_object('quickPlay', room.settings->'quickPlay')
        else '{}'::jsonb
      end,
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
      settings = case
        when room.visibility = 'public' and room.settings->'quickPlay' is not null
          then jsonb_build_object('quickPlay', room.settings->'quickPlay')
        else '{}'::jsonb
      end,
      updated_at = p_now
  from targets
  where room.id = targets.id;
  get diagnostics v_abandoned = row_count;

  with quick_anchor as (
    -- The room the queue opens its next lobby from (newestQuickRoom): read once, at the snapshot of
    -- this statement. A lobby another transaction is inserting right now is not seen, so the room
    -- kept is the one every entrant that already read the queue follows.
    select room.id
    from public.multiplayer_rooms room
    where room.visibility = 'public'
      and room.status in ('lobby', 'drafting', 'ready', 'live', 'finished')
      and room.settings->'quickPlay' is not null
    order by room.created_at desc, room.code asc
    limit 1
  ),
  targets as (
    select room.id
    from public.multiplayer_rooms room
    where room.status = 'finished'
      and room.updated_at < p_now - interval '5 minutes'
      and not exists (select 1 from quick_anchor where quick_anchor.id = room.id)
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
