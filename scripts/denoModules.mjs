// The remote modules of the Deno commands of CI: downloaded once, checked against deno.lock and
// kept in the Actions cache. Used by `npm run functions:check` and `npm run deno:cache`.
//
// The Edge Functions import supabase-js and Stripe from esm.sh, and deno.lock pins the hash of
// every file. esm.sh rebuilds a module now and then, and the new build has other bytes under the
// same URL: in November 2026 its origin served a tslib@2.8.1/denonext/tslib.mjs built in October
// 2026, while most Cloudflare edges still held the 2025 build that deno.lock pins. A runner that
// reached an edge without the old copy got the new bytes, and Deno stopped with "Integrity check
// failed for remote specifier", on a commit that changed nothing. Asking again from the same runner
// does not help (four tries over 3.5 minutes got the same new bytes); another runner usually does.
//
// Two things keep CI off those bytes:
//
// - supabase-js does not come from esm.sh at all. Every Deno command of the tests and of
//   `functions:check` runs with DENO_MODULE_FLAGS, whose import map (scripts/deno-import-map.json)
//   points the esm.sh URL of the functions at `npm:@supabase/supabase-js` of the same version,
//   which Deno reads from node_modules: the package that package-lock.json pins with the hash of
//   the npm registry, whose files never change. The functions themselves keep their esm.sh import,
//   so production does not change. tests/deno-modules.test.ts fails when the version of the
//   functions, of the import map and of package-lock.json are not the same one.
// - What is left on esm.sh (Stripe) is asked for only once: the workflow restores the Deno cache
//   before these commands and saves it again whenever one of them downloaded a file, and the next
//   runs find the checked bytes on disk.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

export const DENO_LOCKFILE = resolve(root, 'deno.lock')
export const DENO_IMPORT_MAP = resolve(root, 'scripts/deno-import-map.json')

/**
 * The flags of every Deno command of the tests and of CI that loads the code of the functions:
 * the remote modules are checked against deno.lock (`--frozen` fails instead of updating it), and
 * supabase-js comes from node_modules instead of esm.sh.
 */
export const DENO_MODULE_FLAGS = Object.freeze(['--lock', DENO_LOCKFILE, '--frozen', '--import-map', DENO_IMPORT_MAP])

export const INTEGRITY_FAILURE = /Integrity check failed for remote specifier/

/** The `index.ts` of every Edge Function in `functionsDir` (the folders that do not start with `_`). */
export function functionEntrypoints(functionsDir) {
  return readdirSync(functionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => resolve(functionsDir, entry.name, 'index.ts'))
    .filter((path) => existsSync(path))
    .sort()
}

/** The files Deno starts from in `path`: the file itself or, for a folder, the `.ts` files in it. */
export function denoEntrypoints(path) {
  if (!existsSync(path)) throw new Error(`${path} does not exist.`)
  if (!statSync(path).isDirectory()) return [resolve(path)]
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => resolve(path, entry.name))
    .sort()
}

/** Every file under `dirs`: path → size and modification time. A folder that does not exist has none. */
export function filesUnder(dirs) {
  const files = new Map()
  const walk = (dir) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(path)
      } else {
        const { size, mtimeMs } = statSync(path)
        files.set(path, `${size}:${mtimeMs}`)
      }
    }
  }
  dirs.forEach(walk)
  return files
}

/** How many files of `after` are new or were written again since `before`. */
export function writtenFiles(before, after) {
  let written = 0
  for (const [path, stamp] of after) if (before.get(path) !== stamp) written += 1
  return written
}

/** The folders where Deno keeps the modules it downloads (remote and JSR modules, npm packages). */
function moduleDirs(spawn, cwd) {
  const info = spawn('deno', ['info', '--json'], { cwd, encoding: 'utf8', shell: false })
  if (info.status !== 0) return null
  const { modulesCache, npmCache } = JSON.parse(info.stdout)
  return [modulesCache, npmCache].filter((dir) => typeof dir === 'string')
}

/**
 * Runs `deno <args>`, a command that may download modules, and returns its exit code. In GitHub
 * Actions a command that passed sets the step output `downloaded`: `true` when it wrote a module
 * file (a new one, or one that replaces a copy that did not match the lockfile), which is when the
 * workflow saves the Deno cache. A failed command sets nothing, so the cache is never saved from it.
 */
export function runDenoCommand({
  args,
  cwd,
  spawn = spawnSync,
  log = console.log,
  writeStderr = (text) => { process.stderr.write(text) },
  outputFile = process.env.GITHUB_OUTPUT,
}) {
  const dirs = moduleDirs(spawn, cwd)
  if (!dirs) {
    log('Deno is required. Install it with: HOMEBREW_NO_AUTO_UPDATE=1 brew install deno')
    return 1
  }
  const before = filesUnder(dirs)
  // stderr is read to recognise the integrity failure, then printed as Deno wrote it.
  const result = spawn('deno', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['inherit', 'inherit', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
    shell: false,
  })
  if (result.stderr) writeStderr(result.stderr)
  if (result.status !== 0) {
    if (result.error) log(`Could not run deno: ${result.error.message}`)
    if (INTEGRITY_FAILURE.test(result.stderr ?? '')) {
      log([
        '',
        'A remote module does not match deno.lock: the host served other bytes under the same URL.',
        'esm.sh does it when it rebuilds a module, and which build a runner gets depends on the',
        'Cloudflare edge it reaches. Run the job again: another runner usually gets the pinned bytes,',
        'and once a run passes they are kept in the Actions cache (scripts/denoModules.mjs).',
        'Change deno.lock only if the module really changed, and review the diff of the lockfile.',
      ].join('\n'))
    }
    return result.status ?? 1
  }
  const written = writtenFiles(before, filesUnder(dirs))
  if (written) log(`deno: downloaded ${written} module file${written === 1 ? '' : 's'}, checked against deno.lock.`)
  if (outputFile) appendFileSync(outputFile, `downloaded=${written > 0}\n`)
  return 0
}
