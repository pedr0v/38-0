import { readdirSync, readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ getSupabase: vi.fn() }))

import { CLIENT_BUILD_ID } from '../src/clientBuild'
import { checkDailyClientCurrent } from '../src/dailyClientGate'
import { ENGINE_FINGERPRINT } from '../src/engine/engineFingerprint.generated'
import { ENGINE_VERSION, PREVIOUS_ENGINE_VERSION } from '../src/engine/engineVersion'
import { activeEngineVersion } from '../src/engineSchedule'
import { noteServerEngine, resetEngineSkew, serverEngineIdentity } from '../src/engineSkew'
import { getSupabase } from '../src/lib/supabase'

const mockedGetSupabase = vi.mocked(getSupabase)

function probeClient(data: unknown, error: { message: string } | null = null) {
  return {
    functions: {
      invoke: vi.fn(async () => ({ data, error })),
    },
  }
}

function currentIdentity(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    clientBuildId: CLIENT_BUILD_ID,
    engineVersion: ENGINE_VERSION,
    engineFingerprint: ENGINE_FINGERPRINT,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetEngineSkew()
})

describe('Daily client compatibility preflight', () => {
  it('keeps generated identity constants out of the Daily migrations', () => {
    const submit = readFileSync(
      new URL('../supabase/migrations/0103_daily_submit_rpc.sql', import.meta.url),
      'utf8',
    )
    const home = readFileSync(
      new URL('../supabase/migrations/0104_daily_home_snapshot.sql', import.meta.url),
      'utf8',
    )
    const agenda = submit.slice(
      submit.indexOf('create function public.daily_agenda_for'),
      submit.indexOf('-- The seven-argument overload'),
    )

    expect(submit).not.toContain('daily_client_identity')
    expect(submit).not.toContain(ENGINE_FINGERPRINT)
    expect(submit).not.toContain(CLIENT_BUILD_ID)
    expect(agenda).not.toContain('server_engine_')
    expect(agenda).not.toContain('server_build_id')
    expect(submit).toContain("'server_engine_version', p_engine_version")
    expect(submit).toContain("'server_engine_fingerprint', p_engine_fingerprint")
    expect(submit).toContain("'server_build_id', p_client_build_id")
    expect(home).not.toContain('server_identity')
    expect(home).not.toContain('engine_fingerprint')
    expect(home).not.toContain('client_build_id')
  })

  it('uses a recorded identity without invoking client_probe', async () => {
    noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, CLIENT_BUILD_ID)

    await expect(checkDailyClientCurrent()).resolves.toEqual({ status: 'current' })

    expect(mockedGetSupabase).not.toHaveBeenCalled()
  })

  it('invokes client_probe once when the session has no identity', async () => {
    const client = probeClient(currentIdentity())
    mockedGetSupabase.mockResolvedValue(client as never)

    await expect(checkDailyClientCurrent()).resolves.toEqual({ status: 'current' })
    await expect(checkDailyClientCurrent()).resolves.toEqual({ status: 'current' })

    expect(client.functions.invoke).toHaveBeenCalledOnce()
    expect(client.functions.invoke).toHaveBeenCalledWith('daily-challenge-submit', {
      body: {
        action: 'client_probe',
        clientBuildId: CLIENT_BUILD_ID,
        // Informational: the version live now (before engine v8 starts, v7).
        engineVersion: activeEngineVersion(),
        engineFingerprint: ENGINE_FINGERPRINT,
      },
    })
    expect(serverEngineIdentity()).toEqual({
      version: ENGINE_VERSION,
      fingerprint: ENGINE_FINGERPRINT,
      clientBuildId: CLIENT_BUILD_ID,
      // daily-challenge-submit publishes no accepted list.
      acceptedClientBuildIds: null,
    })
  })

  it('reports a stale frontend build from the recorded identity', async () => {
    noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, '2026-08-08.older')

    await expect(checkDailyClientCurrent()).resolves.toMatchObject({
      status: 'stale',
      mismatches: ['client-build'],
      serverClientBuildId: '2026-08-08.older',
    })
    expect(mockedGetSupabase).not.toHaveBeenCalled()
  })

  it('reports engine version and content mismatches independently', async () => {
    noteServerEngine(ENGINE_VERSION + 1, 'a'.repeat(64), CLIENT_BUILD_ID)

    await expect(checkDailyClientCurrent()).resolves.toMatchObject({
      status: 'stale',
      mismatches: ['engine-version', 'engine-fingerprint'],
    })
  })

  it('takes the version live on the server, either of the two this build plays', async () => {
    // The eve of engine v8: the functions play the previous version and this build plays it too.
    noteServerEngine(PREVIOUS_ENGINE_VERSION, ENGINE_FINGERPRINT, CLIENT_BUILD_ID)
    await expect(checkDailyClientCurrent()).resolves.toEqual({ status: 'current' })
    resetEngineSkew()
    noteServerEngine(ENGINE_VERSION, ENGINE_FINGERPRINT, CLIENT_BUILD_ID)
    await expect(checkDailyClientCurrent()).resolves.toEqual({ status: 'current' })
    // A version this build does not play is a stale client (or a server mid-rollback).
    resetEngineSkew()
    noteServerEngine(PREVIOUS_ENGINE_VERSION - 1, ENGINE_FINGERPRINT, CLIENT_BUILD_ID)
    await expect(checkDailyClientCurrent()).resolves.toMatchObject({ status: 'stale', mismatches: ['engine-version'] })
  })

  it('does not probe over a partial recorded identity', async () => {
    noteServerEngine(ENGINE_VERSION, null, null)

    await expect(checkDailyClientCurrent()).resolves.toEqual({
      status: 'unavailable',
      error: 'invalid-client-identity',
    })
    expect(mockedGetSupabase).not.toHaveBeenCalled()
  })

  it('keeps identity failure errors stable', async () => {
    mockedGetSupabase.mockResolvedValue(null)
    await expect(checkDailyClientCurrent()).resolves.toEqual({
      status: 'unavailable',
      error: 'client-identity-unavailable',
    })

    mockedGetSupabase.mockResolvedValue(probeClient({ ok: true, engineVersion: 'bad' }) as never)
    await expect(checkDailyClientCurrent()).resolves.toEqual({
      status: 'unavailable',
      error: 'invalid-client-identity',
    })

    mockedGetSupabase.mockResolvedValue(probeClient(null, { message: 'network unavailable' }) as never)
    await expect(checkDailyClientCurrent()).resolves.toEqual({
      status: 'unavailable',
      error: 'network unavailable',
    })

    mockedGetSupabase.mockResolvedValue({
      functions: { invoke: vi.fn(async () => { throw null }) },
    } as never)
    await expect(checkDailyClientCurrent()).resolves.toEqual({
      status: 'unavailable',
      error: 'client-identity-failed',
    })
  })

  // Unavailable is the fail-open answer: the Daily still plays and the server decides.
  it.each([
    ['null', null],
    ['a string', 'ok'],
    ['a number', 1],
    ['an array', [currentIdentity()]],
    ['ok as text', currentIdentity({ ok: 'true' })],
    ['a numeric fingerprint', currentIdentity({ engineFingerprint: 12345 })],
    ['a fractional engine version', currentIdentity({ engineVersion: 1.5 })],
    ['a build id object', currentIdentity({ clientBuildId: { id: CLIENT_BUILD_ID } })],
  ])('reads a probe body that is %s as unavailable without recording it', async (_label, data) => {
    mockedGetSupabase.mockResolvedValue(probeClient(data) as never)

    await expect(checkDailyClientCurrent()).resolves.toMatchObject({ status: 'unavailable' })
    expect(serverEngineIdentity()).toMatchObject({ version: null, fingerprint: null, clientBuildId: null })
  })
})

describe('SQL engine version guards', () => {
  it('keeps generated fingerprints and build ids out of all migrations', () => {
    const migrations = new URL('../supabase/migrations/', import.meta.url)
    const sql = readdirSync(migrations)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => readFileSync(new URL(name, migrations), 'utf8'))
      .join('\n')

    expect(sql).not.toContain(ENGINE_FINGERPRINT)
    expect(sql).not.toContain(CLIENT_BUILD_ID)
  })

  it('pins unavoidable multiplayer SQL mirrors to the generated engine version', () => {
    // The lists live in function bodies, and a later migration replaces a function whole. Read the
    // last definition of every function, in file order, and check the lists that are in force.
    const migrations = new URL('../supabase/migrations/', import.meta.url)
    const lastDefinition = new Map<string, { file: string; lists: number[][] }>()
    for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
      const sql = readFileSync(new URL(file, migrations), 'utf8')
      const starts = [...sql.matchAll(/^create (?:or replace )?function (public\.\w+)\s*\(([^)]*)\)/gim)]
      starts.forEach((start, index) => {
        const body = sql.slice(start.index, starts[index + 1]?.index ?? sql.length)
        const argumentTypes = start[2].split(',').map((argument) => argument.trim().split(/\s+/).slice(1).join(' ')).join(',')
        const lists = [...body.matchAll(/\b(?:v_room|room)\.engine_version\s+(?:not\s+)?in\s*\(([\d,\s]+)\)/g)]
          .map((match) => match[1].split(',').map((version) => Number(version.trim())))
        lastDefinition.set(`${start[1]}(${argumentTypes})`, { file, lists })
      })
    }
    const inForce = [...lastDefinition.entries()].filter(([, definition]) => definition.lists.length > 0)

    expect(inForce.map(([signature]) => signature.replace(/\(.*/, '')).sort()).toEqual([
      'public.list_public_multiplayer_rooms',
      'public.multiplayer_presence_beat_unbudgeted',
      'public.prune_multiplayer_rooms',
      'public.reconcile_stale_public_multiplayer_rooms',
    ])
    expect(inForce.flatMap(([, definition]) => definition.lists)).toHaveLength(6)
    for (const [signature, definition] of inForce) {
      for (const versions of definition.lists) {
        // The outgoing version stays while the rollout crosses the deploy window (see 0109, 0202).
        expect(versions, `${signature} in ${definition.file}`).toEqual([PREVIOUS_ENGINE_VERSION, ENGINE_VERSION])
      }
    }
  })
})
