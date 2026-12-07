# 38–0

38–0 is a football draft and simulation game that runs in the browser: you draft
a team from historical squads and play a season with it. The official game is at
[38zero.com.br](https://38zero.com.br), in Brazilian Portuguese, English and
Spanish.

This repository is the source of the whole app:

- `src/`: the React and TypeScript client, the match engine (`src/engine`) and
  the squad catalogs (`src/data`).
- `supabase/`: the Edge Functions, the migrations and their SQL tests.
- `functions/` and `workers/`: the Cloudflare Pages Functions and Workers.
- `ios/` and `android/`: the Capacitor projects of the store apps.
- `tests/` and `scripts/`: the test suite and the build and verification tools.

## Run it

Use the Node version in `.nvmrc`.

```sh
npm ci
npm run dev
```

`CAREER_BASELINE_SHA=<full-main-sha> npm run build` writes the site to `dist/`.
Use the current main commit with a standalone Play entry as the reference.
The build reads the reference from Git and produces both graphs with the same
configuration. Use the same input for native builds and OTA verification builds. CI resolves
main when it still has a standalone Play entry. A push integrating the split
can use its previous main SHA. When main already packages both graphs, provide
the reviewed standalone Play reference for the candidate as `CAREER_BASELINE_SHA`.
Neither command needs a credential.
Without a backend the build is local only. Accounts, billing, multiplayer and
the Daily ranking need a Supabase project of your own: set `VITE_SUPABASE_URL`
and `VITE_SUPABASE_ANON_KEY` to it. Do not point a local build at the official
services.

## Check a change

```sh
npm run check   # tsc and the Vitest suite
npm run lint
```

`tests/native-app.test.ts` reads Android files that Capacitor generates; create
them once with `npx cap update android`.

The Edge Functions and the database have their own checks. They need Deno 2.9.8,
Docker and the Supabase CLI 2.122.0, and they run against a local stack only:

```sh
npm run functions:check
npm run deno:cache -- tests/deno/*Db.ts
npm run db:verify
```

The `functions` job of `.github/workflows/ci.yml` lists the behavior suites that
run the real functions under Deno.

## What is not here

The official builds add a few private files to this source: the store
submission records, the advertising creatives, the environment of the official
services and the signing material. The research files the squads were compiled
from, and the catalogs still being staged, also stay private. A test that reads
one of those files is absent or marked `it.skip` with the reason above it.

A build of this repository is not an official release. Nothing here deploys:
see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The code and the original content are under the PolyForm Noncommercial License
1.0.0: see [LICENSE](LICENSE). [NOTICES.md](NOTICES.md) says what that license
does not cover: the names of clubs, competitions and players, the name and
artwork of the project, and the third-party files.
