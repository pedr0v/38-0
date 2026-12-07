import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { publicEvidence, scoreChanges } from './validate-evidence.mjs'

const output = resolve('/output')
const origin = 'http://127.0.0.1:55421'
const fixture = await readFile('/capture/fixture.json', 'utf8')
const save = JSON.parse(fixture)
const evidence = publicEvidence(fixture)
for (let attempt = 0; ; attempt++) {
  const ready = await fetch(origin, { signal: AbortSignal.timeout(1500) }).then(r => r.ok).catch(() => false)
  if (ready) break
  assert.ok(attempt < 59, 'Vite did not become ready')
  await new Promise(resolve => setTimeout(resolve, 1000))
}
let browser
try {
  let browserErrorCount = 0
  browser = await chromium.launch({
    args: ['--disable-background-networking', '--proxy-server=http://127.0.0.1:9',
      '--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1080 }, locale: 'en-US', colorScheme: 'dark', serviceWorkers: 'block',
    recordVideo: { dir: '/tmp', size: { width: 1440, height: 1080 } },
  })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.fulfill({ status: 204 }))
  await context.routeWebSocket(url => url.host !== new URL(origin).host, socket => socket.close())
  await context.addInitScript(save => {
    localStorage.setItem('38-0:lang', 'en')
    localStorage.setItem('38-0:theme', 'dark')
    localStorage.setItem('38-0:flags:v2', JSON.stringify({
      v: 1, at: Date.now(), asked: Date.now(), flags: { mobile_web_shell: false, desktop_shell: false },
    }))
    localStorage.setItem('38-0:save', JSON.stringify(save))
  }, save)
  const page = await context.newPage()
  page.on('pageerror', () => { browserErrorCount++ })
  page.on('console', message => { if (message.type() === 'error') browserErrorCount++ })
  const video = page.video()
  try {
    await page.goto(origin + '/play', { waitUntil: 'domcontentloaded' })
    const speed = (await page.locator('.speed-row .chip.active').first().innerText()).trim()
    assert.match(speed, /normal/i)
    await page.evaluate(() => {
      window.qaScoreChanges = []
      new MutationObserver(() => {
        const live = document.querySelector('.broadcast-pitch:has(.live-dot)')
        const score = live?.querySelector('.score')?.textContent
        const clock = live?.querySelector('.round-label .mono')?.textContent
        const last = window.qaScoreChanges.at(-1)
        if (score && (!last || last.score !== score)) window.qaScoreChanges.push({ score, clock })
      }).observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    await page.getByRole('button', { name: /^Play round 1/i }).click()
    const pitch = page.locator(process.env.QA_REFERENCE === '1'
      ? '.match-pitch-3d-canvas canvas' : '.manager-match-pitch canvas').first()
    await pitch.waitFor()
    await pitch.scrollIntoViewIfNeeded()
    const resume = page.getByRole('button', { name: /Play on/i })
    await resume.waitFor({ timeout: 90000 })
    assert.match(await page.locator('body').innerText(), /HALF-TIME/i)
    await resume.click()
    await page.locator('.broadcast-pitch:has(.live-dot)').evaluate(element => {
      element.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('38-0:save'))?.season.history.length === 1, null, { timeout: 90000 })
    // The app controls its browser state. Compare only the required fields with
    // the pinned fixture expectations, then write fresh metadata from constants.
    const finish = await page.evaluate(() => {
      const match = JSON.parse(localStorage.getItem('38-0:save')).season.history[0]
      return {
        score: [match.score.homeGoals, match.score.awayGoals],
        goals: match.events.map(goal => [goal.team, goal.minute]),
        changes: window.qaScoreChanges.map(({ score, clock }) => ({ score, clock })),
      }
    })
    const scoreOnScreen = (await page.locator('.broadcast-pitch .score, .match-card .score').first().innerText().catch(() => '')).trim()
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    if (video) await new Promise(resolve => setTimeout(resolve, 1600))
    assert.deepEqual(finish.score, evidence.finalScore)
    assert.deepEqual(finish.goals, evidence.goalMinutes.map(minute => ['opp', minute]))
    assert.deepEqual(finish.changes, scoreChanges)
    assert.equal(scoreOnScreen, '0 × 5')
    assert.equal(browserErrorCount, 0, 'Browser logged errors')
    await writeFile(resolve(output, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n')
  } finally {
    await context.close()
    if (video) await video.saveAs(resolve(output, 'manager-solo.webm'))
  }
} finally {
  await browser?.close()
}
