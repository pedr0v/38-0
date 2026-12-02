-- Align two grants with what earlier migrations meant to enforce.
--
-- Supabase's default privileges (role postgres, schema public) grant EXECUTE on every new
-- function and ALL on every new table to anon, authenticated and service_role explicitly.
-- `revoke ... from public` does not touch those explicit grants, and a column-level revoke
-- does not touch a table-level grant. Idempotent; safe to run before or after 0165-0168.

-- 0080/0083/0084 granted multiplayer_daily_status to authenticated only and revoked it from
-- public, but anon kept the default EXECUTE. The function returns no row without auth.uid(),
-- and the client only calls it for registered users (Multiplayer.tsx checks auth.isRegistered).
revoke execute on function public.multiplayer_daily_status(text) from anon;

-- profiles has RLS with a read-own SELECT policy and no UPDATE policy: every write goes through
-- service_role edge functions or SECURITY DEFINER RPCs (profile_name, club_update, ...). The
-- table-level UPDATE that anon and authenticated still held made the column revokes in 0122
-- (native_subscription_purchased_at) and 0145 (club_identity) no-ops. Revoking the table
-- privilege also drops any column-level UPDATE grant, so neither role can update any column.
revoke update on table public.profiles from anon, authenticated;
