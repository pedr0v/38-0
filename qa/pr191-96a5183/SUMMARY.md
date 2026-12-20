# QA evidence: PR #191 at 96a51834a190a02cb02ed6c9de589a2447b2c72b

Baseline: `main` at f2baf05bb0e75c12adf8386f2be5845ad3dff8b1. Both trees are production builds (`npm run build:graph`) served by `vite preview` on 127.0.0.1 (main :57421, PR :57422). They are built against a fake Supabase origin (`https://qa-supa.invalid`) that Playwright answers in-process (`harness/lib.mjs`). Every other host is aborted, so nothing reaches the official services. The only blocked request is the ad script.

Each run uses a fresh, isolated browser context. Shells are web 1366x900 and webapp 390x844 (touch, mobile). The accounts are invented: `qa-alpha-2332@example.com` (member) and `qa-bravo-2332@example.com` (free). The fake also answers the app's store-review address, for the `review-login` path.

Totals: 14 scenarios x 2 shells x 2 builds = 56 runs, all completed. `compare.txt` holds the text and state comparison and `pixdiff.txt` the pixel diff (RGB, over 0.3% flagged). Screenshots of every step are in `shots/<scenario>-<main|pr>-<shell>/` and the videos in `video/`.

## Login, logout and account switch

| Scenario | Result (web and webapp) |
|---|---|
| `switch`: sign in A (OTP), drawer, Perfil, player page, editor; sign out; sign in B; reload; sign out | Identical to main. A's name and member badge show while A is signed in. Nothing of A shows after the switch, and B is "GRÁTIS". The signed-out state is identical. No page errors. |
| `race`: A's profile answer is 4 s late; A signs out and B signs in before it lands | Identical to main: B's screen never shows A. |
| `review-ok` / `review-err500` / `review-notoken` (store-review code through `review-login`) | Identical to main: the sign-in succeeds, or shows the same "Não deu para confirmar agora…" message. |
| `nick-ok` / `nick-refused` / `nick-err500` / `nick-string` (`profile-name` from the multiplayer nickname editor) | Identical to main: "Nick atualizado.", "Esse nick já está em uso.", "Não consegui trocar o nick agora." (for the 500 and the non-object body). |

## Profile unavailable or malformed (account A)

| Profile answer | main | PR |
|---|---|---|
| 500 (`err500`) | usable, "GRÁTIS", switch to B fine | identical |
| no row (`missing`) | usable, identical | identical |
| non-object row (`string`, `number`) | usable; console `profile load failed: TypeError … 'in' operator`; Home shows the "VIRE MEMBRO DO 38-0" upsell slot | usable; console `profile unavailable: malformed-profile`; no upsell slot on Home, the same as the missing-profile path. This is the fail-open the PR describes. The drawer, Perfil and switch are identical. |
| object with wrong field types (`badtypes`, e.g. `display_name: 12345`) | "FALHA AO CARREGAR O JOGO" (`e?.trim is not a function`) | identical crash: pre-existing, not changed by this PR |

## Pixel diff

399 pairs, 13 over 0.3%:
- 6 are the Home upsell slot in `bad-string` / `bad-number` web: the expected difference above.
- 7 are drawer captures of the member card: its animated border gradient lands in a different frame. The content is the same; see the side-by-side check in the PR comment.

## Unit tests and lint at the PR head

- `npx vitest run tests/auth-isolation.test.tsx tests/account-delete-session.test.tsx`: 2 files, 49 tests passed.
- `npx eslint --no-cache src/auth.tsx` plus both test files: exit 0, no output.
- `src/auth.tsx` has no entry left in `eslint-suppressions.json`.
- CI run 50614955877 is green on this head.

## Not covered

- Google and Apple sign-in: they are redirects to the providers, and the PR does not touch them.
- Account deletion end to end in the browser: its error path is covered by the unit tests above.
- Native builds.
