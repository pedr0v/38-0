# ADR 0002: Experimental 3D Manager broadcast

The 3D broadcast is independent of Career. It is off by default and follows
the `match_3d` remote flag, with `VITE_MATCH_3D=1` as a local development
shortcut. The PostHog rule controls rollout by platform and environment. The
local QA override still works. The viewer is limited to solo Manager matches,
excluding Daily and practice runs.

For a composed release with this feature, use a reviewed Play reference that
contains both the `match_3d` gate and the v3 flags cache. The startup module
and the Play entry share the request timestamp through that cache. The
first reviewed main commit containing both changes can supply both builds:
the composer builds the Play reference separately with Career disabled.

The viewer and Three.js are imported only where the enabled viewer renders.
The deterministic engine supplies the match result; the renderer presents it.
Renderer failure or a missing callback must return the match to its radio
clock within a bounded wait. Cleanup must release the WebGL context.

Career persistence and management are reviewed and tested in their own PR.
