-- A referral is chosen while a new account is being created. Existing 0136
-- attributions and financial rows remain untouched (including grandfathered links).
create table public.referral_signup_intents (
  token uuid primary key default gen_random_uuid(),
  code_id uuid not null references public.referral_codes(id),
  source text not null check (source in ('link','manual')),
  flow text not null check (flow in ('email','apple','google')),
  email text,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  consumed_by uuid,
  consumed_at timestamptz,
  check ((flow = 'email' and email is not null) or (flow <> 'email' and email is null)),
  check (expires_at > created_at),
  check ((consumed_by is null) = (consumed_at is null))
);
create index referral_signup_intents_expiry_idx on public.referral_signup_intents(expires_at);
alter table public.referral_signup_intents enable row level security;
revoke all on public.referral_signup_intents from public, anon, authenticated;
grant all on public.referral_signup_intents to service_role;

-- Auth metadata is editable after login. Freeze the email token at the actual
-- auth.users INSERT so a later metadata edit cannot swap to another preissued code.
create table public.referral_signup_bindings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token uuid not null unique,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.referral_signup_bindings enable row level security;
revoke all on public.referral_signup_bindings from public, anon, authenticated;
grant all on public.referral_signup_bindings to service_role;

-- Keep the INSERT transaction ID. OAuth can update auth.users again during a
-- later sign-in, so that row's xmin alone cannot prove when the account began.
create table public.referral_signup_creations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  creation_xid xid8 not null
);
alter table public.referral_signup_creations enable row level security;
revoke all on public.referral_signup_creations from public, anon, authenticated;
grant all on public.referral_signup_creations to service_role;

create function public.referral_freeze_email_signup_intent()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_token text;
begin
  insert into public.referral_signup_creations(user_id,creation_xid)
    values(new.id,pg_current_xact_id()) on conflict do nothing;
  if new.raw_app_meta_data->>'provider' is distinct from 'email' then return new; end if;
  v_token := new.raw_user_meta_data->>'referral_signup_intent';
  if v_token ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    insert into public.referral_signup_bindings(user_id,token) values(new.id,v_token::uuid)
      on conflict do nothing;
  end if;
  return new;
exception when others then
  -- A referral failure must never prevent account creation.
  raise warning '[referral] signup binding failed for %: %',new.id,sqlerrm;
  return new;
end $$;
revoke execute on function public.referral_freeze_email_signup_intent() from public, anon, authenticated;
create trigger referral_freeze_email_signup_intent after insert on auth.users
for each row execute function public.referral_freeze_email_signup_intent();

-- GoTrue stores the OAuth redirect URL in auth.flow_state before it creates
-- the account. It sets flow_state.user_id in the same transaction as auth.users
-- INSERT. Freeze that flow's token only for the account created in that transaction.
create function public.referral_freeze_oauth_signup_intent()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_token text;
  v_user_created timestamptz;
  v_creation_xid xid8;
begin
  if old.user_id is not null or new.user_id is null or
    new.provider_type not in ('apple','google') or new.referrer is null then return new; end if;
  v_token := substring(new.referrer from '[?&]referral_signup_intent=([0-9a-fA-F-]{36})(?:[&#]|$)');
  if v_token is null or v_token !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  select u.created_at,c.creation_xid into v_user_created,v_creation_xid
    from auth.users u join public.referral_signup_creations c on c.user_id=u.id
    where u.id=new.user_id;
  if v_creation_xid is distinct from pg_current_xact_id() or
    v_user_created is null or new.created_at is null or
    new.created_at >= v_user_created then return new; end if;
  insert into public.referral_signup_bindings(user_id,token) values(new.user_id,v_token::uuid)
    on conflict do nothing;
  return new;
exception when others then
  -- A referral failure must never prevent OAuth account creation.
  raise warning '[referral] OAuth signup binding failed for %: %',new.user_id,sqlerrm;
  return new;
end $$;
revoke execute on function public.referral_freeze_oauth_signup_intent() from public, anon, authenticated;
create trigger referral_freeze_oauth_signup_intent after update of user_id on auth.flow_state
for each row execute function public.referral_freeze_oauth_signup_intent();

-- An anonymous browser can only mint an opaque intent for a currently active code.
-- The code, channel, and (for email OTP) address cannot be edited after issuance.
create function public.referral_begin_signup(
  p_code text, p_source text, p_flow text, p_email text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_code public.referral_codes%rowtype;
  v_token uuid;
  v_created timestamptz := clock_timestamp();
  v_email text := nullif(lower(btrim(p_email)), '');
begin
  if auth.role() is distinct from 'anon' then raise exception 'anonymous-signup-only' using errcode = '42501'; end if;
  if p_source not in ('link','manual') or p_flow not in ('email','apple','google')
    or (p_flow = 'email' and (v_email is null or length(v_email) > 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$'))
    or (p_flow <> 'email' and p_email is not null) then
    raise exception 'invalid-signup-intent' using errcode = '22023';
  end if;
  if p_code is null or upper(btrim(p_code)) !~ '^[A-Z0-9][A-Z0-9-]{3,23}$' then
    return jsonb_build_object('status','invalid');
  end if;
  select * into v_code from public.referral_codes where code=upper(btrim(p_code)) and active;
  if not found then return jsonb_build_object('status','invalid'); end if;
  insert into public.referral_signup_intents(code_id,source,flow,email,created_at,expires_at)
    values(v_code.id,p_source,p_flow,v_email,v_created,v_created + interval '1 hour')
    returning token into v_token;
  return jsonb_build_object('status','issued','token',v_token,'code',v_code.code,
    'expires_at',v_created + interval '1 hour');
end $$;
revoke execute on function public.referral_begin_signup(text,text,text,text) from public, authenticated;
grant execute on function public.referral_begin_signup(text,text,text,text) to anon;

create function public.referral_claim_signup(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_auth auth.users%rowtype;
  v_intent public.referral_signup_intents%rowtype;
  v_code public.referral_codes%rowtype;
  v_existing text;
begin
  if auth.role() is distinct from 'authenticated' or v_user is null then
    raise exception 'not-signed-in' using errcode = '42501';
  end if;
  -- Lock the account before the token: simultaneous claims cannot change an attribution.
  perform 1 from public.profiles where id=v_user for update;
  if not found then
    insert into public.profiles(id) values(v_user) on conflict (id) do nothing;
    perform 1 from public.profiles where id=v_user for update;
  end if;
  select c.code into v_existing from public.referral_attributions a
    join public.referral_codes c on c.id=a.code_id where a.user_id=v_user;
  if v_existing is not null then return jsonb_build_object('status','already','code',v_existing); end if;
  select * into v_auth from auth.users where id=v_user;
  if not found then return jsonb_build_object('status','not-new-account'); end if;
  select * into v_intent from public.referral_signup_intents where token=p_token for update;
  if not found then return jsonb_build_object('status','invalid'); end if;
  if v_intent.consumed_by is not null then return jsonb_build_object('status','used'); end if;
  if clock_timestamp() >= v_intent.expires_at then return jsonb_build_object('status','expired'); end if;
  -- Server-side account creation is the boundary. A code issued after signup can never qualify,
  -- irrespective of payment history, client storage, or how recently the account was created.
  if v_intent.created_at >= v_auth.created_at or v_auth.created_at >= v_intent.expires_at then
    return jsonb_build_object('status','not-new-account');
  end if;
  if not exists (select 1 from public.referral_signup_bindings b
      where b.user_id=v_user and b.token=p_token) then
    return jsonb_build_object('status','not-bound');
  end if;
  if v_intent.flow='email' and lower(coalesce(v_auth.email,'')) <> v_intent.email then
    return jsonb_build_object('status','not-bound');
  end if;
  if v_intent.flow <> 'email' and v_auth.raw_app_meta_data->>'provider' is distinct from v_intent.flow then
    return jsonb_build_object('status','not-bound');
  end if;
  if exists (select 1 from public.referral_first_purchases where user_id=v_user)
    or exists (select 1 from public.billing_attempts where user_id=v_user and status='approved'
      and (amount is null or amount > 0)
      and (provider <> 'stripe' or provider_status='paid')) then
    return jsonb_build_object('status','previous-buyer');
  end if;
  select * into v_code from public.referral_codes where id=v_intent.code_id and active;
  if not found then return jsonb_build_object('status','invalid'); end if;
  if v_code.influencer_user_id=v_user or
    lower(v_code.influencer_email)=lower(coalesce(v_auth.email,'')) then
    return jsonb_build_object('status','self-referral');
  end if;
  insert into public.referral_attributions(user_id,code_id,source)
    values(v_user,v_code.id,v_intent.source) on conflict (user_id) do nothing;
  update public.referral_signup_intents set consumed_by=v_user,consumed_at=clock_timestamp()
    where token=p_token;
  return jsonb_build_object('status','applied','code',v_code.code);
end $$;
revoke execute on function public.referral_claim_signup(uuid) from public, anon;
grant execute on function public.referral_claim_signup(uuid) to authenticated;

-- Close the legacy arbitrary-code RPC. Its rows are deliberately not removed.
create or replace function public.referral_claim_code(p_code text, p_source text default 'manual')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return jsonb_build_object('status','signup-only');
end $$;
revoke execute on function public.referral_claim_code(text,text) from public, anon, authenticated;
