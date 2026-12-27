// @vitest-environment jsdom
//
// Where the Edge Functions run (src/functionRegion.ts). The real client of the app (getSupabase) runs
// here against a server made of `fetch`, with the flag `functions_near_database` on and off.
import './dom-setup'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetBackendStatusForTests } from '../src/backendStatus'
import { REMOTE_FLAGS_OVERRIDE_KEY } from '../src/remoteFlags'

const URL_BASE = 'https://test.supabase.invalid'
const NEAR = ['friends', 'multiplayer-room', 'native-store-sync']
const OTHERS = ['friends-list', 'native-store-validate', 'asaas-checkout', 'profile-name', 'daily-challenge-submit']

type Call = { url: string; method: string | undefined; body: unknown; headers: [string, string][] }
let calls: Call[]

async function clientWith(flag: boolean | null, base = URL_BASE): Promise<SupabaseClient> {
  localStorage.clear()
  if (flag !== null) localStorage.setItem(REMOTE_FLAGS_OVERRIDE_KEY, JSON.stringify({ functions_near_database: flag }))
  vi.resetModules()
  vi.stubEnv('VITE_SUPABASE_URL', base)
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'sb_publishable_test')
  const { getSupabase } = await import('../src/lib/supabase')
  const client = (await getSupabase())!
  await client.auth.stopAutoRefresh()
  calls = []
  return client
}

beforeEach(() => {
  resetBackendStatusForTests()
  calls = []
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, body: init?.body, headers: [...new Headers(init?.headers)] })
    return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  localStorage.clear()
})

async function invokeAll(client: SupabaseClient, names: readonly string[]): Promise<Call[]> {
  calls = []
  for (const name of names) await client.functions.invoke(name, { body: { action: 'list' } })
  return calls
}

describe('the functions near the database', () => {
  it.each([null, false])('run where they do today with the flag off (%s)', async (flag) => {
    const sent = await invokeAll(await clientWith(flag), NEAR)
    expect(sent.map(({ url }) => url)).toEqual(NEAR.map((name) => `${URL_BASE}/functions/v1/${name}`))
    expect(sent.flatMap(({ headers }) => headers.map(([name]) => name))).not.toContain('x-region')
  })

  it.each([URL_BASE, `${URL_BASE}/`])('name the region in the URL, and change nothing else, with the flag on (%s)', async (base) => {
    const before = await invokeAll(await clientWith(false, base), NEAR)
    const after = await invokeAll(await clientWith(true, base), NEAR)
    expect(after.map(({ url }) => url)).toEqual(
      NEAR.map((name) => `${URL_BASE}/functions/v1/${name}?forceFunctionRegion=sa-east-1`),
    )
    // The header x-region would be refused at the preflight: the headers are the ones of today.
    expect(after.map((call) => ({ ...call, url: '' }))).toEqual(before.map((call) => ({ ...call, url: '' })))
  })
})

it('the other functions, the database API and Auth are the same with the flag on', async () => {
  const run = async (flag: boolean) => {
    const client = await clientWith(flag)
    await invokeAll(client, OTHERS)
    await client.from('friends').select('id')
    await client.rpc('friends', { p_code: 'ABC123' })
    await client.auth.signInWithOtp({ email: 'player@test.invalid' })
    // PKCE makes a new challenge per sign-in.
    return calls.map(({ body, ...call }) => ({ ...call, body: String(body).replace(/"code_challenge":"[^"]+"/, '') }))
  }
  const off = await run(false)
  expect(off).toHaveLength(OTHERS.length + 3)
  expect(await run(true)).toEqual(off)
})
