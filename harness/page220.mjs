// Card 2569 (PR #220): QA page with a panel without its own tabindex (real hook) and a real DialogOverlay over it.
// node page220.mjs <main|pr> <web|mobile>   (BR=webkit for WebKit)
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = '<qa-dir>/out/page'
const br = process.env.BR || 'chromium'
const name = `${side}-${shell}-${br}`
const o = await launch({ side: side + '-web', shell, out, name })
const { page } = o; const T = shell !== 'web'
const HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>qa220</title></head><body><div id="root"></div>
<script type="module">import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type; window.__vite_plugin_react_preamble_installed__ = true</script>
<script type="module" src="/@vite/client"></script><script type="module" src="/qa220.tsx"></script></body></html>`
await page.route(/qa220\.html/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: HTML }))
const st = () => page.evaluate(() => {
  const a = document.activeElement
  const top = document.querySelector('[aria-label="Camada de cima"]'), low = document.querySelector('#qa-lower')
  return {
    active: a === document.body ? 'BODY' : a.tagName + (a.id ? '#' + a.id : ''),
    where: top && top.contains(a) ? 'top' : low && low.contains(a) ? 'lower' : 'out',
    top: !!top, lower: !!low, lowerTabindex: low ? low.getAttribute('tabindex') : 'no-node',
  }
})
const press = async (sel) => { const b = await page.locator(sel).first().boundingBox(); const x = b.x + Math.min(b.width / 2, 40), y = b.y + b.height / 2; if (T) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y) }
const res = { side, shell, br, runs: [] }
let n = 0
for (const sc of ['stack', 'held']) {
  await page.goto(`${o.base}/qa220.html?sc=${sc}`); await page.waitForSelector('#qa-opener', { timeout: 30000 }); await sleep(800)
  const steps = []
  const rec = async (tag) => { steps.push({ tag, ...(await st()) }); await page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, '0')}-${sc}-${tag}.png` }) }
  const keys = async (key, k, tag) => { const seq = []; for (let i = 0; i < k; i++) { await page.keyboard.press(key); await sleep(200); const s = await st(); seq.push(s.active + '@' + s.where) } steps.push({ tag, seq }) }
  await page.locator('#qa-opener').focus(); await page.keyboard.press('Enter'); await sleep(600); await rec('lower-open')
  await press('#qa-lower-title'); await sleep(400); await rec('lower-title-press')
  await page.locator('#qa-lower-input').focus(); await keys('Tab', 5, 'lower-tab5')
  await page.locator('#qa-layer-opener').focus(); await page.keyboard.press('Enter'); await sleep(700); await rec('layer-open')
  await keys('Tab', 5, 'top-tab5'); await keys('Shift+Tab', 5, 'top-stab5')
  await press('#qa-top-text'); await sleep(400); await rec('top-text-press')
  await page.keyboard.press('Tab'); await sleep(250); await rec('top-tab-after-text')
  await page.keyboard.press('Escape'); await sleep(700); await rec('layer-escape')
  await press('#qa-lower-text'); await sleep(400); await rec('lower-text-press-after-layer')
  await page.keyboard.press('Escape'); await sleep(700); await rec('lower-escape')
  res.runs.push({ sc, steps })
}
res.log = await page.evaluate(() => window.__log)
const r = await finish(o)
res.errors = errors(r.log); res.unhandled = r.qa?.unhandled
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
console.log(name)
for (const run of res.runs) { console.log(' sc', run.sc); for (const s of run.steps) console.log('   ', s.tag.padEnd(30), s.seq ? JSON.stringify(s.seq) : `${s.active}@${s.where} top=${s.top} lower=${s.lower} lowerTabindex=${s.lowerTabindex}`) }
console.log(' errors', JSON.stringify(res.errors), 'unhandled', JSON.stringify(res.unhandled))
