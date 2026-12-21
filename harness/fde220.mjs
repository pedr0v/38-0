// Card 2569 (PR #220): DialogOverlay (FreeDraftEntry). Tab x6 / Shift+Tab x6, press on title/text, Escape, backdrop.
// node fde220.mjs <main|pr> <web|mobile> [visitor|P]   (BR=webkit for WebKit)
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web', who = 'visitor'] = process.argv.slice(2)
const out = '<qa-dir>/out/fde'
const br = process.env.BR || 'chromium'
const name = `${side}-${shell}-${who}-${br}`
const o = await launch({ side: side + '-web', shell, out, name, signedAs: who === 'visitor' ? null : who, flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'
const OPEN = '.h1a-free-draft', DLG = '.choice-box.free-draft-entry'
await page.goto(o.base + '/'); await sleep(6000)
await page.evaluate(() => {
  window.__fl = []; const d = (e) => e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0]
  document.addEventListener('focusin', (e) => window.__fl.push('in:' + d(e.target)), true)
  const tag = document.createElement('div')
  tag.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:2147483647;background:#000c;color:#fff;font:12px monospace;padding:4px 8px;border-radius:5px;pointer-events:none;max-width:90vw;white-space:nowrap;overflow:hidden'
  document.documentElement.appendChild(tag)
  setInterval(() => { const b = document.querySelector('.choice-box.free-draft-entry'); tag.textContent = 'activeElement: ' + d(document.activeElement) + ' | dialog ' + (b ? 'open, inside ' + b.contains(document.activeElement) : 'closed') }, 80)
})
const st = async () => ({ ...(await fx(page, DLG)), isOpener: await page.evaluate((s) => document.activeElement === document.querySelector(s), OPEN) })
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const pressEl = async (sel) => { const l = page.locator(sel).first(); await l.scrollIntoViewIfNeeded(); await sleep(150); const b = await l.boundingBox(); await press(b.x + Math.min(b.width / 2, 40), b.y + b.height / 2) }
const keys = async (key, k) => { const seq = []; for (let i = 0; i < k; i++) { await page.keyboard.press(key); await sleep(250); const s = await st(); seq.push(s.el + (s.inside ? '' : ' [OUT]') + (s.body ? ' [BODY]' : '')) } return seq }
const open = async () => { await page.locator(OPEN).first().focus(); await sleep(150); await page.keyboard.press('Enter'); await page.locator(DLG).waitFor({ timeout: 8000 }); await sleep(900) }
let n = 0
const shot = (tag) => page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, '0')}-${tag}.png` })
const res = { side, shell, who, br }
const heard0 = await page.evaluate(() => window.__qa.heard.length)
await open(); res.opened = await st()
res.tab6 = await keys('Tab', 6); await shot('tab6')
res.stab6 = await keys('Shift+Tab', 6); await shot('stab6')
await pressEl('#free-draft-entry-title'); await sleep(400); res.afterTitle = await st(); await shot('title')
await page.keyboard.press('Tab'); await sleep(250); res.tabAfterTitle = await st()
const textSel = who === 'P' ? '.fde-note' : '.fde-text'
await pressEl(textSel); await sleep(400); res.afterText = await st(); await shot('text')
await page.keyboard.press('Shift+Tab'); await sleep(250); res.stabAfterText = await st()
await page.keyboard.press('Escape'); await sleep(900); res.afterEscape = await st(); await shot('escape')
await open(); await press(8, o.h - 8); await sleep(900); res.afterBackdrop = await st()
res.heard = (await page.evaluate(() => window.__qa.heard)).slice(heard0)
res.focusLog = await page.evaluate(() => window.__fl.join(' '))
const r = await finish(o)
res.errors = errors(r.log); res.unhandled = r.qa?.unhandled
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
const j = (x) => JSON.stringify(x); const e = (s) => s ? `${s.el} inside=${s.inside} body=${s.body} open=${s.open} opener=${s.isOpener}` : '-'
console.log(name, 'opened', e(res.opened))
console.log(' tab x6 ', j(res.tab6)); console.log(' stab x6', j(res.stab6))
console.log(' title  ', e(res.afterTitle), '| tab', e(res.tabAfterTitle))
console.log(' text   ', e(res.afterText), '| stab', e(res.stabAfterText))
console.log(' escape ', e(res.afterEscape)); console.log(' backdrop', e(res.afterBackdrop))
console.log(' heard', res.heard.length, j([...new Set(res.heard)]), 'errors', j(res.errors), 'unhandled', j(res.unhandled))
