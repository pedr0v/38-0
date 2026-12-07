// The Pages smoke: `npm run smoke:dist` serves ./dist as Pages would and `npm run smoke:prod` opens
// the production URL. Both load the Home in a headless Chrome and judge every request it makes.
//
//   node scripts/smoke-dist.mjs [url] [--expect-release <dist dir | index.html>] [--report <file>]
//
// --expect-release compares the release graph of the HTML the URL serves (entry, modulepreloads,
// stylesheets, preloads) with the one of that index.html: it tells "this host serves the build I
// just made" from "this host still serves another release", and ignores the <head> the edge
// rewrites per host. Without a URL the expected release is ./dist itself.
// The backend of the release is read from the scripts the URL serves (the base URL the build wrote
// into them); on ./dist, when this checkout has a VITE_SUPABASE_URL, the scripts must hold it.
// --report writes every request as JSON (URLs cut to origin and path). A run that fails or warns
// writes it to the temp dir when the flag is absent, so the evidence of a failure is never lost.
import { createServer } from 'node:http'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'

import { verifyCareerDist } from './career-dist.mjs'
import { runBrowserSmoke } from './smoke-dist-browser.mjs'
import { formatCounts, formatFinding } from './smoke-dist-network.mjs'

const root = resolve('dist')
const args = process.argv.slice(2)
const externalUrl = args[0]?.startsWith('http') ? args[0] : null
const IMMUTABLE_ASSET_CACHE = 'public, max-age=31536000, immutable'
// An unknown short link (valid id format, no row) must get the app shell, never a cached copy.
const UNKNOWN_SHORT_LINK_PATH = '/d/zzzzzzz'
const SHORT_LINK_ROUTES = ['/d/*', '/s/*']

function flag(name) {
  const index = args.indexOf(name)
  if (index < 0) return null
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a path.`)
  return value
}

// The index.html of the release the URL should serve: a file, or the dist directory that has it.
async function expectedReleaseHtml() {
  const given = flag('--expect-release')
  if (!given) return externalUrl ? null : readFile(join(root, 'index.html'), 'utf8')
  const path = resolve(given)
  if (!existsSync(path)) throw new Error(`--expect-release: ${given} does not exist.`)
  return readFile(statSync(path).isDirectory() ? join(path, 'index.html') : path, 'utf8')
}

// The backend this checkout builds for, as `npm run build` reads it (process environment and .env
// files). Only for ./dist: a URL may serve a build of another checkout. Absent when nothing sets it.
async function builtBackendUrl() {
  if (externalUrl) return null
  const { loadEnv } = await import('vite')
  return loadEnv('production', process.cwd(), '').VITE_SUPABASE_URL?.trim() || null
}

const mime = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'application/javascript'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'],
])

function routeHeader(source, route, name) {
  return routeHeaders(source, route)[name.toLowerCase()] ?? null
}

function routeHeaders(source, route) {
  const lines = source.split(/\r?\n/)
  const routeIndex = lines.findIndex((line) => line.trim() === route)
  const headers = {}
  if (routeIndex < 0) return headers
  for (let i = routeIndex + 1; i < lines.length && /^\s/.test(lines[i]); i++) {
    const separator = lines[i].indexOf(':')
    if (separator > 0) {
      headers[lines[i].slice(0, separator).trim().toLowerCase()] = lines[i].slice(separator + 1).trim()
    }
  }
  return headers
}

async function configuredHeaders() {
  const headers = await readFile(join(root, '_headers'), 'utf8')
  const assetCacheControl = routeHeader(headers, '/assets/*', 'cache-control')
  if (assetCacheControl !== IMMUTABLE_ASSET_CACHE) {
    throw new Error(`dist/_headers must cache fingerprinted assets as "${IMMUTABLE_ASSET_CACHE}" (found ${assetCacheControl ?? 'no rule'}).`)
  }
  const globalHeaders = routeHeaders(headers, '/*')
  if (!globalHeaders['content-security-policy'] || !globalHeaders['x-frame-options']) {
    throw new Error('dist/_headers must include the global CSP and frame-protection headers.')
  }
  // Long-cached paths must be routed through the Pages Function guard (functions/_asset-guard.ts):
  // without it, a deploy-window miss serves index.html with 200 and the edge caches HTML under the
  // asset URL for a year (incidents 2026-06-29 and 2026-07-09).
  const routes = JSON.parse(await readFile(join(root, '_routes.json'), 'utf8'))
  for (const guarded of ['/assets/*', '/fonts/*']) {
    if (!routes.include?.includes(guarded)) {
      throw new Error(`dist/_routes.json must include "${guarded}" so the asset guard function runs on it.`)
    }
  }
  // Short links need their Pages Function for the link preview (functions/_share-document.ts).
  for (const route of SHORT_LINK_ROUTES) {
    if (!routes.include?.includes(route)) {
      throw new Error(`dist/_routes.json must include "${route}" so the short-link function runs on it.`)
    }
  }
  return { assetCacheControl, globalHeaders }
}

async function readStatic(pathname, configured) {
  // Mirror functions/_share-document.ts without Supabase bindings: a short link fails open to the
  // app shell with no-store.
  if (/^\/[ds]\/[^/]+\/?$/i.test(pathname)) {
    const shell = await readStatic('/', configured)
    return { ...shell, headers: { ...shell.headers, 'cache-control': 'no-store, max-age=0' } }
  }
  const requested = pathname === '/' ? '/index.html' : pathname
  const filePath = resolve(join(root, decodeURIComponent(requested)))
  if (filePath !== root && !filePath.startsWith(root + sep)) {
    return { status: 403, body: 'Forbidden', headers: { 'content-type': 'text/plain; charset=utf-8' } }
  }

  try {
    const file = await stat(filePath)
    if (!file.isFile()) throw new Error('not a file')
    const body = await readFile(filePath)
    const type = mime.get(extname(filePath)) || 'application/octet-stream'
    const headers = { ...configured.globalHeaders, 'content-type': type }
    if (requested.startsWith('/assets/')) headers['cache-control'] = configured.assetCacheControl
    return { status: 200, body, headers }
  } catch {
    // Mirror functions/_asset-guard.ts: guarded paths 404 with no-store instead of the SPA shell.
    if (requested.startsWith('/assets/') || requested.startsWith('/fonts/')) {
      return {
        status: 404,
        body: 'Asset not found',
        headers: { ...configured.globalHeaders, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store, max-age=0' },
      }
    }
    return readStatic('/', configured)
  }
}

function serveDist(configured) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const result = await readStatic(url.pathname, configured)
    res.writeHead(result.status, result.headers)
    res.end(result.body)
  })
  return new Promise((resolveServer, reject) => {
    server.listen(0, '127.0.0.1', () => resolveServer(server))
    server.on('error', reject)
  })
}

// An unknown short link returns the app shell with no-store: the edge fails open and never lets a
// cache keep an HTML answer for it (incidents 2026-06-29 and 2026-07-09).
async function checkUnknownShortLink(baseUrl) {
  const url = new URL(UNKNOWN_SHORT_LINK_PATH, baseUrl)
  const res = await fetch(url, { headers: { accept: 'text/html' } })
  const body = await res.text()
  const cacheControl = res.headers.get('cache-control') || ''
  if (res.status !== 200 || !/text\/html/i.test(res.headers.get('content-type') || '')) {
    throw new Error(`${UNKNOWN_SHORT_LINK_PATH} must return the HTML app shell (got ${res.status} ${res.headers.get('content-type')}).`)
  }
  if (!body.includes('id="root"')) throw new Error(`${UNKNOWN_SHORT_LINK_PATH} must return the app shell with #root.`)
  if (!/no-store/i.test(cacheControl) || /immutable/i.test(cacheControl)) {
    throw new Error(`${UNKNOWN_SHORT_LINK_PATH} must be served with no-store (got "${cacheControl}").`)
  }
  console.log(`short link smoke ok: ${UNKNOWN_SHORT_LINK_PATH} -> app shell, ${cacheControl}`)
}

// Every URL of the sitemap needs its own file in dist. A path without one falls through to the SPA
// fallback and answers 200 with the app shell: a soft 404 that search engines index. This also
// proves the build wrote the guide pages of scripts/site-content.mjs.
async function checkSitemapPages() {
  const sitemap = await readFile(join(root, 'sitemap.xml'), 'utf8')
  const paths = new Set(Array.from(sitemap.matchAll(/<loc>https:\/\/[^/<]+([^<]*)<\/loc>/g), (match) => match[1] || '/'))
  const missing = [...paths].filter((path) => !existsSync(join(root, path === '/' ? 'index.html' : `${path}.html`)))
  if (!paths.size) throw new Error('dist/sitemap.xml lists no URL.')
  if (missing.length) throw new Error(`dist has no page for these sitemap URLs: ${missing.join(', ')}`)
  console.log(`sitemap smoke ok: ${paths.size} paths, each with its own page in dist`)
}

function writeReport(result, path) {
  writeFileSync(path, `${JSON.stringify(result, null, 2)}\n`)
  return path
}

async function smoke() {
  if (!externalUrl && !existsSync(join(root, 'index.html'))) {
    throw new Error('dist/index.html not found. Run npm run build first.')
  }

  const reportPath = flag('--report')
  const expectedHtml = await expectedReleaseHtml()
  const expectedBackend = await builtBackendUrl()
  const headers = externalUrl ? null : await configuredHeaders()
  if (!externalUrl) {
    verifyCareerDist(root)
    await checkSitemapPages()
  }
  const server = externalUrl ? null : await serveDist(headers)
  const address = server?.address()
  const appPort = typeof address === 'object' && address ? address.port : 0
  const targetUrl = externalUrl || `http://127.0.0.1:${appPort}/`
  let result
  try {
    await checkUnknownShortLink(targetUrl)
    result = await runBrowserSmoke({ targetUrl, expectedHtml, expectedBackend })
  } finally {
    server?.close()
  }

  const label = externalUrl ? 'url' : 'dist'
  const release = result.release ? `entry ${result.release.entry}, release graph ${result.release.fingerprint} (${result.release.declared} declared assets)` : 'no release graph'
  // Every base URL the scripts hold: the Supabase project and whatever else they carry (a default of a library).
  const backend = `backend origins read from the scripts: ${result.backend.join(', ') || 'none'}`
  const written = reportPath
    ? writeReport(result, resolve(reportPath))
    : result.failures.length || result.warnings.length
      ? writeReport(result, join(tmpdir(), `38zero-smoke-report-${Date.now()}.json`))
      : null

  for (const warning of result.warnings) console.warn(`smoke warning (optional third party, not a failure):\n  ${formatFinding(warning)}`)
  if (!result.ok) {
    throw new Error([
      `Browser smoke failed: ${result.failures.length} finding(s) on ${result.target}`,
      ...result.failures.map((failure) => `  ${formatFinding(failure)}`),
      `network: ${formatCounts(result.counts) || 'no request'}`,
      result.documentLoads > 1 ? `the page loaded its document ${result.documentLoads} times: it reloaded itself, and the counts add every load` : null,
      `served: ${release}${result.release?.canonical ? `, canonical ${result.release.canonical}` : ''}`,
      backend,
      written ? `report: ${written}` : null,
    ].filter(Boolean).join('\n'))
  }

  console.log(`${label} smoke ok: ${result.mounted.text}`)
  console.log(`${label} smoke network: ${formatCounts(result.counts)}; ${release}${result.expected ? ', the expected release' : ''}; ${backend}`)
  if (written) console.log(`${label} smoke report: ${written}`)
}

smoke().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
