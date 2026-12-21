// Item 1: the campaign sheet (Ficha da campanha) of the classic Home on a phone width.
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
import { fx, walk } from './focus.mjs'
const [side, W = '390'] = process.argv.slice(2)
const out = '<qa-dir>/out/ficha'
const name = `${side}-${W}`
const o = await launch({ side, shell: 'mobile', w: +W, h: W === '360' ? 780 : 844, out, name, flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const log = []; const res = { side, W, runs: [] }
await page.goto(o.base + '/'); await sleep(7000)
const SHEET = '.home-config-sheet'
const chips = page.locator('.h1a-ficha-chips button')
res.chips = await chips.allTextContents()
const heard = () => page.evaluate(() => { const h = window.__qa.heard.slice(); window.__qa.heard.length = 0; return h })
const hiddenVisited = (w) => w.visited.filter(Boolean)
for (const [ci, tag] of [[0, 'format'], [1, 'formation']]) {
  const run = { tag }
  const chip = chips.nth(ci)
  await chip.focus(); await page.evaluate(() => document.activeElement.setAttribute('data-qa-opener', '1'))
  run.opener = (await fx(page, SHEET)).el
  await page.keyboard.press('Enter'); await sleep(900); await heard()
  run.initial = await fx(page, SHEET)
  run.moreOpen = await page.evaluate(() => !document.querySelector('#home-config-more')?.hidden)
  run.tab = await walk(page, SHEET, 'Tab', 30, log, tag + '-tab')
  run.inHiddenMore = log.filter((l) => l.tag === tag + '-tab').length && await page.evaluate(() => { const a = document.activeElement; return !!a.closest('[hidden]') })
  await page.screenshot({ path: `${out}/${name}-${tag}-tab.png` })
  run.stab = await walk(page, SHEET, 'Shift+Tab', 30, log, tag + '-stab')
  run.heardTab = await heard()
  // Fold/unfold "Mais opções" by keyboard, then walk again.
  await page.locator('.home-config-more-toggle').focus(); await page.keyboard.press('Enter'); await sleep(500)
  run.moreOpen2 = await page.evaluate(() => !document.querySelector('#home-config-more')?.hidden)
  run.tab2 = await walk(page, SHEET, 'Tab', 30, log, tag + '-tab2')
  await page.screenshot({ path: `${out}/${name}-${tag}-toggled.png` })
  await heard()
  // Item 8: a click on plain text of the sheet, then Shift+Tab (and Tab).
  const pt = await page.evaluate((S) => {
    const p = document.querySelector(S); const r = p.getBoundingClientRect()
    for (let y = r.top + 8; y < Math.min(r.bottom, innerHeight) - 4; y += 6) for (let x = r.left + 8; x < r.right - 8; x += 10) {
      const e = document.elementFromPoint(x, y)
      if (e && p.contains(e) && !e.closest('button,a,input,select,textarea,label,[tabindex]:not([tabindex="-1"])') && (e.textContent || '').trim().length > 3) return { x, y, text: e.tagName + '|' + e.textContent.replace(/\s+/g, ' ').trim().slice(0, 30) }
    }
    return null
  }, SHEET)
  if (pt) {
    run.textClick = pt.text
    await page.mouse.click(pt.x, pt.y); await sleep(250); run.afterTextClick = await fx(page, SHEET)
    await page.keyboard.press('Shift+Tab'); await sleep(200); run.afterTextStab = await fx(page, SHEET)
    await page.mouse.click(pt.x, pt.y); await sleep(250)
    await page.keyboard.press('Tab'); await sleep(200); run.afterTextTab = await fx(page, SHEET)
    await heard()
  }
  await page.keyboard.press('Escape'); await sleep(800)
  run.heardEsc = await heard()
  run.closed = (await page.locator(SHEET).count()) === 0
  run.focusBack = await page.evaluate(() => document.activeElement?.hasAttribute('data-qa-opener') ?? false)
  run.after = await fx(page, SHEET)
  await page.evaluate(() => document.querySelector('[data-qa-opener]')?.removeAttribute('data-qa-opener'))
  await page.screenshot({ path: `${out}/${name}-${tag}-closed.png` })
  res.runs.push(run)
}
// Hidden controls: does any visited element sit inside a [hidden] block?
res.hiddenHits = await page.evaluate(() => 0)
const r = await finish(o)
res.errors = errors(r.log); res.blocked = [...new Set(r.blocked)].length
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify({ res, log }, null, 1))
const s = (w) => w && ({ ok: w.ok, n: w.visited.length, visited: w.visited, leaks: [...new Set(w.leaks)].slice(0, 4) })
console.log(JSON.stringify({ ...res, runs: res.runs.map((x) => ({ ...x, tab: s(x.tab), stab: s(x.stab), tab2: s(x.tab2) })) }, null, 1))
