import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

import { CONTENT_SECURITY_POLICY } from '../functions/_middleware'
import {
  OPTIONAL_THIRD_PARTY_HOSTS,
  backendOriginsFromScripts,
  classifyUrl,
  compareReleaseGraphs,
  createNetworkLedger,
  criticalAssetsToVerify,
  directCheckRecord,
  formatCounts,
  formatFinding,
  judgeSmoke,
  releaseGraphFromHtml,
  releaseScriptsToRead,
  sanitizeText,
  sanitizeUrl,
} from '../scripts/smoke-dist-network.mjs'
import type { JudgeInput, NetworkLedger, NetworkRecord } from '../scripts/smoke-dist-network.mjs'

// The verdict of the Pages smoke (scripts/smoke-dist.mjs) on plain DevTools events, shaped as
// Chrome sends them. `npm run smoke:fixtures` proves the same scenarios in a real Chrome.

const ORIGIN = 'https://c0cf5f73.38nil.pages.dev'
const ENTRY = '/assets/index-9O6WwIIA.js'
const VENDOR = '/assets/vendor-COcOCb7M.js'
const CSS = '/assets/index-B1x2y3z4.css'
const FONT = '/fonts/anton-latin.woff2'
const CHUNK = '/assets/Home-Zz91aQpL.js'
const BEACON = 'https://static.cloudflareinsights.com/beacon.min.js'
// The Supabase project of the release, as the smoke reads it from the scripts it was served.
const BACKEND = 'https://x.supabase.co'

// index.html as the build writes it, and the same release as an edge host serves it: another
// canonical, another og:url, the analytics beacon and an edge script injected.
function html({ entry = ENTRY, canonical = 'https://38zero.com.br/', injected = '' } = {}): string {
  return `<!doctype html><html><head>
    <link rel="canonical" href="${canonical}" />
    <meta property="og:url" content="${canonical}" />
    <script>document.write('<link rel="preload" href="/fonts/anton-latin-ext.woff2" as="font">')</script>
    <!-- <link rel="stylesheet" href="/assets/commented-out.css"> -->
    <link rel="preload" href="${FONT}" as="font" type="font/woff2" crossorigin />
    <script type="module" crossorigin src="${entry}"></script>
    <link rel="modulepreload" crossorigin href="${VENDOR}">
    <link rel="stylesheet" crossorigin href="${CSS}">
  </head><body><div id="root"></div>${injected}</body></html>`
}
const EDGE_INJECTED = `<script defer src="${BEACON}" data-cf-beacon='{"token":"abc"}'></script><script src="/cdn-cgi/scripts/7d0fa10a/cloudflare-static/email-decode.min.js"></script>`
const servedHtml = (entry = ENTRY) => html({ entry, canonical: 'https://38nil.fun/', injected: EDGE_INJECTED })

type Answer = { status?: number; mime?: string; headers?: Record<string, string>; fail?: { errorText: string; canceled?: boolean; blockedReason?: string }; open?: boolean }
type Load = { id: string; url: string; type: string; initiator?: Record<string, unknown>; method?: string } & Answer

// One request from announcement to its end. `fail` is a loadingFailed: as in Chrome, it has the
// requestId and no URL at all.
function play(ledger: NetworkLedger, load: Load): void {
  ledger.handle('Network.requestWillBeSent', {
    requestId: load.id,
    request: { url: load.url, method: load.method ?? 'GET' },
    type: load.type,
    initiator: load.initiator ?? { type: 'parser', url: `${ORIGIN}/` },
  })
  if (load.status !== undefined) {
    ledger.handle('Network.responseReceived', {
      requestId: load.id,
      type: load.type,
      response: { url: load.url, status: load.status, mimeType: load.mime ?? '', headers: load.headers ?? {} },
    })
  }
  if (load.fail) ledger.handle('Network.loadingFailed', { requestId: load.id, type: load.type, canceled: false, ...load.fail })
  else if (load.status !== undefined && !load.open) ledger.handle('Network.loadingFinished', { requestId: load.id })
}

const JS = { status: 200, mime: 'application/javascript', headers: { 'cache-control': 'public, max-age=31536000, immutable' } }
// A missing asset as functions/_asset-guard.ts answers it, and as Chrome reports a script 404:
// the response and then a canceled load, on one requestId.
const NOT_FOUND = { status: 404, mime: 'text/plain', headers: { 'cache-control': 'no-store, max-age=0' }, fail: { errorText: 'net::ERR_ABORTED', canceled: true } }

function healthyLoads(): Load[] {
  return [
    { id: 'doc', url: `${ORIGIN}/?utm_source=smoke`, type: 'Document', status: 200, mime: 'text/html', initiator: { type: 'other' } },
    { id: '1', url: `${ORIGIN}${FONT}`, type: 'Font', status: 200, mime: 'font/woff2' },
    { id: '2', url: `${ORIGIN}${ENTRY}`, type: 'Script', ...JS },
    { id: '3', url: `${ORIGIN}${VENDOR}`, type: 'Script', ...JS },
    { id: '4', url: `${ORIGIN}${CSS}`, type: 'Stylesheet', status: 200, mime: 'text/css' },
    { id: '5', url: `${ORIGIN}${CHUNK}`, type: 'Script', ...JS, initiator: { type: 'script', stack: { callFrames: [{ url: `${ORIGIN}${ENTRY}?v=1` }] } } },
    { id: '6', url: BEACON, type: 'Script', status: 200, mime: 'text/javascript' },
    { id: '7', url: `${ORIGIN}/api/billing-region`, type: 'Fetch', status: 200, mime: 'application/json' },
  ]
}

function run(loads: Load[], extra: Partial<JudgeInput> = {}) {
  const ledger = createNetworkLedger()
  for (const load of loads) play(ledger, load)
  return judgeSmoke({
    targetUrl: `${ORIGIN}/`,
    records: ledger.records(),
    served: releaseGraphFromHtml(servedHtml(), `${ORIGIN}/`),
    mounted: { ok: true, text: '38-0' },
    backendOrigins: [BACKEND],
    ...extra,
  })
}

// The same request with another answer.
const replace = (loads: Load[], id: string, answer: Answer): Load[] => loads.map((load) => (
  load.id === id ? { id: load.id, url: load.url, type: load.type, initiator: load.initiator, method: load.method, ...answer } : load
))

describe('smoke report sanitization', () => {
  it('keeps the origin and the path of a URL and nothing else', () => {
    expect(sanitizeUrl('https://user:pass@38zero.com.br/assets/index.js?token=abc#frag')).toBe('https://38zero.com.br/assets/index.js')
    expect(sanitizeUrl('wss://x.supabase.co/realtime/v1/websocket?apikey=secret')).toBe('wss://x.supabase.co/realtime/v1/websocket')
    expect(sanitizeUrl('data:text/html;base64,PGgxPg==')).toBe('data:text/html')
    expect(sanitizeUrl('blob:https://38zero.com.br/7b1a-uuid')).toBe('blob:https://38zero.com.br')
    expect(sanitizeUrl('')).toBeNull()
    expect(sanitizeUrl(undefined)).toBeNull()
  })

  it('cuts the URLs inside a browser message too', () => {
    expect(sanitizeText("Refused to connect to 'https://a.example/rest/v1/rpc/x?apikey=secret' because"))
      .toBe("Refused to connect to 'https://a.example/rest/v1/rpc/x' because")
  })

  it('writes no query string of any request, initiator or redirect into the verdict', () => {
    const verdict = run([
      ...healthyLoads(),
      { id: '9', url: 'https://cdn.unknown.example/w.js?session=SECRET#f', type: 'Script', ...NOT_FOUND, initiator: { type: 'script', url: `${ORIGIN}${ENTRY}?session=SECRET` } },
    ])
    expect(JSON.stringify(verdict)).not.toMatch(/SECRET|utm_source|\?/)
  })
})

describe('network ledger of the smoke', () => {
  it('gives a failed load the URL, the answer and the initiator of its requestId', () => {
    const ledger = createNetworkLedger()
    play(ledger, { id: '32869.11', url: `${ORIGIN}${CHUNK}?v=2`, type: 'Script', ...NOT_FOUND, headers: { 'CF-Cache-Status': 'MISS', Age: '0', 'set-cookie': 'a=b' }, initiator: { type: 'script', stack: { callFrames: [{ url: '' }], parent: { callFrames: [{ url: `${ORIGIN}${ENTRY}` }] } } } })
    const [record] = ledger.records()
    expect(record).toMatchObject({
      url: `${ORIGIN}${CHUNK}`,
      type: 'Script',
      status: 404,
      mime: 'text/plain',
      initiator: { type: 'script', url: `${ORIGIN}${ENTRY}` },
      failed: { errorText: 'net::ERR_ABORTED', canceled: true },
    })
    // Only what tells the cache story is kept of the headers.
    expect(record.cache.headers).toEqual({ 'cf-cache-status': 'MISS', age: '0' })
  })

  it('follows one requestId across its redirects', () => {
    const ledger = createNetworkLedger()
    ledger.handle('Network.requestWillBeSent', { requestId: 'r', request: { url: 'https://www.38zero.com.br/assets/a.js?x=1', method: 'GET' }, type: 'Script', initiator: { type: 'parser', url: 'https://www.38zero.com.br/' } })
    ledger.handle('Network.requestWillBeSent', {
      requestId: 'r',
      request: { url: 'https://38zero.com.br/assets/a.js?x=1', method: 'GET' },
      type: 'Script',
      initiator: { type: 'parser' },
      redirectResponse: { url: 'https://www.38zero.com.br/assets/a.js?x=1', status: 301, headers: { Location: 'https://38zero.com.br/assets/a.js?x=1' } },
    })
    ledger.handle('Network.responseReceived', { requestId: 'r', type: 'Script', response: { url: 'https://38zero.com.br/assets/a.js?x=1', status: 404, mimeType: 'text/plain', headers: {} } })
    ledger.handle('Network.loadingFailed', { requestId: 'r', type: 'Script', errorText: 'net::ERR_ABORTED', canceled: true })
    expect(ledger.records()).toHaveLength(1)
    expect(ledger.records()[0]).toMatchObject({
      requestedUrl: 'https://www.38zero.com.br/assets/a.js',
      url: 'https://38zero.com.br/assets/a.js',
      status: 404,
      redirects: [{ url: 'https://www.38zero.com.br/assets/a.js', status: 301, location: 'https://38zero.com.br/assets/a.js' }],
    })
  })

  it('records where an answer came from: disk, memory, service worker, prefetch', () => {
    const ledger = createNetworkLedger()
    ledger.handle('Network.requestWillBeSent', { requestId: 'c', request: { url: `${ORIGIN}${ENTRY}`, method: 'GET' }, type: 'Script', initiator: { type: 'parser' } })
    ledger.handle('Network.requestServedFromCache', { requestId: 'c' })
    ledger.handle('Network.responseReceived', { requestId: 'c', type: 'Script', response: { url: `${ORIGIN}${ENTRY}`, status: 200, mimeType: 'application/javascript', fromDiskCache: true, fromServiceWorker: true, fromPrefetchCache: true, headers: { 'cf-cache-status': 'HIT', age: '396' } } })
    expect(ledger.records()[0].cache).toEqual({ disk: true, memory: true, serviceWorker: true, prefetch: true, headers: { 'cf-cache-status': 'HIT', age: '396' } })
  })

  it('takes every document of the navigated frame as a main document, and no iframe', () => {
    const ledger = createNetworkLedger({ mainFrameId: 'TOP' })
    const document = (requestId: string, url: string, frameId: string) => ledger.handle('Network.requestWillBeSent', { requestId, loaderId: requestId, frameId, request: { url, method: 'GET' }, type: 'Document', initiator: { type: 'other' } })
    document('A', `${ORIGIN}/`, 'TOP')
    document('ad', 'https://googleads.g.doubleclick.net/pagead/ads?client=ca-pub-1', 'IFRAME')
    // The app reloads itself once when a chunk fails to load.
    document('B', `${ORIGIN}/`, 'TOP')
    expect(ledger.records().map((record) => [record.requestId, record.mainDocument])).toEqual([['A', true], ['ad', false], ['B', true]])
  })

  it('marks a CORS preflight and keeps the reason of a blocked request', () => {
    const ledger = createNetworkLedger()
    ledger.handle('Network.requestWillBeSent', { requestId: 'p', request: { url: 'https://x.supabase.co/rest/v1/rpc/a', method: 'OPTIONS' }, type: 'Other', initiator: { type: 'preflight', url: 'https://x.supabase.co/rest/v1/rpc/a' } })
    ledger.handle('Network.loadingFailed', { requestId: 'p', type: 'Preflight', errorText: 'net::ERR_FAILED', canceled: false, blockedReason: 'csp', corsErrorStatus: { corsError: 'PreflightMissingAllowOriginHeader', failedParameter: '' } })
    expect(ledger.records()[0]).toMatchObject({ type: 'Preflight', failed: { errorText: 'net::ERR_FAILED', blockedReason: 'csp', corsError: 'PreflightMissingAllowOriginHeader' } })
  })
})

describe('release graph of an HTML document', () => {
  it('reads the entry, the modulepreloads, the stylesheets and the preloads of the origin', () => {
    const graph = releaseGraphFromHtml(html())
    expect(graph.entry).toBe(ENTRY)
    expect(graph.assets).toEqual([
      { path: ENTRY, role: 'entry' },
      { path: CSS, role: 'stylesheet' },
      { path: VENDOR, role: 'modulepreload' },
      { path: FONT, role: 'preload', as: 'font' },
    ])
  })

  it('reads no markup out of a comment or of an inline script', () => {
    const paths = releaseGraphFromHtml(html()).assets.map((asset) => asset.path)
    expect(paths).not.toContain('/fonts/anton-latin-ext.woff2')
    expect(paths).not.toContain('/assets/commented-out.css')
  })

  it('is one release on two hosts: the rewritten head and what the edge injects do not count', () => {
    const built = releaseGraphFromHtml(html())
    const served = releaseGraphFromHtml(servedHtml(), `${ORIGIN}/`)
    expect(served.canonical).toBe('https://38nil.fun/')
    expect(built.canonical).toBe('https://38zero.com.br/')
    expect(served.fingerprint).toBe(built.fingerprint)
    expect(compareReleaseGraphs(served, built)).toEqual({ same: true, missing: [], unexpected: [] })
  })

  it('is two releases when the entry changes, whatever the host', () => {
    const built = releaseGraphFromHtml(html())
    const other = releaseGraphFromHtml(html({ entry: '/assets/index-BtpqKs5P.js' }))
    expect(other.fingerprint).not.toBe(built.fingerprint)
    expect(compareReleaseGraphs(other, built)).toEqual({ same: false, missing: [`entry ${ENTRY}`], unexpected: ['entry /assets/index-BtpqKs5P.js'] })
  })

  it('reads the real index.html: one module entry, the font preloads, no boot-script markup', () => {
    const graph = releaseGraphFromHtml(readFileSync(resolve(__dirname, '..', 'index.html'), 'utf8'))
    expect(graph.entries).toEqual(['/src/main.tsx'])
    expect(graph.assets.filter((asset) => asset.role === 'preload').map((asset) => asset.path)).toContain('/fonts/anton-latin.woff2')
    expect(graph.assets.find((asset) => asset.path === '/fonts/38zero-fonts.css')?.role).toBe('stylesheet')
  })
})

describe('verdict of the Pages smoke', () => {
  it('is green on a healthy release and counts every request in its class', () => {
    const verdict = run(healthyLoads(), { expected: releaseGraphFromHtml(html()) })
    expect(verdict.failures).toEqual([])
    expect(verdict.warnings).toEqual([])
    expect(verdict.ok).toBe(true)
    expect(verdict.counts).toMatchObject({ critical: { total: 6, ok: 6 }, 'first-party': { total: 1, ok: 1 }, optional: { total: 1, ok: 1 } })
    expect(verdict.identity?.same).toBe(true)
    expect(verdict.requests.find((request) => request.url === `${ORIGIN}${CHUNK}`)).toMatchObject({ class: 'critical', role: 'script', state: 'ok' })
  })

  it('fails on a critical asset that answers 404, as one finding with its URL', () => {
    const verdict = run(replace(healthyLoads(), '5', NOT_FOUND), {
      mounted: { ok: false, reason: '#root stayed empty' },
      logs: [{ text: 'Failed to load resource: the server responded with a status of 404 ()', url: `${ORIGIN}${CHUNK}`, networkRequestId: '5' }],
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.failures.map((finding) => finding.kind)).toEqual(['mount', 'request'])
    expect(verdict.failures[1]).toMatchObject({
      class: 'critical',
      message: 'net::ERR_ABORTED; HTTP 404',
      request: { url: `${ORIGIN}${CHUNK}`, role: 'script', status: 404, mime: 'text/plain', logs: ['Failed to load resource: the server responded with a status of 404 ()'] },
    })
    expect(formatFinding(verdict.failures[1])).toContain(`GET ${ORIGIN}${CHUNK}`)
  })

  it('reports an asset that failed on every load of a page that reloaded itself once, with a count', () => {
    const second = healthyLoads().map((load) => ({ ...load, id: `reload-${load.id}` }))
    const verdict = run([...replace(healthyLoads(), '3', NOT_FOUND), ...replace(second, 'reload-3', NOT_FOUND)])
    expect(verdict.failures).toHaveLength(1)
    expect(verdict.failures[0]).toMatchObject({ class: 'critical', count: 2, request: { url: `${ORIGIN}${VENDOR}` } })
    expect(formatFinding(verdict.failures[0])).toContain('HTTP 404 (2 times)')
  })

  it('does not blame a request the reload itself canceled, and still blames one that failed', () => {
    const ledger = createNetworkLedger({ mainFrameId: 'TOP' })
    const send = (load: Load, loaderId: string) => {
      ledger.handle('Network.requestWillBeSent', { requestId: load.id, loaderId, frameId: 'TOP', request: { url: load.url, method: 'GET' }, type: load.type, initiator: { type: 'parser' } })
      if (load.status !== undefined) ledger.handle('Network.responseReceived', { requestId: load.id, type: load.type, response: { url: load.url, status: load.status, mimeType: load.mime ?? '', headers: {} } })
      if (load.fail) ledger.handle('Network.loadingFailed', { requestId: load.id, type: load.type, canceled: false, ...load.fail })
      else ledger.handle('Network.loadingFinished', { requestId: load.id })
    }
    const cut = { fail: { errorText: 'net::ERR_ABORTED', canceled: true } }
    // First load: the lazy chunk is cut by the reload, the stylesheet answers 404.
    for (const load of replace(replace(healthyLoads(), '5', cut), '4', NOT_FOUND)) send(load.id === 'doc' ? { ...load, id: 'L1' } : load, 'L1')
    // Second load: everything answers.
    for (const load of healthyLoads()) send({ ...load, id: load.id === 'doc' ? 'L2' : `second-${load.id}` }, 'L2')
    const verdict = judgeSmoke({ targetUrl: `${ORIGIN}/`, records: ledger.records(), served: releaseGraphFromHtml(servedHtml(), `${ORIGIN}/`), mounted: { ok: true }, backendOrigins: [BACKEND] })
    expect(verdict.documentLoads).toBe(2)
    expect(verdict.failures.map((finding) => [finding.request.url, finding.message])).toEqual([[`${ORIGIN}${CSS}`, 'net::ERR_ABORTED; HTTP 404']])
    expect(verdict.counts.critical).toMatchObject({ aborted: 1, failed: 1 })
  })

  it('fails on a broken stylesheet even when the Home mounted', () => {
    const verdict = run(replace(healthyLoads(), '4', NOT_FOUND))
    expect(verdict.ok).toBe(false)
    expect(verdict.failures).toHaveLength(1)
    expect(verdict.failures[0].request).toMatchObject({ class: 'critical', role: 'stylesheet', url: `${ORIGIN}${CSS}` })
  })

  it('fails on HTML under a JS URL and shows the cache that keeps it', () => {
    const poisoned = { status: 200, mime: 'text/html', headers: { 'cache-control': 'public, max-age=31536000, immutable', 'cf-cache-status': 'HIT', age: '396' } }
    const verdict = run(replace(healthyLoads(), '3', poisoned), {
      logs: [
        { text: `Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".`, url: `${ORIGIN}${VENDOR}`, networkRequestId: null },
        { text: `Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".`, url: `${ORIGIN}${VENDOR}`, networkRequestId: null },
      ],
    })
    expect(verdict.ok).toBe(false)
    // The console lines about the same URL join the request: one finding, not three.
    expect(verdict.failures).toHaveLength(1)
    expect(verdict.failures[0]).toMatchObject({ class: 'critical', kind: 'html-under-asset-url', request: { url: `${ORIGIN}${VENDOR}`, status: 200, mime: 'text/html' } })
    expect(verdict.failures[0].request.logs).toHaveLength(1)
    expect(formatFinding(verdict.failures[0])).toContain('cf-cache-status: HIT, age: 396')
  })

  it('fails on a critical asset with the wrong MIME type or a redirect off the origin', () => {
    expect(run(replace(healthyLoads(), '2', { status: 200, mime: 'text/plain' })).failures[0].message).toBe('a script answered text/plain')
    expect(run(replace(healthyLoads(), '4', { status: 200, mime: 'application/json' })).failures[0].message).toBe('a stylesheet answered application/json')
    expect(run(replace(healthyLoads(), 'doc', { status: 200, mime: 'application/json' })).failures[0].message).toBe('the document answered application/json, not text/html')

    const ledger = createNetworkLedger()
    for (const load of healthyLoads().filter((load) => load.id !== '3')) play(ledger, load)
    ledger.handle('Network.requestWillBeSent', { requestId: '3', request: { url: `${ORIGIN}${VENDOR}`, method: 'GET' }, type: 'Script', initiator: { type: 'parser' } })
    ledger.handle('Network.requestWillBeSent', { requestId: '3', request: { url: `https://elsewhere.example${VENDOR}`, method: 'GET' }, type: 'Script', initiator: { type: 'parser' }, redirectResponse: { url: `${ORIGIN}${VENDOR}`, status: 302, headers: { location: `https://elsewhere.example${VENDOR}` } } })
    ledger.handle('Network.responseReceived', { requestId: '3', type: 'Script', response: { url: `https://elsewhere.example${VENDOR}`, status: 200, mimeType: 'application/javascript', headers: {} } })
    ledger.handle('Network.loadingFinished', { requestId: '3' })
    const verdict = judgeSmoke({ targetUrl: `${ORIGIN}/`, records: ledger.records(), served: releaseGraphFromHtml(servedHtml(), `${ORIGIN}/`), mounted: { ok: true }, backendOrigins: [BACKEND] })
    // The class stays the one of the URL that was asked for: a redirect cannot make it third party.
    expect(verdict.failures[0]).toMatchObject({ class: 'critical', message: 'redirected off the release origin to https://elsewhere.example' })
  })

  it('warns, and stays green, when an optional host fails and everything of ours is healthy', () => {
    const verdict = run([
      ...replace(healthyLoads(), '6', NOT_FOUND),
      { id: '8', url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1', type: 'Script', fail: { errorText: 'net::ERR_EMPTY_RESPONSE' } },
    ])
    expect(verdict.ok).toBe(true)
    expect(verdict.failures).toEqual([])
    expect(verdict.warnings.map((finding) => [finding.class, finding.request.url, finding.message])).toEqual([
      ['optional', BEACON, 'net::ERR_ABORTED; HTTP 404'],
      ['optional', 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'net::ERR_EMPTY_RESPONSE'],
    ])
  })

  describe('a consent font requested by CSS without a JS stack', () => {
    const stylesheet = 'https://fonts.googleapis.com/css'
    const font: Load = {
      id: 'cmp-font',
      url: 'https://fonts.gstatic.com/s/roboto/fixture.woff2',
      type: 'Font',
      initiator: { type: 'parser', url: `${stylesheet}?family=Roboto` },
      fail: { errorText: 'net::ERR_EMPTY_RESPONSE' },
    }
    const loads: Load[] = [
      ...healthyLoads(),
      { id: 'cmp-css', url: stylesheet, type: 'Stylesheet', status: 200, mime: 'text/css' },
      font,
      { id: 'backend', url: `${BACKEND}/rest/v1/rpc/daily_home_snapshot`, type: 'Fetch', method: 'POST', status: 200, mime: 'application/json' },
    ]

    it('warns without failing a healthy release', () => {
      const verdict = run(loads)
      expect(verdict.failures).toEqual([])
      expect(verdict.ok).toBe(true)
      expect(verdict.counts.backend).toMatchObject({ total: 1, ok: 1 })
      expect(verdict.warnings).toHaveLength(1)
      expect(verdict.warnings[0]).toMatchObject({
        kind: 'request',
        class: 'optional',
        message: 'net::ERR_EMPTY_RESPONSE',
        request: { url: font.url, type: 'Font', initiator: { type: 'parser', url: stylesheet } },
      })
      expect(verdict.warnings[0].request.optionalInitiator).toBeUndefined()
    })

    it('still fails if the backend fails as well', () => {
      const verdict = run(replace(loads, 'backend', { status: 503, mime: 'application/json' }))
      expect(verdict.ok).toBe(false)
      expect(verdict.failures).toHaveLength(1)
      expect(verdict.failures[0]).toMatchObject({ class: 'backend', message: 'HTTP 503' })
      expect(verdict.warnings).toHaveLength(1)
      expect(verdict.warnings[0]).toMatchObject({ class: 'optional', request: { url: font.url } })
    })
  })

  it.each(['ad.doubleclick.net', 'www.google.com.br', 'fonts.googleapis.com'])('warns on a failure of %s even without an optional script initiator', (host) => {
    const url = `https://${host}/fixture`
    const verdict = run([...healthyLoads(), { id: '9', url, type: 'Other', initiator: { type: 'other' }, fail: { errorText: 'net::ERR_EMPTY_RESPONSE' } }])
    expect(verdict.ok).toBe(true)
    expect(verdict.warnings).toHaveLength(1)
    expect(verdict.warnings[0]).toMatchObject({ class: 'optional', request: { url } })
  })

  it('does not excuse an optional host when the critical graph is broken or the Home did not mount', () => {
    const broken = run(replace(replace(healthyLoads(), '6', NOT_FOUND), '4', NOT_FOUND))
    expect(broken.warnings).toEqual([])
    expect(broken.failures.map((finding) => finding.class)).toEqual(['critical', 'optional'])
    expect(broken.failures[1].message).toContain('not excused: the critical graph is not intact')

    const unmounted = run(replace(healthyLoads(), '6', NOT_FOUND), { mounted: { ok: false, reason: '#root stayed empty' } })
    expect(unmounted.warnings).toEqual([])
    expect(unmounted.failures.map((finding) => finding.class)).toEqual(['critical', 'optional'])
    expect(unmounted.failures[1].message).toContain('not excused: the Home did not mount')
  })

  it('treats a host as optional by its exact hostname only', () => {
    for (const lookalike of [
      'https://static.cloudflareinsights.com.evil.example/beacon.min.js',
      'https://evil-google.com/tag.js',
      'https://google.evil.example/tag.js',
      'https://cdn.pagead2.googlesyndication.com/tag.js',
      'https://gstatic.com/tag.js',
    ]) {
      const verdict = run([...healthyLoads(), { id: '9', url: lookalike, type: 'Script', ...NOT_FOUND }])
      expect(verdict.ok, lookalike).toBe(false)
      expect(verdict.failures[0].class, lookalike).toBe('unknown')
    }
    // The port is not part of the hostname (the fixtures serve the real names on the loopback).
    expect(run([...healthyLoads(), { id: '9', url: 'http://static.cloudflareinsights.com:5010/tag.js', type: 'Script', ...NOT_FOUND }]).ok).toBe(true)
  })

  it('lists as optional only hosts the CSP allows', () => {
    for (const host of OPTIONAL_THIRD_PARTY_HOSTS) {
      expect(CONTENT_SECURITY_POLICY.split(/[\s;]+/), host).toContain(`https://${host}`)
    }
  })

  it('fails on a failure of an unknown origin, of the origin itself, or of a request never announced', () => {
    const unknown = run([...healthyLoads(), { id: '9', url: 'https://cdn.unknown-vendor.example/widget.js', type: 'Script', ...NOT_FOUND }])
    expect(unknown.failures).toHaveLength(1)
    expect(unknown.failures[0]).toMatchObject({ class: 'unknown', request: { url: 'https://cdn.unknown-vendor.example/widget.js', status: 404 } })

    const backend = run([...healthyLoads(), { id: '9', url: `${BACKEND}/rest/v1/rpc/daily_home_snapshot`, type: 'Fetch', method: 'POST', status: 500, mime: 'application/json' }])
    expect(backend.failures[0]).toMatchObject({ class: 'backend', message: 'HTTP 500' })

    const firstParty = run(replace(healthyLoads(), '7', { status: 502, mime: 'text/html' }))
    expect(firstParty.failures[0]).toMatchObject({ class: 'first-party', message: 'HTTP 502' })

    const ledger = createNetworkLedger()
    for (const load of healthyLoads()) play(ledger, load)
    ledger.handle('Network.loadingFailed', { requestId: 'never-announced', type: 'Script', errorText: 'net::ERR_ABORTED', canceled: true })
    const orphan = judgeSmoke({ targetUrl: `${ORIGIN}/`, records: ledger.records(), served: releaseGraphFromHtml(servedHtml(), `${ORIGIN}/`), mounted: { ok: true }, backendOrigins: [BACKEND] })
    expect(orphan.ok).toBe(false)
    expect(orphan.failures[0]).toMatchObject({ class: 'unknown', request: { url: null, type: 'Script' } })
    expect(formatFinding(orphan.failures[0])).toContain('the request was never announced')
  })

  it('does not fail on a fetch the page canceled, and does on a canceled script', () => {
    const canceledFetch = run([...healthyLoads(), { id: '9', url: `${BACKEND}/rest/v1/rpc/a`, type: 'Fetch', fail: { errorText: 'net::ERR_ABORTED', canceled: true } }])
    expect(canceledFetch.ok).toBe(true)
    expect(canceledFetch.counts.backend).toMatchObject({ total: 1, aborted: 1, failed: 0 })

    const canceledScript = run([...healthyLoads(), { id: '9', url: 'https://cdn.unknown-vendor.example/w.js', type: 'Script', fail: { errorText: 'net::ERR_ABORTED', canceled: true } }])
    expect(canceledScript.ok).toBe(false)
    const canceledCritical = run(replace(healthyLoads(), '1', { fail: { errorText: 'net::ERR_ABORTED', canceled: true } }))
    expect(canceledCritical.failures[0].request).toMatchObject({ class: 'critical', url: `${ORIGIN}${FONT}` })
  })

  it('names a request the CSP blocked, which fails with an empty error text', () => {
    // Seen on the real Home: the CSP has this host in connect-src only, and the ad code loads a script from it.
    const verdict = run([...healthyLoads(), { id: '9', url: 'https://ep2.adtrafficquality.google/sodar/sodar2.js', type: 'Script', fail: { errorText: '', blockedReason: 'csp' } }])
    expect(verdict.ok).toBe(true)
    expect(verdict.warnings[0]).toMatchObject({ class: 'optional', message: 'load failed, blocked: csp', request: { url: 'https://ep2.adtrafficquality.google/sodar/sodar2.js' } })
  })

  describe('the CSP report a Google frame sends to csp.withgoogle.com', () => {
    // As the production smoke saw it (December 2026): the browser's own POST, no answer it would read.
    const REPORT = 'https://csp.withgoogle.com/csp/frame-ancestors/a1b2c3'
    const ORB = { fail: { errorText: 'net::ERR_BLOCKED_BY_ORB' } }
    const report = (id: string, over: Partial<Load> = {}): Load => ({ id, url: REPORT, type: 'Other', method: 'POST', initiator: { type: 'other' }, ...ORB, ...over })

    it('warns, and stays green, when the release is healthy', () => {
      for (const type of ['Other', 'CSPViolationReport']) {
        const verdict = run([...healthyLoads(), report('9', { type }), report('10', { type })])
        expect(verdict.failures, type).toEqual([])
        expect(verdict.ok, type).toBe(true)
        expect(verdict.warnings, type).toHaveLength(1)
        expect(verdict.warnings[0], type).toMatchObject({
          class: 'optional',
          count: 2,
          message: 'net::ERR_BLOCKED_BY_ORB',
          request: { class: 'optional', browserReport: 'csp.withgoogle.com', url: REPORT, method: 'POST' },
        })
        expect(verdict.counts.unknown, type).toBeUndefined()
        expect(formatFinding(verdict.warnings[0])).toContain('[optional: a CSP report of a Google frame to csp.withgoogle.com] net::ERR_BLOCKED_BY_ORB (2 times)')
      }
    })

    it('fails when the critical graph is broken or the Home did not mount', () => {
      const broken = run([...replace(healthyLoads(), '4', NOT_FOUND), report('9')])
      expect(broken.ok).toBe(false)
      expect(broken.failures.map((finding) => [finding.class, finding.request.url])).toEqual([['critical', `${ORIGIN}${CSS}`], ['optional', REPORT]])
      expect(broken.failures[1].message).toContain('not excused: the critical graph is not intact')

      const unmounted = run([...healthyLoads(), report('9')], { mounted: { ok: false, reason: '#root stayed empty' } })
      expect(unmounted.warnings).toEqual([])
      expect(unmounted.failures.map((finding) => finding.class)).toEqual(['critical', 'optional'])
    })

    it('excuses that report only: any other request to the host, or to a lookalike, stays unknown', () => {
      const releaseScript = { type: 'script', stack: { callFrames: [{ url: `${ORIGIN}${ENTRY}` }] } }
      const adsScript = { type: 'script', stack: { callFrames: [{ url: 'https://unlisted.example/ad.js' }] } }
      const cases: [string, Load][] = [
        ['a GET of the report path', report('9', { method: 'GET' })],
        ['a script of the host', report('9', { type: 'Script', method: 'GET', initiator: { type: 'parser', url: `${ORIGIN}/` } })],
        ['a stylesheet of the host', report('9', { type: 'Stylesheet', method: 'GET' })],
        ['a POST a script made with fetch', report('9', { type: 'Fetch', initiator: releaseScript })],
        ['a POST with a script initiator', report('9', { initiator: adsScript })],
        ['a POST of another type, with no script initiator', report('9', { type: 'Ping' })],
        ['a POST outside /csp/', report('9', { url: 'https://csp.withgoogle.com/upload/a1b2c3' })],
        ['a POST to a path that only starts like /csp', report('9', { url: 'https://csp.withgoogle.com/cspx/frame-ancestors/a1b2c3' })],
        ['a lookalike: a subdomain', report('9', { url: 'https://x.csp.withgoogle.com/csp/frame-ancestors/a1b2c3' })],
        ['a lookalike: a longer host', report('9', { url: 'https://csp.withgoogle.com.evil.example/csp/frame-ancestors/a1b2c3' })],
        ['a lookalike: a prefix', report('9', { url: 'https://xcsp.withgoogle.com/csp/frame-ancestors/a1b2c3' })],
        ['a lookalike: the parent domain', report('9', { url: 'https://withgoogle.com/csp/frame-ancestors/a1b2c3' })],
        ['the same request over a WebSocket scheme', report('9', { url: 'wss://csp.withgoogle.com/csp/frame-ancestors/a1b2c3' })],
      ]
      for (const [what, load] of cases) {
        const verdict = run([...healthyLoads(), load])
        expect(verdict.ok, what).toBe(false)
        expect(verdict.warnings, what).toEqual([])
        expect(verdict.failures, what).toHaveLength(1)
        expect(verdict.failures[0], what).toMatchObject({ class: 'unknown', request: { class: 'unknown' } })
        expect(verdict.failures[0].request.browserReport, what).toBeUndefined()
      }
    })

    it('keeps the host out of the hosts list and out of the CSP of the release', () => {
      expect(OPTIONAL_THIRD_PARTY_HOSTS.has('csp.withgoogle.com')).toBe(false)
      expect(CONTENT_SECURITY_POLICY).not.toContain('withgoogle')
      expect(classifyUrl('https://csp.withgoogle.com/csp/frame-ancestors/a1b2c3', { origin: ORIGIN, graph: null }).class).toBe('unknown')
    })
  })

  describe('a third-party request an optional script asked for', () => {
    // Keep this host unlisted: these tests exercise optionality by initiator, not by hostname.
    const ADS_SCRIPT = 'https://pagead2.googlesyndication.com/pagead/managed/js/adsense/m202611110101/show_ads_impl.js'
    const FONT_CSS = 'https://fonts.unknown-vendor.test/css'
    const BLOCKED = { fail: { errorText: '', blockedReason: 'csp' } }
    const byAds = { type: 'script', stack: { callFrames: [{ url: `${ADS_SCRIPT}?fcd=true` }] } }
    const fontCss = (id: string, initiator: Record<string, unknown> | undefined = byAds): Load => ({ id, url: `${FONT_CSS}?family=Google+Sans`, type: 'Stylesheet', initiator, ...BLOCKED })
    const cspLog = { text: `Loading the stylesheet '${FONT_CSS}?family=Google+Sans' violates the following Content Security Policy directive: "style-src 'self' 'unsafe-inline'".`, url: `${ORIGIN}/`, networkRequestId: null }

    it('warns, and stays green, when the release is healthy', () => {
      const verdict = run([...healthyLoads(), fontCss('9'), fontCss('10')], { logs: [cspLog, cspLog] })
      expect(verdict.failures).toEqual([])
      expect(verdict.ok).toBe(true)
      expect(verdict.warnings).toHaveLength(1)
      expect(verdict.warnings[0]).toMatchObject({
        class: 'optional',
        count: 2,
        message: 'load failed, blocked: csp',
        request: { class: 'optional', optionalInitiator: 'pagead2.googlesyndication.com', url: FONT_CSS, initiator: { type: 'script', url: ADS_SCRIPT } },
      })
      expect(verdict.counts.unknown).toBeUndefined()
      const text = formatFinding(verdict.warnings[0])
      expect(text).toContain('[optional: asked for by a script of pagead2.googlesyndication.com] load failed, blocked: csp (2 times)')
      expect(text).toContain(`GET ${FONT_CSS}`)
      expect(text).toContain(`initiator: script ${ADS_SCRIPT}`)
    })

    it('fails when the critical graph is broken or the Home did not mount', () => {
      const broken = run([...replace(healthyLoads(), '4', NOT_FOUND), fontCss('9')])
      expect(broken.ok).toBe(false)
      expect(broken.warnings).toEqual([])
      expect(broken.failures.map((finding) => [finding.class, finding.request.url])).toEqual([['critical', `${ORIGIN}${CSS}`], ['optional', FONT_CSS]])
      expect(broken.failures[1].message).toBe('load failed, blocked: csp (asked for by an optional script, not excused: the critical graph is not intact)')

      const unmounted = run([...healthyLoads(), fontCss('9')], { mounted: { ok: false, reason: '#root stayed empty' } })
      expect(unmounted.warnings).toEqual([])
      expect(unmounted.failures.map((finding) => finding.class)).toEqual(['critical', 'optional'])
      expect(unmounted.failures[1].message).toContain('not excused: the Home did not mount')
    })

    it('fails when anything but a script of an optional host asked for it', () => {
      const script = (url: string) => ({ type: 'script', stack: { callFrames: [{ url }] } })
      const initiators: [string, Record<string, unknown> | undefined][] = [
        ['the code of the release', script(`${ORIGIN}${ENTRY}`)],
        ['the HTML of the release', { type: 'parser', url: `${ORIGIN}/` }],
        ['no initiator', { type: 'other' }],
        ['a script of an unknown host', script('https://cdn.unknown-vendor.example/widget.js')],
        ['a lookalike of an optional host', script('https://cdn.pagead2.googlesyndication.com/show_ads_impl.js')],
        ['a lookalike of an optional host', script('https://pagead2.googlesyndication.com.evil.example/show_ads_impl.js')],
        // Every script on the call stack counts, not only the innermost one.
        ['the code of the release, called by the ad script', { type: 'script', stack: { callFrames: [{ url: `${ORIGIN}${ENTRY}` }, { url: ADS_SCRIPT }] } }],
        ['the code of the release, through a fetch the ad script wrapped', { type: 'script', stack: { callFrames: [{ url: ADS_SCRIPT }, { url: '' }, { url: `${ORIGIN}${ENTRY}?v=1` }] } }],
        ['the ad script, called by a script of an unknown host', { type: 'script', stack: { callFrames: [{ url: ADS_SCRIPT }, { url: 'https://cdn.unknown-vendor.example/widget.js' }] } }],
        ['the ad script, called by a script that is not of the network', { type: 'script', stack: { callFrames: [{ url: ADS_SCRIPT }, { url: 'blob:https://pagead2.googlesyndication.com/7b1a-uuid' }] } }],
        ['a stylesheet of an optional host', { type: 'parser', url: 'https://pagead2.googlesyndication.com/ads.css' }],
      ]
      for (const [who, initiator] of initiators) {
        const verdict = run([...healthyLoads(), fontCss('9', initiator)])
        expect(verdict.ok, who).toBe(false)
        expect(verdict.warnings, who).toEqual([])
        expect(verdict.failures, who).toHaveLength(1)
        expect(verdict.failures[0], who).toMatchObject({ class: 'unknown', request: { class: 'unknown', url: FONT_CSS } })
        expect(verdict.failures[0].request.optionalInitiator, who).toBeUndefined()
      }
    })

    it('excuses a request when every script on its call stack is of an optional host', () => {
      const stack = { callFrames: [{ url: `${ADS_SCRIPT}?fcd=true` }, { url: '' }, { url: ADS_SCRIPT }, { url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1' }, { url: 'https://www.googletagmanager.com/gtag/js?id=G-1' }] }
      const verdict = run([...healthyLoads(), fontCss('9', { type: 'script', stack })])
      expect(verdict.ok).toBe(true)
      expect(verdict.warnings[0].request).toMatchObject({
        class: 'optional',
        optionalInitiator: 'pagead2.googlesyndication.com',
        // Origins only, each one once: no path and no query string of a frame is kept.
        initiator: { type: 'script', url: ADS_SCRIPT, stack: ['https://pagead2.googlesyndication.com', 'https://www.googletagmanager.com'] },
      })
    })

    it('never excuses a request to the origin of the release by who asked for it', () => {
      const asset = run([...healthyLoads(), { id: '9', url: `${ORIGIN}/assets/Draft-Qq81aZpL.js`, type: 'Script', initiator: byAds, ...NOT_FOUND }])
      expect(asset.ok).toBe(false)
      expect(asset.warnings).toEqual([])
      expect(asset.failures[0]).toMatchObject({ class: 'critical', request: { class: 'critical', role: 'script', url: `${ORIGIN}/assets/Draft-Qq81aZpL.js`, status: 404 } })

      const firstParty = run([...healthyLoads(), { id: '9', url: `${ORIGIN}/api/billing-region`, type: 'Fetch', initiator: byAds, status: 502, mime: 'text/html' }])
      expect(firstParty.ok).toBe(false)
      expect(firstParty.failures[0]).toMatchObject({ class: 'first-party', message: 'HTTP 502' })

      // A request with no URL (never announced) has no host to be a third party of.
      const ledger = createNetworkLedger()
      for (const load of healthyLoads()) play(ledger, load)
      ledger.handle('Network.loadingFailed', { requestId: 'never-announced', type: 'Stylesheet', errorText: '', canceled: false, blockedReason: 'csp' })
      const orphan = judgeSmoke({ targetUrl: `${ORIGIN}/`, records: ledger.records(), served: releaseGraphFromHtml(servedHtml(), `${ORIGIN}/`), mounted: { ok: true }, backendOrigins: [BACKEND] })
      expect(orphan.failures[0]).toMatchObject({ class: 'unknown', request: { url: null } })
    })

    it('counts the request as optional whatever its answer', () => {
      const verdict = run([...healthyLoads(), { id: '9', url: `${FONT_CSS}?family=Google+Sans`, type: 'Stylesheet', initiator: byAds, status: 200, mime: 'text/css' }])
      expect(verdict.ok).toBe(true)
      expect(verdict.warnings).toEqual([])
      expect(verdict.counts.optional).toMatchObject({ total: 2, ok: 2 })
      expect(verdict.requests.find((request) => request.url === FONT_CSS)).toMatchObject({ class: 'optional', optionalInitiator: 'pagead2.googlesyndication.com', state: 'ok' })
    })
  })

  describe('the backend of the release', () => {
    const ADS = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'
    // Re-review of #342: a script of an optional host wraps fetch and makes the real call in a
    // later task. Chrome reports the synchronous call stack, so the ad script is alone on it and
    // the code of the release is only on the asynchronous parent, which the smoke does not read.
    const deferredByAds = { type: 'script', stack: { callFrames: [{ url: `${ADS}?client=ca-pub-1` }], parent: { description: 'setTimeout', callFrames: [{ url: `${ORIGIN}${ENTRY}` }] } } }
    const call = (answer: Answer, url = `${BACKEND}/functions/v1/multiplayer-room?room=SECRET`): Load => ({ id: '9', url, type: 'Fetch', method: 'POST', initiator: deferredByAds, ...answer })

    it('fails on a 503 of the backend even when only an ad script is on the call stack', () => {
      const verdict = run([...healthyLoads(), call({ status: 503, mime: 'application/json' })])
      expect(verdict.ok).toBe(false)
      expect(verdict.warnings).toEqual([])
      expect(verdict.failures).toHaveLength(1)
      expect(verdict.failures[0]).toMatchObject({
        class: 'backend',
        message: 'HTTP 503',
        request: { class: 'backend', url: `${BACKEND}/functions/v1/multiplayer-room`, status: 503, initiator: { type: 'script', url: ADS, stack: ['https://pagead2.googlesyndication.com'] } },
      })
      expect(verdict.failures[0].request.optionalInitiator).toBeUndefined()
      expect(verdict.counts.backend).toMatchObject({ total: 1, failed: 1 })
      expect(formatFinding(verdict.failures[0])).toContain('[backend] HTTP 503')
      expect(formatCounts(verdict.counts)).toContain('backend 0/1 ok (1 failed)')
      expect(verdict.backend).toEqual([BACKEND])
    })

    it('fails the same way on a network error, a blocked request and a failed preflight', () => {
      const answers: [string, Answer][] = [
        ['net::ERR_CONNECTION_REFUSED', { fail: { errorText: 'net::ERR_CONNECTION_REFUSED' } }],
        ['load failed, blocked: csp', { fail: { errorText: '', blockedReason: 'csp' } }],
        ['HTTP 401', { status: 401, mime: 'application/json' }],
      ]
      for (const [message, answer] of answers) {
        const verdict = run([...healthyLoads(), call(answer)])
        expect(verdict.ok, message).toBe(false)
        expect(verdict.warnings, message).toEqual([])
        expect(verdict.failures.map((finding) => [finding.class, finding.message]), message).toEqual([['backend', message]])
      }
      const ledger = createNetworkLedger()
      for (const load of healthyLoads()) play(ledger, load)
      ledger.handle('Network.requestWillBeSent', { requestId: 'p', request: { url: `${BACKEND}/rest/v1/rpc/a`, method: 'OPTIONS' }, type: 'Other', initiator: { type: 'preflight', url: `${BACKEND}/rest/v1/rpc/a` } })
      ledger.handle('Network.loadingFailed', { requestId: 'p', type: 'Preflight', errorText: 'net::ERR_FAILED', canceled: false, corsErrorStatus: { corsError: 'PreflightMissingAllowOriginHeader', failedParameter: '' } })
      const preflight = judgeSmoke({ targetUrl: `${ORIGIN}/`, records: ledger.records(), served: releaseGraphFromHtml(servedHtml(), `${ORIGIN}/`), mounted: { ok: true }, backendOrigins: [BACKEND] })
      expect(preflight.failures[0]).toMatchObject({ class: 'backend', message: 'net::ERR_FAILED, CORS: PreflightMissingAllowOriginHeader' })
    })

    it('still warns on what the ad script asks of a host that is not the backend', () => {
      const stylesheet = 'https://fonts.unknown-vendor.test/css'
      const font: Load = { id: '10', url: `${stylesheet}?family=Google+Sans`, type: 'Stylesheet', initiator: deferredByAds, fail: { errorText: '', blockedReason: 'csp' } }
      const verdict = run([...healthyLoads(), font, call({ status: 200, mime: 'application/json' })])
      expect(verdict.failures).toEqual([])
      expect(verdict.ok).toBe(true)
      expect(verdict.warnings).toHaveLength(1)
      expect(verdict.warnings[0].request).toMatchObject({ class: 'optional', optionalInitiator: 'pagead2.googlesyndication.com', url: stylesheet })
      expect(verdict.counts.backend).toMatchObject({ total: 1, ok: 1 })
    })

    it('is the exact origin: another scheme, port or host is not the backend', () => {
      for (const other of ['http://x.supabase.co', 'https://x.supabase.co:8443', 'https://x.supabase.co.evil.example', 'https://y.supabase.co', 'https://supabase.co']) {
        const verdict = run([...healthyLoads(), call({ status: 503, mime: 'application/json' }, `${other}/functions/v1/multiplayer-room`)])
        expect(verdict.requests.at(-1), other).toMatchObject({ class: 'optional', optionalInitiator: 'pagead2.googlesyndication.com' })
        expect(verdict.counts.backend, other).toBeUndefined()
      }
      const context = { origin: ORIGIN, backendOrigins: new Set([BACKEND]) }
      // The realtime socket of the project is the same backend as its HTTP API.
      expect(classifyUrl('wss://x.supabase.co/realtime/v1/websocket', context).class).toBe('backend')
      expect(classifyUrl('ws://x.supabase.co/realtime/v1/websocket', context).class).toBe('unknown')
    })

    it('comes before the list of optional hosts and after the origin of the release', () => {
      const adsAsBackend = run([...healthyLoads(), { id: '9', url: ADS, type: 'Script', ...NOT_FOUND }], { backendOrigins: ['https://pagead2.googlesyndication.com'] })
      expect(adsAsBackend.ok).toBe(false)
      expect(adsAsBackend.failures[0]).toMatchObject({ class: 'backend', request: { url: ADS } })

      // A script that holds the origin of its own release as a base URL does not make it a backend.
      const own = run(healthyLoads(), { backendOrigins: [ORIGIN, BACKEND] })
      expect(own.ok).toBe(true)
      expect(own.backend).toEqual([BACKEND])
      expect(own.counts.backend).toBeUndefined()
      expect(own.counts.critical).toMatchObject({ total: 6, ok: 6 })
    })

    it('keeps an error log and an exception about the backend out of the warnings', () => {
      const log = run(healthyLoads(), { logs: [{ text: `Refused to connect to '${BACKEND}/rest/v1/rpc/a?apikey=SECRET' because it violates the document's Content Security Policy.`, url: ADS, networkRequestId: null }] })
      expect(log.ok).toBe(false)
      expect(log.warnings).toEqual([])
      expect(log.failures[0]).toMatchObject({ class: 'backend', kind: 'log', subject: `${BACKEND}/rest/v1/rpc/a` })

      const exception = run(healthyLoads(), { exceptions: [{ text: `Error: ${BACKEND}/functions/v1/multiplayer-room answered 503`, url: ADS }] })
      expect(exception.ok).toBe(false)
      expect(exception.failures[0]).toMatchObject({ class: 'backend', kind: 'exception' })
    })

    it('fails when the backend is not known: never read, not found, or not the one of the build', () => {
      const neverRead = run(healthyLoads(), { backendOrigins: undefined })
      expect(neverRead.ok).toBe(false)
      expect(neverRead.failures).toEqual([{ class: 'critical', kind: 'backend', message: 'the backend origin of the release was not read from its scripts' }])

      const none = run(healthyLoads(), { backendOrigins: [ORIGIN] })
      expect(none.ok).toBe(false)
      expect(none.failures[0]).toMatchObject({ class: 'critical', kind: 'backend' })
      expect(none.failures[0].message).toContain('hold no backend origin')

      const unread = run(healthyLoads(), { unreadScripts: [VENDOR] })
      expect(unread.failures.map((finding) => finding.message)).toEqual([`the text of the script ${VENDOR} could not be read, so the backend origin of the release is not proved`])

      expect(run(healthyLoads(), { expectedBackend: `${BACKEND}/` }).ok).toBe(true)
      const another = run(healthyLoads(), { expectedBackend: 'https://other.supabase.co' })
      expect(another.ok).toBe(false)
      expect(another.failures[0]).toMatchObject({ class: 'critical', kind: 'backend', message: `the scripts of the release do not hold the backend it was built for, https://other.supabase.co (found: ${BACKEND})` })
      expect(run(healthyLoads(), { expectedBackend: 'not a url' }).failures[0].message).toContain('is not an http(s) URL')

      // A backend that is not known is a broken proof: an optional failure is not excused with it.
      const withOptional = run(replace(healthyLoads(), '6', NOT_FOUND), { backendOrigins: [] })
      expect(withOptional.warnings).toEqual([])
      expect(withOptional.failures.map((finding) => finding.class)).toEqual(['critical', 'optional'])
    })

    it('reads the backend from the scripts: a string that is an origin and nothing else', () => {
      const scripts = [
        // The Supabase module and src/auth.tsx as the production bundle of 30/11/2026 holds them.
        'var n=e({cloudEnabled:()=>!0,getSupabase:()=>o}),r=`https://x.supabase.co`,i=`sb_publishable_FIXTURE`,a=null;',
        'function rC(){try{return new URL(`https://x.supabase.co`).hostname.split(`.`)[0]||null}catch{return null}}',
        `const a="http://127.0.0.1:54399/",b='wss://mp.example.test',c="https://38zero.com.br"`,
        // Not a base URL: a path, a query, credentials, a template with a hole, text around it, no quotes.
        'const d="https://discord.gg/38zero",e="https://www.googletagmanager.com/gtag/js?id=G-1",f="https://example.test?x=1"',
        'const g="https://user:pass@secret.example.test",h=`https://${host}.supabase.co`,i="see https://docs.example.test for more"',
        '// https://comment.example.test\nconst j="ftp://files.example.test",k="https://",l="mailto:a@b.test"',
      ]
      expect(backendOriginsFromScripts(scripts)).toEqual(['http://127.0.0.1:54399', 'https://38zero.com.br', 'https://mp.example.test', 'https://x.supabase.co'])
      expect(backendOriginsFromScripts([])).toEqual([])
      expect(backendOriginsFromScripts(null)).toEqual([])
    })

    it('reads every script of the release the browser loaded, once, and nothing else', () => {
      const ledger = createNetworkLedger()
      const second = healthyLoads().filter((load) => load.id === '3').map((load) => ({ ...load, id: 'again' }))
      const loads: Load[] = [
        ...healthyLoads(),
        ...second,
        { id: 'edge', url: `${ORIGIN}/cdn-cgi/scripts/7d0fa10a/cloudflare-static/email-decode.min.js`, type: 'Script', ...JS },
        { id: 'gone', url: `${ORIGIN}/assets/Draft-Qq81aZpL.js`, type: 'Script', ...NOT_FOUND },
        { id: 'html', url: `${ORIGIN}/assets/Shop-Qq81aZpL.js`, type: 'Script', status: 200, mime: 'text/html' },
        { id: 'open', url: `${ORIGIN}/assets/Club-Qq81aZpL.js`, type: 'Script', ...JS, open: true },
      ]
      for (const load of loads) play(ledger, load)
      expect(releaseScriptsToRead({ records: ledger.records(), targetUrl: `${ORIGIN}/` })).toEqual([
        { requestId: '2', path: ENTRY, url: `${ORIGIN}${ENTRY}` },
        // The last load of a path: the one whose body the browser still has.
        { requestId: 'again', path: VENDOR, url: `${ORIGIN}${VENDOR}` },
        { requestId: '5', path: CHUNK, url: `${ORIGIN}${CHUNK}` },
      ])
    })
  })

  it('classes an error log without a requestId by the URL it is about', () => {
    const page = `${ORIGIN}/`
    const csp = (blocked: string) => `Refused to load the script '${blocked}' because it violates the following Content Security Policy directive: "script-src 'self' https://www.googletagmanager.com".`
    const optional = run(healthyLoads(), { logs: [{ text: csp('https://pagead2.googlesyndication.com/x.js?y=1'), url: page, networkRequestId: null }] })
    expect(optional.ok).toBe(true)
    expect(optional.warnings[0]).toMatchObject({ class: 'optional', kind: 'log', subject: 'https://pagead2.googlesyndication.com/x.js' })

    const unknown = run(healthyLoads(), { logs: [{ text: csp('https://cdn.unknown-vendor.example/x.js'), url: page, networkRequestId: null }] })
    expect(unknown.failures[0]).toMatchObject({ class: 'unknown', kind: 'log' })

    const nameless = run(healthyLoads(), { logs: [{ text: 'Something broke', url: null, networkRequestId: null }] })
    expect(nameless.failures[0]).toMatchObject({ class: 'unknown', kind: 'log' })

    const inThirdParty = run(healthyLoads(), { logs: [{ text: 'Unchecked runtime error', url: BEACON, networkRequestId: null }] })
    expect(inThirdParty.ok).toBe(true)
    expect(inThirdParty.warnings).toHaveLength(1)
  })

  it('classes an exception by the script that threw it', () => {
    const ours = run(healthyLoads(), { exceptions: [{ text: 'TypeError: x is not a function', url: `${ORIGIN}${ENTRY}` }] })
    expect(ours.failures[0]).toMatchObject({ class: 'critical', kind: 'exception' })
    const theirs = run(healthyLoads(), { exceptions: [{ text: 'TypeError: x is not a function', url: 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js' }] })
    expect(theirs.ok).toBe(true)
    expect(theirs.warnings[0]).toMatchObject({ class: 'optional', kind: 'exception' })
    const nowhere = run(healthyLoads(), { exceptions: [{ text: 'TypeError: x is not a function', url: null }] })
    expect(nowhere.failures[0]).toMatchObject({ class: 'unknown', kind: 'exception' })
  })

  it('fails when the HTML is another release, and not when only the host rewrite differs', () => {
    const built = releaseGraphFromHtml(html())
    expect(run(healthyLoads(), { expected: built }).ok).toBe(true)

    const old = '/assets/index-BtpqKs5P.js'
    const verdict = run(replace(healthyLoads(), '2', JS).map((load) => (load.id === '2' ? { ...load, url: `${ORIGIN}${old}` } : load)), {
      served: releaseGraphFromHtml(servedHtml(old), `${ORIGIN}/`),
      expected: built,
    })
    expect(verdict.ok).toBe(false)
    expect(verdict.failures).toHaveLength(1)
    expect(verdict.failures[0]).toMatchObject({ class: 'critical', kind: 'release-identity' })
    expect(verdict.failures[0].message).toContain(`entry ${old}, expected ${ENTRY}`)
  })

  it('proves every declared asset: one the browser never settled is fetched, and fails if that fails', () => {
    // The browser skipped the font preload and left the lazy chunk open.
    const loads = replace(healthyLoads().filter((load) => load.id !== '1'), '5', { status: 200, mime: 'application/javascript', open: true })
    const ledger = createNetworkLedger()
    for (const load of loads) play(ledger, load)
    const served = releaseGraphFromHtml(servedHtml(), `${ORIGIN}/`)
    const records = ledger.records()
    expect(criticalAssetsToVerify({ records, graph: served, targetUrl: `${ORIGIN}/` })).toEqual([
      { path: FONT, url: `${ORIGIN}${FONT}` },
      { path: CHUNK, url: `${ORIGIN}${CHUNK}` },
    ])
    const judge = (directChecks: NetworkRecord[]) => judgeSmoke({ targetUrl: `${ORIGIN}/`, records, served, mounted: { ok: true }, directChecks, backendOrigins: [BACKEND] })

    const unverified = judge([])
    expect(unverified.failures.map((finding) => finding.message)).toEqual([
      `preload ${FONT} was never loaded to the end or verified`,
      `script ${CHUNK} was never loaded to the end or verified`,
    ])

    const verified = judge([
      directCheckRecord({ url: `${ORIGIN}${FONT}`, status: 200, contentType: 'font/woff2' }),
      directCheckRecord({ url: `${ORIGIN}${CHUNK}`, status: 200, contentType: 'application/javascript; charset=utf-8' }),
    ])
    expect(verified.ok).toBe(true)

    const missing = judge([
      directCheckRecord({ url: `${ORIGIN}${FONT}`, status: 404, contentType: 'text/plain; charset=utf-8', headers: { 'cache-control': 'no-store, max-age=0' } }),
      directCheckRecord({ url: `${ORIGIN}${CHUNK}`, error: 'TypeError: fetch failed' }),
    ])
    expect(missing.failures.map((finding) => [finding.request.url, finding.message, finding.request.via])).toEqual([
      [`${ORIGIN}${FONT}`, 'HTTP 404', 'direct-fetch'],
      [`${ORIGIN}${CHUNK}`, 'TypeError: fetch failed', 'direct-fetch'],
    ])
  })

  it('fails when the HTML could not be read or declares no entry', () => {
    expect(run(healthyLoads(), { served: null }).failures[0]).toMatchObject({ class: 'critical', kind: 'release-graph', message: 'the HTML of the document could not be read' })
    const noEntry = run(healthyLoads(), { served: releaseGraphFromHtml('<html><body><div id="root"></div></body></html>', `${ORIGIN}/`) })
    expect(noEntry.failures[0]).toMatchObject({ kind: 'release-graph', message: 'the HTML declares no module entry' })
  })
})

describe('flags epoch blocked by CORS on a local smoke origin', () => {
  const LOCAL = 'http://127.0.0.1:4173'
  const MP_API = 'https://mp.38zero.com.br'
  const EPOCH = `${MP_API}/v1/client-flags`
  const corsBlock = { status: 200, mime: 'application/json', fail: { errorText: 'net::ERR_FAILED', corsErrorStatus: { corsError: 'MissingAllowOriginHeader', failedParameter: '' } } }

  function judgeLocal(extra: Load[], mounted: { ok: boolean } = { ok: true }) {
    const ledger = createNetworkLedger()
    for (const load of healthyLoads()) {
      play(ledger, { ...load, url: load.url.replace(ORIGIN, LOCAL), initiator: load.initiator && JSON.parse(JSON.stringify(load.initiator).replace(ORIGIN, LOCAL)) })
    }
    for (const load of extra) {
      ledger.handle('Network.requestWillBeSent', { requestId: load.id, request: { url: load.url, method: load.method ?? 'GET' }, type: 'Fetch', initiator: { type: 'script', url: `${LOCAL}${ENTRY}` } })
      if (load.status !== undefined) ledger.handle('Network.responseReceived', { requestId: load.id, type: 'Fetch', response: { url: load.url, status: load.status, mimeType: load.mime ?? '', headers: {} } })
      if (load.fail) ledger.handle('Network.loadingFailed', { requestId: load.id, type: 'Fetch', canceled: false, errorText: load.fail.errorText, ...(load.fail as object) })
    }
    return judgeSmoke({
      targetUrl: `${LOCAL}/`,
      records: ledger.records(),
      served: releaseGraphFromHtml(servedHtml(), `${LOCAL}/`),
      mounted,
      backendOrigins: [BACKEND, MP_API],
    })
  }

  it('is a warning, not a backend failure', () => {
    const verdict = judgeLocal([{ id: 'e', url: EPOCH, type: 'Fetch', ...corsBlock }])
    expect(verdict.failures).toEqual([])
    expect(verdict.ok).toBe(true)
    expect(verdict.warnings).toHaveLength(1)
    expect(verdict.warnings[0].request).toMatchObject({ class: 'optional', localCorsEpoch: true, url: EPOCH })
    expect(formatFinding(verdict.warnings[0])).toContain('flags epoch, blocked by CORS')
  })

  it('keeps failing every other backend request blocked by CORS', () => {
    const other = judgeLocal([{ id: 'e', url: `${MP_API}/v1/whoami`, type: 'Fetch', ...corsBlock }])
    expect(other.ok).toBe(false)
    expect(other.failures.map((finding) => finding.class)).toEqual(['backend'])
    const supabase = judgeLocal([{ id: 'e', url: `${BACKEND}/rest/v1/rpc/a`, type: 'Fetch', ...corsBlock }])
    expect(supabase.failures.map((finding) => finding.class)).toEqual(['backend'])
  })

  it('keeps failing the epoch when it is not a CORS block, or the origin is not local', () => {
    const refused = judgeLocal([{ id: 'e', url: EPOCH, type: 'Fetch', fail: { errorText: 'net::ERR_CONNECTION_REFUSED' } }])
    expect(refused.failures.map((finding) => finding.class)).toEqual(['backend'])
    const error = judgeLocal([{ id: 'e', url: EPOCH, type: 'Fetch', status: 503, mime: 'application/json' }])
    expect(error.failures.map((finding) => finding.class)).toEqual(['backend'])
    const remote = run([...healthyLoads(), { id: 'e', url: EPOCH, type: 'Fetch', ...corsBlock }], { backendOrigins: [BACKEND, MP_API] })
    expect(remote.failures.map((finding) => finding.class)).toEqual(['backend'])
  })

  it('keeps failing a POST to the epoch blocked by CORS', () => {
    const post = judgeLocal([{ id: 'e', url: EPOCH, type: 'Fetch', method: 'POST', ...corsBlock }])
    expect(post.ok).toBe(false)
    expect(post.failures.map((finding) => finding.class)).toEqual(['backend'])
  })

  it('keeps failing a CORS-blocked epoch that reports a 503', () => {
    const unavailable = judgeLocal([{ id: 'e', url: EPOCH, type: 'Fetch', ...corsBlock, status: 503 }])
    expect(unavailable.ok).toBe(false)
    expect(unavailable.failures.map((finding) => finding.class)).toEqual(['backend'])
  })

  it('does not excuse the epoch when the Home did not mount', () => {
    const verdict = judgeLocal([{ id: 'e', url: EPOCH, type: 'Fetch', ...corsBlock }], { ok: false })
    expect(verdict.ok).toBe(false)
    expect(verdict.failures.some((finding) => finding.message.includes('flags epoch on a local origin, not excused: the Home did not mount'))).toBe(true)
  })
})
