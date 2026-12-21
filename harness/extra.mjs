// Items 2 (native back, popover), 3 (legal panel), 8 (Shift+Tab from text).
import fs from 'fs'
import { launch, finish, sleep, errors, dismiss } from './lib.mjs'
import { fx, walk } from './focus.mjs'
const [side, shell = 'mobile', sc = 'legal'] = process.argv.slice(2)
const out = '<qa-dir>/out/extra'
const name = `${side}-${shell}-${sc}`
const signedAs = ['legal', 'back-legal', 'esc-out'].includes(sc) ? null : 'B'
const o = await launch({ side, shell, out, name, signedAs, flags: null })
const { page } = o; const log = []; const res = { side, shell, sc }
const DRAWER = '.overlay-sheet-panel:has(.account-sheet-close)', LEGAL = '.account-legal-panel'
const heard = () => page.evaluate(() => { const h = window.__qa.heard.slice(); window.__qa.heard.length = 0; return h })
const mark = (sel) => page.evaluate((sel) => { document.querySelectorAll('[data-qa-opener]').forEach((e) => e.removeAttribute('data-qa-opener')); const e = sel ? document.querySelector(sel) : document.activeElement; e?.setAttribute('data-qa-opener', '1') }, sel)
const isOpener = () => page.evaluate(() => document.activeElement?.hasAttribute('data-qa-opener') ?? false)
const shot = (s) => page.screenshot({ path: `${out}/${name}-${s}.png` })
const count = (sel) => page.locator(sel).count()
async function openDrawer() {
  let b = page.locator('.app-rail-account').filter({ visible: true }).first()
  if (!(await b.count())) {
    await page.locator('.app-tab', { hasText: 'Perfil' }).filter({ visible: true }).first().click(); await sleep(2000)
    b = page.locator('[data-account-entry]').filter({ visible: true }).first()
  }
  await b.focus(); await mark(); await page.evaluate(() => document.activeElement.setAttribute('data-qa-drawer-opener', '1'))
  const opener = await fx(page, null)
  await page.keyboard.press('Enter'); await sleep(1500); await heard()
  return { opener: opener.el, open: await count(DRAWER), initial: await fx(page, DRAWER) }
}
const nativeBack = () => page.evaluate(() => { const e = new Event('38-0:native-back', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented })
await page.goto(o.base + '/'); await sleep(7000); await dismiss(page)
if (sc === 'esc-out') {
  res.open = await openDrawer()
  res.openerConnected = await page.evaluate(() => !!document.querySelector('[data-qa-drawer-opener]'))
  await page.keyboard.press('Escape'); await sleep(900)
  res.after = { open: await count(DRAWER), focusBack: await isOpener(), active: await fx(page, null), openerConnected: await page.evaluate(() => !!document.querySelector('[data-qa-drawer-opener]')) }
} else if (sc === 'back') {
  res.open = await openDrawer(); await shot('open')
  res.prevented = await nativeBack(); await sleep(900)
  res.after = { open: await count(DRAWER), focusBack: await isOpener(), active: await fx(page, DRAWER) }
  await shot('after-back')
} else if (sc === 'legal' || sc === 'back-legal') {
  res.open = await openDrawer(); await shot('open')
  const link = page.locator(`${DRAWER} a`, { hasText: /^Termos$/ }).first()
  res.linkCount = await link.count()
  await link.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(2500); await heard()
  res.legal = { open: await count(LEGAL), initial: await fx(page, LEGAL), frameSrc: await page.locator(`${LEGAL} iframe`).getAttribute('src').catch(() => null) }
  await shot('legal-open')
  if (sc === 'back-legal') {
    res.prevented = await nativeBack(); await sleep(900)
    res.afterBack = { legal: await count(LEGAL), drawer: await count(DRAWER), active: await fx(page, DRAWER), focusBack: await isOpener() }
  } else {
    // Tab from the close button: into the frame, then (inside the frame's document) Tab until it leaves.
    await page.locator(`${LEGAL} .account-x`).focus()
    const seq = []
    const where = () => page.evaluate(() => { const a = document.activeElement; return a?.tagName === 'IFRAME' ? 'frame' : (a?.className || a?.tagName || 'null').toString().slice(0, 30) + '|' + (a?.getAttribute('aria-label') || '') })
    for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); await sleep(120); seq.push(await where()) }
    res.tabSeq = seq
    res.tabInsideOnly = (await page.evaluate((s) => !!document.querySelector(s)?.contains(document.activeElement), LEGAL))
    await shot('legal-tab')
    // Shift+Tab on the close button goes back into the document.
    await page.locator(`${LEGAL} .account-x`).focus(); await page.keyboard.press('Shift+Tab'); await sleep(200)
    res.stabFromClose = await where()
    const s2 = []; for (let i = 0; i < 40; i++) { await page.keyboard.press('Shift+Tab'); await sleep(120); s2.push(await where()) }
    res.stabSeq = s2
    res.stabInsideOnly = (await page.evaluate((s) => !!document.querySelector(s)?.contains(document.activeElement), LEGAL))
    res.heardTab = await heard()
    await page.locator(`${LEGAL} .account-x`).focus()
    await page.keyboard.press('Escape'); await sleep(900)
    res.heardEsc = await heard()
    res.afterEsc = { legal: await count(LEGAL), drawer: await count(DRAWER), focusBack: await isOpener(), active: await fx(page, DRAWER) }
    await shot('legal-closed')
    await mark('[data-qa-drawer-opener]')
    await page.keyboard.press('Escape'); await sleep(900)
    res.afterEsc2 = { drawer: await count(DRAWER), focusBack: await isOpener(), active: await fx(page, null) }
  }
} else if (sc === 'popover') {
  const bell = page.locator('.app-rail-notices').filter({ visible: true }).first()
  await bell.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(1500); await heard()
  const POP = '.overlay-sheet--popover .overlay-sheet-panel'
  res.open = { n: await count(POP), initial: await fx(page, POP) }
  await shot('open')
  res.tab = await walk(page, POP, 'Tab', 12, log, 'tab'); res.stab = await walk(page, POP, 'Shift+Tab', 12, log, 'stab')
  res.heardTab = await heard()
  await page.keyboard.press('Escape'); await sleep(900)
  res.afterEsc = { n: await count(POP), focusBack: await isOpener(), active: await fx(page, null) }
  // Open again and click another rail item beside the popover.
  await bell.focus(); await page.keyboard.press('Enter'); await sleep(1500)
  const other = page.locator('.app-rail-item:not(.app-rail-notices)').filter({ visible: true }).nth(1)
  res.besideTarget = (await other.textContent()).replace(/\s+/g, ' ').trim().slice(0, 30)
  await page.evaluate(() => document.querySelectorAll('[data-qa-beside]').forEach((e) => e.removeAttribute('data-qa-beside')))
  await other.evaluate((e) => e.setAttribute('data-qa-beside', '1'))
  await other.click(); await sleep(1200)
  res.afterBeside = { n: await count(POP), onClicked: await page.evaluate(() => !!document.activeElement?.closest('[data-qa-beside]')), onBell: await isOpener(), active: await fx(page, null), url: page.url().replace(o.base, '') }
  await shot('beside')
} else if (sc === 'item8') {
  res.open = await openDrawer()
  // Click on plain text of the drawer (no control), then Shift+Tab.
  const pt = await page.evaluate((D) => {
    const p = document.querySelector(D); const r = p.getBoundingClientRect()
    for (let y = r.top + 8; y < Math.min(r.bottom, innerHeight) - 4; y += 6) for (let x = r.left + 8; x < r.right - 8; x += 10) {
      const e = document.elementFromPoint(x, y)
      if (e && p.contains(e) && e !== p && !e.closest('button,a,input,select,textarea,label,[tabindex]:not([tabindex="-1"])')) return { x, y, text: e.tagName + '.' + String(e.className).slice(0, 30) + '|' + (e.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30) }
    }
    return null
  }, DRAWER)
  res.text = pt?.text
  const bb = { x: pt.x - 4, y: pt.y - 5, height: 10 }
  await page.mouse.click(bb.x + 4, bb.y + bb.height / 2); await sleep(300)
  res.afterClick = await fx(page, DRAWER)
  await page.keyboard.press('Shift+Tab'); await sleep(200)
  res.afterStab = await fx(page, DRAWER)
  res.last = await page.evaluate((D) => { const els = [...document.querySelector(D).querySelectorAll('button,a[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter((e) => e.getClientRects().length && !e.disabled && !e.closest('[hidden],[inert]')); const e = els.at(-1); return e ? (e.getAttribute('aria-label') || e.textContent).replace(/\s+/g, ' ').trim().slice(0, 28) : null }, DRAWER)
  await page.mouse.click(bb.x + 4, bb.y + bb.height / 2); await sleep(300)
  await page.keyboard.press('Tab'); await sleep(200)
  res.afterTab = await fx(page, DRAWER)
  await shot('item8')
}
const r = await finish(o)
res.errors = errors(r.log); res.blocked = [...new Set(r.blocked)]
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify({ res, log }, null, 1))
const s = (w) => w && ({ ok: w.ok, n: w.visited.length, visited: w.visited, leaks: [...new Set(w.leaks)].slice(0, 4) })
console.log(JSON.stringify({ ...res, tab: s(res.tab), stab: s(res.stab) }, null, 1))
