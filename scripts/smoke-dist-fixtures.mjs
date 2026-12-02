// Proves the verdicts of the Pages smoke on a local fixture, in a real Chrome and with no network:
// `npm run smoke:fixtures`. One small release (HTML, entry, modulepreload, lazy chunk, stylesheet,
// font) is served on the loopback under the hostname of a deployment, and every scenario breaks it
// in one way. Chrome resolves every hostname to 127.0.0.1 (--host-resolver-rules), so the optional
// hosts are the real names of scripts/smoke-dist-network.mjs and nothing leaves the machine.
//
// Nothing here reads ./dist, production, Supabase or a Worker.
import { createServer } from 'node:http'

import { runBrowserSmoke } from './smoke-dist-browser.mjs'
import { formatCounts, formatFinding } from './smoke-dist-network.mjs'

const RELEASE_HOST = 'release.fixture.test'
const OPTIONAL_HOST = 'static.cloudflareinsights.com'
const OPTIONAL_ADS_HOST = 'pagead2.googlesyndication.com'
const UNKNOWN_HOST = 'cdn.unknown-vendor.test'
// The backend of the fixture release: the entry holds its origin as a base URL, as a build holds VITE_SUPABASE_URL.
const BACKEND_HOST = 'backend.fixture.test'
// Keep the initiator-based cases on a host outside the optional list.
const FONTS_HOST = 'fonts.unknown-vendor.test'
const FONT_STYLESHEET_PATH = '/css'
const STYLE_CSP = "style-src 'self' 'unsafe-inline'"
const CMP_CSS_HOST = 'fonts.googleapis.com'
const CMP_FONT_HOST = 'fonts.gstatic.com'
const CMP_FONT_PATH = '/s/roboto/fixture.woff2'
// The candidate's two font sources, adapted to the HTTP loopback fixture's ephemeral port.
const CMP_CSP = `${STYLE_CSP} http://${CMP_CSS_HOST}:*; font-src 'self' http://${CMP_FONT_HOST}:*`
const MISSING_RELEASE_SCRIPT = '/assets/gone-FIXT0009.js'
const IMMUTABLE = 'public, max-age=31536000, immutable'

// What the release looks like in ./dist: the canonical of the build and no edge injection.
function releaseHtml({ entry = 'index-FIXT0001.js', canonical = 'https://38zero.com.br/', injected = '' } = {}) {
  return `<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="utf-8" />
    <title>38-0 fixture</title>
    <link rel="canonical" href="${canonical}" />
    <script>/* boot script with markup as text: <link rel="stylesheet" href="/assets/never.css"> */</script>
    <link rel="preload" href="/fonts/fixture-latin.woff2" as="font" type="font/woff2" crossorigin />
    <script type="module" crossorigin src="/assets/${entry}"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-FIXT0002.js" />
    <link rel="stylesheet" crossorigin href="/assets/index-FIXT0003.css" />
  </head>
  <body>
    <div id="root"></div>
    ${injected}
  </body>
</html>
`
}

// The font stylesheet as the ad code of production asks for it: a <link> a script inserts, twice.
function fontStylesheetLinks(port, host = FONTS_HOST) {
  const href = `http://${host}:${port}${FONT_STYLESHEET_PATH}?family=Google+Sans&session=secret-token`
  return `for (let i = 0; i < 2; i++) { const el = document.createElement('link'); el.rel = 'stylesheet'; el.href = '${href}'; document.head.append(el) }`
}

function entryScript({ port, thirdParty, ownFontStylesheet, fetchAfterTags }) {
  const tags = thirdParty.map((host) => `tag('http://${host}:${port}/tag.js?session=secret-token#frag')`).join('\n')
  // A call of the release to a host of its own choice, made once the tags ran (one of them may have wrapped fetch).
  const ownFetch = fetchAfterTags ? `Promise.all(tags).then(() => fetch('http://${fetchAfterTags}:${port}/api/state?session=secret-token', { mode: 'no-cors' }))` : ''
  return `import { label } from './vendor-FIXT0002.js'
const backend = 'http://${BACKEND_HOST}:${port}'
const tags = []
function tag(src) { const el = document.createElement('script'); el.src = src; tags.push(new Promise((done) => { el.onload = el.onerror = done })); document.head.append(el) }
import('./home-FIXT0004.js').then((home) => home.mount(label))
${tags}
${ownFontStylesheet ? fontStylesheetLinks(port) : ''}
${ownFetch}
`
}

// What the tag of a third-party host does when it runs, by the answer of its host.
function tagScript(answer, port) {
  if (answer === 'asks-font-stylesheet') return fontStylesheetLinks(port)
  if (answer === 'asks-consent-stylesheet') return fontStylesheetLinks(port, CMP_CSS_HOST)
  if (answer === 'wraps-fetch') return `const send = window.fetch; window.fetch = function wrapped(...args) { return send.apply(this, args) }`
  // The wrapper makes the real call in a later task: no script of the release is on its call stack.
  if (answer === 'wraps-fetch-deferred') return `const send = window.fetch; window.fetch = function wrapped(...args) { return new Promise((done, fail) => setTimeout(() => send.apply(window, args).then(done, fail), 0)) }`
  if (answer === 'asks-release-script') return `const el = document.createElement('script'); el.src = 'http://${RELEASE_HOST}:${port}${MISSING_RELEASE_SCRIPT}'; document.head.append(el)`
  return '/* third-party tag */'
}

const FILES = {
  '/assets/vendor-FIXT0002.js': { type: 'application/javascript', body: `export const label = '38-0 fixture home'\n` },
  '/assets/home-FIXT0004.js': { type: 'application/javascript', body: `export function mount(label) { document.querySelector('#root').innerHTML = '<h1>' + label + '</h1>' }\n` },
  '/assets/index-FIXT0003.css': { type: 'text/css; charset=utf-8', body: `@font-face { font-family: Fixture; src: url('/fonts/fixture-latin.woff2') format('woff2'); }\nh1 { font-family: Fixture, sans-serif; }\n` },
  '/fonts/fixture-latin.woff2': { type: 'font/woff2', body: 'not a real font: the smoke reads the answer, not the glyphs' },
}

/**
 * One scenario of the fixture:
 *   html          the HTML the host serves (the edge rewrote its canonical and injected the beacon).
 *   assets        path -> answer that replaces the file of the release ('404' | 'html').
 *   thirdParty    hosts the entry loads a tag from, and `hosts` how each one answers
 *                 ('404' | '503' | 'drop' | 'redirect-404'; a 200 script when absent). Script
 *                 answers include 'asks-font-stylesheet' (two <link> of FONTS_HOST),
 *                 'asks-consent-stylesheet' (two <link> of CMP_CSS_HOST), 'asks-release-script'
 *                 (a script of the release that is gone), 'wraps-fetch' and 'wraps-fetch-deferred'.
 *   csp           the Content-Security-Policy of the document.
 *   ownFontStylesheet  the entry of the release inserts the font stylesheet itself.
 *   fetchAfterTags     a host the entry fetches from once its tags ran.
 *   entry         the entry file the served HTML names, when it is not the one of the release.
 */
const SCENARIOS = [
  {
    name: 'healthy release behind a host rewrite',
    thirdParty: [OPTIONAL_HOST],
    fetchAfterTags: BACKEND_HOST,
    expect: { ok: true, warnings: 0, backendOk: 1 },
  },
  {
    name: 'critical chunk answers 404 (Home never mounts)',
    assets: { '/assets/home-FIXT0004.js': '404' },
    expect: { ok: false, failure: { class: 'critical', path: '/assets/home-FIXT0004.js', status: 404 }, mounted: false },
  },
  {
    name: 'critical stylesheet answers 404 (Home mounts) while an optional host fails too',
    assets: { '/assets/index-FIXT0003.css': '404' },
    thirdParty: [OPTIONAL_HOST],
    hosts: { [OPTIONAL_HOST]: '404' },
    expect: { ok: false, failure: { class: 'critical', path: '/assets/index-FIXT0003.css', status: 404 }, mounted: true, alsoFails: 'optional' },
  },
  {
    name: 'HTML under a JS URL (SPA fallback kept by a cache)',
    assets: { '/assets/vendor-FIXT0002.js': 'html' },
    expect: { ok: false, failure: { class: 'critical', path: '/assets/vendor-FIXT0002.js', status: 200, kind: 'html-under-asset-url' }, mounted: false },
  },
  {
    name: 'optional third parties fail (HTTP 404 and a dropped connection)',
    thirdParty: [OPTIONAL_HOST, OPTIONAL_ADS_HOST],
    hosts: { [OPTIONAL_HOST]: '404', [OPTIONAL_ADS_HOST]: 'drop' },
    // The beacon the edge injects and the tag of the entry, both on the first host, and the second host.
    expect: { ok: true, warnings: 3 },
  },
  {
    name: 'a script of an unknown origin fails',
    thirdParty: [OPTIONAL_HOST, UNKNOWN_HOST],
    // Through a redirect, so the report has to follow one requestId across two URLs.
    hosts: { [UNKNOWN_HOST]: 'redirect-404' },
    expect: { ok: false, failure: { class: 'unknown', host: UNKNOWN_HOST, path: '/moved/tag.js', status: 404, redirects: 1 }, mounted: true },
  },
  {
    // Production, 30/11/2026: show_ads_impl.js inserted a stylesheet of fonts.googleapis.com, the CSP
    // blocked it, and the smoke failed a healthy release.
    name: 'an ad script asks for a font stylesheet the CSP blocks, healthy release',
    thirdParty: [OPTIONAL_ADS_HOST],
    hosts: { [OPTIONAL_ADS_HOST]: 'asks-font-stylesheet' },
    csp: STYLE_CSP,
    expect: { ok: true, warnings: 1, warning: { class: 'optional', host: FONTS_HOST, path: FONT_STYLESHEET_PATH, blocked: 'csp', optionalInitiator: OPTIONAL_ADS_HOST, count: 2 } },
  },
  {
    name: 'the same blocked font stylesheet while a critical stylesheet answers 404',
    assets: { '/assets/index-FIXT0003.css': '404' },
    thirdParty: [OPTIONAL_ADS_HOST],
    hosts: { [OPTIONAL_ADS_HOST]: 'asks-font-stylesheet' },
    csp: STYLE_CSP,
    expect: { ok: false, warnings: 0, failure: { class: 'critical', path: '/assets/index-FIXT0003.css', status: 404 }, mounted: true, alsoFails: 'optional' },
  },
  {
    name: 'the same blocked font stylesheet asked for by the code of the release',
    ownFontStylesheet: true,
    csp: STYLE_CSP,
    expect: { ok: false, warnings: 0, failure: { class: 'unknown', host: FONTS_HOST, path: FONT_STYLESHEET_PATH, blocked: 'csp' }, mounted: true },
  },
  {
    name: 'a consent font allowed by the CSP fails at the network, healthy release',
    thirdParty: [OPTIONAL_ADS_HOST],
    hosts: { [OPTIONAL_ADS_HOST]: 'asks-consent-stylesheet', [CMP_FONT_HOST]: 'drop' },
    csp: CMP_CSP,
    fetchAfterTags: BACKEND_HOST,
    expect: { ok: true, warnings: 1, backendOk: 1, mounted: true, warning: { class: 'optional', host: CMP_FONT_HOST, path: CMP_FONT_PATH, errorText: 'net::ERR_EMPTY_RESPONSE', initiatorHost: CMP_CSS_HOST, noJsStack: true } },
  },
  {
    // The ad script is the innermost frame of the call, and the call is still the release's own.
    name: 'a call of the release fails through a fetch an ad script wrapped',
    thirdParty: [OPTIONAL_ADS_HOST],
    hosts: { [OPTIONAL_ADS_HOST]: 'wraps-fetch', [UNKNOWN_HOST]: '404' },
    fetchAfterTags: UNKNOWN_HOST,
    expect: { ok: false, warnings: 0, failure: { class: 'unknown', host: UNKNOWN_HOST, path: '/api/state', status: 404, initiatorHost: OPTIONAL_ADS_HOST }, mounted: true },
  },
  {
    // Re-review of #342: the wrapper defers the real call, so the ad script is the only script on
    // the call stack Chrome reports, and the call is still the release's own, to its backend.
    name: 'the backend answers 503 to a call of the release an ad script wrapped and deferred',
    thirdParty: [OPTIONAL_ADS_HOST],
    hosts: { [OPTIONAL_ADS_HOST]: 'wraps-fetch-deferred', [BACKEND_HOST]: '503' },
    fetchAfterTags: BACKEND_HOST,
    expect: { ok: false, warnings: 0, failure: { class: 'backend', host: BACKEND_HOST, path: '/api/state', status: 503, initiatorHost: OPTIONAL_ADS_HOST, stackOnly: OPTIONAL_ADS_HOST }, mounted: true },
  },
  {
    name: 'the backend drops the connection of that same deferred call',
    thirdParty: [OPTIONAL_ADS_HOST],
    hosts: { [OPTIONAL_ADS_HOST]: 'wraps-fetch-deferred', [BACKEND_HOST]: 'drop' },
    fetchAfterTags: BACKEND_HOST,
    // No count of warnings: Chrome also reports the rejected promise of the wrapper, as an exception of the ad script.
    expect: { ok: false, failure: { class: 'backend', host: BACKEND_HOST, path: '/api/state', initiatorHost: OPTIONAL_ADS_HOST, stackOnly: OPTIONAL_ADS_HOST }, mounted: true },
  },
  {
    name: 'an ad script asks for a script of the release that answers 404',
    thirdParty: [OPTIONAL_ADS_HOST],
    hosts: { [OPTIONAL_ADS_HOST]: 'asks-release-script' },
    expect: { ok: false, warnings: 0, failure: { class: 'critical', path: MISSING_RELEASE_SCRIPT, status: 404 }, mounted: true },
  },
  {
    name: 'the host serves another release',
    entry: 'index-OLD00009.js',
    expect: { ok: false, failure: { class: 'critical', kind: 'release-identity' }, mounted: true },
  },
]

function serveFixture(state) {
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0]
    const { pathname } = new URL(req.url ?? '/', 'http://fixture')
    const scenario = state.scenario
    const send = (status, type, body, extra = {}) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store, max-age=0', ...extra })
      res.end(body)
    }
    if (host !== RELEASE_HOST) {
      const answer = scenario.hosts?.[host] ?? 'ok'
      if (answer === 'drop') return void req.socket.destroy()
      if (answer === '404' || pathname.startsWith('/moved/')) return send(404, 'text/plain; charset=utf-8', 'not found')
      if (answer === '503') return send(503, 'application/json', '{"message":"upstream unavailable"}')
      if (answer === 'redirect-404') return send(302, 'text/plain; charset=utf-8', '', { location: `/moved${pathname}?from=redirect` })
      if (host === CMP_CSS_HOST && pathname === FONT_STYLESHEET_PATH) {
        return send(200, 'text/css; charset=utf-8', `@font-face { font-family: Consent; src: url('http://${CMP_FONT_HOST}:${state.port}${CMP_FONT_PATH}'); } h1 { font-family: Consent, sans-serif; }`)
      }
      return send(200, 'text/javascript;charset=UTF-8', tagScript(answer, state.port), { 'cache-control': 'public, max-age=86400' })
    }
    // The document as an edge host serves it: canonical rewritten for the host, beacon injected.
    const servedHtml = releaseHtml({
      entry: scenario.entry,
      canonical: `http://${RELEASE_HOST}/`,
      injected: `<script defer src="http://${OPTIONAL_HOST}:${state.port}/beacon.min.js"></script>`,
    })
    if (pathname === '/') return send(200, 'text/html; charset=utf-8', servedHtml, scenario.csp ? { 'content-security-policy': scenario.csp } : {})
    if (pathname === '/favicon.ico') return send(200, 'image/x-icon', '')
    const broken = scenario.assets?.[pathname]
    // functions/_asset-guard.ts answers a missing asset with this.
    if (broken === '404') return send(404, 'text/plain; charset=utf-8', 'Asset not found')
    // What the guard exists to prevent: the SPA shell, 200 and cacheable, under the asset URL.
    if (broken === 'html') return send(200, 'text/html; charset=utf-8', servedHtml, { 'cache-control': IMMUTABLE, age: '396', 'cf-cache-status': 'HIT' })
    if (/^\/assets\/index-[A-Z0-9]+\.js$/.test(pathname)) {
      return send(200, 'application/javascript', entryScript({ port: state.port, thirdParty: scenario.thirdParty ?? [], ownFontStylesheet: scenario.ownFontStylesheet === true, fetchAfterTags: scenario.fetchAfterTags }), { 'cache-control': IMMUTABLE })
    }
    const file = FILES[pathname]
    if (file) return send(200, file.type, file.body, { 'cache-control': IMMUTABLE })
    return send(404, 'text/plain; charset=utf-8', 'Asset not found')
  })
  return new Promise((resolveServer, reject) => {
    server.listen(0, '127.0.0.1', () => resolveServer(server))
    server.on('error', reject)
  })
}

function matches(finding, wanted) {
  if (finding.class !== wanted.class) return false
  if (wanted.kind && finding.kind !== wanted.kind) return false
  const url = finding.request?.url ? new URL(finding.request.url) : null
  if (wanted.path && url?.pathname !== wanted.path) return false
  if (wanted.host && url?.hostname !== wanted.host) return false
  if (wanted.status && finding.request?.status !== wanted.status) return false
  if (wanted.redirects && finding.request?.redirects?.length !== wanted.redirects) return false
  if (wanted.blocked && finding.request?.failed?.blockedReason !== wanted.blocked) return false
  if (wanted.errorText && finding.request?.failed?.errorText !== wanted.errorText) return false
  if (wanted.noJsStack && (finding.request?.initiator?.type === 'script' || finding.request?.initiator?.stack?.length)) return false
  if (wanted.optionalInitiator && finding.request?.optionalInitiator !== wanted.optionalInitiator) return false
  // A request the code of the release made must never carry the excuse of an optional script.
  if (wanted.class === 'unknown' && finding.request?.optionalInitiator) return false
  // The fixture is only a proof when the script that issued the request is the one it names.
  if (wanted.initiatorHost && (!finding.request?.initiator?.url || new URL(finding.request.initiator.url).hostname !== wanted.initiatorHost)) return false
  // And, for the deferred call, when that script is alone on the call stack Chrome reported.
  if (wanted.stackOnly) {
    const stack = finding.request?.initiator?.stack ?? []
    if (stack.length !== 1 || new URL(stack[0]).hostname !== wanted.stackOnly) return false
  }
  if (wanted.count && (finding.count ?? 1) !== wanted.count) return false
  return true
}

// What a scenario got wrong, as text; empty when the verdict is the expected one.
function mismatches(result, expect, port) {
  const wrong = []
  // Read from the scripts Chrome was served, in every scenario: the entry holds it as a base URL.
  const backend = `http://${BACKEND_HOST}:${port}`
  const read = result.backend ?? []
  if (read.join(' ') !== backend) wrong.push(`backend read as [${read.join(', ')}], expected ${backend}`)
  if (expect.backendOk !== undefined && result.counts.backend?.ok !== expect.backendOk) wrong.push(`${result.counts.backend?.ok ?? 0} backend request(s) ok, expected ${expect.backendOk}`)
  if (result.ok !== expect.ok) wrong.push(`verdict ${result.ok ? 'ok' : 'failed'}, expected ${expect.ok ? 'ok' : 'failed'}`)
  if (expect.warnings !== undefined && result.warnings.length !== expect.warnings) wrong.push(`${result.warnings.length} warning(s), expected ${expect.warnings}`)
  if (expect.mounted !== undefined && result.mounted.ok !== expect.mounted) wrong.push(`mounted ${result.mounted.ok}, expected ${expect.mounted}`)
  if (expect.failure && !result.failures.some((finding) => matches(finding, expect.failure))) wrong.push(`no failure like ${JSON.stringify(expect.failure)}`)
  if (expect.warning && !result.warnings.some((finding) => matches(finding, expect.warning))) wrong.push(`no warning like ${JSON.stringify(expect.warning)}`)
  if (expect.alsoFails && !result.failures.some((finding) => finding.class === expect.alsoFails)) wrong.push(`the ${expect.alsoFails} failure was excused`)
  if (expect.ok && result.warnings.some((finding) => finding.class !== 'optional')) wrong.push('a warning that is not of an optional host')
  // A report is pasted into PRs: no query string, fragment or credential may survive in it.
  if (/secret-token|[?#]frag|session=|from=redirect/.test(JSON.stringify(result))) wrong.push('the report leaks a query string or a fragment')
  return wrong
}

async function main() {
  const state = { scenario: SCENARIOS[0], port: 0 }
  const server = await serveFixture(state)
  const address = server.address()
  state.port = typeof address === 'object' && address ? address.port : 0
  const loopback = (url) => {
    const target = new URL(url)
    return fetch(`http://127.0.0.1:${state.port}${target.pathname}`, { headers: { host: target.host } })
  }
  const verbose = process.argv.includes('--verbose')
  let failed = 0
  try {
    for (const scenario of SCENARIOS) {
      state.scenario = scenario
      const result = await runBrowserSmoke({
        targetUrl: `http://${RELEASE_HOST}:${state.port}/`,
        expectedHtml: releaseHtml(),
        // Every hostname is the loopback: the fixture owns each origin and the run is offline.
        chromeArgs: ['--host-resolver-rules=MAP * 127.0.0.1'],
        directFetch: loopback,
      })
      const wrong = mismatches(result, scenario.expect, state.port)
      if (wrong.length) failed += 1
      console.log(`${wrong.length ? 'FAIL' : 'ok  '} ${scenario.name}`)
      console.log(`       verdict: ${result.ok ? 'ok' : 'failed'}, mounted: ${result.mounted.ok}, network: ${formatCounts(result.counts)}`)
      for (const finding of result.failures) console.log(`       failure: ${formatFinding(finding).replaceAll('\n', '\n       ')}`)
      for (const finding of result.warnings) console.log(`       warning: ${formatFinding(finding).replaceAll('\n', '\n       ')}`)
      for (const line of wrong) console.log(`       WRONG: ${line}`)
      if (verbose) console.log(JSON.stringify(result, null, 2))
    }
  } finally {
    server.close()
  }
  if (failed) throw new Error(`${failed} of ${SCENARIOS.length} smoke fixtures did not get the expected verdict.`)
  console.log(`smoke fixtures ok: ${SCENARIOS.length} scenarios`)
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
