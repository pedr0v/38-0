// Card 2539 (PR #215): FreeDraftEntry backdrop press, Escape, Close, presses inside the panel.
// node fde.mjs <main|pr> <web|mobile> [visitor|P]
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web', who = 'visitor'] = process.argv.slice(2)
const out = '<qa>/out/fde'
const name = `${side}-${shell}-${who}` + (process.env.BR ? '-' + process.env.BR : '')
const o = await launch({ side: side + '-web', shell, out, name, signedAs: who === 'visitor' ? null : who, flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'
const OPEN = '.h1a-free-draft', DLG = '.choice-box.free-draft-entry'
const res = { side, shell, who, w: o.w, h: o.h, steps: [] }
await page.goto(o.base + '/'); await sleep(6000)
await page.evaluate(() => { window.__fl = []; const d = (e) => e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0]; document.addEventListener('focusin', (e) => window.__fl.push('in:' + d(e.target)), true); document.addEventListener('focusout', (e) => window.__fl.push('out:' + d(e.target)), true) })
const state = async () => ({ ...(await fx(page, DLG)), isOpener: await page.evaluate((s) => document.activeElement === document.querySelector(s), OPEN), sel: await page.evaluate(() => String(window.getSelection())).then((t) => t.slice(0, 40)) })
const press = async (x, y) => { if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const pressEl = async (sel) => { await page.locator(sel).first().scrollIntoViewIfNeeded(); await sleep(150); const b = await page.locator(sel).first().boundingBox(); await press(b.x + b.width / 2, b.y + b.height / 2) }
let n = 0
async function step(tag, openHow, act) {
  n++
  await page.evaluate(() => { window.getSelection().removeAllRanges(); window.__fl.length = 0 })
  if (openHow === 'key') { await page.locator(OPEN).first().focus(); await sleep(150); await page.keyboard.press('Enter') }
  else await pressEl(OPEN)
  await sleep(900)
  const opened = await state()
  await page.evaluate((t) => window.__fl.push('--opened ' + t), tag)
  const mid = await act()
  await sleep(800)
  const after = await state()
  await page.screenshot({ path: `${out}/${name}-${String(n).padStart(2, '0')}-${tag}.png` })
  let tabNext = null
  if (!after.open) { await page.keyboard.press('Tab'); await sleep(200); tabNext = (await fx(page, null)).el; await page.keyboard.press('Shift+Tab'); await sleep(200) }
  const s = { tag, openHow, opened, mid, after, tabNext, focusLog: await page.evaluate(() => window.__fl.join(' ')) }
  res.steps.push(s)
  if (after.open) { await page.locator('.fde-close').first().click(); await sleep(600) }
  return s
}
const back = [8, o.h - 8]
await step('backdrop', 'key', () => press(...back))
await step('backdrop', 'pointer', () => press(...back))
await step('backdrop-top', 'key', () => press(o.w / 2, 6))
await step('escape', 'key', () => page.keyboard.press('Escape'))
await step('escape', 'pointer', () => page.keyboard.press('Escape'))
await step('close-press', 'key', () => pressEl('.fde-close'))
await step('close-press', 'pointer', () => pressEl('.fde-close'))
await step('close-enter', 'key', async () => { await page.locator('.fde-close').first().focus(); await page.keyboard.press('Enter') })
// Presses inside the panel: title text, then the body text, then a drag that selects text.
await step('inside-title', 'key', async () => { await pressEl('#free-draft-entry-title'); await sleep(300); return await state() })
const textSel = who === 'P' ? '.fde-note' : '.fde-text'
await step('inside-text', 'key', async () => { await pressEl(textSel); await sleep(300); return await state() })
if (!T) {
  await step('select-drag', 'key', async () => {
    const b = await page.locator(textSel).first().boundingBox()
    await page.mouse.move(b.x + 2, b.y + 6); await page.mouse.down(); await page.mouse.move(b.x + b.width - 4, b.y + 6, { steps: 8 }); await page.mouse.up(); await sleep(300)
    return await state()
  })
  await step('select-dblclick', 'key', async () => { const b = await page.locator(textSel).first().boundingBox(); await page.mouse.dblclick(b.x + 30, b.y + 8); await sleep(300); return await state() })
  // A drag that starts in the panel and ends on the backdrop must not close (mousedown target is the panel).
  await step('drag-panel-to-backdrop', 'key', async () => {
    const b = await page.locator(textSel).first().boundingBox()
    await page.mouse.move(b.x + 10, b.y + 6); await page.mouse.down(); await page.mouse.move(...back, { steps: 8 }); await page.mouse.up(); await sleep(300)
    return await state()
  })
}
if (who === 'P') {
  await step('inside-select', 'key', async () => { await pressEl('.fde-field select'); await sleep(400); const s = await state(); await page.keyboard.press('Escape'); await sleep(300); return { s, afterEsc: await state() } })
  await step('inside-label', 'key', async () => { await pressEl('.fde-field span'); await sleep(300); return await state() })
}
const r = await finish(o)
res.errors = errors(r.log); res.blocked = [...new Set(r.blocked)]
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
for (const s of res.steps) console.log(s.tag.padEnd(22), s.openHow.padEnd(7), 'open0', s.opened.open, 'init', s.opened.el.slice(0, 30).padEnd(30), '| after open', s.after.open, 'opener', s.after.isOpener, 'body', s.after.body, 'el', s.after.el.slice(0, 34), s.mid ? '| mid ' + JSON.stringify(s.mid).slice(0, 160) : '', '| tab→', s.tabNext)
console.log('errors', JSON.stringify(res.errors), 'blocked', res.blocked.length)
