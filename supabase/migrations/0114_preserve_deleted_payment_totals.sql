-- Keep financial evidence after account deletion without account or provider identifiers.
create table public.billing_deleted_payment_history (
  id uuid primary key default gen_random_uuid(),
  attempts jsonb not null default '[]'::jsonb check (jsonb_typeof(attempts) = 'array'),
  grants jsonb not null default '[]'::jsonb check (jsonb_typeof(grants) = 'array')
);
alter table public.billing_deleted_payment_history enable row level security;
revoke all on public.billing_deleted_payment_history from public, anon, authenticated;
grant all on public.billing_deleted_payment_history to service_role;

create function public.anonymous_billing_key(p_key text)
returns text language sql immutable strict
set search_path = public, extensions
as $$
  select case when split_part(p_key, ':', 1) in
    ('payment', 'charge', 'installment', 'checkout', 'attempt', 'event', 'subscription', 'customer', 'refund', 'dispute')
    then split_part(p_key, ':', 1) || ':' || encode(digest(substr(p_key, strpos(p_key, ':') + 1), 'sha256'), 'hex')
    else encode(digest(p_key, 'sha256'), 'hex') end;
$$;
revoke all on function public.anonymous_billing_key(text) from public, anon, authenticated;

create function public.archive_deleted_payment_history(p_user_id uuid)
returns void language plpgsql security definer
set search_path = public, extensions
as $$
declare
  v_attempts jsonb;
  v_grants jsonb;
begin
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'provider', provider,
    'attemptKey', public.anonymous_billing_key(attempt_key),
    'paymentId', encode(digest(payment_id, 'sha256'), 'hex'),
    'checkoutId', encode(digest(checkout_id, 'sha256'), 'hex'),
    'status', status, 'providerStatus', provider_status, 'eventType', event_type,
    'plan', plan, 'amount', amount, 'currency', currency,
    'createdAt', created_at, 'updatedAt', updated_at
  ))), '[]'::jsonb) into v_attempts
  from public.billing_attempts where user_id = p_user_id;

  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'provider', provider, 'grantKey', public.anonymous_billing_key(grant_key),
    'eventType', event_type, 'createdAt', created_at
  ))), '[]'::jsonb) into v_grants
  from public.billing_webhook_events where user_id = p_user_id;

  if v_attempts <> '[]'::jsonb or v_grants <> '[]'::jsonb then
    insert into public.billing_deleted_payment_history(attempts, grants) values (v_attempts, v_grants);
  end if;
end;
$$;
revoke all on function public.archive_deleted_payment_history(uuid) from public, anon, authenticated;

-- Archive and removal share the account deletion transaction.
create or replace function public.prepare_account_deletion_before_auth_delete()
returns trigger language plpgsql security definer
set search_path = public
as $$
begin
  perform public.archive_deleted_payment_history(old.id);
  perform public.prepare_account_deletion_internal(old.id);
  return old;
end;
$$;

create or replace function public.prepare_account_deletion(p_user_id uuid)
returns void language plpgsql security definer
set search_path = public
as $$
begin
  if coalesce(auth.role() = 'service_role', false) is not true then
    raise exception 'service-role-only' using errcode = '42501';
  end if;
  perform public.archive_deleted_payment_history(p_user_id);
  perform public.prepare_account_deletion_internal(p_user_id);
end;
$$;
