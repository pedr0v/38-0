# ADR 0001: Local Manager Career

- **Status:** Development prototype, pending review and QA
- **Date:** 2026-12-04

Career adds persistent club management across seasons using the existing
deterministic match engine and catalog. Its controller and screens are loaded
only when the development feature flag is enabled. Release enablement is a
separate decision.

Career state, player draft and active season use account-scoped storage that
is separate from the regular campaign and draft slots. Missing or inconsistent
progress must be reported; it must not silently restart a season while keeping
its rewards. Anonymous sign-in transfers the Career records together only
when the destination has no Career progress.

This PR covers the Career draft, squad management, finances, training, youth,
scouting, press conferences and competition progression through domestic,
continental and Club World Cup seasons.

The 3D match broadcast is a separate feature with its own flag, PR and QA.
Shared engine behavior, catalog data, Daily/multiplayer replay pins, backend
and deployment workflows remain outside this change. Saves are device-local;
cloud synchronization is deferred.
