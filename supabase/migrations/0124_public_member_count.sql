-- Public member count for the social-proof line on the membership page ("N membros no clube").
--
-- The function returns one number and no row data, so anon and authenticated can call it.
-- The client keeps the value in localStorage for one hour.
--
-- public.is_member() (0102_canonical_membership_and_billing_events.sql) is the only definition
-- of an active member. A one-time PIX member keeps paid = true after paid_until passes, so a
-- plain "where paid" filter would also count expired members.

begin;

create or replace function public.public_member_count()
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::integer
  from public.profiles
  where public.is_member(profiles);
$$;

revoke execute on function public.public_member_count() from public;
grant execute on function public.public_member_count() to anon, authenticated;

commit;
