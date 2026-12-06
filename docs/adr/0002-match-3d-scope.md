# ADR 0002: Experimental 3D Manager broadcast

The experimental pitch follows the radio clock and the match engine's published
play events. It reads the active formation and lineup for solo Manager matches.
It supports goal replay while the radio continues running. An unavailable
module or WebGL context leaves the radio broadcast visible and in control.

Enable the pitch in local development with `VITE_MATCH_3D=1 npm run dev`.
Production bundles, Daily, and practice use the radio presentation.

The 3D Manager broadcast originated in Vitor's prototype ([PR #9](https://github.com/pedr0v/38-0/pull/9)).
