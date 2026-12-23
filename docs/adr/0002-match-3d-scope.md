# ADR 0002: Web match broadcast in 3D

The `match_3d` remote flag offers the same viewer in Career, solo campaigns
(Manager and Cartola), Practice, Daily and Multiplayer on the web. The radio
opens first in every fixture. The 3D button loads the viewer and Three.js
on demand. `VITE_MATCH_3D=1` remains a local development shortcut. The remote
flag is off without a positive answer and keeps its decision for the page
load. Opt-out on the first read keeps 3D off for that load, including when
a positive QA override is stored. Switching the PostHog flag off disables 3D as clients refresh their
answers.

Both graphs of the composed website must include the same broadcast and flag
changes. For release, use the merged commit with this change as the reviewed
Play reference (`CAREER_BASELINE_SHA`). The Play graph still disables Career.

A production web cache with an off or missing 3D flag from before the
December 8 rollout may refresh once ahead of its normal 12-hour deadline.
This applies only to the remaining lifetime of those answers. The request
advances the existing shared timestamp before contacting PostHog. A failed
request follows the existing retry interval and opt-out skips the request.
The maximum extra volume is one request per affected returning browser under
the existing shared timestamp policy. The v3 cache, anonymous identity,
Career decision and saved campaigns use their existing keys.

The solo engine owns the score, events and Daily replay. In multiplayer the
room fixture owns the clock and events. The renderer has no authority over
either result. The radio feed remains available while the 3D scene animates.
WebGL failures and presentation timeouts return to radio and emit
`match_3d_fallback` with the mode and reason. A presentation timeout also says
which kind of moment was pending and whether the scene had just entered.
Returning to radio, leaving the broadcast or losing WebGL releases the renderer.
