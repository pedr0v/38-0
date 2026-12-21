// Card 2569 (PR #220): nested DialogOverlays in the app (World Cup call-up -> position chooser).
// With the chooser on top: Tab x6 / Shift+Tab x6, press on its text; the call-up below never takes the focus;
// Escape closes only the chooser and the focus goes back to the sticker.
// node nested220.mjs <main|pr> <web|mobile>   (BR=webkit for WebKit)
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = '<qa-dir>/out/nested'
const br = process.env.BR || 'chromium'
const name = `${side}-${shell}-${br}`
const save = fs.readFileSync('<qa-dir>/save-wc.json', 'utf8')
const o = await launch({ side: side + '-web', shell, out, name, flags: { desktop_shell: false, mobile_web_shell: false } })
await o.ctx.addInitScript((s) => { if (!sessionStorage.getItem('qa-save')) { sessionStorage.setItem('qa-save', '1'); localStorage.setItem('38-0:save', s) } }, save)
const { page } = o; const T = shell !== 'web'; const res = { side, shell, br }
await page.goto(o.base + '/'); await sleep(5000)
await page.locator('.home-continue').first().click(); await sleep(4000)
const accept = page.getByRole('button', { name: /Aceitar convoca/i }).first()
await accept.focus(); await page.keyboard.press('Enter'); await sleep(3000)
const CALL = '.callup-box', CHOICE = '.choice-box'
await page.evaluate(() => {
  window.__fl = []; const d = (e) => e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0]
  document.addEventListener('focusin', (e) => window.__fl.push('in:' + d(e.target)), true)
  const tag = document.createElement('div')
  tag.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:2147483647;background:#000c;color:#fff;font:12px monospace;padding:4px 8px;border-radius:5px;pointer-events:none;max-width:90vw;white-space:nowrap;overflow:hidden'
  document.documentElement.appendChild(tag)
  setInterval(() => { const c = document.querySelector('.choice-box'), u = document.querySelector('.callup-box'); const a = document.activeElement; tag.textContent = 'activeElement: ' + d(a) + ' | ' + (c ? 'chooser on top, in chooser ' + c.contains(a) : u ? 'call-up, in call-up ' + u.contains(a) : 'none') }, 80)
})
res.callupOpen = await page.locator(CALL).count()
const st = async () => ({ ...(await fx(page, CHOICE)), inCallup: await page.evaluate((s) => !!document.querySelector(s)?.contains(document.activeElement), CALL), opener: await page.evaluate(() => document.activeElement?.hasAttribute('data-qa-opener') ?? false), choice: await page.locator(CHOICE).count(), callup: await page.locator(CALL).count() })
const keys = async (key, k) => { const seq = []; for (let i = 0; i < k; i++) { await page.keyboard.press(key); await sleep(250); const s = await st(); seq.push(s.el + (s.inside ? '' : s.inCallup ? ' [CALLUP]' : ' [OUT]') + (s.body ? ' [BODY]' : '')) } return seq }
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
let n = 0
const shot = (tag) => page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, '0')}-${tag}.png` })
let found = null
for (let k = 0; k < 40 && !found; k++) {
  const btns = page.locator(`${CALL} .sticker-grid button:not([disabled])`)
  const cnt = await btns.count(); if (!cnt) break
  const b = btns.nth(k % cnt)
  const label = (await b.textContent()).replace(/\s+/g, ' ').trim().slice(0, 30)
  await b.focus(); await page.evaluate(() => { document.activeElement.setAttribute('data-qa-opener', '1') })
  await page.keyboard.press('Enter'); await sleep(700)
  if (await page.locator(CHOICE).count()) found = label
  else await page.evaluate(() => document.querySelector('[data-qa-opener]')?.removeAttribute('data-qa-opener'))
}
res.opener = found
if (found) {
  res.choiceOpened = await st(); await shot('choice-open')
  res.tab6 = await keys('Tab', 6)
  res.stab6 = await keys('Shift+Tab', 6); await shot('choice-tabs')
  const txt = page.locator(`${CHOICE} h2, ${CHOICE} h3, ${CHOICE} p`).first()
  if (await txt.count()) { const b = await txt.boundingBox(); await press(b.x + Math.min(b.width / 2, 40), b.y + b.height / 2); await sleep(500); res.afterText = await st(); await shot('choice-text') }
  await page.keyboard.press('Tab'); await sleep(250); res.tabAfterText = await st()
  res.panels = await page.evaluate(() => [...document.querySelectorAll('.callup-box, .choice-box')].map((p) => ({ cls: String(p.className).slice(0, 30), tabindex: p.getAttribute('tabindex') })))
  await page.keyboard.press('Escape'); await sleep(900); res.afterEscape = await st(); await shot('after-escape')
  res.callupTab = await keys('Tab', 4)
}
res.focusLog = await page.evaluate(() => window.__fl.join(' '))
const r = await finish(o)
res.errors = errors(r.log); res.unhandled = r.qa?.unhandled
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
const j = (x) => JSON.stringify(x); const e = (s) => s ? `${s.el} inChooser=${s.inside} inCallup=${s.inCallup} body=${s.body} chooser=${s.choice} callup=${s.callup} opener=${s.opener}` : '-'
console.log(name, 'callup', res.callupOpen, 'opener', j(res.opener))
console.log(' opened ', e(res.choiceOpened))
console.log(' tab x6 ', j(res.tab6)); console.log(' stab x6', j(res.stab6))
console.log(' text   ', e(res.afterText), '| tab', e(res.tabAfterText))
console.log(' panels ', j(res.panels))
console.log(' escape ', e(res.afterEscape)); console.log(' callup tab', j(res.callupTab))
console.log(' errors', j(res.errors), 'unhandled', j(res.unhandled))
