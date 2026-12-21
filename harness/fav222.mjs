// Card 2584 (PR #222): FavoriteClubModal, a press on the prompt text keeps typing in the club field.
// Every step logs document.activeElement, the field value, whether the club list is open and the selection.
// node fav222.mjs <main|pr> <web|mobile>   (BR=webkit for WebKit). web = mouse click at 1366, mobile = touch tap at 390.
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = '<qa-dir>/out/favorite'
const br = process.env.BR || 'chromium'
const name = `${side}-${shell}-${br}`
const o = await launch({ side: side + '-web', shell, out, name, signedAs: 'F', flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'
const BOX = '.favorite-club-box'; const IN = '.favorite-club-box input'
await page.goto(o.base + '/'); await sleep(8000)
await page.evaluate(() => {
  window.__fl = []; const d = (e) => !e ? 'null' : e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0]
  document.addEventListener('focusin', (e) => window.__fl.push('in:' + d(e.target)), true)
  const tag = document.createElement('div'); tag.id = 'qa-focus-tag'
  tag.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:2147483647;background:#000c;color:#fff;font:12px monospace;padding:4px 8px;border-radius:5px;pointer-events:none;max-width:94vw;white-space:nowrap;overflow:hidden'
  document.documentElement.appendChild(tag)
  setInterval(() => {
    const b = document.querySelector('.favorite-club-box'); const i = document.querySelector('.favorite-club-box input')
    tag.textContent = 'active: ' + d(document.activeElement) + ' | field "' + (i ? i.value : '-') + '" | list ' + (document.querySelector('.favorite-club-box [role=listbox]') ? 'open' : 'closed') + ' | modal ' + (b ? 'open' : 'closed')
  }, 80)
})
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const pressEl = async (sel, dx = 20) => { const b = await page.locator(sel).first().boundingBox(); await press(b.x + Math.min(dx, b.width / 2), b.y + Math.min(8, b.height / 2)) }
const st = async () => ({
  ...(await fx(page, BOX)),
  field: await page.evaluate(() => document.activeElement === document.querySelector('.favorite-club-box input')),
  value: await page.locator(IN).first().inputValue().catch(() => null),
  list: await page.locator(`${BOX} [role=listbox]`).isVisible().catch(() => false),
  sel: await page.evaluate(() => String(window.getSelection())),
  modal: await page.locator('[data-testid=favorite-club-overlay]').isVisible().catch(() => false),
})
let n = 0
const shot = (tag) => page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, '0')}-${tag}.png` })
const res = { side, shell, br, steps: [] }
const step = async (tag, s = null) => { const v = s || await st(); res.steps.push({ tag, ...v }); return v }
const heard0 = await page.evaluate(() => window.__qa.heard.length)
await step('initial')
// 1. Into the field, type, then a press on the lead text and more typing.
await pressEl(IN); await sleep(300); await page.keyboard.type('Fla', { delay: 60 }); await sleep(300); await step('type Fla'); await shot('typed')
await pressEl('.favorite-club-lead', 40); await sleep(500); await step('press lead'); await shot('lead')
await page.keyboard.type('m', { delay: 60 }); await sleep(300); await step('type m')
// 2. A press on the title.
await pressEl('#favorite-club-title', 40); await sleep(500); await step('press title')
await page.keyboard.type('e', { delay: 60 }); await sleep(300); await step('type e'); await shot('title')
// 3. Kicker and note (other text of the panel).
await pressEl('.favorite-club-kicker', 30); await sleep(400); await step('press kicker')
await pressEl('.favorite-club-note', 30); await sleep(400); await step('press note')
await page.keyboard.type('n', { delay: 60 }); await sleep(300); await step('type n'); await shot('note')
// 4. Escape: the list closes, the prompt stays; a second Escape is held.
await page.locator(IN).first().focus(); await sleep(200)
await page.keyboard.press('Escape'); await sleep(300); await step('Escape 1'); await shot('esc1')
await page.keyboard.press('Escape'); await sleep(300); await step('Escape 2')
// 5. From "Passar": Tab to it, then a press on the lead text.
let k = 0; for (; k < 8; k++) { if (await page.evaluate(() => document.activeElement?.classList.contains('favorite-club-skip'))) break; await page.keyboard.press('Tab'); await sleep(200) }
await step(`Tab x${k} to Passar`); await shot('onskip')
await pressEl('.favorite-club-lead', 40); await sleep(500); await step('press lead from Passar'); await shot('lead-from-skip')
await page.keyboard.type('g', { delay: 60 }); await sleep(300); await step('type g')
await page.keyboard.press('Tab'); await sleep(200); await page.keyboard.press('Tab'); await sleep(200); await step('Tab x2 (Passar?)')
await pressEl('#favorite-club-title', 40); await sleep(500); await step('press title from Passar')
// 6. A press on the field label: the browser's own label behavior.
await page.locator(IN).first().focus(); await page.keyboard.press('Tab'); await sleep(200); await step('Tab off field')
await pressEl('.favorite-club-box .club-picker-field > span', 20); await sleep(400); await step('press label'); await shot('label')
// 7. Tab x6 / Shift+Tab x6 from the field stay in the prompt.
const walk = async (key) => { const seq = []; await page.locator(IN).first().focus(); await sleep(150); for (let i = 0; i < 6; i++) { await page.keyboard.press(key); await sleep(220); const s = await st(); seq.push(s.el.split('|')[0] + (s.inside ? '' : ' [OUT]') + (s.body ? ' [BODY]' : '')) } return seq }
res.tab6 = await walk('Tab'); res.stab6 = await walk('Shift+Tab')
// 8. Review note 3: a held press on the text (drag and double click) no longer selects text; an open list stays open.
await page.locator(IN).first().focus(); await page.keyboard.press('End'); await page.keyboard.type('o', { delay: 40 }); await sleep(300)
const listBefore = await st()
if (!T) {
  const b = await page.locator('.favorite-club-lead').first().boundingBox()
  await page.mouse.move(b.x + 4, b.y + 8); await page.mouse.down(); await page.mouse.move(b.x + b.width - 10, b.y + b.height - 6, { steps: 8 }); await page.mouse.up(); await sleep(400)
  await step('drag over lead'); await shot('drag')
  await page.mouse.dblclick(b.x + 60, b.y + 8); await sleep(400); await step('dblclick lead')
  const t = await page.locator('#favorite-club-title').first().boundingBox()
  await page.mouse.dblclick(t.x + 40, t.y + t.height / 2); await sleep(400); await step('dblclick title')
} else {
  // A long press on the lead text (touch held 700 ms).
  const b = await page.locator('.favorite-club-lead').first().boundingBox()
  const cdp = br === 'chromium' ? await page.context().newCDPSession(page) : null
  if (cdp) {
    const p = { x: b.x + 60, y: b.y + 8 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [p] }); await sleep(700)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(400); await step('long press lead (CDP)')
  }
}
res.listBefore = { list: listBefore.list, value: listBefore.value }
await pressEl('.favorite-club-lead', 40); await sleep(400); await step('press lead with list open'); await shot('list-after-lead')
// 9. A press on the backdrop (#215/#219): the focus stays where it was.
await page.locator(IN).first().focus(); await sleep(150)
await press(8, Math.round(o.h / 2)); await sleep(400); await step('press backdrop'); await shot('backdrop')
res.heard = (await page.evaluate(() => window.__qa.heard)).slice(heard0)
// 10. "Passar" goes to the browser and closes the prompt (list closed first: it covers the button).
await page.locator(IN).first().focus(); await page.keyboard.press('Escape'); await sleep(300)
await pressEl('.favorite-club-skip', 10); await sleep(800); await step('press Passar'); await shot('skip')
res.focusLog = await page.evaluate(() => window.__fl.join(' '))
const r = await finish(o)
res.errors = errors(r.log); res.unhandled = r.qa?.unhandled; res.blocked = [...new Set(r.blocked)]
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
console.log(name)
for (const s of res.steps) console.log(' ', s.tag.padEnd(26), (s.field ? 'FIELD' : s.el.slice(0, 40)).padEnd(40), 'val=' + JSON.stringify(s.value), 'list=' + s.list, 'modal=' + s.modal, s.sel ? 'sel=' + JSON.stringify(s.sel.slice(0, 30)) : '', s.inside ? '' : '[OUT]')
console.log('  tab6 ', JSON.stringify(res.tab6)); console.log('  stab6', JSON.stringify(res.stab6))
console.log('  heard', JSON.stringify(res.heard), 'errors', JSON.stringify(res.errors), 'unhandled', JSON.stringify(res.unhandled))
