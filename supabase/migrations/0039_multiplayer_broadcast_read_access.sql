-- Multiplayer invalidation broadcasts carry no game data: the payload is only
-- jsonb_build_object('kind', 'room' | 'chat') and clients react by re-fetching the redacted
-- snapshot through the Edge Function. The 0036 policy required a seated multiplayer_players row,
-- which actively rejected two legitimate cases in production ("Unauthorized: You do not have
-- permissions to read from this Channel topic"):
--   1. players whose channel subscribe raced their seat-claim commit, and
--   2. spectators, who never get a player row but watch rooms as a public feature.
-- Both fell back to sparse safety polling for the whole session, freezing snapshots (lineups
-- appeared missing, kickoffs never observed). Any authenticated client may now receive the
-- invalidation ping for an existing engine-v2 room; snapshots and chat remain gated behind the
-- Edge Function, which keeps redaction and rate limits.

create or replace function public.can_receive_multiplayer_broadcast(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.multiplayer_rooms room
    where room.engine_version >= 2
      and p_topic = 'multiplayer-room:' || room.id::text
  );
$$;

revoke execute on function public.can_receive_multiplayer_broadcast(text) from public, anon;
grant execute on function public.can_receive_multiplayer_broadcast(text) to authenticated;
