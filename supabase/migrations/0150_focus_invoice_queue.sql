-- The worker scans approved payments without changing the payment grant path.
create table public.focus_invoice_config (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  environment text not null default 'homologation' check (environment in ('homologation', 'production')),
  eligible_since timestamptz,
  fiscal_template jsonb not null default '{}'::jsonb check (jsonb_typeof(fiscal_template) = 'object'),
  reviewed_at timestamptz,
  external_history_reviewed boolean not null default false,
  check (not enabled or (eligible_since is not null and reviewed_at is not null and external_history_reviewed))
);
insert into public.focus_invoice_config (id) values (true);

create table public.focus_invoices (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('homologation', 'production')),
  payment_id text not null,
  checkout_id text not null,
  reference text not null,
  amount numeric(12,2) not null check (amount > 0),
  paid_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'authorized', 'blocked', 'canceled', 'external')),
  payload jsonb,
  provider_result jsonb,
  last_error text,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (environment, payment_id),
  unique (environment, reference)
);
create index focus_invoices_pending on public.focus_invoices (environment, next_attempt_at)
  where status in ('pending', 'processing');

alter table public.focus_invoice_config enable row level security;
alter table public.focus_invoices enable row level security;
revoke all on public.focus_invoice_config, public.focus_invoices from public, anon, authenticated;
grant all on public.focus_invoice_config, public.focus_invoices to service_role;

create function public.enqueue_focus_invoices() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_config public.focus_invoice_config;
  v_count integer;
begin
  select * into v_config from public.focus_invoice_config where id;
  if not coalesce(v_config.enabled, false) then return 0; end if;
  insert into public.focus_invoices (environment, payment_id, checkout_id, reference, amount, paid_at)
  select v_config.environment, b.payment_id, b.checkout_id,
    '38zero-woovi-' || md5(b.payment_id), b.amount, b.created_at
  from public.billing_attempts b
  where b.provider = 'woovi' and b.status = 'approved'
    and b.attempt_key = 'payment:' || b.payment_id
    and b.created_at >= v_config.eligible_since
    and b.currency = 'BRL' and b.amount > 0 and nullif(b.checkout_id, '') is not null
    and b.invoice_id is null
    and not exists (
      select 1 from public.billing_attempts r
      where r.provider = 'woovi' and (r.payment_id = b.payment_id or r.checkout_id = b.checkout_id)
        and (r.status = 'refunded' or r.provider_status = 'REFUNDED')
    )
  on conflict (environment, payment_id) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create function public.claim_focus_invoices(p_lease_token uuid, p_limit integer default 3)
returns setof public.focus_invoices
language plpgsql security definer set search_path = '' as $$
begin
  if p_lease_token is null then raise exception 'Missing invoice lease token'; end if;
  return query
  with picked as (
    select i.id from public.focus_invoices i
    join public.focus_invoice_config c on c.id and c.enabled and c.environment = i.environment
    where i.status in ('pending', 'processing') and i.next_attempt_at <= now()
      and (i.lease_until is null or i.lease_until < now())
    order by i.next_attempt_at, i.created_at
    for update of i skip locked limit greatest(1, least(coalesce(p_limit, 3), 5))
  )
  update public.focus_invoices i set lease_token = p_lease_token,
    lease_until = now() + interval '5 minutes', attempts = i.attempts + 1, updated_at = now()
  from picked where picked.id = i.id returning i.*;
end;
$$;

revoke all on function public.enqueue_focus_invoices() from public, anon, authenticated;
revoke all on function public.claim_focus_invoices(uuid, integer) from public, anon, authenticated;
grant execute on function public.enqueue_focus_invoices() to service_role;
grant execute on function public.claim_focus_invoices(uuid, integer) to service_role;
