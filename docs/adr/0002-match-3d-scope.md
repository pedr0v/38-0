# ADR 0002: Experimental 3D Manager broadcast

The 3D broadcast is independent of Career. It is off by default and requires
`VITE_MATCH_3D=1` in local development. Production remains on the existing
radio presentation. The opt-in viewer is limited to solo Manager matches,
excluding Daily and practice runs.

The viewer and Three.js are imported only where the enabled viewer renders.
The deterministic engine supplies the match result; the renderer presents it.
Renderer failure or a missing callback must return the match to its radio
clock within a bounded wait. Cleanup must release the WebGL context.

Career persistence and management are reviewed and tested in their own PR.
