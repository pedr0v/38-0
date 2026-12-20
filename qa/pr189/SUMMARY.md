# QA evidence: PR #189 at 7ff3eb57ae2738fad1eed503f52cc9eda76122eb

Baseline: `main` at 32bdfee1b5831348bc4b57663c074875045e9bb8 (current `origin/main`). Both trees are production builds served by `vite preview` on 127.0.0.1 (main :57311, PR :57312). They point at a disposable local Supabase stack with 26 seeded accounts `*@qa2309.example.com`. All hosts other than 127.0.0.1 are blocked, so no official service was reached (`official=0` in every run). Shells are web 1366x900 and webapp 390x844 (mobile, standalone display mode).

Each scenario ran the same Playwright script against both builds. Every step records the URL, the RPC calls with status, the visible text of `main`, page errors and console errors. `compare.txt` is the main-vs-PR diff after normalizing UUIDs, times, league names and league keys. Each scenario folder holds `main-*` and `pr-*` screenshots with `marks.json`. `video.webm` in the `pr-*` folders of the valid scenarios is the full PR run.

## Valid data (main vs PR)

| Scenario | What it covers | Result |
|---|---|---|
| ranking | Daily players/clubs x overall/monthly/weekly/daily, pagination, own row outside page 1 (#26 / #33), multiplayer season current + closed (previous season), divisions, Arena of the Day, weekend league, head-to-head (all periods, vs QA Rival 3 1 1 1 3-5), stats with every stat select, season end in the header (`SEASON 7 · UNTIL DEC 20 · SEASON 8 STARTS TOMORROW`), player link to the public profile by user key | 44 steps, identical text and RPCs on web and webapp |
| passport | Passport stamps, live competitions only | identical |
| profile | own profile, medals editor, patron frame without a medal (Royal Aurora), patron frame with a featured medal, medal as frame, member frame, bio + theme (Midnight) saved, visitor view after each save, public profile by slug, by user key, unknown slug | 14 steps; the only diff is the bio text, which contains the build name. Saved loadout in the DB is the same on both builds after every step |
| leagues | empty state, create, my leagues, public page by key, standings current/closed, visitor view, unknown key | only diffs are the league name and key |
| daily-home | attempts counter (`★ 2 attempts today`), Daily #188, duel result RPCs | identical |

Pixel diff (threshold 0.3%) of every valid-data screenshot: 0 differing images for ranking, passport, profile and daily-home. In leagues, only the name length differs ("QA LEAGUE MAIN WEBAPP" wraps at 390).

Page errors: none in any valid-data run on either build.

## Malformed RPC answers

Bodies injected per RPC: `list` = `[null, "junk", 7, {rank: 1, user_id: null, display_name: "Row with nulls"}]`, `object` = `{"unexpected": true}`, `string` = `"not json rows"`.

| Surface | main 32bdfee | PR 7ff3eb5 |
|---|---|---|
| daily, leagues, profile (all bodies) | empty/fallback states | identical to main |
| ranking object/string | empty states | identical to main |
| passport list/object/string | "Passport unavailable right now" (TypeError) | blank passport, `0 OF 60 STAMPS` |
| medals list/object/string | `/medals`: "COULD NOT LOAD PROFILE" | editor opens; object/string give no medals; list shows one "Multiplayer medal" from the partial record (non-records skipped) |
| ranking list | "LEADERBOARD UNAVAILABLE" | one row "Row with nulls" on landing/season/closed/arena; head-to-head crashes the app (see below) |

Probes (web), body injected into one RPC:

| Probe | main | PR |
|---|---|---|
| h2h nulls-only `[{rank:1,user_id:null,...}]` | app crash ("FAILED TO LOAD THE GAME", TypeError `toLocaleString`) | same crash |
| h2h `[null, ...real rows]` | unavailable | real record vs QA Rival |
| season nulls-only | junk row "Row with nulls" | same |
| season `[null, ...real rows]` | unavailable | real rows |

The head-to-head crash on a record without numeric fields exists on main too. The PR keeps partial records (as its description says), so the mixed list body now reaches it where main showed "unavailable".

## Not covered

- Daily score submission end to end: the submit function replays the game on the server and needs a replay pool, not available locally. The PR change there is type-only and covered by `dailyLeaderboard` unit tests.
- Arena of the Day had no local rows; only empty and malformed states were exercised.
- Previous season used the same injected valid fixture on both builds (local season closure returns 409).
- Webapp full-page screenshots capture only the viewport (inner scroll container); text dumps and videos cover the rest.

## Unit tests at the PR head

`npx vitest run` on `rpc-answer-boundary`, `dailyLeaderboard` and `competition-launch`: 3 files, 90 tests passed. The full suite is covered by CI run 50594139929 on the same head.

`harness/` holds the scripts. Keys are read at runtime from a local file that is not included; passwords are for the disposable local stack only.
