// Card 2558 (PR #219): real app ClubPicker Escape, inside the favorite club prompt and the account drawer.
// node favesc.mjs <main|pr> <web|mobile> <fav|drawer>
import fs from 'fs'
import { launch, finish, sleep, errors, dismiss } from './lib.mjs'
const [side, shell = 'web', sc = 'fav'] = process.argv.slice(2)
const out = './out/favesc'
const name = `${side}-${shell}-${sc}`
const o = await launch({ side: side + '-web', shell, out, name, signedAs: sc === 'fav' ? 'F' : 'B', flags: sc === 'fav' ? { desktop_shell: false, mobile_web_shell: false } : null })
const { page } = o
const DRAWER = '.overlay-sheet-panel:has(.account-sheet-close)'
const st = () => page.evaluate((D) => {
  const a = document.activeElement
  return {
    active: a === document.body ? 'BODY' : a.tagName + '.' + String(a.className).split(' ')[0] + '|' + (a.getAttribute('role') || a.textContent.trim()).slice(0, 20),
    opener: !!a?.hasAttribute?.('data-qa-opener'),
    list: !!document.querySelector('[role=listbox]'), fav: !!document.querySelector('.favorite-club-box'), drawer: !!document.querySelector(D),
  }
}, DRAWER)
const res = { side, shell, sc, steps: [] }
let n = 0
const rec = async (tag) => { res.steps.push({ tag, ...(await st()) }); await page.screenshot({ path: `${out}/${name}-${++n}-${tag}.png` }) }
await page.goto(o.base + '/'); await sleep(8000)
if (sc === 'drawer') {
  await dismiss(page)
  let b = page.locator('.app-rail-account').filter({ visible: true }).first()
  if (!(await b.count())) { await page.locator('.app-tab', { hasText: 'Perfil' }).filter({ visible: true }).first().click(); await sleep(2000); b = page.locator('[data-account-entry]').filter({ visible: true }).first() }
  await b.focus(); await page.evaluate(() => document.activeElement.setAttribute('data-qa-opener', '1')); await page.keyboard.press('Enter'); await sleep(1500)
}
const field = page.locator('[role=combobox]').filter({ visible: true }).first()
await field.scrollIntoViewIfNeeded(); await field.focus(); await page.keyboard.press('Control+a'); await page.keyboard.type('Fla', { delay: 50 }); await sleep(400)
await rec('typed')
await page.keyboard.press('Escape'); await sleep(500); await rec('esc1')
await page.keyboard.press('Escape'); await sleep(800); await rec('esc2')
const r = await finish(o)
res.errors = errors(r.log)
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
for (const s of res.steps) console.log(s.tag.padEnd(6), 'list', s.list, 'fav', s.fav, 'drawer', s.drawer, 'active', s.active, 'opener', s.opener)
console.log('errors', JSON.stringify(res.errors))
