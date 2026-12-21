# QA evidence: PR #213, head 8af64738c9f6c053f39e5d9ea36d157a52ea7d2e

Before/after comparison of `main` 5059be6 and the PR head on Vite dev servers (React StrictMode on), with a fake in-process Supabase (`qa-supa.invalid`, invented `example.com` accounts) and an isolated headless Chromium per run. Every other outside request was aborted. `main-*` files are the base, `pr-*` files the PR head. Each `.json` holds the focused element after every key press (`log`) next to the run's `.webm`.

| Folder | What |
| --- | --- |
| `ficha/` | Item 1 and 8: classic Home "Ficha da campanha" at 390 and 360 px. Tab/Shift+Tab walks with "Mais opções" folded and unfolded, Escape, focus back to the chip, then a click on text followed by Shift+Tab and Tab. |
| `sheets/` | Items 2, 4, 6: account drawer (free and member account), danger ConfirmSheet over the drawer, trial intro over the drawer opened from `/benefits` (Escape and "Voltar"). Mobile shell 390 px and desktop shell 1366 px. |
| `extra/` | Item 2: native back event with the drawer open and with the legal document open, notifications popover (Escape, click beside). Item 3: legal document Tab/Shift+Tab/Escape (native build). Item 8: click on plain text of the drawer, then Shift+Tab. |
| `onboarding/`, `favorite/`, `nested/`, `dialog/` | Item 5: regression of #212 (onboarding intro/invite with the account sheet over it, favorite club modal, nested dialog, common DialogOverlay with Escape, backdrop and close). |
| `harness/` | The scripts that produced the runs. |

Suite on the PR head: `npm run check` (tsc -b, vitest run): 570 test files passed, 3 skipped; 14536 tests passed, 41 skipped.
