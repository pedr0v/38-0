import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium, devices, webkit } from 'playwright'

const output = '/output'
const origin = 'http://127.0.0.1:55421'
const surface = process.env.QA_SURFACE
const mobile = surface === 'iphone-web'
const fixture = await readFile('/capture/fixture.json', 'utf8')
const save = JSON.parse(fixture)
const fixtureSha256 = createHash('sha256').update(fixture).digest('hex')
const scenarioResults = []
const localeLabels = { pt: 'Carreira', en: 'Career', es: 'Carrera' }
const navSelector = mobile ? '.app-tabbar' : '.app-rail-nav'
const field = '.match-pitch-3d-canvas canvas'

for (let attempt = 0; ; attempt += 1) {
  const ready = await fetch(origin, { signal: AbortSignal.timeout(1500) }).then(response => response.ok).catch(() => false)
  if (ready) break
  assert.ok(attempt < 59, 'Vite did not become ready')
  await new Promise(resolve => setTimeout(resolve, 1000))
}

const browser = mobile ? await webkit.launch() : await chromium.launch({
  args: ['--disable-background-networking', '--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})

async function saveJson(name, data) {
  await writeFile(resolve(output, name), JSON.stringify(data, null, 2) + '\n')
}

async function screenshot(page, name) {
  await page.screenshot({ path: resolve(output, `${name}.png`) })
}

async function scenario(name, options, exercise) {
  const browserErrors = []
  const consoleErrors = []
  const requests = []
  const preset = mobile ? { ...devices['iPhone 13'] } : { viewport: { width: 1440, height: 1080 } }
  delete preset.defaultBrowserType
  const context = await browser.newContext({
    ...preset,
    ...(options.width && { viewport: { width: options.width, height: mobile ? 844 : 1080 } }),
    colorScheme: 'dark', serviceWorkers: 'block',
    ...(options.video && { recordVideo: { dir: '/tmp', size: { width: 1440, height: 1080 } } }),
  })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.fulfill({ status: 204 }))
  await context.routeWebSocket(url => url.host !== new URL(origin).host, socket => socket.close())
  await context.addInitScript(({ language, enabled, campaign, legacyShell }) => {
    localStorage.setItem('38-0:lang', language)
    localStorage.setItem('38-0:theme', 'dark')
    localStorage.setItem('38-0:flags:v2', JSON.stringify({
      v: 1, at: Date.now(), asked: Date.now(),
      flags: { mobile_web_shell: !legacyShell, desktop_shell: !legacyShell, career_mode: enabled },
    }))
    if (campaign && !localStorage.getItem('38-0:save')) localStorage.setItem('38-0:save', JSON.stringify(campaign))
  }, { language: options.language ?? 'en', enabled: options.enabled ?? true, campaign: options.campaign, legacyShell: Boolean(options.legacyShell) })
  async function openPage() {
    const page = await context.newPage()
    page.setDefaultTimeout(17000)
    page.on('request', request => requests.push(new URL(request.url()).pathname))
    page.on('pageerror', error => browserErrors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    return page
  }
  const page = await openPage()
  const video = page.video()
  try {
    const data = await exercise(page, requests, openPage)
    assert.deepEqual(browserErrors, [], 'Uncaught browser errors')
    scenarioResults.push({ name, status: 'pass', data, consoleErrors })
  } catch (error) {
    await screenshot(page, `failure-${name}`).catch(() => {})
    scenarioResults.push({ name, status: 'fail', error: String(error.stack ?? error), browserErrors, consoleErrors })
  } finally {
    await context.close()
    if (video) await video.saveAs(resolve(output, 'manager-solo-restored.webm'))
    await saveJson('results.json', { surface, browser: browser.version(), fixtureSha256, scenarios: scenarioResults })
  }
}

async function pathIs(page, path) {
  await page.waitForFunction(expected => location.pathname === expected, path)
}

async function noOverflow(page) {
  const widths = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth }))
  assert.ok(widths.document <= widths.viewport + 1, JSON.stringify(widths))
  return widths
}

for (const [language, label] of Object.entries(localeLabels)) {
  for (const width of (mobile ? [360, 390] : [1440])) {
    await scenario(`menu-${language}-${width}`, { language, width }, async (page, _requests, openPage) => {
      await page.goto(origin + '/', { waitUntil: 'domcontentloaded' })
      const nav = page.locator(navSelector)
      const item = tab => nav.locator(`[data-tab="${tab}"]`)
      await item('career').waitFor()
      assert.deepEqual(await nav.locator('[data-tab]').evaluateAll(elements => elements.map(element => element.dataset.tab)),
        ['play', 'career', 'multi', 'passport', 'profile'])
      assert.equal(await item('career').getAttribute('aria-label'), label)
      const menuWidths = await noOverflow(page)
      if (language === 'pt' && width !== 360) await screenshot(page, 'menu-carreira')
      await item('career').click()
      await pathIs(page, '/carreira')
      await page.locator('.career-hub h1').waitFor()
      assert.equal(await page.locator('.career-hub h1').textContent(), label)
      assert.equal(await item('career').getAttribute('aria-current'), 'page')
      const hubWidths = await noOverflow(page)
      if (language === 'pt' && width !== 360) await screenshot(page, 'hub-carreira')
      await item('multi').click()
      await pathIs(page, '/multi')
      await page.goBack({ waitUntil: 'domcontentloaded' })
      await pathIs(page, '/carreira')
      await page.locator('.career-hub h1').waitFor()
      await page.goForward({ waitUntil: 'domcontentloaded' })
      await pathIs(page, '/multi')
      const directPage = await openPage()
      await directPage.goto(origin + '/carreira', { waitUntil: 'commit' })
      await directPage.locator('.career-hub h1').waitFor()
      assert.equal(await directPage.locator(`${navSelector} [data-tab="career"]`).getAttribute('aria-current'), 'page')
      return { menuWidths, hubWidths, label }
    })
  }
}

await scenario('career-disabled', { enabled: false }, async (page, requests, openPage) => {
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded' })
  await page.locator(`${navSelector} [data-tab="play"]`).waitFor()
  assert.equal(await page.locator(`${navSelector} [data-tab="career"]`).count(), 0)
  for (const direct of ['/carreira', '/carreira/jogo']) {
    const redirect = await openPage()
    await redirect.goto(origin + direct, { waitUntil: 'commit' }).catch(error => {
      if (!String(error.message).includes('interrupted by another navigation')) throw error
    })
    await redirect.waitForURL(origin + '/', { waitUntil: 'domcontentloaded' })
    await redirect.locator(`${navSelector} [data-tab="play"][aria-current="page"]`).waitFor()
    assert.equal(await redirect.locator('.career-hub').count(), 0)
  }
  const featureRequests = requests.filter(path => path.startsWith('/src/career/') || path.includes('CareerHub'))
  assert.deepEqual(featureRequests, [])
  await screenshot(page, 'carreira-desligada')
  return { featureRequests, widths: await noOverflow(page) }
})

await scenario('create-and-resume', {}, async page => {
  await page.goto(origin + '/carreira', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('Manager name').fill('QA Manager')
  await page.getByLabel('Club name').fill('QA Fixture FC')
  await page.getByRole('button', { name: /Sign contract & create club/ }).click()
  const club = page.getByRole('heading', { name: 'QA Fixture FC', exact: true })
  await club.waitFor()
  const checkpoint = async () => page.evaluate(() => localStorage.getItem('38-0:career'))
  assert.ok((await checkpoint())?.includes('QA Fixture FC'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await club.waitFor()
  await screenshot(page, 'clube-retomado')
  return { club: await club.textContent(), widths: await noOverflow(page) }
})

await scenario('career-draft-and-match', {}, async page => {
  await page.goto(origin + '/carreira', { waitUntil: 'domcontentloaded' })
  await page.getByLabel('Manager name').fill('QA Manager')
  await page.getByLabel('Club name').fill('QA Fixture FC')
  await page.getByRole('button', { name: /Sign contract & create club/ }).click()
  await page.getByRole('button', { name: /Draft Squad/ }).click()
  await pathIs(page, '/carreira/jogo')
  for (let pick = 1; pick <= 22; pick += 1) {
    const heading = page.getByRole('heading', { name: `Pick ${pick} of 22`, exact: true })
    await heading.waitFor()
    if (pick === 2) {
      await screenshot(page, 'carreira-draft')
      await page.reload({ waitUntil: 'domcontentloaded' })
      const resume = page.getByRole('button', { name: /Continue Squad Draft/ })
      await Promise.race([heading.waitFor(), resume.waitFor()])
      if (await resume.isVisible()) await resume.click()
      await heading.waitFor()
      await pathIs(page, '/carreira/jogo')
    }
    await page.getByRole('button', { name: /Draft to squad/ }).first().click()
  }
  await page.getByRole('button', { name: /Enter Locker Room & Start Season/ }).click()
  await pathIs(page, '/carreira/jogo')
  await page.getByRole('button', { name: /^Play round 1/i }).click()
  const pitch = page.locator(field).first()
  await pitch.waitFor({ timeout: 30000 })
  await pitch.scrollIntoViewIfNeeded()
  await page.waitForTimeout(1600)
  await screenshot(page, 'carreira-partida-3d')
  const campaignUntouched = await page.evaluate(() => localStorage.getItem('38-0:save') === null)
  assert.ok(campaignUntouched, 'Career play wrote a regular campaign save')
  return { picks: 22, campaignUntouched, widths: await noOverflow(page) }
})

async function manager(page, requests, options) {
  await page.goto(origin + '/play', { waitUntil: 'domcontentloaded' })
  const speed = (await page.locator('.speed-row .chip.active').first().innerText()).trim()
  assert.match(speed, /normal/i)
  if (options.abortScene) await page.route('**/src/components/MatchPitch3D.tsx*', route => route.abort())
  await page.evaluate(() => {
    window.qaScoreChanges = []
    window.qaClockPairs = []
    new MutationObserver(() => {
      const live = document.querySelector('.broadcast-pitch:has(.live-dot)')
      const score = live?.querySelector('.score')?.textContent?.trim()
      const clock = live?.querySelector('.round-label .mono')?.textContent?.trim()
      const hud = document.querySelector('.match-pitch-3d-clock')?.textContent?.trim()
      if (score && window.qaScoreChanges.at(-1)?.score !== score) window.qaScoreChanges.push({ score, clock })
      const previous = window.qaClockPairs.at(-1)
      if (clock && hud && (previous?.clock !== clock || previous?.hud !== hud)) window.qaClockPairs.push({ clock, hud })
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  await page.getByRole('button', { name: /^Play round 1/i }).click()
  const live = page.locator('.broadcast-pitch:has(.live-dot)')
  if (options.abortScene) {
    await live.waitFor()
    await page.waitForFunction(() => /\b[1-9]\d?\s*[′']/u.test(document.querySelector('.broadcast-pitch:has(.live-dot) .round-label .mono')?.textContent ?? ''))
    assert.equal(await page.locator(field).count(), 0)
    await screenshot(page, 'fallback-radio')
    return { sceneRequests: requests.filter(path => path.includes('MatchPitch3D')) }
  }
  const pitch = page.locator(field).first()
  await pitch.waitFor({ timeout: 25000 })
  await pitch.scrollIntoViewIfNeeded()
  if (options.loseContext) {
    const injected = await pitch.evaluate(canvas => {
      const extension = canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')
      if (extension) extension.loseContext()
      else canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
      return extension ? 'WEBGL_lose_context' : 'webglcontextlost event'
    })
    await pitch.waitFor({ state: 'detached' })
    await page.getByRole('button', { name: /Play on/i }).waitFor({ timeout: 90000 })
    assert.match(await page.locator('body').innerText(), /HALF-TIME/i)
    return { injected, radioReachedHalftime: true }
  }
  await page.waitForTimeout(1600)
  await screenshot(page, 'bonequinhos-campo')
  const frameSize = await pitch.evaluate(canvas => ({ width: canvas.width, height: canvas.height }))
  assert.ok(frameSize.width > 0 && frameSize.height > 0)
  const resume = page.getByRole('button', { name: /Play on/i })
  await resume.waitFor({ timeout: 90000 })
  assert.match(await page.locator('body').innerText(), /HALF-TIME/i)
  await screenshot(page, 'intervalo')
  await resume.click()
  await live.evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }))
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('38-0:save'))?.season.history.length === 1, null, { timeout: 90000 })
  const finish = await page.evaluate(() => ({
    match: JSON.parse(localStorage.getItem('38-0:save')).season.history[0],
    scoreChanges: window.qaScoreChanges,
    clockPairs: window.qaClockPairs,
  }))
  const score = (await page.locator('.broadcast-pitch .score, .match-card .score').first().innerText().catch(() => '')).trim()
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
  await screenshot(page, 'placar-final')
  await saveJson('manager-solo.json', { score, speed, frameSize, fixtureSha256, ...finish })
  assert.equal(score, `${finish.match.score.homeGoals} × ${finish.match.score.awayGoals}`)
  return { score, frameSize, goalMinutes: finish.match.events.map(event => event.minute), clockSamples: finish.clockPairs.length }
}

await scenario('manager-seed-21', { campaign: save, legacyShell: true, video: !mobile }, (page, requests) => manager(page, requests, { abortScene: false }))
await scenario('manager-radio-fallback', { campaign: save, legacyShell: true }, (page, requests) => manager(page, requests, { abortScene: true }))
await scenario('manager-webgl-context-loss', { campaign: save, legacyShell: true }, (page, requests) => manager(page, requests, { loseContext: true }))
await browser.close()
if (scenarioResults.some(result => result.status === 'fail')) process.exitCode = 1
