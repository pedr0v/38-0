// Card 2539 (PR #215): FavoriteClubModal, backdrop press with the focus in the club field and on "Passar".
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = '<qa>/out/favorite'
const name = `${side}-${shell}` + (process.env.BR ? '-' + process.env.BR : '')
const o = await launch({ side: side + '-web', shell, out, name, signedAs: 'F', flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'; const BOX = '.favorite-club-box'; const IN = '.favorite-club-box input'
await page.goto(o.base + '/'); await sleep(8000)
await page.evaluate(() => { window.__fl = []; const d = (e) => e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0]; document.addEventListener('focusin', (e) => window.__fl.push('in:' + d(e.target)), true); document.addEventListener('focusout', (e) => window.__fl.push('out:' + d(e.target)), true) })
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const st = async () => ({ ...(await fx(page, BOX)), modal: await page.locator(BOX).count(), value: await page.locator(IN).first().inputValue().catch(() => null) })
const res = { side, shell, visible: await page.locator('[data-testid=favorite-club-overlay]').isVisible(), initial: await st(), steps: [] }
const step = async (tag, fn) => { await page.evaluate(() => { window.__fl.length = 0 }); const r = await fn(); await sleep(500); res.steps.push({ tag, ...(r || {}), after: await st(), focusLog: await page.evaluate(() => window.__fl.join(' ')) }); await page.screenshot({ path: `${out}/${name}-${res.steps.length}-${tag}.png` }) }
await step('type-fla', async () => { await page.keyboard.type('Fla', { delay: 60 }) })
await step('backdrop-corner', async () => { await press(6, o.h - 6) })
await step('type-after-backdrop', async () => { await page.keyboard.type('m', { delay: 60 }) })
await step('backdrop-top', async () => { await press(o.w / 2, 4) })
await step('backdrop-side', async () => { await press(4, o.h / 2) })
await step('focus-skip', async () => { await page.locator('.favorite-club-skip').first().focus() })
await step('backdrop-on-skip', async () => { await press(6, o.h - 6) })
await step('inside-lead-text', async () => { const b = await page.locator('.favorite-club-lead').first().boundingBox(); await press(b.x + 20, b.y + 6) })
await step('backdrop-after-text', async () => { await press(6, o.h - 6) })
await step('inside-input-press', async () => { const b = await page.locator(IN).first().boundingBox(); await press(b.x + 20, b.y + b.height / 2) })
await step('tab-after', async () => { await page.keyboard.press('Tab'); await sleep(150) })
const r = await finish(o)
res.errors = errors(r.log)
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
console.log('visible', res.visible, 'initial', JSON.stringify(res.initial))
for (const s of res.steps) console.log(s.tag.padEnd(20), 'modal', s.after.modal, 'inside', s.after.inside, 'body', s.after.body, 'el', s.after.el.slice(0, 40).padEnd(40), 'val', s.after.value, '|', s.focusLog.slice(0, 90))
console.log('errors', JSON.stringify(res.errors))
