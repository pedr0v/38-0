begin;

-- Keep the current membership rule in one SQL function.
create or replace function public.is_member(p profiles)
returns boolean
language sql
stable
set search_path = public
as $$
  select p.paid is true
    and (p.paid_until is null or p.paid_until > now());
$$;

revoke execute on function public.is_member(profiles) from public, anon, authenticated;
grant execute on function public.is_member(profiles) to service_role;

-- Apply timed grants and Stripe state changes through one locked RPC.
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
  v_event_created bigint;
  v_paid boolean;
  v_preserve_membership boolean;
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_provider not in ('stripe', 'asaas', 'abacatepay')
     or nullif(btrim(p_grant_key), '') is null
     or p_user_id is null then
    raise exception 'invalid billing grant' using errcode = '22000';
  end if;

  if p_provider = 'stripe' then
    v_event_created := nullif(p_profile_patch->>'_stripe_event_created_at', '')::bigint;
    v_paid := nullif(p_profile_patch->>'_membership_paid', '')::boolean;
    if v_event_created is null or v_event_created <= 0 or v_paid is null then
      raise exception 'invalid stripe entitlement event' using errcode = '22000';
    end if;
  elsif p_access_seconds is null or p_access_seconds <= 0 then
    raise exception 'invalid billing grant' using errcode = '22000';
  end if;

  select * into v_profile
  from public.profiles
  where id = p_user_id
  for update;
  if not found then
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile
    from public.profiles
    where id = p_user_id
    for update;
    if not found then
      raise exception 'profile-not-found' using errcode = 'P0002';
    end if;
  end if;

  insert into public.billing_webhook_events (
    provider, grant_key, event_id, event_type, user_id
  ) values (
    p_provider, p_grant_key, p_event_id, p_event_type, p_user_id
  ) on conflict (provider, grant_key) do nothing;
  if not found then return false; end if;

  if p_provider = 'stripe' then
    if v_profile.stripe_event_created_at is not null
       and v_event_created < v_profile.stripe_event_created_at then
      return false;
    end if;
    if v_profile.stripe_event_created_at is not null
       and v_event_created = v_profile.stripe_event_created_at then
      if v_paid is true then
        if v_profile.paid is true then return false; end if;
      else
        if v_profile.paid is not true then return false; end if;
      end if;
    end if;

    v_preserve_membership := v_paid is false
      and v_profile.paid_until is not null
      and public.is_member(v_profile);

    update public.profiles set
      paid = case when v_preserve_membership then paid else v_paid end,
      renews_at = p_renews_at,
      stripe_customer_id = coalesce(
        nullif(p_profile_patch->>'stripe_customer_id', ''),
        stripe_customer_id
      ),
      stripe_event_created_at = v_event_created
    where id = p_user_id;
    return true;
  end if;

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
    asaas_canceled = case
      when p_profile_patch ? 'asaas_canceled' then (p_profile_patch->>'asaas_canceled')::boolean
      else asaas_canceled
    end,
    abacatepay_canceled = case
      when p_profile_patch ? 'abacatepay_canceled' then (p_profile_patch->>'abacatepay_canceled')::boolean
      else abacatepay_canceled
    end
  where id = p_user_id;
  return true;
end;
$$;

revoke execute on function public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb
) from public, anon, authenticated;
grant execute on function public.grant_billing_entitlement(
  text, text, text, text, uuid, integer, timestamptz, jsonb
) to service_role;

-- Keep the old Stripe RPC during a migration-first rollout.
create or replace function public.apply_stripe_entitlement(
  p_user_id uuid,
  p_event_created bigint,
  p_paid boolean,
  p_renews_at timestamptz,
  p_customer_id text default null
)
returns boolean
language sql
security definer
set search_path = public
as $$
  select public.grant_billing_entitlement(
    'stripe',
    'legacy:' || p_user_id::text || ':' || p_event_created::text || ':' || p_paid::text,
    null,
    'stripe-entitlement',
    p_user_id,
    0,
    p_renews_at,
    jsonb_build_object(
      '_stripe_event_created_at', p_event_created,
      '_membership_paid', p_paid,
      'stripe_customer_id', p_customer_id
    )
  );
$$;

revoke execute on function public.apply_stripe_entitlement(uuid, bigint, boolean, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.apply_stripe_entitlement(uuid, bigint, boolean, timestamptz, text)
  to service_role;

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
    select profile.id,
      profile.discord_id,
      public.is_member(profile) as is_member,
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
    select id,
      discord_id,
      case when is_member then 'add' else 'remove' end,
      'pending',
      now(),
      null,
      now()
    from due
    on conflict (discord_id) do update set
      user_id = excluded.user_id,
      action = excluded.action,
      status = 'pending',
      generation = public.discord_role_outbox.generation + 1,
      attempts = 0,
      next_attempt_at = now(),
      last_error = null,
      updated_at = now()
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
  if v_new_id is null then
    raise exception 'invalid-discord-id' using errcode = '22000';
  end if;
  select * into v_profile from public.profiles where id = p_user_id for update;
  if not found then
    insert into public.profiles (id) values (p_user_id) on conflict (id) do nothing;
    select * into v_profile from public.profiles where id = p_user_id for update;
    if not found then
      raise exception 'profile-not-found' using errcode = 'P0002';
    end if;
  end if;

  if v_profile.discord_id is not null and v_profile.discord_id <> v_new_id then
    insert into public.discord_role_outbox (
      user_id, discord_id, action, status, next_attempt_at, updated_at
    ) values (
      p_user_id, v_profile.discord_id, 'remove', 'pending', now(), now()
    )
    on conflict (discord_id) do update set
      user_id = excluded.user_id,
      action = excluded.action,
      status = 'pending',
      generation = public.discord_role_outbox.generation + 1,
      attempts = 0,
      next_attempt_at = now(),
      last_error = null,
      updated_at = now();
  end if;

  update public.profiles set discord_id = v_new_id where id = p_user_id;
  v_member := public.is_member(v_profile);
  insert into public.discord_role_outbox (
    user_id, discord_id, action, status, next_attempt_at, updated_at
  ) values (
    p_user_id,
    v_new_id,
    case when v_member then 'add' else 'remove' end,
    'pending',
    now(),
    now()
  )
  on conflict (discord_id) do update set
    user_id = excluded.user_id,
    action = excluded.action,
    status = 'pending',
    generation = public.discord_role_outbox.generation + 1,
    attempts = 0,
    next_attempt_at = now(),
    last_error = null,
    updated_at = now();
end;
$$;

revoke execute on function public.relink_discord_account(uuid, text)
  from public, anon, authenticated;
grant execute on function public.relink_discord_account(uuid, text) to service_role;

create or replace function public.upsert_email_automation_candidate(
  p_user_id uuid,
  p_campaign text,
  p_provider text,
  p_language text,
  p_attempted_at timestamptz,
  p_attempt_key text,
  p_source text,
  p_variant text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile public.profiles%rowtype;
begin
  if p_user_id is null
     or p_campaign is null or p_campaign not in ('checkout-abandoned-v1', 'active-nonmember-v1')
     or p_provider is null or p_provider not in ('asaas', 'abacatepay', 'stripe', 'activity')
     or p_language is null or p_language not in ('pt', 'en')
     or p_attempted_at is null
     or nullif(btrim(p_attempt_key), '') is null
     or nullif(btrim(p_source), '') is null
     or (p_variant is not null and p_variant not in ('a', 'b')) then
    raise exception 'invalid email automation candidate' using errcode = '22000';
  end if;

  select * into v_profile from public.profiles where id = p_user_id;
  if not found or public.is_member(v_profile) then return; end if;
  if exists (select 1 from public.email_suppressions where user_id = p_user_id) then return; end if;
  if exists (
    select 1 from public.email_sends
    where user_id = p_user_id and campaign = p_campaign and status = 'sent'
  ) then return; end if;

  insert into public.email_automation_candidate_state (
    user_id, campaign, provider, language, attempted_at, attempt_key, source, variant, updated_at
  ) values (
    p_user_id,
    p_campaign,
    p_provider,
    p_language,
    p_attempted_at,
    left(btrim(p_attempt_key), 256),
    left(btrim(p_source), 80),
    p_variant,
    now()
  )
  on conflict (user_id, campaign) do update set
    provider = excluded.provider,
    language = excluded.language,
    attempted_at = excluded.attempted_at,
    attempt_key = excluded.attempt_key,
    source = excluded.source,
    variant = excluded.variant,
    updated_at = now()
  where excluded.attempted_at >= public.email_automation_candidate_state.attempted_at;
end;
$$;

revoke execute on function public.upsert_email_automation_candidate(
  uuid, text, text, text, timestamptz, text, text, text
) from public, anon, authenticated;

create or replace function public.remove_ineligible_email_candidates()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_table_name = 'profiles' then
    if public.is_member(new::public.profiles) then
      delete from public.email_automation_candidate_state where user_id = new.id;
    end if;
  elsif tg_table_name = 'email_sends' then
    if new.status = 'sent' then
      delete from public.email_automation_candidate_state
      where user_id = new.user_id and campaign = new.campaign;
    end if;
  else
    delete from public.email_automation_candidate_state where user_id = new.user_id;
  end if;
  return new;
end;
$$;

revoke execute on function public.remove_ineligible_email_candidates()
  from public, anon, authenticated;

create or replace function public.email_automation_candidates(
  p_campaign text,
  p_limit integer default 100
)
returns table (
  user_id uuid,
  email text,
  provider text,
  language text,
  attempted_at timestamptz,
  attempt_key text,
  source text,
  variant text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  if p_campaign is null or p_campaign not in ('checkout-abandoned-v1', 'active-nonmember-v1') then
    raise exception 'invalid email campaign' using errcode = '22000';
  end if;

  return query
  select candidate.user_id,
    btrim(users.email)::text,
    candidate.provider,
    candidate.language,
    candidate.attempted_at,
    candidate.attempt_key,
    candidate.source,
    candidate.variant
  from public.email_automation_candidate_state candidate
  join public.profiles profile on profile.id = candidate.user_id
  join auth.users users on users.id = candidate.user_id
  where candidate.campaign = p_campaign
    and nullif(btrim(users.email), '') is not null
    and (
      (p_campaign = 'checkout-abandoned-v1' and candidate.attempted_at <= now() - interval '1 day')
      or (
        p_campaign = 'active-nonmember-v1'
        and candidate.attempted_at >= now() - interval '21 days'
        and users.created_at <= now() - interval '7 days'
      )
    )
    and not public.is_member(profile)
    and not exists (
      select 1 from public.email_suppressions suppression
      where suppression.user_id = candidate.user_id
    )
    and not exists (
      select 1 from public.email_sends sent
      where sent.user_id = candidate.user_id
        and sent.campaign = candidate.campaign
        and sent.status = 'sent'
    )
    and not exists (
      select 1 from public.email_sends retry
      where retry.user_id = candidate.user_id
        and retry.campaign = candidate.campaign
        and (
          retry.dead_lettered_at is not null
          or (retry.status = 'failed' and coalesce(retry.next_attempt_at, now()) > now())
          or (retry.status = 'pending' and retry.claimed_at >= now() - interval '15 minutes')
        )
    )
    and not exists (
      select 1 from public.email_sends recent
      where recent.user_id = candidate.user_id
        and recent.status = 'sent'
        and recent.sent_at >= now() - interval '7 days'
    )
  order by candidate.attempted_at, candidate.user_id
  limit greatest(1, least(coalesce(p_limit, 100), 400));
end;
$$;

revoke execute on function public.email_automation_candidates(text, integer)
  from public, anon, authenticated;
grant execute on function public.email_automation_candidates(text, integer)
  to service_role;

create or replace function public.multiplayer_equip_member_frame()
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  active_member boolean;
begin
  if auth.uid() is null then return false; end if;
  select public.is_member(profiles)
  into active_member
  from public.profiles
  where profiles.id = auth.uid();
  if coalesce(active_member, false) is false then return false; end if;

  insert into public.multiplayer_medal_loadouts (user_id, award_id, frame_key, updated_at)
  values (auth.uid(), null, 'member', now())
  on conflict (user_id) do update set
    award_id = null,
    frame_key = 'member',
    updated_at = excluded.updated_at;
  return true;
end;
$$;

revoke execute on function public.multiplayer_equip_member_frame() from public;
grant execute on function public.multiplayer_equip_member_frame() to authenticated;

create or replace function public._multiplayer_profile_row(profile_user_id uuid)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  member_since timestamptz,
  equipped_frame_key text,
  medals jsonb,
  current_season jsonb
)
language sql
security definer
set search_path = public
as $$
  select profiles.multiplayer_slug as slug,
    profiles.user_key,
    profiles.display_name,
    profiles.multiplayer_bio as bio,
    profiles.multiplayer_theme as theme,
    coalesce(auth.uid() = profiles.id, false) as is_owner,
    public.is_member(profiles) as is_member,
    profiles.member_since,
    case
      when loadouts.frame_key = 'member' then 'member'
      when loadouts.frame_key = 'medal' then equipped_award.medal_key
      else null
    end as equipped_frame_key,
    coalesce(gallery.medals, '[]'::jsonb) as medals,
    season.current_season
  from public.profiles profiles
  left join public.multiplayer_medal_loadouts loadouts
    on loadouts.user_id = profiles.id
  left join public.multiplayer_medal_awards equipped_award
    on loadouts.frame_key = 'medal'
    and equipped_award.id = loadouts.award_id
    and equipped_award.user_id = profiles.id
  left join lateral (
    select jsonb_agg(
      jsonb_build_object(
        'medal_key', awards.medal_key,
        'season_key', awards.season_key,
        'final_rank', awards.final_rank,
        'awarded_at', awards.awarded_at,
        'equipped', loadouts.frame_key = 'medal' and loadouts.award_id = awards.id
      )
      order by
        (loadouts.frame_key = 'medal' and loadouts.award_id = awards.id) desc,
        awards.awarded_at desc,
        awards.final_rank asc nulls last,
        awards.medal_key
    ) as medals
    from public.multiplayer_medal_awards awards
    where awards.user_id = profiles.id
  ) gallery on true
  left join lateral (
    select to_jsonb(season_row) - 'user_id' as current_season
    from public.multiplayer_season_ranking_rows() season_row
    where season_row.user_id = profiles.id
    limit 1
  ) season on true
  where profiles.id = profile_user_id;
$$;

revoke all on function public._multiplayer_profile_row(uuid) from public, anon, authenticated;

create or replace function public.multiplayer_update_public_profile(
  p_slug text,
  p_bio text,
  p_theme text
)
returns table (
  slug text,
  user_key text,
  display_name text,
  bio text,
  theme text,
  is_owner boolean,
  is_member boolean,
  member_since timestamptz,
  equipped_frame_key text,
  medals jsonb,
  current_season jsonb
)
language plpgsql
security definer
set search_path = public
as $$
declare
  profile_user_id uuid := auth.uid();
  normalized_slug text := public.normalize_multiplayer_slug(p_slug);
  normalized_bio text := nullif(btrim(coalesce(p_bio, '')), '');
  normalized_theme text := lower(btrim(coalesce(p_theme, '')));
  current_theme text;
  is_current_member boolean;
begin
  if profile_user_id is null then
    raise exception 'multiplayer-profile-auth-required' using errcode = '42501';
  end if;
  if normalized_slug is null
      or char_length(normalized_slug) not between 3 and 48
      or btrim(coalesce(p_slug, ''))
        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception 'multiplayer-profile-invalid-slug' using errcode = '22023';
  end if;
  if normalized_bio is not null and char_length(normalized_bio) > 160 then
    raise exception 'multiplayer-profile-invalid-bio' using errcode = '22023';
  end if;
  if normalized_theme not in ('classic', 'stadium', 'midnight', 'gold', 'neon', 'aurora') then
    raise exception 'multiplayer-profile-invalid-theme' using errcode = '22023';
  end if;

  select profiles.multiplayer_theme,
    public.is_member(profiles)
  into current_theme, is_current_member
  from public.profiles profiles
  where profiles.id = profile_user_id;

  if found
      and not is_current_member
      and normalized_theme is distinct from current_theme then
    raise exception 'multiplayer-profile-theme-members-only' using errcode = '42501';
  end if;

  update public.profiles profiles
  set multiplayer_slug = normalized_slug,
    multiplayer_bio = normalized_bio,
    multiplayer_theme = normalized_theme
  where profiles.id = profile_user_id;

  if not found then
    raise exception 'multiplayer-profile-not-found' using errcode = 'P0002';
  end if;

  return query
  select profile_row.*
  from public._multiplayer_profile_row(profile_user_id) profile_row;
exception
  when unique_violation then
    raise exception 'multiplayer-profile-slug-taken' using errcode = 'P0001';
end;
$$;

revoke all on function public.multiplayer_update_public_profile(text, text, text)
  from public, anon, authenticated;
grant execute on function public.multiplayer_update_public_profile(text, text, text)
  to authenticated;

commit;
