// Items 2, 4, 6 (+7): account drawer (OverlaySheet), danger ConfirmSheet over it, trial intro over it.
import fs from 'fs'
import { launch, finish, sleep, errors, dismiss } from './lib.mjs'
import { fx, walk } from './focus.mjs'
const [side, shell = 'web', sc = 'drawer'] = process.argv.slice(2)
const out = '<qa-dir>/out/sheets'
const name = `${side}-${shell}-${sc}`
const signedAs = sc === 'drawer-member' ? 'A' : 'B'
const o = await launch({ side, shell, out, name, signedAs, flags: null, state: { promo: true } })
const { page } = o; const log = []; const res = { side, shell, sc }
const DRAWER = '.overlay-sheet-panel:has(.account-sheet-close)', TOP = '.overlay-sheet-panel.confirm-sheet'
const heard = () => page.evaluate(() => { const h = window.__qa.heard.slice(); window.__qa.heard.length = 0; return h })
const mark = (sel) => page.evaluate((sel) => { document.querySelectorAll('[data-qa-opener]').forEach((e) => e.removeAttribute('data-qa-opener')); const e = sel ? document.querySelector(sel) : document.activeElement; e?.setAttribute('data-qa-opener', '1') }, sel)
const isOpener = () => page.evaluate(() => document.activeElement?.hasAttribute('data-qa-opener') ?? false)
const counts = async () => ({ drawer: await page.locator(DRAWER).count(), top: await page.locator(TOP).count() })
const shot = (s) => page.screenshot({ path: `${out}/${name}-${s}.png` })
let OPENER = null
async function openDrawer() {
  let b = page.locator('.app-rail-account').filter({ visible: true }).first()
  if (!(await b.count())) {
    await page.locator('.app-tab', { hasText: 'Perfil' }).filter({ visible: true }).first().click(); await sleep(2000)
    b = page.locator('[data-account-entry]').filter({ visible: true }).first()
  }
  await b.focus(); await mark(); OPENER = await page.evaluate(() => { const a = document.activeElement; a.setAttribute('data-qa-drawer-opener', '1'); return a.className })
  await page.keyboard.press('Enter'); await sleep(1500); await heard()
  return { opener: OPENER, open: await page.locator(DRAWER).count(), initial: await fx(page, DRAWER) }
}
await page.goto(o.base + (sc.startsWith('trial-benefits') ? '/benefits' : '/')); await sleep(7000); await dismiss(page)
if (sc === 'drawer' || sc === 'drawer-member') {
  res.open = await openDrawer(); await shot('open')
  res.tab = await walk(page, DRAWER, 'Tab', 30, log, 'tab'); await shot('tab')
  res.stab = await walk(page, DRAWER, 'Shift+Tab', 30, log, 'stab')
  res.heardTab = await heard()
  await page.keyboard.press('Escape'); await sleep(900)
  res.heardEsc = await heard()
  res.afterEsc = { ...(await counts()), focusBack: await isOpener(), active: await fx(page, DRAWER) }
  await shot('closed')
} else if (sc === 'confirm') {
  res.open = await openDrawer()
  const del = page.locator(`${DRAWER} .account-foot-delete`)
  await del.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(1200); await heard()
  res.confirm = { ...(await counts()), initial: await fx(page, TOP), text: (await page.locator(TOP).textContent().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120) }
  await shot('confirm-open')
  res.tab = await walk(page, TOP, 'Tab', 10, log, 'confirm-tab'); await shot('confirm-tab')
  res.stab = await walk(page, TOP, 'Shift+Tab', 10, log, 'confirm-stab')
  res.heardTab = await heard()
  await page.keyboard.press('Escape'); await sleep(900)
  res.heardEsc = await heard()
  res.afterEsc = { ...(await counts()), focusBack: await isOpener(), active: await fx(page, DRAWER) }
  await shot('confirm-closed')
  if (res.afterEsc.drawer) {
    res.drawerTab = await walk(page, DRAWER, 'Tab', 14, log, 'drawer-tab-again')
    await mark('[data-qa-drawer-opener]')
    await page.keyboard.press('Escape'); await sleep(900)
    res.afterEsc2 = { ...(await counts()), focusBack: await isOpener(), active: await fx(page, DRAWER) }
  }
} else if (sc.startsWith('trial')) {
  const how = sc.endsWith('voltar') ? 'voltar' : 'escape'
  if (sc.startsWith('trial-benefits')) {
    const cta = page.locator('.benefits-cta').first()
    await cta.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(4000)
    res.opener = 'benefits-cta'
  } else {
    res.open = await openDrawer()
    const cta = page.locator(`${DRAWER} .account-offer-cta`)
    await cta.focus(); await mark(); await page.keyboard.press('Enter'); await sleep(4000)
    res.opener = 'account-offer-cta (drawer opener marked as page button below)'
  }
  res.intro = { ...(await counts()), initial: await fx(page, TOP), text: (await page.locator(TOP).first().textContent().catch(() => '')).replace(/\s+/g, ' ').slice(0, 80) }
  await shot('intro-open')
  res.tab = await walk(page, TOP, 'Tab', 8, log, 'intro-tab')
  res.stab = await walk(page, TOP, 'Shift+Tab', 8, log, 'intro-stab')
  res.heardTab = await heard()
  if (!sc.startsWith('trial-benefits')) await mark('[data-qa-drawer-opener]')
  if (how === 'escape') await page.keyboard.press('Escape')
  else { await page.locator(`${TOP} .btn.ghost`).focus(); await page.keyboard.press('Enter') }
  await sleep(1200)
  res.after = { ...(await counts()), focusBack: await isOpener(), active: await fx(page, DRAWER), url: page.url().replace(o.base, '') }
  await shot('intro-closed')
}
const r = await finish(o)
res.errors = errors(r.log); res.blocked = [...new Set(r.blocked)]; res.fns = r.fn.map((f) => f.fn).filter((f) => !['friends', 'multiplayer-room'].includes(f))
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify({ res, log }, null, 1))
const s = (w) => w && ({ ok: w.ok, n: w.visited.length, visited: w.visited, leaks: [...new Set(w.leaks)].slice(0, 4) })
console.log(JSON.stringify({ ...res, tab: s(res.tab), stab: s(res.stab), drawerTab: s(res.drawerTab) }, null, 1))
