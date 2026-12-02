-- Owners can invite existing friends. Recipients retain control over joining.
create table public.league_invites (
  id uuid primary key default gen_random_uuid(),
  league_id uuid not null references public.multiplayer_leagues(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  dismissed_at timestamptz,
  unique (league_id, recipient_id)
);
create index league_invites_recipient_idx on public.league_invites(recipient_id);
alter table public.league_invites enable row level security;
revoke all on public.league_invites from public, anon, authenticated;
grant all on public.league_invites to service_role;

create function public.league_invite_send(p_key text, p_user_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare caller uuid := auth.uid(); league uuid; recipient uuid;
begin
  select id into league from public.multiplayer_leagues
    where key = p_key and owner_id = caller and closed_at is null;
  select id into recipient from public.profiles where user_key = p_user_key;
  if caller is null or league is null or recipient is null or recipient = caller then
    raise exception 'league-invite-not-allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.friendships
    where user_a_id = least(caller, recipient) and user_b_id = greatest(caller, recipient) and status = 'accepted')
    or exists (select 1 from public.user_blocks where
      (blocker_id = caller and blocked_id = recipient) or (blocker_id = recipient and blocked_id = caller)) then
    raise exception 'league-invite-friends-only' using errcode = '42501';
  end if;
  if exists (select 1 from public.multiplayer_league_members where league_id = league and user_id = recipient) then
    raise exception 'league-invite-already-member';
  end if;
  insert into public.league_invites(league_id, recipient_id) values (league, recipient)
    on conflict (league_id, recipient_id) do nothing;
end;
$$;

create function public.league_invites_list()
returns table(id uuid, league_key text, league_name text, created_at timestamptz)
language sql security definer set search_path = '' as $$
  select i.id, l.key, l.name, i.created_at
  from public.league_invites i join public.multiplayer_leagues l on l.id = i.league_id
  where i.recipient_id = auth.uid() and i.dismissed_at is null and l.closed_at is null
    and i.created_at > now() - interval '30 days'
    and not exists (select 1 from public.multiplayer_league_members m where m.league_id = l.id and m.user_id = auth.uid())
    and not exists (select 1 from public.user_blocks b where
      (b.blocker_id = auth.uid() and b.blocked_id = l.owner_id) or (b.blocker_id = l.owner_id and b.blocked_id = auth.uid()))
  order by i.created_at desc limit 100;
$$;

create function public.league_invite_dismiss(p_id uuid)
returns void language sql security definer set search_path = '' as $$
  update public.league_invites set dismissed_at = now() where id = p_id and recipient_id = auth.uid();
$$;
revoke all on function public.league_invite_send(text,text), public.league_invites_list(), public.league_invite_dismiss(uuid) from public, anon;
grant execute on function public.league_invite_send(text,text), public.league_invites_list(), public.league_invite_dismiss(uuid) to authenticated;
