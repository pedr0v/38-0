// Run against an existing web dist: node scripts/smoke-google-tag-consent.mjs
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const dist = new URL('../dist/', import.meta.url)
const origin = 'https://38zero.com.br'
const tag = 'https://www.googletagmanager.com/gtag/js'
const collect = 'https://ad.doubleclick.net/ccm/s/collect'
const cmp = 'https://fundingchoicesmessages.google.com/i/ca-pub-'
const csp = (await readFile(new URL('_headers', dist), 'utf8')).match(/^ +Content-Security-Policy: (.+)$/m)?.[1]
assert.ok(csp, 'No enforced CSP in dist/_headers')
const isTag = url => url.split('?')[0] === tag
const isCollect = url => url.split('?')[0] === collect

function installCmp() {
  const key = 'tcf-fixture:decision'
  let decision = sessionStorage.getItem(key)
  let eventStatus = decision === null ? 'cmpuishown' : 'tcloaded'
  const listeners = []
  const notify = (callback, index) => {
    // Like the TCF panel, expose no consent bits while choices are being edited.
    const granted = eventStatus !== 'cmpuishown' && decision === 'granted'
    callback({ listenerId: index + 1, cmpStatus: 'loaded', gdprApplies: true, eventStatus,
      purpose: { consents: Object.fromEntries([1, 3, 4, 7].map(id => [id, granted])) },
      vendor: { consents: { 755: granted } } }, true)
  }
  window.__tcfapi = (command, version, callback) => {
    if (command === 'addEventListener' && version === 2) notify(callback, listeners.push(callback) - 1)
  }
  window.reopenConsent = () => { eventStatus = 'cmpuishown'; listeners.forEach(notify) }
  window.chooseConsent = granted => {
    decision = granted ? 'granted' : 'denied'
    sessionStorage.setItem(key, decision)
    eventStatus = 'useractioncomplete'
    listeners.forEach(notify)
  }
}

// Only emulate the AW config side effect. The stub does not enforce consent.
const tagFixture = `(() => {
  const queue = window.dataLayer ||= [];
  const inspect = command => {
    if (Object.prototype.toString.call(command) === '[object Arguments]' &&
        command[0] === 'config' && command[1] === 'AW-18234737128') {
      fetch(${JSON.stringify(collect)}, { method: 'POST', body: 'fixture=aw-config' });
    }
  };
  queue.forEach(inspect);
  const push = queue.push;
  queue.push = function (...commands) { commands.forEach(inspect); return push.apply(this, commands); };
})();`

async function scenario(browser, path, marker, choice) {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    if (choice !== 'CMP ausente') await context.addInitScript(installCmp)
    if (choice === 'opt-out') await context.addInitScript(() => localStorage.setItem('38-0:analytics:opt-out:v1', '1'))
    await context.routeWebSocket('**/*', ws => ws.close())
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (isTag(url.href)) return route.fulfill({ contentType: 'text/javascript', body: tagFixture })
      if (isCollect(url.href)) return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': origin } })
      if (url.href.startsWith(cmp) && choice !== 'CMP ausente') return route.fulfill({ contentType: 'text/javascript', body: '' })
      if (url.origin !== origin) return route.abort()
      const asset = new URL(url.pathname === '/' ? 'index.html' : `.${url.pathname}`, dist)
      if (!asset.href.startsWith(dist.href)) return route.abort()
      const headers = route.request().resourceType() === 'document' ? { 'content-security-policy': csp } : {}
      try { await route.fulfill({ path: fileURLToPath(asset), headers }) } catch (error) {
        if (!['ENOENT', 'EISDIR'].includes(error.code)) throw error
        await route.abort()
      }
    })
    const page = await context.newPage()
    const hits = [], replies = []
    let documents = 0
    page.on('request', req => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) documents++
      if (isTag(req.url()) || isCollect(req.url())) hits.push(`${req.method()} ${req.url()}`)
    })
    page.on('response', res => { if (isCollect(res.url())) replies.push(res.status()) })
    await page.clock.install()
    assert.equal((await page.goto(origin + path)).status(), 200)
    await page.locator(marker).waitFor({ state: 'attached', timeout: 10_000 })
    const quiet = async phase => {
      const scripts = await page.locator(`script[src^="${tag}"]`).count()
      // On red, let the inserted stub finish so the failure includes the HTTP evidence.
      if ((scripts || hits.length) && !replies.length) await page.waitForResponse(res => isCollect(res.url()), { timeout: 1000 }).catch(() => {})
      assert.ok(!scripts && !hits.length, `${phase}: ${scripts} script(s), ${hits.join(', ')}, coleta HTTP [${replies}]`)
    }
    const pointer = () => page.mouse.click(1, 1)
    await quiet('ao carregar')
    if (choice === 'recusa') {
      await page.evaluate(() => window.chooseConsent(false))
      await quiet('após recusa')
    }
    // Exercise the timer without input, and input without waiting for the timer.
    const triggers = [[pointer, 'pointerdown'], [() => page.clock.fastForward(11_000), 'fallback de 10 s']]
    if (choice === 'concessão') triggers.reverse()
    for (const [trigger, phase] of triggers) { await trigger(); await quiet(`após ${phase}`) }
    if (choice === 'opt-out') {
      await page.evaluate(() => window.chooseConsent(true))
      await quiet('opt-out com aceite no CMP')
    }
    if (choice !== 'concessão') return
    const expectCollection = async trigger => {
      const [res] = await Promise.all([page.waitForResponse(res => isCollect(res.url()), { timeout: 5_000 }), trigger()])
      assert.equal(res.request().postData(), 'fixture=aw-config')
      assert.deepEqual(hits.map(hit => hit.split('?')[0]), [`GET ${tag}`, `POST ${collect}`])
      assert.deepEqual(replies, [204])
    }
    const choose = granted => page.evaluate(value => window.chooseConsent(value), granted)
    await expectCollection(() => choose(true))

    const reopen = async expectedDocuments => {
      assert.equal(await page.evaluate(() => {
        const gtag = window.gtag
        window.reopenConsent()
        return typeof gtag === 'function' && window.gtag === gtag
      }), true, 'reabrir preferências não deve retirar gtag')
      // Let the browser process any reload started by the listener.
      await page.clock.fastForward(1000)
      assert.equal(documents, expectedDocuments, 'reabrir preferências não deve recarregar')
    }
    await reopen(1)
    await choose(true)
    await page.clock.fastForward(11_000)
    assert.equal(documents, 1, 'reconfirmar aceite não deve recarregar')
    assert.equal(hits.length, 2, 'reconfirmar aceite não deve reconfigurar nem coletar de novo')

    hits.length = replies.length = 0
    await expectCollection(async () => {
      assert.equal((await page.reload()).status(), 200)
      await page.locator(marker).waitFor({ state: 'attached', timeout: 10_000 })
      await pointer()
    })
    await reopen(2)
    hits.length = replies.length = 0
    const [afterRevocation] = await Promise.all([
      page.waitForEvent('response', {
        predicate: res => res.request().isNavigationRequest() && res.frame() === page.mainFrame(), timeout: 5000,
      }),
      choose(false),
    ])
    assert.equal(afterRevocation.status(), 200)
    await page.locator(marker).waitFor({ state: 'attached', timeout: 10_000 })
    assert.equal(documents, 3, 'somente a confirmação da revogação deve recarregar')
    assert.equal(await page.evaluate(() => typeof window.gtag), 'undefined')
    for (const [trigger, phase] of triggers) { await trigger(); await quiet(`revogado, após ${phase}`) }
    assert.equal(documents, 3, 'a nova carga sem consentimento não deve recarregar novamente')
  } finally { await context.close() }
}

const browser = await chromium.launch({ channel: 'chrome', args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'] })
try {
  for (const [path, marker] of [['/', '.home-dashboard-screen'], ['/draft-libertadores.html', 'h1'], ['/how-to-play.html', 'h1']]) {
    for (const choice of ['concessão', 'recusa', 'CMP ausente', 'opt-out']) {
      const label = `${path} — ${choice}`
      try { await scenario(browser, path, marker, choice); console.log(`OK ${label}`) }
      catch (error) { console.error(`FALHOU ${label}: ${error.message}`); process.exitCode = 1 }
    }
  }
} finally { await browser.close() }
