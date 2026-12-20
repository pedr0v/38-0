# QA evidence: PR #187 at 534ad6c94539067630deb1f3e3d0e253ea6ca1fd

Baseline: `main` at 8a3dae29a57df5eaeb28969ffc55b3eaa7fa7c2a. Both trees are production builds (`npm run build:graph`) served by `vite preview` on 127.0.0.1. They point at a disposable local Supabase stack (auth and REST on, edge runtime off). All hosts other than 127.0.0.1 are blocked, so no official service was reached (`official` = 0 in every `result.json`). Test accounts are `*@qa2290.example.com`. Shells are web 1366x900 and webapp 390x844 (mobile, standalone display mode).

Each scenario ran the same Playwright script against both builds. Every step records the following:

- `history.pushState`/`replaceState` calls
- `<html lang>` and title writes
- localStorage set/remove counts per key
- REST, function and auth requests per account (A/B/anon)
- console errors, page errors and the localStorage keys

`compare.txt` is the main-vs-PR diff after relabeling user ids. It ignores PostHog/lswt keys, `38-0:flags:exposure:v1`, `duel-result` cache keys and the `/auth/v1/health` probe, which all depend on timing.

## Result per scenario (main vs PR)

| Scenario | What it checks | web | webapp |
|---|---|---|---|
| boot-home | cold `/`: history, lang/title, storage | identical | identical |
| boot-deep | cold `/trophies`: Home entry under it, Back lands on Home | identical | identical |
| boot-lang | cold `/` with a pt browser | identical | identical |
| boot-restore | cold `/play` with a saved game: restored once | identical | identical |
| auth-lang | sign in A, pick es then pt, sign out: no boot effect or restore re-runs, one lang write per pick | identical | identical |
| checkout-paid | `?paid=1` with pending Asaas keys, reconcile forced to 500, payment then lands | access granted (MEMBER) on both; same flow | same |
| checkout-unpaid | `?paid=1`, never paid, full poll (75 s) | 5 reconcile + 7 profile reads on both | 5 reconcile on both |
| checkout-account | `?account=1`, full poll window (65 s) | identical | timing only |
| checkout-switch | `?account=1`, then account B signs in | A's poll stops: no A reads after the switch on both | same |
| checkout-wait | anon `?account=1`, then A signs in | identical | identical |
| career | visitor club, draft, round 1, sign in A (adoption), reload resume, straight to the end, sign out, B, A again | identical (run c5); the r1 run differs only in the number of season saves during a random match | identical |

Some differences in `compare.txt` are only timing: request counts captured mid-poll, and the `?play=world-cup` landing at the 4.5 s snapshot. Repeated runs show they vary within the same build. For example, `repeats/checkout-paid-*` gives reconcile calls at the 12 s snapshot of main 3/2/1 and PR 3/1/2, and `repeats/checkout-switch-*-s2` shows main = PR. Final counts (`checkout-unpaid` poll-done) are equal.

Career storage per owner, both builds:

- The visitor career moves to `38-0:career:user:<A>` on sign-in.
- Account B gets the empty create form and no career key of its own.
- A again sees "Season 1 in progress · 38 matches played" (`career/*/11-A-again.png`).

Page errors: none in any run. Console errors appear on both builds and come from the local setup only: multiplayer API at :9 refused, edge functions 503, blocked hosts, and the forced 500 on asaas-reconcile.

Unit tests at the PR head: `npx vitest run tests/app-effect-runs.test.tsx tests/career-app.test.tsx` gives 2 files and 65 tests passed. `npx eslint src/App.tsx` is clean, and `src/App.tsx` has 0 `eslint-disable` (main has 10).
