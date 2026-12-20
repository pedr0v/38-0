// QA PR #187 (card 2290): one scenario per run. Usage: QA_VARIANT=main|pr QA_SHELL=web|webapp QA_SCRIPT=<scenario> node run.mjs
import { writeFileSync } from 'node:fs'
import { createClub, draftAll } from './career.mjs'
import { launch, device, sleep, APP, OUT, L, txt, qa, keysOf, signInAs, signOutTab, account, setPaid, svc, skipOverlay, VARIANT, SHELL } from './lib.mjs'
const SC = process.env.QA_SCRIPT
const tag = (process.env.QA_RUN || '1')
const saved = () => {
  const userTeam = { id: 'user', name: 'Boot FC', shortName: 'XI', colors: { primary: '#111111', secondary: '#eeeeee' }, ratings: { def: 80, mid: 80, atk: 80, overall: 80 }, mods: { own: 1, opp: 1 }, form: 0, isUser: true }
  const userXI = [{ pos: 'GOL', name: 'Keeper', overall: 80 }]
  const opponent = { ...userTeam, id: 'opponent', name: 'Opponent', shortName: 'OPP', isUser: false }
  return { config: { league: 'english', mode: 'roundRobin', formationId: '4-3-3', style: 'balanced', teamName: 'Boot FC', encyclopedia: false, manager: false, stars: false },
    season: { id: 1, mode: 'roundRobin', league: 'english', teams: [userTeam, opponent], xiByTeam: [userXI, userXI], playerForm: {}, userIndex: 0, fixtures: [[{ home: 0, away: 1 }]], round: 0,
      table: [{ team: 0, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 }, { team: 1, pts: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0 }], history: [], phase: 'league', goals: {}, assists: {} },
    picks: [], userXI, userTeam, rngState: 38, savedAt: 'boot', savedAtMs: Date.now() }
}
const marks = []
let d, p
async function mark(name) {
  const q = await qa(p)
  const n = d.net
  const m = { step: name, url: p.url().replace(/^https?:\/\/[^/]+/, ''), history: (q.history || []).map((h) => [h[1], h[2].replace(/^https?:\/\/[^/]+/, ''), h[3]]),
    lang: (q.lang || []).map((x) => x[1]), title: (q.title || []).length, storageSets: count((q.storage || []).map((s) => s[1] + ' ' + s[2])),
    rest: count(n.rest.map((r) => `${r.m} ${r.p} ${r.who === 'anon' ? 'anon' : who(r.who)}`)), fn: count(n.fn.map((r) => `${r.m} ${r.p} ${r.who === 'anon' ? 'anon' : who(r.who)}`)),
    auth: count(n.authReq.map((r) => `${r.m} ${r.p}`)), console: n.console.map((c) => c.replace(/^\S+ /, '')), pageerror: [...n.pageerror], official: n.official.length, other: n.other.length,
    keys: await keysOf(p), text: (await txt(p)).slice(0, 300), err: q.err }
  marks.push(m); L('MARK', name, JSON.stringify(m).slice(0, 1500))
  await p.screenshot({ path: `${OUT}/${String(marks.length).padStart(2, '0')}-${name}.png` }).catch(() => {})
}
async function clearModals(p) {
  for (let i = 0; i < 6; i++) {
    const btn = p.locator('.career-press-choice').first()
    if (!(await btn.isVisible().catch(() => false))) return
    await btn.click().catch((e) => L('modal click fail', e.message.slice(0, 100))); L('press modal answered'); await sleep(1500)
  }
}
async function autoPick(p) {
  const warn = await p.getByText(/lineup incomplete|unavailable player/i).first().isVisible().catch(() => false)
  if (!warn) return
  const ap = p.getByRole('button', { name: /auto-pick/i }).first()
  if (await ap.isVisible().catch(() => false)) { await ap.click(); L('auto-pick clicked'); await sleep(1500) } else L('auto-pick NOT FOUND')
}
async function goCareer(p) {
  for (const role of ['link', 'button']) {
    const c = p.getByRole(role, { name: /^career$/i }).first()
    if (await c.isVisible().catch(() => false)) { await c.click(); await sleep(4000); return }
  }
  L('career nav NOT FOUND')
}
const ids = {}
const who = (sub) => ids[sub] || sub.slice(0, 8)
const count = (arr) => arr.reduce((o, k) => (o[k] = (o[k] || 0) + 1, o), {})
const b = await launch()
try {
  if (SC === 'boot-home' || SC === 'boot-deep' || SC === 'boot-lang') {
    const path = SC === 'boot-deep' ? '/trophies' : '/'
    d = await device(b, SC, { video: SC === 'boot-deep', lang: SC === 'boot-lang' ? 'pt' : 'en' }); p = d.page
    await p.goto(APP + path, { waitUntil: 'load' }); await sleep(6000); await mark('cold')
    if (SC === 'boot-deep') { await p.goBack(); await sleep(2000); await mark('back') }
  } else if (SC === 'boot-restore') {
    d = await device(b, SC, { video: true })
    p = d.page
    await d.ctx.addInitScript((s) => { if (!sessionStorage.getItem('qa-save')) { sessionStorage.setItem('qa-save', '1'); localStorage.setItem('38-0:save', JSON.stringify(s)) } }, saved())
    await p.goto(APP + '/play', { waitUntil: 'load' }); await sleep(6000); await mark('cold')
  } else if (SC === 'auth-lang') {
    const A = await account('authlang' + VARIANT + SHELL + tag); ids[A.id] = 'A'
    d = await device(b, SC, { video: true }); p = d.page
    await p.goto(APP + '/trophies', { waitUntil: 'load' }); await sleep(5000); await mark('cold-anon')
    await wake(p); await mark('auth-woken'); await signInAs(p, A.session); await sleep(5000); await mark('signed-in')
    await pickLang(p, 'es'); await sleep(2500); await mark('lang-es')
    await pickLang(p, 'pt'); await sleep(2500); await mark('lang-pt')
    await signOutTab(p); await sleep(4000); await mark('signed-out')
  } else if (SC === 'career') {
    const A = await account('car' + VARIANT + SHELL + tag); ids[A.id] = 'A'
    const B = await account('carb' + VARIANT + SHELL + tag); ids[B.id] = 'B'
    d = await device(b, SC, { video: true }); p = d.page
    await p.goto(APP + '/carreira', { waitUntil: 'load' }); await sleep(4000); await skipOverlay(p)
    await createClub(p); await mark('club-created')
    await p.getByRole('button', { name: /draft squad/i }).click(); await sleep(2500); await draftAll(p, 22); await sleep(1000); await mark('drafted')
    await p.getByRole('button', { name: /enter locker room/i }).click(); await sleep(4000); await mark('season')
    for (const r of [1]) {
      await p.getByRole('button', { name: new RegExp('^play round ' + r, 'i') }).first().click(); await sleep(2500)
      const sk = p.getByRole('button', { name: /skip to the end/i }).first(); if (await sk.isVisible().catch(() => false)) await sk.click(); else L('skip match NOT FOUND', r)
      await sleep(5000)
      const back = p.getByRole('button', { name: /continue|back to (the )?(season|table|locker)|next/i }).first(); if (await back.isVisible().catch(() => false)) { L('post-match button', await back.innerText()); }
      await clearModals(p); await autoPick(p); await mark('round' + r)
    }
    if (SHELL === 'webapp') {
      // The store-app shell opens the match desk full screen: a player signs in from the Profile tab and comes back.
      await p.goBack(); await sleep(2500)
      await p.getByRole('button', { name: /^profile$/i }).first().click(); await sleep(2500)
    }
    await wake(p); await signInAs(p, A.session); await sleep(6000)
    if (SHELL === 'webapp') { await goCareer(p); const rt = p.getByRole('button', { name: /return to pitch/i }).first(); if (await rt.isVisible().catch(() => false)) { await rt.click(); await sleep(3000) } else L('return-to-pitch NOT FOUND') }
    await mark('signed-in-A')
    const url = p.url()
    await d.ctx.addInitScript(() => sessionStorage.setItem('qa-init', '1'))
    await p.goto(url, { waitUntil: 'load' }); await sleep(7000); await mark('reload-resume')
    await clearModals(p); await autoPick(p)
    const end = p.getByRole('button', { name: /straight to the end/i }).first()
    if (await end.isVisible().catch(() => false)) { await end.click(); L('straight to end clicked'); await sleep(1200); const sa = p.getByRole('button', { name: /skip anyway/i }).first(); if (await sa.isVisible().catch(() => false)) { await sa.click(); L('skip anyway clicked') } else L('skip anyway NOT FOUND') } else L('straight-to-end NOT FOUND')
    for (let i = 0; i < 60; i++) { await sleep(2000); await clearModals(p); const t = await txt(p); if (!/PLAY ROUND|straight to the end|skip to the end|take a break/i.test(t)) { L('season end after', i * 2, 's'); break } }
    await sleep(3000); await mark('season-end')
    await signOutTab(p); await sleep(5000); await mark('signed-out')
    await signInAs(p, B.session); await sleep(6000); await mark('signed-in-B')
    await goCareer(p)
    await mark('B-career')
    await signOutTab(p); await sleep(3000); await signInAs(p, A.session); await sleep(6000)
    await goCareer(p)
    await mark('A-again')
  } else if (SC.startsWith('checkout-')) {
    const A = await account('co' + SC.slice(9) + VARIANT + SHELL + tag); ids[A.id] = 'A'
    const B = await account('cob' + SC.slice(9) + VARIANT + SHELL + tag); ids[B.id] = 'B'
    const anon = SC === 'checkout-wait'
    d = await device(b, SC, { video: SC === 'checkout-paid', session: anon ? null : A.session }); p = d.page
    let reconcile = 0
    await d.ctx.route('**/functions/v1/asaas-reconcile', (r) => { reconcile++; return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"qa-simulated"}' }) })
    if (SC === 'checkout-paid' || SC === 'checkout-unpaid') await d.ctx.addInitScript(() => { if (!sessionStorage.getItem('qa-pend')) { sessionStorage.setItem('qa-pend', '1'); sessionStorage.setItem('38-0:pending-checkout-provider', 'asaas'); sessionStorage.setItem('38-0:asaas-pending-checkout', '1') } })
    const path = (SC === 'checkout-paid' || SC === 'checkout-unpaid') ? '/?paid=1' : SC === 'checkout-wait' ? '/trophies?account=1' : '/trophies?account=1'
    await p.goto(APP + path, { waitUntil: 'load' }); await sleep(4500); await mark('return')
    if (SC === 'checkout-paid') { await setPaid(A.id, true); await sleep(12000); m2('reconcile', reconcile); await mark('after-paid') }
    if (SC === 'checkout-unpaid') { await sleep(75000); await mark('poll-done') }
    if (SC === 'checkout-account') { await sleep(65000); await mark('poll-done') }
    if (SC === 'checkout-switch') { await signInAs(p, B.session); await sleep(65000); await mark('after-switch') }
    if (SC === 'checkout-wait') { const sheet = await p.getByText(/sign in or create account/i).first().isVisible().catch(() => false); L('sheet open', sheet); if (!sheet) await wake(p); await signInAs(p, A.session); await sleep(8000); await mark('signed-in') }
    marks.push({ step: 'reconcile-calls', n: reconcile })
  }
} catch (e) { L('FAIL', String(e).slice(0, 500)); marks.push({ step: 'FAIL', err: String(e).slice(0, 500) }); try { await mark('fail') } catch {} }
function m2(k, v) { L(k, v) }
async function wake(p) {
  // The app loads its auth client lazily: opening the sign-in panel wakes it, as a real sign-in does.
  const btn = p.getByRole('button', { name: /^(sign in|entrar)$|sign in or create account|entrar ou criar conta/i }).first()
  if (await btn.isVisible().catch(() => false)) { await btn.click(); L('woke via sign-in button') } else L('sign-in button NOT FOUND')
  await sleep(2500); await p.keyboard.press('Escape').catch(() => {}); await sleep(800)
}
async function pickLang(p, l) {
  const sel = `[role=group][aria-labelledby$="lang-label"] button[lang="${l === 'pt' ? 'pt-BR' : l}"]`
  const vis = async () => { for (const h of await p.locator(sel).all()) if (await h.isVisible().catch(() => false)) return h; return null }
  let h = await vis()
  if (!h) { const m = p.getByRole('button', { name: /open menu|abrir men/i }).first(); if (await m.isVisible().catch(() => false)) { await m.click(); await sleep(800); h = await vis() } }
  if (!h) { const pr = p.getByRole('link', { name: /^(profile|perfil)$/i }).first(); if (await pr.isVisible().catch(() => false)) { await pr.click(); await sleep(2500); h = await vis() } }
  if (h) { await h.click(); L('lang picked', l) } else L('lang control NOT FOUND', l)
}
writeFileSync(`${OUT}/result.json`, JSON.stringify(marks, null, 1))
await d?.ctx.close().catch(() => {}); await b.close()
L('done')
