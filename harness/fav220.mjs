// Card 2569 (PR #220): FavoriteClubModal. Tab x6 / Shift+Tab x6 from the club field, press on its text, typing goes on.
// node fav220.mjs <main|pr> <web|mobile>   (BR=webkit for WebKit)
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = '<qa-dir>/out/favorite'
const br = process.env.BR || 'chromium'
const name = `${side}-${shell}-${br}`
const o = await launch({ side: side + '-web', shell, out, name, signedAs: 'F', flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'; const BOX = '.favorite-club-box'; const IN = '.favorite-club-box input'
await page.goto(o.base + '/'); await sleep(8000)
await page.evaluate(() => {
  window.__fl = []; const d = (e) => e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0]
  document.addEventListener('focusin', (e) => window.__fl.push('in:' + d(e.target)), true)
  const tag = document.createElement('div')
  tag.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:2147483647;background:#000c;color:#fff;font:12px monospace;padding:4px 8px;border-radius:5px;pointer-events:none;max-width:90vw;white-space:nowrap;overflow:hidden'
  document.documentElement.appendChild(tag)
  setInterval(() => { const b = document.querySelector('.favorite-club-box'); tag.textContent = 'activeElement: ' + d(document.activeElement) + ' | modal ' + (b ? 'open, inside ' + b.contains(document.activeElement) : 'closed') }, 80)
})
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const st = async () => ({ ...(await fx(page, BOX)), value: await page.locator(IN).first().inputValue().catch(() => null) })
const keys = async (key, k) => { const seq = []; for (let i = 0; i < k; i++) { await page.keyboard.press(key); await sleep(250); const s = await st(); seq.push(s.el + (s.inside ? '' : ' [OUT]') + (s.body ? ' [BODY]' : '')) } return seq }
let n = 0
const shot = (tag) => page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, '0')}-${tag}.png` })
const res = { side, shell, br, visible: await page.locator('[data-testid=favorite-club-overlay]').isVisible().catch(() => false), initial: await st() }
const heard0 = await page.evaluate(() => window.__qa.heard.length)
await page.locator(IN).first().focus(); await sleep(200)
res.tab6 = await keys('Tab', 6); await shot('tab6')
await page.locator(IN).first().focus(); await sleep(200)
res.stab6 = await keys('Shift+Tab', 6); await shot('stab6')
// Press the field, type, press the lead text, then type: on a focus left in the panel, Tab brings it back to a control.
await page.locator(IN).first().focus(); await page.keyboard.type('Fla', { delay: 50 }); await sleep(300)
const lead = await page.locator('.favorite-club-lead').first().boundingBox()
await press(lead.x + 20, lead.y + 6); await sleep(500); res.afterLead = await st(); await shot('lead')
await page.keyboard.type('m', { delay: 50 }); await sleep(300); res.afterLeadType = await st()
const title = page.locator(`${BOX} h2, ${BOX} h1, ${BOX} h3`).first()
if (await title.count()) { const b = await title.boundingBox(); await press(b.x + 20, b.y + b.height / 2); await sleep(500); res.afterTitle = await st() }
await page.keyboard.press('Tab'); await sleep(250); res.tabAfterTitle = await st()
res.modalTabindex = await page.evaluate(() => document.querySelector('.favorite-club-box')?.getAttribute('tabindex'))
res.heard = (await page.evaluate(() => window.__qa.heard)).slice(heard0)
res.focusLog = await page.evaluate(() => window.__fl.join(' '))
const r = await finish(o)
res.errors = errors(r.log); res.unhandled = r.qa?.unhandled
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
const j = (x) => JSON.stringify(x); const e = (s) => s ? `${s.el} inside=${s.inside} body=${s.body} val=${s.value}` : '-'
console.log(name, 'visible', res.visible, 'initial', e(res.initial), 'tabindex', res.modalTabindex)
console.log(' tab x6 ', j(res.tab6)); console.log(' stab x6', j(res.stab6))
console.log(' lead   ', e(res.afterLead)); console.log(' type m ', e(res.afterLeadType))
console.log(' title  ', e(res.afterTitle)); console.log(' tab    ', e(res.tabAfterTitle))
console.log(' heard', res.heard.length, ' errors', j(res.errors), 'unhandled', j(res.unhandled))
