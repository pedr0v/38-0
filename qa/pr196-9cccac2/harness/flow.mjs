// node flow.mjs <side main|pr> <shell web|webapp> <scenario: switch | bad-<mode> | race>
import fs from 'fs'
import { launch, sleep, finish, dismiss, errors, visButtons, ACC } from './lib.mjs'
const [side, shell, sc] = process.argv.slice(2)
const OUT = `./out/${sc}-${side}-${shell}`
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true })
const marks = []
let o
const mark = (label, extra = {}) => { marks.push({ t: o.at(), label, url: o.page.url().replace(o.base, ''), ...extra }); console.log(o.at(), label, JSON.stringify(extra).slice(0, 300)) }
let shotN = 0
const shot = async (n) => { await sleep(700); await o.page.screenshot({ path: `${OUT}/${String(++shotN).padStart(2, '0')}-${n}.png` }) }
const drawer = () => o.page.locator('.account-drawer').first()
const phone = shell === 'webapp'
const go = async (path) => { await o.page.goto(o.base + path); await sleep(3500); await dismiss(o.page) }
async function toPerfil() {
  const tab = o.page.locator('.app-tab, .app-rail a, .app-rail button', { hasText: /^\s*Perfil\s*$/i }).filter({ visible: true }).first()
  if (await tab.count()) { await tab.click(); await sleep(1500); await dismiss(o.page); return true }
  return false
}
async function openAccount() {
  if (await drawer().isVisible().catch(() => false)) return 'already'
  let entry = o.page.locator('[data-account-entry]').filter({ visible: true }).first()
  if (!(await entry.count()) && phone) { await toPerfil(); entry = o.page.locator('[data-account-entry]').filter({ visible: true }).first() }
  if (!(await entry.count())) { console.log('NO ENTRY', (await visButtons(o.page)).join(' || ')); throw new Error('no account entry') }
  await entry.click(); await drawer().waitFor({ state: 'visible', timeout: 10000 }); await sleep(900)
  return 'entry'
}
async function closeAccount() {
  if (!(await drawer().isVisible().catch(() => false))) return
  await o.page.locator('.account-drawer .account-sheet-close').first().click()
  await drawer().waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {})
  await sleep(600)
}
const text = async (loc) => (await loc.innerText().catch(() => '')).replace(/\s+/g, ' ').trim()
// What the shell shows of the account outside the drawer: entry buttons and, on the phone, the Perfil hub.
async function chrome() {
  return o.page.evaluate(() => [...document.querySelectorAll('[data-account-entry], .app-rail-account, .site-header-account, .profile-hub, .app-profile, [class*=profile-hub]')]
    .filter((e) => e.getClientRects().length).map((e) => ((e.getAttribute('aria-label') || '') + ' | ' + e.innerText.replace(/\s+/g, ' ').trim()).slice(0, 400)))
}
async function login(acc, label, codeVal = '123456') {
  await openAccount()
  const input = o.page.locator('.account-email-field input')
  await input.waitFor({ state: 'visible', timeout: 10000 })
  await shot(`${label}-signin-form`)
  await input.fill(acc.email)
  await o.page.locator('.account-send').click()
  const code = o.page.locator('.account-code')
  await code.waitFor({ state: 'visible', timeout: 10000 })
  await shot(`${label}-code-step`)
  await code.fill(codeVal)
  await o.page.locator('.account-confirm').click()
  await o.page.locator('.account-foot-signout').waitFor({ state: 'visible', timeout: 15000 }).catch(() => {})
  await sleep(3500); await dismiss(o.page)
  mark(`${label}-signed-in`)
}
async function snapshot(label) {
  const st = { label }
  if (!(await drawer().isVisible().catch(() => false))) await openAccount()
  st.drawer = await text(drawer())
  await shot(`${label}-drawer`)
  await closeAccount()
  if (await toPerfil()) {
    await sleep(1500)
    st.perfil = await text(o.page.locator('main').first())
    st.perfilInputs = await o.page.evaluate(() => [...document.querySelectorAll('main input')].filter((e) => e.getClientRects().length).map((e) => (e.getAttribute('aria-label') || e.placeholder || e.type) + '=' + e.value))
    await shot(`${label}-perfil`)
    const pub = o.page.locator('main a, main button', { hasText: /Personalizar clube/i }).filter({ visible: true }).first()
    if (await pub.count()) {
      await pub.click(); await sleep(3000)
      const cust = o.page.locator('main a, main button', { hasText: /personalizar|editar|customiz/i }).filter({ visible: true }).first()
      st.playerPage = await text(o.page.locator('main').first())
      st.playerInputs = await o.page.evaluate(() => [...document.querySelectorAll('main input, main select')].map((e) => (e.getAttribute('aria-label') || e.closest('label')?.innerText?.split('\n')[0] || e.placeholder || e.type) + '=' + e.value))
      await shot(`${label}-player-page`)
      const edit = o.page.locator('main a, main button', { hasText: /Editar página/i }).filter({ visible: true }).first()
      if (await edit.count()) {
        await edit.click(); await sleep(2500)
        st.playerInputs = await o.page.evaluate(() => [...document.querySelectorAll('input, select')].filter((e) => e.getClientRects().length).map((e) => (e.getAttribute('aria-label') || e.closest('label')?.innerText?.split('\n')[0] || e.placeholder || e.type) + '=' + e.value))
        const club = o.page.locator('#club-identity').first()
        if (await club.count()) await club.scrollIntoViewIfNeeded().catch(() => {})
        await shot(`${label}-club-editor`)
      }
    }
  }
  st.chrome = await chrome()
  st.body = await text(o.page.locator('body'))
  st.ls = await o.page.evaluate(() => Object.keys(localStorage).filter((k) => /2332|aaaaaaaa|bbbbbbbb/.test(k + localStorage.getItem(k))).map((k) => k))
  mark(`${label}-snapshot`, { drawer: st.drawer.slice(0, 120), perfil: (st.perfil || '').slice(0, 120), playerInputs: st.playerInputs, player: (st.playerPage || '').slice(0, 200) })
  return st
}
async function logout(label) {
  if (phone) {
    await toPerfil()
    const b = o.page.locator('button', { hasText: 'Sair da conta' }).filter({ visible: true }).first()
    if (await b.count()) {
      await b.scrollIntoViewIfNeeded(); await b.click(); await sleep(800); await shot(`${label}-confirm`)
      const yes = o.page.locator('dialog[open] button, [role=dialog] button, [role=alertdialog] button').filter({ hasText: /^\s*Sair\s*$/ }).filter({ visible: true }).first()
      await yes.click(); await sleep(3000); mark(`${label}-signed-out`, { via: 'perfil-hub' }); return
    }
  }
  await openAccount()
  await o.page.locator('.account-foot-signout').click()
  await sleep(3000); mark(`${label}-signed-out`, { via: 'drawer' })
}
const res = { side, shell, sc, states: [] }
const mode = sc.startsWith('bad-') ? sc.slice(4) : 'ok'
const fnMode = sc.startsWith('nick-') ? { 'profile-name': sc.slice(5) } : sc.startsWith('review-') ? { 'review-login': sc.slice(7) } : {}
o = await launch({ side, shell, out: OUT, name: sc, state: { mode: { A: mode, B: 'ok', R: 'ok' }, fnMode } })
try {
  await go('/'); mark('home-signed-out'); await shot('signed-out-home')
  res.states.push({ label: 'start', chrome: await chrome() })
  if (sc === 'switch' || sc.startsWith('bad-')) {
    await login(ACC.A, 'A')
    res.states.push(await snapshot('A'))
    if (sc.startsWith('bad-')) {
      // Still usable: Home renders, the plans page opens, back to Home.
      await go('/'); mark('A-home-again'); await shot('A-home-again')
      res.homeOk = await o.page.locator('main, #root').first().isVisible()
      await go('/benefits'); mark('A-benefits'); await shot('A-benefits')
      const bt = await text(o.page.locator('body'))
      res.benefitsText = bt.slice(0, 300)
      res.benefitsInvalid = (bt.match(/.{0,40}(Invalid Date|NaN|undefined|null\b).{0,40}/g) || [])
      await go('/'); res.states.push(await snapshot('A-after-nav'))
    }
    await logout('A')
    await go('/'); res.states.push(await snapshot('out'))
    await shot('signed-out-after-A')
    await login(ACC.B, 'B')
    res.states.push(await snapshot('B'))
    await o.page.reload(); await sleep(4000); await dismiss(o.page)
    res.states.push(await snapshot('B-reload'))
    await logout('B'); await go('/')
    res.states.push(await snapshot('out-final'))
  }
  if (sc.startsWith('nick-')) {
    await login(ACC.A, 'A')
    res.states.push(await snapshot('A'))
    // The nickname editor of the multiplayer lobby calls profile-name.
    await go('/multi'); await shot('multi-lobby')
    let nick = o.page.locator('#multiplayer-display-name')
    if (!(await nick.isVisible().catch(() => false))) {
      for (const re of [/criar sala/i, /trocar nick/i]) {
        const b = o.page.locator('button, a', { hasText: re }).filter({ visible: true }).first()
        if (await b.count()) { await b.click(); await sleep(2000); if (await nick.isVisible().catch(() => false)) break } else console.log("no button", re)
      }
    }
    if (!(await nick.isVisible().catch(() => false))) { console.log('NO NICK', (await visButtons(o.page)).join(' || ')); throw new Error('no nick editor') }
    await nick.scrollIntoViewIfNeeded(); await shot('nick-before')
    await nick.fill('Alpha Renamed'); await sleep(400)
    await o.page.locator('.mpl-nick-action').click()
    await sleep(3000)
    res.nickMsg = await o.page.evaluate(() => [...document.querySelectorAll('#mpl-nick-editor, .mpl-msg, [role=status], [role=alert], [aria-live]')].filter((e) => e.getClientRects().length).map((e) => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean))
    res.nickValue = await nick.inputValue().catch(() => null)
    mark('nick-saved', { msg: res.nickMsg, value: res.nickValue })
    await nick.scrollIntoViewIfNeeded().catch(() => {}); await shot('nick-after-save')
    await o.page.reload(); await sleep(4000); await dismiss(o.page)
    res.states.push(await snapshot('A-after-nick-reload'))
  }
  if (sc.startsWith('review-')) {
    await login(ACC.R, 'R', '12345678')
    res.reviewForm = await text(drawer())
    await shot('R-after-confirm')
    res.states.push(await snapshot('R'))
  }
  if (sc === 'race') {
    // A's profile answer is 4 s late; A signs out and B signs in before it lands.
    o.S.mode.A = 'slowA'
    await login(ACC.A, 'A'); await closeAccount()
    await logout('A'); await go('/')
    await login(ACC.B, 'B')
    await sleep(5000)
    res.states.push(await snapshot('B-after-late-A'))
  }
} catch (e) { res.error = String(e).slice(0, 400); console.log('ERROR', e); await o.page.screenshot({ path: `${OUT}/zz-error.png` }).catch(() => {}) }
for (const st of res.states) {
  const blob = JSON.stringify(st)
  const tx = [st.drawer, st.perfil, st.playerPage, st.body].filter(Boolean).join(' || ')
  st.invalid = (tx.match(/.{0,40}(Invalid Date|NaN|undefined|null\b).{0,40}/g) || [])
  st.failure = /FALHA AO CARREGAR/i.test(tx)
  st.hasA = /Alpha Qa|qa-alpha-2332|Alpha Renamed/i.test(blob); st.hasB = /Bravo Qa|qa-bravo-2332/i.test(blob); st.hasR = /Review Qa|review@38zero/i.test(blob)
  st.member = /Membro (ativo|até|desde)|★ Membro|é Membro|você é membro/i.test(st.drawer || '')
  delete st.body
}
const fin = await finish(o, res)
fin.marks = marks
fin.errors = errors(fin.log)
fs.writeFileSync(`${OUT}/result.json`, JSON.stringify(fin, null, 1))
console.log('DONE', side, shell, sc, 'error=', res.error || '-', 'errors=', fin.errors.length, 'blocked=', fin.blocked.length, 'unhandled=', fin.qa?.unhandled?.length)
