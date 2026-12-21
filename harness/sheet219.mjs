// Card 2558 (PR #219): campaign sheet press beside it, Home with the sheet closed, keys inside the sheet.
// node sheet219.mjs <main|pr> <web|mobile> <visitor|P>
import fs from 'fs'
import { launch, finish, sleep, errors, dismiss } from './lib.mjs'
import { fx, walk } from './focus.mjs'
const [side, shell = 'web', who = 'visitor'] = process.argv.slice(2)
const out = '<qa-dir>/out/sheet'
const name = `${side}-${shell}-${who}` + (process.env.BR ? '-' + process.env.BR : '')
const o = await launch({ side: side + '-web', shell, out, name, signedAs: who === 'visitor' ? null : who, flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'
const SHEET = 'section.home-config-sheet[role="dialog"]'
const CHIP = '[data-competition="copa-do-mundo"]'
const res = { side, shell, who, w: o.w, h: o.h, steps: [] }
await page.addInitScript(() => localStorage.setItem('38-0:onboarding:v1', JSON.stringify({ v: 1, stage: 'done', at: Date.now() })))
await page.goto(o.base + '/'); await sleep(7000); await dismiss(page)
await page.evaluate(() => {
  window.__fl = []; window.__md = []
  const d = (e) => !e ? 'null' : e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0] + (e.textContent && e.textContent.trim().length < 24 ? '"' + e.textContent.trim() + '"' : '')
  document.addEventListener('focusin', (e) => window.__fl.push('in:' + d(e.target)), true)
  // Bubble listener on window: sees whether the page cancelled the mousedown.
  window.addEventListener('mousedown', (e) => window.__md.push({ t: d(e.target), prevented: e.defaultPrevented }))
  const tag = document.createElement('div'); tag.id = 'qa-focus-tag'
  tag.style.cssText = 'position:fixed;left:6px;bottom:6px;z-index:2147483647;background:#000c;color:#fff;font:12px monospace;padding:4px 8px;border-radius:5px;pointer-events:none;max-width:90vw;white-space:nowrap;overflow:hidden'
  document.documentElement.appendChild(tag)
  setInterval(() => { const s = document.querySelector('section.home-config-sheet'); tag.textContent = 'active: ' + d(document.activeElement) + ' | sheet ' + (s ? 'open' : 'closed') + (s ? ' | inside ' + s.contains(document.activeElement) : '') }, 100)
})
const state = async () => ({ ...(await fx(page, SHEET)), chip: await page.evaluate((s) => document.activeElement === document.querySelector(s), CHIP), sel: await page.evaluate(() => String(window.getSelection()).slice(0, 30)) })
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const pressEl = async (loc) => { await loc.scrollIntoViewIfNeeded(); await sleep(150); const b = await loc.boundingBox(); await press(b.x + b.width / 2, b.y + b.height / 2) }
// Points on the dim, outside the sheet, whose topmost node is the page itself.
const dimPoints = () => page.evaluate((S) => {
  const s = document.querySelector(S); const r = s.getBoundingClientRect(); const pts = []
  const cands = r.top > 40 ? [[innerWidth / 2, r.top / 2], [10, 10], [innerWidth - 10, r.top - 6]] : [[r.left / 2, r.top + r.height / 2], [10, 10], [innerWidth - 10, innerHeight - 10], [innerWidth / 2, Math.min(innerHeight - 4, r.bottom + 10)]]
  for (const [x, y] of cands) { const e = document.elementFromPoint(x, y); if (e && !s.contains(e)) pts.push({ x: Math.round(x), y: Math.round(y), hit: e.tagName + '.' + String(e.className).slice(0, 40) }) }
  return { rect: { top: Math.round(r.top), left: Math.round(r.left), bottom: Math.round(r.bottom), right: Math.round(r.right) }, pts }
}, SHEET)
async function openSheet(how) {
  const chip = page.locator(CHIP).first(); await chip.scrollIntoViewIfNeeded(); await sleep(200)
  if (how === 'key') { await chip.focus(); await page.keyboard.press('Enter') } else await pressEl(chip)
  await page.locator(SHEET).waitFor({ timeout: 8000 }); await sleep(900)
}
async function closeSheet() { for (let i = 0; i < 3 && await page.locator(SHEET).count(); i++) { await page.keyboard.press('Escape'); await sleep(600) } }
const clear = () => page.evaluate(() => { window.__fl.length = 0; window.__md.length = 0; window.getSelection().removeAllRanges() })
const logs = () => page.evaluate(() => ({ focus: window.__fl.join(' '), md: window.__md.slice() }))
let n = 0
const shot = (tag) => page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, '0')}-${tag}.png` })

// Item 1/2: press on the dim beside (1366) / above (390) the sheet, opened by keyboard and by pointer.
for (const how of ['key', 'pointer']) {
  await clear(); await openSheet(how)
  const opened = await state(); const dp = await dimPoints()
  const presses = []
  for (const p of dp.pts) {
    await press(p.x, p.y); await sleep(700)
    presses.push({ ...p, after: await state() })
  }
  await shot(`dim-${how}`)
  // After the presses: Tab stays in the sheet, then Escape closes and gives the focus back to the chip.
  await page.keyboard.press('Tab'); await sleep(200); const afterTab = await state()
  await page.keyboard.press('Escape'); await sleep(800); const afterEsc = await state()
  res.steps.push({ step: 'dim', how, rect: dp.rect, opened, presses, afterTab, afterEsc, ...(await logs()) })
  await closeSheet()
}

// Item 3: the sheet closed; presses on the Home are not cancelled, and controls take the focus.
{
  await clear()
  const targets = await page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.top >= 0 && r.bottom <= innerHeight }
    const pick = (sel, k) => [...document.querySelectorAll(sel)].filter(vis).slice(0, k).map((e) => { e.setAttribute('data-qa-t', Math.random().toString(36).slice(2, 7)); return e.getAttribute('data-qa-t') })
    return [...pick('.home-dashboard-screen button:not([disabled])', 3), ...pick('.home-dashboard-screen h1, .home-dashboard-screen h2, .home-dashboard-screen p', 2)]
  })
  const hits = []
  for (const t of targets) {
    const loc = page.locator(`[data-qa-t="${t}"]`)
    const desc = await loc.evaluate((e) => e.tagName + '.' + String(e.className).slice(0, 30) + '|' + e.textContent.trim().slice(0, 24)).catch(() => null)
    if (!desc) continue
    const isBtn = desc.startsWith('BUTTON')
    // Buttons: a mousedown only (no click, to stay on the Home), then look at the focus.
    const b = await loc.boundingBox(); if (!b) continue
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await sleep(150)
    const f = await page.evaluate((t) => ({ focusedTarget: document.activeElement === document.querySelector(`[data-qa-t="${t}"]`), active: document.activeElement === document.body ? 'BODY' : document.activeElement.tagName }), t)
    await page.mouse.move(b.x + b.width / 2 + 600, b.y + 400); await page.mouse.up(); await sleep(200)
    hits.push({ desc, isBtn, ...f })
  }
  // A drag over Home text selects it.
  const p = page.locator('.home-dashboard-screen p').filter({ visible: true }).first()
  let dragSel = null
  if (await p.count()) { const b = await p.boundingBox(); await page.mouse.move(b.x + 2, b.y + 6); await page.mouse.down(); await page.mouse.move(b.x + Math.min(b.width, 200) - 2, b.y + 6, { steps: 8 }); await page.mouse.up(); await sleep(200); dragSel = await page.evaluate(() => String(window.getSelection()).slice(0, 40)) }
  // A real click on the World Cup chip still opens the sheet; Escape closes it.
  await page.evaluate(() => window.getSelection().removeAllRanges())
  await shot('home-closed')
  res.steps.push({ step: 'home-closed', mobileConfigOpenClass: await page.evaluate(() => !!document.querySelector('.mobile-config-open')), hits, dragSel, ...(await logs()) })
}

// Item 4: inside the sheet: press on text, open "Mais opções", type the team name, Tab/Shift+Tab, Fechar, Escape.
{
  await clear(); await openSheet('key')
  const inside = {}
  await pressEl(page.locator(`${SHEET} h2`).first()); await sleep(300); inside.afterHeading = await state()
  await pressEl(page.locator(`${SHEET} .home-config-more-toggle`).first()); await sleep(600)
  inside.moreOpen = await page.evaluate(() => !document.querySelector('#home-config-more')?.hidden)
  inside.afterToggle = await state()
  const input = page.locator(`${SHEET} input.name-input`).first()
  inside.inputDisabled = await input.isDisabled().catch(() => null)
  if (inside.inputDisabled === false) {
    await pressEl(input); await sleep(300); inside.afterInputPress = await state()
    await page.keyboard.type('QA Time 219', { delay: 30 }); await sleep(300)
    inside.typed = await input.inputValue()
    // Press on the dim with the field focused: the focus stays in the field.
    const dp = await dimPoints(); if (dp.pts[0]) { await press(dp.pts[0].x, dp.pts[0].y); await sleep(600) }
    inside.afterDimFromInput = await state()
    await page.keyboard.type('!', { delay: 30 }); inside.typed2 = await input.inputValue()
    await shot('typed')
  }
  // A drag inside the sheet text selects it (not cancelled).
  const h3 = page.locator(`${SHEET} h3`).first(); const hb = await h3.boundingBox()
  if (!T && hb) { await page.mouse.move(hb.x + 1, hb.y + hb.height / 2); await page.mouse.down(); await page.mouse.move(hb.x + hb.width - 1, hb.y + hb.height / 2, { steps: 6 }); await page.mouse.up(); await sleep(200); inside.dragSelect = await page.evaluate(() => String(window.getSelection()).slice(0, 30)) }
  const log = []
  await page.locator(`${SHEET} .close-paper`).focus()
  inside.tab = await walk(page, SHEET, 'Tab', 40, log, 'tab')
  inside.stab = await walk(page, SHEET, 'Shift+Tab', 40, log, 'stab')
  await shot('inside')
  await pressEl(page.locator(`${SHEET} .close-paper`).first()); await sleep(800)
  inside.afterFechar = await state()
  await clear(); await openSheet('key'); await page.keyboard.press('Escape'); await sleep(800)
  inside.afterEscape = await state()
  // Reopen: the typed name is kept in the state.
  await openSheet('key'); await page.locator(`${SHEET} .home-config-more-toggle`).click(); await sleep(400)
  inside.typedKept = await page.locator(`${SHEET} input.name-input`).first().inputValue().catch(() => null)
  await closeSheet()
  const s = (w) => ({ ok: w.ok, n: w.visited.length, leaks: [...new Set(w.leaks)].slice(0, 4) })
  res.steps.push({ step: 'inside', ...inside, tab: s(inside.tab), stab: s(inside.stab), ...(await logs()) })
}
const r = await finish(o)
res.errors = errors(r.log); res.blocked = [...new Set(r.blocked)]; res.unhandled = r.qa?.unhandled
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
const j = (x) => JSON.stringify(x)
for (const s of res.steps) {
  if (s.step === 'dim') { console.log(`DIM ${s.how} rect ${j(s.rect)} opened.el ${s.opened.el} inside ${s.opened.inside}`); for (const p of s.presses) console.log(`   press ${p.x},${p.y} hit ${p.hit} -> open ${p.after.open} inside ${p.after.inside} body ${p.after.body} el ${p.after.el}`); console.log(`   tab -> inside ${s.afterTab.inside} el ${s.afterTab.el} | esc -> open ${s.afterEsc.open} chip ${s.afterEsc.chip} el ${s.afterEsc.el}`); console.log('   md', j(s.md)) }
  else if (s.step === 'home-closed') { console.log('HOME-CLOSED class', s.mobileConfigOpenClass, 'dragSel', j(s.dragSel)); for (const h of s.hits) console.log('   ', j(h)); console.log('   md', j(s.md)) }
  else { const { focus, md, ...rest } = s; console.log('INSIDE', j(rest)); console.log('   md', j(md)) }
}
console.log('errors', j(res.errors), 'blocked', res.blocked.length, 'unhandled', j(res.unhandled))
