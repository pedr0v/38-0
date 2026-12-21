// Common DialogOverlay on the dev server (StrictMode): FreeDraftEntry from the classic Home button.
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx, walk } from './focus.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = '<qa-dir>/out/dialog'
const o = await launch({ side, shell, out, name: `${side}-${shell}`, flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const log = []; const res = { side, shell, steps: [] }
await page.goto(o.base + '/'); await sleep(5000)
const OPEN = '.h1a-free-draft', DLG = '.choice-box.free-draft-entry'
async function openIt(tag) {
  await page.locator(OPEN).first().focus(); await sleep(150)
  const before = await fx(page, DLG)
  await page.keyboard.press('Enter'); await sleep(700)
  const after = await fx(page, DLG)
  return { tag, opener: before.el, initial: after }
}
for (const how of ['escape', 'backdrop', 'close']) {
  const s = await openIt(how)
  s.tab = await walk(page, DLG, 'Tab', 10, log, how)
  s.stab = await walk(page, DLG, 'Shift+Tab', 10, log, how)
  await page.screenshot({ path: `${out}/${side}-${shell}-${how}-open.png` })
  if (how === 'escape') await page.keyboard.press('Escape')
  if (how === 'backdrop') await page.mouse.click(8, o.h - 8)
  if (how === 'close') { await page.locator('.fde-close').first().focus(); await page.keyboard.press('Enter') }
  await sleep(700)
  s.afterClose = await fx(page, DLG)
  s.focusBackToOpener = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), OPEN)
  await page.screenshot({ path: `${out}/${side}-${shell}-${how}-closed.png` })
  res.steps.push(s)
}
const r = await finish(o)
res.errors = errors(r.log)
fs.writeFileSync(`${out}/${side}-${shell}.json`, JSON.stringify({ res, log }, null, 1))
console.log(JSON.stringify(res, null, 1))
