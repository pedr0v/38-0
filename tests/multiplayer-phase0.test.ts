import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  ACCEPTED_CLIENT_BUILD_IDS,
  CLIENT_BUILD_ID,
  acceptedClientBuildIdsFromServer,
  actionRequiresCurrentClientBuild,
  clientBuildAccepted,
  clientBuildAllowsAction,
  clientBuildCompatible,
  serverAcceptsThisClientBuild,
} from '../src/clientBuild'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { ENGINE_VERSION } from '../src/engine/engineVersion'
import { engineSkew, noteServerEngine, resetEngineSkew, serverEngineIdentity } from '../src/engineSkew'
import { MP_AWARDS_ON_REQUEST, awardsOnRequestEnabled } from '../supabase/functions/_shared/multiplayerAwardsFlag'
import { createIsolateTtlCache } from '../supabase/functions/_shared/isolateCache'
import {
  MULTIPLAYER_LOGGED_ACTIONS,
  countingFetch,
  emptyRequestCounts,
  logAction,
  logClientBuildId,
  logClientPlatform,
  logErrorCode,
  multiplayerRequestLog,
} from '../supabase/functions/_shared/multiplayerRequestLog'
import {
  diffStatements,
  extractRequestLogs,
  parseCsv,
  percentile,
  summarizeRequestLogs,
} from '../scripts/mp-refactor/phase0-baseline.mjs'

const root = process.cwd()
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const server = read('supabase/functions/multiplayer-room/index.ts')

describe('MP_AWARDS_ON_REQUEST', () => {
  it('is off unless it is set to on', () => {
    expect(MP_AWARDS_ON_REQUEST).toBe('MP_AWARDS_ON_REQUEST')
    for (const raw of [undefined, null, '', 'off', 'OFF', '0', 'false', 'no', 'enabled']) {
      expect(awardsOnRequestEnabled(raw), String(raw)).toBe(false)
    }
    for (const raw of ['on', 'ON', ' on ', '1', 'true', 'TRUE']) {
      expect(awardsOnRequestEnabled(raw), raw).toBe(true)
    }
  })

  // The on/off behaviour of player_profile and enter_daily is covered end to end in
  // tests/multiplayer-room-behavior.test.ts, which runs the real router under Deno.

  it('keeps the hourly cron jobs that grant the rewards when the flag is off', () => {
    const migrations = readdirSync(join(root, 'supabase/migrations')).map((name) => read(`supabase/migrations/${name}`)).join('\n')
    expect(migrations).toContain("'award-multiplayer-season-rewards',\n  '5 * * * *'")
    expect(migrations).toContain("'award-multiplayer-daily-arena-champions',\n  '10 * * * *'")
    expect(migrations).toContain("'award-multiplayer-arena-season-rewards',\n  '15 * * * *'")
    expect(migrations).not.toMatch(/cron\.unschedule\(\s*'award-multiplayer/)
  })
})

describe('isolate TTL cache (weekend_status)', () => {
  it('serves the cached value for the TTL, then reloads', async () => {
    let now = 1_000
    const cache = createIsolateTtlCache<number>(15_000, () => now)
    const load = vi.fn(async () => load.mock.calls.length)
    expect(await cache.get(load)).toBe(1)
    now += 14_999
    expect(await cache.get(load)).toBe(1)
    expect(load).toHaveBeenCalledTimes(1)
    now += 1
    expect(await cache.get(load)).toBe(2)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('shares one load between concurrent callers', async () => {
    const cache = createIsolateTtlCache<string>(15_000, () => 0)
    let resolve!: (value: string) => void
    const load = vi.fn(() => new Promise<string>((done) => { resolve = done }))
    const first = cache.get(load)
    const second = cache.get(load)
    resolve('status')
    expect(await Promise.all([first, second])).toEqual(['status', 'status'])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('does not cache a failed load, and clear() forces a reload', async () => {
    const cache = createIsolateTtlCache<string>(15_000, () => 0)
    await expect(cache.get(async () => { throw new Error('db-down') })).rejects.toThrow('db-down')
    expect(await cache.get(async () => 'fresh')).toBe('fresh')
    expect(await cache.get(async () => 'ignored')).toBe('fresh')
    cache.clear()
    expect(await cache.get(async () => 'after-clear')).toBe('after-clear')
  })
  // The router wiring (15 s cache, cleared by enter_weekend) is covered in
  // tests/multiplayer-room-behavior.test.ts.
})

describe('client build allow-list', () => {
  it('accepts exactly the builds in the list, and the current build is in it', () => {
    expect(ACCEPTED_CLIENT_BUILD_IDS).toContain(CLIENT_BUILD_ID)
    expect(Object.isFrozen(ACCEPTED_CLIENT_BUILD_IDS)).toBe(true)
    for (const id of ACCEPTED_CLIENT_BUILD_IDS) {
      expect(clientBuildAccepted(id), id).toBe(true)
      expect(clientBuildAllowsAction('join_room', id), id).toBe(true)
    }
    for (const id of [undefined, null, '', 42, '2026-08-22.1', '2026-08-08.1', `${CLIENT_BUILD_ID} `, `${CLIENT_BUILD_ID}-spoof`]) {
      expect(clientBuildAccepted(id), String(id)).toBe(false)
      expect(clientBuildAllowsAction('join_room', id), String(id)).toBe(false)
    }
  })

  it('accepts the builds that run today, so this release locks nobody out', () => {
    // Before the allow-list the gate accepted CLIENT_BUILD_ID only.
    expect(CLIENT_BUILD_ID).toBe('2026-10-02.1')
    expect(clientBuildAccepted('2026-10-02.1')).toBe(true)
  })

  it('gates live_draft_act like draft_progress, and keeps live_draft_state open', () => {
    expect(actionRequiresCurrentClientBuild('live_draft_act')).toBe(true)
    expect(clientBuildAllowsAction('live_draft_act', undefined)).toBe(false)
    expect(clientBuildAllowsAction('live_draft_act', CLIENT_BUILD_ID)).toBe(true)
    expect(actionRequiresCurrentClientBuild('live_draft_state')).toBe(false)
  })

  it('applies one compatibility rule on the server gate and on the client check', () => {
    const builds = [CLIENT_BUILD_ID, '2026-09-01.1', '2026-11-01.1', '', `${CLIENT_BUILD_ID} `, undefined]
    const lists: string[][] = [[CLIENT_BUILD_ID], ['2026-11-01.1', CLIENT_BUILD_ID], ['2026-11-01.1'], []]
    for (const list of lists) {
      for (const build of builds) {
        const expected = typeof build === 'string' && list.includes(build)
        expect(clientBuildCompatible(build, list), `${String(build)} in ${list}`).toBe(expected)
      }
      // The client asks the same question about itself, with the list the server sent.
      const stamp = list[0]
      if (stamp) {
        expect(serverAcceptsThisClientBuild(stamp, acceptedClientBuildIdsFromServer(stamp, list)), `${list}`)
          .toBe(clientBuildCompatible(CLIENT_BUILD_ID, list))
      }
    }
    // The server gate is the same rule over ACCEPTED_CLIENT_BUILD_IDS.
    for (const build of builds) {
      expect(clientBuildAccepted(build), String(build)).toBe(clientBuildCompatible(build, ACCEPTED_CLIENT_BUILD_IDS))
    }
  })

  it('lets a client in when the server still lists its build after a bump', () => {
    const nextBuild = '2099-01-01.1'
    expect(serverAcceptsThisClientBuild(nextBuild, [nextBuild, CLIENT_BUILD_ID])).toBe(true)
    // Without a list the server accepts exactly its own stamp.
    expect(serverAcceptsThisClientBuild(nextBuild, null)).toBe(false)
    expect(serverAcceptsThisClientBuild(CLIENT_BUILD_ID, null)).toBe(true)
    // After the old id leaves the list, the client is stale again.
    expect(serverAcceptsThisClientBuild(nextBuild, [nextBuild])).toBe(false)
    expect(serverAcceptsThisClientBuild('not a build', [CLIENT_BUILD_ID])).toBe(false)
  })

  it('ignores a malformed accepted list from the server', () => {
    expect(acceptedClientBuildIdsFromServer(CLIENT_BUILD_ID, [CLIENT_BUILD_ID, '2026-09-01.1'])).toEqual([CLIENT_BUILD_ID, '2026-09-01.1'])
    for (const value of [undefined, null, 'x', [], ['2026-09-01.1'], [CLIENT_BUILD_ID, 7], [CLIENT_BUILD_ID, 'has space'], Array.from({ length: 17 }, (_, i) => `2026-01-${String(i + 1).padStart(2, '0')}.1`)]) {
      expect(acceptedClientBuildIdsFromServer(CLIENT_BUILD_ID, value), JSON.stringify(value)).toBeNull()
    }
    expect(acceptedClientBuildIdsFromServer(undefined, [CLIENT_BUILD_ID])).toBeNull()
  })

  it('keeps the server list across a Daily reply with the same stamp, and drops it on a new stamp', () => {
    const nextBuild = '2099-01-01.1'
    resetEngineSkew()
    noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, nextBuild, [nextBuild, CLIENT_BUILD_ID])
    expect(engineSkew()).toBeNull()
    // daily-challenge-submit stamps the same build and no list.
    noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, nextBuild)
    expect(engineSkew()).toBeNull()
    expect(serverEngineIdentity().acceptedClientBuildIds).toEqual([nextBuild, CLIENT_BUILD_ID])
    // A different stamp without a list is a server that accepts only itself.
    noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, '2099-02-01.1')
    expect(engineSkew()).toBe('client-build-stale')
    expect(serverEngineIdentity().acceptedClientBuildIds).toBeNull()
    // A list that leaves this build out is stale too.
    noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, nextBuild, [nextBuild])
    expect(engineSkew()).toBe('client-build-stale')
    resetEngineSkew()
  })
})

describe('mp-request logs', () => {
  const secrets = {
    playerToken: 'tok-5f2c9a1e-secret',
    playerId: 'player-7d41',
    _authUserId: '9b2d7c1e-0000-4000-8000-000000000001',
    displayName: 'Fulano da Silva',
    email: 'fulano@example.com',
    body: 'mensagem privada do chat',
    message: 'outra mensagem',
    code: 'ABC123',
    reasonDetail: 'detalhe da denúncia',
  }

  it('holds only allow-listed fields and no token, id, name, e-mail, code or chat text', () => {
    for (const action of ['send_chat', 'live_draft_act', 'join_room', 'report_chat_message', 'get_room']) {
      const entry = multiplayerRequestLog({
        body: { action, clientBuildId: CLIENT_BUILD_ID, clientPlatform: 'ios', ...secrets },
        status: 200,
        latencyMs: 12.6,
        counts: { sql: 3, auth: 1, storage: 0, other: 0 },
        isAnonymous: true,
      })
      const line = JSON.stringify(entry)
      for (const value of Object.values(secrets)) expect(line, `${action}: ${value}`).not.toContain(value)
      expect(Object.keys(entry).every((key) => [
        'tag', 'action', 'status', 'ok', 'error', 'latencyMs', 'sql', 'auth', 'storage',
        'clientBuildId', 'buildAccepted', 'platform', 'role', 'isAnonymous',
      ].includes(key)), line).toBe(true)
      expect(entry).toMatchObject({ tag: 'mp-request', action, status: 200, ok: true, latencyMs: 13, sql: 3, auth: 1, platform: 'ios', clientBuildId: CLIENT_BUILD_ID, buildAccepted: true })
    }
  })

  it('logs the viewer role on live draft reads and acts, never the token', () => {
    const seat = multiplayerRequestLog({ body: { action: 'live_draft_state', playerToken: secrets.playerToken }, status: 200, latencyMs: 1, counts: emptyRequestCounts() })
    const spectator = multiplayerRequestLog({ body: { action: 'live_draft_state' }, status: 200, latencyMs: 1, counts: emptyRequestCounts() })
    expect(seat.role).toBe('seat')
    expect(spectator.role).toBe('spectator')
    expect(JSON.stringify(seat)).not.toContain(secrets.playerToken)
    expect(multiplayerRequestLog({ body: { action: 'heartbeat', playerToken: 'x' }, status: 200, latencyMs: 1, counts: emptyRequestCounts() }).role).toBeUndefined()
  })

  it('logs isAnonymous as a boolean on seat claims only', () => {
    for (const action of ['create_room', 'join_room', 'enter_daily', 'enter_weekend']) {
      expect(multiplayerRequestLog({ body: { action }, status: 200, latencyMs: 1, counts: emptyRequestCounts(), isAnonymous: false }).isAnonymous, action).toBe(false)
    }
    expect(multiplayerRequestLog({ body: { action: 'send_chat' }, status: 200, latencyMs: 1, counts: emptyRequestCounts(), isAnonymous: true }).isAnonymous).toBeUndefined()
  })

  it('cannot carry text from a hostile body', () => {
    const entry = multiplayerRequestLog({
      body: { action: 'send_chat"}{"x', clientBuildId: '2026-10-02.1"injected', clientPlatform: 'ios; DROP' },
      status: 200,
      error: 'duplicate key value violates unique constraint (user_id)=(9b2d7c1e)',
      latencyMs: 5,
      counts: emptyRequestCounts(),
    })
    expect(entry).toMatchObject({ action: 'unknown', clientBuildId: 'invalid', platform: 'unknown', error: 'internal', ok: false, buildAccepted: false })
    expect(logAction(undefined)).toBe('missing')
    expect(logClientBuildId(undefined)).toBe('missing')
    expect(logClientBuildId('2026-08-22.1')).toBe('2026-08-22.1')
    expect(logClientPlatform('android')).toBe('android')
    expect(logErrorCode('room-not-found')).toBe('room-not-found')
    expect(logErrorCode('client-build-stale')).toBe('client-build-stale')
    expect(logErrorCode(null)).toBeNull()
  })

  it('logs prefixed router errors by their code, without the detail', () => {
    expect(logErrorCode('chat_banned')).toBe('chat_banned')
    expect(logErrorCode('chat_banned:2026-11-01T00:00:00.000Z')).toBe('chat_banned')
    expect(logErrorCode('invalid-capacity:weekend:99')).toBe('invalid-capacity')
    expect(logErrorCode('invalid-confirm-xi:formation')).toBe('invalid-confirm-xi')
    expect(logErrorCode('missing-cpu-draft:3')).toBe('missing-cpu-draft')
    expect(logErrorCode('missing-human-fallback-draft:unknown')).toBe('missing-human-fallback-draft')
    // Only known codes: free text with a colon stays internal.
    expect(logErrorCode('ERROR: permission denied for table profiles')).toBe('internal')
    expect(logErrorCode('room-not-found: Fulano da Silva')).toBe('internal')
    expect(logErrorCode(':chat_banned')).toBe('internal')
    expect(multiplayerRequestLog({ body: { action: 'send_chat', body: 'texto do chat' }, status: 200, error: 'chat_banned:2026-11-01T00:00:00.000Z', latencyMs: 1, counts: emptyRequestCounts() }))
      .toMatchObject({ ok: false, error: 'chat_banned' })
  })

  it('marks 4xx/5xx and ok:false bodies as failures', () => {
    expect(multiplayerRequestLog({ body: { action: 'get_room' }, status: 429, error: 'rate-limit', latencyMs: 1, counts: emptyRequestCounts() })).toMatchObject({ ok: false, error: 'rate-limit' })
    expect(multiplayerRequestLog({ body: { action: 'join_room' }, status: 200, error: 'room-full', latencyMs: 1, counts: emptyRequestCounts() }).ok).toBe(false)
    expect(multiplayerRequestLog({ body: { action: 'join_room' }, status: 409, latencyMs: 1, counts: emptyRequestCounts() }).ok).toBe(false)
  })

  it('counts PostgREST, GoTrue and Storage calls apart', async () => {
    const counts = emptyRequestCounts()
    const base = vi.fn(async () => new Response('{}'))
    const counted = countingFetch(counts, base as unknown as typeof fetch)
    await counted('https://p.supabase.co/rest/v1/rpc/weekend_league_ranking', { method: 'POST' })
    await counted(new URL('https://p.supabase.co/rest/v1/multiplayer_rooms?select=*'))
    await counted(new Request('https://p.supabase.co/auth/v1/user'))
    await counted('https://p.supabase.co/storage/v1/object/replay-pools/v7/multi-weekend.json')
    await counted('not a url')
    expect(counts).toEqual({ sql: 2, auth: 1, storage: 1, other: 1 })
    expect(base).toHaveBeenCalledTimes(5)
  })

  it('knows every router action', () => {
    const routed = new Set([...server.matchAll(/action === '([a-z_]+)'/g)].map((match) => match[1]))
    expect(routed.size).toBeGreaterThan(20)
    expect([...routed].filter((action) => !MULTIPLAYER_LOGGED_ACTIONS.includes(action as never))).toEqual([])
  })
  // One line per request, the counting fetch on both clients and isAnonymous on seat claims are
  // covered in tests/multiplayer-room-behavior.test.ts. clientPlatform is covered in
  // tests/multiplayer-client.test.ts.
})

describe('dead multiplayer functions (0165)', () => {
  const migration = read('supabase/migrations/0165_drop_dead_multiplayer_functions.sql')

  it('drops the two functions by full signature, without CASCADE', () => {
    expect(migration).toContain('drop function if exists public.multiplayer_result_category(boolean, boolean);')
    expect(migration).toContain('drop function if exists public.reserve_multiplayer_daily_attempt(text, date, uuid, uuid);')
    expect(migration.toLowerCase()).not.toContain('cascade;')
    expect(migration).not.toMatch(/drop function[^;]*integer\)/)
  })

  it('has no caller left in the code', () => {
    const sources = [
      ...readdirSync(join(root, 'supabase/functions'), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && /\.(ts|mjs)$/.test(entry.name) && entry.name !== 'engineBundle.mjs')
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8')),
    ]
    for (const source of sources) expect(source).not.toContain('multiplayer_result_category')
    const reserve = server.slice(server.indexOf(".rpc('reserve_multiplayer_daily_attempt'"))
    expect(reserve.slice(0, 400)).toContain('p_attempt_limit')
  })
})

describe('ranking totals EXECUTE revoke', () => {
  it('is prepared as a rollout file and not applied by a migration', () => {
    const rollout = read('supabase/rollout/multiplayer-ranking-totals-revoke.sql')
    expect(rollout).toContain('revoke execute on function public.multiplayer_ranking_totals_for_users(uuid[]) from public, anon, authenticated;')
    expect(rollout).toContain('grant execute on function public.multiplayer_ranking_totals_for_users(uuid[]) to service_role;')
    expect(rollout).not.toContain('can_receive_multiplayer_broadcast(')
    const migration = read('supabase/migrations/0165_drop_dead_multiplayer_functions.sql')
    expect(migration).not.toContain('multiplayer_ranking_totals_for_users')
  })
})

describe('phase 0 baseline script', () => {
  const lines = [
    { tag: 'mp-request', action: 'get_room', status: 200, ok: true, error: null, latencyMs: 10, sql: 1, auth: 0, storage: 0, clientBuildId: '2026-10-02.1', buildAccepted: true, platform: 'web', role: 'spectator' },
    { tag: 'mp-request', action: 'get_room', status: 200, ok: true, error: null, latencyMs: 30, sql: 3, auth: 0, storage: 0, clientBuildId: '2026-10-02.1', buildAccepted: true, platform: 'ios', role: 'seat' },
    { tag: 'mp-request', action: 'join_room', status: 409, ok: false, error: 'client-build-stale', latencyMs: 50, sql: 0, auth: 1, storage: 0, clientBuildId: '2026-08-22.1', buildAccepted: false, platform: 'unknown', isAnonymous: true },
  ]

  it('reads the lines from raw, JSON-escaped and CSV-escaped exports', () => {
    const raw = lines.map((line) => `2026-10-30T12:00:00Z ${JSON.stringify(line)}`).join('\n')
    const json = JSON.stringify(lines.map((line) => ({ event_message: JSON.stringify(line) })))
    const csv = ['timestamp,event_message', ...lines.map((line) => `2026-10-30T12:00:00Z,"${JSON.stringify(line).replace(/"/g, '""')}"`)].join('\n')
    for (const text of [raw, json, csv]) expect(extractRequestLogs(text)).toEqual(lines)
  })

  it('summarizes calls, percentiles and distributions per action', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10)
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5)
    const summary = summarizeRequestLogs(lines, 2)
    expect(summary.actions[0]).toMatchObject({ action: 'get_room', calls: 2, perHour: 1, p50: 10, p95: 30, sql: 2, errors: 0 })
    expect(summary.clientBuildIds[0]).toEqual(['2026-10-02.1', 2])
    expect(summary).toMatchObject({ seatClaims: 1, anonymousSeatClaims: 1, staleBuildRejections: 1 })
  })

  it('diffs two pg_stat_statements snapshots', () => {
    const header = 'captured_at,rolname,queryid,calls,total_exec_time,mean_exec_time,rows,query'
    const before = parseCsv([header,
      '2026-10-30 10:00:00+00,authenticator,1,100,1000,10,100,"select 1"',
      '2026-10-30 10:00:00+00,service_role,2,10,500,50,10,"select public.weekend_league_ranking($1)"',
    ].join('\n'))
    const after = parseCsv([header,
      '2026-10-30 12:00:00+00,authenticator,1,300,1400,4.6,300,"select 1"',
      '2026-10-30 12:00:00+00,service_role,2,20,2500,125,20,"select public.weekend_league_ranking($1)"',
      '2026-10-30 12:00:00+00,service_role,3,5,50,10,5,"select x, ""quoted""\nfrom y"',
    ].join('\n'))
    const diff = diffStatements(before, after, 20)
    expect(diff.hours).toBe(2)
    expect(diff.rows.map((row: { queryid: string }) => row.queryid)).toEqual(['2', '1', '3'])
    expect(diff.rows[0]).toMatchObject({ role: 'service_role', calls: 10, totalMs: 2000, meanMs: 200, msPerHour: 1000 })
    expect(diff.rows[2].query).toBe('select x, "quoted" from y')
  })
})
