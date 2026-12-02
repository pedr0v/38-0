-- Short share links (/d/<id>) for "challenge a friend" results, and a public preview of a room.
-- WHY: a long ?desafio= link unfurls with the generic site card. A short link lets the edge
-- (functions/d/[id].ts) show the result in the link preview. The link also counts its opens.
--
-- public.share_links is service-role only. Browser roles use three RPCs:
--   create_share_link(kind, payload, client_request_id) - anon and signed-in callers.
--   share_link(id, count_open)                          - public read of one link.
--   room_share_summary(code)                            - public preview data of one room.
--
-- An id has 7 characters from the alphabet in src/shareLinks.ts: Crockford base32 without the
-- vowels, so an id cannot spell a word. The server draws the id; the client never chooses it.
-- A client request id is "<device key>-<request key>" (12 + 12 characters, same alphabet).
-- The same request id returns the same link, so a retry never creates a second row.
-- Limits over a rolling 24 hours: 30 new links per signed-in user, 10 per anonymous device key.
-- The browser makes the device key, so the anonymous limit only stops casual abuse.
--
-- The payload is the challenge token from encodeChallenge() plus preview fields. The database
-- checks the shape only. The app and the edge decode the token with decodeChallenge().

create table if not exists public.share_links (
  id text primary key check (id ~ '^[0-9bcdfghjkmnpqrstvwxyz]{7}$'),
  kind text not null check (kind in ('challenge')),
  payload jsonb not null check (
    jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 4096
  ),
  author_user_id uuid references auth.users(id) on delete set null,
  -- Pseudonymous author key. The app reports it as the GA4 referral_id. It is never a user id.
  author_key text check (author_key ~ '^[0-9a-f]{16}$'),
  client_request_id text not null unique check (
    client_request_id ~ '^[0-9bcdfghjkmnpqrstvwxyz]{12}-[0-9bcdfghjkmnpqrstvwxyz]{12}$'
  ),
  created_at timestamptz not null default now(),
  opens integer not null default 0 check (opens >= 0)
);

create index if not exists share_links_author_created_idx
  on public.share_links (author_user_id, created_at desc)
  where author_user_id is not null;

create index if not exists share_links_device_created_idx
  on public.share_links (left(client_request_id, 12), created_at desc)
  where author_user_id is null;

alter table public.share_links enable row level security;
revoke all on table public.share_links from public, anon, authenticated;
grant all on table public.share_links to service_role;

create or replace function public.create_share_link(
  p_kind text,
  p_payload jsonb,
  p_client_request_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_alphabet constant text := '0123456789bcdfghjkmnpqrstvwxyz';
  v_user_id uuid := auth.uid();
  v_request_id text := lower(btrim(coalesce(p_client_request_id, '')));
  v_device_key text;
  v_existing public.share_links%rowtype;
  v_recent integer;
  v_author_key text;
  v_random bytea;
  v_byte integer;
  v_id text;
  v_attempt integer := 0;
begin
  if p_kind is distinct from 'challenge' then
    raise exception 'share-link-invalid-kind' using errcode = '22023';
  end if;
  if v_request_id !~ '^[0-9bcdfghjkmnpqrstvwxyz]{12}-[0-9bcdfghjkmnpqrstvwxyz]{12}$' then
    raise exception 'share-link-invalid-request' using errcode = '22023';
  end if;
  if p_payload is null or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'share-link-invalid-payload' using errcode = '22023';
  end if;
  -- The payload is an object here, so jsonb_object_keys() cannot fail.
  if not coalesce(
    octet_length(p_payload::text) <= 4096
    and not exists (
      select 1
      from jsonb_object_keys(p_payload) as payload_key(key_name)
      where payload_key.key_name not in ('token', 'outcome', 'stage', 'trophies')
    )
    and jsonb_typeof(p_payload->'token') = 'string'
    and char_length(p_payload->>'token') between 1 and 2048
    and (p_payload->>'token') ~ '^[A-Za-z0-9_-]+$'
    and jsonb_typeof(p_payload->'outcome') = 'string'
    and (p_payload->>'outcome') in ('perfect', 'champion', 'runner_up', 'out', 'finished')
    and (
      not (p_payload ? 'stage')
      or (
        jsonb_typeof(p_payload->'stage') = 'string'
        and (p_payload->>'stage') in (
          'group', 'league',
          'phase1', 'phase2', 'phase3', 'phase4', 'phase5',
          'faround1', 'faround2', 'faround3', 'faround4', 'faround5',
          'wcround32', 'championsplayoff', 'round16', 'quarterfinals', 'semifinals'
        )
      )
    )
    and (
      not (p_payload ? 'trophies')
      or (
        jsonb_typeof(p_payload->'trophies') = 'number'
        and (p_payload->>'trophies') ~ '^([0-9]|10)$'
      )
    ),
    false
  ) then
    raise exception 'share-link-invalid-payload' using errcode = '22023';
  end if;

  -- One lock per author bucket makes the limit exact and serializes twin retries.
  v_device_key := left(v_request_id, 12);
  if v_user_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('share_links:user:' || v_user_id::text, 0));
  else
    perform pg_advisory_xact_lock(hashtextextended('share_links:device:' || v_device_key, 0));
  end if;

  select * into v_existing
  from public.share_links link
  where link.client_request_id = v_request_id;
  if found then
    if v_existing.kind = p_kind and v_existing.payload = p_payload then
      return jsonb_build_object('id', v_existing.id, 'created', false);
    end if;
    raise exception 'share-link-request-conflict' using errcode = '22023';
  end if;

  if v_user_id is not null then
    select count(*) into v_recent
    from public.share_links link
    where link.author_user_id = v_user_id
      and link.created_at > now() - interval '24 hours';
    if v_recent >= 30 then
      raise exception 'rate-limit' using errcode = 'P0001';
    end if;
  else
    select count(*) into v_recent
    from public.share_links link
    where link.author_user_id is null
      and left(link.client_request_id, 12) = v_device_key
      and link.created_at > now() - interval '24 hours';
    if v_recent >= 10 then
      raise exception 'rate-limit' using errcode = 'P0001';
    end if;
  end if;

  v_author_key := left(
    encode(
      extensions.digest(
        convert_to(
          '38-0:share-author:' || coalesce(v_user_id::text, 'device:' || v_device_key),
          'UTF8'
        ),
        'sha256'
      ),
      'hex'
    ),
    16
  );

  loop
    v_attempt := v_attempt + 1;
    -- Rejection sampling: a byte of 240 or more would favour the first symbols, so skip it.
    v_random := extensions.gen_random_bytes(32);
    v_id := '';
    for v_index in 0 .. 31 loop
      v_byte := get_byte(v_random, v_index);
      if v_byte < 240 then
        v_id := v_id || substr(v_alphabet, (v_byte % 30) + 1, 1);
        exit when char_length(v_id) = 7;
      end if;
    end loop;

    if char_length(v_id) = 7 then
      begin
        insert into public.share_links (
          id, kind, payload, author_user_id, author_key, client_request_id
        ) values (
          v_id, p_kind, p_payload, v_user_id, v_author_key, v_request_id
        );
        return jsonb_build_object('id', v_id, 'created', true);
      exception when unique_violation then
        -- An id collision draws a new id. Five collisions in a row mean a real fault.
        if v_attempt >= 5 then
          raise;
        end if;
      end;
    elsif v_attempt >= 5 then
      raise exception 'share-link-id-unavailable' using errcode = 'P0001';
    end if;
  end loop;
end;
$$;

revoke all on function public.create_share_link(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.create_share_link(text, jsonb, text) to anon, authenticated;

-- Reads one link. The app counts an open (the default). The edge preview passes
-- p_count_open = false, so a crawler or a page load does not count twice.
create or replace function public.share_link(p_id text, p_count_open boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Same reading rules as normalizeShareLinkId(): lower case, "o" is 0, "i" and "l" are 1.
  v_id text := translate(lower(btrim(coalesce(p_id, ''))), 'oil', '011');
  v_link public.share_links%rowtype;
begin
  if v_id !~ '^[0-9bcdfghjkmnpqrstvwxyz]{7}$' then
    return null;
  end if;

  if p_count_open is false then
    select * into v_link
    from public.share_links link
    where link.id = v_id;
  else
    update public.share_links link
    set opens = least(link.opens, 2147483646) + 1
    where link.id = v_id
    returning * into v_link;
  end if;

  if not found then
    return null;
  end if;

  return jsonb_build_object(
    'kind', v_link.kind,
    'payload', v_link.payload,
    'author_key', v_link.author_key
  );
end;
$$;

revoke all on function public.share_link(text, boolean) from public, anon, authenticated;
grant execute on function public.share_link(text, boolean) to anon, authenticated;

-- Preview data for one room invite (/s/<code>). It returns no room, player or user ids.
-- The online count uses the same presence windows as list_public_multiplayer_rooms (0111).
create or replace function public.room_share_summary(p_code text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with params as (
    select
      left(upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g')), 8) as code,
      now() as now_at
  ),
  room as (
    select room.id, room.competition, room.capacity, room.status, room.host_player_id
    from public.multiplayer_rooms room
    cross join params
    where char_length(params.code) >= 4
      and room.code = params.code
    limit 1
  )
  select jsonb_build_object(
    'competition', room.competition,
    'capacity', room.capacity,
    'status', room.status,
    'online_humans', coalesce(humans.online_humans, 0),
    'host_name', host.display_name
  )
  from room
  cross join params
  left join lateral (
    select count(*) filter (
      where case
        when presence.updated_at >= player.last_seen_at then presence.last_seen_at
        else player.last_seen_at
      end >= params.now_at - case
        when room.status = 'lobby' then interval '90 seconds'
        else interval '3 minutes'
      end
    )::integer as online_humans
    from public.multiplayer_players player
    left join public.multiplayer_presence presence on presence.player_id = player.id
    where player.room_id = room.id
      and player.is_cpu = false
      and player.draft_status <> 'left'
  ) humans on true
  left join lateral (
    select player.display_name
    from public.multiplayer_players player
    where player.id = room.host_player_id
      and player.room_id = room.id
      and player.is_cpu = false
      and player.draft_status <> 'left'
    limit 1
  ) host on true;
$$;

revoke all on function public.room_share_summary(text) from public, anon, authenticated;
grant execute on function public.room_share_summary(text) to anon, authenticated;
