import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx, walk } from './focus.mjs'
const [side] = process.argv.slice(2)
const out = '<qa-dir>/out/nested'
const save = fs.readFileSync('<qa-dir>/save-wc.json', 'utf8')
const o = await launch({ side, out, name: side, flags: { desktop_shell: false, mobile_web_shell: false } })
await o.ctx.addInitScript((s) => { if (!sessionStorage.getItem('qa-save')) { sessionStorage.setItem('qa-save', '1'); localStorage.setItem('38-0:save', s) } }, save)
const { page } = o; const log = []; const res = { side }
await page.goto(o.base + '/'); await sleep(5000)
await page.locator('.home-continue').first().click(); await sleep(4000)
const accept = page.getByRole('button', { name: /Aceitar convoca/i }).first()
await accept.focus(); await page.keyboard.press('Enter'); await sleep(3000)
const CALL = '.callup-box', CHOICE = '.choice-box'
res.callupOpen = await page.locator(CALL).count()
res.callupInitial = await fx(page, CALL)
res.callupTab = await walk(page, CALL, 'Tab', 6, log, 'callup')
await page.screenshot({ path: `${out}/${side}-callup.png` })
// Find a sticker that asks for a position (several eligible slots).
let found = null
for (let k = 0; k < 40 && !found; k++) {
  const btns = page.locator(`${CALL} .sticker-grid button:not([disabled])`)
  const n = await btns.count(); if (!n) break
  const b = btns.nth(k % n)
  const label = (await b.textContent()).replace(/\s+/g, ' ').trim().slice(0, 30)
  await b.focus(); await page.evaluate(() => { document.activeElement.setAttribute('data-qa-opener', '1') })
  await page.keyboard.press('Enter'); await sleep(700)
  if (await page.locator(CHOICE).count()) found = label
  else await page.evaluate(() => document.querySelector('[data-qa-opener]')?.removeAttribute('data-qa-opener'))
}
res.opener = found
if (found) {
  res.choiceInitial = await fx(page, CHOICE)
  res.choiceTab = await walk(page, CHOICE, 'Tab', 8, log, 'choice')
  await page.screenshot({ path: `${out}/${side}-choice-tab.png` })
  res.choiceSTab = await walk(page, CHOICE, 'Shift+Tab', 8, log, 'choice')
  await page.keyboard.press('Escape'); await sleep(800)
  res.afterEsc = { choice: await page.locator(CHOICE).count(), callup: await page.locator(CALL).count(), focusBack: await page.evaluate(() => document.activeElement?.hasAttribute('data-qa-opener') ?? false), active: await fx(page, CALL) }
  await page.screenshot({ path: `${out}/${side}-after-esc.png` })
  res.callupTabAgain = await walk(page, CALL, 'Tab', 8, log, 'callup-again')
  // Escape again on the call-up draft: it has no close, nothing should happen.
  await page.keyboard.press('Escape'); await sleep(600)
  res.afterEsc2 = { callup: await page.locator(CALL).count() }
}
const r = await finish(o)
res.errors = errors(r.log)
fs.writeFileSync(`${out}/${side}.json`, JSON.stringify({ res, log }, null, 1))
const s = (w) => w && ({ ok: w.ok, n: w.visited.length, visited: w.visited.slice(0, 6), leaks: [...new Set(w.leaks)].slice(0, 4) })
console.log(JSON.stringify({ ...res, callupTab: s(res.callupTab), choiceTab: s(res.choiceTab), choiceSTab: s(res.choiceSTab), callupTabAgain: s(res.callupTabAgain) }, null, 1))
