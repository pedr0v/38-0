import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium, devices, webkit } from 'playwright'

const output = '/output'
const origin = 'http://127.0.0.1:55421'
const surface = process.env.QA_SURFACE
const isWebKit = surface === 'webkit'
const fixture = await readFile('/capture/fixture.json', 'utf8')
const save = JSON.parse(fixture)
const fixtureSha256 = createHash('sha256').update(fixture).digest('hex')
const scenarioResults = []
const localeLabels = { pt: 'Carreira', en: 'Career', es: 'Carrera' }
const width = Number(process.env.QA_WIDTH)
const match3d = process.env.QA_3D === '1'
const iPhoneProfile = isWebKit && width < 768
const navSelector = '[data-tab="career"]'
const careerModules = /\/(?:src\/career\/(?!flag\.ts)|src\/components\/career\/|(?:CareerHub|CareerDraft|CareerSeasonDesk)[^/]*\.(?:tsx?|css|js)$)/u
// Season also imports kit data eagerly. Only the viewer, renderer, and scene-only modules count here.
const sceneModules = /(?:MatchPitch(?:3D|Viewer)|\/src\/match3d\/(?:physics|sim3d|period|support)\.ts$|\/\.vite\/deps\/three(?:[_./-]|$))/u
const field = '.match-pitch-3d-canvas canvas'

for (let attempt = 0; ; attempt += 1) {
  const ready = await fetch(origin, { signal: AbortSignal.timeout(1500) }).then(response => response.ok).catch(() => false)
  if (ready) break
  assert.ok(attempt < 59, 'Vite did not become ready')
  await new Promise(resolve => setTimeout(resolve, 1000))
}

const browser = isWebKit ? await webkit.launch() : await chromium.launch({
  args: ['--disable-background-networking', '--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})

async function saveJson(name, data) {
  await writeFile(resolve(output, name), JSON.stringify(data, null, 2) + '\n')
}

async function screenshot(page, name) {
  await page.screenshot({ path: resolve(output, `${name}.png`) })
}

function errorDetails(error) {
  return {
    message: String(error?.message ?? error),
    causes: error instanceof AggregateError ? error.errors.map(errorDetails) : [],
  }
}

async function scenario(name, options, exercise) {
  const browserErrors = []
  const consoleErrors = []
  const failedLocalRequests = []
  const requests = []
  const preset = iPhoneProfile ? { ...devices['iPhone 13'] } : { viewport: { width: 1440, height: 1080 } }
  delete preset.defaultBrowserType
  const context = await browser.newContext({
    ...preset,
    viewport: { width, height: width < 768 ? 844 : 900 },
    colorScheme: 'dark', serviceWorkers: 'block',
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
    page.on('request', request => {
      const url = new URL(request.url())
      if (url.origin === origin) requests.push(url.pathname)
    })
    page.on('requestfailed', request => {
      const url = new URL(request.url())
      if (url.origin === origin) failedLocalRequests.push({ path: url.pathname, error: request.failure()?.errorText })
    })
    page.on('pageerror', error => browserErrors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    return page
  }
  const page = await openPage()
  const diagnostics = { step: 'open', timeline: [] }
  try {
    const data = await exercise(page, requests, openPage, diagnostics)
    assert.deepEqual(browserErrors, [], 'Uncaught browser errors')
    scenarioResults.push({ name, language: options.language, status: 'pass', data, diagnostics, consoleErrors, failedLocalRequests, localPaths: [...new Set(requests)].sort() })
  } catch (error) {
    if (name === 'career') diagnostics.failure = await careerState(page).catch(errorDetails)
    await screenshot(page, `${options.language}-failure-${name}`).catch(() => {})
    scenarioResults.push({ name, language: options.language, status: 'fail', error: String(error.stack ?? error), causes: errorDetails(error).causes, diagnostics, browserErrors, consoleErrors, failedLocalRequests, localPaths: [...new Set(requests)].sort() })
  } finally {
    await context.close()
    await saveJson('results.json', { surface, width, match3d, iPhoneProfile, browser: browser.version(), fixtureSha256, scenarios: scenarioResults })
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

const langAttribute = { pt: 'pt-BR', en: 'en', es: 'es' }
const playRound = /^(Jogar rodada 1|Play round 1|Jugar jornada 1)\b/iu
const liveScoreboard = '.broadcast-pitch:has(.live-dot)'
const liveClock = `${liveScoreboard} .round-label .mono`
const careerSave = '38-0:career-season:v1'
const careerFinal = '.match-card:not(.live):has(.result-word) .score'
const pressChoice = '.career-press-choice'
const interval = { pt: 'INTERVALO', en: 'HALF-TIME', es: 'MEDIO TIEMPO' }
const pauseButton = /Intervalo técnico|Take a break|Pausa táctica/iu
const resumeButton = /Bola rolando|Play on|Que ruede el balón/iu
const shortHandedButton = /Tocar com um a menos|Play a man down|Jugar con uno menos/iu

async function careerState(page) {
  return page.evaluate(({ careerSave, liveScoreboard, liveClock, careerFinal, field, pressChoice }) => {
    const text = selector => document.querySelector(selector)?.textContent?.trim() ?? null
    const press = document.querySelector('.career-press-modal')
    const canvas = document.querySelector(field)
    const raw = localStorage.getItem(careerSave)
    let saved
    try { saved = JSON.parse(raw) } catch { saved = null }
    const history = saved?.season?.history
    return {
      path: location.pathname,
      clock: text(liveClock),
      liveScore: text(`${liveScoreboard} .score`),
      finalScore: text(careerFinal),
      press: Boolean(press?.getClientRects().length),
      pressChoices: press?.querySelectorAll(pressChoice).length ?? 0,
      saved: raw === null ? 'missing' : saved ? 'present' : 'invalid',
      savedMatches: history?.length ?? null,
      savedScore: history?.[0]?.score ?? null,
      campaignSaved: localStorage.getItem('38-0:save') !== null,
      canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
      pitchWhistle: text('.match-pitch-3d-replay-badge[role="status"]'),
      frames: window.qaCareerFrames ?? null,
    }
  }, { careerSave, liveScoreboard, liveClock, careerFinal, field, pressChoice })
}

async function completeCareerMatch(page, language, snap, diagnostics) {
  const playOn = page.getByRole('button', { name: resumeButton })
  const shortHanded = page.getByRole('button', { name: shortHandedButton })
  const running = page.getByRole('button', { name: pauseButton })
  const press = page.locator(pressChoice).first()
  const started = Date.now()
  let lastChange = started
  let lastSample = started
  let previous
  let halftimeObserved = false

  while (Date.now() - started < 300000) {
    const { frames, ...snapshot } = await careerState(page)
    const state = {
      ...snapshot,
      running: await running.isVisible(),
      paused: await playOn.isVisible(),
      injury: await shortHanded.isVisible(),
    }
    const sample = JSON.stringify(state)
    const sampledAt = Date.now()
    const changed = sample !== previous
    if (changed) lastChange = sampledAt
    if (changed || sampledAt - lastSample >= 10000) {
      lastSample = sampledAt
      diagnostics.timeline.push({ elapsedMs: sampledAt - started, ...state, frames })
    }
    previous = sample

    // A post-match press choice can appear before the completed round is persisted.
    if (state.press) {
      diagnostics.step = 'resolve press conference'
      await press.click({ timeout: 10000 })
      await press.waitFor({ state: 'hidden', timeout: 10000 })
      continue
    }
    if (state.finalScore && state.savedMatches === 1 && state.savedScore) {
      return { state, halftimeObserved }
    }
    if (state.paused) {
      if (!halftimeObserved && state.clock === interval[language]) {
        diagnostics.step = 'capture halftime'
        await snap('halftime')
        halftimeObserved = true
      }
      if (state.injury) {
        diagnostics.step = 'resolve forced substitution'
        await shortHanded.click()
      }
      diagnostics.step = 'resume match'
      await playOn.click()
      continue
    }
    diagnostics.step = state.running ? 'wait for live match to finish' : 'wait for final score and save'
    if (Date.now() - lastChange >= 140000) throw new Error(`No progress for 140 seconds: ${JSON.stringify(state)}`)
    await new Promise(resolve => setTimeout(resolve, 700))
  }
  throw new Error('Career match did not complete within 300 seconds')
}

async function assertLocale(page, language) {
  await page.waitForFunction(expected => document.documentElement.lang === expected, langAttribute[language])
}

async function advanceInRadio(page) {
  return page.waitForFunction(selector => {
    const clock = document.querySelector(selector)?.textContent?.trim()
    return /^[1-9]\d?′$/u.test(clock ?? '') && clock
  }, liveClock, { timeout: 60000 }).then(value => value.jsonValue())
}

async function career(page, requests, language, diagnostics) {
  const snap = name => screenshot(page, `${language}-${name}`)
  await page.clock.setFixedTime(new Date('2026-12-07T15:00:00Z'))
  await page.addInitScript(trackFrames => {
    const fillRandom = crypto.getRandomValues.bind(crypto)
    crypto.getRandomValues = array => {
      if (array instanceof Uint32Array && array.length === 1) {
        array[0] = 21
        return array
      }
      return fillRandom(array)
    }
    if (trackFrames) {
      // The 3D scene advances physics by at most 100 ms per animation frame.
      const frames = { count: 0, wallMs: 0, cappedMs: 0 }
      window.qaCareerFrames = frames
      let previousFrame
      function frame(now) {
        if (previousFrame !== undefined) {
          const delta = now - previousFrame
          frames.count += 1
          frames.wallMs += delta
          frames.cappedMs += Math.min(100, delta)
        }
        previousFrame = now
        requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    }
  }, match3d)
  diagnostics.step = 'open Career hub'
  if (width !== 768) {
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    await page.locator(navSelector).click()
    await pathIs(page, '/carreira')
  }
  await page.goto(`${origin}/carreira`, { waitUntil: 'domcontentloaded' })
  await assertLocale(page, language)
  const hub = page.locator('.career-hub')
  await hub.getByRole('heading', { name: localeLabels[language], exact: true }).waitFor()
  await hub.getByLabel(/Nome do técnico|Manager name|Nombre del entrenador/u).fill('QA Manager')
  await hub.getByLabel(/Nome do clube|Club name|Nombre del club/u).fill('QA Fixture FC')
  await hub.getByRole('button', { name: /Assinar contrato e criar clube|Sign contract & create club|Firmar contrato y crear club/u }).click()
  await hub.getByRole('heading', { name: 'QA Fixture FC', exact: true }).waitFor()
  if (width !== 768) assert.equal(await page.locator(navSelector).getAttribute('aria-current'), 'page')
  await snap('hub')
  diagnostics.step = 'open Career draft'
  await hub.getByRole('button', { name: /Montar Elenco|Draft Squad|Armar Plantilla/u }).click()
  await pathIs(page, '/carreira/jogo')
  for (let pick = 1; pick <= 22; pick += 1) {
    diagnostics.step = `draft pick ${pick}`
    const heading = { pt: `Escolha ${pick} de 22`, en: `Pick ${pick} of 22`, es: `Elección ${pick} de 22` }
    await page.getByRole('heading', { name: heading[language], exact: true }).waitFor()
    if (pick === 2) await snap('draft')
    await page.getByRole('button', { name: /Convocar para o elenco|Draft to squad|Sumar a la plantilla/u }).first().click()
  }
  diagnostics.step = 'start Career season'
  await page.getByRole('button', { name: /Ir para o Vestiário e Iniciar Temporada|Enter Locker Room & Start Season|Ir al Vestuario e Iniciar Temporada/u }).click()
  await pathIs(page, '/carreira/jogo')
  await page.getByRole('button', { name: playRound }).click()
  diagnostics.step = 'wait for kickoff'
  if (!match3d) {
    const clock = await advanceInRadio(page)
    await page.locator(`${liveScoreboard} .score`).waitFor()
    assert.equal(await page.locator(field).count(), 0)
    await page.locator(liveScoreboard).scrollIntoViewIfNeeded()
    await snap('radio')
    assert.deepEqual(requests.filter(path => sceneModules.test(path)), [], '3D scene fetched with flag off')
    return { picks: 22, clock, sceneRequests: [], widths: await noOverflow(page) }
  }
  const pitch = page.locator(field).first()
  await pitch.waitFor({ timeout: 30000 })
  await pitch.scrollIntoViewIfNeeded()
  const firstClock = await advanceInRadio(page)
  await snap('kickoff')
  const frame = await pitch.evaluate(canvas => ({ width: canvas.width, height: canvas.height }))
  assert.ok(frame.width > 0 && frame.height > 0, 'Empty canvas dimensions')
  diagnostics.step = 'follow live match'
  const { state, halftimeObserved } = await completeCareerMatch(page, language, snap, diagnostics)
  diagnostics.step = 'verify final score and save'
  const { savedScore: score, finalScore: displayed } = state
  assert.equal(state.campaignSaved, false, 'Career wrote to the ordinary campaign slot')
  assert.equal(displayed, `${score.homeGoals} × ${score.awayGoals}`)
  await page.locator(careerFinal).scrollIntoViewIfNeeded()
  await snap('final')
  const sceneRequests = [...new Set(requests.filter(path => sceneModules.test(path)))].sort()
  assert.ok(sceneRequests.some(path => path.includes('MatchPitch3D')), 'Missing 3D scene request')
  return { picks: 22, seed: 21, firstClock, frame, halftimeObserved, score: displayed, sceneRequests, widths: await noOverflow(page) }
}

async function careerOff(page, requests, openPage, language) {
  for (const route of ['/carreira', '/carreira/jogo']) {
    const direct = route === '/carreira' ? page : await openPage()
    await direct.goto(origin + route, { waitUntil: 'commit' }).catch(error => {
      if (!String(error.message).includes('interrupted by another navigation')) throw error
    })
    await direct.waitForURL(`${origin}/`, { waitUntil: 'domcontentloaded' })
    await assertLocale(direct, language)
    await direct.locator('#root').locator(':scope > *').first().waitFor({ state: 'attached' })
    assert.equal(await direct.locator(`${navSelector}, .career-hub, .career-draft`).count(), 0)
  }
  const featureRequests = [...new Set(requests.filter(path => careerModules.test(path)))].sort()
  assert.deepEqual(featureRequests, [], 'Downloaded a lazy Career module with the flag off')
  await screenshot(page, `${language}-career-off`)
  return { redirects: ['/', '/'], featureRequests, widths: await noOverflow(page) }
}

async function managerGeometry(page, control, withScene) {
  const card = page.locator('.match-card.live.broadcast-edition')
  const measure = locator => locator.evaluate(element => {
    const { left, right, width } = element.getBoundingClientRect()
    return { left, right, width }
  })
  const viewport = (await noOverflow(page)).viewport
  const bounds = {
    card: await measure(card),
    controls: await measure(control),
  }
  if (withScene) {
    bounds.pitch = await measure(card.locator('.match-pitch-3d'))
    bounds.canvas = await measure(card.locator(field))
    bounds.viewerControls = await measure(card.locator('.match-pitch-3d-toggle button').first())
    const cameras = card.locator('.match-pitch-cam-btn')
    assert.equal(await cameras.count(), 2)
    bounds.camera = await measure(cameras.nth(0))
    bounds.hud = await measure(cameras.nth(1))
  }
  for (const [name, box] of Object.entries(bounds)) {
    assert.ok(box.width > 0 && box.left >= -1 && box.right <= viewport + 1,
      `${name} outside ${viewport}px viewport: ${JSON.stringify(box)}`)
    assert.ok(box.left >= bounds.card.left - 1 && box.right <= bounds.card.right + 1,
      `${name} extends beyond card: ${JSON.stringify(bounds)}`)
  }
  return { viewport, ...bounds }
}

async function manager(page, requests, language) {
  await page.goto(`${origin}/play`, { waitUntil: 'domcontentloaded' })
  await assertLocale(page, language)
  await page.getByRole('button', { name: playRound }).click()
  const running = page.getByRole('button', { name: pauseButton })
  const paused = page.getByRole('button', { name: resumeButton })
  const scoreboard = page.locator(liveScoreboard)
  const pitch = page.locator(field)
  const focus = match3d ? pitch : scoreboard
  if (match3d) {
    const show = page.getByRole('button', { name: /^(Mostrar 3D|Show 3D)$/u })
    const hide = page.getByRole('button', { name: /^(Ocultar 3D|Hide 3D)$/u })
    await Promise.any([show.waitFor(), hide.waitFor()])
    if (await show.isVisible()) await show.click()
    await pitch.waitFor({ timeout: 30000 })
  }
  const clock = await advanceInRadio(page)
  await focus.scrollIntoViewIfNeeded()
  const kickoff = await managerGeometry(page, running, match3d)
  await screenshot(page, `${language}-manager-${match3d ? 'kickoff' : 'radio'}`)
  await running.click()
  await page.getByRole('heading', { name: /Jogo parado|Game paused|Juego detenido/iu }).waitFor()
  await paused.waitFor()
  await focus.scrollIntoViewIfNeeded()
  const tacticalPause = await managerGeometry(page, paused, match3d)
  await screenshot(page, `${language}-manager-${match3d ? 'tactical-pause' : 'radio-pause'}`)
  await paused.click()
  const resumedClock = await page.waitForFunction(({ selector, original }) => {
    const value = document.querySelector(selector)?.textContent?.trim()
    return /^[1-9]\d?′$/u.test(value ?? '') && Number.parseInt(value, 10) > original && value
  }, { selector: liveClock, original: Number.parseInt(clock, 10) }, { timeout: 30000 }).then(value => value.jsonValue())
  const sceneRequests = [...new Set(requests.filter(path => sceneModules.test(path)))].sort()
  if (match3d) {
    assert.ok(sceneRequests.some(path => path.includes('MatchPitch3D')), 'Missing 3D scene request')
  } else {
    assert.equal(await pitch.count(), 0)
    assert.deepEqual(sceneRequests, [], 'Downloaded the 3D scene with the flag off')
  }
  return { clock, resumedClock, score: await scoreboard.locator('.score').innerText(), kickoff, tacticalPause, sceneRequests }
}

for (const language of Object.keys(localeLabels)) {
  await scenario('career', { language }, (page, requests, _openPage, diagnostics) => career(page, requests, language, diagnostics))
  if (match3d) {
    await scenario('career-off', { language, enabled: false },
      (page, requests, openPage) => careerOff(page, requests, openPage, language))
  }
  await scenario('manager', { language, campaign: save, legacyShell: true },
    (page, requests) => manager(page, requests, language))
}

await browser.close()
if (scenarioResults.some(result => result.status === 'fail')) process.exitCode = 1
