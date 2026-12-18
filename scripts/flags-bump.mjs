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

/** The wrangler arguments of a KV command on mp-api's FLAGS namespace of `target`. */
export function kvArgs(verb, target, rest, namespaceId) {
  return [
    'kv', 'key', verb, CLIENT_FLAGS_KEY, ...rest,
    ...(namespaceId ? ['--namespace-id', namespaceId] : ['--binding', 'FLAGS']),
    '--env', target, '--config', 'workers/mp-api/wrangler.jsonc', '--remote',
  ]
}

function wrangler(args, capture) {
  const cli = resolve(root, 'node_modules/wrangler/bin/wrangler.js')
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: root, shell: false, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  })
}

function bump(args) {
  const target = option(args, '--env')
  if (!FLAG_ENVIRONMENTS.includes(target)) {
    console.error('Pass --env staging or --env production.')
    return 1
  }
  const namespaceId = option(args, '--namespace-id')
  const read = wrangler(kvArgs('get', target, ['--text'], namespaceId), true)
  if (read.status !== 0) {
    console.error('The current epoch could not be read. Nothing was written.')
    return 1
  }
  const stored = parseStored(read.stdout)
  if (stored === null && !/not found/i.test(read.stdout)) {
    console.error(`The stored ${CLIENT_FLAGS_KEY} is not an epoch. Nothing was written.`)
    return 1
  }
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
