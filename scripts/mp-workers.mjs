// npm run mp:check and npm run mp:deploy: the two multiplayer Workers (workers/mp-api,
// workers/mp-rooms; issue #1, Phase 2).
//
//   npm run mp:check
//     Type-checks the Workers and runs their tests, which start both in the real Workers runtime
//     and bundle every environment with `wrangler deploy --dry-run`. Nothing reaches Cloudflare.
//
//   npm run mp:deploy -- --env <staging|production> [--only <mp-rooms|mp-api>]
//     Deploys mp-rooms first and mp-api second, then reads /v1/probe of the deployed mp-api.
//     A release step, made after the merge and never from a pull request or its CI (AGENTS.md,
//     "No credentials, no deploys"). It refuses a dirty tree, and for production a HEAD that is
//     not origin/main. It needs VITE_SUPABASE_URL (the variable of the front end build): mp-api
//     verifies Supabase tokens against that project.
//     A deploy of mp-rooms restarts every room: outside the Arena windows and with no live Weekend
//     room only.
//
//   npm run mp:hyperdrive -- --env <staging|production> --host <db host> --password-file <file>
//       [--role reader|writer] [--port 5432] [--user <role user>]
//     Creates a Hyperdrive config of mp-api, with its query cache off: `mp-api-<env>` as
//     `mp_api_reader` (the read API; workers/README.md, "Before the first deploy of the read API"),
//     or with `--role writer` `mp-api-writer-<env>` as `mp_api_writer` (the effect sink of the rooms;
//     workers/README.md, "Effect sink"). The password of the role is read from the file inside the
//     wrangler process (scripts/mp-hyperdrive-password.cjs): it never goes into a command line, the
//     shell history, the environment or a log. The file must be readable by its owner only (chmod 600).
//
//   npm run mp:pools -- --env <staging|production> [--engine-version 7,8]
//     Writes the replay pools of the rooms (`multi-*` groups of `npm run replay-pools:upload`) into
//     the R2 bucket of mp-rooms of that environment (REPLAY_POOLS, workers/mp-rooms/wrangler.jsonc),
//     where RoomDO draws its drafts from (workers/README.md, "Replay pools"). The same files and
//     paths as the Storage bucket of the Edge Functions: run it with every `replay-pools:upload`
//     (decision 6 of the plan) and before the first room of an environment. A deploy artifact:
//     a release step like mp:deploy, under the same rule (AGENTS.md, "No credentials, no deploys").
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

export const MP_WORKERS = ['mp-rooms', 'mp-api']
export const MP_ENVIRONMENTS = {
  staging: { host: 'mp-staging.38zero.com.br' },
  production: { host: 'mp.38zero.com.br' },
}

function option(args, name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

function supabaseOrigin(value) {
  let url
  try {
    url = new URL(String(value ?? '').trim())
  } catch {
    return null
  }
  return url.protocol === 'https:' ? url.origin : null
}

/**
 * What a deploy would run, or why it must not run. Pure, so the rules have tests.
 * `git` is what the caller read from the repository: { dirty, head, originMain }.
 */
export function deployPlan({ args, env, git }) {
  const target = option(args, '--env')
  if (!target || !Object.hasOwn(MP_ENVIRONMENTS, target)) {
    return { ok: false, error: 'Pass --env staging or --env production.' }
  }
  const only = option(args, '--only')
  if (only !== undefined && !MP_WORKERS.includes(only)) {
    return { ok: false, error: `--only takes ${MP_WORKERS.join(' or ')}.` }
  }
  if (git.dirty) {
    return { ok: false, error: 'The working tree has uncommitted changes. Deployed code must be in git.' }
  }
  if (target === 'production' && (!git.head || git.head !== git.originMain)) {
    return { ok: false, error: 'Production deploys only from origin/main: HEAD is another commit.' }
  }
  const supabaseUrl = supabaseOrigin(env.VITE_SUPABASE_URL)
  if (!supabaseUrl) {
    return { ok: false, error: 'VITE_SUPABASE_URL is missing or is not an https URL.' }
  }

  const workers = only ? [only] : MP_WORKERS
  return {
    ok: true,
    target,
    probeUrl: `https://${MP_ENVIRONMENTS[target].host}/v1/probe`,
    commands: workers.map((worker) => [
      'deploy',
      '--config', `workers/${worker}/wrangler.jsonc`,
      '--env', target,
      // Only mp-api reads Supabase tokens.
      ...(worker === 'mp-api' ? ['--var', `SUPABASE_URL:${supabaseUrl}`] : []),
    ]),
  }
}

// The only wrangler version mp:hyperdrive runs with. The preload depends on two internals of
// wrangler: its CLI file is `wrangler-dist/cli.js`, and that file reads `process.argv` in its own
// process without starting itself again. `tests/mp-hyperdrive.test.ts` proves both on this
// version (the password reaches the API and no command line); after a wrangler bump, run that
// test and only then change this constant.
export const WRANGLER_TESTED_VERSION = '4.110.0'

// Flags that would carry the password (or a URI with it) on the command line.
const SECRET_FLAGS = ['--origin-password', '--password', '--connection-string']
// Supabase's transaction pooler: Hyperdrive pools by itself and needs a session connection.
const TRANSACTION_POOLER_PORT = '6543'

// The database roles mp-api connects as, each through its own Hyperdrive config.
export const HYPERDRIVE_ROLES = {
  reader: { user: 'mp_api_reader', config: 'mp-api' },
  writer: { user: 'mp_api_writer', config: 'mp-api-writer' },
}

/**
 * The `wrangler hyperdrive create` arguments of one of mp-api's configs, without the password,
 * or why they must not run. Pure, so the rules have tests.
 */
export function hyperdrivePlan({ args }) {
  if (args.some((arg) => SECRET_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)))) {
    return { ok: false, error: 'Never pass the password on the command line: use --password-file <file>.' }
  }
  const target = option(args, '--env')
  if (!target || !Object.hasOwn(MP_ENVIRONMENTS, target)) {
    return { ok: false, error: 'Pass --env staging or --env production.' }
  }
  const host = option(args, '--host')
  // A host starting with `-` would read as a flag to wrangler.
  if (!host || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host)) {
    return { ok: false, error: 'Pass --host <database host> (a host name, no scheme, user or port).' }
  }
  const port = option(args, '--port') ?? '5432'
  if (!/^[0-9]{1,5}$/.test(port) || port === TRANSACTION_POOLER_PORT) {
    return { ok: false, error: 'Use the direct connection or the session pooler (port 5432), not the transaction pooler.' }
  }
  const roleName = option(args, '--role') ?? 'reader'
  if (!Object.hasOwn(HYPERDRIVE_ROLES, roleName)) {
    return { ok: false, error: 'Pass --role reader or --role writer.' }
  }
  const role = HYPERDRIVE_ROLES[roleName]
  const user = option(args, '--user') ?? role.user
  // The session pooler names the user `<role>.<project-ref>`.
  if (user !== role.user && !(user.startsWith(`${role.user}.`) && /^[a-z0-9]+$/.test(user.slice(role.user.length + 1)))) {
    return { ok: false, error: `The Hyperdrive user is ${role.user} (or ${role.user}.<project-ref> on the session pooler).` }
  }
  const passwordFile = option(args, '--password-file')
  if (!passwordFile) {
    return { ok: false, error: 'Pass --password-file <file> (the file of the README, step 2).' }
  }
  return {
    ok: true,
    passwordFile: resolve(passwordFile),
    command: [
      'hyperdrive', 'create', `${role.config}-${target}`,
      '--caching-disabled',
      '--origin-host', host,
      '--origin-port', port,
      '--database', 'postgres',
      '--origin-user', user,
    ],
  }
}

/** Why the installed wrangler must not run the preload (its version, or null), or null when it is fine. */
export function wranglerVersionProblem(version) {
  if (version === WRANGLER_TESTED_VERSION) return null
  return `mp:hyperdrive is tested with wrangler ${WRANGLER_TESTED_VERSION} only, and ${
    typeof version === 'string' && /^[0-9A-Za-z.+-]{1,64}$/.test(version) ? `wrangler ${version} is installed` : 'no wrangler version could be read'
  }. Run npm ci; after a wrangler bump, run tests/mp-hyperdrive.test.ts and then update WRANGLER_TESTED_VERSION.`
}

/** Why the password file must not be used (`stat` of the file, or null), or null when it is fine. */
export function passwordFileProblem(stat) {
  if (!stat || !stat.isFile()) return 'The password file does not exist or is not a regular file.'
  if ((stat.mode & 0o077) !== 0) return 'The password file is readable by others: chmod 600 it.'
  if (stat.size === 0) return 'The password file is empty.'
  return null
}

/**
 * The environment of the wrangler process: the operator's, with the path of the password file
 * (the preload deletes it) and the settings that keep the password out of wrangler's log,
 * telemetry and error reports. These win over whatever the operator's environment says.
 */
export function hyperdriveEnv(env, passwordFile) {
  return {
    ...env,
    MP_HYPERDRIVE_PASSWORD_FILE: passwordFile,
    // Request bodies stay out of wrangler's debug log, and no arguments go to its telemetry.
    WRANGLER_LOG_SANITIZE: 'true',
    WRANGLER_SEND_METRICS: 'false',
    // No crash report to Sentry, and no question asking to send one.
    WRANGLER_SEND_ERROR_REPORTS: 'false',
  }
}

function installedWranglerVersion(wranglerDir) {
  try {
    return JSON.parse(readFileSync(resolve(wranglerDir, 'package.json'), 'utf8')).version
  } catch {
    return null
  }
}

/**
 * `npm run mp:hyperdrive`. `wranglerDir` is for the tests only: the CLI always runs the wrangler
 * of node_modules.
 */
export function hyperdrive(args, { wranglerDir = resolve(root, 'node_modules/wrangler') } = {}) {
  const plan = hyperdrivePlan({ args })
  if (!plan.ok) {
    console.error(plan.error)
    return 1
  }
  // Before the password file is even looked at: fail closed on an untested wrangler.
  const versionProblem = wranglerVersionProblem(installedWranglerVersion(wranglerDir))
  if (versionProblem) {
    console.error(versionProblem)
    return 1
  }
  let stat = null
  try {
    stat = statSync(plan.passwordFile)
  } catch {
    stat = null
  }
  const problem = passwordFileProblem(stat)
  if (problem) {
    console.error(problem)
    return 1
  }
  const preload = resolve(root, 'scripts/mp-hyperdrive-password.cjs')
  // wrangler's own CLI file, not bin/wrangler.js: that one starts it again as a child process,
  // which would not run the preload.
  const cli = resolve(wranglerDir, 'wrangler-dist/cli.js')
  const result = spawnSync(process.execPath, ['--no-warnings', '--require', preload, cli, ...plan.command], {
    cwd: root,
    stdio: 'inherit',
    shell: false,
    env: hyperdriveEnv(process.env, plan.passwordFile),
  })
  return result.status ?? 1
}

// The R2 bucket of mp-rooms in each environment (workers/mp-rooms/wrangler.jsonc, REPLAY_POOLS;
// tests/mp-workers-deploy.test.ts compares both).
export const REPLAY_POOL_BUCKETS = {
  staging: 'mp-replay-pools-staging',
  production: 'mp-replay-pools',
}

/**
 * The hash of a pool file's squads: replayPoolContentHash of supabase/functions/_shared/replayPoolHash.ts
 * (sha256 of JSON.stringify of its `pools`), which a room records when its draft starts.
 */
export function replayPoolFileHash(text) {
  return createHash('sha256').update(JSON.stringify(JSON.parse(text).pools)).digest('hex')
}

// Where a room in its draft finds the pool it started on after an upload replaced the file of its
// group (replayPoolPinnedPath, workers/mp-rooms/src/roomPools.ts): `v8/multi-x.json` -> `v8/multi-x/<hash>.json`.
export function replayPoolPinnedKey(key, hash) {
  return `${key.slice(0, -'.json'.length)}/${hash}.json`
}

/**
 * The `wrangler r2 object put` arguments that write the rooms' pool files into R2, or why they must
 * not run. `files` are the exported files ({ key: 'v8/multi-x.json', path, hash }). Only the
 * `multi-*` groups: the Daily's pools are no room's. Each file goes first under its hash, then
 * under its group: a room that starts on the new file always finds its copy. Pure, so the rules
 * have tests.
 */
export function poolsPlan({ args, files }) {
  const target = option(args, '--env')
  if (!target || !Object.hasOwn(REPLAY_POOL_BUCKETS, target)) {
    return { ok: false, error: 'Pass --env staging or --env production.' }
  }
  const rooms = files.filter((file) => /^v\d+\/multi-[a-z0-9_]+\.json$/.test(file.key))
  if (rooms.length === 0) return { ok: false, error: 'No room pool was exported.' }
  if (rooms.some((file) => !/^[0-9a-f]{64}$/.test(String(file.hash)))) return { ok: false, error: 'A room pool has no hash.' }
  const bucket = REPLAY_POOL_BUCKETS[target]
  const put = (key, path) => ['r2', 'object', 'put', `${bucket}/${key}`, '--file', path, '--content-type', 'application/json', '--remote']
  return {
    ok: true,
    target,
    bucket,
    commands: rooms.flatMap((file) => [put(replayPoolPinnedKey(file.key, file.hash), file.path), put(file.key, file.path)]),
  }
}

function pools(args) {
  const outDir = mkdtempSync(join(tmpdir(), 'mp-replay-pools-'))
  try {
    const versions = option(args, '--engine-version')
    const exported = run(process.execPath, [
      // build-engine-bundle.mjs reads `--name=value` only.
      resolve(root, 'scripts/build-engine-bundle.mjs'), '--skip-engine', '--export-replay-pools', `--out-dir=${outDir}`,
      ...(versions ? [`--engine-version=${versions}`] : []),
    ])
    if (exported !== 0) {
      console.error('The replay pools could not be exported. Nothing was written.')
      return 1
    }
    const files = readdirSync(outDir).flatMap((version) => readdirSync(join(outDir, version)).map((name) => {
      const path = join(outDir, version, name)
      return { key: `${version}/${name}`, path, hash: replayPoolFileHash(readFileSync(path, 'utf8')) }
    }))
    const plan = poolsPlan({ args, files })
    if (!plan.ok) {
      console.error(plan.error)
      return 1
    }
    const wrangler = resolve(root, 'node_modules/wrangler/bin/wrangler.js')
    for (const command of plan.commands) {
      if (run(process.execPath, [wrangler, ...command]) !== 0) {
        console.error(`wrangler ${command.slice(0, 4).join(' ')} failed. Later files were not written.`)
        return 1
      }
    }
    console.log(`${plan.commands.length / 2} room pools written to R2 ${plan.bucket}, each with its copy by hash.`)
    return 0
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: false, env })
  return result.status ?? 1
}

function capture(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', shell: false })
  return result.status === 0 ? result.stdout.trim() : null
}

function check() {
  const tsc = resolve(root, 'node_modules/typescript/bin/tsc')
  const vitest = resolve(root, 'node_modules/vitest/vitest.mjs')
  const steps = [
    [process.execPath, [tsc, '-b', 'tsconfig.workers.json']],
    [process.execPath, [vitest, 'run', 'tests/mp-api.test.ts', 'tests/mp-api-client-flags.test.ts', 'tests/mp-api-read.test.ts', 'tests/mp-api-rooms.test.ts', 'tests/mp-api-create.test.ts', 'tests/mp-api-room-lists.test.ts', 'tests/mp-api-effects.test.ts', 'tests/mp-api-settlement.test.ts', 'tests/mp-api-chat.test.ts', 'tests/mp-api-name-reset.test.ts', 'tests/mp-api-gifts.test.ts', 'tests/mp-api-deletions.test.ts', 'tests/mp-api-writer-volume.test.ts', 'tests/mp-workers-runtime.test.ts', 'tests/mp-workers-sentry.test.ts', 'tests/worker-sentry-scrub.test.ts', 'tests/mp-workers-deploy.test.ts', 'tests/mp-hyperdrive.test.ts', 'tests/mp-room-storage.test.ts', 'tests/mp-room-runtime.test.ts', 'tests/mp-room-sockets.test.ts', 'tests/mp-room-ticket.test.ts', 'tests/mp-room-engine-rounds.test.ts', 'tests/mp-room-auto-drafts.test.ts', 'tests/mp-room-pools.test.ts', 'tests/mp-room-full-league.test.ts', 'tests/mp-room-socket.test.ts']],
    // Other files can starve the real-time admission window and the replay of all 40 seeds.
    [process.execPath, [vitest, 'run', 'tests/mp-room-do-load.test.ts'], { ...process.env, MP_ROOM_DO_LOAD_E2E: '1' }],
    [process.execPath, [vitest, 'run', 'tests/mp-room-view.test.ts']],
  ]
  // Run the full room fixture here; the regular suite runs only the fast driver tests.
  for (const [command, args, env] of steps) {
    const status = run(command, args, env)
    if (status !== 0) return status
  }
  return 0
}

async function deploy(args) {
  if (run('git', ['fetch', '--quiet', 'origin', 'main']) !== 0) {
    console.error('git fetch origin main failed.')
    return 1
  }
  const plan = deployPlan({
    args,
    env: process.env,
    git: {
      dirty: capture('git', ['status', '--porcelain']) !== '',
      head: capture('git', ['rev-parse', 'HEAD']),
      originMain: capture('git', ['rev-parse', 'origin/main']),
    },
  })
  if (!plan.ok) {
    console.error(plan.error)
    return 1
  }
  if (check() !== 0) {
    console.error('mp:check failed. Nothing was deployed.')
    return 1
  }
  const wrangler = resolve(root, 'node_modules/wrangler/bin/wrangler.js')
  for (const command of plan.commands) {
    if (run(process.execPath, [wrangler, ...command]) !== 0) {
      console.error(`wrangler ${command.slice(0, 5).join(' ')} failed. Later steps did not run.`)
      return 1
    }
  }
  const response = await fetch(plan.probeUrl).catch(() => null)
  const body = response?.ok ? await response.json().catch(() => null) : null
  if (!body?.ok) {
    console.error(`${plan.probeUrl} did not answer after the deploy (HTTP ${response?.status ?? 'no response'}).`)
    return 1
  }
  console.log(`mp-api ${plan.target}: client ${body.clientBuildId}, engine ${body.engineVersion}, fingerprint ${String(body.engineFingerprint).slice(0, 12)}.`)
  return 0
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'check') process.exit(check())
  else if (command === 'deploy') process.exit(await deploy(args))
  else if (command === 'hyperdrive') process.exit(hyperdrive(args))
  else if (command === 'pools') process.exit(pools(args))
  else {
    console.error('Usage: node scripts/mp-workers.mjs check | deploy --env <staging|production> [--only <mp-rooms|mp-api>]')
    console.error('       node scripts/mp-workers.mjs pools --env <staging|production> [--engine-version 7,8]')
    console.error('       node scripts/mp-workers.mjs hyperdrive --env <staging|production> --host <db host> --password-file <file> [--role reader|writer] [--port 5432] [--user <role user>]')
    process.exit(1)
  }
}
