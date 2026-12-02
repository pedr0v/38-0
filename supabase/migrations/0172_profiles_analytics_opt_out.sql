-- The "do not send usage statistics" choice also covers the PostHog events the server sends about
-- an account (membership_activated/renewed/ended, division_changed).
--
-- The choice is made on the privacy pages and lives in the browser (localStorage flag
-- 38-0:analytics:opt-out:v1), which the server never sees. The signed-in client copies it into
-- profiles.analytics_opt_out through the caller-scoped RPC below (src/analyticsOptOutSync.ts), and
-- every server send reads the column first: supabase/functions/_shared/posthog.ts skips an account
-- unless its row was read and says false. A failed or slow read sends nothing (fail-closed).
--
-- The only browser write path is set_analytics_opt_out, and only for the caller's own row: browser
-- roles hold no INSERT (0036) and no UPDATE (0169) on profiles, and profiles has no INSERT or
-- UPDATE policy. The read-own SELECT policy (0001) lets the owner read the column and nobody
-- else's row. No trigger on profiles fires for this column: they all watch named columns (paid,
-- paid_until, member_since, ...), and the RPC skips the write when the value does not change.
--
-- A NOT NULL column with a constant default does not rewrite the table (PostgreSQL 11+).

alter table public.profiles
  add column if not exists analytics_opt_out boolean not null default false;

comment on column public.profiles.analytics_opt_out is
  'The player chose "do not send usage statistics": the server sends no PostHog event about this account. Written by set_analytics_opt_out (caller only), read by the edge functions (service_role).';

create or replace function public.set_analytics_opt_out(p_opt_out boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'analytics-opt-out-auth-required' using errcode = '42501';
  end if;
  if p_opt_out is null then
    raise exception 'analytics-opt-out-invalid' using errcode = '22023';
  end if;
  update public.profiles
     set analytics_opt_out = p_opt_out
   where id = v_user
     and analytics_opt_out is distinct from p_opt_out;
  if found then
    return true;
  end if;
  -- Unchanged, or an account without a profile row (the auth.users trigger creates it at sign-up).
  -- False only in the second case: the server has nothing to read for it and sends nothing.
  return exists (select 1 from public.profiles where id = v_user);
end;
$$;

revoke execute on function public.set_analytics_opt_out(boolean) from public, anon;
grant execute on function public.set_analytics_opt_out(boolean) to authenticated;
