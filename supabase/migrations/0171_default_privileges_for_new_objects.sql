-- Objects that migrations create from here on start closed to anon and authenticated.
--
-- Convention: every new function meant for the client needs an explicit grant next to its
-- definition, because from this migration on a new function in public is executable only by its
-- owner (postgres) and service_role:
--   grant execute on function public.f(<args>) to authenticated;        -- signed-in players
--   grant execute on function public.f(<args>) to anon, authenticated;  -- logged-out visitors too
-- Without it the client gets 42501 (permission denied). The same holds when a migration drops and
-- re-creates a function, or adds an overload (`create or replace` with other argument types): the
-- new function starts from these defaults, not from the old ACL. Only `create or replace` with the
-- same argument types keeps the ACL. A function that an RLS or Realtime policy calls needs EXECUTE
-- for the roles of that policy. The full convention is in supabase/README.md;
-- supabase/tests/smoke.sql and tests/grants-posture.test.ts enforce it.
--
-- Why: Supabase's default privileges for role postgres in schema public grant EXECUTE on every new
-- function and ALL on every new table to anon, authenticated and service_role, and PostgreSQL
-- grants EXECUTE on every new function to PUBLIC. `revoke ... from public` does not remove the
-- role grants, which is how the grants that 0169 and 0170 revoke got there.
--
-- Scope: only the defaults of role postgres. Migrations run as postgres and every object in public
-- belongs to it. A role can always change its own default privileges, so this needs no superuser
-- (checked on the local Supabase image, where postgres is not a superuser either, as in the hosted
-- project). The defaults of supabase_admin are the platform's and stay as they are.
--
-- New tables keep SELECT, INSERT, UPDATE and DELETE (and MAINTAIN) for anon and authenticated by
-- default: RLS is the guard there. Only TRUNCATE (which ignores RLS), REFERENCES and TRIGGER go,
-- from the defaults and from every relation that public already has. PostgREST exposes none of
-- the three.
--
-- Only default privileges and revokes: no grant, no CASCADE. Existing functions keep their ACL.

-- New functions in public: no EXECUTE for anon or authenticated. service_role keeps it.
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated;

-- New functions in any schema: no EXECUTE for PUBLIC (PostgreSQL's built-in default).
alter default privileges for role postgres
  revoke execute on functions from public;

-- New tables, views and materialized views in public: no TRUNCATE, REFERENCES or TRIGGER for anon
-- or authenticated.
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;

-- Every table, view and materialized view that public already has. SELECT, INSERT, UPDATE and
-- DELETE stay as they are.
revoke truncate, references, trigger on all tables in schema public from anon, authenticated;
