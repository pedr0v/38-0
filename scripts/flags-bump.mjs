// npm run flags:bump -- --env <staging|production> [--off <flag,flag> | --off none] [--dry-run]
//     [--namespace-id <id>]
//
// Moves the flag epoch of the client (workers/mp-api/src/clientFlags.ts, KV key CLIENT_FLAGS_EPOCH
// of mp-api's FLAGS namespace). Run it right after changing a flag in PostHog: every device that is
// open reads the new epoch within about a minute when it comes back to the front, and within a few
// minutes while it stays in front, then asks PostHog once for its flags (src/remoteFlags.ts).
//
// `--off` replaces the kill list: those flags turn off on every device that reads the epoch,
// without asking PostHog, and stay off until a later bump leaves them out (`--off none` clears the
// list). With no `--off` the list stays as it is. Only flags of src/flags/registry.ts are accepted.
//
// The new epoch is the current time in seconds, or the stored epoch + 1 when that is larger, so it
// always moves forward, also over a value written by hand. `--dry-run` prints what it would write.
// `--namespace-id` writes to that namespace when wrangler cannot resolve the FLAGS binding.
//
// A release step like mp:deploy (AGENTS.md, "No credentials, no deploys"): it needs a Cloudflare
// login and is never run from a pull request or its CI.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')

export const CLIENT_FLAGS_KEY = 'CLIENT_FLAGS_EPOCH'
export const FLAG_ENVIRONMENTS = ['staging', 'production']
// The kill list of the route keeps 32 names at most (CLIENT_FLAGS_OFF_MAX).
const OFF_MAX = 32

function option(args, name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}

/** The flag keys of src/flags/registry.ts, read from its source (a script cannot import the .ts). */
export function registryFlagKeys(source) {
  const block = /export const flagRegistry = \{([\s\S]*?)\n\}/.exec(source)
  if (!block) return []
  return [...block[1].matchAll(/^\s+([a-z][a-z0-9_]*):\s*\{/gm)].map((match) => match[1])
}

/** The value kept in KV, from the output of `wrangler kv key get`: null when there is none. */
export function parseStored(output) {
  const lines = String(output ?? '').split('\n').map((line) => line.trim()).filter(Boolean)
  for (const line of lines.reverse()) {
    let value
    try {
      value = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const epoch = Number.isSafeInteger(value.epoch) && value.epoch >= 0 ? value.epoch : 0
    const off = Array.isArray(value.off) ? value.off.filter((name) => typeof name === 'string') : []
    return { epoch, off }
  }
  return null
}

/** What a bump writes: `{ ok, target, value }`, or `{ ok: false, error }`. */
export function bumpPlan({ args, stored, flagKeys, now }) {
  const target = option(args, '--env')
  if (!FLAG_ENVIRONMENTS.includes(target)) return { ok: false, error: 'Pass --env staging or --env production.' }
  let off = stored?.off ?? []
  if (args.includes('--off')) {
    const raw = option(args, '--off')
    if (!raw || raw.startsWith('--')) return { ok: false, error: 'Pass --off <flag,flag> or --off none.' }
    off = raw === 'none' ? [] : [...new Set(raw.split(',').map((name) => name.trim()).filter(Boolean))]
    const unknown = off.filter((name) => !flagKeys.includes(name))
    if (unknown.length > 0) return { ok: false, error: `Unknown flag: ${unknown.join(', ')}. Known: ${flagKeys.join(', ')}.` }
    if (off.length > OFF_MAX) return { ok: false, error: `At most ${OFF_MAX} flags in the kill list.` }
  }
  const epoch = Math.max((stored?.epoch ?? 0) + 1, Math.floor(now / 1000))
  return { ok: true, target, value: { epoch, off } }
}

function namespaceArgs(target, namespaceId) {
  return [
    ...(namespaceId ? ['--namespace-id', namespaceId] : ['--binding', 'FLAGS']),
    '--env', target, '--config', 'workers/mp-api/wrangler.jsonc', '--remote',
  ]
}

/** The wrangler arguments of a KV command on mp-api's FLAGS namespace of `target`. */
export function kvArgs(verb, target, rest, namespaceId) {
  return ['kv', 'key', verb, CLIENT_FLAGS_KEY, ...rest, ...namespaceArgs(target, namespaceId)]
}

/** The wrangler arguments that list the keys named like CLIENT_FLAGS_KEY in that namespace. */
export function kvListArgs(target, namespaceId) {
  return ['kv', 'key', 'list', '--prefix', CLIENT_FLAGS_KEY, ...namespaceArgs(target, namespaceId)]
}

/** The key names in the output of `wrangler kv key list` (a JSON array), or null when it is not one. */
export function parseKeyList(output) {
  const text = String(output ?? '')
  const start = text.search(/^\s*\[/m)
  if (start < 0) return null
  try {
    const keys = JSON.parse(text.slice(start))
    return Array.isArray(keys) ? keys.map((key) => key?.name).filter((name) => typeof name === 'string') : null
  } catch {
    return null
  }
}

/**
 * The value stored before a bump: `{ ok: true, stored }`, with `stored` null when the key does not
 * exist yet, or `{ ok: false, error, detail }`. `run(args)` runs wrangler and returns its
 * `{ status, stdout, stderr }`.
 */
export function readStored(run, target, namespaceId) {
  const read = run(kvArgs('get', target, ['--text'], namespaceId))
  if (read.status === 0) {
    const stored = parseStored(read.stdout)
    if (stored !== null) return { ok: true, stored }
    // Local wrangler prints this for a missing key and exits 0.
    if (/value not found/i.test(read.stdout ?? '')) return { ok: true, stored: null }
    return { ok: false, error: `The stored ${CLIENT_FLAGS_KEY} is not an epoch. Nothing was written.` }
  }
  const failure = { ok: false, error: 'The current epoch could not be read. Nothing was written.', detail: read.stderr }
  // Remote wrangler throws "Failed to fetch <url> - 404: Not Found" for a missing key, but a missing
  // namespace answers 404 too: only a listing without the key proves there is no epoch yet.
  if (!/\b404\b|not found/i.test(`${read.stderr ?? ''}\n${read.stdout ?? ''}`)) return failure
  const list = run(kvListArgs(target, namespaceId))
  const names = list.status === 0 ? parseKeyList(list.stdout) : null
  if (names === null) return { ...failure, detail: list.stderr || read.stderr }
  if (names.includes(CLIENT_FLAGS_KEY)) return failure
  return { ok: true, stored: null }
}

function wrangler(args, capture) {
  const cli = resolve(root, 'node_modules/wrangler/bin/wrangler.js')
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root, shell: false, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  })
}

function bump(args) {
  const target = option(args, '--env')
  if (!FLAG_ENVIRONMENTS.includes(target)) {
    console.error('Pass --env staging or --env production.')
    return 1
  }
  const namespaceId = option(args, '--namespace-id')
  const read = readStored((wranglerArgs) => wrangler(wranglerArgs, true), target, namespaceId)
  if (!read.ok) {
    if (read.detail) process.stderr.write(read.detail.endsWith('\n') ? read.detail : `${read.detail}\n`)
    console.error(read.error)
    return 1
  }
  const { stored } = read
  const flagKeys = registryFlagKeys(readFileSync(resolve(root, 'src/flags/registry.ts'), 'utf8'))
  const plan = bumpPlan({ args, stored, flagKeys, now: Date.now() })
  if (!plan.ok) {
    console.error(plan.error)
    return 1
  }
  const value = JSON.stringify(plan.value)
  const from = stored ? `epoch ${stored.epoch}, off [${stored.off.join(', ')}]` : 'no epoch'
  console.log(`${target}: ${from} -> epoch ${plan.value.epoch}, off [${plan.value.off.join(', ')}]`)
  if (args.includes('--dry-run')) return 0
  if (wrangler(kvArgs('put', target, [value], namespaceId), false).status !== 0) {
    console.error('The new epoch could not be written.')
    return 1
  }
  console.log('Written. mp-api serves it within 30 s; open devices ask PostHog within a few minutes.')
  return 0
}

if (import.meta.main) process.exit(bump(process.argv.slice(2)))
