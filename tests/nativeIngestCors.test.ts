// Release gate for PostHog in the iOS app (#4): no native build with VITE_POSTHOG_NATIVE_ENABLED
// until production /ingest answers the WebView's CORS preflight (scripts/nativeIngestCors.mjs).
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { proxyPosthog } from '../functions/ingest/[[path]]'
import {
  IOS_WEBVIEW_ORIGIN,
  NATIVE_INGEST_HOST,
  assertNativeIngestCors,
  nativeAnalyticsBuild,
  nativeAnalyticsFlagOn,
  nativeIngestProbeUrl,
  probeNativeIngestCors,
} from '../scripts/nativeIngestCors.mjs'
import { NATIVE_INGEST_HOST as APP_INGEST_HOST } from '../src/posthog'

const SCRIPT = resolve(process.cwd(), 'scripts/assert-production-env.mjs')
const PROXY_ENV = { POSTHOG_PROJECT_KEY: 'phc_testKey1234567890' }

// fetch that answers with the real proxy, as production would after the deploy.
const viaProxy = ((input: RequestInfo | URL, init?: RequestInit) =>
  proxyPosthog(new Request(input, init), PROXY_ENV, (() => {
    throw new Error('a preflight must not reach PostHog')
  }) as unknown as typeof fetch)) as typeof fetch

function answer(status: number, headers: Record<string, string> = {}): typeof fetch {
  return (async () => new Response(null, { status, headers })) as unknown as typeof fetch
}

describe('native /ingest CORS gate', () => {
  it('probes the same host the app posts to', () => {
    expect(NATIVE_INGEST_HOST).toBe(APP_INGEST_HOST)
    expect(nativeIngestProbeUrl({})).toBe('https://38zero.com.br/ingest/e/')
    expect(nativeIngestProbeUrl({ VITE_POSTHOG_HOST: 'https://staging.example/ingest/' })).toBe('https://staging.example/ingest/e/')
  })

  it('applies to native builds with the flag on, like posthogNativeEnabled()', () => {
    expect(nativeAnalyticsBuild({ VITE_NATIVE_APP: '1', VITE_POSTHOG_NATIVE_ENABLED: '1' })).toBe(true)
    expect(nativeAnalyticsBuild({ VITE_NATIVE_APP: '1', VITE_POSTHOG_NATIVE_ENABLED: 'true' })).toBe(true)
    expect(nativeAnalyticsBuild({ VITE_NATIVE_APP: '1', VITE_POSTHOG_NATIVE_ENABLED: '0' })).toBe(false)
    expect(nativeAnalyticsBuild({ VITE_NATIVE_APP: '1', VITE_POSTHOG_NATIVE_ENABLED: 'yes please' })).toBe(false)
    expect(nativeAnalyticsBuild({ VITE_NATIVE_APP: '1' })).toBe(false)
    expect(nativeAnalyticsBuild({ VITE_POSTHOG_NATIVE_ENABLED: '1' })).toBe(false) // web build
    expect(nativeAnalyticsBuild({ VITE_NATIVE_APP: '1', VITE_POSTHOG_NATIVE_ENABLED: '1', VITE_NATIVE_SCREENSHOT_PLATFORM: 'ios' })).toBe(false)
    expect(nativeAnalyticsFlagOn({ VITE_POSTHOG_NATIVE_ENABLED: 'on' })).toBe(true)
    expect(nativeAnalyticsFlagOn({})).toBe(false)
  })

  it('accepts what the /ingest proxy answers to capacitor://localhost', async () => {
    expect(await probeNativeIngestCors('https://38zero.com.br/ingest/e/', { fetchImpl: viaProxy })).toEqual([])
    await expect(assertNativeIngestCors({}, { fetchImpl: viaProxy })).resolves.toBe('https://38zero.com.br/ingest/e/')
  })

  it('blocks when production does not answer the preflight', async () => {
    // What production answered before the proxy with CORS was deployed.
    const before = await probeNativeIngestCors('https://x/ingest/e/', { fetchImpl: answer(405, { 'Access-Control-Allow-Origin': '*' }) })
    expect(before.join('\n')).toContain('status 405')
    expect(before.join('\n')).toContain('"*"')

    const noCors = await probeNativeIngestCors('https://x/ingest/e/', { fetchImpl: answer(204) })
    expect(noCors.join('\n')).toContain('Access-Control-Allow-Origin is missing')
    expect(noCors.join('\n')).toContain('POST')
    expect(noCors.join('\n')).toContain('Content-Type')

    const otherOrigin = await probeNativeIngestCors('https://x/ingest/e/', {
      fetchImpl: answer(204, {
        'Access-Control-Allow-Origin': 'https://localhost',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      }),
    })
    expect(otherOrigin).toEqual([`Access-Control-Allow-Origin is "https://localhost", expected "${IOS_WEBVIEW_ORIGIN}"`])

    const offline = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    expect(await probeNativeIngestCors('https://x/ingest/e/', { fetchImpl: offline })).toEqual([
      'the preflight did not get an answer (fetch failed)',
    ])
    await expect(assertNativeIngestCors({}, { fetchImpl: offline })).rejects.toThrow(/Native build blocked: VITE_POSTHOG_NATIVE_ENABLED is on/)
  })
})

// `npm run build` (app:build, app:sync, ota:build) runs assert-production-env.mjs first.
describe('assert-production-env.mjs with the native analytics flag', () => {
  type Handler = (req: IncomingMessage, res: ServerResponse) => void

  async function withServer(handler: Handler, run: (host: string, hits: IncomingMessage[]) => Promise<void>) {
    const hits: IncomingMessage[] = []
    const server = createServer((req, res) => {
      hits.push(req)
      handler(req, res)
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    try {
      await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/ingest`, hits)
    } finally {
      await new Promise((done) => server.close(done))
    }
  }

  async function runPreflight(env: Record<string, string>) {
    const root = await mkdtemp(join(tmpdir(), '38zero-native-cors-'))
    try {
      await writeFile(join(root, '.env'), 'VITE_SUPABASE_URL=https://preflight-project.supabase.co\nVITE_SUPABASE_ANON_KEY=anon\n')
      const childEnv: Record<string, string | undefined> = { ...process.env, ...env }
      for (const name of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_NATIVE_SCREENSHOT_PLATFORM']) delete childEnv[name]
      if (!('VITE_NATIVE_APP' in env)) delete childEnv.VITE_NATIVE_APP
      if (!('VITE_POSTHOG_NATIVE_ENABLED' in env)) delete childEnv.VITE_POSTHOG_NATIVE_ENABLED
      return await new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
        const child = spawn(process.execPath, [SCRIPT], { cwd: root, env: childEnv })
        let stdout = ''
        let stderr = ''
        child.stdout.on('data', (chunk) => (stdout += chunk))
        child.stderr.on('data', (chunk) => (stderr += chunk))
        child.on('close', (status) => done({ status, stdout, stderr }))
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  const corsOk: Handler = (req, res) => {
    const ok = req.method === 'OPTIONS' && req.url === '/ingest/e/' && req.headers.origin === IOS_WEBVIEW_ORIGIN
    res.writeHead(ok ? 204 : 404, ok
      ? {
          'Access-Control-Allow-Origin': IOS_WEBVIEW_ORIGIN,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        }
      : {})
    res.end()
  }
  const corsMissing: Handler = (_req, res) => {
    res.writeHead(405, { 'Access-Control-Allow-Origin': '*' })
    res.end()
  }

  it('blocks a native build with the flag when /ingest has no CORS', async () => {
    await withServer(corsMissing, async (host, hits) => {
      const result = await runPreflight({ VITE_NATIVE_APP: '1', VITE_POSTHOG_NATIVE_ENABLED: '1', VITE_POSTHOG_HOST: host })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('Native build blocked')
      expect(result.stderr).toContain('status 405')
      expect(hits).toHaveLength(1)
      expect(hits[0].headers.origin).toBe(IOS_WEBVIEW_ORIGIN)
      expect(hits[0].headers['access-control-request-method']).toBe('POST')
    })
  })

  it('lets the build through once /ingest answers the preflight', async () => {
    await withServer(corsOk, async (host, hits) => {
      const result = await runPreflight({ VITE_NATIVE_APP: '1', VITE_POSTHOG_NATIVE_ENABLED: '1', VITE_POSTHOG_HOST: host })
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('answers the CORS preflight from capacitor://localhost')
      expect(hits).toHaveLength(1)
    })
  })

  it('does not probe without the flag or on a web build', async () => {
    await withServer(corsMissing, async (host, hits) => {
      expect((await runPreflight({ VITE_NATIVE_APP: '1', VITE_POSTHOG_HOST: host })).status).toBe(0)
      expect((await runPreflight({ VITE_POSTHOG_NATIVE_ENABLED: '1', VITE_POSTHOG_HOST: host })).status).toBe(0)
      expect(hits).toHaveLength(0)
    })
  })
})
