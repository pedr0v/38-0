// Card 2595: what a press on the club field label does to the list (main vs PR).
import { launch, finish, sleep } from './lib.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const br = process.env.BR || 'chromium'
const o = await launch({ side: side + '-web', shell, out: '<qa-dir>/out/label', name: `${side}-${shell}-${br}`, signedAs: 'F', flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o; const T = shell !== 'web'
await page.goto(o.base + '/'); await sleep(8000)
await page.evaluate(() => { window.__ev = []; const d = (e) => !e ? 'null' : e.tagName + '.' + String(e.className).split(' ')[0]; for (const t of ['mousedown', 'click', 'focusin', 'focusout']) document.addEventListener(t, (e) => window.__ev.push(t + ':' + d(e.target)), true) })
const L = '.favorite-club-box .club-picker-field > span'
const list = () => page.locator('.favorite-club-box [role=listbox]').isVisible().catch(() => false)
const act = () => page.evaluate(() => document.activeElement?.tagName + '.' + String(document.activeElement?.className).split(' ')[0])
const press = async () => { const b = await page.locator(L).first().boundingBox(); const x = b.x + 20, y = b.y + Math.min(8, b.height / 2); const hit = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e.tagName + '.' + e.className + ' "' + (e.textContent || '').slice(0, 20) + '"' }, [x, y]); if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y); return hit }
await page.keyboard.type('Fla', { delay: 50 }); await sleep(300)
console.log('typed Fla list', await list())
console.log('hit', await press()); await sleep(400); console.log('label press (list open) -> list', await list(), 'active', await act())
await page.keyboard.type('m', { delay: 50 }); await sleep(300); console.log('type m list', await list(), 'value', await page.locator('.favorite-club-box input').inputValue())
await page.keyboard.press('Escape'); await sleep(300); console.log('Escape list', await list())
await press(); await sleep(400); console.log('label press (list closed, field focused) -> list', await list())
console.log('events', (await page.evaluate(() => window.__ev.slice(-12).join(' '))))
await finish(o)
