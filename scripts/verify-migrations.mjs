import { closeSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { checkDocker, dockerCheckPlan } from './dockerAvailability.mjs'
import { replayMigrations } from './migrationReplay.mjs'
import { addedMigrations, mergedPullRequests, migrationContractionError, migrationExecuteWarnings, unusedSinceWarnings } from './migrationContractions.mjs'
import { migrationVersionError } from './migrationVersions.mjs'
import { nameFilterParityCases } from './nameFilterParity.mjs'
import { nameFilterParitySql } from './nameFilterSql.mjs'

const root = resolve(import.meta.dirname, '..')
const configPath = resolve(root, 'supabase/config.toml')
const migrationsDir = resolve(root, 'supabase/migrations')
const contractionBaselinePath = resolve(root, 'scripts/migration-contraction-baseline.json')
const smokePath = resolve(root, 'supabase/tests/smoke.sql')
const weekendSmokePath = resolve(root, 'supabase/tests/weekend-league.sql')
// The read switch of Multiplayer Phase 1: the ranking reads take their numbers from the standings.
const readSwitchMigration = '0244_multiplayer_standings_read_switch.sql'
const milestoneUpgradeMigration = '0262_seasonal_milestone_upgrades.sql'
const passLevelsMigration = '0265_passport_levels_above_30.sql'
const noDockerExitCode = 2
// Keep gotrue and realtime. The migrations call auth.jwt(), auth.uid() and
// realtime.send(), so their schemas must exist before the chain applies.
// Vector breaks on a colima socket mount and collects logs only.
const excludedServices = [
  'edge-runtime',
  'imgproxy',
  'kong',
  'logflare',
  'mailpit',
  'postgres-meta',
  'postgrest',
  'storage-api',
  'studio',
  'supavisor',
  'vector',
].join(',')

const args = new Set(process.argv.slice(2))
const keep = args.delete('--keep')
const skipIfNoDocker = args.delete('--skip-if-no-docker')

if (args.size > 0) {
  console.error(`Unknown option: ${args.values().next().value}`)
  process.exit(64)
}

const commandEnvironment = {
  ...process.env,
  DO_NOT_TRACK: '1',
}

function commandOutput(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

function runCommand(command, commandArgs, options = {}) {
  return spawnSync(command, commandArgs, {
    cwd: root,
    encoding: 'utf8',
    env: commandEnvironment,
    shell: false,
    ...options,
  })
}

function reportDockerSkip(result) {
  const reason = commandOutput(result).trim()
  console.warn('')
  console.warn('********** DB VERIFY SKIPPED **********')
  console.warn('Docker is unavailable. No migration reached PostgreSQL.')
  console.warn('Risk: this push may contain SQL that PostgreSQL rejects.')
  console.warn('Start Docker with `colima start`, then run `npm run db:verify`.')
  if (reason) console.warn(`Docker error: ${reason}`)
  console.warn('****************************************')
}

function failCommand(label, result) {
  const output = commandOutput(result)
  if (output) process.stderr.write(output.endsWith('\n') ? output : `${output}\n`)
  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error(`${label} timed out.`)
  }
  throw new Error(`${label} failed with exit code ${result.status ?? 'unknown'}.`)
}

function runSupabase(commandArgs, label, timeout) {
  const result = runCommand('supabase', commandArgs, {
    stdio: 'inherit',
    timeout,
  })
  if (result.status !== 0) failCommand(label, result)
}

function psqlArgs(containerName) {
  return [
    'exec',
    '-i',
    containerName,
    'psql',
    '--username=postgres',
    '--dbname=postgres',
    '--no-psqlrc',
    '--set=ON_ERROR_STOP=1',
  ]
}

class SqlFailure extends Error {
  constructor(kind, filename, result) {
    super(`${kind} failed: ${filename}`)
    this.kind = kind
    this.filename = filename
    this.output = commandOutput(result)
    this.timedOut = result.error?.code === 'ETIMEDOUT'
  }
}

function runSql(containerName, sql, filename, kind) {
  const result = runCommand('docker', psqlArgs(containerName), {
    input: sql,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  })
  if (result.status !== 0) throw new SqlFailure(kind, filename, result)
}

function runSqlFile(containerName, path, kind) {
  runSql(containerName, readFileSync(path, 'utf8'), basename(path), kind)
}

// A data migration writes nothing on the empty database above, so its test applies the migration
// file itself on fixtures (scripts/migrationReplay.mjs).
function runMigrationReplayTest(containerName, path, kind) {
  const { sql } = replayMigrations(basename(path), readFileSync(path, 'utf8'), (name) =>
    readFileSync(resolve(migrationsDir, name), 'utf8'))
  runSql(containerName, sql, basename(path), kind)
}

function assertPostgres17(containerName) {
  const result = runCommand('docker', [
    ...psqlArgs(containerName),
    '--tuples-only',
    '--no-align',
    '--command=show server_version_num',
  ], { timeout: 10_000 })
  if (result.status !== 0) failCommand('PostgreSQL version check', result)
  const version = Number(result.stdout.trim())
  if (!Number.isInteger(version) || version < 170000 || version >= 180000) {
    throw new Error(`Expected PostgreSQL 17, but server_version_num is ${result.stdout.trim()}.`)
  }
}

// The TypeScript scoring port (supabase/functions/_shared/mpScoring) must match the SQL of the
// migrations under test, digit for digit. Generate golden fixtures from this database and run the
// port's test suite on them.
function checkScoringPort(containerName) {
  const directory = mkdtempSync(join(tmpdir(), 'mp-scoring-'))
  const goldenPath = join(directory, 'golden.json')
  try {
    console.log('Checking the mp-scoring port against the SQL functions...')
    const generate = runCommand('node', [
      'scripts/mp-refactor/generate-scoring-fixtures.mjs', '--out', goldenPath, '--container', containerName,
    ], { stdio: 'inherit', timeout: 300_000 })
    if (generate.status !== 0) failCommand('mp-scoring fixture generation', generate)
    const test = runCommand('npx', ['vitest', 'run', 'tests/mp-scoring.test.ts'], {
      stdio: 'inherit',
      timeout: 300_000,
      env: { ...commandEnvironment, MP_SCORING_GOLDEN: goldenPath },
    })
    if (test.status !== 0) failCommand('mp-scoring parity test', test)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

// The name filter exists twice: supabase/functions/_shared/nameFilter.ts (the nickname, in the Edge
// Functions) and public.name_not_allowed (the club texts, in a trigger). Both must give the same
// answer on every squad name of the game and on the spellings of every refused term.
async function checkNameFilterParity(containerName) {
  console.log('Checking the SQL name filter against the TypeScript one...')
  const filter = await import('../supabase/functions/_shared/nameFilter.ts')
  const cases = nameFilterParityCases(root, filter)
  runSql(containerName, nameFilterParitySql(cases), 'name filter parity', 'Name filter parity')
  console.log(`The two name filters agree on ${cases.length} names.`)
}

// `deno test` type checks its suites again on every run, about 40 s of this script in CI. One check of
// all of them takes less than 10 s and runs while Postgres starts, so the suites run with --no-check.
// stripeWebhookSavedPeriodDb.ts stays out: its import map swaps the SDKs for fakes.
function startSuiteTypeCheck() {
  const suites = readdirSync(resolve(root, 'tests/deno'))
    .filter((name) => name.endsWith('Db.ts') && name !== 'stripeWebhookSavedPeriodDb.ts')
    .map((name) => `tests/deno/${name}`)
  const directory = mkdtempSync(join(tmpdir(), 'deno-check-'))
  const logPath = join(directory, 'output.log')
  // A file, not a pipe: spawnSync blocks this process, so nothing would drain a pipe.
  const log = openSync(logPath, 'w')
  const child = spawn('deno', ['check', '--allow-import', ...suites], {
    cwd: root,
    env: commandEnvironment,
    stdio: ['ignore', log, log],
    timeout: 300_000,
  })
  closeSync(log)
  const finished = new Promise((done) => {
    child.once('error', (error) => done({ status: null, error }))
    child.once('exit', (status) => done({ status }))
  })
  return {
    async wait() {
      const result = await finished
      if (result.status !== 0) {
        failCommand('Type check of the Deno suites', { ...result, stderr: `${readFileSync(logPath, 'utf8')}${result.error?.message ?? ''}` })
      }
      console.log(`Type checked ${suites.length} Deno suites.`)
    },
    stop() {
      child.kill()
      rmSync(directory, { recursive: true, force: true })
    },
  }
}

// The settlement writer (supabase/functions/_shared/mpSettlement) runs against this database:
// concurrency, idempotency, sweeper, prune and a full compare with the legacy ranking SQL.
function checkSettlementWriter(dbPort) {
  console.log('Checking the mp-settlement writer against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/mpSettlementDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('mp-settlement database test', test)
}

// The read API of mp-api (workers/mp-api/src/seasonRanking.ts) as its own role, mp_api_reader (0243):
// what the role can reach, and the season boards it reads from the standings. Then the claims of a
// room ticket and the authorization versions (workers/mp-api/src/roomTicketClaims.ts, 0245) as the same role,
// what the create route reads and inserts as mp_api_writer (workers/mp-api/src/roomCreate.ts, 0249), the
// room limits across both runtimes as service_role and mp_api_reader (mp_room_live_rooms, 0250), the
// lobby lists of the rooms as mp_api_reader (workers/mp-api/src/roomLists.ts, 0251), and the
// effect sink of the rooms as mp_api_writer: the directory (workers/mp-api/src/roomEffects.ts, 0246),
// the settlement of a room and its head-to-head rows (workers/mp-api/src/roomSettlement.ts, 0247), and
// the chat reports and moderations of a room (workers/mp-api/src/roomChat.ts, 0248), the name reset
// of a moderator in a room (workers/mp-api/src/roomNameReset.ts, 0253), and the gift notices of a room
// (supabase/functions/_shared/roomGift.ts and mp_room_gifts, 0254), and the deletion queue of the
// rooms with the account check of a ticket (workers/mp-api/src/roomDeletions.ts, 0255), and the
// counts of the volume alert as mp_api_reader (workers/mp-api/src/roomWriterVolume.ts, 0281), and the
// rows mp_api_writer changes or adds, recorded by the triggers of 0282 and 0283.
function checkReadApi(dbPort) {
  console.log('Checking the mp-api read API and room ticket claims as mp_api_reader, and the effect sink as mp_api_writer...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/mpReadApiDb.ts',
    'tests/deno/mpRoomTicketClaimsDb.ts',
    'tests/deno/mpRoomCreateDb.ts',
    'tests/deno/mpRoomLiveRoomsDb.ts',
    'tests/deno/mpRoomListsDb.ts',
    'tests/deno/mpRoomEffectsDb.ts',
    'tests/deno/mpRoomSettlementDb.ts',
    'tests/deno/mpRoomChatDb.ts',
    'tests/deno/mpRoomNameResetDb.ts',
    'tests/deno/mpRoomGiftDb.ts',
    'tests/deno/mpRoomAccountDeletionDb.ts',
    'tests/deno/mpRoomWriterVolumeDb.ts',
    'tests/deno/mpRoomWriterChangesDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('mp-api read API database test', test)
}

// The read switch (0244) against the old bodies of the reads it replaces
// (supabase/rollback/legacy_ranking_reads.sql), on rooms the writer settles, on both sides of the
// turn of season 7; and its gate.
function checkReadSwitch(dbPort) {
  console.log('Comparing the reads of the read switch with the bodies they replace...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/readSwitchDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Read switch database test', test)
}

// Exercise the same SQL smoke assertions on the switched reads before the rollback.
function checkStandingsSmoke(dbPort) {
  console.log('Running smoke.sql and weekend-league.sql with the read switch active...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/standingsSqlTestsDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 300_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Standings smoke tests', test)
}

// "Jogar agora": the prune keeps the anchor of the lobby chain (0258), with a lobby being inserted
// on another connection while it runs.
function checkQuickPlayPruneAnchor(dbPort) {
  console.log('Checking the prune against the anchor of the "Jogar agora" lobby chain...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/quickPlayPruneAnchorDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('"Jogar agora" prune anchor database test', test)
}

// "Jogar agora": the catalog admission of a lobby of the queue (0264), with an older function, a
// new one and the switch of the policy on separate connections, and the rollback file.
function checkQuickPlayCatalogAdmission(dbPort) {
  console.log('Checking the catalog admission of the "Jogar agora" lobbies against older writers and the switch...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/quickPlayCatalogAdmissionDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('"Jogar agora" catalog admission database test', test)
}

function checkWeekendRotation(dbPort) {
  console.log('Playing Weekend rotation rooms against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/weekendRotationDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Weekend rotation database test', test)
}

// The stored Weekend ranking (0211) while another connection resets a name or deletes an account.
function checkWeekendRankingCache(dbPort) {
  console.log('Checking the stored Weekend ranking against a name reset and an account deletion on another connection...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/weekendRankingCacheDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Stored Weekend ranking database test', test)
}

// The gift notice of a room (0238): the real seat claim, gift and name reset SQL, and the names the
// room function computes from the rows they leave.
function checkRoomGiftNames(dbPort) {
  console.log('Checking the gift notice of a room against a name reset of the payer and of the recipient...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/roomGiftNamesDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Room gift notice database test', test)
}

// Black Friday 2026 (0178): the real claim/offer SQL and the real webhook code, fake providers.
function checkBlackFridayBilling(dbPort) {
  console.log('Checking Black Friday checkouts and webhooks against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/blackFridayBillingDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Black Friday billing database test', test)
}

// Pix Automático renewals (0182): the real webhook code and grant SQL, with the payloads Woovi sends.
function checkWooviRenewals(dbPort) {
  console.log('Checking Pix Automático renewals and the renewal guard against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/wooviRenewalDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Woovi renewal database test', test)
}

// Double charges (0196): a lifetime purchase ends the recurring rail, and a new card subscription
// takes the place of the earlier one. The real claim, grant SQL and payment code, with fake providers.
// The same file holds the one-off Patrono PIX without pro-rata credit (0199).
function checkDoubleCharges(dbPort) {
  console.log('Checking the rails a lifetime purchase and a new card subscription replace against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/doubleChargeBillingDb.ts',
    'tests/deno/paymentInvariantsDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Double charge database test', test)
}

// A Patrono paid on a Brazilian rail ends the Stripe subscription of the member (0214, 0274): the real grants, the
// real clock settlement and the real payment code, with fake providers.
function checkStripeMemberRail(dbPort) {
  console.log('Checking the Stripe subscription a Patrono paid in Brazil ends against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/stripeMemberRailDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Stripe member rail database test', test)
}

// The real stripe-webhook over the real grant (0274): a Pix month paid while Stripe held the clock, and
// an active event in the second of the event that closed it. The import map puts fakes in place of the
// two SDKs, which is why the types are not checked here (functions:check does it).
function checkStripeWebhookSavedPeriod(dbPort) {
  console.log('Checking stripe-webhook on a Pix period saved under an open Stripe clock against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-import',
    '--import-map', 'tests/deno/stripe-webhook-import-map.json', 'tests/deno/stripeWebhookSavedPeriodDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('stripe-webhook saved period database test', test)
}

// One open one-off Pix per account and plan: the real claim, the real trigger of the abandoned-checkout
// e-mail and the real code that closes a duplicate claim, with a fake Woovi.
function checkOnePixCharge(dbPort) {
  console.log('Checking the abandoned-checkout candidate of a duplicate Pix claim against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/onePixChargeDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('One open Pix database test', test)
}

// A member on Pix Automático subscribes to Patrono on it (0224): the real grant points the profile at
// the new mandate, and the member one is cancelled. The real claim, grant SQL and payment code, fake Woovi.
function checkPixMemberToPatron(dbPort) {
  console.log('Checking a Patrono Pix Automático that takes the place of a member mandate against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/pixMemberToPatronDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Pix member to Patrono database test', test)
}

// The first Pix Automático installment on member days already paid by Pix (0275): a Patrono mandate, and
// a member one while Stripe holds the clock open. The real claim, grant SQL and payment code, fake Woovi.
function checkPixAutomaticFirstPayment(dbPort) {
  console.log('Checking the first Pix Automático installment after member days already paid against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/pixAutomaticFirstPaymentDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Pix Automático first installment database test', test)
}

// A gift paid by Pix for a member Stripe charges (0276): the access goes to the end of its days once
// Stripe ends, and no further. The real claim, grant SQL and payment code, fake Woovi.
function checkStripeMemberGift(dbPort) {
  console.log('Checking a gift paid by Pix for a Stripe member against the database...')
  const test = runCommand('deno', [
    'test', '--no-check', '--allow-net', '--allow-env', '--allow-read', '--allow-write', '--allow-import', 'tests/deno/stripeMemberGiftDb.ts',
  ], {
    stdio: 'inherit',
    timeout: 600_000,
    env: { ...commandEnvironment, MP_SETTLEMENT_DB_URL: `postgres://postgres:postgres@127.0.0.1:${dbPort}/postgres` },
  })
  if (test.status !== 0) failCommand('Stripe member gift database test', test)
}

// A contraction must keep the code a rollback brings back working (migrationContractions.mjs). It
// needs no database, so it runs before Docker and also where Docker is missing.
const git = (gitArgs) => runCommand('git', gitArgs, { timeout: 10_000 })
const added = addedMigrations(git, process.env)
if (added === null) {
  console.warn('git cannot tell which migrations this change adds: an expand migration added together with its contraction is not caught.')
}
const merged = mergedPullRequests(git, process.env)
// On stderr, like the warnings: without Docker nothing is verified, and stdout stays empty.
if (merged) console.warn(`Contract markers: unused-since= is checked against the pull requests merged before this change (${merged.size}).`)
const contractionInput = {
  migrations: readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => ({ name: entry.name, sql: readFileSync(resolve(migrationsDir, entry.name), 'utf8') })),
  baseline: new Set(JSON.parse(readFileSync(contractionBaselinePath, 'utf8'))),
}
for (const warning of [...unusedSinceWarnings({ ...contractionInput, merged }), ...migrationExecuteWarnings(contractionInput)]) console.warn(`Warning: ${warning}`)
const contractionError = migrationContractionError({ ...contractionInput, added, merged })
if (contractionError) {
  console.error(contractionError)
  process.exit(1)
}

// One 5 s try on a developer machine. With CI set: 5 tries of 20 s, each one logged.
const dockerCheck = checkDocker({
  plan: dockerCheckPlan(process.env),
  run: (timeout) => runCommand('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout }),
})

if (!dockerCheck.ok) {
  reportDockerSkip(dockerCheck.result)
  process.exit(skipIfNoDocker ? 0 : noDockerExitCode)
}

const cliCheck = runCommand('supabase', ['--version'], { timeout: 5_000 })
if (cliCheck.status !== 0) failCommand('Supabase CLI check', cliCheck)

const config = readFileSync(configPath, 'utf8')
const projectId = config.match(/^project_id\s*=\s*"([^"]+)"\s*$/m)?.[1]
if (!projectId) throw new Error('supabase/config.toml must define project_id.')
const containerName = `supabase_db_${projectId}`
const dbPort = Number(config.match(/^\[db\][^[]*?^port\s*=\s*(\d+)\s*$/m)?.[1] ?? 54322)
const migrations = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
  .map((entry) => resolve(migrationsDir, entry.name))
  .sort((left, right) => basename(left).localeCompare(basename(right)))

if (migrations.length === 0) throw new Error('No SQL migrations were found.')

// Applying by file name hides what `supabase db push` reads from the name (migrationVersions.mjs):
// with two migrations of one version it stops at the second one, applied and not recorded; a file
// without a version it skips, so this database would hold statements production never runs.
const versionError = migrationVersionError(migrations.map((migration) => basename(migration)))
if (versionError) throw new Error(versionError)

let startupAttempted = false
let failure = null
let suiteTypeCheck = null

try {
  console.log(`Preparing empty PostgreSQL for ${migrations.length} migrations...`)
  startupAttempted = true
  runSupabase(['stop', '--no-backup'], 'Supabase cleanup', 120_000)

  suiteTypeCheck = startSuiteTypeCheck()
  runSupabase(
    ['start', '--exclude', excludedServices, '--yes'],
    'Supabase database startup',
    600_000,
  )
  assertPostgres17(containerName)
  console.log('PostgreSQL 17 is ready.')
  await suiteTypeCheck.wait()

  for (const migration of migrations) {
    const readSwitch = basename(migration) === readSwitchMigration
    const passLevels = basename(migration) === passLevelsMigration
    // The read switch keeps the grants and metadata of every read it replaces, and its rollback
    // gives back the bodies main had right before it.
    if (readSwitch) runSqlFile(containerName, resolve(root, 'supabase/tests/read-switch-before.sql'), 'Read switch capture')
    if (basename(migration) === milestoneUpgradeMigration) {
      runSqlFile(containerName, resolve(root, 'supabase/tests/seasonal-milestone-upgrades-before.sql'), 'Milestone upgrades capture')
    }
    if (basename(migration) === '0263_seasonal_milestone_silver.sql') {
      // Award fixtures under the previous targets before replaying the new ones.
      console.log('Checking seasonal Silver boundaries, grandfathering and replay...')
      runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/seasonal-milestone-silver.sql'), 'Seasonal milestone Silver test')
    }
    console.log(`Applying migration ${basename(migration)}...`)
    if (passLevels) runSqlFile(containerName, resolve(root, 'supabase/tests/passport-levels-before.sql'), 'Passport levels capture')
    runSqlFile(containerName, migration, 'Migration')
    if (readSwitch) runSqlFile(containerName, resolve(root, 'supabase/tests/read-switch-after.sql'), 'Read switch ACL check')
    // The Passport levels above 30 change the status alone: compare it and the catalog with the ones
    // right before the migration, on accounts that already have the miles.
    if (passLevels) {
      console.log('Checking the Passport levels above 30 against the catalog and the status before them...')
      runSqlFile(containerName, resolve(root, 'supabase/tests/passport-levels-after.sql'), 'Passport levels test')
    }
  }
  if (!migrations.some((migration) => basename(migration) === readSwitchMigration)) {
    throw new Error(`${readSwitchMigration} not found: update readSwitchMigration in this script.`)
  }
  if (!migrations.some((migration) => basename(migration) === passLevelsMigration)) {
    throw new Error(`${passLevelsMigration} not found: update passLevelsMigration in this script.`)
  }

  console.log(`Applied ${migrations.length} migrations from scratch.`)
  checkScoringPort(containerName)
  checkSettlementWriter(dbPort)
  checkReadApi(dbPort)
  console.log('Checking milestone upgrades on the active standings reads...')
  runSql(containerName, 'select db_verify.assert_milestone_upgrade_functions(false);', milestoneUpgradeMigration, 'Milestone upgrades metadata check')
  runSqlFile(containerName, resolve(root, 'supabase/tests/seasonal-milestone-standings.sql'), 'Milestone standings regression')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/seasonal-milestone-upgrades.sql'), 'Seasonal milestone upgrades test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/club-profile-lookup.sql'), 'Club profile lookup test')
  console.log('Checking standings smoke tests with milestone upgrades (0262) active...')
  checkStandingsSmoke(dbPort)

  // Both changes replace profile and club reads. Undo 0262 first. Verify the
  // exact post-0244 definitions, then run the unchanged read-switch parity
  // suite (which also compares the legacy medal gallery, intentionally changed by 0262).
  runSqlFile(containerName, resolve(root, 'supabase/rollback/seasonal_milestone_upgrades.sql'), 'Milestone upgrades rollback')
  runSql(containerName, 'select db_verify.assert_milestone_upgrade_functions(true);', milestoneUpgradeMigration, 'Milestone upgrades rollback check')
  checkReadSwitch(dbPort)
  runSqlFile(containerName, resolve(root, 'supabase/tests/standings-reads.sql'), 'Standings reads test')
  checkStandingsSmoke(dbPort)
  // Prove that the rollback restores the pre-switch definitions and ACLs. Keep running the
  // legacy suites below as well: some exercise the caches, and others still seed only results.
  runSqlFile(containerName, resolve(root, 'supabase/rollback/legacy_ranking_reads.sql'), 'Read switch rollback')
  runSqlFile(containerName, resolve(root, 'supabase/tests/read-switch-rollback.sql'), 'Read switch rollback check')
  console.log('Read switch checked and rolled back to the pre-switch bodies for the tests below.')
  checkQuickPlayPruneAnchor(dbPort)
  checkQuickPlayCatalogAdmission(dbPort)
  checkWeekendRotation(dbPort)
  checkWeekendRankingCache(dbPort)
  checkRoomGiftNames(dbPort)
  checkBlackFridayBilling(dbPort)
  checkWooviRenewals(dbPort)
  checkDoubleCharges(dbPort)
  checkStripeMemberRail(dbPort)
  checkStripeWebhookSavedPeriod(dbPort)
  checkOnePixCharge(dbPort)
  checkPixMemberToPatron(dbPort)
  checkPixAutomaticFirstPayment(dbPort)
  checkStripeMemberGift(dbPort)
  console.log(`Running ${basename(smokePath)}...`)
  runSqlFile(containerName, smokePath, 'Smoke test')
  runSqlFile(containerName, weekendSmokePath, 'Weekend League smoke test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/weekend-edition-frames.sql'), 'Weekend edition frames test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/weekend-pix-tiers.sql'), 'Weekend Pix by paid tier test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/patron-leagues.sql'), 'Patrono leagues test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/profile-cache.sql'), 'Profile cache smoke test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/season-cache-refresh.sql'), 'Season cache refresh test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/club-entrances.sql'), 'Club entrances test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/club-kits.sql'), 'Club kits test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/series-table-cache.sql'), 'Série table cache test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/ranking-reads-cache.sql'), 'Ranking reads cache test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/passport-own-rooms.sql'), 'Passport own rooms test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/room-gift-accounts.sql'), 'Room gift accounts test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/mp-room-share-summary.sql'), 'Room share preview of a Durable Object room test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/passport-miles.sql'), 'Passport miles test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/live-achievement-frames.sql'), 'Live achievement frames test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/chat-message-author.sql'), 'Chat message author test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/account-deletion-chat.sql'), 'Account deletion chat test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/friend-dm-summaries.sql'), 'Friend message summaries test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/name-reset-h2h-slug.sql'), 'Name reset head-to-head and slug test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/profile-slug-insert-collision.sql'), 'Profile slug insert collision test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/league-ranks-cache.sql'), 'League ranks cache test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/multiplayer-incident.sql'), 'Multiplayer incident regression')
  runSqlFile(containerName, resolve(root, 'supabase/tests/multiplayer-refusals.sql'), 'Multiplayer refusals test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/multiplayer-quick-play.sql'), '"Jogar agora" entries test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/quick-play-prune-anchor.sql'), '"Jogar agora" prune anchor test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/quick-play-catalog-admission.sql'), '"Jogar agora" catalog admission test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/chat-moderators.sql'), 'Chat moderator smoke test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/moderation-name-reset.sql'), 'Moderation name reset test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/moderation-name-reset-rate-limit.sql'), 'Moderation name reset ceiling test')
  const panelResetTest = runCommand('npx', ['vitest', 'run', 'tests/admin-name-reset-db.test.ts'], {
    stdio: 'inherit',
    timeout: 60_000,
    env: { ...commandEnvironment, ADMIN_NAME_RESET_DB_CONTAINER: containerName },
  })
  if (panelResetTest.status !== 0) failCommand('Admin panel name reset test', panelResetTest)
  await checkNameFilterParity(containerName)
  runSqlFile(containerName, resolve(root, 'supabase/tests/name-filter.sql'), 'Name filter test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/replay-pool-hashes.sql'), 'Replay pool hashes test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/daily-published-values.sql'), 'Daily published values test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/daily-streak-shields.sql'), 'Daily streak shields test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/trophy-career-recount.sql'), 'Trophy room career recount test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/trophy-career-recount-v1.sql'), 'Trophy room career recount v1 test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/store-subscription.sql'), 'Store subscription billing test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/patron-monthly-gift.sql'), 'Patrono monthly gift test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/daily-rematches.sql'), 'Daily rematches test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/black-friday.sql'), 'Black Friday billing smoke test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/black-friday-usd.sql'), 'Black Friday USD billing test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/stripe-clock-settlement.sql'), 'Stripe clock settlement test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/stripe-takeback.sql'), 'Stripe takeback test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/stripe-saved-pix-period.sql'), 'Stripe saved Pix period test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/stripe-replaced-pix-period.sql'), 'Stripe replaced Pix period test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/asaas-recovered-period.sql'), 'Asaas recovered period test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/black-2026-frame.sql'), 'Black 26 frame test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/patron-season-frames.sql'), 'Patrono season frames test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/woovi-renewal.sql'), 'Woovi renewal test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/woovi-first-installment.sql'), 'Woovi first installment test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/billing-payments.sql'), 'Billing payments test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/plan-change-job.sql'), 'Plan change job test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/annual-switch-offer.sql'), 'Annual offer to monthly members test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/member-trial.sql'), 'Member trial test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/member-trial-email.sql'), 'Member trial email test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/email-broadcast-audiences.sql'), 'Email broadcast audiences test')
  runMigrationReplayTest(containerName, resolve(root, 'supabase/tests/push-notifications.sql'), 'Push notifications test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/email-holdout-report.sql'), 'Email holdout report test')
  runSqlFile(containerName, resolve(root, 'supabase/tests/engine-version-guards.sql'), 'Engine version guards test')
  console.log('Database smoke tests passed, including multiplayer incident regressions.')
} catch (error) {
  failure = error
  if (error instanceof SqlFailure) {
    console.error(`${error.kind} failed: ${error.filename}`)
    if (error.output) {
      process.stderr.write(error.output.endsWith('\n') ? error.output : `${error.output}\n`)
    }
    if (error.timedOut) console.error(`${error.kind} timed out.`)
  } else {
    console.error(error instanceof Error ? error.message : String(error))
  }
} finally {
  suiteTypeCheck?.stop()
  if (startupAttempted && !keep) {
    try {
      runSupabase(['stop', '--no-backup'], 'Supabase teardown', 120_000)
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      if (!failure) failure = error
    }
  } else if (startupAttempted) {
    console.log(`Keeping ${containerName} running for debugging.`)
  }
}

if (failure) process.exit(1)
