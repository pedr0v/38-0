-- One immutable attribution per account; one commission on its first real payment.
-- Codes are never supplied by billing clients. Only verified provider handlers call the money RPCs.
alter table public.billing_attempts add column if not exists invoice_id text;

create table public.referral_codes (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9][A-Z0-9-]{3,23}$' and code = upper(code)),
  influencer_name text not null check (length(btrim(influencer_name)) between 2 and 120),
  influencer_email text not null check (length(btrim(influencer_email)) between 3 and 254),
  influencer_user_id uuid references auth.users(id) on delete set null,
  active boolean not null default true,
  commission_bps integer not null default 2000 check (commission_bps = 2000),
  created_at timestamptz not null default now()
);

create table public.referral_attributions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  code_id uuid not null references public.referral_codes(id),
  source text not null check (source in ('link', 'manual')),
  attributed_at timestamptz not null default now()
);
create index referral_attributions_code_idx on public.referral_attributions(code_id);

-- Includes un-attributed buyers so a code cannot be attached to a later renewal.
create table public.referral_first_purchases (
  -- Keep financial evidence if an account is later deleted; this UUID no longer resolves to auth.users.
  user_id uuid primary key,
  provider text not null,
  payment_key text not null,
  checkout_id text,
  payment_id text,
  subscription_id text,
  invoice_id text,
  -- NULL means a verified paid event whose final charged amount is unavailable. It still
  -- occupies first-purchase position, so a later renewal cannot inherit the commission.
  amount numeric(12,2) check (amount > 0),
  currency text check (currency ~ '^[A-Z]{3}$'),
  eligible boolean not null default true,
  purchased_at timestamptz not null,
  code_id uuid references public.referral_codes(id),
  commission numeric(12,2) not null default 0 check (commission >= 0),
  refunded_amount numeric(12,2) not null default 0 check (refunded_amount >= 0 and (amount is null or refunded_amount <= amount)),
  reversed_at timestamptz,
  reversal_reason text,
  created_at timestamptz not null default now(),
  unique (provider, payment_key),
  check (code_id is not null or commission = 0)
);
create index referral_first_purchases_code_idx on public.referral_first_purchases(code_id, currency);

-- A refund can arrive before a delayed payment webhook; keep its exact provider key.
create table public.referral_reversals (
  provider text not null,
  payment_key text not null,
  reason text not null,
  reversed_at timestamptz not null default now(),
  primary key (provider, payment_key)
);

create table public.referral_refund_events (
  provider text not null,
  refund_key text not null,
  payment_key text not null,
  amount numeric(12,2) not null check (amount > 0),
  reason text not null,
  created_at timestamptz not null default now(),
  primary key (provider, refund_key)
);
create index referral_refund_payment_idx on public.referral_refund_events(provider,payment_key);

create table public.referral_payouts (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null references public.referral_codes(id),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount numeric(12,2) not null check (amount > 0),
  external_reference text not null,
  note text,
  paid_at timestamptz not null,
  recorded_by text not null,
  created_at timestamptz not null default now(),
  unique (code_id, currency, external_reference)
);

-- Access through narrowly scoped RPCs and the administrator's service-role Edge Function only.
alter table public.referral_codes enable row level security;
alter table public.referral_attributions enable row level security;
alter table public.referral_first_purchases enable row level security;
alter table public.referral_reversals enable row level security;
alter table public.referral_refund_events enable row level security;
alter table public.referral_payouts enable row level security;
revoke all on public.referral_codes, public.referral_attributions, public.referral_first_purchases, public.referral_reversals, public.referral_refund_events, public.referral_payouts from public, anon, authenticated;
grant all on public.referral_codes, public.referral_attributions, public.referral_first_purchases, public.referral_reversals, public.referral_refund_events, public.referral_payouts to service_role;

-- All aliases of one provider charge are locked in sorted order. A refund or reversal
-- arriving while the purchase is uncommitted waits, then sees and adjusts that row.
create function public.referral_lock_payment(p_provider text, variadic p_keys text[])
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_key text;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service-role-only' using errcode = '42501'; end if;
  for v_key in select distinct k from unnest(p_keys) k where nullif(btrim(k),'') is not null order by k loop
    perform pg_advisory_xact_lock(hashtextextended(p_provider || ':' || v_key, 0));
  end loop;
end $$;
revoke execute on function public.referral_lock_payment(text,text[]) from public, anon, authenticated;
grant execute on function public.referral_lock_payment(text,text[]) to service_role;

create function public.referral_claim_code(p_code text, p_source text default 'manual')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_code public.referral_codes%rowtype;
  v_email text;
  v_existing text;
  v_profile public.profiles%rowtype;
begin
  if v_user is null then raise exception 'not-signed-in' using errcode = '42501'; end if;
  if p_source not in ('link', 'manual') then raise exception 'invalid-source' using errcode = '22023'; end if;
  if p_code is null or upper(btrim(p_code)) !~ '^[A-Z0-9][A-Z0-9-]{3,23}$' then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- Serializes a simultaneous checkout claim and first-payment write for this account.
  select * into v_profile from public.profiles where id = v_user for update;
  if not found then
    insert into public.profiles(id) values (v_user) on conflict (id) do nothing;
    select * into v_profile from public.profiles where id = v_user for update;
  end if;
  select c.code into v_existing from public.referral_attributions a
    join public.referral_codes c on c.id = a.code_id where a.user_id = v_user;
  if v_existing is not null then return jsonb_build_object('status', 'already', 'code', v_existing); end if;
  if (v_profile.paid is true and (v_profile.asaas_customer_id is not null
      or v_profile.abacatepay_customer_id is not null or v_profile.woovi_customer_id is not null
      or v_profile.native_store_platform is not null))
    or exists (select 1 from public.referral_first_purchases where user_id = v_user)
    or exists (select 1 from public.billing_attempts where user_id = v_user and status = 'approved'
      and (amount is null or amount > 0)
      and (provider <> 'stripe' or provider_status = 'paid'
        or event_type in ('charge.succeeded','invoice.paid','invoice.payment_succeeded','payment_intent.succeeded'))) then
    return jsonb_build_object('status', 'previous-buyer');
  end if;
  select * into v_code from public.referral_codes where code = upper(btrim(p_code)) and active;
  if not found then return jsonb_build_object('status', 'invalid'); end if;
  select lower(email) into v_email from auth.users where id = v_user;
  if v_code.influencer_user_id = v_user or
     (v_code.influencer_email is not null and lower(v_code.influencer_email) = v_email) then
    return jsonb_build_object('status', 'self-referral');
  end if;
  insert into public.referral_attributions(user_id, code_id, source)
  values (v_user, v_code.id, p_source) on conflict (user_id) do nothing;
  return jsonb_build_object('status', 'applied', 'code', v_code.code);
end $$;
revoke execute on function public.referral_claim_code(text,text) from public, anon;
grant execute on function public.referral_claim_code(text,text) to authenticated;

create function public.referral_record_payment(
  p_user_id uuid, p_provider text, p_payment_key text, p_amount numeric, p_currency text,
  p_purchased_at timestamptz default now(), p_checkout_id text default null,
  p_payment_id text default null, p_subscription_id text default null, p_invoice_id text default null,
  p_eligible boolean default true
) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_code uuid;
  v_bps integer;
  v_reversal public.referral_reversals%rowtype;
  v_existing public.referral_first_purchases%rowtype;
  v_refunded numeric := 0;
  v_historical boolean;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service-role-only' using errcode = '42501'; end if;
  if p_user_id is null or p_provider not in ('stripe','asaas','abacatepay','woovi','apple','google')
     or nullif(btrim(p_payment_key),'') is null or p_amount = 0 or p_amount < 0
     or (p_amount is not null and (p_amount <> round(p_amount, 2) or upper(coalesce(p_currency,'')) !~ '^[A-Z]{3}$'))
     or p_purchased_at is null or p_eligible is null then raise exception 'invalid-referral-payment' using errcode = '22023'; end if;
  perform public.referral_lock_payment(p_provider,p_payment_key,p_checkout_id,p_payment_id,p_invoice_id);
  perform 1 from public.profiles where id = p_user_id for update;
  if not found then
    insert into public.profiles(id) values(p_user_id) on conflict (id) do nothing;
    perform 1 from public.profiles where id = p_user_id for update;
  end if;
  select * into v_existing from public.referral_first_purchases where user_id = p_user_id;
  if found then
    if v_existing.provider = p_provider and v_existing.payment_key = p_payment_key then
      if p_amount is null or (v_existing.amount is not null and (v_existing.eligible or not p_eligible)) then
        return 'duplicate';
      end if;
      -- A verified replay can fill an unknown amount or confirm an uncertain first installment.
      p_eligible := p_eligible or v_existing.eligible;
    elsif (v_existing.purchased_at,v_existing.provider,v_existing.payment_key)
      <= (p_purchased_at,p_provider,p_payment_key) then
      return 'later-purchase';
    end if;
  end if;
  -- Legacy grants may have an approved audit but no referral RPC call. Such a charge
  -- still precedes this one even if its actual amount was not available.
  select exists(select 1 from public.billing_attempts b
    where b.user_id = p_user_id and b.status = 'approved' and b.created_at <= p_purchased_at
      and (b.amount is null or b.amount > 0)
      and (b.provider <> 'stripe' or b.provider_status = 'paid')
      and not (b.provider = p_provider and (
        b.payment_id in (p_payment_key,p_payment_id,p_invoice_id) or
        b.checkout_id in (p_payment_key,p_checkout_id) or
        b.invoice_id in (p_payment_key,p_invoice_id) or
        b.event_id = p_payment_key or
        b.attempt_key in (p_payment_key,'payment:' || p_payment_key,'checkout:' || p_payment_key)
      ))) into v_historical;
  if p_eligible and p_amount is not null and not v_historical then
    select a.code_id, c.commission_bps into v_code, v_bps
      from public.referral_attributions a join public.referral_codes c on c.id = a.code_id
      where a.user_id = p_user_id and a.attributed_at <= p_purchased_at;
  end if;
  select * into v_reversal from public.referral_reversals r
    where r.provider = p_provider and r.payment_key in (p_payment_key,p_checkout_id,p_payment_id,p_invoice_id)
    order by r.reversed_at limit 1;
  if p_amount is not null then
    select least(p_amount,coalesce(sum(r.amount),0)) into v_refunded from public.referral_refund_events r
      where r.provider = p_provider and r.payment_key in (p_payment_key,p_checkout_id,p_payment_id,p_invoice_id);
  end if;
  if v_existing.user_id is null then
    insert into public.referral_first_purchases
      (user_id,provider,payment_key,checkout_id,payment_id,subscription_id,invoice_id,amount,currency,eligible,purchased_at,code_id,commission,refunded_amount,reversed_at,reversal_reason)
    values (p_user_id,p_provider,p_payment_key,p_checkout_id,p_payment_id,p_subscription_id,p_invoice_id,
      p_amount,upper(p_currency),p_eligible,p_purchased_at,v_code,
      case when v_code is null or v_reversal.payment_key is not null or v_refunded >= p_amount then 0
        else round((p_amount-v_refunded) * v_bps / 10000, 2) end,
      v_refunded,
      case when p_amount is not null and v_refunded >= p_amount then now() else v_reversal.reversed_at end,
      case when p_amount is not null and v_refunded >= p_amount then 'full-refund' else v_reversal.reason end)
    on conflict (provider,payment_key) do nothing;
    if not found then return 'duplicate'; end if;
  else
    update public.referral_first_purchases set
      provider=p_provider,payment_key=p_payment_key,checkout_id=p_checkout_id,payment_id=p_payment_id,
      subscription_id=p_subscription_id,invoice_id=p_invoice_id,amount=p_amount,currency=upper(p_currency),
      eligible=p_eligible,purchased_at=p_purchased_at,code_id=v_code,
      commission=case when v_code is null or v_reversal.payment_key is not null or v_refunded >= p_amount then 0
        else round((p_amount-v_refunded) * v_bps / 10000, 2) end,
      refunded_amount=v_refunded,
      reversed_at=case when p_amount is not null and v_refunded >= p_amount then now() else v_reversal.reversed_at end,
      reversal_reason=case when p_amount is not null and v_refunded >= p_amount then 'full-refund' else v_reversal.reason end
    where user_id=p_user_id;
  end if;
  return case when v_reversal.payment_key is not null or (p_amount is not null and v_refunded >= p_amount) then 'reversed'
    when v_code is null then 'unattributed' else 'commission-recorded' end;
end $$;
revoke execute on function public.referral_record_payment(uuid,text,text,numeric,text,timestamptz,text,text,text,text,boolean) from public, anon, authenticated;
grant execute on function public.referral_record_payment(uuid,text,text,numeric,text,timestamptz,text,text,text,text,boolean) to service_role;

create function public.referral_reverse_payment(p_provider text, p_payment_key text, p_reason text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count integer;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service-role-only' using errcode = '42501'; end if;
  if nullif(btrim(p_payment_key),'') is null or nullif(btrim(p_reason),'') is null then
    raise exception 'invalid-reversal' using errcode = '22023'; end if;
  perform public.referral_lock_payment(p_provider,p_payment_key);
  insert into public.referral_reversals(provider,payment_key,reason)
    values(p_provider,p_payment_key,left(p_reason,240)) on conflict do nothing;
  update public.referral_first_purchases set reversed_at = now(), reversal_reason = left(p_reason, 240)
    where provider = p_provider and reversed_at is null and
    (payment_key = p_payment_key or checkout_id = p_payment_key or payment_id = p_payment_key or invoice_id = p_payment_key);
  get diagnostics v_count = row_count;
  return v_count > 0;
end $$;
revoke execute on function public.referral_reverse_payment(text,text,text) from public, anon, authenticated;
grant execute on function public.referral_reverse_payment(text,text,text) to service_role;

create function public.referral_record_refund(p_provider text, p_payment_key text, p_refund_key text,
  p_amount numeric, p_reason text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare v_purchase public.referral_first_purchases%rowtype; v_refunded numeric; v_bps integer;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service-role-only' using errcode = '42501'; end if;
  if nullif(btrim(p_provider),'') is null or nullif(btrim(p_payment_key),'') is null
     or nullif(btrim(p_refund_key),'') is null or nullif(btrim(p_reason),'') is null
     or p_amount is null or p_amount <= 0 or p_amount <> round(p_amount,2) then
    raise exception 'invalid-refund' using errcode = '22023'; end if;
  perform public.referral_lock_payment(p_provider,p_payment_key);
  insert into public.referral_refund_events(provider,payment_key,refund_key,amount,reason)
    values(p_provider,p_payment_key,p_refund_key,p_amount,left(p_reason,240)) on conflict do nothing;
  if not found then return false; end if;
  select * into v_purchase from public.referral_first_purchases where provider=p_provider and
    (payment_key=p_payment_key or checkout_id=p_payment_key or payment_id=p_payment_key
      or invoice_id=p_payment_key) for update;
  if not found or v_purchase.amount is null then return true; end if;
  select least(v_purchase.amount,coalesce(sum(amount),0)) into v_refunded from public.referral_refund_events
    where provider=p_provider and payment_key in (v_purchase.payment_key,v_purchase.checkout_id,
      v_purchase.payment_id,v_purchase.invoice_id);
  select commission_bps into v_bps from public.referral_codes where id=v_purchase.code_id;
  update public.referral_first_purchases set
    refunded_amount=v_refunded,
    commission=case when reversed_at is not null or code_id is null or v_refunded >= amount then 0
      else round((amount-v_refunded)*v_bps/10000,2) end,
    reversed_at=case when v_refunded >= amount then now() else reversed_at end,
    reversal_reason=case when v_refunded >= amount then 'full-refund' else reversal_reason end
  where user_id=v_purchase.user_id;
  return true;
end $$;
revoke execute on function public.referral_record_refund(text,text,text,numeric,text) from public, anon, authenticated;
grant execute on function public.referral_record_refund(text,text,text,numeric,text) to service_role;

create function public.referral_record_payout(p_code_id uuid, p_currency text, p_amount numeric,
  p_external_reference text, p_note text, p_paid_at timestamptz, p_recorded_by text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_available numeric; v_id uuid;
begin
  if auth.role() is distinct from 'service_role' then raise exception 'service-role-only' using errcode = '42501'; end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount,2)
     or upper(coalesce(p_currency,'')) !~ '^[A-Z]{3}$' or nullif(btrim(p_external_reference),'') is null
     or nullif(btrim(p_recorded_by),'') is null or p_paid_at is null then
    raise exception 'invalid-payout' using errcode = '22023'; end if;
  perform 1 from public.referral_codes where id = p_code_id for update;
  if not found then raise exception 'code-not-found' using errcode = 'P0002'; end if;
  select coalesce((select sum(commission) from public.referral_first_purchases
      where code_id = p_code_id and currency = upper(p_currency) and reversed_at is null),0)
    - coalesce((select sum(amount) from public.referral_payouts
      where code_id = p_code_id and currency = upper(p_currency)),0) into v_available;
  if p_amount > v_available then raise exception 'payout-exceeds-balance' using errcode = '22023'; end if;
  insert into public.referral_payouts(code_id,currency,amount,external_reference,note,paid_at,recorded_by)
    values(p_code_id,upper(p_currency),p_amount,btrim(p_external_reference),nullif(btrim(p_note),''),p_paid_at,p_recorded_by)
    returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.referral_record_payout(uuid,text,numeric,text,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.referral_record_payout(uuid,text,numeric,text,text,timestamptz,text) to service_role;
