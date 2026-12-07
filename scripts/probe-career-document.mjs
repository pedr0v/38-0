// Loopback-only proof of document selection with two equivalent web builds.
// Usage: node scripts/probe-career-document.mjs <main/dist> <candidate/dist>
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { chromium } from 'playwright'

const [baselineDir, candidateDir] = process.argv.slice(2)
assert(baselineDir && candidateDir, 'Pass the main and candidate dist directories')
const loopback = '127.0.0.1'
const mime = {
  '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
}
const entryStats = body => ({
  rawBytes: body.length,
  gzipBytes: gzipSync(body).length,
  sha256: createHash('sha256').update(body).digest('hex'),
})

async function readBuild(dir) {
  const root = resolve(dir)
  const html = await readFile(resolve(root, 'index.html'), 'utf8')
  const entry = html.match(/<script type="module"[^>]* src="(\/assets\/[^"]+)"/)?.[1]
  assert(entry, 'Expected a built module entry in index.html')
  const preloads = [...html.matchAll(/<link rel="modulepreload"[^>]* href="([^"]+)"/g)].map(match => match[1])
  assert(preloads.length, 'Expected module preloads in index.html')
  const assets = await readdir(resolve(root, 'assets'))
  const stats = entryStats(await readFile(resolve(root, '.' + entry)))
  return { root, html, entry, preloads, assets, stats }
}

const [baseline, candidate] = await Promise.all([readBuild(baselineDir), readBuild(candidateDir)])
const baselineAssets = new Set(baseline.assets)
const candidateOnlyAssets = new Set(candidate.assets
  .filter(name => /\.(?:js|css)$/.test(name) && !baselineAssets.has(name))
  .map(name => '/assets/' + name))
const careerAssets = new Set([...candidateOnlyAssets]
  .filter(path => /\/assets\/(?:career|runtime-)/i.test(path)))

async function serve(request, response) {
  const { pathname } = new URL(request.url, 'http://' + loopback)
  // The browser test supplies the same fixture value to the document selector
  // and the intercepted flag endpoint.
  const flag = request.headers['x-fixture-career']
  const enabled = flag === 'on'
  const build = enabled ? candidate : baseline
  const isCareerPath = pathname === '/carreira' || pathname === '/carreira/jogo'
  if (isCareerPath && !enabled) {
    response.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' }).end()
    return
  }
  if (pathname === '/' || isCareerPath) {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(build.html)
    return
  }
  const file = resolve(build.root, '.' + pathname)
  if (request.method === 'GET' && file.startsWith(build.root + sep)) {
    const body = await readFile(file).catch(() => null)
    if (body) {
      response.writeHead(200, { 'Content-Type': mime[extname(pathname)] ?? 'application/octet-stream' }).end(body)
      return
    }
  }
  response.writeHead(404).end()
}

async function verify(browser, origin, flag, path) {
  const enabled = flag === 'on'
  const build = enabled ? candidate : baseline
  const page = await browser.newPage({
    viewport: { width: 390, height: 900 },
    serviceWorkers: 'block',
    extraHTTPHeaders: { 'x-fixture-career': flag },
  })
  try {
    const requested = new Set()
    const documents = []
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.origin !== origin) return
      requested.add(url.pathname)
      if (request.isNavigationRequest()) documents.push(url.pathname)
    })
    let flagsRequests = 0
    await page.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (request.method() === 'POST' && url.pathname.endsWith('/flags/')) {
        flagsRequests += 1
        return route.fulfill(flag === 'unknown' ? { status: 503 } : { json: {
          flags: { career_mode: { enabled }, mobile_web_shell: { enabled: true } },
          errorsWhileComputingFlags: false,
        } })
      }
      return url.origin === origin ? route.continue() : route.abort()
    })
    const entryResponse = page.waitForResponse(response => response.url() === origin + build.entry)
    const document = await page.goto(origin + path)
    await page.locator(enabled ? '.career-hub' : '.jogar-page').waitFor({ timeout: 10_000 })
    assert.equal(await document.text(), build.html, 'The selected document must be the original build HTML')

    const entry = await entryResponse
    assert(entry.ok(), 'The selected entry must load successfully')
    const stats = entryStats(await entry.body())
    assert.deepEqual(stats, build.stats)
    assert(build.preloads.every(asset => requested.has(asset)), 'Expected every selected module preload')
    const fetchedCareer = [...requested].filter(asset => careerAssets.has(asset))
    const tab = page.locator('.app-tabbar [data-tab="career"]')
    if (enabled) {
      assert.equal(flagsRequests, 1, 'Expected the simulated flag answer')
      assert.equal(await tab.getAttribute('aria-current'), 'page')
      assert(fetchedCareer.some(asset => /\/CareerHub-[^/]+\.js$/.test(asset)))
      assert.equal(new URL(page.url()).pathname, path)
      assert.deepEqual(documents, [path])
    } else {
      assert.equal(await tab.count(), 0)
      assert.deepEqual(fetchedCareer, [])
      assert([...candidateOnlyAssets].every(asset => !requested.has(asset)), 'Baseline made a candidate-only request')
      assert.equal(new URL(page.url()).pathname, '/')
      assert.deepEqual(documents, path === '/' ? ['/'] : [path, '/'])
    }
    console.log(JSON.stringify({
      flag, request: path, documents, entry: build.entry, ...stats,
      preloads: build.preloads.length, flagsRequests, careerTabActive: enabled, careerAssets: fetchedCareer,
    }))
  } finally {
    await page.close()
  }
}

const server = createServer((request, response) => {
  void serve(request, response).catch(error => response.destroy(error))
})
await new Promise((accept, reject) => server.once('error', reject).listen(0, loopback, accept))
try {
  const origin = 'http://' + loopback + ':' + server.address().port
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    await verify(browser, origin, 'off', '/')
    await verify(browser, origin, 'off', '/carreira')
    await verify(browser, origin, 'off', '/carreira/jogo')
    await verify(browser, origin, 'unknown', '/carreira')
    await verify(browser, origin, 'on', '/carreira')
  } finally {
    await browser.close()
  }
} finally {
  server.close()
}
