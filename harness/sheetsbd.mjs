// Card 2539 (PR #215): #213 sheets closed from the backdrop (and Escape), main vs PR.
// node sheetsbd.mjs <main|pr> <web|mobile> <ficha|drawer|legal|confirm>
import fs from 'fs'
import { launch, finish, sleep, errors, dismiss } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web', sc = 'ficha'] = process.argv.slice(2)
const out = '<qa>/out/sheets'
const name = `${side}-${shell}-${sc}`
const native = sc === 'legal'
const o = await launch({ side: side + (native ? '-native' : '-web'), shell, out, name, signedAs: sc === 'legal' ? null : 'B', flags: sc === 'ficha' ? { desktop_shell: false, mobile_web_shell: false } : null })
const { page } = o; const T = shell !== 'web'
const DRAWER = '.overlay-sheet-panel:has(.account-sheet-close)', LEGAL = '.account-legal-panel', FICHA = '.home-config-sheet', TOP = '.overlay-sheet-panel.confirm-sheet'
const mark = () => page.evaluate(() => { document.querySelectorAll('[data-qa-opener]').forEach((e) => e.removeAttribute('data-qa-opener')); document.activeElement?.setAttribute('data-qa-opener', '1') })
const isOpener = () => page.evaluate(() => document.activeElement?.hasAttribute('data-qa-opener') ?? false)
const shot = (s) => page.screenshot({ path: `${out}/${name}-${s}.png` })
const counts = async () => ({ drawer: await page.locator(DRAWER).count(), legal: await page.locator(LEGAL).count(), ficha: await page.locator(FICHA).count(), confirm: await page.locator(TOP).count() })
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
// A point whose topmost node is the top-most backdrop.
const backdropPoint = () => page.evaluate(() => {
  const bds = [...document.querySelectorAll('[data-testid=overlay-sheet-backdrop]')]; const bd = bds.at(-1)
  if (!bd) { const f = document.querySelector('.home-config-sheet'); if (!f) return null; for (const [x, y] of [[innerWidth / 2, 8], [8, 8]]) { const e = document.elementFromPoint(x, y); if (e && !f.contains(e)) return { x, y, outside: e.tagName + '.' + String(e.className).slice(0, 30) } } return null }
  for (const [x, y] of [[8, 8], [innerWidth - 8, 8], [8, innerHeight - 8], [innerWidth / 2, 12], [8, innerHeight / 2]]) { const e = document.elementFromPoint(x, y); if (e === bd) return { x, y } }
  return null
})
await page.goto(o.base + '/'); await sleep(7000); await dismiss(page)
async function openDrawer() {
  let b = page.locator('.app-rail-account').filter({ visible: true }).first()
  if (!(await b.count())) { await page.locator('.app-tab', { hasText: 'Perfil' }).filter({ visible: true }).first().click(); await sleep(2000); b = page.locator('[data-account-entry]').filter({ visible: true }).first() }
  await b.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(1500)
}
async function open() {
  if (sc === 'ficha') { const c = page.locator('.h1a-ficha-chips button').first(); await c.scrollIntoViewIfNeeded(); await c.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(900) }
  if (sc === 'drawer') await openDrawer()
  if (sc === 'confirm') { await openDrawer(); const d = page.locator(`${DRAWER} .account-foot-delete`); await d.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(1200) }
  if (sc === 'legal') { await openDrawer(); const l = page.locator(`${DRAWER} a`, { hasText: /^Termos$/ }).first(); await l.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(2500) }
}
const res = { side, shell, sc, runs: [] }
for (const how of ['backdrop', 'escape']) {
  await open()
  const before = await counts(); const opener = await page.evaluate(() => document.querySelector('[data-qa-opener]')?.className?.toString().slice(0, 40))
  await shot(how + '-open')
  let pt = null
  if (how === 'backdrop') { pt = await backdropPoint(); if (pt) await press(pt.x, pt.y) } else await page.keyboard.press('Escape')
  await sleep(1000)
  const after = await counts()
  res.runs.push({ how, opener, before, pt, after, focusBack: await isOpener(), active: (await fx(page, null)).el })
  await shot(how + '-after')
  for (let i = 0; i < 3 && Object.values(await counts()).some(Boolean); i++) { await page.keyboard.press('Escape'); await sleep(700) }
}
const r = await finish(o)
res.errors = errors(r.log)
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
for (const x of res.runs) console.log(x.how.padEnd(9), 'opener', x.opener, 'before', JSON.stringify(x.before), 'pt', JSON.stringify(x.pt), 'after', JSON.stringify(x.after), 'focusBack', x.focusBack, 'active', x.active)
console.log('errors', JSON.stringify(res.errors))
