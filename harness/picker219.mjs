// Card 2558 (PR #219) item 5: ClubPicker Escape with a dialog layer over it, real components in a real browser.
// node picker219.mjs <main|pr> <web|mobile>
import fs from 'fs'
import { launch, finish, sleep, errors } from './lib.mjs'
const [side, shell = 'web'] = process.argv.slice(2)
const out = './out/picker'
const name = `${side}-${shell}` + (process.env.BR ? '-' + process.env.BR : '')
const o = await launch({ side: side + '-web', shell, out, name })
const { page } = o
const HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>qa219</title></head><body><div id="root"></div>
<script type="module">import RefreshRuntime from '/@react-refresh'; RefreshRuntime.injectIntoGlobalHook(window); window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type; window.__vite_plugin_react_preamble_installed__ = true</script>
<script type="module" src="/@vite/client"></script><script type="module" src="/qa219.tsx"></script></body></html>`
await page.route(/qa219\.html/, (r) => r.fulfill({ status: 200, contentType: 'text/html', body: HTML }))
const st = () => page.evaluate(() => {
  const a = document.activeElement
  return {
    active: a === document.body ? 'BODY' : a.tagName + (a.id ? '#' + a.id : '') + '|' + (a.getAttribute('aria-label') || a.getAttribute('role') || a.textContent.trim()).slice(0, 24),
    list: !!document.querySelector('[role=listbox]'), options: document.querySelectorAll('[role=option]').length,
    top: !!document.querySelector('[aria-label="Camada de cima"]'), bottom: !!document.querySelector('[aria-label="Camada de baixo"]'),
    log: window.__log.slice(),
  }
})
const res = { side, shell, runs: [] }
let n = 0
async function scenario(sc, fn) {
  await page.goto(`${o.base}/qa219.html?sc=${sc}`); await page.waitForSelector('[role=combobox]', { timeout: 30000 }); await sleep(900)
  const steps = []
  const rec = async (tag) => { steps.push({ tag, ...(await st()) }); await page.screenshot({ path: `${out}/${name}-${String(++n).padStart(2, '0')}-${sc}-${tag}.png` }) }
  await fn(rec)
  res.runs.push({ sc, steps })
}
const typeFla = async () => { await page.locator('[role=combobox]').focus(); await page.keyboard.type('Fla', { delay: 40 }); await sleep(300) }
// 1. The unit test's case: a layer over the page, the focus in the club field with its list open.
await scenario('mirror', async (rec) => { await rec('loaded'); await typeFla(); await rec('typed'); await page.keyboard.press('Escape'); await sleep(400); await rec('esc1'); await page.keyboard.press('Escape'); await sleep(400); await rec('esc2') })
// 2. No layer: Escape closes the list, as on main.
await scenario('none', async (rec) => { await typeFla(); await rec('typed'); await page.keyboard.press('Escape'); await sleep(400); await rec('esc1') })
// 3. A layer appears while the list is open (the trap moves the focus into it).
await scenario('late', async (rec) => { await typeFla(); await rec('typed'); await page.evaluate(() => window.__qaLayer(true)); await sleep(700); await rec('layer-up'); await page.keyboard.press('Escape'); await sleep(500); await rec('esc1'); await page.keyboard.press('Escape'); await sleep(400); await rec('esc2') })
// 4. The picker inside a dialog: Escape closes the list only, the next one the dialog.
await scenario('inside', async (rec) => { await typeFla(); await rec('typed'); await page.keyboard.press('Escape'); await sleep(400); await rec('esc1'); await page.keyboard.press('Escape'); await sleep(500); await rec('esc2') })
// 5. The picker inside a dialog, a second layer over it, focus in the field with the list open.
await scenario('inside-layer', async (rec) => { await rec('loaded'); await typeFla(); await rec('typed'); await page.keyboard.press('Escape'); await sleep(400); await rec('esc1'); await page.keyboard.press('Escape'); await sleep(400); await rec('esc2'); await page.keyboard.press('Escape'); await sleep(400); await rec('esc3') })
// 6. Arrow + Enter picks a club with a layer up (keys other than Escape unchanged).
await scenario('mirror', async (rec) => { await typeFla(); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await sleep(400); await rec('picked') })
const r = await finish(o)
res.errors = errors(r.log)
fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(res, null, 1))
for (const x of res.runs) { console.log('==', x.sc); for (const s of x.steps) console.log('  ', s.tag.padEnd(9), 'list', s.list, 'opts', s.options, 'top', s.top, 'bottom', s.bottom, 'active', s.active, 'log', JSON.stringify(s.log)) }
console.log('errors', JSON.stringify(res.errors))
