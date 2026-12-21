// Card 2584 (PR #222): do "Passar" and "Escolher" still work with the club field focused?
// node btn222.mjs <main|pr> <web|mobile> <skip|skipTyped|choose>   (BR=webkit for WebKit)
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
const [side, shell = 'web', sc = 'skip'] = process.argv.slice(2)
const out = '<qa-dir>/out/buttons'
const br = process.env.BR || 'chromium'
const name = `${sc}-${side}-${shell}-${br}`
const o = await launch({ side: side + '-web', shell, out, name, signedAs: 'F', flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'
await page.goto(o.base + '/'); await sleep(8000)
await page.evaluate(() => {
  window.__fl = []; const d = (e) => !e ? 'null' : e === document.body ? 'BODY' : e.tagName + '.' + String(e.className).split(' ')[0]
  for (const t of ['focusin', 'mousedown', 'mouseup', 'click', 'touchend']) document.addEventListener(t, (e) => window.__fl.push(t + ':' + d(e.target) + (t === 'focusin' ? '' : '@' + d(document.activeElement))), true)
  const tag = document.createElement('div')
  tag.style.cssText = 'position:fixed;left:6px;top:6px;z-index:2147483647;background:#000c;color:#ff0;font:12px monospace;padding:4px 8px;border-radius:5px;pointer-events:none;max-width:94vw;white-space:nowrap;overflow:hidden'
  document.documentElement.appendChild(tag)
  setInterval(() => { const i = document.querySelector('.favorite-club-box input'); tag.textContent = 'active: ' + d(document.activeElement) + ' | field "' + (i ? i.value : '-') + '" | list ' + (document.querySelector('.favorite-club-box [role=listbox]') ? 'open' : 'closed') + ' | modal ' + (document.querySelector('.favorite-club-box') ? 'open' : 'closed') }, 80)
})
const press = async (sel) => { const b = await page.locator(sel).first().boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2; if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); return { x: Math.round(x), y: Math.round(y) } }
const res = { side, shell, br, sc }
const IN = '.favorite-club-box input'
if (sc === 'skipTyped') { await page.keyboard.type('Fla', { delay: 50 }); await sleep(300); await page.keyboard.press('Escape'); await sleep(300) }
if (sc === 'skipOpen' || sc === 'skipNoMatch') {
  await page.keyboard.type(sc === 'skipOpen' ? 'Fla' : 'zzz', { delay: 50 }); await sleep(300)
  const b = await page.locator('.favorite-club-lead').first().boundingBox(); const x = b.x + 40, y = b.y + 8
  if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); await sleep(400)
  res.cover = await page.evaluate(() => { const l = document.querySelector('.favorite-club-box [role=listbox]'); const k = document.querySelector('.favorite-club-skip'); if (!l || !k) return null; const a = l.getBoundingClientRect(), c = k.getBoundingClientRect(); const hit = document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2); return { list: [a.top, a.bottom].map(Math.round), skip: [c.top, c.bottom].map(Math.round), hitAtSkip: hit ? hit.tagName + '.' + String(hit.className).split(' ')[0] : null } })
}
if (sc === 'choose') {
  await page.keyboard.type('Flamengo', { delay: 50 }); await sleep(400)
  await press('.favorite-club-box [role=option]'); await sleep(400)
  res.picked = await page.locator(IN).inputValue()
}
res.before = await page.evaluate(() => ({ active: document.activeElement?.tagName, list: !!document.querySelector('.favorite-club-box [role=listbox]') }))
await page.screenshot({ path: `${out}/${name}-1-before.png` })
const btn = sc === 'choose' ? '.favorite-club-choose' : '.favorite-club-skip'
res.btnDisabled = await page.locator(btn).isDisabled()
res.at = await press(btn); await sleep(250)
await page.screenshot({ path: `${out}/${name}-2-after.png` })
await sleep(1500)
res.modalOpen = await page.locator('.favorite-club-box').isVisible().catch(() => false)
res.list = await page.locator('.favorite-club-box [role=listbox]').isVisible().catch(() => false)
await page.screenshot({ path: `${out}/${name}-3-settled.png` })
res.events = await page.evaluate(() => window.__fl.join(' '))
const r = await finish(o)
res.profileWrites = r.profiles.filter((p) => p.m !== 'GET').length + r.fn.filter((f) => /favorite/.test(f.fn)).length
res.fnCalls = r.fn.map((f) => f.fn).filter((f) => !/membership|profile$|friends|daily|club_profile|multiplayer/.test(f))
res.errors = errors(r.log)
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
console.log(name, 'cover=' + JSON.stringify(res.cover ?? null), 'modalOpenAfter=' + res.modalOpen, 'list=' + res.list, 'disabled=' + res.btnDisabled, 'picked=' + (res.picked ?? '-'), 'writes=' + res.profileWrites, JSON.stringify(res.fnCalls), 'errors=' + res.errors.length)
console.log('  events', res.events.slice(-700))
