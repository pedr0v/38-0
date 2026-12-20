# QA evidence: PR #188 (head e1462c1e83b5a5928355457b4f11ff5beef2902c) vs main 8a3dae2

Both sides were built with `npm run build:graph` (Asaas, Woovi and Woovi recurring flags on) and served with `vite preview` on 127.0.0.1.
Playwright (Chromium) drove each flow on main and on the PR at 1366x900 (web) and 390x844 (webapp, phone shell).
Supabase, the edge functions and the hosted checkout page were local fakes inside Playwright; every other origin was blocked. No request reached any official service and nothing was charged.

Layout: `<scenario>/<web|webapp>/<main|pr>/` holds the screenshots, `summary.json` (edge function calls, RPCs, analytics events from `?analytics_debug`, storage writes, console errors) and, for drawer, poll, sub and oauth-plan, `flow.webm`.
`compare.json` holds the main vs PR comparison per scenario.

| Scenario | What it does |
| --- | --- |
| drawer | Open account drawer, switch tab, close, reopen; pick monthly card plan on /benefits, hosted checkout opens; come back, drawer recovers the pending payment until it is paid |
| pix | One-off PIX, then PIX Automático inline in the drawer |
| poll | Pending Asaas checkout in session: open drawer (poll runs), close, wait 40 s, reopen |
| sub | /assinatura as a pix-once member 10 days from expiry: PIX Automático offer, CTA, close, reload |
| renew | /assinatura?renew=auto, then reload |
| oauth-intent / oauth-plan | Return from OAuth (`?code=`) with a stored checkout intent / plan request |
| trial | Member trial promo active: device arm draw, claim, experiment exposure |

Result: all 16 runs give the same edge function calls, RPCs, analytics event sequence, storage writes and outcome on main and PR, with zero console errors.
43 of 46 screenshots are pixel-identical; the other 3 differ only in a running countdown clock or the pulse frame of the "waiting for the bank" dot.
