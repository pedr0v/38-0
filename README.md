# QA evidence — PR #222 at head 7d18ea375974a1d3acbefc8a855cf99aee3ab2e8

Base compared: `main` cf185635eb1901d7a195dd644ba9d47e04325e3d (same `src` tree as production).
Browsers: Playwright Chromium and WebKit. Shells: web 1366x900 (mouse click) and mobile 390x844 (touch tap).
Backend: in-process fake Supabase (`page.route` on an `.invalid` host); nothing pointed at official services.
Account: test fixture with no favorite club, so the FavoriteClubModal opens on Home.

Verdict: REJECTED (regression on "Skip"/"Passar" when the club list is open).

## videos/ (left = main, right = PR)
- `fix-click-1366-chromium_main-vs-pr.mp4`, `fix-tap-390-webkit_main-vs-pr.mp4` — the fix: pressing lead text / title / note keeps focus in the field and typing lands (main loses it).
- `bug-skip-tap-with-list-open-390-chromium_main-vs-pr.mp4` — type "Fla", tap lead text, tap "Passar": main skips; PR keeps the list open, the tap lands on "Flamengo" and the modal stays.
- `bug-skip-no-match-390-webkit_main-vs-pr.mp4` — same with "zzz": PR tap lands on "No club found".
- `bug-skip-after-escape-1366-webkit_main-vs-pr.mp4` — WebKit only: type "Fla", Escape (list closed), click "Passar": PR refocuses the field on mousedown, list reopens and swallows the click.

## screens/
- `fix/` — lead press and lead-from-skip on both sides, drag-selection test (main selects text, PR does not), list state after a lead press.
- `bug/` — before / after / settled for the three bug scenarios on both sides.

## logs/
- `logs/*.json` — FavoriteClubModal step log: `document.activeElement`, field value, list open, selection and modal state after every step; Tab x6 / Shift+Tab x6; console errors.
- `logs/buttons/*.json` — "Passar"/"Escolher" scenarios: skip, skipTyped, skipOpen, skipNoMatch, choose; element hit by the press, event trace, `set_favorite_club` calls.

## harness/
`fav222.mjs`, `btn222.mjs` (scenarios), `lib.mjs` (fake backend + launch), `dev.mjs` (Vite dev server). Fixture data only.
