// npm run mp:deploy (scripts/mp-workers.mjs): what it refuses, and what it would run.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { unstable_readConfig } from 'wrangler'
import { deployPlan, MP_ENVIRONMENTS, poolsPlan, REPLAY_POOL_BUCKETS, replayPoolFileHash, replayPoolPinnedKey } from '../scripts/mp-workers.mjs'
import { replayPoolContentHash } from '../supabase/functions/_shared/replayPoolHash.ts'
import { replayPoolPinnedPath } from '../workers/mp-rooms/src/roomPools.ts'

const rootDir = resolve(import.meta.dirname, '..')
const clean = { dirty: false, head: 'aaa111', originMain: 'aaa111' }
const env = { VITE_SUPABASE_URL: 'https://project-ref.supabase.co/' }

// The config as wrangler reads it for one environment (undefined = the top level).
function wranglerConfig(worker: string, env?: string) {
  return unstable_readConfig({ config: resolve(rootDir, `workers/${worker}/wrangler.jsonc`), env })
}

describe('mp:pools plan', () => {
  const A = 'a'.repeat(64)
  const B = 'b'.repeat(64)
  const files = [
    { key: 'v8/multi-brasileirao.json', path: '/tmp/x/v8/multi-brasileirao.json', hash: A },
    { key: 'v8/br.json', path: '/tmp/x/v8/br.json', hash: A },
    { key: 'v7/multi-wc2026.json', path: '/tmp/x/v7/multi-wc2026.json', hash: B },
    { key: 'v8/season.json', path: '/tmp/x/v8/season.json', hash: B },
  ]
  const put = (key: string, path: string) => ['r2', 'object', 'put', `mp-replay-pools-staging/${key}`, '--file', path, '--content-type', 'application/json', '--remote']

  it('writes only the rooms\' pool files, each first under its hash and then under its group, into the environment\'s bucket', () => {
    expect(poolsPlan({ args: ['--env', 'staging'], files })).toEqual({
      ok: true,
      target: 'staging',
      bucket: 'mp-replay-pools-staging',
      commands: [
        put(`v8/multi-brasileirao/${A}.json`, '/tmp/x/v8/multi-brasileirao.json'),
        put('v8/multi-brasileirao.json', '/tmp/x/v8/multi-brasileirao.json'),
        put(`v7/multi-wc2026/${B}.json`, '/tmp/x/v7/multi-wc2026.json'),
        put('v7/multi-wc2026.json', '/tmp/x/v7/multi-wc2026.json'),
      ],
    })
    expect(poolsPlan({ args: ['--env', 'production'], files })).toMatchObject({ ok: true, bucket: 'mp-replay-pools' })
  })

  it('refuses another environment, and an export with no room pool', () => {
    expect(poolsPlan({ args: [], files })).toEqual({ ok: false, error: 'Pass --env staging or --env production.' })
    expect(poolsPlan({ args: ['--env', 'dev'], files })).toMatchObject({ ok: false })
    expect(poolsPlan({ args: ['--env', 'toString'], files })).toMatchObject({ ok: false })
    expect(poolsPlan({ args: ['--env', 'staging'], files: files.filter((file) => !file.key.includes('multi-')) })).toEqual({ ok: false, error: 'No room pool was exported.' })
    expect(poolsPlan({ args: ['--env', 'staging'], files: [{ key: '../v8/multi-x.json', path: '/x', hash: A }, { key: 'v8/multi-x.json/../y', path: '/y', hash: A }] })).toMatchObject({ ok: false })
    expect(poolsPlan({ args: ['--env', 'staging'], files: [{ key: 'v8/multi-x.json', path: '/x', hash: 'A'.repeat(64) }] })).toEqual({ ok: false, error: 'A room pool has no hash.' })
    expect(poolsPlan({ args: ['--env', 'staging'], files: [{ key: 'v8/multi-x.json', path: '/x', hash: '../y' }] })).toEqual({ ok: false, error: 'A room pool has no hash.' })
  })

  it('hashes a file as the room does, and keeps the copy where the room looks for it', async () => {
    const text = JSON.stringify({ engineVersion: 8, pool: 'multi-x', generatedAt: '2026-11-27T12:00:00.000Z', pools: { 'x:base': [{ id: 'é', overall: 80 }], 'y:cup': [] } })
    const hash = await replayPoolContentHash(JSON.parse(text).pools)
    expect(replayPoolFileHash(text)).toBe(hash)
    expect(replayPoolPinnedKey('v8/multi-x.json', hash)).toBe(replayPoolPinnedPath('multi-x', 8, hash))
  })
})

describe('mp:deploy plan', () => {
  it('deploys mp-rooms before mp-api and gives the Supabase project to mp-api only', () => {
    const plan = deployPlan({ args: ['--env', 'staging'], env, git: clean })
    expect(plan).toEqual({
      ok: true,
      target: 'staging',
      probeUrl: 'https://mp-staging.38zero.com.br/v1/probe',
      commands: [
        ['deploy', '--config', 'workers/mp-rooms/wrangler.jsonc', '--env', 'staging'],
        ['deploy', '--config', 'workers/mp-api/wrangler.jsonc', '--env', 'staging', '--var', 'SUPABASE_URL:https://project-ref.supabase.co'],
      ],
    })
    const one = deployPlan({ args: ['--env', 'production', '--only', 'mp-api'], env, git: clean })
    expect(one.ok && one.commands).toEqual([
      ['deploy', '--config', 'workers/mp-api/wrangler.jsonc', '--env', 'production', '--var', 'SUPABASE_URL:https://project-ref.supabase.co'],
    ])
  })

  it('refuses a missing or unknown environment and an unknown worker', () => {
    expect(deployPlan({ args: [], env, git: clean }).ok).toBe(false)
    expect(deployPlan({ args: ['--env', 'prod'], env, git: clean }).ok).toBe(false)
    expect(deployPlan({ args: ['--env', 'constructor'], env, git: clean }).ok).toBe(false)
    expect(deployPlan({ args: ['--env', 'staging', '--only', 'mp-settler'], env, git: clean }).ok).toBe(false)
  })

  it('refuses a dirty tree, and for production a HEAD that is not origin/main', () => {
    expect(deployPlan({ args: ['--env', 'staging'], env, git: { ...clean, dirty: true } }).ok).toBe(false)
    expect(deployPlan({ args: ['--env', 'production'], env, git: { ...clean, head: 'bbb222' } }).ok).toBe(false)
    expect(deployPlan({ args: ['--env', 'production'], env, git: { dirty: false, head: null, originMain: null } }).ok).toBe(false)
    // Staging takes a branch commit: that is where a PR is tried before it merges.
    expect(deployPlan({ args: ['--env', 'staging'], env, git: { ...clean, head: 'bbb222' } }).ok).toBe(true)
  })

  it('refuses to deploy without an https Supabase project URL', () => {
    for (const url of [undefined, '', 'project-ref', 'http://project-ref.supabase.co']) {
      expect(deployPlan({ args: ['--env', 'staging'], env: { VITE_SUPABASE_URL: url }, git: clean }).ok).toBe(false)
    }
  })
})

describe('multiplayer Workers wrangler config', () => {
  it('mp-api serves each environment on its own host, and the top level is not a deployed Worker', () => {
    const top = wranglerConfig('mp-api')
    expect(top.routes).toBeUndefined()
    expect(top.kv_namespaces).toEqual([])
    expect(top.triggers.crons).toEqual(['* * * * *'])
    const names = new Set([top.name])
    for (const [name, { host }] of Object.entries(MP_ENVIRONMENTS)) {
      const config = wranglerConfig('mp-api', name)
      expect(config.routes).toEqual([{ pattern: host, custom_domain: true }])
      expect(config.workers_dev).toBe(false)
      expect(config.preview_urls).toBe(false)
      expect(config.vars.MP_ENV).toBe(name)
      // The Supabase project URL is passed at deploy time, never committed.
      expect(config.vars.SUPABASE_URL).toBeUndefined()
      // The kill switches are off unless someone sets them.
      expect(config.vars.MP_API_DISABLED).toBeUndefined()
      expect(config.vars.MP_FORCE_LEGACY).toBeUndefined()
      expect(config.kv_namespaces).toEqual([{ binding: 'FLAGS' }])
      // Deletions must drain even when new DO rooms are disabled.
      expect(config.triggers.crons).toEqual(['* * * * *'])
      names.add(config.name)
    }
    // A bare `wrangler deploy` (top level) must not land on the name of an environment.
    expect(names.size).toBe(3)
    const staging = wranglerConfig('mp-api', 'staging')
    const production = wranglerConfig('mp-api', 'production')
    expect(production.name).toBe('mp-api')
    // Only staging takes extra browser origins.
    expect(production.vars.ALLOWED_ORIGINS).toBeUndefined()
    expect(staging.analytics_engine_datasets[0].dataset).not.toBe(production.analytics_engine_datasets[0].dataset)
    expect(staging.ratelimits[0].namespace_id).not.toBe(production.ratelimits[0].namespace_id)
  })

  it('binds mp-api and mp-rooms of one environment to each other: ROOMS one way, MP_AUTH and EFFECTS the other', () => {
    const scripts = { top: ['mp-api-dev', 'mp-rooms-dev'], staging: ['mp-api-staging', 'mp-rooms-staging'], production: ['mp-api', 'mp-rooms'] }
    for (const [env, [apiName, roomsName]] of Object.entries(scripts)) {
      const api = wranglerConfig('mp-api', env === 'top' ? undefined : env)
      const rooms = wranglerConfig('mp-rooms', env === 'top' ? undefined : env)
      expect([api.name, rooms.name]).toEqual([apiName, roomsName])
      expect(api.durable_objects.bindings).toEqual([{ name: 'ROOMS', class_name: 'RoomDO', script_name: roomsName }])
      // mp-rooms owns the class and its migrations; mp-api declares none.
      expect(api.migrations).toEqual([])
      expect(rooms.services).toEqual([
        { binding: 'MP_AUTH', service: apiName, entrypoint: 'RoomAuth' },
        { binding: 'EFFECTS', service: apiName, entrypoint: 'RoomEffects' },
      ])
      // mp-api reaches no other Worker by service. The writer's Hyperdrive config is in git only
      // where its rollout created it (production); elsewhere every effect waits in its room.
      expect(api.services ?? []).toEqual([])
      const hyperdrive = (api.hyperdrive ?? []).map((binding: { binding: string }) => binding.binding)
      expect(hyperdrive.includes('HYPERDRIVE_WRITER')).toBe(env === 'production')
      // The ticket key is a secret, never a var in git.
      expect(api.vars.MP_TICKET_SECRET).toBeUndefined()
      expect(rooms.vars.MP_TICKET_SECRET).toBeUndefined()
    }
  })

  it('gives the room routes limits of their own, per address and per account, apart in each environment', () => {
    const staging = wranglerConfig('mp-api', 'staging')
    const production = wranglerConfig('mp-api', 'production')
    for (const config of [staging, production]) {
      const byName = Object.fromEntries(config.ratelimits.map((limit: { name: string; simple: unknown }) => [limit.name, limit.simple]))
      expect(byName).toEqual({ IP_LIMIT: { limit: 120, period: 60 }, ROOM_IP_LIMIT: { limit: 600, period: 60 }, FLAGS_IP_LIMIT: { limit: 600, period: 60 }, TICKET_LIMIT: { limit: 60, period: 60 }, CREATE_LIMIT: { limit: 20, period: 60 } })
    }
    const ids = [...staging.ratelimits, ...production.ratelimits].map((limit: { namespace_id: string }) => limit.namespace_id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('mp-rooms reads the replay pools from an R2 bucket of its own environment', () => {
    const buckets = [undefined, 'staging', 'production'].map((env) => wranglerConfig('mp-rooms', env).r2_buckets)
    expect(buckets.map((list: { binding: string; bucket_name: string }[]) => list.map((bucket) => [bucket.binding, bucket.bucket_name]))).toEqual([
      [['REPLAY_POOLS', 'mp-replay-pools-dev']],
      [['REPLAY_POOLS', 'mp-replay-pools-staging']],
      [['REPLAY_POOLS', 'mp-replay-pools']],
    ])
    // mp-api reads no pool: only the rooms draft.
    for (const env of [undefined, 'staging', 'production']) expect(wranglerConfig('mp-api', env).r2_buckets ?? []).toEqual([])
    // mp:pools writes into the bucket each environment reads.
    for (const env of ['staging', 'production'] as const) expect(REPLAY_POOL_BUCKETS[env]).toBe(wranglerConfig('mp-rooms', env).r2_buckets[0].bucket_name)
  })

  it('mp-rooms has no public address and declares RoomDO as a SQLite class', () => {
    const names = new Set<string | undefined>()
    for (const env of [undefined, 'staging', 'production']) {
      const config = wranglerConfig('mp-rooms', env)
      expect(config.routes).toBeUndefined()
      expect(config.workers_dev).toBe(false)
      expect(config.preview_urls).toBe(false)
      expect(config.migrations).toEqual([{ tag: 'v1', new_sqlite_classes: ['RoomDO'] }])
      expect(config.durable_objects.bindings).toEqual([{ name: 'ROOMS', class_name: 'RoomDO' }])
      names.add(config.name)
    }
    expect(names.size).toBe(3)
    expect(wranglerConfig('mp-rooms', 'production').name).toBe('mp-rooms')
  })

  it('package.json exposes mp:check and mp:deploy', () => {
    const scripts = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')).scripts
    expect(scripts['mp:check']).toBe('node scripts/mp-workers.mjs check')
    expect(scripts['mp:deploy']).toBe('node scripts/mp-workers.mjs deploy')
  })
})
