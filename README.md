# QA evidence — PR #222 re-test, source at head c52d99450c357156f847548eea0553a5a6f8e181

Base compared: `main` cf185635eb1901d7a195dd644ba9d47e04325e3d.
Current PR head when published: e5034251680e12a69d45246204bf5d82e39f6e59 — the delta from c52d994 is test-only (`tests/dialog-focus-trap.test.tsx`, +49 lines); `src/` is identical.
Browsers: Playwright Chromium and WebKit. Shells: web 1366x900 (mouse click) and mobile 390x844 (touch tap).
Backend: in-process fake Supabase (`page.route` on an `.invalid` host); nothing pointed at official services.
Account: test fixture with no favorite club, so the FavoriteClubModal opens on Home.

Verdict: APPROVED WITH CAVEATS.

## videos/ (left = main, right = PR)
- `skip-tap-with-list-open-390-chromium_main-vs-pr.mp4`, `skip-tap-with-list-open-390-webkit_main-vs-pr.mp4` — type "Fla", tap the lead text, tap "Passar": both sides close the prompt and save the skip (was the blocking bug on 7d18ea3).
- `skip-no-match-390-webkit_main-vs-pr.mp4` — same with "zzz".
- `skip-after-escape-1366-webkit_main-vs-pr.mp4`, `skip-after-escape-390-webkit_main-vs-pr.mp4` — WebKit: type "Fla", Escape, press "Passar": both sides skip (was the WebKit bug on 7d18ea3).
- `fix-click-1366-chromium_main-vs-pr.mp4`, `fix-tap-390-webkit_main-vs-pr.mp4` — the fix itself: pressing lead / title / kicker / note keeps typing in the field (main loses it).

The yellow/white tag on each frame shows `document.activeElement`, the field value, list open/closed and modal open/closed, live.

## screens/
- `buttons/` — before / after / settled for skip, skipTyped (Escape first), skipOpen (list open + text press), skipNoMatch, both sides, all 4 combos.
- `favorite/` — lead press, label press and Passar on both sides.

## logs/
- `favorite/*.json` — step log of the FavoriteClubModal script: active element, field value, list, selection, modal; Tab x6 / Shift+Tab x6; console errors.
- `buttons/*.json` — "Passar"/"Escolher" scenarios: event trace, `set_favorite_club` calls, console errors.
- `regression/` — campaign sheet (#219/#220), nested call-up dialog, FreeDraftEntry (#215), QA page with the real hook and a nested layer (#220), ClubPicker Escape under another layer, FavoriteClubModal Escape; main vs PR outputs are identical line for line.

## harness/
`fav222.mjs`, `btn222.mjs`, `label222.mjs` (scenarios), `lib.mjs` (fake backend + launch), `dev.mjs` (Vite dev server), `focus.mjs`, `qa222.tsx`. Fixture data only.
