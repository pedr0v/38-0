// Serve the composed release as-is. Only the existing flags request is stubbed.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { gzipSync } from 'node:zlib'
import { chromium, devices, webkit } from 'playwright'
import { verifyCareerDist } from './career-dist.mjs'

const [dist = 'dist', surface = 'web'] = process.argv.slice(2)
assert(['web', 'native'].includes(surface))
const native = surface === 'native'
const root = resolve(dist)
const graphs = verifyCareerDist(root)
assert(graphs, 'Pass the composed Career dist')
const html = await readFile(resolve(root, 'index.html'), 'utf8')
const headers = native ? '' : await readFile(resolve(root, '_headers'), 'utf8')
const csp = headers.match(/^  Content-Security-Policy: (.+)$/m)?.[1]
assert(native || csp, 'The web fixture must exercise the packaged CSP')

const mime = {
  '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.png': 'image/png', '.woff2': 'font/woff2',
}

const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, 'http://127.0.0.1')
    if (request.method !== 'GET') return response.writeHead(405).end()
    if (pathname === '/' || /^\/carreira(?:\/jogo)?$/.test(pathname)) {
      return response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        ...(csp ? { 'Content-Security-Policy': csp } : {}),
      }).end(html)
    }
    const file = resolve(root, '.' + pathname)
    const body = file.startsWith(root + sep) ? await readFile(file).catch(() => null) : null
    if (!body) return response.writeHead(404).end()
    response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' }).end(body)
  } catch (error) {
    response.destroy(error)
  }
})

function entryStats(body) {
  return {
    sha256: createHash('sha256').update(body).digest('hex'),
    rawBytes: body.length,
    gzipBytes: gzipSync(body).length,
  }
}

async function verify(browser, origin, { name, mode, path, selected, prefill, flagsRequests = 1 }) {
  const context = await browser.newContext({
    ...(native ? devices['iPhone 13'] : { viewport: { width: 390, height: 900 } }),
    serviceWorkers: 'block',
  })
  try {
    if (prefill) await context.addInitScript(prefill)
    const page = await context.newPage()
    const requested = new Set()
    const documents = []
    const posts = []
    let flagStatus = null
    const unexpected = []
    page.on('pageerror', error => unexpected.push(error.message))
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.origin !== origin) return
      requested.add(url.pathname)
      if (request.isNavigationRequest()) documents.push(url.pathname)
    })
    await page.route('**/*', async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (request.method() === 'POST' && url.pathname.endsWith('/flags/')) {
        posts.push(request.postDataJSON())
        if (mode === 'offline') return route.abort()
        if (mode === 'timeout') await delay(2000)
        flagStatus = mode === 'error' ? 503 : 200
        return route.fulfill({ status: flagStatus, json: {
          flags: {
            career_mode: { enabled: mode === 'on' || mode === 'timeout' },
            app_shell: { enabled: true },
            mobile_web_shell: { enabled: true },
          },
          errorsWhileComputingFlags: false,
        } }).catch(error => { if (mode !== 'timeout') throw error })
      }
      return url.origin === origin && request.method() === 'GET' ? route.continue() : route.abort()
    })
    const graph = graphs[selected]
    const other = graphs[selected === 'baseline' ? 'career' : 'baseline']
    const entryResponse = page.waitForResponse(response => response.url() === origin + graph.entry)
    const start = performance.now()
    const document = await page.goto(origin + path)
    assert.equal(await document.text(), html)
    const screen = selected === 'career' ? '.career-hub' : '.jogar-page'
    await page.locator(screen).waitFor({ timeout: 12_000 })
    const mountMs = Math.round(performance.now() - start)
    const entry = await entryResponse
    assert(entry.ok())
    const stats = entryStats(await entry.body())
    const source = entryStats(await readFile(resolve(root, '.' + graph.entry)))
    assert.deepEqual(stats, source)
    assert.equal(stats.sha256, graph.assets[graph.entry])
    assert(graph.preloads.every(path => requested.has(path)), 'Missing a selected module preload')
    assert(graph.styles.every(path => requested.has(path)), 'Missing a selected stylesheet')
    if (mode === 'timeout') {
      // Poll from Node so Playwright needs no string evaluation under the release CSP.
      const deadline = performance.now() + 5000
      for (;;) {
        const cached = await page.evaluate(() => JSON.parse(localStorage.getItem('38-0:flags:v2') ?? '{}').flags?.career_mode === true)
        if (cached) break
        assert(performance.now() < deadline, 'Late positive flag was not cached')
        await delay(50)
      }
    }
    const otherOnly = Object.keys(other.assets).filter(path => !(path in graph.assets || path in graphs.bootstrap.assets))
    assert.deepEqual(otherOnly.filter(path => requested.has(path)), [], 'Requested unselected assets')
    assert(!requested.has(other.entry), 'Requested unselected entry')
    assert.equal(posts.length, flagsRequests)
    if (flagsRequests && !native) assert.match(posts[0].distinct_id, /^[0-9a-f-]{36}$/)
    if (flagsRequests && native) assert.equal(posts[0].distinct_id, 'no-id')
    if (mode === 'error') assert.equal(flagStatus, 503)
    const tab = page.locator('.app-tabbar [data-tab="career"]')
    if (selected === 'career') {
      assert.equal(await tab.getAttribute('aria-current'), 'page')
      assert([...requested].some(path => /\/CareerHub-[^/]+\.js$/.test(path)))
    } else assert.equal(await tab.count(), 0)
    assert.equal(new URL(page.url()).pathname, selected === 'career' ? '/carreira' : '/')
    assert.deepEqual(documents, [new URL(path, origin).pathname])
    assert.deepEqual(unexpected, [])
    console.log(JSON.stringify({ surface, name, selected, mountMs, flagsRequests, entry: graph.entry, ...stats }))
  } catch (error) {
    throw new Error(`${surface}/${name} failed`, { cause: error })
  } finally {
    await context.close()
  }
}

await new Promise((accept, reject) => server.once('error', reject).listen(0, '127.0.0.1', accept))
try {
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = native
    ? await webkit.launch({ executablePath: process.env.CAREER_WEBKIT_BIN })
    : await chromium.launch({ channel: 'chrome' })
  try {
    for (const fixture of [
      { name: 'cold off', mode: 'off', path: '/', selected: 'baseline' },
      { name: 'off deep link', mode: 'off', path: '/carreira/jogo?sample=1#link', selected: 'baseline' },
      { name: 'cold on', mode: 'on', path: '/carreira', selected: 'career' },
      { name: 'on deep link without checkpoint', mode: 'on', path: '/carreira/jogo', selected: 'career' },
      { name: 'HTTP 503', mode: 'error', path: '/carreira', selected: 'baseline' },
      { name: 'offline flags', mode: 'offline', path: '/carreira', selected: 'baseline' },
      { name: 'late positive answer', mode: 'timeout', path: '/carreira', selected: 'baseline' },
      {
        name: 'warm on', path: '/carreira', selected: 'career', flagsRequests: 0,
        prefill: () => localStorage.setItem('38-0:flags:v2', JSON.stringify({
          v: 1, at: Date.now(), asked: Date.now(),
          flags: { career_mode: true, app_shell: true, mobile_web_shell: true },
        })),
      },
      {
        name: 'opt-out with cached positive', path: '/carreira', selected: 'baseline', flagsRequests: 0,
        prefill: () => {
          localStorage.setItem('38-0:analytics:opt-out:v1', '1')
          localStorage.setItem('38-0:flags:v2', JSON.stringify({
            v: 1, at: Date.now(), asked: Date.now(), flags: { career_mode: true },
          }))
        },
      },
    ]) await verify(browser, origin, fixture)
  } finally {
    await browser.close()
  }
} finally {
  server.close()
}
