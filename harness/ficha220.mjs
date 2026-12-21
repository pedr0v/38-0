// Card 2569 (PR #220): campaign sheet on the Home. Press on the title and on "Mais opções", Tab x4 and
// Shift+Tab x4 from the name field, press on sheet text, Escape back to the chip, the panel tabindex.
// node ficha220.mjs <main|pr> <web|mobile> [visitor|P]   (BR=webkit for WebKit)
import fs from 'fs'
import { launch, finish, sleep, errors, dismiss } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web', who = 'visitor'] = process.argv.slice(2)
const out = '<qa-dir>/out/ficha'
const br = process.env.BR || 'chromium'
const name = `${side}-${shell}-${who}-${br}`
const o = await launch({ side: side + '-web', shell, out, name, signedAs: who === 'visitor' ? null : who, flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'
const SHEET = 'section.home-config-sheet[role="dialog"]'
const CHIP = '[data-competition="copa-do-mundo"]'
const res = { side, shell, who, br, w: o.w, h: o.h, steps: [] }
await page.addInitScript(() => localStorage.setItem('38-0:onboarding:v1', JSON.stringify({ v: 1, stage: 'done', at: Date.now() })))
await page.goto(o.base + '/'); await sleep(7000); await dismiss(page)
await page.evaluate(() => {
  window.__fl = []
  const d = (e) => !e ? 'null' : e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0]
  document.addEventListener('focusin', (e) => window.__fl.push('in:' + d(e.target)), true)
  const tag = document.createElement('div'); tag.id = 'qa-focus-tag'
  tag.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:2147483647;background:#000c;color:#fff;font:12px monospace;padding:4px 8px;border-radius:5px;pointer-events:none;max-width:90vw;white-space:nowrap;overflow:hidden'
  document.documentElement.appendChild(tag)
  setInterval(() => { const s = document.querySelector('section.home-config-sheet'); const a = document.activeElement; tag.textContent = 'activeElement: ' + d(a) + (a && a.textContent && a.textContent.trim().length < 20 ? ' "' + a.textContent.trim() + '"' : '') + ' | sheet ' + (s ? 'open, inside ' + s.contains(a) : 'closed') }, 80)
})
const state = async () => ({ ...(await fx(page, SHEET)), chip: await page.evaluate((s) => document.activeElement === document.querySelector(s), CHIP), tabindex: await page.evaluate((s) => document.querySelector(s)?.getAttribute('tabindex') ?? null, SHEET) })
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const pressEl = async (loc, dx = 0.5) => { await loc.scrollIntoViewIfNeeded(); await sleep(150); const b = await loc.boundingBox(); await press(b.x + Math.min(b.width * dx, 60), b.y + b.height / 2) }
async function openSheet() {
  const chip = page.locator(CHIP).first(); await chip.scrollIntoViewIfNeeded(); await sleep(200)
  await chip.focus(); await page.keyboard.press('Enter')
  await page.locator(SHEET).waitFor({ timeout: 8000 }); await sleep(900)
}
let n = 0
const shot = (tag) => page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, '0')}-${tag}.png` })
const keys = async (key, k) => { const seq = []; for (let i = 0; i < k; i++) { await page.keyboard.press(key); await sleep(250); const s = await state(); seq.push(s.el + (s.inside ? '' : ' [OUT]') + (s.body ? ' [BODY]' : '')) } return seq }
const heard0 = await page.evaluate(() => window.__qa.heard.length)

await openSheet()
const st = { opened: await state() }
await pressEl(page.locator(`${SHEET} h2`).first()); await sleep(400); st.afterTitle = await state(); await shot('title')
await pressEl(page.locator(`${SHEET} .home-config-more-toggle`).first()); await sleep(600); st.afterMore = await state(); await shot('more')
st.moreOpen = await page.evaluate(() => !document.querySelector('#home-config-more')?.hidden)
const input = page.locator(`${SHEET} input.name-input`).first()
st.inputDisabled = await input.isDisabled().catch(() => null)
if (st.inputDisabled === false) {
  await input.focus(); await sleep(200)
  st.tab4 = await keys('Tab', 4); await shot('tab4')
  await input.focus(); await sleep(200)
  st.stab4 = await keys('Shift+Tab', 4); await shot('stab4')
  // Press the field, type, press a text node of the sheet, type again (the typing goes on only if the focus came back by Tab).
  await pressEl(input); await sleep(200); await page.keyboard.type('QA 220', { delay: 30 })
  const h3 = page.locator(`${SHEET} h3`).first()
  if (await h3.count()) { await pressEl(h3); await sleep(400); st.afterH3 = await state() }
  await page.keyboard.press('Tab'); await sleep(250); st.tabAfterH3 = await state()
  await page.keyboard.press('Shift+Tab'); await sleep(250); st.stabAfterTab = await state()
}
st.tabindexOpen = await page.evaluate((s) => document.querySelector(s)?.getAttribute('tabindex') ?? null, SHEET)
await page.keyboard.press('Escape'); await sleep(900); st.afterEscape = await state(); await shot('escape')
st.tabindexAfterClose = await page.evaluate(() => document.querySelector('section.home-config-sheet')?.getAttribute('tabindex') ?? 'no-node')
// Pointer open, then Fechar by press: focus back to the chip.
await pressEl(page.locator(CHIP).first()); await page.locator(SHEET).waitFor({ timeout: 8000 }); await sleep(900)
await pressEl(page.locator(`${SHEET} .close-paper`).first()); await sleep(900); st.afterFechar = await state()
st.heard = (await page.evaluate(() => window.__qa.heard)).slice(heard0)
st.focusLog = await page.evaluate(() => window.__fl.join(' '))
res.steps.push(st)
const r = await finish(o)
res.errors = errors(r.log); res.blocked = [...new Set(r.blocked)].length; res.unhandled = r.qa?.unhandled
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
const j = (x) => JSON.stringify(x)
const e = (s) => s ? `${s.el} inside=${s.inside} body=${s.body}` : '-'
console.log(name)
console.log(' opened      ', e(st.opened), 'tabindex', st.opened.tabindex)
console.log(' title press ', e(st.afterTitle))
console.log(' more press  ', e(st.afterMore), 'moreOpen', st.moreOpen)
console.log(' tab x4      ', j(st.tab4))
console.log(' stab x4     ', j(st.stab4))
console.log(' h3 press    ', e(st.afterH3), '| tab', e(st.tabAfterH3), '| stab', e(st.stabAfterTab))
console.log(' tabindex open', st.tabindexOpen, 'after close', st.tabindexAfterClose)
console.log(' escape      ', e(st.afterEscape), 'chip', st.afterEscape.chip, 'open', st.afterEscape.open)
console.log(' fechar      ', e(st.afterFechar), 'chip', st.afterFechar.chip)
console.log(' heard', st.heard.length, j([...new Set(st.heard)]))
console.log(' errors', j(res.errors), 'unhandled', j(res.unhandled))
