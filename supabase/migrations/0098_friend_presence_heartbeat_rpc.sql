create or replace function public.friend_presence_heartbeat(p_state text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
begin
  if caller_id is null then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  if p_state is null or p_state not in ('online', 'afk') then
    raise exception 'invalid-presence-state' using errcode = '22023';
  end if;

  insert into public.user_presence (user_id, state, last_seen_at)
  values (caller_id, p_state, now())
  on conflict (user_id) do update
    set state = excluded.state,
        last_seen_at = excluded.last_seen_at;
end;
$$;

revoke all on function public.friend_presence_heartbeat(text) from public, anon, authenticated;
grant execute on function public.friend_presence_heartbeat(text) to authenticated, service_role;
