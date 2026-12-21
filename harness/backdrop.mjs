import { launch, finish, sleep } from './lib.mjs'
import { fx } from './focus.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const o = await launch({ side, shell, out: '<qa-dir>/out/backdrop', name: side + shell, video: false, flags: { desktop_shell: false, mobile_web_shell: false } })
const { page } = o
await page.goto(o.base + '/'); await sleep(5000)
await page.evaluate(() => { window.__fl = []; document.addEventListener('focusin', (e) => window.__fl.push('in:' + e.target.tagName + '.' + String(e.target.className).slice(0, 20)), true); document.addEventListener('focusout', (e) => window.__fl.push('out:' + e.target.tagName + '.' + String(e.target.className).slice(0, 20)), true) })
await page.locator('.h1a-free-draft').first().focus(); await page.keyboard.press('Enter'); await sleep(700)
await page.evaluate(() => { window.__fl.push('--opened') })
if (shell === 'web') {
  await page.mouse.move(8, o.h - 8); await page.mouse.down(); await sleep(300)
  console.log('after down', JSON.stringify(await fx(page, '.free-draft-entry')))
  await page.mouse.up(); await sleep(500)
} else { await page.touchscreen.tap(8, o.h - 8); await sleep(800) }
console.log('after', JSON.stringify(await fx(page, '.free-draft-entry')))
console.log(await page.evaluate(() => window.__fl.join(' ')))
await finish(o)
