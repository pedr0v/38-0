import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx, walk } from './focus.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = '<qa>/out/nested'
const save = fs.readFileSync('<qa>/save-wc.json', 'utf8')
const o = await launch({ side: side + '-web', shell, out, name: side + '-' + shell, flags: { desktop_shell: false, mobile_web_shell: false } })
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
const press = async (x, y) => { if (shell !== 'web') await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const bdPoint = (sel) => page.evaluate((sel) => { const p = document.querySelector(sel); const ov = p?.parentElement; for (const [x, y] of [[6, innerHeight - 6], [6, 6], [innerWidth - 6, innerHeight - 6], [innerWidth / 2, 4]]) { if (document.elementFromPoint(x, y) === ov) return { x, y } } return null }, sel)
if (found) {
  // The position chooser (top dialog) closed from its backdrop: back to the sticker that opened it.
  res.choiceOpen = await page.locator(CHOICE).count()
  const pt = await bdPoint(CHOICE); res.choicePt = pt
  if (pt) await press(pt.x, pt.y); await sleep(800)
  res.afterChoiceBackdrop = { choice: await page.locator(CHOICE).count(), callup: await page.locator(CALL).count(), focusBack: await page.evaluate(() => document.activeElement?.hasAttribute('data-qa-opener') ?? false), active: await fx(page, CALL) }
  await page.screenshot({ path: `${out}/${side}-${shell}-after-choice-backdrop.png` })
  // The call-up draft has closeOnBackdrop false: a press on its backdrop keeps it open and keeps the focus on the sticker.
  await page.locator('[data-qa-opener]').first().focus().catch(() => {})
  const pt2 = await bdPoint(CALL); res.callupPt = pt2
  if (pt2) await press(pt2.x, pt2.y); await sleep(800)
  res.afterCallupBackdrop = { callup: await page.locator(CALL).count(), focusOnSticker: await page.evaluate(() => document.activeElement?.hasAttribute('data-qa-opener') ?? false), active: await fx(page, CALL) }
  await page.screenshot({ path: `${out}/${side}-${shell}-after-callup-backdrop.png` })
  res.tabAfter = await walk(page, CALL, 'Tab', 6, log, 'callup-after-backdrop')
}
const r = await finish(o)
res.errors = errors(r.log)
fs.writeFileSync(`${out}/${side}-${shell}.json`, JSON.stringify({ res, log }, null, 1))
const s = (w) => w && ({ ok: w.ok, n: w.visited.length, visited: w.visited.slice(0, 6), leaks: [...new Set(w.leaks)].slice(0, 4) })
console.log(JSON.stringify({ ...res, callupTab: s(res.callupTab), tabAfter: s(res.tabAfter) }, null, 1))
