// Local QA harness for PR #189 (card 2309). Local Supabase only (127.0.0.1:57401); vite preview main 57411 / PR 57412. Never prints a key or token.
import { readFileSync, mkdirSync, appendFileSync } from 'node:fs'
const pw = await import('/Users/villaca/projetos/estalo-site/node_modules/playwright/index.mjs')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const t0 = Date.now()
export const VARIANT = process.env.QA_VARIANT || 'pr'
export const SHELL = process.env.QA_SHELL || 'web'
export const MOBILE = SHELL === 'webapp'
export const SIZE = MOBILE ? { width: 390, height: 844 } : { width: 1366, height: 900 }
export const APP = 'http://127.0.0.1:' + (VARIANT === 'main' ? 57411 : 57412)
export const RUNTAG = process.env.QA_RUN || String(Date.now() % 100000)
export const OUT = `/Volumes/SSD/qa-aistudio-2324/ev/${process.env.QA_SCRIPT || 'x'}/${VARIANT}-${SHELL}`; mkdirSync(OUT, { recursive: true })
export function L(...a) { const line = `[${((Date.now() - t0) / 1000).toFixed(1)}s] ` + a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); console.log(line); appendFileSync(`${OUT}/run.log`, line + '\n') }
const env = Object.fromEntries(readFileSync('/Volumes/SSD/qa-aistudio-2324/run/sb.env', 'utf8').trim().split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')] }))
export const SB = env.API_URL
const HS = process.env.HOME + '/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell'
export async function launch() { return pw.chromium.launch({ executablePath: HS }) }
export function flagAnswer() {
  const flags = {}
  for (const k of ['app_shell', 'onboarding_v1', 'mobile_web_shell', 'desktop_shell', 'daily_retry_offer_v2', 'mp_room_do', 'career_mode', 'match_3d']) {
    const enabled = ['app_shell', 'mobile_web_shell', 'desktop_shell', 'career_mode'].includes(k)
    flags[k] = { key: k, enabled, variant: null, reason: { code: 'condition_match' }, metadata: { id: 1, version: 1 } }
  }
  return { flags, errorsWhileComputingFlags: false, requestId: 'qa' }
}
export async function account(name, { paid = false } = {}) {
  const email = `${name}@qa2324.example.com`, password = 'qa-' + name + '-local-only-2309'
  await fetch(SB + '/auth/v1/admin/users', { method: 'POST', headers: { apikey: env.SERVICE_ROLE_KEY, Authorization: 'Bearer ' + env.SERVICE_ROLE_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email, password, email_confirm: true }) })
  const r = await fetch(SB + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: env.ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const s = await r.json(); if (!s.access_token) throw new Error('sign-in failed ' + r.status)
  const nick = 'QA' + Math.random().toString(36).slice(2, 11)
  const up = await svc('/rest/v1/profiles?id=eq.' + s.user.id, { method: 'PATCH', body: JSON.stringify({ display_name: nick, paid, favorite_club_prompted_at: new Date().toISOString() }) })
  if (up.status >= 300) throw new Error('profile ' + up.status + ' ' + JSON.stringify(up.body).slice(0, 200))
  return { session: s, nick, id: s.user.id }
}
export async function setPaid(id, paid) { return svc('/rest/v1/profiles?id=eq.' + id, { method: 'PATCH', body: JSON.stringify({ paid }) }) }
export async function svc(path, init = {}) { const r = await fetch(SB + path, { ...init, headers: { apikey: env.SERVICE_ROLE_KEY, Authorization: 'Bearer ' + env.SERVICE_ROLE_KEY, 'content-type': 'application/json', ...(init.headers || {}) } }); const t = await r.text(); try { return { status: r.status, body: t ? JSON.parse(t) : null } } catch { return { status: r.status, body: t.slice(0, 300) } } }
const subOf = (auth) => { try { const tok = (auth || '').replace(/^Bearer /, ''); return JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()).sub || 'anon' } catch { return 'anon' } }
// One device = its own browser context.
export async function device(browser, who, { session = null, video = true, lang = 'en', storage = null } = {}) {
  const ctx = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 1, isMobile: MOBILE, hasTouch: MOBILE, locale: 'en-US', serviceWorkers: 'block', ...(video ? { recordVideo: { dir: OUT + '/video-' + who, size: SIZE } } : {}) })
  const net = { console: [], pageerror: [], official: [], other: [], profileGets: [], rest: [], fn: [], authReq: [] }
  await ctx.addInitScript(([s, lang]) => {
    if (sessionStorage.getItem('qa-init')) return
    sessionStorage.setItem('qa-init', '1')
    if (s) localStorage.setItem('sb-127-auth-token', JSON.stringify(s))
    if (lang) localStorage.setItem('38-0:lang', lang)
    localStorage.setItem('38-0:flags:override:v1', JSON.stringify({ career_mode: true }))
  }, [session, lang])
  // Instrumentation: storage writes, history writes, <html lang> and title changes. Values are never kept.
  await ctx.addInitScript(() => {
    const log = (window.__qa = { storage: [], history: [], lang: [], title: [], t0: performance.timeOrigin })
    const now = () => Math.round(performance.now())
    const S = Storage.prototype, set = S.setItem, rem = S.removeItem
    S.setItem = function (k, v) { if (this === localStorage) log.storage.push([now(), 'set', String(k)]); return set.call(this, k, v) }
    S.removeItem = function (k) { if (this === localStorage) log.storage.push([now(), 'rm', String(k)]); return rem.call(this, k) }
    const H = History.prototype, push = H.pushState, rep = H.replaceState
    H.pushState = function (st, t, u) { log.history.push([now(), 'push', String(u ?? ''), st && st.screen]); return push.call(this, st, t, u) }
    H.replaceState = function (st, t, u) { log.history.push([now(), 'replace', String(u ?? ''), st && st.screen]); return rep.call(this, st, t, u) }
    try {
      const ld = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'lang')
      Object.defineProperty(HTMLElement.prototype, 'lang', { configurable: true, get() { return ld.get.call(this) }, set(v) { if (this === document.documentElement) log.lang.push([now(), String(v)]); ld.set.call(this, v) } })
      const sa = Element.prototype.setAttribute
      Element.prototype.setAttribute = function (n, v) { if (this === document.documentElement && n === 'lang') log.lang.push([now(), 'attr:' + v]); return sa.call(this, n, v) }
      const t = Object.getOwnPropertyDescriptor(Document.prototype, 'title')
      Object.defineProperty(Document.prototype, 'title', { configurable: true, get() { return t.get.call(this) }, set(v) { log.title.push([now(), String(v).slice(0, 60)]); t.set.call(this, v) } })
    } catch (e) { log.err = String(e) }
  })
  if (MOBILE) await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => { if (/display-mode:\s*(standalone|fullscreen|minimal-ui)/.test(q)) { return { matches: /standalone/.test(q), media: q, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } } } return mm(q) }; try { Object.defineProperty(Navigator.prototype, 'standalone', { configurable: true, get: () => true }) } catch {} })
  await ctx.route('**/ingest/**', (route) => { const url = route.request().url(); if (/\/flags\/?(\?|$)/.test(url)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(flagAnswer()) }); return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }) })
  // Everything that is not this machine is refused.
  await ctx.route((url) => !/^(127\.0\.0\.1|localhost)$/.test(url.hostname) && url.protocol !== 'data:' && url.protocol !== 'blob:', (route) => { const u = route.request().url().replace(/\?.*/, ''); if (/38zero|38nil|supabase\.co|workers\.dev/.test(u)) net.official.push(u); else net.other.push(u); return route.abort('blockedbyclient') })
  await ctx.route('http://127.0.0.1:9/**', (route) => route.abort('connectionrefused'))
  await ctx.addInitScript(() => { setInterval(() => { const s = document.querySelector('.favorite-club-skip:not([disabled])'); if (s) s.click() }, 500) })
  const page = await ctx.newPage()
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') net.console.push(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m.type()}: ${m.text().slice(0, 240)}`) })
  page.on('pageerror', (e) => net.pageerror.push(String(e).slice(0, 300)))
  page.on('request', (r) => {
    const u = r.url(); if (!u.startsWith(SB)) return
    const at = +((Date.now() - t0) / 1000).toFixed(1), who = subOf(r.headers()['authorization'])
    const p = u.slice(SB.length).replace(/\?.*/, '')
    if (p === '/rest/v1/profiles' && r.method() === 'GET') net.profileGets.push({ at, who })
    if (p.startsWith('/rest/')) net.rest.push({ at, who, m: r.method(), p })
    else if (p.startsWith('/functions/')) net.fn.push({ at, who, m: r.method(), p })
    else if (p.startsWith('/auth/')) net.authReq.push({ at, m: r.method(), p })
  })
  return { who, ctx, page, net }
}
export const qa = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__qa || {}))).catch(() => ({}))
export const txt = (p) => p.evaluate(() => (document.querySelector('main') || document.body).innerText.replace(/\s+/g, ' ').slice(0, 900)).catch(() => '')
export const btns = (p) => p.evaluate(() => [...document.querySelectorAll('button,a,[role=button],input,select,[role=tab]')].filter((e) => e.offsetParent).map((e) => (e.tagName[0] + ':' + (e.innerText || e.getAttribute('aria-label') || e.placeholder || '')).replace(/\s+/g, ' ').slice(0, 40))).catch(() => [])
export const keysOf = (p) => p.evaluate(() => Object.keys(localStorage).sort()).catch(() => [])
// A sign-in or sign-out landing from another tab of the same browser (supabase-js multi-tab channel).
export const signInAs = (p, s) => p.evaluate((s) => { localStorage.setItem('sb-127-auth-token', JSON.stringify(s)); const bc = new BroadcastChannel('sb-127-auth-token'); bc.postMessage({ event: 'SIGNED_IN', session: s }); bc.close(); return true }, s)
export const signOutTab = (p) => p.evaluate(() => { localStorage.removeItem('sb-127-auth-token'); const bc = new BroadcastChannel('sb-127-auth-token'); bc.postMessage({ event: 'SIGNED_OUT', session: null }); bc.close(); return true })
export async function skipOverlay(page) { for (const n of [/^skip$/i, /^not now$/i]) { const s = page.getByRole('button', { name: n }); if (await s.first().isVisible().catch(() => false)) await s.first().click().catch(() => {}) } }
