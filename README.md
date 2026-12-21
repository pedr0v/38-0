# QA evidence: PR #215 (dialog backdrop focus)

PR head `ddb60784de325ac462d88156d93f72a176df08a0`, compared with main `263c00304aaf73500f42b19eda54ca950093446d`.
Vite dev servers (React StrictMode on), classic Home (flags `desktop_shell` and `mobile_web_shell` off) unless noted,
fake Supabase answered in-process by the harness, invented accounts on example.com, one isolated browser context per run.
Every request to any host other than 127.0.0.1 and the fake was aborted and recorded.

- `free-draft-entry/`: FreeDraftEntry (DialogOverlay). Web 1366x900 with mouse, webapp 390x844 with touch (Chromium), plus 390 touch in Playwright WebKit (`*-webkit*`).
  Visitor (pitch text) and a Patrono account `P` (competition/formation selects). Each JSON step logs `document.activeElement` after open, after the action, focusin/focusout events and the next Tab stop.
- `favorite-club/`: FavoriteClubModal, focus in the club field / on "Passar", presses on three backdrop points, typing after the press.
- `nested-callup/`: World Cup call-up draft (closeOnBackdrop false) with the position chooser on top (web 1366).
- `sheets-213/`: #213 sheets (Ficha, account drawer, ConfirmSheet, legal panel) closed from the backdrop and with Escape.
- `logs/`: one-line-per-step summaries. `harness/`: the scripts.
