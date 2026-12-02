import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { DENO_MODULE_FLAGS, functionEntrypoints as listFunctionEntrypoints, runDenoCommand } from './denoModules.mjs'

const root = resolve(import.meta.dirname, '..')
const functionsDir = resolve(root, 'supabase/functions')
const lockfile = resolve(root, 'deno.lock')

function fail(message) {
  console.error(message)
  process.exit(1)
}

function denoAvailable() {
  const result = spawnSync('deno', ['--version'], { cwd: root, stdio: 'ignore', shell: false })
  return result.status === 0
}

if (!existsSync(functionsDir)) {
  fail('No supabase/functions directory found.')
}

if (!existsSync(lockfile)) {
  fail('No deno.lock file found. Regenerate it intentionally before checking Edge Functions.')
}

if (!denoAvailable()) {
  fail([
    'Deno is required to type-check Supabase Edge Functions.',
    'Install it with: HOMEBREW_NO_AUTO_UPDATE=1 brew install deno',
  ].join('\n'))
}

const functionEntrypoints = listFunctionEntrypoints(functionsDir)

if (!functionEntrypoints.length) {
  fail('No Supabase Edge Function entrypoints found.')
}

// The types of the functions come from remote modules, checked against deno.lock with `--frozen`
// (DENO_MODULE_FLAGS), and the ones of supabase-js from node_modules. In CI, the step output
// `downloaded` says whether one had to be downloaded (scripts/denoModules.mjs).
const status = runDenoCommand({
  args: [
    'check',
    '--allow-import',
    ...DENO_MODULE_FLAGS,
    ...functionEntrypoints,
  ],
  cwd: root,
})

process.exit(status)
