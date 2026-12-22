import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import { resolve } from 'path'

import {
  CONTENT_SECURITY_POLICY,
  isDocumentPath,
  withDocumentNoStore,
  withSecurityHeaders,
} from '../functions/_middleware'
import { CACHE_CONTROL_BY_PREFIX, guardStaticAsset } from '../functions/_asset-guard'

const rootDir = resolve(__dirname, '..')

// Minimal stand-in for the Pages Functions context: the guard only touches request + next().
function guard(url: string, next: () => Response | Promise<Response>): Promise<Response> {
  const ctx = { request: new Request(url), next: async () => next() }
  return guardStaticAsset(ctx as never) as Promise<Response>
}

// Splits public/_headers into its rules, in file order.
function headerRules(source: string): Array<{ path: string; lines: string[] }> {
  const rules: Array<{ path: string; lines: string[] }> = []
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    if (/^\s/.test(line)) rules.at(-1)?.lines.push(line.trim())
    else rules.push({ path: line.trim(), lines: [] })
  }
  return rules
}

// The tokens of one CSP directive, directive name first; empty when the policy does not have it.
function directiveTokens(policy: string, directive: string): string[] {
  return policy.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${directive} `))?.split(/\s+/) ?? []
}

// The future multiplayer Worker API: HTTPS for reads, WebSocket for rooms, production and staging.
const MP_API_SOURCES = [
  'https://mp.38zero.com.br',
  'wss://mp.38zero.com.br',
  'https://mp-staging.38zero.com.br',
  'wss://mp-staging.38zero.com.br',
]

describe('Cloudflare Pages asset and security policy', () => {
  it('keeps the static redirect/header rules that back the asset guard', () => {
    const redirects = readFileSync(resolve(rootDir, 'public/_redirects'), 'utf8')
    const headers = readFileSync(resolve(rootDir, 'public/_headers'), 'utf8')
    const assetRule = redirects.indexOf('/assets/*  /asset-not-found.txt  404')
    const fallbackRule = redirects.indexOf('/*  /index.html  200')

    expect(assetRule).toBeGreaterThanOrEqual(0)
    expect(fallbackRule).toBeGreaterThan(assetRule)
    expect(existsSync(resolve(rootDir, 'public/asset-not-found.txt'))).toBe(true)
    expect(headers).toContain('/asset-not-found.txt')
    expect(headers).toContain('Cache-Control: no-store, max-age=0')
    // The long-lived cache rules are exactly why a missing asset must never fall back to HTML 200:
    // the edge would cache the shell under the asset URL (incidents 2026-06-29 and 2026-07-09).
    expect(headers).toContain(`/assets/*\n  Cache-Control: ${CACHE_CONTROL_BY_PREFIX['/assets/']}`)
    expect(headers).toContain(`/fonts/*\n  Cache-Control: ${CACHE_CONTROL_BY_PREFIX['/fonts/']}`)
  })

  it('routes multiplayer documents, short links and long-cached asset paths through Pages Functions', () => {
    const routes = JSON.parse(readFileSync(resolve(rootDir, 'public/_routes.json'), 'utf8')) as {
      include: string[]
      exclude: string[]
    }

    expect(routes.include).toEqual(['/', '/index.html', '/multi', '/multi/*', '/assets/*', '/fonts/*', '/d/*', '/s/*', '/api/billing-region', '/api/sentry-tunnel', '/ingest/*'])
    expect(routes.exclude).toEqual([])
    expect(existsSync(resolve(rootDir, 'functions/assets/[[path]].ts'))).toBe(true)
    expect(existsSync(resolve(rootDir, 'functions/fonts/[[path]].ts'))).toBe(true)
    expect(existsSync(resolve(rootDir, 'functions/ingest/[[path]].ts'))).toBe(true)
    expect(existsSync(resolve(rootDir, 'functions/api/sentry-tunnel.ts'))).toBe(true)

    expect(isDocumentPath('/')).toBe(true)
    expect(isDocumentPath('/index.html')).toBe(true)
    expect(isDocumentPath('/multi')).toBe(true)
    expect(isDocumentPath('/multi/ABC123')).toBe(true)
    expect(isDocumentPath('/assets/index-cafebabe.js')).toBe(false)
    expect(isDocumentPath('/fonts/Grota.woff2')).toBe(false)
  })

  it('turns the SPA HTML fallback for a missing asset into an uncacheable 404', async () => {
    // Deploy-window scenario: the hashed file is gone and Pages answers with index.html + 200.
    const res = await guard('https://38zero.com.br/assets/index-deadbeef.js', () =>
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      }),
    )

    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store, max-age=0')
    expect(res.headers.get('content-type')).toContain('text/plain')
    expect(await res.text()).not.toContain('<')
  })

  it('turns an explicit asset-layer 404 into an uncacheable 404 (assets and fonts)', async () => {
    for (const url of ['https://38zero.com.br/assets/gone.js', 'https://38zero.com.br/fonts/gone.woff2']) {
      const res = await guard(url, () => new Response('nope', { status: 404 }))
      expect(res.status).toBe(404)
      expect(res.headers.get('cache-control')).toBe('no-store, max-age=0')
    }
  })

  it('passes existing assets through with their normal headers', async () => {
    const res = await guard('https://38zero.com.br/assets/index-cafebabe.js', () =>
      new Response('console.log(1)', {
        status: 200,
        headers: {
          'content-type': 'application/javascript',
          'cache-control': CACHE_CONTROL_BY_PREFIX['/assets/'],
          etag: '"abc"',
        },
      }),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(CACHE_CONTROL_BY_PREFIX['/assets/'])
    expect(res.headers.get('etag')).toBe('"abc"')
    expect(await res.text()).toBe('console.log(1)')
  })

  it('re-asserts the expected Cache-Control when the asset layer omits it', async () => {
    const asset = await guard('https://38zero.com.br/assets/index-cafebabe.js', () =>
      new Response('console.log(1)', { status: 200, headers: { 'content-type': 'application/javascript' } }),
    )
    const font = await guard('https://38zero.com.br/fonts/Grota.woff2', () =>
      new Response('binary', { status: 200, headers: { 'content-type': 'font/woff2' } }),
    )

    expect(asset.headers.get('cache-control')).toBe(CACHE_CONTROL_BY_PREFIX['/assets/'])
    expect(font.headers.get('cache-control')).toBe(CACHE_CONTROL_BY_PREFIX['/fonts/'])
  })

  it('adds equivalent security headers to static and rewritten root responses', () => {
    const headersFile = readFileSync(resolve(rootDir, 'public/_headers'), 'utf8')
    const secured = withSecurityHeaders(new Response('<!doctype html>'), '38zero.com.br')

    expect(headersFile).toContain('Content-Security-Policy:')
    expect(headersFile).toContain(CONTENT_SECURITY_POLICY)
    // The AdSense rollout graduated from report-only to enforced (owner decision, 04/08), so the
    // report-only header is gone. Its absence is asserted so a stale duplicate cannot creep back.
    expect(headersFile).not.toContain('Content-Security-Policy-Report-Only:')
    expect(CONTENT_SECURITY_POLICY).toContain('https://static.cloudflareinsights.com')
    expect(headersFile).toContain('X-Frame-Options: SAMEORIGIN')
    expect(headersFile).toContain('Strict-Transport-Security: max-age=31536000; includeSubDomains')
    expect(secured.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY)
    expect(secured.headers.has('content-security-policy-report-only')).toBe(false)
    expect(secured.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    expect(secured.headers.get('strict-transport-security')).toContain('max-age=31536000')

    const preview = withSecurityHeaders(new Response('ok'), 'preview.pages.dev')
    expect(preview.headers.has('strict-transport-security')).toBe(false)
  })

  it('lets the native app frame only the Turnstile bridge page', () => {
    const rules = headerRules(readFileSync(resolve(rootDir, 'public/_headers'), 'utf8'))
    const order = rules.map((rule) => rule.path)
    const siteRule = rules.find((rule) => rule.path === '/*')

    expect(siteRule?.lines).toContain('X-Frame-Options: SAMEORIGIN')
    expect(siteRule?.lines).toContain(`Content-Security-Policy: ${CONTENT_SECURITY_POLICY}`)
    for (const path of ['/captcha-bridge', '/captcha-bridge.html']) {
      expect(rules.find((rule) => rule.path === path)?.lines, path).toEqual(['! X-Frame-Options', '! Content-Security-Policy'])
      // Cloudflare applies the rules in file order. A "! Header" line removes only a header that an
      // earlier rule set, so the bridge rules must come after the site rule.
      expect(order.indexOf(path), path).toBeGreaterThan(order.indexOf('/*'))
    }

    // A Pages Function would put the site headers back (functions/_middleware.ts).
    const routes = JSON.parse(readFileSync(resolve(rootDir, 'public/_routes.json'), 'utf8')) as { include: string[] }
    const routeMatches = (route: string, path: string) =>
      new RegExp(`^${route.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(path)
    expect(routes.include.filter((route) => routeMatches(route, '/captcha-bridge'))).toEqual([])
    expect(routes.include.filter((route) => routeMatches(route, '/multi/ABC123'))).toEqual(['/multi/*'])
  })

  it('lets the site reach the multiplayer API from both places that declare the CSP', () => {
    const rules = headerRules(readFileSync(resolve(rootDir, 'public/_headers'), 'utf8'))
    const cspHeader = 'Content-Security-Policy: '
    // Every rule that sets a CSP (a Report-Only one too). The "! Content-Security-Policy" lines remove it.
    const declared = rules.flatMap((rule) => rule.lines
      .filter((line) => /^Content-Security-Policy(-Report-Only)?:/.test(line))
      .map((line) => ({ path: rule.path, line })))
    expect(declared.map((entry) => entry.path)).toEqual(['/*'])
    expect(declared[0].line.startsWith(cspHeader)).toBe(true)

    // Static files get the header from public/_headers and the Pages Functions routes get it from
    // the middleware. A host in only one of them works on some pages and is blocked on the others.
    const staticSources = directiveTokens(declared[0].line.slice(cspHeader.length), 'connect-src').slice(1)
    const functionSources = directiveTokens(CONTENT_SECURITY_POLICY, 'connect-src').slice(1)
    expect(functionSources.length).toBeGreaterThan(MP_API_SOURCES.length)
    expect(staticSources).toEqual(functionSources)

    const afterSupabase = functionSources.indexOf('wss://*.supabase.co') + 1
    expect(afterSupabase).toBeGreaterThan(0)
    expect(functionSources.slice(afterSupabase, afterSupabase + MP_API_SOURCES.length)).toEqual(MP_API_SOURCES)
    expect(staticSources.slice(afterSupabase, afterSupabase + MP_API_SOURCES.length)).toEqual(MP_API_SOURCES)

    // Exact hosts only, and only in connect-src: no wildcard over the domain, no other directive.
    for (const policy of [CONTENT_SECURITY_POLICY, declared[0].line]) {
      expect(policy).not.toContain('*.38zero.com.br')
      expect(policy.split('38zero.com.br').length - 1).toBe(MP_API_SOURCES.length)
    }

    // The Turnstile bridge page has its own narrower CSP and never talks to the multiplayer API.
    const bridge = readFileSync(resolve(rootDir, 'public/captcha-bridge.html'), 'utf8')
    const bridgePolicy = bridge.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1] ?? ''
    const bridgeSources = directiveTokens(bridgePolicy, 'connect-src').slice(1)
    expect(bridgeSources).toContain('https://challenges.cloudflare.com')
    for (const source of MP_API_SOURCES) expect(bridgeSources, source).not.toContain(source)
    expect(bridgePolicy).not.toContain('38zero.com.br')
  })

  it('forces document reloads past browser and edge caches without weakening asset caching', () => {
    const document = withDocumentNoStore(new Response('<!doctype html>', {
      headers: { 'cache-control': 'public, max-age=3600', 'content-type': 'text/html' },
    }))
    expect(document.headers.get('cache-control')).toBe('no-store, max-age=0')
    expect(CACHE_CONTROL_BY_PREFIX['/assets/']).toContain('immutable')
  })

  it('enforces every AdSense, Funding Choices and Google Ads conversion host in the CSP', () => {
    const headersFile = readFileSync(resolve(rootDir, 'public/_headers'), 'utf8')
    const requiredHosts: Record<string, string[]> = {
      'script-src': [
        'https://pagead2.googlesyndication.com',
        'https://fundingchoicesmessages.google.com',
        // show_ads_impl loads ep2/sodar/sodar2.js, which loads ep1/bg/<hash>.js.
        'https://ep1.adtrafficquality.google',
        'https://ep2.adtrafficquality.google',
      ],
      'connect-src': [
        'https://pagead2.googlesyndication.com',
        'https://ep1.adtrafficquality.google',
        'https://ep2.adtrafficquality.google',
        'https://csi.gstatic.com',
        // The consent message posts its event log to /el/ of its own host.
        'https://fundingchoicesmessages.google.com',
        // Google Ads conversion (gtag AW-...): POST /ccm/s/collect goes to ad.doubleclick.net, and
        // /pagead/viewthroughconversion is redirected to www.google.com and then to the Google domain
        // of the visitor's country. CSP checks every hop of a redirect.
        'https://googleads.g.doubleclick.net',
        'https://ad.doubleclick.net',
        'https://www.googleadservices.com',
        'https://www.google.com',
        'https://www.google.com.br',
      ],
      // The consent message of Funding Choices and the chips of show_ads_impl put a stylesheet of
      // fonts.googleapis.com in the document, and that stylesheet reads its fonts from fonts.gstatic.com.
      'style-src': ['https://fonts.googleapis.com'],
      'font-src': ['https://fonts.gstatic.com'],
      'frame-src': [
        'https://googleads.g.doubleclick.net',
        'https://tpc.googlesyndication.com',
        'https://www.google.com',
        'https://fundingchoicesmessages.google.com',
        // sodar2.js frames ep2/sodar/sodar2/<n>/runner.html and sends its beacon only after it loads.
        'https://ep2.adtrafficquality.google',
      ],
    }

    // ep1/ep2.adtrafficquality.google are Google's own invalid-traffic beacons. Dropping one silently
    // degrades IVT signalling on the account, so every host is pinned here rather than trusted.
    // Both places that declare the CSP are read: the middleware (Pages Functions routes) and
    // public/_headers (static files, the Home included).
    const cspHeader = 'Content-Security-Policy: '
    const staticPolicy = headerRules(headersFile).find((rule) => rule.path === '/*')?.lines
      .find((line) => line.startsWith(cspHeader))?.slice(cspHeader.length) ?? ''
    for (const [place, policy] of [['functions/_middleware.ts', CONTENT_SECURITY_POLICY], ['public/_headers', staticPolicy]]) {
      for (const [directive, hosts] of Object.entries(requiredHosts)) {
        const enforcedTokens = directiveTokens(policy, directive)
        for (const host of hosts) expect(enforcedTokens, `${place} ${directive}`).toContain(host)
      }
      // Hosts are added one by one: no bare scheme, no "*", no wildcard over a Google domain.
      for (const directive of ['script-src', 'style-src', 'font-src', 'connect-src', 'frame-src']) {
        const sources = directiveTokens(policy, directive).slice(1)
        expect(sources.length, `${place} ${directive}`).toBeGreaterThan(0)
        for (const source of sources) {
          expect(source, `${place} ${directive}`).not.toMatch(/^(\*|[a-z]+:(\/\/\*)?)$/)
          expect(source, `${place} ${directive}`).not.toMatch(/\*\.(google|doubleclick|gstatic|googleapis|googlesyndication)/)
        }
      }
    }
    expect(staticPolicy).toBe(CONTENT_SECURITY_POLICY)
  })
})
