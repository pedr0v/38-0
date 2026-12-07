// The browser half of the Pages smoke: opens one URL in a headless Chrome with a throwaway
// profile, records every request (scripts/smoke-dist-network.mjs) and returns the verdict with its
// report. It never exits the process: scripts/smoke-dist.mjs and scripts/smoke-dist-fixtures.mjs
// decide what a verdict means.
import { readCareerGraphs } from './career-dist.mjs'
import { existsSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'

import {
  backendOriginsFromScripts,
  createNetworkLedger,
  criticalAssetsToVerify,
  directCheckRecord,
  judgeSmoke,
  releaseGraphFromHtml,
  releaseScriptsToRead,
  sanitizeText,
  sanitizeUrl,
} from './smoke-dist-network.mjs'

const MOUNT_TEXT = /38|Copa|Brasileir|World Cup|Temporad|Champions/i
const MOUNT_POLLS = 40
const MOUNT_POLL_MS = 250
// After the mount the page still loads chunks, fonts and third-party tags. The smoke waits until
// the network has been quiet for a moment, up to a limit: ad tags never stop polling.
const SETTLE_QUIET_MS = 500
const SETTLE_LIMIT_MS = 5000
const DIRECT_FETCH_TIMEOUT_MS = 10000

const chromeCandidates = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean)

function chromePath() {
  const found = chromeCandidates.find((candidate) => candidate && existsSync(candidate))
  if (found) return found
  throw new Error('Chrome not found. Set CHROME_BIN to run the dist smoke test.')
}

function removeProfile(path) {
  try {
    rmSync(path, { recursive: true, force: true })
  } catch {
    // Chrome can keep a metrics file open for a few milliseconds after SIGTERM.
    setTimeout(() => {
      try {
        rmSync(path, { recursive: true, force: true })
      } catch {}
    }, 250).unref?.()
  }
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolvePort(port))
    })
    server.on('error', reject)
  })
}

const sleep = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))

async function getJson(port, path) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`)
  if (!res.ok) throw new Error(`${path} ${res.status}`)
  return res.json()
}

async function waitForPage(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await getJson(port, '/json/list')
      const page = list.find((target) => target.type === 'page')
      if (page) return page
    } catch {}
    await sleep(100)
  }
  throw new Error('Chrome DevTools page did not start')
}

// A critical asset the browser did not settle, asked for once more outside the browser. Its text
// is kept when it answers as a script: the backend origin is read from every script of the release.
async function directCheck(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(DIRECT_FETCH_TIMEOUT_MS) })
    const contentType = res.headers.get('content-type')
    const body = Buffer.from(await res.arrayBuffer()).toString('utf8')
    return {
      record: directCheckRecord({ url, status: res.status, contentType, headers: Object.fromEntries(res.headers) }),
      script: res.status === 200 && /(?:java|ecma)script/i.test(contentType ?? '') ? body : null,
    }
  } catch (error) {
    return { record: directCheckRecord({ url, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }), script: null }
  }
}

/**
 * Runs the smoke of one URL.
 *   expectedHtml  the index.html of the release that should be served there (optional).
 *   chromeArgs    extra Chrome flags (the fixtures map their hostnames to the loopback with them).
 *   directFetch   how a critical asset the browser left open is fetched (the fixtures resolve
 *                 their hostnames here too).
 *   expectedBackend  the VITE_SUPABASE_URL the release was built with, when the caller knows it
 *                 (the smoke of ./dist): the scripts must hold its origin.
 */
export async function runBrowserSmoke({ targetUrl, expectedHtml = null, chromeArgs = [], directFetch = fetch, optionalHosts, expectedBackend = null }) {
  const startedAt = new Date().toISOString()
  const cdpPort = await freePort()
  const profile = join(tmpdir(), `38zero-smoke-${Date.now()}-${process.pid}`)
  removeProfile(profile)

  const chrome = spawn(chromePath(), [
    '--headless=new',
    '--disable-gpu',
    '--disable-extensions',
    '--disable-component-extensions-with-background-pages',
    '--no-first-run',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`,
    ...chromeArgs,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore'] })

  let ws
  try {
    const target = await waitForPage(cdpPort)
    ws = new WebSocket(target.webSocketDebuggerUrl)
    let id = 0
    const pending = new Map()
    let ledger = createNetworkLedger()
    const logs = []
    const exceptions = []

    ws.onmessage = (message) => {
      const data = JSON.parse(message.data)
      if (data.id && pending.has(data.id)) {
        pending.get(data.id)(data)
        pending.delete(data.id)
        return
      }
      ledger.handle(data.method, data.params)
      if (data.method === 'Runtime.exceptionThrown') {
        const details = data.params.exceptionDetails
        exceptions.push({
          text: details?.exception?.description || details?.text || 'runtime exception',
          url: details?.url || details?.stackTrace?.callFrames?.find((frame) => frame.url)?.url || null,
        })
      }
      if (data.method === 'Log.entryAdded' && data.params.entry.level === 'error') {
        const entry = data.params.entry
        logs.push({ text: entry.text, url: entry.url ?? null, source: entry.source ?? null, networkRequestId: entry.networkRequestId ?? null })
      }
    }

    await new Promise((resolveOpen, reject) => {
      ws.onopen = resolveOpen
      ws.onerror = reject
    })

    function send(method, params = {}) {
      const callId = ++id
      ws.send(JSON.stringify({ id: callId, method, params }))
      return new Promise((resolveCall) => pending.set(callId, resolveCall))
    }

    await send('Runtime.enable')
    await send('Log.enable')
    await send('Network.enable')
    await send('Page.enable')
    // The frame of the page: each document it loads is a main document of the ledger.
    const frameTree = await send('Page.getFrameTree')
    ledger = createNetworkLedger({ mainFrameId: frameTree.result?.frameTree?.frame?.id ?? null })
    await send('Page.navigate', { url: targetUrl })

    let page = null
    for (let i = 0; i < MOUNT_POLLS; i++) {
      const result = await send('Runtime.evaluate', {
        expression: `({
          entryLoaded: !document.getElementById('career-entry-graphs') || 'careerEntryLoaded' in document.documentElement.dataset,
          rootLen: document.querySelector('#root')?.innerHTML.length || 0,
          text: document.body?.innerText.slice(0, 500) || ''
        })`,
        returnByValue: true,
      })
      page = result.result?.result?.value
      if (page?.entryLoaded && page.rootLen > 0 && MOUNT_TEXT.test(page.text)) break
      await sleep(MOUNT_POLL_MS)
    }
    const mounted = !page?.rootLen
      ? { ok: false, reason: '#root stayed empty' }
      : !page.entryLoaded
        ? { ok: false, reason: 'the chosen app entry did not load' }
        : !MOUNT_TEXT.test(page.text)
        ? { ok: false, reason: `unexpected page text: ${sanitizeText(page.text) || '<empty>'}` }
        : { ok: true, text: page.text }

    const settleUntil = Date.now() + SETTLE_LIMIT_MS
    while (Date.now() < settleUntil && Date.now() - ledger.lastActivity() < SETTLE_QUIET_MS) await sleep(100)

    // The HTML the browser itself received: the release identity is read from it, not from a
    // second request that another edge node or another deployment could answer.
    const main = ledger.records().findLast((record) => record.mainDocument)
    let served = null
    let documentHtml = null
    if (main) {
      const body = await send('Network.getResponseBody', { requestId: main.requestId })
      const text = body.result?.base64Encoded ? Buffer.from(body.result.body, 'base64').toString('utf8') : body.result?.body
      if (typeof text === 'string') documentHtml = text
    }
    const records = ledger.records()
    const graphChoice = html => html === null ? null : readCareerGraphs(html)
    const actualGraphs = graphChoice(documentHtml)
    const seen = new Set(records.map(record => new URL(record.url, targetUrl))
      .filter(url => url.origin === new URL(targetUrl).origin)
      .map(url => url.pathname))
    const choices = actualGraphs ? ['baseline', 'career'].filter(name => seen.has(actualGraphs[name].entry)) : []
    if (actualGraphs && choices.length !== 1) {
      mounted.ok = false
      mounted.reason = 'Expected one selected Career or Play entry'
    }
    const selected = choices[0]
    const release = (html, url) => {
      const graphs = graphChoice(html)
      if (!graphs) return releaseGraphFromHtml(html, url)
      const graph = graphs[selected ?? 'baseline']
      const tags = [
        `<script type="module" src="${graph.entry}"></script>`,
        ...graph.preloads.map(path => `<link rel="modulepreload" href="${path}">`),
        ...graph.styles.map(path => `<link rel="stylesheet" href="${path}">`),
      ]
      return { ...releaseGraphFromHtml(html + tags.join(''), url), careerGraphs: JSON.stringify(graphs) }
    }
    if (documentHtml !== null) served = release(documentHtml, main.url ?? targetUrl)
    const expected = expectedHtml === null ? null : release(expectedHtml)
    if (expected && served?.careerGraphs !== expected.careerGraphs) {
      mounted.ok = false
      mounted.reason = 'The document carries different Career asset manifests from the expected release'
    }
    const toVerify = criticalAssetsToVerify({ records, graph: served, targetUrl, optionalHosts })
    const direct = await Promise.all(toVerify.map((asset) => directCheck(asset.url, directFetch)))
    const directChecks = direct.map((check) => check.record)

    // The backend of the release, from the scripts the browser was served (and from the ones the
    // smoke had to fetch): the text Chrome kept, or one more fetch when it kept none.
    const scripts = direct.map((check) => check.script).filter((text) => text !== null)
    const unreadScripts = []
    for (const script of releaseScriptsToRead({ records, targetUrl })) {
      const body = await send('Network.getResponseBody', { requestId: script.requestId })
      let text = body.result?.base64Encoded ? Buffer.from(body.result.body, 'base64').toString('utf8') : body.result?.body
      if (typeof text !== 'string') text = (await directCheck(script.url, directFetch)).script
      if (typeof text === 'string') scripts.push(text)
      else unreadScripts.push(script.path)
    }
    const backendOrigins = backendOriginsFromScripts(scripts)

    const verdict = judgeSmoke({ targetUrl, records, logs, exceptions, served, expected, mounted, directChecks, optionalHosts, backendOrigins, expectedBackend, unreadScripts })
    return {
      ...verdict,
      target: sanitizeUrl(targetUrl),
      startedAt,
      finishedAt: new Date().toISOString(),
      mounted: mounted.ok ? { ok: true, text: mounted.text.split('\n').filter(Boolean).slice(0, 2).join(' | ') } : mounted,
    }
  } finally {
    if (ws) ws.close()
    chrome.kill('SIGTERM')
    removeProfile(profile)
  }
}
