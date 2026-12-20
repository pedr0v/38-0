# QA evidence: PR #189 at 7b5eae9f6471b81b7ef5ddbb70c5d6edaf2eb83e

This is a short re-test of the caveats from the first QA round (head 7ff3eb5, `qa/evidence-pr189-7ff3eb5`), plus the happy path of every screen.

Baseline: `main` at a3ad74ee2db1834d79e025c1c9d98b016f02ee82. Both trees are production builds served by `vite preview` on 127.0.0.1 (main :57411, PR :57412). They point at a disposable local Supabase stack with 26 seeded accounts `*@qa2324.example.com`. All hosts other than 127.0.0.1 are blocked, so `official=0` in every run. Shells are web 1366x900 and webapp 390x844. The scripts are the same as in the first round, with extra probes. Malformed bodies are injected with Playwright `route.fulfill` on the RPC.

## Partial and mixed bodies (the caveats)

`PARTIAL` = `{rank: 1, user_id: null, display_name: "Row with nulls"}`, mixed = `[null, "junk", 7, PARTIAL]`. Results are the same on web and webapp.

| Probe | main a3ad74e | PR 7b5eae9 |
|---|---|---|
| head-to-head `[PARTIAL]` | app crash, "FAILED TO LOAD THE GAME" | "unavailable", app keeps running |
| head-to-head mixed | unavailable | unavailable |
| head-to-head `[null, ...real]` | unavailable | real record vs QA Rival |
| season `[PARTIAL]` | junk row "Row with nulls" | unavailable |
| season mixed | unavailable | unavailable |
| season `[...real, PARTIAL]` | real rows + junk "Row with nulls" | real rows only |
| season `[null, ...real]` | unavailable | real rows |
| medals `[PARTIAL]` | editor opens with a "Multiplayer medal" | "COULD NOT LOAD PROFILE", editor does not open |
| medals mixed | COULD NOT LOAD PROFILE | COULD NOT LOAD PROFILE |
| medals `[...real, PARTIAL]` | real medals + junk "Multiplayer medal" | real medals only |
| passport `[PARTIAL]` | junk page "01 COMPETITION", "0 OF 3 STAMPS" | "Passport unavailable right now" |
| passport mixed | unavailable | unavailable |
| passport `[...real, PARTIAL]` | "6 OF 63 STAMPS" (junk page counted) | "6 OF 60 STAMPS" |

## Malformed bodies on every RPC of a surface (`malformed-*`)

Bodies: list = mixed above, object = `{"unexpected": true}`, string = `"not json rows"`.

- Ranking list: main and PR show "LEADERBOARD UNAVAILABLE" on every board, head-to-head included. Text and pixels are identical (34 steps per shell).
- Ranking object/string: main and PR show the same empty boards ("No …" / "waiting for its first …"), not "unavailable". The text and pixels are identical. The PR keeps main's behavior here: a non-list body stays an empty board.
- Passport list/object/string: "Passport unavailable right now" on both.
- Medals list/object/string: "COULD NOT LOAD PROFILE" on `/medals` on both; the editor does not open.

## Happy path (valid data)

ranking (44 steps), passport, profile/medals editor (14 steps: patron frame with and without a medal, medal frame, member frame, bio + theme saved, visitor view, public profile by slug and user key), leagues and daily-home: the text and RPCs match main on both shells. The only differences are:

- test-data names (bio text, league name/key);
- `friend_presence_heartbeat` / `league_invites_list` polls landing in a different step.

Pixel diff (>0.3%): 0 images for ranking, passport, daily-home and profile web. Leagues differs by the league name wrap. Profile webapp has 3 full-page captures with a stitching offset of the inner scroll container. The content is the same (checked side by side).

No page errors in any PR run.

## Unit tests at the PR head

`npx vitest run` on rpc-answer-boundary, ranking-screen, multiplayer-patron-medal-combo, app-shell-passaporte, competition-launch and dailyLeaderboard: 6 files, 224 tests passed. CI run 50608080375 is green on this head.

## Not covered

Same as the first round: Daily score submission end to end (server replay), Arena of the Day with real rows, and previous season from an injected valid fixture (identical on both builds).
