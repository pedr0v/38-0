-- Admin dashboard email lookup: resolve auth.users emails for an explicit id set (billing-relevant
-- profiles plus payment-attempt user ids) without enumerating the whole user table. Called by the
-- admin-members Edge Function with the service-role key. Follows the 0036 hardening pattern:
-- security definer with an empty search_path, a belt-and-braces service-role check in the body, and
-- execute revoked from every browser role.

create or replace function public.admin_user_emails(user_ids uuid[])
returns table (id uuid, email text, created_at timestamptz, last_sign_in_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select users.id, users.email::text, users.created_at, users.last_sign_in_at
  from auth.users users
  where coalesce(auth.role() = 'service_role', false) is true
    and users.id = any(coalesce(user_ids, '{}'::uuid[]))
$$;

revoke execute on function public.admin_user_emails(uuid[]) from public, anon, authenticated;
grant execute on function public.admin_user_emails(uuid[]) to service_role;
