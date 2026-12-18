// npm run flags:bump (scripts/flags-bump.mjs): the plan it writes to KV. Nothing here runs wrangler.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bumpPlan, CLIENT_FLAGS_KEY, kvArgs, parseStored, registryFlagKeys } from '../scripts/flags-bump.mjs'
import { CLIENT_FLAGS_KEY as WORKER_KEY, parseClientFlags } from '../workers/mp-api/src/clientFlags'
import { REMOTE_FLAG_KEYS } from '../src/flags/registry'

const NOW = Date.parse('2026-12-18T12:00:00Z')
const SECONDS = Math.floor(NOW / 1000)
const flagKeys = registryFlagKeys(readFileSync('src/flags/registry.ts', 'utf8'))

describe('flags:bump', () => {
  it('reads the flags of the registry and writes the key mp-api reads', () => {
    expect(flagKeys).toEqual([...REMOTE_FLAG_KEYS])
    expect(CLIENT_FLAGS_KEY).toBe(WORKER_KEY)
  })

  it('moves the epoch forward and keeps the kill list without --off', () => {
    const plan = bumpPlan({ args: ['--env', 'staging'], stored: { epoch: 5, off: ['match_3d'] }, flagKeys, now: NOW })
    expect(plan).toEqual({ ok: true, target: 'staging', value: { epoch: SECONDS, off: ['match_3d'] } })
    const ahead = bumpPlan({ args: ['--env', 'production'], stored: { epoch: SECONDS + 10, off: [] }, flagKeys, now: NOW })
    expect(ahead).toMatchObject({ ok: true, value: { epoch: SECONDS + 11 } })
    expect(bumpPlan({ args: ['--env', 'staging'], stored: null, flagKeys, now: NOW })).toMatchObject({ value: { epoch: SECONDS, off: [] } })
  })

  it('replaces or clears the kill list with --off, registry flags only', () => {
    const stored = { epoch: 1, off: ['match_3d'] }
    expect(bumpPlan({ args: ['--env', 'staging', '--off', 'career_mode, match_3d,career_mode'], stored, flagKeys, now: NOW }))
      .toMatchObject({ ok: true, value: { off: ['career_mode', 'match_3d'] } })
    expect(bumpPlan({ args: ['--env', 'staging', '--off', 'none'], stored, flagKeys, now: NOW }))
      .toMatchObject({ ok: true, value: { off: [] } })
    expect(bumpPlan({ args: ['--env', 'staging', '--off', 'match_4d'], stored, flagKeys, now: NOW }))
      .toMatchObject({ ok: false, error: expect.stringContaining('Unknown flag: match_4d') })
    expect(bumpPlan({ args: ['--env', 'staging', '--off'], stored, flagKeys, now: NOW })).toMatchObject({ ok: false })
    expect(bumpPlan({ args: ['--env', 'staging', '--off', '--dry-run'], stored, flagKeys, now: NOW })).toMatchObject({ ok: false })
  })

  it('refuses any other environment', () => {
    for (const args of [[], ['--env'], ['--env', 'prod'], ['--env', 'dev']]) {
      expect(bumpPlan({ args, stored: null, flagKeys, now: NOW })).toEqual({ ok: false, error: 'Pass --env staging or --env production.' })
    }
  })

  it('writes a value mp-api accepts', () => {
    const plan = bumpPlan({ args: ['--env', 'staging', '--off', 'match_3d'], stored: null, flagKeys, now: NOW })
    expect(plan.ok && parseClientFlags(JSON.stringify(plan.value))).toEqual({ epoch: SECONDS, off: ['match_3d'] })
  })

  it('reads the stored value from the output of wrangler', () => {
    expect(parseStored('Proxy environment variables detected.\n{"epoch":7,"off":["match_3d"]}\n')).toEqual({ epoch: 7, off: ['match_3d'] })
    expect(parseStored('Value not found')).toBeNull()
    expect(parseStored('')).toBeNull()
  })

  it('addresses the FLAGS namespace of mp-api in the chosen environment', () => {
    expect(kvArgs('get', 'staging', ['--text'])).toEqual([
      'kv', 'key', 'get', 'CLIENT_FLAGS_EPOCH', '--text', '--binding', 'FLAGS',
      '--env', 'staging', '--config', 'workers/mp-api/wrangler.jsonc', '--remote',
    ])
    expect(kvArgs('put', 'production', ['{"epoch":1,"off":[]}'], 'abc123')).toEqual([
      'kv', 'key', 'put', 'CLIENT_FLAGS_EPOCH', '{"epoch":1,"off":[]}', '--namespace-id', 'abc123',
      '--env', 'production', '--config', 'workers/mp-api/wrangler.jsonc', '--remote',
    ])
  })
})
