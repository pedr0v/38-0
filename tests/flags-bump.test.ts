// npm run flags:bump (scripts/flags-bump.mjs): the plan it writes to KV. Nothing here runs wrangler.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  bumpPlan, CLIENT_FLAGS_KEY, kvArgs, kvListArgs, parseKeyList, parseStored, readStored, registryFlagKeys,
} from '../scripts/flags-bump.mjs'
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

  // What remote wrangler 4.110 prints when `kv key get` gets a 404: it throws and exits 1.
  const REMOTE_404 = {
    status: 1,
    stdout: '',
    stderr: '✘ [ERROR] Failed to fetch https://api.cloudflare.com/client/v4/accounts/acc/storage/kv/namespaces/ns/values/CLIENT_FLAGS_EPOCH - 404: Not Found\n',
  }
  const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' })
  function wranglerStub(get: { status: number; stdout: string; stderr: string }, list?: { status: number; stdout: string; stderr: string }) {
    const calls: string[][] = []
    const run = (args: string[]) => {
      calls.push(args)
      if (args[2] === 'get') return get
      if (args[2] === 'list' && list) return list
      throw new Error(`unexpected wrangler call: ${args.join(' ')}`)
    }
    return { run, calls }
  }

  it('starts the first epoch at now when remote wrangler answers 404 and the key is not listed', () => {
    const { run, calls } = wranglerStub(REMOTE_404, ok('[]\n'))
    const read = readStored(run, 'production')
    expect(read).toEqual({ ok: true, stored: null })
    expect(calls).toEqual([kvArgs('get', 'production', ['--text']), kvListArgs('production')])
    expect(bumpPlan({ args: ['--env', 'production'], stored: read.ok && 'stored' in read ? read.stored : undefined, flagKeys, now: NOW }))
      .toEqual({ ok: true, target: 'production', value: { epoch: SECONDS, off: [] } })
  })

  it('still reads a missing key from the stdout of local wrangler, without listing', () => {
    const { run, calls } = wranglerStub(ok('Value not found\n'))
    expect(readStored(run, 'staging')).toEqual({ ok: true, stored: null })
    expect(calls).toHaveLength(1)
    expect(readStored(wranglerStub(ok('{"epoch":7,"off":[]}\n')).run, 'staging')).toEqual({ ok: true, stored: { epoch: 7, off: [] } })
  })

  it('writes nothing when the read fails for any other reason', () => {
    const unread = { ok: false, error: 'The current epoch could not be read. Nothing was written.' }
    const auth = wranglerStub({ status: 1, stdout: '', stderr: 'Failed to fetch ... - 403: Forbidden\n' })
    expect(readStored(auth.run, 'staging')).toMatchObject(unread)
    expect(auth.calls).toHaveLength(1)
    // A wrong --namespace-id also answers 404, but then the listing fails too.
    const namespace = wranglerStub(REMOTE_404, { status: 1, stdout: '', stderr: 'Failed to fetch ... - 404: Not Found\n' })
    expect(readStored(namespace.run, 'staging', 'wrong')).toMatchObject(unread)
    expect(namespace.calls[1]).toEqual(kvListArgs('staging', 'wrong'))
    const listed = wranglerStub(REMOTE_404, ok('[\n  {\n    "name": "CLIENT_FLAGS_EPOCH"\n  }\n]\n'))
    expect(readStored(listed.run, 'staging')).toMatchObject(unread)
    expect(readStored(wranglerStub(ok('hello')).run, 'staging'))
      .toMatchObject({ ok: false, error: 'The stored CLIENT_FLAGS_EPOCH is not an epoch. Nothing was written.' })
  })

  it('reads the key names from the output of kv key list', () => {
    expect(parseKeyList('[\n  {\n    "name": "CLIENT_FLAGS_EPOCH"\n  }\n]')).toEqual(['CLIENT_FLAGS_EPOCH'])
    expect(parseKeyList('Proxy environment variables detected.\n[]\n')).toEqual([])
    expect(parseKeyList('')).toBeNull()
    expect(parseKeyList('[oops')).toBeNull()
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
    expect(kvListArgs('staging')).toEqual([
      'kv', 'key', 'list', '--prefix', 'CLIENT_FLAGS_EPOCH', '--binding', 'FLAGS',
      '--env', 'staging', '--config', 'workers/mp-api/wrangler.jsonc', '--remote',
    ])
  })
})
