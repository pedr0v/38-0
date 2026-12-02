# Supabase

SQL migrations live in `migrations/` and run in file-name order. `npm run db:verify` applies
every migration to an empty PostgreSQL 17 and then runs the SQL tests in `tests/`
(`smoke.sql` first). A pull request never applies a migration to the official database: see
"No credentials, no deploys" in `AGENTS.md`.

## Grants convention

Supabase's default privileges used to give `anon` and `authenticated` EXECUTE on every new
function and ALL on every new table in `public`, and `revoke ... from public` does not remove
those grants. Since `0171_default_privileges_for_new_objects.sql`, the defaults of role
`postgres` (the role migrations run as) are closed:

| Created by a migration | anon | authenticated | service_role |
|---|---|---|---|
| Function in `public` | no EXECUTE | no EXECUTE | EXECUTE |
| Table, view or materialized view in `public` | SELECT, INSERT, UPDATE, DELETE, MAINTAIN | SELECT, INSERT, UPDATE, DELETE, MAINTAIN | ALL |

PUBLIC gets no EXECUTE on a new function in any schema, and anon and authenticated never get
TRUNCATE, REFERENCES or TRIGGER on a relation in `public`: 0171 also revoked those three from
every relation that already existed. Functions that existed before 0171 keep their grants, and
existing relations keep their other privileges. The SQL editor of the dashboard runs as
`postgres` too, so a function created there by hand also starts closed and needs the same
explicit grant.

Rules for every migration:

1. **A function meant for the client needs an explicit grant** next to its definition:
   `grant execute on function public.f(<args>) to authenticated;` for signed-in players
   (Supabase anonymous sessions are `authenticated` too), or `to anon, authenticated` when a
   logged-out visitor calls it. Without the grant the client gets 42501 (permission denied).
   Grant `anon` only when a logged-out caller needs it.
2. **A server-only function still states its ACL**: `grant execute ... to service_role;`, or
   `revoke all on function ... from public, anon, authenticated;` for a trigger function (a
   trigger fires without checking EXECUTE).
3. **Only `create or replace` with the same argument types keeps the ACL.** A function is its
   schema, name and argument types. `drop function` + `create function`, a `create or replace`
   with other argument types (an overload, which PostgREST may pick for the same `.rpc` name) and
   a function created under a name that `alter function ... rename to` freed are new functions:
   they start from the defaults above, so repeat every grant the old one had. A rename takes the
   ACL along to the new name.
4. **A function that an RLS or Realtime policy calls needs EXECUTE for the policy's roles**: the
   policy runs it as the querying role. The same holds for a function that a view, a column
   default or a check constraint calls, for every role that reads or writes through it. Never
   revoke it from those roles.
5. **A new table** gets RLS on, `revoke all on public.t from public, anon, authenticated;`, then
   only the grants and policies the client needs. RLS is what guards the SELECT, INSERT, UPDATE
   and DELETE that the defaults still give. The identity or serial sequence of a server-only
   table needs its own `revoke all on sequence ...` (see 0033).
6. **Revoke migrations** use no CASCADE, guard objects that another branch may drop with
   `to_regprocedure`, and never revoke what `src/`, an Edge Function with the user's JWT, a
   policy or a shipped native bundle still calls.
7. Never change the default privileges of `supabase_admin`: they belong to the platform.
8. **Name the schema** of every function a migration creates, drops, grants or revokes
   (`public.f`). A bare `f` lands wherever the `search_path` of the session points.

## What the checks enforce

`supabase/tests/smoke.sql` (run by `npm run db:verify`) fails when:

- a SECURITY DEFINER function in `public` is executable by `anon` outside allowlist 1, or by
  `authenticated` outside allowlist 2. A new row needs the reason and the caller that requires
  it (`src/` file, Edge Function, policy or old native bundle);
- a row of allowlist 1 or 2 names a function that is gone or that its role can no longer
  execute. Remove the row in the migration's PR when the function goes on purpose;
- `anon` or `authenticated` hold DELETE on a `public` relation outside allowlist 3 (empty), or
  TRUNCATE, REFERENCES or TRIGGER on any `public` relation (no allowlist);
- a policy calls a function that one of its roles cannot execute. Views, column defaults and
  check constraints are not checked;
- a function or table created during the test is not closed as in the table above.

`tests/grants-posture.test.ts` (run by `npm run check`) replays, in file order, every
`create function`, `drop function`, `grant ... on function`, `revoke ... on function` and
`alter function ... rename to` of the migrations. It tracks each function by its signature
(schema, name and argument types, spelled as `oidvectortypes()` prints them, as in the
allowlists), and fails when:

- a row of allowlist 1 or 2 is not left with an explicit `grant execute ... to anon` or
  `... to authenticated`;
- a function that `src/` calls, in any overload, is not left with an explicit
  `grant execute ... to authenticated` (Supabase anonymous sessions are `authenticated` too).
  The names come from every `.rpc('f')` and from the wrappers that pass a name to a
  `.rpc(<variable>)`; a new `.rpc(<variable>)` call site fails until the test lists its wrapper.
  The only exception is `referral_begin_signup`, granted to `anon` alone (0137), which needs that
  grant instead;
- a function that a migration from 0171 on creates (a new name, a new argument list, or a
  re-create after a drop or a rename) is not followed by a grant or revoke on that signature in
  the same file, or one of those migrations names a function without its schema.

From 0171 on, the replay starts each of those new functions with no role, as the database does.
A `revoke all ... from public` alone therefore leaves a new client function closed, and the test
fails. The test reads the SQL text only: a statement that a migration builds at run time
(`execute '...'`) is not replayed.
