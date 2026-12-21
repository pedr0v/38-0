# QA evidence — PR #220 (dialog focus trap: WebKit Tab / text press)

- PR head tested: `2c4972c50c668d90957ea697959f03d236454436`
- Base compared: `main` 9839d43
- Browsers: Playwright Chromium and WebKit (desktop 1366 click, mobile 390 tap). Not a physical iPhone / iOS Safari.
- Backend: a fake Supabase answered inside Playwright routes (accounts on example.com); every other non-localhost request is aborted.

## Layout
- `videos/` — side-by-side recordings, **main on the left, PR on the right**. An on-page overlay prints `document.activeElement` at every step.
- `screens/<surface>/` — per-step screenshots (`main-*` / `pr-*`, `web` = 1366, `mobile` = 390).
- `logs/<surface>/*.json` — the `activeElement` trail per step, tabindex reads, Tab/Escape listener counts, console errors.
- `logs/console-summaries/` — runner status files; `logs/npm-run-check-pr.txt` — full suite on the PR head.
- `harness/` — the scripts used (local paths replaced by placeholders). `qa220.tsx` is a QA-only page mounting a panel without its own tabindex on the real `useDialogFocusTrap`, with a real `DialogOverlay` on top (`?sc=stack` / `?sc=held`).

## Surfaces
- `ficha` — Home campaign sheet (title / "Mais opções" press, Tab x4, Shift+Tab x4, Escape / close to opener).
- `favorite` — FavoriteClubModal.
- `fde` — FreeDraftEntry DialogOverlay.
- `nested` — World Cup call-up with the position chooser on top.
- `page` — QA page: lower panel + top layer (nested-layer tabindex check).
- `sheet` — #219 dim-press regression.
