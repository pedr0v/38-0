// QA harness card 2539 (PR #215, 38-0; from 2508): dialog focus trap. Vite dev servers (StrictMode on) with a fake
// Supabase at qa-supa.invalid answered in-process: email OTP login (any 6-digit code), two invented
// accounts on example.com, per-account profiles and malformed-profile modes. Every other
// non-127.0.0.1 request is aborted and recorded.
import fs from 'fs'
const pw = await import('<playwright>/index.mjs')
export const SUPA = 'https://qa-supa.invalid'
export const PORT = { 'main-web': 57691, 'pr-web': 57692, 'main-native': 57693, 'pr-native': 57694 }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const DAY = 86400000
export const iso = (ms) => new Date(Date.now() + ms).toISOString()
export const ACC = {
  A: { id: 'aaaaaaaa-2332-4aaa-8aaa-aaaaaaaa2332', email: 'qa-alpha-2332@example.com', name: 'Alpha Qa', club: 'flamengo', paid: true, paidUntil: () => iso(40 * DAY) },
  B: { id: 'bbbbbbbb-2332-4bbb-8bbb-bbbbbbbb2332', email: 'qa-bravo-2332@example.com', name: 'Bravo Qa', club: 'palmeiras', paid: false, paidUntil: () => null },
  // The app's store-review address; only ever answered by this in-process fake.
  F: { id: 'ffffffff-2508-4fff-8fff-ffffffff2508', email: 'qa-fox-2508@example.com', name: 'Fox Qa', club: null, paid: false, paidUntil: () => null, unprompted: true },
  P: { id: 'dddddddd-2539-4ddd-8ddd-dddddddd2539', email: 'qa-papa-2539@example.com', name: 'Papa Qa', club: 'santos', paid: true, paidUntil: () => iso(40 * DAY), patronUntil: () => iso(40 * DAY) },
  R: { id: 'cccccccc-2332-4ccc-8ccc-cccccccc2332', email: 'qa-review@example.com', name: 'Review Qa', club: null, paid: false, paidUntil: () => null },
}
const exp = Math.floor(Date.now() / 1000) + 30 * 86400
const user = (a) => ({ id: a.id, aud: 'authenticated', role: 'authenticated', email: a.email, is_anonymous: false, email_confirmed_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_sign_in_at: '2026-01-01T00:00:00Z', app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [] })
const jwt = (a) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: a.id, aud: 'authenticated', role: 'authenticated', email: a.email, exp, iat: exp - 7200, session_id: 's-' + a.id.slice(0, 4), aal: 'aal1', is_anonymous: false })}.c2ln`
export const session = (a) => ({ access_token: jwt(a), token_type: 'bearer', expires_in: 30 * 86400, expires_at: exp, refresh_token: 'qa-refresh-' + a.id.slice(0, 4), user: user(a) })
const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) })
const HS = `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-mac-arm64/chrome-headless-shell`
const accOfAuth = (h) => { try { const sub = JSON.parse(Buffer.from((h || '').replace(/^Bearer /, '').split('.')[1], 'base64url')).sub; return Object.values(ACC).find((a) => a.id === sub) || null } catch { return null } }
const profileRow = (a) => ({ id: a.id, display_name: a.name, paid: a.paid, paid_until: a.paidUntil(), renews_at: null, patron_until: a.patronUntil ? a.patronUntil() : null, favorite_club: a.club, favorite_club_prompted_at: a.unprompted ? null : '2026-01-01T00:00:00Z', analytics_opt_out: false, discord_id: null })
// mode per account: ok | past | err500 | missing | string | number | badtypes | slowA (A's profile answer arrives 4 s late)
export async function launch(o) {
  const { side, shell = 'web', out, name, signedAs = null, video = true, lang = 'pt', flags = null, w: W0, h: H0 } = o
  const w = W0 || (shell === 'web' ? 1366 : 390); const h = H0 || (shell === 'web' ? 900 : 844)
  const S = { mode: { A: 'ok', B: 'ok', R: 'ok' }, fnMode: {}, ...(o.state || {}) }
  fs.mkdirSync(out, { recursive: true })
  const browser = process.env.BR === 'webkit' ? await pw.webkit.launch() : await pw.chromium.launch({ executablePath: HS })
  const mobile = shell !== 'web'
  if (process.env.BR === 'webkit') { o.name = name; }
  // A fresh, isolated browser context per run (the "anonymous window" of the card).
  const opts = { viewport: { width: w, height: h }, deviceScaleFactor: 1, hasTouch: mobile, isMobile: mobile, locale: 'pt-BR' }
  if (video) opts.recordVideo = { dir: `${out}/video-${name}`, size: { width: w, height: h } }
  const ctx = await browser.newContext(opts)
  const t0 = Date.now()
  const R = { t0, reqs: [], blocked: [], auth: [], profiles: [], fn: [], log: [] }
  const at = () => +((Date.now() - t0) / 1000).toFixed(2)
  await ctx.route('**/*', async (route) => {
    const req = route.request(); const u = new URL(req.url())
    if (u.hostname === '127.0.0.1') {
      if (u.pathname === '/api/billing-region') return json(route, 200, { country: 'BR' })
      return route.continue()
    }
    if (u.origin !== SUPA) { R.blocked.push(u.origin + u.pathname); return route.abort() }
    const p = u.pathname
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } })
    const who = accOfAuth(req.headers()['authorization'])
    R.reqs.push({ t: at(), m: req.method(), p, who: who ? (who === ACC.A ? 'A' : 'B') : null })
    let body = {}; try { body = JSON.parse(req.postData() || '{}') } catch {}
    if (p === '/auth/v1/otp') { R.auth.push({ t: at(), k: 'otp', email: body.email }); return json(route, 200, {}) }
    if (p === '/auth/v1/verify') {
      if (body.token_hash) { R.auth.push({ t: at(), k: 'verify-hash', ok: body.token_hash === 'qa-review-hash' }); return body.token_hash === 'qa-review-hash' ? json(route, 200, session(ACC.R)) : json(route, 403, { code: 403, error_code: 'otp_expired', msg: 'bad hash' }) }
      const a = Object.values(ACC).find((x) => x.email === body.email)
      R.auth.push({ t: at(), k: 'verify', email: body.email, ok: !!a && /^\d{6}$/.test(body.token || '') })
      if (!a || !/^\d{6}$/.test(body.token || '')) return json(route, 403, { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' })
      return json(route, 200, session(a))
    }
    if (p === '/auth/v1/logout') { R.auth.push({ t: at(), k: 'logout', who: who && (who === ACC.A ? 'A' : 'B') }); return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }) }
    if (p === '/auth/v1/user') return who ? json(route, 200, user(who)) : json(route, 401, { msg: 'no' })
    if (p === '/auth/v1/token') { const a = /bbbb/.test(body.refresh_token || '') ? ACC.B : ACC.A; return json(route, 200, session(a)) }
    if (p === '/auth/v1/health') return json(route, 200, { version: 'qa', name: 'GoTrue' })
    if (p.startsWith('/auth/')) return json(route, 200, {})
    if (p === '/rest/v1/profiles') {
      const id = (u.searchParams.get('id') || '').replace(/^eq\./, '')
      const a = Object.values(ACC).find((x) => x.id === id)
      const k = Object.keys(ACC).find((x) => ACC[x] === a) || '?'
      const mode = S.mode[k] || 'ok'
      R.profiles.push({ t: at(), k, mode, m: req.method() })
      if (req.method() !== 'GET') return json(route, 200, [])
      if (mode === 'slowA') await sleep(4000)
      if (!a) return json(route, 200, [])
      if (mode === 'err500') return json(route, 500, { code: 'XX000', message: 'qa: profile unavailable', details: null, hint: null })
      if (mode === 'missing') return json(route, 200, [])
      if (mode === 'string') return json(route, 200, ['qa-malformed-profile'])
      if (mode === 'number') return json(route, 200, [42])
      if (mode === 'badtypes') return json(route, 200, [{ id: a.id, display_name: 12345, paid: 'yes', paid_until: 'not-a-date', favorite_club: { club: 'x' }, favorite_club_prompted_at: 7, renews_at: false, patron_until: [], analytics_opt_out: 'no' }])
      // badnum: every text column the PR guards gets a non-string, and paid_until is a number (the fail-open case).
      if (mode === 'badnum') return json(route, 200, [{ id: a.id, display_name: 12345, display_name_changed_at: { at: 1 }, paid: 'yes', paid_until: 1767225600000, renews_at: 42, patron_until: [], favorite_club: { club: 'x' }, favorite_club_prompted_at: a.unprompted ? null : '2026-01-01T00:00:00Z', analytics_opt_out: false, discord_id: 987654321 }])
      // past: a paid member whose readable paid_until is 10 days ago (must read as free).
      if (mode === 'past') return json(route, 200, [{ ...profileRow(a), paid: true, paid_until: iso(-10 * DAY) }])
      return json(route, 200, [profileRow(a)])
    }
    if (p.startsWith('/rest/v1/rpc/')) {
      const fn = p.slice('/rest/v1/rpc/'.length)
      R.fn.push({ t: at(), fn, rpc: true, who: R.reqs.at(-1).who })
      if (fn === 'membership_subscription_status') {
        const a = who || ACC.B
        if (a === ACC.A && S.mode.A === 'past') return json(route, 200, { tier: 'free', rail: 'none', lifetimeMember: false, lifetimePatron: false, renewsAt: null, paidUntil: iso(-10 * DAY), patronUntil: null, memberSince: '2026-11-01T00:00:00Z', subscriptionActive: false, subscriptionCanceled: false, currentPlanKey: null, savedMemberDays: 0, pendingChange: null, payments: [], gifts: [] })
        return json(route, 200, { tier: a.paid ? 'member' : 'free', rail: a.paid ? 'pix-once' : 'none', lifetimeMember: false, lifetimePatron: false, renewsAt: null, paidUntil: a.paidUntil(), patronUntil: null, memberSince: a.paid ? '2026-11-01T00:00:00Z' : null, subscriptionActive: false, subscriptionCanceled: false, currentPlanKey: a.paid ? 'pix' : null, savedMemberDays: 0, pendingChange: null, payments: [], gifts: [] })
      }
      if (fn === 'membership_promo_status') return json(route, 200, S.promo ? [{ key: 'trial-7d', tier: 'member', amount_brl: 0, remaining: 1000, starts_at: iso(-3 * DAY), ends_at: iso(20 * DAY), active: true, eligible: S.trialEligible ?? false }] : [])
      if (fn === 'claim_membership_trial_arm') { S.trialEligible = body.p_variant === 'trial'; return json(route, 200, { variant: body.p_variant, cohort: body.p_cohort, at: new Date().toISOString() }) }
      if (fn === 'membership_trial_status') return json(route, 200, null)
      if (fn === 'multiplayer_my_public_profile' || fn === 'multiplayer_public_profile' || fn === 'multiplayer_public_profile_by_user_key') { const a = who || ACC.B; return json(route, 200, [{ slug: a === ACC.A ? 'alpha-qa' : 'bravo-qa', user_key: (a === ACC.B ? 'b' : 'a').repeat(64), display_name: a.name, bio: null, theme: null, is_owner: true, is_member: a.paid, is_patron: false, member_since: a.paid ? '2026-11-01T00:00:00Z' : null, medals: [], current_season: null }]) }
      if (fn === 'club_profile') { const a = who || ACC.B; return json(route, 200, { slug: a === ACC.A ? 'alpha-qa' : 'bravo-qa', user_key: (a === ACC.B ? 'b' : 'a').repeat(64), display_name: a.name, bio: null, theme: null, is_owner: true, is_member: a.paid, is_patron: false, member_since: a.paid ? '2026-11-01T00:00:00Z' : null, medals: [], current_season: null, club_identity: {}, earned_titles: [] }) }
      if (fn === 'daily_home_snapshot') return json(route, 400, { code: 'PGRST', message: 'qa' })
      return json(route, 200, null)
    }
    if (p.startsWith('/functions/v1/')) {
      const fn = p.slice('/functions/v1/'.length)
      R.fn.push({ t: at(), fn, who: R.reqs.at(-1).who })
      if (fn === 'friends') return json(route, 200, { ok: true, me: { userKey: (who === ACC.B ? 'b' : 'a').repeat(64) }, friends: [], incoming: [], outgoing: [], blocked: [] })
      const fm = S.fnMode[fn]
      if (fn === 'profile-name') {
        R.fn.at(-1).body = body; R.fn.at(-1).mode = fm || 'ok'
        if (fm === 'err500') return json(route, 500, { error: 'qa: profile-name down' })
        if (fm === 'refused') return json(route, 200, { ok: false, error: 'display-name-taken' })
        if (fm === 'string') return json(route, 200, 'qa-malformed')
        return json(route, 200, { ok: true, displayName: body.displayName, displayNameChangedAt: new Date().toISOString(), nextDisplayNameChangeAt: null })
      }
      if (fn === 'review-login') {
        R.fn.at(-1).mode = fm || 'ok'
        if (fm === 'err500') return json(route, 500, { error: 'qa: review-login down' })
        if (fm === 'notoken') return json(route, 200, { ok: true })
        return json(route, 200, { token_hash: 'qa-review-hash' })
      }
      if (fn === 'multiplayer-room') return json(route, 200, { ok: true, rooms: [], activeRooms: [] })
      return json(route, 200, { ok: true })
    }
    return json(route, 200, [])
  })
  await ctx.addInitScript(({ s, lang, flags }) => {
    try {
      if (!sessionStorage.getItem('qa-init')) {
        sessionStorage.setItem('qa-init', '1')
        localStorage.setItem('38-0:lang', lang)
        if (flags) localStorage.setItem('38-0:flags:override:v1', JSON.stringify(flags))
        if (s) localStorage.setItem('sb-qa-supa-auth-token', JSON.stringify(s))
      }
    } catch {}
    // The member-trial 50/50 reads one Uint32 from crypto: the same arm (trial) on both sides.
    const grv = Crypto.prototype.getRandomValues
    Crypto.prototype.getRandomValues = function (arr) { if (arr instanceof Uint32Array && arr.length === 1) { arr[0] = 0x10000000; return arr } return grv.call(this, arr) }
    const Q = window.__qa = { unhandled: [], heard: [] }
    // Item 7: what global key listeners hear (window bubble, document bubble).
    window.addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key === 'Escape') Q.heard.push('window:' + e.key) })
    document.addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key === 'Escape') Q.heard.push('document:' + e.key) })
    window.addEventListener('unhandledrejection', (e) => Q.unhandled.push(String(e.reason?.message ?? e.reason)))
  }, { s: signedAs ? session(ACC[signedAs]) : null, lang, flags })
  const page = await ctx.newPage()
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) R.log.push({ t: at(), type: m.type(), text: m.text().slice(0, 300) }) })
  page.on('pageerror', (e) => R.log.push({ t: at(), type: 'pageerror', text: String(e).slice(0, 300) }))
  return { browser, ctx, page, R, S, at, w, h, base: `http://127.0.0.1:${PORT[side]}` }
}
export async function dismiss(page) {
  for (const sel of ['[data-testid=favorite-club-overlay] button:not(.favorite-club-choose)', 'dialog.weekend-notice[open] button']) {
    const l = page.locator(sel).first(); if (await l.isVisible().catch(() => false)) { await l.click().catch(() => {}); await sleep(400) }
  }
}
export const errors = (log) => log.filter((l) => l.type !== 'warning' && !/qa-supa\.invalid|Failed to load resource|ERR_FAILED|net::/.test(l.text))
export const visButtons = (page) => page.evaluate(() => [...document.querySelectorAll('button,a[href]')].filter((e) => e.getClientRects().length && !e.disabled).map((e) => (e.className || '').toString().slice(0, 40) + '|' + (e.getAttribute('aria-label') || e.textContent.replace(/\s+/g, ' ').trim()).slice(0, 50)))
export async function finish(o, extra = {}) {
  const { page, ctx, browser, R } = o
  R.qa = await page.evaluate(() => window.__qa).catch(() => null)
  R.url = page.url()
  await ctx.close(); await browser.close()
  return { ...R, ...extra }
}
