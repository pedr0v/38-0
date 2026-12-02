#!/usr/bin/env node
// Downloads into the Deno cache every remote module that the given entrypoints import at run time,
// checked against deno.lock, so that the step that runs them finds every module on disk.
// `npm run functions:check` does the same for the types of the Edge Functions. Why:
// scripts/denoModules.mjs.
//
//   npm run deno:cache -- <file or folder>...
//
// A folder stands for the `.ts` files in it.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { DENO_LOCKFILE, DENO_MODULE_FLAGS, denoEntrypoints, runDenoCommand } from './denoModules.mjs'

const root = resolve(import.meta.dirname, '..')

function fail(message) {
  console.error(message)
  process.exit(1)
}

const paths = process.argv.slice(2)
if (!paths.length) fail('Usage: npm run deno:cache -- <file or folder>...')
if (!existsSync(DENO_LOCKFILE)) fail('No deno.lock file found.')

let entrypoints = []
try {
  entrypoints = [...new Set(paths.flatMap((path) => denoEntrypoints(resolve(root, path))))]
} catch (error) {
  fail(error.message)
}
if (!entrypoints.length) fail(`No Deno entrypoint found in: ${paths.join(', ')}`)

process.exit(runDenoCommand({
  args: ['cache', '--allow-import', ...DENO_MODULE_FLAGS, ...entrypoints],
  cwd: root,
}))
