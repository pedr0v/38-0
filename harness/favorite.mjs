import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx, walk } from './focus.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = '<qa-dir>/out/favorite'
const name = `${side}-${shell}`
const o = await launch({ side, shell, out, name, signedAs: 'F', flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const log = []; const res = { side, shell }
await page.goto(o.base + '/'); await sleep(8000)
const BOX = '.favorite-club-box'
res.visible = await page.locator('[data-testid=favorite-club-overlay]').isVisible()
res.initial = await fx(page, BOX)
await page.screenshot({ path: `${out}/${name}-initial.png` })
res.tab = await walk(page, BOX, 'Tab', 8, log, 'tab')
await page.screenshot({ path: `${out}/${name}-tab.png` })
res.stab = await walk(page, BOX, 'Shift+Tab', 8, log, 'stab')
await page.keyboard.press('Escape'); await sleep(800)
res.afterEsc = await page.locator(BOX).count()
if (shell === 'web') await page.mouse.click(6, o.h - 6); else await page.touchscreen.tap(6, o.h - 6)
await sleep(800)
res.afterBackdrop = await page.locator(BOX).count()
res.afterBackdropFocus = await fx(page, BOX)
res.tabAfter = await walk(page, BOX, 'Tab', 6, log, 'tab-after-backdrop')
await page.screenshot({ path: `${out}/${name}-after.png` })
const r = await finish(o)
res.errors = errors(r.log); res.profiles = r.profiles.length
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify({ res, log }, null, 1))
const s = (w) => ({ ok: w.ok, visited: w.visited, leaks: [...new Set(w.leaks)].slice(0, 4) })
console.log(JSON.stringify({ ...res, tab: s(res.tab), stab: s(res.stab), tabAfter: s(res.tabAfter) }, null, 1))
