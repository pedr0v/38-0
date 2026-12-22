# Contributing to 38–0

Issues, pull requests, commits, reviews and replies are written in English.

## Before you open a pull request

1. Work on a branch and open the pull request against `main`. Nobody pushes to
   `main`.
2. Run `npm run check` (`tsc -b` and the Vitest suite) and `npm run lint`. Both
   must pass.
3. A change of behavior comes with a test. A new mode, a knockout rule, a draft
   change or a difficulty tweak extends the invariants of `tests/engine.test.ts`.
4. A change to an Edge Function also runs `npm run functions:check` and the
   behavior suites of the `functions` job in `.github/workflows/ci.yml`. A change
   to a migration also runs `npm run db:verify`, on a disposable local Supabase
   stack.
5. A migration keeps the code deployed before it working, because a rollback of
   the deploy runs that code on the new database. Removing or reshaping what the
   code reads (dropping a column, table, function, sequence or domain, renaming,
   changing a column type, the arguments of an RPC (their types, their names or a
   default that goes away) or the columns it returns, `SET NOT NULL` without a
   default), also inside a `DO` block (its body in `$$`
   or in a string) and in the SQL text an `EXECUTE` there runs, ships in three
   pull requests: expand (add the new shape next to the old one), migrate (move
   the code off the old object and deploy it), then contract, in a migration of
   its own with the line
   `-- contract: expand=<the expand migration>.sql unused-since=#<the pull request in production that stopped using it>`
   as a comment line of its own, outside any `DO` block or function body.
   `npm run db:verify` refuses a contraction without it. In an `EXECUTE` it reads
   strings (also one continued on the next line), `||`, `format()`, `concat()` and
   `quote_ident()`, not a text kept in a variable or returned by another function,
   so write the DDL in the `EXECUTE`. Text it does not know, joined with `||` or
   `%s`, may hold another statement: it then prints a warning with the file and
   line and does not fail, so check that `EXECUTE` by hand. Pass a name with `%I`
   or `quote_ident()` and a value with `%L` or `quote_literal()`, which cannot add
   a statement and give no warning where a name or a value goes. They do not
   protect text inside another string (`'rows of %I'`, or a body in `$$`), and the
   check does not warn there: build the whole value first, as in
   `format('comment on table %I is %L', t, 'rows of ' || t)`. An object whose
   name is known only when the migration runs does not count as created by it,
   so give a scratch table a literal name.
   The check also refuses a marker whose `unused-since=` pull request is not
   merged in the `main` the change starts from: one that does not exist, one
   still open, or the change itself. It reads this from the git history, so in a
   shallow clone, or for a pull request of another repository, it prints a
   warning and does not fail. Whether that pull request reached production, and
   whether it is the one that stopped using the object, stays with the review.
   A function dropped or renamed and then created again under its old name with
   the same argument types and names, later in the same migration, keeps its
   callers working and is not a contraction, as long as it keeps every default
   (a new one is fine) and the shape of what it returns: the same `RETURNS`, or a
   `RETURNS TABLE` that only adds columns. A changed return
   type is a contraction. The migrations listed in
   `scripts/migration-contraction-baseline.json` predate the rule; never add to
   that list.
6. Say in the pull request what changed and which commands you ran, with their
   results.

The [README](README.md) lists what each check needs.

## Rules of the code

- Do not copy logic. Before you add a banner, a score formatter, a branch for one
  mode or a helper for the user's side of a match, look for the one that exists
  and share it.
- The client and the server run the same engine. A change to the order in which
  the seed is consumed, to the draft flow or to how an opponent is built goes to
  `src/` and to `supabase/functions/_shared/engineBundle.entry.ts` together, with
  a replay parity test, and the bundle is rebuilt with
  `node scripts/build-engine-bundle.mjs`.
- Leave the squads, the catalog ids, the engine fingerprint and the replay pins
  alone unless the pull request is about them.
- Verification and billing fail open. A score is rejected only on a complete,
  deterministic proof that it is fake; an approved payment always becomes
  access. A path that refuses something logs why.
- No credential and no personal data of a player goes into code, a fixture, a
  log, a pull request or CI. Tests use made-up accounts.

## Nothing here deploys

Do not deploy from this repository, and do not add a workflow that does: no
database push, no Edge Function or Worker deploy, no site deploy, no storage
upload, no OTA bundle, no store build. The official releases are made by the
maintainers, outside GitHub, from a reviewed commit of `main`. The credentials
of the official services are not in GitHub, in Actions secrets or in any cache.

CI runs on GitHub-hosted runners, with a read-only token and no secrets. A pull
request from a fork runs the same jobs with the same read-only token, after a
maintainer approves the run. No workflow uses `pull_request_target`.

Maintainers review a pull request from a fork by its diff and its CI result.
They do not check it out or run it on a machine that holds credentials.

## Agents

Part of the team are AI agents that work through the owner's account. A comment
written by an agent starts with its role in bold: **Dev Agent:**, **Review
Agent:**, **QA Agent:** or **Lead Agent:**. Review and QA name the exact commit
they tested. Only the lead merges, after review, QA and the required checks.
