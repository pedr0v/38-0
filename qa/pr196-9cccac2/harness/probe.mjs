// node probe.mjs <side> <shell> <mode ok|badtypes|badnum>: sign in as A, open the account drawer's profile section
// and record the nickname, favorite club and Discord action the app shows.
import fs from 'fs'
import { launch, sleep, finish, dismiss, errors, ACC } from './lib.mjs'
const [side, shell, mode] = process.argv.slice(2)
const OUT = `./out/probe-${mode}-${side}-${shell}`
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true })
const o = await launch({ side, shell, out: OUT, name: 'probe', state: { mode: { A: mode, B: 'ok', R: 'ok' } } })
const res = { side, shell, mode }
const p = o.page
const shot = async (n) => { await sleep(600); await p.screenshot({ path: `${OUT}/${n}.png` }) }
try {
  await p.goto(o.base + '/'); await sleep(3500); await dismiss(p)
  if (shell === 'webapp') { await p.locator('.app-tab', { hasText: /^\s*Perfil\s*$/i }).filter({ visible: true }).first().click().catch(() => {}); await sleep(1500) }
  await p.locator('[data-account-entry]').filter({ visible: true }).first().click()
  await p.locator('.account-email-field input').fill(ACC.A.email); await p.locator('.account-send').click()
  await p.locator('.account-code').fill('123456'); await p.locator('.account-confirm').click()
  await p.locator('.account-foot-signout').waitFor({ state: 'visible', timeout: 15000 }).catch(() => {})
  await sleep(3500); await dismiss(p)
  res.favoritePromptVisible = await p.locator('[data-testid=favorite-club-overlay]').isVisible().catch(() => false)
  if (!(await p.locator('.account-drawer').isVisible().catch(() => false))) await p.locator('[data-account-entry]').filter({ visible: true }).first().click()
  await sleep(800)
  res.discord = (await p.locator('.account-action-discord').first().innerText().catch(() => '')).replace(/\s+/g, ' ')
  const prof = p.locator('.account-drawer button', { hasText: /Perfil e customiza/i }).first()
  if (await prof.count()) { await prof.click(); await sleep(1200) }
  await sleep(2500)
  const ci = p.locator('#club-identity').first()
  await ci.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {})
  await ci.scrollIntoViewIfNeeded().catch(() => {})
  res.clubInputs = await p.evaluate(() => [...document.querySelectorAll('#club-identity input, #club-identity select')].map((e) => (e.closest('label')?.innerText?.split('\n')[0] || e.getAttribute('aria-label') || e.placeholder || e.type).trim().slice(0, 30) + '=' + e.value))
  res.clubRemove = await p.locator('#club-identity button', { hasText: /Remover time/i }).isVisible().catch(() => false)
  res.chip = (await p.locator('[data-account-entry]').filter({ visible: true }).first().innerText().catch(() => '')).replace(/\s+/g, ' ')
  res.header = (await p.locator('.account-drawer').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)
  await shot('drawer-profile')
  res.bodyHasFailure = /FALHA AO CARREGAR/i.test(await p.locator('body').innerText())
} catch (e) { res.error = String(e).slice(0, 300); await p.screenshot({ path: `${OUT}/zz-error.png` }).catch(() => {}) }
const fin = await finish(o, res); fin.errors = errors(fin.log)
fs.writeFileSync(`${OUT}/result.json`, JSON.stringify(fin, null, 1))
console.log(JSON.stringify({ side, shell, mode, chip: res.chip, club: res.clubInputs, remove: res.clubRemove, discord: res.discord, prompt: res.favoritePromptVisible, failure: res.bodyHasFailure, err: res.error, errors: fin.errors.map((e) => e.text.slice(0, 80)), blocked: [...new Set(fin.blocked)] }))
