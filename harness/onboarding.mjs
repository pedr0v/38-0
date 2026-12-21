import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx, walk, ring } from './focus.mjs'
const [side, stage = 'intro', W = '390'] = process.argv.slice(2)
const out = '<qa-dir>/out/onboarding'
const name = `${side}-${stage}-${W}`
const o = await launch({ side, shell: 'mobile', w: +W, h: W === '360' ? 780 : 844, out, name, flags: { onboarding_v1: true } })
const { page } = o; const log = []; const res = { side, stage, W, steps: {} }
if (stage === 'invite') await o.ctx.addInitScript(() => { if (!sessionStorage.getItem('qa-onb')) { sessionStorage.setItem('qa-onb', '1'); localStorage.setItem('38-0:onboarding:v1', JSON.stringify({ v: 1, stage: 'invite', at: Date.now() })) } })
await page.goto(o.base + '/'); await sleep(9000)
const ONB = stage === 'intro' ? '.onb-intro' : '.onb-invite'
const SHEET = '[role=dialog][aria-modal=true]:not(.onb)'
res.initial = await fx(page, ONB); res.ring = await ring(page)
await page.screenshot({ path: `${out}/${name}-initial.png` })
const slides = stage === 'intro' ? 3 : 1
for (let s = 0; s < slides; s++) {
  if (s > 0) { await page.locator(`${ONB} .onb-primary`).focus(); await page.keyboard.press('Enter'); await sleep(700) }
  const st = { cur: await page.evaluate(() => [...document.querySelectorAll('.onb-slide')].findIndex((e) => !e.hasAttribute('inert'))) }
  st.tab = await walk(page, ONB, 'Tab', 8, log, `slide${s}`)
  await page.screenshot({ path: `${out}/${name}-slide${s}-tab.png` })
  st.stab = await walk(page, ONB, 'Shift+Tab', 8, log, `slide${s}`)
  res.steps['slide' + s] = st
}
// Account sheet over the flow, opened by keyboard.
const opener = stage === 'intro' ? `${ONB} .onb-secondary` : `${ONB} .onb-primary`
await page.locator(opener).focus(); res.openerEl = (await fx(page, ONB)).el
await page.keyboard.press('Enter'); await sleep(2500)
const sh = {}
sh.open = await fx(page, SHEET)
sh.onbBehind = await page.evaluate((s) => document.querySelector(s)?.classList.contains('is-behind'), ONB)
sh.tab = await walk(page, SHEET, 'Tab', 12, log, 'sheet')
await page.screenshot({ path: `${out}/${name}-sheet-tab.png` })
sh.stab = await walk(page, SHEET, 'Shift+Tab', 12, log, 'sheet')
await page.keyboard.press('Escape'); await sleep(1200)
sh.afterEsc = { sheetOpen: await page.locator(SHEET).count(), onbOpen: await page.locator(ONB).count(), active: await fx(page, ONB) }
sh.focusBack = await page.evaluate((s) => document.activeElement === document.querySelector(s), opener)
sh.tabAgain = await walk(page, ONB, 'Tab', 8, log, 'after-sheet')
sh.stabAgain = await walk(page, ONB, 'Shift+Tab', 8, log, 'after-sheet')
await page.screenshot({ path: `${out}/${name}-after-sheet.png` })
res.steps.sheet = sh
const r = await finish(o)
res.errors = errors(r.log); res.blocked = [...new Set(r.blocked)].length
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify({ res, log }, null, 1))
const short = (w) => w && ({ ok: w.ok, visited: w.visited, leaks: [...new Set(w.leaks)] })
console.log(JSON.stringify({ ...res, steps: Object.fromEntries(Object.entries(res.steps).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([a, b]) => [a, b && b.visited ? short(b) : b]))])) }, null, 1))
